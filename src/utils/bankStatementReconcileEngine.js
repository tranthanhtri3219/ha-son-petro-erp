/**
 * bankStatementReconcileEngine.js
 * Bộ máy đọc sao kê ngân hàng đa định dạng (.xlsx, .xls, .csv) cho Shinhan Bank, ACB, MB Bank, VCB, BIDV, TCB & mẫu ERP
 * Tự động dò dòng tiêu đề, tách Thu/Chi, đối chiếu NCC (331), KH B2B (131), Khách lẻ QR/POS (131 KHACH_LE),
 * phát hiện chuyển tiền nội bộ và chống ghi sổ trùng theo Thông tư 99/2025/TT-BTC.
 */

import * as XLSX from 'xlsx';
import { getTodayVN } from './vnDate.js';

// Mẫu 14 giao dịch chuẩn dùng cho môi trường test / tải mẫu nhanh
export const STANDARD_TEST_BANK_STATEMENTS = [
  {
    stt: 1,
    date: '2026-11-12',
    refNo: 'ACB-20261112-001',
    bankAccount: '1121.ACB',
    counterparty: 'NGÂN HÀNG ACB - QR PAY',
    description: 'Tien QR ban le CH01 ngay 12/11 qua cong VNPAY/VietQR',
    outflow: 0,
    inflow: 150000000,
    balance: 950000000,
    hintContra: '131',
  },
  {
    stt: 2,
    date: '2026-11-15',
    refNo: 'ACB-20261115-002',
    bankAccount: '1121.ACB',
    counterparty: 'NGÂN HÀNG ACB - QR PAY',
    description: 'Tien QR ban le CH02 ngay 15/11 qua cong VNPAY/VietQR',
    outflow: 0,
    inflow: 200000000,
    balance: 1150000000,
    hintContra: '131',
  },
  {
    stt: 3,
    date: '2026-11-18',
    refNo: 'ACB-20261118-003',
    bankAccount: '1121.ACB',
    counterparty: 'LE TRONG HUNG - CHT TRAM 01',
    description: 'CHT CH01 Le Trong Hung nop tien mat ca ban hang HSP-CH01',
    outflow: 0,
    inflow: 280000000,
    balance: 1430000000,
    hintContra: '1111',
  },
  {
    stt: 4,
    date: '2026-11-18',
    refNo: 'ACB-20261118-004',
    bankAccount: '1121.ACB',
    counterparty: 'NGUYEN VAN NAM - CHT TRAM 02',
    description: 'CHT CH02 Nguyen Van Nam nop tien mat ca ban hang HSP-CH02',
    outflow: 0,
    inflow: 380000000,
    balance: 1810000000,
    hintContra: '1111',
  },
  {
    stt: 5,
    date: '2026-11-18',
    refNo: 'ACB-20261118-005',
    bankAccount: '1121.ACB',
    counterparty: 'CTY TNHH VT THANH PHAT',
    description: 'Cty VT Thanh Phat MST 0301111111 CK thanh toan cong no tien xang dau',
    outflow: 0,
    inflow: 150000000,
    balance: 1960000000,
    hintContra: '131',
  },
  {
    stt: 6,
    date: '2026-11-18',
    refNo: 'ACB-20261118-006',
    bankAccount: '1121.ACB',
    counterparty: 'ACB POS SETTLEMENT',
    description: 'Thanh toan giao dich may POS quet the khach hang cac tram',
    outflow: 0,
    inflow: 30000000,
    balance: 1990000000,
    hintContra: '131',
  },
  {
    stt: 7,
    date: '2026-11-18',
    refNo: 'ACB-20261118-007',
    bankAccount: '1121.ACB',
    counterparty: 'PETROLIMEX KV2',
    description: 'UNC thanh toan tien xang dau Petrolimex KV2 theo HD 1C26TPL',
    outflow: 1000000000,
    inflow: 0,
    balance: 990000000,
    hintContra: '331',
  },
  {
    stt: 8,
    date: '2026-11-18',
    refNo: 'ACB-20261118-008',
    bankAccount: '1121.ACB',
    counterparty: 'NGAN HANG TMCP A CHAU (ACB)',
    description: 'THU NO GOC KHE UOC VAY ACB KUNN-ACB-2026-01',
    outflow: 20000000,
    inflow: 0,
    balance: 970000000,
    hintContra: '341',
  },
  {
    stt: 9,
    date: '2026-11-18',
    refNo: 'ACB-20261118-009',
    bankAccount: '1121.ACB',
    counterparty: 'NGAN HANG TMCP A CHAU (ACB)',
    description: 'THU LAI VAY THANG 11 KHE UOC VAY ACB',
    outflow: 1500000,
    inflow: 0,
    balance: 968500000,
    hintContra: '635',
  },
  {
    stt: 10,
    date: '2026-11-25',
    refNo: 'ACB-20261125-010',
    bankAccount: '1121.ACB',
    counterparty: 'CTY DIEN LUC HOC MON',
    description: 'TT tien dien nuoc T11 tram HSP-CH01 theo HD 0018590',
    outflow: 4400000,
    inflow: 0,
    balance: 964100000,
    hintContra: '331',
  },
  {
    stt: 11,
    date: '2026-11-25',
    refNo: 'ACB-20261125-011',
    bankAccount: '1121.ACB',
    counterparty: 'CTY DIEN LUC BINH PHU',
    description: 'TT tien dien nuoc T11 tram HSP-CH02 theo HD 0018591',
    outflow: 3300000,
    inflow: 0,
    balance: 960800000,
    hintContra: '331',
  },
  {
    stt: 12,
    date: '2026-11-25',
    refNo: 'ACB-20261125-012',
    bankAccount: '1121.ACB',
    counterparty: 'CTY PHAN MEM & TOA NHA SAI GON',
    description: 'TT tien thue VP va phan mem ERP T11 theo HD 0009230',
    outflow: 11000000,
    inflow: 0,
    balance: 949800000,
    hintContra: '331',
  },
  {
    stt: 13,
    date: '2026-11-28',
    refNo: 'ACB-20261128-013',
    bankAccount: '1121.ACB',
    counterparty: 'CAN BO NHAN VIEN CONG TY',
    description: '#UNC-LUONG Chi tra tien luong thang 11/2026 chuyen khoan qua ACB',
    outflow: 33979500,
    inflow: 0,
    balance: 915820500,
    hintContra: '334',
  },
  {
    stt: 14,
    date: '2026-11-28',
    refNo: 'ACB-20261128-014',
    bankAccount: '1121.ACB',
    counterparty: 'KHO BAC NHA NUOC TP.HCM',
    description: 'Nop BHXH-BHYT-BHTN thang 11/2026 theo thong bao co quan BHXH',
    outflow: 12160000,
    inflow: 0,
    balance: 903660500,
    hintContra: '3383',
  },
];

// ============================================================================
// 1. CHUẨN HÓA CHUỖI, NGÀY, SỐ TIỀN
// ============================================================================

export function normalizeBankText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'D')
    .toUpperCase()
    .replace(/[^A-Z0-9\s./-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOP_ORG_WORDS = new Set([
  'CONG', 'TY', 'CTY', 'TNHH', 'MTV', 'CP', 'CO', 'PHAN', 'TRACH', 'NHIEM', 'HUU', 'HAN',
  'MOT', 'THANH', 'VIEN', 'DOANH', 'NGHIEP', 'TU', 'NHAN', 'DNTN', 'THUONG', 'MAI', 'DICH',
  'VU', 'SAN', 'XUAT', 'XAY', 'DUNG', 'VAN', 'TAI', 'TM', 'DV', 'SX', 'XD', 'VT', 'TMDV',
  'CHI', 'NHANH', 'CN', 'VP', 'DAI', 'DIEN', 'VN', 'THE', 'VA',
  'AND', 'LTD', 'JSC', 'CORP', 'COMPANY', 'LIMITED', 'BANK', 'NGAN', 'HANG', 'TMCP',
  'DAU', 'TU', 'PHAT', 'TRIEN', 'KINH', 'DOANH', 'TONG', 'CUA', 'TRAM', 'XANG', 'DAU',
  'GIAM', 'DOC', 'CO', 'DONG', 'HOP', 'TAC', 'KD',
]);

// Từ phổ thông (họ người Việt, địa danh, cơ quan chung) — KHÔNG được phép tự mình đủ điểm khớp đối tác
const GENERIC_PLACE_OR_SURNAME_WORDS = new Set([
  'NGUYEN', 'TRAN', 'LE', 'PHAM', 'HOANG', 'PHAN', 'VU', 'VO', 'DANG', 'BUI', 'DO', 'HO', 'NGO', 'DUONG', 'LY', 'TRINH', 'HA', 'THI', 'MINH', 'VAN',
  'XUYEN', 'MOC', 'TRAM', 'HOA', 'HOI', 'BINH', 'CHAU', 'BA', 'RIA', 'VUNG', 'TAU', 'DONG', 'NAI', 'SAI', 'GON', 'HCM', 'TPHCM', 'LONG', 'AN', 'PHU', 'MY',
  'XA', 'PHUONG', 'HUYEN', 'TINH', 'KHU', 'VUC', 'PHONG', 'GIAO', 'DICH', 'TRUNG', 'TAM', 'MUA', 'SAM', 'NHAN', 'DAN', 'VIET', 'NAM',
]);

function expandGovAbbreviations(normStr = '') {
  return String(normStr || '')
    .replace(/\bHOI DONG NHAN DAN\b/g, 'HDND')
    .replace(/\bUY BAN NHAN DAN\b/g, 'UBND')
    .replace(/\bTRUNG TAM Y TE\b/g, 'TTYT')
    .replace(/\bTRAM Y TE\b/g, 'TYT')
    .replace(/\bPHONG GIAO DICH\b/g, 'PGD')
    .replace(/\bNGAN HANG CHINH SACH XA HOI\b/g, 'NHCSXH')
    .replace(/\bHOP TAC XA\b/g, 'HTX')
    .replace(/\bNHA BE\b/g, 'NHABE')
    .replace(/\bPIACOMSB\b/g, 'PIACOM')
    .replace(/\bTH\s+VTHONG\s+PETROLIMEX\b/g, 'PIACOM TIN HOC VIEN THONG PETROLIMEX');
}

function extractDistinctiveTokens(orgName) {
  let norm = expandGovAbbreviations(normalizeBankText(orgName).replace(/[./()-]/g, ' '));
  // Chỉ loại cụm từ "VAN PHONG", "VIET NAM", không loại chữ "PHONG" (Cao Phong) hay "VIET" (Toàn Việt) đứng riêng
  norm = norm.replace(/\bVAN PHONG\b/g, ' ').replace(/\bVIET NAM\b/g, ' ');
  return Array.from(
    new Set(
      norm
        .split(/\s+/)
        .filter((tok) => tok.length >= 2 && !STOP_ORG_WORDS.has(tok) && !/^\d+$/.test(tok))
    )
  );
}

/**
 * Phân tích số tiền chuẩn cho cả format Việt Nam (1.500.000 hoặc 1.500.000,00)
 * và format quốc tế (1,500,000 hoặc 1,500,000.00), hỗ trợ số âm và dấu ngoặc kế toán (1,500,000).
 */
export function parseCleanNumber(val) {
  if (val === undefined || val === null || val === '') return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;

  let str = String(val).trim();
  if (!str || str === '-' || str === '--') return 0;

  let isNegative = false;
  if (str.startsWith('(') && str.endsWith(')')) {
    isNegative = true;
    str = str.slice(1, -1).trim();
  }
  if (str.startsWith('-')) {
    isNegative = true;
    str = str.slice(1).trim();
  } else if (str.startsWith('+')) {
    str = str.slice(1).trim();
  }

  // Loại bỏ đơn vị tiền tệ và khoảng trắng
  str = str.replace(/VND|VNĐ|₫|\s/gi, '');
  if (!str) return 0;

  const hasDot = str.includes('.');
  const hasComma = str.includes(',');

  if (hasDot && hasComma) {
    // Dấu xuất hiện sau cùng là dấu thập phân
    if (str.lastIndexOf(',') > str.lastIndexOf('.')) {
      str = str.replace(/\./g, '').replace(',', '.');
    } else {
      str = str.replace(/,/g, '');
    }
  } else if (hasComma) {
    // Nếu có đúng 1 dấu phẩy và sau nó là 1–2 chữ số (vd: 150000,50) -> thập phân; ngược lại là phân cách nghìn
    const parts = str.split(',');
    if (parts.length === 2 && parts[1].length <= 2) {
      str = `${parts[0]}.${parts[1]}`;
    } else {
      str = str.replace(/,/g, '');
    }
  } else if (hasDot) {
    const parts = str.split('.');
    if (parts.length === 2 && parts[1].length <= 2) {
      // thập phân (vd: 150000.00)
    } else {
      // phân cách nghìn kiểu VN (vd: 1.500.000)
      str = str.replace(/\./g, '');
    }
  }

  const num = Number(str);
  if (!Number.isFinite(num)) return 0;
  return isNegative ? -Math.abs(num) : num;
}

/**
 * Chuẩn hóa ngày giao dịch về YYYY-MM-DD (hỗ trợ JS Date, Excel serial, DD/MM/YYYY, DD/MM/YYYY HH:mm:ss, DD-MM-YYYY, YYYY-MM-DD)
 */
export function parseCleanDate(val) {
  if (!val && val !== 0) return '';

  if (val instanceof Date && !isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // Excel serial date (thường từ năm 2000 trở lên: 36526 -> 73050)
  if (typeof val === 'number' && val > 30000 && val < 80000) {
    const utcDays = Math.floor(val - 25569);
    const dt = new Date(utcDays * 86400 * 1000);
    if (!isNaN(dt.getTime())) {
      const y = dt.getUTCFullYear();
      const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
      const d = String(dt.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
  }

  const raw = String(val).trim();
  if (!raw) return '';

  // Lấy phần ngày (bỏ phần giờ nếu có, vd "15/01/2026 08:32:10" hoặc "2026-01-15T08:00:00")
  const datePart = raw.split(/[\sT]/)[0];

  // YYYY-MM-DD hoặc YYYY/MM/DD
  let m = datePart.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) {
    return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }

  // DD/MM/YYYY hoặc DD-MM-YYYY hoặc DD.MM.YYYY
  m = datePart.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) {
    const d = Number(m[1]);
    const mo = Number(m[2]);
    // Phòng trường hợp MM/DD/YYYY nếu số thứ 2 > 12
    if (mo > 12 && d <= 12) {
      return `${m[3]}-${String(d).padStart(2, '0')}-${String(mo).padStart(2, '0')}`;
    }
    return `${m[3]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  // DD/MM/YY
  m = datePart.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/);
  if (m) {
    return `20${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }

  return '';
}

// ============================================================================
// 2. NHẬN DIỆN NGÂN HÀNG & TỰ ĐỘNG DÒ DÒNG TIÊU ĐỀ (SHINHAN, ACB, MB, VCB, BIDV, TCB)
// ============================================================================

const SEQUENCE_HEADER_RE = /^(STT|NO\.?|SEQ\.?|INDEX|TT|#)$/i;

const HEADER_SYNONYMS = {
  date: [
    'NGAY GIAO DICH', 'NGAY GD', 'NGAY HIEU LUC', 'NGAY HACH TOAN', 'NGAY CHUNG TU',
    'NGAY GIA TRI', 'NGAY', 'NGAY_GD', 'TRANSACTION DATE', 'TRANS DATE', 'TRANS. DATE',
    'TR. DATE', 'TR DATE', 'TRAN DATE', 'VALUE DATE', 'POSTING DATE', 'BOOKING DATE',
    'TX DATE', 'DATE', 'TRADING DATE', 'EFFECTIVE DATE',
  ],
  refNo: [
    'MA THAM CHIEU', 'SO THAM CHIEU', 'MA GIAO DICH', 'SO GIAO DICH', 'SO GD', 'SO BUT TOAN',
    'SO CHUNG TU', 'MA BUT TOAN', 'BUT TOAN', 'MA DOI CHIEU', 'REF NO', 'REF. NO', 'REFNO', 'REF',
    'REFERENCE NO', 'REFERENCE NUMBER', 'REFERENCE', 'TRANSACTION ID', 'TRANS ID', 'TR. NO',
    'TRX SEQ', 'DOC NO', 'DOCUMENT NO', 'FT', 'TRACE NO', 'MADOICHIEU', 'MATHAMCHIEU', 'SOGD',
  ],
  counterparty: [
    'DON VI THU HUONG/DON VI CHUYEN', 'DON VI THU HUONG', 'DON VI CHUYEN',
    'DOI TAC / NGUOI NOP - NHAN', 'DOI TAC', 'NGUOI NOP - NHAN', 'NGUOI NOP / NHAN',
    'NGUOI THU HUONG', 'TEN NGUOI THU HUONG', 'BEN THU HUONG', 'NGUOI CHUYEN',
    'TEN NGUOI CHUYEN', 'TEN DOI TAC', 'TEN TAI KHOAN DOI UNG', 'TEN TK DOI UNG',
    'TAI KHOAN DOI UNG', 'NGAN HANG DOI UNG', 'TEN NGUOI GUI', 'TEN NGUOI NHAN',
    'DOI TUONG', 'COUNTERPARTY', 'BENEFICIARY', 'BENEFICIARY NAME', 'REMITTER',
    'PAYEE', 'NAME OF CREDITOR', 'CREDITOR',
    'SENDER', 'RECEIVER', 'SENDER/RECEIVER', 'ACCOUNT NAME', 'DOITAC', 'NGUOI NHAN', 'NGUOI NOP',
  ],
  description: [
    'NOI DUNG / DIEN GIAI', 'NOI DUNG GIAO DICH', 'NOI DUNG CHUYEN KHOAN', 'NOI DUNG CHUYEN TIEN',
    'NOI DUNG CK', 'NOI DUNG THANH TOAN', 'NOI DUNG', 'DIEN GIAI', 'MO TA GIAO DICH', 'MO TA',
    'CHI TIET GIAO DICH', 'CHI TIET', 'THONG TIN GIAO DICH', 'THONG TIN BO SUNG', 'GHI CHU',
    'LY DO', 'DIENGIAI', 'TRANSACTION DETAILS', 'TRANSACTION DETAIL', 'TRANSACTION DESCRIPTION',
    'TRANSACTION CONTENT', 'TRANSACTION REMARK', 'TR. DETAIL', 'TR DETAIL', 'TR. CONTENT',
    'DESCRIPTION/REMARK', 'DESCRIPTION', 'DETAILS', 'DETAIL', 'REMARK', 'REMARKS', 'MEMO',
    'SUMMARY', 'BRIEF', 'CONTENTS', 'CONTENT', 'NARRATIVE', 'NARRATION', 'PARTICULARS',
    'EXPLANATION', 'PAYMENT DETAILS', 'NOTES', 'NOTE',
  ],
  outflow: [
    'GHI NO (TIEN RA)', 'SO TIEN GHI NO', 'PHAT SINH NO', 'GHI NO', 'TIEN RA',
    'SO TIEN NO', 'SO TIEN RUT', 'RUT TIEN', 'CHI RA', 'PHAT SINH CHI', 'CHI',
    'GHI_NO', 'WITHDRAWAL', 'WITHDRAW', 'WITHDRAWAL AMOUNT', 'DEBIT AMOUNT',
    'DEBIT', 'DR AMOUNT', 'DR', 'OUTFLOW', 'PAYMENT', 'PAY OUT', 'PAYOUT', 'PAID OUT',
  ],
  inflow: [
    'GHI CO (TIEN VAO)', 'SO TIEN GHI CO', 'PHAT SINH CO', 'GHI CO', 'TIEN VAO',
    'SO TIEN CO', 'SO TIEN GUI', 'GUI TIEN', 'THU VAO', 'PHAT SINH THU', 'THU',
    'GHI_CO', 'DEPOSIT', 'DEPOSIT AMOUNT', 'CREDIT AMOUNT', 'CREDIT',
    'CR AMOUNT', 'CR', 'INFLOW', 'RECEIPT', 'PAY IN', 'PAID IN',
  ],
  amount: [
    'SO TIEN GIAO DICH', 'SO TIEN', 'SOTIEN', 'PHAT SINH', 'AMOUNT', 'TRANSACTION AMOUNT',
  ],
  type: [
    'LOAI GIAO DICH', 'LOAI GD', 'LOAI', 'DR/CR', 'CR/DR', 'D/C', 'DEBIT/CREDIT', 'TYPE',
  ],
  balance: [
    'SO DU (VND)', 'SO DU SAU GD', 'SO DU SAU GIAO DICH', 'SO DU CUOI', 'SO DU', 'SODU',
    'RUNNING BALANCE', 'CLOSING BALANCE', 'CURRENT BALANCE', 'AFTER BALANCE', 'BALANCE',
  ],
  hintContra: [
    'TK DOI UNG GOI Y', 'TK DOI UNG', 'TAI KHOAN DOI UNG KE TOAN', 'TK_DOI_UNG', 'DOI UNG',
  ],
};

function matchHeaderKey(cellText) {
  const rawTrim = String(cellText || '').trim();
  if (!rawTrim || rawTrim.length > 70) return null;

  // Bỏ qua tuyệt đối các cột số thứ tự (STT, No., No, Seq, #) để không bao giờ nhận nhầm là Ghi Nợ
  if (SEQUENCE_HEADER_RE.test(rawTrim)) return null;

  // Chỉ nhận 1 chữ đơn "Nợ" / "Có" khi chuỗi gốc có dấu tiếng Việt thực sự
  if (/^nợ(\s*\(.*\))?$/i.test(rawTrim)) return 'outflow';
  if (/^có(\s*\(.*\))?$/i.test(rawTrim)) return 'inflow';

  const norm = normalizeBankText(rawTrim);
  if (!norm || norm.length > 65) return null;

  // Ưu tiên khớp chính xác trước
  for (const [field, list] of Object.entries(HEADER_SYNONYMS)) {
    if (list.includes(norm)) return field;
  }
  // Khớp chứa từ khóa (từ khóa đủ dài >= 4 ký tự để tránh nhận nhầm)
  for (const [field, list] of Object.entries(HEADER_SYNONYMS)) {
    for (const kw of list) {
      if (kw.length >= 4 && norm.includes(kw)) {
        if (field === 'hintContra' && norm.includes('TAI KHOAN DOI UNG') && !norm.includes('KE TOAN')) continue;
        if (field === 'date' && (norm.includes('TU NGAY') || norm.includes('DEN NGAY'))) continue;
        if (field === 'refNo' && (norm.includes('ACCOUNT NO') || norm.includes('SO TAI KHOAN') || norm.includes('SO TK'))) continue;
        return field;
      }
    }
  }
  return null;
}

export function detectBankFromText(text) {
  const norm = normalizeBankText(text);
  if (norm.includes('SHINHAN')) return { code: 'SHINHAN', accountCode: '1121.SHINHAN', label: 'Shinhan Bank' };
  if (norm.includes('A CHAU') || /\bACB\b/.test(norm)) return { code: 'ACB', accountCode: '1121.ACB', label: 'Ngân hàng ACB' };
  if (norm.includes('QUAN DOI') || norm.includes('MBBANK') || /\bMB\b/.test(norm) || norm.includes('MB BANK')) {
    return { code: 'MB', accountCode: '1121.MB', label: 'MB Bank' };
  }
  if (norm.includes('VIETCOMBANK') || norm.includes('NGOAI THUONG') || /\bVCB\b/.test(norm)) {
    return { code: 'VCB', accountCode: '1121.VCB', label: 'Vietcombank' };
  }
  if (norm.includes('BIDV') || norm.includes('DAU TU VA PHAT TRIEN')) {
    return { code: 'BIDV', accountCode: '1121.BIDV', label: 'BIDV' };
  }
  if (norm.includes('TECHCOMBANK') || norm.includes('KY THUONG') || /\bTCB\b/.test(norm)) {
    return { code: 'TCB', accountCode: '1121.TCB', label: 'Techcombank' };
  }
  return null;
}

function detectHeaderLayout(matrix) {
  const maxScan = Math.min(matrix.length, 40);
  let best = { score: 0, headerIdx: -1, dataStartIdx: 1, colMap: {} };

  for (let r = 0; r < maxScan; r++) {
    const row = Array.isArray(matrix[r]) ? matrix[r] : [];
    const nextRow = Array.isArray(matrix[r + 1]) ? matrix[r + 1] : [];

    // Xây dựng ánh xạ cột cho dòng r
    const buildMap = (mergeNext) => {
      const colMap = {};
      const width = Math.max(row.length, mergeNext ? nextRow.length : 0);
      for (let c = 0; c < width; c++) {
        const topVal = String(row[c] ?? '').trim();
        const subVal = mergeNext ? String(nextRow[c] ?? '').trim() : '';
        const combined = subVal && subVal !== topVal ? `${topVal} ${subVal}`.trim() : topVal;
        const field = (subVal && matchHeaderKey(subVal)) || matchHeaderKey(combined) || matchHeaderKey(topVal);
        if (field && colMap[field] === undefined) {
          colMap[field] = c;
        }
      }
      return colMap;
    };

    const mapSingle = buildMap(false);
    const scoreOf = (m) => {
      let s = 0;
      if (m.date !== undefined) s += 3;
      if (m.description !== undefined) s += 3;
      if (m.outflow !== undefined) s += 2;
      if (m.inflow !== undefined) s += 2;
      if (m.amount !== undefined) s += 2;
      if (m.balance !== undefined) s += 1;
      if (m.refNo !== undefined) s += 1;
      if (m.counterparty !== undefined) s += 1;
      return s;
    };

    let sSingle = scoreOf(mapSingle);
    if (sSingle > best.score) {
      best = { score: sSingle, headerIdx: r, dataStartIdx: r + 1, colMap: mapSingle };
    }

    // Kiểm tra trường hợp header 2 dòng gộp (rất hay gặp ở ACB / MB / Shinhan: "Phát sinh" -> "Nợ" | "Có")
    if (r + 1 < maxScan) {
      const nextDateVal = mapSingle.date !== undefined ? parseCleanDate(nextRow[mapSingle.date]) : '';
      if (!nextDateVal) {
        const mapMerged = buildMap(true);
        const sMerged = scoreOf(mapMerged);
        // Chỉ chọn merged nếu tìm thêm được cột outflow/inflow/description mà dòng đơn thiếu
        if (
          sMerged > sSingle &&
          sMerged >= best.score &&
          (mapMerged.outflow !== mapSingle.outflow || mapMerged.inflow !== mapSingle.inflow)
        ) {
          best = { score: sMerged, headerIdx: r, dataStartIdx: r + 2, colMap: mapMerged };
        }
      }
    }
  }

  return best;
}

function isSummaryOrFooterRow(rowTextNorm) {
  if (!rowTextNorm) return true;
  // Loại trừ cụm "TONG CONG TY" (VD: Tổng Công ty Điện lực, Tổng Công ty Dầu...) để không nhầm thành dòng "TONG CONG"
  const cleaned = rowTextNorm.replace(/TONG CONG TY/g, 'TCT');
  const skipPrefixes = [
    'TONG CONG', 'TONG TIEN', 'TONG PHAT SINH', 'CONG PHAT SINH', 'TONG RUT RA', 'TONG GUI VAO',
    'TOTAL', 'GRAND TOTAL',
    'SO DU DAU KY', 'SO DU CUOI KY', 'SO DU DAU', 'SO DU CUOI',
    'OPENING BALANCE', 'CLOSING BALANCE',
    'BEGINNING BALANCE', 'ENDING BALANCE', 'NGUOI LAP', 'KE TOAN TRUONG',
    'GIAM DOC', 'KIEM SOAT VIEN', 'GHI CHU:', 'LUU Y:',
  ];
  return skipPrefixes.some((p) => cleaned.startsWith(p) || cleaned.includes(` ${p}`));
}

// ============================================================================
// 3. BỘ ĐỐI CHIẾU 3 TẦNG: NCC (331) / KH B2B (131) / KHÁCH LẺ (KHACH_LE) / NỘI BỘ / TRÙNG
// ============================================================================

function findRetailPartner(partners = []) {
  return (
    (Array.isArray(partners) ? partners : []).find((p) => {
      const code = normalizeBankText(p.partner_code || p.code || '');
      const name = normalizeBankText(p.partner_name || p.name || p.company_name || '');
      return code === 'KHACH_LE' || code === 'KH-LE' || name.includes('KHACH LE');
    }) || null
  );
}

function buildPartnerIndex(partners = [], creditCustomers = []) {
  const map = new Map();
  const addItem = (raw, defaultRole) => {
    if (!raw) return;
    const id = raw.partner_id || raw.id || null;
    const name = String(raw.partner_name || raw.full_name || raw.name || raw.company_name || '').trim();
    const shortName = String(raw.short_name || raw.shortName || '').trim();
    const code = String(raw.partner_code || raw.code || raw.customer_code || '').trim();
    const taxCode = String(raw.tax_code || raw.taxCode || '').replace(/\D/g, '');
    const role = String(raw.partner_type || raw.role_type || defaultRole || 'BOTH').toUpperCase();
    if (!name && !code) return;
    const key = id || `${code.toUpperCase()}_${normalizeBankText(name)}`;
    const existing = map.get(key);
    const tokens = extractDistinctiveTokens(`${name} ${shortName}`);
    if (!existing) {
      map.set(key, {
        id,
        name,
        shortName,
        code,
        taxCode,
        role,
        normName: normalizeBankText(name),
        normShortName: normalizeBankText(shortName),
        normCode: normalizeBankText(code),
        tokens,
      });
    } else if (!existing.taxCode && taxCode) {
      existing.taxCode = taxCode;
    }
  };
  (Array.isArray(partners) ? partners : []).forEach((p) => addItem(p, p.partner_type || p.role_type || 'BOTH'));
  (Array.isArray(creditCustomers) ? creditCustomers : []).forEach((c) => addItem(c, 'CUSTOMER'));
  return Array.from(map.values());
}

function scorePartnerMatch(partner, textNorm, digitsOnly) {
  if (!partner) return 0;
  const expandedText = expandGovAbbreviations(textNorm);
  const expandedPartnerName = expandGovAbbreviations(partner.normName || '');

  // 1. Khớp MST 10–13 chữ số
  if (partner.taxCode && partner.taxCode.length >= 10 && digitsOnly.includes(partner.taxCode)) {
    return 100;
  }
  // 2. Khớp mã đối tác (tối thiểu 4 ký tự, bỏ qua mã chung chung)
  if (
    partner.normCode &&
    partner.normCode.length >= 4 &&
    partner.normCode !== 'KHACH_LE' &&
    new RegExp(`(^|[^A-Z0-9])${partner.normCode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Z0-9]|$)`).test(expandedText)
  ) {
    return 96;
  }
  // 2.5 Khớp tên viết tắt (short_name, VD: PIACOM, NGUYEN THI HOA, NH-ACB)
  if (
    partner.normShortName &&
    partner.normShortName.length >= 4 &&
    new RegExp(`(^|[^A-Z0-9])${partner.normShortName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Z0-9]|$)`).test(expandedText)
  ) {
    return 96;
  }
  // 3. Khớp đầy đủ tên đã chuẩn hóa
  if (expandedPartnerName && expandedPartnerName.length >= 6 && expandedText.includes(expandedPartnerName)) {
    return 95;
  }
  // 3.5 Khớp tên gốc trước dấu ngoặc (VD: "Nguyễn Thị Hoa (Chủ nhà cho thuê văn phòng)" -> "NGUYEN THI HOA")
  const baseNameNoParens = normalizeBankText(String(partner.name || '').replace(/\(.*?\)/g, ' '));
  if (baseNameNoParens.length >= 6 && expandedText.includes(baseNameNoParens)) {
    return 95;
  }
  // 4. Khớp từ khóa đặc trưng tên công ty / cơ quan
  const tokens = partner.tokens || [];
  if (tokens.length === 0) return 0;
  const matchedTokens = tokens.filter((tok) => {
    if (tok.length <= 2) return false;
    return new RegExp(`(^|[^A-Z0-9])${tok}([^A-Z0-9]|$)`).test(expandedText);
  });
  if (matchedTokens.length === 0) return 0;

  // Chặn khớp nhầm chỉ vì trùng 1 họ người Việt ("NGUYEN" -> Nguyễn Kim) hoặc địa danh ("XUYEN MOC" -> NHCSXH Xuyên Mộc)
  const specificMatched = matchedTokens.filter((tok) => !GENERIC_PLACE_OR_SURNAME_WORDS.has(tok));
  const specificTotal = tokens.filter((tok) => !GENERIC_PLACE_OR_SURNAME_WORDS.has(tok));
  if (specificTotal.length > 0 && specificMatched.length === 0) {
    return 0;
  }

  const ratio = matchedTokens.length / tokens.length;
  const specificRatio = specificTotal.length > 0 ? specificMatched.length / specificTotal.length : ratio;
  const longestSpecific = specificMatched.length > 0 ? Math.max(...specificMatched.map((t) => t.length)) : 0;

  if (matchedTokens.length >= 3 && specificMatched.length >= 1) {
    return 93;
  }
  if (matchedTokens.length >= 2 && (ratio >= 0.6 || specificMatched.length >= 2)) {
    return 92;
  }
  if (matchedTokens.length === 2 && specificMatched.length >= 1 && longestSpecific >= 4 && specificRatio >= 0.5) {
    return 86;
  }
  if (specificMatched.length === 1 && specificTotal.length === 1 && longestSpecific >= 5) {
    return 88;
  }
  if (specificMatched.length === 1 && longestSpecific >= 7 && specificRatio >= 0.5) {
    return 82;
  }
  return 0;
}

function findBestInvoiceMatch(invoices = [], amount, txDate, textNorm, preferDirection = 'PURCHASE') {
  if (!Array.isArray(invoices) || invoices.length === 0 || amount <= 0) return null;

  let best = null;
  const txTime = txDate ? new Date(`${txDate}T00:00:00`).getTime() : NaN;

  for (const inv of invoices) {
    if (!inv || inv.doc_status === 'VOIDED' || inv.doc_status === 'REVERSED') continue;
    const invTotal = Math.round(
      Number(inv.total_amount ?? inv.total_payment ?? inv.grand_total ?? inv.amount ?? 0)
    );
    const invNo = String(inv.invoice_no || inv.invoice_number || '').trim();
    const invNoClean = invNo.replace(/^0+/, '');
    const partnerName = String(
      preferDirection === 'PURCHASE'
        ? inv.supplier_name || inv.seller_name || inv.partner_name || ''
        : inv.customer_name || inv.buyer_name || inv.partner_name || ''
    ).trim();
    const partnerTax = String(
      preferDirection === 'PURCHASE'
        ? inv.supplier_tax_code || inv.seller_tax_code || inv.tax_code || ''
        : inv.customer_tax_code || inv.buyer_tax_code || inv.tax_code || ''
    ).replace(/\D/g, '');
    const invDate = String(inv.invoice_date || inv.date || '').slice(0, 10);

    let score = 0;
    let reason = '';

    // Khớp số hóa đơn trong nội dung (hỗ trợ cả có/không số 0 ở đầu, vd 0004155 hoặc 4155)
    if (invNoClean.length >= 4 && new RegExp(`(^|[^0-9])0*${invNoClean}([^0-9]|$)`).test(textNorm)) {
      score += 65;
      reason = `Khớp số HĐ ${invNo}`;
    }

    // Khớp số tiền hóa đơn (chênh <= 1.000đ)
    if (invTotal > 0 && Math.abs(invTotal - amount) <= 1000) {
      // Kiểm tra ngày hóa đơn không nằm quá xa sau ngày thanh toán
      const invTime = invDate ? new Date(`${invDate}T00:00:00`).getTime() : NaN;
      const daysDiff = !isNaN(txTime) && !isNaN(invTime) ? (txTime - invTime) / 86400000 : 0;
      if (daysDiff >= -7 && daysDiff <= 120) {
        score += 45;
        reason = reason ? `${reason} & khớp số tiền` : `Khớp đúng tiền HĐ ${invNo || ''}`.trim();
      }
    }

    // Cộng điểm nếu tên/MST trên hóa đơn xuất hiện trong diễn giải
    if (partnerTax.length >= 10 && textNorm.replace(/\D/g, '').includes(partnerTax)) {
      score += 40;
    } else if (partnerName) {
      const toks = extractDistinctiveTokens(partnerName);
      const hit = toks.filter((t) => t.length >= 3 && textNorm.includes(t));
      if (hit.length >= 2 || (hit.length === 1 && hit[0].length >= 5)) {
        score += 35;
      }
    }

    if (score >= 45 && (!best || score > best.score)) {
      best = {
        score,
        reason,
        invoiceNo: invNo,
        invoiceDate: invDate,
        invoiceTotal: invTotal,
        partnerId: inv.partner_id || inv.supplier_id || inv.customer_id || null,
        partnerName,
        partnerTax,
      };
    }
  }

  return best;
}

function detectDuplicateEntry(row, targetBankAccount, allJournalEntries = []) {
  if (!Array.isArray(allJournalEntries) || allJournalEntries.length === 0) return null;
  const amount = Math.round(Number(row.inflow > 0 ? row.inflow : row.outflow || 0));
  if (amount <= 0) return null;
  const isInflow = Number(row.inflow || 0) > 0;
  const refNorm = normalizeBankText(row.refNo || '');
  const descNorm = normalizeBankText(row.description || '').slice(0, 32);

  for (const je of allJournalEntries) {
    if (!je || je.doc_status === 'REVERSED' || je.doc_status === 'VOIDED') continue;
    const jeAmt = Math.round(Number(je.amount || 0));
    if (jeAmt !== amount) continue;
    const jeBank = isInflow ? String(je.debit_account || '').trim() : String(je.credit_account || '').trim();
    if (jeBank !== targetBankAccount && !(jeBank === '1121' && targetBankAccount.startsWith('1121'))) continue;
    if (String(je.entry_date || '').slice(0, 10) !== String(row.date || '').slice(0, 10)) continue;

    const jeDescNorm = normalizeBankText(je.description || '');
    const jeRefNorm = normalizeBankText(je.source_ref_id || '');
    if (
      (refNorm && !refNorm.startsWith('REF-') && (jeRefNorm === refNorm || jeDescNorm.includes(refNorm))) ||
      (descNorm.length >= 12 && jeDescNorm.includes(descNorm))
    ) {
      return je;
    }
  }
  return null;
}

function detectInternalTransfer(textNorm, targetBankAccount, companyLegal = null, bankAccountsList = [], cpartyNorm = '', hintContra = '') {
  if (hintContra === '113') {
    return { isInternal: true, contraBank: '113' };
  }

  const isExplicitBankToBankFunding =
    textNorm.includes('TU TK') && (textNorm.includes('VAO SHINHAN') || textNorm.includes('VAO ACB') || textNorm.includes('VAO MB'));

  // Loại trừ các giao dịch rõ ràng không phải luân chuyển giữa các TK ngân hàng của công ty
  const isClearlyNotInternal =
    !isExplicitBankToBankFunding && (
      textNorm.includes('RUT TIEN MAT') ||
      textNorm.includes('NOP TIEN MAT') ||
      textNorm.includes('LAI VAY') ||
      textNorm.includes('THU LAI') ||
      textNorm.includes('TRA GOC') ||
      textNorm.includes('NO GOC') ||
      textNorm.includes('PHI CHUYEN') ||
      textNorm.includes('PHI DICH VU') ||
      textNorm.includes('THANH TOAN CHO MID') ||
      textNorm.includes('HOA DON') ||
      textNorm.includes('DON HANG') ||
      textNorm.includes('TIEN HANG') ||
      textNorm.includes('SOHO PRIME') ||
      textNorm.includes('OPERATION LOAN') ||
      textNorm.includes('HDHTKD') ||
      textNorm.includes('HOP TAC KINH DOANH') ||
      textNorm.includes('THANH TOAN LUONG') ||
      textNorm.includes('BHXH') ||
      (textNorm.includes('MTC:') && textNorm.includes('MST:'))
    );
  if (isClearlyNotInternal) return { isInternal: false, contraBank: null };

  const ownNameTokens = extractDistinctiveTokens(companyLegal?.companyName || companyLegal?.name || 'HA SON PETRO');
  const ownTax = String(companyLegal?.taxCode || companyLegal?.tax_code || '').replace(/\D/g, '');
  const digitsOnly = textNorm.replace(/\D/g, '');

  const hasExplicitKeyword =
    textNorm.includes('CHUYEN TIEN NOI BO') ||
    textNorm.includes('CHUYEN KHOAN NOI BO') ||
    textNorm.includes('CK NOI BO') ||
    textNorm.includes('LUAN CHUYEN TIEN') ||
    textNorm.includes('DIEU CHUYEN') ||
    textNorm.includes('NOI BO') ||
    textNorm.includes('GIUA CAC TAI KHOAN') ||
    textNorm.includes('INTERNAL TRANSFER') ||
    textNorm.includes('OWN ACCOUNT') ||
    (textNorm.includes('NOP LAI VAY TU TK') && textNorm.includes('VAO'));

  const isCounterpartyOwnCompany =
    Boolean(cpartyNorm) &&
    (cpartyNorm.includes('HA SON PETRO') ||
      (ownTax.length >= 10 && cpartyNorm.replace(/\D/g, '').includes(ownTax)) ||
      (ownNameTokens.length >= 2 && ownNameTokens.filter((t) => cpartyNorm.includes(t)).length >= 2));

  // Tìm xem có nhắc đến số tài khoản ngân hàng khác của chính công ty không
  let matchedOtherOwnAccNo = null;
  for (const acc of Array.isArray(bankAccountsList) ? bankAccountsList : []) {
    const code = acc?.code || acc?.sub_account || '';
    if (!code || code === targetBankAccount) continue;
    const accNo = String(acc.account_no || '').replace(/\D/g, '');
    if (accNo.length >= 6 && digitsOnly.includes(accNo)) {
      matchedOtherOwnAccNo = code;
      break;
    }
  }

  if (hasExplicitKeyword || isCounterpartyOwnCompany || matchedOtherOwnAccNo) {
    return {
      isInternal: true,
      contraBank: matchedOtherOwnAccNo || '113',
    };
  }
  return { isInternal: false, contraBank: null };
}

/**
 * Bộ quy tắc đối chiếu & phân loại tự động chuẩn TT99/2025/TT-BTC
 */
export function matchBankStatementRow(rawRow, targetBankAccount = '1121.ACB', contextData = {}) {
  const {
    partners = [],
    creditCustomers = [],
    purchaseInvoices = [],
    salesInvoices = [],
    allJournalEntries = [],
    companyLegal = null,
    bankAccountsList = [],
    isPayrollMonthAlreadyPaid = false,
  } = contextData;

  const inflow = Math.round(Number(rawRow.inflow || 0));
  const outflow = Math.round(Number(rawRow.outflow || 0));
  const isInflow = inflow > 0;
  const amount = isInflow ? inflow : outflow;

  const desc = String(rawRow.description || '').trim();
  const cparty = String(rawRow.counterparty || '').trim();
  const combinedNorm = normalizeBankText(`${cparty} ${desc}`);
  const descNorm = normalizeBankText(desc);
  const cpartyNorm = normalizeBankText(cparty);
  const digitsOnly = combinedNorm.replace(/\D/g, '');
  const hintContra = String(rawRow.hintContra || rawRow.contra_account || '').trim().toUpperCase();

  const partnerIndex = buildPartnerIndex(partners, creditCustomers);
  const retailPartner = findRetailPartner(partners);
  const dupJe = detectDuplicateEntry(rawRow, targetBankAccount, allJournalEntries);

  const finalize = (result) => ({
    ...rawRow,
    ...result,
    inflow,
    outflow,
    type: isInflow ? 'IN' : outflow > 0 ? 'OUT' : 'OTHER',
    bankAccount: targetBankAccount,
    isDuplicate: Boolean(dupJe),
    duplicateVoucherNo: dupJe?.voucher_no || null,
    isInternalTransfer: Boolean(result.isInternalTransfer),
    confidence: dupJe ? 'DUPLICATE' : result.confidence || 'MEDIUM',
    partnerId: result.partnerId || null,
    partnerName: result.partnerName || '',
    matchedInvoiceNo: result.matchedInvoiceNo || '',
  });

  // 0. Kiểm tra luân chuyển tiền nội bộ giữa các tài khoản ngân hàng của cùng pháp nhân -> Chuẩn TT99 đi qua TK 113 (Tiền đang chuyển)
  const internalCheck = detectInternalTransfer(
    combinedNorm,
    targetBankAccount,
    companyLegal,
    bankAccountsList,
    cpartyNorm,
    hintContra
  );
  if (internalCheck.isInternal && amount > 0) {
    const peerHint =
      internalCheck.contraBank && internalCheck.contraBank !== '113' ? ` ↔ ${internalCheck.contraBank}` : '';
    return finalize({
      matchType: 'INTERNAL_TRANSFER_113',
      matchLabel: `Luân chuyển nội bộ qua TK 113${peerHint} — Duyệt cả 2 đầu sao kê để 113 tự triệt tiêu về 0`,
      erpRecord: { id: 'internal-transfer-113', name: 'Luân chuyển nội bộ giữa các TK ngân hàng (TK 113)', code: '113' },
      suggestedDebit: isInflow ? targetBankAccount : '113',
      suggestedCredit: isInflow ? '113' : targetBankAccount,
      matchScore: 95,
      confidence: 'HIGH',
      isInternalTransfer: true,
    });
  }

  // ==========================================================================
  // 1. TIỀN VÀO (INFLOW - GIẤY BÁO CÓ BC)
  // ==========================================================================
  if (isInflow) {
    // 1.1 Lãi tiền gửi không kỳ hạn / doanh thu tài chính (TK 515)
    if (
      descNorm.includes('LAI TIEN GUI') ||
      descNorm.includes('LAI KHONG KY HAN') ||
      descNorm.includes('TRA LAI TK') ||
      descNorm.includes('INTEREST PAYMENT') ||
      descNorm.includes('DEPOSIT INTEREST') ||
      descNorm.includes('CREDIT INTEREST') ||
      hintContra === '515'
    ) {
      return finalize({
        matchType: 'INTEREST_515',
        matchLabel: 'Lãi tiền gửi ngân hàng (TK 515)',
        erpRecord: { id: 'fin-rev-515', name: 'Lãi tiền gửi ngân hàng', code: '515' },
        suggestedDebit: targetBankAccount,
        suggestedCredit: '515',
        matchScore: 98,
        confidence: 'HIGH',
      });
    }

    // 1.2 Giải ngân khế ước vay ngân hàng (TK 341)
    if (
      descNorm.includes('GIAI NGAN') ||
      descNorm.includes('DISBURSEMENT') ||
      (descNorm.includes('KHE UOC') && !descNorm.includes('THU NO')) ||
      hintContra === '341'
    ) {
      return finalize({
        matchType: 'LOAN_DISBURSE_341',
        matchLabel: 'Nhận tiền giải ngân khế ước vay (TK 341)',
        erpRecord: { id: 'loan-disburse', name: 'Giải ngân vay ngân hàng', code: '341' },
        suggestedDebit: targetBankAccount,
        suggestedCredit: '341',
        matchScore: 96,
        confidence: 'HIGH',
      });
    }

    // 1.3 Cửa hàng trưởng / Trạm / Quỹ nộp tiền mặt vào ngân hàng (1111 -> 1121)
    const isChtHoang = combinedNorm.includes('TRINH MINH HOANG');
    const isShiftDeposit =
      descNorm.includes('NOP TIEN MAT') ||
      descNorm.includes('NOP TM-') ||
      descNorm.includes('NOP TIEN CA') ||
      descNorm.includes('NOP TIEN CONG TY') ||
      descNorm === 'NOP TIEN' ||
      descNorm.includes('CA BAN HANG') ||
      descNorm.includes('TIEN MAT CA') ||
      isChtHoang ||
      /\bCHT\b/.test(combinedNorm) ||
      hintContra.startsWith('1111');

    if (isShiftDeposit) {
      const cashAcc = hintContra.startsWith('1111')
        ? hintContra
        : isChtHoang
          ? '1111-CH22'
          : '1111-VP';
      return finalize({
        matchType: 'SHIFT_DEPOSIT',
        matchLabel: isChtHoang
          ? 'CHT Trịnh Minh Hoàng nộp tiền mặt bán hàng vào NH (Có 1111-CH22)'
          : `Nộp tiền mặt quỹ / cửa hàng vào tài khoản NH (Có ${cashAcc})`,
        erpRecord: { id: `cash-deposit-${cashAcc}`, name: isChtHoang ? 'CHT Trịnh Minh Hoàng nộp tiền' : 'Nộp tiền mặt vào ngân hàng', code: cashAcc },
        suggestedDebit: targetBankAccount,
        suggestedCredit: cashAcc,
        matchScore: 96,
        confidence: 'HIGH',
      });
    }

    // 1.3b Cổ đông (CD-LONG / CD-PHUONG) hoặc Đối tác BCC (BCC-HONGVAN) nộp tiền -> KHÔNG gán 131 KH B2B!
    // Lưu ý: Cổ đông bắt buộc khớp ĐỦ toàn bộ họ tên (VD: PHAN + THANG + LONG), cấm khớp 1 chữ "THANG" trong "thang 11.2026"!
    const findSpecialPartner = (prefixRe) => {
      for (const p of partnerIndex) {
        if (!prefixRe.test(p.normCode)) continue;
        const cleanBase = normalizeBankText(String(p.name || '').replace(/\(.*?\)/g, ' '));
        const baseTokens = cleanBase.split(/\s+/).filter((t) => t.length >= 2 && !STOP_ORG_WORDS.has(t));
        const fullNameTokens = cleanBase.split(/\s+/).filter((t) => t.length >= 2);
        const hitExactCode = p.normCode.length >= 4 && new RegExp(`(^|[^A-Z0-9])${p.normCode}([^A-Z0-9]|$)`).test(combinedNorm);
        const hitAllFullName = fullNameTokens.length >= 2 && fullNameTokens.every((t) => new RegExp(`(^|[^A-Z0-9])${t}([^A-Z0-9]|$)`).test(combinedNorm));
        if (prefixRe.source.includes('CD-')) {
          if (hitExactCode || hitAllFullName) return p;
        } else if (
          hitExactCode ||
          hitAllFullName ||
          (baseTokens.length >= 2 && baseTokens.every((t) => new RegExp(`(^|[^A-Z0-9])${t}([^A-Z0-9]|$)`).test(combinedNorm))) ||
          scorePartnerMatch(p, combinedNorm, digitsOnly) >= 85
        ) {
          return p;
        }
      }
      return null;
    };

    const matchedShareholderIn = findSpecialPartner(/^CD-/);
    if (matchedShareholderIn) {
      return finalize({
        matchType: 'SHAREHOLDER_IN_3388',
        matchLabel: `Cổ đông ${matchedShareholderIn.name} nộp tiền vào công ty (Có 3388 — hoặc đổi Có 1111-VP nếu nộp tiền mặt quỹ)`,
        erpRecord: { id: matchedShareholderIn.id || matchedShareholderIn.code, name: matchedShareholderIn.name, code: matchedShareholderIn.code },
        partnerId: matchedShareholderIn.id || null,
        partnerName: matchedShareholderIn.name,
        suggestedDebit: targetBankAccount,
        suggestedCredit: hintContra || '3388',
        matchScore: 95,
        confidence: 'MEDIUM',
      });
    }

    const matchedBccIn = findSpecialPartner(/^BCC-/);
    if (matchedBccIn) {
      return finalize({
        matchType: 'BCC_RETURN_1388',
        matchLabel: `Thu hồi vốn / quyết toán Hợp tác KD BCC: ${matchedBccIn.name} (Có 1388)`,
        erpRecord: { id: matchedBccIn.id || matchedBccIn.code, name: matchedBccIn.name, code: matchedBccIn.code },
        partnerId: matchedBccIn.id || null,
        partnerName: matchedBccIn.name,
        suggestedDebit: targetBankAccount,
        suggestedCredit: hintContra || '1388',
        matchScore: 95,
        confidence: 'HIGH',
      });
    }

    // 1.4 Đối chiếu Khách hàng B2B & Hóa đơn bán ra (TK 131) — loại trừ Cổ đông (CD-) & BCC (BCC-)
    let bestCust = null;
    let bestCustScore = 0;
    for (const p of partnerIndex) {
      if (p.normCode === 'KHACH_LE' || p.normCode.startsWith('CD-') || p.normCode.startsWith('BCC-')) continue;
      if (p.role === 'SUPPLIER') continue;
      const s = scorePartnerMatch(p, combinedNorm, digitsOnly);
      if (s > bestCustScore) {
        bestCustScore = s;
        bestCust = p;
      }
    }

    const invMatch = findBestInvoiceMatch(salesInvoices, inflow, rawRow.date, combinedNorm, 'SALES');
    if (invMatch && (!bestCust || bestCustScore < 90)) {
      const invPartner = partnerIndex.find(
        (p) =>
          (invMatch.partnerId && p.id === invMatch.partnerId) ||
          (invMatch.partnerTax && p.taxCode === invMatch.partnerTax) ||
          (invMatch.partnerName && p.normName === normalizeBankText(invMatch.partnerName))
      );
      if (invPartner) {
        bestCust = invPartner;
        bestCustScore = Math.max(bestCustScore, invMatch.score);
      }
    }

    if (bestCust && bestCustScore >= 80) {
      const invoiceTag = invMatch?.invoiceNo ? ` (${invMatch.reason})` : '';
      return finalize({
        matchType: 'B2B_131',
        matchLabel: `Thu công nợ KH B2B: ${bestCust.name}${invoiceTag}`,
        erpRecord: { id: bestCust.id || bestCust.code, name: bestCust.name, code: bestCust.code || '131' },
        partnerId: bestCust.id || null,
        partnerName: bestCust.name,
        matchedInvoiceNo: invMatch?.invoiceNo || '',
        suggestedDebit: targetBankAccount,
        suggestedCredit: '131',
        matchScore: bestCustScore,
        confidence: bestCustScore >= 90 ? 'HIGH' : 'MEDIUM',
      });
    }

    // 1.5 Tiền vào VietQR / POS / Shinhan MID / Khách lẻ chuyển khoản -> Có 131 gắn KHACH_LE
    const isExplicitRetailQrOrPos =
      descNorm.includes('VIETQR') ||
      descNorm.includes('VNPAY') ||
      descNorm.includes('QR') ||
      descNorm.includes('POS') ||
      descNorm.includes('THANH TOAN CHO MID') ||
      descNorm.includes('MERCHANT SETTLEMENT') ||
      descNorm.includes('QUET THE') ||
      descNorm.includes('NAPAS') ||
      descNorm.includes('BAN LE') ||
      cpartyNorm.includes('POS') ||
      cpartyNorm.includes('QR');

    if (isExplicitRetailQrOrPos || hintContra === '131' || hintContra === '131-POS') {
      return finalize({
        matchType: 'RETAIL_131',
        matchLabel: 'Thu tiền khách lẻ QR / POS / chuyển khoản (Có 131 — KHACH_LE)',
        erpRecord: {
          id: retailPartner?.id || 'KHACH_LE',
          name: retailPartner?.partner_name || retailPartner?.name || 'Khách lẻ tại trạm',
          code: 'KHACH_LE',
        },
        partnerId: retailPartner?.id || null,
        partnerName: retailPartner?.partner_name || retailPartner?.name || 'Khách lẻ tại trạm',
        suggestedDebit: targetBankAccount,
        suggestedCredit: '131',
        matchScore: 95,
        confidence: 'HIGH',
      });
    }

    // 1.6 Tiền vào chưa xác định rõ (mặc định gợi ý Có 131 KHACH_LE nhưng gắn cờ Cần kiểm tra)
    return finalize({
      matchType: 'UNCLASSIFIED_IN',
      matchLabel: 'Tiền vào chưa rõ đối tượng — kiểm tra KH B2B hoặc Khách lẻ (131)',
      erpRecord: {
        id: retailPartner?.id || 'KHACH_LE',
        name: cparty || retailPartner?.partner_name || 'Khách lẻ tại trạm',
        code: 'KHACH_LE',
      },
      partnerId: retailPartner?.id || null,
      partnerName: retailPartner?.partner_name || retailPartner?.name || 'Khách lẻ tại trạm',
      suggestedDebit: targetBankAccount,
      suggestedCredit: '131',
      matchScore: 65,
      confidence: 'MEDIUM',
    });
  }

  // ==========================================================================
  // 2. TIỀN RA (OUTFLOW - GIẤY BÁO NỢ BN / ỦY NHIỆM CHI)
  // ==========================================================================
  if (outflow > 0) {
    // 2.1 Phí dịch vụ ngân hàng / phí chuyển khoản / SMS (TK 6427)
    if (
      descNorm.includes('PHI CHUYEN KHOAN') ||
      descNorm.includes('PHI GIAO DICH') ||
      descNorm.includes('PHI GD') ||
      descNorm.includes('PHI DICH VU') ||
      descNorm.includes('PHI QUAN LY') ||
      descNorm.includes('PHI DUY TRI') ||
      descNorm.includes('PHI SMS') ||
      descNorm.includes('THU PHI') ||
      descNorm.includes('VAT PHI') ||
      descNorm.includes('BANK FEE') ||
      descNorm.includes('SERVICE FEE') ||
      descNorm.includes('TRANSFER FEE') ||
      descNorm.includes('REMITTANCE FEE') ||
      descNorm.includes('SMS FEE') ||
      descNorm.includes('CHARGE') ||
      hintContra === '6427' ||
      hintContra === '6428'
    ) {
      return finalize({
        matchType: 'BANK_FEE_6427',
        matchLabel: 'Phí dịch vụ ngân hàng / phí chuyển khoản (TK 6427)',
        erpRecord: { id: 'bank-fee-6427', name: 'Phí dịch vụ ngân hàng', code: '6427' },
        suggestedDebit: hintContra === '6428' ? '6428' : '6427',
        suggestedCredit: targetBankAccount,
        matchScore: 98,
        confidence: 'HIGH',
      });
    }

    // 2.2a Shinhan SOHO Prime Operation Loan: tự tách Lãi vay định kỳ (< 50tr -> 6351) vs Trả nợ gốc (>= 50tr -> 3411)
    if (descNorm.includes('SOHO PRIME') || descNorm.includes('OPERATION LOAN')) {
      const isLoanPrincipal = outflow >= 50000000;
      return finalize({
        matchType: isLoanPrincipal ? 'LOAN_PRINCIPAL_341' : 'LOAN_INTEREST_635',
        matchLabel: isLoanPrincipal
          ? 'Trả nợ gốc vay Shinhan SOHO Prime (TK 3411 — kiểm tra khớp khế ước)'
          : 'Chi phí lãi vay định kỳ Shinhan SOHO Prime (TK 6351)',
        erpRecord: {
          id: isLoanPrincipal ? 'loan-prin-shb-3411' : 'loan-int-shb-6351',
          name: isLoanPrincipal ? 'Trả gốc vay Shinhan Bank' : 'Chi phí lãi vay Shinhan Bank',
          code: isLoanPrincipal ? '3411' : '6351',
        },
        suggestedDebit: isLoanPrincipal ? '3411' : '6351',
        suggestedCredit: targetBankAccount,
        matchScore: 95,
        confidence: 'HIGH',
      });
    }

    // 2.2b Chuyển vốn lưu động Hợp tác kinh doanh (BCC / HDHTKD) -> treo Phải thu khác TK 1388
    const matchedBccOut = (() => {
      for (const p of partnerIndex) {
        if (!p.normCode.startsWith('BCC-')) continue;
        const cleanBase = normalizeBankText(String(p.name || '').replace(/\(.*?\)/g, ' '));
        const baseTokens = cleanBase.split(/\s+/).filter((t) => t.length >= 2 && !STOP_ORG_WORDS.has(t));
        if (
          (baseTokens.length >= 2 && baseTokens.every((t) => new RegExp(`(^|[^A-Z0-9])${t}([^A-Z0-9]|$)`).test(combinedNorm))) ||
          scorePartnerMatch(p, combinedNorm, digitsOnly) >= 85
        ) {
          return p;
        }
      }
      return null;
    })();

    if (
      matchedBccOut ||
      descNorm.includes('HDHTKD') ||
      descNorm.includes('HOP TAC KINH DOANH') ||
      (descNorm.includes('CHUYEN VON') && descNorm.includes('LUU DONG'))
    ) {
      return finalize({
        matchType: 'BCC_ADVANCE_1388',
        matchLabel: `Chuyển vốn lưu động Hợp tác KD (BCC) — treo Phải thu khác TK 1388 (${matchedBccOut?.name || cparty || 'Đối tác BCC'})`,
        erpRecord: { id: matchedBccOut?.id || 'bcc-advance-1388', name: matchedBccOut?.name || cparty || 'Đối tác Hợp tác kinh doanh (BCC)', code: matchedBccOut?.code || '1388' },
        partnerId: matchedBccOut?.id || null,
        partnerName: matchedBccOut?.name || cparty || '',
        suggestedDebit: '1388',
        suggestedCredit: targetBankAccount,
        matchScore: 96,
        confidence: 'HIGH',
      });
    }

    // 2.2 Trả lãi vay ngân hàng (TK 635) — Ưu tiên trước 331 để tránh nhầm "thanh toán HĐ lãi vay" vào NCC
    if (
      descNorm.includes('LAI VAY') ||
      descNorm.includes('HD LAI') ||
      descNorm.includes('LAI KHE UOC') ||
      descNorm.includes('LAI TIN DUNG') ||
      descNorm.includes('THU LAI') ||
      descNorm.includes('TRA LAI') ||
      descNorm.includes('TRICH LAI') ||
      descNorm.includes('LOAN INTEREST') ||
      descNorm.includes('INTEREST REPAYMENT') ||
      descNorm.includes('INTEREST CHARGE') ||
      descNorm.includes('HDTD') ||
      hintContra === '635'
    ) {
      return finalize({
        matchType: 'LOAN_INTEREST_635',
        matchLabel: 'Chi phí lãi vay ngân hàng (TK 635)',
        erpRecord: { id: 'loan-int-635', name: 'Chi phí lãi vay ngân hàng', code: '635' },
        suggestedDebit: '635',
        suggestedCredit: targetBankAccount,
        matchScore: 98,
        confidence: 'HIGH',
      });
    }

    // 2.3 Trả nợ gốc vay ngân hàng (TK 341)
    if (
      (descNorm.includes('NO GOC') ||
        descNorm.includes('GOC VAY') ||
        descNorm.includes('THU GOC') ||
        descNorm.includes('TRA GOC') ||
        descNorm.includes('THU NO VAY') ||
        descNorm.includes('TRA NO VAY') ||
        descNorm.includes('TAT TOAN KHE UOC') ||
        descNorm.includes('LOAN REPAYMENT') ||
        descNorm.includes('KHE UOC') ||
        descNorm.includes('KUNN') ||
        descNorm.includes('PRINCIPAL') ||
        hintContra === '341' ||
        hintContra === '3411') &&
      !descNorm.includes('LAI VAY') &&
      !descNorm.includes('HD LAI')
    ) {
      return finalize({
        matchType: 'LOAN_PRINCIPAL_341',
        matchLabel: 'Trả nợ gốc khế ước vay ngân hàng (TK 3411)',
        erpRecord: { id: 'loan-prin-341', name: 'Trả gốc vay ngân hàng', code: '3411' },
        suggestedDebit: hintContra === '3411' ? '3411' : '341',
        suggestedCredit: targetBankAccount,
        matchScore: 98,
        confidence: 'HIGH',
      });
    }

    // 2.4 Chi lương / thưởng / trực Tết CBNV (TK 334)
    if (
      descNorm.includes('#UNC-LUONG') ||
      descNorm.includes('TRA LUONG') ||
      descNorm.includes('CHI LUONG') ||
      descNorm.includes('TIEN LUONG') ||
      descNorm.includes('THANH TOAN LUONG') ||
      descNorm.includes('TRUC TET') ||
      descNorm.includes('THUONG TET') ||
      descNorm.includes('TIEN THUONG') ||
      descNorm.includes('PHU CAP') ||
      descNorm.includes('TANG CA') ||
      descNorm.includes('PAYROLL') ||
      descNorm.includes('SALARY') ||
      hintContra === '334'
    ) {
      return finalize({
        matchType: 'PAYROLL_334',
        matchLabel: descNorm.includes('TRUC TET') || descNorm.includes('THUONG')
          ? 'Chi tiền trực Tết / thưởng nhân viên (TK 334)'
          : 'Chi trả lương cán bộ nhân viên (TK 334)',
        erpRecord: { id: 'payroll-334', name: 'Thanh toán lương / thưởng CBNV', code: '334' },
        suggestedDebit: '334',
        suggestedCredit: targetBankAccount,
        matchScore: 96,
        confidence: 'HIGH',
        isDoublePayWarning: isPayrollMonthAlreadyPaid,
      });
    }

    // 2.5 Nộp BHXH / BHYT / BHTN (TK 3383)
    if (
      descNorm.includes('BHXH') ||
      descNorm.includes('BHYT') ||
      descNorm.includes('BHTN') ||
      combinedNorm.includes('BAO HIEM XA HOI') ||
      hintContra === '338' ||
      hintContra === '3383'
    ) {
      return finalize({
        matchType: 'INSURANCE_3383',
        matchLabel: 'Nộp BHXH, BHYT, BHTN (TK 3383)',
        erpRecord: { id: 'ins-3383', name: 'Cơ quan Bảo hiểm Xã hội', code: '3383' },
        suggestedDebit: '3383',
        suggestedCredit: targetBankAccount,
        matchScore: 98,
        confidence: 'HIGH',
      });
    }

    // 2.6 Nộp thuế NSNN (TK 33311 / 3334 / 3338)
    if (
      descNorm.includes('NOP THUE') ||
      descNorm.includes('THUE GTGT') ||
      descNorm.includes('THUE TNDN') ||
      descNorm.includes('THUE MON BAI') ||
      descNorm.includes('THUE TNCN') ||
      descNorm.includes('NSNN') ||
      (descNorm.includes('MTC:') && descNorm.includes('MST:')) ||
      combinedNorm.includes('KHO BAC NHA NUOC') ||
      combinedNorm.includes('TONG CUC THUE') ||
      hintContra.startsWith('333')
    ) {
      const taxAcc = hintContra.startsWith('333')
        ? hintContra
        : descNorm.includes('TNDN')
          ? '3334'
          : descNorm.includes('TNCN')
            ? '3335'
            : descNorm.includes('MON BAI')
              ? '3338'
              : '33311';
      return finalize({
        matchType: 'TAX_333',
        matchLabel: `Nộp thuế ngân sách Nhà nước (TK ${taxAcc})`,
        erpRecord: { id: `tax-${taxAcc}`, name: 'Kho bạc Nhà nước / Cơ quan Thuế', code: taxAcc },
        suggestedDebit: taxAcc,
        suggestedCredit: targetBankAccount,
        matchScore: 94,
        confidence: 'MEDIUM',
      });
    }

    // 2.6b Cổ đông (CD-LONG / CD-PHUONG) rút tiền / tạm ứng -> KHÔNG gán 331 NCC!
    // Bắt buộc khớp ĐỦ toàn bộ họ tên (VD: PHAN + THANG + LONG), tuyệt đối không khớp nhầm chữ "thang" trong "thang 11.2026"!
    const matchedShareholderOut = (() => {
      for (const p of partnerIndex) {
        if (!p.normCode.startsWith('CD-')) continue;
        const cleanBase = normalizeBankText(String(p.name || '').replace(/\(.*?\)/g, ' '));
        const fullNameTokens = cleanBase.split(/\s+/).filter((t) => t.length >= 2);
        const hitExactCode = p.normCode.length >= 4 && new RegExp(`(^|[^A-Z0-9])${p.normCode}([^A-Z0-9]|$)`).test(combinedNorm);
        const hitAllFullName = fullNameTokens.length >= 2 && fullNameTokens.every((t) => new RegExp(`(^|[^A-Z0-9])${t}([^A-Z0-9]|$)`).test(combinedNorm));
        if (hitExactCode || hitAllFullName) {
          return p;
        }
      }
      return null;
    })();

    if (matchedShareholderOut) {
      const isAdvance = descNorm.includes('TAM UNG');
      const suggestedDr = hintContra || (isAdvance ? '141' : '1388');
      return finalize({
        matchType: 'SHAREHOLDER_OUT_1388',
        matchLabel: `Cổ đông ${matchedShareholderOut.name} rút / tạm ứng (Chọn: 1388 cổ đông rút | 1111-VP nhập quỹ | 141 tạm ứng | 3388 trả mượn)`,
        erpRecord: { id: matchedShareholderOut.id || matchedShareholderOut.code, name: matchedShareholderOut.name, code: matchedShareholderOut.code },
        partnerId: matchedShareholderOut.id || null,
        partnerName: matchedShareholderOut.name,
        suggestedDebit: suggestedDr,
        suggestedCredit: targetBankAccount,
        matchScore: 94,
        confidence: 'MEDIUM',
        isCashWithdrawReview: true,
      });
    }

    // 2.6c Chi phí thuê văn phòng / căn hộ / mặt bằng (TK 6427 — gắn chủ nhà nếu có trong danh mục)
    const isOfficeRent =
      descNorm.includes('THUE VAN PHONG') ||
      descNorm.includes('THUE CAN HO') ||
      descNorm.includes('THUE C AN HO') ||
      descNorm.includes('LAM VAN PHONG') ||
      descNorm.includes('THUE MAT BANG') ||
      descNorm.includes('TIEN THUE NHA');

    if (isOfficeRent) {
      let bestLandlord = null;
      let bestLandlordScore = 0;
      for (const p of partnerIndex) {
        if (p.normCode === 'KHACH_LE' || p.normCode.startsWith('CD-') || p.normCode.startsWith('BCC-')) continue;
        const s = scorePartnerMatch(p, combinedNorm, digitsOnly);
        if (s > bestLandlordScore) {
          bestLandlordScore = s;
          bestLandlord = p;
        }
      }
      const matchedLandlord = bestLandlordScore >= 85 ? bestLandlord : null;
      return finalize({
        matchType: 'OFFICE_RENT_6427',
        matchLabel: matchedLandlord
          ? `Chi phí thuê văn phòng / mặt bằng: ${matchedLandlord.name} (TK 6427)`
          : 'Chi phí thuê văn phòng / mặt bằng (TK 6427)',
        erpRecord: { id: matchedLandlord?.id || 'office-rent-6427', name: matchedLandlord?.name || 'Thuê văn phòng', code: '6427' },
        partnerId: matchedLandlord?.id || null,
        partnerName: matchedLandlord?.name || '',
        suggestedDebit: hintContra || '6427',
        suggestedCredit: targetBankAccount,
        matchScore: 95,
        confidence: 'HIGH',
      });
    }

    // 2.7 Đối chiếu Nhà cung cấp & Hóa đơn đầu vào (TK 331) — loại trừ Cổ đông (CD-) & BCC (BCC-)
    let bestSupp = null;
    let bestSuppScore = 0;
    for (const p of partnerIndex) {
      if (p.normCode === 'KHACH_LE' || p.normCode.startsWith('CD-') || p.normCode.startsWith('BCC-')) continue;
      if (p.role === 'CUSTOMER') continue;
      const s = scorePartnerMatch(p, combinedNorm, digitsOnly);
      if (s > bestSuppScore) {
        bestSuppScore = s;
        bestSupp = p;
      }
    }

    const pInvMatch = findBestInvoiceMatch(purchaseInvoices, outflow, rawRow.date, combinedNorm, 'PURCHASE');
    if (pInvMatch && (!bestSupp || bestSuppScore < 90)) {
      const invSupp = partnerIndex.find(
        (p) =>
          (pInvMatch.partnerId && p.id === pInvMatch.partnerId) ||
          (pInvMatch.partnerTax && p.taxCode === pInvMatch.partnerTax) ||
          (pInvMatch.partnerName && p.normName === normalizeBankText(pInvMatch.partnerName))
      );
      if (invSupp) {
        bestSupp = invSupp;
        bestSuppScore = Math.max(bestSuppScore, pInvMatch.score);
      }
    }

    if (bestSupp && bestSuppScore >= 80) {
      const invoiceTag = pInvMatch?.invoiceNo ? ` (${pInvMatch.reason})` : '';
      return finalize({
        matchType: 'SUPPLIER_331',
        matchLabel: `Thanh toán NCC: ${bestSupp.name}${invoiceTag}`,
        erpRecord: { id: bestSupp.id || bestSupp.code, name: bestSupp.name, code: bestSupp.code || '331' },
        partnerId: bestSupp.id || null,
        partnerName: bestSupp.name,
        matchedInvoiceNo: pInvMatch?.invoiceNo || '',
        suggestedDebit: '331',
        suggestedCredit: targetBankAccount,
        matchScore: bestSuppScore,
        confidence: bestSuppScore >= 90 ? 'HIGH' : 'MEDIUM',
      });
    }

    if (
      hintContra === '331' ||
      combinedNorm.includes('PETROLIMEX') ||
      combinedNorm.includes('PVOIL') ||
      combinedNorm.includes('NANG LUONG HOANG GIA') ||
      combinedNorm.includes('DIEN LUC') ||
      combinedNorm.includes('EVN-HCM') ||
      descNorm.includes('THANH TOAN TIEN HANG') ||
      descNorm.includes('THANH TOAN TIEN MUA') ||
      descNorm.includes('THANH TOAN TIEN THUE') ||
      descNorm.includes('THANH TOAN HD') ||
      descNorm.includes('TT HD')
    ) {
      return finalize({
        matchType: 'SUPPLIER_331',
        matchLabel: 'Thanh toán Nhà cung cấp (TK 331) — vui lòng chọn đúng đối tượng NCC',
        erpRecord: { id: 'supp-331', name: cparty || 'Nhà cung cấp', code: '331' },
        partnerId: null,
        partnerName: cparty || '',
        suggestedDebit: '331',
        suggestedCredit: targetBankAccount,
        matchScore: 78,
        confidence: 'MEDIUM',
      });
    }

    // 2.8 Rút tiền mặt từ ngân hàng — gắn cờ Cần kiểm tra để Kế toán chọn đúng 1111-VP | 141 | 3388 (tránh phình quỹ tiền mặt ảo khi đang vay 341)
    if (
      descNorm.includes('RUT TIEN MAT') ||
      descNorm.includes('RUT TIEN TAI QUAY') ||
      descNorm === 'RUT TIEN' ||
      cpartyNorm === 'RUT TIEN' ||
      descNorm.includes('MBCT RUT TIEN') ||
      descNorm.includes('CASH WITHDRAW') ||
      descNorm.includes('ATM WITHDRAW') ||
      hintContra.startsWith('1111')
    ) {
      const defaultDebit =
        hintContra.startsWith('141') || hintContra.startsWith('3388') || hintContra.startsWith('1111')
          ? hintContra
          : '1111-VP';
      return finalize({
        matchType: 'CASH_WITHDRAW_1111',
        matchLabel: 'Rút tiền mặt — Chọn đúng TK Nợ: 1111-VP (nhập quỹ) | 141 (tạm ứng) | 3388 (trả mượn/chi hộ)',
        erpRecord: { id: 'cash-withdraw-1111', name: 'Rút tiền mặt từ ngân hàng', code: defaultDebit },
        suggestedDebit: defaultDebit,
        suggestedCredit: targetBankAccount,
        matchScore: 88,
        confidence: 'MEDIUM',
        isCashWithdrawReview: true,
      });
    }

    // 2.9 Khoản chi chưa rõ -> gắn cờ LOW để kế toán kiểm tra & chọn TK / NCC
    return finalize({
      matchType: 'UNCLASSIFIED_OUT',
      matchLabel: 'Khoản chi chưa rõ — kiểm tra lại TK Nợ (331 / 6427 / 641 / 141)',
      erpRecord: { id: 'unknown-out', name: cparty || desc || 'Khoản chi ngân hàng', code: '6427' },
      suggestedDebit: hintContra || '6427',
      suggestedCredit: targetBankAccount,
      matchScore: 55,
      confidence: 'LOW',
    });
  }

  return finalize({
    matchType: 'OTHER',
    matchLabel: 'Giao dịch chưa xác định',
    erpRecord: { id: 'unknown', name: desc, code: rawRow.refNo },
    suggestedDebit: targetBankAccount,
    suggestedCredit: '131',
    matchScore: 40,
    confidence: 'LOW',
  });
}

// ============================================================================
// 4. PARSER CHÍNH: ĐỌC THẲNG FILE EXCEL / CSV TỪ SHINHAN, ACB, MB, VCB, BIDV & MẪU ERP
// ============================================================================

function isSequentialIndexColumn(matrix, colIdx, startRow) {
  if (colIdx === undefined || colIdx < 0) return false;
  const vals = [];
  for (let r = startRow; r < Math.min(matrix.length, startRow + 15); r++) {
    const raw = matrix[r]?.[colIdx];
    if (raw === '' || raw === null || raw === undefined) continue;
    const n = parseCleanNumber(raw);
    if (n > 0 && Number.isInteger(n)) vals.push(n);
    if (vals.length >= 6) break;
  }
  if (vals.length < 4) return false;
  let monotonicStepOne = true;
  for (let i = 1; i < vals.length; i++) {
    if (vals[i] - vals[i - 1] !== 1) {
      monotonicStepOne = false;
      break;
    }
  }
  return monotonicStepOne && vals[0] <= 5;
}

function inferMissingColumnsFromData(matrix, layout) {
  const colMap = { ...(layout.colMap || {}) };
  const startRow = layout.dataStartIdx || 1;
  const headerRow = Array.isArray(matrix[layout.headerIdx]) ? matrix[layout.headerIdx] : [];
  const subHeaderRow =
    layout.dataStartIdx === layout.headerIdx + 2 && Array.isArray(matrix[layout.headerIdx + 1])
      ? matrix[layout.headerIdx + 1]
      : [];

  // 1. Không bao giờ lấy cột STT tăng dần 1,2,3... làm cột tiền
  if (isSequentialIndexColumn(matrix, colMap.outflow, startRow)) delete colMap.outflow;
  if (isSequentialIndexColumn(matrix, colMap.inflow, startRow)) delete colMap.inflow;
  if (isSequentialIndexColumn(matrix, colMap.amount, startRow)) delete colMap.amount;

  const sampleRows = matrix.slice(startRow, Math.min(matrix.length, startRow + 30));
  const width = Math.max(headerRow.length, subHeaderRow.length, ...sampleRows.map((r) => (Array.isArray(r) ? r.length : 0)));
  const usedCols = new Set(Object.values(colMap).filter((v) => v !== undefined && v !== null));

  // 2. Nếu thiếu cột Nội dung / Diễn giải, tự dò cột văn bản dài nhất (không phải ngày / số tiền / mã ngắn)
  let descHasData = false;
  if (colMap.description !== undefined) {
    descHasData = sampleRows.some((r) => String(r?.[colMap.description] ?? '').trim().length >= 4);
  }
  if (colMap.description === undefined || !descHasData) {
    let bestCol = -1;
    let bestAvgLen = 0;
    for (let c = 0; c < width; c++) {
      if (usedCols.has(c) && c !== colMap.description) continue;
      let totalLen = 0;
      let textCount = 0;
      let numericLikeCount = 0;
      for (const r of sampleRows) {
        const s = String(r?.[c] ?? '').trim();
        if (!s) continue;
        if (parseCleanDate(s) || /^[\d.,+\-()\s]+$/.test(s)) {
          numericLikeCount += 1;
          continue;
        }
        // Có chứa chữ cái -> ứng viên cột diễn giải
        if (/[A-Za-zÀ-ỹ]/.test(s)) {
          totalLen += s.length;
          textCount += 1;
        }
      }
      if (textCount >= 2 && textCount >= numericLikeCount) {
        const avgLen = totalLen / textCount;
        if (avgLen > bestAvgLen && avgLen >= 8) {
          bestAvgLen = avgLen;
          bestCol = c;
        }
      }
    }
    if (bestCol >= 0) {
      colMap.description = bestCol;
      usedCols.add(bestCol);
    }
  }

  // 3. Xây danh sách tên cột gốc của file để người dùng có thể đối chiếu / chỉnh tay nếu cần
  const columnHeaders = [];
  for (let c = 0; c < width; c++) {
    const top = String(headerRow[c] ?? '').trim();
    const sub = String(subHeaderRow[c] ?? '').trim();
    const label = sub && sub !== top ? `${top} — ${sub}`.trim() : top || `Cột ${c + 1}`;
    const sampleCell = sampleRows.find((r) => String(r?.[c] ?? '').trim() !== '')?.[c];
    const sample = sampleCell !== undefined && sampleCell !== null ? String(sampleCell).trim().slice(0, 42) : '';
    columnHeaders.push({ index: c, label, sample });
  }

  return { colMap, columnHeaders };
}

export function parseBankStatementFile(
  fileData,
  fileName = '',
  targetBankAccount = '1121.ACB',
  contextData = {},
  columnOverrides = null
) {
  try {
    let workbook;
    const isCsv = String(fileName || '').toLowerCase().endsWith('.csv');
    if (typeof fileData === 'string' && isCsv) {
      workbook = XLSX.read(fileData, { type: 'string', cellDates: true, raw: false });
    } else if (fileData instanceof ArrayBuffer || ArrayBuffer.isView(fileData)) {
      workbook = XLSX.read(fileData, { type: 'array', cellDates: true });
    } else {
      workbook = XLSX.read(fileData, { type: 'binary', cellDates: true });
    }

    const sheetName =
      workbook.SheetNames.find(
        (s) =>
          normalizeBankText(s).includes('SAO_KE') ||
          normalizeBankText(s).includes('SAO KE') ||
          normalizeBankText(s).includes('STATEMENT') ||
          normalizeBankText(s).includes('HISTORY') ||
          normalizeBankText(s).includes('TRANSACTION')
      ) || workbook.SheetNames[0];

    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet) {
      throw new Error('Không tìm thấy bảng tính hợp lệ trong file.');
    }

    const matrix = XLSX.utils.sheet_to_json(worksheet, { header: 1, defval: '', raw: true });
    if (!Array.isArray(matrix) || matrix.length === 0) {
      throw new Error('File sao kê trống hoặc không có dòng dữ liệu nào.');
    }

    // Nhận diện ngân hàng từ tên file + 15 dòng đầu tiêu đề
    const preambleText = [
      fileName,
      ...matrix.slice(0, 15).map((r) => (Array.isArray(r) ? r.join(' ') : '')),
    ].join(' ');
    const detectedBank = detectBankFromText(preambleText);

    // Tự động dò dòng tiêu đề bảng
    const layout = detectHeaderLayout(matrix);
    if (layout.headerIdx < 0 || layout.score < 4) {
      throw new Error(
        'Không nhận diện được các cột chuẩn (Ngày giao dịch, Diễn giải, Ghi Nợ / Ghi Có hoặc Số tiền). Vui lòng kiểm tra file sao kê hoặc dùng mẫu Excel.'
      );
    }

    const inferred = inferMissingColumnsFromData(matrix, layout);
    const colMap = { ...inferred.colMap };
    const columnHeaders = inferred.columnHeaders;

    // Áp dụng ghi đè cột nếu người dùng chỉnh trên thanh ánh xạ cột
    if (columnOverrides && typeof columnOverrides === 'object') {
      for (const [k, v] of Object.entries(columnOverrides)) {
        if (v === '' || v === null || v === undefined || Number(v) < 0) {
          delete colMap[k];
        } else {
          colMap[k] = Number(v);
        }
      }
    }

    const { dataStartIdx } = layout;
    const parsedItems = [];
    let lastValidDate = '';
    let lastBalance = 0;

    for (let r = dataStartIdx; r < matrix.length; r++) {
      const row = Array.isArray(matrix[r]) ? matrix[r] : [];
      const rowJoinedNorm = normalizeBankText(row.join(' '));
      if (!rowJoinedNorm || isSummaryOrFooterRow(rowJoinedNorm)) continue;

      const rawDateVal = colMap.date !== undefined ? row[colMap.date] : '';
      const parsedDate = parseCleanDate(rawDateVal);
      if (parsedDate) lastValidDate = parsedDate;

      const refVal = colMap.refNo !== undefined ? String(row[colMap.refNo] ?? '').trim() : '';
      const cpartyVal = colMap.counterparty !== undefined ? String(row[colMap.counterparty] ?? '').trim() : '';
      const descVal = colMap.description !== undefined ? String(row[colMap.description] ?? '').trim() : '';
      const hintContraVal = colMap.hintContra !== undefined ? String(row[colMap.hintContra] ?? '').trim() : '';
      const balVal = colMap.balance !== undefined ? parseCleanNumber(row[colMap.balance]) : 0;

      let outflow = colMap.outflow !== undefined ? Math.abs(parseCleanNumber(row[colMap.outflow])) : 0;
      let inflow = colMap.inflow !== undefined ? Math.abs(parseCleanNumber(row[colMap.inflow])) : 0;

      // Hỗ trợ sao kê 1 cột số tiền (âm = chi / dương = thu, hoặc kết hợp cột Loại DR/CR)
      if (outflow === 0 && inflow === 0 && colMap.amount !== undefined) {
        const signedAmt = parseCleanNumber(row[colMap.amount]);
        const typeStr = colMap.type !== undefined ? normalizeBankText(row[colMap.type]) : '';
        if (signedAmt !== 0) {
          if (typeStr) {
            if (
              typeStr === 'IN' ||
              typeStr === 'CO' ||
              typeStr === 'CR' ||
              typeStr === 'CREDIT' ||
              typeStr === 'THU' ||
              typeStr === 'C' ||
              typeStr === '+'
            ) {
              inflow = Math.abs(signedAmt);
            } else {
              outflow = Math.abs(signedAmt);
            }
          } else if (signedAmt > 0) {
            inflow = signedAmt;
          } else {
            outflow = Math.abs(signedAmt);
          }
        }
      }

      // Bỏ qua dòng không phát sinh tiền (tiêu đề phụ / dòng trống)
      if (inflow <= 0 && outflow <= 0) continue;

      const txDate = parsedDate || lastValidDate || getTodayVN();
      if (balVal > 0) lastBalance = balVal;

      const fullRawMemo = descVal || cpartyVal || '';
      const cleanedRow = {
        id: `rec-stmt-${Date.now()}-${r}`,
        stt: parsedItems.length + 1,
        date: txDate,
        refNo: refVal || `SK-${parsedItems.length + 1}`,
        bankAccount: targetBankAccount,
        counterparty: cpartyVal,
        rawDescription: fullRawMemo,
        description: fullRawMemo || 'Giao dịch sao kê ngân hàng',
        outflow: Math.round(outflow),
        inflow: Math.round(inflow),
        balance: Math.round(balVal),
        hintContra: hintContraVal,
      };

      const matched = matchBankStatementRow(cleanedRow, targetBankAccount, contextData);
      parsedItems.push(matched);
    }

    if (parsedItems.length === 0) {
      throw new Error('Đã tìm thấy bảng dữ liệu nhưng không có dòng giao dịch nào phát sinh số tiền > 0.');
    }

    // Nếu sao kê xếp ngược mới nhất lên đầu (VD: MB Bank), số dư cuối kỳ là số dư của dòng mới nhất (đầu danh sách)
    let resolvedClosingBalance = lastBalance;
    if (parsedItems.length >= 2) {
      const firstDate = parsedItems[0]?.date || '';
      const lastDate = parsedItems[parsedItems.length - 1]?.date || '';
      if (firstDate && lastDate && firstDate > lastDate) {
        const newestWithBal = parsedItems.find((it) => Number(it.balance || 0) > 0);
        if (newestWithBal) resolvedClosingBalance = Number(newestWithBal.balance);
      }
    }

    return {
      success: true,
      sheetName,
      detectedBank,
      headerRowIndex: layout.headerIdx + 1,
      detectedColumns: colMap,
      columnHeaders,
      lastBalance: Math.round(resolvedClosingBalance),
      totalRows: parsedItems.length,
      items: parsedItems,
    };
  } catch (err) {
    return {
      success: false,
      error: err.message || 'Lỗi khi đọc file sao kê ngân hàng.',
    };
  }
}

/**
 * Tải file Excel mẫu đối soát (.XLSX) chuẩn TT99
 */
export function downloadStatementTemplateExcel(bankAccount = '1121.ACB') {
  const sampleData = STANDARD_TEST_BANK_STATEMENTS.map((item) => ({
    STT: item.stt,
    'Ngày giao dịch': item.date,
    'Mã tham chiếu': item.refNo.replace('ACB', bankAccount.replace('1121.', '')),
    'Tài khoản trích/nhận': bankAccount,
    'Đối tác / Người nộp - nhận': item.counterparty,
    'Nội dung / Diễn giải': item.description,
    'Ghi Nợ (Tiền ra)': item.outflow,
    'Ghi Có (Tiền vào)': item.inflow,
    'Số dư (VND)': item.balance,
    'TK Đối ứng gợi ý': item.hintContra,
  }));

  const ws = XLSX.utils.json_to_sheet(sampleData);
  ws['!cols'] = [
    { wch: 6 },
    { wch: 14 },
    { wch: 18 },
    { wch: 14 },
    { wch: 32 },
    { wch: 55 },
    { wch: 16 },
    { wch: 16 },
    { wch: 16 },
    { wch: 25 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sao_Ke_Ngan_Hang');
  XLSX.writeFile(wb, `Template_Sao_Ke_${bankAccount}_TT99.xlsx`);
}

/**
 * Tải file CSV mẫu đối soát (.CSV)
 */
export function downloadStatementTemplateCSV(bankAccount = '1121.ACB') {
  const csvContent =
    'Ngay,SoTien,Loai,DienGiai,MaDoiChieu,DoiTac\n' +
    '2026-01-15,150000000,IN,Cty VT Thanh Phat MST 0301111111 CK thanh toan cong no tien xang dau,FT260150001,CTY TNHH VT THANH PHAT\n' +
    '2026-01-15,30000000,IN,Thanh toan giao dich VietQR POS khach le tai tram,FT260150002,KHACH LE VIETQR\n' +
    '2026-01-18,320000000,OUT,UNC thanh toan tien xang dau Petrolimex KV2 theo HD 1C26TPL,FT260180003,PETROLIMEX KV2\n' +
    '2026-01-25,16382268,OUT,Thu lai vay thang 01/2026 khe uoc vay ngan hang,FT260250004,SHINHAN BANK\n' +
    '2026-01-25,11000,OUT,Phi dich vu chuyen khoan ngan hang,FT260250005,SHINHAN BANK';

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `Template_Sao_Ke_${bankAccount}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/**
 * Tính bảng cân đối TK 113 (Tiền đang chuyển — Luân chuyển nội bộ giữa các tài khoản ngân hàng của cùng pháp nhân).
 * Khi nạp đủ sao kê cả 2 đầu chuyển đi & nhận về, tổng Nợ 113 phải bằng tổng Có 113 (chênh lệch = 0 đ).
 */
export function computeAccount113Reconciliation(allJournalEntries = [], selectedPendingRows = []) {
  let postedDebit113 = 0;
  let postedCredit113 = 0;
  let postedDebitCount = 0;
  let postedCreditCount = 0;

  (Array.isArray(allJournalEntries) ? allJournalEntries : []).forEach((je) => {
    if (!je || je.is_cancelled) return;
    const st = String(je.doc_status || je.status || 'POSTED').toUpperCase();
    if (st === 'VOIDED' || st === 'REVERSED' || st === 'CANCELLED') return;
    const dr = String(je.debit_account || '').trim();
    const cr = String(je.credit_account || '').trim();
    const amt = Math.round(Number(je.amount || 0));
    if (amt <= 0) return;
    if (dr === '113' || dr.startsWith('113.')) {
      postedDebit113 += amt;
      postedDebitCount += 1;
    }
    if (cr === '113' || cr.startsWith('113.')) {
      postedCredit113 += amt;
      postedCreditCount += 1;
    }
  });

  let pendingDebit113 = 0;
  let pendingCredit113 = 0;
  let pendingDebitCount = 0;
  let pendingCreditCount = 0;

  (Array.isArray(selectedPendingRows) ? selectedPendingRows : []).forEach((r) => {
    if (!r || r.isDuplicate) return;
    const dr = String(r.suggestedDebit || '').trim();
    const cr = String(r.suggestedCredit || '').trim();
    const amt = Math.round(Number(r.inflow > 0 ? r.inflow : r.outflow || 0));
    if (amt <= 0) return;
    if (dr === '113' || dr.startsWith('113.')) {
      pendingDebit113 += amt;
      pendingDebitCount += 1;
    }
    if (cr === '113' || cr.startsWith('113.')) {
      pendingCredit113 += amt;
      pendingCreditCount += 1;
    }
  });

  const totalDebit113 = postedDebit113 + pendingDebit113;
  const totalCredit113 = postedCredit113 + pendingCredit113;
  const netDiff113 = totalDebit113 - totalCredit113;

  return {
    postedDebit113,
    postedCredit113,
    pendingDebit113,
    pendingCredit113,
    totalDebit113,
    totalCredit113,
    debitCount: postedDebitCount + pendingDebitCount,
    creditCount: postedCreditCount + pendingCreditCount,
    netDiff113,
    isBalanced: Math.abs(netDiff113) <= 1,
    hasActivity: totalDebit113 > 0 || totalCredit113 > 0,
  };
}
