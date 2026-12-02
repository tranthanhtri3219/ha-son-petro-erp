import React, { useState, useMemo } from 'react';
import * as XLSX from 'xlsx';
import { buildCompanyFileSlug } from '../utils/excelTemplateGenerator';

/**
 * Xuất file mẫu Excel chuẩn cho Ma trận chấm công
 */
export function exportAttendanceExcelTemplate(monthKey, employees = [], companyLegal = null) {
  const [yearStr, monthStr] = String(monthKey || '2026-11').split('-');
  const year = parseInt(yearStr, 10) || 2026;
  const month = parseInt(monthStr, 10) || 11;
  const daysInMonth = new Date(year, month, 0).getDate();

  // Sheet 1: BangChamCong
  const headers = ['Mã NV', 'Họ và tên', 'Trạm / Bộ phận'];
  for (let d = 1; d <= daysInMonth; d++) {
    headers.push(String(d));
  }

  const rows = [headers];
  employees.forEach((emp) => {
    const row = [emp.emp_code || emp.id, emp.full_name, emp.department_code || emp.role_name];
    for (let d = 1; d <= daysInMonth; d++) {
      // Ngày Chủ nhật để trống, ngày thường để trống để kế toán tự điền
      row.push('');
    }
    rows.push(row);
  });

  const wsMatrix = XLSX.utils.aoa_to_sheet(rows);

  // Sheet 2: HuongDanKyHieu
  const legendRows = [
    ['Ký hiệu', 'Ý nghĩa', 'Quy đổi công hưởng lương', 'Ghi chú'],
    ['X', 'Đi làm cả ngày', '1.0 công', 'Ca hành chính / ngày làm việc chuẩn'],
    ['X/2', 'Làm việc nửa ngày', '0.5 công', 'Ca 4 tiếng'],
    ['C1', 'Ca 1 (Sáng)', '1.0 công', 'Ca trạm xăng 06:00 - 14:00'],
    ['C2', 'Ca 2 (Chiều)', '1.0 công', 'Ca trạm xăng 14:00 - 22:00'],
    ['C3', 'Ca 3 (Đêm)', '1.0 công (+30% phụ cấp đêm)', 'Ca trạm xăng 22:00 - 06:00'],
    ['P', 'Nghỉ phép năm', '1.0 công', 'Nghỉ phép có lương'],
    ['L', 'Nghỉ lễ, tết', '1.0 công', 'Hưởng nguyên lương theo quy định'],
    ['K', 'Nghỉ không lương', '0 công', 'Nghỉ việc riêng không hưởng lương'],
    ['BH', 'Nghỉ bảo hiểm xã hội', '0 công (Cơ quan BHXH chi trả)', 'Nghỉ ốm đau, thai sản'],
    ['Ví dụ tăng ca', 'X+2h hoặc C1+1.5h', 'Quy đổi công + tính thêm giờ OT', 'Hệ thống tự động bóc tách giờ tăng ca'],
  ];
  const wsLegend = XLSX.utils.aoa_to_sheet(legendRows);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, wsMatrix, 'BangChamCong');
  XLSX.utils.book_append_sheet(wb, wsLegend, 'HuongDanKyHieu');

  const slug = buildCompanyFileSlug(companyLegal);
  const fileName = `Mau_Cham_Cong_${slug}_${monthKey}.xlsx`;
  XLSX.writeFile(wb, fileName);
}

const VALID_CODES = new Set(['X', 'X/2', 'C1', 'C2', 'C3', 'P', 'L', 'K', 'BH']);

/**
 * Phân tích chuỗi công + giờ tăng ca (VD: "X+2h", "C1+1.5", "C3")
 */
function parseCellCodeAndOt(rawVal) {
  if (!rawVal) return { code: '', otHours: 0 };
  const str = String(rawVal).trim().toUpperCase();
  if (!str) return { code: '', otHours: 0 };

  // Dạng có dấu cộng: X+2h, C1+1.5, X/2+1
  if (str.includes('+')) {
    const parts = str.split('+');
    const code = parts[0].trim();
    let otStr = parts[1].replace(/H|GIỜ|G/gi, '').trim();
    const ot = parseFloat(otStr) || 0;
    return {
      code: VALID_CODES.has(code) ? code : '',
      otHours: ot,
    };
  }

  // Dạng thường
  return {
    code: VALID_CODES.has(str) ? str : '',
    otHours: 0,
  };
}

export default function AttendanceImportModal({
  isOpen,
  onClose,
  monthKey = '2026-11',
  employees = [],
  shiftsConfig = [],
  onConfirmImport,
}) {
  const [importMode, setImportMode] = useState('MATRIX'); // 'MATRIX' | 'PUNCH'
  const [writeMode, setWriteMode] = useState('MERGE'); // 'MERGE' | 'OVERWRITE'
  const [file, setFile] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [parsedData, setParsedData] = useState(null);
  const [previewFilter, setPreviewFilter] = useState('ALL'); // 'ALL' | 'VALID' | 'ERROR'

  const [yearStr, monthStr] = String(monthKey).split('-');
  const year = parseInt(yearStr, 10) || 2026;
  const month = parseInt(monthStr, 10) || 11;
  const daysInMonth = new Date(year, month, 0).getDate();

  // Bản đồ nhân viên theo mã và tên
  const empMap = useMemo(() => {
    const map = new Map();
    employees.forEach((emp) => {
      if (emp.emp_code) map.set(emp.emp_code.toUpperCase().trim(), emp);
      if (emp.id) map.set(String(emp.id).toUpperCase().trim(), emp);
    });
    return map;
  }, [employees]);

  if (!isOpen) return null;

  // Xử lý đọc file Excel / CSV
  const handleFileChange = (e) => {
    const selectedFile = e.target.files?.[0];
    if (!selectedFile) return;
    setFile(selectedFile);
    processUploadedFile(selectedFile);
  };

  const processUploadedFile = (uploadedFile) => {
    setIsProcessing(true);
    const reader = new FileReader();

    reader.onload = (evt) => {
      try {
        const bstr = evt.target.result;
        const wb = XLSX.read(bstr, { type: 'binary' });
        const firstSheetName = wb.SheetNames[0];
        const ws = wb.Sheets[firstSheetName];
        const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

        if (importMode === 'MATRIX') {
          parseMatrixMode(rows);
        } else {
          parsePunchClockMode(rows);
        }
      } catch (err) {
        console.error('Lỗi phân tích file Excel:', err);
        setParsedData({
          rows: [],
          validCount: 0,
          errorCount: 1,
          totalCells: 0,
          globalError: 'Không thể đọc file. Vui lòng kiểm tra định dạng .xlsx, .xls hoặc .csv.',
        });
      } finally {
        setIsProcessing(false);
      }
    };

    reader.readAsBinaryString(uploadedFile);
  };

  // 1. Phân tích CHẾ ĐỘ MA TRẬN EXCEL/CSV
  const parseMatrixMode = (rows) => {
    if (!rows || rows.length < 2) {
      setParsedData({
        rows: [],
        validCount: 0,
        errorCount: 1,
        totalCells: 0,
        globalError: 'File không có đủ dòng dữ liệu hoặc thiếu tiêu đề cột.',
      });
      return;
    }

    // Tìm dòng tiêu đề chứa "Mã NV" hoặc "MaNV"
    let headerIdx = -1;
    let empCodeColIdx = -1;
    let empNameColIdx = -1;

    for (let r = 0; r < Math.min(10, rows.length); r++) {
      const row = rows[r];
      for (let c = 0; c < row.length; c++) {
        const cell = String(row[c] || '').trim().toLowerCase();
        if (
          cell === 'mã nv' ||
          cell === 'manv' ||
          cell === 'emp_code' ||
          cell === 'mã nhân viên' ||
          cell === 'mã số'
        ) {
          headerIdx = r;
          empCodeColIdx = c;
        }
        if (cell === 'họ và tên' || cell === 'họ tên' || cell === 'tên nv' || cell === 'full_name') {
          empNameColIdx = c;
        }
      }
      if (headerIdx !== -1) break;
    }

    if (headerIdx === -1 || empCodeColIdx === -1) {
      // Mặc định cột 0 là Mã NV nếu không tìm thấy tiêu đề chuẩn
      headerIdx = 0;
      empCodeColIdx = 0;
      empNameColIdx = 1;
    }

    const headerRow = rows[headerIdx];
    // Tìm các cột tương ứng ngày 1..31
    const dayColMap = {}; // { dayNumber: colIndex }
    for (let c = 0; c < headerRow.length; c++) {
      const cellVal = String(headerRow[c] || '').trim();
      const num = parseInt(cellVal, 10);
      if (!isNaN(num) && num >= 1 && num <= daysInMonth) {
        dayColMap[num] = c;
      }
    }

    const parsedRows = [];
    let validCount = 0;
    let errorCount = 0;
    let totalCells = 0;
    const finalRecordsByEmp = {};

    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      const rawCode = String(row[empCodeColIdx] || '').trim().toUpperCase();
      if (!rawCode) continue; // Dòng trống

      const emp = empMap.get(rawCode);
      const rowErrors = [];
      if (!emp) {
        rowErrors.push(`Mã NV [${rawCode}] không tồn tại trong danh sách`);
      }

      const daysData = {};
      let rowUpdatedCells = 0;

      Object.entries(dayColMap).forEach(([dayNumStr, colIdx]) => {
        const dayNum = parseInt(dayNumStr, 10);
        const cellVal = row[colIdx];
        if (cellVal !== undefined && cellVal !== null && String(cellVal).trim() !== '') {
          const { code, otHours } = parseCellCodeAndOt(cellVal);
          if (code || otHours > 0) {
            daysData[dayNum] = {
              code: code || '',
              otHours: otHours || 0,
              lateMinutes: 0,
              note: '',
            };
            rowUpdatedCells++;
          } else {
            rowErrors.push(`Ngày ${dayNum}: Ký hiệu [${cellVal}] không hợp lệ`);
          }
        }
      });

      const isValid = rowErrors.length === 0 && emp !== undefined;
      if (isValid) {
        validCount++;
        totalCells += rowUpdatedCells;
        finalRecordsByEmp[emp.emp_code || emp.id] = daysData;
      } else {
        errorCount++;
      }

      parsedRows.push({
        empCode: rawCode,
        fullName: emp?.full_name || row[empNameColIdx] || 'Không xác định',
        station: emp?.department_code || '-',
        daysData,
        isValid,
        errors: rowErrors,
        cellCount: rowUpdatedCells,
      });
    }

    setParsedData({
      rows: parsedRows,
      validCount,
      errorCount,
      totalCells,
      finalRecordsByEmp,
    });
  };

  // 2. Phân tích CHẾ ĐỘ MÁY CHẤM CÔNG (Punch Clock)
  const parsePunchClockMode = (rows) => {
    if (!rows || rows.length < 2) {
      setParsedData({
        rows: [],
        validCount: 0,
        errorCount: 1,
        totalCells: 0,
        globalError: 'File dữ liệu máy chấm công không có dữ liệu.',
      });
      return;
    }

    // Tự động nhận diện cột: Mã NV, Ngày, Giờ Vào, Giờ Ra
    let codeCol = -1;
    let dateCol = -1;
    let inCol = -1;
    let outCol = -1;

    for (let r = 0; r < Math.min(5, rows.length); r++) {
      const row = rows[r];
      for (let c = 0; c < row.length; c++) {
        const cell = String(row[c] || '').toLowerCase().trim();
        if (cell.includes('mã') || cell.includes('userid') || cell.includes('manv')) codeCol = c;
        if (cell.includes('ngày') || cell.includes('date')) dateCol = c;
        if (cell.includes('vào') || cell.includes('checkin') || cell.includes('in')) inCol = c;
        if (cell.includes('ra') || cell.includes('checkout') || cell.includes('out')) outCol = c;
      }
      if (codeCol !== -1 && dateCol !== -1) break;
    }

    if (codeCol === -1) codeCol = 0;
    if (dateCol === -1) dateCol = 1;
    if (inCol === -1) inCol = 2;
    if (outCol === -1) outCol = 3;

    const parsedRows = [];
    const recordsByEmp = {};
    let validCount = 0;
    let errorCount = 0;
    let totalCells = 0;

    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      const rawCode = String(row[codeCol] || '').trim().toUpperCase();
      if (!rawCode) continue;

      const emp = empMap.get(rawCode);
      const rowErrors = [];
      if (!emp) rowErrors.push(`Mã NV [${rawCode}] không tồn tại`);

      // Đọc ngày
      const rawDate = String(row[dateCol] || '').trim();
      let dayNum = 0;
      if (rawDate.includes('-') || rawDate.includes('/')) {
        const parts = rawDate.split(/[-/]/);
        // Kiểm tra xem năm-tháng-ngày hay ngày/tháng/năm
        if (parts[0].length === 4) {
          // YYYY-MM-DD
          dayNum = parseInt(parts[2], 10);
        } else {
          // DD/MM/YYYY
          dayNum = parseInt(parts[0], 10);
        }
      } else {
        dayNum = parseInt(rawDate, 10);
      }

      if (isNaN(dayNum) || dayNum < 1 || dayNum > daysInMonth) {
        rowErrors.push(`Ngày [${rawDate}] không hợp lệ cho tháng ${monthKey}`);
      }

      // Giờ vào / Giờ ra
      const inTime = String(row[inCol] || '').trim();
      const outTime = String(row[outCol] || '').trim();

      // Quy đổi công tự động:
      // Tính số phút giữa inTime và outTime
      let durationHours = 8;
      let lateMins = 0;
      let ot = 0;
      let code = 'X';

      if (inTime && outTime) {
        const [inH, inM] = inTime.split(':').map((n) => parseInt(n, 10) || 0);
        const [outH, outM] = outTime.split(':').map((n) => parseInt(n, 10) || 0);
        let inMinutes = inH * 60 + inM;
        let outMinutes = outH * 60 + outM;
        if (outMinutes < inMinutes) outMinutes += 24 * 60; // Ca đêm qua ngày hôm sau

        const durationMins = outMinutes - inMinutes;
        durationHours = durationMins / 60;

        // Nhận diện ca: Ca 1 (06-14), Ca 2 (14-22), Ca 3 (22-06)
        if (inH >= 20 || inH < 4) {
          code = 'C3'; // Ca đêm
        } else if (inH >= 12 && inH < 18) {
          code = 'C2'; // Ca chiều
        } else {
          code = durationHours < 5 ? 'X/2' : 'C1';
        }

        if (durationHours >= 8.5) {
          ot = Math.round((durationHours - 8) * 2) / 2; // Làm tròn 0.5h
        }
      }

      const isValid = rowErrors.length === 0 && emp !== undefined;
      const empKey = emp?.emp_code || rawCode;

      if (!recordsByEmp[empKey]) recordsByEmp[empKey] = {};
      if (isValid && dayNum >= 1 && dayNum <= daysInMonth) {
        recordsByEmp[empKey][dayNum] = {
          code,
          otHours: ot,
          lateMinutes: lateMins,
          note: inTime && outTime ? `${inTime}-${outTime}` : '',
        };
        validCount++;
        totalCells++;
      } else {
        errorCount++;
      }

      parsedRows.push({
        empCode: rawCode,
        fullName: emp?.full_name || 'Không xác định',
        station: emp?.department_code || '-',
        dayNum,
        inTime,
        outTime,
        code,
        ot,
        isValid,
        errors: rowErrors,
      });
    }

    setParsedData({
      rows: parsedRows,
      validCount,
      errorCount,
      totalCells,
      finalRecordsByEmp: recordsByEmp,
    });
  };

  const filteredPreviewRows = useMemo(() => {
    if (!parsedData?.rows) return [];
    if (previewFilter === 'VALID') return parsedData.rows.filter((r) => r.isValid);
    if (previewFilter === 'ERROR') return parsedData.rows.filter((r) => !r.isValid);
    return parsedData.rows;
  }, [parsedData, previewFilter]);

  const handleConfirm = () => {
    if (!parsedData?.finalRecordsByEmp) return;
    onConfirmImport(parsedData.finalRecordsByEmp, writeMode, {
      fileName: file?.name || 'File chấm công',
      mode: importMode,
      validCount: parsedData.validCount,
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50">
      <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header Modal */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 bg-slate-50/50">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-[var(--radius-md)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center font-bold">
              <i className="ph ph-file-arrow-up text-lg"></i>
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Import Chấm Công Tháng {monthKey}
              </h3>
              <p className="text-[11px] text-slate-500">
                Xử lý 100% phía trình duyệt an toàn, không gửi dữ liệu ra ngoài
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center transition-colors"
          >
            <i className="ph ph-x text-base"></i>
          </button>
        </div>

        {/* Thân Modal */}
        <div className="p-6 space-y-4 overflow-y-auto flex-1 text-xs">
          {/* Lựa chọn 2 Chế độ Import */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3 bg-slate-50/80 rounded-[var(--radius-md)] border border-slate-200/60">
            <span className="font-semibold text-slate-700">Chế độ Import dữ liệu:</span>
            <div className="bg-white p-1 rounded-lg border border-slate-200 flex gap-1">
              <button
                type="button"
                onClick={() => {
                  setImportMode('MATRIX');
                  setFile(null);
                  setParsedData(null);
                }}
                className={`px-3 py-1 rounded-md font-bold transition-all ${
                  importMode === 'MATRIX'
                    ? 'bg-[var(--teal)] text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                📊 File Mẫu Ma Trận (1–31 Ngày)
              </button>
              <button
                type="button"
                onClick={() => {
                  setImportMode('PUNCH');
                  setFile(null);
                  setParsedData(null);
                }}
                className={`px-3 py-1 rounded-md font-bold transition-all ${
                  importMode === 'PUNCH'
                    ? 'bg-[var(--teal)] text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                ⏰ Dữ Liệu Máy Chấm Công (Giờ Vào / Ra)
              </button>
            </div>
          </div>

          {/* Khu vực Chọn / Kéo thả File */}
          <div className="border-2 border-dashed border-slate-200 hover:border-brand-400 rounded-[var(--radius-lg)] p-6 text-center transition-all bg-slate-50/40">
            <input
              type="file"
              id="attendance-file-input"
              accept=".xlsx,.xls,.csv"
              onChange={handleFileChange}
              className="hidden"
            />
            <label
              htmlFor="attendance-file-input"
              className="cursor-pointer flex flex-col items-center justify-center gap-2"
            >
              <div className="w-12 h-12 rounded-[var(--radius-lg)] bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center text-2xl">
                <i className="ph ph-cloud-arrow-up"></i>
              </div>
              <div>
                <span className="font-bold text-[var(--teal)] hover:underline">
                  Bấm để chọn file Excel / CSV
                </span>{' '}
                hoặc kéo thả vào đây
              </div>
              <span className="text-[11px] text-slate-400">
                Hỗ trợ định dạng .xlsx, .xls, .csv (Tối đa 15MB)
              </span>
            </label>

            {file && (
              <div className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 bg-[var(--teal-soft)] border border-[var(--teal)]/30 rounded-[var(--radius-md)] text-[var(--teal)] font-medium text-xs">
                <i className="ph ph-file-text"></i>
                <span>{file.name} ({(file.size / 1024).toFixed(1)} KB)</span>
              </div>
            )}
          </div>

          {/* Kết quả Kiểm Lỗi & Xem trước (Preview & Validation) */}
          {isProcessing && (
            <div className="py-8 text-center text-slate-500 flex items-center justify-center gap-2">
              <i className="ph ph-spinner animate-spin text-lg text-[var(--teal)]"></i>
              <span>Đang phân tích và đối soát dữ liệu nhân sự...</span>
            </div>
          )}

          {parsedData && (
            <div className="space-y-3">
              {/* 3 Badges Thống kê */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold text-[11px] flex items-center gap-1">
                    <i className="ph ph-check-circle"></i>
                    {parsedData.validCount} Dòng hợp lệ
                  </span>
                  {parsedData.errorCount > 0 && (
                    <span className="px-2.5 py-1 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 font-bold text-[11px] flex items-center gap-1">
                      <i className="ph ph-warning-circle"></i>
                      {parsedData.errorCount} Dòng có cảnh báo / lỗi
                    </span>
                  )}
                  <span className="px-2.5 py-1 rounded-lg bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30 font-bold text-[11px]">
                    {parsedData.totalCells} Ô chấm công sẽ cập nhật
                  </span>
                </div>

                {/* Chọn kiểu ghi: Merge hay Overwrite */}
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-500 font-medium">Chế độ ghi:</span>
                  <select
                    value={writeMode}
                    onChange={(e) => setWriteMode(e.target.value)}
                    className="px-2.5 py-1 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-800"
                  >
                    <option value="MERGE">Chỉ điền ô trống (Merge an toàn)</option>
                    <option value="OVERWRITE">Ghi đè toàn bộ tháng (Overwrite)</option>
                  </select>
                </div>
              </div>

              {/* Bảng xem trước danh sách dòng */}
              <div className="border border-slate-200 rounded-[var(--radius-md)] overflow-hidden max-h-56 overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 text-slate-500 sticky top-0 border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-2">Trạng thái</th>
                      <th className="px-3 py-2">Mã NV</th>
                      <th className="px-3 py-2">Họ và tên</th>
                      <th className="px-3 py-2">Trạm/Bộ phận</th>
                      <th className="px-3 py-2">Chi tiết quét được</th>
                      <th className="px-3 py-2">Ghi chú đối soát</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredPreviewRows.slice(0, 50).map((row, idx) => (
                      <tr
                        key={idx}
                        className={row.isValid ? 'hover:bg-slate-50/60' : 'bg-rose-50/40'}
                      >
                        <td className="px-3 py-2">
                          {row.isValid ? (
                            <span className="text-emerald-600 font-bold flex items-center gap-1">
                              <i className="ph ph-check"></i> Hợp lệ
                            </span>
                          ) : (
                            <span className="text-rose-600 font-bold flex items-center gap-1">
                              <i className="ph ph-x"></i> Lỗi
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono font-bold text-slate-800">
                          {row.empCode}
                        </td>
                        <td className="px-3 py-2 font-medium text-slate-900">{row.fullName}</td>
                        <td className="px-3 py-2 text-slate-500">{row.station}</td>
                        <td className="px-3 py-2 font-mono">
                          {importMode === 'MATRIX' ? (
                            <span className="text-[var(--teal)] font-semibold">
                              {row.cellCount} ngày có công
                            </span>
                          ) : (
                            <span>
                              Ngày {row.dayNum}: {row.inTime} → {row.outTime} (
                              <b>{row.code}</b>
                              {row.ot > 0 ? ` +${row.ot}h` : ''})
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-[11px]">
                          {row.isValid ? (
                            <span className="text-slate-400">Khớp chuẩn danh mục</span>
                          ) : (
                            <span className="text-rose-600 font-semibold">
                              {row.errors.join(', ')}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Chân Modal */}
        <div className="flex items-center justify-between px-6 py-4 border-t border-slate-100 bg-slate-50/50">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-[var(--radius-md)] font-semibold transition-colors"
          >
            Hủy Bỏ
          </button>

          <button
            type="button"
            disabled={!parsedData || parsedData.validCount === 0}
            onClick={handleConfirm}
            className={`px-5 py-2 rounded-[var(--radius-md)] font-bold flex items-center gap-1.5 transition-all ${
              !parsedData || parsedData.validCount === 0
                ? 'bg-slate-200 text-slate-400 cursor-not-allowed'
                : 'bg-[var(--teal)] hover:bg-[var(--teal)] text-white'
            }`}
          >
            <i className="ph ph-check"></i>
            <span>
              Xác Nhận Import ({parsedData?.validCount || 0} Nhân Sự)
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}