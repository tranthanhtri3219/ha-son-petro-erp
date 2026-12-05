/**
 * excelStyleHelpers.js — Bộ định dạng Excel chuyên nghiệp (xlsx-js-style)
 * Tô màu tiêu đề, kẻ khung viền mảnh, wrap text chống cắt chữ, định dạng số tiền VNĐ #,##0,
 * gộp ô tiêu đề banner và chiều cao dòng rõ ràng dễ đọc.
 */

import XLSX from 'xlsx-js-style';

const THIN_BORDER = {
  top: { style: 'thin', color: { rgb: 'CBD5E1' } },
  bottom: { style: 'thin', color: { rgb: 'CBD5E1' } },
  left: { style: 'thin', color: { rgb: 'CBD5E1' } },
  right: { style: 'thin', color: { rgb: 'CBD5E1' } },
};

export const EXCEL_STYLES = {
  bannerTitle: {
    font: { name: 'Calibri', sz: 12, bold: true, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: '0F766E' } },
    alignment: { horizontal: 'left', vertical: 'center', wrapText: true },
    border: THIN_BORDER,
  },
  bannerNote: {
    font: { name: 'Calibri', sz: 10, italic: true, color: { rgb: '115E59' } },
    fill: { fgColor: { rgb: 'F0FDFA' } },
    alignment: { horizontal: 'left', vertical: 'center', wrapText: true },
    border: THIN_BORDER,
  },
  sectionBanner: {
    font: { name: 'Calibri', sz: 11, bold: true, color: { rgb: '0F172A' } },
    fill: { fgColor: { rgb: 'CCFBF1' } },
    alignment: { horizontal: 'left', vertical: 'center', wrapText: true },
    border: THIN_BORDER,
  },
  tableHeader: {
    font: { name: 'Calibri', sz: 10, bold: true, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: '1E293B' } },
    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
    border: THIN_BORDER,
  },
  dataHeader: {
    font: { name: 'Calibri', sz: 10, bold: true, color: { rgb: 'FFFFFF' } },
    fill: { fgColor: { rgb: '0D9488' } },
    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
    border: THIN_BORDER,
  },
  cellText: {
    font: { name: 'Calibri', sz: 10, color: { rgb: '0F172A' } },
    fill: { fgColor: { rgb: 'FFFFFF' } },
    alignment: { horizontal: 'left', vertical: 'center', wrapText: true },
    border: THIN_BORDER,
  },
  cellTextZebra: {
    font: { name: 'Calibri', sz: 10, color: { rgb: '0F172A' } },
    fill: { fgColor: { rgb: 'F8FAFC' } },
    alignment: { horizontal: 'left', vertical: 'center', wrapText: true },
    border: THIN_BORDER,
  },
  cellCode: {
    font: { name: 'Consolas', sz: 10, bold: true, color: { rgb: '0F766E' } },
    fill: { fgColor: { rgb: 'FFFFFF' } },
    alignment: { horizontal: 'left', vertical: 'center', wrapText: true },
    border: THIN_BORDER,
  },
  cellCodeZebra: {
    font: { name: 'Consolas', sz: 10, bold: true, color: { rgb: '0F766E' } },
    fill: { fgColor: { rgb: 'F8FAFC' } },
    alignment: { horizontal: 'left', vertical: 'center', wrapText: true },
    border: THIN_BORDER,
  },
  cellCenter: {
    font: { name: 'Calibri', sz: 10, color: { rgb: '334155' } },
    fill: { fgColor: { rgb: 'FFFFFF' } },
    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
    border: THIN_BORDER,
  },
  cellCenterZebra: {
    font: { name: 'Calibri', sz: 10, color: { rgb: '334155' } },
    fill: { fgColor: { rgb: 'F8FAFC' } },
    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
    border: THIN_BORDER,
  },
  cellMoney: {
    font: { name: 'Calibri', sz: 10, color: { rgb: '0F172A' } },
    fill: { fgColor: { rgb: 'FFFFFF' } },
    alignment: { horizontal: 'right', vertical: 'center' },
    numFmt: '#,##0',
    border: THIN_BORDER,
  },
  cellMoneyZebra: {
    font: { name: 'Calibri', sz: 10, color: { rgb: '0F172A' } },
    fill: { fgColor: { rgb: 'F8FAFC' } },
    alignment: { horizontal: 'right', vertical: 'center' },
    numFmt: '#,##0',
    border: THIN_BORDER,
  },
  badgeRequired: {
    font: { name: 'Calibri', sz: 10, bold: true, color: { rgb: 'BE123C' } },
    fill: { fgColor: { rgb: 'FFE4E6' } },
    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
    border: THIN_BORDER,
  },
  badgeOptional: {
    font: { name: 'Calibri', sz: 10, color: { rgb: '475569' } },
    fill: { fgColor: { rgb: 'F1F5F9' } },
    alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
    border: THIN_BORDER,
  },
  footer: {
    font: { name: 'Calibri', sz: 9, italic: true, color: { rgb: '64748B' } },
    alignment: { horizontal: 'left', vertical: 'center' },
  },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidString(val) {
  return UUID_RE.test(String(val || '').trim());
}

/**
 * Chuẩn hóa 1 dòng fuelCategory từ Supabase hoặc local (tránh tuyệt đối việc in UUID ra Excel)
 */
export function normalizeFuelCatalogRow(fc = {}) {
  const candidates = [fc.item_code, fc.fuel_code, fc.code, fc.fuel_type];
  const code = candidates.find((c) => c && !isUuidString(c)) || '';
  const name = String(fc.item_name || fc.fuel_name || fc.name || code || '').trim();
  const unit = String(fc.unit || 'Lít').trim();
  const envTax = Number(fc.env_tax_rate ?? fc.env_tax_per_unit ?? fc.env_tax ?? 0);
  return {
    code: String(code || '').trim(),
    name,
    unit,
    envTax: Number.isFinite(envTax) ? envTax : 0,
  };
}

const cloneStyle = (st) => (st ? JSON.parse(JSON.stringify(st)) : undefined);

/**
 * Tạo 1 sheet dữ liệu có màu tiêu đề xanh ngọc đậm, kẻ khung toàn bộ bảng, zebra, định dạng số #,##0.
 */
export function buildStyledDataSheet(aoa, { colWidths = [], moneyColIndexes = [], codeColIndexes = [] } = {}) {
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const moneySet = new Set(moneyColIndexes);
  const codeSet = new Set(codeColIndexes);
  const numCols = Math.max(1, (aoa[0] || []).length);

  const rowHeights = [];
  for (let r = 0; r < aoa.length; r += 1) {
    const isHeader = r === 0;
    const isZebra = r > 0 && r % 2 === 0;
    rowHeights.push({ hpt: isHeader ? 28 : 22 });

    for (let c = 0; c < numCols; c += 1) {
      const addr = XLSX.utils.encode_cell({ r, c });
      if (!ws[addr]) {
        ws[addr] = { t: 's', v: '' };
      }
      if (isHeader) {
        ws[addr].s = cloneStyle(EXCEL_STYLES.dataHeader);
      } else if (moneySet.has(c)) {
        ws[addr].s = cloneStyle(isZebra ? EXCEL_STYLES.cellMoneyZebra : EXCEL_STYLES.cellMoney);
      } else if (codeSet.has(c)) {
        ws[addr].s = cloneStyle(isZebra ? EXCEL_STYLES.cellCodeZebra : EXCEL_STYLES.cellCode);
      } else {
        ws[addr].s = cloneStyle(isZebra ? EXCEL_STYLES.cellTextZebra : EXCEL_STYLES.cellText);
      }
    }
  }

  ws['!cols'] = colWidths.map((w) => ({ wch: Math.max(12, w) }));
  ws['!rows'] = rowHeights;
  return ws;
}

/**
 * Áp dụng style chuyên nghiệp (merge banner, màu tiêu đề, badge BẮT BUỘC đỏ nhạt, viền bảng, chiều cao dòng)
 * cho Sheet `Truong_Mau_Tham_Chieu` hoặc `4_Truong_Mau_Tham_Chieu`.
 */
export function applyReferenceSheetStyles(ws, rowTypes = [], numCols = 6, colWidths = []) {
  const merges = [];
  const rowHeights = [];

  for (let r = 0; r < rowTypes.length; r += 1) {
    const kind = rowTypes[r];
    if (kind === 'BANNER_TITLE') {
      merges.push({ s: { r, c: 0 }, e: { r, c: numCols - 1 } });
      rowHeights.push({ hpt: 30 });
      for (let c = 0; c < numCols; c += 1) {
        const addr = XLSX.utils.encode_cell({ r, c });
        if (!ws[addr]) ws[addr] = { t: 's', v: '' };
        ws[addr].s = cloneStyle(EXCEL_STYLES.bannerTitle);
      }
    } else if (kind === 'BANNER_NOTE') {
      merges.push({ s: { r, c: 0 }, e: { r, c: numCols - 1 } });
      rowHeights.push({ hpt: 24 });
      for (let c = 0; c < numCols; c += 1) {
        const addr = XLSX.utils.encode_cell({ r, c });
        if (!ws[addr]) ws[addr] = { t: 's', v: '' };
        ws[addr].s = cloneStyle(EXCEL_STYLES.bannerNote);
      }
    } else if (kind === 'SECTION') {
      merges.push({ s: { r, c: 0 }, e: { r, c: numCols - 1 } });
      rowHeights.push({ hpt: 25 });
      for (let c = 0; c < numCols; c += 1) {
        const addr = XLSX.utils.encode_cell({ r, c });
        if (!ws[addr]) ws[addr] = { t: 's', v: '' };
        ws[addr].s = cloneStyle(EXCEL_STYLES.sectionBanner);
      }
    } else if (kind === 'HEADER') {
      rowHeights.push({ hpt: 26 });
      for (let c = 0; c < numCols; c += 1) {
        const addr = XLSX.utils.encode_cell({ r, c });
        if (!ws[addr]) ws[addr] = { t: 's', v: '' };
        ws[addr].s = cloneStyle(EXCEL_STYLES.tableHeader);
      }
    } else if (kind === 'FIELD_ROW') {
      const zebra = r % 2 === 0;
      rowHeights.push({ hpt: 26 });
      for (let c = 0; c < numCols; c += 1) {
        const addr = XLSX.utils.encode_cell({ r, c });
        if (!ws[addr]) ws[addr] = { t: 's', v: '' };
        const val = String(ws[addr].v ?? '');
        if (c === 0) {
          ws[addr].s = cloneStyle(zebra ? EXCEL_STYLES.cellCenterZebra : EXCEL_STYLES.cellCenter);
        } else if (c === 1) {
          ws[addr].s = cloneStyle(zebra ? EXCEL_STYLES.cellCodeZebra : EXCEL_STYLES.cellCode);
        } else if (c === 2) {
          ws[addr].s = cloneStyle(
            val.toUpperCase().includes('BẮT BUỘC')
              ? EXCEL_STYLES.badgeRequired
              : EXCEL_STYLES.badgeOptional
          );
        } else if (c === 5 && typeof ws[addr].v === 'number') {
          ws[addr].s = cloneStyle(zebra ? EXCEL_STYLES.cellMoneyZebra : EXCEL_STYLES.cellMoney);
        } else {
          ws[addr].s = cloneStyle(zebra ? EXCEL_STYLES.cellTextZebra : EXCEL_STYLES.cellText);
        }
      }
    } else if (kind === 'LOOKUP_ROW') {
      const zebra = r % 2 === 0;
      rowHeights.push({ hpt: 23 });
      for (let c = 0; c < numCols; c += 1) {
        const addr = XLSX.utils.encode_cell({ r, c });
        if (!ws[addr]) ws[addr] = { t: 's', v: '' };
        if (c === 0) {
          ws[addr].s = cloneStyle(zebra ? EXCEL_STYLES.cellCodeZebra : EXCEL_STYLES.cellCode);
        } else if (typeof ws[addr].v === 'number') {
          ws[addr].s = cloneStyle(zebra ? EXCEL_STYLES.cellMoneyZebra : EXCEL_STYLES.cellMoney);
        } else {
          ws[addr].s = cloneStyle(zebra ? EXCEL_STYLES.cellTextZebra : EXCEL_STYLES.cellText);
        }
      }
    } else if (kind === 'FOOTER') {
      merges.push({ s: { r, c: 0 }, e: { r, c: numCols - 1 } });
      rowHeights.push({ hpt: 20 });
      const addr = XLSX.utils.encode_cell({ r, c: 0 });
      if (ws[addr]) ws[addr].s = cloneStyle(EXCEL_STYLES.footer);
    } else {
      rowHeights.push({ hpt: 12 });
    }
  }

  ws['!merges'] = merges;
  ws['!rows'] = rowHeights;
  ws['!cols'] = colWidths.map((w) => ({ wch: Math.max(10, w) }));
  return ws;
}

export { XLSX };
