import React, { useState, useMemo, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData, lookupTankBaremLiters } from '../contexts/DataContext';
import MobileTankDip from '../components/mobile/MobileTankDip';
import PrivateAttachmentPreview from '../components/PrivateAttachmentPreview';
import { getTodayVN } from '../utils/vnDate';
import { isSupabaseMode } from '../utils/dataMode';
import CurrencyInput from '../components/CurrencyInput';
import { resolveLossNormVersion } from '../utils/tt99ComplianceEngine';
import { getAllowedStations, filterByStationScope } from '../utils/appSafetyGuards';
import { sameStationId } from '../services/stationInfrastructureService';
import {
  Badge,
  Button,
  DataTableShell,
  EmptyState,
} from '../components/ui/IndustrialUI';

const FUEL_LABELS = {
  RON95_III: 'Xăng E10 RON 95-III',
  RON95_V: 'Xăng E10 RON 95-V',
  E5_RON92: 'Xăng E5 RON 92-II',
  DO_005S: 'Dầu DO 0,05S-II',
  DO_0001S: 'Dầu DO 0,001S-V (Mức 5)',
  'DO-0001S': 'Dầu DO 0,001S-V (Mức 5)',
};

export default function TankLoss() {
  const { userProfile } = useAuth();
  const {
    tankLogs,
    tankerReceipts,
    internalSupplyLogs,
    stations,
    tankBaremTables = [],
    tankDeliveries = [],
    systemConfig,
    getTankBookBalance,
    lossWarningStationsCount,
    lowTankAlerts,
    lowTankAlertCount,
    logAuditEvent,
    createTankLog,
    createTankerReceipt,
    loadMoreTankOps,
    lubeInventory = [],
    importAncillaryGoods,
    recordAncillarySale,
    compressFieldImage,
  } = useData();

  const allowedStations = useMemo(() => getAllowedStations(userProfile, stations), [userProfile, stations]);
  const defaultStationId = useMemo(() => allowedStations[0]?.id ?? '', [allowedStations]);

  const [subTab, setSubTab] = useState('DIP_MEASUREMENT'); // DIP_MEASUREMENT, TANKER_RECEIPTS, INTERNAL_CPNB, XML_DELIVERIES, ANCILLARY_GOODS
  const [stationFilter, setStationFilter] = useState(() => {
    const role = String(userProfile?.role_code || '').toUpperCase();
    if (role === 'STATION_MGR' || role === 'SALES') {
      const first = getAllowedStations(userProfile, stations)[0];
      return first ? first.id : 'NONE_ASSIGNED';
    }
    return 'ALL';
  });

  // Chế độ Nhập nhanh Mobile (NOTE 6)
  const [isMobileQuickMode, setIsMobileQuickMode] = useState(
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );
  const [mobileTankInputs, setMobileTankInputs] = useState({});
  const [mobileTankPhotos, setMobileTankPhotos] = useState({});
  const [mobileSavedBanner, setMobileSavedBanner] = useState('');
  const [loadingMoreTankOps, setLoadingMoreTankOps] = useState(false);

  // Giữ đối tượng File nén tạm trong RAM + URL preview tạm (tự revokeObjectURL, KHÔNG lưu Base64/blob: vào DB)
  const [pendingDipPhotoFile, setPendingDipPhotoFile] = useState(null);
  const [pendingReceiptPhotoFile, setPendingReceiptPhotoFile] = useState(null);
  const [dipPhotoPreviewUrl, setDipPhotoPreviewUrl] = useState('');
  const [receiptPhotoPreviewUrl, setReceiptPhotoPreviewUrl] = useState('');

  useEffect(() => {
    return () => {
      if (dipPhotoPreviewUrl) URL.revokeObjectURL(dipPhotoPreviewUrl);
    };
  }, [dipPhotoPreviewUrl]);

  useEffect(() => {
    return () => {
      if (receiptPhotoPreviewUrl) URL.revokeObjectURL(receiptPhotoPreviewUrl);
    };
  }, [receiptPhotoPreviewUrl]);

  // Phân hệ Kho Dầu nhớt & Phụ trợ (NOTE 4)
  const [ancillaryBanner, setAncillaryBanner] = useState('');
  const [showImportLubeModal, setShowImportLubeModal] = useState(false);
  const [showSaleLubeModal, setShowSaleLubeModal] = useState(false);
  const [lubeImportForm, setLubeImportForm] = useState({
    station_id: defaultStationId,
    lube_code: 'LUBE_MOTO_08',
    lube_name: 'Nhớt xe máy Petrolimex 0.8L',
    unit_name: 'Chai',
    qty: 24,
    unit_cost: 65000,
    supplier_name: 'Tổng kho Petrolimex',
    payment_account: '331',
  });
  const [lubeSaleForm, setLubeSaleForm] = useState({
    station_id: defaultStationId,
    lube_code: 'LUBE_MOTO_08',
    qty: 1,
    unit_price: 90000,
  });

  useEffect(() => {
    const role = String(userProfile?.role_code || '').toUpperCase();
    if (role === 'STATION_MGR' || role === 'SALES') {
      const first = getAllowedStations(userProfile, stations)[0];
      setStationFilter(first ? first.id : 'NONE_ASSIGNED');
    }
  }, [userProfile, stations]);
  const [showDipModal, setShowDipModal] = useState(false);
  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [alertSentMsg, setAlertSentMsg] = useState('');
  const [toastMsg, setToastMsg] = useState('');
  const [errorBanner, setErrorBanner] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSendUrgentOrderAlert = (alertItem) => {
    if (typeof logAuditEvent === 'function') {
      logAuditEvent({
        action: 'URGENT_PO_SAFETY_ALERT',
        action_name: `Báo động bồn sắp cạn - Đặt hàng gấp (${alertItem.station_code})`,
        module: 'TANK_INVENTORY',
        module_name: 'Kho Bồn & Đo Thước',
        target_id: alertItem.station_code || 'TRAM',
        target_name: alertItem.tank_name || 'Bồn chứa',
        note: `Tồn ${alertItem.actual_stock?.toLocaleString('vi-VN')} L (${alertItem.current_percent}%), dự kiến bán ${alertItem.days_remaining} ngày.`,
      });
    }
    setAlertSentMsg(`Đã ghi nhận cảnh báo đặt hàng khẩn cấp gửi BGĐ và Phòng Kinh doanh cho ${alertItem.tank_name}.`);
    setTimeout(() => setAlertSentMsg(''), 6000);
  };

  // Form Đo hầm bằng thước (CM/MM -> Lít)
  const [baremMissingWarning, setBaremMissingWarning] = useState('');
  const [dipForm, setDipForm] = useState({
    station_id: defaultStationId,
    tank_id: '',
    tank_name: '',
    log_date: getTodayVN(),
    fuel_type: 'RON95_III',
    dip_value: '',
    dip_unit: 'MM',
    opening_liters: 0,
    imported_liters: 0,
    egas_sold_liters: 0,
    actual_closing_liters: 0,
    allowed_loss_percent: 0.15,
    dip_meter_img: '',
    note: '',
  });

  // Form Giấy xác nhận nhập hàng xe bồn
  const [receiptForm, setReceiptForm] = useState({
    station_id: defaultStationId,
    receipt_date: getTodayVN(),
    ron95_e10_liters: 16000,
    e5_liters: 0,
    do_005_liters: 4000,
    do_0001_liters: 0,
    internal_supply_liters: 0,
    vehicle_plate: '50H-25315',
    driver_name: 'Nguyễn Kế Hưng',
    transport_company: 'Bình Phong Phú / Đội Xe Bồn',
    receipt_doc_img: '',
  });

  const formatNum = (num) =>
    Number(num || 0).toLocaleString('vi-VN', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 3,
    });

  const formatVND = (num) => Number(num || 0).toLocaleString('vi-VN');

  const filteredLogs = useMemo(() => {
    return filterByStationScope(tankLogs, userProfile, stationFilter);
  }, [tankLogs, userProfile, stationFilter]);

  const filteredReceipts = useMemo(() => {
    return filterByStationScope(tankerReceipts, userProfile, stationFilter);
  }, [tankerReceipts, userProfile, stationFilter]);

  const filteredDeliveries = useMemo(() => {
    return filterByStationScope(Array.isArray(tankDeliveries) ? tankDeliveries : [], userProfile, stationFilter);
  }, [tankDeliveries, userProfile, stationFilter]);

  const summary = useMemo(() => {
    const actualClosing = filteredLogs.reduce(
      (s, i) => s + Number(i.actual_closing_liters || 0),
      0
    );
    const totalImportedMonth = filteredReceipts.reduce(
      (s, r) =>
        s +
        Number(r.ron95_e10_liters || 0) +
        Number(r.e5_liters || 0) +
        Number(r.do_005_liters || 0) +
        Number(r.do_0001_liters || 0),
      0
    );
    const totalInternalClose =
      internalSupplyLogs.length > 0
        ? Number(internalSupplyLogs[internalSupplyLogs.length - 1].e5_close || 0) +
          Number(internalSupplyLogs[internalSupplyLogs.length - 1].do_close || 0)
        : 0;

    return { actualClosing, totalImportedMonth, totalInternalClose };
  }, [filteredLogs, filteredReceipts, internalSupplyLogs]);

  // Helper lấy thông tin tồn sổ sách 1561 & lượng nhập XML cho từng dòng bồn chứa
  const getLogBookData = (log) => {
    if (!getTankBookBalance) {
      return {
        opening: Number(log.opening_liters || 0),
        imported: Number(log.imported_liters || 0),
        sold: Number(log.egas_sold_liters || 0),
        bookBalance: Number(log.book_closing || 0),
      };
    }
    const matchedTank = (tankBaremTables || []).find(
      (tb) =>
        sameStationId(tb.id, log.tank_id) ||
        ((sameStationId(tb.station_id, log.station_id) || tb.station_code === log.station_code) &&
          (tb.fuel_type === log.fuel_type || tb.item_code === log.fuel_type))
    );
    const targetTankId = matchedTank?.id || log.tank_id || log.id;
    // Gọi trọn vẹn số dư sổ sách và lượng nhập XML kỳ này
    const bd = getTankBookBalance(targetTankId);
    return {
      opening: bd.opening ?? Number(log.opening_liters ?? 0),
      imported: bd.imported !== undefined ? bd.imported : Number(log.imported_liters ?? 0),
      sold: bd.sold !== undefined ? bd.sold : Number(log.egas_sold_liters ?? 0),
      calibrationLiters: bd.calibrationLiters || 0,
      bookBalance: bd.bookBalance !== undefined ? bd.bookBalance : Number(log.book_closing ?? 0),
      isNegativeBook: Boolean(bd.isNegativeBook || Number(bd.bookBalance ?? 0) < 0),
    };
  };

  // Tính nhẩm Barem & Chênh lệch trên Form Đo Hầm (kết nối trực tiếp với getTankBookBalance & fuelLossNorms 2 tầng)
  const liveDipCalc = useMemo(() => {
    const targetTankId = dipForm.tank_id || dipForm.tank_name;
    const bd = getTankBookBalance ? getTankBookBalance(targetTankId, dipForm.log_date) : null;
    const opening = Number(bd?.opening !== undefined ? bd.opening : (dipForm.opening_liters ?? 0));
    const imported = Number(bd?.imported !== undefined ? bd.imported : (dipForm.imported_liters ?? 0));
    const sold = Number(bd?.sold !== undefined ? bd.sold : (dipForm.egas_sold_liters ?? 0));
    const actual = Number(dipForm.actual_closing_liters || 0);

    // Lấy định mức 2 tầng theo ngày hiệu lực từ cấu hình hệ thống
    let lossVerMeta = null;
    let datedNorms = [];
    try {
      const resolved = resolveLossNormVersion(systemConfig, dipForm.log_date);
      lossVerMeta = resolved.versionMeta;
      datedNorms = resolved.norms;
    } catch (err) {
      return {
        normError: String(err?.message || `Chưa cấu hình định mức hao hụt hiệu lực cho ngày ${dipForm.log_date}.`).replace(/!+$/g, '.'),
        book: 0,
        diff: 0,
        lossLiters: 0,
        lossPct: 0,
        isExceeded: false,
        isYellowExceeded: false,
        isRedExceeded: false,
        internalNorm: 0.15,
        tt43Norm: 0.25,
        lossVerMeta: null,
        opening,
        imported,
        sold,
        calibrationLiters: 0,
      };
    }
    const matchedNorm = (datedNorms || []).find(
      (n) => n.fuel_code === dipForm.fuel_type || (dipForm.tank_name && dipForm.tank_name.includes(n.fuel_name))
    );
    const internalNorm = matchedNorm ? Number(matchedNorm.internal_total_pct ?? 0.15) : Number(dipForm.allowed_loss_percent ?? 0.15);
    const tt43Norm = matchedNorm ? Number(matchedNorm.tt43_total_pct ?? 0.25) : 0.25;

    const book = Number(
      (bd?.bookBalance !== undefined ? bd.bookBalance : (opening + imported - sold)).toFixed(3)
    );
    const isNegativeBook = Boolean(bd?.isNegativeBook || book < 0);
    const diff = Number((actual - book).toFixed(3));
    const lossLiters = Math.max(0, Number((book - actual).toFixed(3)));
    const pool = opening + imported > 0 ? opening + imported : 1;
    const lossPct = Number(((lossLiters / pool) * 100).toFixed(3));
    const isYellowExceeded = lossPct > internalNorm;
    const isRedExceeded = lossPct > tt43Norm;
    const isExceeded = isYellowExceeded;

    return {
      book,
      isNegativeBook,
      diff,
      lossLiters,
      lossPct,
      isExceeded,
      isYellowExceeded,
      isRedExceeded,
      internalNorm,
      tt43Norm,
      lossVerMeta,
      opening,
      imported,
      sold,
      calibrationLiters: bd?.calibrationLiters || 0,
    };
  }, [dipForm, getTankBookBalance, tankDeliveries, systemConfig]);

  // Hàm gợi ý quy đổi Barem tự động (quy đổi chuẩn CM -> MM trước khi tra lookupTankBaremLiters, KHÔNG fallback hệ số giả)
  const handleDipStickChange = (val, unit) => {
    const matchedTank = tankBaremTables.find(
      (t) => sameStationId(t.id, dipForm.tank_id) || t.tank_name === dipForm.tank_name
    );
    const hasBarem = Array.isArray(matchedTank?.points) && matchedTank.points.length > 0;
    if (val === '' || val === null || val === undefined) {
      setBaremMissingWarning(
        hasBarem
          ? ''
          : 'Bồn này chưa có bảng mốc Barem. Vui lòng nhập trực tiếp Tồn thực tế (Lít) hoặc nạp Barem trong Cài đặt.'
      );
      setDipForm((prev) => ({ ...prev, dip_value: '', dip_unit: unit }));
      return;
    }
    const numVal = Number(val);
    if (!hasBarem) {
      setBaremMissingWarning(
        'Bồn này chưa có bảng mốc Barem nên không thể nội suy tự động. Vui lòng nạp Barem hoặc nhập thủ công số Lít thực tế.'
      );
      setDipForm((prev) => ({
        ...prev,
        dip_value: val,
        dip_unit: unit,
      }));
      return;
    }
    setBaremMissingWarning('');
    const dipInMm = String(unit || 'MM').toUpperCase() === 'CM' ? numVal * 10 : numVal;
    const estimatedLiters = lookupTankBaremLiters(matchedTank.points, dipInMm);
    setDipForm((prev) => ({
      ...prev,
      dip_value: val,
      dip_unit: unit,
      actual_closing_liters: estimatedLiters,
    }));
  };

  const handleOpenDipModal = () => {
    const stId =
      (stationFilter !== 'ALL' && stationFilter !== 'NONE_ASSIGNED' ? stationFilter : '') ||
      allowedStations[0]?.id ||
      '';
    if (!stId) {
      setErrorBanner('Tài khoản chưa được phân quyền trạm phụ trách (Fail-closed). Không thể đo bồn.');
      return;
    }
    setErrorBanner('');
    const selectedSt = allowedStations.find((s) => sameStationId(s.id, stId)) || stations.find((s) => sameStationId(s.id, stId));
    const stCode = selectedSt?.station_code || selectedSt?.code || '';
    const matchingTanks = (tankBaremTables || []).filter(
      (t) =>
        t.is_active !== false &&
        (sameStationId(t.station_id, stId) || (stCode && t.station_code === stCode))
    );
    const firstTank = matchingTanks[0] || null;
    const bd = firstTank && getTankBookBalance ? getTankBookBalance(firstTank.id, getTodayVN()) : null;
    setBaremMissingWarning(
      firstTank && (!Array.isArray(firstTank.points) || firstTank.points.length === 0)
        ? 'Bồn này chưa có bảng mốc Barem. Vui lòng nạp Barem trong Cài đặt hoặc nhập tay số Lít thực tế.'
        : ''
    );
    setDipForm((prev) => ({
      ...prev,
      station_id: stId,
      tank_id: firstTank?.id || '',
      tank_name: firstTank?.tank_name || '',
      fuel_type: firstTank?.fuel_type || firstTank?.item_code || 'RON95_III',
      dip_unit: firstTank?.dip_unit || 'MM',
      dip_value: '',
      allowed_loss_percent: Number(firstTank?.allowed_loss_percent ?? prev.allowed_loss_percent ?? 0.15),
      opening_liters: bd?.opening ?? 0,
      imported_liters: bd?.imported ?? 0,
      egas_sold_liters: bd?.sold ?? 0,
      actual_closing_liters: Math.max(0, Number(bd?.bookBalance ?? 0)),
    }));
    setShowDipModal(true);
  };

  const handleDipSubmit = async (e) => {
    e.preventDefault();
    if (liveDipCalc?.normError) {
      setErrorBanner(liveDipCalc.normError);
      return;
    }
    setIsSubmitting(true);
    try {
      const { dip_meter_img: _dropDipImg, ...cleanDipForm } = dipForm;
      const res = await createTankLog(
        {
          ...cleanDipForm,
          dip_value: dipForm.dip_value === '' ? 0 : Number(dipForm.dip_value),
          allowed_loss_percent: Number(dipForm.allowed_loss_percent ?? liveDipCalc.internalNorm ?? 0.15),
          opening_liters: liveDipCalc.opening,
          imported_liters: liveDipCalc.imported,
          egas_sold_liters: liveDipCalc.sold,
          book_closing: liveDipCalc.book,
          station_id: userProfile.station_id || dipForm.station_id,
        },
        pendingDipPhotoFile
      );
      if (res?.blocked || res?.error) {
        setErrorBanner(String(res.message || 'Không thể lưu biên bản đo hầm do bồn/tồn kho bị âm.').replace(/!+$/g, '.'));
        return;
      }
      setErrorBanner('');
      setPendingDipPhotoFile(null);
      setDipPhotoPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return '';
      });
      setShowDipModal(false);
      setToastMsg('Đã lưu biên bản đo hầm và cập nhật sổ đối chiếu tồn kho.');
      setTimeout(() => setToastMsg(''), 5000);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleReceiptSubmit = async (e) => {
    e.preventDefault();
    setIsSubmitting(true);
    try {
      const { receipt_doc_img: _dropRcImg, ...cleanReceiptForm } = receiptForm;
      await createTankerReceipt(
        {
          ...cleanReceiptForm,
          station_id: userProfile.station_id || receiptForm.station_id,
        },
        pendingReceiptPhotoFile
      );
      setErrorBanner('');
      setPendingReceiptPhotoFile(null);
      setReceiptPhotoPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return '';
      });
      setShowReceiptModal(false);
      setToastMsg('Đã xác nhận nhập bồn xe bồn và lưu vào sổ đối chiếu.');
      setTimeout(() => setToastMsg(''), 5000);
    } catch (err) {
      setErrorBanner(err?.message || 'Không thể lưu phiếu nhập xe bồn.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleImageUpload = async (e, _field, formType) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      let preparedFile = file;
      if (typeof compressFieldImage === 'function' && file.type?.startsWith('image/')) {
        const compressed = await compressFieldImage(file, 1000, 0.7);
        if (compressed && compressed.size > 0) {
          preparedFile = new File([compressed], file.name.replace(/\.[^.]+$/, '.webp'), {
            type: compressed.type || 'image/webp',
          });
        }
      }
      const previewUrl = URL.createObjectURL(preparedFile);
      if (formType === 'dip') {
        setPendingDipPhotoFile(preparedFile);
        setDipPhotoPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return previewUrl;
        });
      } else {
        setPendingReceiptPhotoFile(preparedFile);
        setReceiptPhotoPreviewUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return previewUrl;
        });
      }
    } catch (err) {
      console.warn('[TankLoss] Lỗi nén ảnh tạm:', err);
      setErrorBanner('Không thể xử lý ảnh đính kèm. Vui lòng chọn ảnh hợp lệ dưới 5MB.');
    }
  };

  return (
    <div className="space-y-[20px]">
      {toastMsg && (
        <div className="px-3 py-2.5 rounded-[var(--radius-md)] bg-[var(--ok-soft)] border border-[var(--line)] text-[var(--ok)] text-[13px] font-medium flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <i className="ph ph-check-circle text-[16px] shrink-0" aria-hidden="true" />
            <span>{toastMsg}</span>
          </div>
          <Button variant="link" size="sm" onClick={() => setToastMsg('')}>
            Đóng
          </Button>
        </div>
      )}

      {errorBanner && (
        <div className="px-3 py-2.5 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)] text-[var(--flame)] text-[13px] font-medium flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <i className="ph ph-warning-circle text-[16px] shrink-0" aria-hidden="true" />
            <span>{errorBanner}</span>
          </div>
          <Button variant="link" size="sm" onClick={() => setErrorBanner('')}>
            Đóng
          </Button>
        </div>
      )}

      {/* Header 1 dòng + tối đa 1 nút chính --teal */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="erp-page-title">Đo bồn & Hao hụt</h1>
          <p className="text-[13px] leading-5 text-[var(--mute)]">
            Đối chiếu tồn đo thước với tồn sổ sách TK 1561 và kiểm soát định mức hao hụt tại trạm
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            variant="secondary"
            size="md"
            icon={isMobileQuickMode ? 'ph-desktop' : 'ph-device-mobile'}
            onClick={() => setIsMobileQuickMode((prev) => !prev)}
          >
            {isMobileQuickMode ? 'Xem bảng PC' : 'Đo bồn Mobile'}
          </Button>
          <Button
            variant="secondary"
            size="md"
            icon="ph-truck"
            onClick={() => setShowReceiptModal(true)}
          >
            Nhập xe bồn
          </Button>
          <Button
            variant="primary"
            size="md"
            icon="ph-ruler"
            onClick={handleOpenDipModal}
          >
            Đo thước bồn
          </Button>
        </div>
      </div>

      {/* Cảnh báo bồn sắp cạn (< 25% hoặc < 2 ngày bán) */}
      {lowTankAlertCount > 0 && (
        <div className="p-[16px] rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)] text-[var(--ink)] space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <i className="ph ph-warning-circle text-[16px] text-[var(--flame)] shrink-0" aria-hidden="true" />
              <h3 className="erp-card-title text-[var(--flame)]">
                Cảnh báo an toàn kho: {lowTankAlertCount} bồn chứa dưới ngưỡng an toàn (&lt; 25% / &lt; 2 ngày bán)
              </h3>
            </div>
            {alertSentMsg && (
              <Badge tone="ok" variant="soft">
                {alertSentMsg}
              </Badge>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {lowTankAlerts.filter((a) => a.is_low_stock).map((alertItem) => (
              <div
                key={alertItem.baremId || alertItem.tank_name}
                className="p-3 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <Badge tone="teal" variant="soft">
                      <span className="erp-mono">{alertItem.station_code}</span>
                    </Badge>
                    <span className="font-semibold text-[var(--ink)] text-[13px]">{alertItem.tank_name}</span>
                  </div>
                  <p className="text-[12px] text-[var(--ink-2)] mt-1 tabular-nums">
                    Tồn thực tế: <b className="text-[var(--flame)]">{alertItem.actual_stock?.toLocaleString('vi-VN')} L</b> ({alertItem.current_percent}% dung tích) · Còn bán:{' '}
                    <b className="text-[var(--flame)]">{alertItem.days_remaining} ngày</b>
                  </p>
                </div>
                <Button
                  variant="danger"
                  size="sm"
                  icon="ph-bell-ringing"
                  onClick={() => handleSendUrgentOrderAlert(alertItem)}
                >
                  Báo đặt hàng khẩn
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 4 Thẻ KPI chuẩn phẳng (nhãn 11px thường --mute, số 24px tabular-nums) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-[16px]">
        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="erp-label">Tồn bồn thương mại (Đo thước)</span>
          <div className="erp-kpi-value">{formatNum(summary.actualClosing)} L</div>
          <span className="text-[11px] leading-4 text-[var(--mute)]">Quy đổi từ chiều cao thước đo hầm</span>
        </div>

        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="erp-label">Tổng nhập xe bồn trong kỳ</span>
          <div className="erp-kpi-value text-[var(--teal)]">{formatNum(summary.totalImportedMonth)} L</div>
          <span className="text-[11px] leading-4 text-[var(--mute)]">{filteredReceipts.length} chuyến xe bồn đã xác nhận</span>
        </div>

        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="erp-label">Tồn bồn cấp phát nội bộ</span>
          <div className="erp-kpi-value">{formatNum(summary.totalInternalClose)} L</div>
          <span className="text-[11px] leading-4 text-[var(--mute)]">Xăng E5 & Dầu DO 0.05S CPNB</span>
        </div>

        <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1.5">
          <span className="erp-label">Cảnh báo lệch bồn</span>
          <div className={`erp-kpi-value ${lossWarningStationsCount > 0 ? 'text-[var(--flame)]' : 'text-[var(--ok)]'}`}>
            {lossWarningStationsCount} trạm
          </div>
          <span className="text-[11px] leading-4 text-[var(--mute)]">Đối chiếu tồn đo thước với sổ sách</span>
        </div>
      </div>

      {/* Thanh tab & lọc trạm phẳng */}
      <div className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="soft-segmented overflow-x-auto">
          <button
            type="button"
            onClick={() => setSubTab('DIP_MEASUREMENT')}
            className={`soft-segmented-btn whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer ${
              subTab === 'DIP_MEASUREMENT' ? 'soft-segmented-btn-active' : ''
            }`}
          >
            <i className="ph ph-ruler text-[14px]" aria-hidden="true" /> Đo bồn
          </button>

          <button
            type="button"
            onClick={() => setSubTab('TANKER_RECEIPTS')}
            className={`soft-segmented-btn whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer ${
              subTab === 'TANKER_RECEIPTS' ? 'soft-segmented-btn-active' : ''
            }`}
          >
            <i className="ph ph-truck text-[14px]" aria-hidden="true" /> Xe bồn
          </button>

          <button
            type="button"
            onClick={() => setSubTab('INTERNAL_CPNB')}
            className={`soft-segmented-btn whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer ${
              subTab === 'INTERNAL_CPNB' ? 'soft-segmented-btn-active' : ''
            }`}
          >
            <i className="ph ph-shield-star text-[14px]" aria-hidden="true" /> CPNB
          </button>

          <button
            type="button"
            onClick={() => setSubTab('XML_DELIVERIES')}
            className={`soft-segmented-btn whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer ${
              subTab === 'XML_DELIVERIES' ? 'soft-segmented-btn-active' : ''
            }`}
          >
            <i className="ph ph-file-code text-[14px]" aria-hidden="true" /> Nhập XML
            {filteredDeliveries.length > 0 && (
              <Badge tone="teal" variant="soft">
                {filteredDeliveries.length}
              </Badge>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSubTab('ANCILLARY_GOODS')}
            className={`soft-segmented-btn whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer ${
              subTab === 'ANCILLARY_GOODS' ? 'soft-segmented-btn-active' : ''
            }`}
          >
            <i className="ph ph-drop text-[14px]" aria-hidden="true" /> Kho dầu nhớt
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <span className="text-[12px] text-[var(--mute)] mr-1">Trạm xăng:</span>
          {!['STATION_MGR', 'SALES'].includes(String(userProfile?.role_code || '').toUpperCase()) && (
            <button
              type="button"
              onClick={() => setStationFilter('ALL')}
              className={`h-[30px] px-2.5 rounded-[var(--radius-md)] text-[12px] font-semibold border cursor-pointer ${
                stationFilter === 'ALL'
                  ? 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--teal)]'
                  : 'bg-[var(--surface)] text-[var(--ink-2)] border-[var(--line)]'
              }`}
            >
              Tất cả
            </button>
          )}
          {allowedStations.length === 0 ? (
            <Badge tone="flame" variant="soft">
              Chưa được gán trạm (Fail-closed)
            </Badge>
          ) : (
            allowedStations.map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setStationFilter(st.id)}
                className={`h-[30px] px-2.5 rounded-[var(--radius-md)] text-[12px] font-semibold erp-mono border cursor-pointer ${
                  sameStationId(stationFilter, st.id)
                    ? 'bg-[var(--teal-soft)] text-[var(--teal)] border-[var(--teal)]'
                    : 'bg-[var(--surface)] text-[var(--ink-2)] border-[var(--line)]'
                }`}
              >
                {st.station_code}
              </button>
            ))
          )}
        </div>
      </div>

      {/* CHẾ ĐỘ NHẬP NHANH MOBILE */}
      {isMobileQuickMode && (
        <div className="space-y-4 p-4 bg-[var(--surface)] border border-[var(--teal)] rounded-[var(--radius-md)]">
          <div className="flex items-center justify-between">
            <h2 className="erp-card-title flex items-center gap-2">
              <i className="ph ph-drop-half-bottom text-[16px] text-[var(--teal)]" aria-hidden="true" />
              <span>Đo thước bồn hiện trường (Mobile Tank Dip)</span>
            </h2>
            <Badge tone="teal" variant="soft">
              Mobile Touch Mode
            </Badge>
          </div>

          <MobileTankDip stationIdFilter={stationFilter} />
        </div>
      )}

      {/* SUB-TAB 1: BẢNG ĐO HẦM & ĐỐI CHIẾU TỒN SỔ SÁCH */}
      {subTab === 'DIP_MEASUREMENT' && (
        <DataTableShell>
          <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
            <h2 className="erp-card-title">
              Bảng đo hầm chứa (MM / CM) & Đối chiếu tồn sổ sách
            </h2>
          </div>

          <table className="erp-table">
            <thead>
              <tr>
                <th>Trạm / Bồn</th>
                <th>Số đo</th>
                <th className="num">Tồn đầu</th>
                <th className="num">Nhập XML</th>
                <th className="num">Xuất vòi</th>
                <th className="num">Tồn sổ</th>
                <th className="num">Thực tế & Mức bồn</th>
                <th className="num">Lệch</th>
                <th>Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              {filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={9} className="p-0">
                    <EmptyState
                      message={
                        allowedStations.length === 0
                          ? 'Tài khoản chưa được gán trạm phụ trách (Fail-closed).'
                          : 'Chưa có dữ liệu đo bồn cho trạm đang chọn.'
                      }
                      className="border-0 rounded-none"
                    />
                  </td>
                </tr>
              ) : (
                filteredLogs.map((log) => {
                  const bd = getLogBookData(log);
                  const actual = Number(log.actual_closing_liters || 0);
                  const book = Number(bd.bookBalance || 0);
                  const diff = Number((actual - book).toFixed(3));
                  const lossLiters = Math.max(0, -diff);
                  const pool = bd.opening + bd.imported > 0 ? bd.opening + bd.imported : 1;
                  const lossPct = Number(((lossLiters / pool) * 100).toFixed(2));
                  let logDatedNorms = [];
                  try {
                    logDatedNorms = resolveLossNormVersion(systemConfig, log.log_date)?.norms || [];
                  } catch {
                    logDatedNorms = [];
                  }
                  const matchedNorm = (logDatedNorms || []).find(
                    (n) => n.fuel_code === log.fuel_type || (log.tank_name && log.tank_name.includes(n.fuel_name))
                  );
                  const internalNorm = matchedNorm ? Number(matchedNorm.internal_total_pct ?? 0.15) : Number(log.allowed_loss_percent ?? 0.15);
                  const tt43Norm = matchedNorm ? Number(matchedNorm.tt43_total_pct ?? 0.25) : 0.25;
                  const isRedExceeded = lossPct > tt43Norm;
                  const isYellowExceeded = lossPct > internalNorm;

                  const matchedTank = (tankBaremTables || []).find(
                    (tb) => tb.id === log.tank_id || tb.tank_name === log.tank_name
                  );
                  const maxCap = Number(matchedTank?.max_capacity || 25000);
                  const fillPct = Math.max(0, Math.min(100, Math.round((actual / maxCap) * 100)));
                  const fillBarColor =
                    fillPct < 25
                      ? 'bg-[var(--flame)]'
                      : fillPct <= 40
                      ? 'bg-[var(--fuel)]'
                      : 'bg-[var(--teal)]';

                  return (
                    <tr key={log.id}>
                      <td className="min-w-[200px] max-w-[250px]">
                        <div className="font-semibold text-[var(--ink)] truncate">
                          {log.tank_name || FUEL_LABELS[log.fuel_type]}
                        </div>
                        <div className="text-[11px] leading-4 text-[var(--mute)] truncate">
                          <span className="erp-mono">{log.station_code}</span> · {log.log_date} · {log.recorded_by_name}
                        </div>
                      </td>

                      <td className="whitespace-nowrap">
                        <Badge tone="teal" variant="soft">
                          <span className="erp-mono">
                            {log.dip_value || 1500} {log.dip_unit || 'MM'}
                          </span>
                        </Badge>
                      </td>

                      <td className="num text-[var(--ink-2)]">{formatNum(bd.opening)} L</td>

                      <td className="num">
                        {bd.imported > 0 ? (
                          <Badge tone="teal" variant="soft" icon="ph-gas-pump">
                            <span className="erp-mono">+{formatNum(bd.imported)} L</span>
                          </Badge>
                        ) : (
                          <span className="text-[var(--mute)]">0 L</span>
                        )}
                      </td>

                      <td className="num text-[var(--ink)]">
                        <div>{formatNum(bd.sold)} L</div>
                        {bd.calibrationLiters > 0 && (
                          <div className="text-[11px] text-[var(--teal)] font-medium mt-0.5">
                            Hoàn bồn: {formatNum(bd.calibrationLiters)} L
                          </div>
                        )}
                      </td>

                      <td className="num">
                        <div
                          className={`font-semibold ${
                            bd.isNegativeBook || Number(bd.bookBalance) < 0 ? 'text-rose-700' : 'text-[var(--ink)]'
                          }`}
                        >
                          {formatNum(bd.bookBalance)} L
                        </div>
                        <div
                          className={`text-[11px] erp-mono ${
                            bd.isNegativeBook || Number(bd.bookBalance) < 0 ? 'text-rose-600 font-bold' : 'text-[var(--teal)]'
                          }`}
                        >
                          {bd.isNegativeBook || Number(bd.bookBalance) < 0 ? 'ÂM SỔ SÁCH' : 'TK 1561'}
                        </div>
                      </td>

                      <td className="num min-w-[140px]">
                        <div className="font-semibold text-[var(--teal)]">{formatNum(actual)} L</div>
                        <div className="flex items-center justify-end gap-1.5 mt-1">
                          <div className="w-20 h-[6px] bg-[var(--surface-muted)] border border-[var(--line)] rounded-[var(--radius-sm)] overflow-hidden">
                            <div className={`h-full ${fillBarColor}`} style={{ width: `${fillPct}%` }} />
                          </div>
                          <span className="text-[11px] erp-mono text-[var(--mute)]">{fillPct}%</span>
                        </div>
                      </td>

                      <td className="num">
                        <div
                          className={`erp-mono font-semibold ${
                            diff > 0
                              ? 'text-[var(--teal)]'
                              : isRedExceeded || isYellowExceeded
                              ? 'text-[var(--flame)]'
                              : 'text-[var(--ok)]'
                          }`}
                        >
                          {diff > 0 ? '+' : ''}
                          {formatNum(diff)} L
                        </div>
                        <div className="text-[11px] text-[var(--mute)] mt-0.5 tabular-nums">
                          {diff > 0 ? `Thừa đo: +${formatNum(diff)} L` : `Hao hụt: ${lossPct}% (ĐM: ${internalNorm}%)`}
                        </div>
                      </td>

                      <td className="whitespace-nowrap">
                        <div className="flex flex-col items-start gap-0.5">
                          {diff > 0 ? (
                            <Badge tone="fuel" variant="soft" icon="ph-plus-circle">
                              Thừa chờ duyệt (+{formatNum(diff)} L)
                            </Badge>
                          ) : isRedExceeded || isYellowExceeded ? (
                            <Badge tone="flame" variant="soft" icon="ph-warning-octagon">
                              {isRedExceeded ? 'Vượt định mức' : 'Vượt khoán NB'}
                            </Badge>
                          ) : (
                            <Badge tone="ok" variant="soft" icon="ph-check">
                              Trong định mức
                            </Badge>
                          )}
                          <span className="text-[11px] text-[var(--mute)]">
                            {diff > 0
                              ? 'Chờ duyệt TK 3381'
                              : isRedExceeded
                              ? `Vượt ${lossPct}% (Trần ${tt43Norm}%)`
                              : `Khoán ${internalNorm}% (Thực ${lossPct}%)`}
                          </span>
                          {log.photo_path && (
                            <div className="mt-1">
                              <PrivateAttachmentPreview storagePath={log.photo_path} label="Ảnh thước đo" compact />
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
          {isSupabaseMode() && typeof loadMoreTankOps === 'function' && filteredLogs.length > 0 && (
            <div className="px-4 py-2.5 border-t border-[var(--line)] flex justify-center">
              <Button
                variant="secondary"
                size="sm"
                disabled={loadingMoreTankOps}
                onClick={async () => {
                  setLoadingMoreTankOps(true);
                  try {
                    await loadMoreTankOps();
                  } finally {
                    setLoadingMoreTankOps(false);
                  }
                }}
              >
                {loadingMoreTankOps ? 'Đang tải thêm lịch sử...' : 'Tải thêm lịch sử cũ hơn'}
              </Button>
            </div>
          )}
        </DataTableShell>
      )}

      {/* SUB-TAB 2: GIẤY XÁC NHẬN NHẬP HÀNG XE BỒN */}
      {subTab === 'TANKER_RECEIPTS' && (
        <DataTableShell>
          <div className="px-4 py-3 border-b border-[var(--line)] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <h2 className="erp-card-title">Giấy xác nhận nhập hàng xe bồn (Đối chiếu cuối tháng)</h2>
            <Button variant="secondary" size="md" icon="ph-printer" onClick={() => window.print()}>
              In giấy xác nhận
            </Button>
          </div>

          <table className="erp-table">
            <thead>
              <tr>
                <th>Ngày nhập / Trạm</th>
                <th className="num">Xăng RON95 / E10</th>
                <th className="num">Dầu DO 0.05%</th>
                <th className="num">Dầu DO 0.001%</th>
                <th className="num">Hàng CPNB (QK7)</th>
                <th>Biển số xe bồn</th>
                <th>Tài xế giao hàng</th>
                <th>Đơn vị vận chuyển</th>
              </tr>
            </thead>
            <tbody>
              {filteredReceipts.map((rc) => (
                <tr key={rc.id}>
                  <td>
                    <div className="font-semibold text-[var(--ink)]">{rc.receipt_date}</div>
                    <div className="text-[11px] erp-mono text-[var(--teal)]">{rc.station_code}</div>
                  </td>
                  <td className="num font-semibold">
                    {rc.ron95_e10_liters > 0 ? `${formatNum(rc.ron95_e10_liters)} L` : '—'}
                  </td>
                  <td className="num font-semibold text-[var(--ink-2)]">
                    {rc.do_005_liters > 0 ? `${formatNum(rc.do_005_liters)} L` : '—'}
                  </td>
                  <td className="num">
                    {rc.do_0001_liters > 0 ? `${formatNum(rc.do_0001_liters)} L` : '—'}
                  </td>
                  <td className="num font-semibold text-[var(--teal)]">
                    {rc.internal_supply_liters > 0 ? `${formatNum(rc.internal_supply_liters)} L` : '—'}
                  </td>
                  <td>
                    <Badge tone="neutral" variant="soft">
                      <span className="erp-mono">{rc.vehicle_plate}</span>
                    </Badge>
                  </td>
                  <td className="font-medium text-[var(--ink)]">{rc.driver_name}</td>
                  <td className="text-[var(--ink-2)]">
                    <div className="flex items-center justify-between gap-2">
                      <span>{rc.transport_company}</span>
                      {rc.photo_path && (
                        <PrivateAttachmentPreview storagePath={rc.photo_path} label="Ảnh phiếu" compact />
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              <tr className="!bg-[var(--surface-muted)] font-semibold">
                <td className="text-[var(--teal)]">Tổng cộng sản lượng nhập</td>
                <td className="num text-[var(--teal)]">
                  {formatNum(filteredReceipts.reduce((s, r) => s + Number(r.ron95_e10_liters || 0), 0))} L
                </td>
                <td className="num">
                  {formatNum(filteredReceipts.reduce((s, r) => s + Number(r.do_005_liters || 0), 0))} L
                </td>
                <td className="num">
                  {formatNum(filteredReceipts.reduce((s, r) => s + Number(r.do_0001_liters || 0), 0))} L
                </td>
                <td className="num text-[var(--teal)]">
                  {formatNum(filteredReceipts.reduce((s, r) => s + Number(r.internal_supply_liters || 0), 0))} L
                </td>
                <td colSpan={3} className="text-right text-[11px] text-[var(--mute)]">
                  TP.HCM, Ngày {new Date().toLocaleDateString('vi-VN')} · Xác nhận của Cửa hàng trưởng
                </td>
              </tr>
            </tbody>
          </table>
          {isSupabaseMode() && typeof loadMoreTankOps === 'function' && filteredReceipts.length > 0 && (
            <div className="px-4 py-2.5 border-t border-[var(--line)] flex justify-center">
              <Button
                variant="secondary"
                size="sm"
                disabled={loadingMoreTankOps}
                onClick={async () => {
                  setLoadingMoreTankOps(true);
                  try {
                    await loadMoreTankOps();
                  } finally {
                    setLoadingMoreTankOps(false);
                  }
                }}
              >
                {loadingMoreTankOps ? 'Đang tải thêm lịch sử...' : 'Tải thêm lịch sử cũ hơn'}
              </Button>
            </div>
          )}
        </DataTableShell>
      )}

      {/* SUB-TAB 3: CPNB */}
      {subTab === 'INTERNAL_CPNB' && (
        <DataTableShell>
          <div className="px-4 py-3 border-b border-[var(--line)]">
            <h2 className="erp-card-title">
              Tổng hợp sản lượng bán, nhập, tồn xăng dầu - Cấp phát nội bộ (CPNB / QK7)
            </h2>
          </div>

          <table className="erp-table">
            <thead>
              <tr>
                <th>Ngày / Trạm</th>
                <th className="num">Tồn đầu (E5 / DO)</th>
                <th className="num">Nhập thêm CPNB</th>
                <th className="num">Xuất cấp phát (E5)</th>
                <th className="num">Xuất cấp phát (DO)</th>
                <th className="num">Tồn cuối (E5)</th>
                <th className="num">Tồn cuối (DO)</th>
              </tr>
            </thead>
            <tbody>
              {internalSupplyLogs.map((row) => (
                <tr key={row.id}>
                  <td>
                    <div className="font-semibold text-[var(--ink)]">{row.log_date}</div>
                    <div className="text-[11px] text-[var(--mute)]">{row.note}</div>
                  </td>
                  <td className="num text-[12px] text-[var(--ink-2)]">
                    <div>E5: {formatNum(row.e5_open)} L</div>
                    <div>DO: {formatNum(row.do_open)} L</div>
                  </td>
                  <td className="num font-semibold text-[var(--teal)]">
                    {row.e5_import > 0 || row.do_import > 0
                      ? `+${formatNum(row.e5_import)}L E5 / +${formatNum(row.do_import)}L DO`
                      : '—'}
                  </td>
                  <td className="num font-semibold">-{formatNum(row.e5_dispensed)} L</td>
                  <td className="num font-semibold text-[var(--flame)]">-{formatNum(row.do_dispensed)} L</td>
                  <td className="num font-semibold text-[var(--ok)]">{formatNum(row.e5_close)} L</td>
                  <td className="num font-semibold text-[var(--teal)]">{formatNum(row.do_close)} L</td>
                </tr>
              ))}
            </tbody>
          </table>
        </DataTableShell>
      )}

      {/* SUB-TAB 4: LỊCH SỬ NHẬP BỒN TỪ HÓA ĐƠN XML */}
      {subTab === 'XML_DELIVERIES' && (
        <DataTableShell>
          <div className="px-4 py-3 border-b border-[var(--line)]">
            <h2 className="erp-card-title">Lịch sử nhập bồn từ hóa đơn điện tử XML (Ghi sổ TK 1561)</h2>
            <p className="text-[12px] text-[var(--mute)] mt-0.5">
              Theo dõi các phiếu nhập bồn bóc tách và phân bổ từ hóa đơn điện tử đầu vào của nhà cung cấp.
            </p>
          </div>

          <table className="erp-table">
            <thead>
              <tr>
                <th>Số hóa đơn / Ngày nhập</th>
                <th>Nhà cung cấp</th>
                <th>Mặt hàng xăng dầu</th>
                <th>Bồn chứa nhận hàng</th>
                <th className="num">Số lượng nhập (Lít)</th>
                <th className="num">Đơn giá / Thành tiền</th>
                <th>Trạng thái sổ sách</th>
              </tr>
            </thead>
            <tbody>
              {filteredDeliveries.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-0">
                    <EmptyState
                      message="Chưa có phiếu nhập bồn nào từ hóa đơn XML."
                      className="border-0 rounded-none"
                    />
                  </td>
                </tr>
              ) : (
                <>
                  {filteredDeliveries.map((del) => {
                    const matchedTank = tankBaremTables.find((b) => b.id === del.tank_id);
                    return (
                      <tr key={del.id}>
                        <td>
                          <div className="erp-mono font-semibold text-[var(--teal)]">
                            HĐ #{del.invoice_no || '—'}
                          </div>
                          <div className="text-[11px] erp-mono text-[var(--mute)]">{del.invoice_date}</div>
                        </td>
                        <td className="font-semibold text-[var(--ink)] max-w-xs">{del.supplier_name}</td>
                        <td>
                          <Badge tone="fuel" variant="soft" icon="ph-drop">
                            {del.fuel_name || FUEL_LABELS[del.item_code] || del.item_code}
                          </Badge>
                        </td>
                        <td>
                          <div className="font-medium text-[var(--ink)]">{matchedTank?.tank_name || del.tank_id}</div>
                          <div className="text-[11px] text-[var(--mute)]">Trạm 0{del.station_id}</div>
                        </td>
                        <td className="num font-semibold text-[var(--teal)]">+{formatNum(del.liters)} L</td>
                        <td className="num">
                          <div className="font-semibold text-[var(--ink)]">{formatVND(del.amount)} ₫</div>
                          <div className="text-[11px] erp-mono text-[var(--mute)]">@{formatVND(del.unit_price)} ₫/L</div>
                        </td>
                        <td>
                          <Badge tone="ok" variant="soft" icon="ph-check-circle">
                            Đã đồng bộ Kho & Sổ 1561
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                  <tr className="!bg-[var(--surface-muted)] font-semibold">
                    <td colSpan={4}>Tổng cộng lượng nhập XML ({filteredDeliveries.length} phiếu)</td>
                    <td className="num text-[var(--teal)]">
                      +{formatNum(filteredDeliveries.reduce((s, d) => s + Number(d.liters || 0), 0))} L
                    </td>
                    <td className="num">
                      {formatVND(filteredDeliveries.reduce((s, d) => s + Number(d.amount || 0), 0))} ₫
                    </td>
                    <td />
                  </tr>
                </>
              )}
            </tbody>
          </table>
        </DataTableShell>
      )}

      {/* SUB-TAB 5: KHO DẦU NHỚT & HÀNG PHỤ TRỢ */}
      {subTab === 'ANCILLARY_GOODS' && (
        <div className="space-y-4">
          {ancillaryBanner && (
            <div
              className={`px-3 py-2.5 rounded-[var(--radius-md)] border text-[13px] font-medium flex items-center justify-between gap-2 ${
                ancillaryBanner.startsWith('error:')
                  ? 'bg-[var(--flame-soft)] border-[var(--flame)] text-[var(--flame)]'
                  : 'bg-[var(--ok-soft)] border-[var(--line)] text-[var(--ok)]'
              }`}
            >
              <span>{ancillaryBanner.replace('error:', '').replace(/!+$/g, '.')}</span>
              <Button variant="link" size="sm" onClick={() => setAncillaryBanner('')}>
                Đóng
              </Button>
            </div>
          )}

          {(() => {
            const list = (Array.isArray(lubeInventory) ? lubeInventory : []).filter(
              (i) => stationFilter === 'ALL' || sameStationId(i.station_id, stationFilter)
            );
            const totalItems = list.length;
            const totalClosingQty = list.reduce((s, i) => s + Number(i.closing_qty || 0), 0);
            const totalStockValue = list.reduce(
              (s, i) => s + Number(i.closing_qty || 0) * Number(i.unit_cost || 0),
              0
            );
            const lowStockCount = list.filter((i) => Number(i.closing_qty || 0) <= 10).length;

            return (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-[16px]">
                <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1">
                  <span className="erp-label">Danh mục mặt hàng phụ trợ</span>
                  <div className="erp-kpi-value">{totalItems}</div>
                  <span className="text-[11px] text-[var(--mute)]">Nhớt xe máy, dầu động cơ, phụ gia</span>
                </div>

                <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1">
                  <span className="erp-label">Tổng tồn kho (Chai/Can/Lít)</span>
                  <div className="erp-kpi-value text-[var(--teal)]">{formatNum(totalClosingQty)}</div>
                  <span className="text-[11px] text-[var(--mute)]">Tồn đầu + Nhập - Xuất bán</span>
                </div>

                <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1">
                  <span className="erp-label">Tổng giá trị tồn kho (TK 1561)</span>
                  <div className="erp-kpi-value">{formatVND(totalStockValue)} ₫</div>
                  <span className="text-[11px] text-[var(--mute)]">Tính theo giá vốn nhập kho</span>
                </div>

                <div className="min-h-[96px] p-[16px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col justify-between gap-1">
                  <span className="erp-label">Cảnh báo tồn thấp (&le; 10)</span>
                  <div className={`erp-kpi-value ${lowStockCount > 0 ? 'text-[var(--flame)]' : 'text-[var(--ok)]'}`}>
                    {lowStockCount} mặt hàng
                  </div>
                  <span className="text-[11px] text-[var(--mute)]">Cần đặt bổ sung về trạm</span>
                </div>
              </div>
            );
          })()}

          <DataTableShell>
            <div className="px-4 py-3 border-b border-[var(--line)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h3 className="erp-card-title flex items-center gap-2">
                <i className="ph ph-drop text-[var(--teal)] text-[16px]" aria-hidden="true" />
                <span>Sổ chi tiết tồn kho dầu nhớt & phụ trợ tại trạm</span>
              </h3>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="md"
                  icon="ph-plus-circle"
                  onClick={() => setShowImportLubeModal(true)}
                >
                  Nhập hàng phụ trợ (Nợ 1561)
                </Button>
                <Button
                  variant="secondary"
                  size="md"
                  icon="ph-shopping-cart"
                  onClick={() => setShowSaleLubeModal(true)}
                >
                  Bán lẻ tại trạm (5111)
                </Button>
              </div>
            </div>

            <table className="erp-table">
              <thead>
                <tr>
                  <th>STT</th>
                  <th>Cửa hàng</th>
                  <th>Mặt hàng & Quy cách</th>
                  <th>ĐVT</th>
                  <th className="num">Tồn đầu</th>
                  <th className="num">Nhập kỳ</th>
                  <th className="num">Xuất bán</th>
                  <th className="num">Tồn cuối</th>
                  <th className="num">Đơn giá vốn</th>
                  <th className="num">Giá bán lẻ</th>
                  <th className="num">Thành tiền tồn</th>
                  <th>Tình trạng</th>
                </tr>
              </thead>
              <tbody>
                {(Array.isArray(lubeInventory) ? lubeInventory : [])
                  .filter((i) => stationFilter === 'ALL' || sameStationId(i.station_id, stationFilter))
                  .map((item, idx) => {
                    const stockVal = Number(item.closing_qty || 0) * Number(item.unit_cost || 0);
                    const isLow = Number(item.closing_qty || 0) <= 10;
                    const stMatch = stations.find((s) => sameStationId(s.id, item.station_id));
                    return (
                      <tr key={item.id || idx}>
                        <td className="text-[var(--mute)] erp-mono">{idx + 1}</td>
                        <td className="erp-mono font-semibold text-[var(--ink-2)]">
                          {item.station_code || stMatch?.station_code || '—'}
                        </td>
                        <td>
                          <div className="font-semibold text-[var(--ink)]">{item.lube_name}</div>
                          <div className="text-[11px] erp-mono text-[var(--mute)]">{item.lube_code}</div>
                        </td>
                        <td className="text-[var(--ink-2)]">{item.unit_name || 'Chai'}</td>
                        <td className="num text-[var(--ink-2)]">{formatNum(item.opening_qty)}</td>
                        <td className="num font-semibold text-[var(--teal)]">+{formatNum(item.imported_qty)}</td>
                        <td className="num font-semibold text-[var(--flame)]">-{formatNum(item.sold_qty)}</td>
                        <td className="num font-semibold text-[var(--ink)]">{formatNum(item.closing_qty)}</td>
                        <td className="num text-[var(--ink-2)]">{formatVND(item.unit_cost)} ₫</td>
                        <td className="num font-semibold">{formatVND(item.unit_price)} ₫</td>
                        <td className="num font-semibold text-[var(--teal)]">{formatVND(stockVal)} ₫</td>
                        <td>
                          <Badge tone={isLow ? 'fuel' : 'ok'} variant="soft">
                            {isLow ? 'Sắp hết' : 'Đủ tồn'}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </DataTableShell>
        </div>
      )}

      {/* MODAL 1: GHI SỐ ĐO THƯỚC HẦM */}
      {showDipModal && (
        <div className="fixed inset-0 bg-[#12232B]/40 z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-lg w-full border border-[var(--line)] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--line)] flex items-center justify-between">
              <div>
                <h3 className="erp-card-title">Ghi số đo thước hầm (CM / MM → Barem Lít)</h3>
                <p className="text-[11px] text-[var(--mute)]">Người đo: {userProfile.full_name}</p>
              </div>
              <button
                type="button"
                onClick={() => setShowDipModal(false)}
                aria-label="Đóng hộp thoại đo bồn"
                className="w-8 h-8 rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleDipSubmit} className="p-4 space-y-4 text-[13px]">
              {liveDipCalc?.normError && (
                <div className="p-2.5 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)] text-[var(--flame)] text-[12px] font-medium">
                  {liveDipCalc.normError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block erp-label mb-1">Trạm xăng</label>
                  <select
                    value={userProfile.station_id || dipForm.station_id}
                    disabled={Boolean(userProfile.station_id)}
                    onChange={(e) => {
                      const stId = e.target.value;
                      const stObj = stations.find((s) => sameStationId(s.id, stId));
                      const stCode = stObj?.station_code || stObj?.code || '';
                      const matchingTanks = tankBaremTables.filter(
                        (t) =>
                          t.is_active !== false &&
                          (sameStationId(t.station_id, stId) || (stCode && t.station_code === stCode))
                      );
                      const firstTank = matchingTanks[0] || null;
                      const bd = firstTank && getTankBookBalance ? getTankBookBalance(firstTank.id, dipForm.log_date) : null;
                      setBaremMissingWarning(
                        firstTank && (!Array.isArray(firstTank.points) || firstTank.points.length === 0)
                          ? 'Bồn này chưa có bảng mốc Barem. Vui lòng nạp Barem hoặc nhập tay số Lít thực tế.'
                          : ''
                      );
                      setDipForm({
                        ...dipForm,
                        station_id: stId,
                        tank_id: firstTank?.id || '',
                        tank_name: firstTank?.tank_name || '',
                        fuel_type: firstTank?.fuel_type || firstTank?.item_code || dipForm.fuel_type,
                        dip_unit: firstTank?.dip_unit || 'MM',
                        dip_value: '',
                        allowed_loss_percent: Number(firstTank?.allowed_loss_percent ?? dipForm.allowed_loss_percent ?? 0.15),
                        opening_liters: bd?.opening ?? 0,
                        imported_liters: bd?.imported ?? 0,
                        egas_sold_liters: bd?.sold ?? 0,
                        actual_closing_liters: Math.max(0, Number(bd?.bookBalance ?? 0)),
                      });
                    }}
                    className="erp-input w-full"
                  >
                    {stations.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.station_code} - {st.station_name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block erp-label mb-1">Chọn bồn / hầm chứa *</label>
                  <select
                    value={dipForm.tank_id || ''}
                    onChange={(e) => {
                      const tId = e.target.value;
                      const chosen = tankBaremTables.find((t) => sameStationId(t.id, tId));
                      if (chosen) {
                        const bd = getTankBookBalance ? getTankBookBalance(chosen.id, dipForm.log_date) : null;
                        setBaremMissingWarning(
                          !Array.isArray(chosen.points) || chosen.points.length === 0
                            ? 'Bồn này chưa có bảng mốc Barem. Vui lòng nạp Barem hoặc nhập tay số Lít thực tế.'
                            : ''
                        );
                        setDipForm({
                          ...dipForm,
                          tank_id: chosen.id,
                          tank_name: chosen.tank_name,
                          fuel_type: chosen.fuel_type || chosen.item_code,
                          dip_unit: chosen.dip_unit || 'MM',
                          dip_value: '',
                          allowed_loss_percent: Number(chosen.allowed_loss_percent ?? dipForm.allowed_loss_percent ?? 0.15),
                          opening_liters: bd?.opening ?? 0,
                          imported_liters: bd?.imported ?? 0,
                          egas_sold_liters: bd?.sold ?? 0,
                          actual_closing_liters: Math.max(0, Number(bd?.bookBalance ?? 0)),
                        });
                      }
                    }}
                    className="erp-input w-full"
                  >
                    <option value="">-- Chọn bồn chứa --</option>
                    {tankBaremTables
                      .filter((t) => {
                        const curStId = userProfile.station_id || dipForm.station_id;
                        if (!curStId) return true;
                        const stObj = stations.find((s) => sameStationId(s.id, curStId));
                        return sameStationId(t.station_id, curStId) || (stObj?.station_code && t.station_code === stObj.station_code);
                      })
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          [{t.station_code || '—'}] {t.tank_name} ({formatNum(t.max_capacity || t.capacity_liters)} L)
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div
                className={`p-3 border rounded-[var(--radius-md)] space-y-1.5 ${
                  liveDipCalc.isNegativeBook
                    ? 'bg-rose-50 border-rose-300'
                    : 'bg-[var(--teal-soft)] border-[var(--line)]'
                }`}
              >
                <div className="flex items-center justify-between text-[13px]">
                  <span className="font-semibold text-[var(--ink)] flex items-center gap-1.5">
                    <i
                      className={`ph ${liveDipCalc.isNegativeBook ? 'ph-warning-circle text-rose-600' : 'ph-database text-[var(--teal)]'} text-[14px]`}
                      aria-hidden="true"
                    />
                    Tồn sổ sách TK 1561:
                  </span>
                  <span
                    className={`erp-mono font-bold tabular-nums ${
                      liveDipCalc.isNegativeBook ? 'text-rose-700' : 'text-[var(--ink)]'
                    }`}
                  >
                    {formatNum(liveDipCalc.book)} L {liveDipCalc.isNegativeBook ? '(ÂM SỔ SÁCH)' : ''}
                  </span>
                </div>
                {liveDipCalc.isNegativeBook && (
                  <div className="text-[11px] font-semibold text-rose-700 bg-white/80 px-2 py-1 rounded border border-rose-200">
                    Cảnh báo: Tồn sổ sách đang bị âm ({formatNum(liveDipCalc.book)} L). Vui lòng kiểm tra phiếu nhập xe bồn / tồn đầu kỳ trước khi chốt đo bồn.
                  </div>
                )}
                <div className="grid grid-cols-3 gap-2 text-[11px] pt-1.5 border-t border-[var(--line)] text-[var(--ink-2)]">
                  <div>Đầu kỳ: <b className="erp-mono">{formatNum(liveDipCalc.opening)} L</b></div>
                  <div className="text-[var(--teal)] font-semibold">
                    +Nhập XML: <b className="erp-mono">+{formatNum(liveDipCalc.imported)} L</b>
                  </div>
                  <div>Xuất vòi: <b className="erp-mono">-{formatNum(liveDipCalc.sold)} L</b></div>
                </div>
                {liveDipCalc.calibrationLiters > 0 && (
                  <div className="text-[11px] text-[var(--teal)] font-medium pt-1 border-t border-[var(--line)]">
                    Bơm kiểm định hoàn bồn {formatNum(liveDipCalc.calibrationLiters)} L (đã hoàn trả trực tiếp về bồn).
                  </div>
                )}
              </div>

              {baremMissingWarning && (
                <div className="p-2.5 rounded-[var(--radius-md)] bg-amber-50 border border-amber-300 text-amber-900 text-xs font-semibold flex items-center gap-2">
                  <i className="ph ph-warning text-base shrink-0"></i>
                  <span>{baremMissingWarning}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-[var(--surface-muted)] p-3 rounded-[var(--radius-md)] border border-[var(--line)]">
                <div>
                  <label className="block erp-label mb-1">Số đo thước (tùy chọn)</label>
                  <input
                    type="number"
                    step="any"
                    inputMode="decimal"
                    placeholder="VD: 1720"
                    value={dipForm.dip_value}
                    onChange={(e) => handleDipStickChange(e.target.value, dipForm.dip_unit)}
                    className="erp-input erp-mono w-full font-semibold tabular-nums"
                  />
                </div>

                <div>
                  <label className="block erp-label mb-1">Đơn vị thước</label>
                  <select
                    value={dipForm.dip_unit}
                    onChange={(e) => handleDipStickChange(dipForm.dip_value, e.target.value)}
                    className="erp-input w-full"
                  >
                    <option value="MM">Milimét (MM)</option>
                    <option value="CM">Centimét (CM)</option>
                  </select>
                </div>

                <div>
                  <label className="block erp-label text-[var(--teal)] mb-1">Tồn thực tế Barem (L) *</label>
                  <input
                    type="number"
                    step="any"
                    inputMode="decimal"
                    required
                    value={dipForm.actual_closing_liters}
                    onChange={(e) =>
                      setDipForm({ ...dipForm, actual_closing_liters: e.target.value })
                    }
                    className="erp-input erp-mono w-full font-semibold text-[var(--ok)] tabular-nums"
                  />
                </div>
              </div>

              <div>
                <label className="block erp-label mb-1 flex items-center gap-1.5">
                  <i className="ph ph-camera text-[var(--teal)] text-[14px]" aria-hidden="true" />
                  Ảnh chụp thước đo hiện trường
                </label>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => handleImageUpload(e, 'dip_meter_img', 'dip')}
                  className="w-full text-[12px] text-[var(--ink-2)] file:mr-2 file:py-1.5 file:px-3 file:rounded-[var(--radius-md)] file:border file:border-[var(--line)] file:text-[12px] file:font-semibold file:bg-[var(--surface-muted)] file:text-[var(--ink)]"
                />
                {dipPhotoPreviewUrl && (
                  <div className="mt-2 flex items-center gap-2">
                    <img
                      src={dipPhotoPreviewUrl}
                      alt="Ảnh thước đo"
                      className="h-12 w-16 object-cover rounded-[var(--radius-sm)] border border-[var(--line)]"
                    />
                    <span className="text-[12px] text-[var(--ok)] font-medium flex items-center gap-1">
                      <i className="ph ph-check text-[14px]" aria-hidden="true" /> Đã chọn ảnh thước đo bồn (tải Private Storage khi lưu)
                    </span>
                  </div>
                )}
              </div>

              <div
                className={`p-3 rounded-[var(--radius-md)] border text-[12px] flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                  liveDipCalc.isRedExceeded
                    ? 'bg-[var(--flame-soft)] border-[var(--flame)] text-[var(--flame)]'
                    : liveDipCalc.isYellowExceeded
                    ? 'bg-[var(--fuel-soft)] border-[var(--fuel)] text-[var(--ink)]'
                    : 'bg-[var(--ok-soft)] border-[var(--line)] text-[var(--ok)]'
                }`}
              >
                <div>
                  <span>
                    Tồn thực tế: <b className="erp-mono tabular-nums">{formatNum(dipForm.actual_closing_liters)} L</b>
                  </span>
                  <span className="mx-2">·</span>
                  <span>
                    Lệch sổ:{' '}
                    <b className="erp-mono tabular-nums">
                      {liveDipCalc.diff > 0 ? `+${formatNum(liveDipCalc.diff)}` : formatNum(liveDipCalc.diff)} L (Hao hụt: {liveDipCalc.lossPct}%)
                    </b>
                  </span>
                </div>
                <Badge
                  tone={liveDipCalc.isRedExceeded ? 'flame' : liveDipCalc.isYellowExceeded ? 'fuel' : 'ok'}
                  variant="soft"
                >
                  {liveDipCalc.isRedExceeded
                    ? `Vượt trần ${liveDipCalc.tt43Norm}%`
                    : liveDipCalc.isYellowExceeded
                    ? `Vượt khoán ${liveDipCalc.internalNorm}%`
                    : `Trong định mức (${liveDipCalc.lossPct}%)`}
                </Badge>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[var(--line)]">
                <Button variant="secondary" size="lg" onClick={() => setShowDipModal(false)}>
                  Hủy
                </Button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="h-[40px] px-4 rounded-[var(--radius-md)] bg-[var(--teal)] hover:bg-[var(--teal-hover)] text-white text-[13px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <i className="ph ph-floppy-disk text-[16px]" aria-hidden="true" /> Lưu biên bản đo hầm
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: XÁC NHẬN NHẬP HÀNG XE BỒN */}
      {showReceiptModal && (
        <div className="fixed inset-0 bg-[#12232B]/40 z-50 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] max-w-lg w-full border border-[var(--line)] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface-muted)]">
              <div>
                <h3 className="erp-card-title">Xác nhận nhập hàng xe bồn tại trạm</h3>
                <p className="text-[11px] text-[var(--mute)]">
                  Tự động cộng số lít vào Sổ đo bồn và Bảng xác nhận nhập hàng tháng
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowReceiptModal(false)}
                aria-label="Đóng hộp thoại xe bồn"
                className="w-8 h-8 rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleReceiptSubmit} className="p-4 space-y-3 text-[13px]">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block erp-label mb-1">Trạm nhận</label>
                  <select
                    value={userProfile.station_id || receiptForm.station_id}
                    disabled={Boolean(userProfile.station_id)}
                    onChange={(e) =>
                      setReceiptForm({ ...receiptForm, station_id: e.target.value })
                    }
                    className="erp-input w-full"
                  >
                    {stations.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.station_code} - {st.station_name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block erp-label mb-1">Ngày xe bồn giao *</label>
                  <input
                    type="date"
                    required
                    value={receiptForm.receipt_date}
                    onChange={(e) =>
                      setReceiptForm({ ...receiptForm, receipt_date: e.target.value })
                    }
                    className="erp-input erp-mono w-full"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <label className="block erp-label mb-1">RON95/E10 (L)</label>
                  <input
                    type="number"
                    step="500"
                    inputMode="decimal"
                    value={receiptForm.ron95_e10_liters}
                    onChange={(e) =>
                      setReceiptForm({ ...receiptForm, ron95_e10_liters: e.target.value })
                    }
                    className="erp-input erp-mono w-full font-semibold tabular-nums"
                  />
                </div>

                <div>
                  <label className="block erp-label mb-1">DO 0.05% (L)</label>
                  <input
                    type="number"
                    step="500"
                    inputMode="decimal"
                    value={receiptForm.do_005_liters}
                    onChange={(e) =>
                      setReceiptForm({ ...receiptForm, do_005_liters: e.target.value })
                    }
                    className="erp-input erp-mono w-full font-semibold tabular-nums"
                  />
                </div>

                <div>
                  <label className="block erp-label mb-1">DO 0,001S (L)</label>
                  <input
                    type="number"
                    step="500"
                    inputMode="decimal"
                    value={receiptForm.do_0001_liters || 0}
                    onChange={(e) =>
                      setReceiptForm({ ...receiptForm, do_0001_liters: e.target.value })
                    }
                    className="erp-input erp-mono w-full font-semibold tabular-nums"
                  />
                </div>

                <div>
                  <label className="block erp-label mb-1">Hàng CPNB (L)</label>
                  <input
                    type="number"
                    step="500"
                    inputMode="decimal"
                    value={receiptForm.internal_supply_liters}
                    onChange={(e) =>
                      setReceiptForm({
                        ...receiptForm,
                        internal_supply_liters: e.target.value,
                      })
                    }
                    className="erp-input erp-mono w-full font-semibold tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block erp-label mb-1">Biển số xe bồn *</label>
                  <input
                    type="text"
                    required
                    value={receiptForm.vehicle_plate}
                    onChange={(e) =>
                      setReceiptForm({ ...receiptForm, vehicle_plate: e.target.value.toUpperCase() })
                    }
                    placeholder="VD: 50H-25315"
                    className="erp-input erp-mono w-full font-semibold"
                  />
                </div>

                <div>
                  <label className="block erp-label mb-1">Họ tên tài xế *</label>
                  <input
                    type="text"
                    required
                    value={receiptForm.driver_name}
                    onChange={(e) =>
                      setReceiptForm({ ...receiptForm, driver_name: e.target.value })
                    }
                    placeholder="VD: Nguyễn Kế Hưng"
                    className="erp-input w-full"
                  />
                </div>
              </div>

              <div>
                <label className="block erp-label mb-1">Đơn vị vận chuyển / Nguồn kho</label>
                <input
                  type="text"
                  value={receiptForm.transport_company}
                  onChange={(e) =>
                    setReceiptForm({ ...receiptForm, transport_company: e.target.value })
                  }
                  className="erp-input w-full"
                />
              </div>

              <div>
                <label className="block erp-label mb-1 flex items-center gap-1.5">
                  <i className="ph ph-camera text-[var(--teal)] text-[14px]" aria-hidden="true" />
                  Ảnh biên bản giao nhận / hóa đơn xe bồn
                </label>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => handleImageUpload(e, 'receipt_doc_img', 'receipt')}
                  className="w-full text-[12px] text-[var(--ink-2)] file:mr-2 file:py-1.5 file:px-3 file:rounded-[var(--radius-md)] file:border file:border-[var(--line)] file:text-[12px] file:font-semibold file:bg-[var(--surface-muted)] file:text-[var(--ink)]"
                />
                {receiptPhotoPreviewUrl && (
                  <div className="mt-2 flex items-center gap-2">
                    <img
                      src={receiptPhotoPreviewUrl}
                      alt="Ảnh biên bản xe bồn"
                      className="h-12 w-16 object-cover rounded-[var(--radius-sm)] border border-[var(--line)]"
                    />
                    <span className="text-[12px] text-[var(--ok)] font-medium flex items-center gap-1">
                      <i className="ph ph-check text-[14px]" aria-hidden="true" /> Đã chọn ảnh biên bản (tải Private Storage khi lưu)
                    </span>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[var(--line)]">
                <Button variant="secondary" size="lg" onClick={() => setShowReceiptModal(false)}>
                  Hủy
                </Button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="h-[40px] px-4 rounded-[var(--radius-md)] bg-[var(--teal)] hover:bg-[var(--teal-hover)] text-white text-[13px] font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <i className="ph ph-check-square text-[16px]" aria-hidden="true" /> Xác nhận nhập bồn
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL NHẬP HÀNG DẦU NHỚT & PHỤ TRỢ */}
      {showImportLubeModal && (
        <div className="fixed inset-0 z-50 bg-[#12232B]/40 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] max-w-md w-full overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <span className="erp-card-title flex items-center gap-2">
                <i className="ph ph-plus-circle text-[var(--teal)] text-[16px]" aria-hidden="true" />
                <span>Nhập kho hàng phụ trợ (Nợ 1561)</span>
              </span>
              <button
                type="button"
                onClick={() => setShowImportLubeModal(false)}
                aria-label="Đóng hộp thoại nhập kho dầu nhớt"
                className="w-8 h-8 rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const targetSt = (stations || []).find((s) => String(s.id) === String(lubeImportForm.station_id));
                const res = await importAncillaryGoods(
                  {
                    station_id: lubeImportForm.station_id,
                    station_code: targetSt?.station_code || targetSt?.code || '',
                    lube_code: lubeImportForm.lube_code,
                    lube_name: lubeImportForm.lube_name,
                    unit_name: lubeImportForm.unit_name,
                    qty: lubeImportForm.qty,
                    unit_cost: lubeImportForm.unit_cost,
                    supplier_name: lubeImportForm.supplier_name,
                    payment_account: lubeImportForm.payment_account,
                  },
                  userProfile
                );
                if (res.success) {
                  setAncillaryBanner(res.message);
                  setShowImportLubeModal(false);
                } else {
                  setAncillaryBanner(`error:${res.message}`);
                }
              }}
              className="p-4 space-y-3 text-[13px]"
            >
              <div>
                <label className="block erp-label mb-1">Cửa hàng nhập kho</label>
                <select
                  value={lubeImportForm.station_id}
                  onChange={(e) =>
                    setLubeImportForm({ ...lubeImportForm, station_id: e.target.value })
                  }
                  className="erp-input w-full"
                >
                  {stations.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code || s.station_code} - {s.name || s.station_name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block erp-label mb-1">Mặt hàng nhập kho</label>
                <select
                  value={lubeImportForm.lube_code}
                  onChange={(e) => {
                    const code = e.target.value;
                    const presets = {
                      LUBE_MOTO_08: { name: 'Nhớt xe máy Petrolimex 0.8L', unit: 'Chai', cost: 65000 },
                      LUBE_MOTO_10: { name: 'Nhớt xe máy Castrol Power1 1L', unit: 'Chai', cost: 85000 },
                      LUBE_DIESEL_4L: { name: 'Dầu động cơ Diesel Castrol CRB 4L', unit: 'Can', cost: 280000 },
                      COOLANT_1L: { name: 'Nước làm mát động cơ 1L', unit: 'Chai', cost: 35000 },
                      ACCESS_CHAI: { name: 'Nhớt Access (Chai 1L)', unit: 'Chai', cost: 72000 },
                      PRO_140_BINH: { name: 'Nhớt Cầu Hộp Số Pro 140 (Bình 4L)', unit: 'Bình', cost: 210000 },
                    };
                    const sel = presets[code] || { name: code, unit: 'Chai', cost: 70000 };
                    setLubeImportForm({
                      ...lubeImportForm,
                      lube_code: code,
                      lube_name: sel.name,
                      unit_name: sel.unit,
                      unit_cost: sel.cost,
                    });
                  }}
                  className="erp-input w-full"
                >
                  <option value="LUBE_MOTO_08">Nhớt xe máy Petrolimex 0.8L (Chai)</option>
                  <option value="LUBE_MOTO_10">Nhớt xe máy Castrol Power1 1L (Chai)</option>
                  <option value="LUBE_DIESEL_4L">Dầu động cơ Diesel Castrol CRB 4L (Can)</option>
                  <option value="COOLANT_1L">Nước làm mát động cơ 1L (Chai)</option>
                  <option value="ACCESS_CHAI">Nhớt Access (Chai 1L)</option>
                  <option value="PRO_140_BINH">Nhớt Cầu Hộp Số Pro 140 (Bình 4L)</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block erp-label mb-1">Số lượng nhập</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={lubeImportForm.qty}
                    onChange={(e) =>
                      setLubeImportForm({ ...lubeImportForm, qty: Number(e.target.value) })
                    }
                    className="erp-input erp-mono w-full font-semibold"
                  />
                </div>
                <div>
                  <label className="block erp-label mb-1">Đơn giá vốn (VNĐ)</label>
                  <CurrencyInput
                    min={0}
                    required
                    value={lubeImportForm.unit_cost}
                    onChange={(val) =>
                      setLubeImportForm({ ...lubeImportForm, unit_cost: val })
                    }
                    className="erp-input w-full font-semibold"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block erp-label mb-1">Nhà cung cấp</label>
                  <input
                    type="text"
                    value={lubeImportForm.supplier_name}
                    onChange={(e) =>
                      setLubeImportForm({ ...lubeImportForm, supplier_name: e.target.value })
                    }
                    className="erp-input w-full"
                  />
                </div>
                <div>
                  <label className="block erp-label mb-1">Tài khoản đối ứng</label>
                  <select
                    value={lubeImportForm.payment_account}
                    onChange={(e) =>
                      setLubeImportForm({ ...lubeImportForm, payment_account: e.target.value })
                    }
                    className="erp-input w-full"
                  >
                    <option value="331">Có 331 - Phải trả người bán</option>
                    <option value="1111">Có 1111 - Tiền mặt</option>
                    <option value="1121.VCB">Có 1121.VCB - Tiền gửi NH</option>
                  </select>
                </div>
              </div>

              <div className="p-2.5 bg-[var(--teal-soft)] border border-[var(--line)] rounded-[var(--radius-md)] text-[12px] text-[var(--ink)]">
                Định khoản: <b>Nợ 1561 / Có {lubeImportForm.payment_account}</b>:{' '}
                {formatVND(lubeImportForm.qty * lubeImportForm.unit_cost)} ₫.
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[var(--line)]">
                <Button variant="secondary" size="lg" onClick={() => setShowImportLubeModal(false)}>
                  Hủy
                </Button>
                <button
                  type="submit"
                  className="h-[40px] px-4 rounded-[var(--radius-md)] bg-[var(--teal)] hover:bg-[var(--teal-hover)] text-white text-[13px] font-semibold cursor-pointer"
                >
                  Xác nhận nhập kho
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL BÁN LẺ DẦU NHỚT & PHỤ TRỢ */}
      {showSaleLubeModal && (
        <div className="fixed inset-0 z-50 bg-[#12232B]/40 flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] max-w-md w-full overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
              <span className="erp-card-title flex items-center gap-2">
                <i className="ph ph-shopping-cart text-[var(--teal)] text-[16px]" aria-hidden="true" />
                <span>Bán lẻ hàng phụ trợ tại trạm</span>
              </span>
              <button
                type="button"
                onClick={() => setShowSaleLubeModal(false)}
                aria-label="Đóng hộp thoại bán lẻ dầu nhớt"
                className="w-8 h-8 rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-[16px]" aria-hidden="true" />
              </button>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const targetSt = (stations || []).find((s) => String(s.id) === String(lubeSaleForm.station_id));
                const res = await recordAncillarySale(
                  {
                    station_id: lubeSaleForm.station_id,
                    station_code: targetSt?.station_code || targetSt?.code || '',
                    lube_code: lubeSaleForm.lube_code,
                    qty: lubeSaleForm.qty,
                    unit_price: lubeSaleForm.unit_price,
                  },
                  userProfile
                );
                if (res.success) {
                  setAncillaryBanner(res.message);
                  setShowSaleLubeModal(false);
                } else {
                  setAncillaryBanner(`error:${res.message}`);
                }
              }}
              className="p-4 space-y-3 text-[13px]"
            >
              <div>
                <label className="block erp-label mb-1">Cửa hàng xuất bán</label>
                <select
                  value={lubeSaleForm.station_id}
                  onChange={(e) =>
                    setLubeSaleForm({ ...lubeSaleForm, station_id: e.target.value })
                  }
                  className="erp-input w-full"
                >
                  {stations.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code || s.station_code} - {s.name || s.station_name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block erp-label mb-1">Mặt hàng xuất bán</label>
                <select
                  value={lubeSaleForm.lube_code}
                  onChange={(e) => {
                    const code = e.target.value;
                    const found = (Array.isArray(lubeInventory) ? lubeInventory : []).find(
                      (i) => i.lube_code === code && String(i.station_id) === String(lubeSaleForm.station_id)
                    );
                    setLubeSaleForm({
                      ...lubeSaleForm,
                      lube_code: code,
                      unit_price: found ? found.unit_price : 90000,
                    });
                  }}
                  className="erp-input w-full"
                >
                  {(Array.isArray(lubeInventory) ? lubeInventory : [])
                    .filter((i) => String(i.station_id) === String(lubeSaleForm.station_id))
                    .map((item) => (
                      <option key={item.id} value={item.lube_code}>
                        {item.lube_name} (Tồn: {item.closing_qty} {item.unit_name || 'chai'})
                      </option>
                    ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block erp-label mb-1">Số lượng bán</label>
                  <input
                    type="number"
                    min="1"
                    required
                    value={lubeSaleForm.qty}
                    onChange={(e) =>
                      setLubeSaleForm({ ...lubeSaleForm, qty: Number(e.target.value) })
                    }
                    className="erp-input erp-mono w-full font-semibold"
                  />
                </div>
                <div>
                  <label className="block erp-label mb-1">Đơn giá bán lẻ (VNĐ)</label>
                  <CurrencyInput
                    min={0}
                    required
                    value={lubeSaleForm.unit_price}
                    onChange={(val) =>
                      setLubeSaleForm({ ...lubeSaleForm, unit_price: val })
                    }
                    className="erp-input w-full font-semibold"
                  />
                </div>
              </div>

              <div className="p-2.5 bg-[var(--fuel-soft)] border border-[var(--line)] rounded-[var(--radius-md)] text-[12px] text-[var(--ink)]">
                Bút toán kép: <b>Nợ 1111 / Có 5111</b> ({formatVND(lubeSaleForm.qty * lubeSaleForm.unit_price)} ₫) & <b>Nợ 632 / Có 1561</b>.
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[var(--line)]">
                <Button variant="secondary" size="lg" onClick={() => setShowSaleLubeModal(false)}>
                  Hủy
                </Button>
                <button
                  type="submit"
                  className="h-[40px] px-4 rounded-[var(--radius-md)] bg-[var(--teal)] hover:bg-[var(--teal-hover)] text-white text-[13px] font-semibold cursor-pointer"
                >
                  Xác nhận xuất bán
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}