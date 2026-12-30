import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import PrintCompanyHeader from '../components/PrintCompanyHeader';
import VoucherPreviewModal from '../components/VoucherPreviewModal';
import ProcurementPrintModal from '../components/ProcurementPrintTemplates';
import PrivateAttachmentPreview from '../components/PrivateAttachmentPreview';
import { uploadVoucherAttachments } from '../services/voucherService';
import { getPriceNoticeSignedUrl } from '../services/priceAdjustmentService';
import {
  ARCHIVE_FOLDERS,
  fetchUnifiedDocumentArchive,
  upsertVoucherVaultRemote,
} from '../services/documentArchiveService';
import { getTodayVN, getCurrentMonthVN, getLastDayOfMonth } from '../utils/vnDate';
import { isSupabaseMode } from '../utils/dataMode';
import { Badge, Button } from '../components/ui/IndustrialUI';
import {
  useData,
  COMPANY_LEGAL_INFO,
  numberToVietnameseWords,
} from '../contexts/DataContext';
import { validatePrintDocumentReadiness, buildTt99DecisionCode } from '../utils/appSafetyGuards';

const VAULT_FOLDERS = ARCHIVE_FOLDERS;

const ARCHIVE_STATUS_META = {
  POSTED: { label: 'Đã ghi sổ', tone: 'ok' },
  PUBLISHED: { label: 'Đã ban hành', tone: 'ok' },
  APPROVED: { label: 'Đã duyệt', tone: 'ok' },
  RECEIVED: { label: 'Đã nhận hàng', tone: 'ok' },
  DISBURSED: { label: 'Đã chi tiền', tone: 'ok' },
  SENT: { label: 'Đã gửi đầu mối', tone: 'teal' },
  CONVERTED: { label: 'Đã lên ĐĐH', tone: 'teal' },
  DELIVERING: { label: 'Đang giao hàng', tone: 'fuel' },
  PENDING: { label: 'Chờ duyệt', tone: 'fuel' },
  DRAFT: { label: 'Bản nháp', tone: 'neutral' },
  REJECTED: { label: 'Từ chối', tone: 'flame' },
  VOIDED: { label: 'Đã thu hồi', tone: 'flame' },
  CANCELLED: { label: 'Đã hủy', tone: 'flame' },
  REVERSED: { label: 'Đã ghi đảo', tone: 'flame' },
};

const VOUCHER_TYPES = [
  { id: 'BBDCCN', code: 'Mẫu BBĐCCN', title: 'BIÊN BẢN ĐỐI CHIẾU CÔNG NỢ THEO PHƯƠNG TIỆN & HÓA ĐƠN ĐIỆN TỬ', group: 'Công nợ & Đối soát' },
  { id: 'QDDG', code: 'QĐDG-HSP', title: 'QUYẾT ĐỊNH ĐIỀU CHỈNH GIÁ BÁN LẺ (NĐ 30/2020/NĐ-CP)', group: 'Điều hành Giá & Pháp lý' },
  { id: 'PT', code: 'Mẫu số 01 - TT', title: 'PHIẾU THU', group: 'Quỹ & Ngân hàng' },
  { id: 'PC', code: 'Mẫu số 02 - TT', title: 'PHIẾU CHI (< 5 TRIỆU)', group: 'Quỹ & Ngân hàng' },
  { id: 'TU', code: 'Mẫu số 03 - TT', title: 'GIẤY ĐỀ NGHỊ TẠM ỨNG', group: 'Tạm ứng & Thanh toán' },
  { id: 'QTTU', code: 'Mẫu số 04 - TT', title: 'GIẤY THANH TOÁN TIỀN TẠM ỨNG', group: 'Tạm ứng & Thanh toán' },
  { id: 'DNTT', code: 'Mẫu số 05 - TT', title: 'GIẤY ĐỀ NGHỊ THANH TOÁN', group: 'Tạm ứng & Thanh toán' },
  { id: 'PNK', code: 'Mẫu số 01 - VT', title: 'PHIẾU NHẬP KHO', group: 'Kho & Kiểm kê' },
  { id: 'PXK', code: 'Mẫu số 02 - VT', title: 'PHIẾU XUẤT KHO', group: 'Kho & Kiểm kê' },
  { id: 'BBKK', code: 'Mẫu số 05 - VT', title: 'BIÊN BẢN KIỂM KÊ HÀNG HÓA', group: 'Kho & Kiểm kê' },
  { id: 'BBGC', code: 'Mẫu số BM - CHXD', title: 'BIÊN BẢN GIAO NHẬN CA & ĐO BỒN', group: 'Vận hành Trạm & Đặt hàng' },
  { id: 'DDH', code: 'ĐĐH Đầu mối', title: 'ĐƠN ĐẶT HÀNG XĂNG DẦU', group: 'Vận hành Trạm & Đặt hàng' },
  { id: 'BBBG', code: 'Mẫu BBBG-VC', title: 'BIÊN BẢN BÀN GIAO TRÁCH NHIỆM VẬT CHẤT', group: 'Nhân sự & Nội quy' },
  { id: 'CKBM', code: 'Mẫu CKBM', title: 'BẢN CAM KẾT BẢO MẬT THÔNG TIN', group: 'Nhân sự & Nội quy' },
];

const FUEL_NAMES = {
  DO_005S: 'Dầu Điêzen 0,05S Mức 2 (DO 0,05S-II)',
  DO_0001S: 'Dầu Điêzen 0,001S Mức 5 (DO 0,001S-V)',
  RON95_III: 'Xăng E10 RON 95-III',
  RON95_V: 'Xăng E10 RON 95-V',
  E5_RON92: 'Xăng sinh học E5 RON 92-II',
};
const getFuelLabel = (type) => FUEL_NAMES[type] || type || 'Xăng dầu thương phẩm';

export default function VoucherTemplates() {
  const { userProfile } = useAuth();
  const {
    stations = [],
    partners = [],
    staffList = [],
    allRequests = [],
    shiftLogs = [],
    inventoryBatches = [],
    voucherCounters = {},
    issuedVouchers = [],
    issueSequentialVoucher,
    creditCustomers = [],
    creditTransactions = [],
    systemConfig,
    voucherVault = [],
    saveVoucherToVault,
    generateVoucherNo,
    renumberVouchersInMonth,
  } = useData();

  const [activeMainView, setActiveMainView] = useState('VAULT'); // 'VAULT' | 'TEMPLATES'
  const [activeFolder, setActiveFolder] = useState('ALL');
  const [vaultMonth, setVaultMonth] = useState(''); // '' = Tất cả thời gian
  const [vaultStation, setVaultStation] = useState('ALL');
  const [vaultSearch, setVaultSearch] = useState('');
  const [previewVoucherNo, setPreviewVoucherNo] = useState(null);
  const [previewVoucherData, setPreviewVoucherData] = useState(null);
  const [procurementPrintState, setProcurementPrintState] = useState(null);
  const [isNewVoucherModalOpen, setIsNewVoucherModalOpen] = useState(false);
  const [batchPrintMode, setBatchPrintMode] = useState(false);
  const [pendingVoucherFiles, setPendingVoucherFiles] = useState([]);
  const [uploadingAttachments, setUploadingAttachments] = useState(false);
  const [archiveDocs, setArchiveDocs] = useState([]);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveSourceCounts, setArchiveSourceCounts] = useState({});

  const [newVoucherForm, setNewVoucherForm] = useState({
    voucher_type: 'PT',
    voucher_date: getTodayVN(),
    station_id: 'VP',
    voucher_no: '',
    partner_name: '',
    partner_address: '',
    partner_tax_code: '',
    reason: '',
    debit_account: '1111',
    credit_account: '131-KL',
    amount: '',
    attached_docs_count: 1,
    attached_docs_note: '',
    attached_image_urls: [],
  });

  const [selectedType, setSelectedType] = useState('BBDCCN');
  const [issuedBanner, setIssuedBanner] = useState('');
  const [uiErrorBanner, setUiErrorBanner] = useState('');
  const [confirmDialog, setConfirmDialog] = useState(null);
  const notifyUiError = (msg) => {
    setUiErrorBanner(msg || 'Có lỗi xảy ra.');
    setTimeout(() => setUiErrorBanner(''), 7000);
  };

  // Tùy chọn kiểu hiển thị Logo thương hiệu bản in (lưu bền vững vào localStorage, fallback an toàn về logo_header)
  const [logoStyle, setLogoStyle] = useState(() => {
    const saved = typeof window !== 'undefined' ? localStorage.getItem('hsp_print_logo_style') : null;
    if (saved === 'both' || saved === 'watermark' || saved === 'top' || !saved) {
      return 'logo_header';
    }
    return saved === 'none' || saved === 'text_only' ? 'text_only' : 'logo_header';
  });

  const handleLogoStyleChange = (style) => {
    setLogoStyle(style);
    localStorage.setItem('hsp_print_logo_style', style);
  };

  // Thông tin pháp nhân và người ký động từ Cấu hình hệ thống (systemConfig)
  const companyLegal = useMemo(() => {
    return {
      companyName: systemConfig?.companyLegal?.companyName || COMPANY_LEGAL_INFO.name || '',
      shortName: systemConfig?.companyLegal?.shortName || '',
      shortCode: systemConfig?.companyLegal?.shortCode || '',
      taxCode: systemConfig?.companyLegal?.taxCode || COMPANY_LEGAL_INFO.taxCode || '',
      address: systemConfig?.companyLegal?.address || COMPANY_LEGAL_INFO.address || '',
      phone: systemConfig?.companyLegal?.phone || '',
      hotline: systemConfig?.companyLegal?.hotline || '',
    };
  }, [systemConfig]);

  const tt99DecisionMeta = useMemo(() => {
    const decisionYear = systemConfig?.companyLegal?.tt99DecisionYear || new Date().getFullYear();
    return buildTt99DecisionCode(companyLegal, decisionYear);
  }, [companyLegal, systemConfig]);

  const signatories = useMemo(() => {
    return {
      director: systemConfig?.companyLegal?.signatories?.director || '',
      chiefAccountant: systemConfig?.companyLegal?.signatories?.chiefAccountant || '',
      treasurer: systemConfig?.companyLegal?.signatories?.treasurer || '',
      preparer: systemConfig?.companyLegal?.signatories?.preparer || userProfile?.full_name || '',
      storeManager: systemConfig?.companyLegal?.signatories?.storeManager || '',
    };
  }, [systemConfig, userProfile]);

  // Phân quyền chuyên biệt: Nhân viên Kinh doanh (SALES) mặc định lọc chỉ cho in Mẫu 13 BBĐCCN
  useEffect(() => {
    if (userProfile?.role_code === 'SALES' && selectedType !== 'BBDCCN') {
      setSelectedType('BBDCCN');
    }
  }, [userProfile?.role_code, selectedType]);

  const filteredVoucherTypes = useMemo(() => {
    if (userProfile?.role_code === 'SALES') {
      return VOUCHER_TYPES.filter((vt) => vt.id === 'BBDCCN');
    }
    return VOUCHER_TYPES;
  }, [userProfile?.role_code]);

  // Bộ lọc chuyên biệt cho Mẫu 13 (Biên bản đối chiếu công nợ BBĐCCN)
  const [selectedB2BCustId, setSelectedB2BCustId] = useState('');
  const [reconcileFromDate, setReconcileFromDate] = useState(() => `${getCurrentMonthVN()}-01`);
  const [reconcileToDate, setReconcileToDate] = useState(() => getLastDayOfMonth(getCurrentMonthVN()));

  // Dữ liệu điền mẫu linh hoạt cho 12 biểu mẫu còn lại (Supabase mode: sạch hoàn toàn, không gán cứng tên/số liệu mẫu)
  const [form, setForm] = useState(() => {
    const todayIso = getTodayVN();
    const curYear = todayIso.slice(0, 4);
    if (isSupabaseMode()) {
      return {
        voucher_date: todayIso,
        book_no: `01/${curYear}`,
        debit_acc: '1111',
        credit_acc: '131',
        person_name: '',
        department: '',
        station_code: '',
        reason: '',
        amount: 0,
        attached_docs: '',
        payment_method: 'CASH',
        bank_account_name: '',
        bank_account_no: '',
        bank_name: '',
        prev_advance_debt: 0,
        advance_due_date: todayIso,
        actual_spent: 0,
        supplier_or_receiver: '',
        contract_ref: '',
        invoice_ref: '',
        warehouse_location: '',
        fuel_item_name: '',
        fuel_code: '',
        quantity_liters: 0,
        discount_per_liter: 0,
        unit_price: 0,
        handover_from: '',
        handover_to: '',
        staff_dob: '',
        staff_cccd: '',
        staff_cccd_date: '',
        staff_cccd_place: '',
      };
    }
    return {
      voucher_date: '2026-11-16',
      book_no: '01/2026',
      debit_acc: '1111',
      credit_acc: '131',
      person_name: 'Đại diện khách hàng',
      department: 'Cửa Hàng Xăng Dầu Số 01',
      station_code: 'CH01',
      reason: 'Thu tiền thanh toán công nợ xăng dầu / Chi phí hoạt động trạm',
      amount: 4500000,
      attached_docs: '02',
      payment_method: 'CASH', // CASH | BANK
      bank_account_name: 'CÔNG TY TNHH VẬN TẢI XĂNG DẦU MIỀN NAM',
      bank_account_no: '0071001234567',
      bank_name: 'Vietcombank - CN TP.HCM',
      prev_advance_debt: 0,
      advance_due_date: '2026-11-21',
      actual_spent: 1850000,
      supplier_or_receiver: 'CÔNG TY CP THƯƠNG MẠI - DỊCH VỤ - NĂNG LƯỢNG HOÀNG GIA',
      contract_ref: '1710/2025/HĐĐL ngày 17/10/2025',
      invoice_ref: 'HĐĐT số 00048912 ngày 16/11/2026',
      warehouse_location: 'Bồn chứa ngầm số 01 & 02 - Cửa Hàng Xăng Dầu Số 01',
      fuel_item_name: 'Dầu Điêzen 0,05S Mức 2',
      fuel_code: 'DO005',
      quantity_liters: 8000,
      discount_per_liter: 920,
      unit_price: 25900,
      handover_from: 'Đại diện Kế Toán Doanh Nghiệp',
      handover_to: 'Cửa Hàng Trưởng Trạm 01',
      staff_dob: '',
      staff_cccd: '',
      staff_cccd_date: '',
      staff_cccd_place: '',
    };
  });

  const formatVND = (num) =>
    new Intl.NumberFormat('vi-VN').format(Math.round(Number(num || 0)));

  // Danh sách khách hàng B2B (loại trừ nhóm khách lẻ nếu cần)
  const b2bCustomers = useMemo(() => {
    return creditCustomers.filter((c) => !c.is_retail_pool && c.customer_code !== 'KH-LE');
  }, [creditCustomers]);

  const selectedCustomer = useMemo(() => {
    return (
      creditCustomers.find((c) => String(c.id) === String(selectedB2BCustId)) ||
      b2bCustomers[0] ||
      creditCustomers[0] ||
      null
    );
  }, [creditCustomers, b2bCustomers, selectedB2BCustId]);

  // Lọc và tính toán số liệu đối chiếu 3 mục cho BBĐCCN
  const reconciliationData = useMemo(() => {
    if (!selectedCustomer) {
      return {
        openingDebtAtStart: 0,
        pickupTxs: [],
        vehicleGrouped: [],
        periodPickupTotal: 0,
        periodPickupLiters: 0,
        paymentTxs: [],
        periodPaymentTotal: 0,
        closingDebt: 0,
      };
    }

    const cId = String(selectedCustomer.id);
    const allCustTxs = creditTransactions.filter(
      (t) => String(t.customer_id ?? t.b2b_customer_id ?? '') === cId
    );

    // Bút toán trước ngày reconcileFromDate để tính Dư nợ đầu kỳ
    const priorPickups = allCustTxs.filter(
      (t) => t.tx_type === 'FUEL_PICKUP' && t.tx_date < reconcileFromDate
    );
    const priorPayments = allCustTxs.filter(
      (t) => t.tx_type === 'PAYMENT' && t.tx_date < reconcileFromDate
    );
    const priorPickupAmount = priorPickups.reduce(
      (sum, t) => sum + Number(t.exact_invoice_amount || t.amount || 0),
      0
    );
    const priorPaymentAmount = priorPayments.reduce(
      (sum, t) => sum + Number(t.amount || 0),
      0
    );
    const openingDebtAtStart =
      Number(selectedCustomer.opening_debt || 0) + priorPickupAmount - priorPaymentAmount;

    // Giao dịch nhận hàng trong kỳ (tx_date >= reconcileFromDate && tx_date <= reconcileToDate)
    const pickupTxs = allCustTxs
      .filter(
        (t) =>
          t.tx_type === 'FUEL_PICKUP' &&
          t.tx_date >= reconcileFromDate &&
          t.tx_date <= reconcileToDate
      )
      .sort((a, b) => (a.tx_date > b.tx_date ? 1 : a.tx_date < b.tx_date ? -1 : a.id - b.id));

    // Mục I: Gom nhóm theo vehicle_plate
    const plateMap = {};
    pickupTxs.forEach((tx) => {
      const plate = tx.vehicle_plate && tx.vehicle_plate !== '-' ? tx.vehicle_plate : 'Phương tiện chung';
      if (!plateMap[plate]) {
        plateMap[plate] = {
          vehicle_plate: plate,
          fuel_types: new Set(),
          total_liters: 0,
          total_amount: 0,
          tx_count: 0,
        };
      }
      plateMap[plate].fuel_types.add(getFuelLabel(tx.fuel_type));
      plateMap[plate].total_liters += Number(tx.volume_liters || 0);
      plateMap[plate].total_amount += Number(tx.exact_invoice_amount || tx.amount || 0);
      plateMap[plate].tx_count += 1;
    });

    const vehicleGrouped = Object.values(plateMap).map((item) => ({
      ...item,
      fuel_label: Array.from(item.fuel_types).join(', '),
    }));

    const periodPickupTotal = pickupTxs.reduce(
      (sum, t) => sum + Number(t.exact_invoice_amount || t.amount || 0),
      0
    );
    const periodPickupLiters = pickupTxs.reduce(
      (sum, t) => sum + Number(t.volume_liters || 0),
      0
    );

    // Giao dịch thanh toán trong kỳ (tx_date >= reconcileFromDate && tx_date <= reconcileToDate)
    const rawPaymentTxs = allCustTxs
      .filter(
        (t) =>
          t.tx_type === 'PAYMENT' &&
          t.tx_date >= reconcileFromDate &&
          t.tx_date <= reconcileToDate
      )
      .sort((a, b) => (a.tx_date > b.tx_date ? 1 : a.tx_date < b.tx_date ? -1 : a.id - b.id));

    // Phân loại: Giao dịch Chiết khấu thương mại sản lượng B2B (TK 5211)
    const discountTxs = allCustTxs.filter(
      (t) =>
        (t.tx_type === 'DISCOUNT' ||
          (t.voucher_code || '').startsWith('CK-5211') ||
          (t.note || '').includes('Chiết khấu') ||
          (t.tx_type === 'PAYMENT' && Number(t.amount || 0) < 0)) &&
        t.tx_date >= reconcileFromDate &&
        t.tx_date <= reconcileToDate
    );
    const periodDiscountTotal = discountTxs.reduce(
      (sum, t) => sum + Math.abs(Number(t.amount || 0)),
      0
    );

    // Giao dịch thanh toán thực tế (bỏ các dòng chiết khấu âm)
    const paymentTxs = rawPaymentTxs.filter((t) => !discountTxs.includes(t) && Number(t.amount || 0) > 0);

    const periodPaymentTotal = paymentTxs.reduce(
      (sum, t) => sum + Number(t.amount || 0),
      0
    );

    // Mục III: Dư nợ cuối kỳ = Dư nợ đầu kỳ + Phát sinh mua xăng dầu - Đã thanh toán - Chiết khấu thương mại 5211
    const closingDebt = openingDebtAtStart + periodPickupTotal - periodPaymentTotal - periodDiscountTotal;

    return {
      openingDebtAtStart,
      pickupTxs,
      vehicleGrouped,
      periodPickupTotal,
      periodPickupLiters,
      paymentTxs,
      periodPaymentTotal,
      discountTxs,
      periodDiscountTotal,
      closingDebt,
    };
  }, [selectedCustomer, creditTransactions, reconcileFromDate, reconcileToDate]);

  // Xem trước số thứ tự tiếp theo sẽ được cấp khi bấm Chốt Phiếu
  const nextPreviewNumber = useMemo(() => {
    const nextSeq = Number(voucherCounters[selectedType] || 0) + 1;
    const seq4 = String(nextSeq).padStart(4, '0');
    const seq3 = String(nextSeq).padStart(3, '0');
    const seq2 = String(nextSeq).padStart(2, '0');
    const dParts = (form.voucher_date || '2026-11-16').split('-');
    const yyyy = dParts[0] || '2026';
    const yy = yyyy.slice(-2);
    const mm = dParts[1] || '11';
    const dd = dParts[2] || '16';

    if (selectedType === 'DDH') return `${dd}${mm}-${yyyy}/HĐĐL/HS-${seq3}`;
    if (selectedType === 'BBBG') return `${seq2}/${yyyy}/BBBG-VC`;
    if (selectedType === 'CKBM') return `${seq2}/${yyyy}/CKBM`;
    if (selectedType === 'BBGC') return `BBGC-${form.station_code}-${yy}${mm}-${seq4}`;
    if (selectedType === 'BBDCCN') return `BBDCCN-${yyyy}${mm}-${seq3}`;
    return `${selectedType}-${yy}${mm}-${seq4}`;
  }, [voucherCounters, selectedType, form.voucher_date, form.station_code]);

  const activeIssuedVoucher = useMemo(() => {
    if (selectedType === 'BBDCCN' && selectedCustomer) {
      return (
        issuedVouchers.find(
          (v) =>
            v.voucherType === 'BBDCCN' &&
            Number(v.data?.customer_id) === Number(selectedCustomer.id)
        ) || null
      );
    }
    return issuedVouchers.find((v) => v.voucherType === selectedType) || null;
  }, [issuedVouchers, selectedType, selectedCustomer]);

  const displayedVoucherNo = activeIssuedVoucher
    ? activeIssuedVoucher.voucherNumber
    : nextPreviewNumber;

  const computedTotalLineAmount = useMemo(() => {
    if (selectedType === 'BBDCCN') {
      return reconciliationData.closingDebt;
    }
    if (['PNK', 'PXK', 'DDH'].includes(selectedType)) {
      return Math.round(Number(form.quantity_liters || 0) * Number(form.unit_price || 0));
    }
    return Math.round(Number(form.amount || 0));
  }, [selectedType, form.quantity_liters, form.unit_price, form.amount, reconciliationData.closingDebt]);

  const isCashOver5MillionWarning =
    ['PC', 'TU', 'DNTT'].includes(selectedType) &&
    form.payment_method === 'CASH' &&
    computedTotalLineAmount >= 5000000;

  // Nạp nhanh dữ liệu thực tế từ các phân hệ có sẵn trên App
  const handleQuickFillFromApp = (sourceType) => {
    if (sourceType === 'SHIFT' && shiftLogs[0]) {
      const sh = shiftLogs[0];
      setForm((prev) => ({
        ...prev,
        voucher_date: sh.shift_date,
        station_code: sh.station_code,
        department: sh.station_name,
        person_name: sh.manager_name,
        amount: sh.egas_revenue,
        reason: `Giao nhận ca & đối chiếu hóa đơn điện tử từng lần bán (${sh.shift_time_label})`,
      }));
    } else if (sourceType === 'BATCH' && inventoryBatches[0]) {
      const b = inventoryBatches[0];
      setForm((prev) => ({
        ...prev,
        voucher_date: b.import_date,
        station_code: b.station_code,
        supplier_or_receiver: b.supplier_name,
        fuel_item_name: b.fuel_type === 'DO_005S' ? 'Dầu Điêzen 0,05S Mức 2' : 'Xăng không chì RON 95-III',
        fuel_code: b.fuel_type,
        quantity_liters: b.volume_liters,
        discount_per_liter: b.discount_per_liter,
        unit_price: b.net_cost_per_liter,
        amount: b.total_cost_amount,
      }));
    } else if (sourceType === 'REQUEST' && allRequests[0]) {
      const r = allRequests[0];
      setForm((prev) => ({
        ...prev,
        person_name: r.requester_name,
        department: r.station_name,
        reason: `${r.title} - ${r.reason}`,
        amount: r.amount,
        payment_method: r.amount >= 5000000 ? 'BANK' : 'CASH',
        bank_account_name: r.beneficiary_info,
      }));
    }
  };

  const handleIssueAndNumberVoucher = async () => {
    if (isCashOver5MillionWarning) {
      notifyUiError(
        'Cảnh báo Quy chế QC-02: Khoản chi/tạm ứng từ 5.000.000 đồng trở lên bắt buộc chọn hình thức Chuyển khoản ngân hàng.'
      );
      return;
    }

    const payload =
      selectedType === 'BBDCCN'
        ? {
            ...form,
            customer_id: selectedCustomer?.id,
            customer_code: selectedCustomer?.customer_code,
            company_name: selectedCustomer?.company_name,
            tax_code: selectedCustomer?.tax_code,
            reconcile_from: reconcileFromDate,
            reconcile_to: reconcileToDate,
            opening_debt: reconciliationData.openingDebtAtStart,
            period_pickup_total: reconciliationData.periodPickupTotal,
            period_payment_total: reconciliationData.periodPaymentTotal,
            closing_debt: reconciliationData.closingDebt,
            totalAmount: reconciliationData.closingDebt,
          }
        : {
            ...form,
            totalAmount: computedTotalLineAmount,
          };

    const created = issueSequentialVoucher(selectedType, payload);
    const issuedNo = created?.voucherNumber || `${selectedType}-${getTodayVN().replace(/-/g, '').slice(2, 6)}-0001`;
    if (isSupabaseMode()) {
      const vaultRes = await upsertVoucherVaultRemote(
        {
          voucher_no: issuedNo,
          voucher_type: selectedType,
          voucher_date: form.voucher_date || getTodayVN(),
          station_id: stations[0]?.station_code || stations[0]?.code || 'VP',
          partner_name:
            selectedType === 'BBDCCN'
              ? selectedCustomer?.company_name || 'Khách hàng B2B'
              : form.person_name || form.supplier_name || form.department || 'Nội bộ công ty',
          partner_tax_code: selectedType === 'BBDCCN' ? selectedCustomer?.tax_code || '' : '',
          partner_address: form.address || '',
          reason: form.reason || VOUCHER_TYPES.find((vt) => vt.id === selectedType)?.title || selectedType,
          debit_account: form.debit_acc || '',
          credit_account: form.credit_acc || '',
          amount: Number(payload.totalAmount || form.amount || 0),
          amount_in_words: numberToVietnameseWords(Number(payload.totalAmount || form.amount || 0)),
          attached_docs_count: Number(form.attached_docs_count || 1),
          attached_docs_note: form.attached_docs_note || 'Biểu mẫu soạn thảo trực tiếp',
          doc_status: 'POSTED',
          created_by: userProfile?.full_name || 'Kế toán viên',
        },
        {
          companyId: userProfile?.company_id || null,
          userProfile,
          stations,
        }
      );
      if (vaultRes?.error) {
        notifyUiError(`Đã cấp số ${issuedNo} nhưng lỗi đồng bộ lên Supabase: ${vaultRes.error}`);
      } else {
        loadUnifiedArchive();
      }
    }
    setIssuedBanner(
      `Đã chốt phiếu, cấp số ${issuedNo} và lưu bền vững vào Kho chứng từ (Supabase).`
    );
    setTimeout(() => setIssuedBanner(''), 6000);
  };

  // -------------------------------------------------------------
  // TẢI KHO CHỨNG TỪ HỢP NHẤT TRỰC TIẾP TỪ SUPABASE (KHÔNG RAM ẢO)
  // -------------------------------------------------------------
  const loadUnifiedArchive = useCallback(async () => {
    if (!isSupabaseMode() || !userProfile?.company_id) return;
    setArchiveLoading(true);
    try {
      const res = await fetchUnifiedDocumentArchive({
        companyId: userProfile.company_id,
        month: vaultMonth || 'ALL',
        stations,
        partners,
      });
      if (res?.error) {
        notifyUiError(`Một phần nguồn chứng từ chưa tải được: ${res.error}`);
      }
      setArchiveDocs(Array.isArray(res?.data) ? res.data : []);
      setArchiveSourceCounts(res?.countsBySource || {});
    } finally {
      setArchiveLoading(false);
    }
  }, [userProfile?.company_id, vaultMonth, stations, partners]);

  useEffect(() => {
    loadUnifiedArchive();
  }, [loadUnifiedArchive]);

  // Nguồn hiển thị chính: Supabase mode đọc trực tiếp từ 6 bảng gốc; local mode đọc voucherVault
  const effectiveArchiveList = useMemo(() => {
    if (isSupabaseMode()) return archiveDocs;
    return (Array.isArray(voucherVault) ? voucherVault : []).map((v) => ({
      ...v,
      archive_id: `local:${v.id || v.voucher_no}`,
      source_table: 'voucher_vault',
      source_label: 'Kho chứng từ',
      print_kind: 'VOUCHER',
      archive_folder:
        ARCHIVE_FOLDERS.find((f) => Array.isArray(f.types) && f.types.includes(String(v.voucher_type || '').toUpperCase()))?.id || 'NVK_M16',
    }));
  }, [archiveDocs, voucherVault]);

  const folderCounts = useMemo(() => {
    const counts = {
      ALL: effectiveArchiveList.length,
      PT: 0,
      PC: 0,
      BC_BN: 0,
      HDM_HDB: 0,
      NK_XK: 0,
      DNTT_TU: 0,
      PROCUREMENT: 0,
      NVK_M16: 0,
      QDDG: 0,
      TT99_DECISION: 1,
    };
    effectiveArchiveList.forEach((doc) => {
      const fId = doc.archive_folder || 'NVK_M16';
      if (counts[fId] !== undefined) counts[fId] += 1;
      else counts.NVK_M16 += 1;
    });
    return counts;
  }, [effectiveArchiveList]);

  const activeFolderConfig = useMemo(() => {
    return VAULT_FOLDERS.find((f) => f.id === activeFolder) || VAULT_FOLDERS[0];
  }, [activeFolder]);

  const folderVouchers = useMemo(() => {
    if (activeFolder === 'TT99_DECISION') return [];
    return effectiveArchiveList
      .filter((v) => {
        if (activeFolder !== 'ALL' && v.archive_folder !== activeFolder) {
          return false;
        }

        if (vaultMonth && v.voucher_date && !String(v.voucher_date).startsWith(vaultMonth)) {
          return false;
        }

        if (vaultStation !== 'ALL') {
          const stRef = String(v.station_id || '').toUpperCase();
          const stFilter = String(vaultStation || '').toUpperCase();
          if (stRef !== stFilter && String(v.station_uuid || '') !== vaultStation) {
            return false;
          }
        }

        if (vaultSearch.trim()) {
          const q = vaultSearch.toLowerCase();
          const matchNo = (v.voucher_no || '').toLowerCase().includes(q);
          const matchPartner = (v.partner_name || '').toLowerCase().includes(q);
          const matchReason = (v.reason || '').toLowerCase().includes(q);
          const matchSource = (v.source_label || '').toLowerCase().includes(q);
          if (!matchNo && !matchPartner && !matchReason && !matchSource) return false;
        }

        return true;
      })
      .sort(
        (a, b) =>
          String(b.voucher_date || '').localeCompare(String(a.voucher_date || '')) ||
          String(b.voucher_no || '').localeCompare(String(a.voucher_no || ''))
      );
  }, [effectiveArchiveList, activeFolder, vaultMonth, vaultStation, vaultSearch]);

  const handleOpenArchiveDocument = (doc) => {
    if (!doc) return;
    const matchedStation = stations.find(
      (s) =>
        String(s.id) === String(doc.station_uuid || '') ||
        String(s.station_code || s.code || '').toUpperCase() === String(doc.station_id || '').toUpperCase()
    );
    const stationName = matchedStation?.station_name || matchedStation?.name || '';

    if (doc.print_kind === 'PROCUREMENT_PO' && doc.raw_record) {
      setProcurementPrintState({ docType: 'ORDER', record: doc.raw_record, stationName });
      return;
    }
    if (doc.print_kind === 'PROCUREMENT_REQ' && doc.raw_record) {
      setProcurementPrintState({ docType: 'REQUISITION', record: doc.raw_record, stationName });
      return;
    }
    if (doc.print_kind === 'PROCUREMENT_DNTT' && doc.raw_record) {
      setProcurementPrintState({ docType: 'PAYMENT_REQUEST', record: doc.raw_record, stationName });
      return;
    }
    setPreviewVoucherData(doc);
    setPreviewVoucherNo(doc.voucher_no);
  };

  const handleOpenPriceNoticeFile = async (path) => {
    if (!path) return;
    const res = await getPriceNoticeSignedUrl(path, 300);
    if (res?.signedUrl) {
      window.open(res.signedUrl, '_blank', 'noopener,noreferrer');
    } else {
      notifyUiError(res?.error || 'Không thể tạo liên kết tải công văn điều hành giá.');
    }
  };

  const handleOpenNewVoucherModal = (defaultType = null) => {
    const fallbackType = activeFolder === 'ALL' || activeFolder === 'TT99_DECISION' || activeFolder === 'QDDG'
      ? 'PT'
      : activeFolderConfig.types?.[0] || 'PT';
    const type = defaultType || (['HDM', 'HDB', 'DDH', 'DXMH'].includes(fallbackType) ? 'PT' : fallbackType);
    const todayStr = getTodayVN();
    const autoNo = generateVoucherNo ? generateVoucherNo(type, todayStr) : `${type}-${todayStr.slice(2, 4)}${todayStr.slice(5, 7)}-0001`;

    let defDebit = '1111';
    let defCredit = '131-KL';
    if (type === 'PC') { defDebit = '331'; defCredit = '1111'; }
    else if (type === 'BC') { defDebit = '1121'; defCredit = '131'; }
    else if (type === 'BN') { defDebit = '331'; defCredit = '1121'; }
    else if (type === 'NK' || type === 'PNK') { defDebit = '1561'; defCredit = '331'; }
    else if (type === 'XK' || type === 'PXK') { defDebit = '632'; defCredit = '1561'; }
    else if (type === 'PKT' || type === 'NVK') { defDebit = '642'; defCredit = '1111'; }

    setNewVoucherForm({
      voucher_type: type,
      voucher_date: todayStr,
      station_id: stations[0]?.station_code || stations[0]?.code || 'VP',
      voucher_no: autoNo,
      partner_name: '',
      partner_address: '',
      partner_tax_code: '',
      reason: '',
      debit_account: defDebit,
      credit_account: defCredit,
      amount: '',
      attached_docs_count: 1,
      attached_docs_note: '',
      attached_image_urls: [],
      approvedExceptionRef: '',
      exceptionReason: '',
    });
    setIsNewVoucherModalOpen(true);
  };

  const handleSaveNewVoucher = async (e) => {
    e.preventDefault();
    const numAmount = Number(newVoucherForm.amount || 0);
    if (numAmount <= 0) {
      notifyUiError('Vui lòng nhập số tiền hợp lệ (> 0 đ).');
      return;
    }
    if (!newVoucherForm.partner_name.trim()) {
      notifyUiError('Vui lòng nhập tên đối tác / người giao dịch.');
      return;
    }
    if (!newVoucherForm.reason.trim()) {
      notifyUiError('Vui lòng nhập lý do / nội dung chứng từ.');
      return;
    }

    const isOverCashLimit =
      newVoucherForm.voucher_type === 'PC' &&
      String(newVoucherForm.credit_account || '').startsWith('111') &&
      numAmount >= 5000000;

    if (isOverCashLimit) {
      const hasExceptionRef = String(newVoucherForm.approvedExceptionRef || '').trim().length >= 4;
      const hasExceptionReason = String(newVoucherForm.exceptionReason || '').trim().length >= 10;
      if (!hasExceptionRef || !hasExceptionReason) {
        notifyUiError(
          'Chặn ghi sổ (Quy chế QC-02 & NĐ 181/2025): Khoản chi tiền mặt từ 5.000.000 đ trở lên bắt buộc thanh toán qua ngân hàng. Nếu là trường hợp ngoại lệ, bắt buộc nhập Mã hồ sơ ngoại lệ đã được Giám đốc phê duyệt (>= 4 ký tự) và Lý do bắt buộc (>= 10 ký tự).'
        );
        return;
      }
    }

    let uploadedPaths = [];
    if (pendingVoucherFiles.length > 0 && isSupabaseMode()) {
      setUploadingAttachments(true);
      try {
        const upRes = await uploadVoucherAttachments({
          files: pendingVoucherFiles,
          companyId: userProfile?.company_id,
          stationSegment: newVoucherForm.station_id || 'VP',
          folder: 'vouchers',
          compressImage: true,
        });
        if (upRes.error) {
          notifyUiError(`Lỗi tải tệp đính kèm lên Private Storage: ${upRes.error}`);
          return;
        }
        uploadedPaths = upRes.paths || [];
      } finally {
        setUploadingAttachments(false);
      }
    }

    const payload = {
      ...newVoucherForm,
      attachment_paths: [...(newVoucherForm.attachment_paths || []), ...uploadedPaths],
      attached_image_urls: [...(newVoucherForm.attached_image_urls || []), ...uploadedPaths],
      amount: numAmount,
      amount_in_words: numberToVietnameseWords(numAmount),
      doc_status: 'POSTED',
      created_by: userProfile?.full_name || 'Kế toán viên',
      created_at: new Date().toISOString(),
    };

    const saveRes = await saveVoucherToVault(payload, userProfile);
    if (saveRes?.success === false || saveRes?.error) {
      notifyUiError(saveRes?.message || saveRes?.error || 'Không thể lưu chứng từ lên Supabase.');
      return;
    }
    setPendingVoucherFiles([]);
    setIsNewVoucherModalOpen(false);
    await loadUnifiedArchive();
    setIssuedBanner(`Đã lưu bền vững chứng từ ${payload.voucher_no} vào Kho chứng từ (Supabase).`);
    setTimeout(() => setIssuedBanner(''), 5000);
  };

  const handleImageUpload = (e) => {
    const selected = Array.from(e.target.files || []);
    e.target.value = '';
    if (selected.length === 0) return;
    const oversized = selected.find((f) => f.size > 20 * 1024 * 1024);
    if (oversized) {
      notifyUiError(`Tệp "${oversized.name}" vượt quá giới hạn tối đa 20 MB.`);
      return;
    }
    setPendingVoucherFiles((prev) => [...prev, ...selected]);
  };

  const handleRenumberMonth = () => {
    if (activeFolder === 'TT99_DECISION') return;
    const primaryType = activeFolderConfig.types[0];
    setConfirmDialog({
      title: 'Đánh lại số chứng từ trong tháng',
      message: `Xác nhận đánh lại số chứng từ cho nhóm ${activeFolderConfig.name} trong kỳ tháng ${vaultMonth}? Các số chứng từ sẽ được sắp xếp theo thứ tự ngày tăng dần dạng [LOẠI]-[YYMM]-[STT 4 số].`,
      tone: 'primary',
      confirmLabel: 'Xác nhận đánh số',
      onConfirm: () => {
        setConfirmDialog(null);
        renumberVouchersInMonth(primaryType, vaultMonth, userProfile);
        setIssuedBanner(`Đã đánh lại số thứ tự thành công cho toàn bộ chứng từ nhóm ${activeFolderConfig.name} tháng ${vaultMonth}.`);
        setTimeout(() => setIssuedBanner(''), 5000);
      },
    });
  };

  const handleBatchPrint = () => {
    const legalGuard = validatePrintDocumentReadiness({
      companyLegal,
      requireAccounts: false,
    });
    if (!legalGuard.allowed) {
      notifyUiError(legalGuard.message);
      return;
    }
    if (activeFolder === 'TT99_DECISION') {
      window.print();
      return;
    }
    if (folderVouchers.length === 0) {
      notifyUiError(`Không có chứng từ nào trong tệp ${activeFolderConfig.name}${vaultMonth ? ` thuộc tháng ${vaultMonth}` : ''} để in.`);
      return;
    }
    const invalidVoucher = folderVouchers.find((v) => {
      const vt = String(v?.voucher_type || '').toUpperCase();
      if (['M16', 'QDDG', 'BBGC', 'BBKK', 'DDH', 'DXMH', 'DNTT', 'TU', 'QTTU', 'BBBG', 'CKBM', 'BBDCCN'].includes(vt)) return false;
      const g = validatePrintDocumentReadiness({
        companyLegal,
        debitAccount: v?.debit_account || v?.lines?.[0]?.debit_account || '',
        creditAccount: v?.credit_account || v?.lines?.[0]?.credit_account || '',
        requireAccounts: true,
      });
      return !g.allowed;
    });
    if (invalidVoucher) {
      notifyUiError(`Chặn in hàng loạt: Chứng từ ${invalidVoucher.voucher_no || invalidVoucher.id} thiếu Tài khoản Nợ/Có.`);
      return;
    }
    setBatchPrintMode(true);
    setTimeout(() => {
      window.print();
      setBatchPrintMode(false);
    }, 400);
  };

  const [yearStr, monthStr, dayStr] = (form.voucher_date || '2026-11-16').split('-');
  const [fromY, fromM, fromD] = (reconcileFromDate || '2026-11-01').split('-');
  const [toY, toM, toD] = (reconcileToDate || '2026-11-30').split('-');

  return (
    <div className="space-y-4">
      {/* CSS Chuyên Dụng Khi In Khổ A4 Chuẩn Nghị định 30/2020/NĐ-CP & TT 99/2025/TT-BTC */}
      <style>{`
        @page {
          size: A4 portrait;
          margin: 15mm 15mm 15mm 20mm;
        }
        @media print {
          body {
            visibility: hidden;
            background: #ffffff !important;
          }
          #printable-voucher-sheet,
          #printable-voucher-sheet *,
          #batch-printable-container,
          #batch-printable-container *,
          #tt99-decision-printable,
          #tt99-decision-printable * {
            visibility: visible;
            font-family: 'Times New Roman', Times, 'Tinos', 'Noto Serif', serif !important;
            color: #000000 !important;
            border-color: #000000 !important;
            letter-spacing: 0 !important;
            word-spacing: normal !important;
            font-variant-ligatures: normal !important;
            text-rendering: auto !important;
            -webkit-font-smoothing: antialiased !important;
            -moz-osx-font-smoothing: grayscale !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          #printable-voucher-sheet,
          #batch-printable-container,
          #tt99-decision-printable {
            position: absolute;
            left: 0;
            top: 0;
            width: 100%;
            padding: 0 !important;
            margin: 0 !important;
            background: #ffffff !important;
            box-shadow: none !important;
            border: none !important;
          }
          .print-voucher-page {
            page-break-after: always !important;
            break-after: page !important;
            margin-bottom: 20mm;
          }
          #printable-voucher-sheet thead,
          #batch-printable-container thead {
            display: table-header-group !important;
          }
          #printable-voucher-sheet tr,
          #printable-voucher-sheet .signature-block,
          #batch-printable-container tr,
          #batch-printable-container .signature-block,
          #tt99-decision-printable tr,
          #tt99-decision-printable .signature-block {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
          .no-print {
            display: none !important;
          }
        }
      `}</style>

      {/* Header Chuẩn Industrial Flat */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 print:hidden">
        <h1 className="text-[22px] leading-[30px] font-bold tracking-[-0.02em] text-[var(--ink)]">
          Biểu mẫu & Chứng từ
        </h1>

        <div className="soft-segmented">
          <button
            type="button"
            onClick={() => setActiveMainView('VAULT')}
            className={`soft-segmented-btn ${activeMainView === 'VAULT' ? 'active' : ''}`}
          >
            <i className="ph ph-folder-open"></i>
            <span>Kho chứng từ</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveMainView('TEMPLATES')}
            className={`soft-segmented-btn ${activeMainView === 'TEMPLATES' ? 'active' : ''}`}
          >
            <i className="ph ph-pencil-simple"></i>
            <span>Soạn thảo mẫu</span>
          </button>
        </div>
      </div>

      {uiErrorBanner && (
        <div className="px-4 py-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-xs font-medium text-[var(--flame)] flex items-center justify-between gap-2 print:hidden">
          <div className="flex items-center gap-2">
            <i className="ph ph-warning-circle text-base shrink-0"></i>
            <span>{uiErrorBanner}</span>
          </div>
          <button type="button" onClick={() => setUiErrorBanner('')} className="cursor-pointer">
            <i className="ph ph-x text-sm"></i>
          </button>
        </div>
      )}

      {issuedBanner && (
        <div className="px-4 py-3 rounded-[var(--radius-md)] bg-[var(--ok-soft)] border border-[var(--ok)]/25 text-xs font-medium text-[var(--ok)] print:hidden">
          {issuedBanner}
        </div>
      )}

      {isCashOver5MillionWarning && (
        <div className="px-4 py-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-xs font-medium text-[var(--flame)] print:hidden">
          Cảnh báo Quy chế QC-02: Khoản tiền mặt từ 5.000.000 đồng trở lên không được lập Phiếu chi / Tạm ứng tiền mặt. Vui lòng chuyển sang hình thức Chuyển khoản ngân hàng.
        </div>
      )}

      {/* CHẾ ĐỘ 1: KHO HỒ SƠ CHỨNG TỪ THEO 7 TỆP (VAULT) */}
      {activeMainView === 'VAULT' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 print:block">
          {/* Cột Trái (3/12): 7 Tệp Hồ Sơ Kế Toán TT99 */}
          <div className="lg:col-span-3 space-y-3 print:hidden">
            <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] p-3 border border-[var(--line)] space-y-1">
              <div className="px-3 py-2 text-[11px] font-semibold text-[var(--mute)] flex items-center justify-between">
                <span>Kho chứng từ tập trung (Supabase)</span>
                {archiveLoading && <span className="text-[10px] text-[var(--teal)]">Đang tải...</span>}
              </div>
              {VAULT_FOLDERS.map((f) => {
                const count = folderCounts[f.id] || 0;
                const isActive = activeFolder === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setActiveFolder(f.id)}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-[var(--radius-md)] text-xs transition-colors text-left cursor-pointer ${
                      isActive
                        ? 'bg-[var(--teal-soft)] text-[var(--teal)] font-semibold'
                        : 'text-[var(--ink-2)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink)] font-medium'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <i className={`ph ${f.icon} text-base shrink-0 ${isActive ? 'text-[var(--teal)]' : 'text-[var(--mute)]'}`}></i>
                      <span className="truncate">{f.name}</span>
                    </div>
                    <Badge tone={isActive ? 'teal' : 'neutral'} variant={isActive ? 'soft' : 'outline'}>
                      {f.id === 'TT99_DECISION' ? 'Pháp lý' : count}
                    </Badge>
                  </button>
                );
              })}
            </div>

            {/* Thẻ thông tin tra cứu nhanh */}
            <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] p-4 border border-[var(--line)] text-xs space-y-2">
              <div className="font-semibold text-[var(--ink)] flex items-center gap-1.5">
                <i className="ph ph-database text-[var(--teal)]"></i>
                <span>Lưu trữ đồng bộ 100% Supabase</span>
              </div>
              <p className="text-[11px] text-[var(--ink-2)] leading-relaxed">
                Tự động gom toàn bộ chứng từ đã hạch toán (<code className="erp-mono">PT/PC/BC/BN/HDM/HDB/PNK/PXK</code>), Đề nghị thanh toán, Đề xuất mua hàng, Đơn đặt hàng và QĐ Điều hành giá để tra cứu & in A4 tập trung.
              </p>
              {isSupabaseMode() && (
                <div className="pt-1.5 border-t border-[var(--line)] text-[11px] text-[var(--mute)] flex flex-wrap gap-x-3 gap-y-1">
                  <span>Sổ KT: <b className="text-[var(--ink)]">{archiveSourceCounts.vouchers || 0}</b></span>
                  <span>ĐNTT: <b className="text-[var(--ink)]">{archiveSourceCounts.requests || 0}</b></span>
                  <span>ĐĐH/ĐX: <b className="text-[var(--ink)]">{(archiveSourceCounts.fuel_purchase_orders || 0) + (archiveSourceCounts.fuel_purchase_requisitions || 0)}</b></span>
                  <span>Giá: <b className="text-[var(--ink)]">{archiveSourceCounts.price_adjustments || 0}</b></span>
                </div>
              )}
            </div>
          </div>

          {/* Cột Phải (9/12): Danh sách chứng từ theo tệp & thao tác / Quyết định TT99 */}
          <div className="lg:col-span-9 space-y-4">
            {activeFolder === 'TT99_DECISION' ? (
              /* Toàn văn Quyết định hành chính ban hành hệ thống biểu mẫu TT99 */
              <div id="tt99-decision-printable" className="bg-[var(--surface)] rounded-[var(--radius-lg)] p-6 sm:p-8 border border-[var(--line)] text-slate-900 space-y-6">
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pb-4 border-b border-[var(--line)] print:hidden">
                  <div className="text-xs text-[var(--ink-2)] font-medium">
                    Văn bản pháp lý nội bộ lưu trữ theo quy chế quản trị tài chính doanh nghiệp
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      const guard = validatePrintDocumentReadiness({ companyLegal, requireAccounts: false });
                      if (!guard.allowed) {
                        notifyUiError(guard.message);
                        return;
                      }
                      if (!tt99DecisionMeta.valid) {
                        notifyUiError(tt99DecisionMeta.message);
                        return;
                      }
                      window.print();
                    }}
                  >
                    <i className="ph ph-printer"></i>
                    <span>In quyết định (A4)</span>
                  </Button>
                </div>

                {!tt99DecisionMeta.valid && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold print:hidden">
                    {tt99DecisionMeta.message}
                  </div>
                )}

                {/* Văn bản Quyết định A4 chuẩn Nghị định 30/2020/NĐ-CP */}
                <div className="legal-a4-doc space-y-5 max-w-3xl mx-auto text-[12.5pt] leading-[1.45] text-black">
                  <div className="flex justify-between items-start gap-4 text-center break-inside-avoid">
                    <div className="flex-1 min-w-0 pr-2">
                      <p className="font-bold uppercase text-[11pt] leading-[1.3]">
                        {companyLegal.companyName || 'CHƯA CẤU HÌNH PHÁP NHÂN'}
                      </p>
                      <div className="w-36 border-b border-black mx-auto mt-1 mb-1.5" />
                      <p className="text-[10pt]">MST: <b>{companyLegal.taxCode || 'Chưa cấu hình'}</b></p>
                      <p className="mt-1 text-[10.5pt]">
                        Số: <b>{tt99DecisionMeta.valid ? tt99DecisionMeta.decisionNo : 'Chưa cấu hình (thiếu mã viết tắt / MST)'}</b>
                      </p>
                    </div>
                    <div className="shrink-0 text-center" style={{ minWidth: '82mm' }}>
                      <p className="legal-motto-title text-[10.5pt]">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</p>
                      <p className="legal-motto-sub text-[11.5pt] mt-0.5">Độc lập - Tự do - Hạnh phúc</p>
                      <p className="italic text-[11pt] mt-2 whitespace-nowrap">TP. Hồ Chí Minh, ngày 02 tháng 01 năm 2026</p>
                    </div>
                  </div>

                  <div className="text-center pt-2">
                    <h2 className="text-[15.5pt] font-bold uppercase">QUYẾT ĐỊNH</h2>
                    <p className="text-[12pt] font-bold mt-1">
                      Về việc Ban hành Hệ thống Biểu mẫu Chứng từ và Sổ Kế toán Doanh nghiệp
                    </p>
                    <div className="w-40 border-b border-black mx-auto mt-1.5 mb-1.5" />
                    <p className="text-[11pt] italic">
                      (Áp dụng theo Luật Kế toán 2015, Nghị định 70/2025/NĐ-CP và Thông tư 99/2025/TT-BTC)
                    </p>
                  </div>

                  <div className="text-[12pt] italic space-y-1.5 text-justify">
                    <p>- Căn cứ Luật Doanh nghiệp số 59/2020/QH14 được Quốc hội thông qua ngày 17/06/2020;</p>
                    <p>- Căn cứ Luật Kế toán số 88/2015/QH13 được Quốc hội thông qua ngày 20/11/2015;</p>
                    <p>- Căn cứ Nghị định số 70/2025/NĐ-CP của Chính phủ quy định về quản lý hóa đơn điện tử kết nối trụ bơm xăng dầu;</p>
                    <p>- Căn cứ Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính hướng dẫn Chế độ Kế toán Doanh nghiệp;</p>
                    <p>- Căn cứ Điều lệ tổ chức và Quy chế quản lý tài chính nội bộ (QC-02) của {companyLegal.companyName};</p>
                    <p>- Xét đề nghị của Kế toán trưởng Công ty,</p>
                  </div>

                  <div className="pt-1">
                    <p className="text-center font-bold text-[12.5pt] uppercase mb-3">QUYẾT ĐỊNH:</p>
                    <div className="space-y-3.5 text-justify text-[12pt]">
                      <p>
                        <b>Điều 1.</b> Ban hành kèm theo Quyết định này Hệ thống 13 biểu mẫu chứng từ kế toán tiêu chuẩn (Phụ lục I) và Danh mục 7 cuốn Sổ Kế toán chính thức (Phụ lục II) áp dụng thống nhất tại Trụ sở chính và tất cả Cửa hàng bán lẻ xăng dầu trực thuộc {companyLegal.companyName}.
                      </p>
                      <p>
                        <b>Điều 2. Quy định về lập, kiểm soát và lưu trữ chứng từ:</b>
                        <br />
                        1. Toàn bộ chứng từ phát sinh phải được lập kịp thời, chính xác và đầy đủ 7 yếu tố quy định tại Điều 16 Luật Kế toán 2015.
                        <br />
                        2. Quy tắc đánh số chứng từ: Tự động tăng dần theo tháng theo cú pháp <b>[LOẠI]-[YYMM]-[STT 4 số]</b>. Không được ngắt quãng hoặc xóa bỏ số chứng từ đã ghi sổ.
                        <br />
                        3. Thực hiện nghiêm ngặt Quy chế QC-02: Mọi khoản chi/tạm ứng tiền mặt từ 5.000.000 đồng trở lên bắt buộc thực hiện qua Chuyển khoản ngân hàng.
                      </p>
                      <p>
                        <b>Điều 3. Hiệu lực thi hành:</b>
                        <br />
                        Quyết định này có hiệu lực thi hành kể từ ngày 01 tháng 01 năm 2026. Kế toán trưởng, Giám đốc tài chính, Cửa hàng trưởng các Trạm xăng dầu trực thuộc và toàn thể cán bộ nhân viên có liên quan chịu trách nhiệm thi hành Quyết định này./.
                      </p>
                    </div>
                  </div>

                  {/* Khối chữ ký chừa khoảng trống ký sống & đóng dấu thực tế */}
                  <div className="signature-block pt-6 grid grid-cols-2 text-[11.5pt] break-inside-avoid">
                    <div className="text-[10.5pt]">
                      <p className="font-bold italic">Nơi nhận:</p>
                      <p>- Như Điều 3;</p>
                      <p>- Ban Kiểm soát Công ty;</p>
                      <p>- Lưu: VT, KT.</p>
                    </div>
                    <div className="text-center">
                      <p className="font-bold uppercase">GIÁM ĐỐC</p>
                      <p className="italic text-[10pt]">(Ký, ghi rõ họ tên và đóng dấu)</p>
                      <div className="h-24" />
                    </div>
                  </div>

                  {/* Phụ lục I & II vắn tắt */}
                  <div className="pt-5 border-t border-black text-[10.5pt] space-y-2.5">
                    <p className="font-bold uppercase">Phụ lục I: Danh mục 13 Biểu mẫu chứng từ kế toán tiêu chuẩn</p>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-[10pt]">
                      <div>1. Phiếu Thu (Mẫu 01-TT)</div>
                      <div>2. Phiếu Chi (Mẫu 02-TT)</div>
                      <div>3. Giấy đề nghị tạm ứng (03-TT)</div>
                      <div>4. Giấy thanh toán tạm ứng (04-TT)</div>
                      <div>5. Giấy đề nghị thanh toán (05-TT)</div>
                      <div>6. Phiếu nhập kho (01-VT)</div>
                      <div>7. Phiếu xuất kho (02-VT)</div>
                      <div>8. Biên bản kiểm kê hàng hóa (05-VT)</div>
                      <div>9. Biên bản giao ca đo bồn (BM-CHXD)</div>
                      <div>10. Đơn đặt hàng đầu mối (ĐĐH)</div>
                      <div>11. Bàn giao trách nhiệm (BBBG)</div>
                      <div>12. Cam kết bảo mật (CKBM)</div>
                      <div>13. Đối chiếu công nợ (BBĐCCN)</div>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              /* Danh sách chứng từ trong tệp đang chọn */
              <div className="space-y-4">
                {/* Thanh lọc & Nút tác vụ (Filter Bar) */}
                <div className="bg-white rounded-2xl px-5 py-3.5 border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1.5 rounded-xl border border-slate-200/60 text-xs">
                      <span className="text-slate-500 font-medium">Kỳ tháng:</span>
                      <input
                        type="month"
                        value={vaultMonth}
                        onChange={(e) => setVaultMonth(e.target.value)}
                        className="bg-transparent font-bold text-slate-800 outline-none"
                      />
                      {vaultMonth ? (
                        <button
                          type="button"
                          onClick={() => setVaultMonth('')}
                          className="ml-1 px-1.5 py-0.5 rounded bg-slate-200/80 hover:bg-slate-300 text-[10px] font-semibold text-slate-700 cursor-pointer"
                          title="Hiển thị toàn bộ các tháng"
                        >
                          Tất cả
                        </button>
                      ) : (
                        <span className="text-[11px] font-semibold text-[var(--teal)]">Tất cả kỳ</span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1.5 rounded-xl border border-slate-200/60 text-xs">
                      <span className="text-slate-500 font-medium">Cửa hàng:</span>
                      <select
                        value={vaultStation}
                        onChange={(e) => setVaultStation(e.target.value)}
                        className="bg-transparent font-bold text-slate-800 outline-none"
                      >
                        <option value="ALL">Toàn bộ chi nhánh</option>
                        {stations.map((s) => {
                          const stCode = s.station_code || s.code || s.id;
                          return (
                            <option key={s.id || stCode} value={stCode}>
                              {stCode} - {s.station_name || s.name}
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <div className="relative">
                      <i className="ph ph-magnifying-glass absolute left-2.5 top-2 text-slate-400 text-xs"></i>
                      <input
                        type="text"
                        placeholder="Tìm số CT, đối tác, lý do..."
                        value={vaultSearch}
                        onChange={(e) => setVaultSearch(e.target.value)}
                        className="pl-7 pr-3 py-1.5 bg-slate-50 rounded-xl border border-slate-200/60 text-xs text-slate-800 placeholder-slate-400 outline-none w-48 sm:w-56 focus:border-brand-500"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={loadUnifiedArchive}
                      disabled={archiveLoading}
                      className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-[var(--radius-md)] text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-60"
                      title="Tải lại toàn bộ chứng từ mới nhất từ Supabase"
                    >
                      <i className={`ph ph-arrows-clockwise ${archiveLoading ? 'animate-spin' : ''}`}></i> Làm mới
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenNewVoucherModal()}
                      className="px-3 py-1.5 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer"
                    >
                      <i className="ph ph-plus-circle"></i> Lập phiếu mới
                    </button>
                    {activeFolder !== 'ALL' && !['HDM_HDB', 'DNTT_TU', 'PROCUREMENT', 'QDDG'].includes(activeFolder) && vaultMonth && (
                      <button
                        type="button"
                        onClick={handleRenumberMonth}
                        className="px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200/80 rounded-[var(--radius-md)] text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer"
                        title="Đánh lại số chứng từ trong kỳ tháng theo thứ tự ngày tăng dần"
                      >
                        <i className="ph ph-arrows-clockwise"></i> Đánh lại số tháng
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleBatchPrint}
                      className="px-3 py-1.5 bg-[#0D9488] hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer"
                    >
                      <i className="ph ph-printer"></i> In cả tệp ({folderVouchers.length})
                    </button>
                  </div>
                </div>

                {/* Bảng chứng từ Soft Minimalism */}
                <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100-[0_2px_12px_-3px_rgba(15,23,42,0.04)] overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-slate-800 text-sm">{activeFolderConfig.name}</span>
                      <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-slate-100 text-slate-600">
                        {folderVouchers.length} chứng từ
                      </span>
                    </div>
                    <span className="text-xs text-slate-400">
                      Tổng giá trị: <b className="text-slate-800 font-mono font-bold tabular-nums">{formatVND(folderVouchers.reduce((s, v) => s + Number(v.amount || 0), 0))} ₫</b>
                    </span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50/70 text-slate-500 font-semibold border-b border-slate-100">
                          <th className="px-4 py-3">Số Chứng Từ</th>
                          <th className="px-3 py-3">Ngày Lập</th>
                          <th className="px-3 py-3">Trạm</th>
                          <th className="px-4 py-3">Đối Tác / Đơn Vị</th>
                          <th className="px-4 py-3">Nội Dung / Lý Do</th>
                          <th className="px-3 py-3 text-center">Nợ / Có</th>
                          <th className="px-4 py-3 text-right">Số Tiền (VNĐ)</th>
                          <th className="px-3 py-3 text-center">Đính Kèm</th>
                          <th className="px-3 py-3 text-center">Trạng Thái</th>
                          <th className="px-4 py-3 text-center">Thao Tác</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {archiveLoading && folderVouchers.length === 0 ? (
                          <tr>
                            <td colSpan={10} className="py-12 text-center text-slate-500 text-xs">
                              Đang tải danh sách chứng từ từ Supabase...
                            </td>
                          </tr>
                        ) : folderVouchers.length === 0 ? (
                          <tr>
                            <td colSpan={10} className="py-12 text-center text-slate-400">
                              <div className="flex flex-col items-center justify-center gap-2">
                                <i className="ph ph-folder-dashed text-3xl text-slate-300"></i>
                                <span className="font-medium text-slate-600">
                                  Chưa có chứng từ nào trong tệp này{vaultMonth ? ` thuộc tháng ${vaultMonth}` : ''}
                                </span>
                                <span className="text-xs text-slate-400">
                                  Bấm "Lập phiếu mới" hoặc chọn thư mục / kỳ tháng khác để tra cứu.
                                </span>
                              </div>
                            </td>
                          </tr>
                        ) : (
                          folderVouchers.map((v) => {
                            const statusKey = String(v.doc_status || v.status || 'POSTED').toUpperCase();
                            const stMeta = ARCHIVE_STATUS_META[statusKey] || { label: statusKey, tone: 'neutral' };
                            const paths = v.attachment_paths?.length > 0 ? v.attachment_paths : v.attached_image_urls || [];
                            return (
                              <tr key={v.archive_id || v.id || v.voucher_no} className="hover:bg-slate-50/70 transition-colors">
                                <td className="px-4 py-3">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenArchiveDocument(v)}
                                    className="font-mono font-bold text-teal-700 hover:text-teal-900 hover:underline flex items-center gap-1 cursor-pointer"
                                  >
                                    <i className="ph ph-file-text text-[11px]"></i>
                                    {v.voucher_no}
                                  </button>
                                  <div className="text-[10px] text-slate-400 mt-0.5">{v.source_label || v.voucher_type}</div>
                                </td>
                                <td className="px-3 py-3 text-slate-600 font-mono whitespace-nowrap">{v.voucher_date || '—'}</td>
                                <td className="px-3 py-3">
                                  <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono font-medium text-[11px]">
                                    {v.station_id || 'VP'}
                                  </span>
                                </td>
                                <td className="px-4 py-3 text-slate-800 font-medium max-w-[190px] truncate" title={v.partner_name}>
                                  {v.partner_name || 'Khách hàng / Đối tác'}
                                </td>
                                <td className="px-4 py-3 text-slate-600 max-w-[230px] truncate" title={v.reason}>
                                  {v.reason}
                                </td>
                                <td className="px-3 py-3 text-center font-mono text-[11px] whitespace-nowrap">
                                  {v.debit_account && v.debit_account !== '—' ? (
                                    <>
                                      <span className="font-bold text-[var(--teal)]">N:{v.debit_account}</span>
                                      <span className="text-slate-300 mx-1">/</span>
                                      <span className="font-bold text-emerald-700">C:{v.credit_account}</span>
                                    </>
                                  ) : (
                                    <span className="text-slate-400">—</span>
                                  )}
                                </td>
                                <td className="px-4 py-3 text-right tabular-nums font-bold text-slate-900 font-mono whitespace-nowrap">
                                  {Number(v.amount || 0) > 0 ? `${formatVND(v.amount)} ₫` : '—'}
                                </td>
                                <td className="px-3 py-3 text-center">
                                  {paths.length > 0 ? (
                                    v.attachment_bucket === 'price-notices' ? (
                                      <button
                                        type="button"
                                        onClick={() => handleOpenPriceNoticeFile(paths[0])}
                                        className="px-2 py-0.5 rounded bg-teal-50 hover:bg-teal-100 text-teal-700 text-[11px] font-semibold cursor-pointer"
                                      >
                                        Công văn gốc
                                      </button>
                                    ) : (
                                      <PrivateAttachmentPreview
                                        storagePaths={paths}
                                        compact
                                        label="Chứng từ"
                                      />
                                    )
                                  ) : (
                                    <span className="text-slate-400 text-[11px]">—</span>
                                  )}
                                </td>
                                <td className="px-3 py-3 text-center whitespace-nowrap">
                                  <Badge tone={stMeta.tone} variant="soft">
                                    {stMeta.label}
                                  </Badge>
                                </td>
                                <td className="px-4 py-3 text-center">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenArchiveDocument(v)}
                                    className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg text-[11px] font-bold transition-all flex items-center gap-1 mx-auto cursor-pointer"
                                  >
                                    <i className="ph ph-printer"></i> In A4
                                  </button>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* CHẾ ĐỘ 2: SOẠN THẢO & IN 13 BIỂU MẪU GỐC */}
      {activeMainView === 'TEMPLATES' && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 print:block">
        {/* Cột Trái (4/12): Chọn 1 trong 13 mẫu biểu & Bộ lọc */}
        <div className="lg:col-span-4 space-y-4 print:hidden">
          <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-4 space-y-3 text-xs">
            <label className="block font-bold text-gray-800 ">
              1. Chọn Loại Chứng Từ / Biểu Mẫu ({filteredVoucherTypes.length} Mẫu):
            </label>
            <select
              value={selectedType}
              onChange={(e) => setSelectedType(e.target.value)}
              disabled={userProfile?.role_code === 'SALES'}
              className="w-full px-3 py-2.5 border border-[var(--teal)]/30 bg-[var(--teal-soft)]/40 rounded-lg font-bold text-gray-900 focus:outline-none focus:ring-2 focus:ring-brand-500 disabled:opacity-90 disabled:cursor-not-allowed"
            >
              {filteredVoucherTypes.map((vt) => (
                <option key={vt.id} value={vt.id}>
                  [{vt.code}] {vt.title}
                </option>
              ))}
            </select>
            {userProfile?.role_code === 'SALES' && (
              <p className="text-[11px] text-[var(--teal)] italic font-medium bg-[var(--teal-soft)]/80 p-2 rounded border border-[var(--teal)]/30">
                <i className="ph ph-info mr-1"></i>
                Phân quyền Kinh doanh: Chỉ được phép lập & in [Mẫu BBĐCCN] Biên bản đối chiếu công nợ theo phương tiện cho khách hàng B2B.
              </p>
            )}

            {selectedType !== 'BBDCCN' && (
              <div className="pt-2 border-t border-gray-100 space-y-1.5">
                <span className="block text-[11px] font-bold text-gray-500">
                  Nạp nhanh dữ liệu thực tế từ hệ thống:
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleQuickFillFromApp('BATCH')}
                    className="px-2.5 py-1 bg-gray-100 hover:bg-gray-200 rounded font-semibold text-[11px]"
                  >
                    + Từ Lô Nhập Xe Bồn
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickFillFromApp('SHIFT')}
                    className="px-2.5 py-1 bg-gray-100 hover:bg-gray-200 rounded font-semibold text-[11px]"
                  >
                    + Từ Chốt Ca Trạm
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickFillFromApp('REQUEST')}
                    className="px-2.5 py-1 bg-gray-100 hover:bg-gray-200 rounded font-semibold text-[11px]"
                  >
                    + Từ Phiếu Trình Ký
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Form cấu hình chi tiết theo từng loại biểu mẫu */}
          {selectedType === 'BBDCCN' ? (
            /* Bộ lọc tạo biểu mẫu BBĐCCN */
            <div className="bg-white border border-[var(--teal)]/30 rounded-[var(--radius-md)] p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                <h3 className="font-bold text-[var(--teal)]  flex items-center gap-1.5">
                  <i className="ph ph-sliders"></i> 2. Bộ Lọc Đối Chiếu Công Nợ
                </h3>
                <span className="text-[11px] bg-[var(--teal-soft)] text-[var(--teal)] px-2 py-0.5 rounded font-mono font-bold">
                  BBDCCN
                </span>
              </div>

              <div>
                <label className="block font-semibold text-gray-700 mb-1">
                  Chọn Khách Hàng Hợp Đồng B2B:
                </label>
                <select
                  value={selectedB2BCustId}
                  onChange={(e) => setSelectedB2BCustId(e.target.value)}
                  className="w-full px-2.5 py-2 border border-gray-300 rounded-lg font-bold text-gray-900 bg-white"
                >
                  {creditCustomers.map((c) => (
                    <option key={c.id} value={c.id}>
                      [{c.customer_code}] {c.company_name}
                    </option>
                  ))}
                </select>
                {selectedCustomer && (
                  <p className="mt-1 text-[11px] text-gray-500">
                    MST: <b className="text-gray-800">{selectedCustomer.tax_code || 'Chưa có'}</b> • Hạn mức: <b className="text-[var(--teal)]">{formatVND(selectedCustomer.credit_limit)} đ</b> ({formatVND(selectedCustomer.credit_limit_liters)} L)
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Kỳ từ ngày:</label>
                  <input
                    type="date"
                    value={reconcileFromDate}
                    onChange={(e) => setReconcileFromDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg font-semibold"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-gray-700 mb-1">Đến ngày:</label>
                  <input
                    type="date"
                    value={reconcileToDate}
                    onChange={(e) => setReconcileToDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg font-semibold"
                  />
                </div>
              </div>

              {/* Nút chọn nhanh kỳ đối chiếu */}
              <div className="flex flex-wrap gap-1 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setReconcileFromDate('2026-11-01');
                    setReconcileToDate('2026-11-30');
                  }}
                  className="px-2 py-1 bg-gray-100 hover:bg-gray-200 rounded text-[11px] font-semibold text-gray-700"
                >
                  Tháng 11/2026
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setReconcileFromDate('2026-10-01');
                    setReconcileToDate('2026-10-31');
                  }}
                  className="px-2 py-1 bg-gray-100 hover:bg-gray-200 rounded text-[11px] font-semibold text-gray-700"
                >
                  Tháng 10/2026
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setReconcileFromDate('2026-10-01');
                    setReconcileToDate('2026-12-31');
                  }}
                  className="px-2 py-1 bg-gray-100 hover:bg-gray-200 rounded text-[11px] font-semibold text-gray-700"
                >
                  Quý IV/2026
                </button>
              </div>

              <div>
                <label className="block font-semibold text-gray-700 mb-1">Ngày lập biên bản:</label>
                <input
                  type="date"
                  value={form.voucher_date}
                  onChange={(e) => setForm({ ...form, voucher_date: e.target.value })}
                  className="w-full px-2.5 py-1.5 border border-gray-300 rounded-lg font-semibold"
                />
              </div>

              {/* Thống kê nhanh dữ liệu tìm thấy */}
              <div className="p-3 bg-[var(--teal-soft)]/70 border border-[var(--teal)]/30 rounded-lg space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-gray-600">Dư nợ đầu kỳ:</span>
                  <b className="font-mono text-gray-900">{formatVND(reconciliationData.openingDebtAtStart)} đ</b>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-600">Phát sinh lấy dầu ({reconciliationData.vehicleGrouped.length} xe / {reconciliationData.pickupTxs.length} HĐ):</span>
                  <b className="font-mono text-[var(--teal)]">+{formatVND(reconciliationData.periodPickupTotal)} đ</b>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-600">Khách đã thanh toán ({reconciliationData.paymentTxs.length} đợt):</span>
                  <b className="font-mono text-green-700">-{formatVND(reconciliationData.periodPaymentTotal)} đ</b>
                </div>
                <div className="pt-1.5 border-t border-[var(--teal)]/30 flex justify-between items-center text-xs">
                  <span className="font-bold text-gray-900 ">DƯ NỢ CUỐI KỲ:</span>
                  <b className="font-mono text-sm font-bold text-[var(--teal)]">{formatVND(reconciliationData.closingDebt)} đ</b>
                </div>
              </div>
            </div>
          ) : (
            /* Form chỉnh sửa nội dung chứng từ cho 12 mẫu cũ */
            <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] p-4 space-y-3 text-xs">
              <h3 className="font-bold text-gray-800  border-b border-gray-100 pb-2">
                2. Thông Tin Chi Tiết Trên Phiếu
              </h3>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-gray-600 mb-1">Ngày lập phiếu</label>
                  <input
                    type="date"
                    value={form.voucher_date}
                    onChange={(e) => setForm({ ...form, voucher_date: e.target.value })}
                    className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg font-semibold"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-gray-600 mb-1">Trạm / Đơn vị</label>
                  <select
                    value={form.station_code}
                    onChange={(e) => {
                      const st = stations.find((s) => s.station_code === e.target.value);
                      setForm({
                        ...form,
                        station_code: e.target.value,
                        department: st ? st.station_name : 'Khối Văn Phòng Công Ty',
                      });
                    }}
                    className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg font-semibold"
                  >
                    {stations.map((s) => (
                      <option key={s.id} value={s.station_code}>
                        {s.station_code}
                      </option>
                    ))}
                    <option value="VP">Văn Phòng</option>
                  </select>
                </div>
              </div>

              {['PT', 'PC', 'TU', 'QTTU', 'DNTT'].includes(selectedType) && (
                <>
                  <div>
                    <label className="block font-semibold text-gray-600 mb-1">
                      Họ tên người nộp / nhận / đề nghị
                    </label>
                    <input
                      type="text"
                      value={form.person_name}
                      onChange={(e) => setForm({ ...form, person_name: e.target.value })}
                      className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg font-semibold"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-semibold text-gray-600 mb-1">Số tiền (VNĐ)</label>
                      <input
                        type="number"
                        value={form.amount}
                        onChange={(e) => setForm({ ...form, amount: Number(e.target.value) })}
                        className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg font-bold text-right"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-gray-600 mb-1">Hình thức</label>
                      <select
                        value={form.payment_method}
                        onChange={(e) => setForm({ ...form, payment_method: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg font-bold"
                      >
                        <option value="CASH">Tiền mặt (&lt; 5 triệu)</option>
                        <option value="BANK">Chuyển khoản NH</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-semibold text-gray-600 mb-1">TK Nợ</label>
                      <input
                        type="text"
                        value={form.debit_acc}
                        onChange={(e) => setForm({ ...form, debit_acc: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-gray-600 mb-1">TK Có</label>
                      <input
                        type="text"
                        value={form.credit_acc}
                        onChange={(e) => setForm({ ...form, credit_acc: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg font-mono font-bold"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block font-semibold text-gray-600 mb-1">Nội dung / Lý do</label>
                    <textarea
                      rows={2}
                      value={form.reason}
                      onChange={(e) => setForm({ ...form, reason: e.target.value })}
                      className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg"
                    />
                  </div>
                </>
              )}

              {['PNK', 'PXK', 'DDH'].includes(selectedType) && (
                <>
                  <div>
                    <label className="block font-semibold text-gray-600 mb-1">
                      {selectedType === 'DDH' ? 'Kính gửi Đầu mối bán hàng' : 'Người giao / Nhận hàng'}
                    </label>
                    <input
                      type="text"
                      value={form.supplier_or_receiver}
                      onChange={(e) =>
                        setForm({ ...form, supplier_or_receiver: e.target.value })
                      }
                      className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg font-semibold"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-gray-600 mb-1">Mặt hàng xăng dầu</label>
                    <input
                      type="text"
                      value={form.fuel_item_name}
                      onChange={(e) => setForm({ ...form, fuel_item_name: e.target.value })}
                      className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg font-semibold"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block font-semibold text-gray-600 mb-1">Số lượng (Lít)</label>
                      <input
                        type="number"
                        value={form.quantity_liters}
                        onChange={(e) =>
                          setForm({ ...form, quantity_liters: Number(e.target.value) })
                        }
                        className="w-full px-2 py-1.5 border border-gray-200 rounded-lg font-bold text-right"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-gray-600 mb-1">Chiết khấu</label>
                      <input
                        type="number"
                        value={form.discount_per_liter}
                        onChange={(e) =>
                          setForm({ ...form, discount_per_liter: Number(e.target.value) })
                        }
                        className="w-full px-2 py-1.5 border border-gray-200 rounded-lg font-bold text-right"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-gray-600 mb-1">Đơn giá (đ)</label>
                      <input
                        type="number"
                        value={form.unit_price}
                        onChange={(e) =>
                          setForm({ ...form, unit_price: Number(e.target.value) })
                        }
                        className="w-full px-2 py-1.5 border border-gray-200 rounded-lg font-bold text-right"
                      />
                    </div>
                  </div>
                </>
              )}

              {['BBBG', 'CKBM'].includes(selectedType) && (
                <>
                  <div>
                    <label className="block font-semibold text-gray-600 mb-1">
                      Họ tên Nhân sự / Bên nhận bàn giao
                    </label>
                    <select
                      value={form.handover_to}
                      onChange={(e) => setForm({ ...form, handover_to: e.target.value })}
                      className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg font-semibold"
                    >
                      {staffList.map((st) => (
                        <option key={st.id} value={`${st.full_name} - ${st.role_name}`}>
                          {st.full_name} ({st.role_name})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-semibold text-gray-600 mb-1">Số CCCD</label>
                      <input
                        type="text"
                        value={form.staff_cccd}
                        onChange={(e) => setForm({ ...form, staff_cccd: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-gray-600 mb-1">Ngày sinh</label>
                      <input
                        type="text"
                        value={form.staff_dob}
                        onChange={(e) => setForm({ ...form, staff_dob: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-gray-200 rounded-lg"
                      />
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {/* Cột Phải (8/12): KHUNG XEM TRƯỚC BẢN IN CHUẨN A4 */}
        <div className="lg:col-span-8 print:w-full print:m-0 print:p-0">
          {/* Thanh công cụ tùy chỉnh Nhận diện thương hiệu bản in */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 mb-2.5 px-3 py-2 bg-slate-50 border border-slate-200/80 rounded-[var(--radius-md)] text-xs print:hidden">
            <div className="flex items-center gap-1.5 text-slate-700 font-semibold">
              <i className="ph ph-stamp text-[var(--teal)] text-sm"></i>
              <span>Nhận diện Logo & Thể thức văn bản:</span>
            </div>

            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-[var(--radius-md)]">
              <button
                type="button"
                onClick={() => handleLogoStyleChange('logo_header')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                  logoStyle === 'logo_header' || logoStyle === 'top' || logoStyle === 'both'
                    ? 'bg-white text-teal-700'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
                title="Khuyên dùng: Hiện logo doanh nghiệp trang nhã ở phần đầu tiêu đề chứng từ, sắc nét chuẩn in ấn"
              >
                🏷️ Logo trên đầu (Khuyên dùng)
              </button>
              <button
                type="button"
                onClick={() => handleLogoStyleChange('text_only')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 ${
                  logoStyle === 'text_only' || logoStyle === 'none'
                    ? 'bg-white text-teal-700'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
                title="Tối giản: Phù hợp in trên giấy tiêu đề có sẵn hoặc thể thức hành chính thuần túy"
              >
                📄 Thuần chữ TT99 (Tối giản)
              </button>
            </div>
          </div>

          <div
            id="printable-voucher-sheet"
            className="bg-white border border-gray-300 rounded-none sm:rounded-xl p-6 sm:p-8 md:p-10 print:p-0 text-black legal-document text-[13px] leading-relaxed print: print:border-none print:m-0 print:rounded-none relative overflow-hidden"
          >
            {/* Lớp Watermark đã được gỡ bỏ hoàn toàn để văn bản in ra sắc nét chuẩn TT99 */}

            {/* Nội dung chứng từ hiển thị ở tầng nổi z-10 */}
            <div className="relative z-10 space-y-4">
              {/* Quốc hiệu / Tiêu đề Đơn vị chuẩn Nghị định 30/2020/NĐ-CP & Thông tư 99/2025/TT-BTC */}
              {selectedType === 'BBDCCN' || ['BBBG', 'CKBM', 'DDH'].includes(selectedType) ? (
                <PrintCompanyHeader
                  voucherCode={VOUCHER_TYPES.find((v) => v.id === selectedType)?.code}
                  voucherNo={displayedVoucherNo}
                  isNationalMotto={true}
                  dateStr={`TP. Hồ Chí Minh, ngày ${dayStr} tháng ${monthStr} năm ${yearStr}`}
                  logoStyle={logoStyle}
                  className="mb-3"
                />
              ) : (
                <PrintCompanyHeader
                  voucherCode={VOUCHER_TYPES.find((v) => v.id === selectedType)?.code}
                  legalRef="(Ban hành kèm theo Thông tư số 99/2025/TT-BTC ngày 27/10/2025 của Bộ trưởng Bộ Tài chính)"
                  voucherNo={displayedVoucherNo}
                  isNationalMotto={false}
                  logoStyle={logoStyle}
                  className="mb-3"
                />
              )}

            {/* Tiêu đề chính của mẫu phiếu */}
            {selectedType === 'BBDCCN' ? (
              <div className="text-center space-y-1 my-3">
                <h2 className="text-[16pt] font-bold uppercase text-black leading-tight">
                  BIÊN BẢN ĐỐI CHIẾU CÔNG NỢ THEO PHƯƠNG TIỆN & HÓA ĐƠN ĐIỆN TỬ
                </h2>
                <p className="italic text-[12pt] text-black">
                  (Kỳ đối chiếu: Từ ngày {fromD}/{fromM}/{fromY} đến ngày {toD}/{toM}/{toY})
                </p>
              </div>
            ) : (
              <div className="text-center space-y-1 my-3">
                <h2 className="text-[16pt] font-bold uppercase text-black leading-tight">
                  {VOUCHER_TYPES.find((v) => v.id === selectedType)?.title}
                </h2>
                <p className="italic text-[12pt] text-black">
                  Ngày {dayStr} tháng {monthStr} năm {yearStr}
                </p>
                {!['BBBG', 'CKBM', 'DDH', 'BBDCCN'].includes(selectedType) && (
                  <div className="flex justify-center gap-6 text-[11pt] text-black pt-1">
                    <span>Quyển số: <b>{form.book_no}</b></span>
                    <span>Số: <b>{displayedVoucherNo}</b></span>
                    <span>Nợ: <b>{form.debit_acc}</b></span>
                    <span>Có: <b>{form.credit_acc}</b></span>
                  </div>
                )}
              </div>
            )}

            {/* ===================== NỘI DUNG MẪU 13 (BBDCCN) ===================== */}
            {selectedType === 'BBDCCN' && (
              <div className="space-y-4 text-[13px] text-black">
                {/* Thông tin căn cứ và pháp nhân hai bên */}
                <div className="space-y-1.5 text-black leading-relaxed">
                  <p className="italic text-justify">
                    - Căn cứ Luật Thương mại số 36/2005/QH11 và Luật Kế toán số 88/2015/QH13 của Quốc hội nước CHXHCN Việt Nam;
                  </p>
                  <p className="italic text-justify">
                    - Căn cứ {systemConfig?.legalReferences?.eInvoiceLawLabel || 'Nghị định 123/2020/NĐ-CP và Nghị định 70/2025/NĐ-CP'} quy định về hóa đơn, chứng từ điện tử từng lần phát sinh & {systemConfig?.legalReferences?.personalDataLawLabel || 'Nghị định 13/2023/NĐ-CP về bảo vệ dữ liệu cá nhân'};
                  </p>
                  <p className="italic text-justify">
                    - Căn cứ Hợp đồng cung ứng mua bán xăng dầu số <b>{selectedCustomer?.customer_code}/HĐMB-HSP</b> đã ký kết giữa hai đơn vị;
                  </p>
                  <p className="italic text-justify">
                    - Căn cứ dữ liệu đối soát thực tế tại trụ bơm điện tử và Hóa đơn điện tử phát hành từng lần bán hàng theo quy định;
                  </p>
                  <p className="pt-1.5">
                    Hôm nay, ngày {dayStr} tháng {monthStr} năm {yearStr}, tại Văn phòng {companyLegal.companyName}, hai bên gồm có:
                  </p>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                    <div className="p-3 border border-black rounded-none leading-relaxed text-black text-[12.5px]">
                      <p className="font-bold uppercase text-[12px] border-b border-black pb-1 mb-1.5">
                        I. ĐẠI DIỆN BÊN A (BÊN BÁN HÀNG):
                      </p>
                      <p className="font-bold text-[13px]">{companyLegal.companyName}</p>
                      <p>Mã số thuế: <b>{companyLegal.taxCode}</b></p>
                      <p>Địa chỉ: {companyLegal.address}</p>
                      <p>Điện thoại: {companyLegal.phone}{companyLegal.hotline ? ` • Hotline: ${companyLegal.hotline}` : ''}</p>
                    </div>

                    <div className="p-3 border border-black rounded-none leading-relaxed text-black text-[12.5px]">
                      <p className="font-bold uppercase text-[12px] border-b border-black pb-1 mb-1.5">
                        II. ĐẠI DIỆN BÊN B (BÊN MUA HÀNG):
                      </p>
                      <p className="font-bold text-[13px]">{selectedCustomer?.company_name}</p>
                      <p>Mã số thuế: <b>{selectedCustomer?.tax_code || 'Chưa cập nhật'}</b></p>
                      <p>Địa chỉ: {selectedCustomer?.address || '-'}</p>
                      <p>Điện thoại: {selectedCustomer?.phone_number || '-'}</p>
                    </div>
                  </div>
                  <p className="pt-1 italic text-justify">
                    Hai bên cùng nhau tiến hành kiểm tra, đối soát và thống nhất số liệu công nợ mua bán xăng dầu trong kỳ như sau:
                  </p>
                </div>

                {/* MỤC I: BẢNG TỔNG HỢP SẢN LƯỢNG & THÀNH TIỀN THEO PHƯƠNG TIỆN (BIỂN SỐ XE) */}
                <div className="space-y-1.5 pt-1">
                  <div className="flex justify-between items-baseline">
                    <h3 className="font-bold text-[13px] uppercase text-black">
                      MỤC I: BẢNG TỔNG HỢP SẢN LƯỢNG & THÀNH TIỀN THEO PHƯƠNG TIỆN (BIỂN SỐ XE)
                    </h3>
                    <span className="text-[12px] italic text-black">
                      (Gom nhóm theo biển số xe được phân quyền)
                    </span>
                  </div>
                  <table className="w-full border-collapse border border-black text-[12px] text-black">
                    <thead>
                      <tr className="bg-gray-100 font-bold text-center">
                        <th className="border border-black p-1.5 w-10">STT</th>
                        <th className="border border-black p-1.5 text-left">Biển Số Phương Tiện</th>
                        <th className="border border-black p-1.5 text-left">Chủng Loại Nhiên Liệu</th>
                        <th className="border border-black p-1.5 text-center w-24">Số Chuyến Bơm</th>
                        <th className="border border-black p-1.5 text-right w-28">Tổng Lít (L)</th>
                        <th className="border border-black p-1.5 text-right w-36">Thành Tiền Theo HĐĐT (VNĐ)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reconciliationData.vehicleGrouped.length > 0 ? (
                        reconciliationData.vehicleGrouped.map((v, idx) => (
                          <tr key={v.vehicle_plate}>
                            <td className="border border-black p-1.5 text-center">{idx + 1}</td>
                            <td className="border border-black p-1.5 font-bold text-black">
                              {v.vehicle_plate}
                            </td>
                            <td className="border border-black p-1.5">{v.fuel_label}</td>
                            <td className="border border-black p-1.5 text-center font-semibold">
                              {v.tx_count}
                            </td>
                            <td className="border border-black p-1.5 text-right tabular-nums font-bold">
                              {formatVND(v.total_liters)}
                            </td>
                            <td className="border border-black p-1.5 text-right tabular-nums font-bold">
                              {formatVND(v.total_amount)}
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={6} className="border border-black p-3 text-center italic text-gray-700">
                            Trong kỳ đối chiếu chưa phát sinh giao dịch nhận xăng dầu theo biển số xe.
                          </td>
                        </tr>
                      )}
                      <tr className="bg-gray-100 font-bold">
                        <td colSpan={4} className="border border-black p-1.5 text-center uppercase">
                          TỔNG CỘNG MỤC I
                        </td>
                        <td className="border border-black p-1.5 text-right font-bold">
                          {formatVND(reconciliationData.periodPickupLiters)} L
                        </td>
                        <td className="border border-black p-1.5 text-right font-bold">
                          {formatVND(reconciliationData.periodPickupTotal)} đ
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {/* MỤC II: BẢNG KÊ CHI TIẾT HÓA ĐƠN ĐIỆN TỬ PHÁT SINH TRONG KỲ */}
                <div className="space-y-1.5 pt-1">
                  <div className="flex justify-between items-baseline">
                    <h3 className="font-bold text-[13px] uppercase text-black">
                      MỤC II: BẢNG KÊ CHI TIẾT HÓA ĐƠN ĐIỆN TỬ PHÁT SINH TRONG KỲ
                    </h3>
                    <span className="text-[12px] italic text-black">
                      (Chi tiết từng hóa đơn điện tử phát hành tại trụ)
                    </span>
                  </div>
                  <table className="w-full border-collapse border border-black text-[11.5px] text-black">
                    <thead>
                      <tr className="bg-gray-100 font-bold text-center">
                        <th className="border border-black p-1.5 w-8">STT</th>
                        <th className="border border-black p-1.5 w-24">Ngày HĐ</th>
                        <th className="border border-black p-1.5 text-left">Ký Hiệu / Số HĐĐT</th>
                        <th className="border border-black p-1.5 text-left">Biển Số Xe</th>
                        <th className="border border-black p-1.5 text-left">Mặt Hàng Nhiên Liệu</th>
                        <th className="border border-black p-1.5 text-right w-16">Số Lít</th>
                        <th className="border border-black p-1.5 text-right w-24">Đơn Giá (đ)</th>
                        <th className="border border-black p-1.5 text-right w-28">Tiền Thực Tế Trên HĐĐT (đ)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reconciliationData.pickupTxs.length > 0 ? (
                        reconciliationData.pickupTxs.map((tx, idx) => (
                          <tr key={tx.id || idx}>
                            <td className="border border-black p-1 text-center">{idx + 1}</td>
                            <td className="border border-black p-1 text-center">{tx.tx_date}</td>
                            <td className="border border-black p-1 font-bold">
                              {tx.invoice_code || tx.voucher_code || '-'}
                            </td>
                            <td className="border border-black p-1 font-semibold">
                              {tx.vehicle_plate || '-'}
                            </td>
                            <td className="border border-black p-1">{getFuelLabel(tx.fuel_type)}</td>
                            <td className="border border-black p-1 text-right tabular-nums font-semibold">
                              {formatVND(tx.volume_liters)}
                            </td>
                            <td className="border border-black p-1 text-right tabular-nums">
                              {formatVND(tx.unit_price)}
                            </td>
                            <td className="border border-black p-1 text-right tabular-nums font-bold">
                              {formatVND(tx.exact_invoice_amount || tx.amount)}
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={8} className="border border-black p-3 text-center italic text-gray-700">
                            Không có hóa đơn điện tử phát sinh trong kỳ đối chiếu này.
                          </td>
                        </tr>
                      )}
                      <tr className="bg-gray-100 font-bold">
                        <td colSpan={5} className="border border-black p-1.5 text-center uppercase">
                          TỔNG PHÁT SINH HÓA ĐƠN ĐIỆN TỬ (MỤC II)
                        </td>
                        <td className="border border-black p-1.5 text-right font-bold">
                          {formatVND(reconciliationData.periodPickupLiters)}
                        </td>
                        <td className="border border-black p-1.5 text-center">-</td>
                        <td className="border border-black p-1.5 text-right font-bold">
                          {formatVND(reconciliationData.periodPickupTotal)} đ
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                {/* MỤC III: TÌNH HÌNH THANH TOÁN & CHỐT CÔNG NỢ CUỐI KỲ */}
                <div className="space-y-2 pt-1">
                  <h3 className="font-bold text-[13px]  text-black">
                    MỤC III: TÌNH HÌNH THANH TOÁN & CHỐT CÔNG NỢ CUỐI KỲ
                  </h3>

                  <div className="border border-black p-3 rounded bg-white space-y-1.5 text-[12.5px] text-black">
                    <div className="flex justify-between items-center py-0.5 border-b border-gray-300">
                      <span><b>1. Dư nợ đầu kỳ</b> (tính đến trước ngày {fromD}/{fromM}/{fromY}):</span>
                      <span className="font-bold">{formatVND(reconciliationData.openingDebtAtStart)} VNĐ</span>
                    </div>
                    <div className="flex justify-between items-center py-0.5 border-b border-gray-300">
                      <span><b>2. Tổng phát sinh tăng trong kỳ</b> (Tổng tiền lấy xăng dầu từ Mục II):</span>
                      <span className="font-bold">+ {formatVND(reconciliationData.periodPickupTotal)} VNĐ</span>
                    </div>
                    <div className="flex justify-between items-center py-0.5 border-b border-gray-300">
                      <span><b>3. Tổng số tiền Bên B đã thanh toán cho Bên A trong kỳ:</b></span>
                      <span className="font-bold">- {formatVND(reconciliationData.periodPaymentTotal)} VNĐ</span>
                    </div>
                    {reconciliationData.periodDiscountTotal > 0 && (
                      <div className="flex justify-between items-center py-0.5 border-b border-gray-300 bg-amber-50/60 px-1 font-semibold text-amber-950">
                        <span><b>4. Trừ: Chiết khấu thương mại theo sản lượng kỳ đối chiếu (TK 5211):</b></span>
                        <span className="font-bold text-rose-700">- {formatVND(reconciliationData.periodDiscountTotal)} VNĐ</span>
                      </div>
                    )}
                  </div>

                  {/* Bảng chi tiết từng lần thanh toán & chiết khấu trong kỳ */}
                  <div className="space-y-1">
                    <p className="italic text-[12px] text-black font-semibold">
                      * Chi tiết từng lần thanh toán & chiết khấu thương mại trong kỳ đối chiếu:
                    </p>
                    <table className="w-full border-collapse border border-black text-[12px] text-black">
                      <thead>
                        <tr className="bg-gray-100 font-bold text-center">
                          <th className="border border-black p-1.5 w-10">STT</th>
                          <th className="border border-black p-1.5 w-24">Ngày TT</th>
                          <th className="border border-black p-1.5 text-left w-36">Số Phiếu Thu / UNC / CK</th>
                          <th className="border border-black p-1.5 text-left">Nội Dung / Diễn Giải</th>
                          <th className="border border-black p-1.5 text-right w-36">Số Tiền Giảm Nợ (VNĐ)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {reconciliationData.paymentTxs.length > 0 || reconciliationData.discountTxs.length > 0 ? (
                          <>
                            {reconciliationData.paymentTxs.map((ptx, idx) => (
                              <tr key={ptx.id || `pay-${idx}`}>
                                <td className="border border-black p-1 text-center">{idx + 1}</td>
                                <td className="border border-black p-1 text-center">{ptx.tx_date}</td>
                                <td className="border border-black p-1 font-bold">
                                  {ptx.voucher_code || '-'}
                                </td>
                                <td className="border border-black p-1">
                                  {ptx.note || 'Thanh toán công nợ tiền xăng dầu'}
                                </td>
                                <td className="border border-black p-1 text-right tabular-nums font-bold">
                                  {formatVND(ptx.amount)}
                                </td>
                              </tr>
                            ))}
                            {reconciliationData.discountTxs.map((dtx, idx) => (
                              <tr key={dtx.id || `disc-${idx}`} className="bg-amber-50/40 font-semibold">
                                <td className="border border-black p-1 text-center">{reconciliationData.paymentTxs.length + idx + 1}</td>
                                <td className="border border-black p-1 text-center">{dtx.tx_date}</td>
                                <td className="border border-black p-1 font-bold font-mono text-amber-900">
                                  {dtx.voucher_code || 'CK-5211'}
                                </td>
                                <td className="border border-black p-1 text-amber-900">
                                  {dtx.note || 'Chiết khấu thương mại sản lượng B2B (TK 5211)'}
                                </td>
                                <td className="border border-black p-1 text-right tabular-nums font-bold text-rose-700">
                                  {formatVND(Math.abs(Number(dtx.amount || 0)))}
                                </td>
                              </tr>
                            ))}
                          </>
                        ) : (
                          <tr>
                            <td colSpan={5} className="border border-black p-2 text-center italic text-gray-700">
                              Trong kỳ đối chiếu Bên B chưa phát sinh đợt thanh toán hay chiết khấu công nợ nào.
                            </td>
                          </tr>
                        )}
                        <tr className="bg-gray-100 font-bold">
                          <td colSpan={4} className="border border-black p-1.5 text-center ">
                            CỘNG ĐÃ THANH TOÁN & CHIẾT KHẤU TRONG KỲ
                          </td>
                          <td className="border border-black p-1.5 text-right font-bold">
                            {formatVND(reconciliationData.periodPaymentTotal + reconciliationData.periodDiscountTotal)} đ
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  {/* Hộp Chốt Dư Nợ Cuối Kỳ Chuẩn Pháp Lý */}
                  <div className="p-3.5 border-2 border-black space-y-2 text-[12.5px] text-black">
                    <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-1 border-b border-black pb-2">
                      <span className="font-bold  text-[13pt]">
                        {reconciliationData.periodDiscountTotal > 0 ? '5' : '4'}. DƯ NỢ CUỐI KỲ (TÍNH ĐẾN HẾT NGÀY {toD}/{toM}/{toY}):
                      </span>
                      <span className="font-bold text-[15pt]">
                        {formatVND(reconciliationData.closingDebt)} VNĐ
                      </span>
                    </div>
                    <p>
                      - Số tiền bằng chữ:{' '}
                      <b className="italic font-bold">
                        {numberToVietnameseWords(reconciliationData.closingDebt)}
                      </b>
                    </p>
                    <p className="text-justify leading-relaxed pt-1">
                      - Hai bên cùng thống nhất xác nhận toàn bộ số liệu về số lượng nhiên liệu thực tế đã nhận theo biển số xe, số tiền phát sinh trên các hóa đơn điện tử hợp lệ và các đợt thanh toán nêu trên là hoàn toàn chính xác. Bên B cam kết thanh toán dứt điểm số dư nợ còn lại cho Bên A theo đúng điều khoản đã thỏa thuận trong hợp đồng kinh tế.
                    </p>
                    <p className="italic text-justify leading-relaxed">
                      - Biên bản này được lập thành 02 (hai) bản có giá trị pháp lý như nhau, mỗi bên giữ 01 (một) bản làm căn cứ thanh toán và hạch toán kế toán theo quy định pháp luật hiện hành.
                    </p>
                  </div>
                </div>

                {/* Phần ký tên xác nhận cuối trang chuẩn Nghị định 30/2020/NĐ-CP */}
                <div className="pt-6 space-y-4 break-inside-avoid print:break-inside-avoid signature-block">
                  <div className="grid grid-cols-2 gap-8 text-center text-[12.5px] text-black">
                    <div>
                      <p className="font-bold  text-[12pt] border-b border-black pb-1">
                        ĐẠI DIỆN BÊN A - {companyLegal.companyName.toUpperCase()}
                      </p>
                      <div className="grid grid-cols-2 gap-4 mt-3">
                        <div>
                          <p className="font-bold text-[11pt]">Kế toán lập biểu</p>
                          <p className="italic text-[10pt] text-black">(Ký, ghi rõ họ tên)</p>
                          <div className="h-24" />
                        </div>
                        <div>
                          <p className="font-bold text-[11pt]">Giám đốc</p>
                          <p className="italic text-[10pt] text-black">(Ký, ghi rõ họ tên, đóng dấu)</p>
                          <div className="h-24" />
                        </div>
                      </div>
                    </div>

                    <div>
                      <p className="font-bold text-[12pt] border-b border-black pb-1">
                        ĐẠI DIỆN BÊN B - {selectedCustomer?.company_name || selectedCustomer?.customer_code}
                      </p>
                      <div className="grid grid-cols-2 gap-4 mt-3">
                        <div>
                          <p className="font-bold text-[11pt]">Kế toán đối chiếu</p>
                          <p className="italic text-[10pt] text-black">(Ký, ghi rõ họ tên)</p>
                          <div className="h-24" />
                        </div>
                        <div>
                          <p className="font-bold text-[11pt]">Đại diện theo pháp luật</p>
                          <p className="italic text-[10pt] text-black">(Ký, ghi rõ họ tên, đóng dấu)</p>
                          <div className="h-24" />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* ===================== NỘI DUNG 12 MẪU CŨ ===================== */}
            {selectedType === 'DDH' && (
              <div className="space-y-3 text-[13px] text-black">
                <p>
                  <b>Kính gửi: {form.supplier_or_receiver}</b>
                </p>
                <p className="italic">
                  Căn cứ theo hợp đồng số {form.contract_ref}; Căn cứ theo nhu cầu cần tiêu thụ xăng dầu;
                </p>
                <p>
                  Đại diện <b>{companyLegal.companyName || 'Chưa cấu hình pháp nhân'}</b> đặt hàng với chủng loại và số lượng như sau:
                </p>
                <table className="w-full border-collapse border border-black text-[12px] text-black">
                  <thead>
                    <tr className="bg-gray-100 font-bold text-center">
                      <th className="border border-black p-2">STT</th>
                      <th className="border border-black p-2">MẶT HÀNG</th>
                      <th className="border border-black p-2">SỐ LƯỢNG (LÍT)</th>
                      <th className="border border-black p-2">C/KHẤU (đ/l)</th>
                      <th className="border border-black p-2">ĐƠN GIÁ (vnđ)</th>
                      <th className="border border-black p-2">THÀNH TIỀN (VNĐ)</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="border border-black p-2 text-center">1</td>
                      <td className="border border-black p-2 font-bold">{form.fuel_item_name}</td>
                      <td className="border border-black p-2 text-right font-bold">
                        {formatVND(form.quantity_liters)}
                      </td>
                      <td className="border border-black p-2 text-right">
                        {formatVND(form.discount_per_liter)}
                      </td>
                      <td className="border border-black p-2 text-right">
                        {formatVND(form.unit_price)}
                      </td>
                      <td className="border border-black p-2 text-right font-bold">
                        {formatVND(computedTotalLineAmount)}
                      </td>
                    </tr>
                    <tr className="font-bold">
                      <td colSpan={2} className="border border-black p-2 text-center">
                        TỔNG CỘNG
                      </td>
                      <td className="border border-black p-2 text-right">
                        {formatVND(form.quantity_liters)}
                      </td>
                      <td className="border border-black p-2"></td>
                      <td className="border border-black p-2"></td>
                      <td className="border border-black p-2 text-right">
                        {formatVND(computedTotalLineAmount)}
                      </td>
                    </tr>
                  </tbody>
                </table>
                <p>
                  Tổng số tiền bằng chữ: <b><i>{numberToVietnameseWords(computedTotalLineAmount)}</i></b>
                </p>
                <p>- Phương thức thanh toán: Thanh toán trước khi nhận hàng</p>
                <p>- Hình thức nhận hàng: Lệnh xuất kho tại {form.warehouse_location}</p>
              </div>
            )}

            {['PT', 'PC', 'TU', 'DNTT'].includes(selectedType) && (
              <div className="space-y-2.5 text-[13px] text-black">
                <p>
                  - Họ và tên người {selectedType === 'PT' ? 'nộp tiền' : 'nhận tiền / đề nghị'}:{' '}
                  <b>{form.person_name}</b>
                </p>
                <p>- Địa chỉ / Bộ phận / Cửa hàng: {form.department}</p>
                <p>- Nội dung / Lý do: {form.reason}</p>
                <p>
                  - Số tiền: <b>{formatVND(computedTotalLineAmount)} đồng</b>
                </p>
                <p>
                  - Viết bằng chữ: <b><i>{numberToVietnameseWords(computedTotalLineAmount)}</i></b>
                </p>
                <p>
                  - Hình thức thanh toán:{' '}
                  {form.payment_method === 'CASH'
                    ? '☑ Tiền mặt (Dưới 5.000.000 đồng)   ☐ Chuyển khoản ngân hàng'
                    : '☐ Tiền mặt   ☑ Chuyển khoản ngân hàng (Từ 5.000.000 đồng trở lên)'}
                </p>
                {form.payment_method === 'BANK' && (
                  <p>
                    - Tài khoản thụ hưởng: <b>{form.bank_account_name}</b> | STK: <b>{form.bank_account_no}</b> | NH: {form.bank_name}
                  </p>
                )}
                <p>- Kèm theo: {form.attached_docs} chứng từ gốc hợp lệ.</p>
              </div>
            )}

            {selectedType === 'QTTU' && (
              <div className="space-y-3 text-[13px] text-black">
                <p>- Họ và tên người thanh toán: <b>{form.person_name}</b> • Bộ phận: {form.department}</p>
                <table className="w-full border-collapse border border-black text-[12px] text-black">
                  <thead>
                    <tr className="bg-gray-100 font-bold">
                      <th className="border border-black p-2">Diễn giải</th>
                      <th className="border border-black p-2 text-right">Số tiền (VNĐ)</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="border border-black p-2 font-bold">I. Cộng số tiền tạm ứng đã nhận</td>
                      <td className="border border-black p-2 text-right font-bold">{formatVND(form.amount)}</td>
                    </tr>
                    <tr>
                      <td className="border border-black p-2 font-bold">II. Cộng số tiền đã chi theo chứng từ ({form.reason})</td>
                      <td className="border border-black p-2 text-right font-bold">{formatVND(form.actual_spent)}</td>
                    </tr>
                    <tr>
                      <td className="border border-black p-2 font-bold">
                        III. Chênh lệch ({Number(form.amount) >= Number(form.actual_spent) ? 'Tạm ứng chi không hết -> Nộp lại quỹ' : 'Chi quá tạm ứng -> Chi bổ sung'})
                      </td>
                      <td className="border border-black p-2 text-right font-bold">
                        {formatVND(Math.abs(Number(form.amount) - Number(form.actual_spent)))}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}

            {['PNK', 'PXK', 'BBKK'].includes(selectedType) && (
              <div className="space-y-3 text-[13px] text-black">
                <p>- Đối tượng giao / nhận hàng: <b>{form.supplier_or_receiver}</b></p>
                <p>- Địa điểm kho / Bồn chứa: {form.warehouse_location}</p>
                <table className="w-full border-collapse border border-black text-[12px] text-black">
                  <thead>
                    <tr className="bg-gray-100 font-bold text-center">
                      <th className="border border-black p-2">STT</th>
                      <th className="border border-black p-2">Tên hàng hóa / Nhiên liệu</th>
                      <th className="border border-black p-2">Mã số</th>
                      <th className="border border-black p-2">ĐVT</th>
                      <th className="border border-black p-2">Số lượng thực tế</th>
                      <th className="border border-black p-2">Đơn giá (VNĐ)</th>
                      <th className="border border-black p-2">Thành tiền (VNĐ)</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="border border-black p-2 text-center">1</td>
                      <td className="border border-black p-2 font-bold">{form.fuel_item_name}</td>
                      <td className="border border-black p-2 text-center">{form.fuel_code}</td>
                      <td className="border border-black p-2 text-center">Lít</td>
                      <td className="border border-black p-2 text-right font-bold">{formatVND(form.quantity_liters)}</td>
                      <td className="border border-black p-2 text-right">{formatVND(form.unit_price)}</td>
                      <td className="border border-black p-2 text-right font-bold">{formatVND(computedTotalLineAmount)}</td>
                    </tr>
                  </tbody>
                </table>
                <p>- Tổng số tiền bằng chữ: <b><i>{numberToVietnameseWords(computedTotalLineAmount)}</i></b></p>
              </div>
            )}

            {selectedType === 'BBGC' && (
              <div className="space-y-2 text-[13px] text-black">
                <p>- Tên Cửa hàng xăng dầu: <b>{form.department}</b> • Nhân sự chốt ca: <b>{form.person_name}</b></p>
                <p>- Tổng doanh thu giao ca đối chiếu Hóa đơn điện tử từng lần bán (NĐ 70/2025): <b>{formatVND(computedTotalLineAmount)} đồng</b></p>
                <p>- Kết quả kiểm tra bồn chứa thực tế & đối chiếu trụ bơm: <b>☑ Khớp 100% chỉ số Totalizer & HĐĐT</b></p>
              </div>
            )}

            {selectedType === 'BBBG' && (
              <div className="space-y-2 text-[13px] text-black">
                <p>1. Bên giao (Đại diện Công ty): <b>{form.handover_from}</b></p>
                <p>2. Bên nhận (Người nhận trách nhiệm vật chất): <b>{form.handover_to}</b></p>
                <p>
                  Hai bên tiến hành bàn giao quỹ tiền mặt, toàn bộ lượng xăng dầu tồn bể, dầu nhờn và hệ thống trụ bơm điện tử, thiết bị PCCC tại <b>{form.department}</b>. Bên nhận chịu trách nhiệm vật chất 100% theo Quy chế QC-02 của {companyLegal.companyName || 'Chưa cấu hình pháp nhân'}.
                </p>
              </div>
            )}

            {selectedType === 'CKBM' && (
              <div className="space-y-2 text-[13px] text-black">
                <p>Kính gửi: <b>Ban Giám đốc {companyLegal.companyName || 'Chưa cấu hình pháp nhân'}</b></p>
                <p>Tôi tên là: <b>{form.handover_to}</b> • Sinh ngày: {form.staff_dob} • CCCD số: <b>{form.staff_cccd}</b></p>
                <p>
                  Tôi tự nguyện cam kết bảo mật tuyệt đối mọi thông tin tài chính, sổ sách kế toán, doanh thu, sản lượng, danh sách khách hàng, mức chiết khấu thương mại và tuân thủ nghiêm ngặt quy định xuất hóa đơn điện tử từng lần bán hàng, an toàn PCCC tại {companyLegal.companyName || 'Chưa cấu hình pháp nhân'}.
                </p>
              </div>
            )}

            {/* Khung Chữ Ký Chuẩn Pháp Lý cho các mẫu chứng từ TT99/2025/TT-BTC & NĐ 30/2020/NĐ-CP */}
            {selectedType !== 'BBDCCN' && (
              <div className="pt-8 border-t border-black mt-6 break-inside-avoid print:break-inside-avoid signature-block">
                <div className="grid grid-cols-4 gap-2 text-center text-[12px] text-black">
                  <div>
                    <p className="font-bold text-[11pt]">Giám đốc</p>
                    <p className="italic text-[10pt] text-black">(Ký, họ tên, đóng dấu)</p>
                    <div className="h-24" />
                  </div>
                  <div>
                    <p className="font-bold text-[11pt]">Kế toán trưởng</p>
                    <p className="italic text-[10pt] text-black">(Ký, ghi rõ họ tên)</p>
                    <div className="h-24" />
                  </div>
                  <div>
                    <p className="font-bold text-[11pt]">
                      {['PT', 'PC'].includes(selectedType) ? 'Thủ quỹ' : 'Người giao / nhận'}
                    </p>
                    <p className="italic text-[10pt] text-black">(Ký, ghi rõ họ tên)</p>
                    <div className="h-24" />
                  </div>
                  <div>
                    <p className="font-bold text-[11pt]">Người lập biểu</p>
                    <p className="italic text-[10pt] text-black">(Ký, ghi rõ họ tên)</p>
                    <div className="h-24" />
                  </div>
                </div>
              </div>
            )}
            </div>
          </div>
        </div>
      </div>
      )}

      {/* Nhật ký các phiếu đã chốt và cấp số tự động tăng dần */}
      {issuedVouchers.length > 0 && activeMainView === 'TEMPLATES' && (
        <div className="bg-white border border-gray-100 rounded-[var(--radius-md)] overflow-hidden print:hidden no-print">
          <div className="px-6 py-4 border-b border-gray-100">
            <h3 className="text-sm font-bold text-gray-900">
              Sổ Theo Dõi Chứng Từ Đã Cấp Số Thứ Tự Tự Động ({issuedVouchers.length} chứng từ)
            </h3>
          </div>
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-gray-50 text-gray-600  border-b border-gray-200">
                <th className="p-3">Số Chứng Từ Tự Động</th>
                <th className="p-3">Loại Mẫu</th>
                <th className="p-3">Thời Gian Cấp Số</th>
                <th className="p-3">Người Lập</th>
                <th className="p-3 text-right">Giá Trị / Dư Nợ (VNĐ)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {issuedVouchers.map((v) => (
                <tr key={v.id}>
                  <td className="p-3 font-mono font-bold text-[var(--teal)]">{v.voucherNumber}</td>
                  <td className="p-3 font-semibold">{v.voucherType}</td>
                  <td className="p-3 text-gray-500">{v.createdAt}</td>
                  <td className="p-3">{v.createdBy}</td>
                  <td className="p-3 text-right font-bold">{formatVND(v.data?.totalAmount)} ₫</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* KHUNG IN BATCH CẢ TỆP THÁNG (@media print) */}
      {batchPrintMode && (
        <div id="batch-printable-container" className="hidden print:block">
          {folderVouchers.map((v, idx) => (
            <div key={v.id || idx} className="print-voucher-page font-serif text-black p-6 space-y-4">
              <PrintCompanyHeader logoStyle={logoStyle} />

              <div className="flex justify-between items-start text-xs pt-1">
                <div>
                  <p className="font-bold">Đơn vị: {companyLegal.companyName}</p>
                  <p>Địa chỉ: {companyLegal.address}</p>
                  <p className="font-mono">Chi nhánh: {v.station_id || 'Chưa xác định'}</p>
                </div>
                <div className="text-right">
                  <p className="font-bold">Mẫu số TT99/2025/TT-BTC</p>
                  <p className="font-mono font-bold text-sm">Số: {v.voucher_no}</p>
                  <p className="font-mono text-[11px]">Nợ: {v.debit_account} | Có: {v.credit_account}</p>
                </div>
              </div>

              <div className="text-center py-2">
                <h2 className="text-xl font-bold uppercase tracking-wide">
                  {v.voucher_type === 'PT' ? 'PHIẾU THU' :
                   v.voucher_type === 'PC' ? 'PHIẾU CHI' :
                   v.voucher_type === 'BC' ? 'GIẤY BÁO CÓ NGÂN HÀNG' :
                   v.voucher_type === 'BN' ? 'GIẤY BÁO NỢ NGÂN HÀNG' :
                   v.voucher_type === 'NK' || v.voucher_type === 'PNK' ? 'PHIẾU NHẬP KHO' :
                   v.voucher_type === 'XK' || v.voucher_type === 'PXK' ? 'PHIẾU XUẤT KHO' :
                   'CHỨNG TỪ KẾ TOÁN'}
                </h2>
                <p className="text-xs italic">
                  Ngày {v.voucher_date?.slice(8, 10) || '...'} tháng {v.voucher_date?.slice(5, 7) || '...'} năm {v.voucher_date?.slice(0, 4) || '....'}
                </p>
              </div>

              <div className="text-xs space-y-1.5 leading-relaxed">
                <p>Họ và tên người nộp/nhận: <b>{v.partner_name || '...................................................'}</b></p>
                <p>Địa chỉ / Bộ phận: {v.partner_address || '...................................................'}</p>
                <p>Lý do nộp/chi: {v.reason || '...................................................'}</p>
                <p className="font-bold">
                  Số tiền: <span className="font-mono text-sm">{formatVND(v.amount)}</span> đồng
                </p>
                <p className="italic">
                  (Viết bằng chữ): <b>{v.amount_in_words || numberToVietnameseWords(v.amount)}</b>
                </p>
                <p>Kèm theo: {v.attached_docs_count || 1} chứng từ gốc ({v.attached_docs_note || 'Hóa đơn / Bảng kê'})</p>
              </div>

              <div className="pt-8 border-t border-black mt-6 signature-block">
                <div className="grid grid-cols-4 gap-2 text-center text-[11px]">
                  <div>
                    <p className="font-bold uppercase">Giám đốc</p>
                    <p className="italic text-[10px]">(Ký, họ tên, đóng dấu)</p>
                    <div className="h-20" />
                  </div>
                  <div>
                    <p className="font-bold uppercase">Kế toán trưởng</p>
                    <p className="italic text-[10px]">(Ký, họ tên)</p>
                    <div className="h-20" />
                  </div>
                  <div>
                    <p className="font-bold uppercase">Thủ quỹ / Thủ kho</p>
                    <p className="italic text-[10px]">(Ký, họ tên)</p>
                    <div className="h-20" />
                  </div>
                  <div>
                    <p className="font-bold uppercase">Người lập biểu</p>
                    <p className="italic text-[10px]">(Ký, họ tên)</p>
                    <div className="h-20" />
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* MODAL LẬP CHỨNG TỪ MỚI VÀO KHO TỆP */}
      {isNewVoucherModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto no-print">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-6 border border-slate-100 space-y-4 my-8">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-xl bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center font-bold">
                  <i className="ph ph-plus-circle text-lg"></i>
                </div>
                <h3 className="font-bold text-slate-900 text-sm">
                  Lập Chứng Từ Mới Vào Kho Tệp ({newVoucherForm.voucher_type})
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsNewVoucherModalOpen(false)}
                className="w-8 h-8 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center"
              >
                <i className="ph ph-x text-sm"></i>
              </button>
            </div>

            <form onSubmit={handleSaveNewVoucher} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Loại Chứng Từ:</label>
                  <select
                    value={newVoucherForm.voucher_type}
                    onChange={(e) => {
                      const t = e.target.value;
                      const autoNo = generateVoucherNo ? generateVoucherNo(t, newVoucherForm.voucher_date) : `${t}-2611-0099`;
                      let defDebit = '1111';
                      let defCredit = '131-KL';
                      if (t === 'PC') { defDebit = '331'; defCredit = '1111'; }
                      else if (t === 'BC') { defDebit = '1121'; defCredit = '131'; }
                      else if (t === 'BN') { defDebit = '331'; defCredit = '1121'; }
                      else if (t === 'NK') { defDebit = '1561'; defCredit = '331'; }
                      else if (t === 'XK') { defDebit = '632'; defCredit = '1561'; }
                      else if (t === 'PKT' || t === 'NVK') { defDebit = '642'; defCredit = '1111'; }
                      setNewVoucherForm((prev) => ({
                        ...prev,
                        voucher_type: t,
                        voucher_no: autoNo,
                        debit_account: defDebit,
                        credit_account: defCredit,
                      }));
                    }}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-bold text-slate-800"
                  >
                    <option value="PT">PT - Phiếu Thu Tiền Mặt (Mẫu 01-TT)</option>
                    <option value="PC">PC - Phiếu Chi Tiền Mặt (Mẫu 02-TT)</option>
                    <option value="BC">BC - Giấy Báo Có Ngân Hàng (Mẫu 01-NH)</option>
                    <option value="BN">BN - Giấy Báo Nợ Ngân Hàng (Mẫu 02-NH)</option>
                    <option value="NK">NK - Phiếu Nhập Kho (Mẫu 01-VT)</option>
                    <option value="XK">XK - Phiếu Xuất Kho (Mẫu 02-VT)</option>
                    <option value="PKT">PKT - Phiếu Kế Toán / Nghiệp Vụ Khác</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Ngày Chứng Từ:</label>
                  <input
                    type="date"
                    value={newVoucherForm.voucher_date}
                    onChange={(e) => {
                      const d = e.target.value;
                      const autoNo = generateVoucherNo ? generateVoucherNo(newVoucherForm.voucher_type, d) : newVoucherForm.voucher_no;
                      setNewVoucherForm((prev) => ({
                        ...prev,
                        voucher_date: d,
                        voucher_no: autoNo,
                      }));
                    }}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-semibold text-slate-800"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Số Chứng Từ (Tự Động):</label>
                  <input
                    type="text"
                    value={newVoucherForm.voucher_no}
                    onChange={(e) => setNewVoucherForm((prev) => ({ ...prev, voucher_no: e.target.value }))}
                    className="w-full px-3 py-2 bg-[var(--teal-soft)] border border-[var(--teal)]/30 rounded-xl font-mono font-bold text-[var(--teal)]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Cửa Hàng / Đơn Vị:</label>
                  <select
                    value={newVoucherForm.station_id}
                    onChange={(e) => setNewVoucherForm((prev) => ({ ...prev, station_id: e.target.value }))}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl font-semibold text-slate-800"
                  >
                    {stations.map((s) => (
                      <option key={s.id || s.code} value={s.code}>
                        {s.code} - {s.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Họ Tên Người Nộp / Nhận / Đối Tác:</label>
                  <input
                    type="text"
                    placeholder="VD: Nguyễn Văn A / Petrolimex SG..."
                    value={newVoucherForm.partner_name}
                    onChange={(e) => setNewVoucherForm((prev) => ({ ...prev, partner_name: e.target.value }))}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl font-semibold text-slate-800"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Địa Chỉ / Đơn Vị:</label>
                  <input
                    type="text"
                    placeholder="VD: 123 Tô Ký, Hóc Môn, TP.HCM"
                    value={newVoucherForm.partner_address}
                    onChange={(e) => setNewVoucherForm((prev) => ({ ...prev, partner_address: e.target.value }))}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-slate-800"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Mã Số Thuế (Nếu Có):</label>
                  <input
                    type="text"
                    placeholder="VD: 0300555450"
                    value={newVoucherForm.partner_tax_code}
                    onChange={(e) => setNewVoucherForm((prev) => ({ ...prev, partner_tax_code: e.target.value }))}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl font-mono text-slate-800"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Nội Dung / Lý Do Nghiệp Vụ:</label>
                <input
                  type="text"
                  placeholder="VD: Thu tiền bán lẻ xăng dầu ca 1 nộp két..."
                  value={newVoucherForm.reason}
                  onChange={(e) => setNewVoucherForm((prev) => ({ ...prev, reason: e.target.value }))}
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-[var(--radius-md)] font-semibold text-slate-800"
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Tài Khoản Nợ:</label>
                  <input
                    type="text"
                    value={newVoucherForm.debit_account}
                    onChange={(e) => setNewVoucherForm((prev) => ({ ...prev, debit_account: e.target.value }))}
                    className="w-full px-3 py-2 bg-[var(--teal-soft)] border border-[var(--teal)]/30 rounded-[var(--radius-md)] font-mono font-bold text-[var(--teal)]"
                    required
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Tài Khoản Có:</label>
                  <input
                    type="text"
                    value={newVoucherForm.credit_account}
                    onChange={(e) => setNewVoucherForm((prev) => ({ ...prev, credit_account: e.target.value }))}
                    className="w-full px-3 py-2 bg-emerald-50 border border-emerald-200 rounded-[var(--radius-md)] font-mono font-bold text-emerald-800"
                    required
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Số Tiền (VNĐ):</label>
                  <input
                    type="number"
                    placeholder="0"
                    value={newVoucherForm.amount}
                    onChange={(e) => setNewVoucherForm((prev) => ({ ...prev, amount: e.target.value }))}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-[var(--radius-md)] font-mono font-bold text-slate-900 text-right text-sm"
                    required
                  />
                </div>
              </div>

              {Number(newVoucherForm.amount || 0) > 0 && (
                <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/60 text-slate-700 italic">
                  <b>Số tiền bằng chữ:</b> {numberToVietnameseWords(Number(newVoucherForm.amount || 0))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Số Chứng Từ Kèm Theo:</label>
                  <input
                    type="number"
                    value={newVoucherForm.attached_docs_count}
                    onChange={(e) => setNewVoucherForm((prev) => ({ ...prev, attached_docs_count: Number(e.target.value) }))}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-[var(--radius-md)]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Ghi Chú Chứng Từ Kèm:</label>
                  <input
                    type="text"
                    placeholder="VD: Hóa đơn GTGT số 0012540..."
                    value={newVoucherForm.attached_docs_note}
                    onChange={(e) => setNewVoucherForm((prev) => ({ ...prev, attached_docs_note: e.target.value }))}
                    className="w-full px-3 py-2 bg-white border border-slate-200 rounded-[var(--radius-md)]"
                  />
                </div>
              </div>

              {/* Đính kèm ảnh / PDF chứng từ gốc (Supabase Private Storage — KHÔNG Base64) */}
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Đính Kèm Chứng Từ Gốc (Ảnh / PDF ≤ 5MB — Lưu Private Storage):
                </label>
                <input
                  type="file"
                  multiple
                  accept="image/*,application/pdf"
                  onChange={handleImageUpload}
                  disabled={uploadingAttachments}
                  className="w-full text-xs text-slate-500 file:mr-3 file:py-1.5 file:px-3 file:rounded-[var(--radius-md)] file:border-0 file:text-xs file:font-semibold file:bg-[var(--teal-soft)] file:text-[var(--teal)] hover:file:bg-[var(--teal-soft)]"
                />
                {pendingVoucherFiles.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-2">
                    {pendingVoucherFiles.map((file, idx) => (
                      <div
                        key={`${file.name}-${idx}`}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--radius-md)] border border-teal-200 bg-teal-50/70 text-[11px] font-semibold text-teal-900"
                      >
                        <i className={`ph ${file.type === 'application/pdf' ? 'ph-file-pdf text-rose-600' : 'ph-image text-teal-700'}`} />
                        <span className="max-w-[160px] truncate">{file.name}</span>
                        <span className="text-slate-500">({Math.round(file.size / 1024)} KB)</span>
                        <button
                          type="button"
                          onClick={() => setPendingVoucherFiles((prev) => prev.filter((_, i) => i !== idx))}
                          className="ml-1 w-4 h-4 rounded-full bg-rose-600 text-white flex items-center justify-center text-[11px] cursor-pointer"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {newVoucherForm.voucher_type === 'PC' &&
                String(newVoucherForm.credit_account || '').startsWith('111') &&
                Number(newVoucherForm.amount || 0) >= 5000000 && (
                <div className="p-3.5 rounded-lg bg-[#FDE8DD] border border-[#F4C4B0] space-y-2.5 text-xs">
                  <div className="font-bold text-[#D9480F]">
                    Chặn cứng chi tiền mặt &ge; 5.000.000 đ (Quy chế QC-02 / NĐ 181/2025)
                  </div>
                  <p className="text-[11px] text-[#12232B]">
                    Khoản chi từ 5 triệu đồng trở lên bắt buộc thanh toán chuyển khoản ngân hàng. Chỉ cho phép ghi sổ khi có hồ sơ ngoại lệ đã được Giám đốc (DIRECTOR) phê duyệt:
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block font-semibold text-[#12232B] mb-1">
                        Mã hồ sơ ngoại lệ (Giám đốc duyệt) *
                      </label>
                      <input
                        type="text"
                        placeholder="VD: QD-NL-2611-01"
                        value={newVoucherForm.approvedExceptionRef || ''}
                        onChange={(e) =>
                          setNewVoucherForm((prev) => ({ ...prev, approvedExceptionRef: e.target.value }))
                        }
                        className="w-full px-3 py-1.5 bg-white border border-[#D5DEDC] rounded-md font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-[#12232B] mb-1">
                        Lý do ngoại lệ bắt buộc (&ge; 10 ký tự) *
                      </label>
                      <input
                        type="text"
                        placeholder="Ghi rõ căn cứ được Giám đốc chấp thuận..."
                        value={newVoucherForm.exceptionReason || ''}
                        onChange={(e) =>
                          setNewVoucherForm((prev) => ({ ...prev, exceptionReason: e.target.value }))
                        }
                        className="w-full px-3 py-1.5 bg-white border border-[#D5DEDC] rounded-md"
                      />
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsNewVoucherModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-[var(--radius-md)] font-bold"
                >
                  Hủy Bỏ
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-[var(--radius-md)] font-bold flex items-center gap-1.5"
                >
                  <i className="ph ph-check"></i> Lưu Vào Kho Tệp & Ghi Sổ
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {confirmDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#12232B]/40 p-4 print:hidden">
          <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] max-w-md w-full border border-[var(--line)] overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--line)] flex items-center justify-between gap-2">
              <h3 className="text-[15px] font-semibold text-[var(--ink)]">{confirmDialog.title}</h3>
              <button
                type="button"
                onClick={() => setConfirmDialog(null)}
                className="w-8 h-8 rounded-[var(--radius-sm)] text-[var(--ink-2)] hover:bg-[var(--surface-muted)] flex items-center justify-center cursor-pointer"
              >
                <i className="ph ph-x text-base" />
              </button>
            </div>
            <div className="p-5 text-xs text-[var(--ink-2)] leading-relaxed">
              {confirmDialog.message}
            </div>
            <div className="px-5 py-3.5 bg-[var(--surface-muted)] border-t border-[var(--line)] flex justify-end gap-2">
              <Button type="button" variant="secondary" size="lg" onClick={() => setConfirmDialog(null)}>
                Hủy
              </Button>
              <Button
                type="button"
                variant={confirmDialog.tone === 'danger' ? 'danger' : 'primary'}
                size="lg"
                onClick={confirmDialog.onConfirm}
              >
                {confirmDialog.confirmLabel || 'Xác nhận'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL XEM CHI TIẾT VÀ IN A4 CHỨNG TỪ (SHARED COMPONENT) */}
      <VoucherPreviewModal
        isOpen={Boolean(previewVoucherNo || previewVoucherData)}
        voucherNo={previewVoucherNo}
        voucherData={previewVoucherData}
        onClose={() => {
          setPreviewVoucherNo(null);
          setPreviewVoucherData(null);
        }}
      />

      {/* MODAL IN A4 CHỨNG TỪ ĐẶT HÀNG / ĐỀ XUẤT MUA HÀNG / ĐỀ NGHỊ THANH TOÁN */}
      {procurementPrintState && (
        <ProcurementPrintModal
          docType={procurementPrintState.docType}
          record={procurementPrintState.record}
          companyLegal={companyLegal}
          stationName={procurementPrintState.stationName || ''}
          onClose={() => setProcurementPrintState(null)}
        />
      )}
    </div>
  );
}
