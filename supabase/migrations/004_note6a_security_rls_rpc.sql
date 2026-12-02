-- =============================================================================
-- MIGRATION 004 (NOTE 6A): UNIFIED RLS (FORCE + FAIL-CLOSED), MFA AAL2 GATES,
-- IMMUTABLE LEDGER/AUDIT, 2-TIER MAKER-CHECKER, IDEMPOTENCY HASH & RPC SUITE
-- ERP Xang Dau Ha Son Petro - Chuan TT99/2025/TT-BTC
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- =============================================================================
-- NHOM 0: BO SUNG COT & BANG CON THIEU (IDEMPOTENT)
-- =============================================================================

-- 0.1 Bo sung cot chuan hoa cho user_profiles (role_code, status, mfa_required, consent)
ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS role_code VARCHAR(24),
  ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS mfa_required BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS consent_version TEXT,
  ADD COLUMN IF NOT EXISTS consent_accepted_at TIMESTAMPTZ;

UPDATE public.user_profiles
   SET role_code = COALESCE(role_code, role),
       status = CASE WHEN is_active = FALSE THEN 'DISABLED' ELSE COALESCE(NULLIF(status, ''), 'ACTIVE') END,
       mfa_required = CASE WHEN COALESCE(role_code, role) IN ('DIRECTOR', 'ACCOUNTANT') THEN TRUE ELSE mfa_required END
 WHERE role_code IS NULL OR status IS NULL OR (COALESCE(role_code, role) IN ('DIRECTOR', 'ACCOUNTANT') AND mfa_required = FALSE);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_user_profiles_status'
  ) THEN
    ALTER TABLE public.user_profiles
      ADD CONSTRAINT chk_user_profiles_status CHECK (status IN ('ACTIVE', 'LOCKED', 'DISABLED'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.sync_user_profile_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.role := UPPER(TRIM(COALESCE(NULLIF(NEW.role_code, ''), NEW.role, 'SALES')));
  NEW.role_code := NEW.role;

  IF TG_OP = 'INSERT' THEN
    NEW.status := UPPER(TRIM(COALESCE(NULLIF(NEW.status, ''), CASE WHEN NEW.is_active = FALSE THEN 'DISABLED' ELSE 'ACTIVE' END)));
    NEW.is_active := (NEW.status = 'ACTIVE');
  ELSE
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      NEW.status := UPPER(TRIM(COALESCE(NEW.status, 'ACTIVE')));
      NEW.is_active := (NEW.status = 'ACTIVE');
    ELSIF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
      NEW.status := CASE WHEN NEW.is_active THEN 'ACTIVE' ELSE 'DISABLED' END;
    END IF;
  END IF;

  IF NEW.role_code IN ('DIRECTOR', 'ACCOUNTANT') THEN
    NEW.mfa_required := TRUE;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_user_profile_columns ON public.user_profiles;
CREATE TRIGGER trg_sync_user_profile_columns
BEFORE INSERT OR UPDATE ON public.user_profiles
FOR EACH ROW EXECUTE FUNCTION public.sync_user_profile_columns();

-- 0.2 Bo sung cot cho stations + bang station_sequences + unique code theo UPPER(TRIM)
ALTER TABLE public.stations
  ADD COLUMN IF NOT EXISTS station_seq INT,
  ADD COLUMN IF NOT EXISTS cash_account_code VARCHAR(30);

CREATE TABLE IF NOT EXISTS public.station_sequences (
  company_id UUID PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  last_seq INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_stations_company_upper_code
  ON public.stations (company_id, UPPER(TRIM(station_code)));

-- 0.3 Bo sung cot cho vouchers (dao chung tu) & voucher_sequences (period_ym)
ALTER TABLE public.vouchers
  ADD COLUMN IF NOT EXISTS is_reversed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS reversed_by TEXT,
  ADD COLUMN IF NOT EXISTS reverses_entry_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT;

ALTER TABLE public.voucher_sequences
  ADD COLUMN IF NOT EXISTS period_ym VARCHAR(6);

UPDATE public.voucher_sequences
   SET period_ym = COALESCE(period_ym, year_month)
 WHERE period_ym IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_voucher_sequences_company_prefix_period_ym
  ON public.voucher_sequences (company_id, prefix, period_ym)
  WHERE period_ym IS NOT NULL;

-- 0.4 Bang idempotency_keys luu hash payload & ket qua tra ve
CREATE TABLE IF NOT EXISTS public.idempotency_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  result_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, idempotency_key)
);

-- 0.5 Cac bang nghiep vu dong bo day du (neu chua tao o 001)
CREATE TABLE IF NOT EXISTS public.tank_losses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE RESTRICT,
  tank_id UUID REFERENCES public.tanks(id) ON DELETE SET NULL,
  log_date DATE NOT NULL,
  fuel_type VARCHAR(40),
  opening_liters NUMERIC(18,3) NOT NULL DEFAULT 0,
  imported_liters NUMERIC(18,3) NOT NULL DEFAULT 0,
  egas_sold_liters NUMERIC(18,3) NOT NULL DEFAULT 0,
  actual_closing_liters NUMERIC(18,3) NOT NULL DEFAULT 0,
  allowed_loss_percent NUMERIC(8,4) NOT NULL DEFAULT 0,
  actual_loss_liters NUMERIC(18,3) NOT NULL DEFAULT 0,
  excess_loss_liters NUMERIC(18,3) NOT NULL DEFAULT 0,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS public.journal_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE RESTRICT,
  voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  voucher_no VARCHAR(40) NOT NULL,
  entry_date DATE NOT NULL,
  debit_account VARCHAR(30) NOT NULL,
  credit_account VARCHAR(30) NOT NULL,
  amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  debit_amount NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (debit_amount >= 0),
  credit_amount NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  partner_id UUID REFERENCES public.partners(id) ON DELETE RESTRICT,
  description TEXT,
  doc_status VARCHAR(20) NOT NULL DEFAULT 'POSTED' CHECK (doc_status IN ('DRAFT', 'POSTED', 'REVERSED')),
  is_auto BOOLEAN NOT NULL DEFAULT FALSE,
  is_reversed BOOLEAN NOT NULL DEFAULT FALSE,
  reversed_by TEXT,
  reverses_entry_id UUID REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  created_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  CHECK (debit_account <> credit_account)
);

CREATE TABLE IF NOT EXISTS public.voucher_vault (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE RESTRICT,
  voucher_no VARCHAR(40) NOT NULL,
  voucher_type VARCHAR(24) NOT NULL,
  voucher_date DATE NOT NULL,
  total_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'POSTED',
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  UNIQUE (company_id, voucher_no)
);

CREATE TABLE IF NOT EXISTS public.purchase_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE RESTRICT,
  invoice_no VARCHAR(60) NOT NULL,
  invoice_serial VARCHAR(40),
  invoice_date DATE NOT NULL,
  supplier_id UUID REFERENCES public.partners(id) ON DELETE RESTRICT,
  total_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  vat_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  env_tax_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  attachment_path TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'POSTED',
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS public.sales_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE RESTRICT,
  invoice_no VARCHAR(60) NOT NULL,
  invoice_serial VARCHAR(40),
  invoice_date DATE NOT NULL,
  customer_id UUID REFERENCES public.partners(id) ON DELETE RESTRICT,
  total_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  vat_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  status VARCHAR(20) NOT NULL DEFAULT 'ISSUED',
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS public.b2b_customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
  customer_code VARCHAR(40) NOT NULL,
  customer_name TEXT NOT NULL,
  tax_code VARCHAR(20),
  credit_limit NUMERIC(18,2) NOT NULL DEFAULT 0,
  payment_term_days INT NOT NULL DEFAULT 30,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  UNIQUE (company_id, customer_code)
);

CREATE TABLE IF NOT EXISTS public.requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE RESTRICT,
  request_code VARCHAR(40) NOT NULL,
  request_type VARCHAR(24) NOT NULL DEFAULT 'EXPENSE',
  title TEXT NOT NULL,
  amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CHECKED', 'APPROVED', 'REJECTED', 'PAID')),
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  checked_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  approved_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  UNIQUE (company_id, request_code)
);

CREATE TABLE IF NOT EXISTS public.employees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
  employee_code VARCHAR(32) NOT NULL,
  full_name TEXT NOT NULL,
  role_code VARCHAR(24) NOT NULL DEFAULT 'SALES',
  work_email TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  UNIQUE (company_id, employee_code)
);

CREATE TABLE IF NOT EXISTS public.system_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL UNIQUE REFERENCES public.companies(id) ON DELETE CASCADE,
  station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
  accounting_lock_date DATE,
  company_legal JSONB NOT NULL DEFAULT '{}'::JSONB,
  loss_norm_versions JSONB NOT NULL DEFAULT '[]'::JSONB,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS public.accountant_vault (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID REFERENCES public.companies(id) ON DELETE RESTRICT,
  company_tax_code VARCHAR(20) NOT NULL DEFAULT '0317729257',
  version INT NOT NULL DEFAULT 1,
  salt TEXT NOT NULL,
  verifier_iv TEXT NOT NULL,
  verifier_ciphertext TEXT NOT NULL,
  payload_iv TEXT NOT NULL,
  encrypted_payload TEXT NOT NULL,
  item_count INT NOT NULL DEFAULT 0,
  updated_by VARCHAR(100) NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.accountant_vault
  ADD COLUMN IF NOT EXISTS company_id UUID REFERENCES public.companies(id) ON DELETE RESTRICT;

CREATE TABLE IF NOT EXISTS public.accountant_vault_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID REFERENCES public.companies(id) ON DELETE RESTRICT,
  action VARCHAR(50) NOT NULL,
  action_name VARCHAR(150) NOT NULL,
  target_service VARCHAR(150),
  actor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_name VARCHAR(100),
  actor_role VARCHAR(30) NOT NULL DEFAULT 'ACCOUNTANT',
  ip_address VARCHAR(50),
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.accountant_vault_logs
  ADD COLUMN IF NOT EXISTS company_id UUID REFERENCES public.companies(id) ON DELETE RESTRICT;

-- =============================================================================
-- NHOM 1: HELPERS SECURITY DEFINER + RLS + FORCE ROW LEVEL SECURITY (E01)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.current_user_company_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT up.company_id
    FROM public.user_profiles up
   WHERE up.id = auth.uid()
     AND up.is_active = TRUE
     AND COALESCE(up.status, 'ACTIVE') = 'ACTIVE'
   LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_user_role_code()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT UPPER(COALESCE(up.role_code, up.role))
    FROM public.user_profiles up
   WHERE up.id = auth.uid()
     AND up.is_active = TRUE
     AND COALESCE(up.status, 'ACTIVE') = 'ACTIVE'
   LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_user_allowed_stations()
RETURNS UUID[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT up.allowed_station_ids
    FROM public.user_profiles up
   WHERE up.id = auth.uid()
     AND up.is_active = TRUE
     AND COALESCE(up.status, 'ACTIVE') = 'ACTIVE'
   LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.current_user_is_active()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.user_profiles up
     WHERE up.id = auth.uid()
       AND up.is_active = TRUE
       AND COALESCE(up.status, 'ACTIVE') = 'ACTIVE'
  );
$$;

CREATE OR REPLACE FUNCTION public.current_auth_aal()
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_claim_aal TEXT;
  v_jwt JSONB;
BEGIN
  v_claim_aal := NULLIF(TRIM(COALESCE(current_setting('request.jwt.claim.aal', TRUE), '')), '');
  IF v_claim_aal IS NOT NULL THEN
    RETURN LOWER(v_claim_aal);
  END IF;

  BEGIN
    v_jwt := auth.jwt();
    IF v_jwt IS NOT NULL AND NULLIF(TRIM(COALESCE(v_jwt->>'aal', '')), '') IS NOT NULL THEN
      RETURN LOWER(TRIM(v_jwt->>'aal'));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  RETURN 'aal1';
END;
$$;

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
    COALESCE(up.role_code, up.role)::VARCHAR(24) AS role,
    up.allowed_station_ids,
    (up.is_active AND COALESCE(up.status, 'ACTIVE') = 'ACTIVE') AS is_active
  FROM public.user_profiles up
  WHERE up.id = auth.uid()
    AND up.is_active = TRUE
    AND COALESCE(up.status, 'ACTIVE') = 'ACTIVE'
  LIMIT 1;
$$;

-- Bat ENABLE + FORCE ROW LEVEL SECURITY tren 100% bang nghiep vu
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'companies', 'stations', 'station_sequences', 'user_profiles', 'chart_of_accounts',
    'partners', 'fuel_categories', 'tanks', 'tank_calibration_charts', 'tank_losses',
    'voucher_sequences', 'vouchers', 'voucher_lines', 'journal_entries', 'voucher_vault',
    'purchase_invoices', 'sales_invoices', 'b2b_customers', 'shift_logs', 'bank_loans',
    'approval_requests', 'requests', 'period_locks', 'account_period_balances',
    'employees', 'employees_basic', 'employees_sensitive', 'accountant_vault',
    'accountant_vault_logs', 'audit_logs', 'system_configs', 'idempotency_keys'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', t);
  END LOOP;
END $$;

-- Policy cho cac bang moi/chuan hoa da cong ty + fail-closed tram
-- 1.1 stations (cap nhat fail-closed cho STATION_MGR & SALES)
DROP POLICY IF EXISTS stations_select ON public.stations;
CREATE POLICY stations_select ON public.stations FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

-- 1.2 tank_losses
DROP POLICY IF EXISTS tank_losses_select ON public.tank_losses;
CREATE POLICY tank_losses_select ON public.tank_losses FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

DROP POLICY IF EXISTS tank_losses_insert ON public.tank_losses;
CREATE POLICY tank_losses_insert ON public.tank_losses FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

-- 1.3 journal_entries & voucher_vault
DROP POLICY IF EXISTS journal_entries_select ON public.journal_entries;
CREATE POLICY journal_entries_select ON public.journal_entries FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
      AND debit_account NOT LIKE '1121%'
      AND credit_account NOT LIKE '1121%'
      AND debit_account <> '1111-VP'
      AND credit_account <> '1111-VP'
      AND debit_account NOT LIKE '341%'
      AND credit_account NOT LIKE '341%'
    )
  )
);

DROP POLICY IF EXISTS voucher_vault_select ON public.voucher_vault;
CREATE POLICY voucher_vault_select ON public.voucher_vault FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

-- 1.4 purchase_invoices, sales_invoices, b2b_customers
DROP POLICY IF EXISTS purchase_invoices_select ON public.purchase_invoices;
CREATE POLICY purchase_invoices_select ON public.purchase_invoices FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

DROP POLICY IF EXISTS purchase_invoices_write ON public.purchase_invoices;
CREATE POLICY purchase_invoices_write ON public.purchase_invoices FOR ALL TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

DROP POLICY IF EXISTS sales_invoices_select ON public.sales_invoices;
CREATE POLICY sales_invoices_select ON public.sales_invoices FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

DROP POLICY IF EXISTS sales_invoices_write ON public.sales_invoices;
CREATE POLICY sales_invoices_write ON public.sales_invoices FOR ALL TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

DROP POLICY IF EXISTS b2b_customers_select ON public.b2b_customers;
CREATE POLICY b2b_customers_select ON public.b2b_customers FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND (station_id IS NULL OR station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[])))
    )
  )
);

DROP POLICY IF EXISTS b2b_customers_write ON public.b2b_customers;
CREATE POLICY b2b_customers_write ON public.b2b_customers FOR ALL TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
);

-- 1.5 requests (fail-closed theo station_id hoac created_by)
DROP POLICY IF EXISTS requests_select ON public.requests;
CREATE POLICY requests_select ON public.requests FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND (
        (station_id IS NOT NULL AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[])))
        OR created_by = auth.uid()
      )
    )
  )
);

DROP POLICY IF EXISTS requests_insert ON public.requests;
CREATE POLICY requests_insert ON public.requests FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND created_by = auth.uid()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

-- 1.6 employees & employees_sensitive (chan tuyet doi SELECT tu vai tro khong co quyen)
DROP POLICY IF EXISTS employees_select ON public.employees;
CREATE POLICY employees_select ON public.employees FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

DROP POLICY IF EXISTS employees_write_admin ON public.employees;
CREATE POLICY employees_write_admin ON public.employees FOR ALL TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

DROP POLICY IF EXISTS employees_sensitive_admin_only ON public.employees_sensitive;
CREATE POLICY employees_sensitive_admin_only ON public.employees_sensitive FOR ALL TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND public.current_auth_aal() = 'aal2'
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND public.current_auth_aal() = 'aal2'
);

-- 1.7 accountant_vault & accountant_vault_logs (CHI ACCOUNTANT + cung company + AAL2)
DROP POLICY IF EXISTS "accountant_vault_select_policy" ON public.accountant_vault;
DROP POLICY IF EXISTS "accountant_vault_insert_policy" ON public.accountant_vault;
DROP POLICY IF EXISTS "accountant_vault_update_policy" ON public.accountant_vault;
DROP POLICY IF EXISTS "accountant_vault_delete_policy" ON public.accountant_vault;
DROP POLICY IF EXISTS accountant_vault_strict_policy ON public.accountant_vault;
CREATE POLICY accountant_vault_strict_policy ON public.accountant_vault FOR ALL TO authenticated
USING (
  (company_id IS NULL OR company_id = public.current_user_company_id())
  AND public.current_user_role_code() = 'ACCOUNTANT'
  AND public.current_auth_aal() = 'aal2'
)
WITH CHECK (
  (company_id IS NULL OR company_id = public.current_user_company_id())
  AND public.current_user_role_code() = 'ACCOUNTANT'
  AND public.current_auth_aal() = 'aal2'
);

DROP POLICY IF EXISTS "accountant_vault_logs_select_policy" ON public.accountant_vault_logs;
DROP POLICY IF EXISTS "accountant_vault_logs_insert_policy" ON public.accountant_vault_logs;
DROP POLICY IF EXISTS accountant_vault_logs_select_strict ON public.accountant_vault_logs;
DROP POLICY IF EXISTS accountant_vault_logs_insert_strict ON public.accountant_vault_logs;
CREATE POLICY accountant_vault_logs_select_strict ON public.accountant_vault_logs FOR SELECT TO authenticated
USING (
  (company_id IS NULL OR company_id = public.current_user_company_id())
  AND public.current_user_role_code() = 'ACCOUNTANT'
);
CREATE POLICY accountant_vault_logs_insert_strict ON public.accountant_vault_logs FOR INSERT TO authenticated
WITH CHECK (
  (company_id IS NULL OR company_id = public.current_user_company_id())
  AND public.current_user_role_code() = 'ACCOUNTANT'
);

-- 1.8 system_configs, idempotency_keys, station_sequences
DROP POLICY IF EXISTS system_configs_select ON public.system_configs;
CREATE POLICY system_configs_select ON public.system_configs FOR SELECT TO authenticated
USING (company_id = public.current_user_company_id());

DROP POLICY IF EXISTS system_configs_write_admin ON public.system_configs;
CREATE POLICY system_configs_write_admin ON public.system_configs FOR ALL TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

DROP POLICY IF EXISTS idempotency_keys_select_own_company ON public.idempotency_keys;
CREATE POLICY idempotency_keys_select_own_company ON public.idempotency_keys FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

DROP POLICY IF EXISTS station_sequences_admin ON public.station_sequences;
CREATE POLICY station_sequences_admin ON public.station_sequences FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- =============================================================================
-- NHOM 2: AUDIT_LOGS BAT BIEN TUYET DOI (E02) + NORMALIZE COT
-- =============================================================================

ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS action_type VARCHAR(80),
  ADD COLUMN IF NOT EXISTS target_table VARCHAR(60),
  ADD COLUMN IF NOT EXISTS target_id TEXT,
  ADD COLUMN IF NOT EXISTS details JSONB;

CREATE OR REPLACE FUNCTION public.normalize_audit_log_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.action := COALESCE(NULLIF(TRIM(NEW.action), ''), NULLIF(TRIM(NEW.action_type), ''), 'SYSTEM_EVENT');
  NEW.action_type := COALESCE(NULLIF(TRIM(NEW.action_type), ''), NEW.action);
  NEW.table_name := COALESCE(NULLIF(TRIM(NEW.table_name), ''), NULLIF(TRIM(NEW.target_table), ''));
  NEW.target_table := COALESCE(NULLIF(TRIM(NEW.target_table), ''), NEW.table_name);
  NEW.record_id := COALESCE(NULLIF(TRIM(NEW.record_id), ''), NULLIF(TRIM(NEW.target_id), ''));
  NEW.target_id := COALESCE(NULLIF(TRIM(NEW.target_id), ''), NEW.record_id);
  NEW.after_data := COALESCE(NEW.after_data, NEW.details);
  NEW.details := COALESCE(NEW.details, NEW.after_data);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_normalize_insert ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_normalize_insert
BEFORE INSERT ON public.audit_logs
FOR EACH ROW EXECUTE FUNCTION public.normalize_audit_log_insert();

CREATE OR REPLACE FUNCTION public.enforce_audit_logs_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'AUDIT_LOGS_IMMUTABLE: Nhat ky kiem toan (audit_logs) la bat bien, cam tuyet doi %!', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
BEFORE UPDATE OR DELETE ON public.audit_logs
FOR EACH ROW EXECUTE FUNCTION public.enforce_audit_logs_immutable();

REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_logs FROM PUBLIC, authenticated, anon;

-- =============================================================================
-- NHOM 3: RPC NHAN SU (add_staff_member_rpc, update_staff_status_rpc)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.add_staff_member_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_caller RECORD;
  v_caller_role TEXT;
  v_target_role TEXT;
  v_full_name TEXT;
  v_email TEXT;
  v_phone TEXT;
  v_emp_code TEXT;
  v_station_id UUID;
  v_allowed_stations UUID[] := '{}'::UUID[];
  v_elem TEXT;
  v_mfa_required BOOLEAN;
  v_target_uid UUID;
  v_emp_id UUID;
  v_invalid_station_count INT;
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
    RAISE EXCEPTION 'FORBIDDEN_INACTIVE_USER: Tai khoan khong ton tai hoac khong o trang thai ACTIVE!';
  END IF;

  v_caller_role := UPPER(COALESCE(v_caller.role_code, v_caller.role));
  IF v_caller_role NOT IN ('DIRECTOR', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc phep quan ly nhan su!';
  END IF;

  IF public.current_auth_aal() <> 'aal2' THEN
    RAISE EXCEPTION 'MFA_AAL2_REQUIRED: Thao tac tao/cap nhat nhan su bat buoc xac thuc 2 lop AAL2!';
  END IF;

  IF NULLIF(TRIM(COALESCE(p_payload->>'company_id', '')), '') IS NOT NULL
     AND (p_payload->>'company_id')::UUID <> v_caller.company_id THEN
    RAISE EXCEPTION 'TENANT_ISOLATION_DENIED: Khong duoc thao tac nhan su cua cong ty khac!';
  END IF;

  v_target_role := UPPER(TRIM(COALESCE(p_payload->>'role_code', p_payload->>'role', '')));
  IF v_target_role NOT IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR', 'SALES') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Vai tro [%] khong hop le!', v_target_role;
  END IF;

  IF v_target_role = 'DIRECTOR' AND v_caller_role <> 'DIRECTOR' THEN
    RAISE EXCEPTION 'RBAC_DENIED: ACCOUNTANT khong co quyen tao hoac nang cap vai tro DIRECTOR!';
  END IF;

  v_full_name := TRIM(COALESCE(p_payload->>'full_name', ''));
  v_email := LOWER(TRIM(COALESCE(p_payload->>'email', '')));
  v_phone := TRIM(COALESCE(p_payload->>'phone', p_payload->>'phone_number', ''));
  IF LENGTH(v_full_name) < 2 OR v_email = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Thieu ho ten hoac email cong vu hop le!';
  END IF;

  v_station_id := NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID;

  IF jsonb_typeof(p_payload->'allowed_station_ids') = 'array' THEN
    FOR v_elem IN SELECT jsonb_array_elements_text(p_payload->'allowed_station_ids') LOOP
      IF NULLIF(TRIM(v_elem), '') IS NOT NULL THEN
        v_allowed_stations := array_append(v_allowed_stations, TRIM(v_elem)::UUID);
      END IF;
    END LOOP;
  END IF;

  IF v_station_id IS NOT NULL AND NOT (v_station_id = ANY(v_allowed_stations)) THEN
    v_allowed_stations := array_prepend(v_station_id, v_allowed_stations);
  END IF;

  IF v_target_role = 'STATION_MGR' AND COALESCE(array_length(v_allowed_stations, 1), 0) = 0 THEN
    RAISE EXCEPTION 'STATION_REQUIRED_FOR_MGR: Bat buoc chon it nhat 1 tram cho vai tro STATION_MGR!';
  END IF;

  IF COALESCE(array_length(v_allowed_stations, 1), 0) > 0 THEN
    SELECT COUNT(*)
      INTO v_invalid_station_count
      FROM unnest(v_allowed_stations) AS sid
     WHERE NOT EXISTS (
       SELECT 1 FROM public.stations s WHERE s.id = sid AND s.company_id = v_caller.company_id
     );
    IF v_invalid_station_count > 0 THEN
      RAISE EXCEPTION 'TENANT_ISOLATION_DENIED: Tram duoc chon khong thuoc cong ty hien tai!';
    END IF;
    IF v_station_id IS NULL THEN
      v_station_id := v_allowed_stations[1];
    END IF;
  END IF;

  v_mfa_required := (v_target_role IN ('DIRECTOR', 'ACCOUNTANT'))
                    OR COALESCE((p_payload->>'mfa_required')::BOOLEAN, FALSE);

  v_target_uid := NULLIF(TRIM(COALESCE(p_payload->>'auth_user_id', p_payload->>'user_id', p_payload->>'id', '')), '')::UUID;

  IF v_target_uid IS NOT NULL AND EXISTS (SELECT 1 FROM auth.users au WHERE au.id = v_target_uid) THEN
    INSERT INTO public.user_profiles (
      id, company_id, station_id, full_name, email, phone,
      role, role_code, allowed_station_ids, status, is_active, mfa_required
    )
    VALUES (
      v_target_uid, v_caller.company_id, v_station_id, v_full_name, v_email, NULLIF(v_phone, ''),
      v_target_role, v_target_role, v_allowed_stations, 'ACTIVE', TRUE, v_mfa_required
    )
    ON CONFLICT (id) DO UPDATE SET
      station_id = EXCLUDED.station_id,
      full_name = EXCLUDED.full_name,
      email = EXCLUDED.email,
      phone = COALESCE(EXCLUDED.phone, public.user_profiles.phone),
      role = EXCLUDED.role,
      role_code = EXCLUDED.role_code,
      allowed_station_ids = EXCLUDED.allowed_station_ids,
      status = 'ACTIVE',
      is_active = TRUE,
      mfa_required = EXCLUDED.mfa_required,
      version = public.user_profiles.version + 1;
  END IF;

  v_emp_code := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'employee_code', '')), ''),
    'NV-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', ''), 1, 6))
  );

  INSERT INTO public.employees_basic (
    company_id, station_id, employee_code, full_name, job_title,
    department, role_code, work_email, work_phone, is_payroll, is_active
  )
  VALUES (
    v_caller.company_id,
    v_station_id,
    v_emp_code,
    v_full_name,
    COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'job_title', '')), ''), v_target_role),
    COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'department', '')), ''), CASE WHEN v_station_id IS NULL THEN 'Văn phòng' ELSE 'Trạm xăng dầu' END),
    v_target_role,
    v_email,
    NULLIF(v_phone, ''),
    COALESCE((p_payload->>'is_payroll')::BOOLEAN, TRUE),
    TRUE
  )
  ON CONFLICT (company_id, employee_code) DO UPDATE SET
    station_id = EXCLUDED.station_id,
    full_name = EXCLUDED.full_name,
    role_code = EXCLUDED.role_code,
    work_email = EXCLUDED.work_email,
    work_phone = COALESCE(EXCLUDED.work_phone, public.employees_basic.work_phone),
    version = public.employees_basic.version + 1
  RETURNING id INTO v_emp_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status
  )
  VALUES (
    v_caller.company_id,
    v_station_id,
    v_uid,
    v_caller_role,
    v_caller.full_name,
    'ADD_STAFF_MEMBER',
    'user_profiles',
    COALESCE(v_target_uid::TEXT, v_emp_id::TEXT),
    jsonb_build_object(
      'email', v_email,
      'full_name', v_full_name,
      'role_code', v_target_role,
      'mfa_required', v_mfa_required,
      'allowed_station_ids', v_allowed_stations
    ),
    'SUCCESS'
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'user_id', v_target_uid,
    'employee_id', v_emp_id,
    'employee_code', v_emp_code,
    'role_code', v_target_role,
    'mfa_required', v_mfa_required,
    'allowed_station_ids', v_allowed_stations,
    'status', 'ACTIVE'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.update_staff_status_rpc(
  p_user_id UUID,
  p_status TEXT DEFAULT NULL,
  p_role_code TEXT DEFAULT NULL,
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
  v_target_current_role TEXT;
  v_next_role TEXT;
  v_next_status TEXT;
  v_next_stations UUID[];
  v_next_mfa BOOLEAN;
  v_invalid_station_count INT;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc phep cap nhat trang thai nhan su!';
  END IF;

  IF public.current_auth_aal() <> 'aal2' THEN
    RAISE EXCEPTION 'MFA_AAL2_REQUIRED: Cap nhat trang thai/phan quyen nhan su yeu cau AAL2!';
  END IF;

  SELECT * INTO v_target
    FROM public.user_profiles
   WHERE id = p_user_id
     AND company_id = v_caller.company_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_CROSS_COMPANY: Khong tim thay nhan su trong cong ty!';
  END IF;

  v_target_current_role := UPPER(COALESCE(v_target.role_code, v_target.role));
  v_next_role := UPPER(TRIM(COALESCE(NULLIF(p_role_code, ''), v_target_current_role)));
  IF v_next_role NOT IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR', 'SALES') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Vai tro [%] khong hop le!', v_next_role;
  END IF;

  IF v_caller_role = 'ACCOUNTANT' AND (v_target_current_role = 'DIRECTOR' OR v_next_role = 'DIRECTOR') THEN
    RAISE EXCEPTION 'RBAC_DENIED: ACCOUNTANT khong duoc tac dong hoac nang cap vai tro DIRECTOR!';
  END IF;

  v_next_status := UPPER(TRIM(COALESCE(NULLIF(p_status, ''), v_target.status, 'ACTIVE')));
  IF v_next_status NOT IN ('ACTIVE', 'LOCKED', 'DISABLED') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Trang thai [%] khong hop le!', v_next_status;
  END IF;

  IF p_user_id = v_uid AND v_next_status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'SELF_LOCK_DENIED: Khong duoc tu khoa tai khoan cua chinh minh!';
  END IF;

  v_next_stations := COALESCE(p_allowed_station_ids, v_target.allowed_station_ids, '{}'::UUID[]);
  IF v_next_role = 'STATION_MGR' AND COALESCE(array_length(v_next_stations, 1), 0) = 0 THEN
    RAISE EXCEPTION 'STATION_REQUIRED_FOR_MGR: Bat buoc chon it nhat 1 tram cho STATION_MGR!';
  END IF;

  IF COALESCE(array_length(v_next_stations, 1), 0) > 0 THEN
    SELECT COUNT(*)
      INTO v_invalid_station_count
      FROM unnest(v_next_stations) AS sid
     WHERE NOT EXISTS (
       SELECT 1 FROM public.stations s WHERE s.id = sid AND s.company_id = v_caller.company_id
     );
    IF v_invalid_station_count > 0 THEN
      RAISE EXCEPTION 'TENANT_ISOLATION_DENIED: Tram khong thuoc cong ty hien tai!';
    END IF;
  END IF;

  v_next_mfa := (v_next_role IN ('DIRECTOR', 'ACCOUNTANT')) OR COALESCE(v_target.mfa_required, FALSE);

  UPDATE public.user_profiles
     SET status = v_next_status,
         is_active = (v_next_status = 'ACTIVE'),
         role = v_next_role,
         role_code = v_next_role,
         allowed_station_ids = v_next_stations,
         station_id = CASE WHEN COALESCE(array_length(v_next_stations, 1), 0) > 0 THEN v_next_stations[1] ELSE NULL END,
         mfa_required = v_next_mfa,
         version = version + 1
   WHERE id = p_user_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, before_data, after_data, status
  )
  VALUES (
    v_caller.company_id,
    v_target.station_id,
    v_uid,
    v_caller_role,
    v_caller.full_name,
    'UPDATE_STAFF_STATUS',
    'user_profiles',
    p_user_id::TEXT,
    jsonb_build_object('status', v_target.status, 'role_code', v_target_current_role, 'allowed_station_ids', v_target.allowed_station_ids),
    jsonb_build_object('status', v_next_status, 'role_code', v_next_role, 'allowed_station_ids', v_next_stations, 'mfa_required', v_next_mfa),
    'SUCCESS'
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'user_id', p_user_id,
    'status', v_next_status,
    'role_code', v_next_role,
    'mfa_required', v_next_mfa,
    'allowed_station_ids', v_next_stations
  );
END;
$$;

-- =============================================================================
-- NHOM 4: RPC DUYET CHI 2 CAP & MAKER-CHECKER (approve_request_rpc)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.approve_request_rpc(
  p_request_id UUID,
  p_expected_version INT,
  p_decision TEXT, -- 'CHECK' | 'APPROVE' | 'REJECT' (hoac 'CHECKED' | 'APPROVED' | 'REJECTED')
  p_rejection_reason TEXT DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_caller_role TEXT;
  v_action TEXT := UPPER(TRIM(COALESCE(p_decision, '')));
  v_target_status TEXT;
  v_use_requests_tbl BOOLEAN := FALSE;
  v_req RECORD;
  v_idem_rec RECORD;
  v_payload_hash TEXT;
  v_result JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Nguoi dung chua dang nhap!';
  END IF;

  SELECT * INTO v_profile
    FROM public.user_profiles
   WHERE id = v_uid
     AND is_active = TRUE
     AND COALESCE(status, 'ACTIVE') = 'ACTIVE';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN_INACTIVE_USER: Tai khoan khong hoat dong!';
  END IF;

  v_caller_role := UPPER(COALESCE(v_profile.role_code, v_profile.role));
  IF v_caller_role NOT IN ('DIRECTOR', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Chi Ke toan truong hoac Giam doc moi co quyen kiem tra/phe duyet chi!';
  END IF;

  v_target_status := CASE
    WHEN v_action IN ('CHECK', 'CHECKED') THEN 'CHECKED'
    WHEN v_action IN ('APPROVE', 'APPROVED') THEN 'APPROVED'
    WHEN v_action IN ('REJECT', 'REJECTED') THEN 'REJECTED'
    ELSE NULL
  END;
  IF v_target_status IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Hanh dong duyet chi [%] khong hop le!', v_action;
  END IF;

  IF NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '') IS NOT NULL THEN
    v_payload_hash := encode(
      digest(
        convert_to(jsonb_build_object('request_id', p_request_id, 'expected_version', p_expected_version, 'decision', v_target_status)::TEXT, 'UTF8'),
        'sha256'
      ),
      'hex'
    );
    SELECT * INTO v_idem_rec
      FROM public.idempotency_keys
     WHERE company_id = v_profile.company_id
       AND idempotency_key = TRIM(p_idempotency_key);
    IF FOUND THEN
      IF v_idem_rec.payload_hash <> v_payload_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH: Khoa idempotency_key da duoc dung cho du lieu khac!';
      END IF;
      RETURN v_idem_rec.result_json || jsonb_build_object('idempotent_replay', TRUE);
    END IF;
  END IF;

  SELECT * INTO v_req
    FROM public.approval_requests
   WHERE id = p_request_id
     AND company_id = v_profile.company_id
   FOR UPDATE;

  IF NOT FOUND THEN
    SELECT * INTO v_req
      FROM public.requests
     WHERE id = p_request_id
       AND company_id = v_profile.company_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Khong tim thay de nghi chi trong cong ty!';
    END IF;
    v_use_requests_tbl := TRUE;
  END IF;

  IF v_req.version <> p_expected_version THEN
    RAISE EXCEPTION 'OPTIMISTIC_LOCK_CONFLICT: De nghi % da bi thay doi (version %, gui %)!',
      v_req.request_code, v_req.version, p_expected_version;
  END IF;

  -- Maker-Checker tuyet doi
  IF v_req.created_by = v_uid THEN
    INSERT INTO public.audit_logs (
      company_id, station_id, actor_id, actor_role, actor_name,
      action, table_name, record_id, status, note
    )
    VALUES (
      v_profile.company_id, v_req.station_id, v_uid, v_caller_role, v_profile.full_name,
      'MAKER_CHECKER_BLOCKED', CASE WHEN v_use_requests_tbl THEN 'requests' ELSE 'approval_requests' END,
      v_req.id::TEXT, 'BLOCKED', 'Tu choi tu duyet phieu chi do chinh minh tao'
    );
    RAISE EXCEPTION 'MAKER_CHECKER_DENIED: Nguoi lap khong duoc tu kiem tra hoac tu phe duyet phieu %!', v_req.request_code;
  END IF;

  -- Luong 2 cap: CHECK (ACCOUNTANT: PENDING -> CHECKED) -> APPROVE (DIRECTOR: CHECKED -> APPROVED)
  IF v_target_status = 'CHECKED' THEN
    IF v_caller_role <> 'ACCOUNTANT' THEN
      RAISE EXCEPTION 'RBAC_DENIED: Chi ACCOUNTANT moi co quyen kiem tra (CHECK) de nghi chi!';
    END IF;
    IF v_req.status <> 'PENDING' THEN
      RAISE EXCEPTION 'INVALID_STATE: Chi kiem tra duoc phieu o trang thai PENDING (hien tai: %)!', v_req.status;
    END IF;
  ELSIF v_target_status = 'APPROVED' THEN
    IF v_caller_role <> 'DIRECTOR' THEN
      RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR moi co quyen phe duyet chi (APPROVE)!';
    END IF;
    IF v_req.status = 'PENDING' THEN
      RAISE EXCEPTION 'TWO_TIER_FLOW_DENIED: Bat buoc Ke toan truong kiem tra (CHECKED) truoc khi Giam doc duyet!';
    END IF;
    IF v_req.status <> 'CHECKED' THEN
      RAISE EXCEPTION 'INVALID_STATE: De nghi % dang o trang thai %, khong the phe duyet!', v_req.request_code, v_req.status;
    END IF;
  ELSIF v_target_status = 'REJECTED' THEN
    IF NOT (
      (v_caller_role = 'ACCOUNTANT' AND v_req.status = 'PENDING')
      OR (v_caller_role = 'DIRECTOR' AND v_req.status IN ('PENDING', 'CHECKED'))
    ) THEN
      RAISE EXCEPTION 'RBAC_DENIED: Khong du tham quyen hoac trang thai khong hop le de tu choi phieu!';
    END IF;
  END IF;

  IF v_use_requests_tbl THEN
    UPDATE public.requests
       SET status = v_target_status,
           checked_by = CASE WHEN v_target_status = 'CHECKED' THEN v_uid ELSE checked_by END,
           approved_by = CASE WHEN v_target_status IN ('APPROVED', 'REJECTED') THEN v_uid ELSE approved_by END,
           approved_at = CASE WHEN v_target_status IN ('APPROVED', 'REJECTED') THEN NOW() ELSE approved_at END,
           rejection_reason = CASE WHEN v_target_status = 'REJECTED' THEN p_rejection_reason ELSE rejection_reason END,
           version = version + 1
     WHERE id = v_req.id;
  ELSE
    UPDATE public.approval_requests
       SET status = v_target_status,
           checked_by = CASE WHEN v_target_status = 'CHECKED' THEN v_uid ELSE checked_by END,
           approved_by = CASE WHEN v_target_status IN ('APPROVED', 'REJECTED') THEN v_uid ELSE approved_by END,
           approved_at = CASE WHEN v_target_status IN ('APPROVED', 'REJECTED') THEN NOW() ELSE approved_at END,
           rejection_reason = CASE WHEN v_target_status = 'REJECTED' THEN p_rejection_reason ELSE rejection_reason END,
           version = version + 1
     WHERE id = v_req.id;
  END IF;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, before_data, after_data, status, note
  )
  VALUES (
    v_profile.company_id,
    v_req.station_id,
    v_uid,
    v_caller_role,
    v_profile.full_name,
    'REQUEST_' || v_target_status,
    CASE WHEN v_use_requests_tbl THEN 'requests' ELSE 'approval_requests' END,
    v_req.id::TEXT,
    jsonb_build_object('status', v_req.status, 'version', v_req.version),
    jsonb_build_object('status', v_target_status, 'version', v_req.version + 1),
    'SUCCESS',
    p_rejection_reason
  );

  v_result := jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'request_id', v_req.id,
    'request_code', v_req.request_code,
    'status', v_target_status,
    'version', v_req.version + 1
  );

  IF NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '') IS NOT NULL THEN
    INSERT INTO public.idempotency_keys (company_id, idempotency_key, payload_hash, result_json)
    VALUES (v_profile.company_id, TRIM(p_idempotency_key), v_payload_hash, v_result)
    ON CONFLICT (company_id, idempotency_key) DO NOTHING;
  END IF;

  RETURN v_result;
END;
$$;

-- =============================================================================
-- NHOM 5: SO CAI BAT BIEN, KHOA KY GMT+7, IDEMPOTENCY HASH, SEQUENCE & DAO BUT TOAN
-- =============================================================================

CREATE OR REPLACE FUNCTION public.next_voucher_no_tx(
  p_company_id UUID,
  p_prefix TEXT,
  p_voucher_date DATE
)
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_yymm CHAR(4);
  v_seq INT;
  v_clean_prefix TEXT;
  v_vn_date DATE;
BEGIN
  v_clean_prefix := UPPER(TRIM(COALESCE(p_prefix, 'NVK')));
  v_vn_date := COALESCE(p_voucher_date, (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE);
  v_yymm := TO_CHAR(v_vn_date, 'YYMM');

  INSERT INTO public.voucher_sequences (company_id, prefix, year_month, period_ym, last_seq)
  VALUES (p_company_id, v_clean_prefix, v_yymm, v_yymm, 1)
  ON CONFLICT (company_id, prefix, year_month)
  DO UPDATE SET
    last_seq = public.voucher_sequences.last_seq + 1,
    period_ym = EXCLUDED.period_ym,
    updated_at = NOW()
  RETURNING last_seq INTO v_seq;

  RETURN v_clean_prefix || '-' || v_yymm || '-' || LPAD(v_seq::TEXT, 4, '0');
END;
$$;

-- Trigger bat bien tren journal_entries
CREATE OR REPLACE FUNCTION public.enforce_journal_entries_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.doc_status = 'POSTED' OR OLD.is_auto = TRUE THEN
      RAISE EXCEPTION 'IMMUTABLE_LEDGER_USE_REVERSAL: Khong duoc xoa but toan % da POSTED hoac sinh tu dong!', OLD.voucher_no;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF (OLD.doc_status = 'POSTED' OR OLD.is_auto = TRUE) AND (
      NEW.amount IS DISTINCT FROM OLD.amount OR
      NEW.debit_amount IS DISTINCT FROM OLD.debit_amount OR
      NEW.credit_amount IS DISTINCT FROM OLD.credit_amount OR
      NEW.debit_account IS DISTINCT FROM OLD.debit_account OR
      NEW.credit_account IS DISTINCT FROM OLD.credit_account OR
      NEW.entry_date IS DISTINCT FROM OLD.entry_date OR
      NEW.doc_status IS DISTINCT FROM OLD.doc_status
    ) THEN
      RAISE EXCEPTION 'IMMUTABLE_LEDGER_USE_REVERSAL: But toan % da ghi so/tu dong la bat bien, hay dung reverse_voucher_rpc!', OLD.voucher_no;
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_journal_entries_immutable ON public.journal_entries;
CREATE TRIGGER trg_journal_entries_immutable
BEFORE UPDATE OR DELETE ON public.journal_entries
FOR EACH ROW EXECUTE FUNCTION public.enforce_journal_entries_immutable();

-- Cap nhat enforce_vouchers_append_only cho phep reverse_voucher_rpc gan co is_reversed / reversed_by trong transaction noi bo
CREATE OR REPLACE FUNCTION public.enforce_vouchers_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('POSTED', 'REVERSED') THEN
      RAISE EXCEPTION 'IMMUTABLE_LEDGER_USE_REVERSAL: Khong duoc xoa chung tu % da ghi so (%). Hay dung reverse_voucher_rpc!', OLD.voucher_no, OLD.status;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('POSTED', 'REVERSED') THEN
      IF COALESCE(current_setting('app.internal_reversal_tx', TRUE), '') = 'on'
         AND NEW.status = OLD.status
         AND NEW.total_amount = OLD.total_amount
         AND NEW.voucher_date = OLD.voucher_date
         AND NEW.voucher_no = OLD.voucher_no
         AND NEW.is_reversed = TRUE
         AND OLD.is_reversed = FALSE THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'IMMUTABLE_LEDGER_USE_REVERSAL: Chung tu % da ghi so (%) la bat bien. Khong duoc sua truc tiep!', OLD.voucher_no, OLD.status;
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.post_voucher_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_idem TEXT;
  v_payload_hash TEXT;
  v_idem_rec RECORD;
  v_draft_id UUID;
  v_expected_version INT;
  v_station_id UUID;
  v_vtype TEXT;
  v_vdate DATE;
  v_vno TEXT;
  v_voucher_id UUID;
  v_line JSONB;
  v_line_idx INT := 0;
  v_total_dr NUMERIC(18,2) := 0;
  v_total_cr NUMERIC(18,2) := 0;
  v_dr_amt NUMERIC(18,2);
  v_cr_amt NUMERIC(18,2);
  v_dr_acc TEXT;
  v_cr_acc TEXT;
  v_partner_id UUID;
  v_line_station_id UUID;
  v_lock_date DATE;
  v_cfg_lock_date DATE;
  v_result JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Nguoi dung chua dang nhap!';
  END IF;

  SELECT * INTO v_profile
    FROM public.user_profiles
   WHERE id = v_uid
     AND is_active = TRUE
     AND COALESCE(status, 'ACTIVE') = 'ACTIVE';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN: Tai khoan khong ton tai hoac khong o trang thai ACTIVE!';
  END IF;
  v_role := UPPER(COALESCE(v_profile.role_code, v_profile.role));

  -- Idempotency hash check
  v_idem := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
  IF v_idem IS NOT NULL THEN
    v_payload_hash := encode(digest(convert_to((p_payload - 'idempotency_key')::TEXT, 'UTF8'), 'sha256'), 'hex');
    SELECT * INTO v_idem_rec
      FROM public.idempotency_keys
     WHERE company_id = v_profile.company_id
       AND idempotency_key = v_idem;
    IF FOUND THEN
      IF v_idem_rec.payload_hash <> v_payload_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH: Khoa % da duoc su dung cho payload khac!', v_idem;
      END IF;
      RETURN v_idem_rec.result_json || jsonb_build_object('idempotent_replay', TRUE);
    END IF;
  END IF;

  v_vtype := UPPER(TRIM(COALESCE(NULLIF(p_payload->>'voucher_type', ''), 'NVK')));
  v_vdate := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'voucher_date', '')), '')::DATE, (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE);
  v_station_id := NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID;

  IF v_role = 'STATION_MGR' THEN
    IF v_vtype NOT IN ('PT', 'PC', 'KKQ', 'PNK', 'PXK', 'M16') THEN
      RAISE EXCEPTION 'RBAC_DENIED: Cua hang truong khong co quyen lap loai chung tu %!', v_vtype;
    END IF;
    IF v_station_id IS NULL OR NOT (v_station_id = ANY(COALESCE(v_profile.allowed_station_ids, '{}'::UUID[]))) THEN
      RAISE EXCEPTION 'RBAC_DENIED: Tram % khong thuoc pham vi quan ly cua Cua hang truong!', v_station_id;
    END IF;
  ELSIF v_role = 'SALES' THEN
    IF v_vtype NOT IN ('PT', 'BC', 'PXK', 'BBDCCN') THEN
      RAISE EXCEPTION 'RBAC_DENIED: Nhan vien kinh doanh chi duoc thao tac chung tu ban hang/thu no!';
    END IF;
  END IF;

  -- Kiem tra ngay khoa so GMT+7 (period_locks + system_configs)
  SELECT MAX(lock_date) INTO v_lock_date
    FROM public.period_locks
   WHERE company_id = v_profile.company_id
     AND is_active = TRUE;

  SELECT accounting_lock_date INTO v_cfg_lock_date
    FROM public.system_configs
   WHERE company_id = v_profile.company_id;

  v_lock_date := GREATEST(v_lock_date, v_cfg_lock_date);
  IF v_lock_date IS NOT NULL AND v_vdate <= v_lock_date THEN
    RAISE EXCEPTION 'PERIOD_LOCKED: Ngay chung tu % <= ngay khoa so GMT+7 (%). Hay dung reverse_voucher_rpc!', v_vdate, v_lock_date;
  END IF;

  v_draft_id := NULLIF(TRIM(COALESCE(p_payload->>'draft_voucher_id', '')), '')::UUID;
  v_expected_version := NULLIF(TRIM(COALESCE(p_payload->>'expected_version', '')), '')::INT;

  IF v_draft_id IS NOT NULL THEN
    DELETE FROM public.voucher_lines WHERE voucher_id = v_draft_id;
    UPDATE public.vouchers
       SET status = 'DRAFT',
           version = version + 1
     WHERE id = v_draft_id
       AND company_id = v_profile.company_id
       AND status = 'DRAFT'
       AND (v_expected_version IS NULL OR version = v_expected_version)
     RETURNING id, voucher_no INTO v_voucher_id, v_vno;

    IF v_voucher_id IS NULL THEN
      RAISE EXCEPTION 'CONFLICT_OR_LOCKED: Chung tu nhap da bi thay doi hoac da POSTED!';
    END IF;
  ELSE
    v_vno := public.next_voucher_no_tx(v_profile.company_id, v_vtype, v_vdate);
    INSERT INTO public.vouchers (
      company_id, station_id, voucher_no, voucher_type, voucher_date, status,
      description, partner_id, adjusted_voucher_id, reverses_entry_id,
      requires_tax_amendment, khbs_status, is_internal_transfer, is_auto,
      source_module, source_ref_id, created_by, idempotency_key
    )
    VALUES (
      v_profile.company_id,
      v_station_id,
      v_vno,
      v_vtype,
      v_vdate,
      'DRAFT',
      COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'description', '')), ''), 'Chung tu ke toan TT99'),
      NULLIF(TRIM(COALESCE(p_payload->>'partner_id', '')), '')::UUID,
      NULLIF(TRIM(COALESCE(p_payload->>'adjusted_voucher_id', '')), '')::UUID,
      NULLIF(TRIM(COALESCE(p_payload->>'reverses_entry_id', '')), '')::UUID,
      COALESCE((p_payload->>'requires_tax_amendment')::BOOLEAN, FALSE),
      NULLIF(TRIM(COALESCE(p_payload->>'khbs_status', '')), ''),
      COALESCE((p_payload->>'is_internal_transfer')::BOOLEAN, FALSE),
      COALESCE((p_payload->>'is_auto')::BOOLEAN, FALSE),
      NULLIF(TRIM(COALESCE(p_payload->>'source_module', '')), ''),
      NULLIF(TRIM(COALESCE(p_payload->>'source_ref_id', '')), ''),
      v_uid,
      v_idem
    )
    RETURNING id INTO v_voucher_id;
  END IF;

  IF jsonb_typeof(p_payload->'lines') <> 'array' OR jsonb_array_length(p_payload->'lines') = 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Chung tu bat buoc phai co it nhat 1 dong dinh khoan!';
  END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_payload->'lines') LOOP
    v_line_idx := v_line_idx + 1;
    v_dr_acc := TRIM(COALESCE(v_line->>'debit_account', ''));
    v_cr_acc := TRIM(COALESCE(v_line->>'credit_account', ''));
    v_dr_amt := ROUND(COALESCE((v_line->>'debit_amount')::NUMERIC, (v_line->>'amount')::NUMERIC, 0), 2);
    v_cr_amt := ROUND(COALESCE((v_line->>'credit_amount')::NUMERIC, (v_line->>'amount')::NUMERIC, 0), 2);
    v_partner_id := COALESCE(
      NULLIF(TRIM(COALESCE(v_line->>'partner_id', '')), '')::UUID,
      NULLIF(TRIM(COALESCE(p_payload->>'partner_id', '')), '')::UUID
    );
    v_line_station_id := COALESCE(
      NULLIF(TRIM(COALESCE(v_line->>'station_id', '')), '')::UUID,
      v_station_id
    );

    IF v_dr_acc = '' OR v_cr_acc = '' OR v_dr_acc = v_cr_acc THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Dong % co TK No/Co rong hoac trung nhau!', v_line_idx;
    END IF;
    IF v_dr_amt <= 0 OR v_cr_amt <= 0 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Dong % co so tien <= 0!', v_line_idx;
    END IF;
    IF (v_dr_acc ~ '^(131|331|141)' OR v_cr_acc ~ '^(131|331|141)') AND v_partner_id IS NULL THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Dong % dinh khoan TK %/% bat buoc chon Doi tuong (partner_id)!', v_line_idx, v_dr_acc, v_cr_acc;
    END IF;
    IF (v_dr_acc ~ '^(511|632|641)' OR v_cr_acc ~ '^(511|632|641)') AND v_line_station_id IS NULL THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Dong % dinh khoan TK %/% bat buoc chon Tram (station_id)!', v_line_idx, v_dr_acc, v_cr_acc;
    END IF;

    v_total_dr := v_total_dr + v_dr_amt;
    v_total_cr := v_total_cr + v_cr_amt;

    INSERT INTO public.voucher_lines (
      company_id, station_id, voucher_id, line_no, description,
      debit_account, credit_account, debit_amount, credit_amount,
      partner_id, fuel_category_id, quantity, unit_price,
      is_tax_valid, tax_non_deductible_b4
    )
    VALUES (
      v_profile.company_id,
      v_line_station_id,
      v_voucher_id,
      v_line_idx,
      COALESCE(v_line->>'description', p_payload->>'description'),
      v_dr_acc,
      v_cr_acc,
      v_dr_amt,
      v_cr_amt,
      v_partner_id,
      NULLIF(TRIM(COALESCE(v_line->>'fuel_category_id', '')), '')::UUID,
      NULLIF(TRIM(COALESCE(v_line->>'quantity', '')), '')::NUMERIC,
      NULLIF(TRIM(COALESCE(v_line->>'unit_price', '')), '')::NUMERIC,
      COALESCE((v_line->>'is_tax_valid')::BOOLEAN, TRUE),
      COALESCE((v_line->>'tax_non_deductible_b4')::BOOLEAN, v_dr_acc LIKE '811%')
    );

    IF v_dr_amt = v_cr_amt THEN
      INSERT INTO public.journal_entries (
        company_id, station_id, voucher_id, voucher_no, entry_date,
        debit_account, credit_account, amount, debit_amount, credit_amount,
        partner_id, description, doc_status, is_auto, created_by
      )
      VALUES (
        v_profile.company_id,
        v_line_station_id,
        v_voucher_id,
        v_vno,
        v_vdate,
        v_dr_acc,
        v_cr_acc,
        v_dr_amt,
        v_dr_amt,
        v_cr_amt,
        v_partner_id,
        COALESCE(v_line->>'description', p_payload->>'description'),
        'POSTED',
        COALESCE((p_payload->>'is_auto')::BOOLEAN, FALSE),
        v_uid
      );
    END IF;
  END LOOP;

  IF v_total_dr <= 0 OR v_total_dr <> v_total_cr THEN
    RAISE EXCEPTION 'UNBALANCED_VOUCHER: Tong No (%) khac Tong Co (%)!', v_total_dr, v_total_cr;
  END IF;

  UPDATE public.vouchers
     SET status = 'POSTED',
         total_amount = v_total_dr,
         posted_by = v_uid,
         posted_at = NOW(),
         version = version + 1
   WHERE id = v_voucher_id;

  PERFORM public.apply_voucher_to_period_balances_tx(v_voucher_id);

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status
  )
  VALUES (
    v_profile.company_id, v_station_id, v_uid, v_role, v_profile.full_name,
    'POST_VOUCHER', 'vouchers', v_voucher_id::TEXT,
    jsonb_build_object('voucher_no', v_vno, 'voucher_type', v_vtype, 'voucher_date', v_vdate, 'total_amount', v_total_dr),
    'SUCCESS'
  );

  v_result := jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'voucher_id', v_voucher_id,
    'voucher_no', v_vno,
    'status', 'POSTED',
    'total_amount', v_total_dr
  );

  IF v_idem IS NOT NULL THEN
    INSERT INTO public.idempotency_keys (company_id, idempotency_key, payload_hash, result_json)
    VALUES (v_profile.company_id, v_idem, v_payload_hash, v_result)
    ON CONFLICT (company_id, idempotency_key) DO NOTHING;
  END IF;

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.reverse_voucher_rpc(
  p_original_voucher_id UUID,
  p_adjustment_date DATE DEFAULT NULL,
  p_reason TEXT DEFAULT 'Huy / Ghi dao chung tu',
  p_adjustment_kind TEXT DEFAULT 'REVERSAL',
  p_requires_tax_amendment BOOLEAN DEFAULT FALSE,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_orig RECORD;
  v_adj_date DATE;
  v_lock_date DATE;
  v_cfg_lock_date DATE;
  v_rev_lines JSONB := '[]'::JSONB;
  v_ln RECORD;
  v_rev_res JSONB;
  v_rev_vno TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Nguoi dung chua dang nhap!';
  END IF;

  SELECT * INTO v_profile
    FROM public.user_profiles
   WHERE id = v_uid
     AND is_active = TRUE
     AND COALESCE(status, 'ACTIVE') = 'ACTIVE';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN_INACTIVE_USER: Tai khoan khong hoat dong!';
  END IF;

  v_role := UPPER(COALESCE(v_profile.role_code, v_profile.role));
  IF v_role NOT IN ('DIRECTOR', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc lap but toan dao!';
  END IF;

  SELECT * INTO v_orig
    FROM public.vouchers
   WHERE id = p_original_voucher_id
     AND company_id = v_profile.company_id
   FOR UPDATE;

  IF NOT FOUND OR v_orig.status <> 'POSTED' THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_NOT_POSTED: Khong tim thay chung tu POSTED de lap but toan dao!';
  END IF;

  IF COALESCE(v_orig.is_reversed, FALSE) = TRUE
     OR v_orig.reversed_by IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM public.vouchers v2
        WHERE v2.company_id = v_profile.company_id
          AND (v2.reverses_entry_id = v_orig.id OR v2.adjusted_voucher_id = v_orig.id)
     ) THEN
    RAISE EXCEPTION 'ALREADY_REVERSED: Chung tu % da duoc ghi dao truoc do!', v_orig.voucher_no;
  END IF;

  v_adj_date := COALESCE(p_adjustment_date, (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE);

  SELECT MAX(lock_date) INTO v_lock_date
    FROM public.period_locks
   WHERE company_id = v_profile.company_id AND is_active = TRUE;
  SELECT accounting_lock_date INTO v_cfg_lock_date
    FROM public.system_configs
   WHERE company_id = v_profile.company_id;
  v_lock_date := GREATEST(v_lock_date, v_cfg_lock_date);

  IF v_lock_date IS NOT NULL AND v_adj_date <= v_lock_date THEN
    RAISE EXCEPTION 'PERIOD_LOCKED: Ngay dao chung tu % <= ngay khoa so GMT+7 (%).', v_adj_date, v_lock_date;
  END IF;

  FOR v_ln IN SELECT * FROM public.voucher_lines WHERE voucher_id = p_original_voucher_id ORDER BY line_no ASC LOOP
    v_rev_lines := v_rev_lines || jsonb_build_array(jsonb_build_object(
      'description', COALESCE(NULLIF(TRIM(p_reason), ''), 'Dao chung tu ' || v_orig.voucher_no),
      'debit_account', v_ln.credit_account,
      'credit_account', v_ln.debit_account,
      'debit_amount', v_ln.credit_amount,
      'credit_amount', v_ln.debit_amount,
      'partner_id', v_ln.partner_id,
      'station_id', v_ln.station_id
    ));
  END LOOP;

  v_rev_res := public.post_voucher_rpc(jsonb_build_object(
    'voucher_type', 'NVK',
    'voucher_date', v_adj_date,
    'station_id', v_orig.station_id,
    'partner_id', v_orig.partner_id,
    'adjusted_voucher_id', v_orig.id,
    'reverses_entry_id', v_orig.id,
    'requires_tax_amendment', COALESCE(p_requires_tax_amendment, FALSE),
    'khbs_status', CASE WHEN COALESCE(p_requires_tax_amendment, FALSE) THEN 'PENDING_KHBS' ELSE NULL END,
    'source_module', COALESCE(NULLIF(TRIM(p_adjustment_kind), ''), 'REVERSAL'),
    'source_ref_id', v_orig.voucher_no,
    'description', 'Dao but toan (' || COALESCE(NULLIF(TRIM(p_adjustment_kind), ''), 'REVERSAL') || ') cho ' || v_orig.voucher_no || ': ' || COALESCE(p_reason, ''),
    'idempotency_key', p_idempotency_key,
    'lines', v_rev_lines
  ));

  v_rev_vno := v_rev_res->>'voucher_no';

  PERFORM set_config('app.internal_reversal_tx', 'on', TRUE);
  UPDATE public.vouchers
     SET is_reversed = TRUE,
         reversed_by = v_rev_vno
   WHERE id = v_orig.id;
  PERFORM set_config('app.internal_reversal_tx', 'off', TRUE);

  UPDATE public.journal_entries
     SET is_reversed = TRUE,
         reversed_by = v_rev_vno
   WHERE voucher_id = v_orig.id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, before_data, after_data, status, note
  )
  VALUES (
    v_profile.company_id,
    v_orig.station_id,
    v_uid,
    v_role,
    v_profile.full_name,
    'REVERSE_VOUCHER',
    'vouchers',
    v_orig.id::TEXT,
    jsonb_build_object('voucher_no', v_orig.voucher_no, 'is_reversed', FALSE),
    jsonb_build_object('reversed_by', v_rev_vno, 'reverses_entry_id', v_orig.id, 'reversal_voucher_id', v_rev_res->>'voucher_id'),
    'SUCCESS',
    p_reason
  );

  RETURN v_rev_res || jsonb_build_object(
    'original_voucher_id', v_orig.id,
    'reversed_by', v_rev_vno,
    'reverses_entry_id', v_orig.id
  );
END;
$$;

-- =============================================================================
-- NHOM 6: RPC TRAM, PII & XUAT EXCEL (create_station_rpc, reveal_sensitive_field_rpc, log_export_audit_rpc)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.create_station_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_code TEXT;
  v_name TEXT;
  v_seq INT;
  v_station_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Nguoi dung chua dang nhap!';
  END IF;

  SELECT * INTO v_profile
    FROM public.user_profiles
   WHERE id = v_uid
     AND is_active = TRUE
     AND COALESCE(status, 'ACTIVE') = 'ACTIVE';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN_INACTIVE_USER: Tai khoan khong hoat dong!';
  END IF;

  v_role := UPPER(COALESCE(v_profile.role_code, v_profile.role));
  IF v_role NOT IN ('DIRECTOR', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc tao tram moi!';
  END IF;

  v_code := UPPER(TRIM(COALESCE(p_payload->>'station_code', '')));
  v_name := TRIM(COALESCE(p_payload->>'station_name', ''));
  IF v_code = '' OR v_name = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Bat buoc nhap ma tram (station_code) va ten tram (station_name)!';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.stations
     WHERE company_id = v_profile.company_id
       AND UPPER(TRIM(station_code)) = v_code
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_STATION_CODE: Ma tram % da ton tai trong cong ty!', v_code;
  END IF;

  INSERT INTO public.station_sequences (company_id, last_seq)
  VALUES (v_profile.company_id, 1)
  ON CONFLICT (company_id)
  DO UPDATE SET
    last_seq = public.station_sequences.last_seq + 1,
    updated_at = NOW()
  RETURNING last_seq INTO v_seq;

  INSERT INTO public.stations (
    company_id, station_code, station_name, station_seq,
    ownership_type, region_zone, address, cash_account_code, is_active
  )
  VALUES (
    v_profile.company_id,
    v_code,
    v_name,
    v_seq,
    COALESCE(NULLIF(UPPER(TRIM(COALESCE(p_payload->>'ownership_type', ''))), ''), 'OWNED'),
    COALESCE((p_payload->>'region_zone')::SMALLINT, 1),
    NULLIF(TRIM(COALESCE(p_payload->>'address', '')), ''),
    '1111-' || REPLACE(v_code, 'HSP-', ''),
    TRUE
  )
  RETURNING id INTO v_station_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status
  )
  VALUES (
    v_profile.company_id,
    v_station_id,
    v_uid,
    v_role,
    v_profile.full_name,
    'CREATE_STATION',
    'stations',
    v_station_id::TEXT,
    jsonb_build_object('station_code', v_code, 'station_name', v_name, 'station_seq', v_seq),
    'SUCCESS'
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'station_id', v_station_id,
    'station_seq', v_seq,
    'station_code', v_code,
    'station_name', v_name
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.reveal_sensitive_field_rpc(
  p_employee_id UUID,
  p_field_name TEXT DEFAULT 'ALL'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_sens RECORD;
  v_field TEXT := LOWER(TRIM(COALESCE(p_field_name, 'ALL')));
  v_value TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Nguoi dung chua dang nhap!';
  END IF;

  SELECT * INTO v_profile
    FROM public.user_profiles
   WHERE id = v_uid
     AND is_active = TRUE
     AND COALESCE(status, 'ACTIVE') = 'ACTIVE';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN_INACTIVE_USER: Tai khoan khong hoat dong!';
  END IF;

  v_role := UPPER(COALESCE(v_profile.role_code, v_profile.role));
  IF v_role NOT IN ('DIRECTOR', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc giai ma PII!';
  END IF;

  IF public.current_auth_aal() <> 'aal2' THEN
    RAISE EXCEPTION 'MFA_AAL2_REQUIRED: Giai ma du lieu PII nhan su yeu cau AAL2!';
  END IF;

  SELECT * INTO v_sens
    FROM public.employees_sensitive
   WHERE employee_id = p_employee_id
     AND company_id = v_profile.company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay ho so PII nhan su trong cong ty!';
  END IF;

  IF v_field NOT IN ('all', 'cccd_no', 'personal_tax_code', 'tax_code', 'bank_account_no', 'bank_name', 'base_salary', 'allowance_total', 'bhxh_no', 'personal_phone', 'home_address') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Truong PII [%] khong hop le!', p_field_name;
  END IF;

  v_value := CASE v_field
    WHEN 'cccd_no' THEN v_sens.cccd_no
    WHEN 'personal_tax_code' THEN v_sens.personal_tax_code
    WHEN 'tax_code' THEN v_sens.personal_tax_code
    WHEN 'bank_account_no' THEN v_sens.bank_account_no
    WHEN 'bank_name' THEN v_sens.bank_name
    WHEN 'base_salary' THEN v_sens.base_salary::TEXT
    WHEN 'allowance_total' THEN v_sens.allowance_total::TEXT
    WHEN 'bhxh_no' THEN v_sens.bhxh_no
    WHEN 'personal_phone' THEN v_sens.personal_phone
    WHEN 'home_address' THEN v_sens.home_address
    ELSE NULL
  END;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status
  )
  VALUES (
    v_profile.company_id,
    v_sens.station_id,
    v_uid,
    v_role,
    v_profile.full_name,
    'REVEAL_PII_FIELD',
    'employees_sensitive',
    p_employee_id::TEXT,
    jsonb_build_object('field_name', v_field),
    'SUCCESS'
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'employee_id', p_employee_id,
    'field_name', v_field,
    'value', v_value,
    'data', CASE WHEN v_field = 'all' THEN jsonb_build_object(
      'employee_id', v_sens.employee_id,
      'cccd_no', v_sens.cccd_no,
      'personal_tax_code', v_sens.personal_tax_code,
      'bank_name', v_sens.bank_name,
      'bank_account_no', v_sens.bank_account_no,
      'base_salary', v_sens.base_salary,
      'allowance_total', v_sens.allowance_total,
      'bhxh_no', v_sens.bhxh_no
    ) ELSE NULL END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.log_export_audit_rpc(
  p_report_type TEXT,
  p_report_name TEXT,
  p_file_name TEXT,
  p_period_label TEXT DEFAULT 'N/A',
  p_row_count INT DEFAULT 0,
  p_footer_text TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_rtype TEXT := UPPER(TRIM(COALESCE(p_report_type, 'GENERAL_LEDGER')));
  v_allowed BOOLEAN := FALSE;
  v_audit_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Nguoi dung chua dang nhap!';
  END IF;

  SELECT * INTO v_profile
    FROM public.user_profiles
   WHERE id = v_uid
     AND is_active = TRUE
     AND COALESCE(status, 'ACTIVE') = 'ACTIVE';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN_INACTIVE_USER: Tai khoan khong hoat dong!';
  END IF;
  v_role := UPPER(COALESCE(v_profile.role_code, v_profile.role));

  IF v_rtype IN ('INVENTORY_SUMMARY', 'SHIFT_LOG', 'STATION_OPERATIONS') THEN
    v_allowed := v_role IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR');
  ELSIF v_rtype = 'PRICE_BOARD' THEN
    v_allowed := v_role IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR', 'SALES');
  ELSE
    v_allowed := v_role IN ('DIRECTOR', 'ACCOUNTANT');
  END IF;

  IF NOT v_allowed THEN
    INSERT INTO public.audit_logs (
      company_id, station_id, actor_id, actor_role, actor_name,
      action, table_name, record_id, after_data, status, note
    )
    VALUES (
      v_profile.company_id, v_profile.station_id, v_uid, v_role, v_profile.full_name,
      'EXPORT_EXCEL_BLOCKED', v_rtype, p_file_name,
      jsonb_build_object('report_name', p_report_name, 'period', p_period_label),
      'BLOCKED', 'RBAC_DENIED'
    );
    RAISE EXCEPTION 'RBAC_DENIED: Vai tro % khong duoc phep xuat bao cao %!', v_role, v_rtype;
  END IF;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status
  )
  VALUES (
    v_profile.company_id,
    v_profile.station_id,
    v_uid,
    v_role,
    v_profile.full_name,
    'EXPORT_EXCEL',
    v_rtype,
    p_file_name,
    jsonb_build_object(
      'report_name', p_report_name,
      'period', COALESCE(p_period_label, 'N/A'),
      'row_count', COALESCE(p_row_count, 0),
      'footer', p_footer_text
    ),
    'SUCCESS'
  )
  RETURNING id INTO v_audit_id;

  RETURN jsonb_build_object('success', TRUE, 'audit_id', v_audit_id);
END;
$$;

-- Cap quyen EXECUTE RPC cho authenticated (va chan anon)
REVOKE ALL ON FUNCTION public.add_staff_member_rpc(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_staff_status_rpc(UUID, TEXT, TEXT, UUID[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.approve_request_rpc(UUID, INT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.post_voucher_rpc(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reverse_voucher_rpc(UUID, DATE, TEXT, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_station_rpc(JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reveal_sensitive_field_rpc(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.log_export_audit_rpc(TEXT, TEXT, TEXT, TEXT, INT, TEXT) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.add_staff_member_rpc(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_staff_status_rpc(UUID, TEXT, TEXT, UUID[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.approve_request_rpc(UUID, INT, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.post_voucher_rpc(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_voucher_rpc(UUID, DATE, TEXT, TEXT, BOOLEAN, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_station_rpc(JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reveal_sensitive_field_rpc(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.log_export_audit_rpc(TEXT, TEXT, TEXT, TEXT, INT, TEXT) TO authenticated;

-- Statement-level immutable guard for audit_logs
CREATE OR REPLACE FUNCTION public.prevent_audit_logs_mutation_stmt()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'AUDIT_LOGS_IMMUTABLE: Cam UPDATE/DELETE tren bang audit_logs';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable_stmt ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable_stmt
BEFORE UPDATE OR DELETE ON public.audit_logs
FOR EACH STATEMENT
EXECUTE FUNCTION public.prevent_audit_logs_mutation_stmt();
