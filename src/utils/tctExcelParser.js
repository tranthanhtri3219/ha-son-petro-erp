/**
 * tctExcelParser.js — Bộ đọc & Chuẩn hóa Bảng kê Hóa đơn Excel xuất từ:
 *   1. Cổng Hóa đơn Điện tử Tổng cục Thuế (https://hoadondientu.gdt.gov.vn — nút "Xuất Excel")
 *   2. Phần mềm phát hành HĐĐT (M-Invoice, MISA, VNPT, Viettel...)
 *
 * Pure business utility — không gọi network, không phụ thuộc React hay localStorage.
 * Dùng để đối chiếu 100% chống sót hóa đơn so với nguồn Gmail (XML/PDF gốc).
 */

import * as XLSX from 'xlsx';
import {
  matchFuelItem,
  STANDARD_FUELS,
  GENERIC_ITEM_NAME_RE as GENERIC_EXCEL_ITEM_NAME_RE,
  resolveInvoiceItemDisplayName,
} from './fuelMatcher.js';
import { inferVatRateLabelFromAmounts } from './tt99ComplianceEngine.js';

function stripDiacritics(str = '') {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Chuẩn hóa ngày từ Excel (serial number, dd/mm/yyyy, dd/mm/yyyy hh:mm:ss, yyyy-mm-dd) -> YYYY-MM-DD
 */
export function normalizeExcelInvoiceDate(rawVal) {
  if (rawVal == null || rawVal === '') return '';

  if (rawVal instanceof Date && !Number.isNaN(rawVal.getTime())) {
    const y = rawVal.getFullYear();
    const m = String(rawVal.getMonth() + 1).padStart(2, '0');
    const d = String(rawVal.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 20000 && rawVal < 80000) {
    // Excel date serial (epoch 1899-12-30)
    const utcMs = Math.round((rawVal - 25569) * 86400 * 1000);
    const dt = new Date(utcMs);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toISOString().slice(0, 10);
    }
  }

  const s = String(rawVal).trim();
  if (!s) return '';

  // YYYY-MM-DD...
  const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY (có thể kèm giờ phía sau)
  const vnMatch = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (vnMatch) {
    return `${vnMatch[3]}-${vnMatch[2].padStart(2, '0')}-${vnMatch[1].padStart(2, '0')}`;
  }

  return '';
}

/**
 * Chuẩn hóa số tiền VND từ cell Excel (hỗ trợ cả định dạng 1.234.567,89 và 1,234,567.89)
 */
export function normalizeExcelAmount(rawVal) {
  if (typeof rawVal === 'number') {
    return Number.isFinite(rawVal) ? Math.round(rawVal * 100) / 100 : 0;
  }
  const s = String(rawVal ?? '').trim();
  if (!s) return 0;

  let cleaned = s.replace(/[^\d.,-]/g, '');
  if (!cleaned) return 0;

  const dotCount = (cleaned.match(/\./g) || []).length;
  const commaCount = (cleaned.match(/,/g) || []).length;

  if (dotCount > 0 && commaCount > 0) {
    // Dấu nào nằm sau cùng là dấu thập phân
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (dotCount > 1) {
    cleaned = cleaned.replace(/\./g, '');
  } else if (commaCount > 1) {
    cleaned = cleaned.replace(/,/g, '');
  } else if (commaCount === 1) {
    const [, decPart] = cleaned.split(',');
    cleaned = decPart && decPart.length === 3 ? cleaned.replace(',', '') : cleaned.replace(',', '.');
  } else if (dotCount === 1) {
    const [, decPart] = cleaned.split('.');
    if (decPart && decPart.length === 3 && cleaned.replace('-', '').length >= 5) {
      cleaned = cleaned.replace('.', '');
    }
  }

  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.round(num * 100) / 100 : 0;
}

/**
 * Chuẩn hóa trạng thái hóa đơn TCT từ text hoặc mã số (1..6) trên file Excel xuất từ hoadondientu.gdt.gov.vn
 */
export function mapExcelTctStatus(rawStatus) {
  const rawStr = String(rawStatus ?? '').trim();
  if (!rawStr) return { tct_status: 'ORIGINAL', tct_status_raw: '1' };

  const norm = stripDiacritics(rawStr);
  if (
    norm === '6' ||
    norm === 'huy' ||
    norm.includes('da bi huy') ||
    norm.includes('da huy') ||
    norm.includes('bi huy') ||
    norm.includes('huy bo') ||
    norm.includes('xoa bo')
  ) {
    return { tct_status: 'CANCELLED', tct_status_raw: '6' };
  }
  if (norm === '4' || norm.includes('da bi thay the') || norm.includes('bi thay the')) {
    return { tct_status: 'REPLACED', tct_status_raw: '4' };
  }
  if (norm === '5' || norm.includes('da bi dieu chinh') || norm.includes('bi dieu chinh')) {
    return { tct_status: 'ADJUSTED', tct_status_raw: '5' };
  }
  if (norm === '2' || norm.includes('thay the')) {
    return { tct_status: 'REPLACEMENT', tct_status_raw: '2' };
  }
  if (norm === '3' || norm.includes('dieu chinh')) {
    return { tct_status: 'ADJUSTMENT', tct_status_raw: '3' };
  }
  return { tct_status: 'ORIGINAL', tct_status_raw: '1' };
}

function normalizeTaxCode(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, '')
    .replace(/^'/, '');
}

function normalizeInvoiceNo(raw) {
  const s = String(raw ?? '').trim().replace(/^'/, '');
  if (!s) return '';
  // Giữ nguyên chuỗi số (nếu Excel tự cắt số 0 đầu hoặc để số nguyên vẫn giữ sạch)
  return s.replace(/\.0+$/, '');
}

function normalizeSeries(formRaw, seriesRaw) {
  const form = String(formRaw ?? '').trim().replace(/^'/, '').toUpperCase();
  const series = String(seriesRaw ?? '').trim().replace(/^'/, '').toUpperCase();
  if (!series) return '';
  // Trên bảng kê TCT chuẩn NĐ123: Ký hiệu mẫu số (1) + Ký hiệu hóa đơn (C26THS) -> nếu series chưa có prefix mẫu số
  if (form && /^[1-6]$/.test(form) && /^[CK]\d{2}[A-Z0-9]{2,4}$/.test(series)) {
    return `${form}${series}`;
  }
  return series;
}

const COLUMN_MATCHERS = {
  invoice_form: ['ky hieu mau so', 'mau so hoa don', 'mau so', 'khmshdon'],
  invoice_series: ['ky hieu hoa don', 'ky hieu hd', 'ky hieu', 'khhdon', 'serial'],
  invoice_no: ['so hoa don', 'so hd', 'shdon', 'invoice no'],
  invoice_date: ['ngay lap', 'ngay hoa don', 'ngay hd', 'tdlap', 'ngay ky'],
  seller_tax_code: [
    'mst nguoi ban',
    'ma so thue nguoi ban',
    'mst ben ban',
    'mst ncc',
    'mst don vi ban',
    'nbmst',
  ],
  seller_name: [
    'ten nguoi ban',
    'ten don vi ban',
    'ten ben ban',
    'nha cung cap',
    'ten ncc',
    'nbten',
  ],
  buyer_tax_code: [
    'mst nguoi mua',
    'ma so thue nguoi mua',
    'mst ben mua',
    'mst khach hang',
    'mst kh',
    'nmmst',
  ],
  buyer_name: [
    'ten nguoi mua',
    'ten don vi mua',
    'ten khach hang',
    'khach hang',
    'ho ten nguoi mua',
    'nmten',
  ],
  total_before_tax: [
    'tong tien chua thue',
    'tien hang chua thue',
    'tien chua thue',
    'thanh tien chua thue',
    'doanh thu chua thue',
    'cong tien hang',
    'tong tien hang',
    'thanh tien',
    'tgtcthue',
  ],
  total_tax: ['tong tien thue', 'tien thue gtgt', 'tien thue', 'thue gtgt', 'tgtthue'],
  env_tax_amount: ['thue bvmt', 'phi bvmt', 'bao ve moi truong', 'tong tien phi'],
  total_amount: [
    'tong tien thanh toan',
    'tong cong thanh toan',
    'tong thanh toan',
    'tong cong',
    'tgtttbso',
  ],
  tct_status: ['trang thai hoa don', 'trang thai', 'tthai', 'tinh trang'],
  lookup_code: ['ma tra cuu', 'ma cqt', 'ma cua co quan thue', 'mccqt'],
  item_code: ['ma hang hoa', 'ma hang', 'ma vat tu', 'ma hh', 'ma vthh', 'item code', 'product code'],
  item_name: [
    'ten hang hoa, dich vu',
    'ten hang hoa dich vu',
    'ten hang hoa',
    'ten mat hang',
    'ten hhdv',
    'ten hh',
    'ten san pham',
    'ten dich vu',
    'mat hang',
    'noi dung hang hoa',
    'item name',
    'product name',
  ],
  unit: ['don vi tinh', 'dvt', 'unit'],
  quantity: ['so luong', 'san luong', 'quantity', 'qty'],
  unit_price: ['don gia', 'gia ban', 'unit price', 'price'],
  vat_rate: ['thue suat', 'ty le thue', 'vat rate'],
};

function matchHeaderColumn(cellText, direction = 'INBOUND') {
  const norm = stripDiacritics(cellText);
  if (!norm) return null;

  // Bỏ qua cột "Tính chất" / "Loại hàng hóa, dịch vụ" (chứa giá trị chung "Hàng hóa, dịch vụ", không phải tên mặt hàng)
  // VÀ bỏ qua cột "Trạng thái gửi CQT" / "Trạng thái ký" / "Trạng thái xử lý" (cột truyền nhận M-Invoice đứng trước cột "Trạng thái" thực sự)
  if (
    norm === 'tinh chat' ||
    norm.startsWith('tinh chat ') ||
    norm === 'loai hang hoa' ||
    norm.startsWith('loai hang hoa') ||
    norm === 'loai hhdv' ||
    norm.includes('trang thai gui') ||
    norm.includes('trang thai cqt') ||
    norm.includes('trang thai ky') ||
    norm.includes('trang thai phat hanh') ||
    norm.includes('trang thai xu ly') ||
    norm.includes('trang thai duyet') ||
    norm.includes('trang thai kiem tra') ||
    norm.includes('ket qua kiem tra')
  ) {
    return null;
  }

  for (const [field, keywords] of Object.entries(COLUMN_MATCHERS)) {
    if (keywords.some((kw) => norm === kw || norm.includes(kw))) {
      return field;
    }
  }

  // Fallback cho file M-Invoice / phần mềm chỉ đặt tên cột chung "Mã số thuế" / "MST" / "Tên đơn vị"
  if (norm === 'ma so thue' || norm === 'mst' || norm === 'taxcode' || norm === 'tax code') {
    return direction === 'OUTBOUND' ? 'buyer_tax_code' : 'seller_tax_code';
  }
  if (norm === 'ten don vi' || norm === 'don vi' || norm === 'doi tac') {
    return direction === 'OUTBOUND' ? 'buyer_name' : 'seller_name';
  }

  return null;
}

function detectHeaderRow(matrix = [], direction = 'INBOUND') {
  let bestRowIdx = -1;
  let bestScore = 0;
  let bestMap = {};

  const scanLimit = Math.min(matrix.length, 25);
  for (let r = 0; r < scanLimit; r += 1) {
    const row = Array.isArray(matrix[r]) ? matrix[r] : [];
    const colMap = {};
    let score = 0;

    row.forEach((cell, cIdx) => {
      const field = matchHeaderColumn(cell, direction);
      if (field && colMap[field] === undefined) {
        colMap[field] = cIdx;
        score += 1;
      }
    });

    // Yêu cầu tối thiểu phải có cột Số HĐ và (Ký hiệu HĐ hoặc Ngày lập hoặc Tổng tiền)
    const hasCore =
      colMap.invoice_no !== undefined &&
      (colMap.invoice_series !== undefined || colMap.invoice_date !== undefined) &&
      (colMap.total_amount !== undefined || colMap.total_before_tax !== undefined);

    if (hasCore && score > bestScore) {
      bestScore = score;
      bestRowIdx = r;
      bestMap = colMap;
    }
  }

  return { headerRowIdx: bestRowIdx, colMap: bestMap };
}

/**
 * Xây dựng khóa tự nhiên chuẩn khớp với UNIQUE (company_id, direction, seller_tax_code, invoice_series, invoice_no)
 * Chuẩn hóa bỏ tiền tố số mẫu (1..6) trước C/K + 2 số năm để chống trùng giữa Excel (1C26MPT) và GDT/XML (C26MPT).
 */
export function buildGdtNaturalKey({ seller_tax_code, invoice_series, invoice_no }) {
  const mst = normalizeTaxCode(seller_tax_code);
  const series = String(invoice_series || '')
    .trim()
    .replace(/\s+/g, '')
    .toUpperCase()
    .replace(/^[1-6](?=[CK]\d{2})/, '');
  const invNo = normalizeInvoiceNo(invoice_no).replace(/^0+(?=\d)/, '');
  return `${mst}|${series}|${invNo}`;
}

export function isB2bBuyerTaxCode(mst = '') {
  const clean = normalizeTaxCode(mst).replace(/[^0-9-]/g, '');
  return /^\d{10}(-\d{3})?$/.test(clean);
}

/**
 * Quét phát hiện cặp hóa đơn xuất trùng giữa:
 *  - Hóa đơn khách lấy hóa đơn (B2B / có tên đơn vị) do Cửa hàng trưởng xuất thủ công "không log"
 *  - Hóa đơn khách lẻ vãng lai do hệ thống trụ bơm EGAS tự động đẩy từ log gác cò lên M-Invoice
 * Pure utility: chỉ phân tích & trả về thống kê cảnh báo, không tự ý xóa hóa đơn thuế.
 */
export function detectAutoIssueDuplicatePairs(records = []) {
  const valid = (Array.isArray(records) ? records : []).filter(
    (r) =>
      r &&
      r.direction === 'OUTBOUND' &&
      r.tct_status !== 'CANCELLED' &&
      r.tct_status !== 'REPLACED' &&
      Array.isArray(r.items) &&
      r.items.length > 0
  );

  const flatRows = [];
  for (const r of valid) {
    const isB2b = isB2bBuyerTaxCode(r.buyer_tax_code);
    for (const it of r.items) {
      const qty = Number(it?.quantity || 0);
      if (qty <= 0) continue;
      const byCode = it?.code ? matchFuelItem(it.code) : null;
      const byName = it?.name && !GENERIC_EXCEL_ITEM_NAME_RE.test(it.name) ? matchFuelItem(it.name) : null;
      const fuel = byCode?.is_fuel ? byCode : byName?.is_fuel ? byName : null;
      if (!fuel?.is_fuel) continue;
      flatRows.push({
        invoice_series: r.invoice_series,
        invoice_no: r.invoice_no,
        invoice_date: r.invoice_date,
        tct_status: r.tct_status,
        buyer_tax_code: r.buyer_tax_code || '',
        buyer_name: r.buyer_name || '',
        isB2b,
        fuel_type: fuel.fuel_type,
        fuel_name: fuel.fuel_name || it.name,
        qty,
        total: Number(it?.pre_tax_amount || r.total_amount || 0),
      });
    }
  }

  const named = flatRows.filter((r) => r.isB2b).sort((a, b) => b.qty - a.qty);
  const retail = flatRows.filter((r) => !r.isB2b).map((r, i) => ({ ...r, _rid: i }));
  if (named.length === 0 || retail.length === 0) {
    return { pairCount: 0, totalDupLiters: 0, totalDupAmount: 0, byFuel: {}, replacementConflicts: 0, samples: [] };
  }

  const dayDiff = (d1, d2) => Math.round((new Date(d1) - new Date(d2)) / 86400000);
  const used = new Set();
  const pairs = [];
  const unm1 = [];

  for (const n of named) {
    const cands = retail.filter((c) => !used.has(c._rid) && c.invoice_date === n.invoice_date && c.fuel_type === n.fuel_type);
    const exact = cands.find(
      (c) => Math.abs(c.qty - n.qty) <= 0.02 || (n.total >= 200000 && Math.abs(c.total - n.total) <= 500)
    );
    if (exact) {
      used.add(exact._rid);
      pairs.push({ pass: 'SAME_DAY_1_1', named: n, retails: [exact], dupQty: exact.qty, dupAmt: exact.total });
    } else {
      unm1.push(n);
    }
  }

  for (const n of unm1) {
    const isFrac = Math.abs(n.qty - Math.round(n.qty)) > 0.005;
    const isLargeInt = !isFrac && n.qty >= 200;
    if ((n.qty >= 15 && isFrac) || isLargeInt) {
      const cands = retail.filter(
        (c) =>
          !used.has(c._rid) &&
          c.fuel_type === n.fuel_type &&
          Math.abs(dayDiff(c.invoice_date, n.invoice_date)) <= 1 &&
          Math.abs(c.qty - n.qty) <= 0.01 &&
          (isFrac || Math.abs(c.total - n.total) <= 1000)
      );
      if (cands.length > 0) {
        used.add(cands[0]._rid);
        pairs.push({
          pass: isFrac ? 'ADJ_DAY_FRAC' : 'ADJ_DAY_LARGE_INT',
          named: n,
          retails: [cands[0]],
          dupQty: cands[0].qty,
          dupAmt: cands[0].total,
        });
      }
    }
  }

  // Phát hiện hóa đơn Thay thế (REPLACEMENT) nhưng bản Gốc (ORIGINAL) cùng MST & sản lượng vẫn còn trong file
  let replacementConflicts = 0;
  for (const rep of named.filter((r) => r.tct_status === 'REPLACEMENT')) {
    const orig = named.find(
      (x) =>
        x !== rep &&
        x.tct_status === 'ORIGINAL' &&
        x.buyer_tax_code === rep.buyer_tax_code &&
        x.fuel_type === rep.fuel_type &&
        Math.abs(x.qty - rep.qty) <= 0.02 &&
        dayDiff(rep.invoice_date, x.invoice_date) >= 0 &&
        dayDiff(rep.invoice_date, x.invoice_date) <= 2
    );
    if (orig) replacementConflicts += 1;
  }

  const byFuel = {};
  let totalDupLiters = 0;
  let totalDupAmount = 0;
  for (const p of pairs) {
    const fk = p.named.fuel_type;
    if (!byFuel[fk]) byFuel[fk] = { fuel_name: p.named.fuel_name, count: 0, liters: 0, amount: 0 };
    byFuel[fk].count += 1;
    byFuel[fk].liters = Math.round((byFuel[fk].liters + p.dupQty) * 100) / 100;
    byFuel[fk].amount = Math.round(byFuel[fk].amount + p.dupAmt);
    totalDupLiters += p.dupQty;
    totalDupAmount += p.dupAmt;
  }

  return {
    pairCount: pairs.length,
    totalDupLiters: Math.round(totalDupLiters * 100) / 100,
    totalDupAmount: Math.round(totalDupAmount),
    byFuel,
    replacementConflicts,
    samples: pairs.slice(0, 10).map((p) => ({
      date: p.named.invoice_date,
      b2bRef: `${p.named.invoice_series}/${p.named.invoice_no}`,
      retailRef: p.retails.map((r) => `${r.invoice_series}/${r.invoice_no}`).join('+'),
      fuelName: p.named.fuel_name,
      liters: p.dupQty,
      amount: Math.round(p.dupAmt),
    })),
  };
}

/**
 * Gộp các hóa đơn bán lẻ vãng lai (không có MST người mua doanh nghiệp) theo (Ngày + Ký hiệu)
 * để nhập dữ liệu lịch sử 125.000 HĐ/năm mà không cần Ca M16 và không làm đầy Database.
 * - Hóa đơn B2B (có MST >= 10 số): giữ nguyên từng tờ chi tiết để theo dõi công nợ 131.
 * - Hóa đơn bán lẻ đã Hủy / Bị thay thế: loại khỏi tổng doanh thu ngày (không cộng trùng).
 */
export function groupOutboundRetailByDay(records = []) {
  const b2bRecords = [];
  const retailBuckets = new Map();
  let rawRetailCount = 0;
  let cancelledRetailSkipped = 0;

  for (const rec of records) {
    if (rec.direction !== 'OUTBOUND' || isB2bBuyerTaxCode(rec.buyer_tax_code)) {
      b2bRecords.push(rec);
      continue;
    }

    rawRetailCount += 1;
    if (rec.tct_status === 'CANCELLED' || rec.tct_status === 'REPLACED') {
      cancelledRetailSkipped += 1;
      continue;
    }

    const bucketKey = `${rec.seller_tax_code}|${rec.invoice_series}|${rec.invoice_date}`;
    let bucket = retailBuckets.get(bucketKey);
    if (!bucket) {
      bucket = {
        seller_tax_code: rec.seller_tax_code,
        seller_name: rec.seller_name,
        invoice_form: rec.invoice_form,
        invoice_series: rec.invoice_series,
        invoice_date: rec.invoice_date,
        is_pos_sco: rec.is_pos_sco,
        count: 0,
        minNo: null,
        maxNo: null,
        minNoNum: Infinity,
        maxNoNum: -Infinity,
        total_before_tax: 0,
        env_tax_amount: 0,
        total_tax: 0,
        total_amount: 0,
        itemsMap: new Map(),
        source_file: rec.raw_payload?.source_file || '',
        sheet_name: rec.raw_payload?.sheet_name || '',
      };
      retailBuckets.set(bucketKey, bucket);
    }

    bucket.count += 1;
    const invNoStr = String(rec.invoice_no || '').trim();
    const invNoNum = Number(invNoStr.replace(/\D/g, ''));
    if (Number.isFinite(invNoNum) && invNoNum > 0) {
      if (invNoNum < bucket.minNoNum) {
        bucket.minNoNum = invNoNum;
        bucket.minNo = invNoStr;
      }
      if (invNoNum > bucket.maxNoNum) {
        bucket.maxNoNum = invNoNum;
        bucket.maxNo = invNoStr;
      }
    } else {
      if (!bucket.minNo) bucket.minNo = invNoStr;
      bucket.maxNo = invNoStr;
    }

    bucket.total_before_tax += Number(rec.total_before_tax || 0);
    bucket.env_tax_amount += Number(rec.env_tax_amount || 0);
    bucket.total_tax += Number(rec.total_tax || 0);
    bucket.total_amount += Number(rec.total_amount || 0);

    // Gộp sản lượng & doanh thu theo từng mặt hàng xăng dầu/nhớt trong ngày (tách chuẩn theo MÃ HÀNG / MẶT HÀNG, cấm trộn Xăng + Dầu!)
    if (Array.isArray(rec.items) && rec.items.length > 0) {
      for (const it of rec.items) {
        const rawCode = String(it?.code || '').trim();
        const rawName = String(it?.name || '').trim();
        if (!rawCode && !rawName) continue;
        const unitStr = String(it?.unit || '').trim() || 'Lít';

        const byCode = rawCode ? matchFuelItem(rawCode) : null;
        const byName = rawName && !GENERIC_EXCEL_ITEM_NAME_RE.test(rawName) ? matchFuelItem(rawName) : null;
        const matchedFuel = byCode?.is_fuel ? byCode : byName?.is_fuel ? byName : null;

        const displayName =
          (!rawName || GENERIC_EXCEL_ITEM_NAME_RE.test(rawName)) && matchedFuel?.is_fuel
            ? matchedFuel.fuel_name || STANDARD_FUELS[matchedFuel.fuel_type]?.fuel_name || rawCode
            : rawName || matchedFuel?.fuel_name || rawCode;

        const keyIdentity = matchedFuel?.is_fuel
          ? `FUEL:${matchedFuel.fuel_type}`
          : rawCode
            ? `CODE:${stripDiacritics(rawCode)}`
            : `NAME:${stripDiacritics(displayName)}`;
        const normKey = `${keyIdentity}|${stripDiacritics(unitStr)}`;

        let agg = bucket.itemsMap.get(normKey);
        if (!agg) {
          agg = {
            code: matchedFuel?.is_fuel ? matchedFuel.item_code || rawCode : rawCode,
            name: displayName,
            unit: unitStr,
            quantity: 0,
            pre_tax_amount: 0,
            vat_amount: 0,
            vat_rate: String(it?.vat_rate || '').trim(),
          };
          bucket.itemsMap.set(normKey, agg);
        } else if (!agg.code && rawCode) {
          agg.code = rawCode;
        }
        agg.quantity += Number(it?.quantity || 0);
        agg.pre_tax_amount += Number(it?.pre_tax_amount || 0);
        agg.vat_amount += Number(it?.vat_amount || 0);
      }
    }
  }

  const dailyRetailRecords = Array.from(retailBuckets.values()).map((b) => {
    const compactDate = String(b.invoice_date || '').replace(/-/g, '');
    const summaryNo = `BL-${compactDate}`;
    const rangeLabel =
      b.minNo && b.maxNo && b.minNo !== b.maxNo ? `${b.minNo} → ${b.maxNo}` : b.minNo || summaryNo;
    const totalBeforeTax = Math.round(b.total_before_tax * 100) / 100;
    const envTax = Math.round(b.env_tax_amount * 100) / 100;
    const totalTax = Math.round(b.total_tax * 100) / 100;
    const totalAmount = Math.round(b.total_amount * 100) / 100;

    const aggregatedItems = Array.from(b.itemsMap.values())
      .sort((a, z) => z.pre_tax_amount - a.pre_tax_amount)
      .map((agg, idx) => {
        const qty = Math.round(agg.quantity * 1000) / 1000;
        const preTax = Math.round(agg.pre_tax_amount * 100) / 100;
        const vatAmt = Math.round(agg.vat_amount * 100) / 100;
        return {
          line_no: idx + 1,
          code: agg.code || `FUEL_${idx + 1}`,
          name: agg.name,
          unit: agg.unit || 'Lít',
          quantity: qty,
          unit_price: qty > 0 && preTax > 0 ? Math.round((preTax / qty) * 100) / 100 : 0,
          pre_tax_amount: preTax,
          vat_rate: inferVatRateLabelFromAmounts({
            vatAmount: vatAmt,
            preTaxAmount: preTax,
            envTaxAmount: 0,
            explicitRate: agg.vat_rate,
          }),
          vat_amount: vatAmt,
          tchat: '1',
        };
      });

    const summaryItems =
      aggregatedItems.length > 0
        ? aggregatedItems
        : [
            {
              line_no: 1,
              name: `Doanh thu bán lẻ tổng hợp ngày ${b.invoice_date} (${b.count} HĐ: ${rangeLabel})`,
              code: 'RETAIL_DAILY_SUMMARY',
              unit: 'HĐ',
              quantity: b.count,
              unit_price: b.count > 0 ? Math.round(totalBeforeTax / b.count) : 0,
              pre_tax_amount: totalBeforeTax,
              vat_rate: inferVatRateLabelFromAmounts({
                vatAmount: totalTax,
                preTaxAmount: totalBeforeTax,
                envTaxAmount: envTax,
                explicitRate: '',
              }),
              vat_amount: totalTax,
              tchat: '1',
            },
          ];

    return {
      direction: 'OUTBOUND',
      source_type: 'GDT_SYNC',
      is_pos_sco: b.is_pos_sco,
      seller_tax_code: b.seller_tax_code,
      seller_name: b.seller_name,
      buyer_tax_code: null,
      buyer_name: `Tổng hợp ${b.count.toLocaleString('vi-VN')} HĐ bán lẻ (${rangeLabel})`,
      invoice_form: b.invoice_form || '1',
      invoice_series: b.invoice_series,
      invoice_no: summaryNo,
      invoice_date: b.invoice_date,
      lookup_code: null,
      tct_status: 'ORIGINAL',
      tct_status_raw: '1',
      total_before_tax: totalBeforeTax,
      env_tax_amount: envTax,
      total_tax: totalTax,
      total_amount: totalAmount,
      vat_group: 1,
      is_cit_deductible: true,
      items: summaryItems,
      xml_storage_path: null,
      pdf_storage_path: null,
      raw_payload: {
        ingest_channel: 'TCT_EXCEL_RETAIL_DAILY',
        source_file: b.source_file,
        sheet_name: b.sheet_name,
        retail_invoice_count: b.count,
        invoice_no_from: b.minNo,
        invoice_no_to: b.maxNo,
        reconciled_at: new Date().toISOString(),
      },
      _natural_key: buildGdtNaturalKey({
        seller_tax_code: b.seller_tax_code,
        invoice_series: b.invoice_series,
        invoice_no: summaryNo,
      }),
    };
  });

  return {
    records: [...b2bRecords, ...dailyRetailRecords],
    retailGroupedStats: {
      b2bCount: b2bRecords.length,
      rawRetailCount,
      dailySummaryCount: dailyRetailRecords.length,
      cancelledRetailSkipped,
    },
  };
}

/**
 * Đọc ArrayBuffer/Uint8Array của file Excel (.xlsx / .xls / .csv) từ Cổng Thuế TCT hoặc M-Invoice
 * và trả về mảng hóa đơn chuẩn hóa sẵn sàng đối chiếu & nạp vào `gdt_invoices`.
 */
export function parseTctExcelBuffer(
  buffer,
  {
    direction = 'INBOUND',
    companyTaxCode = '',
    companyName = '',
    fileName = 'bang-ke-tct.xlsx',
    groupRetailByDay = false,
  } = {}
) {
  const safeDirection = direction === 'OUTBOUND' ? 'OUTBOUND' : 'INBOUND';
  const cleanCompanyMst = normalizeTaxCode(companyTaxCode);

  const wb = XLSX.read(buffer, { type: 'array', cellDates: false });
  const sheetNames = wb.SheetNames || [];
  if (sheetNames.length === 0) {
    throw new Error('File Excel không có trang tính (sheet) nào.');
  }

  let selectedSheet = null;
  let headerRowIdx = -1;
  let colMap = {};
  let matrix = [];

  for (const name of sheetNames) {
    const ws = wb.Sheets[name];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true });
    const detected = detectHeaderRow(rows, safeDirection);
    if (detected.headerRowIdx >= 0) {
      selectedSheet = name;
      headerRowIdx = detected.headerRowIdx;
      colMap = detected.colMap;
      matrix = rows;
      break;
    }
  }

  if (headerRowIdx < 0) {
    throw new Error(
      'Không tìm thấy dòng tiêu đề hóa đơn chuẩn (cần có cột Số hóa đơn, Ký hiệu/Ngày lập, Tổng tiền). Hãy dùng file xuất Excel từ hoadondientu.gdt.gov.vn hoặc M-Invoice.'
    );
  }

  const records = [];
  const skippedRows = [];
  const seenByKey = new Map();

  for (let r = headerRowIdx + 1; r < matrix.length; r += 1) {
    const row = Array.isArray(matrix[r]) ? matrix[r] : [];
    const getCell = (field) => (colMap[field] !== undefined ? row[colMap[field]] : '');

    const rawInvNo = normalizeInvoiceNo(getCell('invoice_no'));
    const rawForm = String(getCell('invoice_form') ?? '').trim();
    const rawSeries = normalizeSeries(rawForm, getCell('invoice_series'));
    const invDate = normalizeExcelInvoiceDate(getCell('invoice_date'));

    // Bỏ qua dòng trống hoặc dòng "Tổng cộng" cuối bảng (không bỏ nhầm khách hàng tên "Tổng Công ty...")
    const normInvNo = stripDiacritics(rawInvNo);
    const firstThreeText = stripDiacritics(row.slice(0, 3).join(' '));
    const isFooterSummary =
      !rawInvNo ||
      normInvNo === 'tong cong' ||
      normInvNo === 'cong' ||
      normInvNo === 'total' ||
      (!invDate && (firstThreeText.includes('tong cong') || firstThreeText.startsWith('cong:') || firstThreeText === 'cong'));
    if (isFooterSummary) {
      continue;
    }

    let sellerTax = normalizeTaxCode(getCell('seller_tax_code'));
    let sellerName = String(getCell('seller_name') ?? '').trim();
    let buyerTax = normalizeTaxCode(getCell('buyer_tax_code'));
    let buyerName = String(getCell('buyer_name') ?? '').trim();

    // Với bảng kê Bán ra (OUTBOUND), nhiều file TCT/M-Invoice không lặp cột MST người bán -> tự điền MST công ty mình
    if (safeDirection === 'OUTBOUND') {
      if (!sellerTax) sellerTax = cleanCompanyMst;
      if (!sellerName) sellerName = String(companyName || '').trim();
    } else {
      // Với bảng kê Mua vào (INBOUND), tự điền MST người mua là công ty mình nếu file không có cột
      if (!buyerTax) buyerTax = cleanCompanyMst;
      if (!buyerName) buyerName = String(companyName || '').trim();
    }

    if (!sellerTax || !rawSeries) {
      skippedRows.push({
        rowNumber: r + 1,
        invoiceNo: rawInvNo,
        reason: 'Thiếu MST người bán hoặc Ký hiệu hóa đơn.',
      });
      continue;
    }

    if (!invDate) {
      skippedRows.push({
        rowNumber: r + 1,
        invoiceNo: rawInvNo,
        reason: 'Ngày lập hóa đơn không đúng định dạng.',
      });
      continue;
    }

    let totalBeforeTax = normalizeExcelAmount(getCell('total_before_tax'));
    const envTaxAmount = normalizeExcelAmount(getCell('env_tax_amount'));
    const totalTax = normalizeExcelAmount(getCell('total_tax'));
    let totalAmount = normalizeExcelAmount(getCell('total_amount'));
    if (totalAmount === 0 && (totalBeforeTax > 0 || totalTax > 0)) {
      totalAmount = Math.round((totalBeforeTax + envTaxAmount + totalTax) * 100) / 100;
    }
    // Suy ngược tiền hàng chưa thuế nếu bảng kê chỉ có Tổng thanh toán + Tiền thuế (tránh post_sales_from_gdt ghi 0đ vào TK 5111)
    if (totalBeforeTax === 0 && totalAmount > 0) {
      totalBeforeTax = Math.max(0, Math.round((totalAmount - totalTax - envTaxAmount) * 100) / 100);
    }

    const { tct_status, tct_status_raw } = mapExcelTctStatus(getCell('tct_status'));
    const lookupCode = String(getCell('lookup_code') ?? '').trim();
    const isPosSco = /M\d{2}/i.test(rawSeries) || rawSeries.includes('M');

    const rawItemName = String(getCell('item_name') ?? '').trim();
    const itemCode = String(getCell('item_code') ?? '').trim();
    const itemUnit = String(getCell('unit') ?? '').trim();
    const itemQty = normalizeExcelAmount(getCell('quantity'));
    const itemUnitPrice = normalizeExcelAmount(getCell('unit_price'));
    const rawVatRate = String(getCell('vat_rate') ?? '').trim();
    const matchedCodeFuel = itemCode ? matchFuelItem(itemCode) : null;
    const matchedNameFuel =
      rawItemName && !GENERIC_EXCEL_ITEM_NAME_RE.test(rawItemName) ? matchFuelItem(rawItemName) : null;
    const resolvedFuel = matchedCodeFuel?.is_fuel ? matchedCodeFuel : matchedNameFuel?.is_fuel ? matchedNameFuel : null;
    const resolvedItemName =
      rawItemName || itemCode
        ? resolveInvoiceItemDisplayName({ name: rawItemName, code: itemCode }, rawItemName || itemCode)
        : '';
    const rowItem =
      rawItemName || itemCode
        ? {
            line_no: 1,
            code: itemCode || (resolvedFuel?.is_fuel ? resolvedFuel.item_code : ''),
            name: resolvedItemName,
            unit: itemUnit || (resolvedFuel?.is_fuel || itemQty > 0 ? 'Lít' : ''),
            quantity: itemQty,
            unit_price:
              itemUnitPrice || (itemQty > 0 && totalBeforeTax > 0 ? Math.round((totalBeforeTax / itemQty) * 100) / 100 : 0),
            pre_tax_amount: totalBeforeTax,
            vat_rate: inferVatRateLabelFromAmounts({
              vatAmount: totalTax,
              preTaxAmount: totalBeforeTax,
              envTaxAmount: envTaxAmount,
              explicitRate: rawVatRate,
            }),
            vat_amount: totalTax,
            tchat: '1',
          }
        : null;

    const naturalKey = buildGdtNaturalKey({
      seller_tax_code: sellerTax,
      invoice_series: rawSeries,
      invoice_no: rawInvNo,
    });

    const existingRec = seenByKey.get(naturalKey);
    if (existingRec) {
      // Hỗ trợ bảng kê chi tiết có nhiều dòng hàng cho cùng 1 số hóa đơn (VD: 1 HĐ B2B mua cả Xăng + Dầu DO)
      if (rowItem) {
        const isDuplicateLine = existingRec.items.some(
          (it) =>
            stripDiacritics(it.name) === stripDiacritics(rowItem.name) &&
            Number(it.quantity || 0) === Number(rowItem.quantity || 0) &&
            Number(it.pre_tax_amount || 0) === Number(rowItem.pre_tax_amount || 0)
        );
        if (!isDuplicateLine) {
          existingRec.items.push({ ...rowItem, line_no: existingRec.items.length + 1 });
          const lineLooksIndependent =
            totalAmount === 0 ||
            Math.abs(totalBeforeTax + envTaxAmount + totalTax - totalAmount) <= 100;
          existingRec.total_before_tax = Math.round((existingRec.total_before_tax + totalBeforeTax) * 100) / 100;
          existingRec.env_tax_amount = Math.round((existingRec.env_tax_amount + envTaxAmount) * 100) / 100;
          existingRec.total_tax = Math.round((existingRec.total_tax + totalTax) * 100) / 100;
          existingRec.total_amount = lineLooksIndependent
            ? Math.round((existingRec.total_amount + totalAmount) * 100) / 100
            : Math.max(existingRec.total_amount, totalAmount);
        }
      }
      continue;
    }

    const newRec = {
      direction: safeDirection,
      source_type: 'GDT_SYNC',
      is_pos_sco: isPosSco,
      seller_tax_code: sellerTax,
      seller_name: sellerName || `NCC ${sellerTax}`,
      buyer_tax_code: buyerTax || null,
      buyer_name: buyerName || null,
      invoice_form: rawForm || (rawSeries.match(/^[1-6]/)?.[0] || '1'),
      invoice_series: rawSeries,
      invoice_no: rawInvNo,
      invoice_date: invDate,
      lookup_code: lookupCode || null,
      tct_status,
      tct_status_raw,
      total_before_tax: totalBeforeTax,
      env_tax_amount: envTaxAmount,
      total_tax: totalTax,
      total_amount: totalAmount,
      vat_group: 1,
      is_cit_deductible: true,
      items: rowItem ? [rowItem] : [],
      xml_storage_path: null,
      pdf_storage_path: null,
      raw_payload: {
        ingest_channel: 'TCT_EXCEL',
        source_file: fileName,
        sheet_name: selectedSheet,
        excel_row: r + 1,
        reconciled_at: new Date().toISOString(),
      },
      _natural_key: naturalKey,
    };
    seenByKey.set(naturalKey, newRec);
    records.push(newRec);
  }

  const duplicateAudit = safeDirection === 'OUTBOUND' ? detectAutoIssueDuplicatePairs(records) : null;
  const shouldGroupRetail = safeDirection === 'OUTBOUND' && Boolean(groupRetailByDay);
  const grouped = shouldGroupRetail ? groupOutboundRetailByDay(records) : null;

  return {
    sheetName: selectedSheet,
    headerRowNumber: headerRowIdx + 1,
    detectedColumns: Object.keys(colMap),
    records: grouped ? grouped.records : records,
    rawRecordCount: records.length,
    retailGroupedStats: grouped ? grouped.retailGroupedStats : null,
    duplicateAudit,
    skippedRows,
  };
}

export default {
  normalizeExcelInvoiceDate,
  normalizeExcelAmount,
  mapExcelTctStatus,
  buildGdtNaturalKey,
  isB2bBuyerTaxCode,
  detectAutoIssueDuplicatePairs,
  groupOutboundRetailByDay,
  parseTctExcelBuffer,
};
