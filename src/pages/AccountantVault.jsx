import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useData } from '../contexts/DataContext';
import { useAuth } from '../contexts/AuthContext';
import { getTodayVN } from '../utils/vnDate';
import { isSupabaseMode } from '../utils/dataMode';
import PrivateAttachmentPreview from '../components/PrivateAttachmentPreview';
import { Badge, Button } from '../components/ui/IndustrialUI';
import {
  VAULT_KDF_ITERATIONS_V1,
  VAULT_KDF_ITERATIONS_V2,
  generateSalt,
  deriveKeyFromPassphrase,
  encryptJson,
  decryptJson,
  createVaultVerifier,
  verifyVaultPassphrase,
  generateRandomPassword,
  evaluatePassphraseStrength,
} from '../utils/vaultCrypto';

// Danh mục tài khoản bảo mật
const VAULT_CATEGORIES = [
  { id: 'all', label: 'Tất cả', icon: 'ph-vault', color: 'teal' },
  { id: 'tax_gov', label: 'Thuế & BHXH', icon: 'ph-buildings', color: 'teal' },
  { id: 'invoice_ca', label: 'HĐĐT & Chữ ký số', icon: 'ph-certificate', color: 'emerald' },
  { id: 'banking', label: 'Ngân hàng (Tra cứu)', icon: 'ph-bank', color: 'slate' },
  { id: 'petro_ops', label: 'Vận hành Xăng dầu', icon: 'ph-gas-pump', color: 'amber' },
  { id: 'cloud_system', label: 'Hệ thống & Cloud', icon: 'ph-cloud', color: 'teal' },
];

// Danh sách cổng thông tin gợi ý khi khởi tạo (KHÔNG chứa tên đăng nhập, mật khẩu hay mã PIN mẫu)
const SEED_BLANK_TEMPLATES = [
  {
    id: 'vault-seed-1',
    service_name: 'Tổng cục Thuế (thuedientu.gdt.gov.vn)',
    category: 'tax_gov',
    login_url: 'https://thuedientu.gdt.gov.vn',
    station_scope: 'ALL',
    username: '',
    password: '',
    pin_code: '',
    note: 'Tài khoản nộp tờ khai và tra cứu nghĩa vụ thuế DN',
    last_changed_date: '',
  },
  {
    id: 'vault-seed-2',
    service_name: 'Hóa đơn điện tử M-Invoice',
    category: 'invoice_ca',
    login_url: 'https://minvoice.app',
    station_scope: 'ALL',
    username: '',
    password: '',
    pin_code: '',
    note: 'Chữ ký số cắm máy Kế toán trưởng; xuất hóa đơn từng lần M16',
    last_changed_date: '',
  },
  {
    id: 'vault-seed-3',
    service_name: 'Quản trị Trạm Xăng dầu EGAS (CH01)',
    category: 'petro_ops',
    login_url: 'https://ch01.egas.petrolimex.com.vn',
    station_scope: 'HSP-CH01',
    username: '',
    password: '',
    pin_code: '',
    note: 'Đối soát chỉ số cơ, bồn bể và sản lượng bán lẻ theo ca',
    last_changed_date: '',
  },
  {
    id: 'vault-seed-4',
    service_name: 'Bảo hiểm Xã hội Điện tử (VssID / BHXH Việt Nam)',
    category: 'tax_gov',
    login_url: 'https://gddt.baohiemxahoi.gov.vn',
    station_scope: 'ALL',
    username: '',
    password: '',
    pin_code: '',
    note: 'Cổng nộp hồ sơ đóng BHXH, BHYT, BHTN nhân sự trạm & VP',
    last_changed_date: '',
  },
];

// Thời gian tự động khóa sau khi không thao tác (5 phút = 300 giây)
const INACTIVITY_TIMEOUT_SECONDS = 300;

export default function AccountantVault({ searchQuery = '', setActiveTab }) {
  const { userProfile } = useAuth();
  const {
    encryptedAccountantVault,
    saveEncryptedVault,
    resetAccountantVault,
    logVaultAudit,
    uploadVaultAttachment,
    stations = [],
  } = useData();
  const [vaultUploadingFile, setVaultUploadingFile] = useState(false);
  const [vaultFileNotice, setVaultFileNotice] = useState('');

  const handleUploadVaultDoc = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    if (!isSupabaseMode() || !userProfile?.company_id) {
      setVaultFileNotice('Chức năng đính kèm tệp mật Private Bucket chỉ hoạt động ở chế độ Supabase.');
      return;
    }
    setVaultUploadingFile(true);
    setVaultFileNotice('');
    try {
      const nextPaths = [...(Array.isArray(encryptedAccountantVault?.attachment_paths) ? encryptedAccountantVault.attachment_paths : [])];
      for (const file of files) {
        const res = await uploadVaultAttachment({ file, companyId: userProfile.company_id });
        if (res?.error) {
          setVaultFileNotice(`Lỗi tải tệp ${file.name}: ${res.error}`);
          break;
        }
        if (res?.path) nextPaths.push(res.path);
      }
      await saveEncryptedVault({ attachment_paths: nextPaths });
      logVaultAudit('UPLOAD_ATTACHMENT', `Tải lên ${files.length} tệp mật vào Két sắt`, 'Tài liệu Két sắt');
      setVaultFileNotice(`✓ Đã lưu an toàn ${files.length} tệp vào Private Bucket (thư mục vault cô lập).`);
    } finally {
      setVaultUploadingFile(false);
    }
  };

  // Khóa dẫn xuất & danh sách tài khoản CHỈ TỒN TẠI TRONG RAM React State
  const [masterKey, setMasterKey] = useState(null);
  const [decryptedItems, setDecryptedItems] = useState([]);
  const [activeVaultCompanyId, setActiveVaultCompanyId] = useState('');

  // Auto-lock countdown (giây)
  const [timeLeft, setTimeLeft] = useState(INACTIVITY_TIMEOUT_SECONDS);

  // Bộ đếm lần nhập sai và khóa tạm thời (Brute-force protection)
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockoutSeconds, setLockoutSeconds] = useState(0);

  // Trạng thái bộ lọc UI
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [selectedStation, setSelectedStation] = useState('ALL');
  const [onlyOver90Days, setOnlyOver90Days] = useState(false);
  const [localSearch, setLocalSearch] = useState('');

  // Trạng thái modal
  const [isAddEditModalOpen, setIsAddEditModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [isChangePassModalOpen, setIsChangePassModalOpen] = useState(false);
  const [isResetConfirmModalOpen, setIsResetConfirmModalOpen] = useState(false);
  const [resetInputConfirm, setResetInputConfirm] = useState('');

  // Trạng thái xem tạm thời mật khẩu (10 giây)
  // { [itemId_field]: timestampExpires }
  const [revealedSecrets, setRevealedSecrets] = useState({});
  const [copiedField, setCopiedField] = useState(null);

  // Form State cho Setup Master Passphrase
  const [setupPassphrase, setSetupPassphrase] = useState('');
  const [setupConfirmPassphrase, setSetupConfirmPassphrase] = useState('');
  const [setupShowPass, setSetupShowPass] = useState(false);
  const [setupSeedTemplates, setSetupSeedTemplates] = useState(true);
  const [setupError, setSetupError] = useState('');
  const [isSettingUp, setIsSettingUp] = useState(false);

  // Form State cho Unlock
  const [unlockPassphrase, setUnlockPassphrase] = useState('');
  const [unlockShowPass, setUnlockShowPass] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  const [isUnlocking, setIsUnlocking] = useState(false);

  // Form State cho Add/Edit Credential
  const [itemForm, setItemForm] = useState({
    service_name: '',
    category: 'tax_gov',
    login_url: '',
    station_scope: 'ALL',
    username: '',
    password: '',
    pin_code: '',
    note: '',
    last_changed_date: getTodayVN(),
  });
  const [showItemPass, setShowItemPass] = useState(false);
  const [itemFormError, setItemFormError] = useState('');

  // Form State cho Đổi Mật khẩu Két
  const [changeOldPass, setChangeOldPass] = useState('');
  const [changeNewPass, setChangeNewPass] = useState('');
  const [changeConfirmPass, setChangeConfirmPass] = useState('');
  const [changePassError, setChangePassError] = useState('');
  const [isChangingPass, setIsChangingPass] = useState(false);

  // Notification Toast
  const [toastMessage, setToastMessage] = useState(null);
  const [confirmDialog, setConfirmDialog] = useState(null);

  const showToast = useCallback((msg, type = 'success') => {
    setToastMessage({ msg, type, id: Date.now() });
    setTimeout(() => {
      setToastMessage(null);
    }, 3500);
  }, []);

  // =========================================================================
  // BẢO MẬT: CLEANUP KHI UNMOUNT HOẶC KHI KHÓA KÉT (XÓA SẠCH RAM)
  // =========================================================================
  const lockVaultNow = useCallback((reason = 'Khóa két chủ động') => {
    setMasterKey(null);
    setDecryptedItems([]);
    setRevealedSecrets({});
    setUnlockPassphrase('');
    setUnlockError('');
    setTimeLeft(INACTIVITY_TIMEOUT_SECONDS);
    if (logVaultAudit) {
      logVaultAudit('LOCK', reason, 'Két sắt Tài khoản');
    }
  }, [logVaultAudit]);

  // Xóa RAM khi component unmount
  useEffect(() => {
    return () => {
      setMasterKey(null);
      setDecryptedItems([]);
      setRevealedSecrets({});
    };
  }, []);

  // =========================================================================
  // AUTO-LOCK 5 PHÚT KHÔNG HOẠT ĐỘNG
  // =========================================================================
  // Lắng nghe tương tác người dùng để reset timer
  useEffect(() => {
    if (!masterKey) return;

    let lastInteraction = Date.now();
    const handleUserActivity = () => {
      const now = Date.now();
      // Throttle 1 giây để tránh re-render liên tục
      if (now - lastInteraction > 1000) {
        lastInteraction = now;
        setTimeLeft(INACTIVITY_TIMEOUT_SECONDS);
      }
    };

    const events = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'];
    events.forEach((ev) => window.addEventListener(ev, handleUserActivity, { passive: true }));

    const timer = setInterval(() => {
      setTimeLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          lockVaultNow('Tự động khóa do không hoạt động quá 5 phút');
          showToast('Két sắt đã tự động khóa sau 5 phút không hoạt động để bảo vệ an toàn.', 'info');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      clearInterval(timer);
      events.forEach((ev) => window.removeEventListener(ev, handleUserActivity));
    };
  }, [masterKey, lockVaultNow, showToast]);

  // Đếm ngược khóa lockout 30 giây khi brute-force
  useEffect(() => {
    if (lockoutSeconds <= 0) return;
    const interval = setInterval(() => {
      setLockoutSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(interval);
  }, [lockoutSeconds]);

  // Bộ đếm ẩn mật khẩu sau 10 giây (10s reveal timer)
  useEffect(() => {
    const activeKeys = Object.keys(revealedSecrets);
    if (activeKeys.length === 0) return;

    const interval = setInterval(() => {
      const now = Date.now();
      setRevealedSecrets((prev) => {
        let hasChanges = false;
        const next = { ...prev };
        Object.entries(next).forEach(([key, expTime]) => {
          if (now >= expTime) {
            delete next[key];
            hasChanges = true;
          }
        });
        return hasChanges ? next : prev;
      });
    }, 500);

    return () => clearInterval(interval);
  }, [revealedSecrets]);

  // =========================================================================
  // HÀNH ĐỘNG: KHỞI TẠO MẬT KHẨU KÉT LẦN ĐẦU (INITIAL SETUP)
  // =========================================================================
  const handleSetupVault = async (e) => {
    e.preventDefault();
    setSetupError('');

    const vaultStrength = evaluatePassphraseStrength(setupPassphrase);
    if (!setupPassphrase || setupPassphrase.length < 12 || !vaultStrength.isAcceptable) {
      setSetupError(`Mật khẩu Két phải đạt chuẩn >= 12 ký tự và độ mạnh tối thiểu (hiện tại: ${vaultStrength.label}).`);
      return;
    }
    if (setupPassphrase !== setupConfirmPassphrase) {
      setSetupError('Xác nhận mật khẩu không khớp. Vui lòng kiểm tra lại.');
      return;
    }

    try {
      setIsSettingUp(true);
      const companyId = userProfile?.company_id || 'DEFAULT';
      const salt = generateSalt(16);

      // 2. Dẫn xuất khóa AES-GCM 256-bit qua PBKDF2 (600,000 iterations)
      const cryptoKey = await deriveKeyFromPassphrase(setupPassphrase, salt, { iterations: VAULT_KDF_ITERATIONS_V2 });

      // 3. Tạo token verifier có gắn AAD
      const verifier = await createVaultVerifier(cryptoKey, {
        salt,
        iterations: VAULT_KDF_ITERATIONS_V2,
        aad: { company_id: companyId, record_type: 'VAULT_VERIFIER' },
      });

      const initialItems = setupSeedTemplates ? SEED_BLANK_TEMPLATES : [];

      // 5. Mã hóa danh sách tài khoản với AAD
      const encryptedPayload = await encryptJson(initialItems, cryptoKey, {
        salt,
        iterations: VAULT_KDF_ITERATIONS_V2,
        aad: { company_id: companyId, record_type: 'ACCOUNTANT_VAULT' },
      });

      const saveRes = await saveEncryptedVault({
        isInitialized: true,
        version: 2,
        kdf: 'PBKDF2-SHA256',
        iterations: VAULT_KDF_ITERATIONS_V2,
        company_id: companyId,
        salt,
        verifier,
        encryptedItems: encryptedPayload,
        itemCount: initialItems.length,
      });

      if (saveRes?.error) {
        setSetupError(`Không thể lưu Két sắt lên máy chủ: ${saveRes.error}`);
        return;
      }

      // 7. Ghi audit log an toàn (không ghi password)
      logVaultAudit('INIT', 'Khởi tạo Két sắt Tài khoản bảo mật (AES-GCM 256-bit)', 'Hệ thống Két');

      // 8. Đưa key và data vào RAM, mở khóa trực tiếp
      setActiveVaultCompanyId(companyId);
      setMasterKey(cryptoKey);
      setDecryptedItems(initialItems);
      setTimeLeft(INACTIVITY_TIMEOUT_SECONDS);
      showToast('Khởi tạo Két sắt Tài khoản Kế toán thành công! Chế độ bảo mật AES-GCM 256-bit đã kích hoạt.');
    } catch (err) {
      console.error('Lỗi khởi tạo Két:', err);
      setSetupError(`Đã có lỗi xảy ra: ${err.message}`);
    } finally {
      setIsSettingUp(false);
    }
  };

  // Helper xác thực mật khẩu + dò đúng ngữ cảnh AAD (chống báo sai MK sau F5 / Realtime)
  const resolveVerifiedVaultContext = async (passphrase, vaultSnapshot) => {
    const {
      salt,
      verifier,
      encryptedItems,
      version,
      iterations,
      company_id: vaultCompanyId,
    } = vaultSnapshot || {};
    if (!salt || !verifier || !encryptedItems) {
      throw new Error('CORRUPTED_DATA: Dữ liệu Két sắt không hợp lệ hoặc đã bị lỗi cấu trúc.');
    }

    const baseVer = Number(version || verifier?.v || encryptedItems?.v || 2);
    const primaryIter = Number(
      iterations ||
        encryptedItems?.iterations ||
        verifier?.iterations ||
        (baseVer >= 2 ? VAULT_KDF_ITERATIONS_V2 : VAULT_KDF_ITERATIONS_V1)
    );

    const candidateCompanyIds = Array.from(
      new Set(
        [
          vaultCompanyId,
          verifier?.aadMeta?.company_id,
          encryptedItems?.aadMeta?.company_id,
          userProfile?.company_id,
          'DEFAULT',
        ].filter(Boolean)
      )
    );

    const tryWithKey = async (keyObj, verNum) => {
      if (verNum >= 2) {
        for (const cid of candidateCompanyIds) {
          const ok = await verifyVaultPassphrase(verifier, keyObj, {
            version: 2,
            company_id: cid,
            aad: { company_id: cid, record_type: 'VAULT_VERIFIER' },
          });
          if (ok) return { ok: true, derivedKey: keyObj, matchedVersion: 2, matchedCompanyId: cid, usedIterations: primaryIter };
        }
      }
      // Tương thích ngược payload v1 không gắn AAD
      const okV1 = await verifyVaultPassphrase({ iv: verifier.iv, ciphertext: verifier.ciphertext, v: 1 }, keyObj, {
        version: 1,
      });
      if (okV1) {
        return {
          ok: true,
          derivedKey: keyObj,
          matchedVersion: 1,
          matchedCompanyId: candidateCompanyIds[0] || 'DEFAULT',
          usedIterations: primaryIter,
        };
      }
      return { ok: false };
    };

    const primaryKey = await deriveKeyFromPassphrase(passphrase, salt, { iterations: primaryIter });
    const primaryHit = await tryWithKey(primaryKey, baseVer);
    if (primaryHit.ok) return primaryHit;

    // Fallback vòng lặp v1 (250,000) nếu dữ liệu cũ bị ghi đè iterations
    if (primaryIter !== VAULT_KDF_ITERATIONS_V1) {
      const legacyKey = await deriveKeyFromPassphrase(passphrase, salt, { iterations: VAULT_KDF_ITERATIONS_V1 });
      const legacyHit = await tryWithKey(legacyKey, 1);
      if (legacyHit.ok) return { ...legacyHit, usedIterations: VAULT_KDF_ITERATIONS_V1 };
    }

    return { ok: false };
  };

  // =========================================================================
  // HÀNH ĐỘNG: MỞ KHÓA KÉT SẮT (UNLOCK)
  // =========================================================================
  const handleUnlockVault = async (e) => {
    e.preventDefault();
    setUnlockError('');

    if (lockoutSeconds > 0) return;

    if (!unlockPassphrase) {
      setUnlockError('Vui lòng nhập Mật khẩu Két.');
      return;
    }

    try {
      setIsUnlocking(true);
      const { encryptedItems } = encryptedAccountantVault || {};
      const verified = await resolveVerifiedVaultContext(unlockPassphrase, encryptedAccountantVault);

      if (!verified.ok) {
        const nextAttempts = failedAttempts + 1;
        setFailedAttempts(nextAttempts);
        logVaultAudit('UNLOCK_FAILED', `Nhập sai Mật khẩu Két (Lần ${nextAttempts})`, 'Két sắt Tài khoản');

        if (nextAttempts >= 5) {
          setLockoutSeconds(30);
          setFailedAttempts(0);
          setUnlockError('Bạn đã nhập sai 5 lần liên tiếp. Hệ thống tạm khóa ô nhập trong 30 giây để chống dò mật khẩu.');
        } else {
          setUnlockError(`Mật khẩu Két không chính xác. Còn lại ${5 - nextAttempts} lần thử.`);
        }
        return;
      }

      // 3. Giải mã payload danh sách tài khoản bằng đúng ngữ cảnh đã khớp
      const items = await decryptJson(encryptedItems, verified.derivedKey, {
        version: verified.matchedVersion,
        aad:
          verified.matchedVersion >= 2
            ? { company_id: verified.matchedCompanyId, record_type: 'ACCOUNTANT_VAULT' }
            : undefined,
      });

      // 4. Mở két thành công: Lưu RAM, reset bộ đếm lỗi
      setActiveVaultCompanyId(verified.matchedCompanyId);
      setMasterKey(verified.derivedKey);
      setDecryptedItems(Array.isArray(items) ? items : []);
      setFailedAttempts(0);
      setTimeLeft(INACTIVITY_TIMEOUT_SECONDS);
      logVaultAudit('UNLOCK', 'Mở khóa Két sắt thành công', 'Két sắt Tài khoản');
      showToast('Mở khóa Két sắt thành công.');
    } catch (err) {
      console.error('Lỗi mở khóa Két:', err);
      setUnlockError('Không thể giải mã dữ liệu Két. Mật khẩu không đúng hoặc dữ liệu bị hỏng.');
    } finally {
      setIsUnlocking(false);
    }
  };

  // =========================================================================
  // HÀNH ĐỘNG: RESET KÉT KHẨN CẤP (EMERGENCY RESET)
  // =========================================================================
  const handleConfirmResetVault = async () => {
    if (resetInputConfirm.trim() !== 'XOA KET TAI KHOAN') {
      showToast('Vui lòng nhập chính xác cụm từ: XOA KET TAI KHOAN để xác nhận.', 'error');
      return;
    }

    await resetAccountantVault();
    logVaultAudit('RESET', 'Đặt lại Két sắt khẩn cấp (Toàn bộ dữ liệu mật đã được xóa)', 'Két sắt Tài khoản');
    setMasterKey(null);
    setDecryptedItems([]);
    setActiveVaultCompanyId('');
    setIsResetConfirmModalOpen(false);
    setResetInputConfirm('');
    showToast('Đã xóa trắng Két sắt thành công. Bạn có thể thiết lập mật khẩu mới.', 'info');
  };

  // Tải bản sao lưu Két sắt (dạng JSON đã mã hóa AES-GCM — tuyệt đối không lộ plaintext)
  const handleExportEncryptedBackup = () => {
    if (!encryptedAccountantVault?.isInitialized || !encryptedAccountantVault?.encryptedItems?.ciphertext) {
      showToast('Chưa có dữ liệu Két sắt để sao lưu.', 'error');
      return;
    }
    const backupObj = {
      type: 'HSP_ACCOUNTANT_VAULT_ENCRYPTED_BACKUP',
      exported_at: new Date().toISOString(),
      version: Number(encryptedAccountantVault.version || 2),
      kdf: 'PBKDF2-SHA256',
      iterations: Number(encryptedAccountantVault.iterations || VAULT_KDF_ITERATIONS_V2),
      company_id: activeVaultCompanyId || encryptedAccountantVault.company_id || userProfile?.company_id || 'DEFAULT',
      salt: encryptedAccountantVault.salt,
      verifier: encryptedAccountantVault.verifier,
      encryptedItems: encryptedAccountantVault.encryptedItems,
      itemCount: decryptedItems.length,
    };
    const blob = new Blob([JSON.stringify(backupObj, null, 2)], { type: 'application/json;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `SaoLuu_KetSatKeToan_${getTodayVN()}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    logVaultAudit('EXPORT_BACKUP', `Xuất tệp sao lưu Két sắt mã hóa (${decryptedItems.length} tài khoản)`, 'Két sắt Tài khoản');
    showToast(`Đã tải tệp sao lưu Két sắt đã mã hóa (${decryptedItems.length} tài khoản).`);
  };

  // =========================================================================
  // HÀNH ĐỘNG: SAO CHÉP TRỰC TIẾP VÀO CLIPBOARD (SHOULDER SURFING SAFE)
  // =========================================================================
  const copyToClipboard = async (text, fieldKey, serviceName, isSecret = false) => {
    if (!text) {
      showToast('Không có dữ liệu để sao chép', 'info');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(fieldKey);
      setTimeout(() => {
        setCopiedField((curr) => (curr === fieldKey ? null : curr));
      }, 2000);

      if (isSecret) {
        logVaultAudit('COPY_SECRET', `Sao chép mật khẩu/PIN [${fieldKey}]`, serviceName);
        showToast(`Đã sao chép mật khẩu "${serviceName}" vào bộ nhớ tạm (không hiển thị trên màn hình).`);
      } else {
        showToast(`Đã sao chép: ${text}`);
      }
    } catch (err) {
      console.error('Lỗi sao chép:', err);
      // Fallback nếu browser chặn navigator.clipboard
      const el = document.createElement('textarea');
      el.value = text;
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
      setCopiedField(fieldKey);
      setTimeout(() => setCopiedField(null), 2000);
      showToast('Đã sao chép thành công.');
    }
  };

  // =========================================================================
  // HÀNH ĐỘNG: XEM MẬT KHẨU TẠM THỜI TRONG 10 GIÂY
  // =========================================================================
  const toggleRevealSecret = (secretKey, serviceName) => {
    if (revealedSecrets[secretKey]) {
      // Đang xem -> ẩn ngay lập tức
      setRevealedSecrets((prev) => {
        const next = { ...prev };
        delete next[secretKey];
        return next;
      });
    } else {
      // Mở xem trong 10 giây
      const expiresAt = Date.now() + 10000;
      setRevealedSecrets((prev) => ({
        ...prev,
        [secretKey]: expiresAt,
      }));
      logVaultAudit('REVEAL_SECRET', `Hiển thị mật khẩu/PIN (10s) cho [${serviceName}]`, serviceName);
    }
  };

  // =========================================================================
  // HÀNH ĐỘNG: THÊM / SỬA TÀI KHOẢN (LƯU VÀO RAM VÀ MÃ HÓA CẬP NHẬT)
  // =========================================================================
  const openAddModal = () => {
    setEditingItem(null);
    setItemForm({
      service_name: '',
      category: 'tax_gov',
      login_url: '',
      station_scope: 'ALL',
      username: '',
      password: '',
      pin_code: '',
      note: '',
      last_changed_date: getTodayVN(),
    });
    setShowItemPass(false);
    setItemFormError('');
    setIsAddEditModalOpen(true);
  };

  const openEditModal = (item) => {
    setEditingItem(item);
    setItemForm({
      service_name: item.service_name || '',
      category: item.category || 'tax_gov',
      login_url: item.login_url || '',
      station_scope: item.station_scope || 'ALL',
      username: item.username || '',
      password: item.password || '',
      pin_code: item.pin_code || '',
      note: item.note || '',
      last_changed_date: item.last_changed_date || getTodayVN(),
    });
    setShowItemPass(false);
    setItemFormError('');
    setIsAddEditModalOpen(true);
  };

  const handleSaveItem = async (e) => {
    e.preventDefault();
    setItemFormError('');

    if (!itemForm.service_name.trim()) {
      setItemFormError('Vui lòng nhập Tên dịch vụ / Hệ thống.');
      return;
    }
    if (!itemForm.username.trim()) {
      setItemFormError('Vui lòng nhập Tên đăng nhập / Mã định danh / MST.');
      return;
    }

    try {
      let updatedList = [];
      const isEdit = !!editingItem;

      if (isEdit) {
        updatedList = decryptedItems.map((it) =>
          it.id === editingItem.id
            ? { ...it, ...itemForm, updated_at: new Date().toISOString() }
            : it
        );
      } else {
        const newItem = {
          ...itemForm,
          id: `vault-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        updatedList = [newItem, ...decryptedItems];
      }

      // Mã hóa lại danh sách bằng masterKey hiện hành + AAD gắn ngữ cảnh nhất quán
      const targetCompanyId =
        activeVaultCompanyId || encryptedAccountantVault?.company_id || userProfile?.company_id || 'DEFAULT';
      const vaultAad = {
        company_id: targetCompanyId,
        record_type: 'ACCOUNTANT_VAULT',
      };
      const encryptedPayload = await encryptJson(updatedList, masterKey, {
        salt: encryptedAccountantVault?.salt,
        iterations: Number(encryptedAccountantVault?.iterations || VAULT_KDF_ITERATIONS_V2),
        aad: vaultAad,
      });

      // Lưu đồng bộ lên Supabase trước khi xác nhận thành công
      const saveRes = await saveEncryptedVault({
        company_id: targetCompanyId,
        version: 2,
        iterations: Number(encryptedAccountantVault?.iterations || VAULT_KDF_ITERATIONS_V2),
        encryptedItems: encryptedPayload,
        itemCount: updatedList.length,
      });

      if (saveRes?.error) {
        setItemFormError(`Không thể lưu lên máy chủ Supabase: ${saveRes.error}`);
        return;
      }

      // Cập nhật RAM state
      setDecryptedItems(updatedList);
      setIsAddEditModalOpen(false);

      logVaultAudit(
        isEdit ? 'EDIT_ITEM' : 'ADD_ITEM',
        isEdit ? `Chỉnh sửa tài khoản [${itemForm.service_name}]` : `Thêm tài khoản mới [${itemForm.service_name}]`,
        itemForm.service_name
      );

      showToast(isEdit ? 'Đã cập nhật thông tin tài khoản an toàn.' : 'Đã thêm tài khoản mới vào Két sắt.');
    } catch (err) {
      console.error('Lỗi lưu tài khoản:', err);
      setItemFormError(`Lỗi mã hóa dữ liệu: ${err.message}`);
    }
  };

  const executeDeleteItem = async (item) => {
    try {
      const updatedList = decryptedItems.filter((it) => it.id !== item.id);
      const targetCompanyId =
        activeVaultCompanyId || encryptedAccountantVault?.company_id || userProfile?.company_id || 'DEFAULT';
      const vaultAad = {
        company_id: targetCompanyId,
        record_type: 'ACCOUNTANT_VAULT',
      };
      const encryptedPayload = await encryptJson(updatedList, masterKey, {
        salt: encryptedAccountantVault?.salt,
        iterations: Number(encryptedAccountantVault?.iterations || VAULT_KDF_ITERATIONS_V2),
        aad: vaultAad,
      });

      const saveRes = await saveEncryptedVault({
        company_id: targetCompanyId,
        version: 2,
        iterations: Number(encryptedAccountantVault?.iterations || VAULT_KDF_ITERATIONS_V2),
        encryptedItems: encryptedPayload,
        itemCount: updatedList.length,
      });

      if (saveRes?.error) {
        showToast(`Không thể cập nhật Két trên Supabase: ${saveRes.error}`, 'error');
        return;
      }

      setDecryptedItems(updatedList);
      logVaultAudit('DELETE_ITEM', `Xóa tài khoản [${item.service_name}] khỏi Két`, item.service_name);
      showToast(`Đã xóa tài khoản "${item.service_name}".`);
    } catch (err) {
      console.error('Lỗi xóa tài khoản:', err);
      showToast(`Không thể xóa tài khoản: ${err.message}`, 'error');
    }
  };

  const handleDeleteItem = (item) => {
    setConfirmDialog({
      title: `Xóa tài khoản khỏi Két sắt`,
      message: `Xác nhận xóa tài khoản "${item.service_name}" khỏi Két sắt? Hành động này không thể hoàn tác.`,
      tone: 'danger',
      confirmLabel: 'Xóa tài khoản',
      onConfirm: async () => {
        setConfirmDialog(null);
        await executeDeleteItem(item);
      },
    });
  };

  // =========================================================================
  // HÀNH ĐỘNG: ĐỔI MẬT KHẨU KÉT (MASTER PASSPHRASE ROTATION)
  // =========================================================================
  const handleChangeMasterPassphrase = async (e) => {
    e.preventDefault();
    setChangePassError('');

    if (!changeOldPass) {
      setChangePassError('Vui lòng nhập Mật khẩu Két hiện tại.');
      return;
    }
    const newStrength = evaluatePassphraseStrength(changeNewPass);
    if (!changeNewPass || changeNewPass.length < 12 || !newStrength.isAcceptable) {
      setChangePassError(`Mật khẩu Két mới phải đạt chuẩn >= 12 ký tự và độ mạnh hợp lệ (${newStrength.label}).`);
      return;
    }
    if (changeNewPass !== changeConfirmPass) {
      setChangePassError('Xác nhận mật khẩu mới không khớp.');
      return;
    }
    if (changeOldPass === changeNewPass) {
      setChangePassError('Mật khẩu Két mới không được trùng với mật khẩu cũ.');
      return;
    }

    try {
      setIsChangingPass(true);

      // Bảo vệ chống mất dữ liệu: không bao giờ ghi đè rỗng nếu két trên máy chủ đang có tài khoản
      if (decryptedItems.length === 0 && Number(encryptedAccountantVault?.itemCount || 0) > 0) {
        setChangePassError(
          'Phát hiện danh sách tài khoản trong RAM đang trống trong khi Két có dữ liệu. Vui lòng khóa két và mở lại trước khi đổi mật khẩu.'
        );
        return;
      }

      // 1. Xác thực mật khẩu cũ (hỗ trợ cả sau F5 / Realtime)
      const verifiedOld = await resolveVerifiedVaultContext(changeOldPass, encryptedAccountantVault);
      if (!verifiedOld.ok) {
        setChangePassError('Mật khẩu Két hiện tại không đúng.');
        logVaultAudit('CHANGE_PASS_FAILED', 'Nhập sai mật khẩu cũ khi đổi Mật khẩu Két', 'Két sắt Tài khoản');
        return;
      }

      const activeCompanyId =
        userProfile?.company_id || verifiedOld.matchedCompanyId || encryptedAccountantVault?.company_id || 'DEFAULT';

      // 2. Sinh muối mới và dẫn xuất khóa v2 600,000 vòng
      const newSalt = generateSalt(16);
      const newKey = await deriveKeyFromPassphrase(changeNewPass, newSalt, { iterations: VAULT_KDF_ITERATIONS_V2 });

      // 3. Tạo verifier mới + tái mã hóa toàn bộ với AAD
      const newVerifier = await createVaultVerifier(newKey, {
        salt: newSalt,
        iterations: VAULT_KDF_ITERATIONS_V2,
        aad: { company_id: activeCompanyId, record_type: 'VAULT_VERIFIER' },
      });
      const reEncryptedPayload = await encryptJson(decryptedItems, newKey, {
        salt: newSalt,
        iterations: VAULT_KDF_ITERATIONS_V2,
        aad: { company_id: activeCompanyId, record_type: 'ACCOUNTANT_VAULT' },
      });

      // 4. Tự kiểm tra giải mã khứ hồi (Round-trip Self-Test) TRƯỚC khi ghi đè Supabase
      const verifyCheck = await verifyVaultPassphrase(newVerifier, newKey, {
        version: 2,
        company_id: activeCompanyId,
      });
      const roundTripItems = await decryptJson(reEncryptedPayload, newKey, {
        version: 2,
        aad: { company_id: activeCompanyId, record_type: 'ACCOUNTANT_VAULT' },
      });
      if (!verifyCheck || !Array.isArray(roundTripItems) || roundTripItems.length !== decryptedItems.length) {
        throw new Error('Kiểm tra giải mã khứ hồi thất bại — đã hủy thao tác để bảo toàn dữ liệu cũ.');
      }

      // 5. Lưu đồng bộ lên Supabase trước khi xác nhận
      const saveRes = await saveEncryptedVault({
        isInitialized: true,
        version: 2,
        kdf: 'PBKDF2-SHA256',
        iterations: VAULT_KDF_ITERATIONS_V2,
        company_id: activeCompanyId,
        salt: newSalt,
        verifier: newVerifier,
        encryptedItems: reEncryptedPayload,
        itemCount: decryptedItems.length,
      });

      if (saveRes?.error) {
        setChangePassError(`Không thể lưu mật khẩu mới lên máy chủ Supabase: ${saveRes.error}`);
        return;
      }

      // 6. Cập nhật masterKey trong RAM
      setActiveVaultCompanyId(activeCompanyId);
      setMasterKey(newKey);
      setIsChangePassModalOpen(false);
      setChangeOldPass('');
      setChangeNewPass('');
      setChangeConfirmPass('');

      logVaultAudit(
        'CHANGE_MASTER_KEY',
        `Thay đổi Mật khẩu Két thành công (Bảo toàn & tái mã hóa ${decryptedItems.length} tài khoản)`,
        'Két sắt Tài khoản'
      );
      showToast(`Đã đổi Mật khẩu Két sắt thành công! Bảo toàn nguyên vẹn ${decryptedItems.length} tài khoản.`);
    } catch (err) {
      console.error('Lỗi đổi mật khẩu két:', err);
      setChangePassError(`Lỗi xử lý: ${err.message}`);
    } finally {
      setIsChangingPass(false);
    }
  };

  // =========================================================================
  // TÍNH TOÁN DANH SÁCH LỌC (SEARCH & FILTER)
  // =========================================================================
  const filteredItems = useMemo(() => {
    return decryptedItems.filter((item) => {
      // 1. Lọc theo danh mục
      if (selectedCategory !== 'all' && item.category !== selectedCategory) {
        return false;
      }

      // 2. Lọc theo trạm
      if (selectedStation !== 'ALL' && item.station_scope !== 'ALL' && item.station_scope !== selectedStation) {
        return false;
      }

      // 3. Lọc > 90 ngày chưa đổi mật khẩu
      if (onlyOver90Days) {
        if (!item.last_changed_date) return true;
        const diffDays = (Date.now() - new Date(item.last_changed_date).getTime()) / (1000 * 3600 * 24);
        if (diffDays <= 90) return false;
      }

      // 4. Lọc theo từ khóa tìm kiếm (searchQuery từ props hoặc localSearch)
      const q = (localSearch || searchQuery || '').trim().toLowerCase();
      if (!q) return true;

      return (
        (item.service_name || '').toLowerCase().includes(q) ||
        (item.username || '').toLowerCase().includes(q) ||
        (item.note || '').toLowerCase().includes(q) ||
        (item.login_url || '').toLowerCase().includes(q) ||
        (item.station_scope || '').toLowerCase().includes(q)
      );
    });
  }, [decryptedItems, selectedCategory, selectedStation, onlyOver90Days, localSearch, searchQuery]);

  // Thống kê số lượng theo danh mục
  const categoryCounts = useMemo(() => {
    const counts = { all: decryptedItems.length };
    VAULT_CATEGORIES.forEach((cat) => {
      if (cat.id !== 'all') {
        counts[cat.id] = decryptedItems.filter((i) => i.category === cat.id).length;
      }
    });
    return counts;
  }, [decryptedItems]);

  // Định dạng thời gian đếm ngược MM:SS
  const formatCountdown = (seconds) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  // =========================================================================
  // GIAO DIỆN 1: THIẾT LẬP MẬT KHẨU KÉT LẦN ĐẦU (INITIAL SETUP)
  // =========================================================================
  if (!encryptedAccountantVault?.isInitialized) {
    const strength = evaluatePassphraseStrength(setupPassphrase);

    return (
      <div className="space-y-6 max-w-2xl mx-auto py-8">
        {/* Toast thông báo */}
        {toastMessage && (
          <div className="fixed top-5 right-5 z-50 bg-slate-900 text-white px-4 py-3 rounded-[var(--radius-md)] flex items-center space-x-2 text-xs font-semibold animate-fade-in border border-slate-700">
            <i className="ph ph-shield-check text-teal-400 text-base"></i>
            <span>{toastMessage.msg}</span>
          </div>
        )}

        <div className="bg-[var(--surface)] rounded-[var(--radius-lg)] border border-[var(--line)] p-6 space-y-5">
          <div className="text-center space-y-3">
            <div className="w-12 h-12 bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/25 rounded-[var(--radius-md)] flex items-center justify-center mx-auto text-2xl">
              <i className="ph ph-vault"></i>
            </div>
            <div>
              <h1 className="text-[22px] leading-[30px] font-bold tracking-[-0.02em] text-[var(--ink)]">Thiết lập Két sắt</h1>
              <div className="mt-2 flex justify-center">
                <Badge tone="teal" variant="soft">
                  <i className="ph ph-shield-check"></i>
                  <span>Chuẩn mã hóa AES-GCM 256-bit (Zero-Knowledge)</span>
                </Badge>
              </div>
            </div>
          </div>

          {/* Cảnh báo Zero-Knowledge */}
          <div className="bg-[var(--fuel-soft)] border border-[var(--fuel)]/30 rounded-[var(--radius-md)] p-4 text-xs text-[var(--ink)] space-y-1.5">
            <div className="flex items-center gap-2 font-semibold text-[var(--fuel)]">
              <i className="ph ph-warning-circle text-base"></i>
              <span>Nguyên tắc bảo mật tuyệt đối (Zero-Knowledge)</span>
            </div>
            <p className="leading-relaxed text-[var(--ink-2)]">
              Mật khẩu Két của bạn <span className="font-semibold text-[var(--ink)]">không bao giờ</span> được gửi về máy chủ hay lưu ở bất kỳ đâu. Hệ thống dùng thuật toán PBKDF2 để tạo khóa giải mã trực tiếp trong bộ nhớ tạm thời của máy tính bạn.
            </p>
            <p className="leading-relaxed font-medium text-[var(--flame)]">
              Nếu bạn quên Mật khẩu Két, toàn bộ mật khẩu và mã PIN đã lưu sẽ không thể khôi phục dưới bất kỳ hình thức nào.
            </p>
          </div>

          <form onSubmit={handleSetupVault} className="space-y-4">
            {setupError && (
              <div className="bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-[var(--flame)] text-xs px-3.5 py-2.5 rounded-[var(--radius-md)] flex items-center gap-2">
                <i className="ph ph-x-circle text-base"></i>
                <span>{setupError}</span>
              </div>
            )}

            <div>
              <label className="erp-label block text-[11px] font-medium text-[var(--ink-2)] mb-1.5">
                Mật khẩu Két (Master Passphrase) <span className="text-[var(--flame)]">*</span>
              </label>
              <div className="relative">
                <input
                  type={setupShowPass ? 'text' : 'password'}
                  value={setupPassphrase}
                  onChange={(e) => setSetupPassphrase(e.target.value)}
                  placeholder="Nhập tối thiểu 12 ký tự an toàn..."
                  className="erp-input w-full pr-10"
                  required
                />
                <button
                  type="button"
                  onClick={() => setSetupShowPass(!setupShowPass)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--mute)] hover:text-[var(--ink)] text-base cursor-pointer"
                >
                  <i className={`ph ${setupShowPass ? 'ph-eye-slash' : 'ph-eye'}`}></i>
                </button>
              </div>

              {/* Thanh đo độ mạnh mật khẩu 3 màu chuẩn */}
              {setupPassphrase && (
                <div className="mt-2 space-y-1">
                  <div className="h-1.5 w-full bg-[var(--surface-muted)] rounded-[var(--radius-sm)] overflow-hidden flex">
                    <div
                      className={`h-full transition-all duration-300 ${
                        strength.score === 1
                          ? 'w-1/4 bg-[var(--flame)]'
                          : strength.score === 2
                          ? 'w-2/4 bg-[var(--fuel)]'
                          : strength.score === 3
                          ? 'w-3/4 bg-[var(--ok)]'
                          : 'w-full bg-[var(--ok)]'
                      }`}
                    ></div>
                  </div>
                  <div className="flex justify-between items-center text-[11px] text-slate-500">
                    <span>Độ mạnh: <b className="text-slate-800">{strength.label}</b></span>
                    <span>Tối thiểu 8 ký tự (hoa, thường, số, ký tự đặc biệt)</span>
                  </div>
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Xác nhận Mật khẩu Két <span className="text-rose-500">*</span>
              </label>
              <input
                type={setupShowPass ? 'text' : 'password'}
                value={setupConfirmPassphrase}
                onChange={(e) => setSetupConfirmPassphrase(e.target.value)}
                placeholder="Nhập lại mật khẩu két..."
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium text-slate-900 focus:bg-white focus:border-teal-500 focus:ring-2 focus:ring-teal-100 transition"
                required
              />
            </div>

            {/* Checkbox tạo sẵn tài khoản mẫu */}
            <div className="pt-2">
              <label className="flex items-start gap-2.5 cursor-pointer bg-slate-50/80 p-3 rounded-[var(--radius-md)] border border-slate-100 hover:bg-slate-50 transition">
                <input
                  type="checkbox"
                  checked={setupSeedTemplates}
                  onChange={(e) => setSetupSeedTemplates(e.target.checked)}
                  className="mt-0.5 rounded text-teal-600 focus:ring-teal-500"
                />
                <div className="text-xs">
                  <span className="font-bold text-slate-800 block">Tạo sẵn 4 tài khoản mẫu rỗng cho ngành Xăng dầu</span>
                  <span className="text-slate-500 text-[11px]">
                    Bao gồm: Thuế điện tử eTax, HĐĐT M-Invoice, Hệ thống trạm EGAS, BHXH điện tử VssID (bạn chỉ cần điền mật khẩu sau khi mở két).
                  </span>
                </div>
              </label>
            </div>

            <div className="pt-4">
              <button
                type="submit"
                disabled={isSettingUp || !strength.isAcceptable}
                className="w-full py-3 bg-teal-600 hover:bg-teal-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white rounded-[var(--radius-md)] text-xs font-bold transition flex items-center justify-center gap-2"
              >
                {isSettingUp ? (
                  <>
                    <i className="ph ph-spinner animate-spin text-base"></i>
                    <span>Đang khởi tạo khóa AES-GCM 256-bit...</span>
                  </>
                ) : (
                  <>
                    <i className="ph ph-shield-check text-base"></i>
                    <span>Khởi Tạo Két Bảo Mật & Bắt Đầu Sử Dụng</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // =========================================================================
  // GIAO DIỆN 2: MỞ KHÓA KÉT SẮT (KHI ĐANG BỊ KHÓA)
  // =========================================================================
  if (!masterKey) {
    const isLockedOut = lockoutSeconds > 0;

    return (
      <div className="space-y-6 max-w-md mx-auto py-12">
        {/* Toast thông báo */}
        {toastMessage && (
          <div className="fixed top-5 right-5 z-50 bg-slate-900 text-white px-4 py-3 rounded-[var(--radius-md)] flex items-center space-x-2 text-xs font-semibold animate-fade-in border border-slate-700">
            <i className="ph ph-shield-check text-teal-400 text-base"></i>
            <span>{toastMessage.msg}</span>
          </div>
        )}

        <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100 p-8 space-y-6 text-center">
          <div className="w-16 h-16 bg-slate-50 border border-slate-200 text-teal-600 rounded-[var(--radius-lg)] flex items-center justify-center mx-auto text-3xl">
            <i className="ph ph-lock-key"></i>
          </div>

          <div>
            <h1 className="text-xl font-bold text-slate-900">Mở Khóa Két Sắt</h1>
            <div className="mt-2 flex items-center justify-center gap-2 text-[11px] text-slate-500">
              <span className="inline-flex items-center gap-1 font-semibold text-slate-700">
                <i className="ph ph-shield-check text-teal-600"></i>
                AES-GCM 256-bit
              </span>
              <span>•</span>
              <span>{encryptedAccountantVault?.itemCount || 0} tài khoản lưu trữ</span>
            </div>
          </div>

          <form onSubmit={handleUnlockVault} className="space-y-4 text-left">
            {unlockError && (
              <div className="bg-rose-50 border border-rose-200 text-rose-700 text-xs px-3.5 py-2.5 rounded-[var(--radius-md)] flex items-center gap-2">
                <i className="ph ph-warning-circle text-base shrink-0"></i>
                <span>{unlockError}</span>
              </div>
            )}

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Nhập Mật khẩu Két (Master Passphrase)
              </label>
              <div className="relative">
                <input
                  type={unlockShowPass ? 'text' : 'password'}
                  value={unlockPassphrase}
                  onChange={(e) => setUnlockPassphrase(e.target.value)}
                  placeholder="Mật khẩu két..."
                  disabled={isLockedOut || isUnlocking}
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium text-slate-900 focus:bg-white focus:border-teal-500 focus:ring-2 focus:ring-teal-100 transition pr-10 disabled:bg-slate-100 disabled:cursor-not-allowed"
                  autoFocus
                  required
                />
                <button
                  type="button"
                  onClick={() => setUnlockShowPass(!unlockShowPass)}
                  disabled={isLockedOut}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-base"
                >
                  <i className={`ph ${unlockShowPass ? 'ph-eye-slash' : 'ph-eye'}`}></i>
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isLockedOut || isUnlocking}
              className="w-full py-2.5 bg-teal-600 hover:bg-teal-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white rounded-[var(--radius-md)] text-xs font-bold transition flex items-center justify-center gap-2"
            >
              {isUnlocking ? (
                <>
                  <i className="ph ph-spinner animate-spin text-base"></i>
                  <span>Đang giải mã...</span>
                </>
              ) : isLockedOut ? (
                <>
                  <i className="ph ph-hourglass text-base"></i>
                  <span>Thử lại sau {lockoutSeconds}s</span>
                </>
              ) : (
                <>
                  <i className="ph ph-lock-key-open text-base"></i>
                  <span>Mở Khóa Két Sắt</span>
                </>
              )}
            </button>
          </form>

          {/* Cập nhật gần nhất */}
          {encryptedAccountantVault?.updatedAt && (
            <p className="text-[11px] text-slate-400 pt-2 border-t border-slate-50">
              Cập nhật gần nhất: {new Date(encryptedAccountantVault.updatedAt).toLocaleDateString('vi-VN')} bởi {encryptedAccountantVault.updatedBy || 'Kế toán trưởng'}
            </p>
          )}

          {/* Nút Emergency Reset */}
          <div className="pt-2">
            <button
              type="button"
              onClick={() => {
                setResetInputConfirm('');
                setIsResetConfirmModalOpen(true);
              }}
              className="text-[11px] text-rose-600 hover:text-rose-700 hover:underline font-medium inline-flex items-center gap-1"
            >
              <i className="ph ph-arrow-counter-clockwise"></i>
              <span>Quên Mật khẩu / Đặt lại Két sắt khẩn cấp</span>
            </button>
          </div>
        </div>

        {/* Modal Khẳng định Reset */}
        {isResetConfirmModalOpen && (
          <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
            <div className="bg-white rounded-[var(--radius-lg)] max-w-md w-full p-6 border border-slate-100 space-y-4 animate-scale-up text-left">
              <div className="flex items-center gap-3 text-rose-600">
                <div className="w-10 h-10 bg-rose-50 rounded-[var(--radius-md)] flex items-center justify-center text-xl">
                  <i className="ph ph-warning-diamond"></i>
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Xác Nhận Đặt Lại Két Sắt</h3>
                  <p className="text-[11px] text-rose-600 font-medium">Hành động này sẽ XÓA SẠCH toàn bộ dữ liệu</p>
                </div>
              </div>

              <div className="text-xs text-slate-600 space-y-2 leading-relaxed bg-slate-50 p-3.5 rounded-[var(--radius-md)] border border-slate-100">
                <p>
                  Theo nguyên tắc <b>Zero-Knowledge</b>, nếu bạn quên Mật khẩu Két thì không ai (kể cả ban Giám đốc hay Quản trị viên) có thể khôi phục được mật khẩu của bạn.
                </p>
                <p className="font-semibold text-rose-700">
                  Việc đặt lại sẽ xóa vĩnh viễn {encryptedAccountantVault?.itemCount || 0} tài khoản đang được mã hóa và cho phép bạn thiết lập mật khẩu mới.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] font-bold text-slate-700">
                  Vui lòng gõ chính xác cụm từ <span className="text-rose-600">XOA KET TAI KHOAN</span> để xác nhận:
                </label>
                <input
                  type="text"
                  value={resetInputConfirm}
                  onChange={(e) => setResetInputConfirm(e.target.value)}
                  placeholder="XOA KET TAI KHOAN"
                  className="w-full px-3 py-2 bg-white border border-slate-200 rounded-[var(--radius-md)] text-xs font-mono font-bold text-slate-900 focus:border-rose-500 focus:ring-2 focus:ring-rose-100"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsResetConfirmModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 text-slate-700 rounded-[var(--radius-md)] text-xs font-semibold hover:bg-slate-200 transition"
                >
                  Hủy bỏ
                </button>
                <button
                  type="button"
                  onClick={handleConfirmResetVault}
                  disabled={resetInputConfirm.trim() !== 'XOA KET TAI KHOAN'}
                  className="px-4 py-2 bg-rose-600 text-white rounded-[var(--radius-md)] text-xs font-bold hover:bg-rose-700 disabled:bg-slate-300 disabled:cursor-not-allowed transition"
                >
                  Xóa Trắng Két & Đặt Lại
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // =========================================================================
  // GIAO DIỆN 3: TRUNG TÂM QUẢN LÝ TÀI KHOẢN (KHI KÉT ĐANG MỞ KHÓA)
  // =========================================================================
  return (
    <div className="space-y-6">
      {/* Toast thông báo */}
      {toastMessage && (
        <div className="fixed top-5 right-5 z-50 bg-slate-900 text-white px-4 py-3 rounded-[var(--radius-md)] flex items-center space-x-2 text-xs font-semibold animate-fade-in border border-slate-700">
          <i className="ph ph-shield-check text-teal-400 text-base"></i>
          <span>{toastMessage.msg}</span>
        </div>
      )}

      {/* HEADER SECTION (Soft Minimalism - 1 Row Header, No Long <p>) */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white p-4 sm:p-5 rounded-[var(--radius-lg)] border border-slate-100">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-teal-50 border border-teal-100 text-teal-600 rounded-[var(--radius-md)] flex items-center justify-center text-xl">
            <i className="ph ph-vault"></i>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base sm:text-lg font-bold text-slate-900">Két Sắt Tài Khoản</h1>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--radius-sm)] text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                Két đang mở
              </span>
            </div>
            <div className="flex items-center gap-2 mt-0.5 text-[11px] text-slate-500">
              <span>Mã hóa AES-GCM 256-bit</span>
              <span>•</span>
              <span className="font-semibold text-teal-700">{decryptedItems.length} tài khoản</span>
            </div>
          </div>
        </div>

        {/* Nút hành động trên Header */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Badge đếm ngược Auto-Lock */}
          <div
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-bold border transition ${
              timeLeft <= 60
                ? 'bg-rose-50 text-rose-700 border-rose-200'
                : 'bg-amber-50/70 text-amber-800 border-amber-200/60'
            }`}
            title="Két sẽ tự động khóa sau khoảng thời gian này nếu bạn không di chuột hoặc gõ phím"
          >
            <i className="ph ph-hourglass text-sm"></i>
            <span>Tự động khóa: {formatCountdown(timeLeft)}</span>
          </div>

          <button
            type="button"
            onClick={handleExportEncryptedBackup}
            className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded-[var(--radius-md)] text-xs font-semibold transition flex items-center gap-1.5"
            title="Tải tệp sao lưu Két sắt (đã mã hóa AES-GCM) về máy phòng ngừa mất dữ liệu"
          >
            <i className="ph ph-download-simple text-sm text-slate-500"></i>
            <span>Sao lưu mã hóa</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setChangeOldPass('');
              setChangeNewPass('');
              setChangeConfirmPass('');
              setChangePassError('');
              setIsChangePassModalOpen(true);
            }}
            className="px-3 py-1.5 bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-[var(--radius-md)] text-xs font-semibold transition flex items-center gap-1.5"
          >
            <i className="ph ph-arrows-clockwise text-sm text-slate-500"></i>
            <span>Đổi Mật khẩu Két</span>
          </button>

          <button
            type="button"
            onClick={openAddModal}
            className="px-3.5 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold transition flex items-center gap-1.5"
          >
            <i className="ph ph-plus text-sm"></i>
            <span>Thêm tài khoản</span>
          </button>

          <button
            type="button"
            onClick={() => lockVaultNow('Khóa két chủ động')}
            className="px-3 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-[var(--radius-md)] text-xs font-bold transition flex items-center gap-1.5"
            title="Xóa dữ liệu trong RAM và khóa két ngay lập tức"
          >
            <i className="ph ph-lock-key text-sm"></i>
            <span>Khóa két</span>
          </button>
        </div>
      </div>

      {/* FILTER TABS & SEARCH BAR (Soft Minimalism) */}
      <div className="bg-white p-4 rounded-[var(--radius-lg)] border border-slate-100 space-y-3">
        {/* Hàng 1: Tabs phân loại danh mục */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
          {VAULT_CATEGORIES.map((cat) => {
            const count = categoryCounts[cat.id] || 0;
            const isActive = selectedCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCategory(cat.id)}
                className={`px-3 py-1.5 rounded-[var(--radius-md)] text-xs font-bold transition whitespace-nowrap flex items-center gap-1.5 shrink-0 ${
                  isActive
                    ? 'bg-teal-600 text-white'
                    : 'bg-slate-50 text-slate-600 hover:bg-slate-100 border border-transparent'
                }`}
              >
                <i className={`ph ${cat.icon} text-sm`}></i>
                <span>{cat.label}</span>
                <span
                  className={`text-[11px] px-1.5 py-0.2 rounded-[var(--radius-sm)] ${
                    isActive ? 'bg-teal-700/60 text-white' : 'bg-slate-200/70 text-slate-600'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Hàng 2: Tìm kiếm & Bộ lọc nâng cao */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1 border-t border-slate-50">
          <div className="relative flex-1">
            <i className="ph ph-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-sm"></i>
            <input
              type="text"
              value={localSearch}
              onChange={(e) => setLocalSearch(e.target.value)}
              placeholder="Tìm kiếm theo tên dịch vụ, username, MST, URL, ghi chú..."
              className="w-full pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium text-slate-900 focus:bg-white focus:border-teal-500 focus:ring-2 focus:ring-teal-100 transition"
            />
            {localSearch && (
              <button
                type="button"
                onClick={() => setLocalSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs"
              >
                <i className="ph ph-x"></i>
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Lọc theo trạm */}
            <select
              value={selectedStation}
              onChange={(e) => setSelectedStation(e.target.value)}
              className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium text-slate-700 focus:bg-white focus:border-teal-500 transition"
            >
              <option value="ALL">Tất cả phạm vi</option>
              <option value="ALL">Toàn công ty (VP)</option>
              {stations.map((st) => (
                <option key={st.id || st.code} value={st.code || st.station_code}>
                  {st.code || st.station_code} - {st.name || st.station_name}
                </option>
              ))}
            </select>

            {/* Toggle > 90 ngày chưa đổi MK */}
            <label className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-50 hover:bg-slate-100 rounded-[var(--radius-md)] border border-slate-200 text-xs font-medium text-slate-700 cursor-pointer select-none transition">
              <input
                type="checkbox"
                checked={onlyOver90Days}
                onChange={(e) => setOnlyOver90Days(e.target.checked)}
                className="rounded text-amber-600 focus:ring-amber-500"
              />
              <span className="flex items-center gap-1">
                <i className="ph ph-warning text-amber-500 text-sm"></i>
                <span>Chưa đổi MK &gt; 90 ngày</span>
              </span>
            </label>
          </div>
        </div>
      </div>

      {/* KHU VỰC HỒ SƠ / TỆP ĐÍNH KÈM MẬT (PRIVATE BUCKET <company_id>/vault/) */}
      <div className="bg-white rounded-[var(--radius-lg)] border border-slate-200/80 p-4 space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <i className="ph ph-lock-laminated text-base text-[var(--teal)]"></i>
            <span className="font-bold text-slate-800">Tài liệu mật đính kèm Két sắt (Chỉ DIRECTOR / ACCOUNTANT)</span>
          </div>
          <label className="px-3 py-1.5 bg-[var(--teal-soft)] text-[var(--teal)] border border-[var(--teal)]/30 rounded-md font-semibold cursor-pointer inline-flex items-center gap-1.5">
            <i className="ph ph-upload-simple"></i>
            <span>{vaultUploadingFile ? 'Đang tải lên...' : 'Tải lên PDF / Ảnh mật'}</span>
            <input
              type="file"
              multiple
              accept="image/*,application/pdf"
              onChange={handleUploadVaultDoc}
              disabled={vaultUploadingFile}
              className="hidden"
            />
          </label>
        </div>
        {vaultFileNotice && <p className="text-[11px] font-medium text-[var(--teal)]">{vaultFileNotice}</p>}
        {Array.isArray(encryptedAccountantVault?.attachment_paths) && encryptedAccountantVault.attachment_paths.length > 0 ? (
          <PrivateAttachmentPreview
            storagePaths={encryptedAccountantVault.attachment_paths}
            label={`Xem ${encryptedAccountantVault.attachment_paths.length} tệp hồ sơ mật`}
          />
        ) : (
          <p className="text-[11px] text-slate-400 italic">Chưa có tệp hồ sơ mật đính kèm trong két sắt.</p>
        )}
      </div>

      {/* DANH SÁCH THẺ TÀI KHOẢN (GRID CARDS) */}
      {filteredItems.length === 0 ? (
        <div className="bg-white rounded-[var(--radius-lg)] border border-slate-100 p-12 text-center space-y-3">
          <div className="w-12 h-12 bg-slate-50 text-slate-400 rounded-[var(--radius-lg)] flex items-center justify-center mx-auto text-2xl">
            <i className="ph ph-magnifying-glass"></i>
          </div>
          <h3 className="text-sm font-bold text-slate-800">Không tìm thấy tài khoản phù hợp</h3>
          <p className="text-xs text-slate-500 max-w-sm mx-auto">
            {decryptedItems.length === 0
              ? 'Két sắt hiện chưa có tài khoản nào. Hãy bấm "Thêm tài khoản" để bảo mật thông tin đăng nhập của bạn.'
              : 'Thử thay đổi từ khóa tìm kiếm hoặc bỏ bớt các tiêu chí lọc.'}
          </p>
          {decryptedItems.length === 0 && (
            <button
              type="button"
              onClick={openAddModal}
              className="mt-2 px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-[var(--radius-md)] text-xs font-bold transition inline-flex items-center gap-1.5"
            >
              <i className="ph ph-plus"></i>
              <span>Thêm tài khoản đầu tiên</span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredItems.map((item) => {
            const catObj = VAULT_CATEGORIES.find((c) => c.id === item.category) || VAULT_CATEGORIES[0];
            const passKey = `${item.id}_pass`;
            const pinKey = `${item.id}_pin`;
            const isPassRevealed = !!revealedSecrets[passKey];
            const isPinRevealed = !!revealedSecrets[pinKey];

            // Tính số ngày kể từ lần đổi mật khẩu gần nhất
            let daysSinceChange = null;
            if (item.last_changed_date) {
              const diffMs = Date.now() - new Date(item.last_changed_date).getTime();
              daysSinceChange = Math.floor(diffMs / (1000 * 3600 * 24));
            }

            return (
              <div
                key={item.id}
                className="bg-white rounded-[var(--radius-lg)] border border-slate-100 hover: transition-all p-5 flex flex-col justify-between space-y-4 group"
              >
                {/* Header thẻ: Tên dịch vụ, icon, tags, link đăng nhập */}
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-[var(--radius-md)] bg-slate-50 border border-slate-100 flex items-center justify-center text-teal-600 text-lg shrink-0">
                        <i className={`ph ${catObj.icon}`}></i>
                      </div>
                      <div>
                        <h3 className="text-xs font-bold text-slate-900 line-clamp-1" title={item.service_name}>
                          {item.service_name}
                        </h3>
                        <div className="flex items-center gap-1.5 mt-0.5">
                          <span className="text-[11px] font-semibold text-slate-500 bg-slate-100 px-1.5 py-0.2 rounded-md">
                            {catObj.label}
                          </span>
                          <span className="text-[11px] font-semibold text-teal-700 bg-teal-50 px-1.5 py-0.2 rounded-md border border-teal-100">
                            {item.station_scope === 'ALL' ? 'Toàn công ty' : item.station_scope}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Nút mở URL đăng nhập nếu có */}
                    {item.login_url && (
                      <a
                        href={item.login_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-slate-400 hover:text-teal-600 text-sm p-1 hover:bg-teal-50 rounded-lg transition"
                        title="Mở trang đăng nhập trong tab mới"
                      >
                        <i className="ph ph-arrow-square-out"></i>
                      </a>
                    )}
                  </div>

                  {/* Cảnh báo > 90 ngày chưa đổi MK */}
                  {daysSinceChange !== null && daysSinceChange > 90 && (
                    <div className="flex items-center gap-1.5 px-2.5 py-1 bg-amber-50 text-amber-800 rounded-lg text-[11px] font-semibold border border-amber-200/70">
                      <i className="ph ph-warning text-xs text-amber-600"></i>
                      <span>Đã {daysSinceChange} ngày chưa đổi MK (&gt; 90 ngày)</span>
                    </div>
                  )}

                  {/* THÔNG TIN BẢO MẬT: USERNAME, PASSWORD, PIN */}
                  <div className="space-y-2 pt-1 border-t border-slate-50">
                    {/* Tên đăng nhập / MST */}
                    <div className="flex items-center justify-between gap-2 bg-slate-50/70 px-3 py-1.5 rounded-[var(--radius-md)] border border-slate-100">
                      <div className="flex items-center gap-2 min-w-0">
                        <i className="ph ph-user text-slate-400 text-xs shrink-0"></i>
                        <span className="text-xs font-mono font-bold text-slate-800 truncate" title={item.username}>
                          {item.username}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(item.username, `${item.id}_user`, item.service_name, false)}
                        className="text-slate-400 hover:text-teal-600 text-xs p-1 hover:bg-white rounded-md transition shrink-0"
                        title="Sao chép tên đăng nhập"
                      >
                        <i className={`ph ${copiedField === `${item.id}_user` ? 'ph-check text-emerald-600' : 'ph-copy'}`}></i>
                      </button>
                    </div>

                    {/* Mật khẩu (Password) */}
                    <div className="flex items-center justify-between gap-2 bg-slate-50/70 px-3 py-1.5 rounded-[var(--radius-md)] border border-slate-100">
                      <div className="flex items-center gap-2 min-w-0">
                        <i className="ph ph-key text-slate-400 text-xs shrink-0"></i>
                        <span className="text-xs font-mono font-bold text-slate-800 truncate">
                          {isPassRevealed ? item.password || '—' : '••••••••••••••••'}
                        </span>
                        {isPassRevealed && (
                          <span className="text-[11px] font-bold text-amber-700 bg-amber-100 px-1 py-0.2 rounded">
                            10s
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {/* Nút xem 10 giây */}
                        <button
                          type="button"
                          onClick={() => toggleRevealSecret(passKey, item.service_name)}
                          className={`text-xs p-1 rounded-md transition ${
                            isPassRevealed
                              ? 'bg-amber-100 text-amber-700'
                              : 'text-slate-400 hover:text-slate-700 hover:bg-white'
                          }`}
                          title={isPassRevealed ? 'Ẩn ngay lập tức' : 'Hiện mật khẩu trong 10 giây'}
                        >
                          <i className={`ph ${isPassRevealed ? 'ph-eye-slash' : 'ph-eye'}`}></i>
                        </button>
                        {/* Nút chép mật khẩu trực tiếp (Shoulder Surfing Safe) */}
                        <button
                          type="button"
                          onClick={() => copyToClipboard(item.password, passKey, item.service_name, true)}
                          className="text-slate-400 hover:text-teal-600 text-xs p-1 hover:bg-white rounded-md transition"
                          title="Sao chép mật khẩu (không cần hiển thị)"
                        >
                          <i className={`ph ${copiedField === passKey ? 'ph-check text-emerald-600' : 'ph-copy'}`}></i>
                        </button>
                      </div>
                    </div>

                    {/* Mã PIN / Token (nếu có) */}
                    {item.pin_code && (
                      <div className="flex items-center justify-between gap-2 bg-slate-50/70 px-3 py-1.5 rounded-[var(--radius-md)] border border-slate-100">
                        <div className="flex items-center gap-2 min-w-0">
                          <i className="ph ph-hash text-slate-400 text-xs shrink-0"></i>
                          <span className="text-xs font-mono font-bold text-slate-800 truncate">
                            PIN: {isPinRevealed ? item.pin_code : '••••••'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => toggleRevealSecret(pinKey, item.service_name)}
                            className="text-slate-400 hover:text-slate-700 text-xs p-1 hover:bg-white rounded-md transition"
                            title="Hiện mã PIN trong 10 giây"
                          >
                            <i className={`ph ${isPinRevealed ? 'ph-eye-slash' : 'ph-eye'}`}></i>
                          </button>
                          <button
                            type="button"
                            onClick={() => copyToClipboard(item.pin_code, pinKey, item.service_name, true)}
                            className="text-slate-400 hover:text-teal-600 text-xs p-1 hover:bg-white rounded-md transition"
                            title="Sao chép mã PIN"
                          >
                            <i className={`ph ${copiedField === pinKey ? 'ph-check text-emerald-600' : 'ph-copy'}`}></i>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Ghi chú bí mật nội bộ (nếu có) */}
                    {item.note && (
                      <p className="text-[11px] text-slate-500 italic bg-amber-50/40 px-2.5 py-1 rounded-lg border border-amber-100/60 line-clamp-2">
                        {item.note}
                      </p>
                    )}
                  </div>
                </div>

                {/* Footer thẻ: Ngày đổi MK & Thao tác Sửa / Xóa */}
                <div className="flex items-center justify-between pt-2 border-t border-slate-50 text-[11px] text-slate-400">
                  <span>
                    Đổi MK: {item.last_changed_date ? new Date(item.last_changed_date).toLocaleDateString('vi-VN') : '—'}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEditModal(item)}
                      className="px-2 py-1 text-slate-600 hover:text-teal-700 hover:bg-slate-50 rounded-lg font-medium transition flex items-center gap-1"
                    >
                      <i className="ph ph-pencil-simple"></i>
                      <span>Sửa</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteItem(item)}
                      className="px-2 py-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg font-medium transition flex items-center gap-1"
                    >
                      <i className="ph ph-trash"></i>
                      <span>Xóa</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* MODAL THÊM / SỬA TÀI KHOẢN */}
      {isAddEditModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-lg w-full p-6 border border-slate-100 space-y-4 animate-scale-up max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-[var(--radius-md)] bg-teal-50 text-teal-600 flex items-center justify-center text-lg font-bold">
                  <i className={`ph ${editingItem ? 'ph-pencil-simple' : 'ph-plus'}`}></i>
                </div>
                <h3 className="text-sm font-bold text-slate-900">
                  {editingItem ? 'Chỉnh Sửa Tài Khoản Két' : 'Thêm Tài Khoản Vào Két Sắt'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsAddEditModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 text-lg"
              >
                <i className="ph ph-x"></i>
              </button>
            </div>

            <form onSubmit={handleSaveItem} className="space-y-3.5">
              {itemFormError && (
                <div className="bg-rose-50 border border-rose-200 text-rose-700 text-xs px-3 py-2 rounded-[var(--radius-md)] flex items-center gap-2">
                  <i className="ph ph-warning-circle text-base"></i>
                  <span>{itemFormError}</span>
                </div>
              )}

              {/* Danh mục & Phạm vi áp dụng */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Danh mục <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={itemForm.category}
                    onChange={(e) => setItemForm({ ...itemForm, category: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium text-slate-900 focus:bg-white focus:border-teal-500"
                    required
                  >
                    {VAULT_CATEGORIES.filter((c) => c.id !== 'all').map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Phạm vi áp dụng <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={itemForm.station_scope}
                    onChange={(e) => setItemForm({ ...itemForm, station_scope: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium text-slate-900 focus:bg-white focus:border-teal-500"
                    required
                  >
                    <option value="ALL">Toàn công ty (Văn phòng)</option>
                    {stations.map((st) => (
                      <option key={st.id || st.code} value={st.code || st.station_code}>
                        {st.code || st.station_code} - {st.name || st.station_name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Tên dịch vụ */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Tên Dịch vụ / Hệ thống <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={itemForm.service_name}
                  onChange={(e) => setItemForm({ ...itemForm, service_name: e.target.value })}
                  placeholder="VD: Tổng cục Thuế, M-Invoice, EGAS CH01, VCB DigiBiz..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium text-slate-900 focus:bg-white focus:border-teal-500"
                  required
                />
              </div>

              {/* URL đăng nhập */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Đường dẫn Đăng nhập (URL)</label>
                <input
                  type="url"
                  value={itemForm.login_url}
                  onChange={(e) => setItemForm({ ...itemForm, login_url: e.target.value })}
                  placeholder="https://..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium text-slate-900 focus:bg-white focus:border-teal-500"
                />
              </div>

              {/* Tên đăng nhập */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Tên đăng nhập / Mã định danh / MST <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={itemForm.username}
                  onChange={(e) => setItemForm({ ...itemForm, username: e.target.value })}
                  placeholder="MST-QL, admin, ch01_ketoan..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-mono font-bold text-slate-900 focus:bg-white focus:border-teal-500"
                  required
                />
              </div>

              {/* Mật khẩu & Nút sinh ngẫu nhiên */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-bold text-slate-700">Mật khẩu đăng nhập</label>
                  <button
                    type="button"
                    onClick={() => {
                      const newRandomPass = generateRandomPassword(16);
                      setItemForm({ ...itemForm, password: newRandomPass });
                      setShowItemPass(true);
                      showToast('Đã sinh mật khẩu mạnh 16 ký tự an toàn!');
                    }}
                    className="text-[11px] font-bold text-teal-600 hover:text-teal-700 hover:underline flex items-center gap-1"
                  >
                    <i className="ph ph-sparkle"></i>
                    <span>Sinh mật khẩu mạnh (16 ký tự)</span>
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showItemPass ? 'text' : 'password'}
                    value={itemForm.password}
                    onChange={(e) => setItemForm({ ...itemForm, password: e.target.value })}
                    placeholder="Mật khẩu..."
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-mono font-medium text-slate-900 focus:bg-white focus:border-teal-500 pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowItemPass(!showItemPass)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-sm"
                  >
                    <i className={`ph ${showItemPass ? 'ph-eye-slash' : 'ph-eye'}`}></i>
                  </button>
                </div>
              </div>

              {/* Mã PIN & Ngày đổi MK */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Mã PIN / Token / Mã phụ</label>
                  <input
                    type="text"
                    value={itemForm.pin_code}
                    onChange={(e) => setItemForm({ ...itemForm, pin_code: e.target.value })}
                    placeholder="VD: 123456, mã chi cục..."
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-mono font-medium text-slate-900 focus:bg-white focus:border-teal-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Ngày đổi MK gần nhất</label>
                  <input
                    type="date"
                    value={itemForm.last_changed_date}
                    onChange={(e) => setItemForm({ ...itemForm, last_changed_date: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium text-slate-900 focus:bg-white focus:border-teal-500"
                  />
                </div>
              </div>

              {/* Ghi chú bí mật nội bộ */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Ghi chú bí mật nội bộ</label>
                <textarea
                  value={itemForm.note}
                  onChange={(e) => setItemForm({ ...itemForm, note: e.target.value })}
                  placeholder="VD: Chữ ký số Viettel cắm máy KTT; chỉ dùng cho kê khai quý..."
                  rows={2}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium text-slate-900 focus:bg-white focus:border-teal-500"
                ></textarea>
              </div>

              {/* Ghi chú pháp lý riêng cho Ngân hàng Tra cứu */}
              {itemForm.category === 'banking' && (
                <div className="bg-[var(--teal-soft)] border border-[var(--teal)]/30 rounded-[var(--radius-md)] p-3 text-[11px] text-[var(--teal)] flex items-start gap-2">
                  <i className="ph ph-shield-check text-base text-[var(--teal)] mt-0.5"></i>
                  <p className="leading-relaxed">
                    <b>Khuyến nghị An toàn Ngân hàng:</b> Chỉ lưu tài khoản phân quyền <b>Xem / Tra cứu số dư (Viewer)</b> phục vụ đối chiếu sổ phụ. Tuyệt đối <b>KHÔNG</b> lưu mật khẩu duyệt chi hoặc thiết bị Smart OTP duyệt tiền của Doanh nghiệp.
                  </p>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsAddEditModalOpen(false)}
                  className="px-4 py-2 bg-slate-100 text-slate-700 rounded-[var(--radius-md)] text-xs font-semibold hover:bg-slate-200 transition"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-teal-600 text-white rounded-[var(--radius-md)] text-xs font-bold hover:bg-teal-700 transition flex items-center gap-1.5"
                >
                  <i className="ph ph-floppy-disk text-sm"></i>
                  <span>Lưu & Mã Hóa Ngay</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL ĐỔI MẬT KHẨU KÉT SẮT (MASTER PASSPHRASE ROTATION) */}
      {isChangePassModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white rounded-[var(--radius-lg)] max-w-md w-full p-6 border border-slate-100 space-y-4 animate-scale-up">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-[var(--radius-md)] bg-amber-50 text-amber-600 flex items-center justify-center text-lg font-bold">
                  <i className="ph ph-arrows-clockwise"></i>
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Đổi Mật Khẩu Két Sắt</h3>
                  <p className="text-[11px] text-slate-500">Tái mã hóa toàn bộ dữ liệu bằng khóa AES-GCM mới</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsChangePassModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 text-lg"
              >
                <i className="ph ph-x"></i>
              </button>
            </div>

            <form onSubmit={handleChangeMasterPassphrase} className="space-y-3.5">
              {changePassError && (
                <div className="bg-rose-50 border border-rose-200 text-rose-700 text-xs px-3 py-2 rounded-[var(--radius-md)] flex items-center gap-2">
                  <i className="ph ph-warning-circle text-base"></i>
                  <span>{changePassError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Mật khẩu Két hiện tại</label>
                <input
                  type="password"
                  value={changeOldPass}
                  onChange={(e) => setChangeOldPass(e.target.value)}
                  placeholder="Nhập mật khẩu hiện tại..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium text-slate-900 focus:bg-white focus:border-teal-500"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Mật khẩu Két mới</label>
                <input
                  type="password"
                  value={changeNewPass}
                  onChange={(e) => setChangeNewPass(e.target.value)}
                  placeholder="Tối thiểu 8 ký tự an toàn..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium text-slate-900 focus:bg-white focus:border-teal-500"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Xác nhận Mật khẩu Két mới</label>
                <input
                  type="password"
                  value={changeConfirmPass}
                  onChange={(e) => setChangeConfirmPass(e.target.value)}
                  placeholder="Nhập lại mật khẩu mới..."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] text-xs font-medium text-slate-900 focus:bg-white focus:border-teal-500"
                  required
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[var(--line)]">
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  onClick={() => setIsChangePassModalOpen(false)}
                >
                  Hủy
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  disabled={isChangingPass}
                >
                  {isChangingPass ? (
                    <>
                      <i className="ph ph-spinner animate-spin text-sm"></i>
                      <span>Đang tái mã hóa...</span>
                    </>
                  ) : (
                    <>
                      <i className="ph ph-check text-sm"></i>
                      <span>Cập nhật mật khẩu</span>
                    </>
                  )}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {confirmDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#12232B]/40 p-4">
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
    </div>
  );
}
