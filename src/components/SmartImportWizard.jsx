import React, { useState, useMemo } from 'react';
import * as XLSX from 'xlsx';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { getTodayVN } from '../utils/vnDate';
import { isSupabaseMode } from '../utils/dataMode';
import { parseCurrencyString } from './CurrencyInput';
import {
  downloadTemplateByTargetId,
  buildCompanyFileSlug,
} from '../utils/excelTemplateGenerator';
import { createEncryptedBackupPackage } from '../utils/vaultCrypto';
import {
  validateMissingRequiredAccountOrStation,
  validateAndGroupJournalRows,
  applyJournalUpsertBatch,
} from '../utils/smartImportEngine';
import { Badge, Button } from './ui/IndustrialUI';

/**
 * Cấu hình 7 loại dữ liệu hỗ trợ chuyển đổi từ Excel / MISA / Smart Pro
 */
const IMPORT_TARGETS = [
  {
    id: 'PARTNERS',
    group: 'A',
    groupLabel: 'Nhóm A — Chuyển đổi Cắt số dư (Cut-over)',
    label: 'Danh mục Đối tác (KH / NCC - 131/331)',
    desc: 'Nạp danh sách Khách hàng công nợ và Nhà cung cấp theo MST.',
    routeTab: 'customer_directory',
    fields: [
      { key: 'partner_type', label: 'Loại Đối Tác (KH/NCC)', required: false, synonyms: ['loai doi tac', 'loai', 'nhom doi tuong', 'phan loai', 'type'] },
      { key: 'partner_code', label: 'Mã Đối Tác', required: false, synonyms: ['ma doi tuong', 'ma kh', 'ma ncc', 'ma khach hang', 'ma nha cung cap', 'code'] },
      { key: 'partner_name', label: 'Tên Doanh Nghiệp / Đối Tác', required: true, synonyms: ['ten doi tuong', 'ten doanh nghiep', 'ten khach hang', 'ten nha cung cap', 'ten don vi', 'khach hang', 'nha cung cap', 'doi tac', 'name'] },
      { key: 'tax_code', label: 'Mã Số Thuế (MST)', required: false, synonyms: ['ma so thue', 'mst', 'tax code', 'taxcode'] },
      { key: 'address', label: 'Địa chỉ', required: false, synonyms: ['dia chi', 'address'] },
      { key: 'phone', label: 'Điện thoại', required: false, synonyms: ['dien thoai', 'sdt', 'so dien thoai', 'phone'] },
      { key: 'email', label: 'Email', required: false, synonyms: ['email', 'thu dien tu'] },
      { key: 'credit_limit', label: 'Hạn mức công nợ (VNĐ)', required: false, type: 'money', synonyms: ['han muc', 'han muc no', 'han muc cong no', 'credit limit'] },
      { key: 'payment_term_days', label: 'Số ngày nợ tối đa', required: false, type: 'number', synonyms: ['so ngay no', 'han thanh toan', 'ngay no'] },
      { key: 'opening_debit', label: 'Dư Nợ đầu kỳ (131)', required: false, type: 'money', synonyms: ['du no dau ky', 'du no 131', 'no dau ky', 'so du no'] },
      { key: 'opening_credit', label: 'Dư Có đầu kỳ (331)', required: false, type: 'money', synonyms: ['du co dau ky', 'du co 331', 'co dau ky', 'so du co'] },
    ],
  },
  {
    id: 'ITEMS',
    group: 'A',
    groupLabel: 'Nhóm A — Chuyển đổi Cắt số dư (Cut-over)',
    label: 'Danh mục Hàng hóa / Nhiên liệu (VTHH)',
    desc: 'Nạp danh mục xăng dầu, dầu nhớt, cước vận chuyển và CCDC.',
    routeTab: 'items_catalog',
    fields: [
      { key: 'item_code', label: 'Mã Hàng Hóa / VTHH', required: true, synonyms: ['ma hang', 'ma hang hoa', 'ma vthh', 'ma vt', 'ma nhien lieu', 'code', 'item code'] },
      { key: 'item_name', label: 'Tên Hàng Hóa / Dịch vụ', required: true, synonyms: ['ten hang', 'ten hang hoa', 'ten vthh', 'ten mat hang', 'ten vat tu', 'ten dich vu', 'name'] },
      { key: 'item_type', label: 'Loại VTHH', required: false, synonyms: ['loai vthh', 'loai hang', 'tinh chat', 'loai'] },
      { key: 'item_group', label: 'Nhóm Hàng', required: false, synonyms: ['nhom hang', 'nhom vthh', 'nhom'] },
      { key: 'unit', label: 'Đơn vị tính (ĐVT)', required: false, synonyms: ['dvt', 'don vi tinh', 'don vi', 'unit'] },
      { key: 'vat_rate', label: 'Thuế suất GTGT (%)', required: false, synonyms: ['thue suat', 'vat', 'thue gtgt', 'thue suat gtgt'] },
      { key: 'env_tax_per_unit', label: 'Thuế BVMT (đ/ĐVT)', required: false, type: 'money', synonyms: ['bvmt', 'thue bvmt', 'thue bao ve moi truong'] },
      { key: 'warehouse_account', label: 'TK Kho', required: false, synonyms: ['tk kho', 'tai khoan kho'] },
      { key: 'revenue_account', label: 'TK Doanh thu', required: false, synonyms: ['tk doanh thu', 'tai khoan doanh thu'] },
      { key: 'expense_cogs_account', label: 'TK Giá vốn', required: false, synonyms: ['tk gia von', 'tk chi phi', 'tai khoan gia von'] },
    ],
  },
  {
    id: 'OPENING_ACCOUNTS',
    group: 'A',
    groupLabel: 'Nhóm A — Chuyển đổi Cắt số dư (Cut-over)',
    label: 'Số dư Đầu kỳ Tổng hợp (Bảng CĐPS)',
    desc: 'Khóa cân bằng Tổng Dư Nợ === Tổng Dư Có trước khi ghi vào Cân đối TK.',
    routeTab: 'accounting_gl',
    fields: [
      { key: 'account_code', label: 'Số hiệu Tài khoản (TT99)', required: true, synonyms: ['so hieu tk', 'so tk', 'tai khoan', 'ma tk', 'tk', 'so hieu tai khoan', 'account code'] },
      { key: 'account_name', label: 'Tên Tài khoản', required: false, synonyms: ['ten tai khoan', 'ten tk', 'account name'] },
      { key: 'opening_debit', label: 'Dư Nợ đầu kỳ (VNĐ)', required: true, type: 'money', synonyms: ['du no dau ky', 'no dau ky', 'so du no', 'du no dk', 'no dk', 'du no'] },
      { key: 'opening_credit', label: 'Dư Có đầu kỳ (VNĐ)', required: true, type: 'money', synonyms: ['du co dau ky', 'co dau ky', 'so du co', 'du co dk', 'co dk', 'du co'] },
      { key: 'note', label: 'Ghi chú', required: false, synonyms: ['ghi chu', 'dien giai', 'note'] },
    ],
  },
  {
    id: 'OPENING_INVENTORY',
    group: 'A',
    groupLabel: 'Nhóm A — Chuyển đổi Cắt số dư (Cut-over)',
    label: 'Chi tiết Tồn kho Đầu kỳ (S10-DN - TK 1561)',
    desc: 'Nạp chi tiết tồn kho xăng dầu & dầu nhớt đầu kỳ theo từng trạm/kho.',
    routeTab: 'accounting_gl',
    fields: [
      { key: 'station_code', label: 'Mã Trạm / Kho', required: false, synonyms: ['tram xang', 'ma tram', 'ma kho', 'kho', 'ten kho', 'bo phan'] },
      { key: 'fuel_code', label: 'Mã Hàng / Nhiên liệu', required: true, synonyms: ['ma hang', 'ma nhien lieu', 'ma vt', 'ma vthh', 'code'] },
      { key: 'fuel_name', label: 'Tên Mặt hàng', required: false, synonyms: ['ten mat hang', 'ten hang', 'ten hang hoa', 'ten nhien lieu'] },
      { key: 'opening_qty', label: 'Số lượng Tồn đầu', required: true, type: 'decimal', synonyms: ['luong ton', 'so luong ton', 'ton dau', 'sl ton', 'so luong', 'luong ton dau'] },
      { key: 'unit_price', label: 'Đơn giá BQGQ (VNĐ)', required: false, type: 'money', synonyms: ['don gia', 'gia von', 'don gia nhap', 'don gia bqgq'] },
      { key: 'opening_value', label: 'Thành tiền Tồn đầu (VNĐ)', required: false, type: 'money', synonyms: ['thanh tien', 'gia tri ton', 'thanh tien ton dau', 'gia tri'] },
      { key: 'pump_tank', label: 'Vị trí bồn / Ghi chú', required: false, synonyms: ['ghi chu', 'vi tri bon', 'bon chua'] },
    ],
  },
  {
    id: 'OPENING_PARTNERS',
    group: 'A',
    groupLabel: 'Nhóm A — Chuyển đổi Cắt số dư (Cut-over)',
    label: 'Chi tiết Công nợ Đầu kỳ (S31-DN - TK 131/331)',
    desc: 'Nạp chi tiết dư Nợ 131 & dư Có/ứng trước 331 đầu kỳ theo từng đối tác.',
    routeTab: 'accounting_gl',
    fields: [
      { key: 'partner_type', label: 'Loại Đối tác (CUSTOMER/SUPPLIER)', required: false, synonyms: ['loai doi tac', 'loai', 'nhom doi tuong'] },
      { key: 'partner_name', label: 'Tên Doanh nghiệp / Đối tác', required: true, synonyms: ['ten doanh nghiep', 'ten doi tac', 'ten khach hang', 'ten nha cung cap', 'doi tuong', 'ten don vi'] },
      { key: 'tax_code', label: 'Mã Số Thuế (MST)', required: false, synonyms: ['ma so thue', 'mst', 'ma doi tuong'] },
      { key: 'opening_debit', label: 'Dư Nợ đầu kỳ (VNĐ)', required: false, type: 'money', synonyms: ['du no dau ky', 'du no tk 131', 'no dau ky', 'so du no', 'du no'] },
      { key: 'opening_credit', label: 'Dư Có đầu kỳ (VNĐ)', required: false, type: 'money', synonyms: ['du co dau ky', 'du co tk 331', 'co dau ky', 'so du co', 'du co'] },
      { key: 'note', label: 'Phân loại nghiệp vụ', required: false, synonyms: ['phan loai nghiep vu', 'ghi chu', 'dien giai'] },
    ],
  },
  {
    id: 'FIXED_ASSETS',
    group: 'A',
    groupLabel: 'Nhóm A — Chuyển đổi Cắt số dư (Cut-over)',
    label: 'Danh mục Tài sản cố định (TSCĐ - TK 211/214)',
    desc: 'Nạp danh mục trụ bơm, máy móc thiết bị & hao mòn lũy kế từ phần mềm cũ.',
    routeTab: 'assets_barem',
    fields: [
      { key: 'asset_code', label: 'Mã TSCĐ', required: true, synonyms: ['ma tscd', 'ma tai san', 'ma ts', 'code'] },
      { key: 'asset_name', label: 'Tên Tài sản cố định', required: true, synonyms: ['ten tscd', 'ten tai san', 'ten ts', 'name'] },
      { key: 'station_code', label: 'Trạm / Đơn vị sử dụng', required: false, synonyms: ['tram', 'don vi sd', 'bo phan', 'ma tram'] },
      { key: 'start_date', label: 'Ngày ghi tăng / Sử dụng', required: false, type: 'date', synonyms: ['ngay ghi tang', 'ngay dua vao su dung', 'ngay sd', 'ngay bat dau'] },
      { key: 'original_cost', label: 'Nguyên giá (VNĐ)', required: true, type: 'money', synonyms: ['nguyen gia', 'gia tri ban dau', 'tong gia tri'] },
      { key: 'useful_months', label: 'Số tháng khấu hao', required: false, type: 'number', synonyms: ['so thang', 'thoi gian kh', 'thoi gian su dung', 'thang khau hao'] },
      { key: 'opening_accumulated', label: 'Hao mòn lũy kế đầu kỳ (VNĐ)', required: false, type: 'money', synonyms: ['hao mon luy ke', 'luy ke da trich', 'khau hao luy ke', 'luy ke kh'] },
      { key: 'expense_account', label: 'TK Chi phí (641/642)', required: false, synonyms: ['tk chi phi', 'tai khoan chi phi'] },
    ],
  },
  {
    id: 'JOURNAL_HISTORY',
    group: 'B',
    groupLabel: 'Nhóm B — Nạp Lịch sử Chứng từ (Full History)',
    label: 'Nhật ký chung / Chứng từ kế toán (S03a-DN -> voucherVault)',
    desc: 'Nạp lịch sử phát sinh chứng từ từ MISA / Smart Pro, khóa kỳ lockDate và cân Nợ = Có.',
    routeTab: 'accounting_gl',
    fields: [
      { key: 'entry_date', label: 'Ngày hạch toán', required: true, type: 'date', synonyms: ['ngay hach toan', 'ngay ht', 'ngay chung tu', 'ngay ghi so', 'ngay ct', 'date'] },
      { key: 'voucher_no', label: 'Số chứng từ', required: true, synonyms: ['so chung tu', 'so ct', 'so hieu', 'ma chung tu', 'voucher'] },
      { key: 'voucher_type', label: 'Loại chứng từ (PT/PC/BC/BN/NVK)', required: false, synonyms: ['loai chung tu', 'loai ct', 'ky hieu ct'] },
      { key: 'station_code', label: 'Mã Trạm / Bộ phận', required: true, synonyms: ['ma tram', 'tram', 'bo phan', 'don vi'] },
      { key: 'partner_id', label: 'Mã Đối tác (partner_id)', required: false, synonyms: ['ma doi tuong', 'partner id', 'ma kh', 'ma ncc'] },
      { key: 'partner_name', label: 'Đối tác / Khách hàng', required: false, synonyms: ['doi tac', 'khach hang', 'nha cung cap', 'doi tuong', 'nguoi nop nhan'] },
      { key: 'description', label: 'Diễn giải nghiệp vụ', required: true, synonyms: ['dien giai', 'noi dung', 'ly do', 'description'] },
      { key: 'debit_account', label: 'TK Nợ', required: false, synonyms: ['tk no', 'tai khoan no', 'no tk'] },
      { key: 'credit_account', label: 'TK Có', required: false, synonyms: ['tk co', 'tai khoan co', 'co tk', 'tai khoan doi ung', 'tk doi ung'] },
      { key: 'debit_amount', label: 'Phát sinh Nợ (VNĐ)', required: false, type: 'money', synonyms: ['phat sinh no', 'ps no', 'so tien no'] },
      { key: 'credit_amount', label: 'Phát sinh Có (VNĐ)', required: false, type: 'money', synonyms: ['phat sinh co', 'ps co', 'so tien co'] },
      { key: 'amount', label: 'Số tiền (VNĐ)', required: false, type: 'money', synonyms: ['so tien', 'phat sinh', 'thanh tien', 'gia tri', 'amount'] },
    ],
  },
];

function normalizeHeaderText(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Chuẩn hóa Excel Serial Date, Date object, DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD -> YYYY-MM-DD chuẩn VN
 * Tuyệt đối không dùng toISOString().slice(0, 10)
 */
function normalizeImportDate(rawVal) {
  if (rawVal === null || rawVal === undefined || rawVal === '') return '';
  if (rawVal instanceof Date && !Number.isNaN(rawVal.getTime())) {
    return getTodayVN(rawVal);
  }
  if (typeof rawVal === 'number' && rawVal > 20000 && rawVal < 80000) {
    // Excel epoch: 1899-12-30 UTC
    const ms = Math.round(rawVal - 25569) * 86400 * 1000;
    const dt = new Date(ms);
    if (!Number.isNaN(dt.getTime())) {
      const y = dt.getUTCFullYear();
      const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
      const d = String(dt.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
  }
  const s = String(rawVal).trim();
  const dmy = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})(?:\s.*)?$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  const ymd = s.match(/^(\d{4})[/\-](\d{1,2})[/\-](\d{1,2})(?:[T\s].*)?$/);
  if (ymd) {
    return `${ymd[1]}-${String(ymd[2]).padStart(2, '0')}-${String(ymd[3]).padStart(2, '0')}`;
  }
  return '';
}

/**
 * Tự động dò dòng tiêu đề trong mảng AoA (bỏ qua các dòng tiêu đề công ty / tên báo cáo MISA/Smart Pro)
 */
function detectHeaderRowIndex(aoaRows, targetDef) {
  if (!Array.isArray(aoaRows) || aoaRows.length === 0) return 0;
  const allSynonyms = targetDef.fields.flatMap((f) => f.synonyms);
  let bestIdx = 0;
  let bestScore = -1;

  const scanLimit = Math.min(20, aoaRows.length);
  for (let i = 0; i < scanLimit; i++) {
    const row = aoaRows[i];
    if (!Array.isArray(row)) continue;
    const nonEmptyCells = row.filter((c) => String(c ?? '').trim() !== '');
    if (nonEmptyCells.length < 2) continue;

    let score = 0;
    nonEmptyCells.forEach((cell) => {
      const norm = normalizeHeaderText(cell);
      if (!norm) return;
      // Ưu tiên khớp chính xác hoặc chứa từ khóa từ điển
      if (allSynonyms.some((syn) => norm === syn || norm.includes(syn) || syn.includes(norm))) {
        score += 3;
      } else if (isNaN(Number(String(cell).replace(/[.,\s]/g, '')))) {
        score += 0.3;
      }
    });

    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Tự động ghép cột (Auto Column Mapping) từ header thực tế của file Excel sang trường App
 */
function autoMapColumns(headers, targetDef) {
  const mapping = {};
  const usedHeaderIdx = new Set();

  // Pass 1: Khớp chính xác trước
  targetDef.fields.forEach((field) => {
    const matchIdx = headers.findIndex((h, idx) => {
      if (usedHeaderIdx.has(idx)) return false;
      const norm = normalizeHeaderText(h);
      return norm && field.synonyms.some((syn) => norm === syn);
    });
    if (matchIdx !== -1) {
      mapping[field.key] = matchIdx;
      usedHeaderIdx.add(matchIdx);
    }
  });

  // Pass 2: Khớp gần đúng (contains)
  targetDef.fields.forEach((field) => {
    if (mapping[field.key] !== undefined) return;
    const matchIdx = headers.findIndex((h, idx) => {
      if (usedHeaderIdx.has(idx)) return false;
      const norm = normalizeHeaderText(h);
      return norm && field.synonyms.some((syn) => norm.includes(syn) || syn.includes(norm));
    });
    if (matchIdx !== -1) {
      mapping[field.key] = matchIdx;
      usedHeaderIdx.add(matchIdx);
    }
  });

  return mapping;
}

export default function SmartImportWizard({
  isOpen,
  onClose,
  defaultTargetId = 'OPENING_ACCOUNTS',
  onNavigateTab,
}) {
  const { userProfile } = useAuth();
  const {
    stations = [],
    systemConfig,
    accountingLockDate,
    partners = [],
    upsertPartnerByTaxCode,
    itemsCatalog = [],
    addItemCatalog,
    updateItemCatalog,
    openingBalances,
    updateOpeningBalancesPayload,
    fixedAssets = [],
    addFixedAsset,
    updateFixedAsset,
    voucherVault = [],
    allJournalEntries = [],
    saveVoucherToVault,
    addManualJournalEntry,
    upsertSmartImportJournalBatch,
    logAuditEvent,
  } = useData();

  const [step, setStep] = useState(1); // 1 | 2 | 3 | 4
  const [selectedTargetId, setSelectedTargetId] = useState(defaultTargetId || 'OPENING_ACCOUNTS');
  const [fileName, setFileName] = useState('');
  const [workbookData, setWorkbookData] = useState(null); // { sheetNames, sheetsAoa }
  const [selectedSheet, setSelectedSheet] = useState('');
  const [headerRowNumber, setHeaderRowNumber] = useState(1); // 1-based for user display
  const [columnMapping, setColumnMapping] = useState({});
  const [duplicateMode, setDuplicateMode] = useState('SKIP'); // 'SKIP' | 'OVERWRITE'
  const [onlyErrorsFilter, setOnlyErrorsFilter] = useState(false);
  const [autoBackupJson, setAutoBackupJson] = useState(true);
  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [importError, setImportError] = useState('');
  const [executionResult, setExecutionResult] = useState(null);
  const [isExecuting, setIsExecuting] = useState(false);

  const targetDef = useMemo(
    () => IMPORT_TARGETS.find((t) => t.id === selectedTargetId) || IMPORT_TARGETS[0],
    [selectedTargetId]
  );

  const currentAoa = useMemo(() => {
    if (!workbookData || !selectedSheet) return [];
    return workbookData.sheetsAoa?.[selectedSheet] || [];
  }, [workbookData, selectedSheet]);

  const detectedHeaders = useMemo(() => {
    const idx = Math.max(0, Number(headerRowNumber || 1) - 1);
    const rawRow = currentAoa[idx] || [];
    return rawRow.map((cell, cIdx) => {
      const txt = String(cell ?? '').trim();
      return txt || `Cột ${cIdx + 1}`;
    });
  }, [currentAoa, headerRowNumber]);

  const sampleFirstDataRow = useMemo(() => {
    const idx = Math.max(0, Number(headerRowNumber || 1) - 1) + 1;
    return currentAoa[idx] || [];
  }, [currentAoa, headerRowNumber]);

  const handleSelectTarget = (id) => {
    setSelectedTargetId(id);
    setImportError('');
    if (workbookData && selectedSheet) {
      const aoa = workbookData.sheetsAoa?.[selectedSheet] || [];
      const nextDef = IMPORT_TARGETS.find((t) => t.id === id) || IMPORT_TARGETS[0];
      const hdrIdx = detectHeaderRowIndex(aoa, nextDef);
      setHeaderRowNumber(hdrIdx + 1);
      const hdrs = (aoa[hdrIdx] || []).map((c, i) => String(c ?? '').trim() || `Cột ${i + 1}`);
      setColumnMapping(autoMapColumns(hdrs, nextDef));
    }
  };

  const handleFileUpload = (file) => {
    if (!file) return;
    setImportError('');
    setExecutionResult(null);

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const bytes = new Uint8Array(evt.target.result);
        const wb = XLSX.read(bytes, { type: 'array' });
        const sheetNames = wb.SheetNames || [];
        if (sheetNames.length === 0) {
          setImportError('File không chứa sheet dữ liệu hợp lệ.');
          return;
        }
        const sheetsAoa = {};
        sheetNames.forEach((name) => {
          sheetsAoa[name] = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' });
        });

        const defaultSheet =
          sheetNames.find((n) => !n.toLowerCase().includes('huong')) || sheetNames[0];
        const aoa = sheetsAoa[defaultSheet] || [];
        const hdrIdx = detectHeaderRowIndex(aoa, targetDef);
        const hdrs = (aoa[hdrIdx] || []).map((c, i) => String(c ?? '').trim() || `Cột ${i + 1}`);

        setFileName(file.name);
        setWorkbookData({ sheetNames, sheetsAoa });
        setSelectedSheet(defaultSheet);
        setHeaderRowNumber(hdrIdx + 1);
        setColumnMapping(autoMapColumns(hdrs, targetDef));
      } catch (err) {
        setImportError(`Không thể đọc file "${file.name}": ${err?.message || 'Lỗi định dạng'}`);
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const handleSheetChange = (sheetName) => {
    setSelectedSheet(sheetName);
    if (!workbookData) return;
    const aoa = workbookData.sheetsAoa?.[sheetName] || [];
    const hdrIdx = detectHeaderRowIndex(aoa, targetDef);
    setHeaderRowNumber(hdrIdx + 1);
    const hdrs = (aoa[hdrIdx] || []).map((c, i) => String(c ?? '').trim() || `Cột ${i + 1}`);
    setColumnMapping(autoMapColumns(hdrs, targetDef));
  };

  const handleHeaderRowNumberChange = (newRowNum) => {
    const safeNum = Math.max(1, Math.min(currentAoa.length || 1, Number(newRowNum || 1)));
    setHeaderRowNumber(safeNum);
    const hdrs = (currentAoa[safeNum - 1] || []).map((c, i) => String(c ?? '').trim() || `Cột ${i + 1}`);
    setColumnMapping(autoMapColumns(hdrs, targetDef));
  };

  // BƯỚC 3: Dry-run validation cho toàn bộ các dòng dữ liệu
  const dryRunResult = useMemo(() => {
    if (!workbookData || !selectedSheet) return null;
    const hdrIdx = Math.max(0, Number(headerRowNumber || 1) - 1);
    const rawDataRows = currentAoa.slice(hdrIdx + 1);

    const existingTaxSet = new Set(
      (partners || []).map((p) => String(p.tax_code || '').trim()).filter(Boolean)
    );
    const existingPartnerNameSet = new Set(
      (partners || []).map((p) => String(p.partner_name || p.name || '').trim().toUpperCase()).filter(Boolean)
    );
    const existingItemCodeSet = new Set(
      (itemsCatalog || []).map((it) => String(it.item_code || '').trim().toUpperCase()).filter(Boolean)
    );
    const existingFaCodeSet = new Set(
      (fixedAssets || []).map((a) => String(a.asset_code || a.code || '').trim().toUpperCase()).filter(Boolean)
    );
    const existingVoucherNoSet = new Set([
      ...(voucherVault || []).map((v) => String(v.voucher_no || '').trim().toUpperCase()),
      ...(allJournalEntries || []).map((j) => String(j.voucher_no || '').trim().toUpperCase()),
    ].filter(Boolean));
    const existingObAccountSet = new Set(
      (openingBalances?.accounts || []).map((a) => String(a.account_code || a.accountCode || '').trim())
    );
    const existingObInvSet = new Set(
      (openingBalances?.inventory || []).map((i) => `${i.station_code || ''}_${i.fuel_code || i.item_code || ''}`.toUpperCase())
    );
    const existingObPartnerSet = new Set(
      (openingBalances?.partners || []).map((p) => String(p.tax_code || p.partner_name || '').trim().toUpperCase())
    );

    const rows = [];
    const journalCandidateRows = [];
    let totalDebit = 0;
    let totalCredit = 0;

    rawDataRows.forEach((rawRow, offset) => {
      if (!Array.isArray(rawRow)) return;
      const hasAnyValue = rawRow.some((cell) => String(cell ?? '').trim() !== '');
      if (!hasAnyValue) return;

      // Bỏ qua dòng TỔNG CỘNG cuối báo cáo MISA/Smart Pro
      const firstNonEmpty = String(rawRow.find((c) => String(c ?? '').trim() !== '') || '').trim().toUpperCase();
      if (
        firstNonEmpty.startsWith('TỔNG') ||
        firstNonEmpty.startsWith('TONG CONG') ||
        firstNonEmpty.startsWith('CỘNG') ||
        firstNonEmpty.startsWith('TOTAL')
      ) {
        return;
      }

      const rowNum = hdrIdx + 2 + offset;
      const record = {};
      targetDef.fields.forEach((field) => {
        const colIdx = columnMapping[field.key];
        const rawVal = colIdx !== undefined && colIdx !== '' ? rawRow[Number(colIdx)] : '';
        if (field.type === 'money') {
          record[field.key] = parseCurrencyString(rawVal, { allowDecimal: false, allowNegative: true });
        } else if (field.type === 'decimal') {
          record[field.key] = parseCurrencyString(rawVal, { allowDecimal: true, maxDecimals: 3, allowNegative: false });
        } else if (field.type === 'number') {
          record[field.key] = parseCurrencyString(rawVal, { allowDecimal: false, allowNegative: false });
        } else if (field.type === 'date') {
          record[field.key] = normalizeImportDate(rawVal);
        } else {
          record[field.key] = String(rawVal ?? '').trim();
        }
      });

      if (selectedTargetId === 'JOURNAL_HISTORY') {
        journalCandidateRows.push({ rowNum, record });
        return;
      }

      const errors = [];
      let isDuplicate = false;

      if (selectedTargetId === 'PARTNERS') {
        if (!record.partner_name) errors.push('Thiếu Tên doanh nghiệp / đối tác');
        const tax = String(record.tax_code || '').trim();
        const nameUpper = String(record.partner_name || '').trim().toUpperCase();
        if ((tax && existingTaxSet.has(tax)) || (nameUpper && existingPartnerNameSet.has(nameUpper))) {
          isDuplicate = true;
        }
      } else if (selectedTargetId === 'ITEMS') {
        errors.push(...validateMissingRequiredAccountOrStation('ITEMS', record));
        if (record.item_code && existingItemCodeSet.has(record.item_code.toUpperCase())) {
          isDuplicate = true;
        }
      } else if (selectedTargetId === 'OPENING_ACCOUNTS') {
        if (!record.account_code) errors.push('Thiếu Số hiệu Tài khoản');
        if (record.opening_debit < 0 || record.opening_credit < 0) errors.push('Số dư không được âm');
        totalDebit += Number(record.opening_debit || 0);
        totalCredit += Number(record.opening_credit || 0);
        if (record.account_code && existingObAccountSet.has(record.account_code)) {
          isDuplicate = true;
        }
      } else if (selectedTargetId === 'OPENING_INVENTORY') {
        errors.push(...validateMissingRequiredAccountOrStation('OPENING_INVENTORY', record));
        if (!record.opening_value && record.opening_qty && record.unit_price) {
          record.opening_value = Math.round(record.opening_qty * record.unit_price);
        }
        const stCode = String(record.station_code || '').trim();
        const key = `${stCode}_${record.fuel_code || record.fuel_name}`.toUpperCase();
        if (stCode && existingObInvSet.has(key)) isDuplicate = true;
      } else if (selectedTargetId === 'OPENING_PARTNERS') {
        if (!record.partner_name) errors.push('Thiếu Tên đối tác');
        const key = String(record.tax_code || record.partner_name || '').trim().toUpperCase();
        if (key && existingObPartnerSet.has(key)) isDuplicate = true;
      } else if (selectedTargetId === 'FIXED_ASSETS') {
        errors.push(...validateMissingRequiredAccountOrStation('FIXED_ASSETS', record));
        if (record.asset_code && existingFaCodeSet.has(record.asset_code.toUpperCase())) {
          isDuplicate = true;
        }
      }

      rows.push({
        rowNum,
        record,
        errors,
        warnings: [],
        docStatus: errors.length === 0 ? 'POSTED' : 'DRAFT',
        isDuplicate,
        isPeriodLocked: false,
        isValid: errors.length === 0,
      });
    });

    if (selectedTargetId === 'JOURNAL_HISTORY') {
      const groupedResult = validateAndGroupJournalRows(journalCandidateRows, {
        accountingLockDate,
        existingEntries: allJournalEntries,
        existingVoucherNos: Array.from(existingVoucherNoSet),
      });
      const jRows = groupedResult.rows;
      const errorCount = jRows.filter((r) => !r.isValid).length;
      const duplicateCount = jRows.filter((r) => r.isValid && r.isDuplicate).length;
      const validCount = jRows.filter((r) => r.isValid).length;
      const warningCount = jRows.filter((r) => (r.warnings?.length || 0) > 0).length;

      return {
        rows: jRows,
        voucherGroups: groupedResult.voucherGroups,
        lockedRows: groupedResult.lockedRows,
        imbalancedVouchers: groupedResult.imbalancedVouchers,
        totalRows: jRows.length,
        validCount,
        duplicateCount,
        errorCount,
        warningCount,
        totalDebit: groupedResult.totalDebit,
        totalCredit: groupedResult.totalCredit,
        balanceDiff: groupedResult.balanceDiff,
        isBalanced: groupedResult.isBalanced,
        canExecute: jRows.length > 0 && errorCount === 0 && groupedResult.isBalanced,
      };
    }

    const errorCount = rows.filter((r) => !r.isValid).length;
    const duplicateCount = rows.filter((r) => r.isValid && r.isDuplicate).length;
    const validCount = rows.filter((r) => r.isValid).length;

    const needsBalanceCheck = selectedTargetId === 'OPENING_ACCOUNTS';
    const balanceDiff = Math.round(totalDebit - totalCredit);
    const isBalanced = !needsBalanceCheck || balanceDiff === 0;

    return {
      rows,
      voucherGroups: [],
      lockedRows: [],
      imbalancedVouchers: [],
      totalRows: rows.length,
      validCount,
      duplicateCount,
      errorCount,
      warningCount: 0,
      totalDebit: Math.round(totalDebit),
      totalCredit: Math.round(totalCredit),
      balanceDiff,
      isBalanced,
      canExecute: rows.length > 0 && errorCount === 0 && isBalanced,
    };
  }, [
    workbookData,
    selectedSheet,
    headerRowNumber,
    currentAoa,
    targetDef,
    columnMapping,
    selectedTargetId,
    partners,
    itemsCatalog,
    fixedAssets,
    voucherVault,
    allJournalEntries,
    openingBalances,
    accountingLockDate,
    stations,
  ]);

  const handleDownloadJsonBackup = async () => {
    if (isSupabaseMode()) {
      setImportError(
        'Chế độ Supabase (Production) khóa xuất sao lưu localStorage. Dữ liệu đã được sao lưu tự động trên Supabase PostgreSQL.'
      );
      return false;
    }
    try {
      const passphrase = backupPassphrase.trim();
      if (!passphrase) {
        setImportError('Vui lòng nhập mật khẩu mã hóa file sao lưu (>= 12 ký tự, gồm chữ hoa/thường/số/ký tự đặc biệt) trước khi nạp dữ liệu.');
        return false;
      }

      const rawMap = {};
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('hsp_erp_v29_') || key.startsWith('hsp_'))) {
          try {
            rawMap[key] = JSON.parse(localStorage.getItem(key));
          } catch {
            rawMap[key] = localStorage.getItem(key);
          }
        }
      }

      const encryptedPkg = await createEncryptedBackupPackage({
        rawStorageMap: rawMap,
        passphrase,
        companyId: userProfile?.company_id || systemConfig?.companyLegal?.taxCode || 'DEFAULT',
        actor: userProfile,
        auditWriter: async (evt) => {
          if (typeof logAuditEvent !== 'function') return { ok: false, error: 'Thiếu hàm ghi Audit Log' };
          await logAuditEvent({
            action: evt.action,
            action_name: 'Tải file Backup JSON mã hóa AES-GCM (SmartImportWizard)',
            module: 'SMART_IMPORT_WIZARD',
            details: `Sao lưu ${evt.record_count} bảng dữ liệu (đã loại token/session).`,
            is_sensitive: true,
          });
          return { ok: true };
        },
      });

      const slug = buildCompanyFileSlug(systemConfig?.companyLegal);
      const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(encryptedPkg, null, 2));
      const a = document.createElement('a');
      a.setAttribute('href', dataStr);
      a.setAttribute('download', `BACKUP_ENCRYPTED_${slug}_${getTodayVN()}.json`);
      document.body.appendChild(a);
      a.click();
      a.remove();
      return true;
    } catch (err) {
      console.error('Lỗi tự động sao lưu JSON:', err);
      setImportError(err?.message || 'Không thể mã hóa & tải sao lưu JSON.');
      return false;
    }
  };

  const handleExecuteImport = async () => {
    if (!dryRunResult || !dryRunResult.canExecute || isExecuting) return;
    setIsExecuting(true);
    setImportError('');

    try {
      if (autoBackupJson) {
        const backedUp = await handleDownloadJsonBackup();
        if (!backedUp) {
          setIsExecuting(false);
          return;
        }
      }

      let added = 0;
      let updated = 0;
      let skipped = 0;

      const validRows = dryRunResult.rows.filter((r) => r.isValid);

      if (selectedTargetId === 'PARTNERS') {
        validRows.forEach(({ record, isDuplicate }) => {
          if (isDuplicate && duplicateMode === 'SKIP') {
            skipped++;
            return;
          }
          const rawType = String(record.partner_type || '').toUpperCase();
          const roleType = rawType.includes('SUPP') || rawType.includes('NCC') || rawType.includes('331')
            ? 'SUPPLIER'
            : rawType.includes('BOTH')
            ? 'BOTH'
            : 'CUSTOMER';
          upsertPartnerByTaxCode(
            {
              tax_code: record.tax_code,
              name: record.partner_name,
              partner_code: record.partner_code,
              address: record.address,
              phone: record.phone,
              email: record.email,
              credit_limit: record.credit_limit,
              payment_term_days: record.payment_term_days || 15,
              opening_debit: record.opening_debit || 0,
              opening_credit: record.opening_credit || 0,
            },
            roleType
          );
          if (isDuplicate) updated++;
          else added++;
        });
      } else if (selectedTargetId === 'ITEMS') {
        validRows.forEach(({ record, isDuplicate }) => {
          const codeUpper = record.item_code.toUpperCase();
          if (isDuplicate) {
            if (duplicateMode === 'SKIP') {
              skipped++;
              return;
            }
            const existing = (itemsCatalog || []).find((i) => i.item_code?.toUpperCase() === codeUpper);
            if (existing && typeof updateItemCatalog === 'function') {
              updateItemCatalog(existing.id, {
                item_name: record.item_name,
                item_type: record.item_type || existing.item_type,
                item_group: record.item_group || existing.item_group,
                unit: record.unit || existing.unit,
                vat_rate: record.vat_rate || existing.vat_rate,
                env_tax_per_unit: record.env_tax_per_unit ?? existing.env_tax_per_unit,
                warehouse_account: record.warehouse_account || existing.warehouse_account,
                revenue_account: record.revenue_account || existing.revenue_account,
                expense_cogs_account: record.expense_cogs_account || existing.expense_cogs_account,
              });
              updated++;
            }
            return;
          }
          const res = addItemCatalog({
            item_code: codeUpper,
            item_name: record.item_name,
            item_type: record.item_type || 'HANG_HOA',
            item_group: record.item_group || 'Chung',
            unit: record.unit || 'Cái',
            vat_rate: String(record.vat_rate || '10'),
            env_tax_per_unit: Number(record.env_tax_per_unit || 0),
            warehouse_account: record.warehouse_account,
            revenue_account: record.revenue_account,
            expense_cogs_account: record.expense_cogs_account,
          });
          if (res?.success) added++;
          else skipped++;
        });
      } else if (selectedTargetId === 'OPENING_ACCOUNTS') {
        const currentAccounts = Array.isArray(openingBalances?.accounts) ? [...openingBalances.accounts] : [];
        const newAccountsList = duplicateMode === 'OVERWRITE' ? [] : [...currentAccounts];

        validRows.forEach(({ record }, idx) => {
          const accCode = String(record.account_code).trim();
          const existIdx = newAccountsList.findIndex(
            (a) => String(a.account_code || a.accountCode || '').trim() === accCode
          );
          const itemObj = {
            id: `ob-wiz-${Date.now()}-${idx}`,
            groupLabel: `Import ${idx + 1}`,
            account_code: accCode,
            account_name: record.account_name || `Tài khoản ${accCode}`,
            opening_debit: Number(record.opening_debit || 0),
            opening_credit: Number(record.opening_credit || 0),
            note: record.note || 'Import từ Smart Import Wizard',
          };
          if (existIdx !== -1) {
            if (duplicateMode === 'SKIP') {
              skipped++;
            } else {
              newAccountsList[existIdx] = { ...newAccountsList[existIdx], ...itemObj };
              updated++;
            }
          } else {
            newAccountsList.push(itemObj);
            added++;
          }
        });

        const saveRes = await updateOpeningBalancesPayload(
          {
            fiscalYear: openingBalances?.fiscalYear || 2026,
            accounts: newAccountsList,
            inventory: openingBalances?.inventory || [],
            partners: openingBalances?.partners || [],
          },
          userProfile
        );
        if (saveRes && saveRes.ok === false) {
          throw new Error(saveRes.error || 'Lỗi lưu Số dư tài khoản đầu kỳ lên Supabase.');
        }
      } else if (selectedTargetId === 'OPENING_INVENTORY') {
        const list = [...(openingBalances?.inventory || [])];
        validRows.forEach(({ record, isDuplicate }, idx) => {
          const stCode = String(record.station_code || '').trim();
          const itemKey = `${stCode}_${record.fuel_code || record.fuel_name}`.toUpperCase();
          const existIdx = list.findIndex(
            (x) => `${x.station_code || x.station_id || ''}_${x.fuel_code || x.item_code || x.fuel_name || ''}`.toUpperCase() === itemKey
          );
          if ((isDuplicate || existIdx !== -1) && duplicateMode === 'SKIP') {
            skipped++;
            return;
          }
          const qty = Number(record.opening_qty || 0);
          const price = Number(record.unit_price || 0);
          const val = Number(record.opening_value || Math.round(qty * price));
          const obj = {
            id: existIdx !== -1 ? list[existIdx].id : `inv-wiz-${Date.now()}-${idx}`,
            station_id: stCode,
            station_code: stCode,
            fuel_code: record.fuel_code || record.fuel_name,
            item_code: record.fuel_code || record.fuel_name,
            fuel_name: record.fuel_name || record.fuel_code,
            pump_tank: record.pump_tank || '',
            opening_qty: qty,
            unit_price: price || (qty > 0 ? Math.round(val / qty) : 0),
            opening_value: val,
          };
          if (existIdx !== -1) {
            list[existIdx] = { ...list[existIdx], ...obj };
            updated++;
          } else {
            list.push(obj);
            added++;
          }
        });
        const saveRes = await updateOpeningBalancesPayload(
          {
            fiscalYear: openingBalances?.fiscalYear || 2026,
            accounts: openingBalances?.accounts || [],
            inventory: list,
            partners: openingBalances?.partners || [],
          },
          userProfile
        );
        if (saveRes && saveRes.ok === false) {
          throw new Error(saveRes.error || 'Lỗi lưu Tồn kho đầu kỳ lên Supabase.');
        }
      } else if (selectedTargetId === 'OPENING_PARTNERS') {
        const list = [...(openingBalances?.partners || [])];
        validRows.forEach(({ record, isDuplicate }, idx) => {
          const key = String(record.tax_code || record.partner_name || '').trim().toUpperCase();
          const existIdx = list.findIndex(
            (p) => String(p.tax_code || p.partner_name || '').trim().toUpperCase() === key
          );
          if ((isDuplicate || existIdx !== -1) && duplicateMode === 'SKIP') {
            skipped++;
            return;
          }
          const rawType = String(record.partner_type || '').toUpperCase();
          const pType = rawType.includes('SUPP') || rawType.includes('NCC') || rawType.includes('331') ? 'SUPPLIER' : 'CUSTOMER';
          const pObj = {
            id: existIdx !== -1 ? list[existIdx].id : `pt-wiz-${Date.now()}-${idx}`,
            partner_type: pType,
            partner_id: record.tax_code || list[existIdx]?.partner_id || `pt-wiz-${idx + 1}`,
            partner_name: record.partner_name,
            tax_code: record.tax_code || '',
            opening_debit: Number(record.opening_debit || 0),
            opening_credit: Number(record.opening_credit || 0),
            note: record.note || 'Import từ Smart Import Wizard',
          };
          if (existIdx !== -1) {
            list[existIdx] = { ...list[existIdx], ...pObj };
            updated++;
          } else {
            list.push(pObj);
            added++;
          }
        });
        const saveRes = await updateOpeningBalancesPayload(
          {
            fiscalYear: openingBalances?.fiscalYear || 2026,
            accounts: openingBalances?.accounts || [],
            inventory: openingBalances?.inventory || [],
            partners: list,
          },
          userProfile
        );
        if (saveRes && saveRes.ok === false) {
          throw new Error(saveRes.error || 'Lỗi lưu Công nợ đầu kỳ lên Supabase.');
        }
      } else if (selectedTargetId === 'FIXED_ASSETS') {
        for (const { record, isDuplicate } of validRows) {
          if (isDuplicate) {
            if (duplicateMode === 'SKIP') {
              skipped++;
              continue;
            }
            if (typeof updateFixedAsset === 'function') {
              await updateFixedAsset(record.asset_code, {
                asset_name: record.asset_name,
                station_id: record.station_code,
                start_date: record.start_date || getTodayVN(),
                original_cost: Number(record.original_cost || 0),
                useful_months: Math.max(1, Number(record.useful_months || 60)),
                opening_accumulated: Number(record.opening_accumulated || 0),
                expense_account: record.expense_account,
              });
              updated++;
            }
            continue;
          }
          await addFixedAsset({
            code: record.asset_code,
            name: record.asset_name,
            station_id: record.station_code,
            start_date: record.start_date || getTodayVN(),
            original_cost: Number(record.original_cost || 0),
            useful_months: Math.max(1, Number(record.useful_months || 60)),
            opening_accumulated: Number(record.opening_accumulated || 0),
            expense_account: record.expense_account,
          });
          added++;
        }
      } else if (selectedTargetId === 'JOURNAL_HISTORY') {
        const nonLockedValidRows = validRows.filter((r) => !r.isPeriodLocked);
        const groups = (dryRunResult.voucherGroups || []).filter(
          (g) => !g.isPeriodLocked && g.rows.every((r) => r.isValid)
        );

        for (const grp of groups) {
          if (grp.isDuplicate && duplicateMode === 'SKIP') continue;
          const firstRec = grp.rows[0]?.record;
          if (!firstRec) continue;
          const vNo = grp.voucherNo;
          const vDate = firstRec.entry_date || getTodayVN();
          const vType = firstRec.voucher_type || (vNo.split('-')[0] || 'NVK').toUpperCase();

          await saveVoucherToVault(
            {
              voucher_no: vNo,
              voucher_type: vType,
              voucher_date: vDate,
              station_id: firstRec.station_code,
              partner_name: firstRec.partner_name || 'Đối tác',
              reason: firstRec.description,
              debit_account: firstRec.debit_account,
              credit_account: firstRec.credit_account,
              amount: grp.totalDebit,
              doc_status: grp.docStatus || 'DRAFT',
              source_ref_id: 'SMART_IMPORT_WIZARD',
            },
            userProfile
          );
        }

        if (typeof upsertSmartImportJournalBatch === 'function') {
          const batchSummary = await upsertSmartImportJournalBatch(nonLockedValidRows, {
            duplicateMode,
            accountingLockDate,
            sourceRefId: 'SMART_IMPORT_WIZARD',
          });
          added += batchSummary.added;
          updated += batchSummary.updated;
          skipped += batchSummary.skipped;
        } else {
          const fallbackRes = applyJournalUpsertBatch(allJournalEntries, nonLockedValidRows, {
            duplicateMode,
            accountingLockDate,
            sourceRefId: 'SMART_IMPORT_WIZARD',
          });
          for (const entry of fallbackRes.nextEntries.slice(0, fallbackRes.added)) {
            await addManualJournalEntry(entry);
          }
          added += fallbackRes.added;
          updated += fallbackRes.updated;
          skipped += fallbackRes.skipped;
        }
      }

      if (typeof logAuditEvent === 'function') {
        logAuditEvent({
          action: 'SMART_IMPORT_WIZARD',
          action_name: `Chuyển đổi dữ liệu: ${targetDef.label}`,
          module: 'SMART_IMPORT_WIZARD',
          doc_id: selectedTargetId,
          details: `Import từ file "${fileName}": Thêm mới ${added}, Cập nhật ${updated}, Bỏ qua ${skipped}.`,
          is_sensitive: true,
        });
      }

      setExecutionResult({ added, updated, skipped, totalProcessed: validRows.length });
      setStep(4);
    } catch (err) {
      setImportError(err?.message || 'Lỗi khi nạp dữ liệu vào hệ thống.');
    } finally {
      setIsExecuting(false);
    }
  };

  if (!isOpen) return null;

  const groupA = IMPORT_TARGETS.filter((t) => t.group === 'A');
  const groupB = IMPORT_TARGETS.filter((t) => t.group === 'B');
  const previewRows = dryRunResult
    ? onlyErrorsFilter
      ? dryRunResult.rows.filter((r) => !r.isValid)
      : dryRunResult.rows
    : [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#12232B]/40 p-3 sm:p-5">
      <div className="bg-[var(--surface)] rounded-[var(--radius-md)] w-full max-w-5xl max-h-[92vh] flex flex-col border border-[var(--line)] overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--line)] flex items-center justify-between gap-4 bg-[var(--surface-muted)]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center shrink-0">
              <i className="ph ph-magic-wand text-[16px] leading-none" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[16px] font-bold text-[var(--ink)] leading-6 truncate">
                Trợ lý Chuyển đổi Dữ liệu Đa năng (Excel / MISA / Smart Pro)
              </h2>
              <p className="text-[12px] leading-4 text-[var(--mute)]">
                Bước {step}/4 • Tự dò dòng tiêu đề, ghép cột và kiểm tra cân đối Nợ/Có trước khi ghi sổ
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-[var(--radius-md)] border border-[var(--line)] bg-[var(--surface)] text-[var(--mute)] hover:text-[var(--ink)] hover:border-[var(--line-strong)] flex items-center justify-center cursor-pointer shrink-0"
            aria-label="Đóng trình trợ lý"
          >
            <i className="ph ph-x text-[16px] leading-none" aria-hidden="true" />
          </button>
        </div>

        {/* Stepper */}
        <div className="px-5 py-2.5 bg-[var(--surface)] border-b border-[var(--line)] grid grid-cols-4 gap-2 text-[12px]">
          {[
            { num: 1, label: '1. Loại & File' },
            { num: 2, label: '2. Ghép cột' },
            { num: 3, label: '3. Kiểm lỗi' },
            { num: 4, label: '4. Kết quả' },
          ].map((s) => (
            <div
              key={s.num}
              className={`px-3 py-1.5 rounded-[var(--radius-sm)] text-center font-semibold border ${
                step === s.num
                  ? 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--teal)]'
                  : step > s.num
                  ? 'bg-[var(--ok-soft)] text-[var(--ok)] border-transparent'
                  : 'bg-[var(--surface-muted)] text-[var(--mute)] border-transparent'
              }`}
            >
              {s.label}
            </div>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {importError && (
            <div className="p-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)] text-[13px] font-medium text-[var(--flame)] flex items-center gap-2">
              <i className="ph ph-warning-circle text-[16px] shrink-0" aria-hidden="true" />
              <span>{importError}</span>
            </div>
          )}

          {/* BƯỚC 1 */}
          {step === 1 && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold text-[var(--mute)]">
                    Nhóm A — Chuyển đổi Cắt số dư (Cut-over)
                  </div>
                  <div className="space-y-1.5">
                    {groupA.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => handleSelectTarget(t.id)}
                        className={`w-full text-left px-3 py-2.5 rounded-[var(--radius-md)] border flex items-start gap-2.5 cursor-pointer ${
                          selectedTargetId === t.id
                            ? 'bg-[var(--teal-soft)] border-[var(--teal)] text-[var(--ink)]'
                            : 'bg-[var(--surface)] border-[var(--line)] hover:border-[var(--line-strong)] text-[var(--ink-2)]'
                        }`}
                      >
                        <span
                          className={`mt-1.5 w-2 h-2 rounded-[var(--radius-sm)] shrink-0 ${
                            selectedTargetId === t.id ? 'bg-[var(--teal)]' : 'bg-[var(--line-strong)]'
                          }`}
                        />
                        <div className="min-w-0">
                          <div className="text-[13px] font-semibold leading-5 text-[var(--ink)]">{t.label}</div>
                          <div className="text-[11px] leading-4 text-[var(--mute)] mt-0.5">{t.desc}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-4">
                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold text-[var(--mute)]">
                      Nhóm B — Nạp Lịch sử Chứng từ (Full History)
                    </div>
                    {groupB.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => handleSelectTarget(t.id)}
                        className={`w-full text-left px-3 py-2.5 rounded-[var(--radius-md)] border flex items-start gap-2.5 cursor-pointer ${
                          selectedTargetId === t.id
                            ? 'bg-[var(--teal-soft)] border-[var(--teal)] text-[var(--ink)]'
                            : 'bg-[var(--surface)] border-[var(--line)] hover:border-[var(--line-strong)] text-[var(--ink-2)]'
                        }`}
                      >
                        <span
                          className={`mt-1.5 w-2 h-2 rounded-[var(--radius-sm)] shrink-0 ${
                            selectedTargetId === t.id ? 'bg-[var(--teal)]' : 'bg-[var(--line-strong)]'
                          }`}
                        />
                        <div className="min-w-0">
                          <div className="text-[13px] font-semibold leading-5 text-[var(--ink)]">{t.label}</div>
                          <div className="text-[11px] leading-4 text-[var(--mute)] mt-0.5">{t.desc}</div>
                        </div>
                      </button>
                    ))}
                  </div>

                  {/* Khu vực Tải file & Tải mẫu */}
                  <div className="p-4 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--line)] space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold text-[var(--ink)]">
                        Tải lên file Excel / CSV (.xlsx, .xls, .csv)
                      </span>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon="ph-download-simple"
                        onClick={() =>
                          downloadTemplateByTargetId(selectedTargetId, systemConfig?.companyLegal, { stations })
                        }
                      >
                        Tải file mẫu chuẩn (.xlsx)
                      </Button>
                    </div>

                    <label
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => {
                        e.preventDefault();
                        const f = e.dataTransfer?.files?.[0];
                        if (f) handleFileUpload(f);
                      }}
                      className="block p-5 border border-dashed border-[var(--line-strong)] hover:border-[var(--teal)] rounded-[var(--radius-md)] bg-[var(--surface)] text-center cursor-pointer transition-colors"
                    >
                      <i className="ph ph-file-xls text-[28px] text-[var(--teal)] mb-1 inline-block" aria-hidden="true" />
                      <p className="text-[13px] font-semibold text-[var(--ink)]">
                        {fileName ? `Đã chọn: ${fileName}` : 'Kéo thả file vào đây hoặc bấm để chọn file từ máy'}
                      </p>
                      <p className="text-[11px] text-[var(--mute)] mt-0.5">
                        Hỗ trợ xuất trực tiếp từ MISA SME / AMIS, Smart Pro, HTKK và Excel tự kẻ
                      </p>
                      <input
                        type="file"
                        accept=".xlsx,.xls,.csv"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) handleFileUpload(f);
                          e.target.value = '';
                        }}
                        className="hidden"
                      />
                    </label>

                    {workbookData && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                        <div>
                          <label className="block erp-label mb-1">
                            Chọn Sheet dữ liệu
                          </label>
                          <select
                            value={selectedSheet}
                            onChange={(e) => handleSheetChange(e.target.value)}
                            className="erp-input w-full font-semibold"
                          >
                            {workbookData.sheetNames.map((s) => (
                              <option key={s} value={s}>
                                {s}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block erp-label mb-1">
                            Dòng tiêu đề cột (Tự dò: Dòng {headerRowNumber})
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={Math.max(1, currentAoa.length)}
                            value={headerRowNumber}
                            onChange={(e) => handleHeaderRowNumberChange(e.target.value)}
                            className="erp-input erp-mono w-full font-semibold"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* BƯỚC 2 */}
          {step === 2 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="erp-card-title">
                    Ghép cột dữ liệu ({targetDef.label})
                  </h3>
                  <p className="text-[12px] text-[var(--mute)]">
                    Sheet: <b>{selectedSheet}</b> • Dòng tiêu đề: <b>Dòng {headerRowNumber}</b>
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="md"
                  icon="ph-arrows-clockwise"
                  onClick={() => setColumnMapping(autoMapColumns(detectedHeaders, targetDef))}
                >
                  Tự động ghép lại
                </Button>
              </div>

              <div className="border border-[var(--line)] rounded-[var(--radius-md)] overflow-hidden bg-[var(--surface)]">
                <div className="erp-table-wrap">
                  <table className="erp-table">
                    <thead>
                      <tr>
                        <th>Trường dữ liệu của App</th>
                        <th>Cột tương ứng trong file Excel</th>
                        <th>Mẫu dữ liệu dòng đầu</th>
                      </tr>
                    </thead>
                    <tbody>
                      {targetDef.fields.map((field) => {
                        const mappedIdx = columnMapping[field.key];
                        const sampleVal =
                          mappedIdx !== undefined && mappedIdx !== ''
                            ? sampleFirstDataRow[Number(mappedIdx)]
                            : '';
                        return (
                          <tr key={field.key}>
                            <td className="font-semibold text-[var(--ink)]">
                              {field.label}
                              {field.required && <span className="text-[var(--flame)] ml-1">*</span>}
                            </td>
                            <td>
                              <select
                                value={mappedIdx !== undefined ? String(mappedIdx) : ''}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  setColumnMapping((prev) => ({
                                    ...prev,
                                    [field.key]: v === '' ? undefined : Number(v),
                                  }));
                                }}
                                className={`erp-input w-full ${
                                  field.required && mappedIdx === undefined
                                    ? 'border-[var(--flame)] bg-[var(--flame-soft)] text-[var(--flame)]'
                                    : ''
                                }`}
                              >
                                <option value="">-- Không ghép / Bỏ qua --</option>
                                {detectedHeaders.map((h, i) => (
                                  <option key={i} value={i}>
                                    Cột {i + 1}: {h}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="erp-mono text-[var(--ink-2)] truncate max-w-[220px]">
                              {String(sampleVal ?? '') || <span className="text-[var(--mute)]">(Trống)</span>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* BƯỚC 3 */}
          {step === 3 && dryRunResult && (
            <div className="space-y-4">
              {/* 4 Thẻ tóm tắt */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--line)]">
                  <div className="erp-label">Tổng số dòng</div>
                  <div className="erp-kpi-value mt-1">{dryRunResult.totalRows}</div>
                </div>
                <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--line)]">
                  <div className="erp-label">Dòng hợp lệ</div>
                  <div className="erp-kpi-value text-[var(--ok)] mt-1">{dryRunResult.validCount}</div>
                </div>
                <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--line)]">
                  <div className="erp-label">Trùng lặp dữ liệu</div>
                  <div className="erp-kpi-value text-[var(--fuel)] mt-1">{dryRunResult.duplicateCount}</div>
                </div>
                <div className={`p-3.5 rounded-[var(--radius-md)] border ${dryRunResult.errorCount > 0 ? 'bg-[var(--flame-soft)] border-[var(--flame)]' : 'bg-[var(--surface)] border-[var(--line)]'}`}>
                  <div className="erp-label">Lỗi cần sửa</div>
                  <div className={`erp-kpi-value mt-1 ${dryRunResult.errorCount > 0 ? 'text-[var(--flame)]' : 'text-[var(--mute)]'}`}>
                    {dryRunResult.errorCount}
                  </div>
                </div>
              </div>

              {/* Chốt chặn Cân đối Nợ = Có (cho CĐPS & Nhật ký chung từng chứng từ) */}
              {(selectedTargetId === 'OPENING_ACCOUNTS' || selectedTargetId === 'JOURNAL_HISTORY') && (
                <div className="space-y-2">
                  <div
                    className={`p-3.5 rounded-[var(--radius-md)] border flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[13px] ${
                      dryRunResult.isBalanced
                        ? 'bg-[var(--ok-soft)] border-[var(--ok)] text-[var(--ok)]'
                        : 'bg-[var(--flame-soft)] border-[var(--flame)] text-[var(--flame)]'
                    }`}
                  >
                    <div className="flex items-center gap-2 font-semibold">
                      <i
                        className={`ph text-[16px] ${
                          dryRunResult.isBalanced ? 'ph-check-circle' : 'ph-warning-octagon'
                        }`}
                        aria-hidden="true"
                      />
                      <span>
                        {dryRunResult.isBalanced
                          ? 'Cân bằng tuyệt đối: Tổng Nợ = Tổng Có từng chứng từ'
                          : `Lệch cân đối Nợ / Có${dryRunResult.imbalancedVouchers?.length ? ` (${dryRunResult.imbalancedVouchers.join(', ')})` : ''}: Chênh lệch ${Math.abs(dryRunResult.balanceDiff).toLocaleString('vi-VN')} ₫ — Khóa nút nạp dữ liệu.`}
                      </span>
                    </div>
                    <div className="erp-mono font-semibold tabular-nums">
                      Nợ: {dryRunResult.totalDebit.toLocaleString('vi-VN')} ₫ | Có: {dryRunResult.totalCredit.toLocaleString('vi-VN')} ₫
                    </div>
                  </div>
                  {dryRunResult.lockedRows?.length > 0 && (
                    <div className="p-3 rounded-[var(--radius-md)] bg-[var(--fuel-soft)] border border-[var(--line)] text-[12px] text-[var(--ink)] font-medium flex items-center gap-2">
                      <i className="ph ph-lock-simple text-[14px]" aria-hidden="true" />
                      <span>
                        Tách riêng {dryRunResult.lockedRows.length} dòng thuộc kỳ đã khóa sổ ({accountingLockDate}) vào hàng chờ KTT duyệt — bị chặn ghi sổ trực tiếp.
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Thanh điều khiển lọc lỗi & xử lý trùng + Auto Backup */}
              <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] overflow-hidden">
                <div className="px-3 py-2.5 border-b border-[var(--line)] flex flex-wrap items-center justify-between gap-3 text-[12px]">
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="inline-flex items-center gap-2 cursor-pointer font-semibold text-[var(--ink-2)]">
                      <input
                        type="checkbox"
                        checked={onlyErrorsFilter}
                        onChange={(e) => setOnlyErrorsFilter(e.target.checked)}
                      />
                      <span>Chỉ xem dòng lỗi ({dryRunResult.errorCount})</span>
                    </label>

                    <div className="flex items-center gap-2">
                      <span className="text-[var(--mute)] font-medium">Xử lý trùng lặp:</span>
                      <select
                        value={duplicateMode}
                        onChange={(e) => setDuplicateMode(e.target.value)}
                        className="erp-input font-semibold"
                      >
                        <option value="SKIP">Bỏ qua dòng trùng (An toàn)</option>
                        <option value="OVERWRITE">Cập nhật ghi đè</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <label className="inline-flex items-center gap-2 cursor-pointer font-semibold text-[var(--teal)]">
                      <input
                        type="checkbox"
                        checked={autoBackupJson}
                        onChange={(e) => setAutoBackupJson(e.target.checked)}
                      />
                      <span>Tự động tải file Backup JSON hiện tại trước khi nạp</span>
                    </label>
                    {autoBackupJson && (
                      <input
                        type="password"
                        value={backupPassphrase}
                        onChange={(e) => setBackupPassphrase(e.target.value)}
                        placeholder="Mật khẩu mã hóa (>= 12 ký tự)"
                        className="erp-input w-56"
                      />
                    )}
                  </div>
                </div>

                {/* Bảng Xem trước */}
                <div className="erp-table-wrap max-h-72">
                  <table className="erp-table">
                    <thead className="sticky top-0">
                      <tr>
                        <th>Dòng</th>
                        <th>Trạng thái</th>
                        {targetDef.fields.slice(0, 5).map((f) => (
                          <th key={f.key} className="whitespace-nowrap">
                            {f.label}
                          </th>
                        ))}
                        <th>Chi tiết kiểm tra</th>
                      </tr>
                    </thead>
                    <tbody>
                      {previewRows.slice(0, 100).map((item) => (
                        <tr key={item.rowNum} className={item.isValid ? '' : '!bg-[var(--flame-soft)]'}>
                          <td className="erp-mono text-[var(--mute)]">{item.rowNum}</td>
                          <td className="whitespace-nowrap">
                            {!item.isValid ? (
                              <Badge tone="flame" variant="soft">
                                Lỗi
                              </Badge>
                            ) : item.isDuplicate ? (
                              <Badge tone="fuel" variant="soft">
                                Trùng lặp
                              </Badge>
                            ) : (
                              <Badge tone="ok" variant="soft">
                                Hợp lệ
                              </Badge>
                            )}
                          </td>
                          {targetDef.fields.slice(0, 5).map((f) => {
                            const v = item.record[f.key];
                            const isMoney = f.type === 'money' || f.type === 'decimal';
                            return (
                              <td key={f.key} className={isMoney ? 'num font-semibold' : ''}>
                                {isMoney ? Number(v || 0).toLocaleString('vi-VN') : String(v ?? '')}
                              </td>
                            );
                          })}
                          <td className="text-[12px]">
                            {item.errors.length > 0 ? (
                              <span className="text-[var(--flame)] font-medium">{item.errors.join('; ')}</span>
                            ) : item.isDuplicate ? (
                              <span className="text-[var(--ink-2)]">
                                {duplicateMode === 'SKIP' ? 'Sẽ bỏ qua dòng này' : 'Sẽ cập nhật ghi đè'}
                              </span>
                            ) : (
                              <span className="text-[var(--ok)]">Sẵn sàng nạp</span>
                            )}
                          </td>
                        </tr>
                      ))}
                      {previewRows.length === 0 && (
                        <tr>
                          <td colSpan={8} className="p-6 text-center text-[var(--mute)]">
                            Không có dòng dữ liệu nào phù hợp bộ lọc.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* BƯỚC 4: KẾT QUẢ */}
          {step === 4 && executionResult && (
            <div className="py-6 text-center space-y-5 max-w-lg mx-auto">
              <div className="w-12 h-12 rounded-[var(--radius-md)] bg-[var(--ok-soft)] text-[var(--ok)] flex items-center justify-center mx-auto">
                <i className="ph ph-check-circle text-[28px]" aria-hidden="true" />
              </div>
              <div>
                <h3 className="text-[18px] font-bold text-[var(--ink)]">
                  Đã chuyển đổi dữ liệu thành công
                </h3>
                <p className="text-[12px] text-[var(--mute)] mt-1">
                  Đợt import <b>{targetDef.label}</b> đã được ghi nhận vào Nhật ký hệ thống (AuditLogs).
                </p>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--line)]">
                  <div className="erp-label">Thêm mới</div>
                  <div className="erp-kpi-value text-[var(--ok)] mt-1">{executionResult.added}</div>
                </div>
                <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--line)]">
                  <div className="erp-label">Cập nhật</div>
                  <div className="erp-kpi-value text-[var(--teal)] mt-1">{executionResult.updated}</div>
                </div>
                <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--surface)] border border-[var(--line)]">
                  <div className="erp-label">Bỏ qua</div>
                  <div className="erp-kpi-value text-[var(--ink-2)] mt-1">{executionResult.skipped}</div>
                </div>
              </div>

              <div className="flex items-center justify-center gap-2 pt-2">
                {typeof onNavigateTab === 'function' && targetDef.routeTab && (
                  <Button
                    variant="primary"
                    size="lg"
                    icon="ph-arrow-right"
                    onClick={() => {
                      onNavigateTab(targetDef.routeTab);
                      onClose();
                    }}
                  >
                    Đi tới phân hệ kiểm tra
                  </Button>
                )}
                <Button variant="secondary" size="lg" onClick={onClose}>
                  Đóng trợ lý
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Footer Buttons */}
        {step < 4 && (
          <div className="px-5 py-3 border-t border-[var(--line)] bg-[var(--surface-muted)] flex items-center justify-between gap-3">
            <div>
              {step > 1 && (
                <Button
                  variant="secondary"
                  size="lg"
                  icon="ph-arrow-left"
                  onClick={() => setStep((s) => Math.max(1, s - 1))}
                >
                  Quay lại
                </Button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <Button variant="secondary" size="lg" onClick={onClose}>
                Hủy
              </Button>

              {step === 1 && (
                <Button
                  variant="primary"
                  size="lg"
                  icon="ph-arrow-right"
                  disabled={!workbookData}
                  onClick={() => setStep(2)}
                >
                  Tiếp tục: Ghép cột
                </Button>
              )}

              {step === 2 && (
                <Button
                  variant="primary"
                  size="lg"
                  icon="ph-arrow-right"
                  onClick={() => setStep(3)}
                >
                  Kiểm tra & Xem trước
                </Button>
              )}

              {step === 3 && (
                <Button
                  variant="primary"
                  size="lg"
                  icon={isExecuting ? 'ph-spinner' : 'ph-check-circle'}
                  disabled={!dryRunResult?.canExecute || isExecuting}
                  onClick={handleExecuteImport}
                >
                  {isExecuting
                    ? 'Đang nạp dữ liệu...'
                    : `Xác nhận Nạp (${dryRunResult?.validCount || 0} dòng)`}
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
