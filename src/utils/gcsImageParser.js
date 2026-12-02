/**
 * Tiện ích Bóc tách Số liệu Bản tin GCS từ Ảnh Zalo (Ctrl+V / Dropzone / OCR Vision)
 * Hệ thống Hà Sơn Petro - E-Office
 * Gọi trực tiếp Supabase Edge Function `ai-market-proxy` (action: PARSE_GCS_IMAGE).
 * Không lưu hay gửi GEMINI_API_KEY tại frontend.
 */

import { getPetroleumAdjustmentPeriodsVN, resolveEffectiveGcsPeriodDate } from './vnDate.js';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from './dataMode.js';

export const SAMPLE_GCS_BULLETIN_1711 = {
  id: 'gcs-2026-11-17',
  bulletin_date: '2026-11-17',
  forecast_thu_date: '2026-11-19',
  source_type: 'IMAGE_VISION',
  mops: {
    mg95: { price: 98.86, change: -5.36 },
    mg92: { price: 96.60, change: -5.36 },
    do_500ppm: { price: 142.73, change: -10.82 },
    do_10ppm: { price: 143.52, change: -10.82 },
    vcb_transfer: { price: 25490, change: 0 },
    vcb_sell: { price: 25900, change: -50 },
    wti: { price: 85.98, change: 0.26 },
    brent: { price: 92.63, change: 0.19 },
    e100_price: 17380.85,
  },
  gcs_rows: {
    'RON95-E10': { gcs_06: 141, gnk_today: 976, forecast_profit_loss: 307 },
    'RON92-E5':  { gcs_06: 218, gnk_today: 1065, forecast_profit_loss: 386 },
    'DO-005S':   { gcs_06: 214, gnk_today: 1445, forecast_profit_loss: 459 },
    'DO-0001S':  { gcs_06: 214, gnk_today: 1445, forecast_profit_loss: 459 },
  },
  updated_at: new Date().toISOString(),
};

const safeFiniteNum = (val, fallback = 0) => {
  if (val === null || val === undefined || val === '') return fallback;
  if (typeof val === 'number') return Number.isFinite(val) ? val : fallback;
  let cleaned = String(val).trim();
  // Chuyển số âm trong ngoặc đơn (450) -> -450 và bỏ ký tự tiền tệ
  if (/^\([^)]+\)$/.test(cleaned)) {
    cleaned = `-${cleaned.slice(1, -1).trim()}`;
  }
  cleaned = cleaned.replace(/[đ₫$\s]/gi, '').replace(/,/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
};

const safeIsoDate = (val, fallback) => {
  const s = String(val || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const ddmmyyyy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (ddmmyyyy) {
    return `${ddmmyyyy[3]}-${ddmmyyyy[2].padStart(2, '0')}-${ddmmyyyy[1].padStart(2, '0')}`;
  }
  return fallback;
};

/**
 * Chuẩn hóa đầy đủ payload OCR từ Gemini Vision (hỗ trợ cả camelCase & snake_case, không sinh NaN).
 */
export function normalizeParsedGcsVisionPayload(raw = {}, fallbackBulletin = SAMPLE_GCS_BULLETIN_1711) {
  const safe = raw && typeof raw === 'object' ? raw : {};
  const fb = fallbackBulletin || SAMPLE_GCS_BULLETIN_1711;
  const periods = getPetroleumAdjustmentPeriodsVN();

  const mopsDate = safeIsoDate(safe.bulletin_date || safe.mopsDate || safe.mops_date, periods.todayVN);
  const rawPeriodDate = safe.forecast_thu_date || safe.periodDate || safe.period_date || safe.periodLabel;
  const periodDate = resolveEffectiveGcsPeriodDate(safeIsoDate(rawPeriodDate, periods.nextThuDate));

  const rawMops = safe.mops && typeof safe.mops === 'object' ? safe.mops : safe;
  const pickMopsCard = (primary, alt, fbCard) => {
    const src = primary && typeof primary === 'object' ? primary : alt && typeof alt === 'object' ? alt : null;
    if (src) {
      return {
        price: safeFiniteNum(src.price, fbCard?.price ?? 0),
        change: safeFiniteNum(src.change, 0),
      };
    }
    const scalar = primary ?? alt;
    return {
      price: safeFiniteNum(scalar, fbCard?.price ?? 0),
      change: 0,
    };
  };

  const mg95 = pickMopsCard(rawMops.mg95, safe.mg95, fb.mops.mg95);
  const mg92 = pickMopsCard(rawMops.mg92, safe.mg92, fb.mops.mg92);
  const do500 = pickMopsCard(rawMops.do_500ppm ?? rawMops.do500, safe.do500 ?? safe.do_500ppm, fb.mops.do_500ppm);
  const do10 = pickMopsCard(rawMops.do_10ppm ?? rawMops.do10, safe.do10 ?? safe.do_10ppm, fb.mops.do_10ppm);
  const vcbSell = pickMopsCard(rawMops.vcb_sell ?? rawMops.vcb, safe.vcb ?? safe.vcb_sell, fb.mops.vcb_sell);
  const vcbTransfer = pickMopsCard(rawMops.vcb_transfer, safe.vcb_transfer, fb.mops.vcb_transfer);
  const e100Price = safeFiniteNum(rawMops.e100_price ?? rawMops.e100 ?? safe.e100 ?? safe.e100_price, fb.mops.e100_price);

  const rawRows = safe.gcs_rows || safe.rows || safe.items || {};
  const mapRow = (aliases, fbRow) => {
    let found = null;
    for (const k of aliases) {
      if (rawRows[k] && typeof rawRows[k] === 'object') {
        found = rawRows[k];
        break;
      }
    }
    return {
      gcs_06: Math.round(safeFiniteNum(found?.gcs_06 ?? found?.gcs06, fbRow?.gcs_06 ?? 0)),
      gnk_today: Math.round(safeFiniteNum(found?.gnk_today ?? found?.gnk, fbRow?.gnk_today ?? 0)),
      forecast_profit_loss: Math.round(
        safeFiniteNum(found?.forecast_profit_loss ?? found?.dbGcs ?? found?.db_gcs, fbRow?.forecast_profit_loss ?? 0)
      ),
    };
  };

  const gcsRows = {
    'RON95-E10': mapRow(['RON95-E10', 'RON95', 'RON95_III', 'RON95-III'], fb.gcs_rows['RON95-E10']),
    'RON92-E5': mapRow(['RON92-E5', 'RON92', 'E5_RON92', 'E5-RON92'], fb.gcs_rows['RON92-E5']),
    'DO-005S': mapRow(['DO-005S', 'DO_005S', 'DO005S', 'DO 0.05S'], fb.gcs_rows['DO-005S']),
    'DO-0001S': mapRow(['DO-0001S', 'DO_0001S', 'DO0001S', 'DO 0.001S'], fb.gcs_rows['DO-0001S']),
  };

  return {
    bulletin_date: mopsDate,
    mopsDate,
    forecast_thu_date: periodDate,
    periodDate,
    periodLabel: periodDate,
    source_type: 'IMAGE_VISION',
    mops: {
      mg95,
      mg92,
      do_500ppm: do500,
      do_10ppm: do10,
      vcb_transfer: vcbTransfer,
      vcb_sell: vcbSell,
      e100_price: e100Price,
    },
    gcs_rows: gcsRows,
    updated_at: new Date().toISOString(),
  };
}

const MAX_BASE64_BYTES = 450 * 1024;

/**
 * Tối ưu thông minh kích thước ảnh trước khi gửi AI:
 * Resize/nén khi cạnh dài > 1280px hoặc base64 > 450KB sang JPEG chất lượng 0.85 với nền trắng.
 * Nếu ảnh đã nhỏ gọn thì giữ nguyên bản gốc.
 */
export async function compressImageToBase64(
  fileOrBlob,
  maxDimension = 1280,
  quality = 0.85,
  maxBase64Bytes = MAX_BASE64_BYTES
) {
  return new Promise((resolve, reject) => {
    const canUseCanvas = typeof document !== 'undefined' && typeof Image !== 'undefined';

    const processDataUrl = (originalDataUrl) => {
      const rawBase64 = String(originalDataUrl || '').replace(/^data:[^;]+;base64,/i, '');
      if (!canUseCanvas) {
        resolve(originalDataUrl);
        return;
      }

      const img = new Image();
      img.onerror = (e) => reject(e);
      img.onload = () => {
        let width = img.width || 0;
        let height = img.height || 0;
        const maxSide = Math.max(width, height);
        const needsResize = maxSide > maxDimension;
        const needsSizeCompress = rawBase64.length > maxBase64Bytes;

        if (!needsResize && !needsSizeCompress) {
          resolve(originalDataUrl);
          return;
        }

        if (needsResize) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(originalDataUrl);
          return;
        }

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve(dataUrl);
      };
      img.src = originalDataUrl;
    };

    if (typeof fileOrBlob === 'string' && fileOrBlob.startsWith('data:image')) {
      processDataUrl(fileOrBlob);
      return;
    }

    const reader = new FileReader();
    reader.onerror = (e) => reject(e);
    reader.onload = (event) => processDataUrl(event.target.result);
    reader.readAsDataURL(fileOrBlob);
  });
}

export const GCS_VISION_PROMPT = `Đọc ảnh bảng tin MOPS & Giá Cơ Sở (GCS) xăng dầu, trả về JSON thuần (không markdown):
{"bulletin_date":"YYYY-MM-DD","forecast_thu_date":"YYYY-MM-DD","mops":{"mg95":{"price":0,"change":0},"mg92":{"price":0,"change":0},"do_500ppm":{"price":0,"change":0},"do_10ppm":{"price":0,"change":0},"vcb_transfer":{"price":25490,"change":0},"vcb_sell":{"price":25900,"change":0},"wti":{"price":0,"change":0},"brent":{"price":0,"change":0},"e100_price":0},"gcs_rows":{"RON95-E10":{"gcs_06":0,"gnk_today":0,"forecast_profit_loss":0},"RON92-E5":{"gcs_06":0,"gnk_today":0,"forecast_profit_loss":0},"DO-005S":{"gcs_06":0,"gnk_today":0,"forecast_profit_loss":0},"DO-0001S":{"gcs_06":0,"gnk_today":0,"forecast_profit_loss":0}}}
Quy ước: LỜI/dương ghi dương, LỖ/ngoặc ghi âm; nếu chỉ có 1 dòng DO thì điền cho cả DO-005S và DO-0001S.`;

export async function extractEdgeInvokeErrorDetail(error, data) {
  if (data && typeof data === 'object' && data.error) {
    return {
      message: String(data.error),
      upstreamStatus: data.upstreamStatus || null,
      attemptedModels: Array.isArray(data.attemptedModels) ? data.attemptedModels : [],
      attemptDetails: Array.isArray(data.attemptDetails) ? data.attemptDetails : [],
      durationMs: typeof data.durationMs === 'number' ? data.durationMs : null,
    };
  }
  if (error?.context) {
    try {
      const ctx = error.context;
      if (typeof ctx.json === 'function') {
        const cloned = typeof ctx.clone === 'function' ? ctx.clone() : ctx;
        const parsed = await cloned.json();
        if (parsed?.error) {
          return {
            message: String(parsed.error),
            upstreamStatus: parsed.upstreamStatus || ctx.status || null,
            attemptedModels: Array.isArray(parsed.attemptedModels) ? parsed.attemptedModels : [],
            attemptDetails: Array.isArray(parsed.attemptDetails) ? parsed.attemptDetails : [],
            durationMs: typeof parsed.durationMs === 'number' ? parsed.durationMs : null,
          };
        }
      }
      if (typeof ctx.text === 'function') {
        const txt = await ctx.text();
        if (txt) {
          try {
            const parsedTxt = JSON.parse(txt);
            if (parsedTxt?.error) {
              return {
                message: String(parsedTxt.error),
                upstreamStatus: parsedTxt.upstreamStatus || ctx.status || null,
                attemptedModels: Array.isArray(parsedTxt.attemptedModels) ? parsedTxt.attemptedModels : [],
                attemptDetails: Array.isArray(parsedTxt.attemptDetails) ? parsedTxt.attemptDetails : [],
                durationMs: typeof parsedTxt.durationMs === 'number' ? parsedTxt.durationMs : null,
              };
            }
          } catch {
            return {
              message: txt.slice(0, 240),
              upstreamStatus: ctx.status || null,
              attemptedModels: [],
              attemptDetails: [],
              durationMs: null,
            };
          }
        }
      }
    } catch {
      // fallback xuống error.message
    }
  }
  return {
    message: error?.message || 'Không thể kết nối Edge Function ai-market-proxy.',
    upstreamStatus: error?.context?.status || null,
    attemptedModels: [],
    attemptDetails: [],
    durationMs: null,
  };
}

/**
 * Hàm phân tích ảnh chính gọi trực tiếp Edge Function `ai-market-proxy` (action: PARSE_GCS_IMAGE)
 */
export async function parseGcsImage(imageSource, options = {}) {
  try {
    const dataUrl = await compressImageToBase64(imageSource);
    const mimeMatch = String(dataUrl).match(/^data:(image\/[a-zA-Z0-9.+_-]+);base64,/i);
    const mimeType = mimeMatch ? mimeMatch[1].toLowerCase() : 'image/jpeg';
    const base64Data = String(dataUrl).replace(/^data:image\/[a-zA-Z0-9.+_-]+;base64,/i, '');

    const client = options?.supabase || supabase;
    const hasCustomInjectedClient = Boolean(
      options?.supabase && options.supabase !== supabase && options.supabase?.functions?.invoke
    );

    if (!client?.functions?.invoke || (!hasCustomInjectedClient && (!isSupabaseMode() || !isSupabaseConfigured))) {
      return {
        success: false,
        isVision: false,
        source: 'SUPABASE_CLIENT_REQUIRED',
        upstreamStatus: null,
        data: null,
        error: 'Chưa kết nối Supabase client (chế độ Local không hỗ trợ gọi OCR AI phía máy chủ). Vui lòng nhập tay số liệu để đối chiếu.',
        message: 'Chưa kết nối Supabase client (chế độ Local). Vui lòng nhập tay số liệu để đối chiếu.',
      };
    }

    let invokeHeaders;
    if (typeof client.auth?.getSession === 'function') {
      try {
        const { data: sessionData } = await client.auth.getSession();
        const accessToken = sessionData?.session?.access_token;
        if (!accessToken) {
          return {
            success: false,
            isVision: false,
            source: 'SUPABASE_AUTH_REQUIRED',
            upstreamStatus: 401,
            data: null,
            error: '[HTTP 401] Phiên đăng nhập Supabase đã hết hạn hoặc thiếu JWT hợp lệ. Vui lòng đăng nhập lại để quét ảnh bằng AI.',
            message: '[HTTP 401] Phiên đăng nhập Supabase chưa hợp lệ. Vui lòng đăng nhập lại để quét ảnh bằng AI.',
          };
        }
        invokeHeaders = { Authorization: `Bearer ${accessToken}` };
      } catch {
        // Fallback để SDK tự đính kèm header nếu getSession gặp lỗi tạm thời
      }
    }

    const invokePayload = {
      body: {
        action: 'PARSE_GCS_IMAGE',
        imageBase64: base64Data,
        mimeType,
        prompt: GCS_VISION_PROMPT,
      },
      ...(invokeHeaders ? { headers: invokeHeaders } : {}),
    };

    const invokeStartedAt = Date.now();
    const { data, error } = await client.functions.invoke('ai-market-proxy', invokePayload);
    const measuredClientDurationMs = Date.now() - invokeStartedAt;

    if (error || !data || data.ok === false) {
      const detail = await extractEdgeInvokeErrorDetail(error, data);
      const statusTag = detail.upstreamStatus ? `[HTTP ${detail.upstreamStatus}] ` : '';
      const attemptedModels = Array.isArray(detail.attemptedModels) ? detail.attemptedModels : [];
      const attemptDetails = Array.isArray(detail.attemptDetails) ? detail.attemptDetails : [];
      const durationMs = typeof detail.durationMs === 'number' ? detail.durationMs : measuredClientDurationMs;

      let summaryMsg = detail.message;
      if (attemptDetails.length > 0) {
        const perModelLog = attemptDetails.map((d) => `${d.model}: ${d.outcome}`).join(' | ');
        if (!summaryMsg.includes(attemptDetails[0].model)) {
          summaryMsg = `${summaryMsg} (${perModelLog})`;
        }
      } else if (attemptedModels.length > 0 && !summaryMsg.includes(attemptedModels[0])) {
        summaryMsg = `${summaryMsg} (Đã thử: ${attemptedModels.join(' -> ')})`;
      }

      return {
        success: false,
        isVision: false,
        source: 'AI_MARKET_PROXY_ERROR',
        upstreamStatus: detail.upstreamStatus,
        attemptedModels,
        attemptDetails,
        durationMs,
        data: null,
        error: `${statusTag}${summaryMsg}`,
        message: `${statusTag}${summaryMsg}`,
      };
    }

    const rawParsed = data.data || data;
    const usedModel = data.model || 'gemini-3.5-flash-lite';
    const fallbackUsed = Boolean(data.fallbackUsed);
    const attemptedModels = Array.isArray(data.attemptedModels) ? data.attemptedModels : [usedModel];
    const attemptDetails = Array.isArray(data.attemptDetails) ? data.attemptDetails : [];
    const durationMs = typeof data.durationMs === 'number' ? data.durationMs : measuredClientDurationMs;

    if (!rawParsed || (!rawParsed.mops && !rawParsed.gcs_rows && !rawParsed.rows)) {
      return {
        success: false,
        isVision: false,
        source: 'AI_MARKET_PROXY_EMPTY',
        upstreamStatus: 502,
        attemptedModels,
        attemptDetails,
        durationMs,
        data: null,
        error: 'AI trả về cấu trúc rỗng hoặc không nhận diện được bảng MOPS/GCS từ ảnh.',
        message: `AI (${usedModel}) không nhận diện được số liệu MOPS/GCS từ ảnh. Vui lòng thử ảnh rõ nét hơn hoặc nhập tay.`,
      };
    }

    const normalized = normalizeParsedGcsVisionPayload(rawParsed);
    const durationSec = `${(durationMs / 1000).toFixed(1).replace('.', ',')}s`;
    const metaTags = [usedModel, durationSec];
    if (fallbackUsed) metaTags.push('tự động chuyển dự phòng');
    const successMessage = `Đã bóc tách bằng AI (${metaTags.join(' • ')}) — vui lòng đối chiếu trước khi bấm Áp dụng.`;

    return {
      success: true,
      isVision: true,
      source: data.source || 'AI_MARKET_PROXY_VISION',
      model: usedModel,
      fallbackUsed,
      attemptedModels,
      attemptDetails,
      durationMs,
      data: normalized,
      error: null,
      message: successMessage,
    };
  } catch (err) {
    console.error('Lỗi phân tích ảnh GCS:', err);
    return {
      success: false,
      isVision: false,
      source: 'CLIENT_IMAGE_ERROR',
      upstreamStatus: null,
      data: null,
      error: err?.message || 'Lỗi xử lý ảnh đầu vào.',
      message: `Lỗi xử lý ảnh: ${err?.message || 'Không xác định'}.`,
    };
  }
}
