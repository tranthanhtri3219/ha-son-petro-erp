import React, { useState, useMemo } from 'react';
import { Button } from '../components/ui/IndustrialUI';
import { useAuth } from '../contexts/AuthContext';
import {
  useData,
  COMPLIANCE_DOC_TYPES,
  calculateDocDaysLeft,
} from '../contexts/DataContext';
import { getTodayVN, toVNDateString } from '../utils/vnDate';
import PrivateAttachmentPreview from '../components/PrivateAttachmentPreview';

export default function ComplianceAndMaintenance({ searchQuery = '' }) {
  const { userProfile } = useAuth();
  const {
    stations = [],
    tankBaremTables = [],
    pumpNozzles = [],
    complianceDocs,
    maintenanceLogs,
    addComplianceDoc,
    updateComplianceDoc,
    deleteComplianceDoc,
    addMaintenanceLog,
    deleteMaintenanceLog,
    systemConfig,
  } = useData();
  const [docAttachmentFile, setDocAttachmentFile] = useState(null);
  const [logPhotoFile, setLogPhotoFile] = useState(null);

  const legalEarlyDays = Number(systemConfig?.alertRules?.legalAlertDays?.early || 30);
  const legalUrgentDays = Number(systemConfig?.alertRules?.legalAlertDays?.urgent || 7);

  const isReadOnly = userProfile?.role_code === 'STATION_MGR';
  const userStationId = userProfile?.station_id;
  const userStationCode = userProfile?.station_code;

  // Sub-tabs: 'DOCS' (Hồ sơ Pháp lý & Kiểm định) | 'MAINTENANCE' (Nhật ký Bảo trì & Kẹp chì Trụ bơm)
  const [activeSubTab, setActiveSubTab] = useState('DOCS');

  // Bộ lọc
  const [stationFilter, setStationFilter] = useState(
    isReadOnly && userStationCode ? userStationCode : 'ALL'
  );
  const [docTypeFilter, setDocTypeFilter] = useState('ALL');
  const [filterExpiringOnly, setFilterExpiringOnly] = useState(false);
  const [filterSealOnly, setFilterSealOnly] = useState(false);

  // Modal states
  const [showAddDocModal, setShowAddDocModal] = useState(false);
  const [editingDoc, setEditingDoc] = useState(null);
  const [showAddLogModal, setShowAddLogModal] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [previewFile, setPreviewFile] = useState(null);
  const [statusBanner, setStatusBanner] = useState('');

  const defaultStationCode = isReadOnly && userStationCode ? userStationCode : (stations?.[0]?.station_code || '');

  // Form thêm / sửa hồ sơ pháp lý
  const [docForm, setDocForm] = useState({
    station_code: defaultStationCode,
    doc_type: 'KIEM_DINH_TRU_BOM',
    doc_no: '',
    issue_date: getTodayVN(),
    expiry_date: '',
    issuing_agency: '',
    file_url: '',
    note: '',
  });

  // Form thêm nhật ký bảo trì
  const [logForm, setLogForm] = useState({
    station_code: defaultStationCode,
    tank_id: '',
    pump_nozzle_id: '',
    equipment_name: '',
    log_date: getTodayVN(),
    issue_description: '',
    action_taken: '',
    cost_amount: 0,
    seal_opened: false,
    new_seal_no: '',
    technician_name: '',
  });

  const formatVND = (num) => {
    if (!num || Number(num) === 0) return '0';
    return new Intl.NumberFormat('vi-VN').format(num);
  };

  // Lọc danh sách hồ sơ pháp lý
  const filteredDocs = useMemo(() => {
    return complianceDocs
      .filter((doc) => {
        // Phân quyền: CHT chỉ thấy trạm của mình
        if (isReadOnly && userStationCode && doc.station_code !== userStationCode) {
          return false;
        }
        if (stationFilter !== 'ALL' && doc.station_code !== stationFilter) {
          return false;
        }
        if (docTypeFilter !== 'ALL' && doc.doc_type !== docTypeFilter) {
          return false;
        }
        if (filterExpiringOnly) {
          const days = calculateDocDaysLeft(doc.expiry_date);
          if (days > legalEarlyDays) return false;
        }
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          const label = COMPLIANCE_DOC_TYPES[doc.doc_type]?.label?.toLowerCase() || '';
          const matchNo = doc.doc_no?.toLowerCase().includes(q);
          const matchAgency = doc.issuing_agency?.toLowerCase().includes(q);
          const matchNote = doc.note?.toLowerCase().includes(q);
          return label.includes(q) || matchNo || matchAgency || matchNote;
        }
        return true;
      })
      .sort((a, b) => {
        const da = calculateDocDaysLeft(a.expiry_date);
        const db = calculateDocDaysLeft(b.expiry_date);
        return da - db; // Sắp xếp hồ sơ gần hết hạn lên đầu
      });
  }, [complianceDocs, isReadOnly, userStationCode, stationFilter, docTypeFilter, filterExpiringOnly, searchQuery]);

  // Thống kê hồ sơ pháp lý
  const docStats = useMemo(() => {
    const list = isReadOnly && userStationCode
      ? complianceDocs.filter((d) => d.station_code === userStationCode)
      : complianceDocs;

    let safeCount = 0;
    let warningCount = 0;
    let criticalCount = 0;

    list.forEach((d) => {
      const days = calculateDocDaysLeft(d.expiry_date);
      if (days <= legalUrgentDays) {
        criticalCount++;
      } else if (days <= legalEarlyDays) {
        warningCount++;
      } else {
        safeCount++;
      }
    });

    return {
      total: list.length,
      safe: safeCount,
      warning: warningCount,
      critical: criticalCount,
      expiringCount: warningCount + criticalCount,
    };
  }, [complianceDocs, isReadOnly, userStationCode]);

  // Lọc danh sách bảo trì
  const filteredLogs = useMemo(() => {
    return maintenanceLogs
      .filter((log) => {
        if (isReadOnly && userStationCode && log.station_code !== userStationCode) {
          return false;
        }
        if (stationFilter !== 'ALL' && log.station_code !== stationFilter) {
          return false;
        }
        if (filterSealOnly && !log.seal_opened) {
          return false;
        }
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          const matchEq = log.equipment_name?.toLowerCase().includes(q);
          const matchDesc = log.issue_description?.toLowerCase().includes(q);
          const matchTech = log.technician_name?.toLowerCase().includes(q);
          const matchSeal = log.new_seal_no?.toLowerCase().includes(q);
          return matchEq || matchDesc || matchTech || matchSeal;
        }
        return true;
      })
      .sort((a, b) => (a.log_date < b.log_date ? 1 : -1));
  }, [maintenanceLogs, isReadOnly, userStationCode, stationFilter, filterSealOnly, searchQuery]);

  // Thống kê bảo trì
  const logStats = useMemo(() => {
    const list = isReadOnly && userStationCode
      ? maintenanceLogs.filter((l) => l.station_code === userStationCode)
      : maintenanceLogs;

    const totalCost = list.reduce((s, l) => s + Number(l.cost_amount || 0), 0);
    const sealOpenedCount = list.filter((l) => l.seal_opened).length;
    const newSealsCount = list.filter((l) => l.new_seal_no).length;

    return {
      totalCount: list.length,
      totalCost,
      sealOpenedCount,
      newSealsCount,
    };
  }, [maintenanceLogs, isReadOnly, userStationCode]);

  // Mở modal thêm hồ sơ mới
  const handleOpenAddDoc = () => {
    setEditingDoc(null);
    setDocAttachmentFile(null);
    setDocForm({
      station_code: defaultStationCode,
      doc_type: 'KIEM_DINH_TRU_BOM',
      doc_no: '',
      issue_date: getTodayVN(),
      expiry_date: '',
      issuing_agency: '',
      file_url: '',
      note: '',
    });
    setShowAddDocModal(true);
  };

  // Mở modal chỉnh sửa hồ sơ
  const handleOpenEditDoc = (doc) => {
    setEditingDoc(doc);
    setDocAttachmentFile(null);
    setDocForm({
      station_code: doc.station_code || defaultStationCode,
      doc_type: doc.doc_type,
      doc_no: doc.doc_no,
      issue_date: doc.issue_date || doc.issued_date || '',
      expiry_date: doc.expiry_date || '',
      issuing_agency: doc.issuing_agency || doc.issued_by || '',
      file_url: doc.attachment_path || doc.file_url || '',
      note: doc.note || '',
    });
    setShowAddDocModal(true);
  };

  // Lưu hồ sơ pháp lý
  const handleSaveDocSubmit = async (e) => {
    e.preventDefault();
    const stObj = stations.find((s) => s.station_code === docForm.station_code);
    const payload = {
      ...docForm,
      station_id: stObj ? stObj.id : null,
      title: COMPLIANCE_DOC_TYPES[docForm.doc_type]?.label || docForm.doc_no || 'Hồ sơ pháp lý',
    };

    try {
      if (editingDoc) {
        const res = await updateComplianceDoc(editingDoc.id, payload, docAttachmentFile);
        if (res?.error) {
          setStatusBanner(`Lỗi cập nhật hồ sơ: ${res.error}`);
          return;
        }
        setStatusBanner(`Đã cập nhật hồ sơ pháp lý ${docForm.doc_no} thành công.`);
      } else {
        const res = await addComplianceDoc(payload, docAttachmentFile);
        if (res?.error) {
          setStatusBanner(`Lỗi thêm mới hồ sơ: ${res.error}`);
          return;
        }
        setStatusBanner(`Đã thêm mới hồ sơ pháp lý ${docForm.doc_no} thành công.`);
      }
      setDocAttachmentFile(null);
      setShowAddDocModal(false);
      setTimeout(() => setStatusBanner(''), 6000);
    } catch (err) {
      setStatusBanner(`Lỗi lưu hồ sơ pháp lý: ${err?.message || 'Không xác định'}`);
    }
  };

  // Lưu nhật ký bảo trì
  const handleSaveLogSubmit = async (e) => {
    e.preventDefault();
    const stObj = stations.find((s) => s.station_code === logForm.station_code) || stations[0];
    if (!stObj?.id) {
      setStatusBanner('Vui lòng chọn Cửa hàng xăng dầu hợp lệ trước khi lưu nhật ký bảo trì.');
      return;
    }
    const payload = {
      ...logForm,
      station_id: stObj.id,
      station_code: stObj.station_code,
      tank_id: logForm.tank_id || null,
      pump_nozzle_id: logForm.pump_nozzle_id || null,
      cost_amount: Number(logForm.cost_amount || 0),
    };

    try {
      const res = await addMaintenanceLog(payload, logPhotoFile);
      if (res?.error) {
        setStatusBanner(`Lỗi ghi nhận bảo trì: ${res.error}`);
        return;
      }
      setLogPhotoFile(null);
      setShowAddLogModal(false);
      setStatusBanner(
        `Đã ghi nhận lịch sử bảo trì cho ${logForm.equipment_name} (${stObj.station_code}).${
          logForm.seal_opened ? ' Đã ghi nhận cảnh báo mở kẹp chì niêm phong lên nhật ký kiểm định.' : ''
        }`
      );
      setTimeout(() => setStatusBanner(''), 7000);
    } catch (err) {
      setStatusBanner(`Lỗi ghi nhận bảo trì: ${err?.message || 'Không xác định'}`);
    }
  };

  // Nạp mẫu hồ sơ nhanh
  const applyQuickDocTemplate = (type) => {
    const today = getTodayVN();
    if (type === 'KIEM_DINH_TRU_BOM') {
      const exp = new Date();
      exp.setFullYear(exp.getFullYear() + 1);
      setDocForm((prev) => ({
        ...prev,
        doc_type: 'KIEM_DINH_TRU_BOM',
        doc_no: `KD-TB-2026/QUATEST3-${Date.now().toString().slice(-4)}`,
        issuing_agency: 'Trung tâm Kỹ thuật Tiêu chuẩn Đo lường Chất lượng 3 (QUATEST 3)',
        expiry_date: toVNDateString(exp),
        note: 'Kiểm định đối chứng sai số lưu lượng cột đo xăng dầu theo ĐLVN 10:2017.',
      }));
    } else if (type === 'CHONG_SET') {
      const exp = new Date();
      exp.setFullYear(exp.getFullYear() + 1);
      setDocForm((prev) => ({
        ...prev,
        doc_type: 'CHONG_SET',
        doc_no: `BB-CS-2026/KDAT-${Date.now().toString().slice(-4)}`,
        issuing_agency: 'Công ty Cổ phần Kiểm định Kỹ thuật An toàn',
        expiry_date: toVNDateString(exp),
        note: 'Đo điện trở nối đất chống sét bồn bể và nhà điều hành R < 10 Ohm đạt TCVN 9385:2012.',
      }));
    } else if (type === 'BH_CHAY_NO') {
      const exp = new Date();
      exp.setFullYear(exp.getFullYear() + 1);
      setDocForm((prev) => ({
        ...prev,
        doc_type: 'BH_CHAY_NO',
        doc_no: `HD-BHCN-2026-PJICO-${Date.now().toString().slice(-4)}`,
        issuing_agency: 'Tổng Công ty Cổ phần Bảo hiểm Petrolimex (PJICO)',
        expiry_date: toVNDateString(exp),
        note: 'Bảo hiểm cháy nổ bắt buộc mức trách nhiệm 25 tỷ đồng cho toàn bộ CHXD.',
      }));
    } else if (type === 'PCCC') {
      const exp = new Date();
      exp.setFullYear(exp.getFullYear() + 5);
      setDocForm((prev) => ({
        ...prev,
        doc_type: 'PCCC',
        doc_no: `TD-PCCC-PC07-${Date.now().toString().slice(-4)}`,
        issuing_agency: 'Phòng Cảnh sát PCCC & CNCH (PC07) - Công an TP.HCM',
        expiry_date: toVNDateString(exp),
        note: 'Nghiệm thu hệ thống phòng cháy chữa cháy cơ sở kinh doanh xăng dầu.',
      }));
    }
  };

  return (
    <div className="space-y-4">
      {/* Banner thông báo trạng thái */}
      {statusBanner && (
        <div className="p-4 rounded-[var(--radius-md)] bg-green-50 border border-green-200 text-xs font-bold text-green-800 flex items-center justify-between animate-in fade-in">
          <div className="flex items-center gap-2">
            <i className="ph ph-check-circle text-lg text-green-600"></i>
            <span>{statusBanner}</span>
          </div>
          <button onClick={() => setStatusBanner('')} className="text-green-600 hover:text-green-800">
            <i className="ph ph-x"></i>
          </button>
        </div>
      )}

      {/* Header Phân hệ */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <h1 className="text-xl sm:text-2xl font-bold text-gray-900">
          Pháp Lý & Kiểm Định
        </h1>

        {/* Nút tác vụ nhanh */}
        <div className="flex flex-wrap items-center gap-2">
          {activeSubTab === 'DOCS' && (
            <>
              {!isReadOnly && (
                <button
                  onClick={handleOpenAddDoc}
                  className="px-3.5 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all"
                >
                  <i className="ph ph-plus"></i> + Thêm hồ sơ
                </button>
              )}
            </>
          )}

          {activeSubTab === 'MAINTENANCE' && !isReadOnly && (
            <button
              onClick={() => {
                setLogForm({
                  station_code: 'HSP-CH01',
                  equipment_name: 'Trụ bơm Tatsuno 2 vòi Xăng RON 95 (Trụ số 01)',
                  log_date: getTodayVN(),
                  issue_description: '',
                  action_taken: '',
                  cost_amount: 1500000,
                  seal_opened: false,
                  new_seal_no: '',
                  technician_name: 'Kỹ sư Nguyễn Văn Thắng (Tatsuno VN)',
                });
                setShowAddLogModal(true);
              }}
              className="px-3.5 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all"
            >
              <i className="ph ph-wrench"></i> + Ghi nhận bảo trì
            </button>
          )}
        </div>
      </div>

      {/* 2 Tab Con Chính */}
      <div className="flex border-b border-gray-200">
        <button
          onClick={() => setActiveSubTab('DOCS')}
          className={`px-5 py-3 text-xs font-bold border-b-2 flex items-center gap-2 transition-all ${
            activeSubTab === 'DOCS'
              ? 'border-brand-600 text-[var(--teal)]'
              : 'border-transparent text-gray-500 hover:text-gray-700'
          }`}
        >
          <i className="ph ph-certificate text-base"></i>
          Hồ sơ pháp lý ({filteredDocs.length})
          {docStats.critical > 0 && (
            <span className="px-1.5 py-0.2 rounded-[var(--radius-sm)] text-[11px] bg-red-600 text-white font-bold">
              {docStats.critical}
            </span>
          )}
        </button>

        <button
          onClick={() => setActiveSubTab('MAINTENANCE')}
          className={`px-5 py-3 text-xs font-bold border-b-2 flex items-center gap-2 transition-all ${
            activeSubTab === 'MAINTENANCE'
              ? 'border-brand-600 text-[var(--teal)]'
              : 'border-transparent text-gray-500 hover:text-gray-700'
          }`}
        >
          <i className="ph ph-wrench text-base"></i>
          Bảo trì & Kẹp chì ({filteredLogs.length})
          {logStats.sealOpenedCount > 0 && (
            <span className="px-1.5 py-0.2 rounded-[var(--radius-sm)] text-[11px] bg-purple-600 text-white font-bold">
              {logStats.sealOpenedCount} kẹp chì
            </span>
          )}
        </button>
      </div>

      {/* =========================================================================
          TAB 1: HỒ SƠ PHÁP LÝ & KIỂM ĐỊNH ĐỊNH KỲ
          ========================================================================= */}
      {activeSubTab === 'DOCS' && (
        <div className="space-y-5">
          {/* 4 Thẻ KPI Tóm Tắt Tình Trạng Hết Hạn */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white p-4 rounded-[var(--radius-md)] border border-gray-100">
              <span className="text-xs font-semibold text-gray-500 ">Tổng Hồ Sơ Pháp Lý</span>
              <p className="text-2xl font-bold text-gray-900 mt-1">{docStats.total}</p>
              <p className="text-[11px] text-gray-400 mt-0.5">Giấy phép & kiểm định toàn trạm</p>
            </div>

            <div className="bg-white p-4 rounded-[var(--radius-md)] border border-green-200 bg-green-50/40">
              <span className="text-xs font-bold text-green-700 ">An Toàn (&gt; 30 Ngày)</span>
              <p className="text-2xl font-bold text-green-700 mt-1">{docStats.safe}</p>
              <p className="text-[11px] text-green-600 mt-0.5">Thời hạn hiệu lực trên 1 tháng</p>
            </div>

            <div className="bg-white p-4 rounded-[var(--radius-md)] border border-amber-200 bg-amber-50/40">
              <span className="text-xs font-bold text-amber-700 ">Cảnh Báo (8 – 30 Ngày)</span>
              <p className="text-2xl font-bold text-amber-700 mt-1">{docStats.warning}</p>
              <p className="text-[11px] text-amber-600 mt-0.5">Cần chuẩn bị hồ sơ gia hạn</p>
            </div>

            <div
              className={`p-4 rounded-[var(--radius-md)] border ${
                docStats.critical > 0
                  ? 'bg-red-50 border-red-300 text-red-950'
                  : 'bg-white border-gray-100'
              }`}
            >
              <span className="text-xs font-bold text-red-700 ">
                🚨 Báo Động (&le; 7 Ngày / Quá Hạn)
              </span>
              <p className="text-2xl font-bold text-red-700 mt-1">{docStats.critical}</p>
              <p className="text-[11px] text-red-600 mt-0.5 font-semibold">
                {docStats.critical > 0 ? 'Nguy cơ bị phạt hành chính!' : 'Không có hồ sơ quá hạn'}
              </p>
            </div>
          </div>

          {/* Thanh Bộ Lọc & Tìm Kiếm */}
          <div className="bg-white p-4 rounded-[var(--radius-md)] border border-gray-100 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              {/* Lọc trạm */}
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-gray-600">Trạm:</span>
                <select
                  value={stationFilter}
                  disabled={isReadOnly}
                  onChange={(e) => setStationFilter(e.target.value)}
                  className="px-2.5 py-1.5 border border-gray-200 rounded-lg font-semibold bg-white text-gray-800 disabled:bg-gray-100"
                >
                  <option value="ALL">Tất cả các trạm</option>
                  {stations.map((s) => (
                    <option key={s.id} value={s.station_code}>
                      {s.station_code} - {s.station_name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Lọc loại hồ sơ */}
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-gray-600">Loại hồ sơ:</span>
                <select
                  value={docTypeFilter}
                  onChange={(e) => setDocTypeFilter(e.target.value)}
                  className="px-2.5 py-1.5 border border-gray-200 rounded-lg font-semibold bg-white text-gray-800"
                >
                  <option value="ALL">Tất cả chủng loại</option>
                  {Object.entries(COMPLIANCE_DOC_TYPES).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Checkbox chỉ xem hồ sơ sắp hết hạn */}
              <label className="flex items-center gap-1.5 font-semibold text-red-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={filterExpiringOnly}
                  onChange={(e) => setFilterExpiringOnly(e.target.checked)}
                  className="rounded text-red-600 focus:ring-red-500"
                />
                Chỉ xem hồ sơ sắp hết hạn (&le; 30 ngày)
              </label>
            </div>

            {isReadOnly && (
              <span className="text-[11px] font-semibold text-amber-700 bg-amber-50 px-2.5 py-1 rounded border border-amber-200">
                🔒 Chế độ xem: Cửa Hàng Trưởng ({userStationCode})
              </span>
            )}
          </div>

          {/* Bảng Danh Sách Hồ Sơ Pháp Lý */}
          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                    <th className="p-3 w-12 text-center">STT</th>
                    <th className="p-3">Trạm CHXD</th>
                    <th className="p-3">Loại Hồ Sơ / Văn Bản</th>
                    <th className="p-3">Số Hiệu Văn Bản</th>
                    <th className="p-3">Cơ Quan Cấp Phép</th>
                    <th className="p-3 text-center">Ngày Cấp</th>
                    <th className="p-3 text-center">Ngày Hết Hạn</th>
                    <th className="p-3 text-center">Thời Hạn Còn Lại</th>
                    <th className="p-3 text-center">Tệp Đính Kèm</th>
                    <th className="p-3 text-center">Thao Tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredDocs.length > 0 ? (
                    filteredDocs.map((doc, idx) => {
                      const daysLeft = calculateDocDaysLeft(doc.expiry_date);
                      const docTypeInfo = COMPLIANCE_DOC_TYPES[doc.doc_type] || {};

                      // Phân loại màu chuẩn
                      let badgeClass = 'bg-green-50 text-green-700 border-green-200';
                      let statusText = `Còn ${daysLeft} ngày`;

                      if (daysLeft < 0) {
                        badgeClass = 'bg-red-100 text-red-900 border-red-300 font-bold';
                        statusText = `⛔ ĐÃ QUÁ HẠN ${Math.abs(daysLeft)} NGÀY`;
                      } else if (daysLeft === 0) {
                        badgeClass = 'bg-red-600 text-white border-red-700 font-bold';
                        statusText = '🚨 HẾT HẠN HÔM NAY!';
                      } else if (daysLeft <= 7) {
                        badgeClass = 'bg-red-50 text-red-700 border-red-300 font-bold';
                        statusText = `🚨 Chỉ còn ${daysLeft} ngày (Khẩn cấp!)`;
                      } else if (daysLeft <= 30) {
                        badgeClass = 'bg-amber-50 text-amber-700 border-amber-300 font-bold';
                        statusText = `⚠️ Còn ${daysLeft} ngày (Sắp hết hạn)`;
                      }

                      return (
                        <tr
                          key={doc.id}
                          className={`hover:bg-gray-50/80 transition-colors ${
                            daysLeft <= 7 ? 'bg-red-50/40' : ''
                          }`}
                        >
                          <td className="p-3 text-center text-gray-500 font-mono">{idx + 1}</td>
                          <td className="p-3">
                            <span className="font-bold text-[var(--teal)] bg-[var(--teal-soft)] border border-[var(--teal)]/30 px-2 py-0.5 rounded text-[11px]">
                              {doc.station_code}
                            </span>
                          </td>
                          <td className="p-3">
                            <div className="flex items-center gap-1.5 font-bold text-gray-900">
                              <i className={`ph ${docTypeInfo.icon || 'ph-file-text'} text-[var(--teal)] text-sm`}></i>
                              <span>{docTypeInfo.label || doc.doc_type}</span>
                            </div>
                            {doc.note && (
                              <p className="text-[11px] text-gray-500 italic mt-0.5 max-w-sm">
                                {doc.note}
                              </p>
                            )}
                          </td>
                          <td className="p-3 font-mono font-bold text-gray-800">
                            {doc.doc_no}
                          </td>
                          <td className="p-3 text-gray-700 max-w-xs">
                            {doc.issuing_agency}
                          </td>
                          <td className="p-3 text-center font-mono text-gray-600">
                            {doc.issue_date}
                          </td>
                          <td className="p-3 text-center font-mono font-bold text-gray-900">
                            {doc.expiry_date}
                          </td>
                          <td className="p-3 text-center">
                            <span
                              className={`px-2.5 py-1 rounded-[var(--radius-sm)] text-[11px] border inline-flex items-center gap-1 ${badgeClass}`}
                            >
                              {statusText}
                            </span>
                          </td>
                          <td className="p-3 text-center">
                            {doc.file_url ? (
                              <button
                                onClick={() =>
                                  setPreviewFile({
                                    title: `${docTypeInfo.label} (${doc.doc_no})`,
                                    url: doc.file_url,
                                  })
                                }
                                className="px-2 py-1 bg-[var(--teal-soft)] hover:bg-[var(--teal-soft)] text-[var(--teal)] rounded text-[11px] font-semibold border border-[var(--teal)]/30 inline-flex items-center gap-1"
                              >
                                <i className="ph ph-image"></i> Xem tệp
                              </button>
                            ) : (
                              <span className="text-gray-400 italic text-[11px]">-</span>
                            )}
                          </td>
                          <td className="p-3 text-center">
                            <div className="flex items-center justify-center gap-1">
                              {!isReadOnly && (
                                <>
                                  <button
                                    onClick={() => handleOpenEditDoc(doc)}
                                    className="p-1.5 bg-gray-50 hover:bg-gray-100 text-gray-700 rounded border border-gray-200"
                                    title="Chỉnh sửa thông tin"
                                  >
                                    <i className="ph ph-pencil-simple text-xs"></i>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setConfirmDialog({
                                        title: 'Xác nhận xóa hồ sơ',
                                        message: `Xác nhận xóa hồ sơ "${doc.doc_no}" khỏi danh sách theo dõi?`,
                                        onConfirm: () => deleteComplianceDoc(doc.id),
                                      })
                                    }
                                    className="p-1.5 bg-red-50 hover:bg-red-100 text-red-700 rounded border border-red-200"
                                    title="Xóa hồ sơ"
                                  >
                                    <i className="ph ph-trash text-xs"></i>
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={10} className="p-6 text-center italic text-gray-400">
                        Không tìm thấy hồ sơ pháp lý nào phù hợp với bộ lọc.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          TAB 2: NHẬT KÝ BẢO TRÌ & KẸP CHÌ TRỤ BƠM
          ========================================================================= */}
      {activeSubTab === 'MAINTENANCE' && (
        <div className="space-y-5">
          {/* 4 Thẻ KPI Tóm Tắt Bảo Trì & Kẹp Chì */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white p-4 rounded-[var(--radius-md)] border border-gray-100">
              <span className="text-xs font-semibold text-gray-500 ">Tổng Lần Sửa Chữa / Bảo Trì</span>
              <p className="text-2xl font-bold text-gray-900 mt-1">{logStats.totalCount}</p>
              <p className="text-[11px] text-gray-400 mt-0.5">Trụ bơm, máy phát & bồn bể</p>
            </div>

            <div className="bg-white p-4 rounded-[var(--radius-md)] border border-gray-100">
              <span className="text-xs font-semibold text-gray-500 ">Tổng Chi Phí Bảo Dưỡng</span>
              <p className="text-2xl font-bold text-[var(--teal)] mt-1">
                {formatVND(logStats.totalCost)} ₫
              </p>
              <p className="text-[11px] text-gray-400 mt-0.5">Hạch toán TK 641 / TK 642</p>
            </div>

            <div className="bg-white p-4 rounded-[var(--radius-md)] border border-purple-200 bg-purple-50/40">
              <span className="text-xs font-bold text-purple-800 ">
                Số Lần Mở Kẹp Chì Niêm Phong
              </span>
              <p className="text-2xl font-bold text-purple-800 mt-1">{logStats.sealOpenedCount}</p>
              <p className="text-[11px] text-purple-600 mt-0.5">Hiệu chỉnh buồng đong đo lường</p>
            </div>

            <div className="bg-white p-4 rounded-[var(--radius-md)] border border-[var(--teal)]/30 bg-[var(--teal-soft)]">
              <span className="text-xs font-bold text-[var(--teal)] ">
                Số Seri Kẹp Chì Mới Đã Bấm
              </span>
              <p className="text-2xl font-bold text-[var(--teal)] mt-1">{logStats.newSealsCount}</p>
              <p className="text-[11px] text-[var(--teal)] mt-0.5">Lưu hồ sơ phục vụ thanh tra</p>
            </div>
          </div>

          {/* Bộ lọc Tab 2 */}
          <div className="bg-white p-4 rounded-[var(--radius-md)] border border-gray-100 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-gray-600">Trạm:</span>
                <select
                  value={stationFilter}
                  disabled={isReadOnly}
                  onChange={(e) => setStationFilter(e.target.value)}
                  className="px-2.5 py-1.5 border border-gray-200 rounded-lg font-semibold bg-white text-gray-800 disabled:bg-gray-100"
                >
                  <option value="ALL">Tất cả các trạm</option>
                  {stations.map((s) => (
                    <option key={s.id} value={s.station_code}>
                      {s.station_code} - {s.station_name}
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-center gap-1.5 font-semibold text-purple-800 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={filterSealOnly}
                  onChange={(e) => setFilterSealOnly(e.target.checked)}
                  className="rounded text-purple-600 focus:ring-purple-500"
                />
                Chỉ xem lần có Mở kẹp chì niêm phong (Đo lường)
              </label>
            </div>

            <p className="text-gray-500 italic">
              * Quy định: Mọi hành vi mở kẹp chì hiệu chỉnh bộ đếm phải lưu số seri kẹp chì mới của Chi cục Đo lường.
            </p>
          </div>

          {/* Bảng Danh Sách Nhật Ký Bảo Trì */}
          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-xs  tracking-wider font-semibold sticky top-0 border-b border-slate-200">
                    <th className="p-3 w-12 text-center">STT</th>
                    <th className="p-3">Ngày</th>
                    <th className="p-3">Trạm</th>
                    <th className="p-3">Thiết Bị / Vòi Bơm</th>
                    <th className="p-3">Hiện Tượng & Nguyên Nhân</th>
                    <th className="p-3">Biện Pháp Xử Lý Khắc Phục</th>
                    <th className="p-3 text-center">Kẹp Chì Niêm Phong</th>
                    <th className="p-3">Kỹ Thuật Viên / Đơn Vị</th>
                    <th className="p-3 text-right">Chi Phí (₫)</th>
                    {!isReadOnly && <th className="p-3 text-center">Xóa</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {filteredLogs.length > 0 ? (
                    filteredLogs.map((log, idx) => (
                      <tr key={log.id} className="hover:bg-gray-50/80 transition-colors">
                        <td className="p-3 text-center text-gray-500 font-mono">{idx + 1}</td>
                        <td className="p-3 font-mono font-bold text-gray-900 whitespace-nowrap">
                          {log.log_date}
                        </td>
                        <td className="p-3">
                          <span className="font-bold text-[var(--teal)] bg-[var(--teal-soft)] border border-[var(--teal)]/30 px-2 py-0.5 rounded text-[11px]">
                            {log.station_code}
                          </span>
                        </td>
                        <td className="p-3 font-bold text-gray-900 max-w-xs">
                          <div>{log.equipment_name}</div>
                          {log.photo_path && (
                            <div className="mt-1">
                              <PrivateAttachmentPreview storagePath={log.photo_path} label="Ảnh bảo trì" compact />
                            </div>
                          )}
                        </td>
                        <td className="p-3 text-gray-700 max-w-sm">
                          {log.issue_description}
                        </td>
                        <td className="p-3 text-gray-700 max-w-sm">
                          {log.action_taken}
                        </td>
                        <td className="p-3 text-center">
                          {log.seal_opened ? (
                            <div className="space-y-1">
                              <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-purple-100 text-purple-900 border border-purple-300 inline-flex items-center gap-1">
                                <i className="ph ph-lock-key"></i> ĐÃ MỞ KẸP CHÌ
                              </span>
                              {log.new_seal_no && (
                                <p className="font-mono font-bold text-[var(--teal)] text-[11px]">
                                  Seri mới: {log.new_seal_no}
                                </p>
                              )}
                            </div>
                          ) : (
                            <span className="text-gray-400 italic text-[11px]">Không mở kẹp chì</span>
                          )}
                        </td>
                        <td className="p-3 text-gray-800 font-medium">
                          {log.technician_name}
                        </td>
                        <td className="p-3 text-right font-mono font-bold text-gray-900">
                          {formatVND(log.cost_amount)} ₫
                        </td>
                        {!isReadOnly && (
                          <td className="p-3 text-center">
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmDialog({
                                  title: 'Xác nhận xóa nhật ký bảo trì',
                                  message: `Xác nhận xóa nhật ký bảo trì "${log.equipment_name}"?`,
                                  onConfirm: () => deleteMaintenanceLog(log.id),
                                })
                              }
                              className="p-1.5 text-gray-400 hover:text-red-600 rounded hover:bg-red-50"
                              title="Xóa nhật ký"
                            >
                              <i className="ph ph-trash"></i>
                            </button>
                          </td>
                        )}
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={10} className="p-6 text-center italic text-gray-400">
                        Chưa có nhật ký bảo trì nào phù hợp.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL 1: THÊM / CHỈNH SỬA HỒ SƠ PHÁP LÝ & KIỂM ĐỊNH
          ========================================================================= */}
      {showAddDocModal && (
        <div className="fixed inset-0 bg-gray-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[var(--radius-md)] max-w-2xl w-full border border-gray-200 overflow-hidden animate-in fade-in">
            <div className="px-6 py-4 bg-brand-900 text-white flex items-center justify-between">
              <h3 className="text-base font-bold flex items-center gap-2">
                <i className="ph ph-certificate"></i>
                {editingDoc ? 'Chỉnh Sửa Hồ Sơ Pháp Lý / Kiểm Định' : 'Thêm Mới Hồ Sơ Pháp Lý & Kiểm Định'}
              </h3>
              <button onClick={() => setShowAddDocModal(false)} className="text-gray-300 hover:text-white">
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            <form onSubmit={handleSaveDocSubmit} className="p-6 space-y-4 text-xs">
              {/* Nút nạp nhanh mẫu */}
              {!editingDoc && (
                <div className="p-3 bg-[var(--teal-soft)] border border-[var(--teal)]/30 rounded-lg space-y-1.5">
                  <span className="font-bold text-[var(--teal)] block">Nạp nhanh mẫu hồ sơ theo luật định:</span>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => applyQuickDocTemplate('KIEM_DINH_TRU_BOM')}
                      className="px-2 py-1 bg-white hover:bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30 rounded font-semibold text-[11px]"
                    >
                      + Mẫu Kiểm Định Trụ Bơm (1 năm)
                    </button>
                    <button
                      type="button"
                      onClick={() => applyQuickDocTemplate('CHONG_SET')}
                      className="px-2 py-1 bg-white hover:bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30 rounded font-semibold text-[11px]"
                    >
                      + Mẫu Đo Chống Sét Bồn (1 năm)
                    </button>
                    <button
                      type="button"
                      onClick={() => applyQuickDocTemplate('BH_CHAY_NO')}
                      className="px-2 py-1 bg-white hover:bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30 rounded font-semibold text-[11px]"
                    >
                      + Mẫu BH Cháy Nổ (1 năm)
                    </button>
                    <button
                      type="button"
                      onClick={() => applyQuickDocTemplate('PCCC')}
                      className="px-2 py-1 bg-white hover:bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30 rounded font-semibold text-[11px]"
                    >
                      + Mẫu Nghiệm Thu PCCC
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Cửa hàng xăng dầu *</label>
                  <select
                    value={docForm.station_code}
                    disabled={isReadOnly}
                    onChange={(e) => setDocForm({ ...docForm, station_code: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg font-bold text-gray-900 bg-white disabled:bg-gray-100"
                  >
                    {stations.map((s) => (
                      <option key={s.id} value={s.station_code}>
                        {s.station_code} - {s.station_name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Chủng loại văn bản / Giấy phép *</label>
                  <select
                    value={docForm.doc_type}
                    onChange={(e) => setDocForm({ ...docForm, doc_type: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg font-bold text-gray-900 bg-white"
                  >
                    {Object.entries(COMPLIANCE_DOC_TYPES).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Số hiệu văn bản / Giấy chứng nhận *</label>
                  <input
                    type="text"
                    required
                    placeholder="VD: 88/GP-SCT, KD-TB-01/2026..."
                    value={docForm.doc_no}
                    onChange={(e) => setDocForm({ ...docForm, doc_no: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg font-mono font-bold text-gray-900"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Cơ quan ban hành / Cấp giấy *</label>
                  <input
                    type="text"
                    required
                    placeholder="VD: Sở Công Thương, QUATEST 3, PC07..."
                    value={docForm.issuing_agency}
                    onChange={(e) => setDocForm({ ...docForm, issuing_agency: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg font-medium text-gray-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Ngày cấp / Ngày ban hành *</label>
                  <input
                    type="date"
                    required
                    value={docForm.issue_date}
                    onChange={(e) => setDocForm({ ...docForm, issue_date: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg font-semibold text-gray-900"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-gray-700 mb-1">
                    Ngày hết hạn hiệu lực * (Căn cứ tính cảnh báo)
                  </label>
                  <input
                    type="date"
                    required
                    value={docForm.expiry_date}
                    onChange={(e) => setDocForm({ ...docForm, expiry_date: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg font-bold text-red-700"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-gray-700 mb-1">
                  Tệp đính kèm PDF / Ảnh scan (Private Storage erp-attachments, tối đa 5MB)
                </label>
                <input
                  type="file"
                  accept="image/*,application/pdf"
                  onChange={(e) => setDocAttachmentFile(e.target.files?.[0] || null)}
                  className="w-full px-3 py-1.5 border border-gray-300 rounded-lg text-gray-700 text-xs bg-white"
                />
                {docAttachmentFile && (
                  <p className="text-[11px] text-emerald-700 mt-1">Đã chọn: {docAttachmentFile.name}</p>
                )}
                {!docAttachmentFile && docForm.file_url && (
                  <div className="mt-1.5">
                    <PrivateAttachmentPreview storagePath={docForm.file_url} label="Xem tệp hiện tại" compact />
                  </div>
                )}
              </div>

              <div>
                <label className="block font-semibold text-gray-700 mb-1">Ghi chú & Chi tiết phạm vi áp dụng</label>
                <textarea
                  rows={2}
                  placeholder="Ghi rõ số lượng cột bơm, bồn bể, phạm vi kiểm định hoặc kế hoạch gia hạn..."
                  value={docForm.note}
                  onChange={(e) => setDocForm({ ...docForm, note: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-gray-800"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setShowAddDocModal(false)}
                  className="px-4 py-2 border border-gray-200 rounded-lg text-gray-700 hover:bg-gray-50 font-medium"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-lg font-bold transition-all"
                >
                  {editingDoc ? 'Cập Nhật Hồ Sơ' : 'Lưu Hồ Sơ Mới'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL 2: THÊM NHẬT KÝ BẢO TRÌ & KẸP CHÌ TRỤ BƠM
          ========================================================================= */}
      {showAddLogModal && (
        <div className="fixed inset-0 bg-gray-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[var(--radius-md)] max-w-2xl w-full border border-gray-200 overflow-hidden animate-in fade-in">
            <div className="px-6 py-4 bg-brand-900 text-white flex items-center justify-between">
              <h3 className="text-base font-bold flex items-center gap-2">
                <i className="ph ph-wrench"></i> Ghi Nhận Lịch Sử Bảo Trì & Kẹp Chì Trụ Bơm
              </h3>
              <button onClick={() => setShowAddLogModal(false)} className="text-gray-300 hover:text-white">
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            <form onSubmit={handleSaveLogSubmit} className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Cửa hàng xăng dầu *</label>
                  <select
                    value={logForm.station_code}
                    disabled={isReadOnly}
                    onChange={(e) => setLogForm({ ...logForm, station_code: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg font-bold text-gray-900 bg-white disabled:bg-gray-100"
                  >
                    {stations.map((s) => (
                      <option key={s.id} value={s.station_code}>
                        {s.station_code} - {s.station_name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Ngày bảo dưỡng / sửa chữa *</label>
                  <input
                    type="date"
                    required
                    value={logForm.log_date}
                    onChange={(e) => setLogForm({ ...logForm, log_date: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg font-bold text-gray-900"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-gray-700 mb-1">Thiết bị / Vị trí vòi bơm bảo trì *</label>
                <input
                  type="text"
                  required
                  placeholder="VD: Trụ bơm Tatsuno 2 vòi Xăng RON 95 (Vòi 01 & 02)..."
                  value={logForm.equipment_name}
                  onChange={(e) => setLogForm({ ...logForm, equipment_name: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg font-bold text-gray-900"
                />
              </div>

              <div>
                <label className="block font-semibold text-gray-700 mb-1">Hiện tượng sự cố & Nguyên nhân *</label>
                <textarea
                  rows={2}
                  required
                  placeholder="Mô tả chi tiết sai số lưu lượng, hỏng bo mạch, rò rỉ khớp nối, mất điện..."
                  value={logForm.issue_description}
                  onChange={(e) => setLogForm({ ...logForm, issue_description: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-gray-800"
                />
              </div>

              <div>
                <label className="block font-semibold text-gray-700 mb-1">Biện pháp khắc phục đã xử lý *</label>
                <textarea
                  rows={2}
                  required
                  placeholder="Thay linh kiện, thay dây dẫn, hiệu chỉnh cơ khí buồng đong, phối hợp Đo lường..."
                  value={logForm.action_taken}
                  onChange={(e) => setLogForm({ ...logForm, action_taken: e.target.value })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg text-gray-800"
                />
              </div>

              {/* Hộp đánh dấu kẹp chì niêm phong trụ bơm */}
              <div className="p-3.5 bg-purple-50/70 border-2 border-purple-200 rounded-lg space-y-2">
                <label className="flex items-center gap-2 font-bold text-purple-950 cursor-pointer select-none text-xs">
                  <input
                    type="checkbox"
                    checked={logForm.seal_opened}
                    onChange={(e) => setLogForm({ ...logForm, seal_opened: e.target.checked })}
                    className="w-4 h-4 rounded text-purple-600 focus:ring-purple-500"
                  />
                  <span>Có mở kẹp chì niêm phong trụ bơm không (Chi cục Đo lường / QUATEST 3)?</span>
                </label>

                {logForm.seal_opened && (
                  <div className="pt-1 animate-in fade-in space-y-1.5">
                    <label className="block font-bold text-purple-900">
                      Số Seri Kẹp Chì Niêm Phong Mới Do Đo Lường Bấm *:
                    </label>
                    <input
                      type="text"
                      required={logForm.seal_opened}
                      placeholder="VD: KC-DL3-2026-88912..."
                      value={logForm.new_seal_no}
                      onChange={(e) => setLogForm({ ...logForm, new_seal_no: e.target.value })}
                      className="w-full px-3 py-2 border border-purple-300 bg-white rounded-lg font-mono font-bold text-purple-900 text-sm"
                    />
                    <p className="text-[11px] text-purple-700 italic">
                      * Cảnh báo: Hệ thống sẽ tự động lưu lại số seri kẹp chì này để đối chiếu khi Đoàn Thanh tra Sở KH&CN / QLTT kiểm tra đột xuất.
                    </p>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Kỹ thuật viên / Đơn vị thực hiện *</label>
                  <input
                    type="text"
                    required
                    placeholder="VD: Kỹ sư Nguyễn Văn Thắng (Tatsuno VN)..."
                    value={logForm.technician_name}
                    onChange={(e) => setLogForm({ ...logForm, technician_name: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg font-medium text-gray-900"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Tổng chi phí sửa chữa / thay thế (VNĐ)</label>
                  <input
                    type="number"
                    value={logForm.cost_amount}
                    onChange={(e) => setLogForm({ ...logForm, cost_amount: e.target.value })}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg font-mono font-bold text-[var(--teal)] text-right"
                  />
                </div>
              </div>

              {/* Liên kết Bồn / Vòi bơm cùng trạm (FK 3 cột) & Ảnh hiện trường */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Bồn chứa (tùy chọn)</label>
                  <select
                    value={logForm.tank_id || ''}
                    onChange={(e) => setLogForm({ ...logForm, tank_id: e.target.value })}
                    className="w-full px-2.5 py-2 border border-gray-300 rounded-lg bg-white text-xs"
                  >
                    <option value="">— Không gắn bồn —</option>
                    {(tankBaremTables || [])
                      .filter((t) => {
                        const st = stations.find((s) => s.station_code === logForm.station_code);
                        return !st || String(t.station_id) === String(st.id) || t.station_code === st.station_code;
                      })
                      .map((t) => (
                        <option key={t.id} value={String(t.id)}>{t.tank_code || t.tank_name}</option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Vòi bơm (tùy chọn)</label>
                  <select
                    value={logForm.pump_nozzle_id || ''}
                    onChange={(e) => setLogForm({ ...logForm, pump_nozzle_id: e.target.value })}
                    className="w-full px-2.5 py-2 border border-gray-300 rounded-lg bg-white text-xs"
                  >
                    <option value="">— Không gắn vòi —</option>
                    {(pumpNozzles || [])
                      .filter((nz) => {
                        const st = stations.find((s) => s.station_code === logForm.station_code);
                        return !st || String(nz.station_id) === String(st.id);
                      })
                      .map((nz) => (
                        <option key={nz.id} value={String(nz.id)}>{nz.nozzle_code} - {nz.nozzle_name}</option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Ảnh biên bản / kẹp chì</label>
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    onChange={(e) => setLogPhotoFile(e.target.files?.[0] || null)}
                    className="w-full px-2 py-1.5 border border-gray-300 rounded-lg bg-white text-[11px]"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setShowAddLogModal(false)}
                  className="px-4 py-2 border border-gray-200 rounded-lg text-gray-700 hover:bg-gray-50 font-medium"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-lg font-bold transition-all"
                >
                  Lưu Nhật Ký Bảo Trì
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL 3: XEM TRƯỚC TỆP ĐÍNH KÈM / GIẤY CHỨNG NHẬN
          ========================================================================= */}
      {previewFile && (
        <div className="fixed inset-0 bg-black/75 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[var(--radius-md)] max-w-2xl w-full border border-gray-200 overflow-hidden animate-in fade-in">
            <div className="px-5 py-3.5 bg-gray-900 text-white flex items-center justify-between">
              <h3 className="font-bold text-sm flex items-center gap-2">
                <i className="ph ph-certificate"></i> {previewFile.title}
              </h3>
              <button onClick={() => setPreviewFile(null)} className="text-gray-400 hover:text-white">
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>
            <div className="p-4 bg-gray-100 flex items-center justify-center max-h-[75vh] overflow-auto">
              <img
                src={previewFile.url}
                alt={previewFile.title}
                className="max-h-[70vh] max-w-full rounded object-contain"
              />
            </div>
          </div>
        </div>
      )}
      {confirmDialog && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] max-w-md w-full p-5 space-y-4">
            <h3 className="text-[15px] font-bold text-[var(--ink)]">{confirmDialog.title}</h3>
            <p className="text-xs text-[var(--ink-muted)]">{confirmDialog.message}</p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--line)]">
              <Button
                type="button"
                variant="outline"
                size="lg"
                onClick={() => setConfirmDialog(null)}
              >
                Hủy
              </Button>
              <Button
                type="button"
                variant="danger"
                size="lg"
                onClick={() => {
                  const fn = confirmDialog.onConfirm;
                  setConfirmDialog(null);
                  fn?.();
                }}
              >
                Xác nhận xóa
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
