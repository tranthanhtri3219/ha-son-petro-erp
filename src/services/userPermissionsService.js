/**
 * userPermissionsService.js — Dịch vụ quản trị tài khoản đăng nhập (user_profiles)
 * và phân quyền bổ trợ chi tiết theo từng tài khoản (Supabase Single Source of Truth).
 */

import { supabase, isSupabaseConfigured } from '../lib/supabaseClient.js';
import { isSupabaseMode } from '../utils/dataMode.js';
import { patchSystemConfigExtraRemote } from './adminComplianceService.js';
import { updateStaffStatusRpc } from './hrPayrollService.js';
import { normalizeCustomPermissions } from '../utils/permissionResolver.js';

const ROLE_LABELS = {
  DIRECTOR: 'Giám Đốc',
  ACCOUNTANT: 'Kế Toán Trưởng',
  STATION_MGR: 'Cửa Hàng Trưởng',
  SALES: 'Kinh Doanh',
};

const normalizeProfileRow = (row) => {
  if (!row) return null;
  const roleCode = String(row.role_code || row.role || 'SALES').toUpperCase();
  const status = String(
    row.status || (row.is_active === false ? 'DISABLED' : 'ACTIVE')
  ).toUpperCase();
  return {
    id: row.id,
    company_id: row.company_id || null,
    station_id: row.station_id || null,
    full_name: row.full_name || row.email || 'Người dùng',
    email: row.email || '',
    phone: row.phone || '',
    role_code: roleCode,
    role_name: ROLE_LABELS[roleCode] || roleCode,
    status,
    is_active: status === 'ACTIVE' && row.is_active !== false,
    mfa_required: Boolean(row.mfa_required || roleCode === 'DIRECTOR' || roleCode === 'ACCOUNTANT'),
    allowed_station_ids: Array.isArray(row.allowed_station_ids) ? row.allowed_station_ids : [],
    custom_permissions: normalizeCustomPermissions(row.custom_permissions),
    created_at: row.created_at || null,
  };
};

const isMissingRpcError = (err) => {
  const code = String(err?.code || '');
  const msg = String(err?.message || '').toLowerCase();
  return (
    code === '42883' ||
    code === 'PGRST202' ||
    msg.includes('could not find the function') ||
    msg.includes('does not exist')
  );
};

/**
 * Tải danh sách tài khoản đăng nhập thực (public.user_profiles) thuộc cùng công ty.
 */
export const fetchCompanyUserAccounts = async ({ companyId, currentUser = null } = {}) => {
  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    const fallback = currentUser ? [normalizeProfileRow(currentUser)].filter(Boolean) : [];
    return { data: fallback, error: null, mode: 'local' };
  }

  try {
    // 1. Thử RPC list_company_user_profiles_rpc (Migration 013 — có đủ custom_permissions)
    const rpcRes = await supabase.rpc('list_company_user_profiles_rpc');
    if (!rpcRes.error && Array.isArray(rpcRes.data?.users)) {
      return {
        data: rpcRes.data.users.map(normalizeProfileRow).filter(Boolean),
        error: null,
        mode: 'supabase',
        hasMigration013: true,
      };
    }

    // 2. Fallback an toàn trực tiếp bảng user_profiles (các cột lõi luôn có trên DB live)
    const { data, error } = await supabase
      .from('user_profiles')
      .select(
        'id, company_id, station_id, full_name, email, phone, role, role_code, status, is_active, mfa_required, allowed_station_ids, created_at'
      )
      .eq('company_id', companyId)
      .order('created_at', { ascending: true });

    if (error) {
      return { data: [], error: error.message || 'Không tải được danh sách tài khoản.', mode: 'supabase' };
    }

    return {
      data: (data || []).map(normalizeProfileRow).filter(Boolean),
      error: null,
      mode: 'supabase',
      hasMigration013: false,
    };
  } catch (err) {
    return {
      data: [],
      error: err?.message || 'Lỗi tải danh sách tài khoản công ty.',
      mode: 'supabase',
    };
  }
};

/**
 * Lưu phân quyền chi tiết (grant/revoke) + phạm vi trạm + trạng thái tài khoản lên Supabase.
 * - Tự gọi update_user_permissions_rpc nếu Migration 013 đã chạy.
 * - Đồng thời đồng bộ map `user_permissions_overrides` vào `system_configs.extra_config` trên Supabase
 *   để có hiệu lực tức thì ngay cả trước khi chạy SQL Migration 013.
 */
export const saveUserCustomPermissions = async ({
  companyId,
  actorUserId = null,
  targetUser,
  customPermissions,
  roleCode = null,
  status = null,
  allowedStationIds = null,
  currentOverridesMap = {},
} = {}) => {
  if (!targetUser?.id) {
    return { ok: false, error: 'Thiếu mã tài khoản cần phân quyền.' };
  }

  const normalizedPerms = normalizeCustomPermissions(customPermissions);
  const nextOverridesMap = { ...(currentOverridesMap || {}) };
  if (normalizedPerms.grant.length === 0 && normalizedPerms.revoke.length === 0) {
    delete nextOverridesMap[String(targetUser.id)];
  } else {
    nextOverridesMap[String(targetUser.id)] = normalizedPerms;
  }

  if (!isSupabaseMode() || !isSupabaseConfigured || !supabase || !companyId) {
    return {
      ok: true,
      nextOverridesMap,
      normalizedPerms,
      mode: 'local',
    };
  }

  let rpc013Applied = false;
  let profileUpdateWarning = null;

  try {
    // 1. Thử gọi RPC Migration 013 (cập nhật đồng thời custom_permissions + role + status + allowed_station_ids)
    const { error: rpcErr } = await supabase.rpc('update_user_permissions_rpc', {
      p_user_id: targetUser.id,
      p_custom_permissions: normalizedPerms,
      p_role_code: roleCode || null,
      p_status: status || null,
      p_allowed_station_ids: Array.isArray(allowedStationIds) ? allowedStationIds : null,
    });

    if (!rpcErr) {
      rpc013Applied = true;
    } else if (!isMissingRpcError(rpcErr)) {
      return { ok: false, error: rpcErr.message || 'Không thể lưu phân quyền qua RPC.' };
    }

    // 2. Nếu chưa có RPC 013 nhưng có thay đổi vai trò / trạng thái / trạm -> gọi update_staff_status_rpc (Migration 004)
    const changedMeta =
      (roleCode && roleCode !== targetUser.role_code) ||
      (status && status !== targetUser.status) ||
      (Array.isArray(allowedStationIds) &&
        JSON.stringify([...allowedStationIds].sort()) !==
          JSON.stringify([...(targetUser.allowed_station_ids || [])].sort()));

    if (!rpc013Applied && changedMeta) {
      const statusRes = await updateStaffStatusRpc({
        userId: targetUser.id,
        roleCode: roleCode || targetUser.role_code,
        status: status || targetUser.status,
        allowedStationIds: Array.isArray(allowedStationIds)
          ? allowedStationIds
          : targetUser.allowed_station_ids || [],
      });
      if (statusRes?.error) {
        profileUpdateWarning = statusRes.error;
      }
    }

    // 3. Lưu bền vững map user_permissions_overrides vào system_configs trên Supabase
    const cfgRes = await patchSystemConfigExtraRemote({
      companyId,
      patch: { user_permissions_overrides: nextOverridesMap },
      userId: actorUserId,
    });

    if (!cfgRes?.ok) {
      return {
        ok: false,
        error: cfgRes?.error || 'Không thể lưu cấu hình phân quyền chi tiết lên Supabase.',
      };
    }

    return {
      ok: true,
      nextOverridesMap,
      normalizedPerms,
      rpc013Applied,
      warning: profileUpdateWarning,
      mode: 'supabase',
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'Lỗi khi lưu phân quyền chi tiết.',
    };
  }
};
