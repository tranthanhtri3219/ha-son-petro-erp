import { isSupabaseConfigured } from '../lib/supabaseClient.js';

/**
 * Helper đọc biến môi trường an toàn cho cả Vite (browser) và Node.js (unit test).
 */
export const getEnvVar = (key) => {
  try {
    if (typeof import.meta !== 'undefined' && import.meta.env && key in import.meta.env) {
      return import.meta.env[key];
    }
  } catch {
    // ignore in non-ESM Node context
  }
  if (typeof process !== 'undefined' && process.env && key in process.env) {
    return process.env[key];
  }
  return undefined;
};

export const isProductionBuild = () => Boolean(getEnvVar('PROD') === true || getEnvVar('PROD') === 'true');

/**
 * Danh sách whitelist các key cấu hình giao diện không chứa dữ liệu nhạy cảm
 * được phép lưu localStorage ngay cả khi VITE_DATA_MODE=supabase.
 */
export const ALLOWED_UI_STORAGE_KEYS = new Set([
  'hsp_ui_theme',
  'hsp_ui_sidebar_collapsed',
  'hsp_ui_density',
  'hsp_remember_email',
  'hsp_erp_v29_ui_prefs',
  'hsp_offline_queue_hint',
  'hsp_sidebar_collapsed',
  'hsp_eoffice_remember_email',
  'hsp_eoffice_remember_flag',
  'hsp_print_logo_style',
]);

/**
 * Đã chuyển 100% cache thị trường & GCS sang Supabase PostgreSQL (public.market_snapshots).
 * Whitelist này giữ rỗng để đảm bảo không còn bất kỳ dữ liệu nghiệp vụ/thị trường nào nằm lai ở localStorage.
 */
export const ALLOWED_PUBLIC_MARKET_CACHE_KEYS = new Set([]);

/**
 * Các key cache kỳ giá & thị trường cũ đã gỡ bỏ (chuyển 100% sang Supabase PostgreSQL + Storage).
 */
const LEGACY_STORAGE_PREFIX = 'hsp_erp_v29_';
export const LEGACY_DISALLOWED_PRICE_CACHE_KEYS = [
  'priceAdjustments',
  'price_updates',
  'marketIntelCache',
  'gcsMarketState',
].map((suffix) => `${LEGACY_STORAGE_PREFIX}${suffix}`);

/**
 * Các key nhạy cảm bắt buộc xóa sạch khi Logout hoặc cấm lưu ở Supabase mode.
 */
export const SENSITIVE_STORAGE_KEYS = [
  'hsp_eoffice_session',
  'hsp_show_role_switcher',
  'hsp_consent_cache',
  'hsp_telegram_config', // legacy cleanup
  'hsp_erp_gemini_api_key',
];

/**
 * Khóa cứng cấu hình chế độ dữ liệu:
 * - Ở Production build (`import.meta.env.PROD`): BẮT BUỘC có đủ `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`
 *   và `VITE_DATA_MODE=supabase`, nếu thiếu sẽ NÉM LỖI rõ ràng thay vì âm thầm fallback về 'local'.
 * - Ở Local/Dev & Node test (`!PROD`): cho phép chạy 'local' hoặc 'supabase'.
 */
export const getDataMode = () => {
  const rawMode = String(getEnvVar('VITE_DATA_MODE') || '').trim().toLowerCase();
  const isProd = isProductionBuild();

  if (isProd) {
    if (rawMode !== 'supabase' || !isSupabaseConfigured) {
      throw new Error(
        '[Security Config Error] Môi trường Production bắt buộc cấu hình VITE_DATA_MODE=supabase, VITE_SUPABASE_URL và VITE_SUPABASE_ANON_KEY hợp lệ!'
      );
    }
    return 'supabase';
  }

  if (rawMode === 'supabase' && isSupabaseConfigured) {
    return 'supabase';
  }
  return 'local';
};

export const isSupabaseMode = () => getDataMode() === 'supabase';
export const isLocalDemoMode = () => !isProductionBuild() && getDataMode() === 'local';

export const isAllowedUiStorageKey = (fullKey = '') => {
  if (!fullKey) return false;
  if (ALLOWED_UI_STORAGE_KEYS.has(fullKey)) return true;
  return fullKey.startsWith('hsp_ui_');
};

export const isAllowedSupabaseLocalCacheKey = (fullKey = '') => {
  return isAllowedUiStorageKey(fullKey) || ALLOWED_PUBLIC_MARKET_CACHE_KEYS.has(fullKey);
};

/**
 * Chủ động dọn sạch 2 key cache kỳ giá cũ nếu trình duyệt còn tồn đọng khi chạy chế độ Supabase.
 */
export const cleanupLegacyPriceLocalCaches = () => {
  if (typeof window === 'undefined' || !window.localStorage) return 0;
  try {
    if (!isSupabaseMode()) return 0;
  } catch {
    return 0;
  }
  let removed = 0;
  LEGACY_DISALLOWED_PRICE_CACHE_KEYS.forEach((key) => {
    try {
      if (window.localStorage.getItem(key) !== null) {
        window.localStorage.removeItem(key);
        removed += 1;
      }
    } catch {
      // ignore storage errors
    }
  });
  return removed;
};

// Tự động dọn ngay khi nạp ứng dụng ở chế độ Supabase
cleanupLegacyPriceLocalCaches();
