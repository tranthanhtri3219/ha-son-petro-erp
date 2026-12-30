import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { compressFieldImage } from '../utils/imageCompressor.js';

export const SERVICE_STATUS = {
  LOADING: 'loading',
  SUCCESS: 'success',
  ERROR: 'error',
  EMPTY: 'empty',
};

export const PRIVATE_STORAGE_BUCKET = 'erp-attachments';
export const BRANDING_STORAGE_BUCKET = 'company-branding';
export const SIGNED_URL_EXPIRES_SEC = 300; // 5 phút
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024; // 20 MB (Supabase Pro Private Storage)

export const ATTACHMENT_FOLDERS = {
  SHIFTS: 'shifts',
  TANK_DIPS: 'tank-dips',
  DELIVERIES: 'deliveries',
  REQUESTS: 'requests',
  CASH_DEPOSITS: 'cash-deposits',
  VOUCHERS: 'vouchers',
  COMPLIANCE: 'compliance',
  MAINTENANCE: 'maintenance',
  TASKS: 'tasks',
  VAULT: 'vault',
};

const memoryQueryCache = new Map();

export const isForbiddenClientBlobOrDataUri = (value) => {
  if (!value || typeof value !== 'string') return false;
  const trimmed = value.trim().toLowerCase();
  return trimmed.startsWith('data:') || trimmed.startsWith('blob:');
};

export const isSafeStorageObjectPath = (value) => {
  if (!value) return true;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (isForbiddenClientBlobOrDataUri(trimmed)) return false;
  if (trimmed.includes('..')) return false;
  return true;
};

const generateSecureUuid = () => {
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
  throw new Error('Trình duyệt không hỗ trợ Web Crypto API để tạo UUID an toàn.');
};

const sanitizeSegment = (raw, fallback = 'VP') => {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned || fallback;
};

const inferExtension = (file, forcedMime = null) => {
  const mime = String(forcedMime || file?.type || '').toLowerCase();
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/jpeg' || mime === 'image/jpg') return 'jpg';
  if (mime === 'image/png') return 'png';
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'application/xml' || mime === 'text/xml') return 'xml';
  const name = String(file?.name || '').trim();
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < name.length - 1) {
    const rawExt = name.slice(dotIdx + 1).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (rawExt) return rawExt;
  }
  return 'webp';
};

export const buildServiceResponse = ({
  status = SERVICE_STATUS.SUCCESS,
  data = [],
  page = 1,
  pageSize = 50,
  totalCount = 0,
  error = null,
  fromCache = false,
}) => {
  const isEmpty =
    status === SERVICE_STATUS.SUCCESS &&
    ((Array.isArray(data) && data.length === 0) || data === null || data === undefined);

  return {
    status: error ? SERVICE_STATUS.ERROR : isEmpty ? SERVICE_STATUS.EMPTY : status,
    data,
    page,
    pageSize,
    totalCount,
    totalPages: Math.max(1, Math.ceil((totalCount || 0) / Math.max(1, pageSize))),
    error: error ? (error.message || String(error)) : null,
    fromCache,
  };
};

export const getPaginationRange = (page = 1, pageSize = 50) => {
  const safePage = Math.max(1, Number(page) || 1);
  const safeSize = Math.min(1000, Math.max(1, Number(pageSize) || 50));
  const from = (safePage - 1) * safeSize;
  const to = from + safeSize - 1;
  return { page: safePage, pageSize: safeSize, from, to };
};

/**
 * Tải đủ toàn bộ các trang dữ liệu trong kỳ kế toán (vượt giới hạn 1.000 dòng/request của PostgREST)
 * bằng 1 request trang đầu tiên; chỉ gọi song song các trang còn lại nếu totalCount > pageSize.
 */
export const fetchAllPages = async (
  fetchPageFn,
  { pageSize = 1000, maxPages = 50, dedupeKey = 'id' } = {}
) => {
  const safeSize = Math.min(1000, Math.max(50, Number(pageSize) || 1000));
  const firstRes = await fetchPageFn(1, safeSize);
  if (!firstRes || firstRes.error) return firstRes;

  const firstRows = Array.isArray(firstRes.data) ? firstRes.data : [];
  const totalCount = Number(firstRes.totalCount || firstRows.length);
  const totalPages = Math.min(maxPages, Math.max(1, Math.ceil(totalCount / safeSize)));

  if (totalPages <= 1) {
    return firstRes;
  }

  const pageNumbers = [];
  for (let p = 2; p <= totalPages; p += 1) {
    pageNumbers.push(p);
  }
  const restResults = await Promise.all(pageNumbers.map((p) => fetchPageFn(p, safeSize)));
  const merged = [...firstRows];
  for (const res of restResults) {
    if (res?.error) return res;
    if (Array.isArray(res?.data) && res.data.length > 0) {
      merged.push(...res.data);
    }
  }

  if (!dedupeKey) {
    return buildServiceResponse({
      data: merged,
      page: 1,
      pageSize: merged.length || safeSize,
      totalCount,
    });
  }

  const seen = new Set();
  const deduped = [];
  for (const row of merged) {
    const key = row && row[dedupeKey] != null ? String(row[dedupeKey]) : null;
    if (key) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    deduped.push(row);
  }

  return buildServiceResponse({
    data: deduped,
    page: 1,
    pageSize: deduped.length || safeSize,
    totalCount: Math.max(totalCount, deduped.length),
  });
};

export const getCacheEntry = (cacheKey, ttlMs = 30000) => {
  const entry = memoryQueryCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() - entry.ts > ttlMs) {
    memoryQueryCache.delete(cacheKey);
    return null;
  }
  return entry.value;
};

export const setCacheEntry = (cacheKey, value) => {
  memoryQueryCache.set(cacheKey, { ts: Date.now(), value });
};

export const invalidateCachePrefix = (prefix = '') => {
  if (!prefix) {
    memoryQueryCache.clear();
    return;
  }
  for (const key of memoryQueryCache.keys()) {
    if (key.startsWith(prefix)) {
      memoryQueryCache.delete(key);
    }
  }
};

export const clearAllServiceCaches = () => {
  memoryQueryCache.clear();
};

/**
 * Tạo Signed URL thời hạn ngắn (mặc định 300 giây) cho file đính kèm trong private bucket 'erp-attachments'.
 * Ở chế độ Supabase: TỪ CHỐI TUYỆT ĐỐI chuỗi data: hoặc blob:.
 */
export const createSignedAttachmentUrl = async (objectPath, expiresSec = SIGNED_URL_EXPIRES_SEC) => {
  if (!objectPath || typeof objectPath !== 'string') {
    return { signedUrl: null, error: 'Thiếu đường dẫn tệp đính kèm' };
  }
  const trimmed = objectPath.trim();
  if (!trimmed) {
    return { signedUrl: null, error: 'Đường dẫn tệp đính kèm trống' };
  }

  if (isSupabaseMode()) {
    if (isForbiddenClientBlobOrDataUri(trimmed) || trimmed.includes('..')) {
      return {
        signedUrl: null,
        error: 'INVALID_STORAGE_PATH: Đường dẫn tệp không hợp lệ (cấm data:, blob: hoặc .. ở chế độ Supabase).',
      };
    }
    if (!isSupabaseConfigured || !supabase) {
      return { signedUrl: null, error: 'Supabase chưa được cấu hình.' };
    }
    try {
      const cleanPath = trimmed.replace(/^\/+/, '');
      const { data, error } = await supabase.storage
        .from(PRIVATE_STORAGE_BUCKET)
        .createSignedUrl(cleanPath, expiresSec);
      if (error) return { signedUrl: null, error: error.message };
      return { signedUrl: data?.signedUrl || null, error: null };
    } catch (err) {
      return { signedUrl: null, error: err?.message || 'Lỗi tạo Signed URL' };
    }
  }

  // Local / Demo mode
  if (isForbiddenClientBlobOrDataUri(trimmed)) {
    return { signedUrl: trimmed, error: null };
  }
  if (!isSupabaseConfigured || !supabase) {
    return { signedUrl: trimmed, error: null };
  }
  try {
    const cleanPath = trimmed.replace(/^\/+/, '');
    const { data, error } = await supabase.storage
      .from(PRIVATE_STORAGE_BUCKET)
      .createSignedUrl(cleanPath, expiresSec);
    if (error) return { signedUrl: null, error: error.message };
    return { signedUrl: data?.signedUrl || null, error: null };
  } catch (err) {
    return { signedUrl: null, error: err?.message || 'Lỗi tạo Signed URL' };
  }
};

/**
 * Tạo hàng loạt Signed URL trong 1 round-trip cho danh sách đường dẫn Storage.
 * Ở chế độ Supabase: từ chối tuyệt đối mọi đường dẫn bắt đầu bằng data: hoặc blob:.
 */
export const batchCreateSignedUrls = async (paths = [], expiresSec = SIGNED_URL_EXPIRES_SEC) => {
  const rawList = Array.isArray(paths) ? paths : [];
  const urlsByPath = {};
  const errors = {};
  const validPaths = [];
  const pathLookup = new Map();

  for (const raw of rawList) {
    if (!raw || typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;

    if (isSupabaseMode()) {
      if (isForbiddenClientBlobOrDataUri(trimmed) || trimmed.includes('..')) {
        errors[trimmed] = 'INVALID_STORAGE_PATH: Cấm đường dẫn data: hoặc blob: ở chế độ Supabase.';
        continue;
      }
    } else if (isForbiddenClientBlobOrDataUri(trimmed)) {
      urlsByPath[trimmed] = trimmed;
      continue;
    }

    const clean = trimmed.replace(/^\/+/, '');
    if (!pathLookup.has(clean)) {
      pathLookup.set(clean, trimmed);
      validPaths.push(clean);
    }
  }

  if (validPaths.length === 0) {
    return { urlsByPath, errors };
  }

  if (!isSupabaseConfigured || !supabase) {
    if (!isSupabaseMode()) {
      validPaths.forEach((clean) => {
        const orig = pathLookup.get(clean) || clean;
        urlsByPath[orig] = orig;
      });
    } else {
      validPaths.forEach((clean) => {
        const orig = pathLookup.get(clean) || clean;
        errors[orig] = 'Supabase chưa được cấu hình.';
      });
    }
    return { urlsByPath, errors };
  }

  try {
    const { data, error } = await supabase.storage
      .from(PRIVATE_STORAGE_BUCKET)
      .createSignedUrls(validPaths, expiresSec);

    if (error) {
      validPaths.forEach((clean) => {
        const orig = pathLookup.get(clean) || clean;
        errors[orig] = error.message;
      });
      return { urlsByPath, errors };
    }

    (data || []).forEach((item) => {
      const clean = String(item?.path || '').replace(/^\/+/, '');
      const orig = pathLookup.get(clean) || clean;
      if (item?.error) {
        errors[orig] = item.error;
      } else if (item?.signedUrl) {
        urlsByPath[orig] = item.signedUrl;
      }
    });
  } catch (err) {
    validPaths.forEach((clean) => {
      const orig = pathLookup.get(clean) || clean;
      errors[orig] = err?.message || 'Lỗi tạo Signed URL hàng loạt';
    });
  }

  return { urlsByPath, errors };
};

/**
 * Upload file ảnh/chứng từ vào private bucket 'erp-attachments'.
 * Đường dẫn chuẩn: <company_id>/<station_id_hoac_VP>/<folder>/<uuid>.<ext>
 * - Bắt buộc companyId ở chế độ Supabase.
 * - Giới hạn <= 5 MB; tự nén ảnh (< 100 KB) bằng compressFieldImage nếu là ảnh & compressImage = true.
 * - Đặt tên file bằng crypto.randomUUID().
 */
export const uploadPrivateAttachment = async ({
  file,
  companyId,
  stationSegment,
  stationId,
  folder = 'shifts',
  compressImage = true,
}) => {
  if (!file) {
    return { path: null, signedUrl: null, error: 'Không có tệp để tải lên' };
  }

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { path: null, signedUrl: null, error: null, mode: 'local' };
  }

  const cleanCompanyId = String(companyId || '').trim();
  if (!cleanCompanyId) {
    return {
      path: null,
      signedUrl: null,
      error: 'MISSING_COMPANY_ID: Thiếu companyId khi tải tệp lên Private Storage.',
      mode: 'supabase',
    };
  }

  try {
    let payloadToUpload = file;
    let contentType = file.type || 'application/octet-stream';
    const isImage = contentType.startsWith('image/');

    if (isImage && compressImage) {
      try {
        const compressed = await compressFieldImage(file, 1000, 0.7);
        if (compressed && compressed.size > 0) {
          payloadToUpload = compressed;
          contentType = compressed.type || 'image/webp';
        }
      } catch (compressErr) {
        console.warn('[Storage] Nén ảnh thất bại, dùng ảnh gốc nếu <= 5MB:', compressErr?.message);
      }
    }

    const finalSize = Number(payloadToUpload?.size || 0);
    if (finalSize <= 0) {
      return { path: null, signedUrl: null, error: 'Tệp đính kèm rỗng.', mode: 'supabase' };
    }
    if (finalSize > MAX_ATTACHMENT_BYTES) {
      const sizeMb = (finalSize / (1024 * 1024)).toFixed(2);
      return {
        path: null,
        signedUrl: null,
        error: `FILE_TOO_LARGE: Dung lượng tệp (${sizeMb} MB) vượt quá giới hạn tối đa 5 MB.`,
        mode: 'supabase',
      };
    }

    const safeStation = sanitizeSegment(stationSegment ?? stationId ?? 'VP', 'VP');
    const safeFolder = sanitizeSegment(folder, 'shifts');
    const ext = inferExtension(file, contentType);
    const uuid = generateSecureUuid();
    const storagePath = `${cleanCompanyId}/${safeStation}/${safeFolder}/${uuid}.${ext}`;

    const { data, error } = await supabase.storage
      .from(PRIVATE_STORAGE_BUCKET)
      .upload(storagePath, payloadToUpload, {
        contentType,
        cacheControl: '3600',
        upsert: false,
      });

    if (error) {
      return { path: null, signedUrl: null, error: error.message, mode: 'supabase' };
    }

    const objectPath = data?.path || storagePath;
    const { signedUrl } = await createSignedAttachmentUrl(objectPath, SIGNED_URL_EXPIRES_SEC);

    return {
      path: objectPath,
      signedUrl: signedUrl || null,
      fileName: file.name || `${uuid}.${ext}`,
      mimeType: contentType,
      fileSize: finalSize,
      sizeKb: Number((finalSize / 1024).toFixed(1)),
      error: null,
      mode: 'supabase',
    };
  } catch (err) {
    return {
      path: null,
      signedUrl: null,
      error: err?.message || 'Lỗi tải tệp lên Private Bucket',
      mode: 'supabase',
    };
  }
};

/**
 * Xóa tệp vừa upload khỏi private bucket 'erp-attachments' để rollback khi RPC thất bại.
 */
export const deletePrivateAttachment = async (objectPath) => {
  if (!objectPath || typeof objectPath !== 'string') return { ok: true, error: null };
  const cleanPath = objectPath.trim().replace(/^\/+/, '');
  if (!cleanPath || isForbiddenClientBlobOrDataUri(cleanPath)) {
    return { ok: true, error: null };
  }
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { ok: true, error: null };
  }
  try {
    const { error } = await supabase.storage
      .from(PRIVATE_STORAGE_BUCKET)
      .remove([cleanPath]);
    if (error) {
      console.warn('[Storage] Rollback xóa file mồ côi thất bại:', cleanPath, error.message);
      return { ok: false, error: error.message };
    }
    return { ok: true, error: null };
  } catch (err) {
    console.warn('[Storage] Ngoại lệ khi xóa file mồ côi:', cleanPath, err?.message);
    return { ok: false, error: err?.message || 'Lỗi xóa tệp Storage' };
  }
};

/**
 * Xóa hàng loạt tệp mồ côi đã upload nếu RPC ghi DB thất bại.
 */
export const rollbackUploadedAttachments = async (paths = []) => {
  const uniquePaths = Array.from(
    new Set(
      (Array.isArray(paths) ? paths : [])
        .map((p) => (typeof p === 'string' ? p.trim().replace(/^\/+/, '') : ''))
        .filter((p) => p && !isForbiddenClientBlobOrDataUri(p))
    )
  );
  if (uniquePaths.length === 0) return { ok: true };
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) return { ok: true };
  try {
    await supabase.storage.from(PRIVATE_STORAGE_BUCKET).remove(uniquePaths);
    return { ok: true };
  } catch (err) {
    console.warn('[Storage] Lỗi rollback batch files:', err?.message);
    return { ok: false, error: err?.message };
  }
};

/**
 * Ghi log kiểm toán vào bảng audit_logs (Supabase mode hoặc callback local).
 */
export const writeAuditLog = async ({
  companyId = null,
  stationId = null,
  actorId = null,
  actorName = '',
  actorRole = '',
  actionType,
  targetTable = '',
  targetId = '',
  metadata = {},
}) => {
  const payload = {
    company_id: companyId,
    station_id: stationId,
    actor_id: actorId,
    actor_name: actorName,
    actor_role: actorRole,
    action: actionType,
    action_type: actionType,
    table_name: targetTable,
    target_table: targetTable,
    record_id: targetId ? String(targetId) : null,
    target_id: targetId ? String(targetId) : null,
    after_data: {
      actor_name: actorName,
      actor_role: actorRole,
      ...metadata,
      client_ts: new Date().toISOString(),
    },
    details: {
      actor_name: actorName,
      actor_role: actorRole,
      ...metadata,
      client_ts: new Date().toISOString(),
    },
  };

  if (isSupabaseConfigured && supabase && isSupabaseMode()) {
    try {
      const rpcPayload = {
        station_id: stationId || null,
        action: actionType,
        action_type: actionType,
        action_name: metadata?.action_name || actionType,
        module: metadata?.module || targetTable || 'System',
        module_name: metadata?.module_name || metadata?.module || targetTable || 'Hệ thống',
        table_name: targetTable || null,
        target_table: targetTable || null,
        record_id: targetId ? String(targetId) : null,
        target_id: targetId ? String(targetId) : null,
        target_name: metadata?.target_name || (targetId ? String(targetId) : null),
        before_data: metadata?.before_data ?? metadata?.old_value ?? null,
        after_data: payload.after_data,
        details: payload.details,
        status: metadata?.status || 'SUCCESS',
        note: metadata?.note || '',
      };
      const { data, error } = await supabase.rpc('log_client_audit_event_rpc', {
        p_payload: rpcPayload,
      });
      if (error) {
        console.warn('[AuditLog] Không ghi được audit_logs qua RPC:', error.message);
        return { ok: false, error: error.message };
      }
      return { ok: true, data, error: null };
    } catch (err) {
      return { ok: false, error: err?.message || 'Audit log error' };
    }
  }

  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      const key = 'hsp_erp_v29_audit_logs';
      const raw = globalThis.localStorage.getItem(key);
      const existing = raw ? JSON.parse(raw) : [];
      const next = [
        {
          id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          ...payload,
          created_at: new Date().toISOString(),
        },
        ...(Array.isArray(existing) ? existing : []),
      ].slice(0, 500);
      globalThis.localStorage.setItem(key, JSON.stringify(next));
    }
    return { ok: true, localPayload: payload, error: null };
  } catch (err) {
    return { ok: false, error: err?.message || 'Không thể ghi Audit Log xuống localStorage' };
  }
};
