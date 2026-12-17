-- =============================================================================
-- MIGRATION 021: SO VON THUC CO DONG (2 SEP) & TRUY VET TIEN GIAI NGAN DU NCC
--                (public.shareholder_profiles,
--                 public.shareholder_capital_txs,
--                 public.supplier_disbursement_audits)
-- ERP Xang Dau Ha Son Petro — Single Source of Truth, Multi-Company, RLS Fail-Closed
--
-- Ghi chu nghiep vu:
--   - Day la SO QUAN TRI NOI BO CO DONG, tach bach 100% khoi So Ke toan Thue TT99
--     (khong sinh but toan vao journal_entries, khong anh huong BCTC / To khai thue).
--   - Chi role DIRECTOR va ACCOUNTANT cung company_id moi duoc truy cap.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. HO SO CO DONG & MOC CHOT VON THUC CUT-OFF (public.shareholder_profiles)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shareholder_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  full_name TEXT NOT NULL,
  role_label TEXT NOT NULL DEFAULT 'Cổ đông góp vốn',
  ownership_percent NUMERIC(5,2) NOT NULL DEFAULT 50
    CHECK (ownership_percent >= 0 AND ownership_percent <= 100),
  cutoff_date DATE NOT NULL DEFAULT CURRENT_DATE,
  opening_real_capital NUMERIC(18,0) NOT NULL DEFAULT 0,
  cutoff_breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
  note TEXT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shareholder_profiles_company_active
  ON public.shareholder_profiles (company_id, is_active, created_at ASC);

-- -----------------------------------------------------------------------------
-- 2. SO CHI TIET DONG TIEN TUNG SEP (public.shareholder_capital_txs)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shareholder_capital_txs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  shareholder_id UUID NOT NULL REFERENCES public.shareholder_profiles(id) ON DELETE CASCADE,
  tx_date DATE NOT NULL,
  tx_type VARCHAR(32) NOT NULL
    CHECK (tx_type IN (
      'CAPITAL_IN',
      'LOAN_COLLATERAL_IN',
      'EXPENSE_PAID_FOR_CO',
      'PROFIT_SHARE',
      'DRAW_CASH',
      'SUPPLIER_REFUND_CASH',
      'SAVINGS_HOLD',
      'SAVINGS_RETURN',
      'ADJUSTMENT'
    )),
  direction VARCHAR(8) NOT NULL DEFAULT 'IN'
    CHECK (direction IN ('IN', 'OUT')),
  amount NUMERIC(18,0) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  bank_account_code VARCHAR(40) NULL,
  related_partner_name TEXT NULL,
  reference_no VARCHAR(80) NULL,
  note TEXT NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_name TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shareholder_txs_company_date
  ON public.shareholder_capital_txs (company_id, tx_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_shareholder_txs_shareholder
  ON public.shareholder_capital_txs (shareholder_id, tx_date DESC);

-- -----------------------------------------------------------------------------
-- 3. TRUY VET TIEN GIAI NGAN DU TAI NCC & TIET KIEM 1281 (public.supplier_disbursement_audits)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.supplier_disbursement_audits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  partner_id UUID NULL REFERENCES public.partners(id) ON DELETE SET NULL,
  partner_code VARCHAR(80) NULL,
  partner_name TEXT NOT NULL,
  as_of_date DATE NOT NULL,
  total_bank_paid_and_disbursed NUMERIC(18,0) NOT NULL DEFAULT 0
    CHECK (total_bank_paid_and_disbursed >= 0),
  total_invoiced_amount NUMERIC(18,0) NOT NULL DEFAULT 0
    CHECK (total_invoiced_amount >= 0),
  supplier_confirmed_deposit NUMERIC(18,0) NOT NULL DEFAULT 0
    CHECK (supplier_confirmed_deposit >= 0),
  cash_refunded_to_owner NUMERIC(18,0) NOT NULL DEFAULT 0
    CHECK (cash_refunded_to_owner >= 0),
  savings_deposited_amount NUMERIC(18,0) NOT NULL DEFAULT 0
    CHECK (savings_deposited_amount >= 0),
  unaccounted_outside_cash NUMERIC(18,0) NOT NULL DEFAULT 0,
  owner_shareholder_id UUID NULL REFERENCES public.shareholder_profiles(id) ON DELETE SET NULL,
  note TEXT NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_name TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_supplier_disb_audits_company_date
  ON public.supplier_disbursement_audits (company_id, as_of_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_supplier_disb_audits_partner
  ON public.supplier_disbursement_audits (partner_id);

-- -----------------------------------------------------------------------------
-- 4. RLS FAIL-CLOSED + REVOKE ANON (DIRECTOR & ACCOUNTANT ONLY)
-- -----------------------------------------------------------------------------
ALTER TABLE public.shareholder_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shareholder_profiles FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.shareholder_profiles FROM anon;

ALTER TABLE public.shareholder_capital_txs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shareholder_capital_txs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.shareholder_capital_txs FROM anon;

ALTER TABLE public.supplier_disbursement_audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_disbursement_audits FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.supplier_disbursement_audits FROM anon;

-- 4.1 RLS: shareholder_profiles
DROP POLICY IF EXISTS shareholder_profiles_select ON public.shareholder_profiles;
DROP POLICY IF EXISTS shareholder_profiles_insert ON public.shareholder_profiles;
DROP POLICY IF EXISTS shareholder_profiles_update ON public.shareholder_profiles;
DROP POLICY IF EXISTS shareholder_profiles_delete ON public.shareholder_profiles;

CREATE POLICY shareholder_profiles_select ON public.shareholder_profiles
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY shareholder_profiles_insert ON public.shareholder_profiles
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY shareholder_profiles_update ON public.shareholder_profiles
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

CREATE POLICY shareholder_profiles_delete ON public.shareholder_profiles
FOR DELETE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 4.2 RLS: shareholder_capital_txs
DROP POLICY IF EXISTS shareholder_capital_txs_select ON public.shareholder_capital_txs;
DROP POLICY IF EXISTS shareholder_capital_txs_insert ON public.shareholder_capital_txs;
DROP POLICY IF EXISTS shareholder_capital_txs_update ON public.shareholder_capital_txs;
DROP POLICY IF EXISTS shareholder_capital_txs_delete ON public.shareholder_capital_txs;

CREATE POLICY shareholder_capital_txs_select ON public.shareholder_capital_txs
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY shareholder_capital_txs_insert ON public.shareholder_capital_txs
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY shareholder_capital_txs_update ON public.shareholder_capital_txs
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

CREATE POLICY shareholder_capital_txs_delete ON public.shareholder_capital_txs
FOR DELETE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 4.3 RLS: supplier_disbursement_audits
DROP POLICY IF EXISTS supplier_disb_audits_select ON public.supplier_disbursement_audits;
DROP POLICY IF EXISTS supplier_disb_audits_insert ON public.supplier_disbursement_audits;
DROP POLICY IF EXISTS supplier_disb_audits_update ON public.supplier_disbursement_audits;
DROP POLICY IF EXISTS supplier_disb_audits_delete ON public.supplier_disbursement_audits;

CREATE POLICY supplier_disb_audits_select ON public.supplier_disbursement_audits
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY supplier_disb_audits_insert ON public.supplier_disbursement_audits
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY supplier_disb_audits_update ON public.supplier_disbursement_audits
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

CREATE POLICY supplier_disb_audits_delete ON public.supplier_disbursement_audits
FOR DELETE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- -----------------------------------------------------------------------------
-- 5. BAT REALTIME CHO 3 BANG MOI (IDEMPOTENT)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOR v_tbl IN SELECT unnest(ARRAY[
    'shareholder_profiles',
    'shareholder_capital_txs',
    'supplier_disbursement_audits'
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
