/**
 * bankStatementReconcileEngine.js
 * Bộ máy đọc file sao kê ngân hàng đa định dạng (.xlsx, .xls, .csv) & Tự động đối soát (Auto-Match)
 * Chuẩn hóa theo Thông tư 99/2025/TT-BTC cho Hà Sơn Petro - E-Office
 */

import * as XLSX from 'xlsx';
import { getTodayVN } from './vnDate.js';

// Mẫu 14 giao dịch thực chiến chuẩn Tháng 11/2026 (Khớp sao_ke_acb_11_2026.xlsx)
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
    hintContra: 'Khớp QR M16 (không ghi trùng)',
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
    hintContra: 'Khớp QR M16 (không ghi trùng)',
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
    hintContra: '1111-CH01',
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
    hintContra: '1111-CH02',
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
    hintContra: '131-POS',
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
    hintContra: '338',
  },
];

/**
 * Chuẩn hóa số tiền từ chuỗi hoặc số
 */
function parseCleanNumber(val) {
  if (val === undefined || val === null || val === '') return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  const cleaned = String(val).replace(/,/g, '').replace(/\s/g, '').trim();
  const num = Number(cleaned);
  return isNaN(num) ? 0 : num;
}

/**
 * Chuẩn hóa ngày về YYYY-MM-DD
 */
function parseCleanDate(val) {
  if (!val) return getTodayVN();
  if (val instanceof Date && !isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const str = String(val).trim();
  // YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  // DD/MM/YYYY
  if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(str)) {
    const parts = str.split('/');
    const d = parts[0].padStart(2, '0');
    const m = parts[1].padStart(2, '0');
    const y = parts[2];
    return `${y}-${m}-${d}`;
  }
  // DD-MM-YYYY
  if (/^\d{1,2}-\d{1,2}-\d{4}$/.test(str)) {
    const parts = str.split('-');
    const d = parts[0].padStart(2, '0');
    const m = parts[1].padStart(2, '0');
    const y = parts[2];
    return `${y}-${m}-${d}`;
  }
  return getTodayVN();
}

/**
 * Trích xuất giá trị trường theo danh sách tên cột có thể có
 */
function findRowValue(row, possibleNames) {
  for (const name of possibleNames) {
    if (row[name] !== undefined && row[name] !== null && String(row[name]).trim() !== '') {
      return row[name];
    }
    const lowerName = name.toLowerCase();
    for (const key of Object.keys(row)) {
      if (key.trim().toLowerCase() === lowerName && row[key] !== undefined && row[key] !== null) {
        return row[key];
      }
    }
  }
  return '';
}

/**
 * Bộ quy tắc Auto-Match thông minh chuẩn TT99
 */
export function matchBankStatementRow(rawRow, targetBankAccount = '1121.ACB', contextData = {}) {
  const {
    partners = [],
    creditCustomers = [],
    stations = [],
    isPayrollMonthAlreadyPaid = false,
  } = contextData;

  const inflow = Number(rawRow.inflow || 0);
  const outflow = Number(rawRow.outflow || 0);
  const isInflow = inflow > 0;
  const desc = String(rawRow.description || '').trim();
  const descUpper = desc.toUpperCase();
  const cparty = String(rawRow.counterparty || '').trim();
  const cpartyUpper = cparty.toUpperCase();
  const hintContra = String(rawRow.hintContra || rawRow.contra_account || '').trim().toUpperCase();

  // 1. TIỀN VÀO (INFLOW - BÁO CÓ BC)
  if (isInflow) {
    // 1.1 Khớp QR bán lẻ M16
    if (
      descUpper.includes('QR BAN LE') ||
      descUpper.includes('KHÔNG GHI TRÙNG') ||
      descUpper.includes('KHOP QR') ||
      hintContra.includes('KHỚP QR') ||
      hintContra.includes('M16')
    ) {
      return {
        ...rawRow,
        type: 'IN',
        matchType: 'QR_M16_MATCH',
        matchLabel: 'Khớp Doanh Thu QR Bán Lẻ M16 (Không ghi trùng)',
        erpRecord: {
          id: 'qr-m16',
          name: 'Doanh thu bán lẻ quét mã QR (VNPAY/VietQR) đã hạch toán theo Ca chốt M16',
          code: 'QR-M16',
        },
        suggestedDebit: targetBankAccount,
        suggestedCredit: '5111',
        matchScore: 100,
      };
    }

    // 1.2 Ca bán hàng trạm nộp tiền (1111 -> 1121)
    const isShiftDeposit =
      descUpper.includes('NOP TIEN') ||
      descUpper.includes('CA BAN HANG') ||
      descUpper.includes('TIEN MAT CA') ||
      descUpper.includes('CHT') ||
      cpartyUpper.includes('CHT') ||
      cpartyUpper.includes('LE TRONG HUNG') ||
      cpartyUpper.includes('LÊ TRỌNG HÙNG') ||
      cpartyUpper.includes('NGUYEN VAN NAM') ||
      cpartyUpper.includes('NGUYỄN VĂN NAM') ||
      cpartyUpper.includes('TRAN VAN THINH') ||
      cpartyUpper.includes('TRẦN VĂN THỊNH') ||
      hintContra.startsWith('1111');

    if (isShiftDeposit) {
      let stCode = 'HSP-CH01';
      let stName = 'Trạm Xăng Dầu Hà Sơn 01 (Tô Ký)';
      let credAcc = '1111-CH01';

      if (
        descUpper.includes('CH02') ||
        descUpper.includes('TRAM 02') ||
        descUpper.includes('THIEN AN') ||
        cpartyUpper.includes('NAM') ||
        hintContra.includes('CH02')
      ) {
        stCode = 'HSP-CH02';
        stName = 'Trạm Xăng Dầu Hà Sơn 02 (Thiên An)';
        credAcc = '1111-CH02';
      } else if (descUpper.includes('CH03') || hintContra.includes('CH03')) {
        stCode = 'HSP-CH03';
        stName = 'Trạm Xăng Dầu Hà Sơn 03 (Bình Chánh)';
        credAcc = '1111-CH03';
      } else if (descUpper.includes('CH04') || hintContra.includes('CH04')) {
        stCode = 'HSP-CH04';
        stName = 'Trạm Xăng Dầu Hà Sơn 04 (Củ Chi)';
        credAcc = '1111-CH04';
      }

      return {
        ...rawRow,
        type: 'IN',
        matchType: 'SHIFT_DEPOSIT',
        matchLabel: `Ca bán hàng trạm nộp tiền (${credAcc} -> ${targetBankAccount})`,
        erpRecord: {
          id: `shift-${stCode.toLowerCase()}`,
          name: `${stName} - CHT nộp tiền ca`,
          code: `CA-${stCode}`,
          station_code: stCode,
        },
        suggestedDebit: targetBankAccount,
        suggestedCredit: credAcc,
        matchScore: 100,
      };
    }

    // 1.3 Thu tiền quẹt thẻ máy POS (131-POS -> 1121)
    if (
      descUpper.includes('POS') ||
      descUpper.includes('QUET THE') ||
      cpartyUpper.includes('POS') ||
      hintContra.includes('131-POS')
    ) {
      return {
        ...rawRow,
        type: 'IN',
        matchType: 'POS_131',
        matchLabel: `Thu tiền quẹt thẻ máy POS (131-POS -> ${targetBankAccount})`,
        erpRecord: {
          id: 'pos-settlement',
          name: 'Quyết toán doanh thu máy POS quẹt thẻ khách hàng tại trạm',
          code: rawRow.refNo || 'POS-SETTLE',
        },
        suggestedDebit: targetBankAccount,
        suggestedCredit: '131-POS',
        matchScore: 100,
      };
    }

    // 1.4 Khách hàng B2B chuyển khoản trả nợ (131 -> 1121)
    const matchedCustomer = (partners || []).find((p) => {
      const pName = (p.name || p.company_name || '').toUpperCase();
      const pCode = (p.code || p.customer_code || '').toUpperCase();
      const pTax = (p.tax_code || p.taxCode || '').replace(/\D/g, '');
      return (
        (pCode && (descUpper.includes(pCode) || cpartyUpper.includes(pCode))) ||
        (pTax && pTax.length >= 10 && (descUpper.includes(pTax) || cpartyUpper.includes(pTax))) ||
        (pName && pName.length > 5 && (descUpper.includes(pName) || cpartyUpper.includes(pName)))
      );
    }) || (creditCustomers || []).find((c) => {
      const cCode = (c.customer_code || '').toUpperCase();
      const cName = (c.company_name || '').toUpperCase();
      return (
        (cCode && (descUpper.includes(cCode) || cpartyUpper.includes(cCode))) ||
        (cName && cName.length > 5 && (descUpper.includes(cName) || cpartyUpper.includes(cName)))
      );
    });

    if (matchedCustomer || descUpper.includes('THANH TOAN CONG NO') || descUpper.includes('TRA NO') || hintContra === '131') {
      const custName = matchedCustomer?.name || matchedCustomer?.company_name || cparty || 'Khách hàng B2B';
      const custCode = matchedCustomer?.code || matchedCustomer?.customer_code || '131-B2B';
      return {
        ...rawRow,
        type: 'IN',
        matchType: 'B2B_131',
        matchLabel: `Khách hàng B2B chuyển khoản thanh toán nợ (TK 131)`,
        erpRecord: {
          id: matchedCustomer?.id || custCode,
          name: custName,
          code: custCode,
        },
        suggestedDebit: targetBankAccount,
        suggestedCredit: '131',
        matchScore: matchedCustomer ? 100 : 90,
      };
    }

    // 1.5 Mặc định Tiền vào khác: Lãi tiền gửi / Doanh thu tài chính (TK 515)
    return {
      ...rawRow,
      type: 'IN',
      matchType: 'OTHER_IN',
      matchLabel: `Thu lãi tiền gửi / Doanh thu tài chính (TK 515)`,
      erpRecord: {
        id: 'fin-rev',
        name: desc || 'Lãi tiền gửi ngân hàng phát sinh trong kỳ',
        code: rawRow.refNo || 'TK-515',
      },
      suggestedDebit: targetBankAccount,
      suggestedCredit: '515',
      matchScore: 85,
    };
  }

  // 2. TIỀN RA (OUTFLOW - BÁO NỢ BN / ỦY NHIỆM CHI)
  if (outflow > 0) {
    // 2.1 Chi lương CBNV (TK 334)
    if (
      descUpper.includes('#UNC-LUONG') ||
      descUpper.includes('LUONG') ||
      descUpper.includes('TIEN LUONG') ||
      cpartyUpper.includes('CAN BO NHAN VIEN') ||
      cpartyUpper.includes('NHAN VIEN') ||
      hintContra === '334'
    ) {
      return {
        ...rawRow,
        type: 'OUT',
        matchType: 'PAYROLL_334',
        matchLabel: `Thanh toán bảng lương người lao động (TK 334)`,
        erpRecord: {
          id: 'payroll-monthly',
          name: 'Bảng thanh toán lương CBNV Công ty Tháng 11/2026',
          code: '#UNC-LUONG',
        },
        suggestedDebit: '334',
        suggestedCredit: targetBankAccount,
        matchScore: 100,
        isDoublePayWarning: isPayrollMonthAlreadyPaid,
      };
    }

    // 2.2 Nộp BHXH, BHYT, BHTN (TK 338)
    if (
      descUpper.includes('BHXH') ||
      descUpper.includes('BHYT') ||
      descUpper.includes('BHTN') ||
      cpartyUpper.includes('KHO BAC') ||
      cpartyUpper.includes('BAO HIEM XA HOI') ||
      hintContra === '338' ||
      hintContra === '3383'
    ) {
      return {
        ...rawRow,
        type: 'OUT',
        matchType: 'TAX_INSURANCE_338',
        matchLabel: `Nộp BHXH, BHYT, BHTN cho cơ quan nhà nước (TK 338)`,
        erpRecord: {
          id: 'ins-bhxh',
          name: 'Kho bạc Nhà nước / Cơ quan Bảo hiểm Xã hội',
          code: 'BHXH-TT99',
        },
        suggestedDebit: '338',
        suggestedCredit: targetBankAccount,
        matchScore: 100,
      };
    }

    // 2.3 Trích thu lãi vay ngân hàng (TK 635)
    if (
      descUpper.includes('THU LAI VAY') ||
      descUpper.includes('TRA LAI VAY') ||
      descUpper.includes('LAI VAY') ||
      descUpper.includes('TRICH LAI') ||
      descUpper.includes('HDTD-') ||
      hintContra === '635'
    ) {
      return {
        ...rawRow,
        type: 'OUT',
        matchType: 'LOAN_INTEREST_635',
        matchLabel: `Trích thu nợ lãi vay ngân hàng (Nợ 635 / Có ${targetBankAccount})`,
        erpRecord: {
          id: 'loan-int',
          name: desc || 'Chi phí lãi vay hợp lệ thuế phát sinh trong kỳ',
          code: rawRow.refNo || 'LAI-635',
        },
        suggestedDebit: '635',
        suggestedCredit: targetBankAccount,
        matchScore: 100,
      };
    }

    // 2.4 Trích nợ gốc vay ngân hàng (TK 341)
    if (
      (descUpper.includes('THU NO GOC') ||
        descUpper.includes('TRA NO GOC') ||
        descUpper.includes('TRICH NO GOC') ||
        descUpper.includes('KHE UOC') ||
        descUpper.includes('KU-') ||
        descUpper.includes('KUNN-') ||
        hintContra === '341') &&
      !descUpper.includes('LAI VAY') &&
      !descUpper.includes('THU LAI')
    ) {
      return {
        ...rawRow,
        type: 'OUT',
        matchType: 'LOAN_PRINCIPAL_341',
        matchLabel: `Trích nợ gốc vay ngân hàng (Nợ 341 / Có ${targetBankAccount})`,
        erpRecord: {
          id: 'loan-prin',
          name: desc || 'Khế ước nhận nợ vay ngân hàng',
          code: rawRow.refNo || 'VAY-341',
        },
        suggestedDebit: '341',
        suggestedCredit: targetBankAccount,
        matchScore: 100,
      };
    }

    // 2.5 Thanh toán Nhà Cung Cấp đầu vào (TK 331)
    const matchedSupplier = (partners || []).find((p) => {
      const pName = (p.name || p.company_name || '').toUpperCase();
      const pTax = (p.tax_code || p.taxCode || '').replace(/\D/g, '');
      return (
        (pTax && pTax.length >= 10 && (descUpper.includes(pTax) || cpartyUpper.includes(pTax))) ||
        (pName && pName.length > 5 && (descUpper.includes(pName) || cpartyUpper.includes(pName)))
      );
    });

    const isCommonSupplier =
      matchedSupplier ||
      descUpper.includes('PETROLIMEX') ||
      cpartyUpper.includes('PETROLIMEX') ||
      descUpper.includes('PVOIL') ||
      cpartyUpper.includes('PVOIL') ||
      descUpper.includes('CASTROL') ||
      cpartyUpper.includes('CASTROL') ||
      descUpper.includes('DIEN LUC') ||
      cpartyUpper.includes('DIEN LUC') ||
      descUpper.includes('TOA NHA') ||
      cpartyUpper.includes('TOA NHA') ||
      descUpper.includes('PHAN MEM') ||
      cpartyUpper.includes('PHAN MEM') ||
      descUpper.includes('HOANG GIA') ||
      hintContra === '331';

    if (isCommonSupplier) {
      const suppName = matchedSupplier?.name || matchedSupplier?.company_name || cparty || 'Nhà cung cấp';
      return {
        ...rawRow,
        type: 'OUT',
        matchType: 'SUPPLIER_331',
        matchLabel: `Thanh toán công nợ mua hàng / dịch vụ đầu vào (TK 331)`,
        erpRecord: {
          id: matchedSupplier?.id || 'supp-331',
          name: suppName,
          code: matchedSupplier?.code || rawRow.refNo || 'NCC-331',
        },
        suggestedDebit: '331',
        suggestedCredit: targetBankAccount,
        matchScore: 98,
      };
    }

    // 2.6 Đề nghị thanh toán chi phí trạm (TK 641 / 642)
    if (
      descUpper.includes('#UNC-') ||
      descUpper.includes('DE NGHI CHI') ||
      descUpper.includes('PCCC') ||
      descUpper.includes('CHI PHI') ||
      hintContra === '641' ||
      hintContra === '642'
    ) {
      const expAcc = hintContra === '641' || descUpper.includes('TRAM') ? '641' : '642';
      return {
        ...rawRow,
        type: 'OUT',
        matchType: 'REQUEST_PAYMENT',
        matchLabel: `Thanh toán chi phí vận hành trạm / quản lý (TK ${expAcc})`,
        erpRecord: {
          id: 'exp-req',
          name: desc || 'Chi phí đã được phê duyệt thanh toán',
          code: rawRow.refNo || 'EXP-TT',
          expense_account: expAcc,
        },
        suggestedDebit: expAcc,
        suggestedCredit: targetBankAccount,
        matchScore: 95,
      };
    }

    // 2.7 Mặc định Chi phí khác (TK 642)
    return {
      ...rawRow,
      type: 'OUT',
      matchType: 'OTHER_OUT',
      matchLabel: `Phí quản lý tài khoản / Phí dịch vụ ngân hàng (TK 642)`,
      erpRecord: {
        id: 'bank-fee',
        name: desc || 'Phí duy trì tài khoản / phí giao dịch ngân hàng',
        code: rawRow.refNo || 'FEE-642',
      },
      suggestedDebit: '642',
      suggestedCredit: targetBankAccount,
      matchScore: 85,
    };
  }

  // Fallback nếu không có số tiền
  return {
    ...rawRow,
    type: 'OTHER',
    matchType: 'OTHER',
    matchLabel: 'Giao dịch chưa xác định',
    erpRecord: { id: 'unknown', name: desc, code: rawRow.refNo },
    suggestedDebit: targetBankAccount,
    suggestedCredit: '1111-CH01',
    matchScore: 50,
  };
}

/**
 * Phân tích file sao kê ngân hàng (.xlsx, .xls, .csv)
 * Trả về mảng các dòng sao kê kèm theo đối khớp thông minh
 */
export function parseBankStatementFile(fileData, fileName, targetBankAccount = '1121.ACB', contextData = {}) {
  try {
    let workbook;
    if (typeof fileData === 'string' && fileName.endsWith('.csv')) {
      workbook = XLSX.read(fileData, { type: 'string', cellDates: true });
    } else {
      workbook = XLSX.read(fileData, { type: 'binary', cellDates: true });
    }

    const sheetName =
      workbook.SheetNames.find((s) => s.toLowerCase().includes('sao_ke') || s.toLowerCase().includes('statement')) ||
      workbook.SheetNames[0];

    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet) {
      throw new Error('Không tìm thấy bảng tính hợp lệ trong file!');
    }

    const rawRows = XLSX.utils.sheet_to_json(worksheet, { defval: '' });
    if (!Array.isArray(rawRows) || rawRows.length === 0) {
      throw new Error('File sao kê trống hoặc không có dòng dữ liệu nào!');
    }

    const parsedItems = [];
    rawRows.forEach((r, idx) => {
      // 1. Tìm các cột
      const rawDate = findRowValue(r, ['Ngày giao dịch', 'Ngày GD', 'Ngày', 'Ngay', 'Date', 'Booking Date', 'NGAY_GD']);
      const refNo = findRowValue(r, ['Mã tham chiếu', 'Số tham chiếu', 'Mã giao dịch', 'RefNo', 'MaThamChieu', 'SoGD', 'Số GD', 'MaDoiChieu', 'STT']) || `REF-${Date.now()}-${idx + 1}`;
      const cparty = findRowValue(r, ['Đối tác / Người nộp - nhận', 'Đối tác', 'Người nộp - nhận', 'Người nộp / nhận', 'Người nhận', 'DoiTac', 'Counterparty', 'Tên đối tác', 'Beneficiary']);
      const desc = findRowValue(r, ['Nội dung / Diễn giải', 'Nội dung', 'Diễn giải', 'DienGiai', 'Description', 'Details', 'Remark']);
      const hintContra = findRowValue(r, ['TK Đối ứng gợi ý', 'TK Đối ứng', 'Đối ứng', 'TK_DOI_UNG', 'TK Đối ứng']);

      // 2. Tìm số tiền vào/ra
      let outflow = parseCleanNumber(findRowValue(r, ['Ghi Nợ (Tiền ra)', 'Ghi Nợ', 'Tiền ra', 'Nợ', 'Debit', 'Outflow', 'GHI_NO']));
      let inflow = parseCleanNumber(findRowValue(r, ['Ghi Có (Tiền vào)', 'Ghi Có', 'Tiền vào', 'Có', 'Credit', 'Inflow', 'GHI_CO']));

      // Hỗ trợ định dạng mẫu template CSV: Ngay,SoTien,Loai,DienGiai,MaDoiChieu,DoiTac
      const amount = parseCleanNumber(findRowValue(r, ['SoTien', 'Số Tiền', 'Amount']));
      const typeStr = String(findRowValue(r, ['Loai', 'Loại', 'Type'])).toUpperCase();
      if (amount > 0 && outflow === 0 && inflow === 0) {
        if (typeStr === 'IN' || typeStr === 'CÓ' || typeStr === 'CREDIT') {
          inflow = amount;
        } else {
          outflow = amount;
        }
      }

      // Nếu cả 2 đều bằng 0 thì bỏ qua dòng rác/tiêu đề phụ
      if (inflow <= 0 && outflow <= 0) return;

      const cleanedRow = {
        id: `rec-stmt-${Date.now()}-${idx + 1}`,
        stt: idx + 1,
        date: parseCleanDate(rawDate),
        refNo: String(refNo).trim(),
        bankAccount: targetBankAccount,
        counterparty: String(cparty).trim() || 'Giao dịch ngân hàng',
        description: String(desc).trim() || 'Giao dịch sao kê tài khoản ngân hàng',
        outflow,
        inflow,
        balance: parseCleanNumber(findRowValue(r, ['Số dư (VND)', 'Số dư', 'SoDu', 'Balance'])),
        hintContra: String(hintContra).trim(),
      };

      // Tự động phân tích & đối khớp
      const matched = matchBankStatementRow(cleanedRow, targetBankAccount, contextData);
      parsedItems.push(matched);
    });

    return {
      success: true,
      sheetName,
      totalRows: parsedItems.length,
      items: parsedItems,
    };
  } catch (err) {
    return {
      success: false,
      error: err.message || 'Lỗi khi đọc file sao kê ngân hàng',
    };
  }
}

/**
 * Tải file Excel mẫu đối soát (.XLSX) chuẩn ACB/VCB
 */
export function downloadStatementTemplateExcel(bankAccount = '1121.ACB') {
  const sampleData = STANDARD_TEST_BANK_STATEMENTS.map((item) => ({
    'STT': item.stt,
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
  // Đặt độ rộng cột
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
    '2026-11-18,280000000,IN,CHT CH01 Le Trong Hung nop tien mat ca ban hang HSP-CH01,ACB-20261118-003,LE TRONG HUNG\n' +
    '2026-11-18,380000000,IN,CHT CH02 Nguyen Van Nam nop tien mat ca ban hang HSP-CH02,ACB-20261118-004,NGUYEN VAN NAM\n' +
    '2026-11-18,150000000,IN,Cty VT Thanh Phat MST 0301111111 CK thanh toan cong no tien xang dau,ACB-20261118-005,CTY TNHH VT THANH PHAT\n' +
    '2026-11-18,30000000,IN,Thanh toan giao dich may POS quet the khach hang cac tram,ACB-20261118-006,ACB POS SETTLEMENT\n' +
    '2026-11-18,1000000000,OUT,UNC thanh toan tien xang dau Petrolimex KV2 theo HD 1C26TPL,ACB-20261118-007,PETROLIMEX KV2\n' +
    '2026-11-18,20000000,OUT,THU NO GOC KHE UOC VAY ACB KUNN-ACB-2026-01,ACB-20261118-008,NGAN HANG ACB\n' +
    '2026-11-18,1500000,OUT,THU LAI VAY THANG 11 KHE UOC VAY ACB,ACB-20261118-009,NGAN HANG ACB\n' +
    '2026-11-28,33979500,OUT,#UNC-LUONG Chi tra tien luong thang 11/2026 chuyen khoan qua ACB,ACB-20261128-013,CAN BO NHAN VIEN\n' +
    '2026-11-28,12160000,OUT,Nop BHXH-BHYT-BHTN thang 11/2026 theo thong bao co quan BHXH,ACB-20261128-014,KHO BAC NHA NUOC';

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `Template_Sao_Ke_${bankAccount}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}
