/**
 * excelSheetToolkit.js — Bộ máy Chuẩn hóa Import / Export / Tải Mẫu Excel toàn hệ thống ERP
 *
 * Đặc điểm cốt lõi:
 * 1. Mọi file Excel xuất ra (cả "Tải mẫu" lẫn "Xuất dữ liệu") ĐỀU có ít nhất 2 Sheet:
 *    - Sheet 1: Dữ liệu chính (giữ nguyên tên cột để có thể sửa và nhập ngược lại 100%)
 *    - Sheet 2 (`Truong_Mau_Tham_Chieu`): Bảng giải thích chi tiết từng cột (Bắt buộc/Tùy chọn,
 *      định dạng, giá trị hợp lệ động theo đúng Trạm/TK Ngân hàng/TK TT99 thật của công ty, ví dụ mẫu)
 * 2. Bộ đọc Import chuẩn hóa tiếng Việt không dấu, hỗ trợ nhiều tên cột đồng nghĩa, kiểm tra từng dòng
 *    và trả về rõ danh sách dòng hợp lệ vs dòng lỗi (kèm số thứ tự dòng Excel).
 * 3. Pure utility — không gọi React/DOM trực tiếp trong phần build workbook để test 100% trên Node.js.
 */

import {
  XLSX,
  buildStyledDataSheet,
  applyReferenceSheetStyles,
  normalizeFuelCatalogRow,
} from './excelStyleHelpers.js';
import { buildCompanyFileSlug } from './excelTemplateGenerator.js';
import { getEffectiveChartOfAccounts } from './tt99CustomAccounts.js';
import { buildExportFooterText } from '../services/exportService.js';

function stripVn(str = '') {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function parseFlexibleNumber(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  const s = String(raw ?? '').trim();
  if (!s) return 0;
  let cleaned = s.replace(/[^\d.,-]/g, '');
  if (!cleaned) return 0;
  const dots = (cleaned.match(/\./g) || []).length;
  const commas = (cleaned.match(/,/g) || []).length;
  if (dots > 0 && commas > 0) {
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (dots > 1) {
    cleaned = cleaned.replace(/\./g, '');
  } else if (commas > 1) {
    cleaned = cleaned.replace(/,/g, '');
  } else if (commas === 1) {
    const [, dec] = cleaned.split(',');
    cleaned = dec && dec.length === 3 ? cleaned.replace(',', '') : cleaned.replace(',', '.');
  } else if (dots === 1) {
    const [, dec] = cleaned.split('.');
    if (dec && dec.length === 3 && cleaned.replace('-', '').length >= 5) {
      cleaned = cleaned.replace('.', '');
    }
  }
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

export function parseFlexibleDate(raw) {
  if (raw == null || raw === '') return '';
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  if (typeof raw === 'number' && raw > 20000 && raw < 80000) {
    const dt = new Date(Math.round((raw - 25569) * 86400 * 1000));
    if (!Number.isNaN(dt.getTime())) return dt.toISOString().slice(0, 10);
  }
  const s = String(raw).trim();
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  const vn = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (vn) return `${vn[3]}-${vn[2].padStart(2, '0')}-${vn[1].padStart(2, '0')}`;
  return '';
}

/**
 * Định nghĩa chuẩn 7 phân hệ Import / Export kèm đầy đủ mô tả trường cho Sheet kế bên (`Truong_Mau_Tham_Chieu`)
 */
export const EXCEL_MODULE_SCHEMAS = {
  PARTNERS: {
    key: 'PARTNERS',
    title: 'Danh mục Khách hàng B2B & Nhà cung cấp (131 / 331)',
    filePrefix: 'Danh_Muc_KH_NCC',
    dataSheetName: 'Danh_Muc_KH_NCC',
    reportType: 'GENERAL_LEDGER',
    columns: [
      {
        key: 'partner_type',
        header: 'Loại Đối Tác',
        width: 16,
        required: true,
        format: 'Mã chọn',
        validValues: 'CUSTOMER (Khách B2B) | SUPPLIER (Nhà cung cấp) | BOTH (Cả hai)',
        example: 'CUSTOMER',
        synonyms: ['loai doi tac', 'loai', 'nhom doi tuong', 'phan loai'],
      },
      {
        key: 'code',
        header: 'Mã Đối Tác',
        width: 16,
        required: false,
        format: 'Chữ in liền không dấu',
        validValues: 'Tự đặt duy nhất (để trống hệ thống tự sinh)',
        example: 'KH-001',
        synonyms: ['ma doi tac', 'ma kh', 'ma ncc', 'ma doi tuong', 'code'],
      },
      {
        key: 'name',
        header: 'Tên Doanh Nghiệp / Đối Tác',
        width: 38,
        required: true,
        format: 'Chữ',
        validValues: 'Tên đầy đủ theo Giấy phép ĐKKD / Hóa đơn',
        example: 'Công ty TNHH Vận tải Minh Anh',
        synonyms: ['ten doanh nghiep', 'ten doi tac', 'ten khach hang', 'ten ncc', 'khach hang', 'nha cung cap', 'ten'],
      },
      {
        key: 'tax_code',
        header: 'Mã Số Thuế',
        width: 16,
        required: false,
        format: 'Chuỗi 10 hoặc 14 ký tự',
        validValues: 'Khóa đối chiếu chống trùng hóa đơn HĐĐT (VD: 0301234567)',
        example: '0301234567',
        synonyms: ['ma so thue', 'mst', 'tax code'],
      },
      {
        key: 'phone',
        header: 'Điện Thoại',
        width: 15,
        required: false,
        format: 'Chuỗi số',
        validValues: 'SĐT liên hệ / kế toán đối tác',
        example: '0909123456',
        synonyms: ['dien thoai', 'sdt', 'so dien thoai', 'phone'],
      },
      {
        key: 'email',
        header: 'Email',
        width: 26,
        required: false,
        format: 'Email',
        validValues: 'Email nhận hóa đơn / đối chiếu công nợ',
        example: 'ketoan@minhanh.vn',
        synonyms: ['email', 'thu dien tu'],
      },
      {
        key: 'address',
        header: 'Địa Chỉ',
        width: 34,
        required: false,
        format: 'Chữ',
        validValues: 'Địa chỉ xuất hóa đơn',
        example: 'Quận 1, TP. Hồ Chí Minh',
        synonyms: ['dia chi', 'address'],
      },
      {
        key: 'credit_limit',
        header: 'Hạn Mức Công Nợ (VNĐ)',
        width: 22,
        required: false,
        format: 'Số nguyên VNĐ',
        validValues: '>= 0 (áp dụng cho Khách B2B)',
        example: 200000000,
        type: 'money',
        synonyms: ['han muc cong no', 'han muc', 'han muc no'],
      },
      {
        key: 'payment_term_days',
        header: 'Số Ngày Nợ Tối Đa',
        width: 18,
        required: false,
        format: 'Số nguyên (ngày)',
        validValues: '0, 7, 15, 30, 45...',
        example: 15,
        type: 'number',
        synonyms: ['so ngay no', 'han thanh toan', 'ngay no'],
      },
      {
        key: 'opening_balance',
        header: 'Công Nợ Đầu Kỳ (VNĐ)',
        width: 22,
        required: false,
        format: 'Số nguyên VNĐ',
        validValues: 'Dư Nợ đầu kỳ (KH 131) hoặc Dư Có đầu kỳ (NCC 331)',
        example: 40000000,
        type: 'money',
        synonyms: ['cong no dau ky', 'du no dau ky', 'du co dau ky', 'no dau ky', 'so du dau ky'],
      },
      {
        key: 'station_code',
        header: 'Mã Cửa Hàng Phụ Trách',
        width: 20,
        required: false,
        format: 'Mã Trạm',
        validValues: 'Xem bảng Mã Cửa Hàng phía dưới (để trống = Toàn công ty)',
        example: 'HSP-CH01',
        synonyms: ['ma cua hang', 'ma tram', 'tram phu trach', 'cua hang'],
      },
    ],
    sampleRows: [
      {
        partner_type: 'CUSTOMER',
        code: 'KH-001',
        name: 'Công ty TNHH Vận tải Minh Anh',
        tax_code: '0301234567',
        phone: '0909123456',
        email: 'ketoan@minhanh.vn',
        address: 'Quận 1, TP. Hồ Chí Minh',
        credit_limit: 200000000,
        payment_term_days: 15,
        opening_balance: 40000000,
        station_code: 'HSP-CH01',
      },
      {
        partner_type: 'SUPPLIER',
        code: 'NCC-001',
        name: 'Tổng Công ty Dầu Việt Nam (PVOIL)',
        tax_code: '0305795054',
        phone: '02839106990',
        email: 'sales@pvoil.vn',
        address: 'Quận 1, TP. Hồ Chí Minh',
        credit_limit: 0,
        payment_term_days: 10,
        opening_balance: 150000000,
        station_code: '',
      },
    ],
  },

  ITEMS: {
    key: 'ITEMS',
    title: 'Danh mục Hàng hóa / Nhiên liệu / Vật tư (VTHH)',
    filePrefix: 'Danh_Muc_Hang_Hoa_VTHH',
    dataSheetName: 'Danh_Muc_VTHH',
    reportType: 'INVENTORY_SUMMARY',
    columns: [
      {
        key: 'item_code',
        header: 'Mã Hàng Hóa',
        width: 18,
        required: true,
        format: 'Chữ in liền không dấu',
        validValues: 'Duy nhất (VD: RON95_III, E5_RON92, DO_005S, NHOT_1L)',
        example: 'RON95_III',
        synonyms: ['ma hang hoa', 'ma hang', 'ma vthh', 'ma nhien lieu', 'code'],
      },
      {
        key: 'item_name',
        header: 'Tên Hàng Hóa / Dịch Vụ',
        width: 34,
        required: true,
        format: 'Chữ',
        validValues: 'Tên chuẩn khớp hóa đơn đầu vào/đầu ra',
        example: 'Xăng RON 95-III',
        synonyms: ['ten hang hoa', 'ten hang', 'ten vthh', 'ten mat hang', 'name'],
      },
      {
        key: 'item_type',
        header: 'Loại VTHH',
        width: 16,
        required: false,
        format: 'Mã chọn',
        validValues: 'NHIEN_LIEU | HANG_HOA | DICH_VU | CCDC',
        example: 'NHIEN_LIEU',
        synonyms: ['loai vthh', 'loai hang', 'tinh chat', 'loai'],
      },
      {
        key: 'item_group',
        header: 'Nhóm Hàng',
        width: 22,
        required: false,
        format: 'Chữ',
        validValues: 'Xăng dầu | Dầu nhớt phụ trợ | Dịch vụ vận tải | Vật tư trạm',
        example: 'Xăng dầu',
        synonyms: ['nhom hang', 'nhom vthh', 'nhom'],
      },
      {
        key: 'unit',
        header: 'ĐVT',
        width: 12,
        required: true,
        format: 'Chữ',
        validValues: 'Lít | Lon | Chai | Thùng | Chuyến | Cái',
        example: 'Lít',
        synonyms: ['dvt', 'don vi tinh', 'don vi', 'unit'],
      },
      {
        key: 'vat_rate',
        header: 'Thuế Suất GTGT (%)',
        width: 18,
        required: false,
        format: 'Số (0, 8, 10) hoặc KKKNT',
        validValues: '0 | 5 | 8 | 10 | KKKNT',
        example: 10,
        synonyms: ['thue suat gtgt', 'thue suat', 'vat'],
      },
      {
        key: 'env_tax_per_unit',
        header: 'Thuế BVMT (đ/ĐVT)',
        width: 18,
        required: false,
        format: 'Số nguyên VNĐ',
        validValues: '0, 1000, 2000... (cộng vào giá vốn 1561)',
        example: 2000,
        type: 'money',
        synonyms: ['thue bvmt', 'bvmt', 'phi bvmt'],
      },
      {
        key: 'warehouse_account',
        header: 'TK Kho',
        width: 12,
        required: false,
        format: 'Mã TK TT99',
        validValues: '1561 (Xăng dầu) | 1567 (Dầu nhớt) | 152 | 153 | 1562',
        example: '1561',
        synonyms: ['tk kho', 'tai khoan kho'],
      },
      {
        key: 'revenue_account',
        header: 'TK Doanh Thu',
        width: 14,
        required: false,
        format: 'Mã TK TT99',
        validValues: '5111 (Bán hàng) | 5113 (Dịch vụ)',
        example: '5111',
        synonyms: ['tk doanh thu', 'tai khoan doanh thu'],
      },
      {
        key: 'expense_cogs_account',
        header: 'TK Giá Vốn',
        width: 14,
        required: false,
        format: 'Mã TK TT99',
        validValues: '632 (Giá vốn hàng bán) | 641 | 642',
        example: '632',
        synonyms: ['tk gia von', 'tk chi phi', 'tai khoan gia von'],
      },
    ],
    sampleRows: [
      {
        item_code: 'RON95_III',
        item_name: 'Xăng RON 95-III',
        item_type: 'NHIEN_LIEU',
        item_group: 'Xăng dầu',
        unit: 'Lít',
        vat_rate: 10,
        env_tax_per_unit: 2000,
        warehouse_account: '1561',
        revenue_account: '5111',
        expense_cogs_account: '632',
      },
      {
        item_code: 'DO_005S',
        item_name: 'Dầu DO 0.05S-II',
        item_type: 'NHIEN_LIEU',
        item_group: 'Xăng dầu',
        unit: 'Lít',
        vat_rate: 10,
        env_tax_per_unit: 1000,
        warehouse_account: '1561',
        revenue_account: '5111',
        expense_cogs_account: '632',
      },
      {
        item_code: 'NHOT_1L',
        item_name: 'Dầu nhớt động cơ 1L',
        item_type: 'HANG_HOA',
        item_group: 'Dầu nhớt phụ trợ',
        unit: 'Lon',
        vat_rate: 10,
        env_tax_per_unit: 0,
        warehouse_account: '1567',
        revenue_account: '5111',
        expense_cogs_account: '632',
      },
    ],
  },

  FIXED_ASSETS: {
    key: 'FIXED_ASSETS',
    title: 'Danh mục TSCĐ (TK 211/214) & CCDC Trả trước (TK 242)',
    filePrefix: 'Danh_Muc_TSCD_CCDC',
    dataSheetName: 'Danh_Muc_TSCD_CCDC',
    reportType: 'GENERAL_LEDGER',
    columns: [
      {
        key: 'asset_kind',
        header: 'Phân Loại (TSCD/CCDC)',
        width: 22,
        required: true,
        format: 'Mã chọn',
        validValues: 'TSCD (Nguyên giá >= 30tr, TK 211/214) | CCDC (TK 242)',
        example: 'TSCD',
        synonyms: ['phan loai', 'loai tai san', 'loai', 'kind'],
      },
      {
        key: 'asset_code',
        header: 'Mã Tài Sản / CCDC',
        width: 18,
        required: true,
        format: 'Chữ in liền không dấu',
        validValues: 'VD: TSCD-001, CCDC-001',
        example: 'TSCD-001',
        synonyms: ['ma tai san', 'ma tscd', 'ma ccdc', 'ma ts', 'code'],
      },
      {
        key: 'asset_name',
        header: 'Tên Tài Sản / Công Cụ Dụng Cụ',
        width: 36,
        required: true,
        format: 'Chữ',
        validValues: 'Tên đầy đủ tài sản / trụ bơm / bồn bể / thiết bị',
        example: 'Cột bơm điện tử Tatsuno 4 vòi',
        synonyms: ['ten tai san', 'ten tscd', 'ten ccdc', 'ten ts', 'name'],
      },
      {
        key: 'station_code',
        header: 'Mã Cửa Hàng / Bộ Phận SD',
        width: 22,
        required: false,
        format: 'Mã Trạm hoặc VP',
        validValues: 'Mã Cửa hàng (hạch toán 641) hoặc VP (hạch toán 642)',
        example: 'HSP-CH01',
        synonyms: ['ma cua hang', 'ma tram', 'bo phan', 'don vi sd', 'vi tri'],
      },
      {
        key: 'start_date',
        header: 'Ngày Ghi Tăng',
        width: 15,
        required: true,
        format: 'YYYY-MM-DD hoặc DD/MM/YYYY',
        validValues: 'Ngày bắt đầu tính khấu hao / phân bổ',
        example: '2026-01-01',
        type: 'date',
        synonyms: ['ngay ghi tang', 'ngay su dung', 'ngay dua vao su dung', 'ngay bat dau'],
      },
      {
        key: 'original_cost',
        header: 'Nguyên Giá (VNĐ)',
        width: 20,
        required: true,
        format: 'Số nguyên VNĐ',
        validValues: '> 0 (chưa gồm thuế GTGT được khấu trừ)',
        example: 240000000,
        type: 'money',
        synonyms: ['nguyen gia', 'gia tri ban dau', 'tong gia tri', 'chi phi'],
      },
      {
        key: 'useful_months',
        header: 'Số Tháng KH / Phân Bổ',
        width: 20,
        required: true,
        format: 'Số nguyên (tháng)',
        validValues: 'TSCĐ: 36–240 tháng | CCDC 242: tối đa 36 tháng',
        example: 60,
        type: 'number',
        synonyms: ['so thang', 'so thang kh', 'thoi gian khau hao', 'so ky phan bo'],
      },
      {
        key: 'opening_accumulated',
        header: 'Đã KH / Phân Bổ Đầu Kỳ (VNĐ)',
        width: 26,
        required: false,
        format: 'Số nguyên VNĐ',
        validValues: '>= 0 và <= Nguyên giá (mới mua trong kỳ để 0)',
        example: 40000000,
        type: 'money',
        synonyms: ['da khau hao', 'hao mon luy ke', 'luy ke dau ky', 'da phan bo'],
      },
      {
        key: 'expense_account',
        header: 'TK Chi Phí (641/642)',
        width: 18,
        required: false,
        format: 'Mã TK TT99',
        validValues: '641 (Tại cửa hàng) | 642 (Tại Văn phòng)',
        example: '641',
        synonyms: ['tk chi phi', 'tai khoan chi phi'],
      },
    ],
    sampleRows: [
      {
        asset_kind: 'TSCD',
        asset_code: 'TSCD-001',
        asset_name: 'Cột bơm điện tử Tatsuno 4 vòi',
        station_code: 'HSP-CH01',
        start_date: '2025-01-01',
        original_cost: 240000000,
        useful_months: 60,
        opening_accumulated: 48000000,
        expense_account: '641',
      },
      {
        asset_kind: 'CCDC',
        asset_code: 'CCDC-001',
        asset_name: 'Bộ bình PCCC & thiết bị đo kiểm bồn',
        station_code: 'HSP-CH01',
        start_date: '2026-01-01',
        original_cost: 18000000,
        useful_months: 18,
        opening_accumulated: 0,
        expense_account: '641',
      },
    ],
  },

  EMPLOYEES: {
    key: 'EMPLOYEES',
    title: 'Danh sách Nhân sự & Hồ sơ Lương 2026',
    filePrefix: 'Danh_Sach_Nhan_Su',
    dataSheetName: 'Danh_Sach_Nhan_Su',
    reportType: 'PAYROLL',
    columns: [
      {
        key: 'emp_code',
        header: 'Mã Nhân Viên',
        width: 16,
        required: true,
        format: 'Chữ in liền không dấu',
        validValues: 'Duy nhất (VD: NV-001, CHT-01)',
        example: 'NV-001',
        synonyms: ['ma nhan vien', 'ma nv', 'emp code', 'code'],
      },
      {
        key: 'full_name',
        header: 'Họ và Tên',
        width: 28,
        required: true,
        format: 'Chữ',
        validValues: 'Họ tên đầy đủ theo CCCD',
        example: 'Nguyễn Văn An',
        synonyms: ['ho va ten', 'ho ten', 'ten nhan vien', 'full name'],
      },
      {
        key: 'role_title',
        header: 'Chức Danh',
        width: 24,
        required: false,
        format: 'Chữ',
        validValues: 'Cửa hàng trưởng | Nhân viên bán hàng | Kế toán | Giám đốc',
        example: 'Nhân viên bán hàng',
        synonyms: ['chuc danh', 'chuc vu', 'vi tri', 'role'],
      },
      {
        key: 'station_code',
        header: 'Mã Cửa Hàng / Bộ Phận',
        width: 20,
        required: false,
        format: 'Mã Trạm hoặc VP',
        validValues: 'Mã Cửa hàng (hạch toán 641) hoặc VP (hạch toán 642)',
        example: 'HSP-CH01',
        synonyms: ['ma cua hang', 'ma tram', 'tram', 'bo phan', 'phong ban'],
      },
      {
        key: 'base_salary',
        header: 'Lương Cơ Bản (VNĐ)',
        width: 20,
        required: true,
        format: 'Số nguyên VNĐ',
        validValues: '>= Lương tối thiểu vùng (2026)',
        example: 8000000,
        type: 'money',
        synonyms: ['luong co ban', 'luong chinh', 'muc luong', 'base salary'],
      },
      {
        key: 'insurance_salary',
        header: 'Lương Đóng BHXH (VNĐ)',
        width: 22,
        required: false,
        format: 'Số nguyên VNĐ',
        validValues: 'Để trống hoặc 0 nếu chưa đóng BHXH',
        example: 5310000,
        type: 'money',
        synonyms: ['luong dong bhxh', 'luong bhxh', 'muc dong bhxh'],
      },
      {
        key: 'dependents_count',
        header: 'Số Người Phụ Thuộc',
        width: 18,
        required: false,
        format: 'Số nguyên >= 0',
        validValues: 'Mỗi NPT giảm trừ 6.200.000 đ/tháng (luật 2026)',
        example: 1,
        type: 'number',
        synonyms: ['so nguoi phu thuoc', 'npt', 'nguoi phu thuoc'],
      },
      {
        key: 'phone',
        header: 'Số Điện Thoại',
        width: 15,
        required: false,
        format: 'Chuỗi số',
        validValues: 'SĐT liên hệ nội bộ',
        example: '0912345678',
        synonyms: ['so dien thoai', 'dien thoai', 'sdt'],
      },
      {
        key: 'bank_name',
        header: 'Ngân Hàng Nhận Lương',
        width: 22,
        required: false,
        format: 'Chữ',
        validValues: 'VD: Vietcombank, ACB, MB, BIDV...',
        example: 'Vietcombank',
        synonyms: ['ngan hang', 'ten ngan hang', 'bank name'],
      },
      {
        key: 'bank_account',
        header: 'Số Tài Khoản Nhận Lương',
        width: 22,
        required: false,
        format: 'Chuỗi số',
        validValues: 'Dùng để xuất Danh sách chuyển khoản lương',
        example: '0071001234567',
        synonyms: ['so tai khoan', 'stk', 'bank account'],
      },
    ],
    sampleRows: [
      {
        emp_code: 'CHT-01',
        full_name: 'Nguyễn Văn An',
        role_title: 'Cửa hàng trưởng',
        station_code: 'HSP-CH01',
        base_salary: 12000000,
        insurance_salary: 5310000,
        dependents_count: 1,
        phone: '0912345678',
        bank_name: 'Vietcombank',
        bank_account: '0071001234567',
      },
      {
        emp_code: 'NV-001',
        full_name: 'Trần Thị Bình',
        role_title: 'Nhân viên bán hàng',
        station_code: 'HSP-CH01',
        base_salary: 8000000,
        insurance_salary: 5310000,
        dependents_count: 0,
        phone: '0987654321',
        bank_name: 'ACB',
        bank_account: '18889999',
      },
    ],
  },

  OPENING_BALANCES: {
    key: 'OPENING_BALANCES',
    title: 'Số dư Đầu kỳ Hệ thống Tài khoản TT99/2025',
    filePrefix: 'So_Du_Dau_Ky_TT99',
    dataSheetName: '1_CanDoiTaiKhoan',
    reportType: 'GENERAL_LEDGER',
    columns: [
      {
        key: 'account_code',
        header: 'Số hiệu TK (TT99)',
        width: 20,
        required: true,
        format: 'Mã TK TT99 / Tiểu khoản',
        validValues: 'Xem bảng Mã TK TT99 & 4 TK Ngân hàng 1121-... bên dưới',
        example: '1121-VCB',
        synonyms: ['so hieu tk', 'so tk', 'tai khoan', 'ma tk', 'account code'],
      },
      {
        key: 'account_name',
        header: 'Tên Tài khoản',
        width: 38,
        required: false,
        format: 'Chữ',
        validValues: 'Tên tài khoản hiển thị trên CDPS',
        example: 'Tiền gửi Ngân hàng Vietcombank',
        synonyms: ['ten tai khoan', 'ten tk', 'account name'],
      },
      {
        key: 'opening_debit',
        header: 'Dư Nợ đầu kỳ (VNĐ)',
        width: 22,
        required: true,
        format: 'Số nguyên VNĐ (>= 0)',
        validValues: 'Tài sản (1xx, 2xx): điền Dư Nợ; Tổng Nợ PHẢI = Tổng Có',
        example: 400000000,
        type: 'money',
        synonyms: ['du no dau ky', 'no dau ky', 'so du no', 'du no'],
      },
      {
        key: 'opening_credit',
        header: 'Dư Có đầu kỳ (VNĐ)',
        width: 22,
        required: true,
        format: 'Số nguyên VNĐ (>= 0)',
        validValues: 'Nguồn vốn & Hao mòn (214, 3xx, 4xx): điền Dư Có',
        example: 0,
        type: 'money',
        synonyms: ['du co dau ky', 'co dau ky', 'so du co', 'du co'],
      },
      {
        key: 'note',
        header: 'Ghi chú',
        width: 38,
        required: false,
        format: 'Chữ',
        validValues: 'Ghi chú đối chiếu sao kê / biên bản kiểm kê',
        example: 'Khớp số dư cuối ngày 31/12 trên sao kê',
        synonyms: ['ghi chu', 'dien giai', 'note'],
      },
    ],
    sampleRows: [
      { account_code: '1111-VP', account_name: 'Tiền mặt Quỹ Văn phòng', opening_debit: 50000000, opening_credit: 0, note: 'Biên bản kiểm kê quỹ đầu kỳ' },
      { account_code: '1121', account_name: 'Tiền gửi ngân hàng không kỳ hạn', opening_debit: 450000000, opening_credit: 0, note: 'Tách chi tiết theo 4 tiểu khoản 1121-...' },
      { account_code: '1561', account_name: 'Hàng hóa xăng dầu tồn bồn', opening_debit: 500000000, opening_credit: 0, note: 'Khớp tồn bồn đầu kỳ' },
      { account_code: '4111', account_name: 'Vốn góp của chủ sở hữu', opening_debit: 0, opening_credit: 1000000000, note: 'Tổng Nợ (1 tỷ) = Tổng Có (1 tỷ)' },
    ],
  },

  GDT_INVOICES: {
    key: 'GDT_INVOICES',
    title: 'Bảng kê Hóa đơn Điện tử (Kho HĐĐT — Mua vào / Bán ra)',
    filePrefix: 'Kho_HDDT_Bang_Ke',
    dataSheetName: 'Bang_Ke_HDDT',
    reportType: 'TAX_DECLARATION',
    columns: [
      {
        key: 'invoice_form',
        header: 'Ký hiệu mẫu số',
        width: 14,
        required: false,
        format: 'Số (1..6)',
        validValues: '1 (HĐ GTGT) | 2 (HĐ Bán hàng)',
        example: '1',
        synonyms: ['ky hieu mau so', 'mau so', 'khmshdon'],
      },
      {
        key: 'invoice_series',
        header: 'Ký hiệu hóa đơn',
        width: 16,
        required: true,
        format: 'Chữ in hoa',
        validValues: 'VD: 1C26THS, C26TPV, 1M26THS (MTT)',
        example: '1C26THS',
        synonyms: ['ky hieu hoa don', 'ky hieu', 'khhdon', 'serial'],
      },
      {
        key: 'invoice_no',
        header: 'Số hóa đơn',
        width: 15,
        required: true,
        format: 'Chuỗi số',
        validValues: 'VD: 0000123 hoặc BL-20261115 (dòng gộp bán lẻ ngày)',
        example: '0000123',
        synonyms: ['so hoa don', 'so hd', 'shdon'],
      },
      {
        key: 'invoice_date',
        header: 'Ngày lập',
        width: 14,
        required: true,
        format: 'YYYY-MM-DD hoặc DD/MM/YYYY',
        validValues: 'Ngày lập trên hóa đơn điện tử',
        example: '2026-11-15',
        type: 'date',
        synonyms: ['ngay lap', 'ngay hoa don', 'ngay hd'],
      },
      {
        key: 'seller_tax_code',
        header: 'MST người bán',
        width: 16,
        required: true,
        format: 'Chuỗi 10 hoặc 14 số',
        validValues: 'MST NCC (Mua vào) hoặc MST Công ty (Bán ra)',
        example: '0305795054',
        synonyms: ['mst nguoi ban', 'mst ncc', 'nbmst'],
      },
      {
        key: 'seller_name',
        header: 'Tên người bán',
        width: 34,
        required: false,
        format: 'Chữ',
        validValues: 'Tên doanh nghiệp phát hành hóa đơn',
        example: 'Tổng Công ty Dầu Việt Nam (PVOIL)',
        synonyms: ['ten nguoi ban', 'nha cung cap', 'nbten'],
      },
      {
        key: 'buyer_tax_code',
        header: 'MST người mua',
        width: 16,
        required: false,
        format: 'Chuỗi 10 hoặc 14 số',
        validValues: 'Để trống nếu Khách lẻ vãng lai (để tự gộp theo ngày)',
        example: '0317729257',
        synonyms: ['mst nguoi mua', 'mst khach hang', 'nmmst'],
      },
      {
        key: 'buyer_name',
        header: 'Tên người mua',
        width: 32,
        required: false,
        format: 'Chữ',
        validValues: 'Tên doanh nghiệp mua hoặc "Khách lẻ"',
        example: 'CÔNG TY TNHH HÀ SƠN PETRO',
        synonyms: ['ten nguoi mua', 'khach hang', 'nmten'],
      },
      {
        key: 'total_before_tax',
        header: 'Tổng tiền chưa thuế',
        width: 20,
        required: true,
        format: 'Số nguyên VNĐ',
        validValues: 'Tiền hàng chưa bao gồm VAT',
        example: 100000000,
        type: 'money',
        synonyms: ['tong tien chua thue', 'tien chua thue', 'cong tien hang'],
      },
      {
        key: 'env_tax_amount',
        header: 'Thuế BVMT',
        width: 16,
        required: false,
        format: 'Số nguyên VNĐ',
        validValues: 'Thuế Bảo vệ môi trường (nếu tách riêng)',
        example: 0,
        type: 'money',
        synonyms: ['thue bvmt', 'phi bvmt'],
      },
      {
        key: 'total_tax',
        header: 'Tổng tiền thuế',
        width: 18,
        required: false,
        format: 'Số nguyên VNĐ',
        validValues: 'Tiền thuế GTGT',
        example: 10000000,
        type: 'money',
        synonyms: ['tong tien thue', 'tien thue gtgt', 'thue gtgt'],
      },
      {
        key: 'total_amount',
        header: 'Tổng tiền thanh toán',
        width: 22,
        required: true,
        format: 'Số nguyên VNĐ',
        validValues: '= Tiền chưa thuế + BVMT + Thuế GTGT',
        example: 110000000,
        type: 'money',
        synonyms: ['tong tien thanh toan', 'tong thanh toan', 'tong cong'],
      },
      {
        key: 'tct_status',
        header: 'Trạng thái hóa đơn',
        width: 22,
        required: false,
        format: 'Mã 1..6 hoặc Chữ',
        validValues: 'ORIGINAL (1) | REPLACEMENT (2) | ADJUSTMENT (3) | REPLACED (4-Chặn) | ADJUSTED (5) | CANCELLED (6-Chặn)',
        example: 'ORIGINAL',
        synonyms: ['trang thai hoa don', 'trang thai', 'tthai'],
      },
    ],
    sampleRows: [
      {
        invoice_form: '1',
        invoice_series: '1C26TPV',
        invoice_no: '0000123',
        invoice_date: '2026-11-15',
        seller_tax_code: '0305795054',
        seller_name: 'PVOIL Miền Nam',
        buyer_tax_code: '0317729257',
        buyer_name: 'CÔNG TY TNHH HÀ SƠN PETRO',
        total_before_tax: 100000000,
        env_tax_amount: 0,
        total_tax: 10000000,
        total_amount: 110000000,
        tct_status: 'ORIGINAL',
      },
    ],
  },

  BANK_TRANSACTIONS: {
    key: 'BANK_TRANSACTIONS',
    title: 'Sao kê & Sổ Tiền Gửi Ngân Hàng (TK 1121)',
    filePrefix: 'Sao_Ke_Ngan_Hang_1121',
    dataSheetName: 'Sao_Ke_Ngan_Hang',
    reportType: 'BANK_BOOK',
    columns: [
      {
        key: 'tx_date',
        header: 'Ngày giao dịch',
        width: 15,
        required: true,
        format: 'YYYY-MM-DD hoặc DD/MM/YYYY',
        validValues: 'Ngày hạch toán trên sao kê ngân hàng',
        example: '2026-11-15',
        type: 'date',
        synonyms: ['ngay giao dich', 'ngay gd', 'ngay hach toan', 'ngay'],
      },
      {
        key: 'ref_no',
        header: 'Mã tham chiếu',
        width: 22,
        required: false,
        format: 'Chữ / Số',
        validValues: 'Số bút toán / Mã FT ngân hàng (dùng chống trùng)',
        example: 'FT263190001',
        synonyms: ['ma tham chieu', 'so chung tu', 'ma gd', 'ref'],
      },
      {
        key: 'bank_account',
        header: 'Tài khoản ngân hàng (1121)',
        width: 22,
        required: true,
        format: 'Mã TK 1121-...',
        validValues: 'Xem bảng 4 TK Ngân hàng công ty phía dưới',
        example: '1121-VCB',
        synonyms: ['tai khoan ngan hang', 'tai khoan trich nhan', 'tk ngan hang', 'so tk'],
      },
      {
        key: 'counterparty',
        header: 'Đối tác / Người nộp - nhận',
        width: 30,
        required: false,
        format: 'Chữ',
        validValues: 'Tên Khách hàng / NCC / Cửa hàng / Ngân hàng',
        example: 'Công ty TNHH Vận tải Minh Anh',
        synonyms: ['doi tac', 'nguoi nop', 'nguoi nhan', 'khach hang'],
      },
      {
        key: 'description',
        header: 'Nội dung / Diễn giải',
        width: 48,
        required: true,
        format: 'Chữ',
        validValues: 'Nội dung chuyển khoản gốc trên sao kê',
        example: 'CTY MINH ANH MST 0301234567 CK thanh toan tien xang dau',
        synonyms: ['noi dung', 'dien giai', 'mo ta'],
      },
      {
        key: 'debit_out',
        header: 'Ghi Nợ (Tiền ra)',
        width: 18,
        required: false,
        format: 'Số nguyên VNĐ (>= 0)',
        validValues: 'Số tiền chi ra khỏi tài khoản (nếu thu vào để 0)',
        example: 0,
        type: 'money',
        synonyms: ['ghi no', 'tien ra', 'phat sinh no', 'so tien chi'],
      },
      {
        key: 'credit_in',
        header: 'Ghi Có (Tiền vào)',
        width: 18,
        required: false,
        format: 'Số nguyên VNĐ (>= 0)',
        validValues: 'Số tiền thu vào tài khoản (nếu chi ra để 0)',
        example: 40000000,
        type: 'money',
        synonyms: ['ghi co', 'tien vao', 'phat sinh co', 'so tien thu'],
      },
      {
        key: 'contra_account',
        header: 'TK Đối ứng gợi ý',
        width: 18,
        required: false,
        format: 'Mã TK TT99',
        validValues: '131 (Thu KH) | 331 (Trả NCC) | 1111-CH01 (Nộp tiền mặt) | 334 (Lương) | 642 (Phí NH)',
        example: '131',
        synonyms: ['tk doi ung', 'tai khoan doi ung'],
      },
    ],
    sampleRows: [
      {
        tx_date: '2026-11-15',
        ref_no: 'FT263190001',
        bank_account: '1121-VCB',
        counterparty: 'Công ty TNHH Vận tải Minh Anh',
        description: 'CTY MINH ANH MST 0301234567 CK thanh toan cong no xang dau',
        debit_out: 0,
        credit_in: 40000000,
        contra_account: '131',
      },
      {
        tx_date: '2026-11-16',
        ref_no: 'FT263200002',
        bank_account: '1121-VCB',
        counterparty: 'PVOIL Miền Nam',
        description: 'UNC thanh toan tien nhap xang dau theo hoa don',
        debit_out: 110000000,
        credit_in: 0,
        contra_account: '331',
      },
    ],
  },
};

/**
 * Xây dựng Sheet kế bên (`Truong_Mau_Tham_Chieu`) định dạng đẹp chuyên nghiệp (màu tiêu đề,
 * kẻ khung, badge BẮT BUỘC màu đỏ nhạt, tự xuống dòng, không bao giờ in UUID).
 */
export function buildReferenceGuideWorksheet({
  schema,
  extraFieldSections = [],
  companyContext = {},
  actor = null,
  timestamp = new Date(),
}) {
  const { stations = [], systemConfig = {} } = companyContext || {};
  const customAccounts = getEffectiveChartOfAccounts(systemConfig);
  const bankSubAccounts = customAccounts.filter((a) => String(a.code).startsWith('112'));
  const configuredBanks = Array.isArray(systemConfig?.bankingAndCredit?.bankAccounts)
    ? systemConfig.bankingAndCredit.bankAccounts
    : [];
  const rawFuels = Array.isArray(systemConfig?.fuelCategories) ? systemConfig.fuelCategories : [];
  const cleanFuels = rawFuels
    .map(normalizeFuelCatalogRow)
    .filter((f) => Boolean(f.code || f.name));

  const aoa = [];
  const rowTypes = [];
  const pushRow = (cells, type) => {
    const padded = [...cells];
    while (padded.length < 6) padded.push('');
    aoa.push(padded.slice(0, 6));
    rowTypes.push(type);
  };

  pushRow([`BẢNG MÔ TẢ TRƯỜNG MẪU & MÃ THAM CHIẾU — ${schema.title.toUpperCase()}`], 'BANNER_TITLE');
  pushRow(
    ['Hướng dẫn: Giữ nguyên dòng tiêu đề cột ở Sheet dữ liệu. Copy chính xác Mã Cửa hàng / Mã TK Ngân hàng / Mã Nhiên liệu ở các bảng phía dưới để nhập không bị lỗi.'],
    'BANNER_NOTE'
  );
  pushRow([], 'BLANK');

  // Phần 1: Các bảng mô tả trường (hỗ trợ 1 hoặc nhiều sheet như Bộ 3 bảng Số dư Đầu kỳ)
  const sections =
    Array.isArray(extraFieldSections) && extraFieldSections.length > 0
      ? extraFieldSections
      : [{ title: `1. MÔ TẢ CÁC CỘT TRÊN SHEET "${schema.dataSheetName}"`, columns: schema.columns }];

  sections.forEach((sec, sIdx) => {
    if (sIdx > 0) pushRow([], 'BLANK');
    pushRow([sec.title], 'SECTION');
    pushRow(
      ['STT', 'Tên cột (Giữ nguyên)', 'Bắt buộc?', 'Định dạng / Kiểu dữ liệu', 'Giá trị hợp lệ / Quy tắc nghiệp vụ', 'Ví dụ mẫu'],
      'HEADER'
    );
    (sec.columns || []).forEach((col, idx) => {
      pushRow(
        [
          idx + 1,
          col.header,
          col.required ? 'BẮT BUỘC' : 'Tùy chọn',
          col.format || 'Chữ',
          col.validValues || '',
          col.example ?? '',
        ],
        'FIELD_ROW'
      );
    });
  });

  // Phần 2: Danh mục Mã Cửa hàng / Trạm thực tế
  pushRow([], 'BLANK');
  pushRow(['DANH MỤC MÃ CỬA HÀNG / ĐỊA ĐIỂM KINH DOANH ĐANG HOẠT ĐỘNG (COPY CHÍNH XÁC)'], 'SECTION');
  pushRow(['Mã Cửa hàng', 'Tên Cửa hàng / Địa điểm kinh doanh', 'Mô hình', 'Vai trò', 'Ghi chú hạch toán', 'Ví dụ mã quỹ'], 'HEADER');
  if (stations.length > 0) {
    stations.forEach((st) => {
      const code = st.station_code || st.code || '';
      pushRow(
        [
          code,
          st.station_name || st.name || '',
          st.ownership_type || 'OWNED',
          'Địa điểm kinh doanh',
          'Gắn cho Doanh thu (511), Chi phí trực tiếp (641) và Tồn bồn (1561)',
          `1111-${code}`,
        ],
        'LOOKUP_ROW'
      );
    });
  } else {
    pushRow(['HSP-CH01', 'Cửa hàng Xăng dầu Số 01', 'OWNED', 'Địa điểm kinh doanh', 'Khai báo thêm trong Cài đặt -> Cửa hàng', '1111-HSP-CH01'], 'LOOKUP_ROW');
  }
  pushRow(['VP', 'Khối Văn phòng Công ty', 'HEAD_OFFICE', 'Văn phòng', 'Gắn cho Chi phí quản lý chung (TK 642/635) để phân bổ về các cửa hàng', '1111-VP'], 'LOOKUP_ROW');

  // Phần 3: Danh mục Tiểu khoản Ngân hàng (1121-...) thực tế
  pushRow([], 'BLANK');
  pushRow(['DANH MỤC TIỂU KHOẢN NGÂN HÀNG TT99 (TỰ CỘNG GỘP VỀ TK 112 KHI LẬP BCTC)'], 'SECTION');
  pushRow(['Mã TK Kế toán', 'Tên Tiểu khoản / Ngân hàng', 'TK Cấp 1', 'Số tài khoản', 'Ghi chú đối chiếu', 'Ví dụ nhập'], 'HEADER');
  const seenBankCodes = new Set();
  configuredBanks.forEach((b, idx) => {
    const code = String(b.sub_account || b.accountCode || `1121-NH${idx + 1}`).trim();
    seenBankCodes.add(code.toUpperCase());
    pushRow(
      [
        code,
        b.bankName || b.bank_name || b.shortName || `Ngân hàng ${idx + 1}`,
        '112',
        b.accountNumber || b.account_number || '',
        'Dùng cho Số dư đầu kỳ 1121 & đối chiếu Sao kê ngân hàng',
        code,
      ],
      'LOOKUP_ROW'
    );
  });
  bankSubAccounts.forEach((acc) => {
    if (seenBankCodes.has(String(acc.code).toUpperCase())) return;
    pushRow(
      [
        acc.code,
        acc.name,
        acc.parentStandardCode || '112',
        '',
        'Tiểu khoản TT99 (khai báo thêm 4 TK ngân hàng tại Cài đặt -> mục 4.5)',
        acc.code,
      ],
      'LOOKUP_ROW'
    );
  });

  // Phần 4: Danh mục Mã Nhiên liệu chuẩn (TUYỆT ĐỐI KHÔNG IN UUID)
  pushRow([], 'BLANK');
  pushRow(['DANH MỤC MÃ NHIÊN LIỆU CHUẨN (DÙNG CHO TỒN KHO 1561 & HÓA ĐƠN)'], 'SECTION');
  pushRow(['Mã Nhiên liệu', 'Tên Mặt hàng', 'ĐVT', 'Thuế BVMT (đ/L)', 'TK Kho mặc định', 'Ví dụ nhập'], 'HEADER');
  const displayFuels =
    cleanFuels.length > 0
      ? cleanFuels
      : [
          { code: 'RON95_III', name: 'Xăng Không Chì RON 95-III', unit: 'Lít', envTax: 2000 },
          { code: 'E5_RON92', name: 'Xăng Sinh Học E5 RON 92-II', unit: 'Lít', envTax: 2000 },
          { code: 'DO_005S', name: 'Dầu Điêzen 0,05S-II (DO)', unit: 'Lít', envTax: 1000 },
          { code: 'DO_0001S', name: 'Dầu Điêzen 0,001S-V (DO-V)', unit: 'Lít', envTax: 1000 },
        ];
  displayFuels.forEach((f) => {
    pushRow([f.code || 'RON95_III', f.name || f.code, f.unit || 'Lít', f.envTax || 0, '1561', f.code || 'RON95_III'], 'LOOKUP_ROW');
  });

  if (actor) {
    pushRow([], 'BLANK');
    pushRow(
      [
        buildExportFooterText({
          actorName: actor.full_name || actor.name || 'Người dùng',
          actorRole: actor.role_code || actor.role || 'ACCOUNTANT',
          timestamp,
        }),
      ],
      'FOOTER'
    );
  }

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  return applyReferenceSheetStyles(ws, rowTypes, 6, [18, 34, 15, 24, 52, 26]);
}

/**
 * Tạo Workbook chuẩn 2 Sheet có định dạng màu & kẻ khung đẹp (Sheet 1: Dữ liệu / Mẫu + Sheet 2: `Truong_Mau_Tham_Chieu`).
 */
export function buildModuleExcelWorkbook({
  schemaKey,
  rows = [],
  isTemplate = false,
  companyContext = {},
  actor = null,
  timestamp = new Date(),
}) {
  const schema = EXCEL_MODULE_SCHEMAS[schemaKey];
  if (!schema) {
    throw new Error(`UNKNOWN_EXCEL_SCHEMA: Không tìm thấy cấu hình Excel cho "${schemaKey}".`);
  }

  const sourceRows = isTemplate
    ? schema.sampleRows.map((sample) => {
        const clone = { ...sample };
        const firstStation = companyContext?.stations?.[0]?.station_code || companyContext?.stations?.[0]?.code;
        if (firstStation && clone.station_code === 'HSP-CH01') {
          clone.station_code = firstStation;
        }
        return clone;
      })
    : Array.isArray(rows)
      ? rows
      : [];

  const headerRow = schema.columns.map((c) => c.header);
  const dataAoa = [
    headerRow,
    ...sourceRows.map((row) =>
      schema.columns.map((col) => {
        const val = row?.[col.key];
        return val === null || val === undefined ? '' : val;
      })
    ),
  ];

  const moneyCols = [];
  const codeCols = [];
  schema.columns.forEach((c, idx) => {
    if (c.type === 'money' || c.type === 'number') moneyCols.push(idx);
    if (idx === 0 || String(c.key).includes('code') || String(c.key).includes('series')) codeCols.push(idx);
  });

  const wsData = buildStyledDataSheet(dataAoa, {
    colWidths: schema.columns.map((c) => c.width || 20),
    moneyColIndexes: moneyCols,
    codeColIndexes: codeCols,
  });

  const wsGuide = buildReferenceGuideWorksheet({
    schema,
    companyContext,
    actor,
    timestamp,
  });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsData, String(schema.dataSheetName || 'Du_Lieu').slice(0, 31));
  XLSX.utils.book_append_sheet(wb, wsGuide, 'Truong_Mau_Tham_Chieu');

  const slug = buildCompanyFileSlug(companyContext?.systemConfig?.companyLegal);
  const dateTag = new Date(timestamp).toISOString().slice(0, 10);
  const fileName = isTemplate
    ? `Mau_${schema.filePrefix}_${slug}.xlsx`
    : `Xuat_${schema.filePrefix}_${slug}_${dateTag}.xlsx`;

  return { workbook: wb, fileName, schema, rowCount: sourceRows.length };
}

/**
 * Xuất / Tải mẫu trọn bộ 4 Sheet Số dư Đầu kỳ TT99 (có màu, kẻ khung, wrap text, 0 UUID):
 *   Sheet 1: 1_CanDoiTaiKhoan (Cân đối TK TT99 + 4 TK Ngân hàng)
 *   Sheet 2: 2_TonKho1561 (Chi tiết tồn kho xăng dầu & dầu nhớt theo Trạm/Bồn)
 *   Sheet 3: 3_CongNo131_331 (Chi tiết công nợ đầu kỳ Khách B2B 131 & NCC 331)
 *   Sheet 4: 4_Truong_Mau_Tham_Chieu (Bảng hướng dẫn đầy đủ cả 3 sheet + mã thực tế của công ty)
 */
export function buildOpeningBalanceFullWorkbook({
  accounts = [],
  inventory = [],
  partners = [],
  isTemplate = false,
  companyContext = {},
  actor = null,
  timestamp = new Date(),
}) {
  const firstStation = companyContext?.stations?.[0]?.station_code || companyContext?.stations?.[0]?.code || 'HSP-CH01';

  const s1Rows = isTemplate && accounts.length === 0
    ? [
        ['1111-VP', 'Tiền mặt Quỹ Văn phòng', 50000000, 0, 'Quỹ tiền mặt văn phòng'],
        [`1111-${firstStation}`, `Tiền mặt Két sắt ${firstStation}`, 15000000, 0, 'Quỹ két cửa hàng'],
        ['1121-VCB', 'Tiền gửi Ngân hàng Vietcombank', 400000000, 0, 'Khớp sao kê 31/12'],
        ['131', 'Phải thu khách hàng B2B', 40000000, 0, 'Khớp tổng Dư Nợ 131 ở Sheet 3'],
        ['1561', 'Hàng hóa xăng dầu tồn bồn', 295000000, 0, 'Khớp tổng Thành tiền ở Sheet 2'],
        ['211', 'Tài sản cố định hữu hình', 250000000, 0, 'Trụ bơm & bồn chứa'],
        ['2141', 'Hao mòn TSCĐ hữu hình', 0, 30000000, 'Ghi bên Có'],
        ['331', 'Phải trả người bán (NCC)', 0, 20000000, 'Khớp tổng Dư Có 331 ở Sheet 3'],
        ['4111', 'Vốn góp của chủ sở hữu', 0, 1000000000, 'Tổng Nợ (1.050tr) = Tổng Có (1.050tr)'],
      ]
    : (accounts || []).map((a) => [
        a.account_code || a.accountCode || '',
        a.account_name || a.accountName || '',
        Number(a.opening_debit ?? a.debitOpening ?? 0),
        Number(a.opening_credit ?? a.creditOpening ?? 0),
        a.note || '',
      ]);

  const s2Rows = isTemplate && inventory.length === 0
    ? [
        [firstStation, 'RON95_III', 'Xăng RON 95-III', 10000, 19500, 195000000, 'Bồn số 1'],
        [firstStation, 'DO_005S', 'Dầu DO 0.05S-II', 6250, 16000, 100000000, 'Bồn số 2'],
      ]
    : (inventory || []).map((inv) => [
        inv.station_id || inv.station_code || firstStation,
        inv.fuel_code || inv.item_code || '',
        inv.fuel_name || inv.item_name || '',
        Number(inv.opening_qty ?? 0),
        Number(inv.unit_price ?? 0),
        Number(inv.opening_value ?? Math.round(Number(inv.opening_qty || 0) * Number(inv.unit_price || 0))),
        inv.pump_tank || inv.note || '',
      ]);

  const s3Rows = isTemplate && partners.length === 0
    ? [
        ['CUSTOMER', 'Công ty TNHH Vận tải Minh Anh', '0301234567', 40000000, 0, 'Khách hàng công nợ B2B (TK 131)'],
        ['SUPPLIER', 'Tổng Công ty Dầu Việt Nam (PVOIL)', '0305795054', 0, 20000000, 'Nhà cung cấp đầu mối (TK 331)'],
      ]
    : (partners || []).map((p) => [
        p.partner_type || 'CUSTOMER',
        p.partner_name || p.name || '',
        p.tax_code || '',
        Number(p.opening_debit ?? 0),
        Number(p.opening_credit ?? 0),
        p.note || (p.partner_type === 'SUPPLIER' ? 'Nhà cung cấp (TK 331)' : 'Khách hàng B2B (TK 131)'),
      ]);

  const ws1 = buildStyledDataSheet(
    [['Số hiệu TK (TT99)', 'Tên Tài khoản', 'Dư Nợ đầu kỳ (VNĐ)', 'Dư Có đầu kỳ (VNĐ)', 'Ghi chú'], ...s1Rows],
    { colWidths: [22, 40, 22, 22, 42], moneyColIndexes: [2, 3], codeColIndexes: [0] }
  );

  const ws2 = buildStyledDataSheet(
    [['Trạm Xăng / Kho', 'Mã Nhiên Liệu', 'Tên Mặt Hàng', 'Lượng Tồn Đầu (Lít/Lon)', 'Đơn Giá Nhập BQ (VNĐ)', 'Thành Tiền Tồn Đầu (VNĐ)', 'Ghi Chú Vị Trí Bồn'], ...s2Rows],
    { colWidths: [20, 20, 32, 24, 24, 26, 28], moneyColIndexes: [3, 4, 5], codeColIndexes: [0, 1] }
  );

  const ws3 = buildStyledDataSheet(
    [['Loại Đối Tác', 'Tên Doanh Nghiệp / Đối Tác', 'Mã Số Thuế', 'Dư Nợ Đầu Kỳ (131)', 'Dư Có Đầu Kỳ (331)', 'Phân Loại Nghiệp Vụ'], ...s3Rows],
    { colWidths: [16, 40, 18, 22, 22, 38], moneyColIndexes: [3, 4], codeColIndexes: [0, 2] }
  );

  const ws4 = buildReferenceGuideWorksheet({
    schema: {
      title: 'BỘ 3 BẢNG SỐ DƯ ĐẦU KỲ TT99/2025 (CÂN ĐỐI TK + TỒN KHO 1561 + CÔNG NỢ 131/331)',
      dataSheetName: '1_CanDoiTaiKhoan',
      columns: EXCEL_MODULE_SCHEMAS.OPENING_BALANCES.columns,
    },
    extraFieldSections: [
      {
        title: '1. SHEET "1_CanDoiTaiKhoan" — BẢNG CÂN ĐỐI TÀI KHOẢN ĐẦU KỲ (TỔNG NỢ = TỔNG CÓ)',
        columns: EXCEL_MODULE_SCHEMAS.OPENING_BALANCES.columns,
      },
      {
        title: '2. SHEET "2_TonKho1561" — CHI TIẾT TỒN KHO XĂNG DẦU & NHỚT ĐẦU KỲ (KHỚP TK 1561)',
        columns: [
          { header: 'Trạm Xăng / Kho', required: true, format: 'Mã Cửa hàng', validValues: 'Copy đúng Mã Cửa hàng ở bảng phía dưới', example: firstStation },
          { header: 'Mã Nhiên Liệu', required: true, format: 'Mã VTHH', validValues: 'RON95_III | E5_RON92 | DO_005S | DO_0001S | NHOT_1L', example: 'RON95_III' },
          { header: 'Tên Mặt Hàng', required: true, format: 'Chữ', validValues: 'Tên xăng/dầu/nhớt', example: 'Xăng RON 95-III' },
          { header: 'Lượng Tồn Đầu (Lít/Lon)', required: true, format: 'Số lượng >= 0', validValues: 'Lượng thực tế chốt bồn lúc mở sổ', example: 10000 },
          { header: 'Đơn Giá Nhập BQ (VNĐ)', required: true, format: 'Số nguyên VNĐ', validValues: 'Giá vốn bình quân chưa VAT', example: 19500 },
          { header: 'Thành Tiền Tồn Đầu (VNĐ)', required: true, format: 'Số nguyên VNĐ', validValues: '= Lượng Tồn × Đơn Giá; Tổng cột này khớp TK 1561', example: 195000000 },
        ],
      },
      {
        title: '3. SHEET "3_CongNo131_331" — CHI TIẾT CÔNG NỢ ĐẦU KỲ KHÁCH HÀNG (131) & NCC (331)',
        columns: [
          { header: 'Loại Đối Tác', required: true, format: 'Mã chọn', validValues: 'CUSTOMER (Khách B2B - 131) | SUPPLIER (Nhà cung cấp - 331)', example: 'CUSTOMER' },
          { header: 'Tên Doanh Nghiệp / Đối Tác', required: true, format: 'Chữ', validValues: 'Tên đầy đủ KH / NCC', example: 'Công ty TNHH Vận tải Minh Anh' },
          { header: 'Mã Số Thuế', required: false, format: 'Chuỗi 10–14 số', validValues: 'Dùng tự động đối khớp hóa đơn & sao kê', example: '0301234567' },
          { header: 'Dư Nợ Đầu Kỳ (131)', required: false, format: 'Số nguyên >= 0', validValues: 'Khách còn nợ mình hoặc mình ứng trước NCC', example: 40000000 },
          { header: 'Dư Có Đầu Kỳ (331)', required: false, format: 'Số nguyên >= 0', validValues: 'Mình còn nợ NCC hoặc khách trả trước', example: 20000000 },
        ],
      },
    ],
    companyContext,
    actor,
    timestamp,
  });

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws1, '1_CanDoiTaiKhoan');
  XLSX.utils.book_append_sheet(wb, ws2, '2_TonKho1561');
  XLSX.utils.book_append_sheet(wb, ws3, '3_CongNo131_331');
  XLSX.utils.book_append_sheet(wb, ws4, '4_Truong_Mau_Tham_Chieu');

  const slug = buildCompanyFileSlug(companyContext?.systemConfig?.companyLegal);
  const dateTag = new Date(timestamp).toISOString().slice(0, 10);
  const fileName = isTemplate
    ? `Mau_So_Du_Dau_Ky_3Bang_${slug}.xlsx`
    : `Xuat_So_Du_Dau_Ky_3Bang_${slug}_${dateTag}.xlsx`;

  return {
    workbook: wb,
    fileName,
    counts: { accounts: s1Rows.length, inventory: s2Rows.length, partners: s3Rows.length },
  };
}

export function downloadOpeningBalanceFullExcel(params = {}) {
  const built = buildOpeningBalanceFullWorkbook(params);
  XLSX.writeFile(built.workbook, built.fileName);
  return built;
}

/**
 * Tải trực tiếp file Excel xuống máy người dùng trên trình duyệt.
 */
export function downloadModuleExcel({
  schemaKey,
  rows = [],
  isTemplate = false,
  companyContext = {},
  actor = null,
}) {
  const built = buildModuleExcelWorkbook({
    schemaKey,
    rows,
    isTemplate,
    companyContext,
    actor,
  });
  XLSX.writeFile(built.workbook, built.fileName);
  return built;
}

/**
 * Đọc & kiểm tra hợp lệ từng dòng file Excel nhập vào theo đúng schema của phân hệ.
 */
export function parseModuleExcelBuffer(schemaKey, arrayBuffer) {
  const schema = EXCEL_MODULE_SCHEMAS[schemaKey];
  if (!schema) {
    throw new Error(`UNKNOWN_EXCEL_SCHEMA: Không tìm thấy cấu hình Excel cho "${schemaKey}".`);
  }

  const wb = XLSX.read(arrayBuffer, { type: 'array', cellDates: false });
  const sheetNames = wb.SheetNames || [];
  if (sheetNames.length === 0) {
    throw new Error('File Excel không có trang tính (sheet) nào.');
  }

  // Luôn ưu tiên Sheet đầu tiên (bỏ qua sheet hướng dẫn Truong_Mau_Tham_Chieu / Huong_dan)
  const targetSheetName =
    sheetNames.find(
      (n) =>
        !stripVn(n).includes('truong mau') &&
        !stripVn(n).includes('huong dan') &&
        !stripVn(n).includes('tham chieu')
    ) || sheetNames[0];

  const ws = wb.Sheets[targetSheetName];
  const matrix = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: true });
  if (!matrix || matrix.length === 0) {
    throw new Error('Sheet dữ liệu đang trống.');
  }

  // Tự nhận diện dòng tiêu đề (quét tối đa 15 dòng đầu)
  let headerRowIdx = -1;
  let colMap = {};
  let bestScore = 0;

  for (let r = 0; r < Math.min(matrix.length, 15); r += 1) {
    const row = Array.isArray(matrix[r]) ? matrix[r] : [];
    const candidateMap = {};
    let score = 0;

    row.forEach((cell, cIdx) => {
      const norm = stripVn(cell);
      if (!norm) return;
      for (const col of schema.columns) {
        if (candidateMap[col.key] !== undefined) continue;
        const headerNorm = stripVn(col.header);
        const keyNorm = stripVn(col.key);
        const synList = [headerNorm, keyNorm, ...(col.synonyms || []).map(stripVn)];
        if (synList.some((s) => s && (norm === s || norm.includes(s)))) {
          candidateMap[col.key] = cIdx;
          score += 1;
          break;
        }
      }
    });

    if (score > bestScore && score >= 2) {
      bestScore = score;
      headerRowIdx = r;
      colMap = candidateMap;
    }
  }

  if (headerRowIdx < 0) {
    throw new Error(
      `Không tìm thấy dòng tiêu đề chuẩn của "${schema.title}". Hãy bấm "Tải mẫu Excel" và giữ nguyên dòng tiêu đề cột ở Sheet 1.`
    );
  }

  const validRows = [];
  const errorRows = [];

  for (let r = headerRowIdx + 1; r < matrix.length; r += 1) {
    const row = Array.isArray(matrix[r]) ? matrix[r] : [];
    const nonEmpty = row.some((cell) => String(cell ?? '').trim() !== '');
    if (!nonEmpty) continue;

    // Bỏ qua dòng TỔNG CỘNG hoặc dòng footer watermark "Xuất bởi:"
    const firstCellsNorm = stripVn(row.slice(0, 3).join(' '));
    if (
      firstCellsNorm.startsWith('tong cong') ||
      firstCellsNorm === 'tong' ||
      firstCellsNorm.startsWith('xuat boi')
    ) {
      continue;
    }

    const record = {};
    const rowErrors = [];

    for (const col of schema.columns) {
      const rawVal = colMap[col.key] !== undefined ? row[colMap[col.key]] : '';
      let parsedVal;

      if (col.type === 'money') {
        parsedVal = Math.round(parseFlexibleNumber(rawVal));
      } else if (col.type === 'number') {
        parsedVal = parseFlexibleNumber(rawVal);
      } else if (col.type === 'date') {
        parsedVal = parseFlexibleDate(rawVal);
      } else {
        parsedVal = String(rawVal ?? '').trim();
      }

      if (col.required) {
        const isEmpty =
          col.type === 'money' || col.type === 'number'
            ? rawVal === '' || rawVal === null || rawVal === undefined
            : !String(parsedVal || '').trim();
        if (isEmpty) {
          rowErrors.push(`Thiếu "${col.header}"`);
        }
      }

      record[col.key] = parsedVal;
    }

    if (rowErrors.length > 0) {
      errorRows.push({
        excelRow: r + 1,
        reasons: rowErrors,
        rawPreview: row.slice(0, 4).join(' | '),
      });
    } else {
      validRows.push({ ...record, _excelRow: r + 1 });
    }
  }

  return {
    sheetName: targetSheetName,
    headerRow: headerRowIdx + 1,
    matchedColumns: Object.keys(colMap),
    validRows,
    errorRows,
    totalRows: validRows.length + errorRows.length,
  };
}

export default {
  EXCEL_MODULE_SCHEMAS,
  parseFlexibleNumber,
  parseFlexibleDate,
  buildReferenceGuideWorksheet,
  buildModuleExcelWorkbook,
  downloadModuleExcel,
  buildOpeningBalanceFullWorkbook,
  downloadOpeningBalanceFullExcel,
  parseModuleExcelBuffer,
};
