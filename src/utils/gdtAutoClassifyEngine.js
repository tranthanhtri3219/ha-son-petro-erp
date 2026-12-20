/**
 * gdtAutoClassifyEngine.js — Bộ máy phân loại & định khoản tự động Hóa đơn điện tử chuẩn TT99 cho ERP Hà Sơn Petro.
 * Pure business engine: không gọi network, không phụ thuộc React hay localStorage.
 *
 * Quy ước tài khoản chuẩn Hà Sơn Petro:
 * - Xăng dầu nhập kho (RON 95 / E5 / DO / có thuế BVMT): 1561 + tự khớp bồn chứa của trạm
 * - Phí ngân hàng (Shinhan, ACB, MBBank, VCB, BIDV...): 6428
 * - Chi phí lãi vay: 635
 * - Phần mềm / điện nước / viễn thông / dịch vụ VP: 6427 (hoặc 641 theo trạm)
 * - Nhà hàng / tiếp khách: 6428 (gắn cờ REVIEW nhắc kiểm tra TNDN B4)
 * - TSCĐ >= 30 triệu (không phải xăng dầu): 211 (REVIEW) | CCDC 3–30 triệu: 242 (REVIEW)
 * - Bán ra quá khứ (chưa có Chốt ca M16): Cả bán lẻ (không lấy HĐ → KHACH_LE) lẫn B2B đều treo Nợ 131 / Có 5111+33311
 *   để tránh lệch sổ quỹ tiền mặt khi khách quét VietQR / POS; sau đó cấn trừ Tiền mặt (1111) & Sao kê NH (1121) vào Có 131.
 */

import { matchFuelItem } from './fuelMatcher.js';
import { resolveStationByInvoiceSerial } from '../services/stationAllocationService.js';

export const RETAIL_PARTNER_CODE = 'KHACH_LE';
export const RETAIL_PARTNER_NAME = 'Khách lẻ tại trạm (Tiền mặt / QR / POS)';

const BANK_SELLER_RE =
  /NGÂN HÀNG|NGAN HANG|\bBANK\b|SHINHAN|VIETCOMBANK|VIETINBANK|TECHCOMBANK|\bBIDV\b|\bACB\b|Á CHÂU|MBBANK|QUÂN ĐỘI|VPBANK|SACOMBANK|TPBANK|HDBANK|AGRIBANK|OCB|VIB|EXIMBANK|SEABANK|MSB/i;

const LOAN_INTEREST_RE =
  /LÃI VAY|LAI VAY|LÃI TIỀN VAY|LAI TIEN VAY|TIỀN LÃI NGÂN HÀNG|TIEN LAI NGAN HANG|INTEREST COLLECTION|LOAN INTEREST|LÃI TÍN DỤNG|LAI TIN DUNG|LÃI QUÁ HẠN|LAI QUA HAN|LÃI KHẾ ƯỚC|LAI KHE UOC|LÃI PHẢI TRẢ|LAI PHAI TRA/i;

const UTILITY_SOFTWARE_RE =
  /M-INVOICE|MINVOICE|HÓA ĐƠN ĐIỆN TỬ|HOA DON DIEN TU|CHỮ KÝ SỐ|CHU KY SO|PHẦN MỀM|PHAN MEM|BẢN QUYỀN|BAN QUYEN|VIETTEL|VNPT|FPT|MISA|ĐIỆN LỰC|DIEN LUC|CẤP NƯỚC|CAP NUOC|VIỄN THÔNG|VIEN THONG|INTERNET|CƯỚC|CUOC|PHÍ BẢO TRÌ|PHI BAO TRI/i;

const SOFTWARE_LICENSE_RE =
  /PHẦN MỀM|PHAN MEM|BẢN QUYỀN|BAN QUYEN|LICENSE|MISA|M-INVOICE|MINVOICE|CHỮ KÝ SỐ|CHU KY SO|HÓA ĐƠN ĐIỆN TỬ|HOA DON DIEN TU/i;

const PREPAID_MULTI_PERIOD_RE =
  /BẢO HIỂM|BAO HIEM|CHÁY NỔ|CHAY NO|THUÊ MẶT BẰNG|THUE MAT BANG|THUÊ CỬA HÀNG|THUE CUA HANG|THUÊ TRẠM|THUE TRAM|THUÊ ĐẤT|THUE DAT|CHỮ KÝ SỐ|CHU KY SO|PHẦN MỀM|PHAN MEM|BẢN QUYỀN|BAN QUYEN|GIA HẠN|GIA HAN/i;

const RESTAURANT_HOSPITALITY_RE =
  /NHÀ HÀNG|NHA HANG|QUÁN ĂN|QUAN AN|ĂN UỐNG|AN UONG|TIẾP KHÁCH|TIEP KHACH|KHÁCH SẠN|KHACH SAN|CÀ PHÊ|CA PHE|\bCAFE\b|COFFEE|QUÀ BIẾU|QUA BIEU|ẨM THỰC|AM THUC/i;

const TOOL_EQUIPMENT_RE =
  /MÁY TÍNH|MAY TINH|LAPTOP|MÁY IN|MAY IN|CAMERA|ĐIỀU HÒA|DIEU HOA|MÁY LẠNH|MAY LANH|BẢNG HIỆU|BANG HIEU|TRỤ BƠM|TRU BOM|VÒI BƠM|VOI BOM|THIẾT BỊ|THIET BI|BÌNH CHỮA CHÁY|PCCC/i;

const FUEL_SUPPLIER_HINT_RE =
  /XĂNG DẦU|XANG DAU|PETRO|NĂNG LƯỢNG|NANG LUONG|NHIÊN LIỆU|NHIEN LIEU|PVOIL|PETROLIMEX|MIPEC|SÀI GÒN PETRO|SAIGON PETRO/i;

const FUEL_FREIGHT_RE =
  /CƯỚC VẬN CHUYỂN|CUOC VAN CHUYEN|VẬN CHUYỂN XĂNG|VAN CHUYEN XANG|VẬN CHUYỂN DẦU|VAN CHUYEN DAU|VẬN TẢI NHÀ BÈ|VAN TAI NHA BE|CƯỚC XE BỒN|CUOC XE BON|VẬN TẢI XĂNG DẦU|VAN TAI XANG DAU/i;

const RENT_PREMISES_RE =
  /THUÊ CÂY XĂNG|THUE CAY XANG|THUÊ MẶT BẰNG|THUE MAT BANG|THUÊ CỬA HÀNG|THUE CUA HANG|THUÊ TRẠM|THUE TRAM|THUÊ ĐẤT|THUE DAT|THUÊ KHO|THUE KHO/i;

function detectRentMonthsCount(text = '') {
  const s = String(text || '');
  // Khớp dạng "tháng 03,04,05,06/2026" hoặc "tháng 12/2025, tháng 01,02/2026"
  const multiListMatch = s.match(/th[aá]ng\s*(\d{1,2}(?:\s*[,;&-]\s*\d{1,2})+)/i);
  if (multiListMatch) {
    const nums = multiListMatch[1].match(/\d{1,2}/g) || [];
    const hasPrevYear = /th[aá]ng\s*12\s*\/\s*20\d{2}/i.test(s) && !nums.includes('12');
    const count = nums.length + (hasPrevYear ? 1 : 0);
    if (count >= 2 && count <= 24) return count;
  }
  const rangeMatch = s.match(/th[aá]ng\s*(\d{1,2})\s*(?:đến|den|-|–|->)\s*(?:th[aá]ng\s*)?(\d{1,2})/i);
  if (rangeMatch) {
    const a = Number(rangeMatch[1]);
    const b = Number(rangeMatch[2]);
    if (a >= 1 && b >= a && b <= 12 && b - a + 1 >= 2) return b - a + 1;
  }
  if (/1\s*năm|một\s*năm|12\s*tháng|cả\s*năm/i.test(s)) return 12;
  if (/6\s*tháng|nửa\s*năm/i.test(s)) return 6;
  if (/quý|3\s*tháng/i.test(s)) return 3;
  return 1;
}

export function buildInvoiceItemsSummary(items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  return items
    .slice(0, 6)
    .map((it) => {
      const name = String(it?.name || it?.description || '').trim();
      const qty = Number(it?.quantity || 0);
      const unit = String(it?.unit || '').trim();
      return qty > 0 ? `${name} (${qty} ${unit})`.trim() : name;
    })
    .filter(Boolean)
    .join('; ');
}

/**
 * Tạo diễn giải chứng từ rõ ràng, đọc vào biết ngay mua/bán hàng hóa dịch vụ gì.
 * VD: "Mua Xăng E10 RON 95-III (16.000 Lít) — HĐ K26TVP/34255 — PETROLIMEX SÀI GÒN"
 */
export function buildDescriptiveVoucherNarration(invoice, direction = 'INBOUND', opts = {}) {
  const dir = String(direction || invoice?.direction || 'INBOUND').toUpperCase();
  const series = String(invoice?.invoice_series || invoice?.invoice_serial || '').trim();
  const no = String(invoice?.invoice_no || invoice?.invoice_number || '').trim();
  const refTag = [series, no].filter(Boolean).join('/');
  const partnerName = String(
    dir === 'INBOUND' ? invoice?.seller_name || '' : invoice?.buyer_name || 'Khách lẻ tại trạm'
  )
    .replace(/\s+/g, ' ')
    .trim();

  const items = Array.isArray(invoice?.items) ? invoice.items : [];
  const meaningful = items
    .map((it) => {
      const rawName = String(it?.name || it?.description || '')
        .replace(/\s+/g, ' ')
        .trim();
      const qty = Number(it?.quantity || 0);
      const unit = String(it?.unit || '').trim();
      if (!rawName) return '';
      const shortName = rawName.length > 52 ? `${rawName.slice(0, 50).trim()}…` : rawName;
      if (qty > 0 && unit) {
        const qtyStr = Number.isInteger(qty)
          ? qty.toLocaleString('vi-VN')
          : qty.toLocaleString('vi-VN', { maximumFractionDigits: 2 });
        return `${shortName} (${qtyStr} ${unit})`;
      }
      return shortName;
    })
    .filter(Boolean);

  let contentSnippet = '';
  if (meaningful.length === 1) {
    contentSnippet = meaningful[0];
  } else if (meaningful.length === 2) {
    contentSnippet = `${meaningful[0]}; ${meaningful[1]}`;
  } else if (meaningful.length > 2) {
    contentSnippet = `${meaningful[0]}; ${meaningful[1]} (+${meaningful.length - 2} dòng)`;
  }

  if (contentSnippet.length > 105) {
    contentSnippet = `${contentSnippet.slice(0, 102).trim()}…`;
  }

  const prefix = opts.prefix || (dir === 'INBOUND' ? 'Mua' : 'Bán');
  if (contentSnippet) {
    return `${prefix} ${contentSnippet} — HĐ ${refTag}${partnerName ? ` — ${partnerName}` : ''}`;
  }
  return dir === 'INBOUND'
    ? `Hạch toán HĐ mua vào ${refTag}${partnerName ? ` — ${partnerName}` : ''}`
    : `Hạch toán HĐ bán ra ${refTag}${partnerName ? ` — ${partnerName}` : ''}`;
}

function normalizeTankFuelType(tank) {
  const raw = String(
    tank?.fuel_type ||
      tank?.fuelType ||
      tank?.product_code ||
      tank?.item_code ||
      tank?.fuel_category_code ||
      tank?.fuel_name ||
      tank?.tank_name ||
      tank?.name ||
      ''
  ).trim();
  if (!raw) return 'UNKNOWN';
  const upper = raw.toUpperCase().replace(/[\s-]+/g, '_');
  if (upper === 'RON95_III' || upper === 'E5_RON92' || upper === 'DO_005S' || upper === 'DO_0001S') {
    return upper;
  }
  const matched = matchFuelItem(raw);
  return matched?.is_fuel ? matched.fuel_type : 'UNKNOWN';
}

/**
 * Tự động gợi ý phân bổ bồn xăng dầu theo từng dòng hàng nhiên liệu trên hóa đơn.
 */
export function suggestTankAllocationsForInvoice(invoice, tankBaremTables = [], stationId = '') {
  const items = Array.isArray(invoice?.items) ? invoice.items : [];
  const allTanks = Array.isArray(tankBaremTables) ? tankBaremTables : [];
  const scopedTanks = stationId
    ? allTanks.filter((t) => String(t.station_id) === String(stationId))
    : allTanks;

  const allocs = [];
  for (const it of items) {
    const name = String(it?.name || '').trim();
    const code = String(it?.code || '').trim();
    const qty = Number(it?.quantity || 0);
    if (!name || qty <= 0) continue;
    const byCode = code ? matchFuelItem(code) : null;
    const matched = byCode?.is_fuel ? byCode : matchFuelItem(name);
    if (!matched?.is_fuel) continue;

    const matchingTank =
      scopedTanks.find((t) => normalizeTankFuelType(t) === matched.fuel_type) ||
      allTanks.find((t) => normalizeTankFuelType(t) === matched.fuel_type);

    if (matchingTank) {
      allocs.push({
        tank_id: matchingTank.id,
        station_id: matchingTank.station_id || stationId || '',
        fuel_type: matched.fuel_type,
        fuel_name: matched.short_name || name,
        actual_liters: qty,
        unit_price: Number(it?.unit_price || 0),
      });
    }
  }
  return allocs;
}

/**
 * Xây bản đồ học lịch sử định khoản theo MST Nhà cung cấp từ các chứng từ/hóa đơn đã hạch toán trước đó.
 */
export function buildSupplierAccountHistory(purchaseInvoices = [], journalEntries = []) {
  const map = new Map();
  for (const pi of Array.isArray(purchaseInvoices) ? purchaseInvoices : []) {
    const tax = String(pi?.seller_tax_code || pi?.supplier_tax_code || '').trim();
    const acc = String(pi?.debit_account || '').trim();
    if (tax && acc) {
      map.set(tax, { debit_account: acc, posting_mode: pi?.posting_mode || (acc.startsWith('156') ? 'INVENTORY_STOCK' : 'SERVICE_EXPENSE') });
    }
  }
  for (const je of Array.isArray(journalEntries) ? journalEntries : []) {
    const tax = String(je?.partner_tax_code || '').trim();
    const acc = String(je?.debit_account || '').trim();
    if (tax && acc && !acc.startsWith('133') && !map.has(tax)) {
      map.set(tax, {
        debit_account: acc,
        posting_mode: acc.startsWith('156') ? 'INVENTORY_STOCK' : acc.startsWith('211') || acc.startsWith('242') ? 'ASSET_OR_TOOL' : 'SERVICE_EXPENSE',
      });
    }
  }
  return map;
}

/**
 * Phân loại tự động 1 hóa đơn MUA VÀO bằng luật cứng Hà Sơn Petro + lịch sử MST.
 */
export function classifyInboundInvoiceLocal(invoice, context = {}) {
  const {
    stations = [],
    partners = [],
    tankBaremTables = [],
    defaultStationId = '',
    historyByTax = new Map(),
  } = context;

  const tctStatus = String(invoice?.tct_status || 'ORIGINAL').toUpperCase();
  const blocked = tctStatus === 'CANCELLED' || tctStatus === 'REPLACED';
  const sellerTax = String(invoice?.seller_tax_code || '').trim();
  const sellerName = String(invoice?.seller_name || '').trim();
  const items = Array.isArray(invoice?.items) ? invoice.items : [];
  const itemsSummary = buildInvoiceItemsSummary(items);
  const fullText = `${sellerName} ${itemsSummary}`.trim();
  const envTax = Number(invoice?.env_tax_amount || 0);
  const totalAmt = Number(invoice?.total_amount || 0);
  const subtotalAmt = Number(invoice?.total_before_tax || 0);
  const isAdjusted = tctStatus === 'ADJUSTED';

  const matchedPartner = (Array.isArray(partners) ? partners : []).find(
    (p) => sellerTax && String(p?.tax_code || '').trim() === sellerTax
  );
  const stationId = invoice?.station_id || defaultStationId || stations?.[0]?.id || '';

  const base = {
    invoice,
    id: invoice.id,
    direction: 'INBOUND',
    blocked,
    partner_id: matchedPartner?.id || '',
    partner_missing: !matchedPartner,
    station_id: stationId,
    posting_mode: 'SERVICE_EXPENSE',
    asset_kind: 'TOOL',
    useful_months: 12,
    debit_account: '6427',
    credit_account: '331',
    vat_group: Number(invoice?.vat_group || 1),
    is_cit_deductible: invoice?.is_cit_deductible !== false,
    tax_exclusion_reason: invoice?.tax_exclusion_reason || '',
    tank_allocations: [],
    description: buildDescriptiveVoucherNarration(invoice, 'INBOUND'),
    confidence: 'MEDIUM',
    selected: !blocked,
    needsAi: false,
    sourceRule: 'RULE',
    reason: '',
  };

  if (blocked) {
    return {
      ...base,
      confidence: 'BLOCKED',
      selected: false,
      reason: `Bị chặn: hóa đơn ở trạng thái TCT [${tctStatus}].`,
    };
  }

  // 0. Cước vận chuyển xăng dầu từ kho đầu mối về trạm -> TK 1562 (Chi phí thu mua hàng hóa, tự phân bổ 632 cuối kỳ)
  const isFuelFreight = envTax === 0 && FUEL_FREIGHT_RE.test(fullText);
  if (isFuelFreight) {
    return {
      ...base,
      posting_mode: 'SERVICE_EXPENSE',
      debit_account: '1562',
      credit_account: '331',
      vat_group: 1,
      confidence: isAdjusted ? 'REVIEW' : 'HIGH',
      selected: !isAdjusted,
      needsAi: false,
      sourceRule: 'FREIGHT_1562',
      reason: isAdjusted
        ? 'HĐ cước vận chuyển xăng dầu đã điều chỉnh — kiểm tra lại số tiền trước khi ghi sổ TK 1562.'
        : 'Cước vận chuyển xăng dầu nhập kho → TK 1562 (tự động phân bổ vào giá vốn TK 632 cuối tháng theo từng trạm).',
    };
  }

  // 1. Hóa đơn mua xăng dầu (có mặt hàng khớp fuelMatcher hoặc BVMT > 0)
  const hasFuelLine = items.some((it) => {
    const c = String(it?.code || '').trim();
    const n = String(it?.name || '').trim();
    return (c && matchFuelItem(c).is_fuel) || (n && matchFuelItem(n).is_fuel);
  });
  const looksLikeFuelHeaderOnly =
    items.length === 0 && totalAmt >= 30_000_000 && FUEL_SUPPLIER_HINT_RE.test(sellerName);

  if (envTax > 0 || hasFuelLine || looksLikeFuelHeaderOnly) {
    const tankAllocs = suggestTankAllocationsForInvoice(invoice, tankBaremTables, stationId);
    const resolvedStation = tankAllocs[0]?.station_id || stationId;
    const readyTank = tankAllocs.length > 0;
    return {
      ...base,
      station_id: resolvedStation,
      posting_mode: 'INVENTORY_STOCK',
      debit_account: '1561',
      credit_account: '331',
      vat_group: 1,
      tank_allocations: tankAllocs,
      confidence: isAdjusted ? 'REVIEW' : readyTank ? 'HIGH' : 'MEDIUM',
      selected: !isAdjusted,
      needsAi: false,
      sourceRule: 'FUEL_1561',
      reason: isAdjusted
        ? 'HĐ xăng dầu đã bị điều chỉnh — kiểm tra lại số lít & tổng tiền trước khi ghi sổ.'
        : readyTank
          ? `Xăng dầu nhập kho 1561 (${tankAllocs.map((a) => `${a.fuel_name}: ${a.actual_liters.toLocaleString('vi-VN')}L`).join(', ')})`
          : 'Xăng dầu nhập kho 1561 (chưa khớp bồn tự động — vẫn ghi sổ Nợ 1561 / Có 331 bình thường).',
    };
  }

  // 2. Chi phí lãi vay -> TK 635 (theo quy ước Hà Sơn Petro)
  if (LOAN_INTEREST_RE.test(fullText)) {
    return {
      ...base,
      posting_mode: 'SERVICE_EXPENSE',
      debit_account: '635',
      credit_account: '331',
      confidence: isAdjusted ? 'REVIEW' : 'HIGH',
      selected: !isAdjusted,
      needsAi: false,
      sourceRule: 'LOAN_635',
      reason: 'Chi phí lãi vay → TK 635 (chuẩn Hà Sơn Petro).',
    };
  }

  // 3. Phí ngân hàng -> TK 6428 (theo quy ước Hà Sơn Petro)
  if (BANK_SELLER_RE.test(sellerName)) {
    return {
      ...base,
      posting_mode: 'SERVICE_EXPENSE',
      debit_account: '6428',
      credit_account: '331',
      confidence: isAdjusted ? 'REVIEW' : 'HIGH',
      selected: !isAdjusted,
      needsAi: false,
      sourceRule: 'BANK_6428',
      reason: 'Phí dịch vụ ngân hàng → TK 6428 (chuẩn Hà Sơn Petro).',
    };
  }

  // 4. Nhà hàng / ăn uống / tiếp khách -> TK 6428 + gắn cờ REVIEW TNDN B4
  if (RESTAURANT_HOSPITALITY_RE.test(fullText)) {
    return {
      ...base,
      posting_mode: 'SERVICE_EXPENSE',
      debit_account: '6428',
      credit_account: '331',
      confidence: 'REVIEW',
      selected: false,
      needsAi: false,
      sourceRule: 'HOSPITALITY_REVIEW',
      reason: 'Nhà hàng / tiếp khách → TK 6428 (kiểm tra điều kiện chi phí được trừ TNDN B4).',
    };
  }

  // 4b. Chi phí thuê cây xăng / thuê mặt bằng (tách rõ thuê nhiều tháng -> TK 242 vs thuê 1 tháng -> TK 6417, KHÔNG đẩy nhầm vào 211 TSCĐ)
  if (RENT_PREMISES_RE.test(fullText)) {
    const rentMonths = detectRentMonthsCount(fullText);
    const isMultiMonthRent = rentMonths >= 2 || subtotalAmt >= 70_000_000;
    if (isMultiMonthRent) {
      const monthsSuggested = rentMonths >= 2 ? rentMonths : 3;
      return {
        ...base,
        posting_mode: 'ASSET_OR_TOOL',
        asset_kind: 'TOOL',
        useful_months: monthsSuggested,
        debit_account: '242',
        credit_account: '331',
        confidence: 'REVIEW',
        selected: false,
        needsAi: false,
        sourceRule: 'PREPAID_RENT_242',
        reason: `Thuê cây xăng / mặt bằng trả trước nhiều kỳ (${monthsSuggested} tháng) → TK 242 phân bổ đều theo tháng.`,
      };
    }
    return {
      ...base,
      posting_mode: 'SERVICE_EXPENSE',
      debit_account: '6417',
      credit_account: '331',
      confidence: 'REVIEW',
      selected: false,
      needsAi: false,
      sourceRule: 'STATION_RENT_6417',
      reason: 'Chi phí thuê mặt bằng / cửa hàng 1 tháng → TK 6417 (kiểm tra đúng trạm CH22 hoặc CH18).',
    };
  }

  // 5a. Phần mềm / Bản quyền >= 30 triệu -> TSCĐ vô hình 213 (REVIEW, bỏ tick sẵn để Kế toán duyệt số tháng)
  if (subtotalAmt >= 30_000_000 && SOFTWARE_LICENSE_RE.test(fullText)) {
    return {
      ...base,
      posting_mode: 'ASSET_OR_TOOL',
      asset_kind: 'ASSET',
      useful_months: 36,
      debit_account: '213',
      credit_account: '331',
      confidence: 'REVIEW',
      selected: false,
      needsAi: false,
      sourceRule: 'INTANGIBLE_213',
      reason: 'Phần mềm / bản quyền ≥ 30 triệu → Gợi ý TSCĐ vô hình TK 213 (kiểm tra số tháng khấu hao).',
    };
  }

  // 5b. Phần mềm / Chữ ký số / Bảo hiểm / Thuê mặt bằng trả trước nhiều kỳ từ 3 – < 30 triệu -> TK 242 (REVIEW)
  if (subtotalAmt >= 3_000_000 && subtotalAmt < 30_000_000 && PREPAID_MULTI_PERIOD_RE.test(fullText)) {
    return {
      ...base,
      posting_mode: 'ASSET_OR_TOOL',
      asset_kind: 'TOOL',
      useful_months: 12,
      debit_account: '242',
      credit_account: '331',
      confidence: 'REVIEW',
      selected: false,
      needsAi: false,
      sourceRule: 'PREPAID_242',
      reason: 'Chi phí trả trước (phần mềm / bảo hiểm / chữ ký số / thuê trạm 3–30 triệu) → Gợi ý phân bổ TK 242 (12 tháng).',
    };
  }

  // 5c. Phần mềm, HĐĐT, điện nước, viễn thông giá trị nhỏ (< 3 triệu hoặc dịch vụ định kỳ hàng tháng) -> TK 6427
  if (UTILITY_SOFTWARE_RE.test(fullText)) {
    return {
      ...base,
      posting_mode: 'SERVICE_EXPENSE',
      debit_account: '6427',
      credit_account: '331',
      confidence: isAdjusted ? 'REVIEW' : 'HIGH',
      selected: !isAdjusted,
      needsAi: false,
      sourceRule: 'UTILITY_6427',
      reason: isAdjusted
        ? 'HĐ dịch vụ/phần mềm đã bị điều chỉnh — kiểm tra trước khi ghi sổ.'
        : 'Dịch vụ phần mềm / viễn thông / điện nước → TK 6427.',
    };
  }

  // 6. Học từ lịch sử MST NCC đã hạch toán trước đó
  const hist = sellerTax ? historyByTax.get(sellerTax) : null;
  if (hist?.debit_account) {
    return {
      ...base,
      posting_mode: hist.posting_mode || 'SERVICE_EXPENSE',
      debit_account: hist.debit_account,
      credit_account: '331',
      confidence: isAdjusted ? 'REVIEW' : 'HIGH',
      selected: !isAdjusted,
      needsAi: false,
      sourceRule: 'MST_HISTORY',
      reason: `Khớp lịch sử NCC cùng MST → TK ${hist.debit_account}.`,
    };
  }

  // 7. Tài sản cố định >= 30 triệu (không phải xăng dầu) -> chỉ gợi ý 211 khi ĐƠN GIÁ 1 đơn vị >= 30 triệu (chuẩn TT45/TT99); mua nhiều cái nhỏ (VD bình chữa cháy) -> 242 CCDC
  if (subtotalAmt >= 30_000_000) {
    const parsedPrices = items
      .map((it) => {
        const up = Number(it?.unit_price || 0);
        const qty = Number(it?.quantity || 0);
        const lineAmt = Number(it?.pre_tax_amount ?? it?.amount ?? 0);
        if (up > 0) return up;
        if (qty > 0 && lineAmt > 0) return lineAmt / qty;
        return 0;
      })
      .filter((v) => v > 0);
    const maxSingleUnitPrice = parsedPrices.length > 0 ? Math.max(...parsedPrices) : subtotalAmt;

    if (maxSingleUnitPrice < 30_000_000) {
      return {
        ...base,
        posting_mode: 'ASSET_OR_TOOL',
        asset_kind: 'TOOL',
        useful_months: 12,
        debit_account: '242',
        credit_account: '331',
        confidence: 'REVIEW',
        selected: false,
        needsAi: false,
        sourceRule: 'MULTI_UNIT_TOOL_242',
        reason: 'Tổng HĐ ≥ 30 triệu nhưng từng đơn vị < 30 triệu → CCDC phân bổ TK 242 (chuẩn TT 45 & TT 99).',
      };
    }

    return {
      ...base,
      posting_mode: 'ASSET_OR_TOOL',
      asset_kind: 'ASSET',
      useful_months: 60,
      debit_account: '211',
      credit_account: '331',
      confidence: 'REVIEW',
      selected: false,
      needsAi: true,
      sourceRule: 'ASSET_211',
      reason: 'Đơn giá tài sản ≥ 30 triệu (không phải xăng dầu) — kiểm tra ghi nhận TSCĐ 211 hoặc dịch vụ.',
    };
  }

  // 8. CCDC / thiết bị 3–30 triệu -> 242 REVIEW
  if (subtotalAmt >= 3_000_000 && TOOL_EQUIPMENT_RE.test(fullText)) {
    return {
      ...base,
      posting_mode: 'ASSET_OR_TOOL',
      asset_kind: 'TOOL',
      useful_months: 12,
      debit_account: '242',
      credit_account: '331',
      confidence: 'REVIEW',
      selected: false,
      needsAi: true,
      sourceRule: 'TOOL_242',
      reason: 'Thiết bị/CCDC 3–30 triệu — kiểm tra phân bổ TK 242.',
    };
  }

  // 9. Mặc định giao cho Gemini AI tinh chỉnh (fallback 6427)
  return {
    ...base,
    posting_mode: 'SERVICE_EXPENSE',
    debit_account: '6427',
    credit_account: '331',
    confidence: isAdjusted ? 'REVIEW' : 'MEDIUM',
    selected: !isAdjusted,
    needsAi: true,
    sourceRule: 'FALLBACK_AI',
    reason: items.length === 0 ? 'Chi phí mua ngoài → TK 6427 (chưa có XML chi tiết, kiểm tra lại TK nếu cần).' : 'Chi phí dịch vụ mua ngoài → TK 6427 (chờ Gemini tinh chỉnh).',
  };
}

/**
 * Kiểm tra 1 khách hàng trong danh sách `b2b_customers` có thật sự là Khách Ký Hợp Đồng Công Nợ hay không.
 * - Chỉ tính là Khách HĐ Công Nợ (`CONTRACT_B2B`) khi đang hoạt động, không phải `KHACH_LE`,
 *   VÀ có ít nhất 1 trong 2 điều kiện: Số hợp đồng (`contract_no` khác rỗng) HOẶC Hạn mức công nợ (`credit_limit > 0`).
 */
export function isContractB2BCustomer(cust) {
  if (!cust) return false;
  if (cust.is_active === false) return false;
  const code = String(cust.customer_code || cust.code || '').trim().toUpperCase();
  if (code === RETAIL_PARTNER_CODE || code === 'KH-LE' || code === 'KH_LE') return false;
  const hasContract = String(cust.contract_no || '').trim().length > 0;
  const hasLimit = Number(cust.credit_limit || 0) > 0;
  return hasContract || hasLimit;
}

/**
 * Tìm khách hàng Hợp đồng Công nợ B2B khớp theo MST (hoặc mã KH).
 */
export function findContractB2BCustomer({ buyerTax = '', b2bCustomers = [] } = {}) {
  const cleanTax = String(buyerTax || '').trim();
  if (!cleanTax) return null;
  const list = Array.isArray(b2bCustomers) ? b2bCustomers : [];
  return (
    list.find((c) => {
      if (!isContractB2BCustomer(c)) return false;
      const cTax = String(c.tax_code || '').trim();
      const cCode = String(c.customer_code || c.code || '').trim();
      return (cTax && cTax === cleanTax) || (cCode && cCode === cleanTax);
    }) || null
  );
}

/**
 * Tính số tiền mặt khách lẻ & vãng lai còn lại cần chốt `Nợ 1111-CHxx / Có 131 (KHACH_LE)`
 * để kéo số dư TK 131 (KHACH_LE) về 0 ₫ sau khi đã đối chiếu sao kê QR / POS (Nợ 1121 / Có 131).
 */
export function computeRetail131CashSettlement({
  journalEntries = [],
  partners = [],
  fromDate = '',
  toDate = '',
  stationCode = 'ALL',
} = {}) {
  const retailPartnerIds = new Set(['KHACH_LE', 'KH-LE', 'KH_LE']);
  (Array.isArray(partners) ? partners : []).forEach((p) => {
    const code = String(p?.partner_code || p?.code || '').trim().toUpperCase();
    if (code === RETAIL_PARTNER_CODE || code === 'KH-LE' || code === 'KH_LE') {
      if (p.id) retailPartnerIds.add(String(p.id).trim().toUpperCase());
    }
  });

  const isRetailEntryPartner = (je, side) => {
    const candidates =
      side === 'credit'
        ? [je.partner_credit_id, je.partner_id, je.partner_code, je.to_partner]
        : [je.partner_id, je.partner_code, je.from_partner];
    return candidates.some((c) => c && retailPartnerIds.has(String(c).trim().toUpperCase()));
  };

  const normStation = String(stationCode || 'ALL').trim().toUpperCase();

  let debit131 = 0;
  let credit131Bank = 0;
  let credit131CashSettled = 0;
  let credit131Other = 0;
  let cumulativeDebit = 0;
  let cumulativeCredit = 0;
  let debitEntriesCount = 0;
  let bankCreditEntriesCount = 0;
  let cashCreditEntriesCount = 0;

  (Array.isArray(journalEntries) ? journalEntries : []).forEach((je) => {
    if (!je || je.is_cancelled) return;
    const status = String(je.doc_status || je.status || '').trim().toUpperCase();
    if (status && status !== 'POSTED') return;

    const eDate = String(je.entry_date || je.date || '').slice(0, 10);
    if (toDate && eDate && eDate > toDate) return;

    const dAcc = String(je.debit_account || '').trim();
    const cAcc = String(je.credit_account || '').trim();
    const amt = Math.max(0, Math.round(Number(je.amount || 0)));
    if (!amt) return;

    const jeStation = String(je.station_code || '').trim().toUpperCase();
    const matchStation =
      normStation === 'ALL' || !jeStation || jeStation === normStation;

    const isDr131Retail = (dAcc === '131' || dAcc.startsWith('131')) && isRetailEntryPartner(je, 'debit');
    const isCr131Retail = (cAcc === '131' || cAcc.startsWith('131')) && isRetailEntryPartner(je, 'credit');

    if (isDr131Retail) {
      if (matchStation) cumulativeDebit += amt;
      if ((!fromDate || eDate >= fromDate) && matchStation) {
        debit131 += amt;
        debitEntriesCount += 1;
      }
    }

    if (isCr131Retail) {
      // Sao kê ngân hàng thu QR/POS thường không gắn station_code -> vẫn trừ vào bể chung khi lọc ALL hoặc matchStation
      if (matchStation) cumulativeCredit += amt;
      if ((!fromDate || eDate >= fromDate) && matchStation) {
        if (dAcc.startsWith('1121') || dAcc === '112') {
          credit131Bank += amt;
          bankCreditEntriesCount += 1;
        } else if (dAcc.startsWith('1111') || dAcc === '111') {
          credit131CashSettled += amt;
          cashCreditEntriesCount += 1;
        } else {
          credit131Other += amt;
        }
      }
    }
  });

  const periodNetRemaining = debit131 - credit131Bank - credit131CashSettled - credit131Other;
  const remainingCashToSettle = Math.max(0, Math.round(periodNetRemaining));
  const cumulativeNetBalance = Math.round(cumulativeDebit - cumulativeCredit);

  return {
    debit131,
    credit131Bank,
    credit131CashSettled,
    credit131Other,
    periodNetRemaining: Math.round(periodNetRemaining),
    remainingCashToSettle,
    cumulativeNetBalance,
    debitEntriesCount,
    bankCreditEntriesCount,
    cashCreditEntriesCount,
  };
}

/**
 * Phân loại tự động 1 hóa đơn BÁN RA theo 3 nhóm khách chuẩn thực tế:
 *  1) CONTRACT_B2B: Khách có Hợp đồng công nợ thực tế (`contract_no` hoặc `credit_limit > 0`) → Treo Nợ 131 riêng từng công ty.
 *  2) WALKIN_INVOICE: Khách vãng lai CÓ MST lấy hóa đơn nhưng KHÔNG có hợp đồng công nợ → Vẫn giữ Tên & MST trên bảng kê thuế GTGT,
 *     nhưng Sổ Cái 131 tự gom vào bể chung `KHACH_LE` (kế toán có thể gạt 1 chạm sang 131 riêng nếu ngoại lệ).
 *  3) RETAIL_NO_INVOICE: Khách lẻ không lấy hóa đơn / Bảng tổng hợp bán lẻ → Treo Nợ 131 (`KHACH_LE`).
 */
export function classifyOutboundInvoiceLocal(invoice, context = {}) {
  const {
    stations = [],
    partners = [],
    b2bCustomers = [],
    stationInvoiceSerials = [],
    defaultStationId = '',
    hasM16InPeriod = false,
  } = context;

  const tctStatus = String(invoice?.tct_status || 'ORIGINAL').toUpperCase();
  const blocked = tctStatus === 'CANCELLED' || tctStatus === 'REPLACED';
  const buyerTax = String(invoice?.buyer_tax_code || '').trim();
  const buyerName = String(invoice?.buyer_name || '').trim();
  const isRetailSummary =
    invoice?.items?.[0]?.code === 'RETAIL_DAILY_SUMMARY' ||
    invoice?.raw_payload?.ingest_channel === 'TCT_EXCEL_RETAIL_DAILY' ||
    !buyerTax;

  const retailPartner = (Array.isArray(partners) ? partners : []).find(
    (p) => String(p?.partner_code || '').trim().toUpperCase() === RETAIL_PARTNER_CODE
  );

  const matchedPartner = (Array.isArray(partners) ? partners : []).find((p) => {
    if (buyerTax && String(p?.tax_code || '').trim() === buyerTax) return true;
    return false;
  });

  const matchedContractB2B = !isRetailSummary
    ? findContractB2BCustomer({ buyerTax, b2bCustomers })
    : null;

  const customerTier = isRetailSummary
    ? 'RETAIL_NO_INVOICE'
    : matchedContractB2B
      ? 'CONTRACT_B2B'
      : 'WALKIN_INVOICE';

  const poolToRetail = customerTier !== 'CONTRACT_B2B';

  // Ưu tiên cao nhất: Tự nhận diện Trạm theo Ký hiệu hóa đơn (CH22: 2 mẫu, CH18: 3 mẫu)
  const serialMatch = resolveStationByInvoiceSerial(
    invoice?.invoice_series || invoice?.invoice_serial,
    stationInvoiceSerials,
    stations
  );
  const hasConfiguredSerials =
    Array.isArray(stationInvoiceSerials) && stationInvoiceSerials.some((s) => s && s.is_active !== false);
  const serialUnmapped = Boolean(hasConfiguredSerials && !serialMatch.matched && (invoice?.invoice_series || invoice?.invoice_serial));
  const stationId =
    serialMatch.matched
      ? serialMatch.stationId
      : invoice?.station_id || defaultStationId || stations?.[0]?.id || '';
  const stationDetectedBySerial = Boolean(serialMatch.matched);

  if (blocked) {
    return {
      invoice,
      id: invoice.id,
      direction: 'OUTBOUND',
      blocked: true,
      customer_tier: customerTier,
      pool_to_retail: poolToRetail,
      is_retail_summary: isRetailSummary,
      partner_id: poolToRetail ? retailPartner?.id || '' : matchedPartner?.id || '',
      individual_partner_id: matchedPartner?.id || '',
      retail_partner_id: retailPartner?.id || '',
      partner_missing: false,
      station_id: stationId,
      debit_account: '131',
      credit_account: '5111',
      description: `Hạch toán HĐ bán ra ${invoice.invoice_series}/${invoice.invoice_no}`,
      confidence: 'BLOCKED',
      selected: false,
      needsAi: false,
      sourceRule: 'BLOCKED',
      reason: `Bị chặn: hóa đơn ở trạng thái TCT [${tctStatus}].`,
    };
  }

  if (customerTier === 'RETAIL_NO_INVOICE') {
    const overlapWarning = Boolean(hasM16InPeriod);
    return {
      invoice,
      id: invoice.id,
      direction: 'OUTBOUND',
      blocked: false,
      customer_tier: 'RETAIL_NO_INVOICE',
      pool_to_retail: true,
      is_retail_summary: true,
      partner_id: retailPartner?.id || '',
      individual_partner_id: '',
      retail_partner_id: retailPartner?.id || '',
      partner_missing: false,
      station_id: stationId,
      station_detected_by_serial: stationDetectedBySerial,
      serial_unmapped: serialUnmapped,
      debit_account: '131',
      credit_account: '5111',
      description:
        invoice?.buyer_name && String(invoice.buyer_name).startsWith('Tổng hợp')
          ? `${invoice.buyer_name} ngày ${invoice.invoice_date}`
          : invoice?.items?.[0]?.name ||
            `Doanh thu bán lẻ ngày ${invoice.invoice_date} (${invoice.invoice_series}/${invoice.invoice_no})`,
      confidence: overlapWarning || serialUnmapped ? 'REVIEW' : 'HIGH',
      selected: !overlapWarning && !serialUnmapped,
      needsAi: false,
      sourceRule: overlapWarning ? 'RETAIL_M16_OVERLAP' : serialUnmapped ? 'SERIAL_UNMAPPED' : 'RETAIL_NO_M16',
      reason: overlapWarning
        ? 'CẢNH BÁO: Kỳ này đã có Chốt ca M16 — bỏ chọn để tránh trùng doanh thu (dùng Ghép M16).'
        : serialUnmapped
          ? `CẢNH BÁO: Ký hiệu ${invoice.invoice_series} chưa khai báo trong Cài đặt → Chi nhánh & Trạm. Hãy chọn trạm thủ công hoặc khai báo ký hiệu.`
          : stationDetectedBySerial
            ? `Tự gắn Trạm ${serialMatch.stationCode} theo ký hiệu ${invoice.invoice_series} → Treo Nợ 131 (KHACH_LE) / Có 5111 + 33311.`
            : 'Khách lẻ không lấy HĐ → Treo Nợ 131 (KHACH_LE) / Có 5111 + 33311 để đối chiếu Tiền mặt & QR/POS.',
    };
  }

  if (customerTier === 'WALKIN_INVOICE') {
    return {
      invoice,
      id: invoice.id,
      direction: 'OUTBOUND',
      blocked: false,
      customer_tier: 'WALKIN_INVOICE',
      pool_to_retail: true,
      is_retail_summary: false,
      partner_id: retailPartner?.id || '',
      individual_partner_id: matchedPartner?.id || '',
      retail_partner_id: retailPartner?.id || '',
      partner_missing: false,
      station_id: stationId,
      station_detected_by_serial: stationDetectedBySerial,
      serial_unmapped: serialUnmapped,
      debit_account: '131',
      credit_account: '5111',
      description: buildDescriptiveVoucherNarration(invoice, 'OUTBOUND', {
        prefix: 'Bán vãng lai',
      }),
      confidence: tctStatus === 'ADJUSTED' || serialUnmapped ? 'REVIEW' : 'HIGH',
      selected: tctStatus !== 'ADJUSTED' && !serialUnmapped,
      needsAi: false,
      sourceRule: serialUnmapped ? 'SERIAL_UNMAPPED' : 'WALKIN_POOL_KHACH_LE',
      reason: serialUnmapped
        ? `CẢNH BÁO: Ký hiệu ${invoice.invoice_series} chưa khai báo trong Cài đặt → Chi nhánh & Trạm.`
        : `Vãng lai lấy HĐ (chưa có HĐ công nợ B2B): giữ nguyên MST trên bảng kê VAT, gom sổ 131 vào KHACH_LE để chốt Tiền mặt/QR (bấm gạt nếu muốn treo 131 riêng).`,
    };
  }

  return {
    invoice,
    id: invoice.id,
    direction: 'OUTBOUND',
    blocked: false,
    customer_tier: 'CONTRACT_B2B',
    pool_to_retail: false,
    is_retail_summary: false,
    partner_id: matchedPartner?.id || '',
    individual_partner_id: matchedPartner?.id || '',
    retail_partner_id: retailPartner?.id || '',
    partner_missing: !matchedPartner,
    station_id: stationId,
    station_detected_by_serial: stationDetectedBySerial,
    serial_unmapped: serialUnmapped,
    debit_account: '131',
    credit_account: '5111',
    description: buildDescriptiveVoucherNarration(invoice, 'OUTBOUND', {
      prefix: 'Bán B2B',
    }),
    confidence: tctStatus === 'ADJUSTED' || serialUnmapped ? 'REVIEW' : 'HIGH',
    selected: tctStatus !== 'ADJUSTED' && !serialUnmapped,
    needsAi: false,
    sourceRule: serialUnmapped ? 'SERIAL_UNMAPPED' : 'SALES_B2B_131',
    reason: serialUnmapped
      ? `CẢNH BÁO: Ký hiệu ${invoice.invoice_series} chưa khai báo trong Cài đặt → Chi nhánh & Trạm.`
      : stationDetectedBySerial
        ? `Khách Hợp đồng B2B (${matchedContractB2B?.contract_no || 'có hạn mức'}) • Trạm ${serialMatch.stationCode} → Treo Nợ 131 riêng công ty.`
        : `Khách Hợp đồng B2B (${matchedContractB2B?.contract_no || 'có hạn mức'}) → Treo Nợ 131 riêng công ty.`,
  };
}

/**
 * Hợp nhất kết quả gợi ý từ Gemini AI vào danh sách kế hoạch (chỉ ghi đè các dòng needsAi=true,
 * giữ nguyên 100% luật cứng cho xăng dầu 1561, phí NH 6428 và lãi vay 635).
 */
export function mergeAiClassifications(localPlans = [], aiSuggestions = []) {
  const byId = new Map();
  for (const s of Array.isArray(aiSuggestions) ? aiSuggestions : []) {
    if (s?.id) byId.set(String(s.id), s);
  }
  return localPlans.map((plan) => {
    if (!plan.needsAi || plan.blocked) return plan;
    const ai = byId.get(String(plan.id));
    if (!ai) return plan;
    const isAdjusted = String(plan.invoice?.tct_status || '').toUpperCase() === 'ADJUSTED';
    const nextConf = isAdjusted ? 'REVIEW' : ai.confidence || plan.confidence;
    return {
      ...plan,
      posting_mode: ai.posting_mode || plan.posting_mode,
      asset_kind: ai.asset_kind || plan.asset_kind,
      debit_account: ai.debit_account || plan.debit_account,
      credit_account: ai.credit_account || plan.credit_account,
      vat_group: ai.vat_group || plan.vat_group,
      is_cit_deductible: ai.is_cit_deductible !== false,
      confidence: nextConf,
      selected: !isAdjusted && (nextConf === 'HIGH' || nextConf === 'MEDIUM'),
      sourceRule: 'GEMINI_AI',
      reason: `[Gemini] ${ai.reason || 'Đã phân loại tự động'}`,
    };
  });
}

export default {
  buildInvoiceItemsSummary,
  suggestTankAllocationsForInvoice,
  buildSupplierAccountHistory,
  isContractB2BCustomer,
  findContractB2BCustomer,
  computeRetail131CashSettlement,
  classifyInboundInvoiceLocal,
  classifyOutboundInvoiceLocal,
  mergeAiClassifications,
};
