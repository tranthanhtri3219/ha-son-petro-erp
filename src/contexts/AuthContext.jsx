import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { supabase, isSupabaseConfigured } from '../lib/supabaseClient';
import { isSupabaseMode, getDataMode, isLocalDemoMode } from '../utils/dataMode';
import {
  PERSONAL_DATA_POLICY_VERSION,
  signInWithSupabasePassword,
  enrollTotpMfa,
  verifyTotpMfa,
  submitPersonalDataConsent,
  signOutAndPurge,
  verifySupabaseSessionSecurity,
  handleSupabaseAuthStateChange,
} from '../services/authService';

const AuthContext = createContext();

const SESSION_STORAGE_KEY = 'hsp_eoffice_session';
const SWITCHER_STORAGE_KEY = 'hsp_show_role_switcher';

export const LOCAL_DEV_PROFILES = import.meta.env.PROD ? {} : {
  DIRECTOR: {
    key: 'DIRECTOR',
    id: 'demo-director',
    label: 'Phó Giám Đốc (Phạm Thị Yến)',
    full_name: 'Phạm Thị Yến',
    email: 'pgd@hasonpetro.vn',
    role_code: 'DIRECTOR',
    role: 'DIRECTOR',
    role_name: 'Phó Giám Đốc',
    assigned_station_id: 'ALL',
    station_id: null,
    station_code: null,
    station_name: 'Khối Văn Phòng',
  },
  ACCOUNTANT: {
    key: 'ACCOUNTANT',
    id: 'demo-accountant',
    label: 'Kế Toán Tổng Hợp (Trần Thành Trí)',
    full_name: 'Trần Thành Trí',
    email: 'ketoan@hasonpetro.vn',
    role_code: 'ACCOUNTANT',
    role: 'ACCOUNTANT',
    role_name: 'Kế Toán Tổng Hợp',
    assigned_station_id: 'ALL',
    station_id: null,
    station_code: null,
    station_name: 'Khối Văn Phòng',
  },
  SALES: {
    key: 'SALES',
    id: 'demo-sales',
    label: 'Kinh Doanh (Trần Văn Thịnh)',
    full_name: 'Trần Văn Thịnh',
    email: 'kinhdoanh@hasonpetro.vn',
    role_code: 'SALES',
    role: 'SALES',
    role_name: 'Nhân Viên Kinh Doanh',
    assigned_station_id: 'ALL',
    station_id: null,
    station_code: null,
    station_name: 'Phòng Kinh Doanh',
  },
  STATION_MGR_1: {
    key: 'STATION_MGR_1',
    id: 'demo-cht01',
    label: 'CHT Trạm 01 Tô Ký (Lê Trọng Hùng)',
    full_name: 'Lê Trọng Hùng',
    email: 'cht01@hasonpetro.vn',
    role_code: 'STATION_MGR',
    role: 'STATION_MGR',
    role_name: 'Cửa Hàng Trưởng',
    assigned_station_id: 'HSP-CH01',
    station_id: 1,
    station_code: 'HSP-CH01',
    station_name: 'Trạm Xăng Dầu Hà Sơn 01',
  },
  STATION_MGR_2: {
    key: 'STATION_MGR_2',
    id: 'demo-cht02',
    label: 'CHT Trạm 02 Thiên An (Nguyễn Văn Nam)',
    full_name: 'Nguyễn Văn Nam',
    email: 'cht02@hasonpetro.vn',
    role_code: 'STATION_MGR',
    role: 'STATION_MGR',
    role_name: 'Cửa Hàng Trưởng',
    assigned_station_id: 'HSP-CH02',
    station_id: 2,
    station_code: 'HSP-CH02',
    station_name: 'Trạm Xăng Dầu Hà Sơn 02',
  },
  STATION_MGR_3: {
    key: 'STATION_MGR_3',
    id: 'demo-cht03',
    label: 'CHT Trạm 03 Bình Chánh (Trần Văn Long)',
    full_name: 'Trần Văn Long',
    email: 'cht03@hasonpetro.vn',
    role_code: 'STATION_MGR',
    role: 'STATION_MGR',
    role_name: 'Cửa Hàng Trưởng',
    assigned_station_id: 'HSP-CH03',
    station_id: 3,
    station_code: 'HSP-CH03',
    station_name: 'Trạm Xăng Dầu Hà Sơn 03 (Bình Chánh)',
  },
  STATION_MGR_4: {
    key: 'STATION_MGR_4',
    id: 'demo-cht04',
    label: 'CHT Trạm 04 Củ Chi (Võ Thành Đạt)',
    full_name: 'Võ Thành Đạt',
    email: 'cht04@hasonpetro.vn',
    role_code: 'STATION_MGR',
    role: 'STATION_MGR',
    role_name: 'Cửa Hàng Trưởng',
    assigned_station_id: 'HSP-CH04',
    station_id: 4,
    station_code: 'HSP-CH04',
    station_name: 'Trạm Xăng Dầu Hà Sơn 04 (Củ Chi)',
  },
};

export function AuthProvider({ children }) {
  const dataMode = getDataMode();
  const supabaseLiveMode = isSupabaseMode();
  const strictServerAuth = import.meta.env.PROD || supabaseLiveMode;
  const allowLocalDevSwitcher = !import.meta.env.PROD && dataMode === 'local';

  // Ở chế độ supabase / PROD: CẤM đọc role_code, company_id, allowed_station_ids, mfa_required từ localStorage
  const [userProfile, setUserProfile] = useState(() => {
    if (strictServerAuth) return null;
    try {
      const saved = localStorage.getItem(SESSION_STORAGE_KEY);
      return saved ? JSON.parse(saved) : LOCAL_DEV_PROFILES.DIRECTOR;
    } catch {
      return LOCAL_DEV_PROFILES.DIRECTOR;
    }
  });

  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    if (strictServerAuth) return false;
    try {
      return Boolean(localStorage.getItem(SESSION_STORAGE_KEY));
    } catch {
      return false;
    }
  });

  // { status: 'MFA_REQUIRED', needsEnroll, needsVerify, factorId, qrCode, secret, uri, profile, factors, currentLevel, nextLevel }
  const [mfaPending, setMfaPending] = useState(null);
  const [consentRequired, setConsentRequired] = useState(false);

  const [showRoleSwitcher, setShowRoleSwitcher] = useState(() => {
    if (!allowLocalDevSwitcher) return false;
    try {
      const saved = localStorage.getItem(SWITCHER_STORAGE_KEY);
      return saved === null ? true : JSON.parse(saved);
    } catch {
      return true;
    }
  });

  const [loading, setLoading] = useState(false);

  const applyAuthenticatedState = useCallback((profile) => {
    setMfaPending(null);
    setUserProfile(profile);
    setIsAuthenticated(true);
    setConsentRequired(
      !profile?.consent_accepted_at || profile?.consent_version !== PERSONAL_DATA_POLICY_VERSION
    );
  }, []);

  const applyMfaPendingState = useCallback((securityState) => {
    setIsAuthenticated(false);
    setUserProfile(null);
    setConsentRequired(false);
    setMfaPending((prev) => ({
      status: 'MFA_REQUIRED',
      needsEnroll: Boolean(securityState.needsEnroll),
      needsVerify: Boolean(securityState.needsVerify),
      currentLevel: securityState.currentLevel || 'aal1',
      nextLevel: securityState.nextLevel || 'aal1',
      factorId: securityState.factorId || prev?.factorId || null,
      qrCode: prev?.qrCode || null,
      secret: prev?.secret || null,
      uri: prev?.uri || null,
      profile: securityState.profile,
      factors: securityState.factors || [],
    }));
  }, []);

  const clearAuthState = useCallback(() => {
    setMfaPending(null);
    setConsentRequired(false);
    setIsAuthenticated(false);
    setUserProfile(null);
  }, []);

  // Khôi phục phiên & lắng nghe onAuthStateChange khi ở chế độ Supabase / PROD
  useEffect(() => {
    if (!strictServerAuth || !isSupabaseConfigured || !supabase) return;
    let mounted = true;

    const syncSupabaseSession = async () => {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (error || !data?.session?.user) {
          if (mounted) clearAuthState();
          return;
        }
        const securityState = await verifySupabaseSessionSecurity(data.session, supabase);
        if (!mounted) return;

        if (securityState.status === 'DENIED') {
          await signOutAndPurge();
          if (mounted) clearAuthState();
          return;
        }
        if (securityState.status === 'MFA_REQUIRED') {
          applyMfaPendingState(securityState);
          return;
        }
        if (securityState.status === 'AUTHENTICATED' && securityState.profile) {
          applyAuthenticatedState(securityState.profile);
        }
      } catch (err) {
        console.warn('[AuthContext] Lỗi đồng bộ phiên Supabase:', err);
        if (mounted) clearAuthState();
      }
    };

    syncSupabaseSession();

    const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
      if (!mounted) return;
      handleSupabaseAuthStateChange(event, session, {
        verifySessionFn: (sess) => verifySupabaseSessionSecurity(sess, supabase),
        signOutFn: () => supabase.auth.signOut(),
        onAuthenticated: (state) => {
          if (mounted && state?.profile) applyAuthenticatedState(state.profile);
        },
        onMfaRequired: (state) => {
          if (mounted) applyMfaPendingState(state);
        },
        onSignedOut: () => {
          if (mounted) clearAuthState();
        },
      });
    });

    return () => {
      mounted = false;
      authListener?.subscription?.unsubscribe();
    };
  }, [strictServerAuth, applyAuthenticatedState, applyMfaPendingState, clearAuthState]);

  const toggleRoleSwitcher = (val) => {
    if (strictServerAuth) return;
    setShowRoleSwitcher(val);
    try {
      localStorage.setItem(SWITCHER_STORAGE_KEY, JSON.stringify(val));
    } catch (e) {
      console.error(e);
    }
  };

  const fetchUserProfileByEmail = async (email) => {
    if (strictServerAuth) return null;
    if (!isSupabaseConfigured || !supabase) return null;
    try {
      const { data, error } = await supabase
        .from('user_profiles')
        .select(`
          id,
          company_id,
          full_name,
          email,
          phone,
          role,
          role_code,
          station_id,
          allowed_station_ids,
          status,
          is_active,
          stations ( station_code, station_name )
        `)
        .eq('email', email.trim().toLowerCase())
        .maybeSingle();

      if (error || !data) return null;

      const resolvedRole = String(data.role_code || data.role || 'STATION_MGR').toUpperCase();
      const roleLabels = {
        DIRECTOR: 'Giám Đốc',
        ACCOUNTANT: 'Kế Toán Trưởng',
        STATION_MGR: 'Cửa Hàng Trưởng',
        SALES: 'Kinh Doanh',
      };

      return {
        id: data.id,
        company_id: data.company_id || null,
        full_name: data.full_name,
        email: data.email,
        phone: data.phone || null,
        role_code: resolvedRole,
        role_name: roleLabels[resolvedRole] || 'Nhân sự',
        station_id: data.station_id,
        allowed_station_ids: Array.isArray(data.allowed_station_ids) ? data.allowed_station_ids : [],
        station_code: data.stations?.station_code || null,
        station_name: data.stations?.station_name || 'Khối Văn Phòng',
      };
    } catch {
      return null;
    }
  };

  // Đăng nhập bằng Email & Mật khẩu
  const loginWithEmail = async (email, password) => {
    setLoading(true);
    const cleanEmail = (email || '').trim().toLowerCase();

    try {
      // CHẾ ĐỘ SUPABASE / PROD: BẮT BUỘC xác thực thật + kiểm tra status === 'ACTIVE' + MFA AAL2
      if (strictServerAuth) {
        const res = await signInWithSupabasePassword(cleanEmail, password);
        if (res.error || !res.profile) {
          clearAuthState();
          setLoading(false);
          return {
            ok: false,
            error: res.error || 'Tài khoản chưa được cấp quyền trên hệ thống.',
          };
        }

        if (res.mfaRequired) {
          applyMfaPendingState({
            needsEnroll: res.needsEnroll,
            needsVerify: res.needsVerify,
            currentLevel: res.currentLevel,
            nextLevel: res.nextLevel,
            factorId: res.factorId,
            factors: res.factors || [],
            profile: res.profile,
          });
          setLoading(false);
          return {
            ok: false,
            mfaRequired: true,
            needsEnroll: res.needsEnroll,
            needsVerify: res.needsVerify,
          };
        }

        applyAuthenticatedState(res.profile);
        setLoading(false);
        return { ok: true, profile: res.profile };
      }

      // CHẾ ĐỘ LOCAL DEMO (chỉ khi !PROD và VITE_DATA_MODE=local)
      if (isSupabaseConfigured && supabase) {
        await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
      }

      const matchedDemo = isLocalDemoMode()
        ? Object.values(LOCAL_DEV_PROFILES).find((p) => p.email.toLowerCase() === cleanEmail)
        : null;
      const dbProfile = await fetchUserProfileByEmail(cleanEmail);

      if (!matchedDemo && !dbProfile) {
        setLoading(false);
        return {
          ok: false,
          error: 'Email không tồn tại trong danh sách nhân sự hệ thống.',
        };
      }

      if (password && password.length < 4) {
        setLoading(false);
        return {
          ok: false,
          error: 'Mật khẩu không hợp lệ (tối thiểu 6 ký tự).',
        };
      }

      const finalProfile = dbProfile
        ? { ...(matchedDemo || {}), ...dbProfile }
        : matchedDemo;

      setUserProfile(finalProfile);
      setIsAuthenticated(true);
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(finalProfile));
      setLoading(false);
      return { ok: true, profile: finalProfile };
    } catch (err) {
      setLoading(false);
      return { ok: false, error: err.message || 'Lỗi đăng nhập hệ thống' };
    }
  };

  // Đăng ký TOTP mới ngay tại màn hình Login khi nextLevel === 'aal1'
  const enrollLoginMfa = async () => {
    if (!mfaPending?.profile) {
      return { ok: false, error: 'Không tìm thấy phiên chờ thiết lập MFA.' };
    }
    setLoading(true);
    const res = await enrollTotpMfa(`HaSonPetro-${mfaPending.profile.email || 'ERP'}`);
    setLoading(false);
    if (res.error || !res.factorId) {
      return { ok: false, error: res.error || 'Không thể khởi tạo mã QR Authenticator.' };
    }
    setMfaPending((prev) =>
      prev
        ? {
            ...prev,
            factorId: res.factorId,
            qrCode: res.qrCode,
            secret: res.secret,
            uri: res.uri,
          }
        : prev
    );
    return { ok: true, factorId: res.factorId, qrCode: res.qrCode, secret: res.secret };
  };

  // Xác thực bước 2 TOTP MFA khi đăng nhập Supabase (nâng phiên lên AAL2)
  const verifyLoginMfa = async (totpCode, factorIdOverride = null) => {
    const targetFactorId = factorIdOverride || mfaPending?.factorId;
    if (!targetFactorId) {
      return { ok: false, error: 'Không tìm thấy yếu tố xác thực TOTP.' };
    }
    setLoading(true);
    const res = await verifyTotpMfa(targetFactorId, totpCode);
    if (!res.verified) {
      setLoading(false);
      return { ok: false, error: res.error || 'Mã OTP không hợp lệ.' };
    }
    const prof = mfaPending?.profile;
    if (!prof) {
      setLoading(false);
      return { ok: false, error: 'Không tìm thấy hồ sơ người dùng.' };
    }
    applyAuthenticatedState(prof);
    setLoading(false);
    return { ok: true, profile: prof };
  };

  const cancelMfaPending = async () => {
    clearAuthState();
    await signOutAndPurge();
  };

  // Xác nhận đồng ý xử lý dữ liệu cá nhân (PDPL - lần đăng nhập đầu tiên)
  const acceptPersonalDataConsent = async () => {
    if (!userProfile) return;
    const result = await submitPersonalDataConsent({
      userId: userProfile.id,
      companyId: userProfile.company_id || null,
      stationId: userProfile.station_id || null,
      fullName: userProfile.full_name || userProfile.name,
      role: userProfile.role_code || userProfile.role,
    });
    setUserProfile((prev) =>
      prev
        ? {
            ...prev,
            consent_version: result.version,
            consent_accepted_at: result.acceptedAt,
          }
        : prev
    );
    setConsentRequired(false);
    return result;
  };

  // Chuyển nhanh vai trò (CHỈ cho phép khi !PROD và VITE_DATA_MODE === 'local')
  const switchRole = async (roleKey) => {
    if (strictServerAuth || !isLocalDemoMode()) return;
    const fallbackProfile = LOCAL_DEV_PROFILES[roleKey] || LOCAL_DEV_PROFILES.DIRECTOR;
    if (!fallbackProfile) return;
    setLoading(true);
    const dbProfile = await fetchUserProfileByEmail(fallbackProfile.email);
    const finalProfile = dbProfile
      ? { ...fallbackProfile, ...dbProfile }
      : fallbackProfile;

    setUserProfile(finalProfile);
    setIsAuthenticated(true);
    try {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(finalProfile));
    } catch (e) {
      console.error(e);
    }
    setLoading(false);
  };

  // Đăng xuất khỏi hệ thống & xóa sạch toàn bộ cache nhạy cảm
  const logout = async () => {
    await signOutAndPurge();
    clearAuthState();
    if (!strictServerAuth) {
      // Ở chế độ Local Demo sau khi logout giữ trạng thái chưa đăng nhập để về trang Login
      setUserProfile(null);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        userProfile,
        isAuthenticated,
        loading,
        isSupabaseConfigured,
        dataMode,
        isSupabaseProductionMode: supabaseLiveMode,
        mfaPending,
        consentRequired,
        enrollLoginMfa,
        verifyLoginMfa,
        cancelMfaPending,
        acceptPersonalDataConsent,
        showRoleSwitcher: allowLocalDevSwitcher ? showRoleSwitcher : false,
        toggleRoleSwitcher,
        loginWithEmail,
        switchRole,
        switchDemoRole: switchRole,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
