// Supabase Edge Function: ai-market-proxy
// 1) FETCH_MARKET_INTEL: Đồng bộ giá dầu thế giới (Yahoo Finance), tỷ giá VCB bán ra và dự báo thị trường
// 2) AI Proxy: Proxy phía server cho Gemini AI Market Analysis (không lộ GEMINI_API_KEY về client)
// Bảo mật: JWT + user_profiles ACTIVE + CORS whitelist ALLOWED_ORIGINS (không dùng '*' ở prod)
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { buildWhitelistCorsHeaders, enforceEdgeSecurity } from "../_shared/security.ts";

const SAFE_GEMINI_MODEL_REGEX = /^gemini-[a-z0-9.-]+$/i;
const MAX_FALLBACK_MODELS = 4;
const DEFAULT_FALLBACK_SEQUENCE = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.7-flash",
  "gemini-3.8-flash",
];
const PER_MODEL_TIMEOUT_MS = 16000;
const MIN_ATTEMPT_BUDGET_MS = 4000;
const TOTAL_TIMEOUT_BUDGET_MS = 52000;

function isValidGeminiModel(modelName: string): boolean {
  const clean = String(modelName || "").trim();
  return Boolean(clean && clean.length <= 80 && !clean.includes("..") && SAFE_GEMINI_MODEL_REGEX.test(clean));
}

const RAW_ENV_GEMINI_MODEL = (Deno.env.get("GEMINI_MODEL") || "").trim() || "gemini-3.7-flash";
const DEFAULT_MODEL = isValidGeminiModel(RAW_ENV_GEMINI_MODEL) ? RAW_ENV_GEMINI_MODEL : "gemini-3.7-flash";

function resolveGeminiModel(requested?: unknown): string {
  const candidate = String(requested || "").trim();
  return isValidGeminiModel(candidate) ? candidate : DEFAULT_MODEL;
}

function buildModelFallbackChain(requested?: unknown): string[] {
  const primaryModel = resolveGeminiModel(requested);
  const envFallbacks = String(Deno.env.get("GEMINI_FALLBACK_MODELS") || "")
    .split(",")
    .map((m) => m.trim())
    .filter((m) => isValidGeminiModel(m));

  const seen = new Set<string>();
  const chain: string[] = [];
  for (const model of [primaryModel, ...envFallbacks, ...DEFAULT_FALLBACK_SEQUENCE]) {
    if (isValidGeminiModel(model) && !seen.has(model)) {
      seen.add(model);
      chain.push(model);
      if (chain.length >= MAX_FALLBACK_MODELS) break;
    }
  }
  return chain;
}

const DEFAULT_GCS_VISION_PROMPT = `Đọc ảnh bảng tin MOPS & Giá Cơ Sở (GCS) xăng dầu, trả về JSON thuần (không markdown):
{"bulletin_date":"YYYY-MM-DD","forecast_thu_date":"YYYY-MM-DD","mops":{"mg95":{"price":0,"change":0},"mg92":{"price":0,"change":0},"do_500ppm":{"price":0,"change":0},"do_10ppm":{"price":0,"change":0},"vcb_transfer":{"price":25490,"change":0},"vcb_sell":{"price":25900,"change":0},"wti":{"price":0,"change":0},"brent":{"price":0,"change":0},"e100_price":0},"gcs_rows":{"RON95-E10":{"gcs_06":0,"gnk_today":0,"forecast_profit_loss":0},"RON92-E5":{"gcs_06":0,"gnk_today":0,"forecast_profit_loss":0},"DO-005S":{"gcs_06":0,"gnk_today":0,"forecast_profit_loss":0},"DO-0001S":{"gcs_06":0,"gnk_today":0,"forecast_profit_loss":0}}}
Quy ước: LỜI/dương ghi dương, LỖ/ngoặc ghi âm; nếu chỉ có 1 dòng DO thì điền cho cả DO-005S và DO-0001S.`;

const MAX_PRICE_NOTICE_BYTES = 10 * 1024 * 1024;

const DEFAULT_PRICE_NOTICE_PROMPT = `Đọc công văn/bảng giá/tin Zalo điều hành giá bán lẻ xăng dầu Việt Nam, trả về JSON thuần (không markdown):
{"dispatchNumber":"VD 9846/BCT-TTTN","effectiveTime":"15:00","effectiveDate":"YYYY-MM-DD","items":[{"item_code":"RON95_III","item_name":"Tên đúng trên công văn","region1":0,"region2":null,"oldRegion1":null,"deltaRegion1":null}]}
Phân biệt chính xác từng mặt hàng (không gộp Xăng E10 với Xăng E5, không gộp Xăng RON95-III với Xăng E10):
- "RON95_III": Xăng RON 95-III / RON95-III / Xăng RON 95 Mức 3 (KHÔNG phải E10, KHÔNG phải Mức 5)
- "RON95-M5": Xăng RON 95-V / RON95-V / Xăng RON 95 Mức 5 (KHÔNG phải E10)
- "RON95-E10-M3": Xăng sinh học E10 RON95-III / Xăng E10 RON95 Mức 3 / Xăng E10
- "RON95-E10-V": Xăng sinh học E10 RON95-V / Xăng E10 RON95 Mức 5
- "RON92-E5-M2": Xăng E5 RON 92-II / E5 RON92 Mức 2 / Xăng E5
- "DO-005S-M2": Dầu Điêzen 0,05S-II / DO 0,05S Mức 2 / DO 0.05S
- "DO-0001S-M5": Dầu Điêzen 0,001S-V / DO 0,001S Mức 5 / DO 0.001S
Chỉ xuất những mặt hàng THỰC SỰ CÓ trong ảnh/văn bản. Quy đổi giá sang số nguyên đồng/lít (20.540 -> 20540). Nếu không có Vùng 2 để region2=null. Mặc định effectiveTime="15:00".`;

const CANONICAL_FUEL_ITEMS = [
  { item_code: "RON95_III", item_name: "Xăng RON 95-III" },
  { item_code: "RON95-E10-M3", item_name: "Xăng E10 RON95 Mức 3" },
  { item_code: "RON95-E10-V", item_name: "Xăng E10 RON95 Mức 5" },
  { item_code: "RON95-M5", item_name: "Xăng RON 95-V" },
  { item_code: "RON92-E5-M2", item_name: "Xăng E5 RON 92 Mức 2" },
  { item_code: "DO-005S-M2", item_name: "Dầu Điêzen 0,05S-II" },
  { item_code: "DO-0001S-M5", item_name: "Dầu Điêzen 0,001S-V" },
];

function buildPriceNoticePrompt(catalogItems?: Array<{ item_code?: string; item_name?: string }>): string {
  if (!Array.isArray(catalogItems) || catalogItems.length === 0) {
    return DEFAULT_PRICE_NOTICE_PROMPT;
  }
  const lines = catalogItems
    .filter((c) => c && c.item_code)
    .slice(0, 20)
    .map((c) => `- "${String(c.item_code).trim()}": ${String(c.item_name || c.item_code).trim()}`);
  if (lines.length === 0) return DEFAULT_PRICE_NOTICE_PROMPT;
  return `Đọc công văn/bảng giá/tin Zalo điều hành giá bán lẻ xăng dầu Việt Nam, trả về JSON thuần (không markdown):
{"dispatchNumber":"VD 9846/BCT-TTTN","effectiveTime":"15:00","effectiveDate":"YYYY-MM-DD","items":[{"item_code":"...","item_name":"Tên gốc trên bảng giá","region1":0,"region2":null,"oldRegion1":null,"deltaRegion1":null}]}
Ưu tiên ánh xạ chính xác item_code theo danh mục hàng hóa hiện có của doanh nghiệp (KHÔNG gộp Xăng E10 vào Xăng E5, phân biệt rõ Mức 3 / III và Mức 5 / V):
${lines.join("\n")}
Chỉ xuất những mặt hàng THỰC SỰ CÓ trong ảnh/văn bản. Quy đổi giá sang số nguyên đồng/lít (20.540 -> 20540). Nếu không có Vùng 2 để region2=null. Mặc định effectiveTime="15:00".`;
}

function parseVndInteger(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  if (typeof val === "number") {
    return Number.isFinite(val) ? Math.round(val) : null;
  }
  let s = String(val).trim();
  if (/^\([^)]+\)$/.test(s)) {
    s = `-${s.slice(1, -1).trim()}`;
  }
  s = s.replace(/[đ₫d\/lí\s]/gi, "");
  // Xử lý dấu chấm/phẩy hàng nghìn kiểu Việt Nam (VD: 20.540 hoặc 20,540)
  if (/^-?\d{1,3}([.,]\d{3})+$/.test(s)) {
    s = s.replace(/[.,]/g, "");
  } else {
    s = s.replace(/,/g, "");
  }
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function parseRetailVndPrice(val: unknown): number | null {
  const n = parseVndInteger(val);
  if (n === null || n < 5000 || n > 100000) return null;
  return n;
}

function mapCanonicalFuelCode(
  rawCode?: unknown,
  rawName?: unknown,
  catalogItems?: Array<{ item_code?: string; item_name?: string }>
): string | null {
  const codeTrim = String(rawCode || "").trim().toUpperCase();
  // 1. Khớp trực tiếp theo danh mục VTHH doanh nghiệp truyền lên
  if (codeTrim && Array.isArray(catalogItems)) {
    const exact = catalogItems.find((c) => String(c?.item_code || "").trim().toUpperCase() === codeTrim);
    if (exact?.item_code) return String(exact.item_code).trim().toUpperCase();
  }
  const canonicalExact = CANONICAL_FUEL_ITEMS.find((c) => c.item_code === codeTrim);
  if (canonicalExact) return canonicalExact.item_code;

  const txt = `${codeTrim} ${String(rawName || "")}`.toUpperCase();
  const isDiesel = /\bDO\b|DO[_-]|DIEZEN|ĐIÊZEN|DIESEL|0[.,]001|0[.,]05|10PPM|500PPM/.test(txt);
  const isLevel5 = /MỨC\s*5|MUC\s*5|\bM5\b|[\s-]V\b|95-V|E10-V|001S-V/.test(txt);

  // 2. Dầu Điêzen (tách rõ 0,001S-V và 0,05S-II, không bao giờ ăn nhầm Xăng Mức 5)
  if (isDiesel) {
    if (/0[.,]001|DO.?0001|10PPM/.test(txt) || isLevel5) return "DO-0001S-M5";
    return "DO-005S-M2";
  }

  // 3. Xăng E5 RON92
  if (/\bE5\b|RON\s*92|RON92/.test(txt)) return "RON92-E5-M2";

  // 4. Xăng E10 (tách riêng E10 Mức 5 và E10 Mức 3)
  if (/\bE10\b|E10[\s_-]?RON|RON95[\s_-]?E10/.test(txt)) {
    return isLevel5 ? "RON95-E10-V" : "RON95-E10-M3";
  }

  // 5. Xăng khoáng RON 95 (tách riêng RON 95-V và RON 95-III)
  if (/RON\s*95|RON95/.test(txt)) {
    return isLevel5 ? "RON95-M5" : "RON95_III";
  }

  return codeTrim || null;
}

function normalizePriceNoticePayload(
  raw: Record<string, unknown>,
  catalogItems?: Array<{ item_code?: string; item_name?: string }>
) {
  const dispatchNumber = String(
    raw?.dispatchNumber || raw?.bct_dispatch_no || raw?.dispatch_no || raw?.documentNumber || ""
  ).trim();
  const rawDate = String(raw?.effectiveDate || raw?.effective_date || raw?.bct_dispatch_date || "").trim();
  let effectiveDate = "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
    effectiveDate = rawDate;
  } else {
    const dmy = rawDate.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (dmy) effectiveDate = `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  }
  const rawTime = String(raw?.effectiveTime || raw?.effective_time || "15:00").trim();
  const timeMatch = rawTime.match(/(\d{1,2})[h:](\d{2})/i);
  const effectiveTime = timeMatch
    ? `${timeMatch[1].padStart(2, "0")}:${timeMatch[2]}`
    : "15:00";

  const byCode = new Map<string, Record<string, unknown>>();
  const rawItems = Array.isArray(raw?.items) ? raw.items : [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const canonicalCode = mapCanonicalFuelCode(rec.item_code || rec.code, rec.item_name || rec.name, catalogItems);
    if (!canonicalCode) continue;

    const region1 = parseRetailVndPrice(rec.region1 ?? rec.zone1_new ?? rec.zone1 ?? rec.price1 ?? rec.price);
    const region2 = parseRetailVndPrice(rec.region2 ?? rec.zone2_new ?? rec.zone2 ?? rec.price2);
    const oldRegion1 = parseRetailVndPrice(rec.oldRegion1 ?? rec.zone1_old ?? rec.old_price);
    const deltaRegion1 = parseVndInteger(rec.deltaRegion1 ?? rec.zone1_diff ?? rec.diff);

    if (region1 === null) continue;
    if (!byCode.has(canonicalCode)) {
      const catDef = Array.isArray(catalogItems)
        ? catalogItems.find((c) => String(c?.item_code || "").trim().toUpperCase() === canonicalCode)
        : null;
      const canonDef = CANONICAL_FUEL_ITEMS.find((c) => c.item_code === canonicalCode);
      const itemName = String(catDef?.item_name || canonDef?.item_name || rec.item_name || rec.name || canonicalCode).trim();
      byCode.set(canonicalCode, {
        item_code: canonicalCode,
        item_name: itemName,
        region1,
        region2,
        oldRegion1,
        deltaRegion1,
        zone1_new: region1,
        zone2_new: region2,
        zone1_old: oldRegion1,
        zone1_diff: deltaRegion1,
      });
    }
  }

  const normalizedItems = Array.from(byCode.values());
  return {
    dispatchNumber,
    bct_dispatch_no: dispatchNumber,
    bct_dispatch_date: effectiveDate,
    effectiveTime,
    effective_time: effectiveTime,
    effectiveDate,
    effective_date: effectiveDate,
    items: normalizedItems,
  };
}

function stripHtmlToPlainText(html: string): string {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(tr|p|div|li|h[1-6])>/gi, "\n")
    .replace(/<\/(td|th)>/gi, " | ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

function parseRetailPricesFromPortalText(plainText: string) {
  const byCode = new Map<string, { region1: number; region2: number | null }>();
  const lines = String(plainText || "").split(/\r?\n/);

  for (const line of lines) {
    const canonicalCode = mapCanonicalFuelCode("", line);
    if (!canonicalCode) continue;

    const numTokens = line.match(/\b\d{1,2}[.,]\d{3}\b|\b\d{5}\b/g);
    if (!numTokens || numTokens.length === 0) continue;

    const prices = numTokens
      .map((t) => parseRetailVndPrice(t))
      .filter((n): n is number => n !== null);
    if (prices.length === 0) continue;

    const region1 = prices[0];
    const region2 = prices.length >= 2 && prices[1] >= region1 ? prices[1] : null;
    if (!byCode.has(canonicalCode)) {
      byCode.set(canonicalCode, { region1, region2 });
    }
  }

  const items = CANONICAL_FUEL_ITEMS.map((def) => {
    const found = byCode.get(def.item_code);
    if (!found) return null;
    return {
      item_code: def.item_code,
      item_name: def.item_name,
      region1: found.region1,
      region2: found.region2,
      zone1_new: found.region1,
      zone2_new: found.region2,
    };
  }).filter((x): x is NonNullable<typeof x> => x !== null);

  const dateMatch = plainText.match(/(?:ngày|từ|áp dụng)[^0-9]{0,20}(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/i);
  const effectiveDate = dateMatch
    ? `${dateMatch[3]}-${dateMatch[2].padStart(2, "0")}-${dateMatch[1].padStart(2, "0")}`
    : "";

  return { items, effectiveDate };
}

function sanitizeErrorText(text: string): string {
  return String(text || "")
    .replace(/key=[^&\s"']+/gi, "key=[REDACTED]")
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_KEY]")
    .trim();
}

function parseBase64ImageInput(rawInput: string, fallbackMime = "image/jpeg"): { mimeType: string; data: string } {
  const trimmed = String(rawInput || "").trim();
  const dataUrlMatch = trimmed.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/is);
  if (dataUrlMatch) {
    const detected = dataUrlMatch[1].toLowerCase();
    const safeMime = ["image/png", "image/jpeg", "image/jpg", "image/webp"].includes(detected)
      ? (detected === "image/jpg" ? "image/jpeg" : detected)
      : "image/jpeg";
    return { mimeType: safeMime, data: dataUrlMatch[2].replace(/\s+/g, "") };
  }
  const cleanMime = String(fallbackMime || "image/jpeg").toLowerCase();
  const safeMime = ["image/png", "image/jpeg", "image/webp"].includes(cleanMime) ? cleanMime : "image/jpeg";
  return { mimeType: safeMime, data: trimmed.replace(/\s+/g, "") };
}

function parseBase64PriceNoticeInput(
  rawInput: string,
  fallbackMime = "image/jpeg"
): { ok: true; mimeType: string; data: string; byteLength: number } | { ok: false; error: string } {
  const trimmed = String(rawInput || "").trim();
  const dataUrlMatch = trimmed.match(/^data:([^;]+);base64,(.+)$/is);
  const detectedMime = dataUrlMatch ? dataUrlMatch[1].toLowerCase().trim() : String(fallbackMime || "image/jpeg").toLowerCase().trim();
  const normalizedMime = detectedMime === "image/jpg" ? "image/jpeg" : detectedMime;

  const allowedMimes = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
  if (!allowedMimes.has(normalizedMime)) {
    return {
      ok: false,
      error: `VALIDATION_ERROR: Định dạng [${normalizedMime || "unknown"}] chưa được hỗ trợ (chỉ nhận JPG, PNG, WEBP hoặc PDF).`,
    };
  }

  const cleanBase64 = (dataUrlMatch ? dataUrlMatch[2] : trimmed).replace(/\s+/g, "");
  if (!cleanBase64) {
    return { ok: false, error: "VALIDATION_ERROR: Dữ liệu tệp Base64 bị rỗng." };
  }
  const estimatedBytes = Math.ceil((cleanBase64.length * 3) / 4);
  if (estimatedBytes > MAX_PRICE_NOTICE_BYTES) {
    return {
      ok: false,
      error: `VALIDATION_ERROR: Tệp vượt quá giới hạn 10MB (${(estimatedBytes / (1024 * 1024)).toFixed(1)}MB). Vui lòng nén lại trước khi tải lên.`,
    };
  }
  return { ok: true, mimeType: normalizedMime, data: cleanBase64, byteLength: estimatedBytes };
}

function stripJsonCodeFences(rawText: string): string {
  const trimmed = String(rawText || "").trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenceMatch ? fenceMatch[1].trim() : trimmed;
}

interface AttemptDetail {
  model: string;
  outcome: string;
  upstreamStatus: number;
  durationMs: number;
  detail: string;
}

interface GeminiFallbackOptions {
  geminiApiKey: string;
  requestedModel?: unknown;
  buildRequestBody: (modelName: string, thinkingConfig: Record<string, unknown> | null) => Record<string, unknown>;
  optimizeOcrThinking?: boolean;
  perModelTimeoutMs?: number;
  totalBudgetMs?: number;
}

interface GeminiFallbackResult {
  ok: boolean;
  json?: Record<string, unknown>;
  model?: string;
  primaryModel: string;
  fallbackUsed: boolean;
  attemptedModels: string[];
  attemptDetails: AttemptDetail[];
  durationMs: number;
  error?: string;
  upstreamStatus?: number;
}

function getOcrThinkingConfig(modelName: string): Record<string, unknown> | null {
  if (/^gemini-4-/i.test(modelName)) {
    return { thinkingLevel: "low" };
  }
  return null;
}

function isRetryableGeminiStatus(status: number): boolean {
  return status === 404 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function isTimeoutOrNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return true;
  const name = err.name || "";
  const msg = err.message || "";
  return (
    name === "AbortError" ||
    name === "TimeoutError" ||
    /timed?\s*out|abort|network|fetch|connection|reset|econn/i.test(msg)
  );
}

async function readSanitizedGeminiError(res: Response): Promise<string> {
  let raw = "";
  try {
    const errJson = await res.json();
    raw = errJson?.error?.message || JSON.stringify(errJson);
  } catch {
    raw = await res.text().catch(() => "");
  }
  return sanitizeErrorText(raw).slice(0, 200);
}

function summarizeAttemptDetails(details: AttemptDetail[], fallbackError: string): string {
  if (!details.length) return sanitizeErrorText(fallbackError);
  const summary = details.map((d) => `${d.model}: ${d.outcome}`).join(" | ");
  const lastDetail = details[details.length - 1]?.detail;
  return sanitizeErrorText(lastDetail && lastDetail !== "OK" ? `${summary} — ${lastDetail}` : summary);
}

async function callGeminiWithFallback({
  geminiApiKey,
  requestedModel,
  buildRequestBody,
  optimizeOcrThinking = false,
  perModelTimeoutMs = PER_MODEL_TIMEOUT_MS,
  totalBudgetMs = TOTAL_TIMEOUT_BUDGET_MS,
}: GeminiFallbackOptions): Promise<GeminiFallbackResult> {
  const chain = buildModelFallbackChain(requestedModel);
  const primaryModel = chain[0] || DEFAULT_MODEL;
  const attemptedModels: string[] = [];
  const attemptDetails: AttemptDetail[] = [];
  const startedAt = Date.now();
  let lastError = "Không thể gọi Gemini API.";
  let lastStatus = 502;

  for (const modelName of chain) {
    const elapsed = Date.now() - startedAt;
    const remainingBudgetMs = totalBudgetMs - elapsed;
    if (remainingBudgetMs < MIN_ATTEMPT_BUDGET_MS) {
      lastStatus = 504;
      lastError = `GEMINI_TIMEOUT_BUDGET_EXCEEDED: Còn ${Math.max(0, remainingBudgetMs)}ms (< ${MIN_ATTEMPT_BUDGET_MS}ms tối thiểu).`;
      break;
    }

    attemptedModels.push(modelName);
    const modelStart = Date.now();
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(geminiApiKey)}`;
    const initialThinkingCfg = optimizeOcrThinking ? getOcrThinkingConfig(modelName) : null;

    const invokeOnce = async (thinkingConfig: Record<string, unknown> | null, timeoutLimitMs: number) => {
      return await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildRequestBody(modelName, thinkingConfig)),
        signal: AbortSignal.timeout(timeoutLimitMs),
      });
    };

    try {
      const attemptTimeout = Math.min(perModelTimeoutMs, remainingBudgetMs);
      let res = await invokeOnce(initialThinkingCfg, attemptTimeout);
      let cachedErrDetail = "";

      if (!res.ok && res.status === 400 && initialThinkingCfg !== null) {
        const errDetail = await readSanitizedGeminiError(res);
        if (/thinkingConfig|thinkingLevel|thinkingBudget|thinking_config|thinking_level|thinking_budget/i.test(errDetail)) {
          const retryRemaining = totalBudgetMs - (Date.now() - startedAt);
          if (retryRemaining >= 2000) {
            res = await invokeOnce(null, Math.min(perModelTimeoutMs, retryRemaining));
          } else {
            const durationMs = Date.now() - modelStart;
            lastStatus = 504;
            attemptDetails.push({
              model: modelName,
              outcome: `timeout ${(durationMs / 1000).toFixed(1)}s`,
              upstreamStatus: 504,
              durationMs,
              detail: sanitizeErrorText(errDetail || "Hết quỹ thời gian khi thử bỏ thinkingConfig."),
            });
            break;
          }
        } else {
          cachedErrDetail = errDetail;
        }
      }

      if (res.ok) {
        const json = await res.json();
        const durationMs = Date.now() - modelStart;
        attemptDetails.push({
          model: modelName,
          outcome: `ok ${(durationMs / 1000).toFixed(1)}s`,
          upstreamStatus: 200,
          durationMs,
          detail: "OK",
        });
        return {
          ok: true,
          json,
          model: modelName,
          primaryModel,
          fallbackUsed: modelName !== primaryModel,
          attemptedModels,
          attemptDetails,
          durationMs: Date.now() - startedAt,
        };
      }

      const safeDetail = sanitizeErrorText(cachedErrDetail || (await readSanitizedGeminiError(res)));
      const durationMs = Date.now() - modelStart;
      lastStatus = res.status || 502;
      attemptDetails.push({
        model: modelName,
        outcome: `HTTP ${res.status}`,
        upstreamStatus: res.status,
        durationMs,
        detail: safeDetail || "Lỗi phản hồi từ Gemini",
      });

      if (res.status === 401 || res.status === 403 || res.status === 400) {
        return {
          ok: false,
          primaryModel,
          fallbackUsed: attemptedModels.length > 1,
          attemptedModels,
          attemptDetails,
          durationMs: Date.now() - startedAt,
          upstreamStatus: res.status,
          error: sanitizeErrorText(
            `${res.status === 400 ? "GEMINI_BAD_REQUEST" : "GEMINI_KEY_INVALID_OR_FORBIDDEN"} (HTTP ${res.status}): ${safeDetail || "Yêu cầu bị từ chối."}`
          ),
        };
      }

      lastError = sanitizeErrorText(summarizeAttemptDetails(attemptDetails, `HTTP ${res.status}`));
      if (!isRetryableGeminiStatus(res.status)) {
        break;
      }
    } catch (err: unknown) {
      const durationMs = Date.now() - modelStart;
      const msg = sanitizeErrorText(err instanceof Error ? err.message : "Lỗi kết nối hoặc quá giờ chờ");
      const timedOut = isTimeoutOrNetworkError(err);
      lastStatus = 504;
      attemptDetails.push({
        model: modelName,
        outcome: timedOut ? `timeout ${(durationMs / 1000).toFixed(1)}s` : "network_error",
        upstreamStatus: 504,
        durationMs,
        detail: msg.slice(0, 140),
      });
      lastError = summarizeAttemptDetails(attemptDetails, msg);
      if (!timedOut) {
        break;
      }
    }
  }

  return {
    ok: false,
    primaryModel,
    fallbackUsed: attemptedModels.length > 1,
    attemptedModels,
    attemptDetails,
    durationMs: Date.now() - startedAt,
    upstreamStatus: lastStatus,
    error: sanitizeErrorText(summarizeAttemptDetails(attemptDetails, lastError)),
  };
}

interface CachedMarketIntel {
  data: Record<string, unknown>;
  timestamp: number;
}
let marketMemoryCache: CachedMarketIntel | null = null;
const MARKET_CACHE_TTL_MS = 5 * 60 * 1000;

async function fetchLiveWorldMarketIntel(geminiApiKey: string, forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && marketMemoryCache && now - marketMemoryCache.timestamp < MARKET_CACHE_TTL_MS) {
    return { ...marketMemoryCache.data, from_edge_cache: true };
  }

  const sourcesStatus: Record<string, "LIVE" | "FALLBACK"> = {
    world_tickers: "FALLBACK",
    vcb_exchange_rate: "FALLBACK",
    gemini_ai_forecast: "FALLBACK",
  };

  const symbols = [
    { key: "brent", id: "BZ=F", name: "Dầu thô Brent", unit: "USD/bbl", decimals: 2 },
    { key: "rbob", id: "RB=F", name: "Xăng RBOB", unit: "USD/gal", decimals: 4 },
    { key: "gasoil", id: "HO=F", name: "Dầu ULSD / Gasoil", unit: "USD/gal", decimals: 4 },
  ];

  const tickers: Record<string, Record<string, unknown>> = {
    brent: {
      symbol: "BZ=F",
      name: "Dầu thô Brent",
      unit: "USD/bbl",
      price: 74.25,
      change24hPct: 0.61,
      changeSinceThuPct: -1.25,
    },
    rbob: {
      symbol: "RB=F",
      name: "Xăng RBOB",
      unit: "USD/gal",
      price: 2.042,
      change24hPct: -0.78,
      changeSinceThuPct: -2.15,
    },
    gasoil: {
      symbol: "HO=F",
      name: "Dầu ULSD / Gasoil",
      unit: "USD/gal",
      price: 2.215,
      change24hPct: -0.58,
      changeSinceThuPct: -1.85,
    },
    usdVnd: {
      symbol: "VCB Sell",
      name: "Tỷ giá USD VCB Bán",
      unit: "VND/USD",
      price: 25485,
      change24hVnd: 0,
      changeSinceThuVnd: 0,
    },
  };

  try {
    const results = await Promise.allSettled(
      symbols.map(async (s) => {
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s.id)}?interval=1d&range=7d`;
        const res = await fetch(url, {
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
          signal: AbortSignal.timeout(4500),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        const meta = json?.chart?.result?.[0]?.meta;
        const closes = json?.chart?.result?.[0]?.indicators?.quote?.[0]?.close || [];
        const validCloses = closes.filter((c: unknown) => typeof c === "number" && !Number.isNaN(c)) as number[];

        const price = Number(meta?.regularMarketPrice || validCloses[validCloses.length - 1] || 0);
        const prevClose = Number(meta?.chartPreviousClose || validCloses[validCloses.length - 2] || price);
        const thuClose = validCloses.length >= 5 ? validCloses[validCloses.length - 5] : validCloses[0] || prevClose;

        const change24hPct = prevClose > 0 ? Number((((price - prevClose) / prevClose) * 100).toFixed(2)) : 0;
        const changeSinceThuPct = thuClose > 0 ? Number((((price - thuClose) / thuClose) * 100).toFixed(2)) : change24hPct;

        return {
          key: s.key,
          data: {
            symbol: s.id,
            name: s.name,
            unit: s.unit,
            price: Number(price.toFixed(s.decimals)),
            change24hPct,
            changeSinceThuPct,
          },
        };
      })
    );

    let liveTickerCount = 0;
    for (const r of results) {
      if (r.status === "fulfilled" && Number(r.value?.data?.price) > 0) {
        tickers[r.value.key] = r.value.data;
        liveTickerCount++;
      }
    }
    if (liveTickerCount >= 2) {
      sourcesStatus.world_tickers = "LIVE";
    }
  } catch {
    // Giữ giá benchmark nếu nguồn ngoài không phản hồi
  }

  try {
    const vcbRes = await fetch("https://portal.vietcombank.com.vn/Usercontrols/TVPortal.TyGia/pXML.aspx", {
      signal: AbortSignal.timeout(4000),
    });
    if (vcbRes.ok) {
      const xmlText = await vcbRes.text();
      const usdMatch = xmlText.match(/<Exrate\s+CurrencyCode="USD"[^>]*Sell="([^"]+)"[^>]*>/i);
      if (usdMatch?.[1]) {
        const sellVal = parseFloat(usdMatch[1].replace(/,/g, ""));
        if (sellVal > 20000 && sellVal < 35000) {
          tickers.usdVnd = {
            symbol: "VCB Sell",
            name: "Tỷ giá USD VCB Bán",
            unit: "VND/USD",
            price: Math.round(sellVal),
            change24hVnd: 0,
            changeSinceThuVnd: 0,
          };
          sourcesStatus.vcb_exchange_rate = "LIVE";
        }
      }
    }
  } catch {
    // Giữ tỷ giá mặc định nếu VCB timeout
  }

  const rbobChange = Number(tickers.rbob?.changeSinceThuPct || 0);
  const gasoilChange = Number(tickers.gasoil?.changeSinceThuPct || 0);

  let forecast: Record<string, unknown> = {
    RON95_III: {
      predictedDelta: Math.round(rbobChange * 160),
      confidence: "HIGH",
      rationale: `Xăng RBOB thế giới biến động ${rbobChange >= 0 ? "+" : ""}${rbobChange}% so với mốc Thứ Năm trước.`,
    },
    E5_RON92: {
      predictedDelta: Math.round(rbobChange * 155),
      confidence: "HIGH",
      rationale: `Xu hướng xăng thành phẩm thế giới đồng pha biến động ${rbobChange >= 0 ? "+" : ""}${rbobChange}%.`,
    },
    DO_005S: {
      predictedDelta: Math.round(gasoilChange * 190),
      confidence: "MEDIUM",
      rationale: `Dầu ULSD / Gasoil thế giới biến động ${gasoilChange >= 0 ? "+" : ""}${gasoilChange}%.`,
    },
    DO_0001S: {
      predictedDelta: Math.round(gasoilChange * 200),
      confidence: "HIGH",
      rationale: `Dầu DO 0,001S-V giữ biên độ điều chỉnh theo Gasoil thế giới và tỷ giá VCB.`,
    },
  };

  let energyNews: Array<Record<string, unknown>> = [];

  if (geminiApiKey) {
    try {
      const prompt = `Bạn là chuyên gia phân tích thị trường xăng dầu Việt Nam.
Dữ liệu thị trường vừa cập nhật:
- Dầu thô Brent: ${tickers.brent.price} USD/bbl (24h: ${tickers.brent.change24hPct}%, vs T5: ${tickers.brent.changeSinceThuPct}%)
- Xăng RBOB: ${tickers.rbob.price} USD/gal (24h: ${tickers.rbob.change24hPct}%, vs T5: ${tickers.rbob.changeSinceThuPct}%)
- Dầu ULSD / Gasoil: ${tickers.gasoil.price} USD/gal (24h: ${tickers.gasoil.change24hPct}%, vs T5: ${tickers.gasoil.changeSinceThuPct}%)
- Tỷ giá USD VCB bán ra: ${tickers.usdVnd.price} VND/USD

Trả về JSON hợp lệ theo schema sau (không giải thích thêm):
{
  "forecast": {
    "RON95_III": { "predictedDelta": number, "confidence": "HIGH"|"MEDIUM"|"LOW", "rationale": "string" },
    "E5_RON92":  { "predictedDelta": number, "confidence": "HIGH"|"MEDIUM"|"LOW", "rationale": "string" },
    "DO_005S":   { "predictedDelta": number, "confidence": "HIGH"|"MEDIUM"|"LOW", "rationale": "string" },
    "DO_0001S":  { "predictedDelta": number, "confidence": "HIGH"|"MEDIUM"|"LOW", "rationale": "string" }
  },
  "energyNews": [
    {
      "id": "news-1",
      "title": "string",
      "summary": "string",
      "impact": "INCREASE"|"DECREASE"|"NEUTRAL",
      "impactLabel": "Tác động Tăng"|"Tác động Giảm"|"Trung tính",
      "source": "string",
      "publishedAt": "YYYY-MM-DD HH:mm"
    }
  ]
}`;
      const aiForecastRes = await callGeminiWithFallback({
        geminiApiKey,
        requestedModel: DEFAULT_MODEL,
        allowThinkingLow: false,
        perModelTimeoutMs: 6500,
        totalBudgetMs: 12000,
        buildRequestBody: () => ({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0.15 },
        }),
      });
      if (aiForecastRes.ok && aiForecastRes.json) {
        const candidates = aiForecastRes.json.candidates as Array<Record<string, unknown>> | undefined;
        const content = candidates?.[0]?.content as Record<string, unknown> | undefined;
        const partsList = content?.parts as Array<Record<string, unknown>> | undefined;
        const rawText = String(partsList?.[0]?.text || "");
        if (rawText) {
          const parsed = JSON.parse(stripJsonCodeFences(rawText));
          if (parsed?.forecast) {
            forecast = parsed.forecast;
            sourcesStatus.gemini_ai_forecast = "LIVE";
          }
          if (Array.isArray(parsed?.energyNews)) {
            energyNews = parsed.energyNews;
          }
        }
      }
    } catch {
      // Giữ mô hình định lượng fallback nếu Gemini timeout
    }
  }

  const isLive = sourcesStatus.world_tickers === "LIVE" || sourcesStatus.vcb_exchange_rate === "LIVE";
  const payload = {
    ok: true,
    is_live: isLive,
    fetched_at: new Date().toISOString(),
    sources_status: sourcesStatus,
    tickers,
    forecast,
    energyNews,
  };

  if (isLive) {
    marketMemoryCache = { data: payload, timestamp: Date.now() };
  }
  return payload;
}

serve(async (req: Request) => {
  const { headers: corsHeaders, originAllowed } = buildWhitelistCorsHeaders(req);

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

  const security = await enforceEdgeSecurity(req, corsHeaders, {
    functionName: "ai-market-proxy",
    allowedRoles: ["DIRECTOR", "ACCOUNTANT", "SALES", "STATION_MGR"],
    maxRequestsPerMinute: 20,
    requireAal2: false,
  });
  if (!security.ok && security.response) {
    return security.response;
  }

  const jsonResponse = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "").trim().toUpperCase();
    const prompt = String(body?.prompt || "").trim();
    const imageBase64 = typeof body?.imageBase64 === "string" ? body.imageBase64.trim() : "";
    const geminiApiKey = Deno.env.get("GEMINI_API_KEY") || "";

    // Nhánh 1: Bóc tách ảnh bản tin Zalo MOPS / GCS qua Gemini Vision
    if (action === "PARSE_GCS_IMAGE") {
      if (!imageBase64) {
        return jsonResponse(400, {
          ok: false,
          error: "VALIDATION_ERROR: Thiếu dữ liệu ảnh imageBase64 để quét OCR.",
          upstreamStatus: 400,
        });
      }
      if (!geminiApiKey) {
        return jsonResponse(503, {
          ok: false,
          error: "AI_SERVICE_UNCONFIGURED: Máy chủ Supabase chưa cấu hình secret GEMINI_API_KEY.",
          upstreamStatus: 503,
        });
      }

      const parsedImg = parseBase64ImageInput(imageBase64, String(body?.mimeType || "image/jpeg"));
      const visionPrompt = prompt || DEFAULT_GCS_VISION_PROMPT;
      const visionResult = await callGeminiWithFallback({
        geminiApiKey,
        requestedModel: body?.model,
        optimizeOcrThinking: true,
        perModelTimeoutMs: PER_MODEL_TIMEOUT_MS,
        totalBudgetMs: TOTAL_TIMEOUT_BUDGET_MS,
        buildRequestBody: (_modelName, thinkingConfig) => {
          const generationConfig: Record<string, unknown> = {
            responseMimeType: "application/json",
            temperature: 0.1,
            maxOutputTokens: 1536,
          };
          if (thinkingConfig) {
            generationConfig.thinkingConfig = thinkingConfig;
          }
          return {
            contents: [
              {
                parts: [
                  { text: visionPrompt },
                  {
                    inline_data: {
                      mime_type: parsedImg.mimeType,
                      data: parsedImg.data,
                    },
                  },
                ],
              },
            ],
            generationConfig,
          };
        },
      });

      if (!visionResult.ok || !visionResult.json) {
        const status = visionResult.upstreamStatus || 502;
        return jsonResponse(status >= 400 && status < 600 ? status : 502, {
          ok: false,
          error: sanitizeErrorText(visionResult.error || "Không thể gọi Gemini Vision API."),
          upstreamStatus: status,
          attemptedModels: visionResult.attemptedModels,
          attemptDetails: visionResult.attemptDetails,
          durationMs: visionResult.durationMs,
        });
      }

      const candidates = visionResult.json.candidates as Array<Record<string, unknown>> | undefined;
      const content = candidates?.[0]?.content as Record<string, unknown> | undefined;
      const partsList = content?.parts as Array<Record<string, unknown>> | undefined;
      const rawVisionText = String(partsList?.[0]?.text || "");
      const cleanedText = stripJsonCodeFences(rawVisionText);
      if (!cleanedText) {
        return jsonResponse(502, {
          ok: false,
          error: "AI_EMPTY_RESPONSE: Gemini Vision trả về nội dung rỗng.",
          upstreamStatus: 502,
          attemptedModels: visionResult.attemptedModels,
          attemptDetails: visionResult.attemptDetails,
          durationMs: visionResult.durationMs,
        });
      }

      let parsedGcsJson: Record<string, unknown> | null = null;
      try {
        parsedGcsJson = JSON.parse(cleanedText);
      } catch {
        return jsonResponse(502, {
          ok: false,
          error: "AI_INVALID_JSON: Kết quả Gemini Vision không đúng định dạng JSON chuẩn.",
          upstreamStatus: 502,
          attemptedModels: visionResult.attemptedModels,
          attemptDetails: visionResult.attemptDetails,
          durationMs: visionResult.durationMs,
        });
      }

      return jsonResponse(200, {
        ok: true,
        data: parsedGcsJson,
        source: "AI_MARKET_PROXY_VISION",
        model: visionResult.model,
        fallbackUsed: visionResult.fallbackUsed,
        attemptedModels: visionResult.attemptedModels,
        attemptDetails: visionResult.attemptDetails,
        durationMs: visionResult.durationMs,
      });
    }

    // Nhánh 1B: Bóc tách Công văn / Bảng giá Ảnh, PDF hoặc Tin nhắn Zalo (PARSE_PRICE_NOTICE)
    if (action === "PARSE_PRICE_NOTICE") {
      const rawFileBase64 = typeof body?.fileBase64 === "string" ? body.fileBase64.trim() : imageBase64;
      const rawNoticeText = typeof body?.rawText === "string" ? body.rawText.trim() : "";

      if (!rawFileBase64 && !rawNoticeText) {
        return jsonResponse(400, {
          ok: false,
          error: "VALIDATION_ERROR: Vui lòng cung cấp ảnh/PDF công văn hoặc nội dung tin nhắn Zalo để phân tích.",
          upstreamStatus: 400,
        });
      }
      if (rawNoticeText.length > 24000) {
        return jsonResponse(400, {
          ok: false,
          error: "VALIDATION_ERROR: Nội dung văn bản vượt quá giới hạn 24.000 ký tự.",
          upstreamStatus: 400,
        });
      }
      if (!geminiApiKey) {
        return jsonResponse(503, {
          ok: false,
          error: "AI_SERVICE_UNCONFIGURED: Máy chủ Supabase chưa cấu hình secret GEMINI_API_KEY.",
          upstreamStatus: 503,
        });
      }

      const catalogItems = Array.isArray(body?.catalogItems) ? body.catalogItems : undefined;
      const effectivePrompt = buildPriceNoticePrompt(catalogItems);
      const noticeParts: Array<Record<string, unknown>> = [
        {
          text:
            prompt ||
            (rawNoticeText
              ? `${effectivePrompt}\n\nNỘI DUNG TIN NHẮN / CÔNG VĂN:\n${rawNoticeText}`
              : effectivePrompt),
        },
      ];

      if (rawFileBase64) {
        const parsedAttachment = parseBase64PriceNoticeInput(rawFileBase64, String(body?.mimeType || "image/jpeg"));
        if (!parsedAttachment.ok) {
          return jsonResponse(400, {
            ok: false,
            error: parsedAttachment.error,
            upstreamStatus: 400,
          });
        }
        noticeParts.push({
          inline_data: {
            mime_type: parsedAttachment.mimeType,
            data: parsedAttachment.data,
          },
        });
      }

      const noticeRes = await callGeminiWithFallback({
        geminiApiKey,
        requestedModel: body?.model,
        optimizeOcrThinking: true,
        perModelTimeoutMs: PER_MODEL_TIMEOUT_MS,
        totalBudgetMs: TOTAL_TIMEOUT_BUDGET_MS,
        buildRequestBody: (_modelName, thinkingConfig) => {
          const generationConfig: Record<string, unknown> = {
            responseMimeType: "application/json",
            temperature: 0.1,
            maxOutputTokens: 1536,
          };
          if (thinkingConfig) {
            generationConfig.thinkingConfig = thinkingConfig;
          }
          return {
            contents: [{ parts: noticeParts }],
            generationConfig,
          };
        },
      });

      if (!noticeRes.ok || !noticeRes.json) {
        const status = noticeRes.upstreamStatus || 502;
        return jsonResponse(status >= 400 && status < 600 ? status : 502, {
          ok: false,
          error: sanitizeErrorText(noticeRes.error || "Không thể bóc tách công văn giá qua Gemini API."),
          upstreamStatus: status,
          attemptedModels: noticeRes.attemptedModels,
          attemptDetails: noticeRes.attemptDetails,
          durationMs: noticeRes.durationMs,
        });
      }

      const candidates = noticeRes.json.candidates as Array<Record<string, unknown>> | undefined;
      const content = candidates?.[0]?.content as Record<string, unknown> | undefined;
      const partsList = content?.parts as Array<Record<string, unknown>> | undefined;
      const cleanedNoticeText = stripJsonCodeFences(String(partsList?.[0]?.text || ""));

      if (!cleanedNoticeText) {
        return jsonResponse(502, {
          ok: false,
          error: "AI_EMPTY_RESPONSE: Gemini trả về nội dung rỗng khi bóc tách công văn giá.",
          upstreamStatus: 502,
          attemptedModels: noticeRes.attemptedModels,
          attemptDetails: noticeRes.attemptDetails,
          durationMs: noticeRes.durationMs,
        });
      }

      let rawParsedNotice: Record<string, unknown> | null = null;
      try {
        rawParsedNotice = JSON.parse(cleanedNoticeText);
      } catch {
        return jsonResponse(502, {
          ok: false,
          error: "AI_INVALID_JSON: Kết quả bóc tách công văn giá không đúng định dạng JSON chuẩn.",
          upstreamStatus: 502,
          attemptedModels: noticeRes.attemptedModels,
          attemptDetails: noticeRes.attemptDetails,
          durationMs: noticeRes.durationMs,
        });
      }

      const normalizedNotice = normalizePriceNoticePayload(rawParsedNotice || {}, catalogItems);
      if (!normalizedNotice.items || normalizedNotice.items.length === 0) {
        return jsonResponse(422, {
          ok: false,
          error: "AI_NO_VALID_PRICES: Không tìm thấy mức giá bán lẻ hợp lệ (đồng/lít) trong tài liệu.",
          upstreamStatus: 422,
          attemptedModels: noticeRes.attemptedModels,
          attemptDetails: noticeRes.attemptDetails,
          durationMs: noticeRes.durationMs,
        });
      }

      return jsonResponse(200, {
        ok: true,
        data: normalizedNotice,
        source: rawFileBase64 ? "AI_MARKET_PROXY_PRICE_NOTICE" : "AI_MARKET_PROXY_ZALO_TEXT",
        model: noticeRes.model,
        fallbackUsed: noticeRes.fallbackUsed,
        attemptedModels: noticeRes.attemptedModels,
        attemptDetails: noticeRes.attemptDetails,
        durationMs: noticeRes.durationMs,
      });
    }

    // Nhánh 1B-2: Bóc tách Ảnh / Tin Zalo Bảng Chiết khấu Đầu mối Petrolimex (PARSE_DISCOUNT_NOTICE)
    if (action === "PARSE_DISCOUNT_NOTICE") {
      const rawFileBase64 = typeof body?.fileBase64 === "string" ? body.fileBase64.trim() : imageBase64;
      const rawDiscountText = typeof body?.rawText === "string" ? body.rawText.trim() : "";

      if (!rawFileBase64 && !rawDiscountText) {
        return jsonResponse(400, {
          ok: false,
          error: "VALIDATION_ERROR: Vui lòng cung cấp ảnh bảng chiết khấu hoặc nội dung tin nhắn Zalo để phân tích.",
          upstreamStatus: 400,
        });
      }
      if (!geminiApiKey) {
        return jsonResponse(503, {
          ok: false,
          error: "AI_SERVICE_UNCONFIGURED: Máy chủ Supabase chưa cấu hình secret GEMINI_API_KEY.",
          upstreamStatus: 503,
        });
      }

      const catalogItems = Array.isArray(body?.catalogItems) ? body.catalogItems : undefined;
      const catalogLines = (catalogItems || CANONICAL_FUEL_ITEMS)
        .filter((c) => c && c.item_code)
        .slice(0, 20)
        .map((c) => `- "${String(c.item_code).trim()}": ${String(c.item_name || c.item_code).trim()}`);

      const discountPrompt = `Đọc bảng báo giá chiết khấu (CK) xăng dầu đầu mối (VD: Petrolimex Sài Gòn - Kho Nhà Bè) từ ảnh hoặc tin nhắn Zalo, trả về JSON thuần (không markdown):
{"effectiveDate":"YYYY-MM-DD","depotName":"Kho Petrolimex NB","supplierName":"CÔNG TY TNHH MTV PETROLIMEX SÀI GÒN","items":[{"item_code":"DO-005S-M2","item_name":"Tên gốc","discount_per_liter":570,"net_unit_price":null}]}
Ánh xạ đúng item_code theo danh mục hàng hóa hiện có (KHÔNG gộp E10 vào E5, phân biệt Mức 3 và Mức 5):
${catalogLines.join("\n")}
Quy tắc:
- discount_per_liter là số nguyên đồng/lít (VD: 570, 470, 1.200 -> 1200). Nếu bảng ghi giá bán buôn/đơn giá sau CK (VD: 23.230) điền vào net_unit_price.
- Nếu bảng có nhiều kho (Nhà Bè, Cát Lái, Vũng Tàu...) ưu tiên lấy cột Kho Nhà Bè (NB) trừ khi chỉ có 1 kho.
${rawDiscountText ? `\nNỘI DUNG TIN NHẮN:\n${rawDiscountText}` : ""}`;

      const parts: Array<Record<string, unknown>> = [{ text: prompt || discountPrompt }];
      if (rawFileBase64) {
        const parsedAttachment = parseBase64PriceNoticeInput(rawFileBase64, String(body?.mimeType || "image/jpeg"));
        if (!parsedAttachment.ok) {
          return jsonResponse(400, { ok: false, error: parsedAttachment.error, upstreamStatus: 400 });
        }
        parts.push({
          inline_data: {
            mime_type: parsedAttachment.mimeType,
            data: parsedAttachment.data,
          },
        });
      }

      const discRes = await callGeminiWithFallback({
        geminiApiKey,
        requestedModel: body?.model,
        optimizeOcrThinking: true,
        perModelTimeoutMs: PER_MODEL_TIMEOUT_MS,
        totalBudgetMs: TOTAL_TIMEOUT_BUDGET_MS,
        buildRequestBody: (_modelName, thinkingConfig) => {
          const generationConfig: Record<string, unknown> = {
            responseMimeType: "application/json",
            temperature: 0.1,
            maxOutputTokens: 1536,
          };
          if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;
          return { contents: [{ parts }], generationConfig };
        },
      });

      if (!discRes.ok || !discRes.json) {
        const status = discRes.upstreamStatus || 502;
        return jsonResponse(status >= 400 && status < 600 ? status : 502, {
          ok: false,
          error: sanitizeErrorText(discRes.error || "Không thể đọc bảng chiết khấu qua Gemini API."),
          upstreamStatus: status,
          durationMs: discRes.durationMs,
        });
      }

      const candidates = discRes.json.candidates as Array<Record<string, unknown>> | undefined;
      const content = candidates?.[0]?.content as Record<string, unknown> | undefined;
      const partsList = content?.parts as Array<Record<string, unknown>> | undefined;
      const cleaned = stripJsonCodeFences(String(partsList?.[0]?.text || ""));

      let rawObj: Record<string, unknown> = {};
      try {
        rawObj = JSON.parse(cleaned || "{}");
      } catch {
        return jsonResponse(502, {
          ok: false,
          error: "AI_INVALID_JSON: Kết quả đọc bảng chiết khấu không đúng định dạng JSON.",
          upstreamStatus: 502,
          durationMs: discRes.durationMs,
        });
      }

      const byCode = new Map<string, Record<string, unknown>>();
      const rawList = Array.isArray(rawObj?.items) ? rawObj.items : [];
      for (const entry of rawList) {
        if (!entry || typeof entry !== "object") continue;
        const rec = entry as Record<string, unknown>;
        const code = mapCanonicalFuelCode(rec.item_code || rec.code, rec.item_name || rec.name, catalogItems);
        if (!code || byCode.has(code)) continue;
        const discRaw = parseVndInteger(rec.discount_per_liter ?? rec.discount ?? rec.ck);
        const netRaw = parseRetailVndPrice(rec.net_unit_price ?? rec.unit_price ?? rec.price);
        if ((discRaw === null || discRaw < 0 || discRaw > 10000) && netRaw === null) continue;
        const catDef = Array.isArray(catalogItems)
          ? catalogItems.find((c) => String(c?.item_code || "").trim().toUpperCase() === code)
          : null;
        const canonDef = CANONICAL_FUEL_ITEMS.find((c) => c.item_code === code);
        byCode.set(code, {
          item_code: code,
          item_name: String(catDef?.item_name || canonDef?.item_name || rec.item_name || code).trim(),
          discount_per_liter: discRaw !== null && discRaw >= 0 && discRaw <= 10000 ? discRaw : 0,
          net_unit_price: netRaw,
        });
      }

      const normalizedItems = Array.from(byCode.values());
      if (normalizedItems.length === 0) {
        return jsonResponse(422, {
          ok: false,
          error: "AI_NO_VALID_DISCOUNTS: Không tìm thấy mức chiết khấu hợp lệ trong ảnh/tin nhắn.",
          upstreamStatus: 422,
          durationMs: discRes.durationMs,
        });
      }

      const rawDate = String(rawObj?.effectiveDate || rawObj?.effective_date || "").trim();
      let effectiveDate = "";
      if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) effectiveDate = rawDate;
      else {
        const dmy = rawDate.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
        if (dmy) effectiveDate = `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
      }

      return jsonResponse(200, {
        ok: true,
        data: {
          effectiveDate,
          depotName: String(rawObj?.depotName || rawObj?.depot_name || "Kho Petrolimex NB").trim(),
          supplierName: String(rawObj?.supplierName || rawObj?.supplier_name || "CÔNG TY TNHH MTV PETROLIMEX SÀI GÒN").trim(),
          items: normalizedItems,
        },
        source: rawFileBase64 ? "AI_DISCOUNT_IMAGE" : "AI_DISCOUNT_TEXT",
        model: discRes.model,
        fallbackUsed: discRes.fallbackUsed,
        durationMs: discRes.durationMs,
      });
    }

    // Nhánh 1C: Kéo giá bán lẻ trực tuyến Việt Nam (thay thế fuel-price-sync FETCH_ONLINE)
    if (action === "FETCH_RETAIL_PRICES") {
      const portalStartedAt = Date.now();
      const portals = [
        { name: "Petrolimex", url: "https://www.petrolimex.com.vn/" },
        { name: "PVOIL", url: "https://www.pvoil.com.vn/truyen-thong/tin-gia-xang-dau" },
      ];
      const portalErrors: string[] = [];

      for (const portal of portals) {
        try {
          const res = await fetch(portal.url, {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
              Accept: "text/html,application/xhtml+xml",
            },
            signal: AbortSignal.timeout(12000),
          });
          if (!res.ok) {
            portalErrors.push(`${portal.name}: HTTP ${res.status}`);
            continue;
          }
          const html = await res.text();
          const plain = stripHtmlToPlainText(html);
          let extracted = parseRetailPricesFromPortalText(plain);

          // Nếu trang HTML thay đổi bố cục khiến regex bắt ít hơn 2 mặt hàng, dùng AI trích gọn từ snippet text
          if (extracted.items.length < 2 && geminiApiKey && plain.length > 100) {
            const relevantLines = plain
              .split(/\r?\n/)
              .filter((ln) => /ron|e5|e10|do|điêzen|diesel|xăng|dầu|vùng|giá/i.test(ln))
              .slice(0, 60)
              .join("\n")
              .slice(0, 6000);
            if (relevantLines.length > 40) {
              const aiPortalRes = await callGeminiWithFallback({
                geminiApiKey,
                requestedModel: body?.model,
                optimizeOcrThinking: true,
                perModelTimeoutMs: 12000,
                totalBudgetMs: 22000,
                buildRequestBody: (_m, thinkingConfig) => ({
                  contents: [
                    {
                      parts: [
                        {
                          text: `${DEFAULT_PRICE_NOTICE_PROMPT}\n\nBẢNG GIÁ PORTAL (${portal.name}):\n${relevantLines}`,
                        },
                      ],
                    },
                  ],
                  generationConfig: {
                    responseMimeType: "application/json",
                    temperature: 0.1,
                    maxOutputTokens: 1024,
                    ...(thinkingConfig ? { thinkingConfig } : {}),
                  },
                }),
              });
              if (aiPortalRes.ok && aiPortalRes.json) {
                const cands = aiPortalRes.json.candidates as Array<Record<string, unknown>> | undefined;
                const ctn = cands?.[0]?.content as Record<string, unknown> | undefined;
                const pts = ctn?.parts as Array<Record<string, unknown>> | undefined;
                const rawAiPortal = stripJsonCodeFences(String(pts?.[0]?.text || ""));
                if (rawAiPortal) {
                  try {
                    const parsedAiPortal = normalizePriceNoticePayload(JSON.parse(rawAiPortal));
                    if (parsedAiPortal.items.length >= 2) {
                      extracted = {
                        items: parsedAiPortal.items.map((it) => ({
                          item_code: String(it.item_code),
                          item_name: String(it.item_name),
                          region1: Number(it.region1),
                          region2: it.region2 !== null ? Number(it.region2) : null,
                          zone1_new: Number(it.region1),
                          zone2_new: it.region2 !== null ? Number(it.region2) : null,
                        })),
                        effectiveDate: parsedAiPortal.effectiveDate,
                      };
                    }
                  } catch {
                    // ignore JSON parse failure, continue to next portal
                  }
                }
              }
            }
          }

          if (extracted.items.length >= 2) {
            return jsonResponse(200, {
              ok: true,
              source: `ONLINE_${portal.name.toUpperCase()}`,
              source_portal: portal.name,
              durationMs: Date.now() - portalStartedAt,
              data: {
                dispatchNumber: "",
                bct_dispatch_no: "",
                effectiveTime: "15:00",
                effective_time: "15:00",
                effectiveDate: extracted.effectiveDate,
                effective_date: extracted.effectiveDate,
                source_portal: portal.name,
                items: extracted.items,
              },
            });
          }
          portalErrors.push(`${portal.name}: Không đọc được bảng giá hợp lệ`);
        } catch (err: unknown) {
          const reason = err instanceof Error ? err.message : "Timeout/lỗi kết nối";
          portalErrors.push(`${portal.name}: ${sanitizeErrorText(reason).slice(0, 100)}`);
        }
      }

      return jsonResponse(502, {
        ok: false,
        error: sanitizeErrorText(
          `RETAIL_PORTAL_UNAVAILABLE: Không kéo được giá bán lẻ trực tuyến (${portalErrors.join(" | ")}). Vui lòng dùng Tải ảnh/PDF công văn hoặc Dán tin Zalo.`
        ),
        upstreamStatus: 502,
        durationMs: Date.now() - portalStartedAt,
      });
    }

    // Nhánh 1B: AI Định khoản hàng loạt Hóa đơn điện tử (TT99 + chuẩn Hà Sơn Petro)
    if (action === "CLASSIFY_GDT_INVOICES") {
      const userRole = String(security.role || "").toUpperCase();
      if (!["DIRECTOR", "ACCOUNTANT"].includes(userRole)) {
        return jsonResponse(403, {
          ok: false,
          error: "RBAC_DENIED: Chỉ Giám đốc hoặc Kế toán được dùng AI định khoản hóa đơn.",
        });
      }
      if (!geminiApiKey) {
        return jsonResponse(503, {
          ok: false,
          error: "AI_SERVICE_UNCONFIGURED: Máy chủ chưa cấu hình GEMINI_API_KEY.",
        });
      }
      const rawInvoices = Array.isArray(body?.invoices) ? body.invoices.slice(0, 50) : [];
      if (rawInvoices.length === 0) {
        return jsonResponse(200, { ok: true, model: "none", suggestions: [] });
      }

      const compactInvoices = rawInvoices.map((inv: Record<string, unknown>) => ({
        id: String(inv?.id || ""),
        series_no: `${String(inv?.invoice_series || "")}/${String(inv?.invoice_no || "")}`,
        date: String(inv?.invoice_date || ""),
        seller: String(inv?.seller_name || "").slice(0, 140),
        seller_tax: String(inv?.seller_tax_code || "").slice(0, 20),
        subtotal: Number(inv?.total_before_tax || 0),
        env_tax: Number(inv?.env_tax_amount || 0),
        vat: Number(inv?.total_tax || 0),
        total: Number(inv?.total_amount || 0),
        tct_status: String(inv?.tct_status || "ORIGINAL"),
        items: String(inv?.items_summary || "").slice(0, 240),
      }));

      const classifyPrompt = `Bạn là Kế toán trưởng doanh nghiệp bán lẻ Xăng dầu Việt Nam áp dụng Thông tư 99/2025/TT-BTC (ERP Hà Sơn Petro).
Hãy phân loại định khoản hóa đơn MUA VÀO cho danh sách JSON dưới đây. Trả về DUY NHẤT JSON hợp lệ theo dạng:
{"suggestions":[{"id":"...","posting_mode":"INVENTORY_STOCK|SERVICE_EXPENSE|ASSET_OR_TOOL","asset_kind":"ASSET|TOOL","debit_account":"1561|6428|635|6427|6421|641|242|211","credit_account":"331","vat_group":1,"is_cit_deductible":true,"confidence":"HIGH|MEDIUM|REVIEW","reason":"Giải thích ngắn tiếng Việt dưới 90 ký tự"}]}

QUY TẮC BẮT BUỘC CỦA HÀ SƠN PETRO:
1. Mua xăng dầu (RON 95, E5, DO, dầu nhờn, hoặc env_tax > 0): posting_mode="INVENTORY_STOCK", debit_account="1561", vat_group=1.
2. Phí ngân hàng (Shinhan, ACB, MBBank, VCB, BIDV, Techcombank...): posting_mode="SERVICE_EXPENSE", debit_account="6428", confidence="HIGH".
3. Chi phí lãi vay / lãi tín dụng: posting_mode="SERVICE_EXPENSE", debit_account="635", confidence="HIGH".
4. Phần mềm HĐĐT (M-Invoice, VNPT, MISA, chữ ký số), internet, điện nước, dịch vụ văn phòng: posting_mode="SERVICE_EXPENSE", debit_account="6427" (hoặc "641" nếu phục vụ trực tiếp cửa hàng/trạm xăng).
5. Nhà hàng, ăn uống, tiếp khách, quà biếu: posting_mode="SERVICE_EXPENSE", debit_account="6428", confidence="REVIEW" (nhắc kế toán kiểm tra điều kiện chi phí được trừ TNDN B4).
6. Thiết bị/máy móc/tài sản >= 30.000.000 đ (KHÔNG phải xăng dầu): posting_mode="ASSET_OR_TOOL", asset_kind="ASSET", debit_account="211", confidence="REVIEW".
7. CCDC/sửa chữa lớn phân bổ nhiều kỳ (3-30 triệu): posting_mode="ASSET_OR_TOOL", asset_kind="TOOL", debit_account="242", confidence="REVIEW".
8. Hóa đơn có tct_status="ADJUSTED" hoặc thiếu chi tiết mặt hàng (items rỗng): đặt confidence="REVIEW".
9. credit_account mặc định luôn là "331" (hoặc "1121" nếu là phí ngân hàng tự trừ tài khoản).

DANH SÁCH HÓA ĐƠN:
${JSON.stringify(compactInvoices)}`;

      const aiRes = await callGeminiWithFallback({
        geminiApiKey,
        requestedModel: body?.model,
        optimizeOcrThinking: true,
        perModelTimeoutMs: 18000,
        totalBudgetMs: 36000,
        buildRequestBody: (_m, thinkingConfig) => ({
          contents: [{ parts: [{ text: classifyPrompt }] }],
          generationConfig: {
            responseMimeType: "application/json",
            temperature: 0.1,
            maxOutputTokens: 4096,
            ...(thinkingConfig ? { thinkingConfig } : {}),
          },
        }),
      });

      if (!aiRes.ok || !aiRes.json) {
        return jsonResponse(aiRes.upstreamStatus || 502, {
          ok: false,
          error: sanitizeErrorText(aiRes.error || "Gemini AI tạm thời không phản hồi khi phân loại hóa đơn."),
        });
      }

      const cands = aiRes.json.candidates as Array<Record<string, unknown>> | undefined;
      const ctn = cands?.[0]?.content as Record<string, unknown> | undefined;
      const pts = ctn?.parts as Array<Record<string, unknown>> | undefined;
      const rawText = stripJsonCodeFences(String(pts?.[0]?.text || ""));
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        parsed = null;
      }

      const allowedModes = new Set(["INVENTORY_STOCK", "SERVICE_EXPENSE", "ASSET_OR_TOOL"]);
      const allowedConf = new Set(["HIGH", "MEDIUM", "REVIEW"]);
      const rawSuggestions = Array.isArray(parsed?.suggestions) ? parsed.suggestions : [];
      const suggestions = rawSuggestions
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object" && s.id))
        .map((s) => {
          const mode = String(s.posting_mode || "SERVICE_EXPENSE").toUpperCase();
          const conf = String(s.confidence || "MEDIUM").toUpperCase();
          const vatG = Number(s.vat_group || 1);
          return {
            id: String(s.id),
            posting_mode: allowedModes.has(mode) ? mode : "SERVICE_EXPENSE",
            asset_kind: String(s.asset_kind || "TOOL").toUpperCase() === "ASSET" ? "ASSET" : "TOOL",
            debit_account: String(s.debit_account || "6427").trim().slice(0, 12),
            credit_account: String(s.credit_account || "331").trim().slice(0, 12),
            vat_group: vatG >= 1 && vatG <= 5 ? vatG : 1,
            is_cit_deductible: s.is_cit_deductible !== false,
            confidence: allowedConf.has(conf) ? conf : "MEDIUM",
            reason: String(s.reason || "Gợi ý từ Gemini AI").trim().slice(0, 140),
          };
        });

      return jsonResponse(200, {
        ok: true,
        model: aiRes.model,
        fallbackUsed: aiRes.fallbackUsed,
        suggestions,
      });
    }

    // Nhánh 2: Đồng bộ giá dầu thế giới & tỷ giá VCB cho WorldMarketMacro
    if (action === "FETCH_MARKET_INTEL" || (!prompt && !imageBase64)) {
      const intel = await fetchLiveWorldMarketIntel(geminiApiKey, Boolean(body?.forceRefresh));
      return jsonResponse(200, intel);
    }

    const mimeType = String(body?.mimeType || "image/jpeg").trim();
    const responseMimeType = String(body?.responseMimeType || "application/json").trim();

    if (prompt.length > 24000) {
      return jsonResponse(400, { ok: false, error: "VALIDATION_ERROR: Prompt vượt quá giới hạn ký tự cho phép." });
    }
    if (!geminiApiKey) {
      return jsonResponse(503, {
        ok: false,
        error: "AI_SERVICE_UNCONFIGURED: Máy chủ chưa cấu hình secret phân tích thị trường.",
      });
    }

    const parts: Array<Record<string, unknown>> = [];
    if (prompt) parts.push({ text: prompt });
    if (imageBase64) {
      const parsedExtraImg = parseBase64ImageInput(imageBase64, mimeType);
      parts.push({
        inline_data: {
          mime_type: parsedExtraImg.mimeType,
          data: parsedExtraImg.data,
        },
      });
    }

    const temperatureVal = typeof body?.temperature === "number" ? Math.min(1, Math.max(0, body.temperature)) : 0.15;
    const generalRes = await callGeminiWithFallback({
      geminiApiKey,
      requestedModel: body?.model,
      allowThinkingLow: false,
      perModelTimeoutMs: 18000,
      totalBudgetMs: 40000,
      buildRequestBody: () => ({
        contents: [{ parts }],
        generationConfig: {
          responseMimeType,
          temperature: temperatureVal,
        },
      }),
    });

    if (!generalRes.ok || !generalRes.json) {
      const status = generalRes.upstreamStatus || 502;
      return jsonResponse(status >= 400 && status < 600 ? status : 502, {
        ok: false,
        error: sanitizeErrorText(generalRes.error || "AI_UPSTREAM_ERROR: Dịch vụ phân tích không phản hồi."),
        upstreamStatus: status,
        attemptedModels: generalRes.attemptedModels,
      });
    }

    const candidates = generalRes.json.candidates as Array<Record<string, unknown>> | undefined;
    const content = candidates?.[0]?.content as Record<string, unknown> | undefined;
    const partsList = content?.parts as Array<Record<string, unknown>> | undefined;
    const rawText = String(partsList?.[0]?.text || "");
    let parsedData: unknown = null;
    if (responseMimeType === "application/json" && rawText) {
      try {
        parsedData = JSON.parse(stripJsonCodeFences(rawText));
      } catch {
        parsedData = null;
      }
    }

    return jsonResponse(200, {
      ok: true,
      model: generalRes.model,
      fallbackUsed: generalRes.fallbackUsed,
      attemptedModels: generalRes.attemptedModels,
      text: rawText,
      data: parsedData,
      usage: generalRes.json.usageMetadata || null,
    });
  } catch (err: unknown) {
    const safeMsg = err instanceof Error ? err.message.replace(/key=[^&\s]+/gi, "key=[REDACTED]") : "Lỗi xử lý ai-market-proxy";
    return jsonResponse(500, { ok: false, error: safeMsg });
  }
});
