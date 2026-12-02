-- =============================================================================
-- MIGRATION 001: CORE SCHEMA, MULTI-TENANT PARENT-BRANCH & PERFORMANCE INDEXES
-- ERP Xang Dau - Chuan TT99/2025/TT-BTC
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Helper cap nhat updated_at tu dong (tương thích voi accountant_vault.sql)
CREATE OR REPLACE FUNCTION public.set_updated_at_column()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

-- =============================================================================
-- 1. CONG TY ME & CHI NHANH / CUA HANG XANG DAU
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_code VARCHAR(32) NOT NULL UNIQUE,
  company_name TEXT NOT NULL,
  short_name TEXT,
  tax_code VARCHAR(20) NOT NULL,
  address TEXT,
  phone VARCHAR(30),
  hotline VARCHAR(30),
  allow_single_owner_self_approval BOOLEAN NOT NULL DEFAULT FALSE,
  legal_references JSONB NOT NULL DEFAULT '{}'::JSONB,
  accounting_tax_config JSONB NOT NULL DEFAULT '{}'::JSONB,
  loss_norm_versions JSONB NOT NULL DEFAULT '[]'::JSONB,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE
);

CREATE TABLE IF NOT EXISTS public.stations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NULL, -- Tu tham chieu / null neu can nhat quan schema da tram
  station_code VARCHAR(32) NOT NULL,
  station_name TEXT NOT NULL,
  ownership_type VARCHAR(20) NOT NULL DEFAULT 'OWNED' CHECK (ownership_type IN ('OWNED', 'BCC')),
  region_zone SMALLINT NOT NULL DEFAULT 1 CHECK (region_zone IN (1, 2)),
  bcc_partner_name TEXT,
  bcc_split_method VARCHAR(30) DEFAULT 'PROFIT_SHARE',
  bcc_partner_share_pct NUMERIC(5,2) DEFAULT 50.00,
  bcc_cit_rate NUMERIC(5,2),
  address TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  UNIQUE (company_id, station_code)
);

-- =============================================================================
-- 2. HO SO NGUOI DUNG & PHAN QUYEN (RBAC)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.user_profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone VARCHAR(30),
  role VARCHAR(24) NOT NULL CHECK (role IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR', 'SALES')),
  allowed_station_ids UUID[] NOT NULL DEFAULT '{}',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE
);

-- =============================================================================
-- 3. DANH MUC KE TOAN & VAN HANH (COA, DOI TAC, XANG DAU, BON BE)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.chart_of_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
  account_code VARCHAR(30) NOT NULL,
  account_name TEXT NOT NULL,
  category TEXT NOT NULL,
  normal_side VARCHAR(10) NOT NULL CHECK (normal_side IN ('DEBIT', 'CREDIT', 'BOTH')),
  account_origin VARCHAR(20) NOT NULL DEFAULT 'COMPANY_SUB' CHECK (account_origin IN ('TT99_STANDARD', 'COMPANY_SUB')),
  parent_standard_code VARCHAR(20) NOT NULL,
  requires_partner BOOLEAN NOT NULL DEFAULT FALSE,
  requires_station BOOLEAN NOT NULL DEFAULT FALSE,
  is_tax_deductible BOOLEAN NOT NULL DEFAULT TRUE,
  is_obsolete BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  UNIQUE (company_id, account_code)
);

CREATE TABLE IF NOT EXISTS public.partners (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
  partner_code VARCHAR(40) NOT NULL,
  partner_name TEXT NOT NULL,
  short_name TEXT,
  tax_code VARCHAR(20),
  partner_type VARCHAR(16) NOT NULL CHECK (partner_type IN ('CUSTOMER', 'SUPPLIER', 'BOTH')),
  is_customer BOOLEAN NOT NULL DEFAULT TRUE,
  is_supplier BOOLEAN NOT NULL DEFAULT FALSE,
  address TEXT,
  phone VARCHAR(30),
  credit_limit NUMERIC(18,2) NOT NULL DEFAULT 0,
  credit_limit_liters NUMERIC(18,3) NOT NULL DEFAULT 0,
  payment_term_days INT NOT NULL DEFAULT 30,
  allowed_plates TEXT,
  opening_debit_131 NUMERIC(18,2) NOT NULL DEFAULT 0,
  opening_credit_331 NUMERIC(18,2) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  UNIQUE (company_id, partner_code)
);

CREATE TABLE IF NOT EXISTS public.fuel_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
  item_code VARCHAR(40) NOT NULL,
  item_name TEXT NOT NULL,
  item_type VARCHAR(24) NOT NULL DEFAULT 'HANG_HOA',
  unit VARCHAR(20) NOT NULL DEFAULT 'Lít',
  vat_rate VARCHAR(16) NOT NULL DEFAULT 'KKTNT',
  env_tax_per_unit NUMERIC(18,2) NOT NULL DEFAULT 0,
  warehouse_account VARCHAR(20) NOT NULL DEFAULT '1561',
  retail_price_zone1 NUMERIC(18,2) NOT NULL DEFAULT 0,
  retail_price_zone2 NUMERIC(18,2) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  UNIQUE (company_id, item_code)
);

CREATE TABLE IF NOT EXISTS public.tanks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE RESTRICT,
  tank_code VARCHAR(40) NOT NULL,
  tank_name TEXT NOT NULL,
  fuel_category_id UUID REFERENCES public.fuel_categories(id) ON DELETE RESTRICT,
  item_code VARCHAR(40) NOT NULL,
  capacity_liters NUMERIC(18,3) NOT NULL CHECK (capacity_liters > 0),
  dip_unit VARCHAR(10) NOT NULL DEFAULT 'MM' CHECK (dip_unit IN ('MM', 'CM')),
  current_book_liters NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (current_book_liters >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  UNIQUE (company_id, station_id, tank_code)
);

CREATE TABLE IF NOT EXISTS public.tank_calibration_charts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE RESTRICT,
  tank_id UUID NOT NULL REFERENCES public.tanks(id) ON DELETE CASCADE,
  dip_mm NUMERIC(10,2) NOT NULL CHECK (dip_mm >= 0),
  liters NUMERIC(18,3) NOT NULL CHECK (liters >= 0),
  effective_from DATE NOT NULL DEFAULT DATE '2026-01-01',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  UNIQUE (tank_id, dip_mm, effective_from)
);

-- =============================================================================
-- 4. SO CAI TAP TRUNG (APPEND-ONLY) & CAP SO CHUNG TU CONCURRENT
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.voucher_sequences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  prefix VARCHAR(16) NOT NULL,
  year_month CHAR(4) NOT NULL,
  last_seq INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, prefix, year_month)
);

CREATE TABLE IF NOT EXISTS public.vouchers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE RESTRICT,
  voucher_no VARCHAR(40) NOT NULL,
  voucher_type VARCHAR(16) NOT NULL CHECK (
    voucher_type IN ('PT', 'PC', 'BC', 'BN', 'UNC', 'PNK', 'PXK', 'NVK', 'PKT', 'KKQ', 'BBDCCN', 'QDDG', 'M16')
  ),
  voucher_date DATE NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED', 'REVERSED')),
  description TEXT NOT NULL,
  partner_id UUID REFERENCES public.partners(id) ON DELETE RESTRICT,
  total_amount NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  adjusted_voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  requires_tax_amendment BOOLEAN NOT NULL DEFAULT FALSE,
  khbs_status VARCHAR(24),
  is_internal_transfer BOOLEAN NOT NULL DEFAULT FALSE,
  is_auto BOOLEAN NOT NULL DEFAULT FALSE,
  source_module VARCHAR(60),
  source_ref_id TEXT,
  attachment_paths TEXT[] NOT NULL DEFAULT '{}',
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  posted_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  UNIQUE (company_id, voucher_no)
);

CREATE TABLE IF NOT EXISTS public.voucher_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE RESTRICT,
  voucher_id UUID NOT NULL REFERENCES public.vouchers(id) ON DELETE CASCADE,
  line_no INT NOT NULL DEFAULT 1,
  description TEXT,
  debit_account VARCHAR(30) NOT NULL,
  credit_account VARCHAR(30) NOT NULL,
  debit_amount NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (debit_amount >= 0),
  credit_amount NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
  partner_id UUID REFERENCES public.partners(id) ON DELETE RESTRICT,
  fuel_category_id UUID REFERENCES public.fuel_categories(id) ON DELETE RESTRICT,
  quantity NUMERIC(18,3),
  unit_price NUMERIC(18,2),
  is_tax_valid BOOLEAN NOT NULL DEFAULT TRUE,
  tax_non_deductible_b4 BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  CHECK (debit_account <> credit_account)
);

-- =============================================================================
-- 5. VAN HANH TRAM (SHIFT M16), VAY (341), DE NGHI CHI & KHOA SO
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.shift_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE RESTRICT,
  shift_code VARCHAR(40) NOT NULL,
  shift_date DATE NOT NULL,
  shift_type VARCHAR(24) NOT NULL DEFAULT 'CA_NGAY',
  seller_name TEXT NOT NULL,
  nozzle_readings JSONB NOT NULL DEFAULT '[]'::JSONB,
  lube_sales JSONB NOT NULL DEFAULT '[]'::JSONB,
  egas_revenue NUMERIC(18,2) NOT NULL DEFAULT 0,
  cash_collected NUMERIC(18,2) NOT NULL DEFAULT 0,
  qr_collected NUMERIC(18,2) NOT NULL DEFAULT 0,
  pos_collected NUMERIC(18,2) NOT NULL DEFAULT 0,
  credit_sales_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  bank_deposited NUMERIC(18,2) NOT NULL DEFAULT 0,
  bank_deposit_status VARCHAR(24),
  voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  attachment_paths TEXT[] NOT NULL DEFAULT '{}',
  status VARCHAR(20) NOT NULL DEFAULT 'CONFIRMED' CHECK (status IN ('DRAFT', 'CONFIRMED', 'LOCKED')),
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  UNIQUE (company_id, station_id, shift_code)
);

CREATE TABLE IF NOT EXISTS public.bank_loans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
  bank_name TEXT NOT NULL,
  sub_account VARCHAR(30) NOT NULL DEFAULT '3411',
  contract_no VARCHAR(60) NOT NULL,
  credit_limit_total NUMERIC(18,2) NOT NULL DEFAULT 0,
  principal_amount NUMERIC(18,2) NOT NULL CHECK (principal_amount >= 0),
  interest_rate_yearly NUMERIC(6,3) NOT NULL CHECK (interest_rate_yearly >= 0),
  disbursement_date DATE NOT NULL,
  due_date DATE NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SETTLED', 'OVERDUE')),
  collateral_note TEXT,
  purpose_note TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  UNIQUE (company_id, contract_no)
);

CREATE TABLE IF NOT EXISTS public.approval_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE RESTRICT,
  request_code VARCHAR(40) NOT NULL,
  request_type VARCHAR(24) NOT NULL CHECK (request_type IN ('EXPENSE', 'ADVANCE', 'SUPPLIER_PAY', 'PAYROLL')),
  title TEXT NOT NULL,
  beneficiary_info TEXT,
  partner_id UUID REFERENCES public.partners(id) ON DELETE RESTRICT,
  amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CHECKED', 'APPROVED', 'REJECTED', 'PAID')),
  is_tax_valid BOOLEAN NOT NULL DEFAULT TRUE,
  disbursed_voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  disbursed_voucher_no VARCHAR(40),
  attachment_paths TEXT[] NOT NULL DEFAULT '{}',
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

CREATE TABLE IF NOT EXISTS public.period_locks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
  lock_date DATE NOT NULL,
  period_month VARCHAR(7) NOT NULL,
  locked_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  note TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE
);

-- Bang tong hop so du theo ky (truy van BCTC nhanh voi hang chuc nghin chung tu)
CREATE TABLE IF NOT EXISTS public.account_period_balances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  station_id UUID REFERENCES public.stations(id) ON DELETE CASCADE,
  period_month VARCHAR(7) NOT NULL,
  account_code VARCHAR(30) NOT NULL,
  parent_standard_code VARCHAR(20) NOT NULL,
  opening_debit NUMERIC(18,2) NOT NULL DEFAULT 0,
  opening_credit NUMERIC(18,2) NOT NULL DEFAULT 0,
  period_debit NUMERIC(18,2) NOT NULL DEFAULT 0,
  period_credit NUMERIC(18,2) NOT NULL DEFAULT 0,
  closing_debit NUMERIC(18,2) NOT NULL DEFAULT 0,
  closing_credit NUMERIC(18,2) NOT NULL DEFAULT 0,
  last_rebuilt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_acc_period_bal_key
  ON public.account_period_balances (
    company_id,
    COALESCE(station_id, '00000000-0000-0000-0000-000000000000'::UUID),
    period_month,
    account_code
  );

-- =============================================================================
-- 6. TACH RIENG PII NHAN SU (BASIC VS SENSITIVE)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.employees_basic (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
  employee_code VARCHAR(32) NOT NULL,
  full_name TEXT NOT NULL,
  job_title TEXT,
  department TEXT,
  role_code VARCHAR(24) NOT NULL DEFAULT 'SALES',
  work_email TEXT,
  work_phone VARCHAR(30),
  is_payroll BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  UNIQUE (company_id, employee_code)
);

CREATE TABLE IF NOT EXISTS public.employees_sensitive (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
  employee_id UUID NOT NULL UNIQUE REFERENCES public.employees_basic(id) ON DELETE CASCADE,
  cccd_no VARCHAR(20),
  cccd_issued_date DATE,
  cccd_issued_place TEXT,
  personal_tax_code VARCHAR(20),
  bank_name TEXT,
  bank_account_no VARCHAR(40),
  base_salary NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (base_salary >= 0),
  allowance_total NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (allowance_total >= 0),
  bhxh_no VARCHAR(30),
  dependents_count INT NOT NULL DEFAULT 0 CHECK (dependents_count >= 0),
  personal_phone VARCHAR(30),
  home_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE
);

-- =============================================================================
-- 7. CHI MUC TRONG YEU (REPORTING, RLS, FOREIGN KEY PERFORMANCE)
-- =============================================================================
CREATE INDEX IF NOT EXISTS idx_vouchers_company_date ON public.vouchers (company_id, voucher_date DESC);
CREATE INDEX IF NOT EXISTS idx_vouchers_station_date ON public.vouchers (station_id, voucher_date DESC);
CREATE INDEX IF NOT EXISTS idx_vouchers_partner ON public.vouchers (partner_id) WHERE partner_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_vouchers_adjusted ON public.vouchers (adjusted_voucher_id) WHERE adjusted_voucher_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_voucher_lines_voucher ON public.voucher_lines (voucher_id);
CREATE INDEX IF NOT EXISTS idx_voucher_lines_debit_acc ON public.voucher_lines (company_id, debit_account);
CREATE INDEX IF NOT EXISTS idx_voucher_lines_credit_acc ON public.voucher_lines (company_id, credit_account);
CREATE INDEX IF NOT EXISTS idx_voucher_lines_partner ON public.voucher_lines (partner_id) WHERE partner_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_voucher_lines_station ON public.voucher_lines (station_id) WHERE station_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shift_logs_company_date ON public.shift_logs (company_id, shift_date DESC);
CREATE INDEX IF NOT EXISTS idx_shift_logs_station_date ON public.shift_logs (station_id, shift_date DESC);
CREATE INDEX IF NOT EXISTS idx_approval_req_company_status ON public.approval_requests (company_id, status);
CREATE INDEX IF NOT EXISTS idx_period_locks_company_date ON public.period_locks (company_id, lock_date DESC) WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_acc_period_bal_lookup ON public.account_period_balances (company_id, period_month, parent_standard_code);
CREATE INDEX IF NOT EXISTS idx_user_profiles_company_role ON public.user_profiles (company_id, role);
CREATE INDEX IF NOT EXISTS idx_employees_basic_company_station ON public.employees_basic (company_id, station_id);

-- Trigger tu dong cap nhat updated_at cho cac bang danh muc/nghiep vu co the update
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'companies', 'stations', 'user_profiles', 'chart_of_accounts', 'partners',
    'fuel_categories', 'tanks', 'tank_calibration_charts', 'vouchers', 'voucher_lines',
    'shift_logs', 'bank_loans', 'approval_requests', 'period_locks',
    'account_period_balances', 'employees_basic', 'employees_sensitive'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I;', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_column();',
      t, t
    );
  END LOOP;
END $$;
