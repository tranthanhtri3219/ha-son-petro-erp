/**
 * Chuẩn hóa metadata & dữ liệu 4 thẻ giá thị trường thế giới (Bảng tin thị trường)
 * Đảm bảo:
 * - Không bao giờ hiển thị '-' cho name/symbol/unit hoặc lỗi undefined.
 * - Tuyệt đối không ghi đè giá trị price > 0 hợp lệ bằng 0/null/NaN.
 * - Khớp đầy đủ alias của Xăng RBOB (rbob, rbob_gasoline, RB=F...) và các thẻ cốt lõi.
 */

export const MARKET_SNAPSHOT_KEY = 'WORLD_MACRO_TICKERS';
export const GCS_SNAPSHOT_KEY = 'GCS_MARKET_STATE';
export const MARKET_SNAPSHOT_STALE_MS = 15 * 60 * 1000; // 15 phút

export const DEFAULT_TICKERS = {
  brent: {
    name: 'Dầu thô Brent',
    symbol: 'BZ=F',
    unit: 'USD/bbl',
    price: 0,
    change24hPct: 0,
    changeSinceThuPct: 0,
  },
  rbob: {
    name: 'Xăng RBOB',
    symbol: 'RB=F',
    unit: 'USD/gal',
    price: 0,
    change24hPct: 0,
    changeSinceThuPct: 0,
  },
  gasoil: {
    name: 'Dầu ULSD / Gasoil',
    symbol: 'HO=F',
    unit: 'USD/gal',
    price: 0,
    change24hPct: 0,
    changeSinceThuPct: 0,
  },
  usdVnd: {
    name: 'Tỷ giá USD VCB Bán',
    symbol: 'VCB Sell',
    unit: 'VND/USD',
    price: 0,
    change24hVnd: 0,
    changeSinceThuVnd: 0,
  },
};

const pickValidLabel = (candidate, fallback) => {
  if (candidate === null || candidate === undefined) return fallback;
  const trimmed = String(candidate).trim();
  if (!trimmed || trimmed === '-') return fallback;
  return trimmed;
};

const pickFiniteNumber = (candidate, fallback = 0) => {
  if (candidate === null || candidate === undefined || candidate === '') return fallback;
  const num = Number(candidate);
  return Number.isFinite(num) ? num : fallback;
};

const pickPositivePrice = (...candidates) => {
  for (const c of candidates) {
    if (c === null || c === undefined || c === '') continue;
    const n = Number(c);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return 0;
};

const resolveCardCandidate = (src, keys = []) => {
  if (!src || typeof src !== 'object') return {};
  // Ưu tiên bản ghi có price > 0 trước để tránh key rỗng/0 che mất dữ liệu thật
  for (const k of keys) {
    const item = src[k];
    if (item && typeof item === 'object' && pickPositivePrice(item.price, item.sell) > 0) {
      return item;
    }
  }
  for (const k of keys) {
    if (src[k] && typeof src[k] === 'object') return src[k];
  }
  return {};
};

/**
 * Deep-merge giữa DEFAULT_TICKERS và dữ liệu raw từ cache/API/Supabase.
 */
export function normalizeTickers(raw = {}) {
  const src =
    raw && typeof raw === 'object'
      ? raw.tickers && typeof raw.tickers === 'object'
        ? raw.tickers
        : raw
      : {};

  const rawBrent = resolveCardCandidate(src, ['brent', 'BZ=F', 'brent_crude']);
  const rawRbob = resolveCardCandidate(src, ['rbob', 'rbob_gasoline', 'RB=F', 'rbobGasoline', 'xang_rbob']);
  const rawGasoil = resolveCardCandidate(src, ['gasoil', 'heating_oil', 'ulsd', 'HO=F', 'LGO', 'heatingOil']);
  const rawUsd = resolveCardCandidate(
    { ...src, __vcb_root: raw?.vcb_exchange_rate },
    ['usdVnd', 'vcb', 'VCB_SELL', 'vcb_sell', 'vcb_exchange_rate', '__vcb_root']
  );

  const mergeFuelCard = (defaultCard, incoming) => ({
    name: pickValidLabel(incoming?.name, defaultCard.name),
    symbol: pickValidLabel(incoming?.symbol, defaultCard.symbol),
    unit: pickValidLabel(
      incoming?.unit === 'USD/thùng' ? defaultCard.unit : incoming?.unit,
      defaultCard.unit
    ),
    price: pickPositivePrice(incoming?.price) || defaultCard.price,
    change24hPct: pickFiniteNumber(
      incoming?.change24hPct ?? incoming?.change_pct_24h,
      defaultCard.change24hPct
    ),
    changeSinceThuPct: pickFiniteNumber(
      incoming?.changeSinceThuPct ?? incoming?.change_pct_since_last_thu,
      defaultCard.changeSinceThuPct
    ),
  });

  const usdDef = DEFAULT_TICKERS.usdVnd;
  const usdPrice = pickPositivePrice(rawUsd?.price, rawUsd?.sell) || usdDef.price;
  const usdSymbolRaw = pickValidLabel(rawUsd?.symbol, usdDef.symbol);

  return {
    brent: mergeFuelCard(DEFAULT_TICKERS.brent, rawBrent),
    rbob: mergeFuelCard(DEFAULT_TICKERS.rbob, rawRbob),
    gasoil: mergeFuelCard(DEFAULT_TICKERS.gasoil, rawGasoil),
    usdVnd: {
      name: pickValidLabel(rawUsd?.name, usdDef.name),
      symbol: usdSymbolRaw === 'VCB_SELL' ? usdDef.symbol : usdSymbolRaw,
      unit: pickValidLabel(rawUsd?.unit, usdDef.unit),
      price: usdPrice,
      change24hVnd: pickFiniteNumber(rawUsd?.change24hVnd ?? rawUsd?.change_24h_vnd, usdDef.change24hVnd),
      changeSinceThuVnd: pickFiniteNumber(
        rawUsd?.changeSinceThuVnd ?? rawUsd?.change_since_thu_vnd,
        usdDef.changeSinceThuVnd
      ),
    },
  };
}

/**
 * Kiểm tra bộ 4 thẻ cốt lõi có đủ giá > 0 hợp lệ hay không.
 */
export function hasValidCoreTickers(tickersOrSnapshot) {
  const t = normalizeTickers(tickersOrSnapshot);
  return (
    pickPositivePrice(t.brent?.price) > 0 &&
    pickPositivePrice(t.rbob?.price) > 0 &&
    pickPositivePrice(t.gasoil?.price) > 0 &&
    pickPositivePrice(t.usdVnd?.price) > 0
  );
}

const mergeSingleTickerPreservingPositive = (prevCard = {}, rawCard = {}, isUsd = false) => {
  const rawPrice = pickPositivePrice(rawCard?.price, rawCard?.sell);
  const prevPrice = pickPositivePrice(prevCard?.price, prevCard?.sell);
  // Tuyệt đối không ghi đè price > 0 hợp lệ bằng 0 / null / NaN / undefined
  if (rawPrice > 0) {
    return { ...prevCard, ...rawCard, price: rawPrice };
  }
  if (prevPrice > 0) {
    return {
      ...rawCard,
      ...prevCard,
      price: prevPrice,
      ...(isUsd
        ? {
            change24hVnd: rawCard?.change24hVnd ?? prevCard?.change24hVnd ?? 0,
            changeSinceThuVnd: rawCard?.changeSinceThuVnd ?? prevCard?.changeSinceThuVnd ?? 0,
          }
        : {}),
    };
  }
  return { ...prevCard, ...rawCard };
};

/**
 * Chuẩn hóa toàn bộ payload cache thị trường (tickers, forecast, energyNews, timestamps).
 */
export function normalizeMarketIntelPayload(raw = {}, prevCache = {}) {
  const safeRaw = raw && typeof raw === 'object' ? raw : {};
  const safePrev = prevCache && typeof prevCache === 'object' ? prevCache : {};

  const prevNorm = normalizeTickers(safePrev.tickers || {});
  const rawNorm = normalizeTickers({
    ...(safeRaw.tickers || {}),
    vcb_exchange_rate: safeRaw.vcb_exchange_rate,
  });

  const mergedTickers = normalizeTickers({
    brent: mergeSingleTickerPreservingPositive(prevNorm.brent, rawNorm.brent, false),
    rbob: mergeSingleTickerPreservingPositive(prevNorm.rbob, rawNorm.rbob, false),
    gasoil: mergeSingleTickerPreservingPositive(prevNorm.gasoil, rawNorm.gasoil, false),
    usdVnd: mergeSingleTickerPreservingPositive(prevNorm.usdVnd, rawNorm.usdVnd, true),
  });

  let normalizedForecast = safeRaw.forecast || safePrev.forecast || {};
  if (!safeRaw.forecast && safeRaw.delta_p_forecast) {
    const dp = safeRaw.delta_p_forecast;
    normalizedForecast = {
      RON95_III: dp.RON95_E10
        ? {
            predictedDelta: pickFiniteNumber(dp.RON95_E10.base, 0),
            confidence: dp.RON95_E10.confidence || 'MEDIUM',
            rationale: dp.RON95_E10.reasoning || '',
          }
        : normalizedForecast.RON95_III,
      E5_RON92: dp.RON92_E5
        ? {
            predictedDelta: pickFiniteNumber(dp.RON92_E5.base, 0),
            confidence: dp.RON92_E5.confidence || 'MEDIUM',
            rationale: dp.RON92_E5.reasoning || '',
          }
        : normalizedForecast.E5_RON92,
      DO_005S: dp.DO_005S
        ? {
            predictedDelta: pickFiniteNumber(dp.DO_005S.base, 0),
            confidence: dp.DO_005S.confidence || 'MEDIUM',
            rationale: dp.DO_005S.reasoning || '',
          }
        : normalizedForecast.DO_005S,
      DO_0001S: dp.DO_0001S
        ? {
            predictedDelta: pickFiniteNumber(dp.DO_0001S.base, 0),
            confidence: dp.DO_0001S.confidence || 'MEDIUM',
            rationale: dp.DO_0001S.reasoning || '',
          }
        : normalizedForecast.DO_0001S,
    };
  }

  let normalizedNews = Array.isArray(safeRaw.energyNews) && safeRaw.energyNews.length > 0
    ? safeRaw.energyNews
    : Array.isArray(safePrev.energyNews)
      ? safePrev.energyNews
      : [];

  if ((!safeRaw.energyNews || safeRaw.energyNews.length === 0) && Array.isArray(safeRaw.curated_news) && safeRaw.curated_news.length > 0) {
    normalizedNews = safeRaw.curated_news.map((item, idx) => ({
      id: item.id || `news-${idx + 1}`,
      title: item.title || '',
      summary: item.summary_1_line || item.summary || '',
      impact: item.impact === 'BULLISH' ? 'INCREASE' : item.impact === 'BEARISH' ? 'DECREASE' : item.impact || 'NEUTRAL',
      impactLabel:
        item.impact === 'BULLISH' || item.impact === 'INCREASE'
          ? 'Tác động Tăng'
          : item.impact === 'BEARISH' || item.impact === 'DECREASE'
            ? 'Tác động Giảm'
            : 'Trung tính',
      source: item.source_name || item.source || 'Thị trường Năng lượng',
      publishedAt: item.published_at || item.publishedAt || '',
      url: item.url || '#',
    }));
  }

  const resolvedUpdatedAt =
    safeRaw.updatedAt ||
    safeRaw.lastUpdated ||
    safeRaw.fetched_at ||
    safePrev.updatedAt ||
    safePrev.lastUpdated ||
    null;

  const resolvedSource =
    safeRaw.source ||
    safeRaw.snapshotSource ||
    safePrev.source ||
    safePrev.snapshotSource ||
    null;

  return {
    ...safePrev,
    ...safeRaw,
    tickers: mergedTickers,
    forecast: normalizedForecast,
    energyNews: normalizedNews,
    whatIfDeltaP: safeRaw.whatIfDeltaP || safePrev.whatIfDeltaP || {},
    freightMode: safeRaw.freightMode || safePrev.freightMode || 'NORMAL',
    updatedAt: resolvedUpdatedAt,
    lastUpdated: resolvedUpdatedAt,
    source: resolvedSource,
    snapshotSource: resolvedSource,
  };
}

/**
 * Định dạng giờ cập nhật thực tế HH:mm theo múi giờ Việt Nam (GMT+7).
 */
export function formatMarketTimeHHMM(isoString) {
  if (!isoString) return '';
  const ts = Date.parse(isoString);
  if (Number.isNaN(ts)) return '';
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

/**
 * Kiểm tra snapshot thị trường có bị cũ/khuyết hay không:
 * - Thiếu timestamp hoặc quá 15 phút
 * - Bất kỳ thẻ cốt lõi nào (brent, rbob, gasoil, usdVnd) có price <= 0
 * - Nguồn là FALLBACK / dữ liệu mẫu
 */
export function isMarketSnapshotStale(snapshotOrIso, staleMs = MARKET_SNAPSHOT_STALE_MS) {
  if (!snapshotOrIso) return true;
  if (typeof snapshotOrIso === 'string') {
    const ts = Date.parse(snapshotOrIso);
    if (Number.isNaN(ts)) return true;
    return Date.now() - ts >= staleMs;
  }

  if (typeof snapshotOrIso === 'object') {
    if (!hasValidCoreTickers(snapshotOrIso)) return true;
    const src = String(snapshotOrIso.source || snapshotOrIso.snapshotSource || '').toUpperCase();
    if (src === 'FALLBACK' || src === 'SEED' || snapshotOrIso.is_fallback === true) return true;
    const tsStr =
      snapshotOrIso.updatedAt ||
      snapshotOrIso.lastUpdated ||
      snapshotOrIso.updated_at ||
      snapshotOrIso.fetched_at;
    if (!tsStr) return true;
    const ts = Date.parse(tsStr);
    if (Number.isNaN(ts)) return true;
    return Date.now() - ts >= staleMs;
  }

  return true;
}

/**
 * So sánh snapshot từ localStorage và Supabase, luôn chọn bản mới hơn và hợp lệ hơn.
 */
export function pickBestMarketSnapshot(localCache, remoteRow) {
  const localNorm = localCache ? normalizeMarketIntelPayload(localCache, {}) : null;
  const remotePayload = remoteRow?.payload && typeof remoteRow.payload === 'object'
    ? normalizeMarketIntelPayload(
        {
          ...remoteRow.payload,
          updatedAt: remoteRow.updated_at || remoteRow.payload?.updatedAt || remoteRow.payload?.lastUpdated,
          lastUpdated: remoteRow.updated_at || remoteRow.payload?.lastUpdated || remoteRow.payload?.updatedAt,
          source: remoteRow.source || remoteRow.payload?.source || 'SUPABASE_SNAPSHOT',
        },
        {}
      )
    : null;

  if (!remotePayload) return localNorm;
  if (!localNorm) return remotePayload;

  const localValid = hasValidCoreTickers(localNorm);
  const remoteValid = hasValidCoreTickers(remotePayload);
  if (remoteValid && !localValid) return remotePayload;
  if (localValid && !remoteValid) return localNorm;

  const localTs = Date.parse(localNorm.updatedAt || localNorm.lastUpdated || '') || 0;
  const remoteTs = Date.parse(remotePayload.updatedAt || remotePayload.lastUpdated || '') || 0;
  if (remoteTs > localTs) return remotePayload;
  if (localTs > remoteTs) return localNorm;

  return remotePayload.isLive && !localNorm.isLive ? remotePayload : localNorm;
}
