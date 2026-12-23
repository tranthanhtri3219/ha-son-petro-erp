/**
 * Tiện ích chuẩn hóa & nhận diện mặt hàng xăng dầu (Hà Sơn Petro - E-Office)
 * Tuân thủ thứ tự ưu tiên nghiêm ngặt:
 * 1) Khớp đúng mã (===) theo danh mục
 * 2) Khớp chính xác / word-boundary theo TÊN HÀNG HÓA (cấm match substring mơ hồ kiểu '95', '92', 'do*')
 * 3) Nếu không khớp -> trả 'UNKNOWN' (không tự đoán thành xăng dầu)
 */

export const STANDARD_FUELS = {
  DO_0001S: {
    item_code: 'DO-0001S',
    fuel_type: 'DO_0001S',
    fuel_name: 'Dầu Điêzen 0,001S Mức 5',
    short_name: 'Dầu DO 0,001S-V',
    unit: 'Lít',
    is_fuel: true,
    vat_rate: 10,
    inventory_account: '1561',
    revenue_account: '5111',
    cogs_account: '632',
    default_zone1_price: 28140,
    default_zone2_price: 28700,
    badge_color: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  },
  DO_005S: {
    item_code: 'DO-005S',
    fuel_type: 'DO_005S',
    fuel_name: 'Dầu Điêzen 0,05S Mức 2',
    short_name: 'Dầu DO 0,05S-II',
    unit: 'Lít',
    is_fuel: true,
    vat_rate: 10,
    inventory_account: '1561',
    revenue_account: '5111',
    cogs_account: '632',
    default_zone1_price: 26340,
    default_zone2_price: 26860,
    badge_color: 'bg-amber-50 text-amber-700 border-amber-200',
  },
  E10_RON95_III: {
    item_code: 'RON95-E10-M3',
    fuel_type: 'E10_RON95_III',
    fuel_name: 'Xăng E10 RON 95-III',
    short_name: 'Xăng E10 RON 95-III',
    unit: 'Lít',
    is_fuel: true,
    vat_rate: 10,
    inventory_account: '1561',
    revenue_account: '5111',
    cogs_account: '632',
    default_zone1_price: 19100,
    default_zone2_price: 19480,
    badge_color: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  RON95_III: {
    item_code: 'RON95_III',
    fuel_type: 'RON95_III',
    fuel_name: 'Xăng RON 95-III',
    short_name: 'Xăng RON 95-III',
    unit: 'Lít',
    is_fuel: true,
    vat_rate: 10,
    inventory_account: '1561',
    revenue_account: '5111',
    cogs_account: '632',
    default_zone1_price: 19100,
    default_zone2_price: 19480,
    badge_color: 'bg-sky-50 text-sky-700 border-sky-200',
  },
  RON95_V: {
    item_code: 'RON95-E10-V',
    fuel_type: 'RON95_V',
    fuel_name: 'Xăng E10 RON 95-V',
    short_name: 'Xăng E10 RON 95-V',
    unit: 'Lít',
    is_fuel: true,
    vat_rate: 10,
    inventory_account: '1561',
    revenue_account: '5111',
    cogs_account: '632',
    default_zone1_price: 19500,
    default_zone2_price: 19890,
    badge_color: 'bg-teal-50 text-teal-700 border-teal-200',
  },
  E5_RON92: {
    item_code: 'E5_RON92',
    fuel_type: 'E5_RON92',
    fuel_name: 'Xăng E5 RON 92-II',
    short_name: 'Xăng E5 RON 92',
    unit: 'Lít',
    is_fuel: true,
    vat_rate: 10,
    inventory_account: '1561',
    revenue_account: '5111',
    cogs_account: '632',
    default_zone1_price: 18570,
    default_zone2_price: 18940,
    badge_color: 'bg-blue-50 text-blue-700 border-blue-200',
  },
};

export const DEFAULT_STANDARD_FUELS = STANDARD_FUELS;

export function removeVietnameseTones(str = '') {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

function escapeRegExp(s = '') {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesWordBoundary(normalizedText, aliasNorm) {
  if (!aliasNorm || aliasNorm.length < 3) return false;
  if (normalizedText === aliasNorm) return true;
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(aliasNorm)}(?:$|[^a-z0-9])`, 'i');
  return re.test(normalizedText);
}

const EXACT_CODE_TO_KEY = {
  'DO-0001S': 'DO_0001S',
  DO_0001S: 'DO_0001S',
  'DO-0001S-M5': 'DO_0001S',
  DO_0001S_M5: 'DO_0001S',
  DO0001: 'DO_0001S',
  DO0001S: 'DO_0001S',
  DO0001SV: 'DO_0001S',
  DAU0001S: 'DO_0001S',
  DAU0001SV: 'DO_0001S',
  'DAU-0001S': 'DO_0001S',
  DAU_0001S: 'DO_0001S',
  'DO-005S': 'DO_005S',
  DO_005S: 'DO_005S',
  'DO-005S-M2': 'DO_005S',
  DO_005S_M2: 'DO_005S',
  DO005: 'DO_005S',
  DO5S: 'DO_005S',
  DO005S: 'DO_005S',
  DO005SII: 'DO_005S',
  HH00002: 'DO_005S',
  '0601002': 'DO_005S',
  DO: 'DO_005S',
  'DAU-DO': 'DO_005S',
  DAUDO: 'DO_005S',
  E10: 'E10_RON95_III',
  '0201005': 'E10_RON95_III',
  E10_RON95_III: 'E10_RON95_III',
  'E10-RON95-III': 'E10_RON95_III',
  E10RON95III: 'E10_RON95_III',
  'RON95-E10-M3': 'E10_RON95_III',
  RON95_E10_M3: 'E10_RON95_III',
  'RON95-E10-III': 'E10_RON95_III',
  RON95_E10_III: 'E10_RON95_III',
  'XANG-E10': 'E10_RON95_III',
  XANGE10: 'E10_RON95_III',
  X95: 'RON95_III',
  A95: 'RON95_III',
  'A95-III': 'RON95_III',
  RON95_III: 'RON95_III',
  'RON95-III': 'RON95_III',
  'RON95-M3': 'RON95_III',
  RON95_M3: 'RON95_III',
  RON95: 'RON95_III',
  RON95III: 'RON95_III',
  'XANG-A95': 'RON95_III',
  'XANG-RON95': 'RON95_III',
  XANG95: 'RON95_III',
  RON95_V: 'RON95_V',
  '0201007': 'RON95_V',
  'RON95-V': 'RON95_V',
  RON95V: 'RON95_V',
  'RON95-E10-V': 'RON95_V',
  RON95_E10_V: 'RON95_V',
  'RON95-E10-M5': 'RON95_V',
  RON95_E10_M5: 'RON95_V',
  'RON95-M5': 'RON95_V',
  RON95_M5: 'RON95_V',
  'E10-V': 'RON95_V',
  E10_V: 'RON95_V',
  E10V: 'RON95_V',
  'E10-95V': 'RON95_V',
  E10_95V: 'RON95_V',
  E1095V: 'RON95_V',
  'A95-V': 'RON95_V',
  A95_V: 'RON95_V',
  A95V: 'RON95_V',
  'X95-V': 'RON95_V',
  X95V: 'RON95_V',
  'XANG-A95-V': 'RON95_V',
  'XANG-E10-V': 'RON95_V',
  E5_RON92: 'E5_RON92',
  'E5-RON92': 'E5_RON92',
  'RON92-E5-M2': 'E5_RON92',
  RON92_E5_M2: 'E5_RON92',
  E5RON92: 'E5_RON92',
  E5RON92II: 'E5_RON92',
  'XANG-E5': 'E5_RON92',
  XANGE5: 'E5_RON92',
};

/**
 * Nhận diện mặt hàng xăng dầu theo THỨ TỰ ƯU TIÊN NGHIÊM NGẶT:
 * 1. Khớp đúng mã === (exact code) từ customCategories / itemsCatalog / STANDARD_FUELS
 * 2. Khớp theo tên hàng hóa chuẩn hóa (word-boundary nghiêm ngặt)
 * 3. Trả về 'UNKNOWN' nếu không nhận diện được
 */
export function matchFuelItem(rawNameOrCode, itemsCatalog = [], customCategories = []) {
  itemsCatalog = Array.isArray(itemsCatalog) ? itemsCatalog : [];
  customCategories = Array.isArray(customCategories) ? customCategories : [];
  if (!rawNameOrCode) {
    return {
      item_code: 'UNKNOWN',
      fuel_type: 'UNKNOWN',
      fuel_name: 'Chưa phân loại',
      short_name: 'Khác',
      is_fuel: false,
      unit: 'Lít',
    };
  }

  const raw = String(rawNameOrCode).trim();
  const upperRaw = raw.toUpperCase();
  const lower = raw.toLowerCase();
  const unaccented = removeVietnameseTones(raw);

  // 1A. Exact code match trong customCategories
  if (Array.isArray(customCategories) && customCategories.length > 0) {
    for (const cat of customCategories) {
      if (cat.is_active === false) continue;
      const cCode = String(cat.code || cat.item_code || '').trim();
      const cFuelType = String(cat.fuel_type || '').trim();
      if (
        (cCode && (raw === cCode || lower === cCode.toLowerCase())) ||
        (cFuelType && (raw === cFuelType || lower === cFuelType.toLowerCase()))
      ) {
        const catalogMatch = (itemsCatalog || []).find(
          (it) => it.code === cCode || it.item_code === cCode || it.item_code === cFuelType
        );
        return {
          item_code: cat.code || cat.item_code,
          fuel_type: cat.fuel_type || cat.code,
          fuel_name: catalogMatch?.name || catalogMatch?.item_name || cat.name || cat.fuel_name,
          short_name: catalogMatch?.short_name || cat.short_name || cat.name,
          unit: cat.unit || catalogMatch?.unit || 'Lít',
          is_fuel: true,
          vat_rate: cat.vat_rate ?? 10,
          inventory_account: cat.inventory_account || '1561',
          revenue_account: cat.revenue_account || '5111',
          cogs_account: cat.cogs_account || '632',
          badge_color: cat.color || cat.badge_color || 'bg-teal-50 text-teal-700 border-teal-200',
          loss_norm_tt43: cat.loss_norm_tt43,
          loss_norm_internal: cat.loss_norm_internal,
          bvmt_tax_per_liter: cat.bvmt_tax_per_liter,
          ...(catalogMatch || {}),
        };
      }
    }
  }

  // 1B. Exact code match trong itemsCatalog
  const exactCatalogCodeMatch = (itemsCatalog || []).find(
    (it) =>
      (it.code && (it.code === raw || it.code.toUpperCase() === upperRaw)) ||
      (it.item_code && (it.item_code === raw || it.item_code.toUpperCase() === upperRaw))
  );
  if (exactCatalogCodeMatch) {
    const stdKey = EXACT_CODE_TO_KEY[(exactCatalogCodeMatch.item_code || exactCatalogCodeMatch.code || '').toUpperCase()];
    if (stdKey && STANDARD_FUELS[stdKey]) {
      return {
        ...STANDARD_FUELS[stdKey],
        ...exactCatalogCodeMatch,
        is_fuel: true,
      };
    }
    if (exactCatalogCodeMatch.is_fuel === false) {
      return {
        item_code: exactCatalogCodeMatch.item_code || exactCatalogCodeMatch.code,
        fuel_type: exactCatalogCodeMatch.fuel_type || 'NON_FUEL',
        fuel_name: exactCatalogCodeMatch.item_name || exactCatalogCodeMatch.name || raw,
        short_name: exactCatalogCodeMatch.short_name || exactCatalogCodeMatch.item_name || raw,
        is_fuel: false,
        unit: exactCatalogCodeMatch.unit || 'Sản phẩm',
        badge_color: 'bg-slate-50 text-slate-700 border-slate-200',
      };
    }
  }

  // 1C. Exact code match chuẩn hệ thống
  const exactStdKey = EXACT_CODE_TO_KEY[upperRaw];
  if (exactStdKey && STANDARD_FUELS[exactStdKey]) {
    const catalogMatch = (itemsCatalog || []).find(
      (it) => it.code === STANDARD_FUELS[exactStdKey].item_code || it.item_code === STANDARD_FUELS[exactStdKey].fuel_type
    );
    return {
      ...STANDARD_FUELS[exactStdKey],
      ...(catalogMatch || {}),
      item_code: STANDARD_FUELS[exactStdKey].item_code,
      fuel_type: STANDARD_FUELS[exactStdKey].fuel_type,
      fuel_name: catalogMatch?.name || catalogMatch?.item_name || STANDARD_FUELS[exactStdKey].fuel_name,
      short_name: catalogMatch?.short_name || STANDARD_FUELS[exactStdKey].short_name,
      is_fuel: true,
    };
  }

  // 2. Custom categories matching theo tên hoặc alias word-boundary (alias >= 3 ký tự)
  if (Array.isArray(customCategories) && customCategories.length > 0) {
    for (const cat of customCategories) {
      if (cat.is_active === false) continue;
      const cNameNorm = removeVietnameseTones(cat.name || cat.fuel_name || '');
      const cShortNorm = removeVietnameseTones(cat.short_name || '');
      const cAliases = Array.isArray(cat.aliases)
        ? cat.aliases.map((a) => removeVietnameseTones(String(a))).filter((a) => a.length >= 3)
        : [];

      // Chống lẫn DO-005S với 0,001 / mức 5 / euro 5
      if (
        (cat.code === 'DO-005S' || cat.item_code === 'DO-005S') &&
        (/\b0[.,]001\b/.test(unaccented) || /\bmuc\s*5\b/.test(unaccented) || /\beuro\s*5\b/.test(unaccented))
      ) {
        continue;
      }

      const isNameMatch = cNameNorm && unaccented === cNameNorm;
      const isShortMatch = cShortNorm && unaccented === cShortNorm;
      const isAliasMatch = cAliases.some((aliasNorm) => matchesWordBoundary(unaccented, aliasNorm));

      if (isNameMatch || isShortMatch || isAliasMatch) {
        const catalogMatch = (itemsCatalog || []).find(
          (it) => it.code === cat.code || it.item_code === cat.code || it.item_code === cat.item_code
        );
        return {
          item_code: cat.code || cat.item_code,
          fuel_type: cat.fuel_type || cat.code,
          fuel_name: catalogMatch?.name || catalogMatch?.item_name || cat.name || cat.fuel_name,
          short_name: catalogMatch?.short_name || cat.short_name || cat.name,
          unit: cat.unit || catalogMatch?.unit || 'Lít',
          is_fuel: true,
          vat_rate: cat.vat_rate ?? 10,
          inventory_account: cat.inventory_account || '1561',
          revenue_account: cat.revenue_account || '5111',
          cogs_account: cat.cogs_account || '632',
          badge_color: cat.color || cat.badge_color || 'bg-teal-50 text-teal-700 border-teal-200',
          loss_norm_tt43: cat.loss_norm_tt43,
          loss_norm_internal: cat.loss_norm_internal,
          bvmt_tax_per_liter: cat.bvmt_tax_per_liter,
          ...(catalogMatch || {}),
        };
      }
    }
  }

  // 3. Nhận diện theo TÊN MẶT HÀNG chuẩn hóa (word-boundary, chống trùng số 95/92/do)
  // Ưu tiên 1: DO 0,001S (Mức 5 / Euro 5) — KIỂM TRA TRƯỚC DO 0,05S
  const isDO0001S =
    /(?:^|[^0-9])0[.,]001\s*s?(?:$|[^a-z0-9])/i.test(unaccented) ||
    /\bdo[-_\s]*0001s?\b/i.test(unaccented) ||
    /\b(?:dau\s*do|diezen|diesel)\s*(?:-\s*)?(?:v|muc\s*5|euro\s*5)\b/i.test(unaccented) ||
    /\beuro\s*5\b/i.test(unaccented);

  if (isDO0001S) {
    const catalogMatch = (itemsCatalog || []).find(
      (it) => it.code === 'DO-0001S' || it.item_code === 'DO-0001S' || it.item_code === 'DO_0001S'
    );
    return {
      ...STANDARD_FUELS.DO_0001S,
      ...(catalogMatch || {}),
      item_code: 'DO-0001S',
      fuel_type: 'DO_0001S',
      fuel_name: catalogMatch?.name || catalogMatch?.item_name || STANDARD_FUELS.DO_0001S.fuel_name,
      short_name: catalogMatch?.short_name || STANDARD_FUELS.DO_0001S.short_name,
      is_fuel: true,
    };
  }

  // Ưu tiên 2: Dầu Điêzen 0,05S (DO-005S)
  const isDO005S =
    /(?:^|[^0-9])0[.,]0?5\s*s?(?:$|[^a-z0-9])/i.test(unaccented) ||
    /\bdo[-_\s]*00?5s?\b/i.test(unaccented) ||
    /\bdau\s+(?:do|diezen|diesel)\b/i.test(unaccented) ||
    /\bdiezen\b/i.test(unaccented) ||
    /\bdiesel\b/i.test(unaccented);

  if (isDO005S) {
    const catalogMatch = (itemsCatalog || []).find(
      (it) => it.code === 'DO-005S' || it.item_code === 'DO_005S' || it.item_code === 'DAU-DO'
    );
    return {
      ...STANDARD_FUELS.DO_005S,
      ...(catalogMatch || {}),
      item_code: 'DO-005S',
      fuel_type: 'DO_005S',
      fuel_name: catalogMatch?.name || catalogMatch?.item_name || STANDARD_FUELS.DO_005S.fuel_name,
      short_name: catalogMatch?.short_name || STANDARD_FUELS.DO_005S.short_name,
      is_fuel: true,
    };
  }

  // Ưu tiên 3A: Xăng E10 RON 95-V (Mức 5) — KIỂM TRA TRƯỚC E10 RON 95-III & RON 95-III
  const isRON95V =
    /\b(?:xang\s*)?(?:e10\s*)?(?:(?:ron|a)\s*[-]?\s*)?95\s*[-]?\s*(?:v|muc\s*5|m5|euro\s*5)\b/i.test(unaccented) ||
    /\bxang\s*e10\s*[-]?\s*(?:v|muc\s*5|m5)\b/i.test(unaccented);

  if (isRON95V) {
    const catalogMatch = (itemsCatalog || []).find(
      (it) =>
        it.code === 'RON95-E10-V' ||
        it.item_code === 'RON95-E10-V' ||
        it.code === 'RON95-M5' ||
        it.item_code === 'RON95-M5' ||
        it.item_code === 'RON95_V'
    );
    return {
      ...STANDARD_FUELS.RON95_V,
      ...(catalogMatch || {}),
      item_code: catalogMatch?.item_code || catalogMatch?.code || STANDARD_FUELS.RON95_V.item_code,
      fuel_type: 'RON95_V',
      fuel_name: catalogMatch?.name || catalogMatch?.item_name || STANDARD_FUELS.RON95_V.fuel_name,
      short_name: catalogMatch?.short_name || STANDARD_FUELS.RON95_V.short_name,
      is_fuel: true,
    };
  }

  // Ưu tiên 3B: Xăng E10 RON 95-III (Tách biệt hoàn toàn khỏi xăng khoáng RON 95-III — kiểm tra E10 TRƯỚC)
  const isE10RON95 =
    /\be10\b/i.test(unaccented) ||
    /\bxang\s*e10\b/i.test(unaccented);

  if (isE10RON95) {
    const catalogMatch = (itemsCatalog || []).find(
      (it) =>
        it.code === 'RON95-E10-M3' ||
        it.item_code === 'RON95-E10-M3' ||
        it.code === 'E10_RON95_III' ||
        it.item_code === 'E10_RON95_III'
    );
    return {
      ...STANDARD_FUELS.E10_RON95_III,
      ...(catalogMatch || {}),
      item_code: STANDARD_FUELS.E10_RON95_III.item_code,
      fuel_type: 'E10_RON95_III',
      fuel_name: catalogMatch?.name || catalogMatch?.item_name || STANDARD_FUELS.E10_RON95_III.fuel_name,
      short_name: catalogMatch?.short_name || STANDARD_FUELS.E10_RON95_III.short_name,
      is_fuel: true,
    };
  }

  // Ưu tiên 3C: Xăng khoáng RON 95-III (không có E10)
  const isRON95 =
    /\bron\s*[-]?\s*95(?:\s*[-]?\s*(?:iii|3|muc\s*3|m3))?\b/i.test(unaccented) ||
    /\bxang\s*(?:ron\s*)?95(?:\s*[-]?\s*(?:iii|3|muc\s*3|m3))?\b/i.test(unaccented) ||
    /\bxang\s*[-]?\s*a\s*95\b/i.test(unaccented) ||
    /\ba95\b/i.test(unaccented);

  if (isRON95) {
    const catalogMatch = (itemsCatalog || []).find(
      (it) => it.code === 'RON95_III' || it.item_code === 'RON95_III' || it.item_code === 'XANG-A95'
    );
    return {
      ...STANDARD_FUELS.RON95_III,
      ...(catalogMatch || {}),
      item_code: 'RON95_III',
      fuel_type: 'RON95_III',
      fuel_name: catalogMatch?.name || catalogMatch?.item_name || STANDARD_FUELS.RON95_III.fuel_name,
      short_name: catalogMatch?.short_name || STANDARD_FUELS.RON95_III.short_name,
      is_fuel: true,
    };
  }

  // Ưu tiên 4: Xăng E5 RON 92
  const isRON92 =
    /\b(?:e5\s*)?ron\s*[-]?\s*92(?:\s*[-]?\s*(?:ii|2))?\b/i.test(unaccented) ||
    /\bxang\s*e5\b/i.test(unaccented) ||
    /\bxang\s*[-]?\s*a\s*92\b/i.test(unaccented) ||
    /\ba92\b/i.test(unaccented);

  if (isRON92) {
    const catalogMatch = (itemsCatalog || []).find(
      (it) => it.code === 'E5_RON92' || it.item_code === 'E5_RON92' || it.item_code === 'XANG-E5'
    );
    return {
      ...STANDARD_FUELS.E5_RON92,
      ...(catalogMatch || {}),
      item_code: 'E5_RON92',
      fuel_type: 'E5_RON92',
      fuel_name: catalogMatch?.name || catalogMatch?.item_name || STANDARD_FUELS.E5_RON92.fuel_name,
      short_name: catalogMatch?.short_name || STANDARD_FUELS.E5_RON92.short_name,
      is_fuel: true,
    };
  }

  // 4. Khớp chính xác tên trong danh mục hàng hóa (nếu có)
  const exactNameCatalog = (itemsCatalog || []).find(
    (it) =>
      removeVietnameseTones(it.item_name || it.name || '') === unaccented
  );
  if (exactNameCatalog) {
    return {
      item_code: exactNameCatalog.item_code || exactNameCatalog.code || 'NON_FUEL',
      fuel_type: exactNameCatalog.fuel_type || 'NON_FUEL',
      fuel_name: exactNameCatalog.name || exactNameCatalog.item_name || raw,
      short_name: exactNameCatalog.short_name || raw,
      is_fuel: Boolean(exactNameCatalog.is_fuel),
      unit: exactNameCatalog.unit || 'Sản phẩm',
      badge_color: 'bg-slate-50 text-slate-700 border-slate-200',
    };
  }

  // 5. Không khớp mặt hàng nào -> trả UNKNOWN
  return {
    item_code: 'UNKNOWN',
    fuel_type: 'UNKNOWN',
    fuel_name: raw,
    short_name: raw,
    is_fuel: false,
    unit: 'Sản phẩm',
    badge_color: 'bg-slate-50 text-slate-700 border-slate-200',
  };
}

export function isFuelProduct(rawNameOrCode, itemsCatalog = [], customCategories = []) {
  const matched = matchFuelItem(rawNameOrCode, itemsCatalog, customCategories);
  return Boolean(matched?.is_fuel);
}

export function getFuelBadgeColor(itemCodeOrName, customCategories = []) {
  const matched = matchFuelItem(itemCodeOrName, [], customCategories);
  if (matched?.badge_color) {
    return matched.badge_color.includes('border') ? matched.badge_color : `${matched.badge_color} border border-slate-200/80`;
  }
  if (matched?.fuel_type === 'DO_0001S' || matched?.item_code === 'DO-0001S') {
    return 'bg-indigo-50 text-indigo-700 border border-indigo-200/80';
  }
  if (matched?.fuel_type === 'DO_005S' || matched?.item_code === 'DO-005S') {
    return 'bg-amber-50 text-amber-700 border border-amber-200/80';
  }
  if (matched?.fuel_type === 'E10_RON95_III') {
    return 'bg-emerald-50 text-emerald-700 border border-emerald-200/80';
  }
  if (matched?.fuel_type === 'RON95_III') {
    return 'bg-sky-50 text-sky-700 border border-sky-200/80';
  }
  if (matched?.fuel_type === 'E5_RON92') {
    return 'bg-blue-50 text-blue-700 border border-blue-200/80';
  }
  return 'bg-slate-50 text-slate-700 border border-slate-200/80';
}

export function getFuelLabel(itemCodeOrName, customCategories = []) {
  const matched = matchFuelItem(itemCodeOrName, [], customCategories);
  return matched?.fuel_name || itemCodeOrName || 'Xăng dầu thương phẩm';
}

export const GENERIC_ITEM_NAME_RE =
  /^(hàng hóa,?\s*dịch vụ|hang hoa,?\s*dich vu|hàng hóa\s*\/\s*dịch vụ|hàng hóa|hang hoa|hhdv|dịch vụ|dich vu)$/i;

/**
 * Chuẩn hóa tên hiển thị dòng hàng trên hóa đơn / chứng từ:
 * Nếu tên bị trống hoặc bị phần mềm xuất chung là "Hàng hóa, dịch vụ" nhưng có mã hàng (DO005, E10, A95, Dau0001SV...)
 * -> tự ánh xạ ra đúng tên sản phẩm chuẩn (Dầu Điêzen 0,05S Mức 2, Xăng E10 RON 95-III, Dầu Điêzen 0,001S Mức 5...).
 */
export function resolveInvoiceItemDisplayName(item, fallback = 'Hàng hóa, dịch vụ') {
  if (!item || typeof item !== 'object') return fallback;
  const rawName = String(item.item_name ?? item.name ?? '').trim();
  const rawCode = String(item.code ?? item.item_code ?? '').trim();
  if (rawName && !GENERIC_ITEM_NAME_RE.test(rawName)) {
    return rawName;
  }
  if (rawCode) {
    const matched = matchFuelItem(rawCode);
    if (matched?.is_fuel && matched.fuel_name) {
      return matched.fuel_name;
    }
    return rawName ? `${rawName} [${rawCode}]` : rawCode;
  }
  return rawName || fallback;
}
