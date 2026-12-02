// Supabase Edge Function: gdt-invoice-proxy (Deno runtime)
// Đồng bộ Hóa đơn Điện tử trực tiếp từ Cổng Tổng cục Thuế (hoadondientu.gdt.gov.vn:30000)
// 100% Web-native: Captcha SVG -> Authenticate -> Phân trang state -> Tải & giải nén XML -> Lưu Private Bucket

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { unzipSync } from "https://esm.sh/fflate@0.8.2";
import { buildWhitelistCorsHeaders, enforceEdgeSecurity } from "../_shared/security.ts";

const DEFAULT_GDT_BASE_URL = "https://hoadondientu.gdt.gov.vn:30000";
const GDT_TIMEOUT_MS = 15_000;
const PRIVATE_BUCKET = "erp-attachments";
const MAX_XML_BYTES = 5 * 1024 * 1024; // 5 MB theo giới hạn bucket erp-attachments

type GdtAction = "get_captcha" | "authenticate" | "fetch_page" | "download_xml";
type InvoiceDirection = "INBOUND" | "OUTBOUND";
type QueryMode = "REGULAR" | "POS_SCO";
type TctStatus =
  | "ORIGINAL"
  | "REPLACEMENT"
  | "ADJUSTMENT"
  | "REPLACED"
  | "ADJUSTED"
  | "CANCELLED";

interface ProxyRequestBody {
  action?: GdtAction;
  // authenticate
  username?: string;
  password?: string;
  ckey?: string;
  cvalue?: string;
  // fetch_page
  gdtToken?: string;
  direction?: InvoiceDirection;
  queryMode?: QueryMode;
  fromDate?: string;
  toDate?: string;
  size?: number;
  state?: string | null;
  // download_xml
  nbmst?: string;
  khmshdon?: string | number;
  khhdon?: string;
  shdon?: string | number;
  invoiceDate?: string;
  isPosSco?: boolean;
}

/**
 * Map chính xác 6 mã trạng thái tthai của Tổng cục Thuế:
 * 1 -> ORIGINAL (Hóa đơn mới)
 * 2 -> REPLACEMENT (Hóa đơn thay thế — HỢP LỆ)
 * 3 -> ADJUSTMENT (Hóa đơn điều chỉnh — HỢP LỆ)
 * 4 -> REPLACED (Hóa đơn đã bị thay thế — CHẶN)
 * 5 -> ADJUSTED (Hóa đơn đã bị điều chỉnh)
 * 6 -> CANCELLED (Hóa đơn đã bị hủy — CHẶN)
 */
function mapTctStatus(rawTthai: unknown): { tct_status: TctStatus; tct_status_raw: string } {
  const raw = String(rawTthai ?? "1").trim().toUpperCase();
  switch (raw) {
    case "1":
    case "ORIGINAL":
      return { tct_status: "ORIGINAL", tct_status_raw: raw };
    case "2":
    case "REPLACEMENT":
      return { tct_status: "REPLACEMENT", tct_status_raw: raw };
    case "3":
    case "ADJUSTMENT":
      return { tct_status: "ADJUSTMENT", tct_status_raw: raw };
    case "4":
    case "REPLACED":
      return { tct_status: "REPLACED", tct_status_raw: raw };
    case "5":
    case "ADJUSTED":
      return { tct_status: "ADJUSTED", tct_status_raw: raw };
    case "6":
    case "CANCELLED":
      return { tct_status: "CANCELLED", tct_status_raw: raw };
    default:
      return { tct_status: "ORIGINAL", tct_status_raw: raw || "1" };
  }
}

/**
 * Làm sạch SVG Captcha từ TCT trước khi gửi về trình duyệt (chống XSS).
 */
function sanitizeCaptchaSvg(rawSvg: string): string {
  let clean = String(rawSvg || "").trim();
  // Loại bỏ thẻ script, foreignObject, iframe, object, embed
  clean = clean.replace(/<script[\s\S]*?<\/script>/gi, "");
  clean = clean.replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "");
  clean = clean.replace(/<(iframe|object|embed|link|meta)[^>]*>[\s\S]*?<\/\1>/gi, "");
  clean = clean.replace(/<(iframe|object|embed|link|meta)[^>]*\/?>/gi, "");
  // Loại bỏ mọi event handler on*=...
  clean = clean.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  // Loại bỏ javascript: hoặc data:text/html trong href/xlink:href
  clean = clean.replace(/(?:xlink:)?href\s*=\s*["']\s*(?:javascript:|data:text\/html)[^"']*["']/gi, "");
  return clean;
}

/**
 * Chuyển YYYY-MM-DD sang DD/MM/YYYY để ghép chuỗi RSQL cho Cổng TCT.
 */
function toGdtDateDMY(isoDate: string): string {
  const m = String(isoDate || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) {
    throw new Error(`Ngày không đúng định dạng YYYY-MM-DD: ${isoDate}`);
  }
  return `${m[3]}/${m[2]}/${m[1]}`;
}

/**
 * Chuẩn hóa ngày trả về từ TCT (ISO hoặc DD/MM/YYYY) về YYYY-MM-DD.
 */
function normalizeDateToIso(raw: unknown, fallback = ""): string {
  const s = String(raw || "").trim();
  if (!s) return fallback || new Date().toISOString().slice(0, 10);
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const dmyMatch = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (dmyMatch) return `${dmyMatch[3]}-${dmyMatch[2]}-${dmyMatch[1]}`;
  return fallback || new Date().toISOString().slice(0, 10);
}

function getGdtEndpointConfig() {
  const baseUrl = (Deno.env.get("GDT_API_BASE_URL") || DEFAULT_GDT_BASE_URL)
    .trim()
    .replace(/\/+$/, "");
  const proxyUrl = (Deno.env.get("GDT_PROXY_URL") || "").trim().replace(/\/+$/, "");
  const proxySecret = (Deno.env.get("GDT_PROXY_SECRET") || "").trim();
  return { baseUrl, proxyUrl, proxySecret };
}

/**
 * Gọi Cổng TCT trực tiếp hoặc chuyển tiếp qua GDT_PROXY_URL (IP Việt Nam) với timeout 15s.
 */
async function callGdtUpstream(
  pathWithQuery: string,
  options: {
    method?: "GET" | "POST";
    gdtToken?: string;
    body?: Record<string, unknown>;
    accept?: string;
  } = {}
): Promise<Response> {
  const { baseUrl, proxyUrl, proxySecret } = getGdtEndpointConfig();
  const normalizedPath = pathWithQuery.startsWith("/") ? pathWithQuery : `/${pathWithQuery}`;
  const targetUrl = proxyUrl ? `${proxyUrl}${normalizedPath}` : `${baseUrl}${normalizedPath}`;

  const headers: Record<string, string> = {
    Accept: options.accept || "application/json, text/plain, */*",
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  };

  if (options.body) {
    headers["Content-Type"] = "application/json";
  }
  if (options.gdtToken) {
    headers["Authorization"] = `Bearer ${options.gdtToken}`;
  }
  if (proxyUrl) {
    headers["X-GDT-Target-Base"] = baseUrl;
    if (proxySecret) {
      headers["X-Proxy-Secret"] = proxySecret;
    }
  }

  return await fetch(targetUrl, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(GDT_TIMEOUT_MS),
  });
}

function extractEnvTaxFromTctRecord(rec: Record<string, unknown>): number {
  // TCT có thể đặt phí/thuế BVMT trong mảng thttlphi hoặc trường riêng
  const fees = Array.isArray(rec.thttlphi) ? rec.thttlphi : [];
  let sum = 0;
  for (const fee of fees) {
    if (!fee || typeof fee !== "object") continue;
    const f = fee as Record<string, unknown>;
    const name = String(f.tlphi || f.ten || "").toUpperCase();
    const amt = Number(f.tphi ?? f.tien ?? 0);
    if (
      Number.isFinite(amt) &&
      amt > 0 &&
      (name.includes("BVMT") || name.includes("MÔI TRƯỜNG") || name.includes("MOI TRUONG"))
    ) {
      sum += amt;
    }
  }
  if (sum > 0) return Math.round(sum);
  const direct = Number(rec.tthuebvmt ?? rec.tbvmt ?? 0);
  return Number.isFinite(direct) && direct > 0 ? Math.round(direct) : 0;
}

function normalizeDetailItems(rawItems: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(rawItems)) return [];
  return rawItems.map((it, idx) => {
    const r = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
    return {
      line_no: Number(r.stt ?? idx + 1),
      name: String(r.ten || r.thhdvu || "").trim(),
      code: String(r.ma || r.mhhdvu || "").trim(),
      unit: String(r.dvtinh || "").trim(),
      quantity: Number(r.sluong ?? 0),
      unit_price: Number(r.dgia ?? 0),
      pre_tax_amount: Number(r.thtien ?? 0),
      vat_rate: String(r.tsuat ?? r.ltsuat ?? "").trim(),
      vat_amount: Number(r.tthue ?? 0),
      tchat: String(r.tchat ?? "1"),
    };
  });
}

/**
 * Bóc nhanh danh sách dòng hàng <HHDVu> từ chuỗi XML để lưu JSONB items khi tải XML.
 */
function extractItemsFromXmlLight(xmlText: string): Array<Record<string, unknown>> {
  const items: Array<Record<string, unknown>> = [];
  const blockRe = /<HHDVu(?:\s[^>]*)?>([\s\S]*?)<\/HHDVu>/gi;
  const readTag = (snippet: string, tag: string): string => {
    const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
    const m = snippet.match(re);
    return m
      ? m[1]
          .replace(/<[^>]+>/g, " ")
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
          .replace(/\s+/g, " ")
          .trim()
      : "";
  };

  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = blockRe.exec(xmlText)) !== null) {
    idx += 1;
    const inner = m[1];
    items.push({
      line_no: Number(readTag(inner, "STT") || idx),
      name: readTag(inner, "THHDVu") || readTag(inner, "TenHHDVu"),
      code: readTag(inner, "MHHDVu") || readTag(inner, "MaHHDVu"),
      unit: readTag(inner, "DVTinh"),
      quantity: Number(readTag(inner, "SLuong") || readTag(inner, "SoLuong") || 0),
      unit_price: Number(readTag(inner, "DGia") || readTag(inner, "DonGia") || 0),
      pre_tax_amount: Number(readTag(inner, "ThTien") || readTag(inner, "ThanhTien") || 0),
      vat_rate: readTag(inner, "TSuat") || readTag(inner, "ThueSuat"),
      vat_amount: Number(readTag(inner, "TThue") || readTag(inner, "TienThue") || 0),
      tchat: readTag(inner, "TChat") || "1",
    });
  }
  return items;
}

function isZipBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

function extractXmlFromArchiveOrRaw(bytes: Uint8Array): { xmlBytes: Uint8Array; xmlText: string } | null {
  const decoder = new TextDecoder("utf-8", { fatal: false });
  if (isZipBytes(bytes)) {
    const entries = unzipSync(bytes);
    const xmlCandidates = Object.entries(entries)
      .filter(([name, content]) => name.toLowerCase().endsWith(".xml") && content && content.length > 0)
      .sort((a, b) => {
        const aPref = a[0].toLowerCase().includes("invoice") ? 1 : 0;
        const bPref = b[0].toLowerCase().includes("invoice") ? 1 : 0;
        if (aPref !== bPref) return bPref - aPref;
        return b[1].length - a[1].length;
      });
    if (xmlCandidates.length === 0) return null;
    const xmlBytes = xmlCandidates[0][1];
    return { xmlBytes, xmlText: decoder.decode(xmlBytes) };
  }

  const text = decoder.decode(bytes);
  if (text.includes("<HDon") || text.includes("<DLHDon") || text.trim().startsWith("<?xml")) {
    return { xmlBytes: bytes, xmlText: text };
  }
  return null;
}

serve(async (req: Request) => {
  const { headers: corsHeaders, originAllowed } = buildWhitelistCorsHeaders(req);

  const jsonResp = (payload: Record<string, unknown>, status = 200) =>
    new Response(JSON.stringify(payload), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  // 1. CORS Preflight
  if (req.method === "OPTIONS") {
    if (!originAllowed) {
      return new Response(JSON.stringify({ ok: false, error: "CORS_ORIGIN_DENIED" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("ok", { headers: corsHeaders });
  }

  if (!originAllowed) {
    return new Response(JSON.stringify({ ok: false, error: "CORS_ORIGIN_DENIED" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (req.method !== "POST") {
    return jsonResp({ ok: false, errorCode: "METHOD_NOT_ALLOWED", error: "Chỉ hỗ trợ POST." }, 405);
  }

  // 2. Bảo mật bắt buộc: JWT + ACTIVE + RBAC (DIRECTOR/ACCOUNTANT) + Rate Limit 40 req/phút
  const security = await enforceEdgeSecurity(req, corsHeaders, {
    functionName: "gdt-invoice-proxy",
    allowedRoles: ["DIRECTOR", "ACCOUNTANT"],
    maxRequestsPerMinute: 40,
  });
  if (!security.ok && security.response) {
    return security.response;
  }

  const userAuthHeader = req.headers.get("Authorization") || "";
  const body: ProxyRequestBody = await req.json().catch(() => ({}));
  const action = body.action;

  try {
    // -------------------------------------------------------------------------
    // ACTION 1: get_captcha
    // -------------------------------------------------------------------------
    if (action === "get_captcha") {
      let res: Response;
      try {
        res = await callGdtUpstream("/captcha", { method: "GET" });
      } catch {
        return jsonResp({
          ok: false,
          errorCode: "GDT_UNREACHABLE",
          error:
            "Không thể kết nối Cổng Hóa đơn điện tử TCT (timeout hoặc chặn IP quốc tế). Hãy cấu hình GDT_PROXY_URL hoặc dùng chế độ tải lên file XML/ZIP.",
        });
      }

      if (!res.ok) {
        return jsonResp({
          ok: false,
          errorCode: "GDT_UNREACHABLE",
          error: `Cổng TCT trả mã HTTP ${res.status} khi lấy Captcha.`,
        });
      }

      const data = await res.json().catch(() => ({}));
      const ckey = String(data?.key || data?.ckey || "").trim();
      const rawSvg = String(data?.content || data?.captchaSvg || "").trim();
      const captchaSvg = sanitizeCaptchaSvg(rawSvg);

      if (!ckey || !captchaSvg || !captchaSvg.toLowerCase().includes("<svg")) {
        return jsonResp({
          ok: false,
          errorCode: "GDT_UNREACHABLE",
          error: "Phản hồi Captcha từ Cổng TCT không hợp lệ.",
        });
      }

      return jsonResp({
        ok: true,
        ckey,
        captchaSvg,
      });
    }

    // -------------------------------------------------------------------------
    // ACTION 2: authenticate
    // -------------------------------------------------------------------------
    if (action === "authenticate") {
      const username = String(body.username || "").trim();
      const password = String(body.password || "");
      const ckey = String(body.ckey || "").trim();
      const cvalue = String(body.cvalue || "").trim();

      if (!username || !password || !ckey || !cvalue) {
        return jsonResp(
          {
            ok: false,
            errorCode: "VALIDATION_ERROR",
            error: "Vui lòng nhập đầy đủ Tên đăng nhập (MST), Mật khẩu và mã Captcha.",
          },
          400
        );
      }

      let res: Response;
      try {
        res = await callGdtUpstream("/security-taxpayer/authenticate", {
          method: "POST",
          body: { username, password, ckey, cvalue },
        });
      } catch {
        return jsonResp({
          ok: false,
          errorCode: "GDT_UNREACHABLE",
          error: "Không thể kết nối Cổng TCT để đăng nhập (timeout 15s).",
        });
      }

      const data = await res.json().catch(() => ({}));
      const gdtToken = String(data?.token || data?.access_token || "").trim();

      if (res.ok && gdtToken) {
        return jsonResp({
          ok: true,
          gdtToken,
          expiresHintSec: 1800,
        });
      }

      const upstreamMsg = String(data?.message || data?.error || "").trim();
      const lowerMsg = upstreamMsg.toLowerCase();
      if (
        lowerMsg.includes("captcha") ||
        lowerMsg.includes("mã xác thực") ||
        lowerMsg.includes("ma xac thuc") ||
        lowerMsg.includes("cvalue")
      ) {
        return jsonResp({
          ok: false,
          errorCode: "CAPTCHA_INVALID",
          error: upstreamMsg || "Mã Captcha không chính xác hoặc đã hết hạn. Vui lòng lấy mã mới.",
        });
      }

      if (res.status === 400 || res.status === 401 || res.status === 403) {
        return jsonResp({
          ok: false,
          errorCode: "AUTH_FAILED",
          error: upstreamMsg || "Sai tên đăng nhập (MST) hoặc mật khẩu Cổng Hóa đơn điện tử.",
        });
      }

      return jsonResp({
        ok: false,
        errorCode: "GDT_UNREACHABLE",
        error: upstreamMsg || `Cổng TCT trả mã HTTP ${res.status}.`,
      });
    }

    // -------------------------------------------------------------------------
    // ACTION 3: fetch_page
    // -------------------------------------------------------------------------
    if (action === "fetch_page") {
      const gdtToken = String(body.gdtToken || "").trim();
      const direction: InvoiceDirection = body.direction === "OUTBOUND" ? "OUTBOUND" : "INBOUND";
      const queryMode: QueryMode = body.queryMode === "POS_SCO" ? "POS_SCO" : "REGULAR";
      const fromDate = String(body.fromDate || "").trim();
      const toDate = String(body.toDate || "").trim();
      const safeSize = Math.min(50, Math.max(1, Number(body.size) || 50));
      const state = body.state ? String(body.state).trim() : "";

      if (!gdtToken) {
        return jsonResp({
          ok: false,
          errorCode: "GDT_TOKEN_EXPIRED",
          tokenExpired: true,
          error: "Thiếu phiên đăng nhập Cổng TCT (gdtToken).",
        });
      }

      if (!fromDate || !toDate) {
        return jsonResp(
          { ok: false, errorCode: "VALIDATION_ERROR", error: "Thiếu khoảng ngày fromDate / toDate." },
          400
        );
      }

      const dmyFrom = toGdtDateDMY(fromDate);
      const dmyTo = toGdtDateDMY(toDate);
      const searchRsql = `tdlap=ge=${dmyFrom}T00:00:00;tdlap=le=${dmyTo}T23:59:59`;

      const prefix = queryMode === "POS_SCO" ? "/sco-query/invoices" : "/query/invoices";
      const endpoint = direction === "OUTBOUND" ? `${prefix}/sold` : `${prefix}/purchase`;

      const params = new URLSearchParams({
        sort: "tdlap:desc,khmshdon:asc,shdon:desc",
        size: String(safeSize),
        search: searchRsql,
      });
      if (state) {
        params.set("state", state);
      }

      let res: Response;
      try {
        res = await callGdtUpstream(`${endpoint}?${params.toString()}`, {
          method: "GET",
          gdtToken,
        });
      } catch {
        return jsonResp({
          ok: false,
          errorCode: "GDT_UNREACHABLE",
          error: "Mất kết nối hoặc timeout 15s khi tải danh sách hóa đơn từ Cổng TCT.",
        });
      }

      if (res.status === 401 || res.status === 403) {
        return jsonResp({
          ok: false,
          errorCode: "GDT_TOKEN_EXPIRED",
          tokenExpired: true,
          error: "Phiên đăng nhập Cổng TCT đã hết hạn. Vui lòng nhập lại Captcha để tiếp tục kéo phần còn lại.",
        });
      }

      if (!res.ok) {
        return jsonResp({
          ok: false,
          errorCode: "GDT_UNREACHABLE",
          error: `Cổng TCT trả mã HTTP ${res.status} khi truy vấn danh sách hóa đơn.`,
        });
      }

      const payload = await res.json().catch(() => ({}));
      const rawDatas = Array.isArray(payload?.datas) ? payload.datas : [];

      const normalized = rawDatas
        .map((row: Record<string, unknown>) => {
          const { tct_status, tct_status_raw } = mapTctStatus(row.tthai);
          const sellerTax = String(row.nbmst || "").trim();
          const series = String(row.khhdon || "").trim().toUpperCase();
          const invNo = String(row.shdon ?? "").trim();
          if (!sellerTax || !series || !invNo) return null;

          const totalBeforeTax = Number(row.tgtcthue ?? 0);
          const envTax = extractEnvTaxFromTctRecord(row);
          const totalTax = Number(row.tgtthue ?? 0);
          const totalAmount = Number(row.tgtttbso ?? totalBeforeTax + envTax + totalTax);

          return {
            direction,
            source_type: "GDT_SYNC",
            is_pos_sco: queryMode === "POS_SCO",
            seller_tax_code: sellerTax,
            seller_name: String(row.nbten || "").trim(),
            buyer_tax_code: String(row.nmmst || "").trim() || null,
            buyer_name: String(row.nmten || row.nmtnmua || "").trim() || null,
            invoice_form: String(row.khmshdon ?? "").trim() || null,
            invoice_series: series,
            invoice_no: invNo,
            invoice_date: normalizeDateToIso(row.tdlap || row.ncnhat, fromDate),
            lookup_code: String(row.mhdon || row.id || "").trim() || null,
            tct_status,
            tct_status_raw,
            total_before_tax: Number.isFinite(totalBeforeTax) ? totalBeforeTax : 0,
            env_tax_amount: envTax,
            total_tax: Number.isFinite(totalTax) ? totalTax : 0,
            total_amount: Number.isFinite(totalAmount) ? totalAmount : 0,
            items: normalizeDetailItems(row.hdhhdvu),
            raw_payload: {
              khmshdon: row.khmshdon ?? null,
              khhdon: row.khhdon ?? null,
              shdon: row.shdon ?? null,
              nbmst: row.nbmst ?? null,
              tthai: row.tthai ?? null,
              ttxly: row.ttxly ?? null,
              query_mode: queryMode,
            },
          };
        })
        .filter(Boolean);

      return jsonResp({
        ok: true,
        direction,
        queryMode,
        items: normalized,
        nextState: payload?.state ? String(payload.state) : null,
        total: Number(payload?.total ?? normalized.length),
      });
    }

    // -------------------------------------------------------------------------
    // ACTION 4: download_xml
    // -------------------------------------------------------------------------
    if (action === "download_xml") {
      const gdtToken = String(body.gdtToken || "").trim();
      const nbmst = String(body.nbmst || "").trim();
      const khmshdon = String(body.khmshdon ?? "1").trim();
      const khhdon = String(body.khhdon || "").trim();
      const shdon = String(body.shdon ?? "").trim();
      const direction: InvoiceDirection = body.direction === "OUTBOUND" ? "OUTBOUND" : "INBOUND";
      const isPosSco = Boolean(body.isPosSco);
      const invoiceDate = normalizeDateToIso(body.invoiceDate);
      const yyyyMm = invoiceDate.slice(0, 7);

      if (!gdtToken) {
        return jsonResp({
          ok: false,
          errorCode: "GDT_TOKEN_EXPIRED",
          tokenExpired: true,
          error: "Thiếu phiên đăng nhập Cổng TCT (gdtToken).",
        });
      }
      if (!nbmst || !khhdon || !shdon) {
        return jsonResp(
          { ok: false, errorCode: "VALIDATION_ERROR", error: "Thiếu khóa hóa đơn (nbmst, khhdon, shdon)." },
          400
        );
      }
      if (!security.companyId) {
        return jsonResp(
          { ok: false, errorCode: "MISSING_COMPANY_ID", error: "Tài khoản chưa gắn company_id." },
          403
        );
      }

      const queryParams = new URLSearchParams({
        nbmst,
        khmshdon,
        khhdon,
        shdon,
      });
      const prefix = isPosSco ? "/sco-query/invoices" : "/query/invoices";

      let xmlResult: { xmlBytes: Uint8Array; xmlText: string } | null = null;
      let tokenExpiredHit = false;

      // Bước 1: Thử tải export-xml (có thể là file .zip chứa .xml gốc)
      try {
        const xmlRes = await callGdtUpstream(`${prefix}/export-xml?${queryParams.toString()}`, {
          method: "GET",
          gdtToken,
          accept: "application/zip, application/xml, text/xml, application/octet-stream, */*",
        });
        if (xmlRes.status === 401 || xmlRes.status === 403) {
          tokenExpiredHit = true;
        } else if (xmlRes.ok) {
          const buf = new Uint8Array(await xmlRes.arrayBuffer());
          xmlResult = extractXmlFromArchiveOrRaw(buf);
        }
      } catch {
        // Sẽ fallback sang /detail bên dưới
      }

      if (tokenExpiredHit) {
        return jsonResp({
          ok: false,
          errorCode: "GDT_TOKEN_EXPIRED",
          tokenExpired: true,
          error: "Phiên đăng nhập Cổng TCT đã hết hạn khi tải XML.",
        });
      }

      if (xmlResult) {
        if (xmlResult.xmlBytes.byteLength > MAX_XML_BYTES) {
          return jsonResp(
            { ok: false, errorCode: "FILE_TOO_LARGE", error: "File XML vượt quá giới hạn 5 MB." },
            413
          );
        }

        const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
        const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
        const userSupabase = createClient(supabaseUrl, supabaseAnonKey, {
          global: { headers: { Authorization: userAuthHeader } },
        });

        const dirSegment = direction.toLowerCase();
        const storagePath = `${security.companyId}/gdt-invoices/${dirSegment}/${yyyyMm}/${crypto.randomUUID()}.xml`;

        const { data: uploadData, error: uploadError } = await userSupabase.storage
          .from(PRIVATE_BUCKET)
          .upload(storagePath, xmlResult.xmlBytes, {
            contentType: "application/xml",
            cacheControl: "3600",
            upsert: false,
          });

        if (uploadError) {
          return jsonResp(
            {
              ok: false,
              errorCode: "STORAGE_UPLOAD_FAILED",
              error: `Không thể lưu file XML vào Private Storage: ${uploadError.message}`,
            },
            500
          );
        }

        const items = extractItemsFromXmlLight(xmlResult.xmlText);
        return jsonResp({
          ok: true,
          source: "XML",
          xmlStoragePath: uploadData?.path || storagePath,
          items,
        });
      }

      // Bước 2: Fallback /detail khi hóa đơn chưa hỗ trợ export-xml
      let detailRes: Response;
      try {
        detailRes = await callGdtUpstream(`${prefix}/detail?${queryParams.toString()}`, {
          method: "GET",
          gdtToken,
        });
      } catch {
        return jsonResp({
          ok: false,
          errorCode: "GDT_UNREACHABLE",
          error: "Không tải được XML lẫn chi tiết hóa đơn từ Cổng TCT.",
        });
      }

      if (detailRes.status === 401 || detailRes.status === 403) {
        return jsonResp({
          ok: false,
          errorCode: "GDT_TOKEN_EXPIRED",
          tokenExpired: true,
          error: "Phiên đăng nhập Cổng TCT đã hết hạn khi lấy chi tiết hóa đơn.",
        });
      }

      if (!detailRes.ok) {
        return jsonResp({
          ok: false,
          errorCode: "GDT_DETAIL_UNAVAILABLE",
          error: `Không thể tải chi tiết hóa đơn từ Cổng TCT (HTTP ${detailRes.status}).`,
        });
      }

      const detailData = await detailRes.json().catch(() => ({}));
      const items = normalizeDetailItems(detailData?.hdhhdvu);

      return jsonResp({
        ok: true,
        source: "DETAIL_FALLBACK",
        xmlStoragePath: null,
        items,
      });
    }

    return jsonResp(
      { ok: false, errorCode: "INVALID_ACTION", error: `Action không được hỗ trợ: ${String(action || "")}` },
      400
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Lỗi xử lý gdt-invoice-proxy.";
    return jsonResp({ ok: false, errorCode: "INTERNAL_ERROR", error: msg }, 500);
  }
});
