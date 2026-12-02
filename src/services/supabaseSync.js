import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { isSupabaseMode } from '../utils/dataMode';
import { compressFieldImage } from '../utils/imageCompressor';
import { MARKET_SNAPSHOT_KEY } from '../utils/marketIntelNormalizer';
import { uploadPrivateAttachment } from './serviceUtils';

export { compressFieldImage };

/**
 * =============================================================================
 * LỚP TIỆN ÍCH SUPABASE DÙNG CHUNG (Đã dọn sạch fetchRecentTransactions & subscribeToRealtimeTable)
 * - Nén ảnh hiện trường phía client (< 100KB) qua compressFieldImage
 * - Gọi Edge Function ai-market-proxy phía server
 * - Tương thích uploadFieldEvidenceImage ủy quyền sang uploadPrivateAttachment (UUID + Private Bucket)
 * =============================================================================
 */

export const SYNC_MODES = {
  SUPABASE_LIVE: 'SUPABASE_LIVE',
  LOCAL_DEMO: 'LOCAL_DEMO',
};

/**
 * Kiểm tra trạng thái kết nối Supabase hiện hành
 * @returns {'SUPABASE_LIVE' | 'LOCAL_DEMO'}
 */
export function getSyncMode() {
  return isSupabaseConfigured ? SYNC_MODES.SUPABASE_LIVE : SYNC_MODES.LOCAL_DEMO;
}

/**
 * Tải ảnh chứng từ hiện trường lên Private Storage (ủy quyền sang serviceUtils.uploadPrivateAttachment).
 * CẤM lưu Base64 vào PostgreSQL Database!
 */
export async function uploadFieldEvidenceImage(file, folder = 'shifts', { companyId = '', stationId = 'VP' } = {}) {
  if (!file) {
    return { publicUrl: '', path: '', sizeKb: 0, isLive: false, error: 'File trống' };
  }

  try {
    if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
      const compressedBlob = await compressFieldImage(file, 1000, 0.7);
      const sizeKb = Number((compressedBlob.size / 1024).toFixed(1));
      let demoUrl = '';
      if (typeof window !== 'undefined' && window.URL) {
        demoUrl = window.URL.createObjectURL(compressedBlob);
      }
      return {
        publicUrl: demoUrl || '',
        path: '',
        sizeKb,
        isLive: false,
        error: null,
      };
    }

    const res = await uploadPrivateAttachment({
      file,
      companyId,
      stationSegment: stationId || 'VP',
      folder,
      compressImage: true,
    });

    if (res.error) {
      return { publicUrl: '', path: '', sizeKb: 0, isLive: true, error: res.error };
    }

    return {
      publicUrl: res.signedUrl || '',
      path: res.path || '',
      sizeKb: res.sizeKb || 0,
      isLive: true,
      error: null,
    };
  } catch (err) {
    console.error('[supabaseSync] Ngoại lệ upload ảnh:', err);
    return { publicUrl: '', path: '', sizeKb: 0, isLive: false, error: err };
  }
}

/**
 * Tạo trạm mới qua RPC create_station_rpc (ID đơn điệu + chống trùng mã trạm).
 */
export async function createStationRpc(payload) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: payload, error: null, mode: 'local' };
  }
  const { data, error } = await supabase.rpc('create_station_rpc', {
    p_payload: payload,
  });
  return { data, error: error ? error.message : null, mode: 'supabase' };
}

/**
 * Gọi Edge Function ai-market-proxy phía server (không dùng GEMINI_API_KEY tại client).
 */
export async function invokeAiMarketProxy(payload) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: null, error: 'Chức năng AI Proxy chỉ khả dụng ở chế độ Supabase.', mode: 'local' };
  }
  try {
    const { data, error } = await supabase.functions.invoke('ai-market-proxy', {
      body: payload,
    });
    if (error) {
      return { data: null, error: error.message || 'Lỗi gọi ai-market-proxy', mode: 'supabase' };
    }
    if (data && data.ok === false) {
      return { data: null, error: data.error || 'Từ chối xử lý AI Proxy', mode: 'supabase' };
    }
    return { data, error: null, mode: 'supabase' };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi kết nối ai-market-proxy', mode: 'supabase' };
  }
}

/**
 * Đọc snapshot thị trường dùng chung theo company_id từ bảng public.market_snapshots.
 */
export async function fetchSharedMarketSnapshot({ companyId = null, snapshotKey = MARKET_SNAPSHOT_KEY } = {}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    return { data: null, error: null, mode: 'local' };
  }
  try {
    let query = supabase
      .from('market_snapshots')
      .select('id, company_id, snapshot_key, payload, source, updated_at, updated_by')
      .eq('snapshot_key', snapshotKey)
      .order('updated_at', { ascending: false })
      .limit(1);

    if (companyId) {
      query = query.eq('company_id', companyId);
    }

    const { data, error } = await query.maybeSingle();
    if (error) {
      console.warn(`[supabaseSync] Lỗi đọc market_snapshots (${snapshotKey}):`, error.message);
      return { data: null, error: error.message, mode: 'supabase' };
    }
    return { data: data || null, error: null, mode: 'supabase' };
  } catch (err) {
    console.warn(`[supabaseSync] Ngoại lệ đọc market_snapshots (${snapshotKey}):`, err?.message);
    return { data: null, error: err?.message || 'Lỗi đọc market_snapshots', mode: 'supabase' };
  }
}

/**
 * Lưu / upsert snapshot thị trường dùng chung lên Supabase theo (company_id, snapshot_key).
 */
export async function upsertSharedMarketSnapshot({
  companyId,
  userId = null,
  snapshotKey = MARKET_SNAPSHOT_KEY,
  payload,
  source = 'AI_MARKET_PROXY',
} = {}) {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !payload) {
    return { data: null, error: null, mode: 'local' };
  }
  if (!companyId) {
    console.warn(`[supabaseSync] Bỏ qua upsert market_snapshots (${snapshotKey}) vì thiếu companyId.`);
    return { data: null, error: 'MISSING_COMPANY_ID', mode: 'supabase' };
  }
  try {
    const row = {
      company_id: companyId,
      snapshot_key: snapshotKey,
      payload,
      source,
      updated_at: new Date().toISOString(),
      ...(userId ? { updated_by: userId } : {}),
    };
    const { data, error } = await supabase
      .from('market_snapshots')
      .upsert(row, { onConflict: 'company_id,snapshot_key' })
      .select('id, company_id, snapshot_key, payload, source, updated_at, updated_by')
      .maybeSingle();

    if (error) {
      console.warn(`[supabaseSync] Lỗi upsert market_snapshots (${snapshotKey}):`, error.message);
      return { data: null, error: error.message, mode: 'supabase' };
    }
    return { data: data || null, error: null, mode: 'supabase' };
  } catch (err) {
    console.warn(`[supabaseSync] Ngoại lệ upsert market_snapshots (${snapshotKey}):`, err?.message);
    return { data: null, error: err?.message || 'Lỗi lưu market_snapshots', mode: 'supabase' };
  }
}
