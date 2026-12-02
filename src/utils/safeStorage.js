/**
 * safeStorage.js - Lớp bảo vệ chống tràn localStorage (5MB) và quản lý dung lượng
 * Hệ thống ERP Xăng Dầu Hà Sơn Petro (TT99/2025/TT-BTC)
 */

import {
  isSupabaseMode,
  isAllowedUiStorageKey,
  isAllowedSupabaseLocalCacheKey,
  SENSITIVE_STORAGE_KEYS,
} from './dataMode.js';
import { clearOfflineShiftQueue } from './offlineShiftQueue.js';

const STORAGE_PREFIX = 'hsp_erp_v29_';

/**
 * Ghi dữ liệu vào localStorage an toàn có bọc try/catch chống QuotaExceededError.
 * Ở chế độ Supabase Production (VITE_DATA_MODE=supabase), TUYỆT ĐỐI KHÔNG ghi dữ liệu
 * chứng từ, công nợ, tài khoản hay PII nhân sự vào localStorage (chỉ cho phép UI prefs).
 */
export function safeSetItem(key, value) {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  const fullKey = key.startsWith(STORAGE_PREFIX) ? key : `${STORAGE_PREFIX}${key}`;
  if (isSupabaseMode() && !isAllowedSupabaseLocalCacheKey(fullKey)) {
    return false;
  }
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);

  try {
    localStorage.setItem(fullKey, serialized);
    return true;
  } catch (err) {
    const isQuota =
      err &&
      (err.name === 'QuotaExceededError' ||
        err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
        err.code === 22 ||
        err.code === 1014);

    if (isQuota) {
      console.error(`[safeStorage] QUOTA EXCEEDED khi ghi key "${fullKey}". Kích thước chuỗi: ${(serialized.length / 1024).toFixed(1)} KB`);
      if (typeof window !== 'undefined' && window.dispatchEvent) {
        window.dispatchEvent(
          new CustomEvent('hsp_storage_quota_exceeded', {
            detail: {
              key: fullKey,
              sizeBytes: serialized.length,
              message: 'Bộ nhớ trình duyệt gần đầy — Hãy vào Cài đặt bấm Dọn ảnh test cũ hoặc Xuất Backup JSON!',
            },
          })
        );
      }
    } else {
      console.warn(`[safeStorage] Không thể ghi key "${fullKey}":`, err);
    }
    return false;
  }
}

/**
 * Đọc dữ liệu từ localStorage an toàn.
 * Khi ở Supabase mode, chặn đọc dữ liệu nhạy cảm từ localStorage.
 */
export function safeGetItem(key, defaultValue = null) {
  if (typeof window === 'undefined' || !window.localStorage) return defaultValue;
  const fullKey = key.startsWith(STORAGE_PREFIX) ? key : `${STORAGE_PREFIX}${key}`;
  if (isSupabaseMode() && !isAllowedSupabaseLocalCacheKey(fullKey)) {
    return defaultValue;
  }
  try {
    const raw = localStorage.getItem(fullKey);
    if (raw === null || raw === undefined) return defaultValue;
    return JSON.parse(raw);
  } catch (err) {
    console.warn(`[safeStorage] Lỗi parse JSON key "${fullKey}":`, err);
    return defaultValue;
  }
}

/**
 * Xóa sạch toàn bộ cache nhạy cảm (chứng từ, PII, session) khi người dùng Đăng xuất.
 */
export function clearSensitiveCachesOnLogout() {
  if (typeof window === 'undefined' || !window.localStorage) return 0;
  let removed = 0;
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) keys.push(k);
    }
    keys.forEach((k) => {
      if (isAllowedUiStorageKey(k)) return;
      if (
        k.startsWith(STORAGE_PREFIX) ||
        SENSITIVE_STORAGE_KEYS.includes(k) ||
        k.startsWith('sb-')
      ) {
        localStorage.removeItem(k);
        removed++;
      }
    });
    if (window.sessionStorage) {
      window.sessionStorage.clear();
    }
  } catch (err) {
    console.warn('[safeStorage] Lỗi dọn cache khi logout:', err);
  }
  // 6.16: Luôn xóa sạch hàng đợi offline IndexedDB khi đăng xuất
  clearOfflineShiftQueue().catch(() => {});
  return removed;
}

export async function clearSensitiveCachesOnLogoutAsync(options = {}) {
  const removed = clearSensitiveCachesOnLogout();
  await clearOfflineShiftQueue(options);
  return { removed, indexedDbCleared: true };
}

/**
 * Tính toán chính xác dung lượng localStorage đang sử dụng của hsp_erp_v29_*
 * Tách riêng dung lượng do ảnh Base64 chiếm so với dữ liệu số liệu
 */
export function getLocalStorageUsage() {
  if (typeof window === 'undefined' || !window.localStorage) {
    return {
      totalBytes: 0,
      totalMB: '0.00',
      percent: 0,
      imageBytes: 0,
      imageMB: '0.00',
      dataBytes: 0,
      dataMB: '0.00',
      maxMB: 5.0,
      isWarning: false,
      isDanger: false,
    };
  }

  let totalBytes = 0;
  let imageBytes = 0;

  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(STORAGE_PREFIX)) continue;

    const val = localStorage.getItem(key) || '';
    const itemBytes = (key.length + val.length) * 2; // UTF-16 ước lượng 2 bytes/char
    totalBytes += itemBytes;

    // Tìm các chuỗi ảnh base64 (data:image/...)
    const base64Matches = val.match(/data:image\/[a-zA-Z]+;base64,[A-Za-z0-9+/=]+/g);
    if (Array.isArray(base64Matches)) {
      base64Matches.forEach((m) => {
        imageBytes += m.length * 2;
      });
    }
  }

  const dataBytes = Math.max(0, totalBytes - imageBytes);
  const totalMB = totalBytes / (1024 * 1024);
  const imageMB = imageBytes / (1024 * 1024);
  const dataMB = dataBytes / (1024 * 1024);
  const MAX_STORAGE_BYTES = 5 * 1024 * 1024; // 5MB tiêu chuẩn trình duyệt
  const percent = Math.min(100, Math.round((totalBytes / MAX_STORAGE_BYTES) * 100));

  return {
    totalBytes,
    totalMB: totalMB.toFixed(2),
    percent,
    imageBytes,
    imageMB: imageMB.toFixed(2),
    dataBytes,
    dataMB: dataMB.toFixed(2),
    maxMB: 5.0,
    isWarning: percent >= 70 && percent < 85,
    isDanger: percent >= 85,
  };
}

/**
 * Dọn dẹp các chuỗi ảnh Base64 cũ trên các bảng vận hành
 * TUYỆT ĐỐI giữ nguyên 100% số liệu, chứng từ và sổ sách kế toán
 */
export function cleanupOldTestImages(targetKeys = ['shift_logs', 'tank_dips', 'cash_deposits', 'requests', 'gcs_bulletins']) {
  if (typeof window === 'undefined' || !window.localStorage) return { cleanedCount: 0, freedBytes: 0 };

  let cleanedCount = 0;
  const initialUsage = getLocalStorageUsage();

  targetKeys.forEach((shortKey) => {
    const fullKey = `${STORAGE_PREFIX}${shortKey}`;
    const raw = localStorage.getItem(fullKey);
    if (!raw) return;

    try {
      let parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;

      let changed = false;
      parsed = parsed.map((item) => {
        if (!item || typeof item !== 'object') return item;
        let itemUpdated = false;
        const copy = { ...item };

        // Quét các trường ảnh thường gặp
        const imageFields = ['meter_image', 'dip_image', 'receipt_image', 'evidence_image', 'image_url', 'bulletin_image', 'image_base64'];
        imageFields.forEach((field) => {
          if (copy[field] && typeof copy[field] === 'string' && copy[field].startsWith('data:image/')) {
            copy[field] = '[Đã lưu trữ/dọn ảnh cục bộ]';
            itemUpdated = true;
            cleanedCount++;
          }
        });

        // Quét trong mảng con nếu có (ví dụ: nozzle_readings)
        if (Array.isArray(copy.readings)) {
          copy.readings = copy.readings.map((r) => {
            if (r?.meter_image && typeof r.meter_image === 'string' && r.meter_image.startsWith('data:image/')) {
              cleanedCount++;
              itemUpdated = true;
              return { ...r, meter_image: '[Đã lưu trữ/dọn ảnh cục bộ]' };
            }
            return r;
          });
        }

        if (itemUpdated) changed = true;
        return copy;
      });

      if (changed) {
        localStorage.setItem(fullKey, JSON.stringify(parsed));
      }
    } catch (err) {
      console.warn(`[safeStorage] Lỗi dọn ảnh tại "${fullKey}":`, err);
    }
  });

  const finalUsage = getLocalStorageUsage();
  const freedBytes = Math.max(0, initialUsage.totalBytes - finalUsage.totalBytes);

  return {
    cleanedCount,
    freedBytes,
    freedKB: (freedBytes / 1024).toFixed(1),
  };
}
