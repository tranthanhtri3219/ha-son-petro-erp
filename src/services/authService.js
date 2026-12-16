import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode, isProductionBuild } from '../utils/dataMode.js';
import { clearSensitiveCachesOnLogoutAsync } from '../utils/safeStorage.js';
import { clearAllServiceCaches, writeAuditLog } from './serviceUtils.js';

export const PERSONAL_DATA_POLICY_VERSION = 'PDPL-VN-2026-v1';

const MFA_ENFORCED_ROLES = new Set(['DIRECTOR', 'ACCOUNTANT']);

const ROLE_LABELS = {
  DIRECTOR: 'Giám đốc',
  ACCOUNTANT: 'Kế toán trưởng',
  STATION_MGR: 'Cửa hàng trưởng',
  SALES: 'Kinh doanh',
};

/**
 * Chuẩn hóa hồ sơ người dùng từ Server DB (tuyệt đối không đọc role/company/station từ localStorage).
 */
export const normalizeServerProfile = (rawProfile) => {
  if (!rawProfile || typeof rawProfile !== 'object') return null;
  const roleCode = String(rawProfile.role_code || rawProfile.role || '').trim().toUpperCase();
  const status = String(
    rawProfile.status || (rawProfile.is_active === false ? 'DISABLED' : 'ACTIVE')
  )
    .trim()
    .toUpperCase();
  const allowedStations = Array.isArray(rawProfile.allowed_station_ids)
    ? rawProfile.allowed_station_ids.filter(Boolean)
    : [];
  const mfaRequired = Boolean(rawProfile.mfa_required) || MFA_ENFORCED_ROLES.has(roleCode);

  return {
    ...rawProfile,
    name: rawProfile.full_name || rawProfile.name || '',
    station_code: rawProfile.station_code || rawProfile.stations?.station_code || '',
    station_name: rawProfile.station_name || rawProfile.stations?.station_name || '',
    role: roleCode,
    role_code: roleCode,
    role_name: rawProfile.role_name || ROLE_LABELS[roleCode] || 'Nhân sự',
    status,
    is_active: status === 'ACTIVE' && rawProfile.is_active !== false,
    allowed_station_ids: allowedStations,
    mfa_required: mfaRequired,
  };
};

/**
 * Hàm thuần (pure evaluator) kiểm tra trạng thái tài khoản & chuẩn MFA AAL2:
 * - Thiếu hồ sơ hoặc status !== 'ACTIVE' (LOCKED / DISABLED) -> DENIED + yêu cầu signOut
 * - Role DIRECTOR / ACCOUNTANT hoặc mfa_required === true mà currentLevel !== 'aal2' -> MFA_REQUIRED
 *   + nextLevel === 'aal1' (hoặc chưa có factor verified) -> needsEnroll = true
 *   + nextLevel === 'aal2' (đã có factor verified) -> needsVerify = true
 */
export const evaluateSupabaseSessionSecurity = ({ profile, aalData, factors = [] } = {}) => {
  const normalized = normalizeServerProfile(profile);
  if (!normalized) {
    return {
      status: 'DENIED',
      reason: 'PROFILE_NOT_FOUND',
      mfaRequired: false,
      needsEnroll: false,
      needsVerify: false,
      shouldSignOut: true,
      error: 'Không tìm thấy hồ sơ phân quyền hợp lệ trên máy chủ.',
      profile: null,
    };
  }

  if (normalized.status !== 'ACTIVE' || !normalized.is_active) {
    return {
      status: 'DENIED',
      reason: normalized.status === 'LOCKED' ? 'ACCOUNT_LOCKED' : 'ACCOUNT_DISABLED',
      mfaRequired: false,
      needsEnroll: false,
      needsVerify: false,
      shouldSignOut: true,
      error:
        normalized.status === 'LOCKED'
          ? 'Tài khoản đang bị tạm khóa. Vui lòng liên hệ Ban Giám đốc.'
          : 'Tài khoản đã bị vô hiệu hóa trên hệ thống.',
      profile: null,
    };
  }

  const currentLevel = String(aalData?.currentLevel || 'aal1').toLowerCase();
  const nextLevel = String(aalData?.nextLevel || 'aal1').toLowerCase();
  const verifiedFactors = (Array.isArray(factors) ? factors : []).filter(
    (f) => f && f.status === 'verified'
  );

  const mustEnforceMfa =
    MFA_ENFORCED_ROLES.has(normalized.role_code) ||
    normalized.mfa_required === true ||
    verifiedFactors.length > 0;

  if (mustEnforceMfa && currentLevel !== 'aal2') {
    const hasVerifiedFactor = verifiedFactors.length > 0;
    const needsVerify = nextLevel === 'aal2' && hasVerifiedFactor;
    const needsEnroll = !needsVerify;

    return {
      status: 'MFA_REQUIRED',
      reason: needsEnroll ? 'MFA_ENROLL_REQUIRED' : 'MFA_VERIFY_REQUIRED',
      mfaRequired: true,
      needsEnroll,
      needsVerify,
      currentLevel,
      nextLevel,
      factorId: verifiedFactors[0]?.id || null,
      factors: verifiedFactors,
      shouldSignOut: false,
      error: null,
      profile: normalized,
    };
  }

  return {
    status: 'AUTHENTICATED',
    reason: 'OK',
    mfaRequired: false,
    needsEnroll: false,
    needsVerify: false,
    currentLevel,
    nextLevel,
    factorId: verifiedFactors[0]?.id || null,
    factors: verifiedFactors,
    shouldSignOut: false,
    error: null,
    profile: normalized,
  };
};

/**
 * Lấy thông tin hồ sơ phân quyền từ Supabase chỉ theo auth.uid() (userId).
 * Ở chế độ Supabase / PROD, TUYỆT ĐỐI KHÔNG đọc role/company/station từ localStorage.
 */
export const fetchUserProfile = async ({ userId, client = supabase } = {}) => {
  if (!userId || !client) return null;
  if (!isSupabaseConfigured && client === supabase) return null;

  try {
    const { data, error } = await client
      .from('user_profiles')
      .select(
        'id, company_id, station_id, full_name, email, phone, role, role_code, status, mfa_required, allowed_station_ids, is_active, consent_version, consent_accepted_at'
      )
      .eq('id', userId)
      .maybeSingle();

    if (error || !data) return null;
    let enriched = { ...data };
    if (enriched.station_id && (!enriched.station_code || !enriched.station_name)) {
      const { data: stRow } = await client
        .from('stations')
        .select('station_code, station_name')
        .eq('id', enriched.station_id)
        .maybeSingle();
      if (stRow) {
        enriched.station_code = stRow.station_code || enriched.station_code || '';
        enriched.station_name = stRow.station_name || enriched.station_name || '';
      }
    }
    const normalized = normalizeServerProfile(enriched);
    if (!normalized || normalized.status !== 'ACTIVE' || !normalized.is_active) {
      return {
        disabled: true,
        status: normalized?.status || 'DISABLED',
        ...normalized,
      };
    }
    return normalized;
  } catch (err) {
    console.warn('[authService] Lỗi tải user_profiles:', err);
    return null;
  }
};

/**
 * Đọc AAL level và danh sách yếu tố TOTP hiện tại từ Supabase Auth MFA.
 */
export const inspectSupabaseMfaState = async (client = supabase) => {
  if (!client?.auth?.mfa) {
    return {
      aalData: { currentLevel: 'aal1', nextLevel: 'aal1' },
      factors: [],
      error: 'MFA_CLIENT_UNAVAILABLE',
    };
  }
  try {
    const [aalRes, listRes] = await Promise.all([
      client.auth.mfa.getAuthenticatorAssuranceLevel(),
      client.auth.mfa.listFactors(),
    ]);
    return {
      aalData: aalRes?.data || { currentLevel: 'aal1', nextLevel: 'aal1' },
      factors: listRes?.data?.totp || [],
      error: aalRes?.error?.message || listRes?.error?.message || null,
    };
  } catch (err) {
    return {
      aalData: { currentLevel: 'aal1', nextLevel: 'aal1' },
      factors: [],
      error: err?.message || 'MFA_INSPECT_ERROR',
    };
  }
};

/**
 * Kiểm tra toàn diện phiên Supabase hiện hành (Profile ACTIVE + MFA AAL2).
 */
export const verifySupabaseSessionSecurity = async (session, client = supabase) => {
  const userId = session?.user?.id;
  if (!userId) {
    return {
      status: 'SIGNED_OUT',
      shouldSignOut: false,
      mfaRequired: false,
      profile: null,
    };
  }

  const profile = await fetchUserProfile({ userId, client });
  const { aalData, factors } = await inspectSupabaseMfaState(client);
  return evaluateSupabaseSessionSecurity({ profile, aalData, factors });
};

/**
 * Xử lý sự kiện onAuthStateChange của Supabase:
 * - SIGNED_OUT hoặc mất session -> dọn cache nhạy cảm (localStorage, sessionStorage, IndexedDB)
 * - SIGNED_IN / TOKEN_REFRESHED / MFA_CHALLENGE_VERIFIED -> kiểm tra lại Profile ACTIVE + MFA AAL2
 */
export const handleSupabaseAuthStateChange = async (
  event,
  session,
  {
    purgeCaches = clearSensitiveCachesOnLogoutAsync,
    clearMemoryCaches = clearAllServiceCaches,
    signOutFn = () => supabase?.auth?.signOut(),
    verifySessionFn = (sess) => verifySupabaseSessionSecurity(sess),
    onAuthenticated,
    onMfaRequired,
    onSignedOut,
  } = {}
) => {
  if (event === 'SIGNED_OUT' || event === 'TOKEN_REFRESH_FAILED' || !session?.user) {
    if (typeof clearMemoryCaches === 'function') clearMemoryCaches();
    if (typeof purgeCaches === 'function') await purgeCaches();
    if (typeof onSignedOut === 'function') onSignedOut({ event, reason: 'SIGNED_OUT' });
    return { status: 'SIGNED_OUT', purged: true };
  }

  const securityState = await verifySessionFn(session);
  if (securityState.status === 'DENIED') {
    if (typeof clearMemoryCaches === 'function') clearMemoryCaches();
    if (typeof purgeCaches === 'function') await purgeCaches();
    if (typeof signOutFn === 'function') {
      try {
        await signOutFn();
      } catch {
        // ignore signOut failure on invalid session
      }
    }
    if (typeof onSignedOut === 'function') {
      onSignedOut({ event, reason: securityState.reason, error: securityState.error });
    }
    return { status: 'DENIED', purged: true, error: securityState.error };
  }

  if (securityState.status === 'MFA_REQUIRED') {
    if (typeof onMfaRequired === 'function') onMfaRequired(securityState);
    return securityState;
  }

  if (typeof onAuthenticated === 'function') onAuthenticated(securityState);
  return securityState;
};

/**
 * Đăng nhập thật qua Supabase Auth signInWithPassword + kiểm tra ACTIVE + MFA AAL2.
 */
export const signInWithSupabasePassword = async (email, password) => {
  if (!isSupabaseConfigured || !supabase) {
    return {
      user: null,
      session: null,
      profile: null,
      mfaRequired: false,
      needsEnroll: false,
      needsVerify: false,
      error: 'Chưa cấu hình Supabase',
    };
  }
  const cleanEmail = (email || '').trim().toLowerCase();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: cleanEmail,
    password,
  });

  if (error || !data?.user) {
    return {
      user: null,
      session: null,
      profile: null,
      mfaRequired: false,
      needsEnroll: false,
      needsVerify: false,
      error:
        error?.message === 'Invalid login credentials'
          ? 'Email hoặc mật khẩu không chính xác.'
          : error?.message || 'Đăng nhập thất bại.',
    };
  }

  const securityState = await verifySupabaseSessionSecurity(data.session, supabase);
  if (securityState.status === 'DENIED') {
    await signOutAndPurge();
    return {
      user: null,
      session: null,
      profile: null,
      mfaRequired: false,
      needsEnroll: false,
      needsVerify: false,
      error: securityState.error || 'Tài khoản không có quyền truy cập hệ thống.',
    };
  }

  return {
    user: data.user,
    session: data.session,
    profile: securityState.profile,
    mfaRequired: securityState.mfaRequired,
    needsEnroll: securityState.needsEnroll,
    needsVerify: securityState.needsVerify,
    factorId: securityState.factorId,
    factors: securityState.factors,
    currentLevel: securityState.currentLevel,
    nextLevel: securityState.nextLevel,
    error: null,
  };
};

/**
 * Đăng ký TOTP MFA (dành cho DIRECTOR & ACCOUNTANT).
 */
export const enrollTotpMfa = async (friendlyName = 'HaSonPetro ERP Authenticator') => {
  if (!isSupabaseConfigured || !supabase) {
    return { factorId: null, qrCode: null, secret: null, error: 'Chế độ Local không hỗ trợ Supabase MFA' };
  }
  if (!globalThis.__hspMfaEnrollPromise) {
    globalThis.__hspMfaEnrollPromise = (async () => {
      try {
        const { data: listed } = await supabase.auth.mfa.listFactors();
        const stale = (listed?.all || []).filter(
          (f) => f.factor_type === 'totp' && f.status === 'unverified'
        );
        for (const f of stale) {
          await supabase.auth.mfa.unenroll({ factorId: f.id });
        }
      } catch {
        // Bo qua loi don factor chua kich hoat cu
      }
      return supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName,
      });
    })().finally(() => {
      globalThis.__hspMfaEnrollPromise = null;
    });
  }
  const { data, error } = await globalThis.__hspMfaEnrollPromise;
  if (error) return { factorId: null, qrCode: null, secret: null, error: error.message };
  return {
    factorId: data.id,
    qrCode: data.totp?.qr_code || null,
    secret: data.totp?.secret || null,
    uri: data.totp?.uri || null,
    error: null,
  };
};

/**
 * Xác thực mã 6 số TOTP (Challenge + Verify) và xác nhận nâng cấp lên AAL2.
 */
export const verifyTotpMfa = async (factorId, code) => {
  if (!isSupabaseConfigured || !supabase) {
    return { verified: false, error: 'Chưa cấu hình Supabase' };
  }
  const cleanCode = String(code || '').trim();
  if (!/^\d{6}$/.test(cleanCode)) {
    return { verified: false, error: 'Mã xác thực TOTP phải gồm 6 chữ số.' };
  }
  const { data: challengeData, error: challengeErr } = await supabase.auth.mfa.challenge({ factorId });
  if (challengeErr) return { verified: false, error: challengeErr.message };

  const { error: verifyErr } = await supabase.auth.mfa.verify({
    factorId,
    challengeId: challengeData.id,
    code: cleanCode,
  });
  if (verifyErr) return { verified: false, error: 'Mã OTP không đúng hoặc đã hết hạn.' };

  const { aalData } = await inspectSupabaseMfaState(supabase);
  if (String(aalData?.currentLevel || '').toLowerCase() !== 'aal2') {
    return { verified: false, error: 'Phiên chưa đạt mức xác thực AAL2.' };
  }
  return { verified: true, currentLevel: 'aal2', error: null };
};

export const listMfaFactors = async () => {
  if (!isSupabaseConfigured || !supabase) return { totp: [], error: null };
  try {
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error) return { totp: [], error: error.message };
    return { totp: data?.totp || [], error: null };
  } catch (err) {
    return { totp: [], error: err?.message || null };
  }
};

/**
 * Gọi Edge Function admin-user-lifecycle khi chạy chế độ Supabase.
 */
export const invokeAdminUserLifecycle = async (action, payload = {}) => {
  if ((!isSupabaseMode() && !isProductionBuild()) || !isSupabaseConfigured || !supabase) {
    return { data: null, error: 'Chức năng chỉ khả dụng ở chế độ Supabase.' };
  }
  try {
    const { data, error } = await supabase.functions.invoke('admin-user-lifecycle', {
      body: { action, ...payload },
    });
    if (error) return { data: null, error: error.message || 'Lỗi gọi admin-user-lifecycle' };
    if (data && data.ok === false) return { data: null, error: data.error || 'Từ chối thao tác nhân sự' };
    return { data, error: null };
  } catch (err) {
    return { data: null, error: err?.message || 'Lỗi kết nối Edge Function' };
  }
};

/**
 * Ghi nhận đồng ý xử lý dữ liệu cá nhân (PDPL - Nghị định 13/2023/NĐ-CP) lên máy chủ.
 */
export const submitPersonalDataConsent = async ({
  userId,
  companyId,
  stationId,
  fullName,
  role,
}) => {
  const acceptedAt = new Date().toISOString();
  if ((isSupabaseMode() || isProductionBuild()) && isSupabaseConfigured && supabase && userId) {
    await supabase
      .from('user_profiles')
      .update({
        consent_version: PERSONAL_DATA_POLICY_VERSION,
        consent_accepted_at: acceptedAt,
      })
      .eq('id', userId);
  }
  await writeAuditLog({
    companyId,
    stationId,
    actorId: userId,
    actorName: fullName,
    actorRole: role,
    actionType: 'PERSONAL_DATA_CONSENT_ACCEPTED',
    targetTable: 'user_profiles',
    targetId: userId || 'local-user',
    metadata: {
      policy_version: PERSONAL_DATA_POLICY_VERSION,
      accepted_at: acceptedAt,
    },
  });
  return { version: PERSONAL_DATA_POLICY_VERSION, acceptedAt };
};

/**
 * Đăng xuất an toàn: xóa cache bộ nhớ, localStorage/sessionStorage/IndexedDB và gọi Supabase signOut.
 */
export const signOutAndPurge = async () => {
  clearAllServiceCaches();
  await clearSensitiveCachesOnLogoutAsync();
  if (isSupabaseConfigured && supabase) {
    try {
      await supabase.auth.signOut();
    } catch {
      // ignore network error during logout
    }
  }
};
