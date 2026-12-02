// Supabase Edge Function: admin-user-lifecycle
// Quản trị vòng đời tài khoản nhân sự (tạo tài khoản, khóa/mở khóa, phân trạm, đặt lại mật khẩu)
// Bảo mật: JWT + user_profiles.status = 'ACTIVE' + MFA AAL2 + RBAC + Service Role phía server
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { buildWhitelistCorsHeaders, enforceEdgeSecurity } from "../_shared/security.ts";

const VALID_ROLES = new Set(["DIRECTOR", "ACCOUNTANT", "STATION_MGR", "SALES"]);
const VALID_STATUSES = new Set(["ACTIVE", "LOCKED", "DISABLED"]);

serve(async (req: Request) => {
  const { headers: corsHeaders, originAllowed } = buildWhitelistCorsHeaders(req);

  if (req.method === "OPTIONS") {
    if (!originAllowed) {
      return new Response(JSON.stringify({ ok: false, error: "CORS_ORIGIN_DENIED" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response("ok", { headers: corsHeaders });
  }

  if (!originAllowed) {
    return new Response(JSON.stringify({ ok: false, error: "CORS_ORIGIN_DENIED" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }

  const security = await enforceEdgeSecurity(req, corsHeaders, {
    functionName: "admin-user-lifecycle",
    allowedRoles: ["DIRECTOR", "ACCOUNTANT"],
    maxRequestsPerMinute: 20,
    requireAal2: true,
  });
  if (!security.ok && security.response) {
    return security.response;
  }

  const jsonResponse = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse(500, { ok: false, error: "SERVER_CONFIG_ERROR: Thiếu SUPABASE_SERVICE_ROLE_KEY." });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "").trim().toUpperCase();
    const companyId = security.companyId;
    if (!companyId) {
      return jsonResponse(403, { ok: false, error: "TENANT_CONTEXT_MISSING" });
    }

    const callerRole = security.role || "";

    const validateStationsInCompany = async (rawStations: unknown): Promise<{ ok: boolean; stations: string[]; error?: string }> => {
      const list = Array.isArray(rawStations)
        ? rawStations.map((s) => String(s || "").trim()).filter(Boolean)
        : [];
      if (list.length === 0) return { ok: true, stations: [] };

      const { data: dbStations, error: stErr } = await adminClient
        .from("stations")
        .select("id")
        .eq("company_id", companyId)
        .in("id", list);

      if (stErr || !dbStations || dbStations.length !== new Set(list).size) {
        return { ok: false, stations: [], error: "TENANT_ISOLATION_DENIED: Trạm được chọn không thuộc công ty." };
      }
      return { ok: true, stations: Array.from(new Set(list)) };
    };

    const writeServerAudit = async (
      auditAction: string,
      recordId: string,
      beforeData: unknown,
      afterData: unknown,
      note = ""
    ) => {
      await adminClient.from("audit_logs").insert([
        {
          company_id: companyId,
          actor_id: security.userId,
          actor_role: callerRole,
          actor_name: security.fullName || security.userEmail || "Admin",
          action: auditAction,
          table_name: "user_profiles",
          record_id: recordId,
          before_data: beforeData,
          after_data: afterData,
          status: "SUCCESS",
          note,
        },
      ]);
    };

    if (action === "CREATE_USER") {
      const email = String(body?.email || "").trim().toLowerCase();
      const fullName = String(body?.full_name || "").trim();
      const password = String(body?.password || "");
      const roleCode = String(body?.role_code || body?.role || "").trim().toUpperCase();
      const phone = String(body?.phone || body?.phone_number || "").trim();

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || fullName.length < 2) {
        return jsonResponse(400, { ok: false, error: "VALIDATION_ERROR: Email hoặc họ tên nhân sự không hợp lệ." });
      }
      if (!password || password.length < 8) {
        return jsonResponse(400, { ok: false, error: "VALIDATION_ERROR: Mật khẩu khởi tạo tối thiểu 8 ký tự." });
      }
      if (!VALID_ROLES.has(roleCode)) {
        return jsonResponse(400, { ok: false, error: `VALIDATION_ERROR: Vai trò [${roleCode}] không hợp lệ.` });
      }
      if (roleCode === "DIRECTOR" && callerRole !== "DIRECTOR") {
        return jsonResponse(403, {
          ok: false,
          error: "RBAC_DENIED: ACCOUNTANT không có quyền tạo tài khoản DIRECTOR.",
        });
      }

      const rawStations = Array.isArray(body?.allowed_station_ids)
        ? body.allowed_station_ids
        : body?.station_id
          ? [body.station_id]
          : [];

      const stationCheck = await validateStationsInCompany(rawStations);
      if (!stationCheck.ok) {
        return jsonResponse(403, { ok: false, error: stationCheck.error });
      }
      if (roleCode === "STATION_MGR" && stationCheck.stations.length === 0) {
        return jsonResponse(400, {
          ok: false,
          error: "STATION_REQUIRED_FOR_MGR: Bắt buộc gán ít nhất 1 trạm cho Cửa hàng trưởng.",
        });
      }

      const mfaRequired = roleCode === "DIRECTOR" || roleCode === "ACCOUNTANT" || Boolean(body?.mfa_required);
      const { data: createdAuth, error: createErr } = await adminClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: fullName, company_id: companyId },
      });

      if (createErr || !createdAuth?.user) {
        return jsonResponse(400, { ok: false, error: createErr?.message || "Không thể tạo tài khoản Auth." });
      }

      const newUserId = createdAuth.user.id;
      const primaryStation = stationCheck.stations[0] || null;

      const { error: profErr } = await adminClient.from("user_profiles").upsert([
        {
          id: newUserId,
          company_id: companyId,
          station_id: primaryStation,
          full_name: fullName,
          email,
          phone: phone || null,
          role: roleCode,
          role_code: roleCode,
          allowed_station_ids: stationCheck.stations,
          status: "ACTIVE",
          is_active: true,
          mfa_required: mfaRequired,
        },
      ]);

      if (profErr) {
        await adminClient.auth.admin.deleteUser(newUserId);
        return jsonResponse(500, { ok: false, error: profErr.message });
      }

      await writeServerAudit("ADMIN_CREATE_USER", newUserId, null, {
        email,
        full_name: fullName,
        role_code: roleCode,
        allowed_station_ids: stationCheck.stations,
        mfa_required: mfaRequired,
      });

      return jsonResponse(200, {
        ok: true,
        user_id: newUserId,
        email,
        role_code: roleCode,
        mfa_required: mfaRequired,
        allowed_station_ids: stationCheck.stations,
        status: "ACTIVE",
      });
    }

    if (action === "UPDATE_STATUS" || action === "UPDATE_ROLE" || action === "RESET_PASSWORD") {
      const targetUserId = String(body?.user_id || "").trim();
      if (!targetUserId) {
        return jsonResponse(400, { ok: false, error: "VALIDATION_ERROR: Thiếu user_id mục tiêu." });
      }

      const { data: targetProfile, error: targetErr } = await adminClient
        .from("user_profiles")
        .select("id, company_id, station_id, role, role_code, status, is_active, allowed_station_ids, mfa_required, email")
        .eq("id", targetUserId)
        .eq("company_id", companyId)
        .maybeSingle();

      if (targetErr || !targetProfile) {
        return jsonResponse(404, { ok: false, error: "NOT_FOUND: Nhân sự không thuộc công ty hiện tại." });
      }

      const targetCurrentRole = String(targetProfile.role_code || targetProfile.role || "").toUpperCase();
      if (callerRole === "ACCOUNTANT" && targetCurrentRole === "DIRECTOR") {
        return jsonResponse(403, {
          ok: false,
          error: "RBAC_DENIED: ACCOUNTANT không được phép tác động lên tài khoản DIRECTOR.",
        });
      }

      if (action === "RESET_PASSWORD") {
        const newPassword = String(body?.password || "");
        if (newPassword.length < 8) {
          return jsonResponse(400, { ok: false, error: "VALIDATION_ERROR: Mật khẩu mới tối thiểu 8 ký tự." });
        }
        const { error: resetErr } = await adminClient.auth.admin.updateUserById(targetUserId, {
          password: newPassword,
        });
        if (resetErr) {
          return jsonResponse(400, { ok: false, error: resetErr.message });
        }
        await writeServerAudit("ADMIN_RESET_PASSWORD", targetUserId, null, { email: targetProfile.email });
        return jsonResponse(200, { ok: true, user_id: targetUserId, action: "RESET_PASSWORD" });
      }

      const nextRole = body?.role_code || body?.role
        ? String(body.role_code || body.role).trim().toUpperCase()
        : targetCurrentRole;
      if (!VALID_ROLES.has(nextRole)) {
        return jsonResponse(400, { ok: false, error: `VALIDATION_ERROR: Vai trò [${nextRole}] không hợp lệ.` });
      }
      if (callerRole === "ACCOUNTANT" && nextRole === "DIRECTOR") {
        return jsonResponse(403, {
          ok: false,
          error: "RBAC_DENIED: ACCOUNTANT không được phép nâng cấp vai trò DIRECTOR.",
        });
      }

      const nextStatus = body?.status
        ? String(body.status).trim().toUpperCase()
        : String(targetProfile.status || (targetProfile.is_active === false ? "DISABLED" : "ACTIVE")).toUpperCase();
      if (!VALID_STATUSES.has(nextStatus)) {
        return jsonResponse(400, { ok: false, error: `VALIDATION_ERROR: Trạng thái [${nextStatus}] không hợp lệ.` });
      }
      if (targetUserId === security.userId && nextStatus !== "ACTIVE") {
        return jsonResponse(400, { ok: false, error: "SELF_LOCK_DENIED: Không được tự khóa tài khoản của chính mình." });
      }

      let nextStations: string[] = Array.isArray(targetProfile.allowed_station_ids)
        ? targetProfile.allowed_station_ids
        : [];
      if (Array.isArray(body?.allowed_station_ids)) {
        const stationCheck = await validateStationsInCompany(body.allowed_station_ids);
        if (!stationCheck.ok) {
          return jsonResponse(403, { ok: false, error: stationCheck.error });
        }
        nextStations = stationCheck.stations;
      }
      if (nextRole === "STATION_MGR" && nextStations.length === 0) {
        return jsonResponse(400, {
          ok: false,
          error: "STATION_REQUIRED_FOR_MGR: Bắt buộc chọn trạm phụ trách cho STATION_MGR.",
        });
      }

      const nextMfa = nextRole === "DIRECTOR" || nextRole === "ACCOUNTANT" || Boolean(targetProfile.mfa_required);
      const { error: updProfErr } = await adminClient
        .from("user_profiles")
        .update({
          role: nextRole,
          role_code: nextRole,
          status: nextStatus,
          is_active: nextStatus === "ACTIVE",
          allowed_station_ids: nextStations,
          station_id: nextStations[0] || null,
          mfa_required: nextMfa,
        })
        .eq("id", targetUserId)
        .eq("company_id", companyId);

      if (updProfErr) {
        return jsonResponse(500, { ok: false, error: updProfErr.message });
      }

      await adminClient.auth.admin.updateUserById(targetUserId, {
        ban_duration: nextStatus === "ACTIVE" ? "none" : "876000h",
      });

      await writeServerAudit(
        `ADMIN_${action}`,
        targetUserId,
        { status: targetProfile.status, role_code: targetCurrentRole, allowed_station_ids: targetProfile.allowed_station_ids },
        { status: nextStatus, role_code: nextRole, allowed_station_ids: nextStations, mfa_required: nextMfa }
      );

      return jsonResponse(200, {
        ok: true,
        user_id: targetUserId,
        status: nextStatus,
        role_code: nextRole,
        allowed_station_ids: nextStations,
        mfa_required: nextMfa,
      });
    }

    return jsonResponse(400, { ok: false, error: `UNSUPPORTED_ACTION: [${action || "EMPTY"}]` });
  } catch (err: any) {
    return jsonResponse(500, { ok: false, error: err?.message || "Lỗi xử lý admin-user-lifecycle" });
  }
});
