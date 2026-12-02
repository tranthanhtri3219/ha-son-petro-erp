-- =============================================================================
-- MIGRATION 010: KHO HDDT GDT, HACH TOAN 1-CHAM MISA, SO CAI TT99, CONG NO B2B,
--                TSCD/CCDC, THUYET MINH B09 & QUYET TOAN BCC BAC LIT (DOT 3B)
-- ERP Xang Dau Ha Son Petro (Chuan TT99/2025/TT-BTC + ND123/TT78 + Multi-Company)
--
-- Pham vi:
--   1. Tao bang kho HDDT public.gdt_invoices (du 6 trang thai tthai TCT, nhom 1-5, chong Base64)
--   2. Mo rong 8 bang hien huu: purchase_invoices, sales_invoices, vouchers, voucher_lines,
--      journal_entries, voucher_vault, b2b_customers, bank_loans
--   3. Tao moi 6 bang 3NF: daily_reconciliations, credit_transactions, fixed_assets,
--      prepaid_tools, b09_notes, bcc_settlements
--   4. 9 cum RPC nguyen tu (SECURITY DEFINER, SET search_path = public, auth, extensions, pg_temp):
--      - post_voucher_rpc (bo sung attachment_paths, vat_group, is_cit_deductible, mien partner 131-POS)
--      - reverse_voucher_rpc (giu chu ky 6 tham so + tu dong go lien ket gdt/PI/SI/BCC/Dot 3A)
--      - lock_accounting_period_rpc (dong bo period_locks + system_configs, chan ACCOUNTANT mo nguoc)
--      - upsert_gdt_invoices_batch_rpc (chong trung + bat tct_alert_flag khi TCT huy/thay the HD da hach toan)
--      - post_purchase_from_gdt_rpc (chan CANCELLED/REPLACED, Nhom 2 & 5 cam No 1331, gop BVMT -> 1561, nhap bon)
--      - post_sales_from_gdt_rpc (HDB + tuy chon PXK gia von + credit_transactions)
--      - match_retail_gdt_invoices_to_m16_rpc & unmatch_retail_gdt_invoices_from_m16_rpc (khong trung doanh thu/kho)
--      - post_operational_doc_to_ledger_rpc (noi voucher_id 5 chung tu Dot 3A, chong ghi trung)
--      - create_and_post_bcc_settlement_rpc (gom lit theo purpose_type + fuel_category_id, PROGRESSIVE/FLAT_SLAB)
--      - get_trial_balance_and_tax_summary_rpc (CDPS + 01/GTGT loai Nhom 5, dau ra chong dem kep + B4 TNDN)
--   5. RLS ENABLE + FORCE, REVOKE anon & hard DELETE, Realtime 7 bang
-- =============================================================================

-- =============================================================================
-- 1. TAO BANG KHO HOA DON DIEN TU CHUAN ND123/TT78: public.gdt_invoices
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.gdt_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NULL,
  direction VARCHAR(16) NOT NULL CHECK (direction IN ('INBOUND', 'OUTBOUND')),
  source_type VARCHAR(24) NOT NULL DEFAULT 'GDT_SYNC'
    CHECK (source_type IN ('GDT_SYNC', 'XML_UPLOAD', 'MANUAL')),
  is_pos_sco BOOLEAN NOT NULL DEFAULT FALSE,
  seller_tax_code VARCHAR(24) NOT NULL,
  seller_name TEXT NOT NULL DEFAULT '',
  buyer_tax_code VARCHAR(24),
  buyer_name TEXT,
  invoice_form VARCHAR(16),
  invoice_series VARCHAR(24) NOT NULL,
  invoice_no VARCHAR(40) NOT NULL,
  invoice_date DATE NOT NULL,
  lookup_code VARCHAR(100),
  -- Day du 6 trang thai tthai TCT (1..6):
  -- 1=ORIGINAL, 2=REPLACEMENT (hop le), 3=ADJUSTMENT (hop le),
  -- 4=REPLACED (bi thay the - chan), 5=ADJUSTED (bi dieu chinh), 6=CANCELLED (da huy - chan)
  tct_status VARCHAR(24) NOT NULL DEFAULT 'ORIGINAL'
    CHECK (tct_status IN ('ORIGINAL', 'REPLACEMENT', 'ADJUSTMENT', 'REPLACED', 'ADJUSTED', 'CANCELLED')),
  tct_status_raw VARCHAR(16),
  tct_alert_flag BOOLEAN NOT NULL DEFAULT FALSE,
  total_before_tax NUMERIC(18,2) NOT NULL DEFAULT 0,
  env_tax_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  total_tax NUMERIC(18,2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  vat_group SMALLINT NOT NULL DEFAULT 1 CHECK (vat_group IN (1, 2, 3, 4, 5)),
  is_cit_deductible BOOLEAN NOT NULL DEFAULT TRUE,
  tax_exclusion_reason TEXT,
  items JSONB NOT NULL DEFAULT '[]'::JSONB,
  xml_storage_path TEXT CHECK (public.is_safe_storage_path(xml_storage_path)),
  pdf_storage_path TEXT CHECK (public.is_safe_storage_path(pdf_storage_path)),
  accounting_status VARCHAR(24) NOT NULL DEFAULT 'UNPOSTED'
    CHECK (accounting_status IN ('UNPOSTED', 'POSTED', 'MATCHED_M16', 'IGNORED')),
  linked_voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  linked_purchase_invoice_id UUID REFERENCES public.purchase_invoices(id) ON DELETE RESTRICT,
  linked_sales_invoice_id UUID REFERENCES public.sales_invoices(id) ON DELETE RESTRICT,
  linked_shift_log_id UUID REFERENCES public.shift_logs(id) ON DELETE RESTRICT,
  matched_reconciliation_id UUID NULL,
  raw_payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_gdt_invoices_natural_key
    UNIQUE (company_id, direction, seller_tax_code, invoice_series, invoice_no),
  CONSTRAINT fk_gdt_invoices_company_station
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_gdt_invoices_comp_dir_date
  ON public.gdt_invoices (company_id, direction, invoice_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_gdt_invoices_comp_acct_status
  ON public.gdt_invoices (company_id, direction, accounting_status);

CREATE INDEX IF NOT EXISTS idx_gdt_invoices_comp_alert
  ON public.gdt_invoices (company_id, tct_alert_flag)
  WHERE tct_alert_flag = TRUE;

CREATE INDEX IF NOT EXISTS idx_gdt_invoices_linked_voucher
  ON public.gdt_invoices (linked_voucher_id)
  WHERE linked_voucher_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_gdt_invoices_matched_recon
  ON public.gdt_invoices (matched_reconciliation_id)
  WHERE matched_reconciliation_id IS NOT NULL;

-- =============================================================================
-- 2. MO RONG 8 BANG HIEN HUU (IDEMPOTENT + DONG BO CHECK CONSTRAINTS)
-- =============================================================================

-- 2.1 public.purchase_invoices
ALTER TABLE public.purchase_invoices
  ADD COLUMN IF NOT EXISTS gdt_invoice_id UUID REFERENCES public.gdt_invoices(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS invoice_form VARCHAR(16),
  ADD COLUMN IF NOT EXISTS seller_tax_code VARCHAR(24),
  ADD COLUMN IF NOT EXISTS seller_name TEXT,
  ADD COLUMN IF NOT EXISTS subtotal_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS vat_group SMALLINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS is_cit_deductible BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS tax_exclusion_reason TEXT,
  ADD COLUMN IF NOT EXISTS posting_mode VARCHAR(24),
  ADD COLUMN IF NOT EXISTS items JSONB NOT NULL DEFAULT '[]'::JSONB,
  ADD COLUMN IF NOT EXISTS ledger_posted_at TIMESTAMPTZ;

DO $$
DECLARE
  v_con RECORD;
BEGIN
  FOR v_con IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.purchase_invoices'::regclass
       AND contype = 'c'
       AND conname <> 'chk_purchase_invoices_status'
       AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.purchase_invoices DROP CONSTRAINT IF EXISTS %I;', v_con.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.purchase_invoices'::regclass
       AND conname = 'chk_purchase_invoices_status'
  ) THEN
    ALTER TABLE public.purchase_invoices
      ADD CONSTRAINT chk_purchase_invoices_status
      CHECK (status IN ('DRAFT', 'POSTED', 'PAID', 'REVERSED', 'VOIDED'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.purchase_invoices'::regclass
       AND conname = 'chk_purchase_invoices_vat_group'
  ) THEN
    ALTER TABLE public.purchase_invoices
      ADD CONSTRAINT chk_purchase_invoices_vat_group
      CHECK (vat_group IN (1, 2, 3, 4, 5));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.purchase_invoices'::regclass
       AND conname = 'chk_purchase_invoices_posting_mode'
  ) THEN
    ALTER TABLE public.purchase_invoices
      ADD CONSTRAINT chk_purchase_invoices_posting_mode
      CHECK (posting_mode IS NULL OR posting_mode IN ('INVENTORY_STOCK', 'SERVICE_EXPENSE', 'ASSET_OR_TOOL'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.purchase_invoices'::regclass
       AND conname = 'chk_purchase_invoices_safe_attachment'
  ) THEN
    ALTER TABLE public.purchase_invoices
      ADD CONSTRAINT chk_purchase_invoices_safe_attachment
      CHECK (public.is_safe_storage_path(attachment_path));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_purchase_invoices_comp_date
  ON public.purchase_invoices (company_id, invoice_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_purchase_invoices_gdt
  ON public.purchase_invoices (gdt_invoice_id)
  WHERE gdt_invoice_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_purchase_invoices_voucher
  ON public.purchase_invoices (voucher_id)
  WHERE voucher_id IS NOT NULL;

-- 2.2 public.sales_invoices
ALTER TABLE public.sales_invoices
  ADD COLUMN IF NOT EXISTS gdt_invoice_id UUID REFERENCES public.gdt_invoices(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS invoice_form VARCHAR(16),
  ADD COLUMN IF NOT EXISTS buyer_tax_code VARCHAR(24),
  ADD COLUMN IF NOT EXISTS buyer_name TEXT,
  ADD COLUMN IF NOT EXISTS subtotal_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS env_tax_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS vat_group SMALLINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS is_cit_deductible BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS tax_exclusion_reason TEXT,
  ADD COLUMN IF NOT EXISTS is_retail_m16_matched BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS shift_log_id UUID REFERENCES public.shift_logs(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS reconciliation_id UUID NULL,
  ADD COLUMN IF NOT EXISTS cogs_voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS items JSONB NOT NULL DEFAULT '[]'::JSONB,
  ADD COLUMN IF NOT EXISTS ledger_posted_at TIMESTAMPTZ;

DO $$
DECLARE
  v_con RECORD;
BEGIN
  FOR v_con IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.sales_invoices'::regclass
       AND contype = 'c'
       AND conname <> 'chk_sales_invoices_status'
       AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.sales_invoices DROP CONSTRAINT IF EXISTS %I;', v_con.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.sales_invoices'::regclass
       AND conname = 'chk_sales_invoices_status'
  ) THEN
    ALTER TABLE public.sales_invoices
      ADD CONSTRAINT chk_sales_invoices_status
      CHECK (status IN ('DRAFT', 'ISSUED', 'POSTED', 'PAID', 'REVERSED', 'VOIDED'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.sales_invoices'::regclass
       AND conname = 'chk_sales_invoices_vat_group'
  ) THEN
    ALTER TABLE public.sales_invoices
      ADD CONSTRAINT chk_sales_invoices_vat_group
      CHECK (vat_group IN (1, 2, 3, 4, 5));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sales_invoices_comp_date
  ON public.sales_invoices (company_id, invoice_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sales_invoices_gdt
  ON public.sales_invoices (gdt_invoice_id)
  WHERE gdt_invoice_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sales_invoices_voucher
  ON public.sales_invoices (voucher_id)
  WHERE voucher_id IS NOT NULL;

-- 2.3 public.vouchers: mo rong voucher_type + khoa attachment_paths chong Base64/blob
DO $$
DECLARE
  v_con RECORD;
BEGIN
  FOR v_con IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.vouchers'::regclass
       AND contype = 'c'
       AND conname <> 'chk_vouchers_voucher_type'
       AND pg_get_constraintdef(oid) ILIKE '%voucher_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.vouchers DROP CONSTRAINT IF EXISTS %I;', v_con.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.vouchers'::regclass
       AND conname = 'chk_vouchers_voucher_type'
  ) THEN
    ALTER TABLE public.vouchers
      ADD CONSTRAINT chk_vouchers_voucher_type
      CHECK (
        voucher_type IN (
          'PT', 'PC', 'BC', 'BN', 'UNC', 'PNK', 'PXK', 'NVK', 'PKT',
          'KKQ', 'BBDCCN', 'QDDG', 'M16', 'HDM', 'HDB', 'BCC', 'KHC'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.vouchers'::regclass
       AND conname = 'chk_vouchers_safe_attachment_paths'
  ) THEN
    ALTER TABLE public.vouchers
      ADD CONSTRAINT chk_vouchers_safe_attachment_paths
      CHECK (public.is_safe_storage_paths(attachment_paths));
  END IF;
END $$;

-- 2.4 public.voucher_lines & public.journal_entries
ALTER TABLE public.voucher_lines
  ADD COLUMN IF NOT EXISTS vat_group SMALLINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS is_cit_deductible BOOLEAN NOT NULL DEFAULT TRUE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.voucher_lines'::regclass
       AND conname = 'chk_voucher_lines_vat_group'
  ) THEN
    ALTER TABLE public.voucher_lines
      ADD CONSTRAINT chk_voucher_lines_vat_group
      CHECK (vat_group IN (1, 2, 3, 4, 5));
  END IF;
END $$;

ALTER TABLE public.journal_entries
  ADD COLUMN IF NOT EXISTS source_module VARCHAR(60),
  ADD COLUMN IF NOT EXISTS vat_group SMALLINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS is_cit_deductible BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS tax_non_deductible_b4 BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.journal_entries'::regclass
       AND conname = 'chk_journal_entries_vat_group'
  ) THEN
    ALTER TABLE public.journal_entries
      ADD CONSTRAINT chk_journal_entries_vat_group
      CHECK (vat_group IN (1, 2, 3, 4, 5));
  END IF;
END $$;

-- 2.5 public.voucher_vault
ALTER TABLE public.voucher_vault
  ADD COLUMN IF NOT EXISTS voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS attachment_paths TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS is_printed BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.voucher_vault'::regclass
       AND conname = 'chk_voucher_vault_safe_paths'
  ) THEN
    ALTER TABLE public.voucher_vault
      ADD CONSTRAINT chk_voucher_vault_safe_paths
      CHECK (public.is_safe_storage_paths(attachment_paths));
  END IF;
END $$;

-- 2.6 public.b2b_customers
ALTER TABLE public.b2b_customers
  ADD COLUMN IF NOT EXISTS partner_id UUID REFERENCES public.partners(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS is_locked BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS manual_unlock BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS opening_balance NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS vehicle_plates JSONB NOT NULL DEFAULT '[]'::JSONB,
  ADD COLUMN IF NOT EXISTS contact_phone VARCHAR(30),
  ADD COLUMN IF NOT EXISTS contract_no VARCHAR(60);

-- 2.7 public.bank_loans
ALTER TABLE public.bank_loans
  ADD COLUMN IF NOT EXISTS settled_date DATE,
  ADD COLUMN IF NOT EXISTS settled_amount NUMERIC(18,2),
  ADD COLUMN IF NOT EXISTS disbursement_voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS settlement_voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS accrued_interest_total NUMERIC(18,2) NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.bank_loans'::regclass
       AND conname = 'chk_bank_loans_settled_non_neg'
  ) THEN
    ALTER TABLE public.bank_loans
      ADD CONSTRAINT chk_bank_loans_settled_non_neg
      CHECK (settled_amount IS NULL OR settled_amount >= 0);
  END IF;
END $$;

-- =============================================================================
-- 3. TAO MOI 6 BANG 3NF: daily_reconciliations, credit_transactions,
--    fixed_assets, prepaid_tools, b09_notes, bcc_settlements
-- =============================================================================

-- 3.1 public.daily_reconciliations (Doi chieu 3 chieu EGAS - M16 - HDDT ban le)
CREATE TABLE IF NOT EXISTS public.daily_reconciliations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NOT NULL,
  recon_date DATE NOT NULL,
  egas_revenue NUMERIC(18,2) NOT NULL DEFAULT 0,
  m16_revenue NUMERIC(18,2) NOT NULL DEFAULT 0,
  einvoice_revenue NUMERIC(18,2) NOT NULL DEFAULT 0,
  matched_gdt_count INT NOT NULL DEFAULT 0 CHECK (matched_gdt_count >= 0),
  variance_egas_m16 NUMERIC(18,2) NOT NULL DEFAULT 0,
  variance_m16_einvoice NUMERIC(18,2) NOT NULL DEFAULT 0,
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'MATCHED', 'VARIANCE', 'CLOSED')),
  note TEXT,
  reconciled_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  reconciled_at TIMESTAMPTZ,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, station_id, recon_date),
  CONSTRAINT fk_daily_reconciliations_station
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_daily_reconciliations_comp_date
  ON public.daily_reconciliations (company_id, recon_date DESC, station_id);

-- Noi FK matched_reconciliation_id tren gdt_invoices va reconciliation_id tren sales_invoices
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.gdt_invoices'::regclass
       AND conname = 'fk_gdt_invoices_reconciliation'
  ) THEN
    ALTER TABLE public.gdt_invoices
      ADD CONSTRAINT fk_gdt_invoices_reconciliation
      FOREIGN KEY (matched_reconciliation_id)
      REFERENCES public.daily_reconciliations(id)
      ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.sales_invoices'::regclass
       AND conname = 'fk_sales_invoices_reconciliation'
  ) THEN
    ALTER TABLE public.sales_invoices
      ADD CONSTRAINT fk_sales_invoices_reconciliation
      FOREIGN KEY (reconciliation_id)
      REFERENCES public.daily_reconciliations(id)
      ON DELETE SET NULL;
  END IF;
END $$;

-- 3.2 public.credit_transactions (Nhat ky phat sinh cong no B2B & thu no 131)
CREATE TABLE IF NOT EXISTS public.credit_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NULL,
  b2b_customer_id UUID REFERENCES public.b2b_customers(id) ON DELETE RESTRICT,
  partner_id UUID REFERENCES public.partners(id) ON DELETE RESTRICT,
  tx_type VARCHAR(24) NOT NULL
    CHECK (tx_type IN ('CREDIT_SALE', 'PAYMENT', 'ADJUSTMENT', 'OPENING')),
  tx_date DATE NOT NULL,
  amount NUMERIC(18,2) NOT NULL CHECK (amount <> 0),
  liters NUMERIC(18,3) NOT NULL DEFAULT 0,
  fuel_category_id UUID REFERENCES public.fuel_categories(id) ON DELETE RESTRICT,
  vehicle_plate VARCHAR(32),
  driver_name TEXT,
  shift_log_id UUID REFERENCES public.shift_logs(id) ON DELETE RESTRICT,
  sales_invoice_id UUID REFERENCES public.sales_invoices(id) ON DELETE RESTRICT,
  voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  note TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_credit_transactions_station
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_credit_transactions_comp_cust_date
  ON public.credit_transactions (company_id, b2b_customer_id, tx_date DESC);

CREATE INDEX IF NOT EXISTS idx_credit_transactions_comp_station_date
  ON public.credit_transactions (company_id, station_id, tx_date DESC);

-- 3.3 public.fixed_assets (Tai san co dinh 211 / Khau hao 214)
CREATE TABLE IF NOT EXISTS public.fixed_assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NULL,
  asset_code VARCHAR(40) NOT NULL,
  asset_name TEXT NOT NULL,
  asset_group VARCHAR(40) NOT NULL DEFAULT 'MACHINERY',
  account_code VARCHAR(30) NOT NULL DEFAULT '211',
  accum_depr_account VARCHAR(30) NOT NULL DEFAULT '2141',
  expense_account VARCHAR(30) NOT NULL DEFAULT '6414',
  original_cost NUMERIC(18,2) NOT NULL CHECK (original_cost >= 0),
  accumulated_depreciation NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (accumulated_depreciation >= 0),
  residual_value NUMERIC(18,2) NOT NULL DEFAULT 0,
  useful_life_months INT NOT NULL DEFAULT 60 CHECK (useful_life_months > 0),
  start_date DATE NOT NULL,
  purchase_invoice_id UUID REFERENCES public.purchase_invoices(id) ON DELETE RESTRICT,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'FULLY_DEPRECIATED', 'DISPOSED')),
  note TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, asset_code),
  CONSTRAINT fk_fixed_assets_station
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_fixed_assets_comp_status
  ON public.fixed_assets (company_id, status, start_date DESC);

-- 3.4 public.prepaid_tools (Cong cu dung cu / Chi phi tra truoc 242)
CREATE TABLE IF NOT EXISTS public.prepaid_tools (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NULL,
  tool_code VARCHAR(40) NOT NULL,
  tool_name TEXT NOT NULL,
  account_code VARCHAR(30) NOT NULL DEFAULT '242',
  expense_account VARCHAR(30) NOT NULL DEFAULT '6413',
  original_cost NUMERIC(18,2) NOT NULL CHECK (original_cost >= 0),
  allocated_amount NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (allocated_amount >= 0),
  remaining_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  allocation_months INT NOT NULL DEFAULT 12 CHECK (allocation_months > 0),
  start_date DATE NOT NULL,
  purchase_invoice_id UUID REFERENCES public.purchase_invoices(id) ON DELETE RESTRICT,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'FULLY_ALLOCATED', 'DISPOSED')),
  note TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, tool_code),
  CONSTRAINT fk_prepaid_tools_station
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_prepaid_tools_comp_status
  ON public.prepaid_tools (company_id, status, start_date DESC);

-- 3.5 public.b09_notes (Thuyet minh BCTC B09-DN theo ky ke toan)
CREATE TABLE IF NOT EXISTS public.b09_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  fiscal_period VARCHAR(16) NOT NULL,
  notes_payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, fiscal_period)
);

-- 3.6 public.bcc_settlements (Quyet toan BCC bac san luong lit & hach toan 4 tieu khoan TT99)
CREATE TABLE IF NOT EXISTS public.bcc_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  contract_id UUID NOT NULL,
  station_id UUID NOT NULL,
  partner_id UUID NOT NULL REFERENCES public.partners(id) ON DELETE RESTRICT,
  settlement_code VARCHAR(48) NOT NULL,
  period_from DATE NOT NULL,
  period_to DATE NOT NULL CHECK (period_to >= period_from),
  tier_calc_mode VARCHAR(20) NOT NULL CHECK (tier_calc_mode IN ('PROGRESSIVE', 'FLAT_SLAB')),
  expense_allocation_mode VARCHAR(32) NOT NULL
    CHECK (expense_allocation_mode IN ('ACTUAL_REIMBURSEMENT', 'DEDUCT_IN_RECONCILIATION', 'FIXED_MONTHLY', 'SHARED_RATIO')),
  total_liters NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (total_liters >= 0),
  tier_breakdown JSONB NOT NULL DEFAULT '[]'::JSONB,
  shared_revenue_amount NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (shared_revenue_amount >= 0),
  received_expense_items JSONB NOT NULL DEFAULT '[]'::JSONB,
  received_expense_total NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (received_expense_total >= 0),
  vat_rate NUMERIC(6,2) NOT NULL DEFAULT 10 CHECK (vat_rate >= 0 AND vat_rate <= 100),
  vat_amount NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  net_settlement_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  minutes_photo_path TEXT CHECK (public.is_safe_storage_path(minutes_photo_path)),
  status VARCHAR(20) NOT NULL DEFAULT 'POSTED'
    CHECK (status IN ('DRAFT', 'CONFIRMED', 'POSTED', 'VOIDED')),
  voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  payout_voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  note TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, settlement_code),
  CONSTRAINT fk_bcc_settlements_contract
    FOREIGN KEY (company_id, contract_id)
    REFERENCES public.bcc_contracts (company_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_bcc_settlements_station
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_bcc_settlements_active_period
  ON public.bcc_settlements (company_id, contract_id, period_from, period_to)
  WHERE status <> 'VOIDED';

CREATE INDEX IF NOT EXISTS idx_bcc_settlements_comp_station_period
  ON public.bcc_settlements (company_id, station_id, period_to DESC);

-- Triggers updated_at cho toan bo bang moi Dot 3B
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'gdt_invoices', 'daily_reconciliations', 'credit_transactions',
    'fixed_assets', 'prepaid_tools', 'b09_notes', 'bcc_settlements'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I;', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_column();',
      t, t
    );
  END LOOP;
END $$;

-- =============================================================================
-- 4. 9 CUM RPC NGUYEN TU (SECURITY DEFINER, SET search_path = public, auth, extensions, pg_temp)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 4.1 Nang cap post_voucher_rpc: attachment_paths, vat_group, is_cit_deductible,
--     source_module tren journal_entries, mien partner_id cho 131-POS
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.post_voucher_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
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
  v_attach_paths TEXT[];
  v_source_module TEXT;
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
  v_vat_group SMALLINT;
  v_is_cit_deduct BOOLEAN;
  v_non_deduct_b4 BOOLEAN;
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
  v_vdate := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'voucher_date', '')), '')::DATE,
    (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE
  );
  v_station_id := NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID;
  v_source_module := NULLIF(TRIM(COALESCE(p_payload->>'source_module', '')), '');

  -- Chuan hoa & kiem tra an toan attachment_paths (cam data: / blob:)
  IF jsonb_typeof(p_payload->'attachment_paths') = 'array' THEN
    SELECT COALESCE(ARRAY_AGG(elem), '{}'::TEXT[])
      INTO v_attach_paths
      FROM jsonb_array_elements_text(p_payload->'attachment_paths') AS elem
     WHERE TRIM(COALESCE(elem, '')) <> '';
  ELSE
    v_attach_paths := '{}'::TEXT[];
  END IF;

  IF NOT public.is_safe_storage_paths(v_attach_paths) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: attachment_paths khong duoc chua data: hoac blob:!';
  END IF;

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
           attachment_paths = CASE WHEN CARDINALITY(v_attach_paths) > 0 THEN v_attach_paths ELSE attachment_paths END,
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
      source_module, source_ref_id, attachment_paths, created_by, idempotency_key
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
      v_source_module,
      NULLIF(TRIM(COALESCE(p_payload->>'source_ref_id', '')), ''),
      v_attach_paths,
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
    v_vat_group := COALESCE((v_line->>'vat_group')::SMALLINT, (p_payload->>'vat_group')::SMALLINT, 1);
    IF v_vat_group NOT IN (1, 2, 3, 4, 5) THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Dong % co nhom thue GTGT (%) khong hop le (chi nhan 1..5)!', v_line_idx, v_vat_group;
    END IF;

    v_non_deduct_b4 := COALESCE(
      (v_line->>'tax_non_deductible_b4')::BOOLEAN,
      CASE WHEN (v_line->>'is_cit_deductible') IS NOT NULL THEN NOT (v_line->>'is_cit_deductible')::BOOLEAN ELSE NULL END,
      v_dr_acc LIKE '811%'
    );
    v_is_cit_deduct := COALESCE(
      (v_line->>'is_cit_deductible')::BOOLEAN,
      NOT v_non_deduct_b4
    );

    IF v_dr_acc = '' OR v_cr_acc = '' OR v_dr_acc = v_cr_acc THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Dong % co TK No/Co rong hoac trung nhau!', v_line_idx;
    END IF;
    IF v_dr_amt <= 0 OR v_cr_amt <= 0 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Dong % co so tien <= 0!', v_line_idx;
    END IF;
    -- Mien bat buoc partner_id cho TK trung gian quet the 131-POS
    IF (
      (v_dr_acc ~ '^(131|331|141)' AND v_dr_acc <> '131-POS')
      OR (v_cr_acc ~ '^(131|331|141)' AND v_cr_acc <> '131-POS')
    ) AND v_partner_id IS NULL THEN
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
      is_tax_valid, tax_non_deductible_b4, vat_group, is_cit_deductible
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
      COALESCE((v_line->>'is_tax_valid')::BOOLEAN, v_is_cit_deduct),
      v_non_deduct_b4,
      v_vat_group,
      v_is_cit_deduct
    );

    IF v_dr_amt = v_cr_amt THEN
      INSERT INTO public.journal_entries (
        company_id, station_id, voucher_id, voucher_no, entry_date,
        debit_account, credit_account, amount, debit_amount, credit_amount,
        partner_id, description, doc_status, is_auto, source_module,
        vat_group, is_cit_deductible, tax_non_deductible_b4, created_by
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
        v_source_module,
        v_vat_group,
        v_is_cit_deduct,
        v_non_deduct_b4,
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

REVOKE ALL ON FUNCTION public.post_voucher_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_voucher_rpc(JSONB) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4.2 Nang cap reverse_voucher_rpc (giu nguyen chu ky 6 tham so tu 004):
--     chep day du thong tin thue/hang hoa & tu dong go lien ket nguon
-- -----------------------------------------------------------------------------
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
SET search_path = public, auth, extensions, pg_temp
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
  v_unlinked_gdt INT := 0;
  v_unlinked_pi INT := 0;
  v_unlinked_si INT := 0;
  v_voided_bcc INT := 0;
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
      'station_id', v_ln.station_id,
      'fuel_category_id', v_ln.fuel_category_id,
      'quantity', v_ln.quantity,
      'unit_price', v_ln.unit_price,
      'vat_group', v_ln.vat_group,
      'is_cit_deductible', v_ln.is_cit_deductible,
      'tax_non_deductible_b4', v_ln.tax_non_deductible_b4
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

  -- Tu dong go lien ket hoa don GDT / Mua / Ban / Quyet toan BCC / Chung tu van hanh Dot 3A
  UPDATE public.gdt_invoices
     SET accounting_status = 'UNPOSTED',
         linked_voucher_id = NULL,
         linked_purchase_invoice_id = NULL,
         linked_sales_invoice_id = NULL,
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND linked_voucher_id = v_orig.id;
  GET DIAGNOSTICS v_unlinked_gdt = ROW_COUNT;

  UPDATE public.purchase_invoices
     SET status = 'REVERSED',
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND voucher_id = v_orig.id
     AND status <> 'REVERSED';
  GET DIAGNOSTICS v_unlinked_pi = ROW_COUNT;

  UPDATE public.sales_invoices
     SET status = 'REVERSED',
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND (voucher_id = v_orig.id OR cogs_voucher_id = v_orig.id)
     AND status <> 'REVERSED';
  GET DIAGNOSTICS v_unlinked_si = ROW_COUNT;

  UPDATE public.bcc_settlements
     SET status = 'VOIDED',
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND voucher_id = v_orig.id
     AND status <> 'VOIDED';
  GET DIAGNOSTICS v_voided_bcc = ROW_COUNT;

  UPDATE public.bcc_settlements
     SET payout_voucher_id = NULL,
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND payout_voucher_id = v_orig.id;

  UPDATE public.shift_logs
     SET voucher_id = NULL,
         ledger_posted_at = NULL,
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND voucher_id = v_orig.id;

  UPDATE public.tank_deliveries
     SET voucher_id = NULL,
         ledger_posted_at = NULL,
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND voucher_id = v_orig.id;

  UPDATE public.tank_losses
     SET voucher_id = NULL,
         ledger_posted_at = NULL,
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND voucher_id = v_orig.id;

  UPDATE public.cash_deposits
     SET voucher_id = NULL,
         voucher_no = NULL,
         ledger_posted_at = NULL,
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND voucher_id = v_orig.id;

  UPDATE public.cash_count_logs
     SET voucher_id = NULL,
         voucher_no = NULL,
         ledger_posted_at = NULL,
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND voucher_id = v_orig.id;

  UPDATE public.requests
     SET disbursed_voucher_id = NULL,
         disbursed_voucher_no = NULL,
         ledger_posted_at = NULL,
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND disbursed_voucher_id = v_orig.id;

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
    jsonb_build_object(
      'reversed_by', v_rev_vno,
      'reverses_entry_id', v_orig.id,
      'reversal_voucher_id', v_rev_res->>'voucher_id',
      'unlinked_gdt_count', v_unlinked_gdt,
      'reversed_purchase_invoices', v_unlinked_pi,
      'reversed_sales_invoices', v_unlinked_si,
      'voided_bcc_settlements', v_voided_bcc
    ),
    'SUCCESS',
    p_reason
  );

  RETURN v_rev_res || jsonb_build_object(
    'original_voucher_id', v_orig.id,
    'reversed_by', v_rev_vno,
    'reverses_entry_id', v_orig.id,
    'unlinked_gdt_count', v_unlinked_gdt,
    'voided_bcc_settlements', v_voided_bcc
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reverse_voucher_rpc(UUID, DATE, TEXT, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reverse_voucher_rpc(UUID, DATE, TEXT, TEXT, BOOLEAN, TEXT) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4.3 lock_accounting_period_rpc: dong bo period_locks + system_configs
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lock_accounting_period_rpc(
  p_lock_date DATE,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_prev_period DATE;
  v_prev_cfg DATE;
  v_prev_effective DATE;
  v_lock_id UUID := NULL;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc khoa ky ke toan!';
  END IF;

  SELECT MAX(lock_date) INTO v_prev_period
    FROM public.period_locks
   WHERE company_id = v_profile.company_id
     AND is_active = TRUE;

  SELECT accounting_lock_date INTO v_prev_cfg
    FROM public.system_configs
   WHERE company_id = v_profile.company_id;

  v_prev_effective := GREATEST(v_prev_period, v_prev_cfg);

  -- Mo khoa nguoc ky (lui ngay khoa so hoac xoa ngay khoa so) chi danh rieng cho DIRECTOR
  IF v_prev_effective IS NOT NULL
     AND (p_lock_date IS NULL OR p_lock_date < v_prev_effective)
     AND v_role <> 'DIRECTOR' THEN
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR duoc mo khoa nguoc ky ke toan (hien tai: %)!', v_prev_effective;
  END IF;

  -- Vo hieu hoa cac ban ghi khoa so cu va cap nhat dong bo 2 bang
  UPDATE public.period_locks
     SET is_active = FALSE,
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND is_active = TRUE;

  IF p_lock_date IS NOT NULL THEN
    INSERT INTO public.period_locks (
      company_id, lock_date, period_month, locked_by, note, is_active
    )
    VALUES (
      v_profile.company_id,
      p_lock_date,
      TO_CHAR(p_lock_date, 'YYYY-MM'),
      v_uid,
      COALESCE(NULLIF(TRIM(COALESCE(p_note, '')), ''), 'Khoa so ky ke toan'),
      TRUE
    )
    RETURNING id INTO v_lock_id;
  END IF;

  INSERT INTO public.system_configs (company_id, accounting_lock_date, updated_by)
  VALUES (v_profile.company_id, p_lock_date, v_uid)
  ON CONFLICT (company_id) DO UPDATE
    SET accounting_lock_date = EXCLUDED.accounting_lock_date,
        updated_by = EXCLUDED.updated_by,
        version = public.system_configs.version + 1;

  INSERT INTO public.audit_logs (
    company_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, before_data, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_uid, v_role, v_profile.full_name,
    'LOCK_ACCOUNTING_PERIOD', 'period_locks', COALESCE(v_lock_id::TEXT, v_profile.company_id::TEXT),
    jsonb_build_object('previous_lock_date', v_prev_effective),
    jsonb_build_object('new_lock_date', p_lock_date, 'period_lock_id', v_lock_id),
    'SUCCESS',
    p_note
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'period_lock_id', v_lock_id,
    'previous_lock_date', v_prev_effective,
    'lock_date', p_lock_date
  );
END;
$$;

REVOKE ALL ON FUNCTION public.lock_accounting_period_rpc(DATE, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lock_accounting_period_rpc(DATE, TEXT) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4.4 upsert_gdt_invoices_batch_rpc: dong bo lo HDDT & canh bao TCT huy/thay the
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.upsert_gdt_invoices_batch_rpc(p_items JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_item JSONB;
  v_direction TEXT;
  v_source_type TEXT;
  v_seller_tax TEXT;
  v_series TEXT;
  v_inv_no TEXT;
  v_inv_date DATE;
  v_raw_tct TEXT;
  v_tct_status TEXT;
  v_vat_group SMALLINT;
  v_xml_path TEXT;
  v_pdf_path TEXT;
  v_station_id UUID;
  v_existing RECORD;
  v_new_id UUID;
  v_inserted INT := 0;
  v_updated INT := 0;
  v_alerts JSONB := '[]'::JSONB;
  v_ids JSONB := '[]'::JSONB;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc dong bo kho HDDT!';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: p_items phai la mang JSON hoa don!';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_direction := UPPER(TRIM(COALESCE(v_item->>'direction', 'INBOUND')));
    IF v_direction NOT IN ('INBOUND', 'OUTBOUND') THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: direction (%) khong hop le!', v_direction;
    END IF;

    v_source_type := UPPER(TRIM(COALESCE(NULLIF(v_item->>'source_type', ''), 'GDT_SYNC')));
    IF v_source_type NOT IN ('GDT_SYNC', 'XML_UPLOAD', 'MANUAL') THEN
      v_source_type := 'GDT_SYNC';
    END IF;

    v_seller_tax := TRIM(COALESCE(v_item->>'seller_tax_code', ''));
    v_series := UPPER(TRIM(COALESCE(v_item->>'invoice_series', '')));
    v_inv_no := TRIM(COALESCE(v_item->>'invoice_no', ''));
    IF v_seller_tax = '' OR v_series = '' OR v_inv_no = '' THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Thieu khoa hoa don (seller_tax_code, invoice_series, invoice_no)!';
    END IF;

    v_inv_date := COALESCE(
      NULLIF(TRIM(COALESCE(v_item->>'invoice_date', '')), '')::DATE,
      (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE
    );

    v_raw_tct := UPPER(TRIM(COALESCE(NULLIF(v_item->>'tct_status_raw', ''), NULLIF(v_item->>'tct_status', ''), '1')));
    v_tct_status := CASE v_raw_tct
      WHEN '1' THEN 'ORIGINAL'
      WHEN 'ORIGINAL' THEN 'ORIGINAL'
      WHEN '2' THEN 'REPLACEMENT'
      WHEN 'REPLACEMENT' THEN 'REPLACEMENT'
      WHEN '3' THEN 'ADJUSTMENT'
      WHEN 'ADJUSTMENT' THEN 'ADJUSTMENT'
      WHEN '4' THEN 'REPLACED'
      WHEN 'REPLACED' THEN 'REPLACED'
      WHEN '5' THEN 'ADJUSTED'
      WHEN 'ADJUSTED' THEN 'ADJUSTED'
      WHEN '6' THEN 'CANCELLED'
      WHEN 'CANCELLED' THEN 'CANCELLED'
      ELSE 'ORIGINAL'
    END;

    v_vat_group := COALESCE((v_item->>'vat_group')::SMALLINT, 1);
    IF v_vat_group NOT IN (1, 2, 3, 4, 5) THEN
      v_vat_group := 1;
    END IF;

    v_xml_path := NULLIF(TRIM(COALESCE(v_item->>'xml_storage_path', '')), '');
    v_pdf_path := NULLIF(TRIM(COALESCE(v_item->>'pdf_storage_path', '')), '');
    IF NOT public.is_safe_storage_path(v_xml_path) OR NOT public.is_safe_storage_path(v_pdf_path) THEN
      RAISE EXCEPTION 'INVALID_STORAGE_PATH: Khong chap nhan duong dan data: hoac blob: trong gdt_invoices!';
    END IF;

    v_station_id := NULLIF(TRIM(COALESCE(v_item->>'station_id', '')), '')::UUID;

    SELECT * INTO v_existing
      FROM public.gdt_invoices
     WHERE company_id = v_profile.company_id
       AND direction = v_direction
       AND seller_tax_code = v_seller_tax
       AND invoice_series = v_series
       AND invoice_no = v_inv_no
     FOR UPDATE;

    IF FOUND THEN
      IF v_existing.accounting_status IN ('POSTED', 'MATCHED_M16')
         AND v_tct_status IN ('CANCELLED', 'REPLACED', 'ADJUSTED') THEN
        UPDATE public.gdt_invoices
           SET tct_status = v_tct_status,
               tct_status_raw = v_raw_tct,
               tct_alert_flag = TRUE,
               xml_storage_path = COALESCE(v_xml_path, xml_storage_path),
               pdf_storage_path = COALESCE(v_pdf_path, pdf_storage_path),
               synced_at = NOW(),
               version = version + 1
         WHERE id = v_existing.id;

        v_alerts := v_alerts || jsonb_build_array(jsonb_build_object(
          'gdt_invoice_id', v_existing.id,
          'invoice_series', v_series,
          'invoice_no', v_inv_no,
          'seller_tax_code', v_seller_tax,
          'previous_tct_status', v_existing.tct_status,
          'new_tct_status', v_tct_status,
          'accounting_status', v_existing.accounting_status,
          'linked_voucher_id', v_existing.linked_voucher_id
        ));
      ELSE
        UPDATE public.gdt_invoices
           SET seller_name = COALESCE(NULLIF(TRIM(COALESCE(v_item->>'seller_name', '')), ''), seller_name),
               buyer_tax_code = COALESCE(NULLIF(TRIM(COALESCE(v_item->>'buyer_tax_code', '')), ''), buyer_tax_code),
               buyer_name = COALESCE(NULLIF(TRIM(COALESCE(v_item->>'buyer_name', '')), ''), buyer_name),
               invoice_form = COALESCE(NULLIF(TRIM(COALESCE(v_item->>'invoice_form', '')), ''), invoice_form),
               lookup_code = COALESCE(NULLIF(TRIM(COALESCE(v_item->>'lookup_code', '')), ''), lookup_code),
               is_pos_sco = COALESCE((v_item->>'is_pos_sco')::BOOLEAN, is_pos_sco),
               tct_status = v_tct_status,
               tct_status_raw = v_raw_tct,
               total_before_tax = CASE WHEN v_existing.accounting_status = 'UNPOSTED' THEN COALESCE((v_item->>'total_before_tax')::NUMERIC, total_before_tax) ELSE total_before_tax END,
               env_tax_amount = CASE WHEN v_existing.accounting_status = 'UNPOSTED' THEN COALESCE((v_item->>'env_tax_amount')::NUMERIC, env_tax_amount) ELSE env_tax_amount END,
               total_tax = CASE WHEN v_existing.accounting_status = 'UNPOSTED' THEN COALESCE((v_item->>'total_tax')::NUMERIC, total_tax) ELSE total_tax END,
               total_amount = CASE WHEN v_existing.accounting_status = 'UNPOSTED' THEN COALESCE((v_item->>'total_amount')::NUMERIC, total_amount) ELSE total_amount END,
               items = CASE WHEN v_existing.accounting_status = 'UNPOSTED' AND jsonb_typeof(v_item->'items') = 'array' THEN v_item->'items' ELSE items END,
               xml_storage_path = COALESCE(v_xml_path, xml_storage_path),
               pdf_storage_path = COALESCE(v_pdf_path, pdf_storage_path),
               synced_at = NOW(),
               version = version + 1
         WHERE id = v_existing.id;
      END IF;

      v_updated := v_updated + 1;
      v_ids := v_ids || to_jsonb(v_existing.id);
    ELSE
      INSERT INTO public.gdt_invoices (
        company_id, station_id, direction, source_type, is_pos_sco,
        seller_tax_code, seller_name, buyer_tax_code, buyer_name,
        invoice_form, invoice_series, invoice_no, invoice_date, lookup_code,
        tct_status, tct_status_raw, total_before_tax, env_tax_amount, total_tax, total_amount,
        vat_group, is_cit_deductible, tax_exclusion_reason, items,
        xml_storage_path, pdf_storage_path, raw_payload, created_by
      )
      VALUES (
        v_profile.company_id,
        v_station_id,
        v_direction,
        v_source_type,
        COALESCE((v_item->>'is_pos_sco')::BOOLEAN, FALSE),
        v_seller_tax,
        COALESCE(v_item->>'seller_name', ''),
        NULLIF(TRIM(COALESCE(v_item->>'buyer_tax_code', '')), ''),
        NULLIF(TRIM(COALESCE(v_item->>'buyer_name', '')), ''),
        NULLIF(TRIM(COALESCE(v_item->>'invoice_form', '')), ''),
        v_series,
        v_inv_no,
        v_inv_date,
        NULLIF(TRIM(COALESCE(v_item->>'lookup_code', '')), ''),
        v_tct_status,
        v_raw_tct,
        ROUND(COALESCE((v_item->>'total_before_tax')::NUMERIC, 0), 2),
        ROUND(COALESCE((v_item->>'env_tax_amount')::NUMERIC, 0), 2),
        ROUND(COALESCE((v_item->>'total_tax')::NUMERIC, 0), 2),
        ROUND(COALESCE((v_item->>'total_amount')::NUMERIC, 0), 2),
        v_vat_group,
        COALESCE((v_item->>'is_cit_deductible')::BOOLEAN, TRUE),
        NULLIF(TRIM(COALESCE(v_item->>'tax_exclusion_reason', '')), ''),
        CASE WHEN jsonb_typeof(v_item->'items') = 'array' THEN v_item->'items' ELSE '[]'::JSONB END,
        v_xml_path,
        v_pdf_path,
        COALESCE(v_item->'raw_payload', '{}'::JSONB),
        v_uid
      )
      RETURNING id INTO v_new_id;

      v_inserted := v_inserted + 1;
      v_ids := v_ids || to_jsonb(v_new_id);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', TRUE,
    'inserted', v_inserted,
    'updated', v_updated,
    'alert_count', jsonb_array_length(v_alerts),
    'alerts', v_alerts,
    'ids', v_ids
  );
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_gdt_invoices_batch_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_gdt_invoices_batch_rpc(JSONB) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4.5 post_purchase_from_gdt_rpc: Hach toan 1-cham Hoa don mua vao
--     - Chan tct_status IN ('CANCELLED','REPLACED'); cho phep ORIGINAL/REPLACEMENT/ADJUSTMENT/ADJUSTED
--     - Nhom 2 & 5: CAM No 1331, gop VAT vao 1561/641/642/211/242
--     - BVMT (env_tax_amount) gop vao gia von nhap kho 1561 khi INVENTORY_STOCK
--     - Tuy chon nhap bon tu dong (tank_deliveries + tanks.current_book_liters) hoac ghi tang TSCD/CCDC
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.post_purchase_from_gdt_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_gdt_id UUID;
  v_gdt RECORD;
  v_idem TEXT;
  v_existing_pi RECORD;
  v_station_id UUID;
  v_supplier_id UUID;
  v_posting_mode TEXT;
  v_vat_group SMALLINT;
  v_is_cit_deduct BOOLEAN;
  v_excl_reason TEXT;
  v_inv_no TEXT;
  v_inv_series TEXT;
  v_inv_form TEXT;
  v_inv_date DATE;
  v_seller_tax TEXT;
  v_seller_name TEXT;
  v_subtotal NUMERIC(18,2);
  v_env_tax NUMERIC(18,2);
  v_vat_amt NUMERIC(18,2);
  v_total_amt NUMERIC(18,2);
  v_debit_acc TEXT;
  v_credit_acc TEXT;
  v_base_debit NUMERIC(18,2);
  v_attach_path TEXT;
  v_desc TEXT;
  v_lines JSONB := '[]'::JSONB;
  v_voucher_res JSONB;
  v_voucher_id UUID;
  v_voucher_no TEXT;
  v_pi_id UUID;
  v_alloc JSONB;
  v_tank RECORD;
  v_alloc_liters NUMERIC(18,3);
  v_doc_liters NUMERIC(18,3);
  v_unit_price NUMERIC(18,2);
  v_alloc_amt NUMERIC(18,2);
  v_deliv_ids JSONB := '[]'::JSONB;
  v_deliv_id UUID;
  v_asset_id UUID := NULL;
  v_tool_id UUID := NULL;
  v_asset_kind TEXT;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc hach toan hoa don mua vao!';
  END IF;

  v_idem := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
  IF v_idem IS NOT NULL THEN
    SELECT id, voucher_id, gdt_invoice_id INTO v_existing_pi
      FROM public.purchase_invoices
     WHERE company_id = v_profile.company_id
       AND idempotency_key = v_idem;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', TRUE,
        'purchase_invoice_id', v_existing_pi.id,
        'voucher_id', v_existing_pi.voucher_id,
        'gdt_invoice_id', v_existing_pi.gdt_invoice_id
      );
    END IF;
  END IF;

  v_gdt_id := NULLIF(TRIM(COALESCE(p_payload->>'gdt_invoice_id', '')), '')::UUID;
  IF v_gdt_id IS NOT NULL THEN
    SELECT * INTO v_gdt
      FROM public.gdt_invoices
     WHERE id = v_gdt_id
       AND company_id = v_profile.company_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Khong tim thay hoa don GDT %!', v_gdt_id;
    END IF;
    IF v_gdt.direction <> 'INBOUND' THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Hoa don GDT % khong phai hoa don mua vao (INBOUND)!', v_gdt_id;
    END IF;
    IF v_gdt.tct_status IN ('CANCELLED', 'REPLACED') THEN
      RAISE EXCEPTION 'INVOICE_CANCELLED_OR_REPLACED: Hoa don %/% co trang thai TCT % — cam hach toan!',
        v_gdt.invoice_series, v_gdt.invoice_no, v_gdt.tct_status;
    END IF;
    IF v_gdt.accounting_status <> 'UNPOSTED' THEN
      RAISE EXCEPTION 'INVOICE_ALREADY_POSTED: Hoa don %/% da duoc xu ly (%). Hay ghi dao neu can hach toan lai!',
        v_gdt.invoice_series, v_gdt.invoice_no, v_gdt.accounting_status;
    END IF;
  END IF;

  v_station_id := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID,
    CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.station_id ELSE NULL END
  );
  v_supplier_id := NULLIF(TRIM(COALESCE(p_payload->>'supplier_id', '')), '')::UUID;
  v_posting_mode := UPPER(TRIM(COALESCE(NULLIF(p_payload->>'posting_mode', ''), 'INVENTORY_STOCK')));
  IF v_posting_mode NOT IN ('INVENTORY_STOCK', 'SERVICE_EXPENSE', 'ASSET_OR_TOOL') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: posting_mode (%) khong hop le!', v_posting_mode;
  END IF;

  v_vat_group := COALESCE(
    (p_payload->>'vat_group')::SMALLINT,
    CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.vat_group ELSE 1 END
  );
  IF v_vat_group NOT IN (1, 2, 3, 4, 5) THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Nhom thue GTGT (%) phai thuoc 1..5!', v_vat_group;
  END IF;

  v_is_cit_deduct := COALESCE(
    (p_payload->>'is_cit_deductible')::BOOLEAN,
    CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.is_cit_deductible ELSE TRUE END
  );
  v_excl_reason := NULLIF(TRIM(COALESCE(p_payload->>'tax_exclusion_reason', '')), '');

  v_inv_no := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'invoice_no', '')), ''), CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.invoice_no ELSE '' END);
  v_inv_series := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'invoice_serial', '')), ''), CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.invoice_series ELSE '' END);
  v_inv_form := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'invoice_form', '')), ''), CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.invoice_form ELSE NULL END);
  v_inv_date := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'invoice_date', '')), '')::DATE,
    CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.invoice_date ELSE (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE END
  );
  v_seller_tax := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'seller_tax_code', '')), ''), CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.seller_tax_code ELSE NULL END);
  v_seller_name := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'seller_name', '')), ''), CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.seller_name ELSE NULL END);

  IF v_inv_no = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Thieu so hoa don mua vao (invoice_no)!';
  END IF;

  PERFORM public.assert_date_not_period_locked(v_profile.company_id, v_inv_date, 'hoa don mua vao');

  v_attach_path := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'attachment_path', '')), ''),
    CASE WHEN v_gdt_id IS NOT NULL THEN COALESCE(v_gdt.pdf_storage_path, v_gdt.xml_storage_path) ELSE NULL END
  );
  IF NOT public.is_safe_storage_path(v_attach_path) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: attachment_path khong duoc chua data: hoac blob:!';
  END IF;

  v_subtotal := ROUND(COALESCE(
    (p_payload->>'subtotal_amount')::NUMERIC,
    CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.total_before_tax ELSE 0 END
  ), 2);
  v_env_tax := ROUND(COALESCE(
    (p_payload->>'env_tax_amount')::NUMERIC,
    CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.env_tax_amount ELSE 0 END
  ), 2);
  v_vat_amt := ROUND(COALESCE(
    (p_payload->>'vat_amount')::NUMERIC,
    CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.total_tax ELSE 0 END
  ), 2);
  v_total_amt := ROUND(COALESCE(
    (p_payload->>'total_amount')::NUMERIC,
    CASE WHEN v_gdt_id IS NOT NULL AND v_gdt.total_amount > 0 THEN v_gdt.total_amount ELSE v_subtotal + v_env_tax + v_vat_amt END
  ), 2);

  IF v_subtotal < 0 OR v_env_tax < 0 OR v_vat_amt < 0 OR v_total_amt <= 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Gia tri hoa don mua vao phai lon hon 0!';
  END IF;

  v_debit_acc := TRIM(COALESCE(
    NULLIF(p_payload->>'debit_account', ''),
    CASE v_posting_mode
      WHEN 'INVENTORY_STOCK' THEN '1561'
      WHEN 'ASSET_OR_TOOL' THEN '211'
      ELSE '6421'
    END
  ));
  v_credit_acc := TRIM(COALESCE(NULLIF(p_payload->>'credit_account', ''), '331'));

  IF v_credit_acc ~ '^(131|331|141)' AND v_supplier_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Hach toan cong no TK % bat buoc chon Nha cung cap (supplier_id)!', v_credit_acc;
  END IF;

  v_desc := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'description', '')), ''),
    'Hach toan HD mua vao ' || COALESCE(v_inv_series || '-', '') || v_inv_no || COALESCE(' - ' || v_seller_name, '')
  );

  -- QUY TAC KHOA CUNG NHOM THUE 1-5 & THUE BVMT:
  -- 1) BVMT luon gop vao gia goc hang hoa / chi phi (Nhat la 1561)
  -- 2) Nhom 2 (Khong du DK khau tru) & Nhom 5 (Khong ke khai): CAM No 1331 -> gop VAT vao TK goc!
  -- 3) Nhom 1, 3, 4: hach toan rieng dong No 1331 neu vat_amount > 0
  v_base_debit := v_subtotal + v_env_tax;
  IF v_vat_group IN (2, 5) THEN
    v_base_debit := v_base_debit + v_vat_amt;
    v_lines := jsonb_build_array(jsonb_build_object(
      'description', v_desc,
      'debit_account', v_debit_acc,
      'credit_account', v_credit_acc,
      'debit_amount', v_base_debit,
      'credit_amount', v_base_debit,
      'partner_id', v_supplier_id,
      'station_id', v_station_id,
      'vat_group', v_vat_group,
      'is_cit_deductible', v_is_cit_deduct,
      'tax_non_deductible_b4', NOT v_is_cit_deduct
    ));
  ELSE
    IF v_base_debit > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'description', v_desc,
        'debit_account', v_debit_acc,
        'credit_account', v_credit_acc,
        'debit_amount', v_base_debit,
        'credit_amount', v_base_debit,
        'partner_id', v_supplier_id,
        'station_id', v_station_id,
        'vat_group', v_vat_group,
        'is_cit_deductible', v_is_cit_deduct,
        'tax_non_deductible_b4', NOT v_is_cit_deduct
      ));
    END IF;
    IF v_vat_amt > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'description', 'Thue GTGT dau vao khau tru (Nhom ' || v_vat_group::TEXT || ') - HD ' || v_inv_no,
        'debit_account', '1331',
        'credit_account', v_credit_acc,
        'debit_amount', v_vat_amt,
        'credit_amount', v_vat_amt,
        'partner_id', v_supplier_id,
        'station_id', v_station_id,
        'vat_group', v_vat_group,
        'is_cit_deductible', v_is_cit_deduct,
        'tax_non_deductible_b4', FALSE
      ));
    END IF;
  END IF;

  v_voucher_res := public.post_voucher_rpc(jsonb_build_object(
    'voucher_type', 'HDM',
    'voucher_date', v_inv_date,
    'station_id', v_station_id,
    'partner_id', v_supplier_id,
    'description', v_desc,
    'is_auto', TRUE,
    'source_module', 'PURCHASE_INVOICE',
    'source_ref_id', COALESCE(v_gdt_id::TEXT, v_inv_no),
    'attachment_paths', CASE WHEN v_attach_path IS NOT NULL THEN jsonb_build_array(v_attach_path) ELSE '[]'::JSONB END,
    'idempotency_key', CASE WHEN v_idem IS NOT NULL THEN v_idem || ':voucher' ELSE NULL END,
    'lines', v_lines
  ));
  v_voucher_id := (v_voucher_res->>'voucher_id')::UUID;
  v_voucher_no := v_voucher_res->>'voucher_no';

  INSERT INTO public.purchase_invoices (
    company_id, station_id, gdt_invoice_id, invoice_no, invoice_serial, invoice_form,
    invoice_date, supplier_id, seller_tax_code, seller_name,
    subtotal_amount, env_tax_amount, vat_amount, total_amount,
    vat_group, is_cit_deductible, tax_exclusion_reason, posting_mode,
    items, voucher_id, attachment_path, status, ledger_posted_at, created_by, idempotency_key
  )
  VALUES (
    v_profile.company_id, v_station_id, v_gdt_id, v_inv_no, v_inv_series, v_inv_form,
    v_inv_date, v_supplier_id, v_seller_tax, v_seller_name,
    v_subtotal, v_env_tax, v_vat_amt, v_total_amt,
    v_vat_group, v_is_cit_deduct, v_excl_reason, v_posting_mode,
    CASE WHEN jsonb_typeof(p_payload->'items') = 'array' THEN p_payload->'items'
         WHEN v_gdt_id IS NOT NULL THEN v_gdt.items
         ELSE '[]'::JSONB END,
    v_voucher_id, v_attach_path, 'POSTED', NOW(), v_uid, v_idem
  )
  RETURNING id INTO v_pi_id;

  -- Phan bo nhap bon nguyen tu khi INVENTORY_STOCK + co tank_allocations
  IF v_posting_mode = 'INVENTORY_STOCK'
     AND jsonb_typeof(p_payload->'tank_allocations') = 'array'
     AND jsonb_array_length(p_payload->'tank_allocations') > 0 THEN
    FOR v_alloc IN SELECT * FROM jsonb_array_elements(p_payload->'tank_allocations') LOOP
      SELECT * INTO v_tank
        FROM public.tanks
       WHERE id = (v_alloc->>'tank_id')::UUID
         AND company_id = v_profile.company_id
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Khong tim thay bon % thuoc cong ty!', v_alloc->>'tank_id';
      END IF;

      v_alloc_liters := ROUND(COALESCE((v_alloc->>'actual_liters')::NUMERIC, (v_alloc->>'liters')::NUMERIC, 0), 3);
      v_doc_liters := ROUND(COALESCE((v_alloc->>'doc_liters')::NUMERIC, v_alloc_liters), 3);
      v_unit_price := ROUND(COALESCE((v_alloc->>'unit_price')::NUMERIC, 0), 2);
      v_alloc_amt := ROUND(COALESCE((v_alloc->>'amount')::NUMERIC, v_alloc_liters * v_unit_price), 2);

      IF v_alloc_liters <= 0 THEN
        RAISE EXCEPTION 'VALIDATION_ERROR: San luong nhap bon (%) phai > 0!', v_tank.tank_code;
      END IF;

      INSERT INTO public.tank_deliveries (
        company_id, station_id, tank_id, delivery_type, delivery_date,
        invoice_no, supplier_id, supplier_name, fuel_category_id, item_code,
        doc_liters, actual_liters, unit_price, amount,
        photo_path, purchase_invoice_id, voucher_id, ledger_posted_at, note, created_by
      )
      VALUES (
        v_profile.company_id, v_tank.station_id, v_tank.id, 'XML_INVOICE', v_inv_date,
        v_inv_no, v_supplier_id, v_seller_name, v_tank.fuel_category_id, v_tank.item_code,
        v_doc_liters, v_alloc_liters, v_unit_price, v_alloc_amt,
        v_attach_path, v_pi_id, v_voucher_id, NOW(),
        COALESCE(v_alloc->>'note', 'Nhap bon tu dong tu HD mua vao ' || v_inv_no),
        v_uid
      )
      RETURNING id INTO v_deliv_id;

      UPDATE public.tanks
         SET current_book_liters = current_book_liters + v_alloc_liters,
             version = version + 1
       WHERE id = v_tank.id;

      v_deliv_ids := v_deliv_ids || to_jsonb(v_deliv_id);
    END LOOP;
  END IF;

  -- Ghi tang TSCD (211) hoac CCDC (242) khi ASSET_OR_TOOL
  IF v_posting_mode = 'ASSET_OR_TOOL' THEN
    v_asset_kind := UPPER(TRIM(COALESCE(
      NULLIF(p_payload->>'asset_kind', ''),
      CASE WHEN v_debit_acc LIKE '242%' THEN 'TOOL' ELSE 'ASSET' END
    )));
    IF v_asset_kind = 'TOOL' THEN
      INSERT INTO public.prepaid_tools (
        company_id, station_id, tool_code, tool_name, account_code, expense_account,
        original_cost, allocated_amount, remaining_amount, allocation_months,
        start_date, purchase_invoice_id, note, created_by
      )
      VALUES (
        v_profile.company_id, v_station_id,
        COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'asset_code', '')), ''), 'CCDC-' || v_inv_no),
        COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'asset_name', '')), ''), v_desc),
        v_debit_acc,
        COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'expense_account', '')), ''), '6413'),
        v_base_debit, 0, v_base_debit,
        GREATEST(1, COALESCE((p_payload->>'allocation_months')::INT, 12)),
        v_inv_date, v_pi_id, v_desc, v_uid
      )
      RETURNING id INTO v_tool_id;
    ELSE
      INSERT INTO public.fixed_assets (
        company_id, station_id, asset_code, asset_name, account_code,
        original_cost, accumulated_depreciation, residual_value, useful_life_months,
        start_date, purchase_invoice_id, note, created_by
      )
      VALUES (
        v_profile.company_id, v_station_id,
        COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'asset_code', '')), ''), 'TSCD-' || v_inv_no),
        COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'asset_name', '')), ''), v_desc),
        v_debit_acc,
        v_base_debit, 0, v_base_debit,
        GREATEST(1, COALESCE((p_payload->>'useful_life_months')::INT, 60)),
        v_inv_date, v_pi_id, v_desc, v_uid
      )
      RETURNING id INTO v_asset_id;
    END IF;
  END IF;

  IF v_gdt_id IS NOT NULL THEN
    UPDATE public.gdt_invoices
       SET accounting_status = 'POSTED',
           station_id = COALESCE(station_id, v_station_id),
           vat_group = v_vat_group,
           is_cit_deductible = v_is_cit_deduct,
           tax_exclusion_reason = v_excl_reason,
           linked_voucher_id = v_voucher_id,
           linked_purchase_invoice_id = v_pi_id,
           version = version + 1
     WHERE id = v_gdt_id;
  END IF;

  RETURN jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'purchase_invoice_id', v_pi_id,
    'gdt_invoice_id', v_gdt_id,
    'voucher_id', v_voucher_id,
    'voucher_no', v_voucher_no,
    'vat_group', v_vat_group,
    'delivery_ids', v_deliv_ids,
    'fixed_asset_id', v_asset_id,
    'prepaid_tool_id', v_tool_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.post_purchase_from_gdt_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_purchase_from_gdt_rpc(JSONB) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4.6 post_sales_from_gdt_rpc: Hach toan 1-cham Hoa don ban ra B2B (+ tuy chon PXK gia von)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.post_sales_from_gdt_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_gdt_id UUID;
  v_gdt RECORD;
  v_idem TEXT;
  v_existing_si RECORD;
  v_station_id UUID;
  v_customer_id UUID;
  v_b2b_cust_id UUID;
  v_inv_no TEXT;
  v_inv_series TEXT;
  v_inv_form TEXT;
  v_inv_date DATE;
  v_buyer_tax TEXT;
  v_buyer_name TEXT;
  v_subtotal NUMERIC(18,2);
  v_env_tax NUMERIC(18,2);
  v_vat_amt NUMERIC(18,2);
  v_total_amt NUMERIC(18,2);
  v_debit_acc TEXT;
  v_revenue_acc TEXT;
  v_desc TEXT;
  v_lines JSONB := '[]'::JSONB;
  v_voucher_res JSONB;
  v_voucher_id UUID;
  v_voucher_no TEXT;
  v_post_cogs BOOLEAN := COALESCE((p_payload->>'post_cogs')::BOOLEAN, FALSE);
  v_cogs_amt NUMERIC(18,2) := ROUND(COALESCE((p_payload->>'cogs_amount')::NUMERIC, 0), 2);
  v_cogs_res JSONB;
  v_cogs_voucher_id UUID := NULL;
  v_si_id UUID;
  v_credit_tx_id UUID := NULL;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc hach toan hoa don ban ra!';
  END IF;

  v_idem := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
  IF v_idem IS NOT NULL THEN
    SELECT id, voucher_id, cogs_voucher_id, gdt_invoice_id INTO v_existing_si
      FROM public.sales_invoices
     WHERE company_id = v_profile.company_id
       AND idempotency_key = v_idem;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', TRUE,
        'sales_invoice_id', v_existing_si.id,
        'voucher_id', v_existing_si.voucher_id,
        'cogs_voucher_id', v_existing_si.cogs_voucher_id,
        'gdt_invoice_id', v_existing_si.gdt_invoice_id
      );
    END IF;
  END IF;

  v_gdt_id := NULLIF(TRIM(COALESCE(p_payload->>'gdt_invoice_id', '')), '')::UUID;
  IF v_gdt_id IS NOT NULL THEN
    SELECT * INTO v_gdt
      FROM public.gdt_invoices
     WHERE id = v_gdt_id
       AND company_id = v_profile.company_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Khong tim thay hoa don GDT %!', v_gdt_id;
    END IF;
    IF v_gdt.direction <> 'OUTBOUND' THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Hoa don GDT % khong phai hoa don ban ra (OUTBOUND)!', v_gdt_id;
    END IF;
    IF v_gdt.tct_status IN ('CANCELLED', 'REPLACED') THEN
      RAISE EXCEPTION 'INVOICE_CANCELLED_OR_REPLACED: Hoa don ban ra %/% co trang thai TCT % — cam hach toan!',
        v_gdt.invoice_series, v_gdt.invoice_no, v_gdt.tct_status;
    END IF;
    IF v_gdt.accounting_status <> 'UNPOSTED' THEN
      RAISE EXCEPTION 'INVOICE_ALREADY_POSTED: Hoa don ban ra %/% da o trang thai %!',
        v_gdt.invoice_series, v_gdt.invoice_no, v_gdt.accounting_status;
    END IF;
  END IF;

  v_station_id := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID,
    CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.station_id ELSE NULL END
  );
  IF v_station_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Hach toan doanh thu TK 5111 bat buoc chon Tram (station_id)!';
  END IF;

  v_customer_id := NULLIF(TRIM(COALESCE(p_payload->>'customer_id', '')), '')::UUID;
  v_b2b_cust_id := NULLIF(TRIM(COALESCE(p_payload->>'b2b_customer_id', '')), '')::UUID;
  IF v_b2b_cust_id IS NULL AND v_customer_id IS NOT NULL THEN
    SELECT id INTO v_b2b_cust_id
      FROM public.b2b_customers
     WHERE company_id = v_profile.company_id
       AND partner_id = v_customer_id
     LIMIT 1;
  END IF;

  v_inv_no := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'invoice_no', '')), ''), CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.invoice_no ELSE '' END);
  v_inv_series := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'invoice_serial', '')), ''), CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.invoice_series ELSE '' END);
  v_inv_form := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'invoice_form', '')), ''), CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.invoice_form ELSE NULL END);
  v_inv_date := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'invoice_date', '')), '')::DATE,
    CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.invoice_date ELSE (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE END
  );
  v_buyer_tax := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'buyer_tax_code', '')), ''), CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.buyer_tax_code ELSE NULL END);
  v_buyer_name := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'buyer_name', '')), ''), CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.buyer_name ELSE NULL END);

  IF v_inv_no = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Thieu so hoa don ban ra (invoice_no)!';
  END IF;

  PERFORM public.assert_date_not_period_locked(v_profile.company_id, v_inv_date, 'hoa don ban ra');

  v_subtotal := ROUND(COALESCE(
    (p_payload->>'subtotal_amount')::NUMERIC,
    CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.total_before_tax ELSE 0 END
  ), 2);
  v_env_tax := ROUND(COALESCE(
    (p_payload->>'env_tax_amount')::NUMERIC,
    CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.env_tax_amount ELSE 0 END
  ), 2);
  v_vat_amt := ROUND(COALESCE(
    (p_payload->>'vat_amount')::NUMERIC,
    CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.total_tax ELSE 0 END
  ), 2);
  v_total_amt := ROUND(COALESCE(
    (p_payload->>'total_amount')::NUMERIC,
    CASE WHEN v_gdt_id IS NOT NULL AND v_gdt.total_amount > 0 THEN v_gdt.total_amount ELSE v_subtotal + v_env_tax + v_vat_amt END
  ), 2);

  IF v_total_amt <= 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Tong thanh toan hoa don ban ra phai lon hon 0!';
  END IF;

  v_debit_acc := TRIM(COALESCE(NULLIF(p_payload->>'debit_account', ''), '131'));
  v_revenue_acc := TRIM(COALESCE(NULLIF(p_payload->>'revenue_account', ''), '5111'));
  v_desc := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'description', '')), ''),
    'Hach toan HD ban ra ' || COALESCE(v_inv_series || '-', '') || v_inv_no || COALESCE(' - ' || v_buyer_name, '')
  );

  IF (v_subtotal + v_env_tax) > 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'description', v_desc,
      'debit_account', v_debit_acc,
      'credit_account', v_revenue_acc,
      'debit_amount', v_subtotal + v_env_tax,
      'credit_amount', v_subtotal + v_env_tax,
      'partner_id', v_customer_id,
      'station_id', v_station_id
    ));
  END IF;

  IF v_vat_amt > 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'description', 'Thue GTGT dau ra - HD ' || v_inv_no,
      'debit_account', v_debit_acc,
      'credit_account', '33311',
      'debit_amount', v_vat_amt,
      'credit_amount', v_vat_amt,
      'partner_id', v_customer_id,
      'station_id', v_station_id
    ));
  END IF;

  v_voucher_res := public.post_voucher_rpc(jsonb_build_object(
    'voucher_type', 'HDB',
    'voucher_date', v_inv_date,
    'station_id', v_station_id,
    'partner_id', v_customer_id,
    'description', v_desc,
    'is_auto', TRUE,
    'source_module', 'SALES_INVOICE',
    'source_ref_id', COALESCE(v_gdt_id::TEXT, v_inv_no),
    'idempotency_key', CASE WHEN v_idem IS NOT NULL THEN v_idem || ':rev' ELSE NULL END,
    'lines', v_lines
  ));
  v_voucher_id := (v_voucher_res->>'voucher_id')::UUID;
  v_voucher_no := v_voucher_res->>'voucher_no';

  IF v_post_cogs AND v_cogs_amt > 0 THEN
    v_cogs_res := public.post_voucher_rpc(jsonb_build_object(
      'voucher_type', 'PXK',
      'voucher_date', v_inv_date,
      'station_id', v_station_id,
      'partner_id', v_customer_id,
      'description', 'Gia von xuat kho ban hang - HD ' || v_inv_no,
      'is_auto', TRUE,
      'source_module', 'SALES_COGS',
      'source_ref_id', COALESCE(v_gdt_id::TEXT, v_inv_no),
      'idempotency_key', CASE WHEN v_idem IS NOT NULL THEN v_idem || ':cogs' ELSE NULL END,
      'lines', jsonb_build_array(jsonb_build_object(
        'description', 'Gia von xuat kho - HD ' || v_inv_no,
        'debit_account', '632',
        'credit_account', '1561',
        'debit_amount', v_cogs_amt,
        'credit_amount', v_cogs_amt,
        'station_id', v_station_id
      ))
    ));
    v_cogs_voucher_id := (v_cogs_res->>'voucher_id')::UUID;
  END IF;

  INSERT INTO public.sales_invoices (
    company_id, station_id, gdt_invoice_id, invoice_no, invoice_serial, invoice_form,
    invoice_date, customer_id, buyer_tax_code, buyer_name,
    subtotal_amount, env_tax_amount, vat_amount, total_amount,
    items, voucher_id, cogs_voucher_id, status, ledger_posted_at, created_by, idempotency_key
  )
  VALUES (
    v_profile.company_id, v_station_id, v_gdt_id, v_inv_no, v_inv_series, v_inv_form,
    v_inv_date, v_customer_id, v_buyer_tax, v_buyer_name,
    v_subtotal, v_env_tax, v_vat_amt, v_total_amt,
    CASE WHEN jsonb_typeof(p_payload->'items') = 'array' THEN p_payload->'items'
         WHEN v_gdt_id IS NOT NULL THEN v_gdt.items
         ELSE '[]'::JSONB END,
    v_voucher_id, v_cogs_voucher_id, 'POSTED', NOW(), v_uid, v_idem
  )
  RETURNING id INTO v_si_id;

  IF v_debit_acc LIKE '131%' AND (v_b2b_cust_id IS NOT NULL OR v_customer_id IS NOT NULL) THEN
    INSERT INTO public.credit_transactions (
      company_id, station_id, b2b_customer_id, partner_id, tx_type, tx_date,
      amount, sales_invoice_id, voucher_id, note, created_by
    )
    VALUES (
      v_profile.company_id, v_station_id, v_b2b_cust_id, v_customer_id, 'CREDIT_SALE', v_inv_date,
      v_total_amt, v_si_id, v_voucher_id, v_desc, v_uid
    )
    RETURNING id INTO v_credit_tx_id;
  END IF;

  IF v_gdt_id IS NOT NULL THEN
    UPDATE public.gdt_invoices
       SET accounting_status = 'POSTED',
           station_id = COALESCE(station_id, v_station_id),
           linked_voucher_id = v_voucher_id,
           linked_sales_invoice_id = v_si_id,
           version = version + 1
     WHERE id = v_gdt_id;
  END IF;

  RETURN jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'sales_invoice_id', v_si_id,
    'gdt_invoice_id', v_gdt_id,
    'voucher_id', v_voucher_id,
    'voucher_no', v_voucher_no,
    'cogs_voucher_id', v_cogs_voucher_id,
    'credit_transaction_id', v_credit_tx_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.post_sales_from_gdt_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_sales_from_gdt_rpc(JSONB) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4.7 match_retail_gdt_invoices_to_m16_rpc & unmatch_retail_gdt_invoices_from_m16_rpc
--     Ghep / Go ghep HD ban le voi Ca M16 — TUYET DOI khong sinh but toan 5111 / tru kho lai
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.match_retail_gdt_invoices_to_m16_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_station_id UUID;
  v_recon_date DATE;
  v_shift_log_id UUID;
  v_ids UUID[];
  v_invalid_cnt INT;
  v_matched_cnt INT;
  v_recon_id UUID;
  v_egas_rev NUMERIC(18,2);
  v_m16_rev NUMERIC(18,2);
  v_einvoice_rev NUMERIC(18,2);
  v_total_matched_cnt INT;
  v_var_em NUMERIC(18,2);
  v_var_me NUMERIC(18,2);
  v_status TEXT;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc ghep doi chieu HD ban le M16!';
  END IF;

  v_station_id := NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID;
  v_shift_log_id := NULLIF(TRIM(COALESCE(p_payload->>'shift_log_id', '')), '')::UUID;
  v_recon_date := NULLIF(TRIM(COALESCE(p_payload->>'recon_date', '')), '')::DATE;

  IF v_shift_log_id IS NOT NULL AND (v_station_id IS NULL OR v_recon_date IS NULL) THEN
    SELECT station_id, shift_date
      INTO v_station_id, v_recon_date
      FROM public.shift_logs
     WHERE id = v_shift_log_id
       AND company_id = v_profile.company_id;
  END IF;

  IF v_station_id IS NULL OR v_recon_date IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Can truyen station_id va recon_date (hoac shift_log_id) de ghep doi chieu M16!';
  END IF;

  IF jsonb_typeof(p_payload->'gdt_invoice_ids') <> 'array' OR jsonb_array_length(p_payload->'gdt_invoice_ids') = 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Can chon it nhat 1 hoa don ban le de ghep M16!';
  END IF;

  SELECT ARRAY_AGG(elem::UUID) INTO v_ids
    FROM jsonb_array_elements_text(p_payload->'gdt_invoice_ids') AS elem;

  -- Khoa hang gdt_invoices va kiem tra tinh hop le
  PERFORM 1
    FROM public.gdt_invoices
   WHERE company_id = v_profile.company_id
     AND id = ANY(v_ids)
   FOR UPDATE;

  SELECT COUNT(*) INTO v_matched_cnt
    FROM public.gdt_invoices
   WHERE company_id = v_profile.company_id
     AND id = ANY(v_ids);
  IF v_matched_cnt <> CARDINALITY(v_ids) THEN
    RAISE EXCEPTION 'NOT_FOUND: Co hoa don GDT khong ton tai hoac khong thuoc cong ty!';
  END IF;

  SELECT COUNT(*) INTO v_invalid_cnt
    FROM public.gdt_invoices
   WHERE company_id = v_profile.company_id
     AND id = ANY(v_ids)
     AND (
       direction <> 'OUTBOUND'
       OR tct_status IN ('CANCELLED', 'REPLACED')
       OR accounting_status <> 'UNPOSTED'
     );
  IF v_invalid_cnt > 0 THEN
    RAISE EXCEPTION 'INVOICE_NOT_ELIGIBLE_FOR_M16_MATCH: Chi duoc ghep hoa don OUTBOUND hop le va dang UNPOSTED!';
  END IF;

  -- Tinh doanh thu EGAS & M16 trong ngay tai tram
  SELECT
    COALESCE((p_payload->>'egas_revenue')::NUMERIC, COALESCE(SUM(egas_revenue), 0)),
    COALESCE((p_payload->>'m16_revenue')::NUMERIC, COALESCE(SUM(cash_collected + qr_collected + pos_collected + credit_sales_amount), 0))
    INTO v_egas_rev, v_m16_rev
    FROM public.shift_logs
   WHERE company_id = v_profile.company_id
     AND station_id = v_station_id
     AND shift_date = v_recon_date;

  -- Upsert ban ghi doi chieu ngay
  INSERT INTO public.daily_reconciliations (
    company_id, station_id, recon_date, egas_revenue, m16_revenue,
    note, reconciled_by, reconciled_at
  )
  VALUES (
    v_profile.company_id, v_station_id, v_recon_date, v_egas_rev, v_m16_rev,
    NULLIF(TRIM(COALESCE(p_payload->>'note', '')), ''), v_uid, NOW()
  )
  ON CONFLICT (company_id, station_id, recon_date) DO UPDATE
    SET egas_revenue = EXCLUDED.egas_revenue,
        m16_revenue = EXCLUDED.m16_revenue,
        note = COALESCE(EXCLUDED.note, public.daily_reconciliations.note),
        reconciled_by = EXCLUDED.reconciled_by,
        reconciled_at = NOW(),
        version = public.daily_reconciliations.version + 1
  RETURNING id INTO v_recon_id;

  -- Cap nhat trang thai MATCHED_M16 (KHONG tao chung tu 5111, KHONG tru kho)
  UPDATE public.gdt_invoices
     SET accounting_status = 'MATCHED_M16',
         station_id = COALESCE(station_id, v_station_id),
         linked_shift_log_id = v_shift_log_id,
         matched_reconciliation_id = v_recon_id,
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND id = ANY(v_ids);

  SELECT COUNT(*), COALESCE(SUM(total_amount), 0)
    INTO v_total_matched_cnt, v_einvoice_rev
    FROM public.gdt_invoices
   WHERE company_id = v_profile.company_id
     AND matched_reconciliation_id = v_recon_id
     AND accounting_status = 'MATCHED_M16'
     AND tct_status NOT IN ('CANCELLED', 'REPLACED');

  v_var_em := ROUND(v_egas_rev - v_m16_rev, 2);
  v_var_me := ROUND(v_m16_rev - v_einvoice_rev, 2);
  v_status := CASE WHEN ABS(v_var_em) < 1 AND ABS(v_var_me) < 1 THEN 'MATCHED' ELSE 'VARIANCE' END;

  UPDATE public.daily_reconciliations
     SET einvoice_revenue = v_einvoice_rev,
         matched_gdt_count = v_total_matched_cnt,
         variance_egas_m16 = v_var_em,
         variance_m16_einvoice = v_var_me,
         status = v_status,
         version = version + 1
   WHERE id = v_recon_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status
  )
  VALUES (
    v_profile.company_id, v_station_id, v_uid, v_role, v_profile.full_name,
    'MATCH_RETAIL_GDT_M16', 'daily_reconciliations', v_recon_id::TEXT,
    jsonb_build_object(
      'recon_date', v_recon_date,
      'newly_matched_count', CARDINALITY(v_ids),
      'total_matched_count', v_total_matched_cnt,
      'einvoice_revenue', v_einvoice_rev,
      'status', v_status
    ),
    'SUCCESS'
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'reconciliation_id', v_recon_id,
    'matched_count', CARDINALITY(v_ids),
    'total_matched_count', v_total_matched_cnt,
    'einvoice_revenue', v_einvoice_rev,
    'variance_egas_m16', v_var_em,
    'variance_m16_einvoice', v_var_me,
    'status', v_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.match_retail_gdt_invoices_to_m16_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_retail_gdt_invoices_to_m16_rpc(JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.unmatch_retail_gdt_invoices_from_m16_rpc(
  p_gdt_invoice_ids UUID[],
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_recon_ids UUID[];
  v_unmatched_cnt INT := 0;
  v_rid UUID;
  v_cnt INT;
  v_rev NUMERIC(18,2);
  v_rec RECORD;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc go ghep HD ban le M16!';
  END IF;

  IF p_gdt_invoice_ids IS NULL OR CARDINALITY(p_gdt_invoice_ids) = 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Danh sach hoa don can go ghep khong duoc rong!';
  END IF;

  SELECT ARRAY_AGG(DISTINCT matched_reconciliation_id)
    INTO v_recon_ids
    FROM public.gdt_invoices
   WHERE company_id = v_profile.company_id
     AND id = ANY(p_gdt_invoice_ids)
     AND accounting_status = 'MATCHED_M16'
     AND matched_reconciliation_id IS NOT NULL;

  UPDATE public.gdt_invoices
     SET accounting_status = 'UNPOSTED',
         linked_shift_log_id = NULL,
         matched_reconciliation_id = NULL,
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND id = ANY(p_gdt_invoice_ids)
     AND accounting_status = 'MATCHED_M16';
  GET DIAGNOSTICS v_unmatched_cnt = ROW_COUNT;

  IF v_recon_ids IS NOT NULL THEN
    FOREACH v_rid IN ARRAY v_recon_ids LOOP
      SELECT * INTO v_rec FROM public.daily_reconciliations WHERE id = v_rid FOR UPDATE;
      IF FOUND THEN
        SELECT COUNT(*), COALESCE(SUM(total_amount), 0)
          INTO v_cnt, v_rev
          FROM public.gdt_invoices
         WHERE company_id = v_profile.company_id
           AND matched_reconciliation_id = v_rid
           AND accounting_status = 'MATCHED_M16'
           AND tct_status NOT IN ('CANCELLED', 'REPLACED');

        UPDATE public.daily_reconciliations
           SET matched_gdt_count = v_cnt,
               einvoice_revenue = v_rev,
               variance_m16_einvoice = ROUND(v_rec.m16_revenue - v_rev, 2),
               status = CASE
                 WHEN v_cnt = 0 THEN 'OPEN'
                 WHEN ABS(v_rec.egas_revenue - v_rec.m16_revenue) < 1 AND ABS(v_rec.m16_revenue - v_rev) < 1 THEN 'MATCHED'
                 ELSE 'VARIANCE'
               END,
               version = version + 1
         WHERE id = v_rid;
      END IF;
    END LOOP;
  END IF;

  INSERT INTO public.audit_logs (
    company_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_uid, v_role, v_profile.full_name,
    'UNMATCH_RETAIL_GDT_M16', 'gdt_invoices', COALESCE(p_gdt_invoice_ids[1]::TEXT, v_profile.company_id::TEXT),
    jsonb_build_object('unmatched_count', v_unmatched_cnt, 'reconciliation_ids', COALESCE(v_recon_ids, '{}'::UUID[])),
    'SUCCESS',
    p_reason
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'unmatched_count', v_unmatched_cnt
  );
END;
$$;

REVOKE ALL ON FUNCTION public.unmatch_retail_gdt_invoices_from_m16_rpc(UUID[], TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unmatch_retail_gdt_invoices_from_m16_rpc(UUID[], TEXT) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4.8 post_operational_doc_to_ledger_rpc: Noi voucher_id cho 5 chung tu Dot 3A
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.post_operational_doc_to_ledger_rpc(
  p_doc_type TEXT,
  p_doc_id UUID,
  p_options JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_type TEXT := UPPER(TRIM(COALESCE(p_doc_type, '')));
  v_opt JSONB := COALESCE(p_options, '{}'::JSONB);
  v_station RECORD;
  v_shift RECORD;
  v_deliv RECORD;
  v_loss RECORD;
  v_dep RECORD;
  v_req RECORD;
  v_lines JSONB := '[]'::JSONB;
  v_vtype TEXT;
  v_vdate DATE;
  v_desc TEXT;
  v_cash_acc TEXT;
  v_credit_partner UUID;
  v_unit_cost NUMERIC(18,2);
  v_normal_loss_amt NUMERIC(18,2);
  v_excess_loss_amt NUMERIC(18,2);
  v_voucher_res JSONB;
  v_voucher_id UUID;
  v_voucher_no TEXT;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc ghi so chung tu van hanh!';
  END IF;

  IF v_type = 'SHIFT_LOG' THEN
    SELECT * INTO v_shift
      FROM public.shift_logs
     WHERE id = p_doc_id
       AND company_id = v_profile.company_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Khong tim thay phieu chot ca M16 (%)!', p_doc_id;
    END IF;
    IF v_shift.voucher_id IS NOT NULL THEN
      RAISE EXCEPTION 'ALREADY_POSTED: Phieu chot ca % da ghi so cai truoc do!', v_shift.shift_code;
    END IF;

    SELECT * INTO v_station FROM public.stations WHERE id = v_shift.station_id;
    v_cash_acc := COALESCE(NULLIF(v_station.cash_account_code, ''), '1111-' || v_station.station_code);
    v_vtype := 'M16';
    v_vdate := v_shift.shift_date;
    v_desc := COALESCE(NULLIF(v_opt->>'description', ''), 'Ghi so doanh thu chot ca ' || v_shift.shift_code);

    IF jsonb_typeof(v_opt->'lines') = 'array' AND jsonb_array_length(v_opt->'lines') > 0 THEN
      v_lines := v_opt->'lines';
    ELSE
      IF v_shift.cash_collected > 0 THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'description', 'Doanh thu tien mat - ' || v_shift.shift_code,
          'debit_account', v_cash_acc,
          'credit_account', '5111',
          'amount', v_shift.cash_collected,
          'station_id', v_shift.station_id
        ));
      END IF;
      IF v_shift.qr_collected > 0 THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'description', 'Doanh thu QR chuyen khoan - ' || v_shift.shift_code,
          'debit_account', COALESCE(NULLIF(v_shift.qr_bank_account, ''), '1121'),
          'credit_account', '5111',
          'amount', v_shift.qr_collected,
          'station_id', v_shift.station_id
        ));
      END IF;
      IF v_shift.pos_collected > 0 THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'description', 'Doanh thu quet the POS - ' || v_shift.shift_code,
          'debit_account', '131-POS',
          'credit_account', '5111',
          'amount', v_shift.pos_collected,
          'station_id', v_shift.station_id
        ));
      END IF;
      IF v_shift.credit_sales_amount > 0 THEN
        v_credit_partner := NULLIF(TRIM(COALESCE(v_opt->>'credit_partner_id', '')), '')::UUID;
        IF v_credit_partner IS NULL THEN
          RAISE EXCEPTION 'VALIDATION_ERROR: Ca % co ban no B2B (%) — can truyen credit_partner_id trong options!', v_shift.shift_code, v_shift.credit_sales_amount;
        END IF;
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'description', 'Doanh thu cong no B2B - ' || v_shift.shift_code,
          'debit_account', '131',
          'credit_account', '5111',
          'amount', v_shift.credit_sales_amount,
          'partner_id', v_credit_partner,
          'station_id', v_shift.station_id
        ));
      END IF;
      IF jsonb_array_length(v_lines) = 0 AND v_shift.egas_revenue > 0 THEN
        v_lines := jsonb_build_array(jsonb_build_object(
          'description', v_desc,
          'debit_account', v_cash_acc,
          'credit_account', '5111',
          'amount', v_shift.egas_revenue,
          'station_id', v_shift.station_id
        ));
      END IF;
    END IF;

    v_voucher_res := public.post_voucher_rpc(jsonb_build_object(
      'voucher_type', v_vtype,
      'voucher_date', v_vdate,
      'station_id', v_shift.station_id,
      'description', v_desc,
      'is_auto', TRUE,
      'source_module', 'SHIFT_LOG',
      'source_ref_id', v_shift.id::TEXT,
      'idempotency_key', NULLIF(TRIM(COALESCE(v_opt->>'idempotency_key', '')), ''),
      'lines', v_lines
    ));
    v_voucher_id := (v_voucher_res->>'voucher_id')::UUID;
    v_voucher_no := v_voucher_res->>'voucher_no';

    UPDATE public.shift_logs
       SET voucher_id = v_voucher_id,
           ledger_posted_at = NOW(),
           version = version + 1
     WHERE id = v_shift.id;

  ELSIF v_type = 'TANK_DELIVERY' THEN
    SELECT * INTO v_deliv
      FROM public.tank_deliveries
     WHERE id = p_doc_id
       AND company_id = v_profile.company_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Khong tim thay phieu nhap bon (%)!', p_doc_id;
    END IF;
    IF v_deliv.voucher_id IS NOT NULL THEN
      RAISE EXCEPTION 'ALREADY_POSTED: Phieu nhap bon % da ghi so cai!', p_doc_id;
    END IF;

    v_desc := COALESCE(NULLIF(v_opt->>'description', ''), 'Nhap kho xang dau - ' || COALESCE(v_deliv.invoice_no, v_deliv.item_code));
    v_voucher_res := public.post_voucher_rpc(jsonb_build_object(
      'voucher_type', 'PNK',
      'voucher_date', v_deliv.delivery_date,
      'station_id', v_deliv.station_id,
      'partner_id', COALESCE(v_deliv.supplier_id, NULLIF(TRIM(COALESCE(v_opt->>'supplier_id', '')), '')::UUID),
      'description', v_desc,
      'is_auto', TRUE,
      'source_module', 'TANK_DELIVERY',
      'source_ref_id', v_deliv.id::TEXT,
      'idempotency_key', NULLIF(TRIM(COALESCE(v_opt->>'idempotency_key', '')), ''),
      'lines', jsonb_build_array(jsonb_build_object(
        'description', v_desc,
        'debit_account', '1561',
        'credit_account', COALESCE(NULLIF(v_opt->>'credit_account', ''), '331'),
        'amount', GREATEST(1, COALESCE((v_opt->>'amount')::NUMERIC, v_deliv.amount)),
        'partner_id', COALESCE(v_deliv.supplier_id, NULLIF(TRIM(COALESCE(v_opt->>'supplier_id', '')), '')::UUID),
        'station_id', v_deliv.station_id,
        'fuel_category_id', v_deliv.fuel_category_id,
        'quantity', v_deliv.actual_liters,
        'unit_price', v_deliv.unit_price
      ))
    ));
    v_voucher_id := (v_voucher_res->>'voucher_id')::UUID;
    v_voucher_no := v_voucher_res->>'voucher_no';

    UPDATE public.tank_deliveries
       SET voucher_id = v_voucher_id,
           ledger_posted_at = NOW(),
           version = version + 1
     WHERE id = v_deliv.id;

  ELSIF v_type = 'TANK_LOSS' THEN
    SELECT * INTO v_loss
      FROM public.tank_losses
     WHERE id = p_doc_id
       AND company_id = v_profile.company_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Khong tim thay ban ghi hao hut (%)!', p_doc_id;
    END IF;
    IF v_loss.voucher_id IS NOT NULL THEN
      RAISE EXCEPTION 'ALREADY_POSTED: Ban ghi hao hut % da ghi so cai!', p_doc_id;
    END IF;

    v_unit_cost := COALESCE((v_opt->>'unit_cost')::NUMERIC, 0);
    IF v_unit_cost <= 0 THEN
      SELECT COALESCE(fc.retail_price_zone1, 20000) INTO v_unit_cost
        FROM public.tanks tk
        LEFT JOIN public.fuel_categories fc ON fc.id = tk.fuel_category_id
       WHERE tk.id = v_loss.tank_id;
    END IF;

    v_normal_loss_amt := ROUND(GREATEST(0, v_loss.actual_loss_liters - v_loss.excess_loss_liters) * v_unit_cost, 0);
    v_excess_loss_amt := ROUND(GREATEST(0, v_loss.excess_loss_liters) * v_unit_cost, 0);
    IF v_normal_loss_amt <= 0 AND v_excess_loss_amt <= 0 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Khong co gia tri hao hut > 0 de hach toan!';
    END IF;

    IF v_normal_loss_amt > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'description', 'Hao hut xang dau trong dinh muc',
        'debit_account', '632',
        'credit_account', '1561',
        'amount', v_normal_loss_amt,
        'station_id', v_loss.station_id
      ));
    END IF;
    IF v_excess_loss_amt > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'description', 'Hao hut vuot dinh muc cho xu ly boi thuong',
        'debit_account', '1381',
        'credit_account', '1561',
        'amount', v_excess_loss_amt,
        'station_id', v_loss.station_id,
        'is_cit_deductible', FALSE,
        'tax_non_deductible_b4', TRUE
      ));
    END IF;

    v_voucher_res := public.post_voucher_rpc(jsonb_build_object(
      'voucher_type', 'NVK',
      'voucher_date', v_loss.log_date,
      'station_id', v_loss.station_id,
      'description', COALESCE(NULLIF(v_opt->>'description', ''), 'Hach toan hao hut do bon ngay ' || v_loss.log_date::TEXT),
      'is_auto', TRUE,
      'source_module', 'TANK_LOSS',
      'source_ref_id', v_loss.id::TEXT,
      'idempotency_key', NULLIF(TRIM(COALESCE(v_opt->>'idempotency_key', '')), ''),
      'lines', v_lines
    ));
    v_voucher_id := (v_voucher_res->>'voucher_id')::UUID;
    v_voucher_no := v_voucher_res->>'voucher_no';

    UPDATE public.tank_losses
       SET voucher_id = v_voucher_id,
           ledger_posted_at = NOW(),
           version = version + 1
     WHERE id = v_loss.id;

  ELSIF v_type = 'CASH_DEPOSIT' THEN
    SELECT * INTO v_dep
      FROM public.cash_deposits
     WHERE id = p_doc_id
       AND company_id = v_profile.company_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Khong tim thay phieu nop tien (%)!', p_doc_id;
    END IF;
    IF v_dep.status <> 'CONFIRMED' THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Phieu nop tien phai o trang thai CONFIRMED truoc khi ghi so!';
    END IF;
    IF v_dep.voucher_id IS NOT NULL THEN
      RAISE EXCEPTION 'ALREADY_POSTED: Phieu nop tien % da ghi so cai!', p_doc_id;
    END IF;

    SELECT * INTO v_station FROM public.stations WHERE id = v_dep.station_id;
    v_cash_acc := COALESCE(NULLIF(v_station.cash_account_code, ''), '1111-' || v_station.station_code);

    v_voucher_res := public.post_voucher_rpc(jsonb_build_object(
      'voucher_type', CASE WHEN v_dep.destination_type = 'BANK' THEN 'BC' ELSE 'PT' END,
      'voucher_date', v_dep.deposit_date,
      'station_id', v_dep.station_id,
      'is_internal_transfer', TRUE,
      'is_auto', TRUE,
      'source_module', 'CASH_DEPOSIT',
      'source_ref_id', v_dep.id::TEXT,
      'description', COALESCE(NULLIF(v_opt->>'description', ''), 'Chuyen tien ket tram ' || v_station.station_code || ' -> ' || v_dep.target_account_code),
      'idempotency_key', NULLIF(TRIM(COALESCE(v_opt->>'idempotency_key', '')), ''),
      'lines', jsonb_build_array(jsonb_build_object(
        'description', 'Nop tien ket tram ' || v_station.station_code,
        'debit_account', v_dep.target_account_code,
        'credit_account', v_cash_acc,
        'amount', COALESCE(v_dep.confirmed_amount, v_dep.amount),
        'station_id', v_dep.station_id
      ))
    ));
    v_voucher_id := (v_voucher_res->>'voucher_id')::UUID;
    v_voucher_no := v_voucher_res->>'voucher_no';

    UPDATE public.cash_deposits
       SET voucher_id = v_voucher_id,
           voucher_no = v_voucher_no,
           ledger_posted_at = NOW(),
           version = version + 1
     WHERE id = v_dep.id;

  ELSIF v_type = 'REQUEST' THEN
    SELECT * INTO v_req
      FROM public.requests
     WHERE id = p_doc_id
       AND company_id = v_profile.company_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Khong tim thay de nghi chi (%)!', p_doc_id;
    END IF;
    IF v_req.status NOT IN ('APPROVED', 'PAID') THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: De nghi chi % chua duoc phe duyet (APPROVED)!', v_req.request_code;
    END IF;
    IF v_req.disbursed_voucher_id IS NOT NULL THEN
      RAISE EXCEPTION 'ALREADY_POSTED: De nghi chi % da chi tien & ghi so cai!', v_req.request_code;
    END IF;

    v_voucher_res := public.post_voucher_rpc(jsonb_build_object(
      'voucher_type', COALESCE(NULLIF(v_opt->>'voucher_type', ''), 'PC'),
      'voucher_date', COALESCE(NULLIF(v_opt->>'voucher_date', '')::DATE, (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE),
      'station_id', v_req.station_id,
      'partner_id', v_req.partner_id,
      'is_auto', TRUE,
      'source_module', 'REQUEST',
      'source_ref_id', v_req.id::TEXT,
      'description', COALESCE(NULLIF(v_opt->>'description', ''), 'Chi tien theo de nghi ' || v_req.request_code || ': ' || v_req.title),
      'idempotency_key', NULLIF(TRIM(COALESCE(v_opt->>'idempotency_key', '')), ''),
      'lines', jsonb_build_array(jsonb_build_object(
        'description', v_req.title,
        'debit_account', COALESCE(NULLIF(v_opt->>'debit_account', ''), '6421'),
        'credit_account', COALESCE(NULLIF(v_opt->>'credit_account', ''), '1111-VP'),
        'amount', v_req.amount,
        'partner_id', v_req.partner_id,
        'station_id', v_req.station_id,
        'is_cit_deductible', v_req.is_tax_valid,
        'tax_non_deductible_b4', NOT v_req.is_tax_valid
      ))
    ));
    v_voucher_id := (v_voucher_res->>'voucher_id')::UUID;
    v_voucher_no := v_voucher_res->>'voucher_no';

    UPDATE public.requests
       SET disbursed_voucher_id = v_voucher_id,
           disbursed_voucher_no = v_voucher_no,
           status = 'PAID',
           ledger_posted_at = NOW(),
           version = version + 1
     WHERE id = v_req.id;
  ELSE
    RAISE EXCEPTION 'VALIDATION_ERROR: Loai chung tu van hanh (%) khong duoc ho tro!', v_type;
  END IF;

  RETURN jsonb_build_object(
    'success', TRUE,
    'doc_type', v_type,
    'doc_id', p_doc_id,
    'voucher_id', v_voucher_id,
    'voucher_no', v_voucher_no
  );
END;
$$;

REVOKE ALL ON FUNCTION public.post_operational_doc_to_ledger_rpc(TEXT, UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_operational_doc_to_ledger_rpc(TEXT, UUID, JSONB) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4.9 create_and_post_bcc_settlement_rpc: Quyet toan BCC bac san luong lit
--     - Gom lit thuc te tu shift_logs theo nhom (purpose_type, fuel_category_id)
--       uu tien nhom khop cu the nhat, khong dem trung
--     - Chay dung PROGRESSIVE hoac FLAT_SLAB [min_liters, max_liters) tren tung nhom
--     - Phan biet DEDUCT_IN_RECONCILIATION (can tru TK 1388/3388) vs ACTUAL_REIMBURSEMENT
--     - Dinh khoan dung 4 tieu khoan TT99 tu bcc_contracts
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_and_post_bcc_settlement_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_idem TEXT;
  v_existing RECORD;
  v_contract_id UUID;
  v_contract RECORD;
  v_period_from DATE;
  v_period_to DATE;
  v_tier_mode TEXT;
  v_exp_mode TEXT;
  v_vat_rate NUMERIC(6,2);
  v_minutes_photo TEXT;
  v_settlement_code TEXT;

  v_grp RECORD;
  v_tier RECORD;
  v_slice NUMERIC(18,3);
  v_tier_amt NUMERIC(18,2);
  v_group_amt NUMERIC(18,2);
  v_group_tiers JSONB;
  v_tier_breakdown JSONB := '[]'::JSONB;
  v_total_liters NUMERIC(18,3) := 0;
  v_shared_revenue NUMERIC(18,2) := 0;

  v_exp_items JSONB := '[]'::JSONB;
  v_exp_item JSONB;
  v_exp_total NUMERIC(18,2) := 0;
  v_vat_amount NUMERIC(18,2) := 0;
  v_net_settlement NUMERIC(18,2) := 0;

  v_lines JSONB := '[]'::JSONB;
  v_voucher_res JSONB;
  v_voucher_id UUID;
  v_voucher_no TEXT;
  v_settlement_id UUID;
  v_tier_count INT;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc lap quyet toan BCC!';
  END IF;

  v_idem := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
  IF v_idem IS NOT NULL THEN
    SELECT id, settlement_code, voucher_id, total_liters, shared_revenue_amount, net_settlement_amount
      INTO v_existing
      FROM public.bcc_settlements
     WHERE company_id = v_profile.company_id
       AND idempotency_key = v_idem;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', TRUE,
        'settlement_id', v_existing.id,
        'settlement_code', v_existing.settlement_code,
        'voucher_id', v_existing.voucher_id,
        'total_liters', v_existing.total_liters,
        'shared_revenue_amount', v_existing.shared_revenue_amount,
        'net_settlement_amount', v_existing.net_settlement_amount
      );
    END IF;
  END IF;

  v_contract_id := NULLIF(TRIM(COALESCE(p_payload->>'contract_id', '')), '')::UUID;
  v_period_from := NULLIF(TRIM(COALESCE(p_payload->>'period_from', '')), '')::DATE;
  v_period_to := NULLIF(TRIM(COALESCE(p_payload->>'period_to', '')), '')::DATE;

  IF v_contract_id IS NULL OR v_period_from IS NULL OR v_period_to IS NULL OR v_period_to < v_period_from THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Thieu contract_id hoac ky quyet toan (period_from <= period_to) khong hop le!';
  END IF;

  SELECT * INTO v_contract
    FROM public.bcc_contracts
   WHERE id = v_contract_id
     AND company_id = v_profile.company_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay Hop dong BCC (%)!', v_contract_id;
  END IF;

  v_minutes_photo := NULLIF(TRIM(COALESCE(p_payload->>'minutes_photo_path', '')), '');
  IF NOT public.is_safe_storage_path(v_minutes_photo) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: minutes_photo_path khong duoc chua data: hoac blob:!';
  END IF;

  PERFORM public.assert_date_not_period_locked(v_profile.company_id, v_period_to, 'quyet toan BCC');

  SELECT COUNT(*) INTO v_tier_count
    FROM public.bcc_volume_tiers
   WHERE contract_id = v_contract.id
     AND is_active = TRUE;
  IF v_tier_count = 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Hop dong BCC % chua cau hinh bac san luong lit!', v_contract.contract_no;
  END IF;

  v_tier_mode := UPPER(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'tier_calc_mode', '')), ''), v_contract.tier_calc_mode));
  v_exp_mode := UPPER(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'expense_allocation_mode', '')), ''), v_contract.expense_allocation_mode));
  v_vat_rate := COALESCE((p_payload->>'vat_rate')::NUMERIC, 10);

  -- Gom san luong thuc te tu shift_logs theo nhom (purpose_type, fuel_category_id)
  -- Moi dong doc voi duoc gan vao nhom bac cu the nhat (tranh dem trung giua ALL va nhom rieng)
  FOR v_grp IN
    WITH raw_readings AS (
      SELECT
        COALESCE(
          NULLIF(UPPER(TRIM(COALESCE(nr->>'purpose_type', ''))), ''),
          CASE WHEN COALESCE(pn.is_internal, FALSE) THEN 'INTERNAL' ELSE 'RETAIL' END
        ) AS reading_purpose,
        COALESCE(
          NULLIF(TRIM(COALESCE(nr->>'fuel_category_id', '')), '')::UUID,
          tk.fuel_category_id
        ) AS reading_fuel_id,
        GREATEST(
          0,
          COALESCE(
            (nr->>'sold_liters')::NUMERIC,
            (nr->>'liters')::NUMERIC,
            CASE
              WHEN (nr->>'elec_close') IS NOT NULL AND (nr->>'elec_open') IS NOT NULL THEN
                CASE
                  WHEN (nr->>'elec_close')::NUMERIC >= (nr->>'elec_open')::NUMERIC
                    THEN ((nr->>'elec_close')::NUMERIC - (nr->>'elec_open')::NUMERIC)
                  ELSE (COALESCE(pn.meter_max_value, 1000000) - (nr->>'elec_open')::NUMERIC + (nr->>'elec_close')::NUMERIC)
                END
                - COALESCE((nr->>'venting_liters')::NUMERIC, 0)
                - COALESCE((nr->>'calibration_return_liters')::NUMERIC, 0)
              ELSE 0
            END
          )
        ) AS sold_liters
      FROM public.shift_logs sl
      CROSS JOIN LATERAL jsonb_array_elements(sl.nozzle_readings) AS nr
      LEFT JOIN public.pump_nozzles pn
        ON pn.id = NULLIF(TRIM(COALESCE(nr->>'nozzle_id', '')), '')::UUID
       AND pn.company_id = sl.company_id
      LEFT JOIN public.tanks tk
        ON tk.id = COALESCE(NULLIF(TRIM(COALESCE(nr->>'tank_id', '')), '')::UUID, pn.tank_id)
       AND tk.company_id = sl.company_id
      WHERE sl.company_id = v_profile.company_id
        AND sl.station_id = v_contract.station_id
        AND sl.shift_date BETWEEN v_period_from AND v_period_to
        AND sl.status <> 'DRAFT'
    ),
    tier_groups AS (
      SELECT DISTINCT purpose_type, fuel_category_id
        FROM public.bcc_volume_tiers
       WHERE contract_id = v_contract.id
         AND is_active = TRUE
    ),
    matched_readings AS (
      SELECT
        tg.purpose_type AS grp_purpose,
        tg.fuel_category_id AS grp_fuel_id,
        rr.sold_liters
      FROM raw_readings rr
      JOIN LATERAL (
        SELECT g.purpose_type, g.fuel_category_id
          FROM tier_groups g
         WHERE (g.purpose_type = rr.reading_purpose OR g.purpose_type = 'ALL')
           AND (g.fuel_category_id IS NULL OR g.fuel_category_id = rr.reading_fuel_id)
         ORDER BY
           (CASE WHEN g.purpose_type = rr.reading_purpose THEN 0 ELSE 1 END),
           (CASE WHEN g.fuel_category_id IS NOT NULL THEN 0 ELSE 1 END)
         LIMIT 1
      ) tg ON TRUE
    )
    SELECT
      tg.purpose_type,
      tg.fuel_category_id,
      COALESCE(fc.item_code, 'ALL') AS fuel_item_code,
      ROUND(COALESCE(SUM(mr.sold_liters), 0), 3) AS group_liters
    FROM tier_groups tg
    LEFT JOIN matched_readings mr
      ON mr.grp_purpose = tg.purpose_type
     AND COALESCE(mr.grp_fuel_id, '00000000-0000-0000-0000-000000000000'::UUID)
       = COALESCE(tg.fuel_category_id, '00000000-0000-0000-0000-000000000000'::UUID)
    LEFT JOIN public.fuel_categories fc
      ON fc.id = tg.fuel_category_id
    GROUP BY tg.purpose_type, tg.fuel_category_id, fc.item_code
    ORDER BY tg.purpose_type, COALESCE(fc.item_code, 'ALL')
  LOOP
    v_group_amt := 0;
    v_group_tiers := '[]'::JSONB;

    IF v_grp.group_liters > 0 THEN
      IF v_tier_mode = 'PROGRESSIVE' THEN
        FOR v_tier IN
          SELECT *
            FROM public.bcc_volume_tiers
           WHERE contract_id = v_contract.id
             AND is_active = TRUE
             AND purpose_type = v_grp.purpose_type
             AND COALESCE(fuel_category_id, '00000000-0000-0000-0000-000000000000'::UUID)
               = COALESCE(v_grp.fuel_category_id, '00000000-0000-0000-0000-000000000000'::UUID)
           ORDER BY tier_order ASC, min_liters ASC
        LOOP
          v_slice := GREATEST(
            0,
            LEAST(v_grp.group_liters, COALESCE(v_tier.max_liters, v_grp.group_liters)) - v_tier.min_liters
          );
          IF v_slice > 0 THEN
            v_tier_amt := ROUND(v_slice * v_tier.rate_vnd_per_liter, 0);
            v_group_amt := v_group_amt + v_tier_amt;
            v_group_tiers := v_group_tiers || jsonb_build_array(jsonb_build_object(
              'tier_order', v_tier.tier_order,
              'min_liters', v_tier.min_liters,
              'max_liters', v_tier.max_liters,
              'liters_in_tier', v_slice,
              'rate_vnd_per_liter', v_tier.rate_vnd_per_liter,
              'amount', v_tier_amt
            ));
          END IF;
        END LOOP;
      ELSE
        -- FLAT_SLAB: ap 1 don gia bac cho toan bo san luong cua nhom theo khoang nua mo [min_liters, max_liters)
        SELECT * INTO v_tier
          FROM public.bcc_volume_tiers
         WHERE contract_id = v_contract.id
           AND is_active = TRUE
           AND purpose_type = v_grp.purpose_type
           AND COALESCE(fuel_category_id, '00000000-0000-0000-0000-000000000000'::UUID)
             = COALESCE(v_grp.fuel_category_id, '00000000-0000-0000-0000-000000000000'::UUID)
           AND v_grp.group_liters >= min_liters
           AND (max_liters IS NULL OR v_grp.group_liters < max_liters)
         ORDER BY tier_order DESC, min_liters DESC
         LIMIT 1;

        IF NOT FOUND THEN
          SELECT * INTO v_tier
            FROM public.bcc_volume_tiers
           WHERE contract_id = v_contract.id
             AND is_active = TRUE
             AND purpose_type = v_grp.purpose_type
             AND COALESCE(fuel_category_id, '00000000-0000-0000-0000-000000000000'::UUID)
               = COALESCE(v_grp.fuel_category_id, '00000000-0000-0000-0000-000000000000'::UUID)
           ORDER BY tier_order DESC, min_liters DESC
           LIMIT 1;
        END IF;

        IF FOUND THEN
          v_tier_amt := ROUND(v_grp.group_liters * v_tier.rate_vnd_per_liter, 0);
          v_group_amt := v_tier_amt;
          v_group_tiers := jsonb_build_array(jsonb_build_object(
            'tier_order', v_tier.tier_order,
            'min_liters', v_tier.min_liters,
            'max_liters', v_tier.max_liters,
            'liters_in_tier', v_grp.group_liters,
            'rate_vnd_per_liter', v_tier.rate_vnd_per_liter,
            'amount', v_tier_amt
          ));
        END IF;
      END IF;
    END IF;

    v_total_liters := v_total_liters + v_grp.group_liters;
    v_shared_revenue := v_shared_revenue + v_group_amt;
    v_tier_breakdown := v_tier_breakdown || jsonb_build_array(jsonb_build_object(
      'purpose_type', v_grp.purpose_type,
      'fuel_category_id', v_grp.fuel_category_id,
      'fuel_item_code', v_grp.fuel_item_code,
      'group_liters', v_grp.group_liters,
      'group_amount', v_group_amt,
      'tiers', v_group_tiers
    ));
  END LOOP;

  IF v_total_liters <= 0 OR v_shared_revenue <= 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Khong co san luong ban hang hop le trong ky %..% de quyet toan BCC!',
      v_period_from, v_period_to;
  END IF;

  -- Tong hop chi phi khoan nhan tu doi tac
  IF jsonb_typeof(p_payload->'received_expense_items') = 'array' THEN
    v_exp_items := p_payload->'received_expense_items';
    FOR v_exp_item IN SELECT * FROM jsonb_array_elements(v_exp_items) LOOP
      v_exp_total := v_exp_total + ROUND(GREATEST(0, COALESCE((v_exp_item->>'amount')::NUMERIC, 0)), 0);
    END LOOP;
  END IF;

  v_vat_amount := ROUND(v_shared_revenue * v_vat_rate / 100.0, 0);

  IF v_exp_mode = 'DEDUCT_IN_RECONCILIATION' THEN
    v_net_settlement := v_shared_revenue + v_vat_amount - v_exp_total;
  ELSE
    v_net_settlement := v_shared_revenue + v_vat_amount;
  END IF;

  -- Lap but toan tren dung 4 tieu khoan TT99 tu bcc_contracts
  v_lines := jsonb_build_array(jsonb_build_object(
    'description', 'Doanh thu chia se BCC ky ' || v_period_from::TEXT || ' den ' || v_period_to::TEXT || ' (' || v_tier_mode || ')',
    'debit_account', v_contract.partner_clearing_account_code,
    'credit_account', v_contract.revenue_account_code,
    'amount', v_shared_revenue,
    'partner_id', v_contract.partner_id,
    'station_id', v_contract.station_id
  ));

  IF v_vat_amount > 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'description', 'Thue GTGT dau ra chia se BCC',
      'debit_account', v_contract.partner_clearing_account_code,
      'credit_account', v_contract.tax_account_code,
      'amount', v_vat_amount,
      'partner_id', v_contract.partner_id,
      'station_id', v_contract.station_id
    ));
  END IF;

  IF v_exp_total > 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'description', 'Chi phi phan bo / khoan BCC (' || v_exp_mode || ')',
      'debit_account', v_contract.received_expense_account_code,
      'credit_account', CASE
        WHEN v_exp_mode = 'DEDUCT_IN_RECONCILIATION' THEN v_contract.partner_clearing_account_code
        ELSE COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'expense_offset_account', '')), ''), '331')
      END,
      'amount', v_exp_total,
      'partner_id', v_contract.partner_id,
      'station_id', v_contract.station_id
    ));
  END IF;

  v_settlement_code := public.next_voucher_no_tx(v_profile.company_id, 'BCC', v_period_to);

  v_voucher_res := public.post_voucher_rpc(jsonb_build_object(
    'voucher_type', 'BCC',
    'voucher_date', v_period_to,
    'station_id', v_contract.station_id,
    'partner_id', v_contract.partner_id,
    'description', 'Quyet toan BCC ' || v_contract.contract_no || ' (' || v_period_from::TEXT || ' - ' || v_period_to::TEXT || ')',
    'is_auto', TRUE,
    'source_module', 'BCC_SETTLEMENT',
    'source_ref_id', v_settlement_code,
    'attachment_paths', CASE WHEN v_minutes_photo IS NOT NULL THEN jsonb_build_array(v_minutes_photo) ELSE '[]'::JSONB END,
    'idempotency_key', CASE WHEN v_idem IS NOT NULL THEN v_idem || ':voucher' ELSE NULL END,
    'lines', v_lines
  ));
  v_voucher_id := (v_voucher_res->>'voucher_id')::UUID;
  v_voucher_no := v_voucher_res->>'voucher_no';

  INSERT INTO public.bcc_settlements (
    company_id, contract_id, station_id, partner_id, settlement_code,
    period_from, period_to, tier_calc_mode, expense_allocation_mode,
    total_liters, tier_breakdown, shared_revenue_amount,
    received_expense_items, received_expense_total,
    vat_rate, vat_amount, net_settlement_amount,
    minutes_photo_path, status, voucher_id, note, created_by, idempotency_key
  )
  VALUES (
    v_profile.company_id, v_contract.id, v_contract.station_id, v_contract.partner_id, v_settlement_code,
    v_period_from, v_period_to, v_tier_mode, v_exp_mode,
    v_total_liters, v_tier_breakdown, v_shared_revenue,
    v_exp_items, v_exp_total,
    v_vat_rate, v_vat_amount, v_net_settlement,
    v_minutes_photo, 'POSTED', v_voucher_id,
    NULLIF(TRIM(COALESCE(p_payload->>'note', '')), ''),
    v_uid, v_idem
  )
  RETURNING id INTO v_settlement_id;

  RETURN jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'settlement_id', v_settlement_id,
    'settlement_code', v_settlement_code,
    'voucher_id', v_voucher_id,
    'voucher_no', v_voucher_no,
    'tier_calc_mode', v_tier_mode,
    'expense_allocation_mode', v_exp_mode,
    'total_liters', v_total_liters,
    'shared_revenue_amount', v_shared_revenue,
    'received_expense_total', v_exp_total,
    'vat_amount', v_vat_amount,
    'net_settlement_amount', v_net_settlement,
    'tier_breakdown', v_tier_breakdown
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_and_post_bcc_settlement_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_and_post_bcc_settlement_rpc(JSONB) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4.10 get_trial_balance_and_tax_summary_rpc:
--      - Bang CDPS toan lich su truc tiep tren Postgres (khong bi lech phan trang)
--      - To khai 01/GTGT dau vao chia Nhom 1-4 (LOAI TRU Nhom 5 va HD bi huy/dao)
--      - To khai 01/GTGT dau ra CHONG DEM KEP (sales_invoices + gdt MATCHED_M16; KHONG cong gdt POSTED)
--      - Tong hop chi phi khong duoc tru TNDN chi tieu B4
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_trial_balance_and_tax_summary_rpc(
  p_period_from DATE,
  p_period_to DATE,
  p_station_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_tb JSONB;
  v_in_groups JSONB;
  v_in_g5 RECORD;
  v_in_totals RECORD;
  v_out_sales RECORD;
  v_out_m16 RECORD;
  v_cit_b4 NUMERIC(18,2);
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc xem CDPS va bao cao thue!';
  END IF;

  IF p_period_from IS NULL OR p_period_to IS NULL OR p_period_to < p_period_from THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Ky bao cao (p_period_from <= p_period_to) khong hop le!';
  END IF;

  -- 1. Bang Can Doi Phat Sinh (CDPS) tren toan bo voucher POSTED den p_period_to
  WITH posted_legs AS (
    SELECT vl.debit_account AS account_code, v.voucher_date, vl.debit_amount AS dr, 0::NUMERIC(18,2) AS cr
      FROM public.voucher_lines vl
      JOIN public.vouchers v ON v.id = vl.voucher_id
     WHERE v.company_id = v_profile.company_id
       AND v.status = 'POSTED'
       AND v.voucher_date <= p_period_to
       AND (p_station_id IS NULL OR vl.station_id = p_station_id)
    UNION ALL
    SELECT vl.credit_account AS account_code, v.voucher_date, 0::NUMERIC(18,2) AS dr, vl.credit_amount AS cr
      FROM public.voucher_lines vl
      JOIN public.vouchers v ON v.id = vl.voucher_id
     WHERE v.company_id = v_profile.company_id
       AND v.status = 'POSTED'
       AND v.voucher_date <= p_period_to
       AND (p_station_id IS NULL OR vl.station_id = p_station_id)
  ),
  agg AS (
    SELECT
      account_code,
      SUM(CASE WHEN voucher_date < p_period_from THEN dr ELSE 0 END) AS raw_open_dr,
      SUM(CASE WHEN voucher_date < p_period_from THEN cr ELSE 0 END) AS raw_open_cr,
      SUM(CASE WHEN voucher_date BETWEEN p_period_from AND p_period_to THEN dr ELSE 0 END) AS period_dr,
      SUM(CASE WHEN voucher_date BETWEEN p_period_from AND p_period_to THEN cr ELSE 0 END) AS period_cr
    FROM posted_legs
    GROUP BY account_code
  ),
  bal AS (
    SELECT
      a.account_code,
      COALESCE(coa.account_name, a.account_code) AS account_name,
      GREATEST(0, a.raw_open_dr - a.raw_open_cr) AS opening_debit,
      GREATEST(0, a.raw_open_cr - a.raw_open_dr) AS opening_credit,
      a.period_dr AS period_debit,
      a.period_cr AS period_credit,
      GREATEST(0, (a.raw_open_dr + a.period_dr) - (a.raw_open_cr + a.period_cr)) AS closing_debit,
      GREATEST(0, (a.raw_open_cr + a.period_cr) - (a.raw_open_dr + a.period_dr)) AS closing_credit
    FROM agg a
    LEFT JOIN public.chart_of_accounts coa
      ON coa.company_id = v_profile.company_id
     AND coa.account_code = a.account_code
    ORDER BY a.account_code
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(bal)), '[]'::JSONB) INTO v_tb FROM bal;

  -- 2. To khai 01/GTGT Dau vao (chi Nhom 1..4; LOAI TRU Nhom 5 va HD REVERSED/CANCELLED/REPLACED)
  WITH valid_in AS (
    SELECT pi.*
      FROM public.purchase_invoices pi
      LEFT JOIN public.gdt_invoices g ON g.id = pi.gdt_invoice_id
     WHERE pi.company_id = v_profile.company_id
       AND pi.invoice_date BETWEEN p_period_from AND p_period_to
       AND pi.status NOT IN ('DRAFT', 'REVERSED', 'VOIDED')
       AND (p_station_id IS NULL OR pi.station_id = p_station_id)
       AND (g.id IS NULL OR g.tct_status NOT IN ('CANCELLED', 'REPLACED'))
  )
  SELECT COALESCE(jsonb_object_agg('group_' || vat_group::TEXT, grp_obj), '{}'::JSONB)
    INTO v_in_groups
    FROM (
      SELECT
        vat_group,
        jsonb_build_object(
          'count', COUNT(*),
          'net_amount', COALESCE(SUM(subtotal_amount + env_tax_amount), 0),
          'vat_amount', COALESCE(SUM(vat_amount), 0),
          'deductible_vat', CASE WHEN vat_group IN (1, 3, 4) THEN COALESCE(SUM(vat_amount), 0) ELSE 0 END
        ) AS grp_obj
      FROM valid_in
      WHERE vat_group IN (1, 2, 3, 4)
      GROUP BY vat_group
    ) s;

  SELECT
    COUNT(*) AS cnt,
    COALESCE(SUM(subtotal_amount + env_tax_amount), 0) AS net_amount,
    COALESCE(SUM(vat_amount), 0) AS vat_amount,
    COALESCE(SUM(CASE WHEN vat_group IN (1, 3, 4) THEN vat_amount ELSE 0 END), 0) AS deductible_vat
    INTO v_in_totals
    FROM public.purchase_invoices pi
    LEFT JOIN public.gdt_invoices g ON g.id = pi.gdt_invoice_id
   WHERE pi.company_id = v_profile.company_id
     AND pi.invoice_date BETWEEN p_period_from AND p_period_to
     AND pi.status NOT IN ('DRAFT', 'REVERSED', 'VOIDED')
     AND (p_station_id IS NULL OR pi.station_id = p_station_id)
     AND (g.id IS NULL OR g.tct_status NOT IN ('CANCELLED', 'REPLACED'))
     AND pi.vat_group IN (1, 2, 3, 4);

  SELECT
    COUNT(*) AS cnt,
    COALESCE(SUM(total_amount), 0) AS total_amount
    INTO v_in_g5
    FROM public.purchase_invoices pi
    LEFT JOIN public.gdt_invoices g ON g.id = pi.gdt_invoice_id
   WHERE pi.company_id = v_profile.company_id
     AND pi.invoice_date BETWEEN p_period_from AND p_period_to
     AND pi.status NOT IN ('DRAFT', 'REVERSED', 'VOIDED')
     AND (p_station_id IS NULL OR pi.station_id = p_station_id)
     AND (g.id IS NULL OR g.tct_status NOT IN ('CANCELLED', 'REPLACED'))
     AND pi.vat_group = 5;

  -- 3. To khai 01/GTGT Dau ra — CHONG DEM KEP (2 nguon roi nhau hoan toan):
  --    (a) sales_invoices active (bao gom HD B2B da hach toan tu gdt POSTED + HD lap tay)
  --    (b) gdt_invoices OUTBOUND chi MATCHED_M16 (KHONG cong gdt POSTED!)
  SELECT
    COUNT(*) AS cnt,
    COALESCE(SUM(si.subtotal_amount + si.env_tax_amount), 0) AS net_amount,
    COALESCE(SUM(si.vat_amount), 0) AS vat_amount,
    COALESCE(SUM(si.total_amount), 0) AS total_amount
    INTO v_out_sales
    FROM public.sales_invoices si
    LEFT JOIN public.gdt_invoices g ON g.id = si.gdt_invoice_id
   WHERE si.company_id = v_profile.company_id
     AND si.invoice_date BETWEEN p_period_from AND p_period_to
     AND si.status NOT IN ('DRAFT', 'REVERSED', 'VOIDED')
     AND (p_station_id IS NULL OR si.station_id = p_station_id)
     AND (g.id IS NULL OR g.tct_status NOT IN ('CANCELLED', 'REPLACED'));

  SELECT
    COUNT(*) AS cnt,
    COALESCE(SUM(g.total_before_tax + g.env_tax_amount), 0) AS net_amount,
    COALESCE(SUM(g.total_tax), 0) AS vat_amount,
    COALESCE(SUM(g.total_amount), 0) AS total_amount
    INTO v_out_m16
    FROM public.gdt_invoices g
   WHERE g.company_id = v_profile.company_id
     AND g.direction = 'OUTBOUND'
     AND g.invoice_date BETWEEN p_period_from AND p_period_to
     AND g.accounting_status = 'MATCHED_M16'
     AND g.linked_sales_invoice_id IS NULL
     AND g.tct_status NOT IN ('CANCELLED', 'REPLACED')
     AND (p_station_id IS NULL OR g.station_id = p_station_id);

  -- 4. Chi phi khong duoc tru thue TNDN (Chi tieu B4)
  SELECT COALESCE(SUM(
    CASE
      WHEN vl.debit_account ~ '^(6|8)' THEN vl.debit_amount
      WHEN vl.credit_account ~ '^(6|8)' THEN -vl.credit_amount
      ELSE 0
    END
  ), 0)
    INTO v_cit_b4
    FROM public.voucher_lines vl
    JOIN public.vouchers v ON v.id = vl.voucher_id
   WHERE v.company_id = v_profile.company_id
     AND v.status = 'POSTED'
     AND v.voucher_date BETWEEN p_period_from AND p_period_to
     AND (p_station_id IS NULL OR vl.station_id = p_station_id)
     AND (vl.is_cit_deductible = FALSE OR vl.tax_non_deductible_b4 = TRUE);

  RETURN jsonb_build_object(
    'period_from', p_period_from,
    'period_to', p_period_to,
    'station_id', p_station_id,
    'trial_balance', v_tb,
    'vat_01gtgt', jsonb_build_object(
      'inbound', jsonb_build_object(
        'count', COALESCE(v_in_totals.cnt, 0),
        'net_amount', COALESCE(v_in_totals.net_amount, 0),
        'vat_amount', COALESCE(v_in_totals.vat_amount, 0),
        'deductible_vat', COALESCE(v_in_totals.deductible_vat, 0),
        'groups', v_in_groups,
        'excluded_group_5_count', COALESCE(v_in_g5.cnt, 0),
        'excluded_group_5_amount', COALESCE(v_in_g5.total_amount, 0)
      ),
      'outbound', jsonb_build_object(
        'sales_invoices_count', COALESCE(v_out_sales.cnt, 0),
        'matched_m16_count', COALESCE(v_out_m16.cnt, 0),
        'total_count', COALESCE(v_out_sales.cnt, 0) + COALESCE(v_out_m16.cnt, 0),
        'net_amount', COALESCE(v_out_sales.net_amount, 0) + COALESCE(v_out_m16.net_amount, 0),
        'vat_amount', COALESCE(v_out_sales.vat_amount, 0) + COALESCE(v_out_m16.vat_amount, 0),
        'total_amount', COALESCE(v_out_sales.total_amount, 0) + COALESCE(v_out_m16.total_amount, 0)
      )
    ),
    'cit_b4_non_deductible', GREATEST(0, COALESCE(v_cit_b4, 0))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_trial_balance_and_tax_summary_rpc(DATE, DATE, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_trial_balance_and_tax_summary_rpc(DATE, DATE, UUID) TO authenticated;

-- =============================================================================
-- 5. RLS ENABLE + FORCE, REVOKE anon & HARD DELETE, POLICIES FAIL-CLOSED
-- =============================================================================

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'gdt_invoices', 'daily_reconciliations', 'credit_transactions',
    'fixed_assets', 'prepaid_tools', 'b09_notes', 'bcc_settlements'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon;', t);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO authenticated;', t);
      EXECUTE format('REVOKE DELETE, TRUNCATE ON TABLE public.%I FROM authenticated;', t);
    END IF;
  END LOOP;
END $$;

-- 5.1 gdt_invoices: chi DIRECTOR / ACCOUNTANT
DROP POLICY IF EXISTS gdt_invoices_admin_select ON public.gdt_invoices;
DROP POLICY IF EXISTS gdt_invoices_admin_insert ON public.gdt_invoices;
DROP POLICY IF EXISTS gdt_invoices_admin_update ON public.gdt_invoices;

CREATE POLICY gdt_invoices_admin_select ON public.gdt_invoices
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY gdt_invoices_admin_insert ON public.gdt_invoices
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY gdt_invoices_admin_update ON public.gdt_invoices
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

-- 5.2 daily_reconciliations: DIRECTOR/ACCOUNTANT full, STATION_MGR chi doc tram duoc gan
DROP POLICY IF EXISTS daily_reconciliations_select ON public.daily_reconciliations;
DROP POLICY IF EXISTS daily_reconciliations_write ON public.daily_reconciliations;

CREATE POLICY daily_reconciliations_select ON public.daily_reconciliations
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY daily_reconciliations_write ON public.daily_reconciliations
FOR ALL TO authenticated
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

-- 5.3 credit_transactions: DIRECTOR/ACCOUNTANT full, STATION_MGR/SALES chi doc tram duoc gan
DROP POLICY IF EXISTS credit_transactions_select ON public.credit_transactions;
DROP POLICY IF EXISTS credit_transactions_insert ON public.credit_transactions;
DROP POLICY IF EXISTS credit_transactions_update ON public.credit_transactions;

CREATE POLICY credit_transactions_select ON public.credit_transactions
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY credit_transactions_insert ON public.credit_transactions
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY credit_transactions_update ON public.credit_transactions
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

-- 5.4 fixed_assets, prepaid_tools, b09_notes, bcc_settlements: chi DIRECTOR / ACCOUNTANT
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['fixed_assets', 'prepaid_tools', 'b09_notes', 'bcc_settlements']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I_admin_select ON public.%I;', t, t);
    EXECUTE format('DROP POLICY IF EXISTS %I_admin_insert ON public.%I;', t, t);
    EXECUTE format('DROP POLICY IF EXISTS %I_admin_update ON public.%I;', t, t);

    EXECUTE format(
      'CREATE POLICY %I_admin_select ON public.%I FOR SELECT TO authenticated USING (public.current_user_is_active() AND company_id = public.current_user_company_id() AND public.current_user_role_code() IN (''DIRECTOR'', ''ACCOUNTANT''));',
      t, t
    );
    EXECUTE format(
      'CREATE POLICY %I_admin_insert ON public.%I FOR INSERT TO authenticated WITH CHECK (public.current_user_is_active() AND company_id = public.current_user_company_id() AND public.current_user_role_code() IN (''DIRECTOR'', ''ACCOUNTANT''));',
      t, t
    );
    EXECUTE format(
      'CREATE POLICY %I_admin_update ON public.%I FOR UPDATE TO authenticated USING (public.current_user_is_active() AND company_id = public.current_user_company_id() AND public.current_user_role_code() IN (''DIRECTOR'', ''ACCOUNTANT'')) WITH CHECK (public.current_user_is_active() AND company_id = public.current_user_company_id() AND public.current_user_role_code() IN (''DIRECTOR'', ''ACCOUNTANT''));',
      t, t
    );
  END LOOP;
END $$;

-- =============================================================================
-- 6. REALTIME PUBLICATION (IDEMPOTENT, AN TOAN VOI pg_publication_tables)
-- =============================================================================

DO $$
DECLARE
  t TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH t IN ARRAY ARRAY[
      'gdt_invoices', 'purchase_invoices', 'sales_invoices',
      'daily_reconciliations', 'credit_transactions', 'vouchers', 'bcc_settlements'
    ]
    LOOP
      IF NOT EXISTS (
        SELECT 1
          FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime'
           AND schemaname = 'public'
           AND tablename = t
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', t);
      END IF;
    END LOOP;
  END IF;
END $$;
