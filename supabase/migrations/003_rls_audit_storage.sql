-- =============================================================================
-- MIGRATION 003: ROW LEVEL SECURITY (2-TIER), IMMUTABLE AUDIT LOG & PRIVATE STORAGE
-- ERP Xang Dau - Chuan TT99/2025/TT-BTC
-- =============================================================================

-- =============================================================================
-- 1. HELPER CONTEXT NGUOI DUNG TU DATABASE (KHONG TIN DU LIEU TU FRONTEND)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.auth_user_context()
RETURNS TABLE (
  user_id UUID,
  company_id UUID,
  role VARCHAR(24),
  allowed_station_ids UUID[],
  is_active BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT
    up.id AS user_id,
    up.company_id,
    up.role,
    up.allowed_station_ids,
    up.is_active
  FROM public.user_profiles up
  WHERE up.id = auth.uid()
    AND up.is_active = TRUE
  LIMIT 1;
$$;

-- Trigger chong leo thang dac quyen (cam user tu sua role, company_id, allowed_station_ids)
CREATE OR REPLACE FUNCTION public.protect_user_profile_privilege_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_caller_role TEXT;
  v_jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', TRUE), '');
BEGIN
  IF v_jwt_role = 'service_role' THEN
    RETURN NEW;
  END IF;

  SELECT role INTO v_caller_role FROM public.user_profiles WHERE id = auth.uid() AND is_active = TRUE;

  -- Neu khong phai DIRECTOR/ACCOUNTANT thi cam tuyet doi sua role/company_id/allowed_station_ids/is_active
  IF NEW.id = auth.uid() AND (
    NEW.role IS DISTINCT FROM OLD.role OR
    NEW.company_id IS DISTINCT FROM OLD.company_id OR
    NEW.allowed_station_ids IS DISTINCT FROM OLD.allowed_station_ids OR
    NEW.is_active IS DISTINCT FROM OLD.is_active
  ) THEN
    RAISE EXCEPTION 'PRIVILEGE_ESCALATION_BLOCKED: Nguoi dung khong duoc tu thay doi role, cong ty hoac pham vi tram cua chinh minh!';
  END IF;

  IF COALESCE(v_caller_role, '') NOT IN ('DIRECTOR', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Chi Giam doc hoac Ke toan truong moi duoc cap nhat ho so phan quyen!';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_user_profile_escalation ON public.user_profiles;
CREATE TRIGGER trg_protect_user_profile_escalation
BEFORE UPDATE ON public.user_profiles
FOR EACH ROW EXECUTE FUNCTION public.protect_user_profile_privilege_escalation();

-- =============================================================================
-- 2. AUDIT LOG BAT BIEN PHIA SERVER (CHI INSERT & SELECT, CAM UPDATE/DELETE)
-- =============================================================================
CREATE INDEX IF NOT EXISTS idx_audit_logs_company_created ON public.audit_logs (company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON public.audit_logs (actor_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.enforce_audit_logs_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'AUDIT_LOG_IMMUTABLE: Nhat ky kiem toan (audit_logs) la bat bien, cam tuyet doi %!', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
BEFORE UPDATE OR DELETE ON public.audit_logs
FOR EACH ROW EXECUTE FUNCTION public.enforce_audit_logs_immutable();

REVOKE UPDATE, DELETE ON public.audit_logs FROM PUBLIC, authenticated, anon;

-- Trigger tu dong ghi nhat ky cho cac bang nhay cam (tu dong loai bo key nhay cam neu co)
CREATE OR REPLACE FUNCTION public.fn_server_audit_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_ctx RECORD;
  v_before JSONB;
  v_after JSONB;
  v_company_id UUID;
  v_station_id UUID;
BEGIN
  SELECT * INTO v_ctx FROM public.auth_user_context();
  v_before := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) - ARRAY['password', 'token', 'secret', 'salt'] ELSE NULL END;
  v_after := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) - ARRAY['password', 'token', 'secret', 'salt'] ELSE NULL END;

  v_company_id := COALESCE(
    CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN (to_jsonb(NEW)->>'company_id')::UUID ELSE (to_jsonb(OLD)->>'company_id')::UUID END,
    v_ctx.company_id
  );
  v_station_id := COALESCE(
    CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN NULLIF(to_jsonb(NEW)->>'station_id', '')::UUID ELSE NULLIF(to_jsonb(OLD)->>'station_id', '')::UUID END,
    NULL
  );

  IF v_company_id IS NOT NULL THEN
    INSERT INTO public.audit_logs (
      company_id, station_id, actor_id, actor_role, action,
      table_name, record_id, before_data, after_data, status
    )
    VALUES (
      v_company_id,
      v_station_id,
      auth.uid(),
      COALESCE(v_ctx.role, 'SYSTEM'),
      TG_OP || '_' || UPPER(TG_TABLE_NAME),
      TG_TABLE_NAME,
      COALESCE(
        CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW)->>'id' ELSE to_jsonb(OLD)->>'id' END,
        ''
      ),
      v_before,
      v_after,
      'SUCCESS'
    );
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['period_locks', 'user_profiles', 'employees_sensitive', 'bank_loans', 'approval_requests']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%I ON public.%I;', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_audit_%I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.fn_server_audit_trigger();',
      t, t
    );
  END LOOP;
END $$;

-- =============================================================================
-- 3. BAT ROW LEVEL SECURITY (RLS) TREN 100% CAC BANG
-- =============================================================================
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'companies', 'stations', 'user_profiles', 'chart_of_accounts', 'partners',
    'fuel_categories', 'tanks', 'tank_calibration_charts', 'voucher_sequences',
    'vouchers', 'voucher_lines', 'shift_logs', 'bank_loans', 'approval_requests',
    'period_locks', 'account_period_balances', 'employees_basic',
    'employees_sensitive', 'audit_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
  END LOOP;
END $$;

-- 3.1 companies
DROP POLICY IF EXISTS companies_select ON public.companies;
CREATE POLICY companies_select ON public.companies FOR SELECT TO authenticated
USING (id = (SELECT company_id FROM public.auth_user_context()));

DROP POLICY IF EXISTS companies_update_admin ON public.companies;
CREATE POLICY companies_update_admin ON public.companies FOR UPDATE TO authenticated
USING (
  id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 3.2 stations
DROP POLICY IF EXISTS stations_select ON public.stations;
CREATE POLICY stations_select ON public.stations FOR SELECT TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
    OR id = ANY(COALESCE((SELECT allowed_station_ids FROM public.auth_user_context()), ARRAY[]::UUID[]))
  )
);

DROP POLICY IF EXISTS stations_write_admin ON public.stations;
CREATE POLICY stations_write_admin ON public.stations FOR ALL TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 3.3 user_profiles
DROP POLICY IF EXISTS user_profiles_select ON public.user_profiles;
CREATE POLICY user_profiles_select ON public.user_profiles FOR SELECT TO authenticated
USING (
  id = auth.uid()
  OR (
    company_id = (SELECT company_id FROM public.auth_user_context())
    AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
  )
);

DROP POLICY IF EXISTS user_profiles_manage_admin ON public.user_profiles;
CREATE POLICY user_profiles_manage_admin ON public.user_profiles FOR ALL TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 3.4 chart_of_accounts
DROP POLICY IF EXISTS coa_select ON public.chart_of_accounts;
CREATE POLICY coa_select ON public.chart_of_accounts FOR SELECT TO authenticated
USING (company_id = (SELECT company_id FROM public.auth_user_context()));

DROP POLICY IF EXISTS coa_write_admin ON public.chart_of_accounts;
CREATE POLICY coa_write_admin ON public.chart_of_accounts FOR ALL TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 3.5 partners (SALES chi xem/ghi khach hang B2B; khong xem rieng NCC dau moi)
DROP POLICY IF EXISTS partners_select ON public.partners;
CREATE POLICY partners_select ON public.partners FOR SELECT TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR')
    OR ((SELECT role FROM public.auth_user_context()) = 'SALES' AND (is_customer = TRUE OR partner_type IN ('CUSTOMER', 'BOTH')))
  )
);

DROP POLICY IF EXISTS partners_write ON public.partners;
CREATE POLICY partners_write ON public.partners FOR ALL TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR ((SELECT role FROM public.auth_user_context()) = 'SALES' AND (is_customer = TRUE OR partner_type IN ('CUSTOMER', 'BOTH')))
  )
)
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR ((SELECT role FROM public.auth_user_context()) = 'SALES' AND (is_customer = TRUE OR partner_type IN ('CUSTOMER', 'BOTH')))
  )
);

-- 3.6 fuel_categories
DROP POLICY IF EXISTS fuel_cat_select ON public.fuel_categories;
CREATE POLICY fuel_cat_select ON public.fuel_categories FOR SELECT TO authenticated
USING (company_id = (SELECT company_id FROM public.auth_user_context()));

DROP POLICY IF EXISTS fuel_cat_write_admin ON public.fuel_categories;
CREATE POLICY fuel_cat_write_admin ON public.fuel_categories FOR ALL TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 3.7 tanks & tank_calibration_charts (STATION_MGR chi xem tram minh; SALES bi chan)
DROP POLICY IF EXISTS tanks_select ON public.tanks;
CREATE POLICY tanks_select ON public.tanks FOR SELECT TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR ((SELECT role FROM public.auth_user_context()) = 'STATION_MGR' AND station_id = ANY(COALESCE((SELECT allowed_station_ids FROM public.auth_user_context()), ARRAY[]::UUID[])))
  )
);

DROP POLICY IF EXISTS tanks_write ON public.tanks;
CREATE POLICY tanks_write ON public.tanks FOR ALL TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

DROP POLICY IF EXISTS tank_charts_select ON public.tank_calibration_charts;
CREATE POLICY tank_charts_select ON public.tank_calibration_charts FOR SELECT TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR ((SELECT role FROM public.auth_user_context()) = 'STATION_MGR' AND station_id = ANY(COALESCE((SELECT allowed_station_ids FROM public.auth_user_context()), ARRAY[]::UUID[])))
  )
);

DROP POLICY IF EXISTS tank_charts_write_admin ON public.tank_calibration_charts;
CREATE POLICY tank_charts_write_admin ON public.tank_calibration_charts FOR ALL TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 3.8 vouchers & voucher_lines (Co lap chat che STATION_MGR & SALES)
DROP POLICY IF EXISTS vouchers_select ON public.vouchers;
CREATE POLICY vouchers_select ON public.vouchers FOR SELECT TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      (SELECT role FROM public.auth_user_context()) = 'STATION_MGR'
      AND station_id = ANY(COALESCE((SELECT allowed_station_ids FROM public.auth_user_context()), ARRAY[]::UUID[]))
      AND voucher_type IN ('PT', 'PC', 'KKQ', 'PNK', 'PXK', 'M16')
    )
    OR (
      (SELECT role FROM public.auth_user_context()) = 'SALES'
      AND voucher_type IN ('PT', 'BC', 'PXK', 'BBDCCN')
    )
  )
);

DROP POLICY IF EXISTS vouchers_insert ON public.vouchers;
CREATE POLICY vouchers_insert ON public.vouchers FOR INSERT TO authenticated
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      (SELECT role FROM public.auth_user_context()) = 'STATION_MGR'
      AND station_id = ANY(COALESCE((SELECT allowed_station_ids FROM public.auth_user_context()), ARRAY[]::UUID[]))
      AND voucher_type IN ('PT', 'PC', 'KKQ', 'PNK', 'PXK', 'M16')
    )
  )
);

DROP POLICY IF EXISTS voucher_lines_select ON public.voucher_lines;
CREATE POLICY voucher_lines_select ON public.voucher_lines FOR SELECT TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      (SELECT role FROM public.auth_user_context()) = 'STATION_MGR'
      AND station_id = ANY(COALESCE((SELECT allowed_station_ids FROM public.auth_user_context()), ARRAY[]::UUID[]))
      AND debit_account NOT LIKE '1121%'
      AND credit_account NOT LIKE '1121%'
      AND debit_account <> '1111-VP'
      AND credit_account <> '1111-VP'
      AND debit_account NOT LIKE '341%'
      AND credit_account NOT LIKE '341%'
    )
    OR (
      (SELECT role FROM public.auth_user_context()) = 'SALES'
      AND (debit_account LIKE '131%' OR credit_account LIKE '131%' OR credit_account LIKE '511%' OR debit_account LIKE '521%')
      AND debit_account NOT LIKE '632%'
      AND debit_account NOT LIKE '156%'
      AND credit_account NOT LIKE '341%'
    )
  )
);

-- 3.9 shift_logs
DROP POLICY IF EXISTS shift_logs_select ON public.shift_logs;
CREATE POLICY shift_logs_select ON public.shift_logs FOR SELECT TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR ((SELECT role FROM public.auth_user_context()) = 'STATION_MGR' AND station_id = ANY(COALESCE((SELECT allowed_station_ids FROM public.auth_user_context()), ARRAY[]::UUID[])))
  )
);

DROP POLICY IF EXISTS shift_logs_insert ON public.shift_logs;
CREATE POLICY shift_logs_insert ON public.shift_logs FOR INSERT TO authenticated
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR ((SELECT role FROM public.auth_user_context()) = 'STATION_MGR' AND station_id = ANY(COALESCE((SELECT allowed_station_ids FROM public.auth_user_context()), ARRAY[]::UUID[])))
  )
);

-- 3.10 bank_loans (341) - CHI DIRECTOR & ACCOUNTANT (STATION_MGR & SALES bi chan)
DROP POLICY IF EXISTS bank_loans_admin_only ON public.bank_loans;
CREATE POLICY bank_loans_admin_only ON public.bank_loans FOR ALL TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 3.11 approval_requests
DROP POLICY IF EXISTS approval_requests_select ON public.approval_requests;
CREATE POLICY approval_requests_select ON public.approval_requests FOR SELECT TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR ((SELECT role FROM public.auth_user_context()) = 'STATION_MGR' AND station_id = ANY(COALESCE((SELECT allowed_station_ids FROM public.auth_user_context()), ARRAY[]::UUID[])))
    OR created_by = auth.uid()
  )
);

DROP POLICY IF EXISTS approval_requests_insert ON public.approval_requests;
CREATE POLICY approval_requests_insert ON public.approval_requests FOR INSERT TO authenticated
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND created_by = auth.uid()
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
    OR ((SELECT role FROM public.auth_user_context()) = 'STATION_MGR' AND (station_id IS NULL OR station_id = ANY(COALESCE((SELECT allowed_station_ids FROM public.auth_user_context()), ARRAY[]::UUID[]))))
  )
);

-- 3.12 period_locks & account_period_balances & voucher_sequences
DROP POLICY IF EXISTS period_locks_select ON public.period_locks;
CREATE POLICY period_locks_select ON public.period_locks FOR SELECT TO authenticated
USING (company_id = (SELECT company_id FROM public.auth_user_context()));

DROP POLICY IF EXISTS period_locks_write_admin ON public.period_locks;
CREATE POLICY period_locks_write_admin ON public.period_locks FOR ALL TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

DROP POLICY IF EXISTS acc_period_bal_select ON public.account_period_balances;
CREATE POLICY acc_period_bal_select ON public.account_period_balances FOR SELECT TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      (SELECT role FROM public.auth_user_context()) = 'STATION_MGR'
      AND station_id = ANY(COALESCE((SELECT allowed_station_ids FROM public.auth_user_context()), ARRAY[]::UUID[]))
      AND account_code NOT LIKE '1121%'
      AND account_code <> '1111-VP'
      AND account_code NOT LIKE '341%'
    )
  )
);

DROP POLICY IF EXISTS voucher_sequences_admin ON public.voucher_sequences;
CREATE POLICY voucher_sequences_admin ON public.voucher_sequences FOR SELECT TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 3.13 employees_basic & employees_sensitive (PII)
DROP POLICY IF EXISTS employees_basic_select ON public.employees_basic;
CREATE POLICY employees_basic_select ON public.employees_basic FOR SELECT TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
    OR ((SELECT role FROM public.auth_user_context()) = 'STATION_MGR' AND (station_id IS NULL OR station_id = ANY(COALESCE((SELECT allowed_station_ids FROM public.auth_user_context()), ARRAY[]::UUID[]))))
  )
);

DROP POLICY IF EXISTS employees_basic_write_admin ON public.employees_basic;
CREATE POLICY employees_basic_write_admin ON public.employees_basic FOR ALL TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

-- employees_sensitive: CO LAP TUYET DOI CHI DIRECTOR VA ACCOUNTANT
DROP POLICY IF EXISTS employees_sensitive_admin_only ON public.employees_sensitive;
CREATE POLICY employees_sensitive_admin_only ON public.employees_sensitive FOR ALL TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 3.14 audit_logs: CHI SELECT (DIRECTOR/ACCOUNTANT) VA INSERT, CAM UPDATE/DELETE
DROP POLICY IF EXISTS audit_logs_select_admin ON public.audit_logs;
CREATE POLICY audit_logs_select_admin ON public.audit_logs FOR SELECT TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

DROP POLICY IF EXISTS audit_logs_insert_authenticated ON public.audit_logs;
CREATE POLICY audit_logs_insert_authenticated ON public.audit_logs FOR INSERT TO authenticated
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
);

-- =============================================================================
-- 4. PRIVATE STORAGE BUCKET (erp-attachments) + SIGNED URL SCOPED POLICIES
-- Quy uoc duong dan: <company_id>/<station_id_hoac_vp>/<ten_file>
-- =============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'erp-attachments',
  'erp-attachments',
  FALSE,
  5242880, -- 5MB/file
  ARRAY['image/webp', 'image/jpeg', 'image/png', 'application/pdf', 'application/xml', 'text/xml']
)
ON CONFLICT (id) DO UPDATE SET
  public = FALSE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS erp_attachments_select ON storage.objects;
CREATE POLICY erp_attachments_select ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'erp-attachments'
  AND (storage.foldername(name))[1] = (SELECT company_id::TEXT FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      (SELECT role FROM public.auth_user_context()) = 'STATION_MGR'
      AND (storage.foldername(name))[2] = ANY(
        ARRAY(SELECT UNNEST(allowed_station_ids)::TEXT FROM public.auth_user_context())
      )
    )
    OR (
      (SELECT role FROM public.auth_user_context()) = 'SALES'
      AND (storage.foldername(name))[2] IN ('sales-b2b', 'contracts')
    )
  )
);

DROP POLICY IF EXISTS erp_attachments_insert ON storage.objects;
CREATE POLICY erp_attachments_insert ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'erp-attachments'
  AND (storage.foldername(name))[1] = (SELECT company_id::TEXT FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      (SELECT role FROM public.auth_user_context()) = 'STATION_MGR'
      AND (storage.foldername(name))[2] = ANY(
        ARRAY(SELECT UNNEST(allowed_station_ids)::TEXT FROM public.auth_user_context())
      )
    )
    OR (
      (SELECT role FROM public.auth_user_context()) = 'SALES'
      AND (storage.foldername(name))[2] IN ('sales-b2b', 'contracts')
    )
  )
);
