/**
 * permissionResolver.js — Bộ giải quyết phân quyền RBAC + Ghi đè chi tiết theo từng tài khoản
 * Nguyên tắc bảo mật:
 * - Mặc định kế thừa đúng vai trò (DIRECTOR, ACCOUNTANT, STATION_MGR, SALES) theo NAV_GROUPS.
 * - Cho phép bổ trợ cấp thêm (grant) hoặc thu hồi (revoke) từng phân hệ theo từng tài khoản.
 * - Các phân hệ bảo mật lõi (PROTECTED_CORE_MODULES) không cho phép cấp vượt vai trò ngoài DIRECTOR/ACCOUNTANT.
 * - Trang Tổng quan (dashboard) luôn mở cho người dùng đã đăng nhập hợp lệ.
 */

import { NAV_GROUPS } from '../constants/navConfig';

export const PROTECTED_CORE_MODULES = new Set([
  'accountant_vault',
  'settings',
  'audit_logs',
  'users',
  'hr_payroll',
]);

export const ALWAYS_ALLOWED_MODULES = new Set(['dashboard']);

export const ALL_NAV_ITEMS = NAV_GROUPS.flatMap((group) =>
  group.items.map((item) => ({
    ...item,
    groupId: group.id,
    groupTitle: group.title,
    groupIcon: group.icon,
    isProtectedCore: PROTECTED_CORE_MODULES.has(item.id),
  }))
);

export const normalizeCustomPermissions = (raw) => {
  if (!raw || typeof raw !== 'object') {
    return { grant: [], revoke: [] };
  }
  const grant = Array.from(
    new Set(
      (Array.isArray(raw.grant) ? raw.grant : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    )
  );
  const grantSet = new Set(grant);
  const revoke = Array.from(
    new Set(
      (Array.isArray(raw.revoke) ? raw.revoke : [])
        .map((id) => String(id || '').trim())
        .filter((id) => Boolean(id) && !grantSet.has(id) && !ALWAYS_ALLOWED_MODULES.has(id))
    )
  );
  return { grant, revoke };
};

export const getUserPermissionOverridesMap = (systemConfig) => {
  const map =
    systemConfig?.extra_config?.user_permissions_overrides ||
    systemConfig?.user_permissions_overrides ||
    {};
  return map && typeof map === 'object' ? map : {};
};

export const resolveUserPermissionOverrides = (userProfile, systemConfig = null) => {
  if (!userProfile) return { grant: [], revoke: [] };

  const overridesMap = getUserPermissionOverridesMap(systemConfig);
  const byId = userProfile.id ? overridesMap[String(userProfile.id)] : null;
  const byEmail = userProfile.email
    ? overridesMap[String(userProfile.email).trim().toLowerCase()]
    : null;
  const profilePerms = userProfile.custom_permissions || null;

  // Ưu tiên hợp nhất cả user_profiles.custom_permissions lẫn system_configs.extra_config.user_permissions_overrides
  const rawMerged = byId || byEmail || profilePerms || {};
  return normalizeCustomPermissions(rawMerged);
};

export const canGrantModuleToRole = (moduleId, roleCode) => {
  const role = String(roleCode || '').toUpperCase();
  if (ALWAYS_ALLOWED_MODULES.has(moduleId)) return false;
  if (PROTECTED_CORE_MODULES.has(moduleId)) {
    return role === 'DIRECTOR' || role === 'ACCOUNTANT';
  }
  return true;
};

/**
 * Kiểm tra người dùng hiện tại có được phép truy cập 1 item trong NAV_GROUPS hay không.
 */
export const canAccessNavItem = (item, userProfile, systemConfig = null) => {
  if (!item || !userProfile) return false;
  const roleCode = String(userProfile.role_code || userProfile.role || '').toUpperCase();
  if (ALWAYS_ALLOWED_MODULES.has(item.id)) return true;

  const baseAllowed = Array.isArray(item.roles) && item.roles.includes(roleCode);
  const { grant, revoke } = resolveUserPermissionOverrides(userProfile, systemConfig);

  // Chống tự khóa trang Cài đặt đối với Giám đốc
  if (item.id === 'settings' && roleCode === 'DIRECTOR') {
    return true;
  }

  if (revoke.includes(item.id)) {
    return false;
  }

  if (grant.includes(item.id)) {
    if (!canGrantModuleToRole(item.id, roleCode)) {
      return baseAllowed;
    }
    return true;
  }

  return baseAllowed;
};

export const canAccessModuleId = (moduleId, userProfile, systemConfig = null) => {
  const item = ALL_NAV_ITEMS.find((i) => i.id === moduleId);
  if (!item) return false;
  return canAccessNavItem(item, userProfile, systemConfig);
};

export const getEffectiveModuleState = (item, roleCode, overrides) => {
  const role = String(roleCode || '').toUpperCase();
  const baseAllowed = Array.isArray(item.roles) && item.roles.includes(role);
  const norm = normalizeCustomPermissions(overrides);

  if (ALWAYS_ALLOWED_MODULES.has(item.id)) {
    return { allowed: true, source: 'ALWAYS', baseAllowed: true };
  }
  if (norm.revoke.includes(item.id) && !(item.id === 'settings' && role === 'DIRECTOR')) {
    return { allowed: false, source: 'REVOKED', baseAllowed };
  }
  if (norm.grant.includes(item.id) && canGrantModuleToRole(item.id, role)) {
    return { allowed: true, source: 'GRANTED', baseAllowed };
  }
  return { allowed: baseAllowed, source: 'DEFAULT', baseAllowed };
};
