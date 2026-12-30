/**
 * gdtInvoiceService.js — Tầng dịch vụ Kho Hóa đơn Điện tử (HĐĐT) 100% Web-native
 *
 * Tuân thủ ARCHITECTURE_RULES.md:
 * - Single Source of Truth trên Supabase (`public.gdt_invoices` + Private Bucket `erp-attachments`)
 * - Lớp 1: Đồng bộ trực tiếp Cổng TCT qua Edge Function `gdt-invoice-proxy` (chia khung 1–3 ngày + cursor `state`)
 * - Lớp 2: Dự phòng tải lên lô file `.xml` / `.zip` giải nén ngay trên trình duyệt bằng `fflate` (chỉ upload `.xml`)
 * - Map chính xác 6 trạng thái `tthai` TCT (`1..6`), tuyệt đối không lưu Base64 hay mật khẩu Cổng thuế xuống DB/localStorage
 */

import { unzipSync } from 'fflate';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { parseGdtXmlToRecord } from '../utils/xmlInvoiceParser.js';
import { parseTctExcelBuffer, buildGdtNaturalKey } from '../utils/tctExcelParser.js';
import {
  PRIVATE_STORAGE_BUCKET,
  MAX_ATTACHMENT_BYTES,
  buildServiceResponse,
  getPaginationRange,
  invalidateCachePrefix,
  rollbackUploadedAttachments,
  writeAuditLog,
} from './serviceUtils.js';

export const GDT_EDGE_FUNCTION_NAME = 'gdt-invoice-proxy';
const GDT_CACHE_PREFIX = 'gdt_invoices:';
const MAX_PAGES_PER_CHUNK = 200;
const REGULAR_PROCESS_STATUSES = ['5', '6', '7'];
// Relay server.mjs đã tự giãn cách tối thiểu 1000ms/request lên CQT, nên phía client chỉ đệm nhẹ để tránh chờ trùng lặp
const DEFAULT_PAGE_DELAY_MS = 600;
const DEFAULT_INTER_CHUNK_DELAY_MS = 1500;
const DEFAULT_HYDRATE_DELAY_MS = 1100;
const RATE_LIMIT_BACKOFF_MS = [5000, 8000, 12000, 16000, 20000];

function isRateLimit429(res) {
  if (!res || res.ok) return false;
  if (Number(res.status) === 429) return true;
  if (String(res.errorCode || '').toUpperCase() === 'GDT_RATE_LIMIT') return true;
  return /HTTP\s*429|giới hạn tần suất|too many requests/i.test(String(res.error || ''));
}

function sleepAbortable(ms, abortSignal) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (abortSignal?.aborted) return resolve();
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    abortSignal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

export const GDT_INVOICE_SELECT_COLUMNS = [
  'id',
  'company_id',
  'station_id',
  'direction',
  'source_type',
  'is_pos_sco',
  'seller_tax_code',
  'seller_name',
  'buyer_tax_code',
  'buyer_name',
  'invoice_form',
  'invoice_series',
  'invoice_no',
  'invoice_date',
  'lookup_code',
  'tct_status',
  'tct_status_raw',
  'tct_alert_flag',
  'total_before_tax',
  'env_tax_amount',
  'total_tax',
  'total_amount',
  'vat_group',
  'is_cit_deductible',
  'tax_exclusion_reason',
  'items',
  'xml_storage_path',
  'pdf_storage_path',
  'accounting_status',
  'linked_voucher_id',
  'linked_purchase_invoice_id',
  'linked_sales_invoice_id',
  'linked_shift_log_id',
  'matched_reconciliation_id',
  'synced_at',
  'created_by',
  'version',
  'created_at',
  'updated_at',
].join(', ');

/**
 * Chuẩn hóa 6 mã trạng thái `tthai` của Tổng cục Thuế:
 * 1=ORIGINAL, 2=REPLACEMENT (Hợp lệ), 3=ADJUSTMENT (Hợp lệ),
 * 4=REPLACED (Bị thay thế - Chặn), 5=ADJUSTED (Bị điều chỉnh), 6=CANCELLED (Đã hủy - Chặn)
 */
export const TCT_STATUS_META = {
  ORIGINAL: {
    code: 'ORIGINAL',
    rawCode: '1',
    label: 'Hóa đơn gốc',
    blocked: false,
    tone: 'emerald',
  },
  REPLACEMENT: {
    code: 'REPLACEMENT',
    rawCode: '2',
    label: 'Hóa đơn thay thế (Hợp lệ)',
    blocked: false,
    tone: 'blue',
  },
  ADJUSTMENT: {
    code: 'ADJUSTMENT',
    rawCode: '3',
    label: 'Hóa đơn điều chỉnh (Hợp lệ)',
    blocked: false,
    tone: 'indigo',
  },
  REPLACED: {
    code: 'REPLACED',
    rawCode: '4',
    label: 'Đã bị thay thế (Chặn)',
    blocked: true,
    tone: 'rose',
  },
  ADJUSTED: {
    code: 'ADJUSTED',
    rawCode: '5',
    label: 'Đã bị điều chỉnh',
    blocked: false,
    tone: 'amber',
  },
  CANCELLED: {
    code: 'CANCELLED',
    rawCode: '6',
    label: 'Đã bị hủy (Chặn)',
    blocked: true,
    tone: 'rose',
  },
};

export function mapTctStatusCode(rawTthai) {
  const raw = String(rawTthai ?? '1').trim().toUpperCase();
  switch (raw) {
    case '1':
    case 'ORIGINAL':
      return { tct_status: 'ORIGINAL', tct_status_raw: raw };
    case '2':
    case 'REPLACEMENT':
      return { tct_status: 'REPLACEMENT', tct_status_raw: raw };
    case '3':
    case 'ADJUSTMENT':
      return { tct_status: 'ADJUSTMENT', tct_status_raw: raw };
    case '4':
    case 'REPLACED':
      return { tct_status: 'REPLACED', tct_status_raw: raw };
    case '5':
    case 'ADJUSTED':
      return { tct_status: 'ADJUSTED', tct_status_raw: raw };
    case '6':
    case 'CANCELLED':
      return { tct_status: 'CANCELLED', tct_status_raw: raw };
    default:
      return { tct_status: 'ORIGINAL', tct_status_raw: raw || '1' };
  }
}

export function isTctStatusBlocked(statusOrRaw) {
  const { tct_status } = mapTctStatusCode(statusOrRaw);
  return tct_status === 'CANCELLED' || tct_status === 'REPLACED';
}

export function getTctStatusMeta(statusOrRaw) {
  const { tct_status } = mapTctStatusCode(statusOrRaw);
  return TCT_STATUS_META[tct_status] || TCT_STATUS_META.ORIGINAL;
}

/**
 * Chia khoảng ngày [fromDate, toDate] (YYYY-MM-DD) thành các khung nhỏ 1–3 ngày
 * để tránh timeout khi kéo hàng nghìn hóa đơn bán lẻ xăng dầu.
 */
export function splitDateRangeIntoChunks(fromDate, toDate, chunkDays = 2) {
  const startMatch = String(fromDate || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const endMatch = String(toDate || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!startMatch || !endMatch) {
    throw new Error('Khoảng ngày đồng bộ phải có định dạng YYYY-MM-DD.');
  }

  const startUtc = Date.UTC(Number(startMatch[1]), Number(startMatch[2]) - 1, Number(startMatch[3]));
  const endUtc = Date.UTC(Number(endMatch[1]), Number(endMatch[2]) - 1, Number(endMatch[3]));
  if (endUtc < startUtc) {
    throw new Error('Ngày kết thúc phải lớn hơn hoặc bằng ngày bắt đầu.');
  }

  const stepDays = Math.min(31, Math.max(1, Math.floor(Number(chunkDays) || 15)));
  const dayMs = 24 * 60 * 60 * 1000;
  const chunks = [];

  const fmtUtc = (ms) => new Date(ms).toISOString().slice(0, 10);

  let cursor = startUtc;
  while (cursor <= endUtc) {
    const chunkEnd = Math.min(endUtc, cursor + (stepDays - 1) * dayMs);
    chunks.push({
      fromDate: fmtUtc(cursor),
      toDate: fmtUtc(chunkEnd),
    });
    cursor = chunkEnd + dayMs;
  }

  return chunks;
}

function generateSecureUuid() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error('Trình duyệt không hỗ trợ Web Crypto API.');
}

function assertSupabaseReady() {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase chưa được cấu hình. Không thể kết nối dịch vụ HĐĐT.');
  }
}

async function invokeGdtProxy(body) {
  assertSupabaseReady();
  const { data, error } = await supabase.functions.invoke(GDT_EDGE_FUNCTION_NAME, {
    body,
  });

  if (error) {
    let parsedMsg = error.message || 'Lỗi kết nối Edge Function gdt-invoice-proxy.';
    let errorCode = 'EDGE_INVOKE_ERROR';
    let tokenExpired = false;

    if (error.context && typeof error.context.json === 'function') {
      try {
        const errPayload = await error.context.json();
        if (errPayload?.error) parsedMsg = errPayload.error;
        if (errPayload?.errorCode) errorCode = errPayload.errorCode;
        if (errPayload?.tokenExpired) tokenExpired = true;
      } catch {
        // giữ nguyên message mặc định
      }
    }

    return {
      ok: false,
      errorCode,
      tokenExpired,
      error: parsedMsg,
    };
  }

  return data || { ok: false, errorCode: 'EMPTY_RESPONSE', error: 'Phản hồi rỗng từ gdt-invoice-proxy.' };
}

// =============================================================================
// 1. CÁC HÀM GỌI EDGE FUNCTION CỔNG THUẾ (LỚP 1 — 100% WEB-NATIVE)
// =============================================================================

export async function gdtCheckConnection() {
  return await invokeGdtProxy({ action: 'check_connection' });
}

export async function gdtGetCaptcha() {
  return await invokeGdtProxy({ action: 'get_captcha' });
}

export async function gdtAuthenticate({ username, password, ckey, cvalue, gdtCookies = {} }) {
  return await invokeGdtProxy({
    action: 'authenticate',
    username: String(username || '').trim(),
    password: String(password || ''),
    ckey: String(ckey || '').trim(),
    cvalue: String(cvalue || '').trim(),
    gdtCookies: gdtCookies && typeof gdtCookies === 'object' ? gdtCookies : {},
  });
}

export async function gdtFetchInvoicePage({
  gdtToken,
  gdtCookies = {},
  direction = 'INBOUND',
  queryMode = 'REGULAR',
  processStatus = null,
  fromDate,
  toDate,
  size = 50,
  allowLargeSize = false,
  state = null,
  ckey = null,
  cvalue = null,
}) {
  const maxAllowed = queryMode === 'POS_SCO' && allowLargeSize ? 500 : 50;
  return await invokeGdtProxy({
    action: 'fetch_page',
    gdtToken,
    gdtCookies: gdtCookies && typeof gdtCookies === 'object' ? gdtCookies : {},
    direction: direction === 'OUTBOUND' ? 'OUTBOUND' : 'INBOUND',
    queryMode: queryMode === 'POS_SCO' ? 'POS_SCO' : 'REGULAR',
    processStatus: processStatus != null && String(processStatus).trim() ? String(processStatus).trim() : null,
    fromDate,
    toDate,
    size: Math.min(maxAllowed, Math.max(1, Number(size) || 50)),
    allowLargeSize: Boolean(allowLargeSize),
    state: state || null,
    ...(ckey && cvalue ? { ckey: String(ckey).trim(), cvalue: String(cvalue).trim() } : {}),
  });
}

export async function gdtDownloadXml({
  gdtToken,
  gdtCookies = {},
  nbmst,
  khmshdon = '1',
  khhdon,
  shdon,
  direction = 'INBOUND',
  invoiceDate,
  isPosSco = false,
}) {
  return await invokeGdtProxy({
    action: 'download_xml',
    gdtToken,
    gdtCookies: gdtCookies && typeof gdtCookies === 'object' ? gdtCookies : {},
    nbmst,
    khmshdon,
    khhdon,
    shdon,
    direction: direction === 'OUTBOUND' ? 'OUTBOUND' : 'INBOUND',
    invoiceDate,
    isPosSco: Boolean(isPosSco),
  });
}

export async function gdtViewHtml({
  gdtToken,
  gdtCookies = {},
  nbmst,
  khmshdon = '1',
  khhdon,
  shdon,
  isPosSco = false,
}) {
  return await invokeGdtProxy({
    action: 'view_html',
    gdtToken,
    gdtCookies: gdtCookies && typeof gdtCookies === 'object' ? gdtCookies : {},
    nbmst,
    khmshdon,
    khhdon,
    shdon,
    isPosSco: Boolean(isPosSco),
  });
}

/**
 * Gọi Gemini AI phía server (qua Edge Function `ai-market-proxy` action `CLASSIFY_GDT_INVOICES`)
 * để phân loại định khoản hàng loạt cho các hóa đơn mua vào chưa khớp luật cứng.
 */
export async function classifyGdtInvoicesWithAi(invoices = []) {
  if (!Array.isArray(invoices) || invoices.length === 0) {
    return { ok: true, model: 'local', suggestions: [] };
  }
  assertSupabaseReady();
  const { data, error } = await supabase.functions.invoke('ai-market-proxy', {
    body: {
      action: 'CLASSIFY_GDT_INVOICES',
      invoices: invoices.slice(0, 50),
    },
  });
  if (error) {
    return {
      ok: false,
      error: error.message || 'Không gọi được dịch vụ Gemini AI phân loại hóa đơn.',
      suggestions: [],
    };
  }
  return data || { ok: false, error: 'Phản hồi rỗng từ dịch vụ AI.', suggestions: [] };
}

/**
 * Lưu lô hóa đơn lên DB qua RPC `upsert_gdt_invoices_batch_rpc` (chống trùng & cảnh báo TCT).
 */
export async function upsertGdtInvoicesBatch(items = []) {
  if (!Array.isArray(items) || items.length === 0) {
    return { success: true, inserted: 0, updated: 0, alert_count: 0, alerts: [], ids: [] };
  }
  assertSupabaseReady();
  const { data, error } = await supabase.rpc('upsert_gdt_invoices_batch_rpc', {
    p_items: items,
  });
  if (error) {
    throw new Error(error.message || 'Lỗi lưu lô hóa đơn vào kho gdt_invoices.');
  }
  invalidateCachePrefix(GDT_CACHE_PREFIX);
  return data || { success: true, inserted: 0, updated: 0, alert_count: 0, alerts: [], ids: [] };
}

/**
 * Đồng bộ hóa đơn theo khung ngày 1–5 ngày, tách theo mã xử lý ttxly (5/6/7 cho HĐ thường, 8 cho Máy tính tiền)
 * & phân trang state cursor — kế thừa kỹ thuật chống block IP & chống hụt dữ liệu của bbpos-tax-portal:
 * - Giữ & cập nhật Cookie Jar xuyên suốt phiên
 * - Nghỉ tối thiểu 1s giữa các request và 3s giữa các khung ngày để tránh tường lửa CQT chặn IP
 * - Lưu từng trang ngay xuống Supabase DB -> không mất dữ liệu nếu tạm dừng / hết phiên / cần nhập CAPTCHA mới cho POS_SCO
 * - Đối chiếu tổng `total` CQT báo với số thực nhận để cảnh báo nếu hụt hóa đơn
 */
export async function syncGdtInvoicesByDateChunks({
  gdtToken,
  gdtCookies = {},
  direction = 'INBOUND',
  fromDate,
  toDate,
  chunkDays = 5,
  includePosSco = false,
  scoCaptcha = null,
  pageSize = 50,
  pageDelayMs = DEFAULT_PAGE_DELAY_MS,
  interChunkDelayMs = DEFAULT_INTER_CHUNK_DELAY_MS,
  resumeFrom = null,
  onProgress = null,
  onCookiesChange = null,
  abortSignal = null,
}) {
  let activeCookies = gdtCookies && typeof gdtCookies === 'object' ? { ...gdtCookies } : {};
  const updateCookies = (next) => {
    if (next && typeof next === 'object') {
      activeCookies = { ...activeCookies, ...next };
      if (typeof onCookiesChange === 'function') {
        try {
          onCookiesChange(activeCookies);
        } catch {
          // bỏ qua lỗi callback UI
        }
      }
    }
  };

  if (!gdtToken) {
    return {
      ok: false,
      tokenExpired: true,
      captchaRequired: false,
      captchaRejected: false,
      errorCode: 'GDT_TOKEN_EXPIRED',
      error: 'Thiếu phiên đăng nhập Cổng TCT.',
      gdtCookies: activeCookies,
      fetchedCount: 0,
      inserted: 0,
      updated: 0,
      alerts: [],
      warnings: [],
    };
  }

  const chunks = splitDateRangeIntoChunks(fromDate, toDate, chunkDays);
  // Lập danh sách plan chuẩn CQT:
  // 1) Toàn bộ Hóa đơn thường (query, ttxly=5, 6, 7) qua từng chunk ngày
  // 2) Nhánh Hóa đơn máy tính tiền (sco-query, ttxly=8) trên toàn kỳ (vì mỗi request sco-query đòi 1 CAPTCHA)
  const plans = [];
  chunks.forEach((chunk, chunkIdx) => {
    for (const processStatus of REGULAR_PROCESS_STATUSES) {
      plans.push({
        queryMode: 'REGULAR',
        processStatus,
        fromDate: chunk.fromDate,
        toDate: chunk.toDate,
        chunkIdx,
      });
    }
  });
  if (includePosSco) {
    plans.push({
      queryMode: 'POS_SCO',
      processStatus: '8',
      fromDate,
      toDate,
      chunkIdx: chunks.length,
    });
  }

  const startPlanIdx = Number.isInteger(resumeFrom?.planIndex)
    ? Math.max(0, Math.min(plans.length, resumeFrom.planIndex))
    : 0;

  let fetchedCount = 0;
  let inserted = 0;
  let updated = 0;
  const alerts = [];
  const warnings = [];
  let pagesProcessed = 0;
  let captchaLeft = scoCaptcha?.ckey && scoCaptcha?.cvalue ? { ...scoCaptcha } : null;
  let prevChunkIdx = startPlanIdx < plans.length ? plans[startPlanIdx].chunkIdx : -1;

  const emitProgress = (extra = {}) => {
    if (typeof onProgress === 'function') {
      try {
        onProgress({
          direction,
          totalChunks: plans.length,
          fetchedCount,
          inserted,
          updated,
          alertCount: alerts.length,
          warningCount: warnings.length,
          pagesProcessed,
          ...extra,
        });
      } catch {
        // không làm gián đoạn luồng đồng bộ nếu callback UI lỗi
      }
    }
  };

  for (let pIdx = startPlanIdx; pIdx < plans.length; pIdx += 1) {
    const plan = plans[pIdx];
    const isSco = plan.queryMode === 'POS_SCO';
    const planLabel = `${plan.queryMode === 'POS_SCO' ? 'Máy tính tiền (sco-query)' : 'HĐ thường (query)'} ttxly=${plan.processStatus} (${plan.fromDate}→${plan.toDate})`;

    // Nghỉ giữa các chunk ngày khác nhau để tránh CQT khóa IP
    if (pIdx > startPlanIdx && plan.chunkIdx !== prevChunkIdx && !isSco) {
      await sleepAbortable(interChunkDelayMs, abortSignal);
    }
    prevChunkIdx = plan.chunkIdx;

    let state = pIdx === startPlanIdx && resumeFrom?.state ? resumeFrom.state : null;
    let planFetched = pIdx === startPlanIdx && Number.isFinite(resumeFrom?.foundInPlan) ? resumeFrom.foundInPlan : 0;
    let expectedTotal = pIdx === startPlanIdx && Number.isFinite(resumeFrom?.expectedInPlan) ? resumeFrom.expectedInPlan : null;
    const seenCursors = new Set();
    let pageInPlan = 0;

    while (pageInPlan < MAX_PAGES_PER_CHUNK) {
      if (abortSignal?.aborted) {
        return {
          ok: false,
          aborted: true,
          tokenExpired: false,
          captchaRequired: false,
          captchaRejected: false,
          resumeCursor: {
            planIndex: pIdx,
            queryMode: plan.queryMode,
            processStatus: plan.processStatus,
            chunkFrom: plan.fromDate,
            chunkTo: plan.toDate,
            state,
            foundInPlan: planFetched,
            expectedInPlan: expectedTotal,
          },
          gdtCookies: activeCookies,
          fetchedCount,
          inserted,
          updated,
          alerts,
          warnings,
          error: 'Đã tạm dừng đồng bộ theo yêu cầu người dùng.',
        };
      }

      if (pagesProcessed > 0) {
        await sleepAbortable(pageDelayMs, abortSignal);
      }

      emitProgress({
        phase: 'FETCHING',
        queryMode: plan.queryMode,
        processStatus: plan.processStatus,
        completedChunks: pIdx,
        chunkFrom: plan.fromDate,
        chunkTo: plan.toDate,
        pageInChunk: pageInPlan + 1,
      });

      let capForReq = isSco ? captchaLeft : null;
      let pageRes = null;
      let rateLimitRetries = 0;

      while (true) {
        pageRes = await gdtFetchInvoicePage({
          gdtToken,
          gdtCookies: activeCookies,
          direction,
          queryMode: plan.queryMode,
          processStatus: plan.processStatus,
          fromDate: plan.fromDate,
          toDate: plan.toDate,
          size: pageSize,
          allowLargeSize: isSco,
          state,
          ckey: capForReq?.ckey ?? null,
          cvalue: capForReq?.cvalue ?? null,
        });

        if (pageRes?.gdtCookies) {
          updateCookies(pageRes.gdtCookies);
        }
        if (capForReq) {
          captchaLeft = null;
          capForReq = null;
        }

        if (isRateLimit429(pageRes) && rateLimitRetries < RATE_LIMIT_BACKOFF_MS.length && !abortSignal?.aborted) {
          const waitMs = RATE_LIMIT_BACKOFF_MS[rateLimitRetries];
          rateLimitRetries += 1;
          emitProgress({
            phase: 'RATE_LIMIT_WAIT',
            queryMode: plan.queryMode,
            processStatus: plan.processStatus,
            completedChunks: pIdx,
            chunkFrom: plan.fromDate,
            chunkTo: plan.toDate,
            pageInChunk: pageInPlan + 1,
            statusMessage: `Cổng Thuế tạm giới hạn tốc độ (429) — tự động nghỉ ${Math.round(waitMs / 1000)} giây rồi kéo tiếp (lần ${rateLimitRetries}/${RATE_LIMIT_BACKOFF_MS.length})...`,
          });
          await sleepAbortable(waitMs, abortSignal);
          if (abortSignal?.aborted) break;
          continue;
        }
        break;
      }

      if (abortSignal?.aborted) {
        continue;
      }

      if (!pageRes?.ok) {
        const isCaptchaRequired = Boolean(
          pageRes?.captchaRequired ||
            pageRes?.errorCode === 'CAPTCHA_REQUIRED' ||
            pageRes?.errorCode === 'CAPTCHA_REJECTED'
        );
        const isCaptchaRejected = Boolean(pageRes?.captchaRejected || pageRes?.errorCode === 'CAPTCHA_REJECTED');

        // Nhánh không tồn tại (404) -> ghi cảnh báo và bỏ qua nhánh này thay vì chết cả lượt
        if (pageRes?.errorCode === 'BRANCH_UNAVAILABLE') {
          warnings.push(`${planLabel}: ${pageRes.error}`);
          break;
        }

        return {
          ok: false,
          aborted: false,
          tokenExpired: Boolean(pageRes?.tokenExpired || pageRes?.errorCode === 'GDT_TOKEN_EXPIRED'),
          captchaRequired: isCaptchaRequired,
          captchaRejected: isCaptchaRejected,
          errorCode: pageRes?.errorCode || 'GDT_FETCH_FAILED',
          error: pageRes?.error || 'Lỗi tải trang hóa đơn từ Cổng TCT.',
          resumeCursor: {
            planIndex: pIdx,
            queryMode: plan.queryMode,
            processStatus: plan.processStatus,
            chunkFrom: plan.fromDate,
            chunkTo: plan.toDate,
            state,
            foundInPlan: planFetched,
            expectedInPlan: expectedTotal,
          },
          gdtCookies: activeCookies,
          fetchedCount,
          inserted,
          updated,
          alerts,
          warnings,
        };
      }

      const pageItems = Array.isArray(pageRes.items) ? pageRes.items : [];
      const rawCount = Number.isFinite(pageRes.rawCount) ? pageRes.rawCount : pageItems.length;
      if (expectedTotal === null && pageRes.total != null && Number.isFinite(Number(pageRes.total))) {
        expectedTotal = Number(pageRes.total);
      }

      fetchedCount += pageItems.length;
      planFetched += rawCount;
      pagesProcessed += 1;
      pageInPlan += 1;

      if (pageItems.length > 0) {
        const upsertRes = await upsertGdtInvoicesBatch(pageItems);
        inserted += Number(upsertRes?.inserted || 0);
        updated += Number(upsertRes?.updated || 0);
        if (Array.isArray(upsertRes?.alerts) && upsertRes.alerts.length > 0) {
          alerts.push(...upsertRes.alerts);
        }
      }

      const nextState = pageRes.nextState || null;
      emitProgress({
        phase: 'SAVED_PAGE',
        queryMode: plan.queryMode,
        processStatus: plan.processStatus,
        completedChunks: pIdx + (nextState ? 0 : 1),
        chunkFrom: plan.fromDate,
        chunkTo: plan.toDate,
        pageInChunk: pageInPlan,
      });

      if (!nextState) {
        if (expectedTotal !== null && expectedTotal > planFetched) {
          warnings.push(
            `${planLabel}: CQT báo ${expectedTotal} hóa đơn nhưng chỉ nhận được ${planFetched}; nên chia khung ngày nhỏ hơn rồi kéo lại.`
          );
        }
        break;
      }
      if (seenCursors.has(nextState) || nextState === state) {
        warnings.push(`${planLabel}: con trỏ phân trang bị lặp lại; dừng sớm nhánh này để tránh vòng lặp vô hạn.`);
        break;
      }
      seenCursors.add(nextState);
      state = nextState;
    }

    if (pageInPlan >= MAX_PAGES_PER_CHUNK) {
      warnings.push(`${planLabel}: đạt giới hạn ${MAX_PAGES_PER_CHUNK} trang; hãy chia khung ngày nhỏ hơn.`);
    }
  }

  emitProgress({
    phase: 'COMPLETED',
    completedChunks: plans.length,
  });

  return {
    ok: true,
    aborted: false,
    tokenExpired: false,
    captchaRequired: false,
    captchaRejected: false,
    resumeCursor: null,
    gdtCookies: activeCookies,
    fetchedCount,
    inserted,
    updated,
    alertCount: alerts.length,
    alerts,
    warnings,
  };
}

/**
 * Tải chi tiết dòng hàng (`items`), thuế BVMT (`env_tax_amount`) và tệp `.xml` gốc (Private Bucket `erp-attachments`)
 * cho danh sách hóa đơn đang thiếu XML hoặc thiếu dòng hàng.
 * - Khi tải được XML gốc: dùng chính `parseGdtXmlToRecord` để tách chuẩn xăng dầu + thuế BVMT (không cộng đúp).
 * - Khi CQT không trả XML: dùng fallback `/detail` lấy đủ tên hàng, ĐVT, số lượng, đơn giá, thuế suất.
 * - Lưu ngay từng hóa đơn qua `upsertGdtInvoicesBatch` nên tạm dừng giữa chừng cũng không mất dữ liệu.
 */
export async function hydrateGdtInvoiceDetailsBatch({
  gdtToken,
  gdtCookies = {},
  invoices = [],
  maxInvoices = 60,
  delayMs = DEFAULT_HYDRATE_DELAY_MS,
  onProgress = null,
  onCookiesChange = null,
  abortSignal = null,
}) {
  let activeCookies = gdtCookies && typeof gdtCookies === 'object' ? { ...gdtCookies } : {};
  const updateCookies = (next) => {
    if (next && typeof next === 'object') {
      activeCookies = { ...activeCookies, ...next };
      if (typeof onCookiesChange === 'function') {
        try {
          onCookiesChange(activeCookies);
        } catch {
          // bỏ qua lỗi callback UI
        }
      }
    }
  };

  if (!gdtToken) {
    return {
      ok: false,
      tokenExpired: true,
      error: 'Thiếu phiên đăng nhập Cổng TCT để tải chi tiết hóa đơn.',
      gdtCookies: activeCookies,
      total: 0,
      xmlSaved: 0,
      detailOnly: 0,
      failed: 0,
      errors: [],
    };
  }

  const missingTargets = (Array.isArray(invoices) ? invoices : []).filter((inv) => {
    if (!inv?.seller_tax_code || !inv?.invoice_series || !inv?.invoice_no) return false;
    const hasXml = Boolean(inv.xml_storage_path);
    const hasItems = Array.isArray(inv.items) && inv.items.length > 0;
    return !hasXml || !hasItems;
  });

  const targets = missingTargets.slice(0, Math.max(1, Number(maxInvoices) || 30));
  const remainingCount = Math.max(0, missingTargets.length - targets.length);
  let xmlSaved = 0;
  let detailOnly = 0;
  let failed = 0;
  const errors = [];

  for (let i = 0; i < targets.length; i += 1) {
    if (abortSignal?.aborted) {
      return {
        ok: false,
        aborted: true,
        tokenExpired: false,
        gdtCookies: activeCookies,
        total: targets.length,
        completed: i,
        remainingCount: missingTargets.length - i,
        xmlSaved,
        detailOnly,
        failed,
        errors,
      };
    }

    const inv = targets[i];
    const label = `${inv.invoice_series}/${inv.invoice_no}`;
    if (typeof onProgress === 'function') {
      try {
        onProgress({
          phase: 'HYDRATING_DETAILS',
          completed: i,
          total: targets.length,
          currentLabel: label,
          xmlSaved,
          detailOnly,
          failed,
        });
      } catch {
        // ignore UI progress callback error
      }
    }

    if (i > 0) {
      await sleepAbortable(delayMs, abortSignal);
    }

    let dl = null;
    let dlRateRetries = 0;
    while (true) {
      dl = await gdtDownloadXml({
        gdtToken,
        gdtCookies: activeCookies,
        nbmst: inv.seller_tax_code,
        khmshdon: inv.invoice_form || '1',
        khhdon: inv.invoice_series,
        shdon: inv.invoice_no,
        direction: inv.direction || 'INBOUND',
        invoiceDate: inv.invoice_date,
        isPosSco: Boolean(inv.is_pos_sco),
      });

      if (dl?.gdtCookies) {
        updateCookies(dl.gdtCookies);
      }

      if (isRateLimit429(dl) && dlRateRetries < 4 && !abortSignal?.aborted) {
        const waitMs = RATE_LIMIT_BACKOFF_MS[dlRateRetries] || 12000;
        dlRateRetries += 1;
        if (typeof onProgress === 'function') {
          try {
            onProgress({
              phase: 'RATE_LIMIT_WAIT',
              completed: i,
              total: targets.length,
              currentLabel: label,
              xmlSaved,
              detailOnly,
              failed,
              statusMessage: `Cổng Thuế tạm giới hạn tốc độ (429) khi tải XML ${label} — tự động nghỉ ${Math.round(waitMs / 1000)}s rồi tải tiếp (${dlRateRetries}/4)...`,
            });
          } catch {
            // ignore
          }
        }
        await sleepAbortable(waitMs, abortSignal);
        if (abortSignal?.aborted) break;
        continue;
      }
      break;
    }

    if (abortSignal?.aborted) {
      continue;
    }

    if (dl?.tokenExpired || dl?.errorCode === 'GDT_TOKEN_EXPIRED') {
      return {
        ok: false,
        aborted: false,
        tokenExpired: true,
        error: dl?.error || 'Phiên Cổng TCT hết hạn khi tải chi tiết hóa đơn.',
        gdtCookies: activeCookies,
        total: targets.length,
        completed: i,
        remainingCount: missingTargets.length - i,
        xmlSaved,
        detailOnly,
        failed,
        errors,
      };
    }

    if (!dl?.ok) {
      failed += 1;
      errors.push(`${label}: ${dl?.error || 'Không tải được chi tiết/XML'}`);
      continue;
    }

    let upsertPayload = null;
    if (dl.source === 'XML' && dl.xmlText) {
      const parsedRes = parseGdtXmlToRecord(dl.xmlText, {
        direction: inv.direction || 'INBOUND',
        sourceType: 'GDT_SYNC',
        xmlStoragePath: dl.xmlStoragePath || null,
      });
      if (parsedRes?.ok && parsedRes.record) {
        upsertPayload = {
          ...parsedRes.record,
          direction: inv.direction || parsedRes.record.direction || 'INBOUND',
          source_type: 'GDT_SYNC',
          is_pos_sco: Boolean(inv.is_pos_sco),
          invoice_form: inv.invoice_form || parsedRes.record.invoice_form || '1',
          tct_status: inv.tct_status || parsedRes.record.tct_status || 'ORIGINAL',
          tct_status_raw: inv.tct_status_raw || parsedRes.record.tct_status_raw || '1',
          xml_storage_path: dl.xmlStoragePath || inv.xml_storage_path || null,
          items:
            Array.isArray(parsedRes.record.items) && parsedRes.record.items.length > 0
              ? parsedRes.record.items
              : Array.isArray(dl.items)
                ? dl.items
                : [],
        };
      }
    }

    if (!upsertPayload) {
      const existingSubtotal = Number(inv.total_before_tax || 0);
      const existingEnvTax = Number(inv.env_tax_amount || 0);
      const existingVat = Number(inv.total_tax || 0);
      const existingTotal = Number(inv.total_amount || 0);
      let nextEnvTax = existingEnvTax;
      let nextSubtotal = existingSubtotal;
      if (dl.envTaxAmount > 0 && existingEnvTax === 0) {
        nextEnvTax = Math.round(Number(dl.envTaxAmount));
        // Nếu header CQT gộp BVMT vào tgtcthue (subtotal + vat ≈ total), tách ra để tránh cộng đúp khi hạch toán
        if (Math.abs(existingSubtotal + existingVat - existingTotal) <= 5 && existingSubtotal >= nextEnvTax) {
          nextSubtotal = Math.round(existingSubtotal - nextEnvTax);
        }
      }

      upsertPayload = {
        direction: inv.direction || 'INBOUND',
        source_type: inv.source_type || 'GDT_SYNC',
        is_pos_sco: Boolean(inv.is_pos_sco),
        seller_tax_code: inv.seller_tax_code,
        seller_name: inv.seller_name || '',
        buyer_tax_code: inv.buyer_tax_code || dl.buyerTaxCode || null,
        buyer_name: inv.buyer_name || dl.buyerName || null,
        invoice_form: inv.invoice_form || '1',
        invoice_series: inv.invoice_series,
        invoice_no: inv.invoice_no,
        invoice_date: inv.invoice_date,
        lookup_code: inv.lookup_code || dl.lookupCode || null,
        tct_status: inv.tct_status || 'ORIGINAL',
        tct_status_raw: inv.tct_status_raw || '1',
        total_before_tax: nextSubtotal,
        env_tax_amount: nextEnvTax,
        total_tax: existingVat,
        total_amount: existingTotal,
        xml_storage_path: dl.xmlStoragePath || inv.xml_storage_path || null,
        items: Array.isArray(dl.items) ? dl.items : Array.isArray(inv.items) ? inv.items : [],
      };
    }

    try {
      await upsertGdtInvoicesBatch([upsertPayload]);
      if (dl.source === 'XML' && dl.xmlStoragePath) xmlSaved += 1;
      else detailOnly += 1;
    } catch (err) {
      failed += 1;
      errors.push(`${label}: ${err?.message || 'Lỗi lưu chi tiết hóa đơn'}`);
    }
  }

  if (typeof onProgress === 'function') {
    try {
      onProgress({
        phase: 'HYDRATE_DONE',
        completed: targets.length,
        total: targets.length,
        xmlSaved,
        detailOnly,
        failed,
      });
    } catch {
      // ignore
    }
  }

  return {
    ok: true,
    aborted: false,
    tokenExpired: false,
    gdtCookies: activeCookies,
    total: targets.length,
    completed: targets.length,
    remainingCount,
    xmlSaved,
    detailOnly,
    failed,
    errors,
  };
}

// =============================================================================
// 2. LỚP 2 DỰ PHÒNG: GIẢI NÉN .ZIP / ĐỌC LÔ .XML TRÊN TRÌNH DUYỆT & UPLOAD .XML
// =============================================================================

function getNormalizedBaseStem(fileName = '') {
  const leaf = String(fileName || '').split(/[\\/]/).pop() || '';
  return leaf.replace(/\.[^.]+$/, '').trim().toLowerCase();
}

function isPdfMagicBytes(bytes) {
  return (
    bytes &&
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

/**
 * Pure helper: trích xuất danh sách `{ fileName, xmlText, xmlBytes, pairedPdfBytes, pairedPdfName }`
 * từ mảng File/Blob `.xml`, `.pdf` đi kèm hoặc `.zip` (tự ghép cặp XML + PDF gốc theo tên tệp).
 */
export async function extractXmlEntriesFromFiles(files = []) {
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const encoder = new TextEncoder();
  const xmlEntries = [];
  const standalonePdfs = new Map();
  const skipped = [];

  for (const file of Array.from(files || [])) {
    if (!file) continue;
    const rawName = String(file.name || 'invoice.xml').trim();
    const lowerName = rawName.toLowerCase();

    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      const isZip =
        lowerName.endsWith('.zip') ||
        (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04);

      if (isZip) {
        const unzipped = unzipSync(bytes);
        const zipXmls = [];
        const zipPdfs = new Map();
        let singleZipPdf = null;

        for (const [entryName, entryBytes] of Object.entries(unzipped)) {
          if (!entryBytes || entryBytes.length === 0) continue;
          if (entryName.includes('__MACOSX/') || entryName.split('/').pop()?.startsWith('._')) {
            continue;
          }
          const lowerEntry = entryName.toLowerCase();
          if (lowerEntry.endsWith('.xml')) {
            zipXmls.push({
              entryName,
              stem: getNormalizedBaseStem(entryName),
              fileName: `${rawName}::${entryName}`,
              xmlBytes: entryBytes,
              xmlText: decoder.decode(entryBytes),
            });
          } else if (lowerEntry.endsWith('.pdf') && isPdfMagicBytes(entryBytes)) {
            const pdfObj = { name: `${rawName}::${entryName}`, bytes: entryBytes };
            zipPdfs.set(getNormalizedBaseStem(entryName), pdfObj);
            singleZipPdf = zipPdfs.size === 1 ? pdfObj : null;
          }
        }

        if (zipXmls.length === 0) {
          skipped.push({ fileName: rawName, reason: 'File ZIP không chứa tệp .xml nào.' });
        } else {
          for (const x of zipXmls) {
            const matchedPdf =
              zipPdfs.get(x.stem) || (zipXmls.length === 1 && singleZipPdf ? singleZipPdf : null);
            xmlEntries.push({
              fileName: x.fileName,
              xmlBytes: x.xmlBytes,
              xmlText: x.xmlText,
              pairedPdfBytes: matchedPdf ? matchedPdf.bytes : null,
              pairedPdfName: matchedPdf ? matchedPdf.name : null,
            });
          }
        }
      } else if (lowerName.endsWith('.xml') || String(file.type || '').includes('xml')) {
        const xmlText = decoder.decode(bytes);
        xmlEntries.push({
          fileName: rawName,
          xmlBytes: bytes.length > 0 ? bytes : encoder.encode(xmlText),
          xmlText,
          pairedPdfBytes: null,
          pairedPdfName: null,
        });
      } else if (lowerName.endsWith('.pdf') || String(file.type || '').includes('pdf')) {
        if (isPdfMagicBytes(bytes)) {
          standalonePdfs.set(getNormalizedBaseStem(rawName), { name: rawName, bytes });
        } else {
          skipped.push({ fileName: rawName, reason: 'Tệp PDF không đúng định dạng chuẩn (%PDF-).' });
        }
      } else {
        skipped.push({ fileName: rawName, reason: 'Chỉ hỗ trợ tệp .xml, cặp .xml + .pdf hoặc .zip chứa hóa đơn.' });
      }
    } catch (err) {
      skipped.push({ fileName: rawName, reason: err?.message || 'Không thể đọc hoặc giải nén tệp.' });
    }
  }

  // Ghép cặp file .pdf rời (kéo-thả chung cùng .xml) theo tên file gốc
  if (standalonePdfs.size > 0) {
    const singleStandalonePdf = standalonePdfs.size === 1 ? Array.from(standalonePdfs.values())[0] : null;
    for (const entry of xmlEntries) {
      if (entry.pairedPdfBytes) continue;
      const stem = getNormalizedBaseStem(entry.fileName);
      const matched =
        standalonePdfs.get(stem) || (xmlEntries.length === 1 && singleStandalonePdf ? singleStandalonePdf : null);
      if (matched) {
        entry.pairedPdfBytes = matched.bytes;
        entry.pairedPdfName = matched.name;
      }
    }
  }

  return { xmlEntries, skipped };
}

/**
 * Nhập lô file `.xml` hoặc `.zip` (Lớp 2 dự phòng 100% trên trình duyệt):
 * - Giải nén `.zip` bằng `fflate`, trích xuất từng `.xml`
 * - Parse bằng `xmlInvoiceParser.js`
 * - Upload DUY NHẤT tệp `.xml` lên Private Bucket `erp-attachments/<company_id>/gdt-invoices/<direction>/<yyyy-mm>/<uuid>.xml`
 * - Gọi `upsert_gdt_invoices_batch_rpc`; tự rollback file XML mồ côi nếu RPC thất bại.
 */
/**
 * Bóc lại chi tiết dòng hàng (items) trực tiếp từ tệp XML đã lưu trên Private Storage
 * và đồng bộ ngược vào gdt_invoices + sales_invoices / purchase_invoices (không sửa tiền hay sổ cái).
 */
export async function reparseStoredGdtXmlItems(invoice = {}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: false, error: 'Chức năng chỉ hoạt động ở chế độ Supabase.' };
  }
  const xmlPath = String(invoice?.xml_storage_path || '').trim();
  if (!xmlPath) {
    return { ok: false, error: 'Hóa đơn này chưa có tệp XML gốc trên hệ thống.' };
  }

  const { data: blob, error: dlErr } = await supabase.storage
    .from(PRIVATE_STORAGE_BUCKET)
    .download(xmlPath);
  if (dlErr || !blob) {
    return { ok: false, error: `Không tải được tệp XML gốc: ${dlErr?.message || 'File không tồn tại'}` };
  }

  const xmlText = await blob.text();
  if (!xmlText || !xmlText.trim()) {
    return { ok: false, error: 'Tệp XML gốc rỗng.' };
  }

  const parsed = parseGdtXmlToRecord(xmlText, xmlPath.split('/').pop() || 'invoice.xml', {
    direction: invoice.direction || 'OUTBOUND',
  });
  const rec = parsed?.gdtRecord;
  const items = Array.isArray(rec?.items) ? rec.items : [];
  if (items.length === 0) {
    return { ok: false, error: 'Không tìm thấy dòng hàng hóa (HHDVu) nào bên trong tệp XML gốc.' };
  }

  const upsertPayload = {
    direction: invoice.direction || 'OUTBOUND',
    source_type: invoice.source_type || 'XML_UPLOAD',
    is_pos_sco: Boolean(invoice.is_pos_sco),
    seller_tax_code: invoice.seller_tax_code,
    seller_name: invoice.seller_name || rec?.seller_name || '',
    buyer_tax_code: invoice.buyer_tax_code || rec?.buyer_tax_code || null,
    buyer_name: invoice.buyer_name || rec?.buyer_name || null,
    invoice_form: invoice.invoice_form || rec?.invoice_form || '1',
    invoice_series: invoice.invoice_series,
    invoice_no: invoice.invoice_no,
    invoice_date: invoice.invoice_date,
    lookup_code: invoice.lookup_code || rec?.lookup_code || null,
    tct_status: invoice.tct_status || 'ORIGINAL',
    tct_status_raw: invoice.tct_status_raw || '1',
    total_before_tax: Number(invoice.total_before_tax || 0),
    env_tax_amount: Number(invoice.env_tax_amount || 0),
    total_tax: Number(invoice.total_tax || 0),
    total_amount: Number(invoice.total_amount || 0),
    vat_group: Number(invoice.vat_group || 1),
    is_cit_deductible: invoice.is_cit_deductible !== false,
    items,
    xml_storage_path: xmlPath,
    pdf_storage_path: invoice.pdf_storage_path || null,
  };

  const rpcRes = await upsertGdtInvoicesBatch([upsertPayload]);
  if (rpcRes?.error) {
    return { ok: false, error: rpcRes.error };
  }
  return { ok: true, itemsCount: items.length, items };
}

export async function importGdtXmlOrZipFiles({
  files = [],
  direction = 'INBOUND',
  companyId,
  parserOptions = {},
  onProgress = null,
}) {
  const safeDirection = direction === 'OUTBOUND' ? 'OUTBOUND' : 'INBOUND';
  const cleanCompanyId = String(companyId || '').trim();
  if (isSupabaseMode() && !cleanCompanyId) {
    throw new Error('MISSING_COMPANY_ID: Thiếu companyId khi nhập lô XML hóa đơn.');
  }

  const { xmlEntries, skipped } = await extractXmlEntriesFromFiles(files);
  const errors = [...skipped];
  const preparedRecords = [];
  const uploadedPaths = [];

  const totalEntries = xmlEntries.length;
  for (let i = 0; i < totalEntries; i += 1) {
    const entry = xmlEntries[i];
    if (typeof onProgress === 'function') {
      try {
        onProgress({ phase: 'PARSING', current: i + 1, total: totalEntries, fileName: entry.fileName });
      } catch {
        // ignore UI progress callback error
      }
    }

    let parsed;
    try {
      parsed = parseGdtXmlToRecord(entry.xmlText, entry.fileName, {
        ...parserOptions,
        direction: safeDirection,
      });
    } catch (err) {
      errors.push({ fileName: entry.fileName, reason: err?.message || 'Lỗi phân tích XML.' });
      continue;
    }

    if (!parsed.valid) {
      errors.push({
        fileName: entry.fileName,
        reason: parsed.validationError || 'Hóa đơn XML lệch tổng cộng thanh toán (> 1đ).',
      });
      continue;
    }

    const rec = parsed.gdtRecord;
    if (!rec.seller_tax_code || !rec.invoice_series || !rec.invoice_no) {
      errors.push({
        fileName: entry.fileName,
        reason: 'Thiếu thông tin bắt buộc trong XML (MST người bán / Ký hiệu / Số hóa đơn).',
      });
      continue;
    }

    if (entry.xmlBytes.byteLength > MAX_ATTACHMENT_BYTES) {
      errors.push({
        fileName: entry.fileName,
        reason: 'File XML vượt quá giới hạn tối đa 5 MB của Private Storage.',
      });
      continue;
    }

    let xmlStoragePath = null;
    let pdfStoragePath = null;
    if (isSupabaseMode() && isSupabaseConfigured && supabase) {
      const yyyyMm = String(rec.invoice_date || new Date().toISOString().slice(0, 10)).slice(0, 7);
      const baseFolder = `${cleanCompanyId}/gdt-invoices/${safeDirection.toLowerCase()}/${yyyyMm}`;
      const fileUuid = generateSecureUuid();
      const storagePath = `${baseFolder}/${fileUuid}.xml`;

      const xmlBlob = new Blob([entry.xmlBytes], { type: 'application/xml' });
      const { data: upData, error: upErr } = await supabase.storage
        .from(PRIVATE_STORAGE_BUCKET)
        .upload(storagePath, xmlBlob, {
          contentType: 'application/xml',
          cacheControl: '3600',
          upsert: false,
        });

      if (upErr) {
        errors.push({
          fileName: entry.fileName,
          reason: `Lỗi tải XML lên Private Storage: ${upErr.message}`,
        });
        continue;
      }

      xmlStoragePath = upData?.path || storagePath;
      uploadedPaths.push(xmlStoragePath);

      // Tải luôn file PDF bản gốc đi kèm (nếu có và hợp lệ <= 5MB)
      if (entry.pairedPdfBytes && entry.pairedPdfBytes.byteLength <= MAX_ATTACHMENT_BYTES) {
        const pdfPath = `${baseFolder}/${fileUuid}.pdf`;
        const pdfBlob = new Blob([entry.pairedPdfBytes], { type: 'application/pdf' });
        const { data: pdfUpData, error: pdfUpErr } = await supabase.storage
          .from(PRIVATE_STORAGE_BUCKET)
          .upload(pdfPath, pdfBlob, {
            contentType: 'application/pdf',
            cacheControl: '3600',
            upsert: false,
          });
        if (!pdfUpErr) {
          pdfStoragePath = pdfUpData?.path || pdfPath;
          uploadedPaths.push(pdfStoragePath);
        }
      }
    }

    preparedRecords.push({
      ...rec,
      xml_storage_path: xmlStoragePath,
      pdf_storage_path: pdfStoragePath,
    });
  }

  if (preparedRecords.length === 0) {
    return {
      ok: false,
      totalFiles: totalEntries,
      inserted: 0,
      updated: 0,
      alerts: [],
      errors,
      records: [],
    };
  }

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return {
      ok: true,
      mode: 'local',
      totalFiles: totalEntries,
      inserted: preparedRecords.length,
      updated: 0,
      alerts: [],
      errors,
      records: preparedRecords,
    };
  }

  try {
    const rpcRes = await upsertGdtInvoicesBatch(preparedRecords);
    return {
      ok: true,
      mode: 'supabase',
      totalFiles: totalEntries,
      inserted: Number(rpcRes?.inserted || 0),
      updated: Number(rpcRes?.updated || 0),
      alertCount: Number(rpcRes?.alert_count || 0),
      alerts: Array.isArray(rpcRes?.alerts) ? rpcRes.alerts : [],
      ids: Array.isArray(rpcRes?.ids) ? rpcRes.ids : [],
      errors,
      records: preparedRecords,
    };
  } catch (rpcErr) {
    await rollbackUploadedAttachments(uploadedPaths);
    throw rpcErr;
  }
}

// =============================================================================
// 2B. NHẬP BẢNG KÊ EXCEL TỪ CỔNG THUẾ TCT / M-INVOICE ĐỂ QUÉT 100% HÓA ĐƠN SÓT
// =============================================================================

/**
 * Đọc file Excel Bảng kê xuất từ hoadondientu.gdt.gov.vn hoặc M-Invoice,
 * đối chiếu với kho gdt_invoices để:
 *  - Giữ nguyên XML/PDF gốc đã hút từ Gmail cho các tờ đã khớp
 *  - Nạp bổ sung toàn bộ tờ còn thiếu (NCC chưa gửi mail) kèm cờ thiếu file gốc để không khai sót thuế
 *  - Bắt cảnh báo đỏ nếu tờ đã hạch toán bị chuyển sang Hủy / Thay thế / Điều chỉnh trên TCT
 */
export async function importTctExcelReconcile({
  file,
  direction = 'INBOUND',
  companyId,
  companyTaxCode = '',
  companyName = '',
  existingLocalRows = [],
  groupRetailByDay = false,
} = {}) {
  if (!file) {
    throw new Error('Vui lòng chọn tệp Excel (.xlsx / .xls / .csv) xuất từ Cổng Thuế TCT hoặc M-Invoice.');
  }

  const safeDirection = direction === 'OUTBOUND' ? 'OUTBOUND' : 'INBOUND';
  const arrayBuf = await file.arrayBuffer();
  const parsed = parseTctExcelBuffer(new Uint8Array(arrayBuf), {
    direction: safeDirection,
    companyTaxCode,
    companyName,
    fileName: file.name || 'bang-ke-tct.xlsx',
    groupRetailByDay: safeDirection === 'OUTBOUND' && Boolean(groupRetailByDay),
  });

  if (parsed.records.length === 0) {
    return {
      ok: false,
      error: 'Không đọc được dòng hóa đơn hợp lệ nào trong file Excel.',
      skippedRows: parsed.skippedRows,
      totalInExcel: 0,
      matchedWithOriginalCount: 0,
      missingOriginalCount: 0,
      inserted: 0,
      updated: 0,
      alerts: [],
      missingOriginalInvoices: [],
    };
  }

  // Xác định khoảng ngày của file Excel để truy vấn đối chiếu chính xác
  const dates = parsed.records.map((r) => r.invoice_date).filter(Boolean).sort();
  const minDate = dates[0];
  const maxDate = dates[dates.length - 1];

  const existingByKey = new Map();
  if (isSupabaseMode() && isSupabaseConfigured && supabase && companyId) {
    const { data: existingData } = await supabase
      .from('gdt_invoices')
      .select('id, seller_tax_code, invoice_series, invoice_no, xml_storage_path, pdf_storage_path, accounting_status')
      .eq('company_id', companyId)
      .eq('direction', safeDirection)
      .gte('invoice_date', minDate)
      .lte('invoice_date', maxDate)
      .limit(5000);

    for (const row of existingData || []) {
      existingByKey.set(buildGdtNaturalKey(row), row);
    }
  } else {
    for (const row of existingLocalRows || []) {
      if (row.direction === safeDirection) {
        existingByKey.set(buildGdtNaturalKey(row), row);
      }
    }
  }

  let matchedWithOriginalCount = 0;
  let matchedWithoutOriginalCount = 0;
  const missingOriginalInvoices = [];

  const cleanPayloadItems = parsed.records.map((rec) => {
    const existing = existingByKey.get(rec._natural_key);
    const hasOriginalFile = Boolean(existing?.xml_storage_path || existing?.pdf_storage_path);
    if (existing) {
      if (hasOriginalFile) matchedWithOriginalCount += 1;
      else matchedWithoutOriginalCount += 1;
    } else {
      missingOriginalInvoices.push({
        invoice_series: rec.invoice_series,
        invoice_no: rec.invoice_no,
        invoice_date: rec.invoice_date,
        seller_tax_code: rec.seller_tax_code,
        seller_name: rec.seller_name,
        total_amount: rec.total_amount,
      });
    }

    const { _natural_key, ...dbRec } = rec;
    return dbRec;
  });

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return {
      ok: true,
      mode: 'local',
      sheetName: parsed.sheetName,
      totalInExcel: parsed.rawRecordCount || cleanPayloadItems.length,
      savedRowCount: cleanPayloadItems.length,
      retailGroupedStats: parsed.retailGroupedStats || null,
      duplicateAudit: parsed.duplicateAudit || null,
      skippedConflicts: 0,
      matchedWithOriginalCount,
      matchedWithoutOriginalCount,
      missingOriginalCount: missingOriginalInvoices.length,
      inserted: missingOriginalInvoices.length,
      updated: matchedWithOriginalCount + matchedWithoutOriginalCount,
      alertCount: 0,
      alerts: [],
      skippedRows: parsed.skippedRows,
      missingOriginalInvoices,
      records: cleanPayloadItems,
    };
  }

  // Gửi RPC theo từng lô 250 dòng (tối ưu Supabase Pro + timeout 120s)
  let totalInserted = 0;
  let totalUpdated = 0;
  let totalSkippedConflicts = 0;
  const allAlerts = [];
  const batchSize = 250;
  for (let i = 0; i < cleanPayloadItems.length; i += batchSize) {
    const slice = cleanPayloadItems.slice(i, i + batchSize);
    const rpcRes = await upsertGdtInvoicesBatch(slice);
    totalInserted += Number(rpcRes?.inserted || 0);
    totalUpdated += Number(rpcRes?.updated || 0);
    totalSkippedConflicts += Number(rpcRes?.skipped_conflicts || 0);
    if (Array.isArray(rpcRes?.alerts)) {
      allAlerts.push(...rpcRes.alerts);
    }
  }

  return {
    ok: true,
    mode: 'supabase',
    sheetName: parsed.sheetName,
    periodRange: { minDate, maxDate },
    totalInExcel: parsed.rawRecordCount || cleanPayloadItems.length,
    savedRowCount: cleanPayloadItems.length,
    retailGroupedStats: parsed.retailGroupedStats || null,
    duplicateAudit: parsed.duplicateAudit || null,
    skippedConflicts: totalSkippedConflicts,
    matchedWithOriginalCount,
    matchedWithoutOriginalCount,
    missingOriginalCount: missingOriginalInvoices.length,
    inserted: totalInserted,
    updated: totalUpdated,
    alertCount: allAlerts.length,
    alerts: allAlerts,
    skippedRows: parsed.skippedRows,
    missingOriginalInvoices,
  };
}

// =============================================================================
// 3. TRUY VẤN PHÂN TRANG SERVER, HẠCH TOÁN 1-CHẠM & REALTIME
// =============================================================================

export async function fetchGdtInvoices({
  companyId,
  direction = null,
  periodFrom = null,
  periodTo = null,
  accountingStatus = null,
  tctStatus = null,
  onlyAlerts = false,
  onlyMissingOriginal = false,
  search = '',
  page = 1,
  pageSize = 50,
} = {}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return buildServiceResponse({ data: [], page, pageSize, totalCount: 0 });
  }

  const { page: safePage, pageSize: safeSize, from, to } = getPaginationRange(page, pageSize);

  try {
    let query = supabase
      .from('gdt_invoices')
      .select(GDT_INVOICE_SELECT_COLUMNS, { count: 'exact' })
      .order('invoice_date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(from, to);

    if (companyId) query = query.eq('company_id', companyId);
    if (direction && direction !== 'ALL') query = query.eq('direction', direction);
    if (periodFrom) query = query.gte('invoice_date', periodFrom);
    if (periodTo) query = query.lte('invoice_date', periodTo);
    if (accountingStatus && accountingStatus !== 'ALL') {
      query = query.eq('accounting_status', accountingStatus);
    }
    if (tctStatus && tctStatus !== 'ALL') {
      query = query.eq('tct_status', tctStatus);
    }
    if (onlyAlerts) {
      query = query.eq('tct_alert_flag', true);
    }
    if (onlyMissingOriginal) {
      query = query.is('xml_storage_path', null);
    }

    const cleanSearch = String(search || '').trim().replace(/[,%()]/g, '');
    if (cleanSearch) {
      query = query.or(
        `invoice_no.ilike.%${cleanSearch}%,invoice_series.ilike.%${cleanSearch}%,seller_tax_code.ilike.%${cleanSearch}%,seller_name.ilike.%${cleanSearch}%,buyer_tax_code.ilike.%${cleanSearch}%,buyer_name.ilike.%${cleanSearch}%`
      );
    }

    const { data, count, error } = await query;
    if (error) {
      return buildServiceResponse({ error, page: safePage, pageSize: safeSize });
    }

    return buildServiceResponse({
      data: Array.isArray(data) ? data : [],
      page: safePage,
      pageSize: safeSize,
      totalCount: Number(count || 0),
    });
  } catch (err) {
    return buildServiceResponse({ error: err, page: safePage, pageSize: safeSize });
  }
}

/**
 * Tổng hợp đối chiếu toàn kỳ trên Kho HĐĐT (chỉ select 7 cột số/trạng thái, không kéo JSONB items).
 * Tính chuẩn tổng tiền trước thuế, BVMT, VAT, tổng thanh toán và số tờ Chưa hạch toán hợp lệ.
 */
export async function fetchGdtInvoicesSummary({
  companyId,
  direction = null,
  periodFrom = null,
  periodTo = null,
  accountingStatus = null,
  tctStatus = null,
  onlyAlerts = false,
  onlyMissingOriginal = false,
  search = '',
} = {}) {
  const empty = {
    totalRows: 0,
    validCount: 0,
    excludedCount: 0,
    postedCount: 0,
    unpostedValidCount: 0,
    missingOriginalCount: 0,
    preTaxTotal: 0,
    envTaxTotal: 0,
    vatTotal: 0,
    grandTotal: 0,
    error: null,
  };
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return empty;
  }

  try {
    const cleanSearch = String(search || '').trim().replace(/[,%()]/g, '');

    // Ưu tiên gọi Server-side SQL Aggregate RPC (~10ms, chính xác với 100.000+ tờ, không tốn băng thông)
    const { data: rpcSummary, error: rpcErr } = await supabase.rpc('get_gdt_invoices_summary_rpc', {
      p_direction: direction && direction !== 'ALL' ? direction : null,
      p_period_from: periodFrom || null,
      p_period_to: periodTo || null,
      p_accounting_status: accountingStatus && accountingStatus !== 'ALL' ? accountingStatus : null,
      p_tct_status: tctStatus && tctStatus !== 'ALL' ? tctStatus : null,
      p_only_alerts: Boolean(onlyAlerts),
      p_only_missing_original: Boolean(onlyMissingOriginal),
      p_search: cleanSearch || null,
    });

    if (!rpcErr && rpcSummary && typeof rpcSummary === 'object') {
      return {
        totalRows: Number(rpcSummary.totalRows || 0),
        validCount: Number(rpcSummary.validCount || 0),
        excludedCount: Number(rpcSummary.excludedCount || 0),
        postedCount: Number(rpcSummary.postedCount || 0),
        unpostedValidCount: Number(rpcSummary.unpostedValidCount || 0),
        missingOriginalCount: Number(rpcSummary.missingOriginalCount || 0),
        preTaxTotal: Math.round(Number(rpcSummary.preTaxTotal || 0)),
        envTaxTotal: Math.round(Number(rpcSummary.envTaxTotal || 0)),
        vatTotal: Math.round(Number(rpcSummary.vatTotal || 0)),
        grandTotal: Math.round(Number(rpcSummary.grandTotal || 0)),
        error: null,
      };
    }

    // Fallback an toàn nếu môi trường chưa áp dụng Migration 037
    const chunkSize = 1000;
    const maxChunks = 25;
    const allRows = [];

    for (let i = 0; i < maxChunks; i += 1) {
      let query = supabase
        .from('gdt_invoices')
        .select('total_before_tax, env_tax_amount, total_tax, total_amount, tct_status, accounting_status, xml_storage_path')
        .order('invoice_date', { ascending: false })
        .range(i * chunkSize, (i + 1) * chunkSize - 1);

      if (companyId) query = query.eq('company_id', companyId);
      if (direction && direction !== 'ALL') query = query.eq('direction', direction);
      if (periodFrom) query = query.gte('invoice_date', periodFrom);
      if (periodTo) query = query.lte('invoice_date', periodTo);
      if (onlyAlerts) query = query.eq('tct_alert_flag', true);
      if (cleanSearch) {
        query = query.or(
          `invoice_no.ilike.%${cleanSearch}%,invoice_series.ilike.%${cleanSearch}%,seller_tax_code.ilike.%${cleanSearch}%,seller_name.ilike.%${cleanSearch}%,buyer_tax_code.ilike.%${cleanSearch}%,buyer_name.ilike.%${cleanSearch}%`
        );
      }

      const { data, error } = await query;
      if (error) {
        return { ...empty, error: error.message || 'Không tải được tổng hợp Kho HĐĐT.' };
      }
      const batch = Array.isArray(data) ? data : [];
      allRows.push(...batch);
      if (batch.length < chunkSize) break;
    }

    const explicitAcct = accountingStatus && accountingStatus !== 'ALL' ? String(accountingStatus).toUpperCase() : null;
    const explicitTct = tctStatus && tctStatus !== 'ALL' ? String(tctStatus).toUpperCase() : null;

    let validCount = 0;
    let excludedCount = 0;
    let postedCount = 0;
    let unpostedValidCount = 0;
    let missingOriginalCount = 0;
    let preTaxTotal = 0;
    let envTaxTotal = 0;
    let vatTotal = 0;
    let grandTotal = 0;

    for (const r of allRows) {
      const tct = String(r.tct_status || 'ORIGINAL').toUpperCase();
      const acct = String(r.accounting_status || 'UNPOSTED').toUpperCase();
      const isBlocked = tct === 'CANCELLED' || tct === 'REPLACED';

      if (!r.xml_storage_path) missingOriginalCount += 1;
      if (!isBlocked && acct === 'UNPOSTED') unpostedValidCount += 1;
      if (!isBlocked && (acct === 'POSTED' || acct === 'MATCHED_M16')) postedCount += 1;

      if (explicitAcct && acct !== explicitAcct) continue;
      if (explicitTct && tct !== explicitTct) continue;
      if (onlyMissingOriginal && r.xml_storage_path) continue;

      // Khi xem Tất cả: loại trừ hóa đơn Đã hủy / Bị thay thế / Đã bỏ qua khỏi tổng tiền đối chiếu thuế
      const excludeByDefault = !explicitAcct && !explicitTct && (isBlocked || acct === 'IGNORED');
      if (excludeByDefault) {
        excludedCount += 1;
        continue;
      }

      const rawTotal = Number(r.total_amount || 0);
      const rawVat = Number(r.total_tax || 0);
      const rawEnv = Number(r.env_tax_amount || 0);
      const rawPre = Number(r.total_before_tax || 0);
      const effPre = rawPre !== 0 ? rawPre : rawTotal - rawEnv - rawVat;

      validCount += 1;
      preTaxTotal += effPre;
      envTaxTotal += rawEnv;
      vatTotal += rawVat;
      grandTotal += rawTotal;
    }

    return {
      totalRows: allRows.length,
      validCount,
      excludedCount,
      postedCount,
      unpostedValidCount,
      missingOriginalCount,
      preTaxTotal: Math.round(preTaxTotal),
      envTaxTotal: Math.round(envTaxTotal),
      vatTotal: Math.round(vatTotal),
      grandTotal: Math.round(grandTotal),
      error: null,
    };
  } catch (err) {
    return { ...empty, error: err?.message || 'Lỗi tính tổng hợp Kho HĐĐT.' };
  }
}

export async function postPurchaseFromGdt(payload) {
  assertSupabaseReady();
  const { data, error } = await supabase.rpc('post_purchase_from_gdt_rpc', {
    p_payload: payload,
  });
  if (error) throw new Error(error.message || 'Lỗi hạch toán hóa đơn mua vào.');
  invalidateCachePrefix(GDT_CACHE_PREFIX);
  return data;
}

export async function postPurchaseBatchFromGdt(items = []) {
  assertSupabaseReady();
  const { data, error } = await supabase.rpc('post_purchase_batch_from_gdt_rpc', {
    p_items: Array.isArray(items) ? items : [],
  });
  if (error) throw new Error(error.message || 'Lỗi hạch toán lô hóa đơn mua vào.');
  invalidateCachePrefix(GDT_CACHE_PREFIX);
  return data;
}

export async function postSalesFromGdt(payload) {
  assertSupabaseReady();
  const { data, error } = await supabase.rpc('post_sales_from_gdt_rpc', {
    p_payload: payload,
  });
  if (error) throw new Error(error.message || 'Lỗi hạch toán hóa đơn bán ra.');
  invalidateCachePrefix(GDT_CACHE_PREFIX);
  return data;
}

export async function postSalesBatchFromGdt(items = []) {
  assertSupabaseReady();
  const { data, error } = await supabase.rpc('post_sales_batch_from_gdt_rpc', {
    p_items: Array.isArray(items) ? items : [],
  });
  if (error) throw new Error(error.message || 'Lỗi hạch toán lô hóa đơn bán ra.');
  invalidateCachePrefix(GDT_CACHE_PREFIX);
  return data;
}

export async function matchRetailGdtToM16(payload) {
  assertSupabaseReady();
  const { data, error } = await supabase.rpc('match_retail_gdt_invoices_to_m16_rpc', {
    p_payload: payload,
  });
  if (error) throw new Error(error.message || 'Lỗi ghép hóa đơn bán lẻ với Ca M16.');
  invalidateCachePrefix(GDT_CACHE_PREFIX);
  return data;
}

export async function unmatchRetailGdtFromM16(gdtInvoiceIds = [], reason = '') {
  assertSupabaseReady();
  const ids = Array.isArray(gdtInvoiceIds) ? gdtInvoiceIds.filter(Boolean) : [];
  if (ids.length === 0) {
    throw new Error('Cần chọn ít nhất 1 hóa đơn để gỡ ghép M16.');
  }
  const { data, error } = await supabase.rpc('unmatch_retail_gdt_invoices_from_m16_rpc', {
    p_gdt_invoice_ids: ids,
    p_reason: reason || null,
  });
  if (error) throw new Error(error.message || 'Lỗi gỡ ghép hóa đơn bán lẻ khỏi M16.');
  invalidateCachePrefix(GDT_CACHE_PREFIX);
  return data;
}

export async function ignoreGdtInvoice(id, reason = '', actorMeta = {}) {
  assertSupabaseReady();
  if (!id) throw new Error('Thiếu ID hóa đơn GDT cần bỏ qua.');
  const cleanReason = String(reason || '').trim() || 'Không thuộc phạm vi hạch toán';

  const { data, error } = await supabase
    .from('gdt_invoices')
    .update({
      accounting_status: 'IGNORED',
      tax_exclusion_reason: cleanReason,
    })
    .eq('id', id)
    .eq('accounting_status', 'UNPOSTED')
    .select('id, company_id, invoice_series, invoice_no, accounting_status')
    .maybeSingle();

  if (error) throw new Error(error.message || 'Lỗi đánh dấu bỏ qua hóa đơn.');
  if (!data) {
    throw new Error('Hóa đơn không ở trạng thái UNPOSTED nên không thể đánh dấu bỏ qua.');
  }

  await writeAuditLog({
    companyId: data.company_id || actorMeta.companyId || null,
    actorId: actorMeta.actorId || null,
    actorName: actorMeta.actorName || '',
    actorRole: actorMeta.actorRole || '',
    actionType: 'IGNORE_GDT_INVOICE',
    targetTable: 'gdt_invoices',
    targetId: data.id,
    metadata: {
      invoice_series: data.invoice_series,
      invoice_no: data.invoice_no,
      reason: cleanReason,
    },
  });

  invalidateCachePrefix(GDT_CACHE_PREFIX);
  return data;
}

/**
 * Đăng ký Supabase Realtime cho kho `gdt_invoices` (lọc company_id, debounce 300ms).
 */
export function subscribeGdtInvoicesRealtime(companyId, onChange) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return () => {};
  }

  let debounceTimer = null;
  const triggerDebounced = (payload) => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      invalidateCachePrefix(GDT_CACHE_PREFIX);
      if (typeof onChange === 'function') {
        onChange(payload);
      }
    }, 300);
  };

  const channel = supabase
    .channel(`gdt_invoices:${companyId}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'gdt_invoices',
        filter: `company_id=eq.${companyId}`,
      },
      triggerDebounced
    )
    .subscribe();

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    try {
      supabase.removeChannel(channel);
    } catch {
      // ignore cleanup error
    }
  };
}

export default {
  GDT_EDGE_FUNCTION_NAME,
  GDT_INVOICE_SELECT_COLUMNS,
  TCT_STATUS_META,
  mapTctStatusCode,
  isTctStatusBlocked,
  getTctStatusMeta,
  splitDateRangeIntoChunks,
  extractXmlEntriesFromFiles,
  gdtCheckConnection,
  gdtGetCaptcha,
  gdtAuthenticate,
  gdtFetchInvoicePage,
  gdtDownloadXml,
  gdtViewHtml,
  classifyGdtInvoicesWithAi,
  upsertGdtInvoicesBatch,
  syncGdtInvoicesByDateChunks,
  hydrateGdtInvoiceDetailsBatch,
  importGdtXmlOrZipFiles,
  reparseStoredGdtXmlItems,
  importTctExcelReconcile,
  fetchGdtInvoices,
  postPurchaseFromGdt,
  postSalesFromGdt,
  matchRetailGdtToM16,
  unmatchRetailGdtFromM16,
  ignoreGdtInvoice,
  subscribeGdtInvoicesRealtime,
};
