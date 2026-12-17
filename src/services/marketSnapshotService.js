/**
 * marketSnapshotService.js — Tầng dịch vụ Supabase & Realtime cho public.market_snapshots
 * Tuân thủ ARCHITECTURE_RULES.md:
 * - Single Source of Truth trên Supabase PostgreSQL (public.market_snapshots)
 * - Chặn tuyệt đối ghi đè ngược bản seed mặc định (__isDefaultSeed: true) hoặc payload rỗng lên DB
 * - Tách rạch ròi 2 khóa snapshot: WORLD_MACRO_TICKERS và GCS_MARKET_STATE
 * - Xử lý mượt tài khoản chỉ đọc (STATION_MGR / SALES) theo RLS Migration 007
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import {
  DEFAULT_TICKERS,
  MARKET_SNAPSHOT_KEY,
  GCS_SNAPSHOT_KEY,
  normalizeTickers,
  normalizeMarketIntelPayload,
} from '../utils/marketIntelNormalizer.js';
import { normalizeGcsMarketState } from '../utils/fuelTradingEngine.js';
import { SAMPLE_GCS_BULLETIN_1711 } from '../utils/gcsImageParser.js';

export { MARKET_SNAPSHOT_KEY, GCS_SNAPSHOT_KEY };

// Hỗ trợ đọc cả tên khóa chuẩn DB ('WORLD_MACRO_TICKERS' từ Migration 005) lẫn alias ('WORLD_MACRO_TICKER')
export const MARKET_SNAPSHOT_KEY_ALIASES = [MARKET_SNAPSHOT_KEY, 'WORLD_MACRO_TICKER'];
export const MARKET_SNAPSHOT_WRITE_ROLES = ['DIRECTOR', 'ACCOUNTANT'];

export const EMPTY_MARKET_INTEL_BASE = {
  lastUpdated: null,
  updatedAt: null,
  status: 'CACHE',
  isLive: false,
  freightMode: 'NORMAL',
  whatIfDeltaP: {},
  tickers: DEFAULT_TICKERS,
  forecast: {
    RON95_III: { predictedDelta: 0, confidence: 'MED', reason: '' },
    RON95_V: { predictedDelta: 0, confidence: 'MED', reason: '' },
    DO_005S: { predictedDelta: 0, confidence: 'MED', reason: '' },
    DO_0001S: { predictedDelta: 0, confidence: 'MED', reason: '' },
  },
  energyNews: [],
};

/**
 * Tạo state mặc định ban đầu cho bảng thị trường (gắn cờ __isDefaultSeed để CẤM upsert ngược).
 */
export function buildDefaultMarketIntelSeedState() {
  return {
    ...EMPTY_MARKET_INTEL_BASE,
    tickers: normalizeTickers(DEFAULT_TICKERS),
    __isDefaultSeed: true,
  };
}

/**
 * Tạo state mặc định ban đầu cho bảng GCS (MOPS 17/11 tham chiếu, gắn cờ __isDefaultSeed để CẤM upsert ngược).
 */
export function buildDefaultGcsSeedState() {
  if (isSupabaseMode()) {
    const empty = normalizeGcsMarketState({}, { date: '', items: {}, retailPrices: {} });
    return {
      ...empty,
      updatedAt: null,
      __isDefaultSeed: true,
    };
  }
  const normalized = normalizeGcsMarketState({}, SAMPLE_GCS_BULLETIN_1711);
  return {
    ...normalized,
    updatedAt: null,
    __isDefaultSeed: true,
  };
}

/**
 * Kiểm tra payload có phải seed mặc định hoặc rỗng hay không.
 */
export function isDefaultSeedPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return true;
  if (payload.__isDefaultSeed === true) return true;
  const meaningfulKeys = Object.keys(payload).filter((k) => !k.startsWith('__'));
  return meaningfulKeys.length === 0;
}

/**
 * Kiểm tra vai trò có quyền ghi (INSERT/UPDATE) vào public.market_snapshots theo Migration 007.
 */
export function canWriteMarketSnapshots(userProfile) {
  const role = String(userProfile?.role_code || userProfile?.role || '').trim().toUpperCase();
  return MARKET_SNAPSHOT_WRITE_ROLES.includes(role);
}

/**
 * Chuẩn hóa snapshotKey về tên khóa chuẩn trong DB.
 */
export function canonicalizeSnapshotKey(snapshotKey) {
  const clean = String(snapshotKey || '').trim().toUpperCase();
  if (clean === 'WORLD_MACRO_TICKER' || clean === MARKET_SNAPSHOT_KEY) {
    return MARKET_SNAPSHOT_KEY;
  }
  if (clean === GCS_SNAPSHOT_KEY) {
    return GCS_SNAPSHOT_KEY;
  }
  return clean || MARKET_SNAPSHOT_KEY;
}

/**
 * Loại bỏ các trường nội bộ (__*) trước khi lưu lên Postgres JSONB.
 */
function stripInternalFlags(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const cleaned = { ...payload };
  Object.keys(cleaned).forEach((k) => {
    if (k.startsWith('__')) delete cleaned[k];
  });
  return cleaned;
}

/**
 * Đọc toàn bộ snapshot (WORLD_MACRO_TICKERS/WORLD_MACRO_TICKER & GCS_MARKET_STATE)
 * của công ty từ public.market_snapshots, kèm updated_at từ server.
 */
export async function fetchMarketSnapshots(companyId) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { tickerSnapshot: null, gcsSnapshot: null, rows: [], error: null, mode: 'local' };
  }
  if (!companyId) {
    return { tickerSnapshot: null, gcsSnapshot: null, rows: [], error: 'MISSING_COMPANY_ID', mode: 'supabase' };
  }

  try {
    const keysToFetch = [...MARKET_SNAPSHOT_KEY_ALIASES, GCS_SNAPSHOT_KEY];
    const { data, error } = await supabase
      .from('market_snapshots')
      .select('id, company_id, snapshot_key, payload, source, updated_at, updated_by')
      .eq('company_id', companyId)
      .in('snapshot_key', keysToFetch)
      .order('updated_at', { ascending: false });

    if (error) {
      console.warn('[marketSnapshotService] Lỗi đọc market_snapshots:', error.message);
      return { tickerSnapshot: null, gcsSnapshot: null, rows: [], error: error.message, mode: 'supabase' };
    }

    const rows = Array.isArray(data) ? data : [];
    const tickerSnapshot =
      rows.find((r) => MARKET_SNAPSHOT_KEY_ALIASES.includes(r.snapshot_key) && r.payload && typeof r.payload === 'object') ||
      null;
    const gcsSnapshot =
      rows.find((r) => r.snapshot_key === GCS_SNAPSHOT_KEY && r.payload && typeof r.payload === 'object') ||
      null;

    return {
      tickerSnapshot,
      gcsSnapshot,
      rows,
      error: null,
      mode: 'supabase',
    };
  } catch (err) {
    console.warn('[marketSnapshotService] Ngoại lệ đọc market_snapshots:', err?.message);
    return {
      tickerSnapshot: null,
      gcsSnapshot: null,
      rows: [],
      error: err?.message || 'Lỗi đọc market_snapshots',
      mode: 'supabase',
    };
  }
}

/**
 * Chuẩn hóa bản ghi WORLD_MACRO_TICKERS từ Supabase (Single Source of Truth -> gỡ cờ __isDefaultSeed).
 */
export function normalizeRemoteTickerSnapshot(snapshotRow, currentState = null) {
  if (!snapshotRow?.payload || typeof snapshotRow.payload !== 'object') return null;
  const serverUpdatedAt = snapshotRow.updated_at || snapshotRow.payload?.updatedAt || snapshotRow.payload?.lastUpdated || null;
  const baseForPreserve =
    currentState && currentState.__isDefaultSeed !== true ? currentState : EMPTY_MARKET_INTEL_BASE;

  const normalized = normalizeMarketIntelPayload(
    {
      ...stripInternalFlags(snapshotRow.payload),
      updatedAt: serverUpdatedAt,
      lastUpdated: serverUpdatedAt,
      status: 'SUCCESS',
      source: snapshotRow.source || snapshotRow.payload?.source || 'AI_MARKET_PROXY',
      snapshotSource: snapshotRow.source || snapshotRow.payload?.snapshotSource || 'AI_MARKET_PROXY',
    },
    baseForPreserve
  );
  delete normalized.__isDefaultSeed;
  return normalized;
}

/**
 * Chuẩn hóa bản ghi GCS_MARKET_STATE từ Supabase (Single Source of Truth -> gỡ cờ __isDefaultSeed).
 */
export function normalizeRemoteGcsSnapshot(snapshotRow) {
  if (!snapshotRow?.payload || typeof snapshotRow.payload !== 'object') return null;
  const serverUpdatedAt = snapshotRow.updated_at || snapshotRow.payload?.updatedAt || null;
  const normalized = normalizeGcsMarketState(
    {
      ...stripInternalFlags(snapshotRow.payload),
      updatedAt: serverUpdatedAt,
    },
    SAMPLE_GCS_BULLETIN_1711
  );
  delete normalized.__isDefaultSeed;
  return normalized;
}

/**
 * Lưu / upsert snapshot lên public.market_snapshots theo (company_id, snapshot_key).
 * CHẶN TUYỆT ĐỐI nếu payload là seed mặc định (__isDefaultSeed === true) hoặc rỗng.
 * Xử lý êm đẹp nếu tài khoản chỉ đọc (STATION_MGR / SALES) theo RLS Migration 007.
 */
export async function upsertMarketSnapshot({
  companyId,
  userId = null,
  userRole = null,
  snapshotKey = MARKET_SNAPSHOT_KEY,
  payload,
  source = 'AI_MARKET_PROXY',
} = {}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: null, error: null, skipped: false, mode: 'local' };
  }

  // CHỐT CHẶN 1: Cấm tuyệt đối ghi đè ngược bản seed mặc định hoặc payload rỗng
  if (isDefaultSeedPayload(payload)) {
    console.warn(`[marketSnapshotService] Đã chặn upsert (${snapshotKey}) vì payload là seed mặc định hoặc rỗng.`);
    return {
      data: null,
      error: 'SEED_OVERWRITE_BLOCKED',
      skipped: true,
      mode: 'supabase',
    };
  }

  if (!companyId) {
    return { data: null, error: 'MISSING_COMPANY_ID', skipped: true, mode: 'supabase' };
  }

  // CHỐT CHẶN 2: Phân quyền ghi theo Migration 007 (chỉ DIRECTOR / ACCOUNTANT)
  if (userRole && !MARKET_SNAPSHOT_WRITE_ROLES.includes(String(userRole).trim().toUpperCase())) {
    return {
      data: null,
      error: 'FORBIDDEN_READ_ONLY_ROLE',
      readOnly: true,
      skipped: true,
      mode: 'supabase',
    };
  }

  const canonicalKey = canonicalizeSnapshotKey(snapshotKey);
  const cleanPayload = stripInternalFlags(payload);

  try {
    const row = {
      company_id: companyId,
      snapshot_key: canonicalKey,
      payload: cleanPayload,
      source,
      updated_by: userId || null,
      updated_at: cleanPayload?.updatedAt || cleanPayload?.lastUpdated || new Date().toISOString(),
    };

    const { data, error } = await supabase
      .from('market_snapshots')
      .upsert(row, { onConflict: 'company_id,snapshot_key' })
      .select('id, company_id, snapshot_key, payload, source, updated_at, updated_by')
      .maybeSingle();

    if (error) {
      const msg = String(error.message || '');
      const isRlsDenied =
        error.code === '42501' ||
        /row-level security|permission denied|violates row-level security/i.test(msg);
      if (isRlsDenied) {
        return {
          data: null,
          error: 'FORBIDDEN_READ_ONLY_ROLE',
          readOnly: true,
          skipped: true,
          rawError: msg,
          mode: 'supabase',
        };
      }
      console.warn(`[marketSnapshotService] Lỗi upsert market_snapshots (${canonicalKey}):`, msg);
      return { data: null, error: msg, mode: 'supabase' };
    }

    return { data: data || row, error: null, mode: 'supabase' };
  } catch (err) {
    console.warn(`[marketSnapshotService] Ngoại lệ upsert market_snapshots (${canonicalKey}):`, err?.message);
    return { data: null, error: err?.message || 'Lỗi lưu market_snapshots', mode: 'supabase' };
  }
}

/**
 * Lắng nghe Realtime (postgres_changes) trên public.market_snapshots lọc theo company_id.
 */
export function subscribeMarketSnapshotsRealtime(companyId, onChange) {
  if (!companyId || !isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return () => {};
  }
  try {
    const channel = supabase
      .channel(`market_snapshots_${companyId}_${Date.now()}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'market_snapshots',
          filter: `company_id=eq.${companyId}`,
        },
        (payload) => {
          if (typeof onChange === 'function') onChange(payload);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  } catch (err) {
    console.warn('[marketSnapshotService] Không thể mở kênh Realtime market_snapshots:', err);
    return () => {};
  }
}

/**
 * Chuẩn hóa & lưu GCS_MARKET_STATE (chỉ đẩy Supabase khi đã hydrate, userInitiated & không phải seed).
 */
export async function persistGcsMarketState({
  currentState,
  updaterOrState,
  syncRemote = true,
  userInitiated = false,
  isHydrated = false,
  userProfile = null,
}) {
  const base = normalizeGcsMarketState(currentState, SAMPLE_GCS_BULLETIN_1711);
  const draft = typeof updaterOrState === 'function' ? updaterOrState(base) : { ...base, ...updaterOrState };
  const nextNormalized = normalizeGcsMarketState(
    {
      ...draft,
      updatedAt: draft?.updatedAt || new Date().toISOString(),
      __isDefaultSeed: userInitiated ? false : Boolean(draft?.__isDefaultSeed),
    },
    SAMPLE_GCS_BULLETIN_1711
  );
  if (userInitiated) delete nextNormalized.__isDefaultSeed;

  if (!isSupabaseMode()) {
    return { state: nextNormalized, syncResult: { mode: 'local', error: null } };
  }
  if (!syncRemote || !isSupabaseConfigured || !supabase) {
    return { state: nextNormalized, syncResult: { mode: 'supabase', skipped: true, error: null } };
  }
  if (!isHydrated || nextNormalized.__isDefaultSeed === true) {
    return {
      state: nextNormalized,
      syncResult: { mode: 'supabase', skipped: true, error: 'SEED_OR_UNHYDRATED_BLOCKED' },
    };
  }

  const upsertRes = await upsertMarketSnapshot({
    companyId: userProfile?.company_id,
    userId: userProfile?.id || null,
    userRole: userProfile?.role_code || userProfile?.role || null,
    snapshotKey: GCS_SNAPSHOT_KEY,
    payload: nextNormalized,
    source: 'GCS_WORKSPACE',
  });
  const finalState = upsertRes?.data?.updated_at
    ? { ...nextNormalized, updatedAt: upsertRes.data.updated_at }
    : nextNormalized;
  return { state: finalState, syncResult: upsertRes };
}

/**
 * Kéo giá dầu & tỷ giá VCB trực tuyến qua ai-market-proxy và đồng bộ CHỈ khóa WORLD_MACRO_TICKERS.
 * Tuyệt đối không chạm hay ghi đè khóa GCS_MARKET_STATE.
 */
export async function fetchLiveMarketIntelAndSync({
  forceRefresh = false,
  currentState = null,
  fallbackSeed = null,
  isHydrated = false,
  userProfile = null,
}) {
  const supabaseLive = isSupabaseMode() && isSupabaseConfigured && Boolean(supabase);

  try {
    if (supabaseLive) {
      const { data: proxyData, error: proxyErr } = await supabase.functions.invoke('ai-market-proxy', {
        body: { action: 'FETCH_MARKET_INTEL', forceRefresh },
      });
      const proxyRes =
        proxyErr || proxyData?.ok === false
          ? { data: null, error: proxyErr?.message || proxyData?.error || 'Lỗi gọi ai-market-proxy' }
          : { data: proxyData, error: null };
      const liveData = !proxyRes.error && proxyRes.data?.tickers ? proxyRes.data : null;
      if (liveData) {
        const nowIso = liveData.fetched_at || new Date().toISOString();
        const base = currentState?.__isDefaultSeed ? EMPTY_MARKET_INTEL_BASE : (currentState || EMPTY_MARKET_INTEL_BASE);
        const isTrulyLive = Boolean(liveData.is_live ?? true);
        const resolvedSource = isTrulyLive ? 'AI_MARKET_PROXY' : 'FALLBACK';
        const nextCache = normalizeMarketIntelPayload(
          {
            ...liveData,
            isLive: isTrulyLive,
            updatedAt: nowIso,
            lastUpdated: nowIso,
            status: 'SUCCESS',
            source: resolvedSource,
            snapshotSource: resolvedSource,
          },
          base
        );
        delete nextCache.__isDefaultSeed;

        let syncResult = null;
        if (isHydrated && userProfile?.company_id && canWriteMarketSnapshots(userProfile)) {
          syncResult = await upsertMarketSnapshot({
            companyId: userProfile.company_id,
            userId: userProfile.id || null,
            userRole: userProfile.role_code || userProfile.role || null,
            snapshotKey: MARKET_SNAPSHOT_KEY,
            payload: nextCache,
            source: resolvedSource,
          });
        }
        const finalState = syncResult?.data?.updated_at
          ? { ...nextCache, updatedAt: syncResult.data.updated_at, lastUpdated: syncResult.data.updated_at }
          : nextCache;

        return {
          state: finalState,
          result: {
            success: true,
            live: isTrulyLive,
            lastUpdated: finalState.lastUpdated,
            data: finalState,
            readOnly: Boolean(syncResult?.readOnly || !canWriteMarketSnapshots(userProfile)),
          },
        };
      }

      const preserved = normalizeMarketIntelPayload({ isLive: false, status: 'CACHE' }, currentState || EMPTY_MARKET_INTEL_BASE);
      return {
        state: preserved,
        result: { success: false, live: false, error: proxyRes.error || 'Không thể kết nối máy chủ cập nhật giá trực tuyến.' },
      };
    }

    await new Promise((res) => setTimeout(res, 450));
    const nextLocal = buildLocalSimulatedMarketIntel(currentState || fallbackSeed);
    return {
      state: nextLocal,
      result: { success: true, live: false, lastUpdated: nextLocal.lastUpdated, data: nextLocal },
    };
  } catch (err) {
    const preserved = normalizeMarketIntelPayload(
      { isLive: false, status: 'CACHE' },
      currentState || fallbackSeed || EMPTY_MARKET_INTEL_BASE
    );
    return {
      state: preserved,
      result: { success: false, live: false, error: err?.message || 'Lỗi đồng bộ dữ liệu thị trường' },
    };
  }
}

/**
 * Giả lập làm mới nhẹ cho chế độ Local Demo (tách khỏi DataContext.jsx để giảm kích thước).
 */
export function buildLocalSimulatedMarketIntel(currentCache) {
  const nowIso = new Date().toISOString();
  const base = normalizeMarketIntelPayload({}, currentCache || EMPTY_MARKET_INTEL_BASE);
  const cur = normalizeTickers(base.tickers);
  const brentJitter = +(cur.brent.price || 92.63) + (Math.random() * 0.4 - 0.2);
  const rbobJitter = +(cur.rbob.price || 2.385) + (Math.random() * 0.02 - 0.01);
  const hoJitter = +(cur.gasoil.price || 2.654) + (Math.random() * 0.02 - 0.01);
  const usdVndJitter = Math.round((cur.usdVnd.price || 25490) + (Math.random() > 0.5 ? 10 : -10));

  return {
    ...base,
    status: 'SUCCESS',
    isLive: false,
    updatedAt: nowIso,
    lastUpdated: nowIso,
    tickers: normalizeTickers({
      brent: { ...cur.brent, price: Number(brentJitter.toFixed(2)) },
      rbob: { ...cur.rbob, price: Number(rbobJitter.toFixed(4)) },
      gasoil: { ...cur.gasoil, price: Number(hoJitter.toFixed(4)) },
      usdVnd: { ...cur.usdVnd, price: usdVndJitter },
    }),
  };
}
