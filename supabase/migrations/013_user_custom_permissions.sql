-- =============================================================================
-- MIGRATION 013: GRANULAR PER-USER PERMISSION OVERRIDES (RBAC + GRANT/REVOKE)
-- ERP Xang Dau Ha Son Petro — Chuan bao mat da cong ty, fail-closed, Audit Log
-- =============================================================================

-- 1. Bo sung cot custom_permissions JSONB tren public.user_profiles (idempotent)
-- Cau truc chuan: {"grant": ["purchasing_hub", ...], "revoke": ["pricing_analytics", ...]}
ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS custom_permissions JSONB NOT NULL DEFAULT '{}'::JSONB;

COMMENT ON COLUMN public.user_profiles.custom_permissions IS
  'Ghi de phan quyen chi tiet bo tro theo tung tai khoan: {"grant": string[], "revoke": string[]}';

-- 2. Ham helper kiem tra quyen bo tro tai tang SQL/RLS
CREATE OR REPLACE FUNCTION public.has_custom_module_permission(p_module_id TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_perms JSONB;
  v_role TEXT;
BEGIN
  IF v_uid IS NULL OR p_module_id IS NULL OR TRIM(p_module_id) = '' THEN
    RETURN FALSE;
  END IF;

  SELECT UPPER(COALESCE(role_code, role)), COALESCE(custom_permissions, '{}'::JSONB)
    INTO v_role, v_perms
    FROM public.user_profiles
   WHERE id = v_uid
     AND is_active = TRUE
     AND COALESCE(status, 'ACTIVE') = 'ACTIVE';

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  -- Neu bi thu hoi (revoke) thi fail-closed ngay
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements_text(COALESCE(v_perms->'revoke', '[]'::JSONB)) AS r(val)
     WHERE r.val = TRIM(p_module_id)
  ) THEN
    RETURN FALSE;
  END IF;

  -- Neu duoc cap them (grant) (chan cac module bao mat loi neu khong phai DIRECTOR/ACCOUNTANT)
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements_text(COALESCE(v_perms->'grant', '[]'::JSONB)) AS g(val)
     WHERE g.val = TRIM(p_module_id)
  ) THEN
    IF TRIM(p_module_id) IN ('accountant_vault', 'settings', 'audit_logs', 'users', 'hr_payroll')
       AND v_role NOT IN ('DIRECTOR', 'ACCOUNTANT') THEN
      RETURN FALSE;
    END IF;
    RETURN TRUE;
  END IF;

  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.has_custom_module_permission(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_custom_module_permission(TEXT) TO authenticated;

-- 3. RPC liet ke danh sach tai khoan dang nhap thuc cua cong ty (chi DIRECTOR / ACCOUNTANT)
CREATE OR REPLACE FUNCTION public.list_company_user_profiles_rpc()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_caller RECORD;
  v_caller_role TEXT;
  v_rows JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Nguoi dung chua dang nhap!';
  END IF;

  SELECT * INTO v_caller
    FROM public.user_profiles
   WHERE id = v_uid
     AND is_active = TRUE
     AND COALESCE(status, 'ACTIVE') = 'ACTIVE';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN_INACTIVE_USER: Tai khoan khong hoat dong!';
  END IF;

  v_caller_role := UPPER(COALESCE(v_caller.role_code, v_caller.role));
  IF v_caller_role NOT IN ('DIRECTOR', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc xem danh sach tai khoan cong ty!';
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', u.id,
      'company_id', u.company_id,
      'station_id', u.station_id,
      'full_name', u.full_name,
      'email', u.email,
      'phone', u.phone,
      'role_code', UPPER(COALESCE(u.role_code, u.role, 'SALES')),
      'status', COALESCE(NULLIF(u.status, ''), CASE WHEN u.is_active THEN 'ACTIVE' ELSE 'DISABLED' END),
      'is_active', COALESCE(u.is_active, TRUE),
      'mfa_required', COALESCE(u.mfa_required, FALSE),
      'allowed_station_ids', COALESCE(u.allowed_station_ids, '{}'::UUID[]),
      'custom_permissions', COALESCE(u.custom_permissions, '{}'::JSONB),
      'created_at', u.created_at
    ) ORDER BY u.created_at ASC, u.full_name ASC
  ), '[]'::JSONB)
    INTO v_rows
    FROM public.user_profiles u
   WHERE u.company_id = v_caller.company_id;

  RETURN jsonb_build_object('success', TRUE, 'users', v_rows);
END;
$$;

REVOKE ALL ON FUNCTION public.list_company_user_profiles_rpc() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_company_user_profiles_rpc() TO authenticated;

-- 4. RPC cap nhat phan quyen chi tiet tung tai khoan (anti-escalation + audit log)
CREATE OR REPLACE FUNCTION public.update_user_permissions_rpc(
  p_user_id UUID,
  p_custom_permissions JSONB DEFAULT NULL,
  p_role_code TEXT DEFAULT NULL,
  p_status TEXT DEFAULT NULL,
  p_allowed_station_ids UUID[] DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_caller RECORD;
  v_target RECORD;
  v_caller_role TEXT;
  v_target_role TEXT;
  v_next_role TEXT;
  v_next_status TEXT;
  v_next_stations UUID[];
  v_next_perms JSONB;
  v_invalid_station_count INT := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Nguoi dung chua dang nhap!';
  END IF;

  SELECT * INTO v_caller
    FROM public.user_profiles
   WHERE id = v_uid
     AND is_active = TRUE
     AND COALESCE(status, 'ACTIVE') = 'ACTIVE';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN_INACTIVE_USER: Tai khoan khong hoat dong!';
  END IF;

  v_caller_role := UPPER(COALESCE(v_caller.role_code, v_caller.role));
  IF v_caller_role NOT IN ('DIRECTOR', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc cap nhat phan quyen!';
  END IF;

  SELECT * INTO v_target
    FROM public.user_profiles
   WHERE id = p_user_id
     AND company_id = v_caller.company_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_CROSS_COMPANY: Khong tim thay tai khoan trong cong ty!';
  END IF;

  v_target_role := UPPER(COALESCE(v_target.role_code, v_target.role, 'SALES'));
  v_next_role := UPPER(TRIM(COALESCE(NULLIF(p_role_code, ''), v_target_role)));

  IF v_next_role NOT IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR', 'SALES') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Vai tro [%] khong hop le!', v_next_role;
  END IF;

  IF v_caller_role = 'ACCOUNTANT' AND (v_target_role = 'DIRECTOR' OR v_next_role = 'DIRECTOR') THEN
    RAISE EXCEPTION 'RBAC_DENIED: ACCOUNTANT khong duoc sua quyen hoac nang cap vai tro DIRECTOR!';
  END IF;

  v_next_status := UPPER(TRIM(COALESCE(NULLIF(p_status, ''), v_target.status, 'ACTIVE')));
  IF v_next_status NOT IN ('ACTIVE', 'LOCKED', 'DISABLED') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Trang thai [%] khong hop le!', v_next_status;
  END IF;

  IF p_user_id = v_uid AND v_next_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'SELF_LOCK_DENIED: Khong duoc tu khoa tai khoan cua chinh minh!';
  END IF;

  v_next_stations := COALESCE(p_allowed_station_ids, v_target.allowed_station_ids, '{}'::UUID[]);
  IF COALESCE(array_length(v_next_stations, 1), 0) > 0 THEN
    SELECT COUNT(*)
      INTO v_invalid_station_count
      FROM unnest(v_next_stations) AS sid
     WHERE NOT EXISTS (
       SELECT 1 FROM public.stations s
        WHERE s.id = sid AND s.company_id = v_caller.company_id
     );
    IF v_invalid_station_count > 0 THEN
      RAISE EXCEPTION 'CROSS_COMPANY_STATION: Co tram xang khong thuoc cong ty hien tai!';
    END IF;
  END IF;

  v_next_perms := COALESCE(p_custom_permissions, v_target.custom_permissions, '{}'::JSONB);
  IF jsonb_typeof(v_next_perms) <> 'object' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: custom_permissions phai la JSON object!';
  END IF;

  UPDATE public.user_profiles
     SET role = v_next_role,
         role_code = v_next_role,
         status = v_next_status,
         is_active = (v_next_status = 'ACTIVE'),
         allowed_station_ids = v_next_stations,
         custom_permissions = v_next_perms,
         updated_at = NOW()
   WHERE id = p_user_id
     AND company_id = v_caller.company_id;

  -- Ghi audit log bat bien
  INSERT INTO public.audit_logs (
    company_id, actor_user_id, actor_name, action_code, module_name,
    target_table, target_id, details
  )
  VALUES (
    v_caller.company_id,
    v_uid,
    COALESCE(v_caller.full_name, v_caller.email, 'Admin'),
    'UPDATE_USER_PERMISSIONS',
    'Settings.Permissions',
    'user_profiles',
    p_user_id::TEXT,
    jsonb_build_object(
      'target_email', v_target.email,
      'role_before', v_target_role,
      'role_after', v_next_role,
      'status_after', v_next_status,
      'allowed_station_ids', v_next_stations,
      'custom_permissions', v_next_perms
    )
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'user_id', p_user_id,
    'role_code', v_next_role,
    'status', v_next_status,
    'allowed_station_ids', v_next_stations,
    'custom_permissions', v_next_perms
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_user_permissions_rpc(UUID, JSONB, TEXT, TEXT, UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_user_permissions_rpc(UUID, JSONB, TEXT, TEXT, UUID[]) TO authenticated;
