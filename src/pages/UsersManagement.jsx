import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { ROLE_LABELS_MAP } from '../utils/securityGuards';
import StationFormModal from '../components/infrastructure/StationFormModal';
import { fetchCompanyUserAccounts } from '../services/userPermissionsService';

const EMPTY_STAFF_FORM = {
  id: null,
  full_name: '',
  email: '',
  phone_number: '',
  role_code: 'STATION_MGR',
  role_name: 'Cửa Hàng Trưởng',
  station_id: '',
  is_payroll: true,
};

export default function UsersManagement({ setActiveTab }) {
  const { userProfile } = useAuth();
  const {
    staffList,
    stations,
    tankBaremTables = [],
    addStaffMember,
    updateStaffMember,
    toggleStaffActive,
    resetStaffPassword,
    addStation,
    updateStation,
  } = useData();

  const isDirector = userProfile?.role_code === 'DIRECTOR';
  const [loginAccounts, setLoginAccounts] = useState([]);
  const [showAddStaff, setShowAddStaff] = useState(false);
  const [showAddStation, setShowAddStation] = useState(false);
  const [editingStation, setEditingStation] = useState(null);
  const [staffError, setStaffError] = useState('');
  const [staffSuccess, setStaffSuccess] = useState('');

  const [staffForm, setStaffForm] = useState(EMPTY_STAFF_FORM);

  useEffect(() => {
    let mounted = true;
    fetchCompanyUserAccounts({
      companyId: userProfile?.company_id,
      currentUser: userProfile,
    }).then((res) => {
      if (mounted && Array.isArray(res?.data)) {
        setLoginAccounts(res.data);
      }
    });
    return () => {
      mounted = false;
    };
  }, [userProfile?.company_id, userProfile]);

  const stationCapacityMap = useMemo(() => {
    const map = {};
    (Array.isArray(tankBaremTables) ? tankBaremTables : []).forEach((t) => {
      const sid = String(t.station_id || '');
      if (!sid) return;
      map[sid] = (map[sid] || 0) + Number(t.capacity_liters || t.max_capacity_liters || 0);
    });
    return map;
  }, [tankBaremTables]);

  const openGranularPermissions = () => {
    try {
      window.sessionStorage?.setItem('hsp_pending_settings_tab', 'PERMISSIONS');
    } catch { /* ignore */ }
    if (typeof setActiveTab === 'function') {
      setActiveTab('settings');
    }
  };

  const openCreateModal = () => {
    setStaffError('');
    setStaffForm(EMPTY_STAFF_FORM);
    setShowAddStaff(true);
  };

  const openEditModal = (u) => {
    setStaffError('');
    setStaffForm({
      id: u.id,
      full_name: u.full_name || '',
      email: u.email || '',
      phone_number: u.phone_number || '',
      role_code: u.role_code || 'STATION_MGR',
      role_name: u.role_name || ROLE_LABELS_MAP[u.role_code] || '',
      station_id: u.station_id ? String(u.station_id) : '',
      user_profile_id: u.user_profile_id ? String(u.user_profile_id) : '',
      is_payroll: u.is_payroll !== undefined ? Boolean(u.is_payroll) : true,
    });
    setShowAddStaff(true);
  };

  const handleStaffSubmit = async (e) => {
    e.preventDefault();
    setStaffError('');
    if (staffForm.role_code === 'STATION_MGR' && !String(staffForm.station_id || '').trim()) {
      setStaffError('Bắt buộc chọn Trạm xăng phụ trách cho vai trò Cửa hàng trưởng!');
      return;
    }

    const res = staffForm.id
      ? await updateStaffMember(staffForm.id, staffForm)
      : await addStaffMember(staffForm);

    if (res && !res.success) {
      setStaffError(res.error || 'Không thể lưu thông tin nhân sự.');
      return;
    }

    setShowAddStaff(false);
    setStaffForm(EMPTY_STAFF_FORM);
    setStaffSuccess(staffForm.id ? 'Đã cập nhật hồ sơ phân quyền nhân sự.' : 'Đã thêm nhân sự mới thành công.');
    setTimeout(() => setStaffSuccess(''), 5000);
  };

  const handleToggleLock = (u) => {
    setStaffError('');
    const res = toggleStaffActive(u.id);
    if (!res?.success) {
      setStaffError(res?.error || 'Không thể đổi trạng thái tài khoản.');
      return;
    }
    setStaffSuccess(res.is_active ? `Đã mở khóa tài khoản ${u.full_name}.` : `Đã khóa tài khoản ${u.full_name}.`);
    setTimeout(() => setStaffSuccess(''), 5000);
  };

  const handleResetPassword = async (u) => {
    setStaffError('');
    const res = await resetStaffPassword(u);
    if (!res?.success) {
      setStaffError(res?.error || 'Không thể đặt lại mật khẩu.');
      return;
    }
    setStaffSuccess(res.message);
    setTimeout(() => setStaffSuccess(''), 6000);
  };

  const handleSaveStationModal = async (stationId, payload) => {
    const res = stationId ? await updateStation(stationId, payload) : await addStation(payload);
    if (res && res.ok !== false) {
      setStaffSuccess(stationId ? 'Đã cập nhật thông tin trạm xăng.' : 'Đã thêm trạm xăng mới thành công.');
      setTimeout(() => setStaffSuccess(''), 5000);
    }
    return res;
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
        <div>
          <h1 className="text-[22px] leading-[30px] font-bold tracking-[-0.02em] text-[#12232B]">Nhân sự & Phân quyền</h1>
          <p className="text-xs text-[#5F7079] mt-0.5">
            Chặt chẽ theo RBAC 4 vai trò · Bắt buộc MFA (TOTP) cho Giám đốc & Kế toán trưởng
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={openGranularPermissions}
            className="px-4 py-2 bg-[#E8F7F4] border border-[#0F5C63]/30 text-[#0F5C63] rounded-md text-xs font-semibold hover:bg-[#D5F0EA] flex items-center gap-1.5 cursor-pointer"
          >
            <i className="ph ph-shield-check"></i> Phân quyền chi tiết
          </button>
          <button
            type="button"
            onClick={() => {
              setEditingStation(null);
              setShowAddStation(true);
            }}
            className="px-4 py-2 bg-white border border-[#D5DEDC] text-[#12232B] rounded-md text-xs font-semibold hover:bg-[#EEF2F1] flex items-center gap-1.5 cursor-pointer"
          >
            <i className="ph ph-gas-pump"></i> Thêm trạm
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="px-4 py-2 bg-[#0F5C63] text-white rounded-md text-xs font-semibold hover:bg-[#0B474D] flex items-center gap-1.5 cursor-pointer"
          >
            <i className="ph ph-user-plus"></i> Thêm nhân sự
          </button>
        </div>
      </div>

      {/* Bảng Tài khoản đăng nhập thực (public.user_profiles) */}
      <div className="bg-white border border-[#D5DEDC] rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#D5DEDC] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#12232B]">Tài khoản đăng nhập hệ thống (user_profiles)</h2>
            <p className="text-[11px] text-[#5F7079]">
              Quản lý tài khoản có quyền đăng nhập phần mềm · Để bật/tắt chi tiết từng màn hình bấm <b>Phân quyền chi tiết</b>
            </p>
          </div>
          <span className="text-xs font-semibold text-[#0F5C63] tabular-nums">{loginAccounts.length} tài khoản đăng nhập</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F7FAF9] text-[11px] text-[#5F7079] font-semibold border-b border-[#D5DEDC]">
                <th className="px-4 py-2.5">Họ và Tên / Email</th>
                <th className="px-4 py-2.5">Vai trò & Bảo mật</th>
                <th className="px-4 py-2.5">Trạng thái</th>
                <th className="px-4 py-2.5 text-right">Phân quyền chi tiết</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#D5DEDC]">
              {loginAccounts.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-5 text-center text-[#5F7079]">
                    Chưa tải được tài khoản đăng nhập.
                  </td>
                </tr>
              ) : (
                loginAccounts.map((acc) => (
                  <tr key={acc.id} className="hover:bg-[#F7FAF9]">
                    <td className="px-4 py-2.5">
                      <div className="font-semibold text-[#12232B]">{acc.full_name}</div>
                      <div className="text-[11px] text-[#5F7079]">{acc.email}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="inline-block px-2 py-0.5 rounded bg-[#DCEDEC] text-[#0F5C63] text-[11px] font-semibold">
                        {acc.role_name}
                      </span>
                      {acc.mfa_required && (
                        <span className="ml-1.5 inline-block px-2 py-0.5 rounded bg-[#EEF2F1] text-[#12232B] text-[11px] font-semibold">
                          MFA bắt buộc
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-block px-2 py-0.5 rounded text-[11px] font-semibold ${
                          acc.is_active ? 'bg-[#E1F3E5] text-[#2B8A3E]' : 'bg-[#FDE8DD] text-[#D9480F]'
                        }`}
                      >
                        {acc.is_active ? 'Đang hoạt động' : 'Đã khóa'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={openGranularPermissions}
                        className="px-2.5 py-1 rounded border border-[#0F5C63]/30 bg-[#E8F7F4] hover:bg-[#D5F0EA] text-[#0F5C63] font-semibold cursor-pointer"
                      >
                        Cấu hình quyền →
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {staffError && (
        <div className="p-3 rounded-lg bg-[#FDE8DD] border border-[#F4C4B0] text-xs font-semibold text-[#D9480F]">
          {staffError}
        </div>
      )}
      {staffSuccess && (
        <div className="p-3 rounded-lg bg-[#E1F3E5] border border-[#B8DEC0] text-xs font-semibold text-[#2B8A3E]">
          {staffSuccess}
        </div>
      )}

      {/* Bảng Danh sách Nhân sự */}
      <div className="bg-white border border-[#D5DEDC] rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#D5DEDC] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#12232B]">Danh sách hồ sơ nhân sự (đồng bộ với Lương & Chấm công)</h2>
            <p className="text-[11px] text-[#5F7079]">
              Để nhập đầy đủ lương, hợp đồng, BHXH & CCCD mà không bị trùng, vui lòng nhập tại <b>Hành chính → Lương & Chấm công</b>
            </p>
          </div>
          <span className="text-xs text-[#5F7079] tabular-nums">{staffList.length} hồ sơ</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F7FAF9] text-[11px] text-[#5F7079] font-semibold border-b border-[#D5DEDC]">
                <th className="px-4 py-3">Họ và Tên / Email</th>
                <th className="px-4 py-3">Vai trò & Bảo mật</th>
                <th className="px-4 py-3">Đơn vị / Trạm phụ trách</th>
                <th className="px-4 py-3">Trạng thái</th>
                <th className="px-4 py-3 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#D5DEDC]">
              {staffList.map((u) => {
                const isActive = u.is_active !== false;
                const isMfaReq = u.mfa_required ?? (u.role_code === 'DIRECTOR' || u.role_code === 'ACCOUNTANT');
                const canEditTarget = u.role_code !== 'DIRECTOR' || isDirector;

                return (
                  <tr key={u.id} className="hover:bg-[#F7FAF9]">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-[#12232B]">{u.full_name}</div>
                      <div className="text-[11px] text-[#5F7079]">{u.email}</div>
                    </td>
                    <td className="px-4 py-3 space-y-1">
                      <span className="inline-block px-2 py-0.5 rounded bg-[#DCEDEC] text-[#0F5C63] text-[11px] font-semibold">
                        {u.role_name}
                      </span>
                      {isMfaReq && (
                        <span className="ml-1.5 inline-block px-2 py-0.5 rounded bg-[#EEF2F1] text-[#12232B] text-[11px] font-semibold">
                          MFA bắt buộc
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-[#12232B]">{u.station_name}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-block px-2 py-0.5 rounded text-[11px] font-semibold ${
                          isActive
                            ? 'bg-[#E1F3E5] text-[#2B8A3E]'
                            : 'bg-[#FDE8DD] text-[#D9480F]'
                        }`}
                      >
                        {isActive ? 'Đang hoạt động' : 'Đã khóa'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {canEditTarget ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(u)}
                            className="px-2.5 py-1 rounded border border-[#D5DEDC] bg-white hover:bg-[#EEF2F1] text-[#12232B] font-semibold"
                          >
                            Sửa
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleLock(u)}
                            className={`px-2.5 py-1 rounded border font-semibold ${
                              isActive
                                ? 'border-[#F4C4B0] bg-[#FDE8DD] text-[#D9480F]'
                                : 'border-[#B8DEC0] bg-[#E1F3E5] text-[#2B8A3E]'
                            }`}
                          >
                            {isActive ? 'Khóa TK' : 'Mở khóa'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleResetPassword(u)}
                            className="px-2.5 py-1 rounded border border-[#D5DEDC] bg-white hover:bg-[#DCEDEC] text-[#0F5C63] font-semibold"
                          >
                            Đặt lại MK
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-[#5F7079]">Chỉ DIRECTOR quản lý</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Danh sách Trạm xăng */}
      <div className="bg-white border border-[#D5DEDC] rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#D5DEDC]">
          <h2 className="text-sm font-bold text-[#12232B]">Danh mục Trạm xăng dầu trực thuộc</h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-5">
          {stations.map((st) => {
            const totalCap =
              stationCapacityMap[String(st.id)] ||
              Number(st.capacity_liters || 0);
            return (
              <div
                key={st.id}
                className="p-4 rounded-lg border border-[#D5DEDC] flex items-center justify-between bg-[#F7FAF9]"
              >
                <div>
                  <span className="text-xs font-bold text-[#0F5C63]">{st.station_code || st.code}</span>
                  <h3 className="text-sm font-bold text-[#12232B]">{st.station_name || st.name}</h3>
                  <p className="text-xs text-[#5F7079] mt-0.5">Địa chỉ: {st.address || 'Chưa cập nhật'}</p>
                </div>
                <div className="text-right">
                  <span className="text-xs text-[#5F7079] block">Tổng sức chứa bồn</span>
                  <span className="text-sm font-bold text-[#12232B] tabular-nums">
                    {totalCap > 0 ? `${new Intl.NumberFormat('vi-VN').format(totalCap)} Lít` : 'Chưa khai báo bồn'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Modal Thêm / Sửa nhân sự */}
      {showAddStaff && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg max-w-md w-full border border-[#D5DEDC] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#D5DEDC] flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#12232B]">
                {staffForm.id ? 'Cập nhật nhân sự & phân quyền' : 'Thêm nhân sự mới'}
              </h3>
              <button type="button" onClick={() => setShowAddStaff(false)} className="text-[#5F7079]">
                <i className="ph ph-x text-lg"></i>
              </button>
            </div>
            <form onSubmit={handleStaffSubmit} className="p-5 space-y-3.5 text-xs">
              {staffError && (
                <div className="p-2.5 rounded bg-[#FDE8DD] border border-[#F4C4B0] text-[#D9480F] font-semibold">
                  {staffError}
                </div>
              )}

              <div>
                <label className="block font-semibold text-[#12232B] mb-1">Họ và tên *</label>
                <input
                  type="text"
                  required
                  value={staffForm.full_name}
                  onChange={(e) => setStaffForm({ ...staffForm, full_name: e.target.value })}
                  className="w-full px-3 py-2 border border-[#D5DEDC] rounded-md"
                />
              </div>

              <div>
                <label className="block font-semibold text-[#12232B] mb-1">Email đăng nhập *</label>
                <input
                  type="email"
                  required
                  value={staffForm.email}
                  onChange={(e) => setStaffForm({ ...staffForm, email: e.target.value })}
                  className="w-full px-3 py-2 border border-[#D5DEDC] rounded-md"
                />
              </div>

              <div>
                <label className="block font-semibold text-[#12232B] mb-1">Nhóm quyền *</label>
                <select
                  value={staffForm.role_code}
                  onChange={(e) => {
                    const code = e.target.value;
                    setStaffForm({
                      ...staffForm,
                      role_code: code,
                      role_name: ROLE_LABELS_MAP[code] || code,
                      station_id: code === 'STATION_MGR' ? staffForm.station_id : '',
                    });
                  }}
                  className="w-full px-3 py-2 border border-[#D5DEDC] rounded-md"
                >
                  <option value="STATION_MGR">Cửa Hàng Trưởng (STATION_MGR)</option>
                  <option value="SALES">Nhân Viên Kinh Doanh (SALES)</option>
                  <option value="ACCOUNTANT">Kế Toán Trưởng (ACCOUNTANT · MFA bắt buộc)</option>
                  {isDirector && (
                    <option value="DIRECTOR">Ban Giám Đốc (DIRECTOR · MFA bắt buộc)</option>
                  )}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-[#12232B] mb-1">
                  Trạm phụ trách {staffForm.role_code === 'STATION_MGR' ? '*' : '(tùy chọn)'}
                </label>
                <select
                  required={staffForm.role_code === 'STATION_MGR'}
                  value={staffForm.station_id}
                  onChange={(e) => setStaffForm({ ...staffForm, station_id: e.target.value })}
                  className="w-full px-3 py-2 border border-[#D5DEDC] rounded-md"
                >
                  <option value="">
                    {staffForm.role_code === 'STATION_MGR'
                      ? '-- Chọn trạm bắt buộc --'
                      : '-- Khối Văn phòng / Toàn công ty --'}
                  </option>
                  {stations.map((st) => (
                    <option key={st.id} value={String(st.id)}>
                      {st.station_code} - {st.station_name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-[#12232B] mb-1">
                  Liên kết Hồ sơ Nhân sự (user_profile_id / HRPayroll)
                </label>
                <select
                  value={staffForm.user_profile_id || ''}
                  onChange={(e) => setStaffForm({ ...staffForm, user_profile_id: e.target.value })}
                  className="w-full px-3 py-2 border border-[#D5DEDC] rounded-md"
                >
                  <option value="">— Chưa liên kết hồ sơ nhân sự —</option>
                  {(staffList || []).map((emp) => (
                    <option key={emp.id} value={String(emp.user_profile_id || emp.id)}>
                      {emp.employee_code || emp.emp_code || 'NV'} — {emp.full_name} ({emp.role_code || 'SALES'})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-[#D5DEDC]">
                <button
                  type="button"
                  onClick={() => setShowAddStaff(false)}
                  className="px-4 py-2 border border-[#D5DEDC] rounded-md font-semibold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#0F5C63] text-white rounded-md font-semibold hover:bg-[#0B474D]"
                >
                  Lưu nhân sự
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Thêm / Sửa trạm xăng chuẩn Supabase */}
      <StationFormModal
        isOpen={showAddStation}
        onClose={() => {
          setShowAddStation(false);
          setEditingStation(null);
        }}
        editingStation={editingStation}
        onSaveStation={handleSaveStationModal}
      />
    </div>
  );
}
