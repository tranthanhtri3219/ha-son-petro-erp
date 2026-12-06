import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useData } from '../../contexts/DataContext';
import { NAV_GROUPS } from '../../constants/navConfig';
import {
  ALWAYS_ALLOWED_MODULES,
  PROTECTED_CORE_MODULES,
  canGrantModuleToRole,
  getEffectiveModuleState,
  getUserPermissionOverridesMap,
  normalizeCustomPermissions,
} from '../../utils/permissionResolver';
import {
  fetchCompanyUserAccounts,
  saveUserCustomPermissions,
} from '../../services/userPermissionsService';
import { Badge, Button } from '../ui/IndustrialUI';

const ROLE_OPTIONS = [
  { code: 'DIRECTOR', label: 'Giám Đốc (DIRECTOR)' },
  { code: 'ACCOUNTANT', label: 'Kế Toán Trưởng (ACCOUNTANT)' },
  { code: 'STATION_MGR', label: 'Cửa Hàng Trưởng (STATION_MGR)' },
  { code: 'SALES', label: 'Kinh Doanh (SALES)' },
];

const STATUS_OPTIONS = [
  { code: 'ACTIVE', label: 'Đang hoạt động' },
  { code: 'LOCKED', label: 'Tạm khóa' },
  { code: 'DISABLED', label: 'Ngưng kích hoạt' },
];

export default function PermissionsTab() {
  const { userProfile } = useAuth();
  const {
    stations = [],
    systemConfig,
    updateSystemConfig,
    refreshAdminComplianceBundle,
    logAuditEvent,
  } = useData();

  const callerRole = String(userProfile?.role_code || userProfile?.role || '').toUpperCase();
  const isDirector = callerRole === 'DIRECTOR';
  const canManage = callerRole === 'DIRECTOR' || callerRole === 'ACCOUNTANT';

  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [selectedUserId, setSelectedUserId] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Draft state cho tài khoản đang chọn
  const [draftRole, setDraftRole] = useState('SALES');
  const [draftStatus, setDraftStatus] = useState('ACTIVE');
  const [draftStations, setDraftStations] = useState([]);
  const [draftPerms, setDraftPerms] = useState({ grant: [], revoke: [] });

  const [isSaving, setIsSaving] = useState(false);
  const [notice, setNotice] = useState({ tone: '', text: '' });

  const overridesMap = useMemo(
    () => getUserPermissionOverridesMap(systemConfig),
    [systemConfig]
  );

  const loadAccounts = async () => {
    setLoading(true);
    setLoadError('');
    const res = await fetchCompanyUserAccounts({
      companyId: userProfile?.company_id,
      currentUser: userProfile,
    });
    if (res.error) {
      setLoadError(res.error);
    }
    const list = Array.isArray(res.data) ? res.data : [];
    setAccounts(list);
    if (list.length > 0 && !list.some((u) => String(u.id) === String(selectedUserId))) {
      setSelectedUserId(String(list[0].id));
    }
    setLoading(false);
  };

  useEffect(() => {
    loadAccounts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userProfile?.company_id]);

  const selectedAccount = useMemo(
    () => accounts.find((u) => String(u.id) === String(selectedUserId)) || accounts[0] || null,
    [accounts, selectedUserId]
  );

  // Đồng bộ form draft mỗi khi đổi tài khoản đang chọn hoặc overridesMap thay đổi
  useEffect(() => {
    if (!selectedAccount) return;
    setDraftRole(selectedAccount.role_code || 'SALES');
    setDraftStatus(selectedAccount.status || 'ACTIVE');
    setDraftStations(Array.isArray(selectedAccount.allowed_station_ids) ? selectedAccount.allowed_station_ids : []);
    const storedOverride =
      overridesMap[String(selectedAccount.id)] ||
      selectedAccount.custom_permissions ||
      { grant: [], revoke: [] };
    setDraftPerms(normalizeCustomPermissions(storedOverride));
  }, [selectedAccount, overridesMap]);

  const filteredAccounts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return accounts;
    return accounts.filter(
      (u) =>
        String(u.full_name || '').toLowerCase().includes(q) ||
        String(u.email || '').toLowerCase().includes(q) ||
        String(u.role_name || '').toLowerCase().includes(q)
    );
  }, [accounts, searchQuery]);

  const isTargetProtectedDirector =
    selectedAccount?.role_code === 'DIRECTOR' && !isDirector;
  const isSelfAccount =
    selectedAccount && userProfile && String(selectedAccount.id) === String(userProfile.id);

  // Bật/tắt 1 phân hệ theo mô hình RBAC + Override (grant / revoke)
  const handleToggleModule = (item) => {
    if (!selectedAccount || !canManage || isTargetProtectedDirector) return;
    if (ALWAYS_ALLOWED_MODULES.has(item.id)) return;
    if (item.id === 'settings' && draftRole === 'DIRECTOR') return;

    const baseAllowed = Array.isArray(item.roles) && item.roles.includes(draftRole);
    const current = getEffectiveModuleState(item, draftRole, draftPerms);

    // Nếu đang TẮT -> muốn BẬT
    if (!current.allowed) {
      if (!baseAllowed && !canGrantModuleToRole(item.id, draftRole)) {
        setNotice({
          tone: 'flame',
          text: `Phân hệ "${item.label}" thuộc nhóm bảo mật lõi — chỉ Giám đốc hoặc Kế toán trưởng mới được cấp quyền.`,
        });
        return;
      }
      setDraftPerms((prev) => {
        const nextRevoke = prev.revoke.filter((id) => id !== item.id);
        const nextGrant = baseAllowed
          ? prev.grant.filter((id) => id !== item.id)
          : Array.from(new Set([...prev.grant, item.id]));
        return { grant: nextGrant, revoke: nextRevoke };
      });
      return;
    }

    // Nếu đang BẬT -> muốn TẮT
    setDraftPerms((prev) => {
      const nextGrant = prev.grant.filter((id) => id !== item.id);
      const nextRevoke = baseAllowed
        ? Array.from(new Set([...prev.revoke, item.id]))
        : prev.revoke.filter((id) => id !== item.id);
      return { grant: nextGrant, revoke: nextRevoke };
    });
  };

  const handleToggleStation = (stationId) => {
    if (!canManage || isTargetProtectedDirector) return;
    const sid = String(stationId);
    setDraftStations((prev) =>
      prev.map(String).includes(sid)
        ? prev.filter((x) => String(x) !== sid)
        : [...prev, stationId]
    );
  };

  const handleResetToRoleDefault = () => {
    if (!canManage || isTargetProtectedDirector) return;
    setDraftPerms({ grant: [], revoke: [] });
    setNotice({
      tone: 'ok',
      text: 'Đã đặt lại ma trận về mặc định theo vai trò. Bấm "Lưu phân quyền" để áp dụng lên Supabase.',
    });
  };

  const handleSavePermissions = async () => {
    if (!selectedAccount || !canManage || isTargetProtectedDirector || isSaving) return;
    setNotice({ tone: '', text: '' });

    if (draftRole === 'STATION_MGR' && draftStations.length === 0) {
      setNotice({
        tone: 'flame',
        text: 'Vai trò Cửa Hàng Trưởng bắt buộc phải chọn ít nhất 1 trạm xăng phụ trách.',
      });
      return;
    }

    setIsSaving(true);
    try {
      const res = await saveUserCustomPermissions({
        companyId: userProfile?.company_id,
        actorUserId: userProfile?.id,
        targetUser: selectedAccount,
        customPermissions: draftPerms,
        roleCode: draftRole,
        status: draftStatus,
        allowedStationIds: draftStations,
        currentOverridesMap: overridesMap,
      });

      if (!res?.ok) {
        setNotice({ tone: 'flame', text: res?.error || 'Không thể lưu phân quyền.' });
        return;
      }

      // Cập nhật ngay vào systemConfig đang chạy để Sidebar & Route Guard ăn quyền tức thì
      if (typeof updateSystemConfig === 'function') {
        updateSystemConfig({
          extra_config: {
            ...(systemConfig?.extra_config || {}),
            user_permissions_overrides: res.nextOverridesMap,
          },
        });
      }

      if (typeof logAuditEvent === 'function') {
        logAuditEvent({
          action: 'UPDATE_USER_PERMISSIONS',
          action_name: `Cập nhật phân quyền chi tiết cho ${selectedAccount.full_name}`,
          module: 'Settings.Permissions',
          actor: userProfile?.full_name || 'Admin',
          details: `Vai trò: ${draftRole} · Cấp thêm: ${draftPerms.grant.length} · Thu hồi: ${draftPerms.revoke.length} · Trạm: ${draftStations.length}`,
        });
      }

      if (typeof refreshAdminComplianceBundle === 'function') {
        await refreshAdminComplianceBundle({ silent: true });
      }
      await loadAccounts();

      setNotice({
        tone: 'ok',
        text: res.warning
          ? `Đã lưu phân quyền bổ trợ cho ${selectedAccount.full_name}. Lưu ý cập nhật vai trò/trạm: ${res.warning}`
          : `✓ Đã lưu phân quyền chi tiết cho ${selectedAccount.full_name} lên Supabase thành công!`,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const overrideSummary = useMemo(() => {
    const g = draftPerms.grant.length;
    const r = draftPerms.revoke.length;
    return { g, r, total: g + r };
  }, [draftPerms]);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
        <div>
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <i className="ph ph-shield-check text-[var(--teal)] text-lg" />
            <span>Phân Quyền Chi Tiết Theo Từng Tài Khoản (Bổ Trợ RBAC)</span>
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Mỗi tài khoản mặc định hưởng quyền theo Vai trò, sau đó có thể <b>Cấp thêm</b> hoặc <b>Thu hồi</b> từng phân hệ riêng biệt và gán phạm vi trạm phụ trách.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          icon="ph-arrows-clockwise"
          onClick={loadAccounts}
          disabled={loading}
        >
          Tải lại danh sách
        </Button>
      </div>

      {notice.text && (
        <div
          className={`px-3.5 py-2.5 rounded-[var(--radius-md)] border text-xs font-semibold flex items-center justify-between gap-2 ${
            notice.tone === 'flame'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice({ tone: '', text: '' })}
            className="text-current opacity-70 hover:opacity-100 cursor-pointer"
          >
            <i className="ph ph-x" />
          </button>
        </div>
      )}

      {loadError && (
        <div className="px-3.5 py-2.5 rounded-[var(--radius-md)] bg-amber-50 border border-amber-200 text-xs text-amber-900">
          {loadError}
        </div>
      )}

      {/* Bố cục 2 cột: Trái danh sách tài khoản đăng nhập thật, Phải ma trận phân quyền */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* CỘT TRÁI: Danh sách tài khoản đăng nhập (user_profiles) */}
        <div className="lg:col-span-4 border border-slate-200 rounded-[var(--radius-lg)] overflow-hidden bg-slate-50/40">
          <div className="p-3 border-b border-slate-200 bg-white space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800">
                Tài khoản đã tạo ({accounts.length})
              </span>
              <span className="text-[11px] text-slate-400">Nguồn: user_profiles</span>
            </div>
            <div className="relative">
              <i className="ph ph-magnifying-glass text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 text-xs" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm tên, email, vai trò..."
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-[var(--radius-md)] focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="divide-y divide-slate-200/70 max-h-[560px] overflow-y-auto">
            {loading ? (
              <div className="p-6 text-center text-xs text-slate-400">
                Đang tải danh sách tài khoản...
              </div>
            ) : filteredAccounts.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">
                Chưa tìm thấy tài khoản nào trong công ty.
              </div>
            ) : (
              filteredAccounts.map((acc) => {
                const active = selectedAccount && String(selectedAccount.id) === String(acc.id);
                const ov = normalizeCustomPermissions(
                  overridesMap[String(acc.id)] || acc.custom_permissions
                );
                const initials = String(acc.full_name || acc.email || 'U')
                  .split(/\s+/)
                  .slice(-2)
                  .map((w) => w[0])
                  .join('')
                  .toUpperCase();

                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => {
                      setSelectedUserId(String(acc.id));
                      setNotice({ tone: '', text: '' });
                    }}
                    className={`w-full p-3 text-left transition-colors flex items-start gap-2.5 cursor-pointer ${
                      active
                        ? 'bg-[#E8F7F4] border-l-[3px] border-l-[var(--teal)]'
                        : 'bg-white hover:bg-slate-50 border-l-[3px] border-l-transparent'
                    }`}
                  >
                    <div className="w-8 h-8 rounded-full bg-[var(--teal-soft)] text-[var(--teal)] font-bold text-xs flex items-center justify-center shrink-0">
                      {initials}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs font-bold text-slate-900 truncate">
                          {acc.full_name}
                        </span>
                        <Badge tone={acc.is_active ? 'ok' : 'flame'} variant="soft">
                          {acc.is_active ? 'Hoạt động' : 'Khóa'}
                        </Badge>
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">{acc.email}</div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1">
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold">
                          {acc.role_name}
                        </span>
                        {ov.grant.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                            +{ov.grant.length} cấp thêm
                          </span>
                        )}
                        {ov.revoke.length > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-bold">
                            -{ov.revoke.length} thu hồi
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* CỘT PHẢI: Chi tiết Vai trò, Phạm vi Trạm & Ma trận Phân quyền */}
        <div className="lg:col-span-8 space-y-4">
          {!selectedAccount ? (
            <div className="p-8 text-center border border-dashed border-slate-200 rounded-[var(--radius-lg)] text-xs text-slate-500">
              Chọn một tài khoản bên trái để thiết lập phân quyền chi tiết.
            </div>
          ) : (
            <>
              {/* Thông tin tài khoản + Vai trò + Trạng thái + Trạm phụ trách */}
              <div className="p-4 border border-slate-200 rounded-[var(--radius-lg)] bg-slate-50/50 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <span>{selectedAccount.full_name}</span>
                      {isSelfAccount && (
                        <span className="px-2 py-0.5 rounded bg-teal-100 text-teal-800 text-[10px] font-bold">
                          Tài khoản hiện tại
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500">{selectedAccount.email}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      icon="ph-arrow-counter-clockwise"
                      onClick={handleResetToRoleDefault}
                      disabled={isTargetProtectedDirector || overrideSummary.total === 0}
                    >
                      Mặc định theo vai trò
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      icon="ph-floppy-disk"
                      onClick={handleSavePermissions}
                      disabled={isTargetProtectedDirector || isSaving}
                    >
                      {isSaving ? 'Đang lưu...' : 'Lưu phân quyền'}
                    </Button>
                  </div>
                </div>

                {isTargetProtectedDirector && (
                  <div className="p-2.5 rounded-[var(--radius-md)] bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-900">
                    Chỉ tài khoản Giám Đốc (DIRECTOR) mới được chỉnh sửa phân quyền của tài khoản Giám Đốc.
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Vai trò gốc (RBAC)
                    </label>
                    <select
                      value={draftRole}
                      onChange={(e) => setDraftRole(e.target.value)}
                      disabled={isTargetProtectedDirector || isSelfAccount}
                      className="w-full px-3 py-2 bg-white border border-slate-200 rounded-[var(--radius-md)] font-semibold text-slate-900 disabled:opacity-60"
                    >
                      {ROLE_OPTIONS.filter((r) => isDirector || r.code !== 'DIRECTOR').map((r) => (
                        <option key={r.code} value={r.code}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Trạng thái tài khoản
                    </label>
                    <select
                      value={draftStatus}
                      onChange={(e) => setDraftStatus(e.target.value)}
                      disabled={isTargetProtectedDirector || isSelfAccount}
                      className="w-full px-3 py-2 bg-white border border-slate-200 rounded-[var(--radius-md)] font-semibold text-slate-900 disabled:opacity-60"
                    >
                      {STATUS_OPTIONS.map((s) => (
                        <option key={s.code} value={s.code}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Phạm vi trạm phụ trách */}
                <div className="text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="font-semibold text-slate-700">
                      Trạm xăng được phép thao tác ({draftStations.length}/{stations.length})
                    </label>
                    <span className="text-[11px] text-slate-500">
                      Giám đốc / Kế toán để trống = xem toàn hệ thống
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {stations.map((st) => {
                      const checked = draftStations.map(String).includes(String(st.id));
                      return (
                        <label
                          key={st.id}
                          className={`px-2.5 py-1.5 rounded-[var(--radius-md)] border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                            checked
                              ? 'bg-[#E8F7F4] border-[var(--teal)] text-teal-900 font-semibold'
                              : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={isTargetProtectedDirector}
                            onChange={() => handleToggleStation(st.id)}
                            className="accent-teal-600"
                          />
                          <span>{st.station_code || st.code} — {st.station_name || st.name}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Ma trận phân quyền chi tiết từng phân hệ */}
              <div className="border border-slate-200 rounded-[var(--radius-lg)] overflow-hidden">
                <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-slate-800">
                    Ma trận phân quyền từng phân hệ
                  </span>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="px-2 py-0.5 rounded bg-slate-200/80 text-slate-700 font-medium">
                      Mặc định vai trò
                    </span>
                    <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold">
                      + Cấp thêm ({overrideSummary.g})
                    </span>
                    <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-bold">
                      − Thu hồi ({overrideSummary.r})
                    </span>
                  </div>
                </div>

                <div className="divide-y divide-slate-100">
                  {NAV_GROUPS.map((group) => (
                    <div key={group.id} className="p-3.5 space-y-2">
                      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                        <i className={`ph ${group.icon} text-xs`} />
                        <span>{group.title}</span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {group.items.map((item) => {
                          const state = getEffectiveModuleState(item, draftRole, draftPerms);
                          const isAlways = ALWAYS_ALLOWED_MODULES.has(item.id);
                          const isDirectorSettingsLock =
                            item.id === 'settings' && draftRole === 'DIRECTOR';
                          const isCoreBlocked =
                            PROTECTED_CORE_MODULES.has(item.id) &&
                            !canGrantModuleToRole(item.id, draftRole) &&
                            !state.baseAllowed;
                          const disabled =
                            isTargetProtectedDirector ||
                            isAlways ||
                            isDirectorSettingsLock ||
                            isCoreBlocked;

                          return (
                            <label
                              key={item.id}
                              className={`flex items-center justify-between gap-2 px-3 py-2 rounded-[var(--radius-md)] border text-xs transition-colors ${
                                disabled
                                  ? 'bg-slate-50 border-slate-100 text-slate-400 cursor-not-allowed'
                                  : state.source === 'GRANTED'
                                  ? 'bg-emerald-50/70 border-emerald-200 text-slate-900 cursor-pointer'
                                  : state.source === 'REVOKED'
                                  ? 'bg-rose-50/60 border-rose-200 text-slate-600 cursor-pointer'
                                  : 'bg-white border-slate-200/80 hover:border-slate-300 text-slate-800 cursor-pointer'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={state.allowed}
                                  disabled={disabled}
                                  onChange={() => handleToggleModule(item)}
                                  className="w-4 h-4 rounded accent-teal-600 shrink-0"
                                />
                                <i className={`ph ${item.icon} text-sm text-slate-500 shrink-0`} />
                                <span className="font-semibold truncate">{item.label}</span>
                              </div>

                              <div className="shrink-0">
                                {isAlways ? (
                                  <span className="text-[10px] font-semibold text-slate-400">
                                    Luôn mở
                                  </span>
                                ) : isCoreBlocked ? (
                                  <span
                                    title="Phân hệ bảo mật lõi — chỉ cấp cho Giám đốc / Kế toán trưởng"
                                    className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200"
                                  >
                                    <i className="ph ph-lock-simple" /> Lõi
                                  </span>
                                ) : state.source === 'GRANTED' ? (
                                  <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">
                                    + Cấp thêm
                                  </span>
                                ) : state.source === 'REVOKED' ? (
                                  <span className="text-[10px] font-bold text-rose-700 bg-rose-100 px-1.5 py-0.5 rounded">
                                    − Thu hồi
                                  </span>
                                ) : (
                                  <span className="text-[10px] text-slate-400">
                                    {state.baseAllowed ? 'Mặc định' : 'Không'}
                                  </span>
                                )}
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Lưu ý bảo mật RLS */}
              <div className="p-3 rounded-[var(--radius-md)] bg-slate-50 border border-slate-200 text-[11px] text-slate-600 leading-relaxed">
                <b className="text-slate-800">Lưu ý bảo mật 2 lớp:</b> Mọi thay đổi phân quyền được lưu trực tiếp lên Supabase PostgreSQL và có hiệu lực ngay trên Menu & Route Guard. Các phân hệ có nhãn <b>Lõi</b> (<i>Két sắt tài khoản, Bảng lương & PII, Nhật ký, Cài đặt</i>) được khóa bảo vệ ở tầng Database RLS — chỉ Giám đốc & Kế toán trưởng được truy cập để chống lộ dữ liệu nhạy cảm.
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
