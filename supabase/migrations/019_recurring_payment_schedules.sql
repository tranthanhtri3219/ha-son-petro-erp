-- =============================================================================
-- MIGRATION 019: LICH CHI DINH KY & NHAC HAN THANH TOAN CHO KE TOAN
--                (public.recurring_payment_schedules & public.recurring_payment_logs)
-- ERP Xang Dau Ha Son Petro — Single Source of Truth, Multi-Company, RLS Fail-Closed
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. BANG LICH CHI DINH KY (public.recurring_payment_schedules)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.recurring_payment_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NULL REFERENCES public.stations(id) ON DELETE RESTRICT,
  partner_id UUID NULL REFERENCES public.partners(id) ON DELETE SET NULL,
  partner_name TEXT,
  title TEXT NOT NULL,
  category VARCHAR(32) NOT NULL DEFAULT 'OPERATING'
    CHECK (category IN (
      'RENT', 'PAYROLL', 'SOCIAL_INSURANCE', 'TAX',
      'UTILITY', 'SOFTWARE', 'LOAN_INTEREST', 'COMPLIANCE', 'SUPPLIER', 'OPERATING', 'OTHER'
    )),
  expected_amount NUMERIC(18,0) NOT NULL DEFAULT 0 CHECK (expected_amount >= 0),
  frequency VARCHAR(16) NOT NULL DEFAULT 'MONTHLY'
    CHECK (frequency IN ('MONTHLY', 'QUARTERLY', 'YEARLY', 'ONE_TIME')),
  due_day SMALLINT NOT NULL DEFAULT 5 CHECK (due_day BETWEEN 1 AND 31),
  due_month SMALLINT NULL CHECK (due_month IS NULL OR due_month BETWEEN 1 AND 12),
  one_time_due_date DATE NULL,
  remind_before_days SMALLINT NOT NULL DEFAULT 5 CHECK (remind_before_days BETWEEN 0 AND 60),
  payment_method VARCHAR(20) NOT NULL DEFAULT 'BANK_TRANSFER'
    CHECK (payment_method IN ('BANK_TRANSFER', 'CASH')),
  next_due_date DATE NOT NULL,
  last_paid_period VARCHAR(20) NULL,
  last_paid_at TIMESTAMPTZ NULL,
  note TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_recurring_sched_company_due
  ON public.recurring_payment_schedules (company_id, is_active, next_due_date ASC);

-- -----------------------------------------------------------------------------
-- 2. BANG LICH SU DA CHI THEO KY (public.recurring_payment_logs)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.recurring_payment_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  schedule_id UUID NOT NULL REFERENCES public.recurring_payment_schedules(id) ON DELETE CASCADE,
  period_key VARCHAR(20) NOT NULL,
  due_date DATE NOT NULL,
  paid_date DATE NOT NULL,
  paid_amount NUMERIC(18,0) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  voucher_no VARCHAR(60) NULL,
  request_id UUID NULL REFERENCES public.requests(id) ON DELETE SET NULL,
  note TEXT,
  confirmed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  confirmed_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_recurring_payment_log_period UNIQUE (schedule_id, period_key)
);

CREATE INDEX IF NOT EXISTS idx_recurring_logs_company_date
  ON public.recurring_payment_logs (company_id, paid_date DESC, created_at DESC);

-- -----------------------------------------------------------------------------
-- 3. RLS FAIL-CLOSED + REVOKE ANON
-- -----------------------------------------------------------------------------
ALTER TABLE public.recurring_payment_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recurring_payment_schedules FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.recurring_payment_schedules FROM anon;

ALTER TABLE public.recurring_payment_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recurring_payment_logs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.recurring_payment_logs FROM anon;

-- 3.1 RLS: recurring_payment_schedules (DIRECTOR & ACCOUNTANT)
DROP POLICY IF EXISTS recurring_schedules_select ON public.recurring_payment_schedules;
DROP POLICY IF EXISTS recurring_schedules_insert ON public.recurring_payment_schedules;
DROP POLICY IF EXISTS recurring_schedules_update ON public.recurring_payment_schedules;
DROP POLICY IF EXISTS recurring_schedules_delete ON public.recurring_payment_schedules;

CREATE POLICY recurring_schedules_select ON public.recurring_payment_schedules
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY recurring_schedules_insert ON public.recurring_payment_schedules
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY recurring_schedules_update ON public.recurring_payment_schedules
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY recurring_schedules_delete ON public.recurring_payment_schedules
FOR DELETE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 3.2 RLS: recurring_payment_logs (DIRECTOR & ACCOUNTANT)
DROP POLICY IF EXISTS recurring_logs_select ON public.recurring_payment_logs;
DROP POLICY IF EXISTS recurring_logs_insert ON public.recurring_payment_logs;
DROP POLICY IF EXISTS recurring_logs_update ON public.recurring_payment_logs;
DROP POLICY IF EXISTS recurring_logs_delete ON public.recurring_payment_logs;

CREATE POLICY recurring_logs_select ON public.recurring_payment_logs
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY recurring_logs_insert ON public.recurring_payment_logs
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY recurring_logs_update ON public.recurring_payment_logs
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY recurring_logs_delete ON public.recurring_payment_logs
FOR DELETE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- -----------------------------------------------------------------------------
-- 4. BAT REALTIME CHO 2 BANG MOI (IDEMPOTENT)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOR v_tbl IN SELECT unnest(ARRAY[
    'recurring_payment_schedules',
    'recurring_payment_logs'
  ])
  LOOP
    IF NOT EXISTS (
      SELECT 1
        FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = v_tbl
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_tbl);
    END IF;
  END LOOP;
END $$;
