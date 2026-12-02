import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const RATE_LIMIT_BUCKETS = new Map<string, number[]>();

const DEFAULT_LOCAL_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
];

/**
 * Xây dựng CORS headers theo whitelist ALLOWED_ORIGINS (tuyệt đối không trả '*' ở production).
 */
export function buildWhitelistCorsHeaders(req: Request): {
  headers: Record<string, string>;
  originAllowed: boolean;
} {
  const rawAllowed = (Deno.env.get("ALLOWED_ORIGINS") || "").trim();
  const isProd =
    String(Deno.env.get("DENO_ENV") || Deno.env.get("ENVIRONMENT") || "").toLowerCase() === "production" ||
    rawAllowed.length > 0;

  const whitelist = rawAllowed
    ? rawAllowed.split(",").map((s) => s.trim()).filter(Boolean)
    : isProd
      ? []
      : DEFAULT_LOCAL_ORIGINS;

  const reqOrigin = (req.headers.get("origin") || "").trim();
  const isAllowed = !reqOrigin || whitelist.includes(reqOrigin);

  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };

  if (reqOrigin && isAllowed) {
    headers["Access-Control-Allow-Origin"] = reqOrigin;
  } else if (!reqOrigin && whitelist.length > 0) {
    headers["Access-Control-Allow-Origin"] = whitelist[0];
  }

  return { headers, originAllowed: isAllowed };
}

export interface EdgeAuthResult {
  ok: boolean;
  response?: Response;
  userId?: string;
  role?: string;
  companyId?: string | null;
  aal?: string;
  userEmail?: string;
  fullName?: string;
}

/**
 * Bảo vệ Edge Function:
 * 1) Kiểm tra JWT Bearer token hợp lệ qua Supabase Auth
 * 2) Kiểm tra trạng thái hoạt động (status === 'ACTIVE' & is_active) & phân quyền role trong user_profiles
 * 3) Kiểm tra mức xác thực MFA AAL2 nếu requireAal2 = true
 * 4) Giới hạn tần suất (Rate Limiting) theo User ID + IP chống spam/abuse
 */
export async function enforceEdgeSecurity(
  req: Request,
  corsHeaders: Record<string, string>,
  options: {
    functionName: string;
    allowedRoles?: string[];
    maxRequestsPerMinute?: number;
    requireAal2?: boolean;
  }
): Promise<EdgeAuthResult> {
  const {
    functionName,
    allowedRoles = ["DIRECTOR", "ACCOUNTANT"],
    maxRequestsPerMinute = 20,
    requireAal2 = false,
  } = options;

  const jsonError = (status: number, message: string, extraHeaders: Record<string, string> = {}) =>
    new Response(JSON.stringify({ ok: false, error: message }), {
      status,
      headers: { ...corsHeaders, ...extraHeaders, "Content-Type": "application/json" },
    });

  // 1. Kiểm tra Header Authorization: Bearer <jwt>
  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return { ok: false, response: jsonError(401, "Thiếu token xác thực (Authorization Bearer).") };
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return { ok: false, response: jsonError(401, "Token xác thực rỗng.") };
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!supabaseUrl || !supabaseAnonKey) {
    return { ok: false, response: jsonError(500, "Thiếu biến môi trường SUPABASE_URL / SUPABASE_ANON_KEY.") };
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  // 2. Xác thực User từ JWT
  const { data: userData, error: authError } = await supabase.auth.getUser(token);
  if (authError || !userData?.user) {
    return { ok: false, response: jsonError(401, "Phiên đăng nhập không hợp lệ hoặc đã hết hạn.") };
  }

  const userId = userData.user.id;

  // 3. Kiểm tra vai trò & trạng thái kích hoạt (ACTIVE) trong user_profiles
  const { data: profile, error: profileError } = await supabase
    .from("user_profiles")
    .select("role, role_code, status, is_active, company_id, full_name, email")
    .eq("id", userId)
    .maybeSingle();

  const profileStatus = String(
    profile?.status || (profile?.is_active === false ? "DISABLED" : "ACTIVE")
  ).toUpperCase();

  if (profileError || !profile || profile.is_active === false || profileStatus !== "ACTIVE") {
    return { ok: false, response: jsonError(403, "Tài khoản không tồn tại hoặc không ở trạng thái ACTIVE.") };
  }

  const userRole = String(profile.role_code || profile.role || "").toUpperCase();
  if (!allowedRoles.includes(userRole)) {
    return {
      ok: false,
      response: jsonError(
        403,
        `RBAC_DENIED: Vai trò [${userRole || "UNKNOWN"}] không có quyền gọi Edge Function ${functionName}.`
      ),
    };
  }

  // 4. Kiểm tra MFA AAL2 nếu bắt buộc
  let currentAal = "aal1";
  try {
    const { data: aalData } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel(token);
    if (aalData?.currentLevel) {
      currentAal = String(aalData.currentLevel).toLowerCase();
    }
  } catch {
    // fallback kiểm tra payload JWT nếu có
    try {
      const parts = token.split(".");
      if (parts.length === 3) {
        const decoded = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
        if (decoded?.aal) currentAal = String(decoded.aal).toLowerCase();
      }
    } catch {
      currentAal = "aal1";
    }
  }

  if (requireAal2 && currentAal !== "aal2") {
    return {
      ok: false,
      response: jsonError(403, "MFA_AAL2_REQUIRED: Thao tác này yêu cầu xác thực 2 lớp AAL2."),
    };
  }

  // 5. Sliding-window Rate Limit per User + IP
  const clientIp =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("cf-connecting-ip") ||
    "unknown";
  const bucketKey = `${functionName}:${userId}:${clientIp}`;
  const now = Date.now();
  const windowMs = 60_000;
  const recent = (RATE_LIMIT_BUCKETS.get(bucketKey) || []).filter((ts) => now - ts < windowMs);

  if (recent.length >= maxRequestsPerMinute) {
    const oldest = recent[0] || now;
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    return {
      ok: false,
      response: jsonError(
        429,
        `Vượt quá giới hạn tần suất (${maxRequestsPerMinute} lần/phút). Vui lòng thử lại sau ${retryAfterSec}s.`,
        { "Retry-After": String(retryAfterSec) }
      ),
    };
  }

  recent.push(now);
  RATE_LIMIT_BUCKETS.set(bucketKey, recent);

  return {
    ok: true,
    userId,
    role: userRole,
    companyId: profile.company_id || null,
    aal: currentAal,
    userEmail: profile.email || userData.user.email || "",
    fullName: profile.full_name || "",
  };
}
