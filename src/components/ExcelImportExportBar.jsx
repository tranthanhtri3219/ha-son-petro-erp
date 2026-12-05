import React, { useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import {
  EXCEL_MODULE_SCHEMAS,
  downloadModuleExcel,
  parseModuleExcelBuffer,
} from '../utils/excelSheetToolkit';
import { canExportReport } from '../services/exportService';
import { writeAuditLog } from '../services/serviceUtils';

/**
 * ExcelImportExportBar — Bộ 3 nút chuẩn hóa cho mọi phân hệ ERP:
 *  1) Tải mẫu Excel (.xlsx gồm Sheet 1 Mẫu nhập + Sheet 2 Truong_Mau_Tham_Chieu)
 *  2) Nhập Excel (đọc .xlsx/.xls/.csv, kiểm tra lỗi từng dòng, xem trước trước khi lưu)
 *  3) Xuất Excel (.xlsx gồm Sheet 1 Dữ liệu hiện tại + Sheet 2 Truong_Mau_Tham_Chieu + RBAC & Audit Log)
 */
export default function ExcelImportExportBar({
  schemaKey,
  exportRows = [],
  onImportRows = null,
  hideTemplate = false,
  hideImport = false,
  hideExport = false,
  compact = false,
  onNotify = null,
}) {
  const { userProfile } = useAuth();
  const { stations = [], systemConfig = {} } = useData();
  const fileInputRef = useRef(null);

  const [previewData, setPreviewData] = useState(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const [inlineMsg, setInlineMsg] = useState({ type: '', text: '' });

  const schema = EXCEL_MODULE_SCHEMAS[schemaKey];
  if (!schema) return null;

  const companyContext = { stations, systemConfig };
  const roleCode = String(userProfile?.role_code || userProfile?.role || '').toUpperCase();
  const allowExport = canExportReport(roleCode, schema.reportType || 'GENERAL_LEDGER');

  const notify = (type, text) => {
    if (typeof onNotify === 'function') {
      onNotify({ type, text });
    } else {
      setInlineMsg({ type, text });
      setTimeout(() => setInlineMsg({ type: '', text: '' }), 6000);
    }
  };

  const handleDownloadTemplate = () => {
    try {
      const res = downloadModuleExcel({
        schemaKey,
        isTemplate: true,
        companyContext,
        actor: userProfile,
      });
      notify(
        'success',
        `Đã tải file mẫu "${res.fileName}" (gồm Sheet 1 mẫu nhập + Sheet 2 Truong_Mau_Tham_Chieu).`
      );
    } catch (err) {
      notify('error', err?.message || 'Lỗi tạo file mẫu Excel.');
    }
  };

  const handleExportData = async () => {
    if (!allowExport) {
      notify('error', 'Vai trò hiện tại không có quyền xuất dữ liệu Excel của phân hệ này.');
      return;
    }
    try {
      const res = downloadModuleExcel({
        schemaKey,
        rows: exportRows,
        isTemplate: false,
        companyContext,
        actor: userProfile,
      });

      await writeAuditLog({
        companyId: userProfile?.company_id || null,
        actorId: userProfile?.id || null,
        actorName: userProfile?.full_name || userProfile?.name || '',
        actorRole: roleCode,
        actionType: 'EXPORT_EXCEL',
        targetTable: schemaKey,
        metadata: {
          report_title: schema.title,
          file_name: res.fileName,
          row_count: res.rowCount,
          has_reference_sheet: true,
        },
      }).catch(() => {});

      notify(
        'success',
        `Đã xuất ${res.rowCount} dòng ra "${res.fileName}" (kèm Sheet kế bên Truong_Mau_Tham_Chieu).`
      );
    } catch (err) {
      notify('error', err?.message || 'Lỗi xuất file Excel.');
    }
  };

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImportError('');
    try {
      const buf = await file.arrayBuffer();
      const parsed = parseModuleExcelBuffer(schemaKey, new Uint8Array(buf));
      setPreviewData({
        fileName: file.name,
        ...parsed,
      });
    } catch (err) {
      notify('error', err?.message || 'Không đọc được file Excel.');
    }
  };

  const handleConfirmImport = async () => {
    if (!previewData || !Array.isArray(previewData.validRows) || previewData.validRows.length === 0) {
      return;
    }
    if (typeof onImportRows !== 'function') return;

    setImporting(true);
    setImportError('');
    try {
      const result = await onImportRows(previewData.validRows, {
        fileName: previewData.fileName,
        errorRows: previewData.errorRows,
      });
      const importedCount =
        typeof result === 'number'
          ? result
          : Number(result?.importedCount ?? result?.count ?? previewData.validRows.length);
      const extraNote = result?.message ? ` — ${result.message}` : '';
      setPreviewData(null);
      notify(
        'success',
        `Đã nhập thành công ${importedCount} dòng vào ${schema.title}${extraNote}.`
      );
    } catch (err) {
      setImportError(err?.message || 'Lỗi khi lưu dữ liệu nhập từ Excel.');
    } finally {
      setImporting(false);
    }
  };

  const btnPad = compact ? 'px-2.5 py-1.5 text-[11px]' : 'px-3 py-2 text-xs';

  return (
    <>
      <div className="inline-flex items-center gap-1.5 flex-wrap print:hidden">
        {!hideTemplate && (
          <button
            type="button"
            onClick={handleDownloadTemplate}
            title="Tải file Excel mẫu gồm Sheet 1 dữ liệu mẫu + Sheet 2 Truong_Mau_Tham_Chieu"
            className={`${btnPad} rounded-lg font-semibold border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 inline-flex items-center gap-1.5 cursor-pointer`}
          >
            <i className="ph ph-file-xls text-sm text-teal-600" />
            <span>Tải mẫu Excel</span>
          </button>
        )}

        {!hideImport && typeof onImportRows === 'function' && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={handleFileChange}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="Nhập dữ liệu hàng loạt từ file Excel (.xlsx / .xls / .csv)"
              className={`${btnPad} rounded-lg font-bold border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 inline-flex items-center gap-1.5 cursor-pointer`}
            >
              <i className="ph ph-upload-simple text-sm" />
              <span>Nhập Excel</span>
            </button>
          </>
        )}

        {!hideExport && allowExport && (
          <button
            type="button"
            onClick={handleExportData}
            title="Xuất toàn bộ dữ liệu hiện tại ra .xlsx kèm Sheet kế bên Truong_Mau_Tham_Chieu để dễ chỉnh sửa & nhập lại"
            className={`${btnPad} rounded-lg font-semibold border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-800 inline-flex items-center gap-1.5 cursor-pointer`}
          >
            <i className="ph ph-download-simple text-sm" />
            <span>Xuất Excel ({exportRows?.length || 0})</span>
          </button>
        )}
      </div>

      {inlineMsg.text && (
        <div
          className={`mt-2 px-3 py-2 rounded-lg border text-xs font-medium flex items-center justify-between print:hidden ${
            inlineMsg.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-700'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <span>{inlineMsg.text}</span>
          <button
            type="button"
            onClick={() => setInlineMsg({ type: '', text: '' })}
            className="ml-3 cursor-pointer"
          >
            <i className="ph ph-x" />
          </button>
        </div>
      )}

      {/* Modal Xem trước & Xác nhận Import Excel */}
      {previewData && (
        <div
          className="fixed inset-0 z-[135] bg-slate-900/60 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => !importing && setPreviewData(null)}
        >
          <div
            className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <i className="ph ph-microsoft-excel-logo text-emerald-600 text-lg" />
                  <span>Kiểm tra dữ liệu Import — {schema.title}</span>
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Tệp: <strong>{previewData.fileName}</strong> • Sheet: <code>{previewData.sheetName}</code> •
                  Hợp lệ: <strong className="text-emerald-700">{previewData.validRows.length}</strong> •
                  Lỗi: <strong className="text-rose-700">{previewData.errorRows.length}</strong>
                </p>
              </div>
              <button
                type="button"
                disabled={importing}
                onClick={() => setPreviewData(null)}
                className="text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                <i className="ph ph-x text-lg" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-4 text-xs">
              {importError && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 font-medium">
                  {importError}
                </div>
              )}

              {previewData.errorRows.length > 0 && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 space-y-1.5">
                  <div className="font-bold text-amber-900">
                    Phát hiện {previewData.errorRows.length} dòng thiếu thông tin bắt buộc (sẽ bị bỏ qua khi nhập):
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-amber-900 max-h-28 overflow-y-auto">
                    {previewData.errorRows.slice(0, 20).map((err, idx) => (
                      <li key={idx}>
                        <strong>Dòng Excel #{err.excelRow}:</strong> {err.reasons.join(', ')}{' '}
                        {err.rawPreview ? <span className="text-slate-500">({err.rawPreview})</span> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {previewData.validRows.length === 0 ? (
                <div className="p-6 text-center text-slate-500 border border-dashed border-slate-300 rounded-lg">
                  Không có dòng hợp lệ nào để nhập. Hãy tải lại file mẫu và kiểm tra Sheet <code>Truong_Mau_Tham_Chieu</code>.
                </div>
              ) : (
                <div>
                  <div className="font-semibold text-slate-700 mb-1.5">
                    Xem trước {Math.min(10, previewData.validRows.length)} / {previewData.validRows.length} dòng hợp lệ:
                  </div>
                  <div className="overflow-x-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-[11px]">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                        <tr>
                          <th className="px-2 py-1.5 text-left">Dòng</th>
                          {schema.columns.slice(0, 7).map((col) => (
                            <th key={col.key} className="px-2 py-1.5 text-left whitespace-nowrap">
                              {col.header}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {previewData.validRows.slice(0, 10).map((r, i) => (
                          <tr key={i} className="hover:bg-slate-50/70">
                            <td className="px-2 py-1.5 font-mono text-slate-400">#{r._excelRow}</td>
                            {schema.columns.slice(0, 7).map((col) => (
                              <td key={col.key} className="px-2 py-1.5 max-w-[180px] truncate">
                                {col.type === 'money'
                                  ? Number(r[col.key] || 0).toLocaleString('vi-VN')
                                  : String(r[col.key] ?? '')}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={importing}
                onClick={() => setPreviewData(null)}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-slate-300 bg-white hover:bg-slate-100 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={importing || previewData.validRows.length === 0}
                onClick={handleConfirmImport}
                className="px-4 py-2 rounded-lg text-xs font-bold bg-teal-600 text-white hover:bg-teal-700 disabled:opacity-50 cursor-pointer"
              >
                {importing
                  ? 'Đang nhập dữ liệu...'
                  : `Xác nhận nhập ${previewData.validRows.length} dòng hợp lệ`}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
