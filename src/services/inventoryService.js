import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { fetchStationInfrastructure, sameStationId } from './stationInfrastructureService.js';
import {
  buildServiceResponse,
  getPaginationRange,
  getCacheEntry,
  setCacheEntry,
  invalidateCachePrefix,
  uploadPrivateAttachment,
  createSignedAttachmentUrl,
} from './serviceUtils.js';

const INV_CACHE_PREFIX = 'inventory:';

/**
 * Lấy danh sách bồn chứa & bảng barem chuẩn (ủy quyền về stationInfrastructureService khớp 100% schema Migration 008).
 */
export const fetchTanksAndCalibration = async ({
  companyId = null,
  stationId = 'ALL',
  localTanks = [],
  bypassCache = false,
} = {}) => {
  const cacheKey = `${INV_CACHE_PREFIX}tanks:${companyId || 'default'}:${stationId}`;
  if (!bypassCache && isSupabaseMode()) {
    const cached = getCacheEntry(cacheKey, 60000);
    if (cached) return { ...cached, fromCache: true };
  }

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    const filtered = (localTanks || []).filter(
      (t) => stationId === 'ALL' || !stationId || sameStationId(t.station_id, stationId)
    );
    return buildServiceResponse({ data: filtered, page: 1, pageSize: filtered.length || 50, totalCount: filtered.length });
  }

  try {
    const infra = await fetchStationInfrastructure(companyId);
    if (infra.error) return buildServiceResponse({ error: infra.error });
    const filtered = (infra.tanks || []).filter(
      (t) => stationId === 'ALL' || !stationId || sameStationId(t.station_id, stationId)
    );
    const res = buildServiceResponse({
      data: filtered,
      page: 1,
      pageSize: filtered.length || 50,
      totalCount: filtered.length,
    });
    setCacheEntry(cacheKey, res);
    return res;
  } catch (err) {
    return buildServiceResponse({ error: err });
  }
};

/**
 * Truy vấn chứng từ mua hàng / nhập kho XML phân trang theo kỳ (periodFrom, periodTo).
 */
export const fetchPurchaseVouchers = async ({
  periodFrom,
  periodTo,
  stationId = 'ALL',
  page = 1,
  pageSize = 40,
  localRecords = [],
} = {}) => {
  const { page: safePage, pageSize: safeSize, from, to } = getPaginationRange(page, pageSize);

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase) {
    const filtered = (localRecords || []).filter((r) => {
      const d = r.voucher_date || r.date || '';
      if (periodFrom && d && d < periodFrom) return false;
      if (periodTo && d && d > periodTo) return false;
      if (stationId && stationId !== 'ALL' && r.station_id && r.station_id !== stationId) return false;
      return true;
    });
    return buildServiceResponse({
      data: filtered.slice(from, to + 1),
      page: safePage,
      pageSize: safeSize,
      totalCount: filtered.length,
    });
  }

  try {
    let query = supabase
      .from('vouchers')
      .select(
        'id, company_id, station_id, voucher_no, voucher_type, voucher_date, partner_id, description, total_amount, status, attachment_path, voucher_lines(*)',
        { count: 'exact' }
      )
      .in('voucher_type', ['PNK', 'MDV', 'MUA_HANG', 'GIAM_GIA_MUA'])
      .order('voucher_date', { ascending: false })
      .range(from, to);

    if (periodFrom) query = query.gte('voucher_date', periodFrom);
    if (periodTo) query = query.lte('voucher_date', periodTo);
    if (stationId && stationId !== 'ALL') query = query.eq('station_id', stationId);

    const { data, count, error } = await query;
    if (error) return buildServiceResponse({ page: safePage, pageSize: safeSize, error });
    return buildServiceResponse({ data: data || [], page: safePage, pageSize: safeSize, totalCount: count || 0 });
  } catch (err) {
    return buildServiceResponse({ page: safePage, pageSize: safeSize, error: err });
  }
};

export const invalidateInventoryCache = () => invalidateCachePrefix(INV_CACHE_PREFIX);

export const uploadInvoiceAttachmentPrivate = ({ file, companyId, stationId }) =>
  uploadPrivateAttachment({ file, companyId, stationId, folder: 'invoices' });

export const getInvoiceAttachmentSignedUrl = (objectPath) =>
  createSignedAttachmentUrl(objectPath, 300);
