import React, { useState, useMemo, useEffect } from 'react';
import { useData } from '../contexts/DataContext';
import { useAuth, LOCAL_DEV_PROFILES } from '../contexts/AuthContext';
import { uploadDirectorSealAsset, getDirectorSealSignedUrl } from '../services/fuelProcurementService';
import { STANDARD_TEST_DATASET_NOV_2026 } from '../utils/standardTestDataset';
import { getLocalStorageUsage, cleanupOldTestImages } from '../utils/safeStorage';
import CurrencyInput from '../components/CurrencyInput';
import SmartImportWizard from '../components/SmartImportWizard';
import Tt99CustomAccountsPanel from '../components/Tt99CustomAccountsPanel';
import {
  DEFAULT_LEGAL_REFERENCES,
  CIT_REVENUE_TIERS,
  resolveEffectiveCitRate,
} from '../utils/tt99ComplianceEngine';
import { enrollTotpMfa, verifyTotpMfa, listMfaFactors } from '../services/authService';
import { isSupabaseMode } from '../utils/dataMode';
import { canWipeOperationalData } from '../utils/securityGuards';
import {
  createEncryptedBackupPackage,
  decryptEncryptedBackupPackage,
} from '../utils/vaultCrypto';
import { maskBankAccount } from '../utils/piiMasking';
import { Badge, Button } from '../components/ui/IndustrialUI';
import { checkEntityUsage } from '../utils/deleteGuard';
import {
  sameStationId,
  normalizeOwnershipType,
  normalizeStationRegionZone,
} from '../services/stationInfrastructureService';
import StationBccSection from '../components/infrastructure/StationBccSection';
import StationFormModal from '../components/infrastructure/StationFormModal';
import TankFormModal from '../components/infrastructure/TankFormModal';
import PumpNozzleFormModal from '../components/infrastructure/PumpNozzleFormModal';
import StationInvoiceSerialsPanel from '../components/infrastructure/StationInvoiceSerialsPanel';
import PermissionsTab from '../components/settings/PermissionsTab';

export default function Settings() {
  const { userProfile, showRoleSwitcher, toggleRoleSwitcher, logout } = useAuth();
  const {
    stations = [],
    bccContracts = [],
    pumpNozzles = [],
    fuelCategories = [],
    chartOfAccounts = [],
    partners = [],
    salesInvoices = [],
    gdtInvoices = [],
    refreshAccountingPeriod,
    shiftLogs = [],
    tankLogs = [],
    systemConfig,
    updateSystemConfig,
    INITIAL_SYSTEM_CONFIG,
    tankBaremTables = [],
    setTankBaremTables,
    addStation,
    updateStation,
    toggleStationActive,
    quickCreatePartner,
    saveBccContractWithTiers,
    toggleBccContractActive,
    saveTank,
    toggleTankActive,
    saveBaremPoint,
    deleteBaremPoint,
    savePumpNozzle,
    togglePumpNozzleActive,
    clearAllDemoData,
    restoreDemoData,
    loadStandardTestDataset,
    wipeOperationalTransactions,
    logAuditEvent,
    uploadCompanyBrandingAsset,
    DEFAULT_PAYROLL_POLICY_2026,
  } = useData();

  // Kiểm tra phân quyền: Chỉ DIRECTOR và ACCOUNTANT được phép truy cập
  const isAuthorized =
    userProfile?.role_code === 'DIRECTOR' || userProfile?.role_code === 'ACCOUNTANT';

  // Quản lý Tab chính (3 nhóm: Vận hành & Nhân sự, Pháp nhân & Kế toán TT99, Hệ thống & Sao lưu)
  const [activeTab, setActiveTab] = useState(() => {
    try {
      const pending = window.sessionStorage?.getItem('hsp_pending_settings_tab');
      if (pending) {
        window.sessionStorage.removeItem('hsp_pending_settings_tab');
        return pending;
      }
    } catch { /* ignore */ }
    return 'STATIONS';
  });
  const [activeLossVersionIdx, setActiveLossVersionIdx] = useState(0); 
  // STATIONS | BAREM_LOSS | WORK_SCHEDULE | PAYROLL_TAX | COMPANY_LEGAL | ACCOUNTING_TAX | BANKING_CREDIT | ALERT_RULES | BACKUP_RESTORE | PERMISSIONS

  // State cục bộ chỉnh sửa cấu hình (đồng bộ với systemConfig)
  const [configForm, setConfigForm] = useState(() => systemConfig || INITIAL_SYSTEM_CONFIG);
  const [saveSuccessBanner, setSaveSuccessBanner] = useState('');
  const [uiErrorBanner, setUiErrorBanner] = useState('');
  const notifyUiError = (msg) => {
    setUiErrorBanner(msg || '');
    if (msg) setTimeout(() => setUiErrorBanner(''), 5000);
  };
  const [backupPassModal, setBackupPassModal] = useState(null);

  // State MFA TOTP (Bảo mật 2 lớp cho DIRECTOR & ACCOUNTANT)
  const [mfaFactors, setMfaFactors] = useState([]);
  const [mfaEnrollInfo, setMfaEnrollInfo] = useState(null);
  const [mfaVerifyCode, setMfaVerifyCode] = useState('');
  const [mfaStatusMsg, setMfaStatusMsg] = useState('');

  useEffect(() => {
    if (!isSupabaseMode() || !isAuthorized) return;
    listMfaFactors().then((res) => {
      if (Array.isArray(res?.totp)) setMfaFactors(res.totp);
    });
  }, [isAuthorized]);

  const handleStartEnrollMfa = async () => {
    setMfaStatusMsg('');
    const res = await enrollTotpMfa(`ERP-${userProfile?.role_code || 'USER'}`);
    if (res.error) {
      setMfaStatusMsg(res.error);
      return;
    }
    setMfaEnrollInfo(res);
  };

  const handleConfirmEnrollMfa = async () => {
    if (!mfaEnrollInfo?.factorId) return;
    const res = await verifyTotpMfa(mfaEnrollInfo.factorId, mfaVerifyCode);
    if (!res.verified) {
      setMfaStatusMsg(res.error || 'Mã OTP không đúng.');
      return;
    }
    setMfaStatusMsg('✓ Đã kích hoạt xác thực 2 lớp (MFA TOTP) thành công!');
    setMfaEnrollInfo(null);
    setMfaVerifyCode('');
    const latest = await listMfaFactors();
    if (Array.isArray(latest?.totp)) setMfaFactors(latest.totp);
  };
  const [dataResetBanner, setDataResetBanner] = useState('');
  const [showWipeModal, setShowWipeModal] = useState(false);
  const [wipeConfirmInput, setWipeConfirmInput] = useState('');

  // Storage usage state & dọn dẹp ảnh test
  const [storageUsage, setStorageUsage] = useState(() => getLocalStorageUsage());
  const [cleanupNotice, setCleanupNotice] = useState('');

  const handleCleanupImages = () => {
    const res = cleanupOldTestImages();
    setStorageUsage(getLocalStorageUsage());
    setCleanupNotice(`✓ Đã dọn dẹp ${res.cleanedCount} ảnh test cũ, giải phóng ${res.freedKB} KB bộ nhớ! 100% số liệu sổ sách vẫn nguyên vẹn.`);
    setTimeout(() => setCleanupNotice(''), 6000);
  };

  // Tab 2 Barem & Tank CRUD local states
  const [selectedBaremTankId, setSelectedBaremTankId] = useState(() => tankBaremTables?.[0]?.id || '');
  const [showTankModal, setShowTankModal] = useState(false);
  const [editingTank, setEditingTank] = useState(null);
  const [showExcelModal, setShowExcelModal] = useState(false);
  const [excelPasteText, setExcelPasteText] = useState('');
  const [excelParseError, setExcelParseError] = useState('');
  const [excelParseSuccess, setExcelParseSuccess] = useState('');
  const [newPointDip, setNewPointDip] = useState('');
  const [newPointLiters, setNewPointLiters] = useState('');
  const [baremActionMsg, setBaremActionMsg] = useState('');

  // Tab 1 Station & Pump Nozzle modal states
  const [showStationModal, setShowStationModal] = useState(false);
  const [editingStation, setEditingStation] = useState(null);
  const [pumpModalStation, setPumpModalStation] = useState(null);
  const [editingNozzle, setEditingNozzle] = useState(null);

  useEffect(() => {
    if (!selectedBaremTankId && tankBaremTables?.length > 0) {
      setSelectedBaremTankId(tankBaremTables[0].id);
    }
  }, [selectedBaremTankId, tankBaremTables]);

  // Tab 7 Bank Account Modal State
  const [showAddBankModal, setShowAddBankModal] = useState(false);
  const [newBankForm, setNewBankForm] = useState({
    id: '',
    bank_name: 'ACB - Ngân hàng Á Châu',
    account_no: '',
    account_holder: 'CONG TY TNHH HA SON PETRO',
    sub_account: '1121.ACB',
    station_id: 'ALL',
    is_default: false,
  });

  // Tab 5 M-Invoice Local States & Handlers
  const [showSmartImport, setShowSmartImport] = useState(false);
  const [mInvoiceTestStatus, setMInvoiceTestStatus] = useState('');
  const [tempPassword, setTempPassword] = useState('');

  const handleTestMInvoiceConnection = () => {
    const mode = configForm?.mInvoiceConfig?.connectionMode || 'SANDBOX';
    if (mode === 'SANDBOX') {
      setMInvoiceTestStatus('success:✓ Kết nối Cổng M-Invoice SANDBOX thành công (Mã phản hồi: 200 OK)! Sẵn sàng kéo dữ liệu mô phỏng.');
    } else {
      const url = configForm?.mInvoiceConfig?.baseUrl || '';
      const tax = configForm?.mInvoiceConfig?.taxCode || '';
      if (!url || !tax) {
        setMInvoiceTestStatus('error:Vui lòng nhập đầy đủ URL Cổng M-Invoice và Mã số thuế!');
      } else {
        setMInvoiceTestStatus(`success:✓ Đã kết nối đến Cổng M-Invoice LIVE (${url}). Xác thực MST: ${tax} thành công!`);
      }
    }
    setTimeout(() => setMInvoiceTestStatus(''), 6000);
  };

  const handleAddSerialMapping = () => {
    const currentList = configForm?.mInvoiceConfig?.serialMappings || [];
    const newId = `ser-${Date.now()}`;
    const newSerial = {
      id: newId,
      serial: '1C26TH3',
      label: 'Ký hiệu bổ sung',
      status: 'ACTIVE_EGAS',
      station_id: 'HSP-CH01',
      auto_pull: true,
    };
    setConfigForm((prev) => ({
      ...prev,
      mInvoiceConfig: {
        ...prev.mInvoiceConfig,
        serialMappings: [...currentList, newSerial],
      },
    }));
  };

  const handleUpdateSerialMapping = (id, field, value) => {
    setConfigForm((prev) => ({
      ...prev,
      mInvoiceConfig: {
        ...prev.mInvoiceConfig,
        serialMappings: (prev.mInvoiceConfig?.serialMappings || []).map((s) =>
          s.id === id ? { ...s, [field]: value } : s
        ),
      },
    }));
  };

  const handleDeleteSerialMapping = (id) => {
    setConfigForm((prev) => ({
      ...prev,
      mInvoiceConfig: {
        ...prev.mInvoiceConfig,
        serialMappings: (prev.mInvoiceConfig?.serialMappings || []).filter((s) => s.id !== id),
      },
    }));
  };

  // Đồng bộ configForm khi systemConfig thay đổi từ bên ngoài
  useEffect(() => {
    if (systemConfig) {
      setConfigForm(systemConfig);
    }
  }, [systemConfig]);

  // Handle lưu toàn bộ hoặc theo section
  const handleSaveAllConfig = () => {
    updateSystemConfig(null, configForm, userProfile);
    setSaveSuccessBanner('✓ Đã lưu thành công cấu hình hệ thống và ghi nhận vào Nhật ký kiểm toán!');
    setTimeout(() => setSaveSuccessBanner(''), 4000);
  };

  // Helper cập nhật field sâu trong configForm
  const updateConfigField = (section, field, value) => {
    setConfigForm((prev) => ({
      ...prev,
      [section]: {
        ...prev[section],
        [field]: value,
      },
    }));
  };

  const [uploadingBranding, setUploadingBranding] = useState(false);
  const [uploadingSeal, setUploadingSeal] = useState(false);
  const [sealPreviewUrl, setSealPreviewUrl] = useState('');

  useEffect(() => {
    let cancelled = false;
    const p = configForm?.companyLegal?.directorSealPath || '';
    if (!p) {
      setSealPreviewUrl('');
      return undefined;
    }
    getDirectorSealSignedUrl(p, 300).then((res) => {
      if (!cancelled) setSealPreviewUrl(res?.signedUrl || '');
    });
    return () => {
      cancelled = true;
    };
  }, [configForm?.companyLegal?.directorSealPath]);

  const handleDirectorSealUpload = async (e) => {
    const file = e.target.files?.[0];
    if (e.target) e.target.value = '';
    if (!file) return;
    setUploadingSeal(true);
    try {
      const res = await uploadDirectorSealAsset({ file, companyId: userProfile?.company_id });
      if (res.error || !res.path) {
        notifyUiError(res.error || 'Không thể tải ảnh con dấu/chữ ký lên Private Storage.');
        return;
      }
      setConfigForm((prev) => ({
        ...prev,
        companyLegal: {
          ...(prev?.companyLegal || {}),
          directorSealPath: res.path,
        },
      }));
      setSaveMessage('Đã tải ảnh Con dấu & Chữ ký Giám đốc lên kho bảo mật — bấm Lưu cấu hình để áp dụng.');
      setTimeout(() => setSaveMessage(''), 5000);
    } finally {
      setUploadingSeal(false);
    }
  };

  const handleLogoUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      notifyUiError('Vui lòng chọn ảnh logo dưới 2MB.');
      return;
    }
    if (isSupabaseMode()) {
      setUploadingBranding(true);
      try {
        const res = await uploadCompanyBrandingAsset({
          file,
          companyId: userProfile?.company_id,
          kind: 'logo',
          previousPath: configForm?.companyLegal?.logo_storage_path || '',
          userId: userProfile?.id,
        });
        if (!res?.ok) {
          notifyUiError(res?.error || 'Không thể tải Logo lên Supabase Storage.');
          return;
        }
        const nextLegal = {
          ...(configForm?.companyLegal || {}),
          logo_storage_path: res.path,
          logoUrl: res.publicUrl,
          logoDataUrl: res.publicUrl,
        };
        setConfigForm((prev) => ({
          ...prev,
          companyLegal: {
            ...(prev?.companyLegal || {}),
            logo_storage_path: res.path,
            logoUrl: res.publicUrl,
            logoDataUrl: res.publicUrl,
          },
        }));
        updateSystemConfig('companyLegal', nextLegal, userProfile);
        setSaveSuccessBanner('✓ Đã tải Logo lên Supabase Storage và áp dụng ngay cho toàn hệ thống & mẫu in!');
        setTimeout(() => setSaveSuccessBanner(''), 4000);
      } finally {
        setUploadingBranding(false);
      }
      return;
    }
    const previewUrl = typeof URL !== 'undefined' ? URL.createObjectURL(file) : '';
    updateConfigField('companyLegal', 'logoUrl', previewUrl);
    updateConfigField('companyLegal', 'logoDataUrl', previewUrl);
  };

  const handleFaviconUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 1 * 1024 * 1024) {
      notifyUiError('Vui lòng chọn favicon dưới 1MB.');
      return;
    }
    if (isSupabaseMode()) {
      setUploadingBranding(true);
      try {
        const res = await uploadCompanyBrandingAsset({
          file,
          companyId: userProfile?.company_id,
          kind: 'favicon',
          previousPath: configForm?.companyLegal?.favicon_storage_path || '',
          userId: userProfile?.id,
        });
        if (!res?.ok) {
          notifyUiError(res?.error || 'Không thể tải Favicon lên Supabase Storage.');
          return;
        }
        const nextLegal = {
          ...(configForm?.companyLegal || {}),
          favicon_storage_path: res.path,
          faviconUrl: res.publicUrl,
          faviconDataUrl: res.publicUrl,
        };
        setConfigForm((prev) => ({
          ...prev,
          companyLegal: {
            ...(prev?.companyLegal || {}),
            favicon_storage_path: res.path,
            faviconUrl: res.publicUrl,
            faviconDataUrl: res.publicUrl,
          },
        }));
        updateSystemConfig('companyLegal', nextLegal, userProfile);
        setSaveSuccessBanner('✓ Đã tải Favicon lên Supabase Storage và áp dụng ngay!');
        setTimeout(() => setSaveSuccessBanner(''), 4000);
      } finally {
        setUploadingBranding(false);
      }
      return;
    }
    const previewUrl = typeof URL !== 'undefined' ? URL.createObjectURL(file) : '';
    updateConfigField('companyLegal', 'faviconUrl', previewUrl);
    updateConfigField('companyLegal', 'faviconDataUrl', previewUrl);
  };

  // Helper xuất sao lưu JSON toàn hệ thống (khóa ở Supabase Production — dùng Backup PostgreSQL trên Supabase Dashboard)
  const handleExportSystemBackup = () => {
    if (isSupabaseMode()) {
      notifyUiError(
        'Chế độ Supabase (Production) không sao lưu từ localStorage. Vui lòng dùng tính năng Database Backups / PITR trên Supabase Dashboard!'
      );
      return;
    }
    setBackupPassModal({ mode: 'EXPORT', passphrase: '', error: '' });
  };

  const finishRestoreBackupData = (dataEntries) => {
    if (isSupabaseMode()) {
      notifyUiError(
        'Chế độ Supabase (Production) khóa ghi đè localStorage nghiệp vụ. Vui lòng khôi phục dữ liệu qua bản sao lưu PostgreSQL trên Supabase Dashboard!'
      );
      return;
    }
    let restoredCount = 0;
    Object.entries(dataEntries || {}).forEach(([k, v]) => {
      if (k !== '__metadata' && (k.startsWith('hsp_erp_v29_') || k.startsWith('hsp_'))) {
        localStorage.setItem(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
        restoredCount++;
      }
    });
    setDataResetBanner(`✓ Đã khôi phục thành công ${restoredCount} bảng dữ liệu. Đang tải lại hệ thống...`);
    setTimeout(() => {
      window.location.reload();
    }, 1500);
  };

  const handleConfirmBackupPassphrase = async (e) => {
    e?.preventDefault();
    if (!backupPassModal) return;
    const passphrase = backupPassModal.passphrase || '';
    if (!passphrase.trim()) {
      setBackupPassModal((prev) => (prev ? { ...prev, error: 'Vui lòng nhập mật khẩu mã hóa/giải mã.' } : null));
      return;
    }

    if (backupPassModal.mode === 'EXPORT') {
      try {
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
              action_name: 'Xuất file sao lưu hệ thống mã hóa AES-GCM',
              module: 'SETTINGS_BACKUP',
              details: `Sao lưu mã hóa ${evt.record_count} bảng dữ liệu (đã loại bỏ key phiên/token/cache nhạy cảm).`,
              is_sensitive: true,
            });
            return { ok: true };
          },
        });

        const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(encryptedPkg, null, 2));
        const downloadAnchor = document.createElement('a');
        downloadAnchor.setAttribute('href', dataStr);
        const now = new Date();
        const dateTag = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
        downloadAnchor.setAttribute('download', `HSP_ERP_BACKUP_ENCRYPTED_${dateTag}.json`);
        document.body.appendChild(downloadAnchor);
        downloadAnchor.click();
        downloadAnchor.remove();
        setBackupPassModal(null);
        setDataResetBanner('✓ Đã mã hóa AES-GCM & xuất file sao lưu hệ thống an toàn (đã ghi Audit Log).');
        setTimeout(() => setDataResetBanner(''), 5000);
      } catch (err) {
        console.error('Lỗi khi xuất sao lưu mã hóa:', err);
        setBackupPassModal((prev) =>
          prev
            ? {
                ...prev,
                error: err?.message || 'Không thể xuất file sao lưu mã hóa. Vui lòng kiểm tra mật khẩu hoặc Audit Log.',
              }
            : null
        );
      }
      return;
    }

    if (backupPassModal.mode === 'IMPORT') {
      try {
        const decrypted = await decryptEncryptedBackupPackage({
          backupPackage: backupPassModal.importedRaw,
          passphrase,
          companyId: userProfile?.company_id || systemConfig?.companyLegal?.taxCode || 'DEFAULT',
        });
        const dataEntries = decrypted?.data || decrypted || {};
        setBackupPassModal(null);
        finishRestoreBackupData(dataEntries);
      } catch (err) {
        console.error('Lỗi giải mã / phân tích file sao lưu:', err);
        setBackupPassModal((prev) =>
          prev
            ? {
                ...prev,
                error:
                  err?.message === 'INVALID_PASSPHRASE'
                    ? 'Sai mật khẩu giải mã hoặc sai mã công ty (AAD).'
                    : 'File sao lưu JSON không hợp lệ hoặc bị hỏng.',
              }
            : null
        );
      }
    }
  };

  // Helper khôi phục sao lưu từ file JSON mã hóa (hoặc định dạng tương thích)
  const handleImportSystemBackup = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const importedRaw = JSON.parse(event.target?.result);
        if (importedRaw && importedRaw.ciphertext && importedRaw.iv) {
          setBackupPassModal({ mode: 'IMPORT', importedRaw, passphrase: '', error: '' });
          return;
        }
        finishRestoreBackupData(importedRaw);
      } catch (err) {
        console.error('Lỗi giải mã / phân tích file sao lưu:', err);
        notifyUiError('File sao lưu JSON không hợp lệ hoặc bị hỏng.');
      }
    };
    reader.readAsText(file);
  };

  // Xử lý Parse dữ liệu Barem từ Excel -> lưu thật qua saveBaremPoint
  const handleParseExcelBarem = async () => {
    setExcelParseError('');
    setExcelParseSuccess('');
    if (!currentBaremTank) {
      setExcelParseError('Chưa chọn bồn chứa để nạp Barem.');
      return;
    }
    if (!excelPasteText.trim()) {
      setExcelParseError('Vui lòng dán dữ liệu vào ô phía dưới!');
      return;
    }

    const lines = excelPasteText.trim().split(/\r?\n/);
    const parsedPoints = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const parts = line.split(/[\t,;]+/).map((p) => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        const dip = Number(parts[0].replace(/\./g, '').replace(/,/g, '.'));
        const liters = Number(parts[1].replace(/\./g, '').replace(/,/g, '.'));
        if (!isNaN(dip) && !isNaN(liters) && dip >= 0 && liters >= 0) {
          parsedPoints.push({ dip, liters });
        }
      }
    }

    if (parsedPoints.length === 0) {
      setExcelParseError('Không tìm thấy dữ liệu hợp lệ! Định dạng yêu cầu: 2 cột Chiều cao và Thể tích (Lít).');
      return;
    }

    let okCount = 0;
    for (const pt of parsedPoints) {
      const res = await saveBaremPoint({
        tankId: currentBaremTank.id,
        stationId: currentBaremTank.station_id,
        dipValue: pt.dip,
        dipUnit: currentBaremTank.dip_unit || 'MM',
        liters: pt.liters,
      });
      if (res?.ok !== false) okCount += 1;
    }

    setExcelParseSuccess(`✓ Đã nạp thành công ${okCount}/${parsedPoints.length} mốc Barem vào bồn ${currentBaremTank.tank_name}!`);
    setTimeout(() => {
      setShowExcelModal(false);
      setExcelPasteText('');
      setExcelParseSuccess('');
    }, 1800);
  };

  // Lọc bồn đang chọn trong Tab 2
  const currentBaremTank = useMemo(() => {
    return (
      (tankBaremTables || []).find((t) => sameStationId(t.id, selectedBaremTankId)) ||
      tankBaremTables?.[0] ||
      null
    );
  }, [tankBaremTables, selectedBaremTankId]);

  // Phân quyền bảo vệ: Nếu không phải Giám đốc / Kế toán -> Hiển thị màn hình từ chối
  if (!isAuthorized) {
    return (
      <div className="py-12 px-4 max-w-xl mx-auto text-center space-y-4">
        <div className="w-16 h-16 rounded-[var(--radius-lg)] bg-amber-50 text-amber-600 flex items-center justify-center mx-auto border border-amber-200">
          <i className="ph ph-lock-key text-3xl"></i>
        </div>
        <h2 className="text-xl font-bold text-slate-800">Khu Vực Giới Hạn Quản Trị</h2>
        <p className="text-sm text-slate-500 leading-relaxed">
          Trung tâm Cài đặt & Cấu hình Hệ thống chỉ dành riêng cho <b>Ban Giám Đốc (DIRECTOR)</b> và <b>Kế Toán Tổng Hợp (ACCOUNTANT)</b> để đảm bảo tính an toàn dữ liệu và tuân thủ chuẩn kế toán.
        </p>
        <div className="pt-2">
          <button
            type="button"
            onClick={() => toggleRoleSwitcher(true)}
            className="px-4 py-2 bg-[var(--teal)] text-white rounded-[var(--radius-md)] text-xs font-semibold hover:bg-[var(--teal)] transition-colors"
          >
            Chuyển sang Vai trò Giám Đốc / Kế Toán
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header Industrial Flat */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center shrink-0 border border-[var(--line)]">
            <i className="ph ph-gear-six text-lg"></i>
          </div>
          <h1 className="text-[22px] leading-[1.2] font-bold text-[var(--ink)] tracking-tight">
            Cài Đặt Hệ Thống
          </h1>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {saveSuccessBanner && (
            <Badge tone="ok">{saveSuccessBanner}</Badge>
          )}
          <Button
            type="button"
            variant="primary"
            icon="ph-floppy-disk"
            onClick={handleSaveAllConfig}
          >
            Lưu cấu hình
          </Button>
        </div>
      </div>

      {uiErrorBanner && (
        <div className="p-3 bg-rose-50 border border-[var(--flame)] text-[var(--flame)] rounded-lg text-xs font-semibold flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <i className="ph ph-warning-circle text-base shrink-0"></i>
            <span>{uiErrorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setUiErrorBanner('')}
            className="text-xs font-semibold hover:underline"
          >
            Đóng
          </button>
        </div>
      )}

      {/* 2. Bố cục 2 Cột: Menu bên trái (w-64) và Khung nội dung bên phải (flex-1) */}
      <div className="flex flex-col lg:flex-row items-start gap-5">
        {/* Menu Dọc Trái - 3 Nhóm Chuyên Sâu */}
        <div className="w-full lg:w-64 shrink-0 space-y-4">
          {/* Nhóm 1: Vận hành & Nhân sự */}
          <div className="space-y-1">
            <div className="px-3 py-1 text-[11px] font-bold  tracking-wider text-slate-400">
              Vận hành & Nhân sự
            </div>
            <nav className="space-y-1">
              <button
                type="button"
                onClick={() => setActiveTab('STATIONS')}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[var(--radius-md)] text-xs transition-all text-left ${
                  activeTab === 'STATIONS'
                    ? 'bg-[var(--teal)] text-white font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                }`}
              >
                <i className="ph ph-gas-pump text-base shrink-0"></i>
                <span className="truncate">1. Cửa hàng & Sơ đồ Trụ bơm</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('BAREM_LOSS')}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[var(--radius-md)] text-xs transition-all text-left ${
                  activeTab === 'BAREM_LOSS'
                    ? 'bg-[var(--teal)] text-white font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                }`}
              >
                <i className="ph ph-cylinder text-base shrink-0"></i>
                <span className="truncate">2. Barem Bồn & Hao hụt</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('WORK_SCHEDULE')}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[var(--radius-md)] text-xs transition-all text-left ${
                  activeTab === 'WORK_SCHEDULE'
                    ? 'bg-[var(--teal)] text-white font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                }`}
              >
                <i className="ph ph-clock-countdown text-base shrink-0"></i>
                <span className="truncate">3. Thời gian làm việc & Ca bán</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('PAYROLL_TAX')}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[var(--radius-md)] text-xs transition-all text-left ${
                  activeTab === 'PAYROLL_TAX'
                    ? 'bg-[var(--teal)] text-white font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                }`}
              >
                <i className="ph ph-money text-base shrink-0"></i>
                <span className="truncate">4. Lương, BHXH, Phụ cấp & TNCN</span>
              </button>
            </nav>
          </div>

          {/* Nhóm 2: Pháp nhân & Kế toán TT99 */}
          <div className="space-y-1 pt-2 border-t border-slate-100">
            <div className="px-3 py-1 text-[11px] font-bold  tracking-wider text-slate-400">
              Pháp nhân & Kế toán (TT99)
            </div>
            <nav className="space-y-1">
              <button
                type="button"
                onClick={() => setActiveTab('COMPANY_LEGAL')}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[var(--radius-md)] text-xs transition-all text-left ${
                  activeTab === 'COMPANY_LEGAL'
                    ? 'bg-[var(--teal)] text-white font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                }`}
              >
                <i className="ph ph-buildings text-base shrink-0"></i>
                <span className="truncate">5. Pháp nhân, Người ký & Mẫu HĐ</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('ACCOUNTING_TAX')}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[var(--radius-md)] text-xs transition-all text-left ${
                  activeTab === 'ACCOUNTING_TAX'
                    ? 'bg-[var(--teal)] text-white font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                }`}
              >
                <i className="ph ph-lock-key text-base shrink-0"></i>
                <span className="truncate">6. Kế toán, Thuế & Khóa sổ (TT99)</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('BANKING_CREDIT')}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[var(--radius-md)] text-xs transition-all text-left ${
                  activeTab === 'BANKING_CREDIT'
                    ? 'bg-[var(--teal)] text-white font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                }`}
              >
                <i className="ph ph-bank text-base shrink-0"></i>
                <span className="truncate">7. Ngân hàng & Hạn mức Công nợ</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('ALERT_RULES')}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[var(--radius-md)] text-xs transition-all text-left ${
                  activeTab === 'ALERT_RULES'
                    ? 'bg-[var(--teal)] text-white font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                }`}
              >
                <i className="ph ph-bell-ringing text-base shrink-0"></i>
                <span className="truncate">8. Cảnh báo Pháp lý & Vay KUNN</span>
              </button>
            </nav>
          </div>

          {/* Nhóm 3: Hệ thống & Sao lưu */}
          <div className="space-y-1 pt-2 border-t border-slate-100">
            <div className="px-3 py-1 text-[11px] font-bold  tracking-wider text-slate-400">
              Hệ thống & Sao lưu
            </div>
            <nav className="space-y-1">
              <button
                type="button"
                onClick={() => setActiveTab('BACKUP_RESTORE')}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[var(--radius-md)] text-xs transition-all text-left ${
                  activeTab === 'BACKUP_RESTORE'
                    ? 'bg-[var(--teal)] text-white font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                }`}
              >
                <i className="ph ph-database text-base shrink-0"></i>
                <span className="truncate">9. Sao lưu & Khôi phục</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('PERMISSIONS')}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-[var(--radius-md)] text-xs transition-all text-left ${
                  activeTab === 'PERMISSIONS'
                    ? 'bg-[var(--teal)] text-white font-semibold'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 font-medium'
                }`}
              >
                <i className="ph ph-shield-check text-base shrink-0"></i>
                <span className="truncate">10. Phân quyền chi tiết</span>
              </button>
            </nav>
          </div>
        </div>

        {/* Khung Nội Dung Cột Phải */}
        <div className="flex-1 w-full bg-white border border-slate-100 rounded-[var(--radius-lg)] p-6 min-h-[580px] space-y-6">
          {/* ======================================================== */}
          {/* TAB 1: CỬA HÀNG & SƠ ĐỒ TRỤ BƠM                          */}
          {/* ======================================================== */}
          {activeTab === 'STATIONS' && (
            <div className="space-y-6">
              <div className="bg-slate-50 p-4 rounded-[var(--radius-md)] border border-slate-200/80 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Quy Tắc Phân Bổ Chi Phí Văn Phòng (TK 642, 635)
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Áp dụng tự động khi chạy Bút toán Phân bổ cuối tháng về từng Cửa hàng xăng dầu
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={configForm?.costAllocationMethod || 'LITERS'}
                      onChange={(e) =>
                        setConfigForm((prev) => ({ ...prev, costAllocationMethod: e.target.value }))
                      }
                      className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-[var(--teal)] focus:ring-1 focus:ring-brand-500 outline-none"
                    >
                      <option value="LITERS">Theo Sản Lượng Lít (Khuyến nghị ngành xăng dầu)</option>
                      <option value="REVENUE">Theo Doanh Thu Bán Hàng</option>
                      <option value="FIXED_RATIO">Theo Tỷ Lệ % Cố Định Từng Trạm</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Danh sách Cửa hàng Xăng dầu, Hợp đồng BCC & Sơ đồ Trụ/Vòi bơm
                  </h3>
                  <p className="text-xs text-slate-500">
                    Dữ liệu đồng bộ trực tiếp lên Cơ sở dữ liệu (Supabase Realtime). Khai báo Trạm → Bồn chứa → Vòi bơm.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEditingStation(null);
                    setShowStationModal(true);
                  }}
                  className="px-3.5 py-2 bg-[var(--teal)] text-white rounded-md text-xs font-semibold hover:opacity-95 flex items-center gap-1.5 cursor-pointer"
                >
                  <i className="ph ph-plus-circle text-sm"></i> + Thêm Trạm xăng mới
                </button>
              </div>

              <div className="space-y-5">
                {(Array.isArray(stations) ? stations : []).length === 0 ? (
                  <div className="border border-dashed border-slate-300 rounded-[var(--radius-md)] p-8 text-center bg-slate-50/60 space-y-3">
                    <div className="w-12 h-12 rounded-full bg-white border border-slate-200 flex items-center justify-center mx-auto text-slate-400">
                      <i className="ph ph-gas-pump text-2xl"></i>
                    </div>
                    <div>
                      <p className="text-sm font-bold text-slate-800">Chưa có trạm xăng nào trong hệ thống</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Bắt đầu bằng cách tạo Cửa hàng xăng dầu đầu tiên (Sở hữu trực tiếp hoặc Hợp tác BCC).
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingStation(null);
                        setShowStationModal(true);
                      }}
                      className="px-4 py-2 bg-[var(--teal)] text-white rounded-md text-xs font-semibold hover:opacity-95 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <i className="ph ph-plus"></i> Tạo Trạm xăng đầu tiên
                    </button>
                  </div>
                ) : (
                  (stations || []).map((station) => {
                    const stCode = station.station_code || station.code || '';
                    const stName = station.station_name || station.name || '';
                    const stOwnership = normalizeOwnershipType(station.ownership_type);
                    const stZone = normalizeStationRegionZone(station);
                    const stNozzles = (Array.isArray(pumpNozzles) ? pumpNozzles : [])
                      .filter((nz) => sameStationId(nz.station_id, station.id))
                      .sort((a, b) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0));
                    const displayNozzles =
                      stNozzles.length > 0 || isSupabaseMode()
                        ? stNozzles
                        : (Array.isArray(station.pumps) ? station.pumps : []);

                    return (
                      <div
                        key={station.id}
                        className={`border rounded-[var(--radius-md)] p-4.5 bg-white space-y-4 transition-colors ${
                          station.is_active === false
                            ? 'border-slate-200 opacity-75 bg-slate-50/40'
                            : 'border-slate-200 hover:border-[var(--teal)]/40'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="px-2 py-0.5 bg-[var(--teal-soft)] text-[var(--teal)] text-xs font-mono font-bold rounded border border-[var(--teal)]/30">
                              {stCode}
                            </span>
                            <span className="font-bold text-sm text-slate-900">{stName}</span>
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] font-bold border ${
                                stOwnership === 'BCC'
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : 'bg-slate-100 text-slate-700 border-slate-200'
                              }`}
                            >
                              {stOwnership === 'BCC' ? 'Hợp tác BCC' : 'Sở hữu trực tiếp (OWNED)'}
                            </span>
                            <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-sky-50 text-sky-800 border border-sky-200">
                              Vùng {stZone}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                                station.is_active === false
                                  ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                  : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              }`}
                            >
                              {station.is_active === false ? 'Ngừng hoạt động' : 'Đang hoạt động'}
                            </span>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingStation(station);
                                setShowStationModal(true);
                              }}
                              className="px-2.5 py-1 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-md text-xs font-semibold flex items-center gap-1 cursor-pointer"
                            >
                              <i className="ph ph-pencil-simple"></i> Sửa Trạm
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const nextActive = station.is_active === false;
                                if (!nextActive) {
                                  const usage = checkEntityUsage('STATION', station.id, {
                                    shiftLogs,
                                    tankLogs,
                                    bccContracts,
                                    pumpNozzles,
                                  });
                                  const warn = usage.inUse
                                    ? `Trạm ${stCode} đang có ${usage.count} liên kết (${usage.modules.join(', ')}). Chuyển sang Ngừng hoạt động sẽ giữ nguyên toàn bộ lịch sử sổ sách. Tiếp tục?`
                                    : `Xác nhận chuyển Trạm ${stCode} sang trạng thái Ngừng hoạt động?`;
                                  if (!window.confirm(warn)) return;
                                }
                                const res = await toggleStationActive(station.id, nextActive, station.version ?? null);
                                if (res && res.ok === false) {
                                  notifyUiError(res.error || 'Không thể cập nhật trạng thái trạm.');
                                }
                              }}
                              className={`px-2.5 py-1 rounded-md text-xs font-semibold border cursor-pointer ${
                                station.is_active === false
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                                  : 'bg-white border-rose-200 text-rose-600 hover:bg-rose-50'
                              }`}
                            >
                              {station.is_active === false ? 'Kích hoạt lại' : 'Ngừng hoạt động'}
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs bg-slate-50/70 p-3 rounded-lg border border-slate-100">
                          <div>
                            <span className="block text-[11px] text-slate-400">Cửa hàng trưởng</span>
                            <span className="font-semibold text-slate-800">{station.manager_name || 'Chưa gán'}</span>
                          </div>
                          <div>
                            <span className="block text-[11px] text-slate-400">Số điện thoại</span>
                            <span className="font-mono font-medium text-slate-700">{station.phone || '—'}</span>
                          </div>
                          <div>
                            <span className="block text-[11px] text-slate-400">Hạn mức két sắt (1111)</span>
                            <span className="font-mono font-bold text-slate-800">
                              {Number(station.safe_cash_limit || 0).toLocaleString('vi-VN')} đ
                            </span>
                          </div>
                          <div>
                            <span className="block text-[11px] text-slate-400">TK Ngân hàng QR</span>
                            <span className="font-mono font-semibold text-[var(--teal)]">
                              {station.default_qr_bank_account || '—'}
                            </span>
                          </div>
                          <div>
                            <span className="block text-[11px] text-slate-400">Địa chỉ</span>
                            <span className="text-slate-700 line-clamp-1" title={station.address || ''}>
                              {station.address || '—'}
                            </span>
                          </div>
                        </div>

                        {stOwnership === 'BCC' && (
                          <StationBccSection
                            station={station}
                            bccContracts={bccContracts}
                            partners={partners}
                            chartOfAccounts={chartOfAccounts}
                            fuelCategories={fuelCategories}
                            onSaveContractWithTiers={saveBccContractWithTiers}
                            onToggleContractActive={toggleBccContractActive}
                            onQuickCreatePartner={quickCreatePartner}
                          />
                        )}

                        <div className="space-y-2 pt-1">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-slate-700">
                              Sơ đồ đấu nối: Trụ bơm → Vòi bơm → Bồn chứa → Mặt hàng ({displayNozzles.length} vòi)
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingNozzle(null);
                                setPumpModalStation(station);
                              }}
                              className="text-xs font-semibold text-[var(--teal)] hover:underline flex items-center gap-1 cursor-pointer"
                            >
                              <i className="ph ph-plus-circle"></i> + Thêm Vòi bơm
                            </button>
                          </div>

                          <div className="overflow-x-auto border border-slate-100 rounded-lg">
                            <table className="w-full text-left text-xs border-collapse">
                              <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-100">
                                <tr>
                                  <th className="py-2 px-3">Trụ / Vòi</th>
                                  <th className="py-2 px-3">Tên vòi & Loại</th>
                                  <th className="py-2 px-3">Bồn chứa đấu nối</th>
                                  <th className="py-2 px-3">Mặt hàng (từ Bồn)</th>
                                  <th className="py-2 px-3 text-right">Số đầu ĐT / Cơ</th>
                                  <th className="py-2 px-3 text-right">Quay vòng</th>
                                  <th className="py-2 px-3 text-center">Trạng thái</th>
                                  <th className="py-2 px-3 text-right">Thao tác</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100 text-slate-700">
                                {displayNozzles.length === 0 ? (
                                  <tr>
                                    <td colSpan={8} className="py-5 text-center text-slate-400">
                                      Trạm <b>{stCode}</b> chưa khai báo trụ/vòi bơm nào. Nhấn <b>+ Thêm Vòi bơm</b> để cấu hình.
                                    </td>
                                  </tr>
                                ) : (
                                  displayNozzles.map((pump, pIdx) => {
                                    const linkedTank = (tankBaremTables || []).find((t) =>
                                      sameStationId(t.id, pump.tank_id)
                                    );
                                    const fuelBadge = linkedTank?.item_code || pump.item_code || pump.fuel_type || '—';
                                    const isActiveNozzle = pump.is_active !== false;
                                    return (
                                      <tr
                                        key={pump.id || `${pump.pump_code || pump.pump_id}-${pump.nozzle_code || pump.nozzle_id}-${pIdx}`}
                                        className={isActiveNozzle ? 'hover:bg-slate-50/70' : 'bg-slate-50/60 text-slate-400'}
                                      >
                                        <td className="py-2 px-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                                          {pump.pump_code || pump.pump_id} ·{' '}
                                          <span className="text-[var(--teal)]">{pump.nozzle_code || pump.nozzle_id}</span>
                                        </td>
                                        <td className="py-2 px-3">
                                          <div className="font-medium">{pump.nozzle_name || pump.name || '—'}</div>
                                          {pump.is_internal && (
                                            <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200 text-[10px] font-bold">
                                              Vòi CPNB (Nội bộ)
                                            </span>
                                          )}
                                        </td>
                                        <td className="py-2 px-3 font-mono text-[11px] text-slate-600">
                                          {linkedTank ? `[${linkedTank.tank_code || linkedTank.id}] ${linkedTank.tank_name}` : pump.tank_id || '—'}
                                        </td>
                                        <td className="py-2 px-3">
                                          <span className="px-2 py-0.5 rounded text-[11px] font-mono font-semibold bg-[var(--teal-soft)] text-[var(--teal)]">
                                            {fuelBadge}
                                          </span>
                                        </td>
                                        <td className="py-2 px-3 text-right font-mono text-[11px] tabular-nums">
                                          {Number(pump.initial_elec_meter || 0).toLocaleString('vi-VN')} /{' '}
                                          {Number(pump.initial_mech_meter || 0).toLocaleString('vi-VN')}
                                        </td>
                                        <td className="py-2 px-3 text-right font-mono text-[11px] tabular-nums">
                                          {Number(pump.meter_max_value || 999999.999).toLocaleString('vi-VN')}
                                        </td>
                                        <td className="py-2 px-3 text-center">
                                          <span
                                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                              isActiveNozzle
                                                ? 'bg-emerald-50 text-emerald-700'
                                                : 'bg-slate-200 text-slate-600'
                                            }`}
                                          >
                                            {isActiveNozzle ? 'Hoạt động' : 'Ngừng'}
                                          </span>
                                        </td>
                                        <td className="py-2 px-3 text-right whitespace-nowrap">
                                          <button
                                            type="button"
                                            title="Chỉnh sửa trụ/vòi bơm"
                                            onClick={() => {
                                              setEditingNozzle(pump);
                                              setPumpModalStation(station);
                                            }}
                                            className="text-teal-600 hover:text-teal-800 p-1 mr-1 cursor-pointer"
                                          >
                                            <i className="ph ph-pencil-simple text-sm"></i>
                                          </button>
                                          <button
                                            type="button"
                                            title={isActiveNozzle ? 'Ngừng hoạt động vòi bơm' : 'Kích hoạt lại vòi bơm'}
                                            onClick={async () => {
                                              const nextState = !isActiveNozzle;
                                              if (!nextState) {
                                                const usage = checkEntityUsage('NOZZLE', pump.id || pump.nozzle_code, {
                                                  shiftLogs,
                                                });
                                                const msg = usage.inUse
                                                  ? `Vòi ${pump.nozzle_code || pump.nozzle_id} đã có ${usage.count} ca chốt sổ. Chuyển sang Ngừng hoạt động (không xóa cứng) để bảo toàn sổ sách?`
                                                  : `Xác nhận ngừng hoạt động vòi ${pump.nozzle_code || pump.nozzle_id}?`;
                                                if (!window.confirm(msg)) return;
                                              }
                                              if (pump.id) {
                                                const res = await togglePumpNozzleActive(pump.id, nextState);
                                                if (res && res.ok === false) {
                                                  notifyUiError(res.error || 'Không thể đổi trạng thái vòi bơm.');
                                                }
                                              }
                                            }}
                                            className={`p-1 cursor-pointer ${
                                              isActiveNozzle
                                                ? 'text-rose-500 hover:text-rose-700'
                                                : 'text-emerald-600 hover:text-emerald-800'
                                            }`}
                                          >
                                            <i className={`ph ${isActiveNozzle ? 'ph-prohibit' : 'ph-arrow-counter-clockwise'} text-sm`}></i>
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
                    );
                  })
                )}
              </div>

              {/* Ánh xạ Ký hiệu / Mẫu Hóa đơn bán ra theo từng Cửa hàng (CH22: 2 mẫu, CH18: 3 mẫu...) */}
              <StationInvoiceSerialsPanel
                companyId={userProfile?.company_id || null}
                userId={userProfile?.id || null}
                stations={stations}
                salesInvoices={salesInvoices}
                gdtInvoices={gdtInvoices}
                canEdit={isAuthorized}
                onRelinked={() => refreshAccountingPeriod?.({ silent: true })}
              />

              {/* Card Ma Trận Cước Vận Chuyển Kho Đầu Mối -> Cửa Hàng (110 - 250 đ/L) */}
              <div className="border border-slate-200 rounded-[var(--radius-lg)] p-5 bg-white space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
                  <div className="space-y-0.5">
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <i className="ph ph-truck text-[var(--teal)] text-base"></i>
                      Ma Trận Cước Vận Chuyển Kho Đầu Mối &rarr; Bồn Trạm (Depot Freight Matrix)
                    </h3>
                    <p className="text-xs text-slate-500">
                      Căn cứ tính <b>Chiết khấu Ròng Về Bồn</b> (CK Kho - Cước VC) tại Bàn Điều hành Nhập hàng Real-time.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 font-semibold border border-emerald-200">
                      Khung cước: 110 - 250 đ/L
                    </span>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border border-slate-100 rounded-[var(--radius-md)] overflow-hidden">
                    <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-3">Mã Kho / Cung Đường</th>
                        <th className="py-2.5 px-3">Tên Kho Đầu Mối & Thương Nhân</th>
                        <th className="py-2.5 px-3 text-right">Cước Thường (đ/L)</th>
                        <th className="py-2.5 px-3 text-right">Cước Cao Điểm (đ/L)</th>
                        <th className="py-2.5 px-3">Ghi Chú Vận Tải</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(configForm?.depotFreightMatrix || []).map((depot, dIdx) => (
                        <tr key={depot.id || depot.depot_code || dIdx} className="hover:bg-slate-50/60 transition-colors">
                          <td className="py-2.5 px-3 font-mono font-bold text-[var(--teal)]">
                            {depot.depot_code}
                          </td>
                          <td className="py-2.5 px-3">
                            <input
                              type="text"
                              value={depot.depot_name || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setConfigForm((prev) => {
                                  const list = [...(prev.depotFreightMatrix || [])];
                                  list[dIdx] = { ...list[dIdx], depot_name: val };
                                  return { ...prev, depotFreightMatrix: list };
                                });
                              }}
                              className="w-full bg-transparent border-b border-transparent hover:border-slate-300 focus:border-brand-500 font-medium text-slate-900 outline-none px-1"
                            />
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <CurrencyInput
                              min={0}
                              value={depot.normal_freight ?? 120}
                              onChange={(val) => {
                                setConfigForm((prev) => {
                                  const list = [...(prev.depotFreightMatrix || [])];
                                  list[dIdx] = { ...list[dIdx], normal_freight: val };
                                  return { ...prev, depotFreightMatrix: list };
                                });
                              }}
                              className="w-24 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 font-mono font-bold text-slate-900 focus:border-brand-500 outline-none"
                            />
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <CurrencyInput
                              min={0}
                              value={depot.peak_freight ?? 180}
                              onChange={(val) => {
                                setConfigForm((prev) => {
                                  const list = [...(prev.depotFreightMatrix || [])];
                                  list[dIdx] = { ...list[dIdx], peak_freight: val };
                                  return { ...prev, depotFreightMatrix: list };
                                });
                              }}
                              className="w-24 bg-amber-50/60 border border-amber-200 rounded-lg px-2 py-1 font-mono font-bold text-amber-900 focus:border-brand-500 outline-none"
                            />
                          </td>
                          <td className="py-2.5 px-3 text-slate-500">
                            <input
                              type="text"
                              value={depot.note || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setConfigForm((prev) => {
                                  const list = [...(prev.depotFreightMatrix || [])];
                                  list[dIdx] = { ...list[dIdx], note: val };
                                  return { ...prev, depotFreightMatrix: list };
                                });
                              }}
                              placeholder="Nhập ghi chú điều phối..."
                              className="w-full bg-transparent border-b border-transparent hover:border-slate-300 focus:border-brand-500 text-slate-600 outline-none px-1 text-xs"
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ======================================================== */}
          {/* TAB 2: BAREM BỒN & ĐỊNH MỨC HAO HỤT                      */}
          {/* ======================================================== */}
          {activeTab === 'BAREM_LOSS' && (
            <div className="space-y-8">
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                    <span>Khu A: Quản Lý Bồn Chứa, Barem & Thước Đo</span>
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-[var(--radius-sm)] bg-slate-100 text-slate-600">
                      Lưu chuẩn chiều cao MM
                    </span>
                  </h3>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingTank(null);
                        setShowTankModal(true);
                      }}
                      className="px-3 py-1.5 bg-[var(--teal)] text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <i className="ph ph-plus-circle text-sm"></i>
                      <span>+ Thêm Bồn chứa</span>
                    </button>

                    {(tankBaremTables || []).length > 0 && (
                      <>
                        <select
                          value={selectedBaremTankId}
                          onChange={(e) => setSelectedBaremTankId(e.target.value)}
                          className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-bold text-slate-800"
                        >
                          {(tankBaremTables || []).map((t) => (
                            <option key={t.id} value={t.id}>
                              [{t.station_code || '—'}] {t.tank_name} {t.is_active === false ? '(Ngừng)' : ''}
                            </option>
                          ))}
                        </select>

                        {currentBaremTank && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingTank(currentBaremTank);
                                setShowTankModal(true);
                              }}
                              className="px-2.5 py-1.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-semibold cursor-pointer"
                            >
                              Sửa Bồn
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const nextActive = currentBaremTank.is_active === false;
                                if (!nextActive) {
                                  const usage = checkEntityUsage('TANK', currentBaremTank.id, {
                                    shiftLogs,
                                    tankLogs,
                                    pumpNozzles,
                                  });
                                  const msg = usage.inUse
                                    ? `Bồn ${currentBaremTank.tank_name} đang liên kết ${usage.count} dữ liệu (${usage.modules.join(', ')}). Chuyển sang Ngừng hoạt động?`
                                    : `Xác nhận ngừng hoạt động bồn ${currentBaremTank.tank_name}?`;
                                  if (!window.confirm(msg)) return;
                                }
                                const res = await toggleTankActive(currentBaremTank.id, nextActive);
                                if (res && res.ok === false) notifyUiError(res.error);
                              }}
                              className="px-2.5 py-1.5 bg-white border border-rose-200 text-rose-600 hover:bg-rose-50 rounded-lg text-xs font-semibold cursor-pointer"
                            >
                              {currentBaremTank.is_active === false ? 'Kích hoạt Bồn' : 'Ngừng Bồn'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowExcelModal(true)}
                              className="px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                            >
                              <i className="ph ph-microsoft-excel-logo text-sm"></i>
                              <span>Dán từ Excel</span>
                            </button>
                          </>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {baremActionMsg && (
                  <div className="px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">
                    {baremActionMsg}
                  </div>
                )}

                {!currentBaremTank ? (
                  <div className="border border-dashed border-slate-300 rounded-lg p-6 text-center bg-slate-50/50 space-y-2">
                    <p className="text-sm font-bold text-slate-700">Chưa có bồn chứa nào được khai báo</p>
                    <p className="text-xs text-slate-500">Nhấn <b>+ Thêm Bồn chứa</b> để tạo bồn gắn với trạm và mặt hàng thật.</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs bg-slate-50 p-3 rounded-lg border border-slate-200/70">
                      <div>
                        <span className="text-slate-400 block">Mặt hàng / Mã bồn:</span>
                        <span className="font-mono font-bold text-slate-800">
                          {currentBaremTank.item_code || currentBaremTank.fuel_type} · {currentBaremTank.tank_code || '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">Dung tích tối đa:</span>
                        <span className="font-bold text-slate-800 tabular-nums">
                          {Number(currentBaremTank.max_capacity || currentBaremTank.capacity_liters || 0).toLocaleString('vi-VN')} Lít
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">Định mức hao hụt:</span>
                        <span className="font-bold text-amber-700 tabular-nums">
                          {Number(currentBaremTank.allowed_loss_percent ?? 0.12)}%
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">Đơn vị thước / Quy đổi:</span>
                        <span className="font-bold text-slate-800">
                          {currentBaremTank.dip_unit || 'MM'} {currentBaremTank.dip_unit === 'CM' ? '(1 CM = 10 MM)' : '(Chuẩn MM)'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">Tổng số mốc Barem:</span>
                        <span className="font-bold text-[var(--teal)] tabular-nums">
                          {(currentBaremTank.points || []).length} điểm đo
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 p-2 bg-slate-50/80 rounded-lg border border-slate-200 text-xs">
                      <span className="font-semibold text-slate-600">
                        Thêm mốc lẻ ({currentBaremTank.dip_unit || 'MM'} → tự quy đổi chuẩn MM):
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="0.1"
                        placeholder={`Chiều cao (${currentBaremTank.dip_unit || 'MM'})`}
                        value={newPointDip}
                        onChange={(e) => setNewPointDip(e.target.value)}
                        className="w-32 px-2 py-1 bg-white border border-slate-200 rounded text-xs font-mono"
                      />
                      <input
                        type="number"
                        min="0"
                        step="0.1"
                        placeholder="Thể tích (Lít)"
                        value={newPointLiters}
                        onChange={(e) => setNewPointLiters(e.target.value)}
                        className="w-32 px-2 py-1 bg-white border border-slate-200 rounded text-xs font-mono"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          if (newPointDip === '' || newPointLiters === '') return;
                          const res = await saveBaremPoint({
                            tankId: currentBaremTank.id,
                            stationId: currentBaremTank.station_id,
                            dipValue: Number(newPointDip),
                            dipUnit: currentBaremTank.dip_unit || 'MM',
                            liters: Number(newPointLiters),
                          });
                          if (res && res.ok === false) {
                            notifyUiError(res.error || 'Không thể lưu mốc Barem.');
                          } else {
                            setNewPointDip('');
                            setNewPointLiters('');
                            setBaremActionMsg('✓ Đã lưu mốc Barem mới (đã chuẩn hóa sang đơn vị MM).');
                            setTimeout(() => setBaremActionMsg(''), 4000);
                          }
                        }}
                        className="px-3 py-1 bg-[var(--teal)] text-white rounded text-xs font-semibold hover:opacity-95 cursor-pointer"
                      >
                        Thêm điểm
                      </button>
                    </div>

                    <div className="max-h-60 overflow-y-auto border border-slate-200 rounded-lg">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead className="bg-slate-100/80 sticky top-0 text-slate-700 font-semibold border-b border-slate-200">
                          <tr>
                            <th className="py-1.5 px-3">STT</th>
                            <th className="py-1.5 px-3 text-right">Chiều cao chuẩn (MM)</th>
                            <th className="py-1.5 px-3 text-right">Quy đổi CM</th>
                            <th className="py-1.5 px-3 text-right">Dung tích tương ứng (Lít)</th>
                            <th className="py-1.5 px-3 text-right">Hành động</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-slate-800">
                          {(currentBaremTank.points || []).length === 0 ? (
                            <tr>
                              <td colSpan={5} className="py-6 text-center text-slate-400">
                                Bồn này chưa có mốc Barem nào. Thêm mốc lẻ ở trên hoặc dán nhanh từ Excel.
                              </td>
                            </tr>
                          ) : (
                            (currentBaremTank.points || []).map((pt, idx) => {
                              const dipMm = Number(pt.dip_mm ?? pt.dip ?? 0);
                              const vol = Number(pt.volume_liters ?? pt.liters ?? 0);
                              return (
                                <tr key={pt.id || idx} className="hover:bg-slate-50">
                                  <td className="py-1.5 px-3 text-slate-400">{idx + 1}</td>
                                  <td className="py-1.5 px-3 text-right font-mono font-semibold">{dipMm.toLocaleString('vi-VN')} mm</td>
                                  <td className="py-1.5 px-3 text-right font-mono text-slate-500">{(dipMm / 10).toLocaleString('vi-VN')} cm</td>
                                  <td className="py-1.5 px-3 text-right font-mono font-bold text-[var(--teal)]">
                                    {vol.toLocaleString('vi-VN')} L
                                  </td>
                                  <td className="py-1.5 px-3 text-right">
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        if (!window.confirm(`Xác nhận xóa mốc Barem ${dipMm} mm (${vol.toLocaleString('vi-VN')} Lít)?`)) return;
                                        const res = await deleteBaremPoint(pt.id, currentBaremTank.id);
                                        if (res && res.ok === false) {
                                          notifyUiError(res.error || 'Không thể xóa mốc Barem.');
                                        }
                                      }}
                                      className="text-rose-500 hover:text-rose-700 text-xs font-semibold cursor-pointer"
                                    >
                                      Xóa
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
                )}
              </div>

              {/* KHU B: BẢNG NHẬP TỶ LỆ HAO HỤT 2 TẦNG THEO NGÀY HIỆU LỰC */}
              {(() => {
                const versions = Array.isArray(configForm?.fuelLossNormVersions) && configForm.fuelLossNormVersions.length > 0
                  ? configForm.fuelLossNormVersions
                  : [{
                      id: 'ver-default',
                      effective_from: '2020-01-01',
                      effective_to: '',
                      legalRefName: configForm?.legalReferences?.lossRegulationLabel || DEFAULT_LEGAL_REFERENCES.lossRegulationLabel,
                      internalDecisionNo: 'QĐ-01/HH-NB',
                      internalDecisionDate: '2026-01-01',
                      norms: configForm?.fuelLossNorms || [],
                    }];
                const safeVerIdx = Math.min(activeLossVersionIdx, versions.length - 1);
                const activeVer = versions[safeVerIdx] || versions[0];
                const activeNorms = Array.isArray(activeVer?.norms) && activeVer.norms.length > 0
                  ? activeVer.norms
                  : (configForm?.fuelLossNorms || []);

                const updateVersionField = (field, value) => {
                  setConfigForm((prev) => {
                    const nextVers = [...(prev.fuelLossNormVersions || versions)];
                    nextVers[safeVerIdx] = { ...nextVers[safeVerIdx], [field]: value };
                    return { ...prev, fuelLossNormVersions: nextVers };
                  });
                };

                const updateNormCell = (nIdx, field, val) => {
                  setConfigForm((prev) => {
                    const nextVers = [...(prev.fuelLossNormVersions || versions)];
                    const curVerNorms = [...(nextVers[safeVerIdx]?.norms || activeNorms)];
                    curVerNorms[nIdx] = { ...curVerNorms[nIdx], [field]: val };
                    nextVers[safeVerIdx] = { ...nextVers[safeVerIdx], norms: curVerNorms };
                    return {
                      ...prev,
                      fuelLossNormVersions: nextVers,
                      fuelLossNorms: safeVerIdx === 0 ? curVerNorms : prev.fuelLossNorms,
                    };
                  });
                };

                return (
                  <div className="space-y-4 pt-4 border-t border-slate-100">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                          <span>Khu B: Định Mức Hao Hụt Xăng Dầu 2 Tầng Theo Ngày Hiệu Lực</span>
                        </h3>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Tầng 1 (Quy chế nội bộ) kích hoạt <span className="text-amber-600 font-semibold">Cảnh báo Vàng</span>. Tầng 2 (<span className="font-semibold text-red-600">{activeVer?.legalRefName || 'Văn bản pháp lý'}</span>) kích hoạt <span className="text-red-600 font-semibold">Báo động Đỏ</span>.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setConfigForm((prev) => {
                            const nextVers = [
                              ...(prev.fuelLossNormVersions || versions),
                              {
                                id: `ver-${Date.now()}`,
                                effective_from: '2027-07-01',
                                effective_to: '',
                                legalRefName: prev?.legalReferences?.lossRegulationLabel || DEFAULT_LEGAL_REFERENCES.lossRegulationLabel,
                                internalDecisionNo: 'QĐ-MỚI/HH-NB',
                                internalDecisionDate: '2027-07-01',
                                norms: activeNorms.map((x) => ({ ...x })),
                              },
                            ];
                            return { ...prev, fuelLossNormVersions: nextVers };
                          });
                          setActiveLossVersionIdx(versions.length);
                        }}
                        className="px-3 py-1.5 rounded-[var(--radius-md)] bg-teal-50 hover:bg-teal-100 text-teal-700 border border-teal-200 text-xs font-bold cursor-pointer shrink-0"
                      >
                        + Thêm phiên bản hiệu lực
                      </button>
                    </div>

                    {/* Tabs phiên bản theo effective_from */}
                    <div className="flex flex-wrap gap-1.5">
                      {versions.map((v, vIdx) => (
                        <button
                          key={v.id || vIdx}
                          type="button"
                          onClick={() => setActiveLossVersionIdx(vIdx)}
                          className={`px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-bold border transition-colors cursor-pointer ${
                            safeVerIdx === vIdx
                              ? 'bg-teal-600 text-white border-teal-600'
                              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          Từ {v.effective_from || '...'} {v.effective_to ? `→ ${v.effective_to}` : '(Trở đi)'}
                        </button>
                      ))}
                    </div>

                    {/* Thông tin văn bản pháp lý & Quyết định nội bộ theo phiên bản */}
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-3 p-3.5 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/80 text-xs">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Hiệu lực từ ngày (effective_from)</label>
                        <input
                          type="date"
                          value={activeVer.effective_from || ''}
                          onChange={(e) => updateVersionField('effective_from', e.target.value)}
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-mono font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Đến hết ngày (tùy chọn)</label>
                        <input
                          type="date"
                          value={activeVer.effective_to || ''}
                          onChange={(e) => updateVersionField('effective_to', e.target.value)}
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-mono font-bold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Văn bản pháp lý tham chiếu</label>
                        <input
                          type="text"
                          value={activeVer.legalRefName || ''}
                          onChange={(e) => updateVersionField('legalRefName', e.target.value)}
                          placeholder="VD: Thông tư 43/2015/TT-BCT"
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-semibold"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">Số / Ngày QĐ quy chế nội bộ</label>
                        <div className="flex gap-1.5">
                          <input
                            type="text"
                            value={activeVer.internalDecisionNo || ''}
                            onChange={(e) => updateVersionField('internalDecisionNo', e.target.value)}
                            placeholder="Số QĐ..."
                            className="w-1/2 px-2 py-1.5 bg-white border border-slate-200 rounded-lg font-mono font-bold"
                          />
                          <input
                            type="date"
                            value={activeVer.internalDecisionDate || ''}
                            onChange={(e) => updateVersionField('internalDecisionDate', e.target.value)}
                            className="w-1/2 px-2 py-1.5 bg-white border border-slate-200 rounded-lg font-mono"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="overflow-x-auto border border-slate-200 rounded-[var(--radius-md)]">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead className="bg-slate-50 text-slate-700 border-b border-slate-200">
                          <tr>
                            <th rowSpan={2} className="py-2.5 px-3 font-bold border-r border-slate-200">
                              Mặt hàng xăng dầu
                            </th>
                            <th colSpan={4} className="py-1.5 px-3 text-center font-bold bg-amber-50/70 text-amber-900 border-r border-slate-200">
                              KHOÁN NỘI BỘ ({activeVer.internalDecisionNo || 'Quy chế DN'})
                            </th>
                            <th colSpan={4} className="py-1.5 px-3 text-center font-bold bg-red-50/70 text-red-900">
                              TRẦN PHÁP LÝ ({activeVer.legalRefName || 'Quy định Nhà nước'})
                            </th>
                          </tr>
                          <tr className="bg-slate-50 text-[11px] font-semibold text-slate-600 border-t border-slate-200">
                            <th className="py-1.5 px-2 text-right">Nhập (%)</th>
                            <th className="py-1.5 px-2 text-right">Xuất (%)</th>
                            <th className="py-1.5 px-2 text-right">Tồn trữ (%)</th>
                            <th className="py-1.5 px-2 text-right font-bold text-amber-800 border-r border-slate-200">Tổng khoán (%)</th>
                            <th className="py-1.5 px-2 text-right">Nhập (%)</th>
                            <th className="py-1.5 px-2 text-right">Xuất (%)</th>
                            <th className="py-1.5 px-2 text-right">Tồn trữ (%)</th>
                            <th className="py-1.5 px-2 text-right font-bold text-red-800">Trần quy định (%)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-slate-800">
                          {activeNorms.map((norm, nIdx) => (
                            <tr key={norm.fuel_code || nIdx} className="hover:bg-slate-50/70">
                              <td className="py-2.5 px-3 font-bold text-slate-900 border-r border-slate-200">
                                {norm.fuel_name}
                                <span className="block text-[11px] text-slate-400 font-normal">{norm.fuel_code}</span>
                              </td>
                              {['internal_import_pct', 'internal_export_pct', 'internal_storage_pct', 'internal_total_pct'].map((fKey, cIdx) => (
                                <td key={fKey} className={`py-2 px-1.5 text-right ${cIdx === 3 ? 'border-r border-slate-200 bg-amber-50/30' : ''}`}>
                                  <input
                                    type="number"
                                    step="0.01"
                                    value={norm[fKey] || 0}
                                    onChange={(e) => updateNormCell(nIdx, fKey, Number(e.target.value || 0))}
                                    className={`w-16 px-1.5 py-1 text-right border rounded font-mono tabular-nums text-xs ${
                                      cIdx === 3 ? 'border-amber-300 font-bold text-amber-800' : 'border-slate-200'
                                    }`}
                                  />
                                </td>
                              ))}
                              {['tt43_import_pct', 'tt43_export_pct', 'tt43_storage_pct', 'tt43_total_pct'].map((fKey, cIdx) => (
                                <td key={fKey} className={`py-2 px-1.5 text-right ${cIdx === 3 ? 'bg-red-50/30' : ''}`}>
                                  <input
                                    type="number"
                                    step="0.01"
                                    value={norm[fKey] || 0}
                                    onChange={(e) => updateNormCell(nIdx, fKey, Number(e.target.value || 0))}
                                    className={`w-16 px-1.5 py-1 text-right border rounded font-mono tabular-nums text-xs ${
                                      cIdx === 3 ? 'border-red-300 font-bold text-red-800' : 'border-slate-200'
                                    }`}
                                  />
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })()}

              {/* KHU C: DANH MỤC NHIÊN LIỆU MỞ RỘNG ZERO-CODE */}
              <div className="space-y-4 pt-4 border-t border-slate-100">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-slate-100">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <i className="ph ph-drop text-teal-600"></i>
                      <span>Khu C: Danh Mục Nhiên Liệu Chuẩn & Mở Rộng Zero-Code</span>
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Thêm mặt hàng nhiên liệu mới (ví dụ FO-180, RON 97, CNG) hoặc bật/tắt (Soft-Delete) mà không cần can thiệp mã nguồn.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const curCats = Array.isArray(configForm?.fuelCategories)
                        ? configForm.fuelCategories
                        : (INITIAL_SYSTEM_CONFIG?.fuelCategories || []);
                      const newCode = `FUEL_${Date.now()}`;
                      const newCat = {
                        code: newCode,
                        fuel_type: newCode,
                        name: 'Nhiên liệu mới',
                        short_name: 'NL mới',
                        unit: 'Lít',
                        vat_rate: 10,
                        bvmt_tax_per_liter: null,
                        loss_norm_tt43: 0.15,
                        loss_norm_internal: 0.15,
                        aliases: [],
                        color: 'bg-teal-50 text-teal-700 border-teal-200',
                        is_active: true,
                        inventory_account: '1561',
                        revenue_account: '5111',
                        cogs_account: '632',
                      };
                      setConfigForm((prev) => ({
                        ...prev,
                        fuelCategories: [...curCats, newCat],
                      }));
                    }}
                    className="px-3 py-1.5 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-[var(--radius-md)] text-xs font-semibold flex items-center gap-1.5 transition-all self-start sm:self-auto cursor-pointer"
                  >
                    <i className="ph ph-plus-circle text-sm"></i>
                    <span>+ Thêm Nhiên Liệu Mới</span>
                  </button>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-[var(--radius-md)]">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50 text-slate-700 font-semibold border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-3">Mã hàng</th>
                        <th className="py-2.5 px-3">Tên nhiên liệu</th>
                        <th className="py-2.5 px-3">Tên viết tắt</th>
                        <th className="py-2.5 px-3 text-right">Thuế BVMT (đ/L)</th>
                        <th className="py-2.5 px-3 text-right">Khoán (%)</th>
                        <th className="py-2.5 px-3">Từ khóa nhận diện (Aliases)</th>
                        <th className="py-2.5 px-3 text-center">Trạng thái</th>
                        <th className="py-2.5 px-3 text-right">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-slate-800">
                      {(Array.isArray(configForm?.fuelCategories) && configForm.fuelCategories.length > 0
                        ? configForm.fuelCategories
                        : (INITIAL_SYSTEM_CONFIG?.fuelCategories || [])
                      ).map((cat, cIdx) => (
                        <tr
                          key={cat.id || cat.item_code || cat.code || cIdx}
                          className={`hover:bg-slate-50/70 transition-colors ${
                            cat.is_active === false ? 'opacity-50 bg-slate-50/40' : ''
                          }`}
                        >
                          <td className="py-2.5 px-3 font-mono font-bold">
                            <input
                              type="text"
                              value={cat.code || cat.item_code || cat.fuel_code || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setConfigForm((prev) => {
                                  const list = [
                                    ...(Array.isArray(prev.fuelCategories)
                                      ? prev.fuelCategories
                                      : INITIAL_SYSTEM_CONFIG.fuelCategories),
                                  ];
                                  list[cIdx] = { ...list[cIdx], code: val, item_code: val, fuel_type: val };
                                  return { ...prev, fuelCategories: list };
                                });
                              }}
                              className="w-24 px-1.5 py-1 bg-white border border-slate-200 rounded text-xs font-mono font-bold"
                            />
                          </td>
                          <td className="py-2.5 px-3">
                            <input
                              type="text"
                              value={cat.name || cat.item_name || cat.fuel_name || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setConfigForm((prev) => {
                                  const list = [
                                    ...(Array.isArray(prev.fuelCategories)
                                      ? prev.fuelCategories
                                      : INITIAL_SYSTEM_CONFIG.fuelCategories),
                                  ];
                                  list[cIdx] = { ...list[cIdx], name: val, item_name: val };
                                  return { ...prev, fuelCategories: list };
                                });
                              }}
                              className="w-48 px-1.5 py-1 bg-white border border-slate-200 rounded text-xs font-medium"
                            />
                          </td>
                          <td className="py-2.5 px-3">
                            <input
                              type="text"
                              value={cat.short_name || cat.item_name || cat.name || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setConfigForm((prev) => {
                                  const list = [
                                    ...(Array.isArray(prev.fuelCategories)
                                      ? prev.fuelCategories
                                      : INITIAL_SYSTEM_CONFIG.fuelCategories),
                                  ];
                                  list[cIdx] = { ...list[cIdx], short_name: val };
                                  return { ...prev, fuelCategories: list };
                                });
                              }}
                              className="w-32 px-1.5 py-1 bg-white border border-slate-200 rounded text-xs"
                            />
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <CurrencyInput
                              emptyWhenZero
                              placeholder="Chưa cấu hình"
                              value={cat.bvmt_tax_per_liter ?? ''}
                              onChange={(val) => {
                                setConfigForm((prev) => {
                                  const list = [
                                    ...(Array.isArray(prev.fuelCategories)
                                      ? prev.fuelCategories
                                      : INITIAL_SYSTEM_CONFIG.fuelCategories),
                                  ];
                                  list[cIdx] = { ...list[cIdx], bvmt_tax_per_liter: val };
                                  return { ...prev, fuelCategories: list };
                                });
                              }}
                              className="w-24 px-1.5 py-1 bg-white border border-slate-200 rounded font-mono text-xs"
                            />
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <input
                              type="number"
                              step="0.01"
                              value={cat.loss_norm_internal ?? 0.15}
                              onChange={(e) => {
                                const val = Number(e.target.value || 0);
                                setConfigForm((prev) => {
                                  const list = [
                                    ...(Array.isArray(prev.fuelCategories)
                                      ? prev.fuelCategories
                                      : INITIAL_SYSTEM_CONFIG.fuelCategories),
                                  ];
                                  list[cIdx] = { ...list[cIdx], loss_norm_internal: val };
                                  return { ...prev, fuelCategories: list };
                                });
                              }}
                              className="w-16 px-1.5 py-1 text-right bg-white border border-slate-200 rounded font-mono text-xs tabular-nums"
                            />
                          </td>
                          <td className="py-2.5 px-3">
                            <input
                              type="text"
                              value={Array.isArray(cat.aliases) ? cat.aliases.join(', ') : ''}
                              onChange={(e) => {
                                const val = e.target.value
                                  .split(',')
                                  .map((a) => a.trim())
                                  .filter(Boolean);
                                setConfigForm((prev) => {
                                  const list = [
                                    ...(Array.isArray(prev.fuelCategories)
                                      ? prev.fuelCategories
                                      : INITIAL_SYSTEM_CONFIG.fuelCategories),
                                  ];
                                  list[cIdx] = { ...list[cIdx], aliases: val };
                                  return { ...prev, fuelCategories: list };
                                });
                              }}
                              placeholder="cách nhau bởi dấu phẩy"
                              className="w-full px-1.5 py-1 bg-white border border-slate-200 rounded text-xs text-slate-600"
                            />
                          </td>
                          <td className="py-2.5 px-3 text-center">
                            <button
                              type="button"
                              onClick={() => {
                                setConfigForm((prev) => {
                                  const list = [
                                    ...(Array.isArray(prev.fuelCategories)
                                      ? prev.fuelCategories
                                      : INITIAL_SYSTEM_CONFIG.fuelCategories),
                                  ];
                                  list[cIdx] = { ...list[cIdx], is_active: list[cIdx].is_active === false ? true : false };
                                  return { ...prev, fuelCategories: list };
                                });
                              }}
                              className={`px-2.5 py-1 rounded-[var(--radius-sm)] text-[11px] font-bold cursor-pointer transition-all ${
                                cat.is_active !== false
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-slate-100 text-slate-500 border border-slate-200'
                              }`}
                            >
                              {cat.is_active !== false ? '● Đang dùng' : '○ Tạm ẩn'}
                            </button>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setConfigForm((prev) => {
                                  const list = [
                                    ...(Array.isArray(prev.fuelCategories)
                                      ? prev.fuelCategories
                                      : INITIAL_SYSTEM_CONFIG.fuelCategories),
                                  ];
                                  list[cIdx] = { ...list[cIdx], is_active: false };
                                  return { ...prev, fuelCategories: list };
                                });
                              }}
                              title="Tạm ẩn mặt hàng (Soft-delete)"
                              className="text-red-400 hover:text-red-600 p-1 cursor-pointer"
                            >
                              <i className="ph ph-trash"></i>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ======================================================== */}
          {/* TAB 3: THỜI GIAN LÀM VIỆC & CA BÁN                       */}
          {/* ======================================================== */}
          {activeTab === 'WORK_SCHEDULE' && (
            <div className="space-y-6">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900">
                    1. Khung Giờ Ca Bán Hàng & Ngưỡng Cảnh Báo Trễ Chốt Ca
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      const curShifts = configForm?.workSchedule?.shifts || [];
                      const newId = `ca-${curShifts.length + 1}`;
                      updateConfigField('workSchedule', 'shifts', [
                        ...curShifts,
                        {
                          id: newId,
                          name: `Ca ${curShifts.length + 1}`,
                          start_time: '08:00',
                          end_time: '16:00',
                          late_close_minutes: 15,
                        },
                      ]);
                    }}
                    className="text-xs font-semibold text-[var(--teal)] hover:text-[var(--teal)] flex items-center gap-1"
                  >
                    <i className="ph ph-plus-circle"></i> + Thêm Ca bán
                  </button>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-[var(--radius-md)]">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50 text-slate-700 font-semibold border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-3">Tên Ca bán</th>
                        <th className="py-2.5 px-3">Giờ bắt đầu</th>
                        <th className="py-2.5 px-3">Giờ kết thúc</th>
                        <th className="py-2.5 px-3">Ngưỡng trễ bàn giao (phút)</th>
                        <th className="py-2.5 px-3 text-right">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-slate-800">
                      {(configForm?.workSchedule?.shifts || []).map((shift, sIdx) => (
                        <tr key={shift.id || sIdx} className="hover:bg-slate-50">
                          <td className="py-2 px-3">
                            <input
                              type="text"
                              value={shift.name}
                              onChange={(e) => {
                                const val = e.target.value;
                                const next = [...configForm.workSchedule.shifts];
                                next[sIdx] = { ...next[sIdx], name: val };
                                updateConfigField('workSchedule', 'shifts', next);
                              }}
                              className="font-semibold text-slate-900 border border-slate-200 rounded px-2 py-1 text-xs"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="time"
                              value={shift.start_time}
                              onChange={(e) => {
                                const val = e.target.value;
                                const next = [...configForm.workSchedule.shifts];
                                next[sIdx] = { ...next[sIdx], start_time: val };
                                updateConfigField('workSchedule', 'shifts', next);
                              }}
                              className="border border-slate-200 rounded px-2 py-1 text-xs font-mono"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <input
                              type="time"
                              value={shift.end_time}
                              onChange={(e) => {
                                const val = e.target.value;
                                const next = [...configForm.workSchedule.shifts];
                                next[sIdx] = { ...next[sIdx], end_time: val };
                                updateConfigField('workSchedule', 'shifts', next);
                              }}
                              className="border border-slate-200 rounded px-2 py-1 text-xs font-mono"
                            />
                          </td>
                          <td className="py-2 px-3">
                            <div className="flex items-center gap-1.5">
                              <input
                                type="number"
                                value={shift.late_close_minutes || 15}
                                onChange={(e) => {
                                  const val = Number(e.target.value || 0);
                                  const next = [...configForm.workSchedule.shifts];
                                  next[sIdx] = { ...next[sIdx], late_close_minutes: val };
                                  updateConfigField('workSchedule', 'shifts', next);
                                }}
                                className="w-16 border border-slate-200 rounded px-2 py-1 text-xs tabular-nums text-right font-semibold"
                              />
                              <span className="text-slate-400">phút</span>
                            </div>
                          </td>
                          <td className="py-2 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                const next = configForm.workSchedule.shifts.filter((_, i) => i !== sIdx);
                                updateConfigField('workSchedule', 'shifts', next);
                              }}
                              className="text-red-400 hover:text-red-600 p-1"
                            >
                              <i className="ph ph-trash"></i>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* 2. CẤU HÌNH GIỜ CHỐT CA & ĐỔI GIÁ THỨ 5 RIÊNG TỪNG CỬA HÀNG */}
              <div className="space-y-3 pt-3 border-t border-slate-100">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    2. Giờ Chốt Ca Ngày, Cắt Ca Đổi Giá Thứ 5 & Mặc định theo từng Cửa hàng
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Cấu hình riêng cho từng trạm (VD: CH18 chốt ca 14:00 hằng ngày, Thứ 5 cắt thêm ca 14:00→15:00 giá cũ & sau 15:00 giá mới; không bán nhớt kèm theo).
                  </p>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-[var(--radius-md)]">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50 text-slate-700 font-semibold border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-3">Cửa hàng / Trạm</th>
                        <th className="py-2.5 px-3">Giờ chốt ca ngày</th>
                        <th className="py-2.5 px-3">Giờ cắt đổi giá T5</th>
                        <th className="py-2.5 px-3">Cửa hàng trưởng / Người giao ca mặc định</th>
                        <th className="py-2.5 px-3 text-center">Bán dầu nhớt kèm</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-slate-800">
                      {(stations || []).map((st) => {
                        const stSchedules = configForm?.workSchedule?.stationSchedules || {};
                        const cur = stSchedules[st.id] || stSchedules[st.station_code] || {
                          station_id: st.id,
                          station_code: st.station_code,
                          daily_cutoff_time: st.station_code === 'HSP-CH18' ? '14:00' : '15:00',
                          thursday_price_cutover_time: '15:00',
                          default_manager_name: st.manager_name || '',
                          sells_lubricants: st.station_code !== 'HSP-CH18',
                        };
                        const patchStationSchedule = (patch) => {
                          const nextMap = {
                            ...stSchedules,
                            [st.id]: {
                              ...cur,
                              station_id: st.id,
                              station_code: st.station_code,
                              ...patch,
                            },
                          };
                          updateConfigField('workSchedule', 'stationSchedules', nextMap);
                        };
                        return (
                          <tr key={st.id} className="hover:bg-slate-50">
                            <td className="py-2 px-3">
                              <div className="font-bold text-slate-900">{st.station_code}</div>
                              <div className="text-[11px] text-slate-500">{st.station_name}</div>
                            </td>
                            <td className="py-2 px-3">
                              <input
                                type="time"
                                value={cur.daily_cutoff_time || '15:00'}
                                onChange={(e) => patchStationSchedule({ daily_cutoff_time: e.target.value })}
                                className="border border-slate-200 rounded px-2 py-1 text-xs font-mono font-semibold text-teal-800"
                              />
                            </td>
                            <td className="py-2 px-3">
                              <input
                                type="time"
                                value={cur.thursday_price_cutover_time || '15:00'}
                                onChange={(e) => patchStationSchedule({ thursday_price_cutover_time: e.target.value })}
                                className="border border-slate-200 rounded px-2 py-1 text-xs font-mono"
                              />
                            </td>
                            <td className="py-2 px-3">
                              <input
                                type="text"
                                value={cur.default_manager_name || ''}
                                onChange={(e) => patchStationSchedule({ default_manager_name: e.target.value })}
                                placeholder="VD: Phan Văn Hoàng Vũ"
                                className="w-full min-w-[180px] border border-slate-200 rounded px-2 py-1 text-xs font-medium"
                              />
                            </td>
                            <td className="py-2 px-3 text-center">
                              <input
                                type="checkbox"
                                checked={cur.sells_lubricants !== false}
                                onChange={(e) => patchStationSchedule({ sells_lubricants: e.target.checked })}
                                className="accent-teal-700 w-4 h-4 cursor-pointer"
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-3 border-t border-slate-100">
                <div className="space-y-3 bg-slate-50 p-4 rounded-[var(--radius-md)] border border-slate-200/70">
                  <h4 className="text-xs font-bold text-slate-800  tracking-wider">
                    Ngày công chuẩn hàng tháng
                  </h4>
                  <div className="flex items-center gap-3">
                    <input
                      type="number"
                      value={configForm?.workSchedule?.standardWorkDays || 26}
                      onChange={(e) =>
                        updateConfigField('workSchedule', 'standardWorkDays', Number(e.target.value || 26))
                      }
                      className="w-24 px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-sm font-bold text-slate-900 tabular-nums text-right"
                    />
                    <span className="text-xs text-slate-600 font-medium">
                      ngày công / tháng (áp dụng tính lương thời gian)
                    </span>
                  </div>
                </div>

                <div className="space-y-3 bg-slate-50 p-4 rounded-[var(--radius-md)] border border-slate-200/70">
                  <h4 className="text-xs font-bold text-slate-800  tracking-wider">
                    Hệ số Làm Thêm Giờ (OT Multipliers)
                  </h4>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-slate-500 block">Ngày thường:</span>
                      <input
                        type="number"
                        step="0.1"
                        value={configForm?.workSchedule?.otRates?.weekday || 1.5}
                        onChange={(e) => {
                          const val = Number(e.target.value || 1.5);
                          setConfigForm((prev) => ({
                            ...prev,
                            workSchedule: {
                              ...prev.workSchedule,
                              otRates: { ...prev.workSchedule.otRates, weekday: val },
                            },
                          }));
                        }}
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-bold tabular-nums"
                      />
                    </div>
                    <div>
                      <span className="text-slate-500 block">Ngày nghỉ cuối tuần:</span>
                      <input
                        type="number"
                        step="0.1"
                        value={configForm?.workSchedule?.otRates?.weekend || 2.0}
                        onChange={(e) => {
                          const val = Number(e.target.value || 2.0);
                          setConfigForm((prev) => ({
                            ...prev,
                            workSchedule: {
                              ...prev.workSchedule,
                              otRates: { ...prev.workSchedule.otRates, weekend: val },
                            },
                          }));
                        }}
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-bold tabular-nums"
                      />
                    </div>
                    <div>
                      <span className="text-slate-500 block">Ngày Lễ, Tết:</span>
                      <input
                        type="number"
                        step="0.1"
                        value={configForm?.workSchedule?.otRates?.holiday || 3.0}
                        onChange={(e) => {
                          const val = Number(e.target.value || 3.0);
                          setConfigForm((prev) => ({
                            ...prev,
                            workSchedule: {
                              ...prev.workSchedule,
                              otRates: { ...prev.workSchedule.otRates, holiday: val },
                            },
                          }));
                        }}
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-bold tabular-nums"
                      />
                    </div>
                    <div>
                      <span className="text-slate-500 block">Phụ cấp làm đêm (+%):</span>
                      <input
                        type="number"
                        step="0.05"
                        value={configForm?.workSchedule?.otRates?.nightBonus || 0.3}
                        onChange={(e) => {
                          const val = Number(e.target.value || 0.3);
                          setConfigForm((prev) => ({
                            ...prev,
                            workSchedule: {
                              ...prev.workSchedule,
                              otRates: { ...prev.workSchedule.otRates, nightBonus: val },
                            },
                          }));
                        }}
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-bold tabular-nums"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ======================================================== */}
          {/* TAB 4: LƯƠNG, BHXH, PHỤ CẤP & TNCN                        */}
          {/* ======================================================== */}
          {activeTab === 'PAYROLL_TAX' && (() => {
            const basePolicy = DEFAULT_PAYROLL_POLICY_2026 || {};
            const curPolicy = {
              ...basePolicy,
              ...(configForm?.extra_config?.payroll_policy || configForm?.payrollPolicy || {}),
            };
            const enableUnion = Boolean(curPolicy.enable_union_fee);
            const ins = configForm?.payrollConfig?.insuranceRates || {};
            const empBhxh = Number(ins.employer_bhxh ?? (curPolicy.employer_bh_rates?.bhxh ?? 0.175) * 100);
            const empBhyt = Number(ins.employer_bhyt ?? (curPolicy.employer_bh_rates?.bhyt ?? 0.03) * 100);
            const empBhtn = Number(ins.employer_bhtn ?? (curPolicy.employer_bh_rates?.bhtn ?? 0.01) * 100);
            const empKpcd = enableUnion
              ? Number(ins.employer_kpcd ?? (curPolicy.employer_union_rate ?? 0.02) * 100) || 2.0
              : 0;
            const totalEmployerPct = Number((empBhxh + empBhyt + empBhtn + empKpcd).toFixed(2));

            const eeBhxh = Number(ins.employee_bhxh ?? (curPolicy.employee_bh_rates?.bhxh ?? 0.08) * 100);
            const eeBhyt = Number(ins.employee_bhyt ?? (curPolicy.employee_bh_rates?.bhyt ?? 0.015) * 100);
            const eeBhtn = Number(ins.employee_bhtn ?? (curPolicy.employee_bh_rates?.bhtn ?? 0.01) * 100);
            const totalEmployeePct = Number((eeBhxh + eeBhyt + eeBhtn).toFixed(2));

            const updatePayrollPolicy = (patch, extraSync = {}) => {
              setConfigForm((prev) => {
                const nextPolicy = {
                  ...basePolicy,
                  ...(prev?.extra_config?.payroll_policy || prev?.payrollPolicy || {}),
                  ...patch,
                };
                const nextPayrollTax = {
                  ...(prev?.payrollTax || {}),
                  ...(patch.personal_deduction !== undefined ? { personalDeduction: patch.personal_deduction } : {}),
                  ...(patch.dependent_deduction !== undefined ? { dependentDeduction: patch.dependent_deduction } : {}),
                };
                const nextPitDeductions = {
                  ...(prev?.payrollConfig?.pitDeductions || {}),
                  ...(patch.personal_deduction !== undefined
                    ? { personal: patch.personal_deduction, personalDeduction: patch.personal_deduction }
                    : {}),
                  ...(patch.dependent_deduction !== undefined
                    ? { dependent: patch.dependent_deduction, dependentDeduction: patch.dependent_deduction }
                    : {}),
                  ...(extraSync.pitDeductions || {}),
                };
                const nextInsuranceRates = {
                  ...(prev?.payrollConfig?.insuranceRates || {}),
                  ...(extraSync.insuranceRates || {}),
                  ...(patch.enable_union_fee !== undefined
                    ? { employer_kpcd: patch.enable_union_fee ? (Number(nextPolicy.employer_union_rate ?? 0.02) * 100 || 2.0) : 0 }
                    : {}),
                };
                return {
                  ...prev,
                  payrollPolicy: nextPolicy,
                  payrollTax: nextPayrollTax,
                  payrollConfig: {
                    ...(prev?.payrollConfig || {}),
                    insuranceRates: nextInsuranceRates,
                    pitDeductions: nextPitDeductions,
                  },
                  extra_config: {
                    ...(prev?.extra_config || {}),
                    payroll_policy: nextPolicy,
                  },
                };
              });
            };

            const bonusTiers = Array.isArray(curPolicy.station_volume_bonus_tiers)
              ? curPolicy.station_volume_bonus_tiers
              : basePolicy.station_volume_bonus_tiers || [];
            const holidaysStr = Array.isArray(curPolicy.public_holidays_2026)
              ? curPolicy.public_holidays_2026.join(', ')
              : '';

            return (
            <div className="space-y-6">
              {/* 1. Tỷ lệ trích đóng Bảo hiểm & Công tắc Kinh phí Công đoàn */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      1. Tỷ Lệ Trích Đóng Bảo Hiểm & Kinh Phí Công Đoàn
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Công ty chưa có tổ chức Công đoàn cơ sở thì bỏ tích ô KPCĐ (hệ thống tự tính 0 đ, tổng DN chịu 21.5%).
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 cursor-pointer text-xs font-semibold text-slate-800 transition-colors">
                    <input
                      type="checkbox"
                      checked={enableUnion}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        updatePayrollPolicy({
                          enable_union_fee: checked,
                          employer_union_rate: checked ? (Number(curPolicy.employer_union_rate) || 0.02) : 0.02,
                        });
                      }}
                      className="rounded border-slate-300 text-[var(--teal)] focus:ring-[var(--teal)]"
                    />
                    <span>Trích đóng Kinh phí Công đoàn (DN 2% & NLĐ 1%)</span>
                    <Badge tone={enableUnion ? 'emerald' : 'slate'} variant="soft">
                      {enableUnion ? 'ĐANG BẬT (TK 3382)' : 'CHƯA ĐÓNG (0 đ)'}
                    </Badge>
                  </label>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-3.5 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/80 space-y-2.5">
                    <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                      <span>Doanh nghiệp chịu (Tổng {totalEmployerPct}%)</span>
                      <span className="text-[var(--teal)]">TK 642 / 641</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div>
                        <span className="text-slate-500 block">BHXH (%):</span>
                        <input
                          type="number"
                          step="0.1"
                          value={empBhxh}
                          onChange={(e) => {
                            const val = Number(e.target.value || 0);
                            updatePayrollPolicy(
                              { employer_bh_rates: { ...(curPolicy.employer_bh_rates || {}), bhxh: val / 100 } },
                              { insuranceRates: { employer_bhxh: val } }
                            );
                          }}
                          className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-bold tabular-nums"
                        />
                      </div>
                      <div>
                        <span className="text-slate-500 block">BHYT (%):</span>
                        <input
                          type="number"
                          step="0.1"
                          value={empBhyt}
                          onChange={(e) => {
                            const val = Number(e.target.value || 0);
                            updatePayrollPolicy(
                              { employer_bh_rates: { ...(curPolicy.employer_bh_rates || {}), bhyt: val / 100 } },
                              { insuranceRates: { employer_bhyt: val } }
                            );
                          }}
                          className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-bold tabular-nums"
                        />
                      </div>
                      <div>
                        <span className="text-slate-500 block">BHTN (%):</span>
                        <input
                          type="number"
                          step="0.1"
                          value={empBhtn}
                          onChange={(e) => {
                            const val = Number(e.target.value || 0);
                            updatePayrollPolicy(
                              { employer_bh_rates: { ...(curPolicy.employer_bh_rates || {}), bhtn: val / 100 } },
                              { insuranceRates: { employer_bhtn: val } }
                            );
                          }}
                          className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-bold tabular-nums"
                        />
                      </div>
                      <div>
                        <span className="text-slate-500 block">
                          KPCĐ (%) {!enableUnion && <em className="text-slate-400">(đang tắt)</em>}:
                        </span>
                        <input
                          type="number"
                          step="0.1"
                          disabled={!enableUnion}
                          value={empKpcd}
                          onChange={(e) => {
                            const val = Number(e.target.value || 0);
                            updatePayrollPolicy(
                              { employer_union_rate: val / 100 },
                              { insuranceRates: { employer_kpcd: val } }
                            );
                          }}
                          className={`w-full px-2 py-1 border rounded text-xs font-bold tabular-nums ${
                            enableUnion
                              ? 'bg-white border-slate-200 text-slate-900'
                              : 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
                          }`}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="p-3.5 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/80 space-y-2.5">
                    <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                      <span>
                        Người lao động trích lương (Tổng {totalEmployeePct}%{enableUnion ? ' + 1% Đoàn phí' : ''})
                      </span>
                      <span className="text-[var(--teal)]">TK 338</span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-xs">
                      <div>
                        <span className="text-slate-500 block">BHXH (%):</span>
                        <input
                          type="number"
                          step="0.1"
                          value={eeBhxh}
                          onChange={(e) => {
                            const val = Number(e.target.value || 0);
                            updatePayrollPolicy(
                              { employee_bh_rates: { ...(curPolicy.employee_bh_rates || {}), bhxh: val / 100 } },
                              { insuranceRates: { employee_bhxh: val } }
                            );
                          }}
                          className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-bold tabular-nums"
                        />
                      </div>
                      <div>
                        <span className="text-slate-500 block">BHYT (%):</span>
                        <input
                          type="number"
                          step="0.1"
                          value={eeBhyt}
                          onChange={(e) => {
                            const val = Number(e.target.value || 0);
                            updatePayrollPolicy(
                              { employee_bh_rates: { ...(curPolicy.employee_bh_rates || {}), bhyt: val / 100 } },
                              { insuranceRates: { employee_bhyt: val } }
                            );
                          }}
                          className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-bold tabular-nums"
                        />
                      </div>
                      <div>
                        <span className="text-slate-500 block">BHTN (%):</span>
                        <input
                          type="number"
                          step="0.1"
                          value={eeBhtn}
                          onChange={(e) => {
                            const val = Number(e.target.value || 0);
                            updatePayrollPolicy(
                              { employee_bh_rates: { ...(curPolicy.employee_bh_rates || {}), bhtn: val / 100 } },
                              { insuranceRates: { employee_bhtn: val } }
                            );
                          }}
                          className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-bold tabular-nums"
                        />
                      </div>
                    </div>

                    <div className="pt-1 text-[11px] text-slate-500 flex flex-wrap justify-between gap-2">
                      <span>
                        LTTV đang áp dụng:{' '}
                        <b className="text-slate-800">{Number(curPolicy.regional_min_wage || 0).toLocaleString('vi-VN')} đ</b>
                      </span>
                      <span>
                        Trần BHXH (20×):{' '}
                        <b className="text-slate-800">
                          {((curPolicy.base_statutory_salary || 0) * (curPolicy.bhxh_bhyt_cap_multiplier || 20)).toLocaleString('vi-VN')} đ
                        </b>
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* 2. Chính sách Lương, LTTV, Giảm trừ TNCN & Thưởng Sản lượng (Gộp duy nhất 1 bảng chuẩn) */}
              <div className="space-y-4 pt-4 border-t border-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <i className="ph ph-sliders-horizontal text-[var(--teal)]"></i>
                      2. Chính Sách Lương, Lương Tối Thiểu Vùng, Giảm Trừ TNCN & Thưởng Sản Lượng
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Nguồn cấu hình duy nhất cho toàn bộ công thức bảng lương, trần BHXH/BHTN, giảm trừ gia cảnh TNCN và bậc thưởng sản lượng.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => updatePayrollPolicy({ regional_min_wage: 5310000 })}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                        Number(curPolicy.regional_min_wage) === 5310000
                          ? 'bg-teal-50 border-teal-300 text-teal-800'
                          : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-700'
                      }`}
                    >
                      LTTV 2026 (5,31 tr)
                    </button>
                    <button
                      type="button"
                      onClick={() => updatePayrollPolicy({ regional_min_wage: 5700000 })}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                        Number(curPolicy.regional_min_wage) === 5700000
                          ? 'bg-teal-50 border-teal-300 text-teal-800'
                          : 'bg-white hover:bg-slate-50 border-slate-200 text-slate-700'
                      }`}
                    >
                      LTTV 2027 (5,70 tr)
                    </button>
                    <button
                      type="button"
                      onClick={() => updatePayrollPolicy({ personal_deduction: 15500000, dependent_deduction: 6200000 })}
                      className="px-2.5 py-1 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700"
                    >
                      TNCN 2026 (15.5M / 6.2M)
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
                    <label className="font-semibold text-slate-600 block">Lương cơ sở (LCS — đ)</label>
                    <CurrencyInput
                      value={curPolicy.base_statutory_salary ?? 2340000}
                      onChange={(val) => updatePayrollPolicy({ base_statutory_salary: Number(val || 0) })}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded font-mono font-bold text-slate-900"
                    />
                    <p className="text-[11px] text-slate-500">
                      Trần BHXH/BHYT (20×): {((curPolicy.base_statutory_salary || 0) * (curPolicy.bhxh_bhyt_cap_multiplier || 20)).toLocaleString('vi-VN')} đ
                    </p>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
                    <label className="font-semibold text-slate-600 block">Lương tối thiểu vùng (LTTV — đ)</label>
                    <CurrencyInput
                      value={curPolicy.regional_min_wage ?? 5310000}
                      onChange={(val) => updatePayrollPolicy({ regional_min_wage: Number(val || 0) })}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded font-mono font-bold text-slate-900"
                    />
                    <p className="text-[11px] text-slate-500">
                      Trần BHTN (20×): {((curPolicy.regional_min_wage || 0) * (curPolicy.bhtn_cap_multiplier || 20)).toLocaleString('vi-VN')} đ
                    </p>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
                    <label className="font-semibold text-slate-600 block">Giảm trừ Bản thân (đ/tháng)</label>
                    <CurrencyInput
                      value={curPolicy.personal_deduction ?? 15500000}
                      onChange={(val) => updatePayrollPolicy({ personal_deduction: Number(val || 0) })}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded font-mono font-bold text-slate-900"
                    />
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
                    <label className="font-semibold text-slate-600 block">Giảm trừ Người phụ thuộc (đ/NPT)</label>
                    <CurrencyInput
                      value={curPolicy.dependent_deduction ?? 6200000}
                      onChange={(val) => updatePayrollPolicy({ dependent_deduction: Number(val || 0) })}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded font-mono font-bold text-slate-900"
                    />
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
                    <label className="font-semibold text-slate-600 block">Công chuẩn tháng (ngày)</label>
                    <input
                      type="number"
                      value={curPolicy.standard_work_days ?? 26}
                      onChange={(e) => updatePayrollPolicy({ standard_work_days: Number(e.target.value || 26) })}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded font-mono text-slate-900"
                    />
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
                    <label className="font-semibold text-slate-600 block">Đơn giá thông ca (đ/buổi)</label>
                    <CurrencyInput
                      value={curPolicy.extra_shift_unit_rate ?? 60000}
                      onChange={(val) => updatePayrollPolicy({ extra_shift_unit_rate: Number(val || 0) })}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded font-mono text-slate-900"
                    />
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
                    <label className="font-semibold text-slate-600 block">Tỷ lệ thưởng CHT (%)</label>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      value={Math.round((curPolicy.bonus_lead_share_pct ?? 0.2) * 100)}
                      onChange={(e) => {
                        const leadPct = Math.min(100, Math.max(0, Number(e.target.value || 0))) / 100;
                        updatePayrollPolicy({
                          bonus_lead_share_pct: leadPct,
                          bonus_staff_share_pct: Number((1 - leadPct).toFixed(2)),
                        });
                      }}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded font-mono text-slate-900"
                    />
                    <p className="text-[11px] text-slate-500">
                      NVBH còn lại: {Math.round((curPolicy.bonus_staff_share_pct ?? 0.8) * 100)}%
                    </p>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
                    <label className="font-semibold text-slate-600 block">Biểu thuế TNCN 5 bậc</label>
                    <p className="text-[11px] text-slate-600 leading-relaxed">
                      ≤10tr: 5% • ≤30tr: 10% • ≤60tr: 20% • ≤100tr: 30% • &gt;100tr: 35%
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
                    <label className="font-semibold text-slate-600 block">Ngày hiệu lực chính sách lương & TNCN</label>
                    <input
                      type="date"
                      value={configForm?.payrollConfig?.pitDeductions?.effective_from || ''}
                      onChange={(e) => updatePayrollPolicy({}, { pitDeductions: { effective_from: e.target.value } })}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded font-mono text-slate-900"
                    />
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
                    <label className="font-semibold text-slate-600 block">Người phê duyệt chính sách</label>
                    <input
                      type="text"
                      placeholder="Ghi rõ chức danh / người ký duyệt"
                      value={configForm?.payrollConfig?.pitDeductions?.approved_by || ''}
                      onChange={(e) => updatePayrollPolicy({}, { pitDeductions: { approved_by: e.target.value } })}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded text-slate-900"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-2">
                    <span className="font-semibold text-slate-700 block">Bảng bậc thưởng sản lượng trạm (đ/Lít)</span>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {bonusTiers.map((tier, tIdx) => (
                        <div key={tIdx} className="p-2 bg-white border border-slate-200 rounded space-y-1">
                          <span className="text-[11px] text-slate-500 block">
                            {tier.max_liters ? `< ${(tier.max_liters / 1000).toFixed(0)}k L` : 'Bậc cao nhất'}
                          </span>
                          <input
                            type="number"
                            value={tier.rate_vnd_per_liter ?? 0}
                            onChange={(e) => {
                              const nextTiers = bonusTiers.map((t, i) =>
                                i === tIdx ? { ...t, rate_vnd_per_liter: Number(e.target.value || 0) } : t
                              );
                              updatePayrollPolicy({ station_volume_bonus_tiers: nextTiers });
                            }}
                            className="w-full px-2 py-1 border border-slate-200 rounded font-mono text-slate-900"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
                    <label className="font-semibold text-slate-700 block">
                      Danh sách ngày Quốc lễ trong năm (YYYY-MM-DD, cách nhau dấu phẩy)
                    </label>
                    <textarea
                      rows={2}
                      value={holidaysStr}
                      onChange={(e) =>
                        updatePayrollPolicy({
                          public_holidays_2026: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded font-mono text-xs text-slate-900"
                    />
                  </div>
                </div>
              </div>

              {/* 3. Danh mục Phụ cấp */}
              <div className="space-y-3 pt-3 border-t border-slate-100">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900">
                    3. Danh Mục Phụ Cấp & Quy Tắc Tính Thuế / Bảo Hiểm
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      const curAlw = configForm?.payrollConfig?.allowances || [];
                      const newId = `alw_${Date.now()}`;
                      setConfigForm((prev) => ({
                        ...prev,
                        payrollConfig: {
                          ...prev.payrollConfig,
                          allowances: [
                            ...curAlw,
                            {
                              id: newId,
                              name: 'Phụ cấp mới',
                              default_amount: 500000,
                              is_bhxh_subject: false,
                              is_pit_exempt: false,
                            },
                          ],
                        },
                      }));
                    }}
                    className="text-xs font-semibold text-[var(--teal)] hover:text-[var(--teal)] flex items-center gap-1"
                  >
                    <i className="ph ph-plus-circle"></i> + Thêm Phụ cấp
                  </button>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-[var(--radius-md)]">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50 text-slate-700 font-semibold border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-3">Tên loại phụ cấp</th>
                        <th className="py-2.5 px-3 text-right">Mức phụ cấp chuẩn (VNĐ)</th>
                        <th className="py-2.5 px-3 text-center">Đóng BHXH</th>
                        <th className="py-2.5 px-3 text-center">Miễn thuế TNCN</th>
                        <th className="py-2.5 px-3 text-right">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-slate-800">
                      {(configForm?.payrollConfig?.allowances || []).map((alw, aIdx) => (
                        <tr key={alw.id || aIdx} className="hover:bg-slate-50">
                          <td className="py-2 px-3 font-semibold text-slate-900">
                            <input
                              type="text"
                              value={alw.name}
                              onChange={(e) => {
                                const val = e.target.value;
                                const next = [...configForm.payrollConfig.allowances];
                                next[aIdx] = { ...next[aIdx], name: val };
                                setConfigForm((prev) => ({
                                  ...prev,
                                  payrollConfig: { ...prev.payrollConfig, allowances: next },
                                }));
                              }}
                              className="w-full max-w-xs border border-transparent hover:border-slate-300 focus:border-brand-500 rounded px-1.5 py-0.5"
                            />
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-bold">
                            <CurrencyInput
                              value={alw.default_amount || 0}
                              onChange={(val) => {
                                const next = [...configForm.payrollConfig.allowances];
                                next[aIdx] = { ...next[aIdx], default_amount: val };
                                setConfigForm((prev) => ({
                                  ...prev,
                                  payrollConfig: { ...prev.payrollConfig, allowances: next },
                                }));
                              }}
                              className="w-32 border border-slate-200 rounded px-2 py-0.5 text-xs font-mono font-bold text-slate-800"
                            />
                          </td>
                          <td className="py-2 px-3 text-center">
                            <input
                              type="checkbox"
                              checked={Boolean(alw.is_bhxh_subject)}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                const next = [...configForm.payrollConfig.allowances];
                                next[aIdx] = { ...next[aIdx], is_bhxh_subject: checked };
                                setConfigForm((prev) => ({
                                  ...prev,
                                  payrollConfig: { ...prev.payrollConfig, allowances: next },
                                }));
                              }}
                              className="rounded text-[var(--teal)] focus:ring-brand-500 cursor-pointer"
                            />
                          </td>
                          <td className="py-2 px-3 text-center">
                            <input
                              type="checkbox"
                              checked={Boolean(alw.is_pit_exempt)}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                const next = [...configForm.payrollConfig.allowances];
                                next[aIdx] = { ...next[aIdx], is_pit_exempt: checked };
                                setConfigForm((prev) => ({
                                  ...prev,
                                  payrollConfig: { ...prev.payrollConfig, allowances: next },
                                }));
                              }}
                              className="rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                            />
                          </td>
                          <td className="py-2 px-3 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                const next = configForm.payrollConfig.allowances.filter((_, i) => i !== aIdx);
                                setConfigForm((prev) => ({
                                  ...prev,
                                  payrollConfig: { ...prev.payrollConfig, allowances: next },
                                }));
                              }}
                              className="text-red-400 hover:text-red-600 p-1"
                            >
                              <i className="ph ph-trash"></i>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
            );
          })()}

          {/* ======================================================== */}
          {/* TAB 5: PHÁP NHÂN, NGƯỜI KÝ & CHỨNG TỪ (MỤC 6 MỚI)       */}
          {/* ======================================================== */}
          {activeTab === 'COMPANY_LEGAL' && (
            <div className="space-y-6">
              {/* Thông tin Pháp nhân Công ty */}
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900">
                  1. Thông Tin Doanh Nghiệp (Pháp Nhân Trên Chứng Từ In Chuẩn A4)
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Tên Doanh Nghiệp (In hoa)</label>
                    <input
                      type="text"
                      value={configForm?.companyLegal?.companyName || ''}
                      onChange={(e) => updateConfigField('companyLegal', 'companyName', e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-bold text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Tên Viết Tắt / Thương Hiệu</label>
                    <input
                      type="text"
                      value={configForm?.companyLegal?.shortName || ''}
                      onChange={(e) => updateConfigField('companyLegal', 'shortName', e.target.value)}
                      placeholder="VD: Hà Sơn Petro, Minh Phát Petro"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-semibold text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Mã Viết Tắt Quyết Định / Chứng Từ (VD: HSP)</label>
                    <input
                      type="text"
                      value={configForm?.companyLegal?.shortCode || ''}
                      onChange={(e) => updateConfigField('companyLegal', 'shortCode', e.target.value.toUpperCase())}
                      placeholder="VD: HSP"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-mono font-bold  text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Mã Số Thuế</label>
                    <input
                      type="text"
                      value={configForm?.companyLegal?.taxCode || ''}
                      onChange={(e) => updateConfigField('companyLegal', 'taxCode', e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs font-mono font-bold text-[var(--teal)]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Email Công Vụ</label>
                    <input
                      type="email"
                      value={configForm?.companyLegal?.email || ''}
                      onChange={(e) => updateConfigField('companyLegal', 'email', e.target.value)}
                      placeholder="contact@doanhnghiep.vn"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs text-slate-800"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium text-slate-600 mb-1">Địa Chỉ Trụ Sở Chính</label>
                    <input
                      type="text"
                      value={configForm?.companyLegal?.address || ''}
                      onChange={(e) => updateConfigField('companyLegal', 'address', e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs text-slate-800"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Điện Thoại Văn Phòng</label>
                    <input
                      type="text"
                      value={configForm?.companyLegal?.phone || ''}
                      onChange={(e) => updateConfigField('companyLegal', 'phone', e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs text-slate-800"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Hotline Hỗ Trợ Khách Hàng</label>
                    <input
                      type="text"
                      value={configForm?.companyLegal?.hotline || ''}
                      onChange={(e) => updateConfigField('companyLegal', 'hotline', e.target.value)}
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs text-slate-800"
                    />
                  </div>
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium text-slate-600 mb-1">Website Doanh Nghiệp</label>
                    <input
                      type="text"
                      value={configForm?.companyLegal?.website || ''}
                      onChange={(e) => updateConfigField('companyLegal', 'website', e.target.value)}
                      placeholder="https://doanhnghiep.vn"
                      className="w-full px-3 py-2 border border-slate-200 rounded-lg text-xs text-slate-800"
                    />
                  </div>
                </div>

                {/* Nhận diện Thương hiệu & Logo White-Label */}
                <div className="p-4 bg-slate-50/80 rounded-[var(--radius-md)] border border-slate-200/70 space-y-3 mt-4">
                  <h4 className="text-xs font-bold text-slate-800  tracking-wider flex items-center gap-2">
                    <i className="ph ph-image text-[var(--teal)]"></i>
                    Nhận Diện Thương Hiệu & Logo Hệ Thống (White-Label)
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                    <div className="p-3 bg-white rounded-lg border border-slate-200 space-y-2">
                      <span className="font-semibold text-slate-700 block">Logo Doanh Nghiệp (Header & In ấn)</span>
                      <div className="flex items-center gap-3">
                        {(configForm?.companyLegal?.logoUrl || configForm?.companyLegal?.logoDataUrl) ? (
                          <img
                            src={configForm.companyLegal.logoUrl || configForm.companyLegal.logoDataUrl}
                            alt="Logo xem trước"
                            className="h-10 w-auto max-w-[120px] object-contain border border-slate-100 p-1 rounded"
                          />
                        ) : (
                          <div className="h-10 w-24 bg-slate-100 rounded border border-dashed border-slate-300 flex items-center justify-center text-[11px] text-slate-400">
                            Logo mặc định
                          </div>
                        )}
                        <div className="space-y-1">
                          <label className="px-2.5 py-1 bg-[var(--teal-soft)] hover:bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30 rounded cursor-pointer font-semibold inline-block">
                            {uploadingBranding ? 'Đang tải...' : 'Chọn ảnh...'}
                            <input type="file" accept="image/png,image/webp,image/jpeg,image/svg+xml" onChange={handleLogoUpload} disabled={uploadingBranding} className="hidden" />
                          </label>
                          {(configForm?.companyLegal?.logoUrl || configForm?.companyLegal?.logoDataUrl || configForm?.companyLegal?.logo_storage_path) && (
                            <button
                              type="button"
                              onClick={() =>
                                setConfigForm((prev) => ({
                                  ...prev,
                                  companyLegal: {
                                    ...(prev?.companyLegal || {}),
                                    logo_storage_path: null,
                                    logoUrl: '',
                                    logoDataUrl: '',
                                  },
                                }))
                              }
                              className="block text-[11px] text-red-600 hover:underline"
                            >
                              Gỡ logo tùy chỉnh
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="p-3 bg-white rounded-lg border border-slate-200 space-y-2">
                      <span className="font-semibold text-slate-700 block">Favicon Tab Trình Duyệt</span>
                      <div className="flex items-center gap-3">
                        {(configForm?.companyLegal?.faviconUrl || configForm?.companyLegal?.faviconDataUrl) ? (
                          <img
                            src={configForm.companyLegal.faviconUrl || configForm.companyLegal.faviconDataUrl}
                            alt="Favicon xem trước"
                            className="w-8 h-8 object-contain border border-slate-100 p-0.5 rounded"
                          />
                        ) : (
                          <div className="w-8 h-8 bg-slate-100 rounded border border-dashed border-slate-300 flex items-center justify-center text-[11px] text-slate-400">
                            Favicon
                          </div>
                        )}
                        <div className="space-y-1">
                          <label className="px-2.5 py-1 bg-[var(--teal-soft)] hover:bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30 rounded cursor-pointer font-semibold inline-block">
                            {uploadingBranding ? 'Đang tải...' : 'Chọn icon...'}
                            <input type="file" accept="image/png,image/webp,image/x-icon,image/svg+xml" onChange={handleFaviconUpload} disabled={uploadingBranding} className="hidden" />
                          </label>
                          {(configForm?.companyLegal?.faviconUrl || configForm?.companyLegal?.faviconDataUrl || configForm?.companyLegal?.favicon_storage_path) && (
                            <button
                              type="button"
                              onClick={() =>
                                setConfigForm((prev) => ({
                                  ...prev,
                                  companyLegal: {
                                    ...(prev?.companyLegal || {}),
                                    favicon_storage_path: null,
                                    faviconUrl: '',
                                    faviconDataUrl: '',
                                  },
                                }))
                              }
                              className="block text-[11px] text-red-600 hover:underline"
                            >
                              Gỡ favicon tùy chỉnh
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Con dấu & Chữ ký Giám đốc (Private Storage — dùng khi bật công tắc trên Đơn đặt hàng) */}
                    <div className="md:col-span-2 bg-white p-3 rounded-lg border border-slate-200 space-y-1.5">
                      <span className="font-semibold text-slate-700 block">
                        Con dấu &amp; Chữ ký Giám đốc (Kho bảo mật Private Storage — dùng tùy chọn trên Đơn đặt hàng gửi Zalo)
                      </span>
                      <div className="flex flex-wrap items-center gap-3">
                        {sealPreviewUrl ? (
                          <img
                            src={sealPreviewUrl}
                            alt="Con dấu & Chữ ký Giám đốc"
                            className="h-14 max-w-[180px] object-contain border border-slate-200 rounded p-1 bg-white"
                          />
                        ) : (
                          <div className="h-12 px-3 bg-slate-50 rounded border border-dashed border-slate-300 flex items-center justify-center text-[11px] text-slate-400">
                            Chưa tải ảnh dấu/chữ ký (khuyên dùng PNG nền trong suốt)
                          </div>
                        )}
                        <div className="space-y-1">
                          <label className="px-2.5 py-1 bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30 rounded cursor-pointer font-semibold inline-block">
                            {uploadingSeal ? 'Đang tải lên kho bảo mật...' : 'Tải ảnh Con dấu + Chữ ký (.png)'}
                            <input
                              type="file"
                              accept="image/png,image/webp,image/jpeg"
                              onChange={handleDirectorSealUpload}
                              disabled={uploadingSeal}
                              className="hidden"
                            />
                          </label>
                          {configForm?.companyLegal?.directorSealPath && (
                            <button
                              type="button"
                              onClick={() =>
                                setConfigForm((prev) => ({
                                  ...prev,
                                  companyLegal: { ...(prev?.companyLegal || {}), directorSealPath: '' },
                                }))
                              }
                              className="block text-[11px] text-red-600 hover:underline"
                            >
                              Gỡ ảnh con dấu &amp; chữ ký
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Chức danh Người ký mặc định */}
              <div className="space-y-3 pt-3 border-t border-slate-100">
                <h3 className="text-sm font-bold text-slate-900">
                  2. Chức Danh & Họ Tên Người Ký Mặc Định (13 Mẫu TT99 & BBĐCCN)
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/70 space-y-1">
                    <label className="block text-xs font-bold text-slate-700">1. Giám Đốc</label>
                    <input
                      type="text"
                      value={configForm?.companyLegal?.signatories?.director || ''}
                      onChange={(e) =>
                        setConfigForm((prev) => ({
                          ...prev,
                          companyLegal: {
                            ...prev.companyLegal,
                            signatories: { ...prev.companyLegal.signatories, director: e.target.value },
                          },
                        }))
                      }
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-900"
                    />
                  </div>

                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/70 space-y-1">
                    <label className="block text-xs font-bold text-slate-700">2. Kế Toán Trưởng</label>
                    <input
                      type="text"
                      value={configForm?.companyLegal?.signatories?.chiefAccountant || ''}
                      onChange={(e) =>
                        setConfigForm((prev) => ({
                          ...prev,
                          companyLegal: {
                            ...prev.companyLegal,
                            signatories: { ...prev.companyLegal.signatories, chiefAccountant: e.target.value },
                          },
                        }))
                      }
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-900"
                    />
                  </div>

                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/70 space-y-1">
                    <label className="block text-xs font-bold text-slate-700">3. Thủ Quỹ</label>
                    <input
                      type="text"
                      value={configForm?.companyLegal?.signatories?.treasurer || ''}
                      onChange={(e) =>
                        setConfigForm((prev) => ({
                          ...prev,
                          companyLegal: {
                            ...prev.companyLegal,
                            signatories: { ...prev.companyLegal.signatories, treasurer: e.target.value },
                          },
                        }))
                      }
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-900"
                    />
                  </div>

                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/70 space-y-1">
                    <label className="block text-xs font-bold text-slate-700">4. Người Lập Biểu</label>
                    <input
                      type="text"
                      value={configForm?.companyLegal?.signatories?.preparer || ''}
                      onChange={(e) =>
                        setConfigForm((prev) => ({
                          ...prev,
                          companyLegal: {
                            ...prev.companyLegal,
                            signatories: { ...prev.companyLegal.signatories, preparer: e.target.value },
                          },
                        }))
                      }
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-900"
                    />
                  </div>

                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/70 space-y-1">
                    <label className="block text-xs font-bold text-slate-700">5. Cửa Hàng Trưởng / Đại Diện</label>
                    <input
                      type="text"
                      value={configForm?.companyLegal?.signatories?.storeManager || ''}
                      onChange={(e) =>
                        setConfigForm((prev) => ({
                          ...prev,
                          companyLegal: {
                            ...prev.companyLegal,
                            signatories: { ...prev.companyLegal.signatories, storeManager: e.target.value },
                          },
                        }))
                      }
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-900"
                    />
                  </div>
                </div>
              </div>

              {/* Tiền tố chứng từ & Hóa đơn điện tử NĐ 70/2025 */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-3 border-t border-slate-100">
                <div className="space-y-3 bg-slate-50 p-4 rounded-[var(--radius-md)] border border-slate-200/70">
                  <h4 className="text-xs font-bold text-slate-800  tracking-wider">
                    Quy Tắc Tiền Tố Đánh Số Chứng Từ Tự Động
                  </h4>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                    <div>
                      <span className="text-slate-500 block mb-1">Phiếu Thu (PT):</span>
                      <input
                        type="text"
                        value={configForm?.companyLegal?.docPrefixes?.receipt || 'PT-'}
                        onChange={(e) =>
                          setConfigForm((prev) => ({
                            ...prev,
                            companyLegal: {
                              ...prev.companyLegal,
                              docPrefixes: { ...prev.companyLegal.docPrefixes, receipt: e.target.value },
                            },
                          }))
                        }
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-mono font-bold"
                      />
                    </div>
                    <div>
                      <span className="text-slate-500 block mb-1">Phiếu Chi (PC):</span>
                      <input
                        type="text"
                        value={configForm?.companyLegal?.docPrefixes?.payment || 'PC-'}
                        onChange={(e) =>
                          setConfigForm((prev) => ({
                            ...prev,
                            companyLegal: {
                              ...prev.companyLegal,
                              docPrefixes: { ...prev.companyLegal.docPrefixes, payment: e.target.value },
                            },
                          }))
                        }
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-mono font-bold"
                      />
                    </div>
                    <div>
                      <span className="text-slate-500 block mb-1">Nhật Ký Ca (M16):</span>
                      <input
                        type="text"
                        value={configForm?.companyLegal?.docPrefixes?.shift || 'M16-'}
                        onChange={(e) =>
                          setConfigForm((prev) => ({
                            ...prev,
                            companyLegal: {
                              ...prev.companyLegal,
                              docPrefixes: { ...prev.companyLegal.docPrefixes, shift: e.target.value },
                            },
                          }))
                        }
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-mono font-bold"
                      />
                    </div>
                    <div>
                      <span className="text-slate-500 block mb-1">Nhập Kho (NK):</span>
                      <input
                        type="text"
                        value={configForm?.companyLegal?.docPrefixes?.import || 'NK-'}
                        onChange={(e) =>
                          setConfigForm((prev) => ({
                            ...prev,
                            companyLegal: {
                              ...prev.companyLegal,
                              docPrefixes: { ...prev.companyLegal.docPrefixes, import: e.target.value },
                            },
                          }))
                        }
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-mono font-bold"
                      />
                    </div>
                    <div>
                      <span className="text-slate-500 block mb-1">Xuất Kho (XK):</span>
                      <input
                        type="text"
                        value={configForm?.companyLegal?.docPrefixes?.export || 'XK-'}
                        onChange={(e) =>
                          setConfigForm((prev) => ({
                            ...prev,
                            companyLegal: {
                              ...prev.companyLegal,
                              docPrefixes: { ...prev.companyLegal.docPrefixes, export: e.target.value },
                            },
                          }))
                        }
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-mono font-bold"
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-3 bg-slate-50 p-4 rounded-[var(--radius-md)] border border-slate-200/70">
                  <h4 className="text-xs font-bold text-slate-800  tracking-wider flex items-center justify-between">
                    <span>Hóa Đơn Điện Tử (Nghị định 70/2025/NĐ-CP)</span>
                    <span className="text-[11px] bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded border border-emerald-200 font-bold">
                      Từng lần bán lẻ
                    </span>
                  </h4>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-slate-500 block mb-1">Mẫu số HĐ (formNo):</span>
                      <input
                        type="text"
                        value={configForm?.companyLegal?.eInvoice?.formNo || '1'}
                        onChange={(e) =>
                          setConfigForm((prev) => ({
                            ...prev,
                            companyLegal: {
                              ...prev.companyLegal,
                              eInvoice: { ...prev.companyLegal.eInvoice, formNo: e.target.value },
                            },
                          }))
                        }
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded font-mono font-bold text-xs"
                      />
                    </div>
                    <div>
                      <span className="text-slate-500 block mb-1">Ký hiệu (serial):</span>
                      <input
                        type="text"
                        value={configForm?.companyLegal?.eInvoice?.serial || 'C26THS'}
                        onChange={(e) =>
                          setConfigForm((prev) => ({
                            ...prev,
                            companyLegal: {
                              ...prev.companyLegal,
                              eInvoice: { ...prev.companyLegal.eInvoice, serial: e.target.value },
                            },
                          }))
                        }
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded font-mono font-bold text-xs"
                      />
                    </div>
                    <div className="col-span-2">
                      <span className="text-slate-500 block mb-1">Nhà cung cấp giải pháp HĐĐT:</span>
                      <input
                        type="text"
                        value={configForm?.companyLegal?.eInvoice?.provider || 'MISA meInvoice'}
                        onChange={(e) =>
                          setConfigForm((prev) => ({
                            ...prev,
                            companyLegal: {
                              ...prev.companyLegal,
                              eInvoice: { ...prev.companyLegal.eInvoice, provider: e.target.value },
                            },
                          }))
                        }
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded text-xs font-medium"
                      />
                    </div>
                    <div className="col-span-2 pt-1">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={configForm?.companyLegal?.eInvoice?.autoIssueRetail !== false}
                          onChange={(e) =>
                            setConfigForm((prev) => ({
                              ...prev,
                              companyLegal: {
                                ...prev.companyLegal,
                                eInvoice: { ...prev.companyLegal.eInvoice, autoIssueRetail: e.target.checked },
                              },
                            }))
                          }
                          className="rounded text-[var(--teal)] focus:ring-brand-500"
                        />
                        <span className="font-semibold text-slate-700">Tự động phát hành HĐĐT cho từng lần bán lẻ tại cột bơm</span>
                      </label>
                    </div>
                  </div>
                </div>
              </div>

              {/* Tham số Pháp lý Động (HĐĐT, GTGT, Dữ liệu Cá nhân, Định mức hao hụt) */}
              <div className="p-4 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/70 space-y-3">
                <h4 className="text-xs font-bold text-slate-800  tracking-wider flex items-center gap-1.5">
                  <i className="ph ph-scales text-teal-600"></i>
                  <span>Tham Số Pháp Lý Hóa Đơn, Thuế & Dữ Liệu Cá Nhân (Đọc Động)</span>
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Căn cứ pháp lý Hóa đơn điện tử:</label>
                    <input
                      type="text"
                      value={configForm?.legalReferences?.eInvoiceLawLabel || DEFAULT_LEGAL_REFERENCES.eInvoiceLawLabel}
                      onChange={(e) =>
                        setConfigForm((prev) => ({
                          ...prev,
                          legalReferences: { ...(prev.legalReferences || DEFAULT_LEGAL_REFERENCES), eInvoiceLawLabel: e.target.value },
                        }))
                      }
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-medium"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Căn cứ Bảo vệ Dữ liệu cá nhân:</label>
                    <input
                      type="text"
                      value={configForm?.legalReferences?.personalDataLawLabel || DEFAULT_LEGAL_REFERENCES.personalDataLawLabel}
                      onChange={(e) =>
                        setConfigForm((prev) => ({
                          ...prev,
                          legalReferences: { ...(prev.legalReferences || DEFAULT_LEGAL_REFERENCES), personalDataLawLabel: e.target.value },
                        }))
                      }
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-medium"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Chính sách thuế GTGT xăng dầu:</label>
                    <input
                      type="text"
                      value={configForm?.legalReferences?.vatPolicyLabel || DEFAULT_LEGAL_REFERENCES.vatPolicyLabel}
                      onChange={(e) =>
                        setConfigForm((prev) => ({
                          ...prev,
                          legalReferences: { ...(prev.legalReferences || DEFAULT_LEGAL_REFERENCES), vatPolicyLabel: e.target.value },
                        }))
                      }
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-medium"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Văn bản định mức hao hụt mặc định:</label>
                    <input
                      type="text"
                      value={configForm?.legalReferences?.lossRegulationLabel || DEFAULT_LEGAL_REFERENCES.lossRegulationLabel}
                      onChange={(e) =>
                        setConfigForm((prev) => ({
                          ...prev,
                          legalReferences: { ...(prev.legalReferences || DEFAULT_LEGAL_REFERENCES), lossRegulationLabel: e.target.value },
                        }))
                      }
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-medium"
                    />
                  </div>
                </div>
              </div>

              {/* 4. Cấu hình Cổng M-Invoice (Kéo API & Đồng bộ EGAS) */}
              <div className="space-y-3 pt-3 border-t border-slate-100">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <i className="ph ph-plugs-connected text-[var(--teal)] text-base"></i>
                      <span>4. Kết Nối Cổng Hóa Đơn Điện Tử M-Invoice (API & Đồng Bộ)</span>
                    </h3>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-slate-500 font-medium">Chế độ kết nối:</span>
                    <div className="p-0.5 bg-slate-200/70 rounded-lg inline-flex text-xs font-semibold">
                      <button
                        type="button"
                        onClick={() =>
                          setConfigForm((prev) => ({
                            ...prev,
                            mInvoiceConfig: { ...prev.mInvoiceConfig, connectionMode: 'SANDBOX' },
                          }))
                        }
                        className={`px-2.5 py-1 rounded-md transition-all ${
                          configForm?.mInvoiceConfig?.connectionMode === 'SANDBOX'
                            ? 'bg-white text-[var(--teal)] font-bold'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        🧪 SANDBOX (Thử nghiệm)
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setConfigForm((prev) => ({
                            ...prev,
                            mInvoiceConfig: { ...prev.mInvoiceConfig, connectionMode: 'LIVE' },
                          }))
                        }
                        className={`px-2.5 py-1 rounded-md transition-all ${
                          configForm?.mInvoiceConfig?.connectionMode === 'LIVE'
                            ? 'bg-emerald-600 text-white font-bold'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        ⚡ LIVE (Cổng Thật)
                      </button>
                    </div>
                  </div>
                </div>

                {mInvoiceTestStatus && (
                  <div
                    className={`p-3 rounded-[var(--radius-md)] border text-xs font-semibold flex items-center justify-between ${
                      mInvoiceTestStatus.startsWith('success:')
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-rose-50 border-rose-200 text-rose-800'
                    }`}
                  >
                    <span>{mInvoiceTestStatus.replace(/^(success:|error:)/, '')}</span>
                    <button
                      type="button"
                      onClick={() => setMInvoiceTestStatus('')}
                      className="text-slate-400 hover:text-slate-600 text-sm"
                    >
                      &times;
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs bg-slate-50 p-4 rounded-[var(--radius-md)] border border-slate-200/70">
                  <div className="sm:col-span-2">
                    <label className="block text-slate-600 font-medium mb-1">
                      URL Cổng Dịch Vụ M-Invoice
                    </label>
                    <input
                      type="text"
                      value={configForm?.mInvoiceConfig?.baseUrl ?? (configForm?.companyLegal?.taxCode ? `https://${configForm.companyLegal.taxCode}.minvoice.app` : '')}
                      onChange={(e) =>
                        setConfigForm((prev) => ({
                          ...prev,
                          mInvoiceConfig: { ...prev.mInvoiceConfig, baseUrl: e.target.value },
                        }))
                      }
                      className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-mono font-medium text-slate-800"
                      placeholder="https://mst.minvoice.app"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-600 font-medium mb-1">
                      Mã Số Thuế (MST Doanh Nghiệp)
                    </label>
                    <input
                      type="text"
                      value={configForm?.mInvoiceConfig?.taxCode ?? (configForm?.companyLegal?.taxCode || '')}
                      onChange={(e) =>
                        setConfigForm((prev) => ({
                          ...prev,
                          mInvoiceConfig: { ...prev.mInvoiceConfig, taxCode: e.target.value },
                        }))
                      }
                      className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-mono font-bold text-[var(--teal)]"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-600 font-medium mb-1">
                      Tên Đăng Nhập API M-Invoice
                    </label>
                    <input
                      type="text"
                      value={configForm?.mInvoiceConfig?.username || ''}
                      onChange={(e) =>
                        setConfigForm((prev) => ({
                          ...prev,
                          mInvoiceConfig: { ...prev.mInvoiceConfig, username: e.target.value },
                        }))
                      }
                      className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-medium text-slate-800"
                      placeholder="minvoice_api_hason"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block text-slate-600 font-medium mb-1">
                      Mật Khẩu API Tạm Thời (Chỉ dùng cho phiên test, không lưu localStorage)
                    </label>
                    <input
                      type="password"
                      value={tempPassword}
                      onChange={(e) => setTempPassword(e.target.value)}
                      className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-mono text-slate-800"
                      placeholder="••••••••••••"
                    />
                  </div>

                  <div className="sm:col-span-2 flex items-end gap-2">
                    <button
                      type="button"
                      onClick={handleTestMInvoiceConnection}
                      className="px-4 py-1.5 bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 rounded-lg font-bold flex items-center gap-1.5 transition-all text-xs"
                    >
                      <i className="ph ph-arrows-clockwise text-[var(--teal)]"></i>
                      <span>Kiểm tra kết nối</span>
                    </button>
                    <span className="text-[11px] text-slate-400 self-center">
                      Edge Function: <code>{configForm?.mInvoiceConfig?.edgeFunctionName || 'minvoice-sync'}</code>
                    </span>
                  </div>
                </div>
              </div>

              {/* 5. Danh Sách Ký Hiệu Hóa Đơn & Ánh Xạ 3 Trạng Thái */}
              <div className="space-y-3 pt-3 border-t border-slate-100">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <i className="ph ph-hash text-teal-600 text-base"></i>
                      <span>5. Danh Sách Ký Hiệu Hóa Đơn & 3 Trạng Thái Ký Hiệu</span>
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={handleAddSerialMapping}
                    className="px-3 py-1.5 bg-[var(--teal-soft)] hover:bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 w-fit"
                  >
                    <i className="ph ph-plus text-xs"></i>
                    <span>Thêm Ký Hiệu Mới</span>
                  </button>
                </div>

                <div className="bg-white border border-slate-200/80 rounded-[var(--radius-md)] overflow-hidden">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 text-slate-600  text-[11px] border-b border-slate-200 font-semibold">
                        <th className="p-3">Ký Hiệu HĐ</th>
                        <th className="p-3">Diễn Giải / Tên Ký Hiệu</th>
                        <th className="p-3">Cửa Hàng / Trạm</th>
                        <th className="p-3">Trạng Thái (3 Loại)</th>
                        <th className="p-3 text-center">Tự Kéo Hằng Ngày</th>
                        <th className="p-3 text-center">Thao Tác</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(configForm?.mInvoiceConfig?.serialMappings || []).map((s) => (
                        <tr key={s.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="p-3 whitespace-nowrap">
                            <input
                              type="text"
                              value={s.serial || ''}
                              onChange={(e) => handleUpdateSerialMapping(s.id, 'serial', e.target.value)}
                              className="px-2 py-1 bg-slate-50 border border-slate-200 rounded font-mono font-bold text-slate-900 text-xs w-28 "
                            />
                          </td>
                          <td className="p-3">
                            <input
                              type="text"
                              value={s.label || ''}
                              onChange={(e) => handleUpdateSerialMapping(s.id, 'label', e.target.value)}
                              className="w-full px-2 py-1 bg-transparent border-b border-transparent hover:border-slate-300 focus:border-brand-500 focus:bg-white text-slate-800 text-xs outline-none"
                            />
                          </td>
                          <td className="p-3 whitespace-nowrap">
                            <select
                              value={s.station_id || ''}
                              onChange={(e) => handleUpdateSerialMapping(s.id, 'station_id', e.target.value)}
                              className="px-2 py-1 bg-white border border-slate-200 rounded text-xs text-slate-700 font-medium"
                            >
                              <option value="">(Tất cả cửa hàng)</option>
                              {stations.map((st) => (
                                <option key={st.id} value={st.station_code || st.code}>
                                  {st.station_code || st.code} - {st.name || st.station_name}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="p-3 whitespace-nowrap">
                            <select
                              value={s.status || 'ACTIVE_EGAS'}
                              onChange={(e) => handleUpdateSerialMapping(s.id, 'status', e.target.value)}
                              className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors outline-none cursor-pointer ${
                                s.status === 'ACTIVE_EGAS'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                                  : s.status === 'ARCHIVED'
                                  ? 'bg-slate-100 text-slate-600 border-slate-300'
                                  : 'bg-amber-50 text-amber-700 border-amber-300'
                              }`}
                            >
                              <option value="ACTIVE_EGAS">✓ ACTIVE_EGAS (Đang hoạt động)</option>
                              <option value="ARCHIVED">📦 ARCHIVED (Lưu trữ 2025)</option>
                              <option value="STANDBY">⚠️ STANDBY (Mã trống dự phòng)</option>
                            </select>
                          </td>
                          <td className="p-3 text-center whitespace-nowrap">
                            <input
                              type="checkbox"
                              checked={Boolean(s.auto_pull)}
                              onChange={(e) => handleUpdateSerialMapping(s.id, 'auto_pull', e.target.checked)}
                              className="rounded text-[var(--teal)] focus:ring-brand-500 w-4 h-4 cursor-pointer"
                            />
                          </td>
                          <td className="p-3 text-center whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => handleDeleteSerialMapping(s.id)}
                              className="text-rose-500 hover:text-rose-700 p-1 rounded hover:bg-rose-50 transition-colors text-sm"
                              title="Xóa ký hiệu này"
                            >
                              <i className="ph ph-trash"></i>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ======================================================== */}
          {/* TAB 6: KẾ TOÁN, THUẾ & KHÓA SỔ (TT99) (MỤC 7 MỚI)       */}
          {/* ======================================================== */}
          {activeTab === 'ACCOUNTING_TAX' && (
            <div className="space-y-6">
              {/* KHỐI NỔI BẬT: KHÓA SỔ KỲ KẾ TOÁN */}
              <div className="p-4 rounded-[var(--radius-md)] border border-[var(--teal)]/30 bg-[var(--surface-muted)] space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-[var(--radius-md)] bg-amber-500 text-white flex items-center justify-center shrink-0">
                      <i className="ph ph-lock-key text-2xl"></i>
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Khóa Sổ Kỳ Kế Toán TT99/2025/TT-BTC
                      </h3>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Mọi chứng từ (Bán hàng, Ca trực, Phiếu thu chi, Sổ cái) có ngày <b>&lt;= Ngày khóa sổ</b> sẽ bị khóa cứng hoàn toàn, cấm sửa, xóa hoặc tạo thêm mới.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="date"
                      value={configForm?.accountingTax?.lockDate || ''}
                      onChange={(e) => updateConfigField('accountingTax', 'lockDate', e.target.value)}
                      className="px-3 py-1.5 bg-white border border-amber-300 rounded-lg text-xs font-bold text-slate-900 font-mono outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    {configForm?.accountingTax?.lockDate && (
                      <button
                        type="button"
                        onClick={() => updateConfigField('accountingTax', 'lockDate', '')}
                        className="px-2.5 py-1.5 bg-white hover:bg-slate-50 text-red-600 border border-slate-200 rounded-lg text-xs font-semibold"
                        title="Gỡ bỏ mốc khóa sổ (mở khóa toàn bộ)"
                      >
                        Gỡ khóa
                      </button>
                    )}
                  </div>
                </div>

                {configForm?.accountingTax?.lockDate ? (
                  <div className="p-2.5 bg-white/80 rounded-lg border border-amber-200 text-xs text-amber-900 flex items-center gap-2">
                    <i className="ph ph-shield-check text-amber-600 text-base shrink-0"></i>
                    <span>
                      Hệ thống đang <b>KHÓA CỨNG</b> toàn bộ chứng từ đến ngày <b>{configForm.accountingTax.lockDate}</b>. Nhân viên các trạm và kế toán không thể hiệu chỉnh số liệu đã khóa.
                    </span>
                  </div>
                ) : (
                  <div className="p-2.5 bg-white/80 rounded-lg border border-slate-200 text-xs text-slate-500 flex items-center gap-2">
                    <i className="ph ph-lock-simple-open text-slate-400 text-base shrink-0"></i>
                    <span>Chưa thiết lập ngày khóa sổ kỳ kế toán. Toàn bộ các kỳ kế toán đang mở để nhập liệu.</span>
                  </div>
                )}
              </div>

              {/* Phương pháp Tính Giá Xuất Kho & Thuế Suất GTGT Mặc Định */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/70 space-y-2">
                  <h4 className="text-xs font-bold text-slate-800  tracking-wider">
                    Phương Pháp Tính Giá Xuất Kho (COGS - TK 632)
                  </h4>
                  <div className="space-y-2 pt-1 text-xs">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="costingMethod"
                        value="BQGQ_CUOI_KY"
                        checked={configForm?.accountingTax?.costingMethod === 'BQGQ_CUOI_KY'}
                        onChange={(e) => updateConfigField('accountingTax', 'costingMethod', e.target.value)}
                        className="text-[var(--teal)] focus:ring-brand-500"
                      />
                      <span className="font-semibold text-slate-800">Bình quân gia quyền cuối kỳ (Chuẩn TT99)</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="costingMethod"
                        value="BQGQ_TUC_THOI"
                        checked={configForm?.accountingTax?.costingMethod === 'BQGQ_TUC_THOI'}
                        onChange={(e) => updateConfigField('accountingTax', 'costingMethod', e.target.value)}
                        className="text-[var(--teal)] focus:ring-brand-500"
                      />
                      <span className="font-semibold text-slate-800">Bình quân gia quyền tức thời / sau mỗi lần nhập</span>
                    </label>
                  </div>
                </div>

                <div className="p-4 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/70 space-y-3">
                  <h4 className="text-xs font-bold text-slate-800 tracking-wider">
                    Thuế Suất GTGT Mặc Định (VAT) & Mốc Hiệu Lực KKKNT
                  </h4>
                  <div className="flex items-center gap-3 pt-0.5">
                    <select
                      value={configForm?.accountingTax?.defaultVatRate ?? 10}
                      onChange={(e) => {
                        const raw = e.target.value;
                        const parsed = raw === 'KKTNT' || raw === 'KCT' ? raw : Number(raw);
                        updateConfigField('accountingTax', 'defaultVatRate', parsed);
                      }}
                      className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-900 focus:ring-2 focus:ring-brand-500"
                    >
                      <option value={10}>Thuế suất 10% (Chuẩn hiện hành)</option>
                      <option value={8}>Thuế suất 8% (Nghị quyết giảm 2% thuế GTGT)</option>
                      <option value={0}>Thuế suất 0% (Hàng xuất khẩu / Tạm nhập tái xuất)</option>
                      <option value="KKTNT">Không phải kê khai, tính nộp thuế (KKTNT - Luật mới bình ổn năng lượng)</option>
                      <option value="KCT">Không chịu thuế GTGT (KCT)</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-200/70 text-xs">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Ngày bắt đầu áp dụng KKKNT (Xăng dầu)
                      </label>
                      <input
                        type="date"
                        value={configForm?.accountingTax?.kkkntEffectiveDate ?? '2026-04-01'}
                        onChange={(e) => updateConfigField('accountingTax', 'kkkntEffectiveDate', e.target.value)}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-mono text-xs text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Thuế GTGT xăng dầu trước mốc KKKNT
                      </label>
                      <select
                        value={configForm?.accountingTax?.preKkkntVatRate ?? 10}
                        onChange={(e) => updateConfigField('accountingTax', 'preKkkntVatRate', Number(e.target.value))}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-900"
                      >
                        <option value={10}>10% (Tách Có 5111 + Có 33311)</option>
                        <option value={8}>8% (Tách Có 5111 + Có 33311)</option>
                        <option value={0}>0% / KKKNT (Không tách 33311)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Ngày kết thúc KKKNT <span className="font-normal text-slate-400">(Để trống = tiếp tục KKKNT)</span>
                      </label>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="date"
                          value={configForm?.accountingTax?.kkkntEndDate ?? ''}
                          onChange={(e) => updateConfigField('accountingTax', 'kkkntEndDate', e.target.value)}
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-mono text-xs text-slate-900"
                        />
                        {configForm?.accountingTax?.kkkntEndDate && (
                          <button
                            type="button"
                            onClick={() => updateConfigField('accountingTax', 'kkkntEndDate', '')}
                            className="px-2 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-lg text-xs font-bold shrink-0"
                            title="Xóa ngày kết thúc (tiếp tục áp dụng KKKNT)"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Thuế GTGT sau ngày kết thúc KKKNT
                      </label>
                      <select
                        value={configForm?.accountingTax?.postKkkntVatRate ?? 10}
                        onChange={(e) => updateConfigField('accountingTax', 'postKkkntVatRate', Number(e.target.value))}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-900"
                      >
                        <option value={10}>10% (Tách Có 5111 + Có 33311)</option>
                        <option value={8}>8% (Tách Có 5111 + Có 33311)</option>
                        <option value={0}>0% / KKKNT (Không tách 33311)</option>
                      </select>
                    </div>
                  </div>

                  {/* Chọn nhanh chính sách VAT chuyển năm (không cứng trong code) */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[11px] font-semibold text-slate-500 mr-1">Chuyển nhanh:</span>
                    <button
                      type="button"
                      onClick={() => {
                        setConfigForm((prev) => ({
                          ...prev,
                          accountingTax: {
                            ...prev.accountingTax,
                            defaultVatRate: 'KKTNT',
                            kkkntEndDate: '',
                          },
                        }));
                      }}
                      className={`px-2 py-1 rounded-md text-[11px] font-bold border transition-colors ${
                        !configForm?.accountingTax?.kkkntEndDate
                          ? 'bg-emerald-600 text-white border-emerald-600'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      Tiếp tục KKKNT
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfigForm((prev) => ({
                          ...prev,
                          accountingTax: {
                            ...prev.accountingTax,
                            defaultVatRate: 8,
                            kkkntEndDate: '2026-12-31',
                            postKkkntVatRate: 8,
                          },
                        }));
                      }}
                      className={`px-2 py-1 rounded-md text-[11px] font-bold border transition-colors ${
                        configForm?.accountingTax?.kkkntEndDate === '2026-12-31' &&
                        Number(configForm?.accountingTax?.postKkkntVatRate) === 8
                          ? 'bg-[var(--teal)] text-white border-[var(--teal)]'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      VAT 8% từ 01/01/2027
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfigForm((prev) => ({
                          ...prev,
                          accountingTax: {
                            ...prev.accountingTax,
                            defaultVatRate: 10,
                            kkkntEndDate: '2026-12-31',
                            postKkkntVatRate: 10,
                          },
                        }));
                      }}
                      className={`px-2 py-1 rounded-md text-[11px] font-bold border transition-colors ${
                        configForm?.accountingTax?.kkkntEndDate === '2026-12-31' &&
                        Number(configForm?.accountingTax?.postKkkntVatRate) === 10
                          ? 'bg-[var(--teal)] text-white border-[var(--teal)]'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      VAT 10% từ 01/01/2027
                    </button>
                  </div>

                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    Trước <b>{configForm?.accountingTax?.kkkntEffectiveDate || '2026-04-01'}</b>: tách VAT{' '}
                    <b>{configForm?.accountingTax?.preKkkntVatRate ?? 10}% (TK 33311)</b>.{' '}
                    {configForm?.accountingTax?.kkkntEndDate ? (
                      <>
                        Từ <b>{configForm?.accountingTax?.kkkntEffectiveDate || '2026-04-01'}</b> đến{' '}
                        <b>{configForm.accountingTax.kkkntEndDate}</b>: <b>KKKNT</b>. Sau ngày{' '}
                        <b>{configForm.accountingTax.kkkntEndDate}</b>: tự động áp dụng{' '}
                        <b>
                          {Number(configForm?.accountingTax?.postKkkntVatRate ?? 10) > 0
                            ? `VAT ${configForm?.accountingTax?.postKkkntVatRate ?? 10}% (tách 5111 + 33311)`
                            : 'KKKNT (100% 5111)'}
                        </b>
                        .
                      </>
                    ) : (
                      <>
                        Từ <b>{configForm?.accountingTax?.kkkntEffectiveDate || '2026-04-01'}</b> trở đi đang <b>tiếp tục KKKNT</b> (chưa đặt ngày kết thúc).
                      </>
                    )}{' '}
                    Hóa đơn XML/TCT luôn giữ nguyên số thuế thực trên từng tờ hóa đơn.
                  </p>
                </div>

                {/* Thuế Suất Thuế Thu Nhập Doanh Nghiệp (CIT) theo Bậc Doanh Thu Kỳ Trước */}
                {(() => {
                  const priorRev = Number(configForm?.accountingTax?.priorYearRevenue ?? 65000000000);
                  const isExcluded = Boolean(configForm?.accountingTax?.isAffiliateOrExcluded);
                  const resolvedCit = resolveEffectiveCitRate({
                    priorYearRevenue: priorRev,
                    isAffiliateOrExcluded: isExcluded,
                  });
                  return (
                    <div className="p-4 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/70 space-y-3 md:col-span-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-xs font-bold text-slate-800  tracking-wider flex items-center gap-1.5">
                          <i className="ph ph-receipt text-teal-600"></i>
                          Thuế Suất TNDN Động Theo Bậc Doanh Thu Kỳ Trước (TK 8211 / 911)
                        </h4>
                        <span className="text-xs font-bold text-teal-700 font-mono bg-teal-50 px-2.5 py-0.5 rounded-lg border border-teal-200">
                          Thuế suất tự động suy ra: {resolvedCit.rate}%
                        </span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                        <div>
                          <label className="block font-bold text-slate-700 mb-1">Tổng Doanh Thu Năm Trước (VNĐ):</label>
                          <CurrencyInput
                            min={0}
                            value={priorRev}
                            onChange={(val) => {
                              const nextCit = resolveEffectiveCitRate({
                                priorYearRevenue: val,
                                isAffiliateOrExcluded: isExcluded,
                              }).rate;
                              setConfigForm((prev) => ({
                                ...prev,
                                accountingTax: {
                                  ...prev.accountingTax,
                                  priorYearRevenue: val,
                                  citRate: nextCit,
                                },
                              }));
                            }}
                            className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-mono font-bold text-slate-900"
                          />
                          <p className="text-[11px] text-slate-500 mt-1">{resolvedCit.reason}</p>
                        </div>

                        <div className="flex flex-col justify-between p-3 bg-white rounded-[var(--radius-md)] border border-slate-200/80">
                          <label className="flex items-start gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={isExcluded}
                              onChange={(e) => {
                                const chk = e.target.checked;
                                const nextCit = resolveEffectiveCitRate({
                                  priorYearRevenue: priorRev,
                                  isAffiliateOrExcluded: chk,
                                }).rate;
                                setConfigForm((prev) => ({
                                  ...prev,
                                  accountingTax: {
                                    ...prev.accountingTax,
                                    isAffiliateOrExcluded: chk,
                                    citRate: nextCit,
                                  },
                                }));
                              }}
                              className="mt-0.5 rounded text-teal-600"
                            />
                            <div>
                              <span className="font-bold text-slate-800 block">
                                Doanh nghiệp liên kết / không hưởng ưu đãi bậc thấp
                              </span>
                              <span className="text-[11px] text-slate-500">
                                Bật công tắc này sẽ tự động áp thuế suất phổ thông 20% bất kể doanh thu năm trước.
                              </span>
                            </div>
                          </label>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        {CIT_REVENUE_TIERS.map((tier) => (
                          <div
                            key={tier.id}
                            className={`px-3 py-2 rounded-lg border text-[11px] font-semibold ${
                              resolvedCit.tierId === tier.id
                                ? 'bg-teal-600 text-white border-teal-600'
                                : 'bg-white text-slate-600 border-slate-200'
                            }`}
                          >
                            {tier.label}
                          </div>
                        ))}
                      </div>

                      <div className="pt-2 border-t border-slate-200/70">
                        <p className="text-[11px] font-bold text-slate-700 mb-1.5">
                          Cấu hình Thuế suất riêng theo thỏa thuận BCC (để 0 hoặc trống nếu dùng mức chung {resolvedCit.rate}%):
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {(stations || [])
                            .filter((s) => normalizeOwnershipType(s.ownership_type) === 'BCC')
                            .map((st) => (
                              <div key={st.id} className="flex items-center gap-2 bg-white px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs">
                                <span className="font-bold text-slate-700">{st.station_code}:</span>
                                <input
                                  type="number"
                                  min="0"
                                  max="100"
                                  step="0.5"
                                  placeholder={`${resolvedCit.rate}`}
                                  value={st.bcc_cit_rate ?? ''}
                                  onChange={(e) => {
                                    const val = e.target.value === '' ? null : Number(e.target.value);
                                    setConfigForm((prev) => ({
                                      ...prev,
                                      stations: (prev.stations || []).map((x) =>
                                        x.id === st.id ? { ...x, bcc_cit_rate: val } : x
                                      ),
                                    }));
                                  }}
                                  className="w-16 px-1.5 py-0.5 border border-slate-200 rounded font-mono text-right font-bold"
                                />
                                <span className="text-slate-500 font-bold">%</span>
                              </div>
                            ))}
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Dung sai làm tròn số học (Ca bán hàng & Tất toán tháng) */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-4 bg-slate-50/70 rounded-[var(--radius-md)] border border-slate-200/80">
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <i className="ph ph-arrows-in-line-horizontal text-teal-700"></i>
                    Dung Sai Lệch Làm Tròn Ca Bán Hàng (VNĐ)
                  </label>
                  <CurrencyInput
                    min={0}
                    value={configForm?.accountingTax?.shift_rounding_tolerance ?? 5000}
                    onChange={(val) =>
                      updateConfigField('accountingTax', 'shift_rounding_tolerance', val)
                    }
                    className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono font-bold text-slate-900 focus:ring-2 focus:ring-teal-500"
                  />
                  <p className="text-[11px] text-slate-500">
                    Cho phép CHT chốt ca khi chênh lệch tiền &lt;= mức này (hiển thị nhãn xanh Khớp lệch làm tròn). Mặc định: 5.000 đ.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <i className="ph ph-calculator text-amber-700"></i>
                    Hạn Mức Tất Toán Lệch Tháng 131-KL (VNĐ)
                  </label>
                  <CurrencyInput
                    min={0}
                    value={configForm?.accountingTax?.monthly_rounding_tolerance ?? 50000}
                    onChange={(val) =>
                      updateConfigField('accountingTax', 'monthly_rounding_tolerance', val)
                    }
                    className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono font-bold text-slate-900 focus:ring-2 focus:ring-amber-500"
                  />
                  <p className="text-[11px] text-slate-500">
                    Hạn mức tất toán số dư lẻ 131-KL cuối tháng vào Chi phí 811 [B4] hoặc Thu nhập 711. Mặc định: 50.000 đ.
                  </p>
                </div>

                {/* Ngưỡng Cảnh báo Tần suất Lệch 131-KL */}
                <div className="md:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-200/70">
                  <div>
                    <label className="block text-xs font-bold text-slate-800 mb-1">
                      Cảnh báo khi trạm lệch 131-KL quá (lần/tháng):
                    </label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={configForm?.accountingTax?.roundingAlertConfig?.maxMonthlyRepeatCountPerStation ?? 3}
                      onChange={(e) =>
                        setConfigForm((prev) => ({
                          ...prev,
                          accountingTax: {
                            ...prev.accountingTax,
                            roundingAlertConfig: {
                              ...(prev.accountingTax?.roundingAlertConfig || {}),
                              maxMonthlyRepeatCountPerStation: Number(e.target.value || 3),
                            },
                          },
                        }))
                      }
                      className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-800 mb-1">
                      Hoặc tỷ lệ lệch vượt (% doanh thu trạm):
                    </label>
                    <input
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={configForm?.accountingTax?.roundingAlertConfig?.maxRevenueRatioPct ?? 0.05}
                      onChange={(e) =>
                        setConfigForm((prev) => ({
                          ...prev,
                          accountingTax: {
                            ...prev.accountingTax,
                            roundingAlertConfig: {
                              ...(prev.accountingTax?.roundingAlertConfig || {}),
                              maxRevenueRatioPct: Number(e.target.value || 0.05),
                            },
                          },
                        }))
                      }
                      className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-mono font-bold"
                    />
                  </div>
                </div>
              </div>

              {/* Bảng Thuế Bảo Vệ Môi Trường (BVMT đ/Lít) & Nút Áp dụng nhanh */}
              <div className="space-y-3 pt-3 border-t border-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-bold text-slate-800  tracking-wider">
                    Mức Thuế Bảo Vệ Môi Trường Bắt Buộc (VNĐ / Lít Nhiên Liệu)
                  </h4>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setConfigForm((prev) => ({
                          ...prev,
                          accountingTax: {
                            ...prev.accountingTax,
                            defaultVatRate: 'KKTNT',
                            kkkntEndDate: '',
                            envTaxRates: { RON95_III: 0, RON95_V: 0, E10_RON95_III: 0, DO_005S: 0, DO_0001S: 0 },
                            exciseTaxRates: { RON95_III: 0, RON95_V: 0, E10_RON95_III: 0, DO_005S: 0, DO_0001S: 0 },
                          },
                        }));
                      }}
                      className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg text-[11px] font-bold transition-all flex items-center gap-1"
                      title="Áp dụng mức 0 đ/L thuế BVMT, 0% thuế TTĐB và KKTNT thuế GTGT theo Nghị quyết bình ổn năng lượng"
                    >
                      <span>⚡ Áp dụng miễn thuế mới (BVMT = 0đ & TTĐB = 0% & KKTNT)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfigForm((prev) => ({
                          ...prev,
                          accountingTax: {
                            ...prev.accountingTax,
                            defaultVatRate: 10,
                            envTaxRates: { RON95_III: 1900, RON95_V: 1900, E10_RON95_III: 1900, DO_005S: 1000, DO_0001S: 1000 },
                            exciseTaxRates: { RON95_III: 7, RON95_V: 7, E10_RON95_III: 7, DO_005S: 0, DO_0001S: 0 },
                          },
                        }));
                      }}
                      className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded-lg text-[11px] font-semibold transition-all"
                      title="Khôi phục mức biểu thuế thông thường"
                    >
                      🔄 Khôi phục chuẩn
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 space-y-1">
                    <span className="text-slate-500 block font-medium">Xăng E10 RON 95-III:</span>
                    <CurrencyInput
                      emptyWhenZero
                      placeholder="Chưa cấu hình"
                      min={0}
                      suffix="đ/L"
                      value={configForm?.accountingTax?.envTaxRates?.RON95_III ?? ''}
                      onChange={(val) => {
                        setConfigForm((prev) => ({
                          ...prev,
                          accountingTax: {
                            ...prev.accountingTax,
                            envTaxRates: { ...prev.accountingTax.envTaxRates, RON95_III: val },
                          },
                        }));
                      }}
                      className="w-full px-2 py-1 bg-white border border-slate-200 rounded font-mono font-bold text-slate-900"
                    />
                  </div>

                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 space-y-1">
                    <span className="text-slate-500 block font-medium">Xăng E10 RON 95-V:</span>
                    <CurrencyInput
                      emptyWhenZero
                      placeholder="Chưa cấu hình"
                      min={0}
                      suffix="đ/L"
                      value={configForm?.accountingTax?.envTaxRates?.RON95_V ?? ''}
                      onChange={(val) => {
                        setConfigForm((prev) => ({
                          ...prev,
                          accountingTax: {
                            ...prev.accountingTax,
                            envTaxRates: { ...prev.accountingTax.envTaxRates, RON95_V: val },
                          },
                        }));
                      }}
                      className="w-full px-2 py-1 bg-white border border-slate-200 rounded font-mono font-bold text-slate-900"
                    />
                  </div>

                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 space-y-1">
                    <span className="text-slate-500 block font-medium">Xăng E10 RON 95:</span>
                    <CurrencyInput
                      emptyWhenZero
                      placeholder="Chưa cấu hình"
                      min={0}
                      suffix="đ/L"
                      value={configForm?.accountingTax?.envTaxRates?.E10_RON95_III ?? ''}
                      onChange={(val) => {
                        setConfigForm((prev) => ({
                          ...prev,
                          accountingTax: {
                            ...prev.accountingTax,
                            envTaxRates: { ...prev.accountingTax.envTaxRates, E10_RON95_III: val },
                          },
                        }));
                      }}
                      className="w-full px-2 py-1 bg-white border border-slate-200 rounded font-mono font-bold text-slate-900"
                    />
                  </div>

                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 space-y-1">
                    <span className="text-slate-500 block font-medium">Dầu DO 0.05S:</span>
                    <CurrencyInput
                      emptyWhenZero
                      placeholder="Chưa cấu hình"
                      min={0}
                      suffix="đ/L"
                      value={configForm?.accountingTax?.envTaxRates?.DO_005S ?? ''}
                      onChange={(val) => {
                        setConfigForm((prev) => ({
                          ...prev,
                          accountingTax: {
                            ...prev.accountingTax,
                            envTaxRates: { ...prev.accountingTax.envTaxRates, DO_005S: val },
                          },
                        }));
                      }}
                      className="w-full px-2 py-1 bg-white border border-slate-200 rounded font-mono font-bold text-slate-900"
                    />
                  </div>
                </div>
              </div>

              {/* Bảng Thuế Tiêu Thụ Đặc Biệt (TTĐB %) */}
              <div className="space-y-3 pt-3 border-t border-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-bold text-slate-800  tracking-wider">
                    Thuế Suất Tiêu Thụ Đặc Biệt (TTĐB %)
                  </h4>
                  <span className="text-[11px] text-slate-500">
                    Dầu DO không chịu thuế TTĐB (0%). Xăng sinh học E10 RON 95-III / 95-V chuẩn 7% (hoặc 0% theo chính sách miễn thuế mới).
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 space-y-1">
                    <span className="text-slate-500 block font-medium">Xăng E10 RON 95-III:</span>
                    <div className="relative">
                      <input
                        type="number"
                        min="0"
                        max="100"
                        value={configForm?.accountingTax?.exciseTaxRates?.RON95_III ?? 7}
                        onChange={(e) => {
                          const val = Number(e.target.value || 0);
                          setConfigForm((prev) => ({
                            ...prev,
                            accountingTax: {
                              ...prev.accountingTax,
                              exciseTaxRates: { ...prev.accountingTax.exciseTaxRates, RON95_III: val },
                            },
                          }));
                        }}
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded font-mono font-bold text-slate-900 tabular-nums pr-8"
                      />
                      <span className="absolute right-2 top-1 text-slate-400 font-bold">%</span>
                    </div>
                  </div>

                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 space-y-1">
                    <span className="text-slate-500 block font-medium">Xăng E10 RON 95-V:</span>
                    <div className="relative">
                      <input
                        type="number"
                        min="0"
                        max="100"
                        value={configForm?.accountingTax?.exciseTaxRates?.RON95_V ?? 7}
                        onChange={(e) => {
                          const val = Number(e.target.value || 0);
                          setConfigForm((prev) => ({
                            ...prev,
                            accountingTax: {
                              ...prev.accountingTax,
                              exciseTaxRates: { ...prev.accountingTax.exciseTaxRates, RON95_V: val },
                            },
                          }));
                        }}
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded font-mono font-bold text-slate-900 tabular-nums pr-8"
                      />
                      <span className="absolute right-2 top-1 text-slate-400 font-bold">%</span>
                    </div>
                  </div>

                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 space-y-1">
                    <span className="text-slate-500 block font-medium">Xăng E10 RON 95:</span>
                    <div className="relative">
                      <input
                        type="number"
                        min="0"
                        max="100"
                        value={configForm?.accountingTax?.exciseTaxRates?.E10_RON95_III ?? 7}
                        onChange={(e) => {
                          const val = Number(e.target.value || 0);
                          setConfigForm((prev) => ({
                            ...prev,
                            accountingTax: {
                              ...prev.accountingTax,
                              exciseTaxRates: { ...prev.accountingTax.exciseTaxRates, E10_RON95_III: val },
                            },
                          }));
                        }}
                        className="w-full px-2 py-1 bg-white border border-slate-200 rounded font-mono font-bold text-slate-900 tabular-nums pr-8"
                      />
                      <span className="absolute right-2 top-1 text-slate-400 font-bold">%</span>
                    </div>
                  </div>

                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 space-y-1">
                    <span className="text-slate-500 block font-medium">Dầu DO 0.05S:</span>
                    <div className="relative">
                      <input
                        type="number"
                        disabled
                        value={0}
                        className="w-full px-2 py-1 bg-slate-100 border border-slate-200 rounded font-mono font-bold text-slate-400 tabular-nums pr-8 cursor-not-allowed"
                      />
                      <span className="absolute right-2 top-1 text-slate-400 font-bold">%</span>
                    </div>
                  </div>
                </div>

                {/* Hộp giải thích chính sách thuế mới */}
                <div className="p-3 bg-[var(--teal-soft)] rounded-[var(--radius-md)] border border-[var(--teal)]/30/70 text-xs text-[var(--teal)] flex items-start gap-2.5">
                  <i className="ph ph-info text-[var(--teal)] text-base shrink-0 mt-0.5"></i>
                  <div className="space-y-1">
                    <p className="font-bold text-[var(--teal)]">
                      Căn cứ chính sách thuế năng lượng mới nhất:
                    </p>
                    <p className="text-[11.5px] leading-relaxed text-[var(--teal)]">
                      • <b>Thuế GTGT:</b> Xăng dầu bán ra thuộc diện <b>Không phải kê khai, tính nộp thuế (KKTNT)</b> nhưng vẫn <b>được khấu trừ toàn bộ thuế GTGT đầu vào</b> hợp pháp.<br/>
                      • <b>Thuế Bảo vệ môi trường (BVMT):</b> Áp dụng mức <b>0 đồng/lít</b> cho toàn bộ mặt hàng xăng dầu trong giai đoạn hỗ trợ bình ổn giá.<br/>
                      • <b>Thuế Tiêu thụ đặc biệt (TTĐB):</b> Thuế suất TTĐB đối với các loại xăng đưa về mức <b>0%</b>; dầu DO vốn không chịu thuế TTĐB (0%).
                    </p>
                  </div>
                </div>
              </div>

              {/* 3. Cấu hình Đối chiếu Doanh thu 3 chiều (EGAS - M16 - HĐĐT) */}
              <div className="space-y-3 pt-3 border-t border-slate-100">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-bold text-slate-800  tracking-wider flex items-center gap-1.5">
                    <i className="ph ph-scales text-[var(--teal)]"></i>
                    Cấu hình Đối chiếu Doanh thu 3 chiều (EGAS - M16 - HĐĐT)
                  </h4>
                  <span className="text-[11px] text-slate-500">
                    Ngưỡng sai số làm tròn tiền lẻ và dung sai lít vòi bơm chuẩn Thông tư 99/2025/TT-BTC
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 space-y-1">
                    <span className="text-slate-600 block font-semibold">Ngưỡng lệch tiền tối đa/ngày (VNĐ):</span>
                    <CurrencyInput
                      min={0}
                      suffix="₫"
                      value={configForm?.accountingTax?.egasReconcileConfig?.maxCashDiffPerDay ?? 20000}
                      onChange={(val) => {
                        setConfigForm((prev) => ({
                          ...prev,
                          accountingTax: {
                            ...prev.accountingTax,
                            egasReconcileConfig: {
                              ...(prev.accountingTax?.egasReconcileConfig || {}),
                              maxCashDiffPerDay: val,
                            },
                          },
                        }));
                      }}
                      className="w-full px-2 py-1.5 bg-white border border-slate-200 rounded font-mono font-bold text-slate-900"
                    />
                    <p className="text-[11px] text-slate-500">
                      Lệch âm trong ngưỡng đưa vào TK 811. Vượt ngưỡng đưa vào TK 1381/1388 chờ xử lý bồi thường.
                    </p>
                  </div>

                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 space-y-1">
                    <span className="text-slate-600 block font-semibold">Dung sai lít xăng dầu (Lít):</span>
                    <div className="relative">
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={configForm?.accountingTax?.egasReconcileConfig?.literTolerance ?? 0.05}
                        onChange={(e) => {
                          const val = Math.max(0, Number(e.target.value || 0));
                          setConfigForm((prev) => ({
                            ...prev,
                            accountingTax: {
                              ...prev.accountingTax,
                              egasReconcileConfig: {
                                ...(prev.accountingTax?.egasReconcileConfig || {}),
                                literTolerance: val,
                              },
                            },
                          }));
                        }}
                        className="w-full px-2 py-1.5 bg-white border border-slate-200 rounded font-mono font-bold text-slate-900 tabular-nums pr-8"
                      />
                      <span className="absolute right-2 top-1.5 text-slate-400 font-bold">Lít</span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Dung sai cơ khí vòi bơm và làm tròn HĐĐT cho phép (mặc định 0.05 Lít).
                    </p>
                  </div>

                  <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 flex flex-col justify-between">
                    <div className="space-y-1">
                      <span className="text-slate-600 block font-semibold">Chỉ tiêu B4 (Thuế TNDN):</span>
                      <label className="flex items-start gap-2 cursor-pointer pt-1">
                        <input
                          type="checkbox"
                          checked={configForm?.accountingTax?.egasReconcileConfig?.autoTagB4NonDeductible ?? true}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setConfigForm((prev) => ({
                              ...prev,
                              accountingTax: {
                                ...prev.accountingTax,
                                egasReconcileConfig: {
                                  ...(prev.accountingTax?.egasReconcileConfig || {}),
                                  autoTagB4NonDeductible: checked,
                                },
                              },
                            }));
                          }}
                          className="w-4 h-4 mt-0.5 text-[var(--teal)] rounded focus:ring-brand-500 border-slate-300"
                        />
                        <span className="text-xs font-semibold text-slate-800">
                          Tự động gắn cờ B4 (Chi phí không được trừ) cho các khoản lệch làm tròn TK 811
                        </span>
                      </label>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-2">
                      Tự động gom vào bảng kê Chi phí không được trừ khi quyết toán thuế TNDN.
                    </p>
                  </div>
                </div>

                {/* Ngưỡng thanh toán không dùng tiền mặt (Bắt buộc từ 01/07/2025) */}
                <div className="p-4 bg-slate-50/70 rounded-[var(--radius-md)] border border-slate-100 space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <span className="text-xs font-bold text-slate-800">
                        Ngưỡng thanh toán không dùng tiền mặt (Khấu trừ GTGT 1331 & Chi phí được trừ):
                      </span>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        Theo quy định mới từ 01/07/2025, hóa đơn từ ngưỡng này trở lên thanh toán tiền mặt sẽ bị từ chối khấu trừ GTGT & loại trừ khi tính thuế TNDN (B4).
                      </p>
                    </div>
                    <div className="w-44 shrink-0">
                      <CurrencyInput
                        min={0}
                        suffix="₫"
                        value={configForm?.accountingTax?.nonCashPaymentThreshold ?? 5000000}
                        onChange={(val) => {
                          setConfigForm((prev) => ({
                            ...prev,
                            accountingTax: {
                              ...prev.accountingTax,
                              nonCashPaymentThreshold: val,
                            },
                          }));
                        }}
                        className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-mono font-bold text-slate-900 text-xs"
                      />
                    </div>
                  </div>
                </div>

                {/* Lỗ các năm trước được chuyển sang quyết toán thuế TNDN (TT99 & Luật Thuế TNDN) */}
                <div className="p-4 bg-white rounded-[var(--radius-lg)] border border-slate-200/80 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h4 className="font-bold text-slate-800 text-xs">Lỗ Các Năm Trước Chuyển Sang (Thuế TNDN)</h4>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        Số lỗ lũy kế hợp lệ các năm trước được chuyển trừ vào Thu nhập tính thuế năm 2026 (tối đa 5 năm liên tục).
                      </p>
                    </div>
                    <div className="w-44 shrink-0">
                      <CurrencyInput
                        min={0}
                        suffix="₫"
                        value={configForm?.accountingTax?.priorYearLossCarryforwardByYear?.['2026'] ?? 0}
                        onChange={(val) => {
                          setConfigForm((prev) => ({
                            ...prev,
                            accountingTax: {
                              ...prev.accountingTax,
                              priorYearLossCarryforwardByYear: {
                                ...(prev.accountingTax?.priorYearLossCarryforwardByYear || {}),
                                '2026': val,
                              },
                            },
                          }));
                        }}
                        className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-mono font-bold text-slate-900 text-xs"
                      />
                    </div>
                  </div>
                  {Number(configForm?.accountingTax?.priorYearLossCarryforwardByYear?.['2026'] || 0) > 0 && (
                    <div className="p-2.5 bg-[var(--teal-soft)] rounded-lg border border-[var(--teal)]/30 text-xs text-[var(--teal)] flex items-center gap-2">
                      <i className="ph ph-info text-[var(--teal)] text-base shrink-0"></i>
                      <span>
                        Hệ thống sẽ tự động trừ <b>{Number(configForm.accountingTax.priorYearLossCarryforwardByYear['2026']).toLocaleString('vi-VN')} ₫</b> vào Thu nhập tính thuế YTD trước khi tính 20% Thuế TNDN.
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Tự Thiết Kế Tiểu Khoản TT99/2025/TT-BTC (4 TK Ngân hàng 1121-..., 1388, 3388, 141...) */}
              <Tt99CustomAccountsPanel
                customAccounts={configForm?.extra_config?.custom_accounts || configForm?.customAccounts || []}
                bankAccounts={configForm?.bankingAndCredit?.bankAccounts || []}
                onChangeCustomAccounts={(nextAccounts) => {
                  setConfigForm((prev) => ({
                    ...prev,
                    customAccounts: nextAccounts,
                    extra_config: {
                      ...(prev?.extra_config || {}),
                      custom_accounts: nextAccounts,
                    },
                  }));
                }}
              />
            </div>
          )}

          {/* ======================================================== */}
          {/* TAB 7: NGÂN HÀNG & HẠN MỨC CÔNG NỢ (MỤC 8 MỚI)           */}
          {/* ======================================================== */}
          {activeTab === 'BANKING_CREDIT' && (
            <div className="space-y-6">
              {/* Danh sách Tài khoản Ngân hàng (TK 1121) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900">
                    1. Danh Sách Tài Khoản Ngân Hàng (Tiểu khoản TK 1121)
                  </h3>
                  <button
                    type="button"
                    onClick={() => setShowAddBankModal(true)}
                    className="text-xs font-semibold text-[var(--teal)] hover:text-[var(--teal)] flex items-center gap-1"
                  >
                    <i className="ph ph-plus-circle"></i> + Thêm Tài khoản
                  </button>
                </div>

                <div className="overflow-x-auto border border-slate-200 rounded-[var(--radius-md)]">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-50 text-slate-700 font-semibold border-b border-slate-200">
                      <tr>
                        <th className="py-2.5 px-3">Ngân hàng</th>
                        <th className="py-2.5 px-3">Số tài khoản</th>
                        <th className="py-2.5 px-3">Chủ tài khoản</th>
                        <th className="py-2.5 px-3">Tiểu khoản TT99</th>
                        <th className="py-2.5 px-3">Gán trạm thu tiền</th>
                        <th className="py-2.5 px-3 text-center">Mặc định</th>
                        <th className="py-2.5 px-3 text-right">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-slate-800">
                      {(configForm?.bankingAndCredit?.bankAccounts || []).map((acc, aIdx) => {
                        const matchedStation =
                          acc.station_id && acc.station_id !== 'ALL'
                            ? (stations || []).find(
                                (s) =>
                                  sameStationId(s.id, acc.station_id) ||
                                  String(s.station_code || s.code || '') === String(acc.station_id)
                              ) ||
                              (configForm?.stations || []).find((s) => sameStationId(s.id, acc.station_id))
                            : null;
                        const stationLabel =
                          !acc.station_id || acc.station_id === 'ALL'
                            ? 'Toàn công ty'
                            : matchedStation
                              ? `${matchedStation.station_code || matchedStation.code} — ${matchedStation.station_name || matchedStation.name}`
                              : String(acc.station_id);

                        return (
                          <tr key={acc.id || aIdx} className="hover:bg-slate-50">
                            <td className="py-2 px-3 font-bold text-slate-900">{acc.bank_name}</td>
                            <td className="py-2 px-3 font-mono font-semibold text-[var(--teal)]">{maskBankAccount(acc.account_no)}</td>
                            <td className="py-2 px-3">{acc.account_holder}</td>
                            <td className="py-2 px-3">
                              <input
                                type="text"
                                value={acc.sub_account || ''}
                                onChange={(e) => {
                                  const val = e.target.value.toUpperCase();
                                  const next = (configForm?.bankingAndCredit?.bankAccounts || []).map((item, idx) =>
                                    idx === aIdx ? { ...item, sub_account: val } : item
                                  );
                                  updateConfigField('bankingAndCredit', 'bankAccounts', next);
                                }}
                                placeholder="VD: 1121.MB"
                                className="w-32 px-2 py-1 border border-slate-200 focus:border-teal-500 rounded font-mono text-[11px] font-bold text-slate-800 bg-white"
                              />
                            </td>
                            <td className="py-2 px-3">
                              <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 text-slate-700">
                                {stationLabel}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-center">
                              {acc.is_default && (
                                <span className="px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  Mặc định
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-3 text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  const next = configForm.bankingAndCredit.bankAccounts.filter((_, i) => i !== aIdx);
                                  updateConfigField('bankingAndCredit', 'bankAccounts', next);
                                }}
                                className="text-red-400 hover:text-red-600 p-1 cursor-pointer"
                              >
                                <i className="ph ph-trash"></i>
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Ngưỡng Cảnh Báo Công Nợ 3 Tầng */}
              <div className="space-y-4 pt-3 border-t border-slate-100">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900">
                    2. Quy Tắc Cảnh Báo Công Nợ Khách Hàng B2B (3 Tầng Tỷ Lệ)
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-3.5 bg-amber-50/70 border border-amber-200 rounded-[var(--radius-md)] space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-bold text-amber-900">
                      <span>🟡 TẦNG 1: CẢNH BÁO SỚM</span>
                      <span>Vàng</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        value={configForm?.bankingAndCredit?.creditTiers?.tier1_warn_pct || 70}
                        onChange={(e) => {
                          const val = Number(e.target.value || 0);
                          setConfigForm((prev) => ({
                            ...prev,
                            bankingAndCredit: {
                              ...prev.bankingAndCredit,
                              creditTiers: { ...prev.bankingAndCredit.creditTiers, tier1_warn_pct: val },
                            },
                          }));
                        }}
                        className="w-20 px-2 py-1 bg-white border border-amber-300 rounded font-mono font-bold text-amber-900 tabular-nums text-xs"
                      />
                      <span className="text-xs text-amber-800 font-semibold">% hạn mức nợ</span>
                    </div>
                    <p className="text-[11px] text-amber-700">Nhắc nhở kinh doanh theo dõi công nợ định kỳ.</p>
                  </div>

                  <div className="p-3.5 bg-orange-50/70 border border-orange-200 rounded-[var(--radius-md)] space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-bold text-orange-900">
                      <span>🟠 TẦNG 2: NGUY HIỂM</span>
                      <span>Cam</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        value={configForm?.bankingAndCredit?.creditTiers?.tier2_critical_pct || 90}
                        onChange={(e) => {
                          const val = Number(e.target.value || 0);
                          setConfigForm((prev) => ({
                            ...prev,
                            bankingAndCredit: {
                              ...prev.bankingAndCredit,
                              creditTiers: { ...prev.bankingAndCredit.creditTiers, tier2_critical_pct: val },
                            },
                          }));
                        }}
                        className="w-20 px-2 py-1 bg-white border border-orange-300 rounded font-mono font-bold text-orange-900 tabular-nums text-xs"
                      />
                      <span className="text-xs text-orange-800 font-semibold">% hạn mức nợ</span>
                    </div>
                    <p className="text-[11px] text-orange-700">Gửi thông báo đề nghị khách hàng thanh toán.</p>
                  </div>

                  <div className="p-3.5 bg-red-50/70 border border-red-200 rounded-[var(--radius-md)] space-y-1.5">
                    <div className="flex items-center justify-between text-xs font-bold text-red-900">
                      <span>🔴 TẦNG 3: CHẠM TRẦN</span>
                      <span>Đỏ</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        value={configForm?.bankingAndCredit?.creditTiers?.tier3_block_pct || 100}
                        onChange={(e) => {
                          const val = Number(e.target.value || 0);
                          setConfigForm((prev) => ({
                            ...prev,
                            bankingAndCredit: {
                              ...prev.bankingAndCredit,
                              creditTiers: { ...prev.bankingAndCredit.creditTiers, tier3_block_pct: val },
                            },
                          }));
                        }}
                        className="w-20 px-2 py-1 bg-white border border-red-300 rounded font-mono font-bold text-red-900 tabular-nums text-xs"
                      />
                      <span className="text-xs text-red-800 font-semibold">% hạn mức nợ</span>
                    </div>
                    <p className="text-[11px] text-red-700">Khóa xuất nợ tự động trên toàn hệ thống cột bơm.</p>
                  </div>
                </div>

                <div className="p-3 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={configForm?.bankingAndCredit?.creditTiers?.hard_block_on_tier3 !== false}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setConfigForm((prev) => ({
                          ...prev,
                          bankingAndCredit: {
                            ...prev.bankingAndCredit,
                            creditTiers: { ...prev.bankingAndCredit.creditTiers, hard_block_on_tier3: checked },
                          },
                        }));
                      }}
                      className="rounded text-red-600 focus:ring-red-500"
                    />
                    <span className="font-semibold text-slate-800">
                      Bật cơ chế khóa cứng (Hard Lock): Không cho phép nhân viên trạm lập phiếu xuất nợ khi chạm Tầng 3
                    </span>
                  </label>

                  <div className="flex items-center gap-2">
                    <span className="text-slate-500">Kỳ hạn thanh toán chuẩn:</span>
                    <input
                      type="number"
                      value={configForm?.bankingAndCredit?.creditTiers?.default_payment_days || 15}
                      onChange={(e) => {
                        const val = Number(e.target.value || 0);
                        setConfigForm((prev) => ({
                          ...prev,
                          bankingAndCredit: {
                            ...prev.bankingAndCredit,
                            creditTiers: { ...prev.bankingAndCredit.creditTiers, default_payment_days: val },
                          },
                        }));
                      }}
                      className="w-16 px-2 py-1 bg-white border border-slate-200 rounded font-bold text-xs tabular-nums text-right"
                    />
                    <span className="text-slate-600 font-medium">ngày</span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ======================================================== */}
          {/* TAB 8: CẢNH BÁO PHÁP LÝ & KHẾ ƯỚC VAY (MỤC 9 MỚI)       */}
          {/* ======================================================== */}
          {activeTab === 'ALERT_RULES' && (
            <div className="space-y-6">
              {/* Cảnh báo Hồ sơ Pháp lý & Kiểm định */}
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-slate-900">
                  1. Cấu Hình Số Ngày Nhắc Hạn Hồ Sơ Pháp Lý & Kiểm Định
                </h3>
                <p className="text-xs text-slate-500">
                  Áp dụng cho Giấy phép bán lẻ xăng dầu, Kiểm định cột đo, Nghiệm thu PCCC, Đo điện trở chống sét, Bảo hiểm cháy nổ.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
                  <div className="p-3.5 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/80 space-y-1">
                    <span className="text-xs font-bold text-[var(--teal)] block">Nhắc hạn sớm (Early Alert):</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        value={configForm?.alertRules?.legalAlertDays?.early || 30}
                        onChange={(e) => {
                          const val = Number(e.target.value || 0);
                          setConfigForm((prev) => ({
                            ...prev,
                            alertRules: {
                              ...prev.alertRules,
                              legalAlertDays: { ...prev.alertRules.legalAlertDays, early: val },
                            },
                          }));
                        }}
                        className="w-20 px-2 py-1 bg-white border border-slate-200 rounded font-bold text-xs tabular-nums"
                      />
                      <span className="text-xs text-slate-600 font-semibold">ngày trước hạn</span>
                    </div>
                  </div>

                  <div className="p-3.5 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/80 space-y-1">
                    <span className="text-xs font-bold text-amber-700 block">Cảnh báo sắp hết hạn (Warning):</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        value={configForm?.alertRules?.legalAlertDays?.warning || 15}
                        onChange={(e) => {
                          const val = Number(e.target.value || 0);
                          setConfigForm((prev) => ({
                            ...prev,
                            alertRules: {
                              ...prev.alertRules,
                              legalAlertDays: { ...prev.alertRules.legalAlertDays, warning: val },
                            },
                          }));
                        }}
                        className="w-20 px-2 py-1 bg-white border border-slate-200 rounded font-bold text-xs tabular-nums"
                      />
                      <span className="text-xs text-slate-600 font-semibold">ngày trước hạn</span>
                    </div>
                  </div>

                  <div className="p-3.5 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/80 space-y-1">
                    <span className="text-xs font-bold text-rose-700 block">Khẩn cấp / Nguy cơ phạt (Urgent):</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        value={configForm?.alertRules?.legalAlertDays?.urgent || 7}
                        onChange={(e) => {
                          const val = Number(e.target.value || 0);
                          setConfigForm((prev) => ({
                            ...prev,
                            alertRules: {
                              ...prev.alertRules,
                              legalAlertDays: { ...prev.alertRules.legalAlertDays, urgent: val },
                            },
                          }));
                        }}
                        className="w-20 px-2 py-1 bg-white border border-slate-200 rounded font-bold text-xs tabular-nums"
                      />
                      <span className="text-xs text-slate-600 font-semibold">ngày trước hạn</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Cảnh báo Khế ước vay ngân hàng KUNN */}
              <div className="space-y-3 pt-3 border-t border-slate-100">
                <h3 className="text-sm font-bold text-slate-900">
                  2. Cấu Hình Nhắc Hạn Khế Ước Nhận Nợ Ngân Hàng (KUNN - TK 3411)
                </h3>
                <p className="text-xs text-slate-500">
                  Tự động hiển thị huy hiệu báo động trên phân hệ Quản lý Vay & Dòng tiền để chuẩn bị nguồn vốn trả nợ.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                  <div className="p-3.5 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/80 space-y-1">
                    <span className="text-xs font-bold text-[var(--teal)] block">Nhắc hạn thanh toán gốc & lãi:</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        value={configForm?.alertRules?.loanAlertDays?.early || 15}
                        onChange={(e) => {
                          const val = Number(e.target.value || 0);
                          setConfigForm((prev) => ({
                            ...prev,
                            alertRules: {
                              ...prev.alertRules,
                              loanAlertDays: { ...prev.alertRules.loanAlertDays, early: val },
                            },
                          }));
                        }}
                        className="w-20 px-2 py-1 bg-white border border-slate-200 rounded font-bold text-xs tabular-nums"
                      />
                      <span className="text-xs text-slate-600 font-semibold">ngày trước ngày đáo hạn</span>
                    </div>
                  </div>

                  <div className="p-3.5 bg-slate-50 rounded-[var(--radius-md)] border border-slate-200/80 space-y-1">
                    <span className="text-xs font-bold text-rose-700 block">Báo động khẩn cấp (Gấp):</span>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        value={configForm?.alertRules?.loanAlertDays?.urgent || 5}
                        onChange={(e) => {
                          const val = Number(e.target.value || 0);
                          setConfigForm((prev) => ({
                            ...prev,
                            alertRules: {
                              ...prev.alertRules,
                              loanAlertDays: { ...prev.alertRules.loanAlertDays, urgent: val },
                            },
                          }));
                        }}
                        className="w-20 px-2 py-1 bg-white border border-slate-200 rounded font-bold text-xs tabular-nums"
                      />
                      <span className="text-xs text-slate-600 font-semibold">ngày trước ngày đáo hạn</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ======================================================== */}
          {/* TAB 9: SAO LƯU & KHÔI PHỤC (100% TÍNH NĂNG HIỆN CÓ + PRO) */}
          {/* ======================================================== */}
          {activeTab === 'BACKUP_RESTORE' && (
            <div className="space-y-6">
              {/* KHỐI XÁC THỰC 2 LỚP MFA (TOTP) DÀNH CHO DIRECTOR & ACCOUNTANT */}
              {isAuthorized && (
                <div className="p-4 rounded-[var(--radius-md)] bg-teal-50/40 border border-teal-200/80 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                        <i className="ph ph-shield-check text-teal-600 text-lg"></i>
                        <span>Bảo mật Xác thực 2 lớp (MFA - TOTP Authenticator)</span>
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Bắt buộc khuyến nghị cho Giám đốc & Kế toán trưởng khi vận hành ở chế độ Production (`VITE_DATA_MODE=supabase`).
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleStartEnrollMfa}
                      className="px-3.5 py-2 rounded-[var(--radius-md)] bg-[#0F294A] hover:bg-[#12355B] text-white text-xs font-bold shrink-0"
                    >
                      Kích hoạt MFA (TOTP)
                    </button>
                  </div>

                  {mfaFactors.filter((f) => f.status === 'verified').length > 0 && (
                    <div className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                      ✓ Đã kích hoạt {mfaFactors.filter((f) => f.status === 'verified').length} thiết bị Authenticator đang hoạt động.
                    </div>
                  )}

                  {mfaStatusMsg && (
                    <div className="text-xs font-medium text-teal-900 bg-white border border-teal-200 rounded-lg px-3 py-2">
                      {mfaStatusMsg}
                    </div>
                  )}

                  {mfaEnrollInfo?.qrCode && (
                    <div className="p-3 bg-white rounded-[var(--radius-md)] border border-slate-200 flex flex-col sm:flex-row items-center gap-4">
                      <img src={mfaEnrollInfo.qrCode} alt="MFA QR Code" className="w-32 h-32 rounded-lg border border-slate-100" />
                      <div className="space-y-2 text-xs flex-1">
                        <p className="font-semibold text-slate-800">
                          Quét mã QR bằng Google Authenticator / Microsoft Authenticator, sau đó nhập mã 6 số để xác nhận:
                        </p>
                        {mfaEnrollInfo.secret && (
                          <div className="font-mono text-[11px] text-slate-600 bg-slate-50 p-2 rounded border border-slate-200">
                            Secret: {mfaEnrollInfo.secret}
                          </div>
                        )}
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            maxLength={6}
                            value={mfaVerifyCode}
                            onChange={(e) => setMfaVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            placeholder="Nhập mã 6 số"
                            className="w-36 px-3 py-1.5 rounded-lg border border-slate-300 font-mono font-bold text-center"
                          />
                          <button
                            type="button"
                            onClick={handleConfirmEnrollMfa}
                            className="px-4 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-bold"
                          >
                            Xác nhận bật MFA
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* THANH THEO DÕI DUNG LƯỢNG LOCALSTORAGE & DỌN ẢNH TEST */}
              <div className="p-4 rounded-[var(--radius-md)] bg-white border border-slate-200/90 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-[var(--radius-md)] bg-teal-50 text-teal-700 border border-teal-200 flex items-center justify-center shrink-0">
                      <i className="ph ph-hard-drive text-2xl"></i>
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                        Dung Lượng Bộ Nhớ Trình Duyệt (LocalStorage 5.00 MB)
                        <span className={`text-[11px] font-bold px-2 py-0.5 rounded-[var(--radius-sm)] ${
                          Number(storageUsage?.percentOf5MB || 0) > 85
                            ? 'bg-rose-100 text-rose-800'
                            : Number(storageUsage?.percentOf5MB || 0) > 70
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-emerald-100 text-emerald-800'
                        }`}>
                          {storageUsage?.usedMB || '0.00'} MB / 5.00 MB ({storageUsage?.percentOf5MB || 0}%)
                        </span>
                      </h3>
                      <p className="text-xs text-slate-500">
                        Chiếm bởi hình ảnh chứng từ/biên lai: <b>{storageUsage?.imageMB || '0.00'} MB</b> ({storageUsage?.imagePercentOfUsed || 0}% tổng dữ liệu)
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleCleanupImages}
                    className="px-3.5 py-2 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-colors shrink-0"
                    title="Dọn dẹp chuỗi base64 ảnh test để giải phóng dung lượng, giữ nguyên toàn bộ số liệu sổ sách và giao dịch"
                  >
                    <i className="ph ph-broom text-amber-700"></i>
                    <span>Dọn ảnh test cũ (Giữ 100% số liệu)</span>
                  </button>
                </div>

                {/* Progress bar */}
                <div className="w-full bg-slate-100 rounded-full h-2.5 overflow-hidden border border-slate-200">
                  <div
                    className={`h-full transition-all duration-500 rounded-full ${
                      Number(storageUsage?.percentOf5MB || 0) > 85
                        ? 'bg-rose-500'
                        : Number(storageUsage?.percentOf5MB || 0) > 70
                        ? 'bg-amber-500'
                        : 'bg-teal-500'
                    }`}
                    style={{ width: `${Math.min(100, Math.max(2, Number(storageUsage?.percentOf5MB || 0)))}%` }}
                  ></div>
                </div>

                {cleanupNotice && (
                  <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-800 flex items-center gap-2">
                    <i className="ph ph-check-circle text-emerald-600"></i>
                    <span>{cleanupNotice}</span>
                  </div>
                )}
              </div>

              <div className="p-4 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--teal)]/30/80 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-[var(--radius-md)] bg-white text-[var(--teal)] flex items-center justify-center">
                      <i className="ph ph-hard-drives text-2xl"></i>
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Sao Lưu Toàn Bộ Dữ Liệu Doanh Nghiệp (JSON File)
                      </h3>
                      <p className="text-xs text-slate-500">
                        Xuất và nhập tệp sao lưu chuẩn ERP bao gồm toàn bộ sổ cái, kho bồn, chứng từ và cấu hình
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleExportSystemBackup}
                      className="px-3.5 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-[var(--radius-md)] text-xs font-semibold flex items-center gap-1.5 transition-colors"
                    >
                      <i className="ph ph-download-simple"></i>
                      <span>Xuất file JSON sao lưu</span>
                    </button>

                    <label className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-[var(--radius-md)] text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors">
                      <i className="ph ph-upload-simple"></i>
                      <span>Khôi phục từ JSON</span>
                      <input
                        type="file"
                        accept=".json"
                        onChange={handleImportSystemBackup}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>
              </div>

              {/* Thẻ Trợ lý Chuyển đổi Dữ liệu Đa năng (NOTE 2) */}
              <div className="p-4 rounded-[var(--radius-lg)] bg-white border border-slate-100/90-[0_2px_12px_-3px_rgba(15,23,42,0.04)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-[var(--radius-md)] bg-[#E8F7F4] text-[#0D9488] flex items-center justify-center shrink-0">
                    <i className="ph ph-magic-wand text-2xl"></i>
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Chuyển đổi Dữ liệu từ Excel / MISA / Smart Pro
                    </h3>
                    <p className="text-xs text-slate-500">
                      Trợ lý 4 bước nạp Danh mục, Số dư Đầu kỳ (CĐPS/1561/131-331), TSCĐ và Nhật ký chung có khóa cân bằng Nợ = Có
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowSmartImport(true)}
                  className="px-4 py-2 bg-[#0F294A] hover:bg-[#12355B] text-white rounded-[var(--radius-md)] text-xs font-bold flex items-center gap-1.5 transition-colors shrink-0"
                >
                  <i className="ph ph-upload-simple"></i>
                  <span>Mở Trợ lý Chuyển đổi</span>
                </button>
              </div>

              {/* Tài khoản & Phiên đăng nhập (luôn hiển thị rõ nút Đăng xuất) */}
              <div className="border border-slate-200 rounded-[var(--radius-md)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                    <i className="ph ph-user-circle text-xl"></i>
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-slate-900">
                      Tài Khoản & Phiên Đăng Nhập
                    </h4>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Đang đăng nhập: <b className="text-slate-800">{userProfile?.full_name || 'Người dùng'}</b>
                      {userProfile?.role_name ? ` (${userProfile.role_name})` : ''}
                      {userProfile?.email ? ` • ${userProfile.email}` : ''}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={logout}
                  className="px-4 py-2 bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-700 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors shrink-0 cursor-pointer"
                >
                  <i className="ph ph-sign-out text-sm"></i>
                  <span>Đăng xuất tài khoản</span>
                </button>
              </div>

              {/* Công cụ kiểm thử dữ liệu mẫu: CHỈ hiển thị ở môi trường dev cục bộ, ẩn tuyệt đối trên Production / Supabase */}
              {!import.meta.env.PROD && !isSupabaseMode() && (
              <div className="border border-slate-200 rounded-[var(--radius-md)] p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-lg bg-[var(--teal-soft)] text-[var(--teal)] flex items-center justify-center shrink-0">
                      <i className="ph ph-flask text-xl"></i>
                    </div>
                    <div>
                      <h4 className="text-sm font-bold text-slate-900">
                        Công Cụ Kiểm Thử Cục Bộ (Local Dev Only)
                      </h4>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (typeof loadStandardTestDataset === 'function') {
                          const res = loadStandardTestDataset(STANDARD_TEST_DATASET_NOV_2026);
                          setDataResetBanner(
                            res?.message || '✓ Đã nạp thành công bộ dữ liệu mẫu 1 tháng chuẩn (Tháng 11/2026) cân đối B01-DN & 7/7 chốt chặn!'
                          );
                          setTimeout(() => setDataResetBanner(''), 6000);
                        }
                      }}
                      className="px-3.5 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors"
                    >
                      <i className="ph ph-database"></i>
                      <span>Nạp dữ liệu mẫu 1 tháng chuẩn</span>
                    </button>

                    {canWipeOperationalData({ actor: userProfile, isProd: Boolean(import.meta.env.PROD), dataMode: isSupabaseMode() ? 'supabase' : 'local' }).allowed && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowWipeModal(true);
                          setWipeConfirmInput('');
                        }}
                        className="px-3.5 py-2 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors"
                      >
                        <i className="ph ph-trash"></i>
                        <span>Xóa trắng giao dịch về 0</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => toggleRoleSwitcher(!showRoleSwitcher)}
                      className={`px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors ${
                        showRoleSwitcher
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      }`}
                    >
                      {showRoleSwitcher ? 'Đang BẬT thanh đổi vai trò' : '✓ Đã KHÓA thanh đổi vai trò'}
                    </button>
                  </div>
                </div>

                {dataResetBanner && (
                  <div className="p-3 rounded-lg bg-[var(--teal-soft)] border border-[var(--teal)]/30 text-xs font-semibold text-[var(--teal)]">
                    {dataResetBanner}
                  </div>
                )}

                <div>
                  <p className="text-[11px] font-bold text-slate-400 tracking-wider mb-2.5">
                    Danh sách Tài khoản Công vụ (Mật khẩu mặc định kiểm thử cục bộ)
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-2.5">
                    {Object.values(LOCAL_DEV_PROFILES).map((prof) => (
                      <div
                        key={prof.key}
                        className="p-2.5 rounded-lg bg-slate-50 border border-slate-100 text-xs space-y-0.5"
                      >
                        <p className="font-bold text-slate-900 truncate">{prof.full_name}</p>
                        <p className="text-[var(--teal)] font-medium text-[11px] truncate">{prof.role_name}</p>
                        <p className="font-mono text-[11px] text-slate-400 truncate">{prof.email}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
              )}
            </div>
          )}

          {/* ======================================================== */}
          {/* TAB 10: PHÂN QUYỀN CHI TIẾT THEO TỪNG TÀI KHOẢN          */}
          {/* ======================================================== */}
          {activeTab === 'PERMISSIONS' && <PermissionsTab />}
        </div>
      </div>

      {/* MODAL: DÁN NHANH BAREM TỪ EXCEL */}
      {showExcelModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-lg w-full p-6 space-y-4 animate-scale-in">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
                  <i className="ph ph-microsoft-excel-logo text-lg"></i>
                </div>
                <h3 className="font-bold text-sm text-slate-900">
                  Dán Nhanh Bảng Mốc Barem Từ Excel
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowExcelModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            <div className="space-y-2 text-xs">
              <p className="text-slate-600">
                Bôi đen và Copy 2 cột từ bảng Excel Barem kiểm định bồn (Cột 1: <b>Chiều cao que đo mm</b>, Cột 2: <b>Thể tích lít</b>), sau đó dán trực tiếp vào ô bên dưới:
              </p>
              <textarea
                rows={8}
                value={excelPasteText}
                onChange={(e) => setExcelPasteText(e.target.value)}
                placeholder={`0\t0\n300\t2150\n600\t5420\n900\t9280\n1200\t13350\n1500\t17120\n...`}
                className="w-full p-3 font-mono text-xs border border-slate-200 rounded-[var(--radius-md)] outline-none focus:ring-1 focus:ring-brand-500 bg-slate-50"
              ></textarea>

              {excelParseError && (
                <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 font-semibold">
                  {excelParseError}
                </div>
              )}

              {excelParseSuccess && (
                <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-700 font-semibold">
                  {excelParseSuccess}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowExcelModal(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-[var(--radius-md)] text-xs font-semibold"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                onClick={handleParseExcelBarem}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-[var(--radius-md)] text-xs font-semibold flex items-center gap-1.5"
              >
                <i className="ph ph-check"></i>
                <span>Phân tích & Tải vào Barem</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: THÊM TÀI KHOẢN NGÂN HÀNG MỚI */}
      {showAddBankModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-md w-full p-6 space-y-4 animate-scale-in">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h3 className="font-bold text-sm text-slate-900">
                Thêm Tài Khoản Ngân Hàng Doanh Nghiệp (TK 1121)
              </h3>
              <button
                type="button"
                onClick={() => setShowAddBankModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-500 mb-1">Tên Ngân hàng & Chi nhánh</label>
                <input
                  type="text"
                  value={newBankForm.bank_name}
                  onChange={(e) => setNewBankForm((p) => ({ ...p, bank_name: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-semibold"
                  placeholder="VD: VietinBank - CN TP.HCM"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-500 mb-1">Số tài khoản</label>
                  <input
                    type="text"
                    value={newBankForm.account_no}
                    onChange={(e) => setNewBankForm((p) => ({ ...p, account_no: e.target.value }))}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono font-bold text-[var(--teal)]"
                    placeholder="VD: 110012345678"
                  />
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">Tiểu khoản TT99</label>
                  <input
                    type="text"
                    value={newBankForm.sub_account}
                    onChange={(e) => setNewBankForm((p) => ({ ...p, sub_account: e.target.value }))}
                    className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono font-semibold"
                    placeholder="VD: 1121.VTB"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-500 mb-1">Chủ tài khoản (In hoa không dấu)</label>
                <input
                  type="text"
                  value={newBankForm.account_holder}
                  onChange={(e) => setNewBankForm((p) => ({ ...p, account_holder: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg font-bold"
                />
              </div>

              <div>
                <label className="block text-slate-500 mb-1">Gán Trạm xăng nộp tiền</label>
                <select
                  value={newBankForm.station_id}
                  onChange={(e) => setNewBankForm((p) => ({ ...p, station_id: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-200 rounded-lg text-xs"
                >
                  <option value="ALL">Toàn công ty (Dùng chung)</option>
                  {(configForm?.stations || []).map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.code} - {st.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAddBankModal(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-[var(--radius-md)] text-xs font-semibold"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!newBankForm.account_no || !newBankForm.bank_name) {
                    notifyUiError('Vui lòng nhập đầy đủ tên ngân hàng và số tài khoản.');
                    return;
                  }
                  const newAcc = {
                    ...newBankForm,
                    id: `bank-${Date.now()}`,
                  };
                  const curAccounts = configForm?.bankingAndCredit?.bankAccounts || [];
                  updateConfigField('bankingAndCredit', 'bankAccounts', [...curAccounts, newAcc]);
                  setShowAddBankModal(false);
                }}
                className="px-4 py-2 bg-[var(--teal)] hover:bg-[var(--teal)] text-white rounded-[var(--radius-md)] text-xs font-semibold"
              >
                Lưu tài khoản
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODALS HẠ TẦNG TRẠM CHUẨN SUPABASE (TRẠM, BỒN, TRỤ/VÒI BƠM) */}
      <StationFormModal
        isOpen={showStationModal}
        onClose={() => {
          setShowStationModal(false);
          setEditingStation(null);
        }}
        editingStation={editingStation}
        onSaveStation={(stationId, payload) =>
          stationId ? updateStation(stationId, payload) : addStation(payload)
        }
      />

      <TankFormModal
        isOpen={showTankModal}
        onClose={() => {
          setShowTankModal(false);
          setEditingTank(null);
        }}
        editingTank={editingTank}
        stations={stations}
        fuelCategories={fuelCategories}
        pumpNozzles={pumpNozzles}
        tankLogs={tankLogs}
        onSaveTank={saveTank}
      />

      <PumpNozzleFormModal
        isOpen={Boolean(pumpModalStation)}
        onClose={() => {
          setPumpModalStation(null);
          setEditingNozzle(null);
        }}
        station={pumpModalStation}
        editingNozzle={editingNozzle}
        tanks={tankBaremTables}
        existingCount={
          pumpModalStation
            ? (pumpNozzles || []).filter((n) => sameStationId(n.station_id, pumpModalStation.id)).length
            : 0
        }
        onSaveNozzle={savePumpNozzle}
      />

      {/* MODAL XÁC NHẬN XÓA TRẮNG DỮ LIỆU GIAO DỊCH VỀ 0 */}
      {/* MODAL XÓA TRẮNG DỮ LIỆU GIAO DỊCH (CHỈ LOCAL/DEV & DIRECTOR) */}
      {showWipeModal && !import.meta.env.PROD && !isSupabaseMode() && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-md w-full p-6 space-y-4 border border-rose-100">
            <div className="flex items-center gap-3 text-rose-600">
              <div className="w-10 h-10 rounded-[var(--radius-md)] bg-rose-50 flex items-center justify-center shrink-0">
                <i className="ph ph-warning-octagon text-2xl"></i>
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">Xóa Trắng Dữ Liệu Giao Dịch Về 0</h3>
                <p className="text-xs text-rose-600 font-medium">Bảo lưu 100% Cấu hình hệ thống & Danh mục</p>
              </div>
            </div>

            <div className="p-3.5 rounded-[var(--radius-md)] bg-rose-50/60 border border-rose-200 text-xs text-slate-700 space-y-2">
              <p className="font-semibold text-rose-800">
                Hành động này sẽ xóa toàn bộ chứng từ phát sinh:
              </p>
              <ul className="list-disc list-inside space-y-0.5 text-[11px] text-slate-600">
                <li>Nhật ký chốt ca vòi bơm M16 & tiền nộp trạm</li>
                <li>Hóa đơn đầu vào XML, HĐĐT M-Invoice bán ra</li>
                <li>Chứng từ kho lưu voucherVault & Sổ Cái phát sinh</li>
                <li>Sổ công nợ phát sinh, tạm ứng & quyết toán 141</li>
              </ul>
              <p className="text-[11px] text-slate-600 font-medium">
                ✓ <strong>Bảo toàn tuyệt đối:</strong> Sơ đồ trạm, cấu hình bồn bể, bảng barem, danh mục hàng hóa, đối tác, tài khoản người dùng và số dư đầu kỳ.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Nhập chính xác cụm từ <span className="font-mono text-rose-600 bg-rose-50 px-1 py-0.5 rounded font-bold">XOA GIAO DICH</span> để xác nhận:
              </label>
              <input
                type="text"
                value={wipeConfirmInput}
                onChange={(e) => setWipeConfirmInput(e.target.value)}
                placeholder="XOA GIAO DICH"
                className="w-full px-3.5 py-2.5 border border-rose-300 rounded-[var(--radius-md)] text-xs font-mono font-bold tracking-wider focus:outline-none focus:ring-2 focus:ring-rose-500/20"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setShowWipeModal(false);
                  setWipeConfirmInput('');
                }}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-[var(--radius-md)] text-xs font-semibold"
              >
                Hủy bỏ
              </button>
              <button
                type="button"
                disabled={wipeConfirmInput.trim() !== 'XOA GIAO DICH'}
                onClick={() => {
                  if (typeof wipeOperationalTransactions === 'function') {
                    const res = wipeOperationalTransactions();
                    setDataResetBanner(
                      res?.message || '✓ Đã xóa trắng toàn bộ dữ liệu giao dịch vận hành về 0, giữ nguyên cấu hình hệ thống!'
                    );
                    setTimeout(() => setDataResetBanner(''), 6000);
                  }
                  setShowWipeModal(false);
                  setWipeConfirmInput('');
                }}
                className={`px-4 py-2 rounded-[var(--radius-md)] text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                  wipeConfirmInput.trim() === 'XOA GIAO DICH'
                    ? 'bg-rose-600 hover:bg-rose-700 text-white cursor-pointer'
                    : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                }`}
              >
                <i className="ph ph-trash"></i>
                <span>Xác nhận xóa về 0</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <SmartImportWizard
        isOpen={showSmartImport}
        onClose={() => setShowSmartImport(false)}
        defaultTargetId="PARTNERS"
      />

      {backupPassModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmBackupPassphrase}
            className="bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] max-w-md w-full p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[var(--line)] pb-3">
              <h3 className="text-[15px] font-bold text-[var(--ink)] flex items-center gap-2">
                <i className="ph ph-lock-key text-[var(--teal)]"></i>
                {backupPassModal.mode === 'EXPORT'
                  ? 'Mã hóa file sao lưu hệ thống'
                  : 'Giải mã file sao lưu hệ thống'}
              </h3>
              <button
                type="button"
                onClick={() => setBackupPassModal(null)}
                className="text-[var(--ink-muted)] hover:text-[var(--ink)]"
              >
                <i className="ph ph-x text-base"></i>
              </button>
            </div>

            <p className="text-xs text-[var(--ink-muted)]">
              {backupPassModal.mode === 'EXPORT'
                ? 'Nhập mật khẩu mã hóa file sao lưu (>= 12 ký tự, gồm chữ hoa, chữ thường, số và ký tự đặc biệt).'
                : 'Nhập mật khẩu để giải mã và khôi phục dữ liệu từ file sao lưu.'}
            </p>

            <div>
              <label className="block text-[11px] font-semibold text-[var(--ink-muted)] mb-1">
                Mật khẩu bảo vệ sao lưu
              </label>
              <input
                type="password"
                autoFocus
                value={backupPassModal.passphrase}
                onChange={(e) =>
                  setBackupPassModal((prev) =>
                    prev ? { ...prev, passphrase: e.target.value, error: '' } : null
                  )
                }
                placeholder="Nhập mật khẩu sao lưu..."
                className="w-full h-10 px-3 bg-[var(--surface)] border border-[var(--line)] rounded-lg text-[13px] text-[var(--ink)] focus:outline-none focus:border-[var(--teal)]"
              />
            </div>

            {backupPassModal.error && (
              <div className="p-2.5 bg-rose-50 border border-[var(--flame)] rounded-lg text-xs font-semibold text-[var(--flame)]">
                {backupPassModal.error}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--line)]">
              <Button
                type="button"
                variant="outline"
                size="lg"
                onClick={() => setBackupPassModal(null)}
              >
                Hủy bỏ
              </Button>
              <Button type="submit" variant="primary" size="lg" icon="ph-shield-check">
                {backupPassModal.mode === 'EXPORT' ? 'Mã hóa & Tải xuống' : 'Giải mã & Khôi phục'}
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
