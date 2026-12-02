import * as XLSX from 'xlsx';

/**
 * Chuẩn hóa tên doanh nghiệp thành chuỗi ASCII không dấu an toàn để đặt tên file tải về (White-label 100%)
 */
export function buildCompanyFileSlug(companyLegal) {
  const raw = String(companyLegal?.shortName || companyLegal?.companyName || 'PetroERP').trim();
  const ascii = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return ascii || 'PetroERP';
}

function buildGuideSheet(guideRows) {
  const ws = XLSX.utils.aoa_to_sheet([
    ['Mục', 'Hướng dẫn chuẩn hóa dữ liệu Import'],
    ...guideRows,
  ]);
  ws['!cols'] = [{ wch: 28 }, { wch: 85 }];
  return ws;
}

function autoSetCols(ws, widths = []) {
  ws['!cols'] = widths.map((w) => ({ wch: w }));
}

/**
 * 1. Tải file mẫu Số dư Đầu kỳ gộp 3 Sheet chuẩn TT99/2025 (+ Sheet Hướng dẫn)
 * Khớp 100% parser của Tab Số dư Đầu kỳ trong GeneralAccounting.jsx
 */
export function downloadOpeningBalanceTemplate(companyLegal, stations = []) {
  const slug = buildCompanyFileSlug(companyLegal);
  const stationCode1 = stations?.[0]?.station_code || stations?.[0]?.code || 'CH01';

  // Sheet 1: 1_CanDoiTaiKhoan
  const sheet1Rows = [
    ['Số hiệu TK (TT99)', 'Tên Tài khoản', 'Dư Nợ đầu kỳ (VNĐ)', 'Dư Có đầu kỳ (VNĐ)', 'Ghi chú'],
    ['1111-VP', 'Tiền mặt tại Văn phòng', 50000000, 0, 'Quỹ tiền mặt văn phòng'],
    [`1111-${stationCode1}`, `Tiền mặt tại ${stationCode1}`, 10000000, 0, 'Quỹ két trạm'],
    ['1121.VCB', 'Tiền gửi ngân hàng thanh toán', 400000000, 0, 'Số dư sao kê ngân hàng đầu kỳ'],
    ['131', 'Phải thu của khách hàng (B2B)', 40000000, 0, 'Khớp tổng Dư Nợ 131 tại Sheet 3_CongNo131_331'],
    ['1561', 'Hàng hóa xăng dầu & dầu nhớt', 300000000, 0, 'Khớp tổng Thành tiền tại Sheet 2_TonKho1561'],
    ['211', 'Tài sản cố định hữu hình', 200000000, 0, 'Nguyên giá trụ bơm & thiết bị trạm'],
    ['214', 'Hao mòn tài sản cố định', 0, 30000000, 'Khấu hao lũy kế đến ngày đầu kỳ'],
    ['331', 'Phải trả cho người bán', 0, 20000000, 'Khớp tổng Dư Có 331 tại Sheet 3_CongNo131_331'],
    ['411', 'Vốn đầu tư của chủ sở hữu', 0, 950000000, 'Vốn điều lệ góp ban đầu'],
  ];
  const ws1 = XLSX.utils.aoa_to_sheet(sheet1Rows);
  autoSetCols(ws1, [20, 36, 22, 22, 46]);

  // Sheet 2: 2_TonKho1561
  const sheet2Rows = [
    ['Trạm Xăng / Kho', 'Mã Nhiên Liệu', 'Tên Mặt Hàng', 'Lượng Tồn Đầu (Lít/Lon)', 'Đơn Giá Nhập BQ (VNĐ)', 'Thành Tiền Tồn Đầu (VNĐ)', 'Ghi Chú Vị Trí Bồn'],
    [stationCode1, 'RON95_III', 'Xăng RON 95-III', 10000, 19000, 190000000, 'Bồn số 1'],
    [stationCode1, 'DO_005S', 'Dầu DO 0.05S-II', 6000, 16000, 96000000, 'Bồn số 2'],
    [stationCode1, 'NHOT-1L', 'Dầu nhớt động cơ 1L', 175, 80000, 14000000, 'Kho phụ trợ'],
  ];
  const ws2 = XLSX.utils.aoa_to_sheet(sheet2Rows);
  autoSetCols(ws2, [18, 18, 28, 24, 24, 24, 28]);

  // Sheet 3: 3_CongNo131_331
  const sheet3Rows = [
    ['Loại Đối Tác', 'Tên Doanh Nghiệp / Đối Tác', 'Mã Số Thuế', 'Dư Nợ Đầu Kỳ (131)', 'Dư Có Đầu Kỳ (331)', 'Phân Loại Nghiệp Vụ'],
    ['CUSTOMER', 'Công ty Vận tải Minh Anh', '0109998881', 40000000, 0, 'Khách hàng công nợ B2B (TK 131)'],
    ['SUPPLIER', 'Công ty Thương mại Xăng dầu Phương Nam', '0109998882', 0, 20000000, 'Nhà cung cấp hàng hóa / vận tải (TK 331)'],
  ];
  const ws3 = XLSX.utils.aoa_to_sheet(sheet3Rows);
  autoSetCols(ws3, [16, 40, 16, 22, 22, 40]);

  const wsGuide = buildGuideSheet([
    ['Nguyên tắc cân đối', 'Tổng Dư Nợ đầu kỳ PHẢI BẰNG Tổng Dư Có đầu kỳ trên Sheet 1_CanDoiTaiKhoan (1.000.000.000 = 1.000.000.000).'],
    ['Khớp chi tiết Kho 1561', 'Tổng cột Thành Tiền Tồn Đầu trên Sheet 2_TonKho1561 nên khớp với số dư TK 1561 trên Sheet 1.'],
    ['Khớp chi tiết Công nợ', 'Tổng Dư Nợ (131) và Dư Có (331) trên Sheet 3_CongNo131_331 nên khớp số dư TK 131 & 331 trên Sheet 1.'],
    ['Lưu ý nhập số', 'Nhập số nguyên thuần (VD: 50000000), không nhập ký tự chữ hoặc đơn vị "VNĐ" vào ô số.'],
    ['Dòng tổng cộng', 'Không chèn dòng TỔNG CỘNG ở cuối hoặc nếu có phải ghi chữ TỔNG ở cột đầu để hệ thống tự bỏ qua.'],
  ]);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws1, '1_CanDoiTaiKhoan');
  XLSX.utils.book_append_sheet(wb, ws2, '2_TonKho1561');
  XLSX.utils.book_append_sheet(wb, ws3, '3_CongNo131_331');
  XLSX.utils.book_append_sheet(wb, wsGuide, 'Huong_dan');

  XLSX.writeFile(wb, `Mau_So_Du_Dau_Ky_${slug}.xlsx`);
}

/**
 * 2. Tải file mẫu Bảng kê Hóa đơn Bán ra (M-Invoice)
 * Khớp 100% handleImportMInvoiceExcel trong LedgersAndTax.jsx
 */
export function downloadMInvoiceTemplate(companyLegal) {
  const slug = buildCompanyFileSlug(companyLegal);
  const rows = [
    [
      'Ký hiệu',
      'Số hóa đơn',
      'Ngày hóa đơn',
      'Tên người mua',
      'Mã số thuế',
      'Địa chỉ',
      'Tên hàng hóa, dịch vụ',
      'Đơn vị tính',
      'Số lượng',
      'Đơn giá',
      'Tiền hàng chưa thuế',
      'Tiền thuế GTGT',
      'Tổng tiền thanh toán',
      'Trạng thái',
    ],
    [
      '1C26TXX',
      '0000001',
      '2026-11-15',
      'Công ty Vận tải Minh Anh',
      '0109998881',
      'Quận 1, TP. Hồ Chí Minh',
      'Xăng RON 95-III',
      'Lít',
      5000,
      20000,
      100000000,
      10000000,
      110000000,
      'SIGNED',
    ],
    [
      '1C26TXX',
      '0000002',
      '2026-11-15',
      'Khách lẻ vãng lai',
      '',
      'Bán lẻ tại trạm',
      'Dầu DO 0.05S-II',
      'Lít',
      2000,
      18000,
      36000000,
      3600000,
      39600000,
      'SIGNED',
    ],
  ];

  const ws = XLSX.utils.aoa_to_sheet(rows);
  autoSetCols(ws, [12, 14, 14, 30, 16, 26, 24, 12, 12, 14, 20, 18, 22, 14]);

  const wsGuide = buildGuideSheet([
    ['Cột bắt buộc', 'Ký hiệu, Số hóa đơn, Ngày hóa đơn, Tên hàng hóa, dịch vụ, Tiền hàng chưa thuế, Tổng tiền thanh toán.'],
    ['Định dạng ngày', 'Chuẩn YYYY-MM-DD (VD: 2026-11-15) hoặc DD/MM/YYYY (VD: 15/11/2026).'],
    ['Phân loại B2B / Bán lẻ', 'Nếu Mã số thuế khớp với Khách hàng công nợ B2B, hệ thống tự phân loại B2B_CREDIT; khách lẻ không MST là RETAIL.'],
    ['Trạng thái hợp lệ', 'SIGNED (Đã ký), CANCELLED (Đã hủy), ADJUSTED (Điều chỉnh).'],
  ]);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Bang_Ke_Ban_Ra');
  XLSX.utils.book_append_sheet(wb, wsGuide, 'Huong_dan');

  XLSX.writeFile(wb, `Mau_Bang_Ke_HDDT_Ban_Ra_${slug}.xlsx`);
}

/**
 * 3. Tải file mẫu Sao kê Ngân hàng (White-label 100%)
 * Khớp 100% parseBankStatementFile trong bankStatementReconcileEngine.js
 */
export function downloadBankStatementTemplate(bankAccount = '1121.VCB', companyLegal = null) {
  const slug = buildCompanyFileSlug(companyLegal);
  const bankTag = String(bankAccount || '1121.VCB').replace('1121.', '');
  const rows = [
    [
      'STT',
      'Ngày giao dịch',
      'Mã tham chiếu',
      'Tài khoản trích/nhận',
      'Đối tác / Người nộp - nhận',
      'Nội dung / Diễn giải',
      'Ghi Nợ (Tiền ra)',
      'Ghi Có (Tiền vào)',
      'Số dư (VND)',
      'TK Đối ứng gợi ý',
    ],
    [
      1,
      '2026-11-15',
      `${bankTag}-20261115-001`,
      bankAccount,
      'Cửa hàng Xăng dầu Số 01',
      'CHT CH01 nop tien mat ca ban hang ve tai khoan cong ty',
      0,
      150000000,
      550000000,
      '1111-CH01',
    ],
    [
      2,
      '2026-11-16',
      `${bankTag}-20261116-002`,
      bankAccount,
      'Công ty Vận tải Minh Anh',
      'Cty VT Minh Anh MST 0109998881 CK thanh toan cong no tien xang dau',
      0,
      40000000,
      590000000,
      '131',
    ],
    [
      3,
      '2026-11-18',
      `${bankTag}-20261118-003`,
      bankAccount,
      'Công ty Thương mại Xăng dầu Phương Nam',
      'UNC thanh toan tien hang nhap kho theo hoa don dau vao',
      120000000,
      0,
      470000000,
      '331',
    ],
  ];

  const ws = XLSX.utils.aoa_to_sheet(rows);
  autoSetCols(ws, [6, 14, 22, 16, 32, 52, 18, 18, 18, 18]);

  const wsGuide = buildGuideSheet([
    ['Cột bắt buộc', 'Ngày giao dịch, Nội dung / Diễn giải, và một trong hai cột Ghi Nợ (Tiền ra) hoặc Ghi Có (Tiền vào).'],
    ['Định dạng ngày', 'YYYY-MM-DD (VD: 2026-11-15) hoặc DD/MM/YYYY.'],
    ['Lưu ý số tiền', 'Chỉ điền số dương thuần vào cột Ghi Nợ hoặc Ghi Có tương ứng; cột còn lại để 0.'],
    ['Tự động đối khớp', 'Hệ thống tự nhận diện MST / tên đối tác, QR bán lẻ M16, tiền nộp ca CHT, chi lương #UNC-LUONG, gốc/lãi vay.'],
  ]);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sao_Ke_Ngan_Hang');
  XLSX.utils.book_append_sheet(wb, wsGuide, 'Huong_dan');

  XLSX.writeFile(wb, `Mau_Sao_Ke_${bankTag}_${slug}.xlsx`);
}

/**
 * 4. Tải file mẫu Đối chiếu EGAS / HĐĐT Trạm
 * Khớp 100% handleImportEgasFile trong ShiftLogs.jsx
 */
export function downloadEgasTemplate(companyLegal, dateStr = '2026-11-15') {
  const slug = buildCompanyFileSlug(companyLegal);
  const rows = [
    ['Mã Hàng', 'Tên Hàng Hóa', 'Số Lượng HĐ', 'Tổng Lít HĐĐT', 'Tiền Trước Thuế', 'Thuế GTGT', 'Tổng Tiền Thanh Toán', 'Doanh Thu Bán Lẻ (131-KL)', 'Doanh Thu B2B (131)'],
    ['RON95_III', 'Xăng RON 95-III', 120, 2500.5, 45454545, 4545455, 50000000, 40000000, 10000000],
    ['DO_005S', 'Dầu DO 0.05S-II', 40, 1200.0, 20000000, 2000000, 22000000, 22000000, 0],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  autoSetCols(ws, [14, 24, 14, 16, 18, 16, 22, 26, 22]);

  const wsGuide = buildGuideSheet([
    ['Thứ tự cột', 'Giữ nguyên thứ tự 9 cột như Sheet EGAS_HDDT (dữ liệu đọc theo vị trí cột).'],
    ['Số lượng Lít', 'Có thể nhập số thập phân (VD: 2500.5).'],
  ]);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'EGAS_HDDT');
  XLSX.utils.book_append_sheet(wb, wsGuide, 'Huong_dan');

  XLSX.writeFile(wb, `Mau_Import_EGAS_${slug}_${dateStr}.xlsx`);
}

/**
 * 5. Mẫu Danh mục Đối tác (KH / NCC)
 */
export function downloadPartnersTemplate(companyLegal) {
  const slug = buildCompanyFileSlug(companyLegal);
  const rows = [
    ['Loại Đối Tác', 'Mã Đối Tác', 'Tên Doanh Nghiệp / Đối Tác', 'Mã Số Thuế', 'Địa Chỉ', 'Điện Thoại', 'Email', 'Hạn Mức Công Nợ (VNĐ)', 'Số Ngày Nợ Tối Đa', 'Dư Nợ Đầu Kỳ (131)', 'Dư Có Đầu Kỳ (331)'],
    ['CUSTOMER', 'KH-001', 'Công ty Vận tải Minh Anh', '0109998881', 'Quận 1, TP. Hồ Chí Minh', '02838889999', 'ketoan@minhanh.example', 200000000, 15, 40000000, 0],
    ['SUPPLIER', 'NCC-001', 'Công ty Thương mại Xăng dầu Phương Nam', '0109998882', 'Quận 7, TP. Hồ Chí Minh', '02837778888', 'sales@phuongnam.example', 0, 10, 0, 20000000],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  autoSetCols(ws, [16, 14, 36, 16, 30, 16, 26, 22, 18, 20, 20]);

  const wsGuide = buildGuideSheet([
    ['Loại Đối Tác', 'Ghi CUSTOMER / KH (Khách hàng), SUPPLIER / NCC (Nhà cung cấp) hoặc BOTH (Vừa mua vừa bán).'],
    ['Trùng lặp MST', 'Mã Số Thuế là khóa đối chiếu chống trùng lặp chính khi chuyển đổi từ MISA / Smart Pro.'],
  ]);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Danh_Muc_Doi_Tac');
  XLSX.utils.book_append_sheet(wb, wsGuide, 'Huong_dan');
  XLSX.writeFile(wb, `Mau_Danh_Muc_Doi_Tac_${slug}.xlsx`);
}

/**
 * 6. Mẫu Danh mục Hàng hóa / VTHH
 */
export function downloadItemsCatalogTemplate(companyLegal) {
  const slug = buildCompanyFileSlug(companyLegal);
  const rows = [
    ['Mã Hàng Hóa', 'Tên Hàng Hóa / Dịch Vụ', 'Loại VTHH', 'Nhóm Hàng', 'ĐVT', 'Thuế Suất GTGT (%)', 'Thuế BVMT (đ/ĐVT)', 'TK Kho', 'TK Doanh Thu', 'TK Giá Vốn'],
    ['RON95_III', 'Xăng RON 95-III', 'NHIEN_LIEU', 'Xăng', 'Lít', 10, 2000, '1561', '5111', '632'],
    ['NHOT-1L', 'Dầu nhớt động cơ 1L', 'HANG_HOA', 'Dầu nhớt phụ trợ', 'Lon', 10, 0, '1561', '5111', '632'],
    ['CUOC_VC', 'Cước vận chuyển xăng dầu', 'DICH_VU', 'Dịch vụ logistics', 'Chuyến', 8, 0, '1562', '5113', '632'],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  autoSetCols(ws, [16, 30, 18, 20, 10, 18, 18, 12, 14, 14]);

  const wsGuide = buildGuideSheet([
    ['Loại VTHH', 'NHIEN_LIEU, HANG_HOA, DICH_VU hoặc CCDC.'],
    ['Mã Hàng Hóa', 'Mã duy nhất viết liền không dấu (VD: RON95_III, DO_005S).'],
  ]);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Danh_Muc_VTHH');
  XLSX.utils.book_append_sheet(wb, wsGuide, 'Huong_dan');
  XLSX.writeFile(wb, `Mau_Danh_Muc_VTHH_${slug}.xlsx`);
}

/**
 * 7. Mẫu Danh mục Tài sản cố định (TK 211 / 214)
 */
export function downloadFixedAssetsTemplate(companyLegal, stations = []) {
  const slug = buildCompanyFileSlug(companyLegal);
  const stationCode1 = stations?.[0]?.station_code || stations?.[0]?.code || 'CH01';
  const rows = [
    ['Mã TSCĐ', 'Tên Tài Sản Cố Định', 'Trạm / Đơn Vị SD', 'Ngày Ghi Tăng', 'Nguyên Giá (VNĐ)', 'Số Tháng Khấu Hao', 'Hao Mòn Lũy Kế Đầu Kỳ (VNĐ)', 'TK Chi Phí (641/642)'],
    ['TSCD-001', 'Trụ bơm điện tử 4 vòi', stationCode1, '2025-01-01', 240000000, 60, 44000000, '641'],
    ['TSCD-002', 'Hệ thống máy chủ & phần mềm kế toán', 'VP', '2025-06-01', 60000000, 36, 10000000, '642'],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  autoSetCols(ws, [14, 34, 18, 16, 20, 20, 26, 20]);

  const wsGuide = buildGuideSheet([
    ['Ngày Ghi Tăng', 'Định dạng YYYY-MM-DD hoặc DD/MM/YYYY.'],
    ['Đơn vị sử dụng', 'Nhập mã Trạm (VD: CH01) để hạch toán chi phí TK 641, hoặc VP để hạch toán TK 642.'],
  ]);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Danh_Muc_TSCD');
  XLSX.utils.book_append_sheet(wb, wsGuide, 'Huong_dan');
  XLSX.writeFile(wb, `Mau_Danh_Muc_TSCD_211_${slug}.xlsx`);
}

/**
 * 8. Mẫu Barem Bồn chứa
 */
export function downloadTankBaremTemplate(companyLegal, stations = []) {
  const slug = buildCompanyFileSlug(companyLegal);
  const stationCode1 = stations?.[0]?.station_code || stations?.[0]?.code || 'CH01';
  const rows = [
    ['Mã Trạm', 'Tên Bồn Chứa', 'Đơn Vị Thước (MM/CM)', 'Chiều Cao Thước', 'Thể Tích Quy Đổi (Lít)'],
    [stationCode1, 'Bồn số 1 - Xăng RON 95', 'MM', 100, 1250],
    [stationCode1, 'Bồn số 1 - Xăng RON 95', 'MM', 200, 2890],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  autoSetCols(ws, [14, 28, 22, 18, 24]);

  const wsGuide = buildGuideSheet([
    ['Bảng tra Barem', 'Liệt kê các điểm chiều cao thước (MM hoặc CM) và số lít tương ứng theo giấy kiểm định.'],
  ]);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Barem_Bon_Chua');
  XLSX.utils.book_append_sheet(wb, wsGuide, 'Huong_dan');
  XLSX.writeFile(wb, `Mau_Barem_Bon_${slug}.xlsx`);
}

/**
 * 9. Mẫu Nhật ký chung / Chứng từ kế toán (S03a-DN) cho SmartImportWizard
 */
export function downloadJournalHistoryTemplate(companyLegal, stations = []) {
  const slug = buildCompanyFileSlug(companyLegal);
  const stationCode1 = stations?.[0]?.station_code || stations?.[0]?.code || 'CH01';
  const rows = [
    ['Ngày hạch toán', 'Số chứng từ', 'Loại chứng từ', 'Mã Trạm / Bộ phận', 'Đối tác / Khách hàng', 'Diễn giải nghiệp vụ', 'TK Nợ', 'TK Có', 'Số tiền (VNĐ)'],
    ['2026-10-25', 'PT-2610-001', 'PT', stationCode1, 'Công ty Vận tải Minh Anh', 'Thu tiền công nợ xăng dầu kỳ trước bằng tiền mặt', '1111-VP', '131', 25000000],
    ['2026-10-28', 'BN-2610-002', 'BN', 'VP', 'Công ty Thương mại Xăng dầu Phương Nam', 'Chuyển khoản thanh toán tiền cước vận chuyển tháng 10', '331', '1121.VCB', 15000000],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  autoSetCols(ws, [16, 16, 14, 18, 32, 46, 12, 12, 18]);

  const wsGuide = buildGuideSheet([
    ['Nguyên tắc hạch toán kép', 'Mỗi dòng có đầy đủ TK Nợ và TK Có (chương trình tự kiểm tra Tổng Nợ === Tổng Có trước khi cho phép nạp).'],
    ['Kiểm tra khóa sổ', 'Chứng từ có Ngày hạch toán nhỏ hơn hoặc bằng ngày Khóa sổ (lockDate) sẽ bị cảnh báo/chặn để bảo vệ số liệu đã chốt.'],
    ['Định dạng ngày', 'Hỗ trợ Excel Serial Date, DD/MM/YYYY, DD-MM-YYYY hoặc YYYY-MM-DD.'],
  ]);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Nhat_Ky_Chung_S03a');
  XLSX.utils.book_append_sheet(wb, wsGuide, 'Huong_dan');
  XLSX.writeFile(wb, `Mau_Nhat_Ky_Chung_S03a_${slug}.xlsx`);
}

/**
 * Dispatcher tải file mẫu nhanh theo targetId của SmartImportWizard
 */
export function downloadTemplateByTargetId(targetId, companyLegal, extra = {}) {
  const { stations = [], bankAccount = '1121.VCB', dateStr } = extra;
  switch (targetId) {
    case 'PARTNERS':
      return downloadPartnersTemplate(companyLegal);
    case 'ITEMS':
      return downloadItemsCatalogTemplate(companyLegal);
    case 'OPENING_ACCOUNTS':
    case 'OPENING_INVENTORY':
    case 'OPENING_PARTNERS':
    case 'OPENING_3_SHEETS':
      return downloadOpeningBalanceTemplate(companyLegal, stations);
    case 'FIXED_ASSETS':
      return downloadFixedAssetsTemplate(companyLegal, stations);
    case 'TANK_BAREM':
      return downloadTankBaremTemplate(companyLegal, stations);
    case 'JOURNAL_HISTORY':
      return downloadJournalHistoryTemplate(companyLegal, stations);
    case 'MINVOICE_SALES':
      return downloadMInvoiceTemplate(companyLegal);
    case 'BANK_STATEMENT':
      return downloadBankStatementTemplate(bankAccount, companyLegal);
    case 'EGAS_RECONCILE':
      return downloadEgasTemplate(companyLegal, dateStr);
    default:
      return downloadOpeningBalanceTemplate(companyLegal, stations);
  }
}
