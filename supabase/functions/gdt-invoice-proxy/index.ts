// Supabase Edge Function: gdt-invoice-proxy (Deno runtime)
// Đồng bộ Hóa đơn Điện tử trực tiếp từ Cổng Tổng cục Thuế (https://hoadondientu.gdt.gov.vn/api)
// Nâng cấp chuẩn QuanLyHoaDon 1.7.0 (đối chiếu từ bbpos-tax-portal):
// - Cookie Jar xuyên suốt phiên (captcha -> authenticate -> fetch_page -> download_xml/view_html)
// - Đầy đủ header bắt buộc CQT (End-Point, request-id, Accept-Language, Origin, Referer)
// - Retry/Backoff HTTP 429/5xx, phát hiện WAF block page
// - Hỗ trợ lọc ttxly (5/6/7/8) & CAPTCHA riêng (ckey/cvalue) cho nhánh Máy tính tiền (sco-query)
// - Bảo mật: lọc SVG whitelist, chống XXE, chống zip-bomb (safeUnzip), đối chiếu định danh XML
// - Giữ nguyên thuế BVMT xăng dầu (env_tax_amount), 6 trạng thái TCT và Private Bucket erp-attachments

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { unzipSync } from "https://esm.sh/fflate@0.8.2";
import { buildWhitelistCorsHeaders, enforceEdgeSecurity } from "../_shared/security.ts";

const GDT_ORIGIN = "https://hoadondientu.gdt.gov.vn";
const DEFAULT_GDT_BASE_URL = `${GDT_ORIGIN}/api`;
const GDT_TIMEOUT_MS = 20_000;
const GDT_EXPORT_TIMEOUT_MS = 30_000;
const PRIVATE_BUCKET = "erp-attachments";
const MAX_XML_BYTES = 5 * 1024 * 1024; // 5 MB theo giới hạn bucket erp-attachments
const MAX_CAPTCHA_BYTES = 2 * 1024 * 1024;
const ZIP_LIMITS = {
  maxCompressed: 10 * 1024 * 1024,
  maxTotal: 20 * 1024 * 1024,
  maxEntry: 10 * 1024 * 1024,
  maxEntries: 50,
  maxRatio: 100,
};

type GdtAction =
  | "check_connection"
  | "get_captcha"
  | "authenticate"
  | "fetch_page"
  | "download_xml"
  | "view_html";
type InvoiceDirection = "INBOUND" | "OUTBOUND";
type QueryMode = "REGULAR" | "POS_SCO";
type GdtBranch = "query" | "sco-query";
type GdtCookieJar = Record<string, string>;
type TctStatus =
  | "ORIGINAL"
  | "REPLACEMENT"
  | "ADJUSTMENT"
  | "REPLACED"
  | "ADJUSTED"
  | "CANCELLED";

interface ProxyRequestBody {
  action?: GdtAction;
  // Cookie jar tạm trên RAM của phiên hiện tại
  gdtCookies?: Record<string, unknown>;
  // authenticate / sco-query captcha
  username?: string;
  password?: string;
  ckey?: string;
  cvalue?: string;
  // fetch_page
  gdtToken?: string;
  direction?: InvoiceDirection;
  queryMode?: QueryMode;
  processStatus?: string | null;
  fromDate?: string;
  toDate?: string;
  size?: number;
  allowLargeSize?: boolean;
  state?: string | null;
  // download_xml / view_html
  nbmst?: string;
  khmshdon?: string | number;
  khhdon?: string;
  shdon?: string | number;
  invoiceDate?: string;
  isPosSco?: boolean;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function sanitizeCookieJar(raw: unknown): GdtCookieJar {
  const out: GdtCookieJar = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 50) break;
    const name = String(k || "").trim();
    const val = String(v ?? "").trim();
    if (!name || !val || /[;\r\n]/.test(name) || /[\r\n]/.test(val)) continue;
    out[name] = val;
    count += 1;
  }
  return out;
}

function formatCookieHeader(jar: GdtCookieJar): string {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function mergeCookiesFromResponse(headers: Headers, current: GdtCookieJar): GdtCookieJar {
  const next: GdtCookieJar = { ...current };
  let lines: string[] = [];

  // 1. Ưu tiên đọc X-GDT-Set-Cookie do gdt-vn-relay đóng gói base64 JSON (không bị Cloudflare/Nginx nuốt)
  const relayCookieB64 = headers.get("x-gdt-set-cookie");
  if (relayCookieB64) {
    try {
      const decoded = new TextDecoder("utf-8").decode(base64ToBytes(relayCookieB64));
      const parsed = JSON.parse(decoded);
      if (Array.isArray(parsed)) {
        lines = parsed.filter((x): x is string => typeof x === "string");
      }
    } catch {
      // fallback bên dưới
    }
  }

  // 2. Fallback đọc Set-Cookie chuẩn (khi gọi trực tiếp hoặc qua Nginx không gói header riêng)
  if (lines.length === 0) {
    const ext = headers as Headers & { getSetCookie?: () => string[] };
    lines = ext.getSetCookie?.() ?? (headers.get("set-cookie") ? [headers.get("set-cookie")!] : []);
  }

  for (const line of lines) {
    const [pair, ...attrs] = line.split(";");
    const at = pair.indexOf("=");
    if (at <= 0) continue;
    const name = pair.slice(0, at).trim();
    const value = pair.slice(at + 1).trim();
    const expired = attrs.some((x) => /^\s*max-age=0\s*$/i.test(x));
    if (!value || expired) delete next[name];
    else next[name] = value;
  }
  return next;
}

function safeUpstreamMessage(body: unknown): string {
  if (body && typeof body === "object") {
    const o = body as Record<string, unknown>;
    const msg = o.message ?? o.error;
    if (typeof msg === "string" && msg.trim().length > 0 && msg.length <= 240) {
      return msg.trim();
    }
  }
  return "";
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

// -----------------------------------------------------------------------------
// CAPTCHA SANITIZER (Whitelist SVG + kiểm tra chữ ký ảnh, kế thừa từ bbpos-tax-portal)
// -----------------------------------------------------------------------------
function safeSvgAttrs(
  raw: string,
  allowed: Set<string>,
  validate: (name: string, value: string) => boolean
): string | null {
  const attrs: string[] = [];
  const seen = new Set<string>();
  const pattern = /([A-Za-z_:][\w:.-]*)\s*=\s*(["'])(.*?)\2/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(raw))) {
    const name = match[1];
    const value = match[3];
    if (!allowed.has(name) || seen.has(name) || !validate(name, value)) return null;
    seen.add(name);
    attrs.push(`${name}="${value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`);
  }
  if (raw.replace(pattern, "").trim() || attrs.length === 0) return null;
  return attrs.join(" ");
}

function sanitizeCaptchaSvgWhitelist(svg: string): string | null {
  const utf8Len = new TextEncoder().encode(svg).byteLength;
  if (utf8Len > MAX_CAPTCHA_BYTES) return null;
  const root = svg.match(/^\s*<svg\b([^>]*)>([\s\S]*)<\/svg\s*>\s*$/i);
  if (!root) return null;
  const rootAttrs = safeSvgAttrs(
    root[1],
    new Set(["xmlns", "width", "height", "viewBox"]),
    (name, value) => {
      if (name === "xmlns") return value === "http://www.w3.org/2000/svg";
      if (name === "width" || name === "height") return /^\d+(?:\.\d+)?(?:px)?$/.test(value);
      return /^[\d.,\s+-]+$/.test(value);
    }
  );
  if (!rootAttrs) return null;

  const inner = root[2];
  const tokens = [...inner.matchAll(/<\/?path\b[^>]*>/gi)];
  if (!tokens.length || inner.replace(/<\/?path\b[^>]*>/gi, "").trim()) return null;

  let awaitingClose = false;
  const paths: string[] = [];
  for (const token of tokens) {
    const text = token[0];
    if (/^<\/path/i.test(text)) {
      if (!awaitingClose || !/^<\/path\s*>$/i.test(text)) return null;
      awaitingClose = false;
      continue;
    }
    if (awaitingClose) return null;
    const selfClosing = /\/\s*>$/.test(text);
    const attrsRaw = text.slice(5, selfClosing ? text.lastIndexOf("/") : text.lastIndexOf(">"));
    const pathAttrs = safeSvgAttrs(
      attrsRaw,
      new Set([
        "d",
        "fill",
        "stroke",
        "stroke-width",
        "stroke-linecap",
        "stroke-linejoin",
        "opacity",
        "fill-opacity",
        "stroke-opacity",
      ]),
      (name, value) => {
        if (name === "d") return value.length <= 100_000 && /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+-]+$/.test(value);
        if (name === "stroke-width") return /^\d+(?:\.\d+)?$/.test(value);
        if (name.endsWith("opacity")) return /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(value);
        if (name === "stroke-linecap") return /^(butt|round|square)$/.test(value);
        if (name === "stroke-linejoin") return /^(miter|round|bevel)$/.test(value);
        return /^(none|#[\da-f]{3,8}|[a-z]{1,20})$/i.test(value);
      }
    );
    if (!pathAttrs || !/\bd=/.test(pathAttrs)) return null;
    paths.push(`<path ${pathAttrs}/>`);
    awaitingClose = !selfClosing;
  }
  if (awaitingClose) return null;
  return `<svg ${rootAttrs}>${paths.join("")}</svg>`;
}

function normalizeCaptchaPayload(rawContent: string): { captchaSvg: string; captchaImage: string } | null {
  const raw = String(rawContent || "").trim();
  if (!raw) return null;
  const embedded = raw.match(/<img\b[^>]*\bsrc\s*=\s*(["'])(.*?)\1/i)?.[2];
  const source = embedded ?? raw;

  if (/^<svg\b/i.test(source)) {
    const cleanSvg = sanitizeCaptchaSvgWhitelist(source);
    if (!cleanSvg) return null;
    const b64 = bytesToBase64(new TextEncoder().encode(cleanSvg));
    return { captchaSvg: cleanSvg, captchaImage: `data:image/svg+xml;base64,${b64}` };
  }

  const dataUrl = source.match(/^data:image\/([\w.+-]+);base64,([\s\S]+)$/i);
  const declaredMime = dataUrl?.[1].toLowerCase();
  const encoded = (dataUrl?.[2] ?? source).replace(/\s/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!encoded || encoded.length > Math.ceil((MAX_CAPTCHA_BYTES * 4) / 3) + 8 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    return null;
  }
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(encoded);
  } catch {
    return null;
  }
  if (!bytes.length || bytes.length > MAX_CAPTCHA_BYTES) return null;

  let mime: "png" | "jpeg" | "gif" | "webp" | "svg+xml" | null = null;
  if (
    bytes.length >= 8 &&
    bytes[0] === 137 &&
    bytes[1] === 80 &&
    bytes[2] === 78 &&
    bytes[3] === 71 &&
    bytes[4] === 13 &&
    bytes[5] === 10 &&
    bytes[6] === 26 &&
    bytes[7] === 10
  ) {
    mime = "png";
  } else if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    mime = "jpeg";
  } else {
    const headAscii = new TextDecoder("latin1").decode(bytes.subarray(0, 16));
    if (headAscii.startsWith("GIF87a") || headAscii.startsWith("GIF89a")) mime = "gif";
    else if (headAscii.startsWith("RIFF") && headAscii.slice(8, 12) === "WEBP") mime = "webp";
    else {
      const headUtf8 = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 64)).trimStart();
      if (headUtf8.toLowerCase().startsWith("<svg")) mime = "svg+xml";
    }
  }
  if (!mime) return null;

  if (mime === "svg+xml") {
    const cleanSvg = sanitizeCaptchaSvgWhitelist(new TextDecoder("utf-8", { fatal: false }).decode(bytes));
    if (!cleanSvg) return null;
    return {
      captchaSvg: cleanSvg,
      captchaImage: `data:image/svg+xml;base64,${bytesToBase64(new TextEncoder().encode(cleanSvg))}`,
    };
  }
  if (declaredMime && declaredMime !== mime && !(declaredMime === "jpg" && mime === "jpeg")) {
    return null;
  }
  return {
    captchaSvg: "",
    captchaImage: `data:image/${mime};base64,${bytesToBase64(bytes)}`,
  };
}

// -----------------------------------------------------------------------------
// DATE & IDENTITY HELPERS
// -----------------------------------------------------------------------------
function toGdtDateDMY(isoDate: string): string {
  const m = String(isoDate || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) {
    throw new Error(`Ngày không đúng định dạng YYYY-MM-DD: ${isoDate}`);
  }
  return `${m[3]}/${m[2]}/${m[1]}`;
}

/** Chuẩn hóa ngày trả về từ TCT (ISO có timezone +07:00 hoặc DD/MM/YYYY) về YYYY-MM-DD. */
function normalizeDateToIso(raw: unknown, fallback = ""): string {
  const s = String(raw || "").trim();
  if (!s) return fallback || new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const ms = Date.parse(s);
    if (Number.isFinite(ms)) return new Date(ms + 7 * 3_600_000).toISOString().slice(0, 10);
  }
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const dmyMatch = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (dmyMatch) return `${dmyMatch[3]}-${dmyMatch[2].padStart(2, "0")}-${dmyMatch[1].padStart(2, "0")}`;
  return fallback || new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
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
 * Gọi Cổng TCT trực tiếp hoặc chuyển tiếp qua GDT_PROXY_URL (IP Việt Nam).
 * Tự động gửi đủ header QuanLyHoaDon 1.7.0, Cookie Jar, và retry/backoff cho 429/5xx.
 */
async function callGdtUpstream(
  pathWithQuery: string,
  options: {
    method?: "GET" | "POST";
    gdtToken?: string;
    cookies?: GdtCookieJar;
    captcha?: { ckey: string; cvalue: string } | null;
    body?: Record<string, unknown>;
    accept?: string;
    timeoutMs?: number;
    retry?: boolean;
  } = {}
): Promise<{ response: Response; cookies: GdtCookieJar }> {
  const { baseUrl, proxyUrl, proxySecret } = getGdtEndpointConfig();
  const normalizedPath = pathWithQuery.startsWith("/") ? pathWithQuery : `/${pathWithQuery}`;
  const targetUrl = proxyUrl ? `${proxyUrl}${normalizedPath}` : `${baseUrl}${normalizedPath}`;
  const method = options.method || "GET";
  const canRetry = options.retry ?? (method === "GET" && !options.captcha);
  const maxAttempts = canRetry ? 3 : 1;
  const timeoutMs = options.timeoutMs ?? GDT_TIMEOUT_MS;
  let currentCookies: GdtCookieJar = { ...(options.cookies ?? {}) };

  let lastError: unknown = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const headers: Record<string, string> = {
      Accept: options.accept || "application/json, text/plain, */*",
      "Accept-Language": "vi",
      Origin: GDT_ORIGIN,
      Referer: `${GDT_ORIGIN}/`,
      "End-Point": "/tra-cuu/tra-cuu-hoa-don",
      "request-id": crypto.randomUUID(),
    };

    if (options.body) {
      headers["Content-Type"] = "application/json";
    }
    if (options.gdtToken) {
      headers["Authorization"] = `Bearer ${options.gdtToken}`;
    }
    const cookieStr = formatCookieHeader(currentCookies);
    if (cookieStr) {
      if (proxyUrl) headers["X-GDT-Cookie"] = cookieStr;
      else headers["Cookie"] = cookieStr;
    }
    if (options.captcha?.ckey && options.captcha?.cvalue) {
      headers["ckey"] = options.captcha.ckey;
      headers["cvalue"] = options.captcha.cvalue;
    }
    if (proxyUrl) {
      headers["X-GDT-Target-Base"] = baseUrl;
      if (proxySecret) {
        headers["X-Proxy-Secret"] = proxySecret;
      }
    }

    let response: Response;
    try {
      response = await fetch(targetUrl, {
        method,
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      lastError = err;
      if (attempt + 1 < maxAttempts) {
        await wait(Math.min(4000, 1000 * 2 ** attempt));
        continue;
      }
      throw err;
    }

    currentCookies = mergeCookiesFromResponse(response.headers, currentCookies);

    // Retry có kiểm soát khi CQT trả 429 hoặc 5xx (trừ khi response báo thiếu ckey)
    if ((response.status === 429 || response.status >= 500) && attempt + 1 < maxAttempts && canRetry) {
      const errBody = await response.clone().json().catch(() => null);
      const errMsg = safeUpstreamMessage(errBody);
      if (errMsg && /\bckey\b/i.test(errMsg)) {
        return { response, cookies: currentCookies };
      }
      const retryHeader = Number(response.headers.get("retry-after"));
      const delayMs =
        Number.isFinite(retryHeader) && retryHeader > 0
          ? Math.min(8000, retryHeader * 1000)
          : Math.min(4000, 1000 * 2 ** attempt);
      await wait(delayMs);
      continue;
    }

    return { response, cookies: currentCookies };
  }

  throw lastError ?? new Error("GDT upstream request failed");
}

// -----------------------------------------------------------------------------
// BVMT & DETAIL ITEM NORMALIZATION (giữ nguyên đặc thù xăng dầu Hà Sơn Petro)
// -----------------------------------------------------------------------------
function extractEnvTaxFromTctRecord(rec: Record<string, unknown>): number {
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

// -----------------------------------------------------------------------------
// SAFE ZIP, XXE GUARD, IDENTITY CHECK & INLINE ZIP HTML (từ bbpos-tax-portal)
// -----------------------------------------------------------------------------
type ZipEntry = { name: string; bytes: Uint8Array };

function isZipBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07) &&
    (bytes[3] === 0x04 || bytes[3] === 0x06 || bytes[3] === 0x08)
  );
}

function safeUnzip(zip: Uint8Array): ZipEntry[] {
  if (zip.length > ZIP_LIMITS.maxCompressed) {
    throw new Error("Tệp ZIP từ CQT vượt giới hạn kích thước cho phép.");
  }
  let total = 0;
  let count = 0;
  let rejected: string | null = null;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zip, {
      filter: (f) => {
        if (f.name.endsWith("/")) return false;
        if (f.name.includes("..") || f.name.startsWith("/") || f.name.includes("\\")) {
          rejected ??= "ZIP chứa đường dẫn không hợp lệ.";
          return false;
        }
        count += 1;
        total += f.originalSize;
        if (count > ZIP_LIMITS.maxEntries) rejected ??= "ZIP chứa quá nhiều tệp.";
        if (f.originalSize > ZIP_LIMITS.maxEntry || total > ZIP_LIMITS.maxTotal) {
          rejected ??= "ZIP giải nén vượt giới hạn (nghi zip bomb).";
        }
        if (f.size > 0 && f.originalSize / f.size > ZIP_LIMITS.maxRatio) {
          rejected ??= "ZIP có tỉ lệ nén bất thường (nghi zip bomb).";
        }
        return !rejected;
      },
    });
  } catch {
    throw new Error("ZIP hỏng hoặc không đọc được.");
  }
  if (rejected) throw new Error(rejected);
  const entries = Object.entries(files).map(([name, bytes]) => ({ name, bytes }));
  const actualTotal = entries.reduce((sum, e) => sum + e.bytes.length, 0);
  if (actualTotal > ZIP_LIMITS.maxTotal) {
    throw new Error("ZIP giải nén vượt giới hạn thực tế (nghi zip bomb).");
  }
  return entries;
}

function assertSafeXml(xmlText: string) {
  if (/<!DOCTYPE/i.test(xmlText) || /<!ENTITY/i.test(xmlText)) {
    throw new Error("XML chứa DOCTYPE/ENTITY — bị từ chối vì lý do an toàn (XXE).");
  }
}

function decodeUtf8NoBom(bytes: Uint8Array): string {
  const s = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

function readXmlTagValue(xml: string, tag: string): string {
  const re = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[A-Za-z_][\\w.-]*:)?${tag}>`, "i");
  const m = xml.match(re);
  return m ? m[1].replace(/<[^>]+>/g, "").trim() : "";
}

function splitSeries(raw: string): { form: string | null; symbol: string } {
  const s = raw.trim().toUpperCase();
  const m = s.match(/^(\d{1,2})([A-Z]\d{2}[A-Z0-9]+)$/);
  return m ? { form: m[1], symbol: m[2] } : { form: null, symbol: s };
}

function verifyXmlIdentity(
  xmlText: string,
  expected: { nbmst: string; khhdon: string; shdon: string }
): "IDENTITY_MATCH" | "IDENTITY_MISMATCH" | "UNVERIFIED" {
  const nbanMatch = xmlText.match(/<(?:[A-Za-z_][\w.-]*:)?NBan(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?NBan>/i);
  const sellerTax = nbanMatch ? readXmlTagValue(nbanMatch[1], "MST").replace(/\s/g, "").toUpperCase() : "";
  const series = readXmlTagValue(xmlText, "KHHDon");
  const invoiceNo = readXmlTagValue(xmlText, "SHDon");
  if (!sellerTax || !series || !invoiceNo) return "UNVERIFIED";

  const normNo = (v: string) => v.trim().replace(/^0+(?=\d)/, "");
  const normTax = (v: string) => v.replace(/\s/g, "").toUpperCase();
  const sa = splitSeries(series);
  const sb = splitSeries(expected.khhdon);
  const formOk = sa.form === null || sb.form === null || sa.form === sb.form;
  const ok =
    normTax(sellerTax) === normTax(expected.nbmst) &&
    sa.symbol === sb.symbol &&
    formOk &&
    normNo(invoiceNo) === normNo(expected.shdon);
  return ok ? "IDENTITY_MATCH" : "IDENTITY_MISMATCH";
}

function extractItemsFromXmlLight(xmlText: string): Array<Record<string, unknown>> {
  const items: Array<Record<string, unknown>> = [];
  const blockRe = /<(?:[A-Za-z_][\w.-]*:)?HHDVu(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?HHDVu>/gi;
  const readTag = (snippet: string, tag: string): string => {
    const re = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[A-Za-z_][\\w.-]*:)?${tag}>`, "i");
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

function extractXmlFromArchiveOrRaw(
  bytes: Uint8Array
): { xmlBytes: Uint8Array; xmlText: string; hasHtmlView: boolean } | null {
  if (isZipBytes(bytes)) {
    const entries = safeUnzip(bytes);
    const hasHtmlView = entries.some((e) => /\.html?$/i.test(e.name) && e.bytes.length > 0);
    const xmlCandidates = entries
      .filter((e) => e.name.toLowerCase().endsWith(".xml") && e.bytes.length > 0)
      .sort((a, b) => {
        const aPref = a.name.toLowerCase().includes("invoice") ? 1 : 0;
        const bPref = b.name.toLowerCase().includes("invoice") ? 1 : 0;
        if (aPref !== bPref) return bPref - aPref;
        return b.bytes.length - a.bytes.length;
      });
    if (xmlCandidates.length === 0) return null;
    const xmlBytes = xmlCandidates[0].bytes;
    const xmlText = decodeUtf8NoBom(xmlBytes);
    assertSafeXml(xmlText);
    return { xmlBytes, xmlText, hasHtmlView };
  }

  const text = decodeUtf8NoBom(bytes);
  if (text.includes("<HDon") || text.includes("<DLHDon") || text.trim().startsWith("<?xml")) {
    assertSafeXml(text);
    return { xmlBytes: bytes, xmlText: text, hasHtmlView: false };
  }
  return null;
}

const ASSET_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
};

function inlineZipHtml(entries: ZipEntry[]): string {
  const norm = (n: string) => n.trim().replace(/^\.\//, "").replace(/[?#].*$/, "").toLowerCase();
  const byName = new Map(entries.map((e) => [norm(e.name), e]));
  const htmlEntry = entries.find((e) => /\.html?$/i.test(e.name));
  if (!htmlEntry) throw new Error("Gói ZIP CQT không có tệp HTML bản thể hiện.");

  const find = (ref: string) =>
    /^(data:|https?:|\/\/|[a-z]+:)/i.test(ref.trim()) ? undefined : byName.get(norm(ref));
  const safeInline = (code: string, tag: "script" | "style") =>
    code.replace(new RegExp(`</${tag}`, "gi"), `<\\/${tag}`);
  const dataUri = (e: ZipEntry) => {
    const ext = (e.name.split(".").pop() ?? "").toLowerCase();
    const mime = ASSET_MIME[ext];
    return mime ? `data:${mime};base64,${bytesToBase64(e.bytes)}` : null;
  };

  let out = decodeUtf8NoBom(htmlEntry.bytes);
  out = out.replace(/<script\b[^>]*?\bsrc\s*=\s*(["'])([^"']+)\1[^>]*>\s*<\/script>/gi, (_m, _q, src: string) => {
    const e = find(src);
    return e ? `<script>${safeInline(decodeUtf8NoBom(e.bytes), "script")}</script>` : "";
  });
  out = out.replace(/<link\b[^>]*>/gi, (tag) => {
    const href = /href\s*=\s*(["'])([^"']+)\1/i.exec(tag)?.[2];
    const e = href && /stylesheet/i.test(tag) ? find(href) : undefined;
    return e ? `<style>${safeInline(decodeUtf8NoBom(e.bytes), "style")}</style>` : "";
  });
  const toUri = (ref: string) => {
    const e = find(ref);
    return (e && dataUri(e)) || "";
  };
  out = out.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (_m, _q, ref: string) =>
    /^data:/i.test(ref) ? _m : `url("${toUri(ref)}")`
  );
  out = out.replace(/(<img\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2/gi, (_m, pre: string, q: string, ref: string) =>
    /^data:/i.test(ref) ? _m : `${pre}${q}${toUri(ref)}${q}`
  );
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:">`;
  const light = `<meta name="color-scheme" content="light"><style>:root{color-scheme:light}html{background:#fff;color:#000}</style>`;
  return /<head[^>]*>/i.test(out)
    ? out.replace(/<head[^>]*>/i, (h) => `${h}${csp}${light}`)
    : `${csp}${light}${out}`;
}

// =============================================================================
// MAIN HANDLER
// =============================================================================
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

  // 2. Bảo mật bắt buộc: JWT + ACTIVE + RBAC (DIRECTOR/ACCOUNTANT) + Rate Limit 120 req/phút
  const security = await enforceEdgeSecurity(req, corsHeaders, {
    functionName: "gdt-invoice-proxy",
    allowedRoles: ["DIRECTOR", "ACCOUNTANT"],
    maxRequestsPerMinute: 120,
  });
  if (!security.ok && security.response) {
    return security.response;
  }

  const userAuthHeader = req.headers.get("Authorization") || "";
  const body: ProxyRequestBody = await req.json().catch(() => ({}));
  const action = body.action;
  const incomingCookies = sanitizeCookieJar(body.gdtCookies);

  try {
    // -------------------------------------------------------------------------
    // ACTION 0: check_connection — Chẩn đoán nhanh Relay IP VN & Cổng CQT
    // -------------------------------------------------------------------------
    if (action === "check_connection") {
      const { proxyUrl, proxySecret } = getGdtEndpointConfig();
      if (proxyUrl) {
        try {
          const probe = await fetch(`${proxyUrl}/health/gdt`, {
            method: "GET",
            headers: proxySecret ? { "X-Proxy-Secret": proxySecret } : {},
            signal: AbortSignal.timeout(GDT_TIMEOUT_MS),
          });
          const data = await probe.json().catch(() => ({}));
          if (!probe.ok) {
            return jsonResp({
              ok: false,
              mode: "RELAY",
              errorCode: probe.status === 401 ? "RELAY_UNAUTHORIZED" : "RELAY_ERROR",
              error:
                probe.status === 401
                  ? "Sai GDT_PROXY_SECRET giữa Supabase Secrets và Relay IP Việt Nam."
                  : `Relay IP Việt Nam trả mã HTTP ${probe.status}.`,
              diagnostic: data,
            });
          }
          return jsonResp({
            ok: Boolean(data?.ok),
            mode: "RELAY",
            errorCode: data?.ok ? null : "GDT_WAF_BLOCKED",
            error: data?.ok
              ? null
              : `Relay đã chạy nhưng Cổng CQT chặn hoặc trả phản hồi lạ (HTTP ${data?.status ?? "?"}, ${data?.contentType || "non-json"}).`,
            diagnostic: data,
          });
        } catch {
          return jsonResp({
            ok: false,
            mode: "RELAY",
            errorCode: "RELAY_UNREACHABLE",
            error:
              "Không gọi được GDT_PROXY_URL (Relay IP Việt Nam đang tắt, tunnel hết hạn, hoặc bị tường lửa chặn).",
          });
        }
      }

      // Chế độ gọi trực tiếp (không có GDT_PROXY_URL)
      try {
        const { response: res, cookies } = await callGdtUpstream("/captcha", { method: "GET", retry: false });
        const ct = res.headers.get("content-type") || "";
        const ok = res.ok && ct.includes("json");
        return jsonResp({
          ok,
          mode: "DIRECT",
          errorCode: ok ? null : "GDT_WAF_BLOCKED",
          error: ok
            ? null
            : `Gọi trực tiếp từ Supabase Edge (IP quốc tế) bị Cổng CQT từ chối (HTTP ${res.status}). Hãy bật Relay IP Việt Nam (GDT_PROXY_URL).`,
          diagnostic: { status: res.status, contentType: ct, cookieCount: Object.keys(cookies).length },
        });
      } catch {
        return jsonResp({
          ok: false,
          mode: "DIRECT",
          errorCode: "GDT_UNREACHABLE",
          error:
            "Không kết nối được Cổng CQT trực tiếp từ Supabase Edge (timeout/chặn IP quốc tế). Hãy bật Relay IP Việt Nam (GDT_PROXY_URL).",
        });
      }
    }

    // -------------------------------------------------------------------------
    // ACTION 1: get_captcha
    // -------------------------------------------------------------------------
    if (action === "get_captcha") {
      let res: Response;
      let cookies: GdtCookieJar = {};
      try {
        const r = await callGdtUpstream("/captcha", { method: "GET", retry: true });
        res = r.response;
        cookies = r.cookies;
      } catch {
        const { proxyUrl } = getGdtEndpointConfig();
        return jsonResp({
          ok: false,
          errorCode: "GDT_UNREACHABLE",
          error: proxyUrl
            ? "Không kết nối được tới Relay IP Việt Nam (GDT_PROXY_URL) hoặc Cổng CQT bị timeout. Kiểm tra lại cửa sổ Relay / Tunnel."
            : "Không thể kết nối Cổng Hóa đơn điện tử TCT (IP quốc tế của Supabase bị chặn). Hãy bật Relay IP Việt Nam (GDT_PROXY_URL) hoặc dùng nhập XML/ZIP.",
        });
      }

      const ct = res.headers.get("content-type") || "";
      if (res.status === 401 && getGdtEndpointConfig().proxyUrl) {
        return jsonResp({
          ok: false,
          errorCode: "RELAY_UNAUTHORIZED",
          error: "Sai khóa bí mật GDT_PROXY_SECRET giữa Supabase Secrets và máy chạy Relay IP Việt Nam.",
        });
      }
      if (!res.ok || !ct.includes("json")) {
        const isWaf = res.status === 403 || ct.includes("text/html");
        return jsonResp({
          ok: false,
          errorCode: isWaf ? "GDT_WAF_BLOCKED" : "GDT_UNREACHABLE",
          error: isWaf
            ? `Cổng CQT hoặc tường lửa chặn yêu cầu (HTTP ${res.status}, ${ct || "không phải JSON"}). Hãy kiểm tra Relay IP Việt Nam.`
            : `Cổng TCT trả mã HTTP ${res.status} khi lấy Captcha.`,
        });
      }

      const data = await res.json().catch(() => ({}));
      const ckey = String(data?.key || data?.ckey || "").trim();
      const rawContent = String(data?.content || data?.image || data?.captchaSvg || "").trim();
      const normalized = normalizeCaptchaPayload(rawContent);

      if (!ckey || !normalized) {
        return jsonResp({
          ok: false,
          errorCode: "BAD_CAPTCHA",
          error: "Phản hồi ảnh Captcha từ Cổng TCT không đúng định dạng an toàn.",
        });
      }

      return jsonResp({
        ok: true,
        ckey,
        captchaSvg: normalized.captchaSvg,
        captchaImage: normalized.captchaImage,
        gdtCookies: cookies,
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
      let cookies: GdtCookieJar = incomingCookies;
      try {
        const r = await callGdtUpstream("/security-taxpayer/authenticate", {
          method: "POST",
          cookies: incomingCookies,
          body: { username, password, ckey, cvalue },
          retry: false,
        });
        res = r.response;
        cookies = r.cookies;
      } catch {
        return jsonResp({
          ok: false,
          errorCode: "GDT_UNREACHABLE",
          error: "Không thể kết nối Cổng TCT để đăng nhập (timeout).",
        });
      }

      const ct = res.headers.get("content-type") || "";
      if (!ct.includes("json")) {
        return jsonResp({
          ok: false,
          errorCode: "GDT_WAF_BLOCKED",
          error: `Phản hồi đăng nhập CQT không phải JSON (HTTP ${res.status}) — có thể bị tường lửa chặn hoặc relay chưa cập nhật bản mới.`,
        });
      }

      const data = await res.json().catch(() => ({}));
      const gdtToken = String(data?.token || data?.access_token || "").trim();

      if (res.ok && gdtToken) {
        return jsonResp({
          ok: true,
          gdtToken,
          gdtCookies: cookies,
          expiresHintSec: 1800,
        });
      }

      const upstreamMsg = safeUpstreamMessage(data);
      const lowerMsg = upstreamMsg.toLowerCase();
      if (
        lowerMsg.includes("captcha") ||
        lowerMsg.includes("mã xác thực") ||
        lowerMsg.includes("ma xac thuc") ||
        lowerMsg.includes("cvalue") ||
        lowerMsg.includes("ckey")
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
      const processStatus = body.processStatus != null && String(body.processStatus).trim()
        ? String(body.processStatus).trim()
        : null;
      const fromDate = String(body.fromDate || "").trim();
      const toDate = String(body.toDate || "").trim();
      const maxPageSize = queryMode === "POS_SCO" && body.allowLargeSize ? 500 : 50;
      const safeSize = Math.min(maxPageSize, Math.max(1, Number(body.size) || 50));
      const state = body.state ? String(body.state).trim() : "";
      const scoCaptcha =
        body.ckey && body.cvalue
          ? { ckey: String(body.ckey).trim(), cvalue: String(body.cvalue).trim() }
          : null;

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
      const searchParts = [`tdlap=ge=${dmyFrom}T00:00:00`, `tdlap=le=${dmyTo}T23:59:59`];
      if (processStatus) {
        searchParts.push(`ttxly==${processStatus}`);
      }
      const searchRsql = searchParts.join(";");

      const branch: GdtBranch = queryMode === "POS_SCO" ? "sco-query" : "query";
      const endpoint = `/${branch}/invoices/${direction === "OUTBOUND" ? "sold" : "purchase"}`;

      const params = new URLSearchParams({
        sort: "tdlap:asc",
        size: String(safeSize),
        search: searchRsql,
      });
      if (state) {
        params.set("state", state);
      }
      if (scoCaptcha) {
        params.set("ckey", scoCaptcha.ckey);
        params.set("cvalue", scoCaptcha.cvalue);
      }

      let res: Response;
      let cookies: GdtCookieJar = incomingCookies;
      try {
        const r = await callGdtUpstream(`${endpoint}?${params.toString()}`, {
          method: "GET",
          gdtToken,
          cookies: incomingCookies,
          captcha: scoCaptcha,
          retry: !scoCaptcha,
        });
        res = r.response;
        cookies = r.cookies;
      } catch {
        return jsonResp({
          ok: false,
          errorCode: "GDT_UNREACHABLE",
          gdtCookies: cookies,
          error: "Mất kết nối hoặc timeout khi tải danh sách hóa đơn từ Cổng TCT.",
        });
      }

      if (res.status === 401 || res.status === 403) {
        // 401/403 KÈM captcha trên sco-query: CQT từ chối mã CAPTCHA 1 lần, không chắc là hết phiên đăng nhập
        if (queryMode === "POS_SCO" && scoCaptcha) {
          return jsonResp({
            ok: false,
            errorCode: "CAPTCHA_REJECTED",
            captchaRejected: true,
            captchaRequired: true,
            tokenExpired: false,
            gdtCookies: cookies,
            error:
              "Cổng CQT từ chối mã CAPTCHA cho nhánh máy tính tiền (sai, hết hạn hoặc đã dùng). Nhập CAPTCHA mới để kéo tiếp.",
          });
        }
        return jsonResp({
          ok: false,
          errorCode: "GDT_TOKEN_EXPIRED",
          tokenExpired: true,
          gdtCookies: cookies,
          error: "Phiên đăng nhập Cổng TCT đã hết hạn. Vui lòng nhập lại Captcha để tiếp tục kéo phần còn lại.",
        });
      }

      if (res.status === 404) {
        return jsonResp({
          ok: false,
          errorCode: "BRANCH_UNAVAILABLE",
          gdtCookies: cookies,
          error: `Cổng CQT không hỗ trợ nhánh ${branch} cho chiều ${direction} (404).`,
        });
      }

      if (!res.ok) {
        const errBody = await res.clone().json().catch(() => null);
        const errMsg = safeUpstreamMessage(errBody);
        if (errMsg && /\bckey\b/i.test(errMsg)) {
          return jsonResp({
            ok: false,
            errorCode: "CAPTCHA_REQUIRED",
            captchaRequired: true,
            gdtCookies: cookies,
            error: "Nhánh hóa đơn máy tính tiền (sco-query) yêu cầu nhập mã CAPTCHA riêng từ Cổng CQT.",
          });
        }
        if (res.status === 429) {
          return jsonResp({
            ok: false,
            errorCode: "RATE_LIMITED",
            gdtCookies: cookies,
            error: "Cổng CQT đang giới hạn tần suất (HTTP 429). Hãy đợi vài giây rồi bấm Tiếp tục.",
          });
        }
        return jsonResp({
          ok: false,
          errorCode: "GDT_UNREACHABLE",
          gdtCookies: cookies,
          error: errMsg
            ? `Cổng TCT trả lỗi (HTTP ${res.status}): ${errMsg}`
            : `Cổng TCT trả mã HTTP ${res.status} khi truy vấn danh sách hóa đơn.`,
        });
      }

      const ct = res.headers.get("content-type") || "";
      if (!ct.includes("json")) {
        return jsonResp({
          ok: false,
          errorCode: "GDT_WAF_BLOCKED",
          gdtCookies: cookies,
          error: `Cổng TCT trả về ${ct || "nội dung không phải JSON"} (nghi bị tường lửa chặn).`,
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
            is_pos_sco: queryMode === "POS_SCO" || String(row.ttxly ?? "") === "8",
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
              gdt_branch: branch,
            },
          };
        })
        .filter(Boolean);

      const totalRaw = payload?.total ?? payload?.totalItems ?? payload?.totalRecords ?? payload?.totalElements;
      const total = totalRaw != null && Number.isFinite(Number(totalRaw)) ? Number(totalRaw) : null;

      return jsonResp({
        ok: true,
        direction,
        queryMode,
        processStatus,
        items: normalized,
        rawCount: rawDatas.length,
        nextState: typeof payload?.state === "string" && payload.state ? payload.state : null,
        total,
        gdtCookies: cookies,
      });
    }

    // -------------------------------------------------------------------------
    // ACTION 4: download_xml (có fallback nhánh query <-> sco-query + safeUnzip + XXE + đối chiếu định danh)
    // -------------------------------------------------------------------------
    if (action === "download_xml") {
      const gdtToken = String(body.gdtToken || "").trim();
      const nbmst = String(body.nbmst || "").trim();
      const khmshdon = String(body.khmshdon ?? "1").trim() || "1";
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

      const queryParams = new URLSearchParams({ nbmst, khmshdon, khhdon, shdon });
      const branches: GdtBranch[] = isPosSco ? ["sco-query", "query"] : ["query", "sco-query"];

      let cookies: GdtCookieJar = incomingCookies;
      let xmlResult: { xmlBytes: Uint8Array; xmlText: string; hasHtmlView: boolean } | null = null;
      let tokenExpiredHit = false;

      // Bước 1: Thử tải export-xml trên nhánh chính rồi fallback nhánh phụ
      for (const branch of branches) {
        try {
          const r = await callGdtUpstream(`/${branch}/invoices/export-xml?${queryParams.toString()}`, {
            method: "GET",
            gdtToken,
            cookies,
            accept: "application/zip, application/xml, text/xml, application/octet-stream, */*",
            timeoutMs: GDT_EXPORT_TIMEOUT_MS,
            retry: false,
          });
          cookies = r.cookies;
          if (r.response.status === 401 || r.response.status === 403) {
            tokenExpiredHit = true;
            break;
          }
          const ct = r.response.headers.get("content-type") || "";
          if (r.response.ok && !ct.includes("json")) {
            const buf = new Uint8Array(await r.response.arrayBuffer());
            if (buf.length > 0 && buf.length <= ZIP_LIMITS.maxCompressed) {
              xmlResult = extractXmlFromArchiveOrRaw(buf);
              if (xmlResult) break;
            }
          }
        } catch {
          // Thử nhánh tiếp theo hoặc fallback /detail
        }
      }

      if (tokenExpiredHit) {
        return jsonResp({
          ok: false,
          errorCode: "GDT_TOKEN_EXPIRED",
          tokenExpired: true,
          gdtCookies: cookies,
          error: "Phiên đăng nhập Cổng TCT đã hết hạn khi tải XML.",
        });
      }

      if (xmlResult) {
        if (xmlResult.xmlBytes.byteLength > MAX_XML_BYTES) {
          return jsonResp(
            { ok: false, errorCode: "FILE_TOO_LARGE", gdtCookies: cookies, error: "File XML vượt quá giới hạn 5 MB." },
            413
          );
        }

        const identityStatus = verifyXmlIdentity(xmlResult.xmlText, { nbmst, khhdon, shdon });
        if (identityStatus === "IDENTITY_MISMATCH") {
          return jsonResp(
            {
              ok: false,
              errorCode: "XML_IDENTITY_MISMATCH",
              gdtCookies: cookies,
              error: `XML tải về từ CQT không khớp định danh hóa đơn ${nbmst}/${khhdon}/${shdon}.`,
            },
            422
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
              gdtCookies: cookies,
              error: `Không thể lưu file XML vào Private Storage: ${uploadError.message}`,
            },
            500
          );
        }

        const items = extractItemsFromXmlLight(xmlResult.xmlText);
        return jsonResp({
          ok: true,
          source: "XML",
          identityStatus,
          hasHtmlView: xmlResult.hasHtmlView,
          xmlStoragePath: uploadData?.path || storagePath,
          xmlText: xmlResult.xmlText,
          items,
          gdtCookies: cookies,
        });
      }

      // Bước 2: Fallback /detail trên nhánh chính rồi nhánh phụ
      let detailItems: Array<Record<string, unknown>> | null = null;
      let detailEnvTax = 0;
      let detailRawObj: Record<string, unknown> | null = null;
      let lastDetailStatus = 0;
      for (const branch of branches) {
        try {
          const r = await callGdtUpstream(`/${branch}/invoices/detail?${queryParams.toString()}`, {
            method: "GET",
            gdtToken,
            cookies,
            retry: true,
          });
          cookies = r.cookies;
          lastDetailStatus = r.response.status;
          if (r.response.status === 401 || r.response.status === 403) {
            return jsonResp({
              ok: false,
              errorCode: "GDT_TOKEN_EXPIRED",
              tokenExpired: true,
              gdtCookies: cookies,
              error: "Phiên đăng nhập Cổng TCT đã hết hạn khi lấy chi tiết hóa đơn.",
            });
          }
          if (r.response.ok && (r.response.headers.get("content-type") || "").includes("json")) {
            const detailData = (await r.response.json().catch(() => ({}))) as Record<string, unknown>;
            const items = normalizeDetailItems(detailData?.hdhhdvu);
            if (items.length > 0 || detailItems === null) {
              detailItems = items;
              detailRawObj = detailData;
              detailEnvTax = extractEnvTaxFromTctRecord(detailData);
            }
            if (items.length > 0) break;
          }
        } catch {
          // thử nhánh tiếp theo
        }
      }

      if (detailItems === null) {
        return jsonResp({
          ok: false,
          errorCode: "GDT_DETAIL_UNAVAILABLE",
          gdtCookies: cookies,
          error: `Không thể tải XML lẫn chi tiết hóa đơn từ Cổng TCT (HTTP ${lastDetailStatus || "network"}).`,
        });
      }

      return jsonResp({
        ok: true,
        source: "DETAIL_FALLBACK",
        xmlStoragePath: null,
        items: detailItems,
        envTaxAmount: detailEnvTax,
        buyerName: String(detailRawObj?.nmten || detailRawObj?.nmtnmua || "").trim() || null,
        buyerTaxCode: String(detailRawObj?.nmmst || "").trim() || null,
        lookupCode: String(detailRawObj?.mhdon || "").trim() || null,
        gdtCookies: cookies,
      });
    }

    // -------------------------------------------------------------------------
    // ACTION 5: view_html — Bản thể hiện HTML chính chủ CQT từ gói ZIP (không lưu DB)
    // -------------------------------------------------------------------------
    if (action === "view_html") {
      const gdtToken = String(body.gdtToken || "").trim();
      const nbmst = String(body.nbmst || "").trim();
      const khmshdon = String(body.khmshdon ?? "1").trim() || "1";
      const khhdon = String(body.khhdon || "").trim();
      const shdon = String(body.shdon ?? "").trim();
      const isPosSco = Boolean(body.isPosSco);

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

      const queryParams = new URLSearchParams({ nbmst, khmshdon, khhdon, shdon });
      const branches: GdtBranch[] = isPosSco ? ["sco-query", "query"] : ["query", "sco-query"];
      let cookies: GdtCookieJar = incomingCookies;

      for (const branch of branches) {
        try {
          const r = await callGdtUpstream(`/${branch}/invoices/export-xml?${queryParams.toString()}`, {
            method: "GET",
            gdtToken,
            cookies,
            accept: "application/zip, application/octet-stream, */*",
            timeoutMs: GDT_EXPORT_TIMEOUT_MS,
            retry: false,
          });
          cookies = r.cookies;
          if (r.response.status === 401 || r.response.status === 403) {
            return jsonResp({
              ok: false,
              errorCode: "GDT_TOKEN_EXPIRED",
              tokenExpired: true,
              gdtCookies: cookies,
              error: "Phiên đăng nhập Cổng TCT đã hết hạn.",
            });
          }
          const ct = r.response.headers.get("content-type") || "";
          if (r.response.ok && !ct.includes("json")) {
            const buf = new Uint8Array(await r.response.arrayBuffer());
            if (isZipBytes(buf)) {
              const html = inlineZipHtml(safeUnzip(buf));
              return jsonResp({ ok: true, html, branch, gdtCookies: cookies });
            }
          }
        } catch {
          // thử nhánh tiếp theo
        }
      }

      return jsonResp({
        ok: false,
        errorCode: "HTML_UNAVAILABLE",
        gdtCookies: cookies,
        error: "Cổng CQT không trả gói ZIP chứa bản thể hiện HTML cho hóa đơn này.",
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
