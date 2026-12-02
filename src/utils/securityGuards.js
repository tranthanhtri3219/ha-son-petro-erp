/**
 * Pure security & internal control guards (RBAC, Maker-Checker, Period Wipe Guard).
 * Used across React UI, DataContext, and Node verification suite.
 */

const VALID_ROLES = new Set(['DIRECTOR', 'ACCOUNTANT', 'STATION_MGR', 'SALES']);

export const generateUuid = () => {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

export const ROLE_LABELS_MAP = {
  DIRECTOR: 'Ban Giám Đốc',
  ACCOUNTANT: 'Kế Toán Trưởng',
  SALES: 'Nhân Viên Kinh Doanh',
  STATION_MGR: 'Cửa Hàng Trưởng',
};

/**
 * 1.1 - 1.3 Validate thêm / sửa nhân sự:
 * - Cấm vai trò khác DIRECTOR tạo hoặc nâng quyền lên DIRECTOR
 * - Bắt buộc chọn Trạm phụ trách khi role === 'STATION_MGR' (không mặc định Trạm 1)
 * - Gắn mfa_required: true cho DIRECTOR và ACCOUNTANT
 * - Sinh UUID chuẩn thay cho Date.now()
 */
export function validateStaffPayload(payload = {}, actor = {}, stations = []) {
  const actorRole = String(actor?.role_code || actor?.role || '').toUpperCase();
  const targetRole = String(payload?.role_code || payload?.role || '').toUpperCase();
  const fullName = String(payload?.full_name || '').trim();
  const email = String(payload?.email || '').trim().toLowerCase();

  if (!fullName || fullName.length < 2) {
    return { ok: false, error: 'Họ và tên nhân sự không hợp lệ (tối thiểu 2 ký tự).' };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: 'Địa chỉ Email công vụ không hợp lệ.' };
  }
  if (!VALID_ROLES.has(targetRole)) {
    return { ok: false, error: `Vai trò [${targetRole || 'EMPTY'}] không nằm trong danh mục chuẩn.` };
  }
  if (targetRole === 'DIRECTOR' && actorRole !== 'DIRECTOR') {
    return {
      ok: false,
      error: 'RBAC_DENIED: Chỉ Giám đốc (DIRECTOR) mới có quyền tạo mới hoặc gán vai trò Giám đốc!',
    };
  }

  let matchedStation = null;
  if (targetRole === 'STATION_MGR') {
    const rawStationId = payload?.station_id;
    if (rawStationId === null || rawStationId === undefined || String(rawStationId).trim() === '') {
      return {
        ok: false,
        error: 'Bắt buộc chọn Trạm xăng phụ trách cho Cửa hàng trưởng!',
      };
    }
    matchedStation = (stations || []).find((s) => String(s.id) === String(rawStationId)) || null;
    if (!matchedStation) {
      return {
        ok: false,
        error: 'Trạm phụ trách được chọn không tồn tại trong danh sách trạm!',
      };
    }
  } else if (payload?.station_id !== null && payload?.station_id !== undefined && String(payload.station_id).trim() !== '') {
    matchedStation = (stations || []).find((s) => String(s.id) === String(payload.station_id)) || null;
  }

  return {
    ok: true,
    record: {
      id: payload?.id || generateUuid(),
      full_name: fullName,
      email,
      phone_number: String(payload?.phone_number || '').trim(),
      role_code: targetRole,
      role_name: payload?.role_name || ROLE_LABELS_MAP[targetRole] || targetRole,
      station_id: matchedStation ? matchedStation.id : null,
      station_name: matchedStation ? matchedStation.station_name : 'Khối Văn Phòng',
      is_payroll: payload?.is_payroll !== undefined ? Boolean(payload.is_payroll) : true,
      is_active: payload?.is_active !== undefined ? Boolean(payload.is_active) : true,
      mfa_required: targetRole === 'DIRECTOR' || targetRole === 'ACCOUNTANT',
    },
  };
}

/**
 * 1.4 Chốt chặn xóa trắng dữ liệu giao dịch (`wipeOperationalTransactions`):
 * - Chặn hoàn toàn ở Production build hoặc Supabase mode
 * - Chỉ DIRECTOR được gọi
 * - Chặn cứng nếu đã có kỳ khóa sổ (`accountingLockDate` khác rỗng)
 */
export function canWipeOperationalData({
  actor = {},
  isProd = false,
  dataMode = 'local',
  accountingLockDate = '',
} = {}) {
  if (isProd || dataMode === 'supabase') {
    return {
      allowed: false,
      error: 'WIPE_BLOCKED_PROD: Chức năng xóa trắng giao dịch bị khóa vĩnh viễn trên môi trường Production / Supabase!',
    };
  }
  const actorRole = String(actor?.role_code || actor?.role || '').toUpperCase();
  if (actorRole !== 'DIRECTOR') {
    return {
      allowed: false,
      error: 'RBAC_DENIED: Chỉ Giám đốc (DIRECTOR) mới được phép xóa dữ liệu kiểm thử cục bộ!',
    };
  }
  if (String(accountingLockDate || '').trim() !== '') {
    return {
      allowed: false,
      error: `PERIOD_LOCKED: Hệ thống đang có kỳ khóa sổ (${accountingLockDate}), cấm xóa trắng dữ liệu!`,
    };
  }
  return { allowed: true, error: null };
}

/**
 * 1.5 Kiểm soát nội bộ 2 cấp & Maker-Checker cho Đề nghị chi (Requests):
 * - Cấm người lập tự kiểm tra / tự phê duyệt phiếu của chính mình
 * - Bắt buộc đi qua 2 cấp: PENDING -> CHECKED (ACCOUNTANT) -> APPROVED (DIRECTOR)
 * - Chặn DIRECTOR duyệt thẳng phiếu đang PENDING chưa qua Kế toán kiểm tra
 */
export function evaluateRequestAction({ req = {}, actor = {}, actionStatus = '' } = {}) {
  const actorRole = String(actor?.role_code || actor?.role || '').toUpperCase();
  const nextStatus = String(actionStatus || '').toUpperCase();
  const currentStatus = String(req?.status || 'PENDING').toUpperCase();

  // Maker-Checker: kiểm tra người lập theo id, email hoặc họ tên
  const sameId =
    req?.created_by !== undefined &&
    req?.created_by !== null &&
    actor?.id !== undefined &&
    actor?.id !== null &&
    String(req.created_by) === String(actor.id);
  const sameEmail =
    Boolean(req?.requester_email) &&
    Boolean(actor?.email) &&
    String(req.requester_email).trim().toLowerCase() === String(actor.email).trim().toLowerCase();
  const sameName =
    Boolean(req?.requester_name) &&
    Boolean(actor?.full_name) &&
    String(req.requester_name).trim().toLowerCase() === String(actor.full_name).trim().toLowerCase();

  if (sameId || sameEmail || sameName) {
    return {
      allowed: false,
      error: 'MAKER_CHECKER_DENIED: Người lập phiếu không được phép tự kiểm tra hoặc tự phê duyệt đề xuất của chính mình!',
    };
  }

  if (nextStatus === 'CHECKED') {
    if (actorRole !== 'ACCOUNTANT') {
      return { allowed: false, error: 'RBAC_DENIED: Chỉ Kế toán trưởng (ACCOUNTANT) mới có quyền kiểm tra (CHECKED) đề xuất.' };
    }
    if (currentStatus !== 'PENDING') {
      return { allowed: false, error: `INVALID_STATE: Chỉ kiểm tra được phiếu ở trạng thái PENDING (hiện tại: ${currentStatus}).` };
    }
    return { allowed: true, error: null };
  }

  if (nextStatus === 'APPROVED') {
    if (actorRole !== 'DIRECTOR') {
      return { allowed: false, error: 'RBAC_DENIED: Chỉ Giám đốc (DIRECTOR) mới có quyền phê duyệt chi (APPROVED).' };
    }
    if (currentStatus !== 'CHECKED') {
      return {
        allowed: false,
        error: `TWO_TIER_FLOW_DENIED: Kiểm soát nội bộ 2 cấp yêu cầu Kế toán trưởng kiểm tra (CHECKED) trước khi Giám đốc phê duyệt (trạng thái hiện tại: ${currentStatus}).`,
      };
    }
    return { allowed: true, error: null };
  }

  if (nextStatus === 'REJECTED') {
    if (actorRole === 'ACCOUNTANT' && currentStatus === 'PENDING') {
      return { allowed: true, error: null };
    }
    if (actorRole === 'DIRECTOR' && (currentStatus === 'CHECKED' || currentStatus === 'PENDING')) {
      return { allowed: true, error: null };
    }
    return {
      allowed: false,
      error: 'RBAC_DENIED: Không đủ thẩm quyền hoặc trạng thái phiếu không hợp lệ để từ chối.',
    };
  }

  return { allowed: false, error: `INVALID_ACTION: Trạng thái đích ${nextStatus} không hợp lệ.` };
}

export function canActorCheckRequest(req, actor) {
  return evaluateRequestAction({ req, actor, actionStatus: 'CHECKED' }).allowed;
}

export function canActorApproveRequest(req, actor) {
  return evaluateRequestAction({ req, actor, actionStatus: 'APPROVED' }).allowed;
}
