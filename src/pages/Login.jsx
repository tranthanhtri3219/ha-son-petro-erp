import React, { useState, useEffect } from 'react';
import { useAuth, LOCAL_DEV_PROFILES } from '../contexts/AuthContext';
import { getDataMode, isSupabaseMode } from '../utils/dataMode';
import { useData } from '../contexts/DataContext';
import { fetchPublicCompanyBranding } from '../services/adminComplianceService';
import BrandLogo from '../components/BrandLogo';
import { Badge, Button } from '../components/ui/IndustrialUI';

const REMEMBER_EMAIL_KEY = 'hsp_eoffice_remember_email';
const REMEMBER_FLAG_KEY = 'hsp_eoffice_remember_flag';

function getInitials(fullName = '') {
  const parts = String(fullName).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'NV';
  if (parts.length === 1) return parts[0].charAt(0).toUpperCase();
  return `${parts[parts.length - 2].charAt(0)}${parts[parts.length - 1].charAt(0)}`.toUpperCase();
}

export default function Login() {
  const {
    loginWithEmail,
    switchRole,
    loading,
    isSupabaseConfigured,
    isSupabaseProductionMode,
    mfaPending,
    enrollLoginMfa,
    verifyLoginMfa,
    cancelMfaPending,
  } = useAuth();
  const isDemoMode = !import.meta.env.PROD && getDataMode() === 'local' && !isSupabaseProductionMode && !isSupabaseConfigured;

  let companyLegal = {};
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const data = useData();
    companyLegal = data?.safeSystemConfig?.companyLegal || data?.systemConfig?.companyLegal || {};
  } catch (_e) {
    companyLegal = {};
  }

  const [publicBranding, setPublicBranding] = useState(null);

  useEffect(() => {
    if (!isSupabaseMode()) return undefined;
    let mounted = true;
    fetchPublicCompanyBranding().then((res) => {
      if (mounted && res?.data) setPublicBranding(res.data);
    });
    return () => { mounted = false; };
  }, []);

  const brandName =
    (publicBranding?.short_name || publicBranding?.company_name || companyLegal?.shortName || companyLegal?.companyName || '').trim() ||
    'Petro ERP';
  const resolvedLogoSrc = publicBranding?.logoUrl || companyLegal?.logoUrl || companyLegal?.logoDataUrl || undefined;
  const currentYear = new Date().getFullYear();

  const [rememberMe, setRememberMe] = useState(() => {
    try {
      const savedFlag = localStorage.getItem(REMEMBER_FLAG_KEY);
      return savedFlag !== null ? savedFlag === 'true' : true;
    } catch {
      return true;
    }
  });

  const [email, setEmail] = useState(() => {
    try {
      const savedEmail = localStorage.getItem(REMEMBER_EMAIL_KEY);
      if (savedEmail !== null) return savedEmail;
    } catch {
      // ignore storage read error
    }
    return isDemoMode ? LOCAL_DEV_PROFILES?.DIRECTOR?.email || '' : '';
  });

  const [password, setPassword] = useState(() => (isDemoMode ? '123456' : ''));
  const [showPass, setShowPass] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [showQuickRoles, setShowQuickRoles] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Tự động khởi tạo mã QR/Secret khi bước MFA yêu cầu đăng ký lần đầu (nextLevel === 'aal1')
  useEffect(() => {
    if (mfaPending?.needsEnroll && !mfaPending?.factorId && typeof enrollLoginMfa === 'function') {
      enrollLoginMfa().then((res) => {
        if (res && res.ok === false && res.error) {
          setErrorMsg(res.error);
        }
      });
    }
  }, [mfaPending?.needsEnroll, mfaPending?.factorId, enrollLoginMfa]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg('');

    try {
      localStorage.setItem(REMEMBER_FLAG_KEY, String(rememberMe));
      if (rememberMe) {
        localStorage.setItem(REMEMBER_EMAIL_KEY, email.trim());
      } else {
        localStorage.removeItem(REMEMBER_EMAIL_KEY);
      }
    } catch {
      // ignore storage write error
    }

    const res = await loginWithEmail(email, password);
    if (!res?.ok && !res?.mfaRequired) {
      setErrorMsg(res?.error || 'Email hoặc mật khẩu không chính xác. Vui lòng kiểm tra lại.');
    }
  };

  const handleVerifyMfa = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    const res = await verifyLoginMfa(totpCode, mfaPending?.factorId);
    if (!res?.ok) {
      setErrorMsg(res?.error || 'Mã OTP 6 số không đúng.');
    }
  };

  const handleCopySecret = async () => {
    if (!mfaPending?.secret || typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(mfaPending.secret);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      // ignore clipboard permission error
    }
  };

  const handleQuickLogin = async (roleKey) => {
    setErrorMsg('');
    await switchRole(roleKey);
  };

  const demoProfilesList = !import.meta.env.PROD && isDemoMode ? Object.values(LOCAL_DEV_PROFILES || {}) : [];
  const isMfaEnroll = Boolean(mfaPending?.needsEnroll);

  return (
    <div className="min-h-screen w-full flex flex-col items-center justify-center bg-[var(--bg)] text-[var(--ink)] px-4 py-8">
      <div className="w-full max-w-[420px] bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-lg)] p-6 sm:p-8 space-y-6">
        {/* Nhận diện thương hiệu */}
        <div className="flex items-center justify-between gap-3 pb-4 border-b border-[var(--line)]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-1.5 rounded-[var(--radius-md)] border border-[var(--line)] bg-[var(--surface-muted)] shrink-0">
              <BrandLogo
                size="sm"
                src={resolvedLogoSrc}
                alt={brandName}
                className="h-8 w-auto"
              />
            </div>
            <div className="min-w-0">
              <div className="text-[15px] font-bold text-[var(--ink)] truncate leading-tight">
                {brandName}
              </div>
              <div className="text-[11px] text-[var(--mute)] truncate mt-0.5">
                E-Office Quản trị Xăng dầu • TT99/2025
              </div>
            </div>
          </div>

          {isDemoMode && (
            <Badge tone="fuel" variant="soft" className="shrink-0">
              Demo Localhost
            </Badge>
          )}
        </div>

        {/* Tiêu đề form */}
        <div>
          <h1 className="text-[22px] leading-[30px] font-bold tracking-[-0.02em] text-[var(--ink)]">
            {mfaPending
              ? isMfaEnroll
                ? 'Thiết lập xác thực 2 lớp (AAL2)'
                : 'Xác thực bảo mật 2 lớp'
              : 'Đăng nhập hệ thống'}
          </h1>
          <p className="text-xs text-[var(--ink-2)] mt-1">
            {mfaPending
              ? isMfaEnroll
                ? 'Quét mã QR bằng ứng dụng Authenticator và nhập mã 6 chữ số để kích hoạt.'
                : 'Nhập mã xác thực TOTP 6 chữ số từ ứng dụng Authenticator.'
              : 'Vui lòng sử dụng tài khoản công vụ được cấp quyền.'}
          </p>
        </div>

        {/* Bước 2: MFA (Enroll hoặc Verify TOTP AAL2) */}
        {mfaPending ? (
          <form onSubmit={handleVerifyMfa} className="space-y-4 text-sm">
            <div className="p-3 rounded-[var(--radius-md)] bg-[var(--teal-soft)] border border-[var(--teal)]/25 text-xs text-[var(--teal)] space-y-1">
              <div className="font-semibold flex items-center gap-1.5">
                <i className="ph ph-shield-check text-base" />
                <span>
                  {isMfaEnroll ? 'Bắt buộc kích hoạt MFA AAL2' : 'Tài khoản đang xác thực AAL2'}
                </span>
              </div>
              <p className="leading-relaxed erp-mono">{mfaPending?.profile?.email}</p>
            </div>

            {isMfaEnroll && (
              <div className="p-3.5 rounded-[var(--radius-md)] bg-[var(--surface-muted)] border border-[var(--line)] space-y-3">
                {mfaPending?.qrCode ? (
                  <div className="flex flex-col items-center gap-2">
                    <div className="p-2 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)]">
                      <img
                        src={mfaPending.qrCode}
                        alt="Mã QR TOTP Authenticator"
                        className="w-36 h-36 object-contain"
                      />
                    </div>
                    {mfaPending?.secret && (
                      <div className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-sm)]">
                        <span className="text-[11px] erp-mono text-[var(--ink)] truncate">
                          {mfaPending.secret}
                        </span>
                        <button
                          type="button"
                          onClick={handleCopySecret}
                          className="text-[11px] font-medium text-[var(--teal)] shrink-0 cursor-pointer"
                        >
                          {copiedSecret ? 'Đã chép' : 'Sao chép'}
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 text-xs text-[var(--ink-2)]">
                    <span>Chưa có mã thiết lập TOTP.</span>
                    <button
                      type="button"
                      onClick={() => enrollLoginMfa()}
                      disabled={loading}
                      className="text-xs font-semibold text-[var(--teal)] cursor-pointer"
                    >
                      Tạo mã QR
                    </button>
                  </div>
                )}
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="p-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-xs text-[var(--flame)] font-medium flex items-start gap-2"
              >
                <i className="ph ph-warning-circle text-base shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div>
              <label htmlFor="mfa-totp" className="erp-label block text-[11px] font-medium text-[var(--ink-2)] mb-1.5">
                Mã xác thực 6 chữ số
              </label>
              <input
                id="mfa-totp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                required
                autoFocus
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                className="w-full h-10 px-4 bg-[var(--surface-muted)] border border-[var(--line)] rounded-[var(--radius-md)] text-center erp-mono text-lg font-bold tracking-[0.35em] text-[var(--ink)] focus:outline-none focus:border-[var(--teal)] focus:bg-[var(--surface)]"
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <Button
                type="button"
                variant="secondary"
                size="lg"
                onClick={() => {
                  setTotpCode('');
                  setErrorMsg('');
                  cancelMfaPending();
                }}
              >
                Quay lại
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="lg"
                disabled={loading || totpCode.length !== 6 || !mfaPending?.factorId}
                className="flex-1 justify-center"
              >
                <i className="ph ph-check-circle text-base" />
                <span>
                  {loading
                    ? 'Đang kiểm tra...'
                    : isMfaEnroll
                    ? 'Kích hoạt và đăng nhập'
                    : 'Xác nhận OTP'}
                </span>
              </Button>
            </div>
          </form>
        ) : (
          /* Biểu mẫu chính */
          <form onSubmit={handleSubmit} className="space-y-4 text-sm">
            {errorMsg && (
              <div
                role="alert"
                className="p-3 rounded-[var(--radius-md)] bg-[var(--flame-soft)] border border-[var(--flame)]/25 text-xs text-[var(--flame)] font-medium flex items-start gap-2"
              >
                <i className="ph ph-warning-circle text-base shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div>
              <label
                htmlFor="login-email"
                className="erp-label block text-[11px] font-medium text-[var(--ink-2)] mb-1.5"
              >
                Email công vụ
              </label>
              <div className="relative">
                <i className="ph ph-envelope-simple absolute left-3 top-1/2 -translate-y-1/2 text-[var(--mute)] text-base pointer-events-none" />
                <input
                  id="login-email"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="email@doanhnghiep.vn"
                  style={{ paddingLeft: '2.25rem' }}
                  className="w-full h-10 pr-4 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] text-[13px] text-[var(--ink)] placeholder:text-[var(--mute)] focus:outline-none focus:border-[var(--teal)] transition-colors"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="erp-label block text-[11px] font-medium text-[var(--ink-2)] mb-1.5"
              >
                Mật khẩu
              </label>
              <div className="relative">
                <i className="ph ph-lock-key absolute left-3 top-1/2 -translate-y-1/2 text-[var(--mute)] text-base pointer-events-none" />
                <input
                  id="login-password"
                  type={showPass ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Nhập mật khẩu..."
                  style={{ paddingLeft: '2.25rem' }}
                  className="w-full h-10 pr-10 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] text-[13px] text-[var(--ink)] placeholder:text-[var(--mute)] focus:outline-none focus:border-[var(--teal)] transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPass((prev) => !prev)}
                  aria-label={showPass ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--mute)] hover:text-[var(--ink)] p-1 rounded-[var(--radius-sm)] transition-colors cursor-pointer"
                >
                  <i className={`ph ${showPass ? 'ph-eye-slash' : 'ph-eye'} text-base`} />
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 text-xs pt-0.5">
              <label className="inline-flex items-center gap-2 text-[var(--ink-2)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="w-3.5 h-3.5 rounded-[var(--radius-sm)] border-[var(--line)] text-[var(--teal)]"
                />
                <span>Ghi nhớ đăng nhập</span>
              </label>
              <span className="text-[11px] text-[var(--mute)] text-right">
                Quên mật khẩu? Liên hệ Quản trị viên
              </span>
            </div>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              disabled={loading}
              className="w-full justify-center"
            >
              {loading ? (
                <>
                  <i className="ph ph-spinner-gap animate-spin text-base" />
                  <span>Đang xác thực...</span>
                </>
              ) : (
                <>
                  <i className="ph ph-sign-in text-base" />
                  <span>Đăng nhập hệ thống</span>
                </>
              )}
            </Button>
          </form>
        )}

        {/* Khối Đóng/Mở Đăng nhập nhanh 1 chạm (chỉ hiện ở chế độ Localhost/Demo, ẩn hoàn toàn ở PROD) */}
        {isDemoMode && demoProfilesList.length > 0 && (
          <div className="pt-4 border-t border-[var(--line)]">
            <button
              type="button"
              onClick={() => setShowQuickRoles((prev) => !prev)}
              aria-expanded={showQuickRoles}
              className="w-full flex items-center justify-between px-3 py-2 rounded-[var(--radius-md)] bg-[var(--surface-muted)] hover:border-[var(--teal)] border border-[var(--line)] text-xs font-medium text-[var(--ink)] transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <i className="ph ph-users-three text-[var(--teal)] text-base" />
                <span>Đăng nhập nhanh kiểm thử ({demoProfilesList.length} vai trò)</span>
              </span>
              <i
                className={`ph ph-caret-down text-[var(--mute)] transition-transform duration-200 ${
                  showQuickRoles ? 'rotate-180' : ''
                }`}
              />
            </button>

            {showQuickRoles && (
              <div className="mt-2.5 grid grid-cols-1 sm:grid-cols-2 gap-2">
                {demoProfilesList.map((prof) => {
                  const unitTag = prof.station_code || 'Văn phòng';
                  return (
                    <button
                      key={prof.key}
                      type="button"
                      onClick={() => handleQuickLogin(prof.key)}
                      title={`${prof.full_name} — ${prof.role_name} (${unitTag})`}
                      className="w-full px-2.5 py-2 bg-[var(--surface)] hover:bg-[var(--teal-soft)] border border-[var(--line)] hover:border-[var(--teal)] rounded-[var(--radius-md)] text-left flex items-center gap-2 transition-colors group min-w-0 cursor-pointer"
                    >
                      <span className="w-7 h-7 rounded-[var(--radius-sm)] bg-[var(--teal-soft)] text-[var(--teal)] font-semibold flex items-center justify-center text-[11px] shrink-0">
                        {getInitials(prof.full_name)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-[var(--ink)] truncate leading-tight">
                          {prof.full_name}
                        </p>
                        <p className="text-[11px] text-[var(--mute)] truncate leading-tight mt-0.5">
                          {prof.role_name} • {unitTag}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      <p className="mt-4 text-center text-[11px] text-[var(--mute)]">
        &copy; {currentYear} {brandName} • Bảo mật phân quyền theo vị trí công tác
      </p>
    </div>
  );
}
