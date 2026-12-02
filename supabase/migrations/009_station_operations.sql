-- =============================================================================
-- MIGRATION 009: VAN HANH TRAM HANG NGAY (DOT 3A) — SINGLE SOURCE OF TRUTH
-- ERP Xang Dau Ha Son Petro (Chuan TT99/2025/TT-BTC + Multi-Company + Fail-Closed)
--
-- Pham vi:
--   1. Helper chong Base64 / blob: (is_safe_storage_path, is_safe_storage_paths)
--      va helper khoa ky ke toan GMT+7 (assert_date_not_period_locked)
--   2. Hoan thien 3 bang co san: public.shift_logs, public.tank_losses, public.requests
--      (giu nguyen public.approval_requests de tuong thich nguoc, khong ghi moi)
--   3. Tao moi 3 bang 3NF: public.tank_deliveries, public.cash_deposits, public.cash_count_logs
--   4. 9 RPC nguyen tu (SECURITY DEFINER, SET search_path = public, auth, pg_temp):
--      - submit_shift_m16_rpc (rollover guard, tru ca CPNB, giu ton am, cash_deposits PENDING)
--      - record_tank_loss_rpc (bao toan 0, KHONG ghi de tanks.current_book_liters)
--      - record_tank_delivery_rpc (don dong / mang items, cong nguyen tu tanks.current_book_liters)
--      - create_request_rpc (so phieu don dieu qua next_voucher_no_tx)
--      - approve_request_rpc (Maker-Checker, DIRECTOR duyet thang PENDING/CHECKED, append approvals)
--      - submit_cash_deposit_rpc
--      - confirm_cash_deposit_rpc (cong don SUM nhieu phieu nop cung ca, dong bo bank_deposit_status)
--      - record_cash_count_rpc (chan STATION_MGR kiem ke 1111-VP)
--      - get_station_safe_cash_summary_rpc (tinh so du ket toan thoi gian, chong tru trung)
--   5. RLS ENABLE + FORCE, REVOKE anon/DELETE, Storage erp-attachments DELETE 10 phut, Realtime 6 bang
-- =============================================================================

-- =============================================================================
-- 1. HELPERS DUNG CHUNG: CHONG BASE64/BLOB & KIEM TRA KHOA KY KE TOAN
-- =============================================================================

CREATE OR REPLACE FUNCTION public.is_safe_storage_path(p_path TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT
    p_path IS NULL
    OR (
      TRIM(p_path) <> ''
      AND p_path NOT ILIKE 'data:%'
      AND p_path NOT ILIKE 'blob:%'
      AND p_path NOT LIKE '%..%'
    );
$$;

CREATE OR REPLACE FUNCTION public.is_safe_storage_paths(p_paths TEXT[])
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT
    p_paths IS NULL
    OR NOT EXISTS (
      SELECT 1
        FROM UNNEST(p_paths) AS elem
       WHERE elem IS NULL
          OR TRIM(elem) = ''
          OR elem ILIKE 'data:%'
          OR elem ILIKE 'blob:%'
          OR elem LIKE '%..%'
    );
$$;

CREATE OR REPLACE FUNCTION public.assert_date_not_period_locked(
  p_company_id UUID,
  p_doc_date DATE,
  p_doc_label TEXT DEFAULT 'chung tu'
)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_lock_period DATE;
  v_lock_cfg DATE;
  v_effective_lock DATE;
BEGIN
  IF p_company_id IS NULL OR p_doc_date IS NULL THEN
    RETURN;
  END IF;

  SELECT MAX(lock_date) INTO v_lock_period
    FROM public.period_locks
   WHERE company_id = p_company_id
     AND is_active = TRUE;

  SELECT accounting_lock_date INTO v_lock_cfg
    FROM public.system_configs
   WHERE company_id = p_company_id
   LIMIT 1;

  v_effective_lock := GREATEST(v_lock_period, v_lock_cfg);

  IF v_effective_lock IS NOT NULL AND p_doc_date <= v_effective_lock THEN
    RAISE EXCEPTION 'PERIOD_LOCKED: Ngay % cua % <= ngay khoa so ke toan (%). Khong the ghi nhan!',
      p_doc_date, COALESCE(p_doc_label, 'chung tu'), v_effective_lock;
  END IF;
END;
$$;

-- Dam bao UNIQUE (company_id, id) tren stations & UNIQUE (company_id, station_id, id) tren tanks cho FK kep
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.stations'::regclass
       AND conname = 'uq_stations_company_id'
  ) THEN
    ALTER TABLE public.stations
      ADD CONSTRAINT uq_stations_company_id UNIQUE (company_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.tanks'::regclass
       AND conname = 'uq_tanks_company_station_id'
  ) THEN
    ALTER TABLE public.tanks
      ADD CONSTRAINT uq_tanks_company_station_id UNIQUE (company_id, station_id, id);
  END IF;
END $$;

-- =============================================================================
-- 2. HOAN THIEN 3 BANG CO SAN: shift_logs, tank_losses, requests
-- =============================================================================

-- 2.1 public.shift_logs
ALTER TABLE public.shift_logs
  ADD COLUMN IF NOT EXISTS shift_time_label TEXT,
  ADD COLUMN IF NOT EXISTS is_price_change_shift BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS opening_cash_balance NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pump_calibration_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shift_expense_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS debt_collected_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cash_handed_over NUMERIC(18,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shift_credit_items JSONB NOT NULL DEFAULT '[]'::JSONB,
  ADD COLUMN IF NOT EXISTS qr_bank_account VARCHAR(40),
  ADD COLUMN IF NOT EXISTS discrepancy_reason TEXT,
  ADD COLUMN IF NOT EXISTS bank_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS bank_confirmed_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS target_destination VARCHAR(24),
  ADD COLUMN IF NOT EXISTS target_bank_account VARCHAR(40),
  ADD COLUMN IF NOT EXISTS mech_meter_photo_path TEXT,
  ADD COLUMN IF NOT EXISTS deposit_receipt_path TEXT,
  ADD COLUMN IF NOT EXISTS report_file_name TEXT,
  ADD COLUMN IF NOT EXISTS note TEXT,
  ADD COLUMN IF NOT EXISTS ledger_posted_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.shift_logs'::regclass
       AND conname = 'fk_shift_logs_company_station'
  ) THEN
    ALTER TABLE public.shift_logs
      ADD CONSTRAINT fk_shift_logs_company_station
      FOREIGN KEY (company_id, station_id)
      REFERENCES public.stations (company_id, id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.shift_logs'::regclass
       AND conname = 'chk_shift_logs_non_neg_amounts'
  ) THEN
    ALTER TABLE public.shift_logs
      ADD CONSTRAINT chk_shift_logs_non_neg_amounts
      CHECK (
        pump_calibration_amount >= 0
        AND shift_expense_amount >= 0
        AND debt_collected_amount >= 0
        AND bank_deposited >= 0
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.shift_logs'::regclass
       AND conname = 'chk_shift_logs_bank_deposit_status'
  ) THEN
    ALTER TABLE public.shift_logs
      ADD CONSTRAINT chk_shift_logs_bank_deposit_status
      CHECK (
        bank_deposit_status IS NULL
        OR bank_deposit_status IN ('PENDING_CONFIRM', 'CONFIRMED', 'REJECTED')
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.shift_logs'::regclass
       AND conname = 'chk_shift_logs_target_destination'
  ) THEN
    ALTER TABLE public.shift_logs
      ADD CONSTRAINT chk_shift_logs_target_destination
      CHECK (
        target_destination IS NULL
        OR target_destination IN ('BANK', 'OFFICE_CASH')
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.shift_logs'::regclass
       AND conname = 'chk_shift_logs_safe_paths'
  ) THEN
    ALTER TABLE public.shift_logs
      ADD CONSTRAINT chk_shift_logs_safe_paths
      CHECK (
        public.is_safe_storage_path(mech_meter_photo_path)
        AND public.is_safe_storage_path(deposit_receipt_path)
        AND public.is_safe_storage_paths(attachment_paths)
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_shift_logs_comp_station_date_created
  ON public.shift_logs (company_id, station_id, shift_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_shift_logs_pending_deposit
  ON public.shift_logs (company_id, bank_deposit_status)
  WHERE bank_deposit_status = 'PENDING_CONFIRM';

-- 2.2 public.tank_losses
ALTER TABLE public.tank_losses
  ADD COLUMN IF NOT EXISTS book_closing_liters NUMERIC(18,3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS diff_liters NUMERIC(18,3) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS photo_path TEXT,
  ADD COLUMN IF NOT EXISTS recorded_by_name TEXT,
  ADD COLUMN IF NOT EXISTS voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS ledger_posted_at TIMESTAMPTZ;

-- Nang cap FK tank_id roi (ON DELETE SET NULL) -> FK kep (company_id, station_id, tank_id) -> tanks (ON DELETE RESTRICT)
DO $$
DECLARE
  v_con RECORD;
BEGIN
  FOR v_con IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.tank_losses'::regclass
       AND contype = 'f'
       AND conname <> 'fk_tank_losses_tank_same_station'
       AND pg_get_constraintdef(oid) ILIKE '%FOREIGN KEY (tank_id)%'
  LOOP
    EXECUTE format('ALTER TABLE public.tank_losses DROP CONSTRAINT IF EXISTS %I;', v_con.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.tank_losses'::regclass
       AND conname = 'fk_tank_losses_company_station'
  ) THEN
    ALTER TABLE public.tank_losses
      ADD CONSTRAINT fk_tank_losses_company_station
      FOREIGN KEY (company_id, station_id)
      REFERENCES public.stations (company_id, id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.tank_losses'::regclass
       AND conname = 'fk_tank_losses_tank_same_station'
  ) THEN
    ALTER TABLE public.tank_losses
      ADD CONSTRAINT fk_tank_losses_tank_same_station
      FOREIGN KEY (company_id, station_id, tank_id)
      REFERENCES public.tanks (company_id, station_id, id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.tank_losses'::regclass
       AND conname = 'chk_tank_losses_safe_photo_path'
  ) THEN
    ALTER TABLE public.tank_losses
      ADD CONSTRAINT chk_tank_losses_safe_photo_path
      CHECK (public.is_safe_storage_path(photo_path));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.tank_losses'::regclass
       AND conname = 'chk_tank_losses_allowed_pct'
  ) THEN
    ALTER TABLE public.tank_losses
      ADD CONSTRAINT chk_tank_losses_allowed_pct
      CHECK (allowed_loss_percent >= 0 AND allowed_loss_percent <= 10);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_tank_losses_comp_station_date
  ON public.tank_losses (company_id, station_id, log_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tank_losses_comp_tank_date
  ON public.tank_losses (company_id, tank_id, log_date DESC);

-- 2.3 public.requests (bang chuan cho De nghi chi / Phe duyet — giu approval_requests nguyen ven)
ALTER TABLE public.requests
  ADD COLUMN IF NOT EXISTS beneficiary_info TEXT,
  ADD COLUMN IF NOT EXISTS reason TEXT,
  ADD COLUMN IF NOT EXISTS partner_id UUID REFERENCES public.partners(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS is_tax_valid BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS is_printed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS requester_name TEXT,
  ADD COLUMN IF NOT EXISTS requester_email TEXT,
  ADD COLUMN IF NOT EXISTS attachment_path TEXT,
  ADD COLUMN IF NOT EXISTS attachment_name TEXT,
  ADD COLUMN IF NOT EXISTS approvals JSONB NOT NULL DEFAULT '[]'::JSONB,
  ADD COLUMN IF NOT EXISTS disbursed_voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS disbursed_voucher_no VARCHAR(40),
  ADD COLUMN IF NOT EXISTS ledger_posted_at TIMESTAMPTZ;

DO $$
DECLARE
  v_con RECORD;
BEGIN
  -- Go CHECK constraint cu tren request_type neu bi hep (tra pg_constraint)
  FOR v_con IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.requests'::regclass
       AND contype = 'c'
       AND conname <> 'chk_requests_request_type'
       AND pg_get_constraintdef(oid) ILIKE '%request_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.requests DROP CONSTRAINT IF EXISTS %I;', v_con.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.requests'::regclass
       AND conname = 'chk_requests_request_type'
  ) THEN
    ALTER TABLE public.requests
      ADD CONSTRAINT chk_requests_request_type
      CHECK (
        request_type IN ('PAYMENT', 'ADVANCE', 'PROPOSAL', 'REPORT', 'EXPENSE', 'SUPPLIER_PAY', 'PAYROLL')
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.requests'::regclass
       AND conname = 'fk_requests_company_station'
  ) THEN
    ALTER TABLE public.requests
      ADD CONSTRAINT fk_requests_company_station
      FOREIGN KEY (company_id, station_id)
      REFERENCES public.stations (company_id, id)
      ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.requests'::regclass
       AND conname = 'chk_requests_safe_attachment_path'
  ) THEN
    ALTER TABLE public.requests
      ADD CONSTRAINT chk_requests_safe_attachment_path
      CHECK (public.is_safe_storage_path(attachment_path));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_requests_comp_status_created
  ON public.requests (company_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_requests_comp_station_created
  ON public.requests (company_id, station_id, created_at DESC);

-- =============================================================================
-- 3. TAO MOI 3 BANG VAN HANH 3NF: tank_deliveries, cash_deposits, cash_count_logs
-- =============================================================================

-- 3.1 public.tank_deliveries (Nhap bon XML / Nhap xe bon da ngan / Nhap CPNB)
CREATE TABLE IF NOT EXISTS public.tank_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NOT NULL,
  tank_id UUID NOT NULL,
  delivery_type VARCHAR(24) NOT NULL DEFAULT 'TANKER_RECEIPT'
    CHECK (delivery_type IN ('XML_INVOICE', 'TANKER_RECEIPT', 'INTERNAL_CPNB')),
  receipt_group_id UUID,
  delivery_date DATE NOT NULL,
  invoice_no VARCHAR(60),
  supplier_id UUID REFERENCES public.partners(id) ON DELETE RESTRICT,
  supplier_name TEXT,
  fuel_category_id UUID REFERENCES public.fuel_categories(id) ON DELETE RESTRICT,
  item_code VARCHAR(40) NOT NULL,
  doc_liters NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (doc_liters >= 0),
  actual_liters NUMERIC(18,3) NOT NULL CHECK (actual_liters > 0),
  temperature_c NUMERIC(6,2),
  vcf NUMERIC(10,6) CHECK (vcf IS NULL OR vcf > 0),
  transport_loss_liters NUMERIC(18,3) NOT NULL DEFAULT 0,
  unit_price NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
  amount NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  vehicle_plate VARCHAR(32),
  driver_name TEXT,
  transport_company TEXT,
  photo_path TEXT CHECK (public.is_safe_storage_path(photo_path)),
  purchase_invoice_id UUID REFERENCES public.purchase_invoices(id) ON DELETE RESTRICT,
  voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  ledger_posted_at TIMESTAMPTZ,
  note TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  CONSTRAINT fk_tank_deliveries_tank_same_station
    FOREIGN KEY (company_id, station_id, tank_id)
    REFERENCES public.tanks (company_id, station_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_tank_deliveries_comp_station_date
  ON public.tank_deliveries (company_id, station_id, delivery_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tank_deliveries_comp_tank_date
  ON public.tank_deliveries (company_id, tank_id, delivery_date DESC);

CREATE INDEX IF NOT EXISTS idx_tank_deliveries_receipt_group
  ON public.tank_deliveries (company_id, receipt_group_id)
  WHERE receipt_group_id IS NOT NULL;

-- 3.2 public.cash_deposits (Nop tien ket tram 1111-CHxx -> Ngan hang 1121 / Quy VP 1111-VP)
CREATE TABLE IF NOT EXISTS public.cash_deposits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NOT NULL,
  shift_log_id UUID REFERENCES public.shift_logs(id) ON DELETE RESTRICT,
  deposit_date DATE NOT NULL,
  amount NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  destination_type VARCHAR(20) NOT NULL DEFAULT 'BANK'
    CHECK (destination_type IN ('BANK', 'OFFICE_CASH')),
  target_account_code VARCHAR(40) NOT NULL DEFAULT '1121.VCB',
  depositor_name TEXT NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING_CONFIRM'
    CHECK (status IN ('PENDING_CONFIRM', 'CONFIRMED', 'REJECTED')),
  confirmed_amount NUMERIC(18,2) CHECK (confirmed_amount IS NULL OR confirmed_amount > 0),
  confirmed_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  confirmed_by_name TEXT,
  confirmed_at TIMESTAMPTZ,
  rejection_reason TEXT,
  receipt_photo_path TEXT CHECK (public.is_safe_storage_path(receipt_photo_path)),
  voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  voucher_no VARCHAR(40),
  ledger_posted_at TIMESTAMPTZ,
  note TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  CONSTRAINT fk_cash_deposits_company_station
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_cash_deposits_comp_status_date
  ON public.cash_deposits (company_id, status, deposit_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_cash_deposits_comp_station_date
  ON public.cash_deposits (company_id, station_id, deposit_date DESC);

CREATE INDEX IF NOT EXISTS idx_cash_deposits_shift_log
  ON public.cash_deposits (shift_log_id)
  WHERE shift_log_id IS NOT NULL;

-- 3.3 public.cash_count_logs (Bien ban kiem ke ket sat tien mat theo menh gia)
CREATE TABLE IF NOT EXISTS public.cash_count_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID,
  safe_account_code VARCHAR(40) NOT NULL,
  count_date DATE NOT NULL,
  book_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  actual_amount NUMERIC(18,2) NOT NULL CHECK (actual_amount >= 0),
  diff_amount NUMERIC(18,2) NOT NULL DEFAULT 0,
  denominations JSONB NOT NULL DEFAULT '[]'::JSONB,
  photo_path TEXT CHECK (public.is_safe_storage_path(photo_path)),
  voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  voucher_no VARCHAR(40),
  ledger_posted_at TIMESTAMPTZ,
  note TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  CONSTRAINT fk_cash_count_logs_company_station
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_cash_count_logs_comp_safe_date
  ON public.cash_count_logs (company_id, safe_account_code, count_date DESC, created_at DESC);

-- Triggers updated_at cho 3 bang moi + tank_losses/requests neu chua co
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['tank_deliveries', 'cash_deposits', 'cash_count_logs', 'tank_losses', 'requests']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I;', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_column();',
      t, t
    );
  END LOOP;
END $$;

-- =============================================================================
-- 4. 9 RPC NGUYEN TU (SECURITY DEFINER, SET search_path = public, auth, pg_temp)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 4.1 submit_shift_m16_rpc: Chot ca M16, khoa rollover, tru ca CPNB, giu ton am
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_shift_m16_rpc(p_payload JSONB)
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
  v_existing_shift RECORD;
  v_station_id UUID;
  v_station RECORD;
  v_shift_date DATE;
  v_shift_code TEXT;
  v_allow_override BOOLEAN := COALESCE((p_payload->>'allow_negative_override')::BOOLEAN, FALSE);
  v_override_reason TEXT := TRIM(COALESCE(p_payload->>'override_reason', ''));
  v_post_to_ledger BOOLEAN := COALESCE((p_payload->>'post_to_ledger')::BOOLEAN, FALSE);

  v_readings JSONB := COALESCE(p_payload->'nozzle_readings', '[]'::JSONB);
  v_item JSONB;
  v_nozzle_id UUID;
  v_tank_id UUID;
  v_nozzle RECORD;
  v_tank RECORD;
  v_elec_open NUMERIC(18,3);
  v_elec_close NUMERIC(18,3);
  v_mech_open NUMERIC(18,3);
  v_mech_close NUMERIC(18,3);
  v_meter_max NUMERIC(18,3);
  v_is_rollover BOOLEAN;
  v_venting NUMERIC(18,3);
  v_cal_return NUMERIC(18,3);
  v_raw_elec NUMERIC(18,3);
  v_physical_out NUMERIC(18,3);
  v_tank_deduct JSONB := '{}'::JSONB;
  v_tank_key TEXT;
  v_tank_out NUMERIC(18,3);

  v_mech_photo TEXT := NULLIF(TRIM(COALESCE(p_payload->>'mech_meter_photo_path', '')), '');
  v_dep_photo TEXT := NULLIF(TRIM(COALESCE(p_payload->>'deposit_receipt_path', '')), '');
  v_attach_paths TEXT[];

  v_egas_rev NUMERIC(18,2);
  v_cash_col NUMERIC(18,2);
  v_qr_col NUMERIC(18,2);
  v_pos_col NUMERIC(18,2);
  v_credit_amt NUMERIC(18,2);
  v_opening_cash NUMERIC(18,2);
  v_cal_amt NUMERIC(18,2);
  v_exp_amt NUMERIC(18,2);
  v_debt_col NUMERIC(18,2);
  v_cash_handed NUMERIC(18,2);
  v_req_bank_dep NUMERIC(18,2);
  v_dest_type TEXT;
  v_target_acc TEXT;

  v_cash_acc TEXT;
  v_lines JSONB := '[]'::JSONB;
  v_voucher_res JSONB;
  v_voucher_id UUID := NULL;
  v_shift_id UUID;
  v_deposit_id UUID := NULL;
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
  IF v_role NOT IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong co quyen chot ca M16!';
  END IF;

  v_idem := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
  IF v_idem IS NOT NULL THEN
    SELECT id, shift_code, voucher_id, bank_deposit_status
      INTO v_existing_shift
      FROM public.shift_logs
     WHERE idempotency_key = v_idem
       AND company_id = v_profile.company_id;
    IF FOUND THEN
      SELECT id INTO v_deposit_id
        FROM public.cash_deposits
       WHERE shift_log_id = v_existing_shift.id
       ORDER BY created_at ASC
       LIMIT 1;
      RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', TRUE,
        'shift_id', v_existing_shift.id,
        'shift_code', v_existing_shift.shift_code,
        'voucher_id', v_existing_shift.voucher_id,
        'cash_deposit_id', v_deposit_id
      );
    END IF;
  END IF;

  v_station_id := NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID;
  IF v_station_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Thieu station_id khi chot ca M16!';
  END IF;

  IF v_role = 'STATION_MGR' AND NOT (v_station_id = ANY(COALESCE(v_profile.allowed_station_ids, '{}'::UUID[]))) THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong duoc chot ca cho tram khac!';
  END IF;

  SELECT * INTO v_station
    FROM public.stations
   WHERE id = v_station_id
     AND company_id = v_profile.company_id
     AND is_active = TRUE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Tram khong ton tai hoac da ngung hoat dong trong cong ty!';
  END IF;

  v_shift_date := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'shift_date', '')), '')::DATE, (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE);
  PERFORM public.assert_date_not_period_locked(v_profile.company_id, v_shift_date, 'ca chot M16');

  -- Kiem tra anh chung tu (cam Base64 / blob:)
  IF NOT public.is_safe_storage_path(v_mech_photo) OR NOT public.is_safe_storage_path(v_dep_photo) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: Duong dan anh khong hop le (cam data: hoac blob:)!';
  END IF;

  IF jsonb_typeof(p_payload->'attachment_paths') = 'array' THEN
    SELECT ARRAY(SELECT jsonb_array_elements_text(p_payload->'attachment_paths')) INTO v_attach_paths;
  ELSE
    v_attach_paths := '{}'::TEXT[];
  END IF;
  IF NOT public.is_safe_storage_paths(v_attach_paths) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: Mang attachment_paths chua duong dan khong hop le (cam data: hoac blob:)!';
  END IF;

  -- Duyet toan bo nozzle_readings: xac thuc voi active, khoa rollover, gom san luong vat ly (gom ca CPNB) theo tank_id
  IF jsonb_typeof(v_readings) <> 'array' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: nozzle_readings phai la mang JSON!';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_readings)
  LOOP
    IF NOT public.is_safe_storage_path(NULLIF(TRIM(COALESCE(v_item->>'meter_photo_path', '')), ''))
       OR NOT public.is_safe_storage_path(NULLIF(TRIM(COALESCE(v_item->>'calibration_evidence_path', '')), '')) THEN
      RAISE EXCEPTION 'INVALID_STORAGE_PATH: Anh trong nozzle_readings khong hop le (cam data: hoac blob:)!';
    END IF;

    v_nozzle_id := NULLIF(TRIM(COALESCE(v_item->>'nozzle_id', '')), '')::UUID;
    v_tank_id := NULLIF(TRIM(COALESCE(v_item->>'tank_id', '')), '')::UUID;
    v_meter_max := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'meter_max_value', '')), '')::NUMERIC, 999999.999);

    IF v_nozzle_id IS NOT NULL THEN
      SELECT * INTO v_nozzle
        FROM public.pump_nozzles
       WHERE id = v_nozzle_id
         AND company_id = v_profile.company_id
         AND station_id = v_station_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'NOZZLE_STATION_MISMATCH: Voi bom % khong thuoc tram %!', v_nozzle_id, v_station.station_code;
      END IF;
      IF v_nozzle.is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'NOZZLE_INACTIVE: Voi bom % (%) da ngung hoat dong, khong the chot ca!', v_nozzle.nozzle_code, v_nozzle_id;
      END IF;
      IF v_tank_id IS NOT NULL AND v_tank_id <> v_nozzle.tank_id THEN
        RAISE EXCEPTION 'NOZZLE_TANK_MISMATCH: tank_id gui len khong khop bon gan voi voi bom %!', v_nozzle.nozzle_code;
      END IF;
      v_tank_id := v_nozzle.tank_id;
      v_meter_max := COALESCE(v_nozzle.meter_max_value, v_meter_max);
    ELSIF v_tank_id IS NOT NULL THEN
      PERFORM 1
        FROM public.tanks
       WHERE id = v_tank_id
         AND company_id = v_profile.company_id
         AND station_id = v_station_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'TANK_STATION_MISMATCH: Bon % khong thuoc tram %!', v_tank_id, v_station.station_code;
      END IF;
    END IF;

    v_elec_open := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'elec_open', '')), '')::NUMERIC, 0);
    v_elec_close := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'elec_close', '')), '')::NUMERIC, v_elec_open);
    v_mech_open := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'mech_open', '')), '')::NUMERIC, 0);
    v_mech_close := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'mech_close', '')), '')::NUMERIC, v_mech_open);
    v_is_rollover := COALESCE((v_item->>'is_rollover')::BOOLEAN, (v_item->>'is_elec_rollover')::BOOLEAN, FALSE);
    v_venting := GREATEST(0, COALESCE(NULLIF(TRIM(COALESCE(v_item->>'venting_liters', '')), '')::NUMERIC, 0));
    v_cal_return := GREATEST(0, COALESCE(NULLIF(TRIM(COALESCE(v_item->>'calibration_return_liters', '')), '')::NUMERIC, 0));

    -- Khoa chat quy tac Rollover: chan go nham so dien tu cuoi < so dau neu khong hop le rollover
    IF v_elec_close < v_elec_open THEN
      IF v_meter_max > 0 AND (v_is_rollover OR v_elec_open > (v_meter_max * 0.8)) THEN
        v_raw_elec := (v_meter_max - v_elec_open) + v_elec_close;
      ELSE
        RAISE EXCEPTION 'METER_ROLLOVER_BLOCKED: So dien tu cuoi (%) nho hon so dau (%) nhung khong du dieu kien quay vong (is_rollover=true hoac so dau > 80%% nguong %)!',
          v_elec_close, v_elec_open, v_meter_max;
      END IF;
    ELSE
      v_raw_elec := v_elec_close - v_elec_open;
    END IF;

    IF v_mech_close < v_mech_open THEN
      IF NOT (v_meter_max > 0 AND (v_is_rollover OR COALESCE((v_item->>'is_mech_rollover')::BOOLEAN, FALSE) OR v_mech_open > (v_meter_max * 0.8))) THEN
        RAISE EXCEPTION 'METER_ROLLOVER_BLOCKED: So co cuoi (%) nho hon so dau (%) nhung khong du dieu kien quay vong!',
          v_mech_close, v_mech_open;
      END IF;
    END IF;

    -- San luong xuat vat ly khoi bon (tinh CA voi thuong mai LAN voi CPNB is_internal = true, tru xa gio & kiem dinh hoan bon)
    v_physical_out := ROUND(GREATEST(0, v_raw_elec - v_venting - v_cal_return), 3);

    IF v_tank_id IS NOT NULL AND v_physical_out > 0 THEN
      v_tank_key := v_tank_id::TEXT;
      v_tank_deduct := jsonb_set(
        v_tank_deduct,
        ARRAY[v_tank_key],
        to_jsonb(COALESCE((v_tank_deduct->>v_tank_key)::NUMERIC, 0) + v_physical_out),
        TRUE
      );
    END IF;
  END LOOP;

  -- Ho tro truong hop tuong thich nguoc payload cu gui tank_id + sold_liters o top-level (khi nozzle_readings rong)
  IF v_tank_deduct = '{}'::JSONB
     AND NULLIF(TRIM(COALESCE(p_payload->>'tank_id', '')), '') IS NOT NULL
     AND COALESCE((p_payload->>'sold_liters')::NUMERIC, 0) > 0 THEN
    v_tank_id := (p_payload->>'tank_id')::UUID;
    v_tank_deduct := jsonb_build_object(v_tank_id::TEXT, ROUND((p_payload->>'sold_liters')::NUMERIC, 3));
  END IF;

  -- Khoa FOR UPDATE theo thu tu tank_id tang dan de chong deadlock, tru ton bon KHONG kep ve 0
  FOR v_tank_key, v_tank_out IN
    SELECT key, value::NUMERIC
      FROM jsonb_each_text(v_tank_deduct)
     ORDER BY key ASC
  LOOP
    v_tank_id := v_tank_key::UUID;
    SELECT * INTO v_tank
      FROM public.tanks
     WHERE id = v_tank_id
       AND company_id = v_profile.company_id
       AND station_id = v_station_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'TANK_STATION_MISMATCH: Bon % khong thuoc tram %!', v_tank_id, v_station.station_code;
    END IF;

    IF (v_tank.current_book_liters - v_tank_out) < 0 THEN
      IF NOT (v_role IN ('ACCOUNTANT', 'DIRECTOR') AND v_allow_override AND LENGTH(v_override_reason) >= 5) THEN
        RAISE EXCEPTION 'NEGATIVE_STOCK_BLOCKED: Xuat % L lam ton bon % am (% L). Can Ke toan truong/Giam doc phe duyet ghi de co ly do >= 5 ky tu!',
          v_tank_out, v_tank.tank_code, (v_tank.current_book_liters - v_tank_out);
      END IF;

      INSERT INTO public.audit_logs (
        company_id, station_id, actor_id, actor_role, actor_name,
        action, table_name, record_id, before_data, after_data, status, note
      )
      VALUES (
        v_profile.company_id, v_station_id, v_uid, v_role, v_profile.full_name,
        'NEGATIVE_STOCK_OVERRIDE', 'tanks', v_tank_id::TEXT,
        jsonb_build_object('current_book_liters', v_tank.current_book_liters),
        jsonb_build_object('deduct_liters', v_tank_out, 'after_liters', v_tank.current_book_liters - v_tank_out),
        'SUCCESS', v_override_reason
      );
    END IF;

    UPDATE public.tanks
       SET current_book_liters = current_book_liters - v_tank_out,
           version = version + 1
     WHERE id = v_tank_id;
  END LOOP;

  v_shift_code := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'shift_code', '')), ''),
    public.next_voucher_no_tx(v_profile.company_id, 'M16', v_shift_date)
  );

  v_egas_rev := ROUND(COALESCE((p_payload->>'egas_revenue')::NUMERIC, 0), 2);
  v_cash_col := ROUND(COALESCE((p_payload->>'cash_collected')::NUMERIC, 0), 2);
  v_qr_col := ROUND(COALESCE((p_payload->>'qr_collected')::NUMERIC, (p_payload->>'customer_bank_transfer')::NUMERIC, 0), 2);
  v_pos_col := ROUND(COALESCE((p_payload->>'pos_collected')::NUMERIC, (p_payload->>'pos_card_collected')::NUMERIC, 0), 2);
  v_credit_amt := ROUND(COALESCE((p_payload->>'credit_sales_amount')::NUMERIC, 0), 2);
  v_opening_cash := ROUND(COALESCE((p_payload->>'opening_cash_balance')::NUMERIC, 0), 2);
  v_cal_amt := ROUND(GREATEST(0, COALESCE((p_payload->>'pump_calibration_amount')::NUMERIC, 0)), 2);
  v_exp_amt := ROUND(GREATEST(0, COALESCE((p_payload->>'shift_expense_amount')::NUMERIC, 0)), 2);
  v_debt_col := ROUND(GREATEST(0, COALESCE((p_payload->>'debt_collected_amount')::NUMERIC, 0)), 2);
  v_req_bank_dep := ROUND(GREATEST(0, COALESCE((p_payload->>'bank_deposited')::NUMERIC, 0)), 2);
  v_cash_handed := ROUND(
    COALESCE(
      NULLIF(TRIM(COALESCE(p_payload->>'cash_handed_over', '')), '')::NUMERIC,
      v_opening_cash + v_cash_col - v_cal_amt - v_exp_amt + v_debt_col
    ),
    2
  );
  v_dest_type := CASE
    WHEN UPPER(COALESCE(p_payload->>'target_destination', 'BANK')) = 'OFFICE_CASH' THEN 'OFFICE_CASH'
    ELSE 'BANK'
  END;
  v_target_acc := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'target_bank_account', '')), ''),
    CASE WHEN v_dest_type = 'OFFICE_CASH' THEN '1111-VP' ELSE COALESCE(NULLIF(v_station.default_qr_bank_account, ''), '1121.VCB') END
  );

  -- Tuy chon ghi so cai (mac dinh FALSE trong Dot 3A; mo o Dot 3B)
  IF v_post_to_ledger THEN
    v_cash_acc := COALESCE(NULLIF(TRIM(COALESCE(v_station.cash_account_code, '')), ''), '1111-' || REPLACE(v_station.station_code, 'HSP-', ''));
    IF v_cash_col > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'description', 'Doanh thu tien mat ca ' || v_shift_code,
        'debit_account', v_cash_acc, 'credit_account', '5111', 'amount', v_cash_col, 'station_id', v_station_id
      ));
    END IF;
    IF v_qr_col > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'description', 'Doanh thu QR chuyen khoan ca ' || v_shift_code,
        'debit_account', COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'qr_bank_account', '')), ''), NULLIF(v_station.default_qr_bank_account, ''), '1121.VCB'),
        'credit_account', '5111', 'amount', v_qr_col, 'station_id', v_station_id
      ));
    END IF;
    IF v_pos_col > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'description', 'Doanh thu quet the POS ca ' || v_shift_code,
        'debit_account', '131-POS', 'credit_account', '5111', 'amount', v_pos_col, 'station_id', v_station_id
      ));
    END IF;

    IF jsonb_array_length(v_lines) > 0 THEN
      v_voucher_res := public.post_voucher_rpc(jsonb_build_object(
        'voucher_type', 'M16',
        'voucher_date', v_shift_date,
        'station_id', v_station_id,
        'description', 'Chot ca ban le M16 so ' || v_shift_code || ' (' || v_station.station_code || ')',
        'is_auto', TRUE,
        'source_module', 'SHIFT_M16',
        'source_ref_id', v_shift_code,
        'lines', v_lines
      ));
      v_voucher_id := (v_voucher_res->>'voucher_id')::UUID;
    END IF;
  END IF;

  -- shift_logs.bank_deposited giu = 0 (chi phan anh so tien THUC DA XAC NHAN qua cash_deposits CONFIRMED)
  INSERT INTO public.shift_logs (
    company_id, station_id, shift_code, shift_date, shift_type, shift_time_label,
    is_price_change_shift, seller_name, nozzle_readings, lube_sales, shift_credit_items,
    egas_revenue, cash_collected, qr_collected, pos_collected, credit_sales_amount,
    opening_cash_balance, pump_calibration_amount, shift_expense_amount, debt_collected_amount,
    cash_handed_over, bank_deposited, bank_deposit_status,
    qr_bank_account, discrepancy_reason, target_destination, target_bank_account,
    mech_meter_photo_path, deposit_receipt_path, attachment_paths, report_file_name,
    note, voucher_id, ledger_posted_at, status, created_by, idempotency_key
  )
  VALUES (
    v_profile.company_id, v_station_id, v_shift_code, v_shift_date,
    COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'shift_type', '')), ''), 'CA_NGAY'),
    NULLIF(TRIM(COALESCE(p_payload->>'shift_time_label', '')), ''),
    COALESCE((p_payload->>'is_price_change_shift')::BOOLEAN, FALSE),
    COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'seller_name', '')), ''), v_profile.full_name),
    v_readings,
    COALESCE(p_payload->'lube_sales', '[]'::JSONB),
    COALESCE(p_payload->'shift_credit_items', '[]'::JSONB),
    v_egas_rev, v_cash_col, v_qr_col, v_pos_col, v_credit_amt,
    v_opening_cash, v_cal_amt, v_exp_amt, v_debt_col,
    v_cash_handed, 0,
    CASE WHEN v_req_bank_dep > 0 THEN 'PENDING_CONFIRM' ELSE NULL END,
    NULLIF(TRIM(COALESCE(p_payload->>'qr_bank_account', '')), ''),
    NULLIF(TRIM(COALESCE(p_payload->>'discrepancy_reason', '')), ''),
    CASE WHEN v_req_bank_dep > 0 THEN v_dest_type ELSE NULL END,
    CASE WHEN v_req_bank_dep > 0 THEN v_target_acc ELSE NULL END,
    v_mech_photo, v_dep_photo, v_attach_paths,
    NULLIF(TRIM(COALESCE(p_payload->>'report_file_name', '')), ''),
    NULLIF(TRIM(COALESCE(p_payload->>'note', '')), ''),
    v_voucher_id,
    CASE WHEN v_voucher_id IS NOT NULL THEN NOW() ELSE NULL END,
    'CONFIRMED', v_uid, v_idem
  )
  RETURNING id INTO v_shift_id;

  -- Neu ca co nop tien ngay -> tu tao 1 phieu cash_deposits trang thai PENDING_CONFIRM
  IF v_req_bank_dep > 0 THEN
    INSERT INTO public.cash_deposits (
      company_id, station_id, shift_log_id, deposit_date, amount,
      destination_type, target_account_code, depositor_name, status,
      receipt_photo_path, note, created_by, idempotency_key
    )
    VALUES (
      v_profile.company_id, v_station_id, v_shift_id, v_shift_date, v_req_bank_dep,
      v_dest_type, v_target_acc,
      COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'seller_name', '')), ''), v_profile.full_name),
      'PENDING_CONFIRM',
      v_dep_photo,
      'Nop tien kem chot ca ' || v_shift_code,
      v_uid,
      CASE WHEN v_idem IS NOT NULL THEN v_idem || ':deposit' ELSE NULL END
    )
    RETURNING id INTO v_deposit_id;
  END IF;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_station_id, v_uid, v_role, v_profile.full_name,
    'SUBMIT_SHIFT_M16', 'shift_logs', v_shift_id::TEXT,
    jsonb_build_object(
      'shift_code', v_shift_code,
      'shift_date', v_shift_date,
      'egas_revenue', v_egas_rev,
      'cash_collected', v_cash_col,
      'pending_deposit_amount', v_req_bank_dep,
      'tank_deductions', v_tank_deduct
    ),
    'SUCCESS', NULLIF(TRIM(COALESCE(p_payload->>'note', '')), '')
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'shift_id', v_shift_id,
    'shift_code', v_shift_code,
    'voucher_id', v_voucher_id,
    'cash_deposit_id', v_deposit_id,
    'tank_deductions', v_tank_deduct
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4.2 record_tank_loss_rpc: Luu bien ban do bon (bao toan 0, KHONG ghi de tanks.current_book_liters)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_tank_loss_rpc(p_payload JSONB)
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
  v_existing RECORD;
  v_station_id UUID;
  v_tank_id UUID;
  v_tank RECORD;
  v_log_date DATE;
  v_dip_val NUMERIC(10,2);
  v_dip_unit VARCHAR(10);
  v_opening NUMERIC(18,3);
  v_imported NUMERIC(18,3);
  v_sold NUMERIC(18,3);
  v_book_closing NUMERIC(18,3);
  v_actual_closing NUMERIC(18,3);
  v_diff NUMERIC(18,3);
  v_allowed_pct NUMERIC(8,4);
  v_actual_loss NUMERIC(18,3);
  v_pool NUMERIC(18,3);
  v_allowed_liters NUMERIC(18,3);
  v_excess_loss NUMERIC(18,3);
  v_photo_path TEXT;
  v_loss_id UUID;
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
  IF v_role NOT IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong co quyen ghi nhan do bon!';
  END IF;

  v_idem := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
  IF v_idem IS NOT NULL THEN
    SELECT id, book_closing_liters, actual_closing_liters, diff_liters
      INTO v_existing
      FROM public.tank_losses
     WHERE idempotency_key = v_idem
       AND company_id = v_profile.company_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', TRUE,
        'tank_loss_id', v_existing.id,
        'book_closing_liters', v_existing.book_closing_liters,
        'actual_closing_liters', v_existing.actual_closing_liters,
        'diff_liters', v_existing.diff_liters
      );
    END IF;
  END IF;

  v_station_id := NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID;
  v_tank_id := NULLIF(TRIM(COALESCE(p_payload->>'tank_id', '')), '')::UUID;
  IF v_station_id IS NULL OR v_tank_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Bat buoc cung cap station_id va tank_id hop le!';
  END IF;

  IF v_role = 'STATION_MGR' AND NOT (v_station_id = ANY(COALESCE(v_profile.allowed_station_ids, '{}'::UUID[]))) THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong duoc ghi nhan do bon cho tram khac!';
  END IF;

  SELECT * INTO v_tank
    FROM public.tanks
   WHERE id = v_tank_id
     AND company_id = v_profile.company_id
     AND station_id = v_station_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'TANK_STATION_MISMATCH: Bon % khong thuoc tram nay trong cong ty!', v_tank_id;
  END IF;

  v_log_date := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'log_date', '')), '')::DATE, (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE);
  PERFORM public.assert_date_not_period_locked(v_profile.company_id, v_log_date, 'bien ban do bon');

  v_photo_path := NULLIF(TRIM(COALESCE(p_payload->>'photo_path', '')), '');
  IF NOT public.is_safe_storage_path(v_photo_path) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: Duong dan anh thuoc do bon khong hop le (cam data: hoac blob:)!';
  END IF;

  -- Bao toan tuyet doi gia tri 0 cho dip_value va allowed_loss_percent
  v_dip_val := CASE
    WHEN p_payload ? 'dip_value' AND NULLIF(TRIM(COALESCE(p_payload->>'dip_value', '')), '') IS NOT NULL
      THEN (p_payload->>'dip_value')::NUMERIC
    ELSE NULL
  END;
  IF v_dip_val IS NOT NULL AND v_dip_val < 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Chieu cao thuoc do (dip_value) phai >= 0!';
  END IF;

  v_dip_unit := UPPER(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'dip_unit', '')), ''), v_tank.dip_unit, 'MM'));
  IF v_dip_unit NOT IN ('MM', 'CM') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Don vi thuoc do phai la MM hoac CM!';
  END IF;

  v_allowed_pct := CASE
    WHEN p_payload ? 'allowed_loss_percent' AND NULLIF(TRIM(COALESCE(p_payload->>'allowed_loss_percent', '')), '') IS NOT NULL
      THEN (p_payload->>'allowed_loss_percent')::NUMERIC
    ELSE COALESCE(v_tank.allowed_loss_percent, 0)
  END;
  IF v_allowed_pct < 0 OR v_allowed_pct > 10 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Dinh muc hao hut (%%) phai nam trong khoang [0, 10]!';
  END IF;

  v_opening := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'opening_liters', '')), '')::NUMERIC, 0);
  v_imported := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'imported_liters', '')), '')::NUMERIC, 0);
  v_sold := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'egas_sold_liters', '')), '')::NUMERIC, 0);
  v_actual_closing := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'actual_closing_liters', '')), '')::NUMERIC, 0);
  IF v_actual_closing < 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Ton thuc te do bon khong duoc nho hon 0!';
  END IF;

  -- Chup book_closing_liters tu tanks.current_book_liters (cho phep am), TUYET DOI KHONG ghi de tanks.current_book_liters
  v_book_closing := ROUND(COALESCE(v_tank.current_book_liters, 0), 3);
  v_diff := ROUND(v_actual_closing - v_book_closing, 3);
  v_actual_loss := ROUND(GREATEST(0, v_book_closing - v_actual_closing), 3);
  v_pool := GREATEST(0, v_opening + v_imported, ABS(v_book_closing));
  v_allowed_liters := ROUND(v_pool * (v_allowed_pct / 100.0), 3);
  v_excess_loss := ROUND(GREATEST(0, v_actual_loss - v_allowed_liters), 3);

  INSERT INTO public.tank_losses (
    company_id, station_id, tank_id, log_date, fuel_type,
    opening_liters, imported_liters, egas_sold_liters,
    book_closing_liters, actual_closing_liters, diff_liters,
    allowed_loss_percent, actual_loss_liters, excess_loss_liters,
    dip_value, dip_unit, photo_path, recorded_by_name, note,
    created_by, idempotency_key
  )
  VALUES (
    v_profile.company_id, v_station_id, v_tank_id, v_log_date,
    COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'fuel_type', '')), ''), v_tank.item_code),
    v_opening, v_imported, v_sold,
    v_book_closing, v_actual_closing, v_diff,
    v_allowed_pct, v_actual_loss, v_excess_loss,
    v_dip_val, v_dip_unit, v_photo_path,
    COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'recorded_by_name', '')), ''), v_profile.full_name),
    NULLIF(TRIM(COALESCE(p_payload->>'note', '')), ''),
    v_uid, v_idem
  )
  RETURNING id INTO v_loss_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_station_id, v_uid, v_role, v_profile.full_name,
    'RECORD_TANK_LOSS', 'tank_losses', v_loss_id::TEXT,
    jsonb_build_object(
      'tank_id', v_tank_id,
      'log_date', v_log_date,
      'dip_value', v_dip_val,
      'dip_unit', v_dip_unit,
      'book_closing_liters', v_book_closing,
      'actual_closing_liters', v_actual_closing,
      'diff_liters', v_diff,
      'allowed_loss_percent', v_allowed_pct
    ),
    'SUCCESS', NULLIF(TRIM(COALESCE(p_payload->>'note', '')), '')
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'tank_loss_id', v_loss_id,
    'book_closing_liters', v_book_closing,
    'actual_closing_liters', v_actual_closing,
    'diff_liters', v_diff,
    'actual_loss_liters', v_actual_loss,
    'excess_loss_liters', v_excess_loss
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4.3 record_tank_delivery_rpc: Nhap bon don/da ngan (XML / Xe bon / CPNB), cong ton bon nguyen tu
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_tank_delivery_rpc(p_payload JSONB)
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
  v_idem_rec RECORD;
  v_payload_hash TEXT;
  v_station_id UUID;
  v_delivery_date DATE;
  v_delivery_type VARCHAR(24);
  v_receipt_group_id UUID;
  v_photo_path TEXT;
  v_items JSONB;
  v_item JSONB;
  v_tank_id UUID;
  v_tank RECORD;
  v_actual_liters NUMERIC(18,3);
  v_doc_liters NUMERIC(18,3);
  v_unit_price NUMERIC(18,2);
  v_amount NUMERIC(18,2);
  v_loss_liters NUMERIC(18,3);
  v_row_id UUID;
  v_inserted_ids UUID[] := '{}'::UUID[];
  v_total_liters NUMERIC(18,3) := 0;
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

  v_role := UPPER(COALESCE(v_profile.role_code, v_profile.role));
  IF v_role NOT IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong co quyen ghi nhan nhap xe bon!';
  END IF;

  v_idem := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
  IF v_idem IS NOT NULL THEN
    v_payload_hash := encode(digest(convert_to(p_payload::TEXT, 'UTF8'), 'sha256'), 'hex');
    SELECT * INTO v_idem_rec
      FROM public.idempotency_keys
     WHERE company_id = v_profile.company_id
       AND idempotency_key = v_idem;
    IF FOUND THEN
      IF v_idem_rec.payload_hash <> v_payload_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH: Khoa idempotency_key da dung cho du lieu khac!';
      END IF;
      RETURN v_idem_rec.result_json || jsonb_build_object('idempotent_replay', TRUE);
    END IF;
  END IF;

  v_station_id := NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID;
  IF v_station_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Thieu station_id khi nhap bon!';
  END IF;

  IF v_role = 'STATION_MGR' AND NOT (v_station_id = ANY(COALESCE(v_profile.allowed_station_ids, '{}'::UUID[]))) THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong duoc ghi nhan nhap bon cho tram khac!';
  END IF;

  PERFORM 1
    FROM public.stations
   WHERE id = v_station_id
     AND company_id = v_profile.company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Tram khong thuoc cong ty cua ban!';
  END IF;

  v_delivery_date := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'delivery_date', p_payload->>'invoice_date', '')), '')::DATE,
    (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE
  );
  PERFORM public.assert_date_not_period_locked(v_profile.company_id, v_delivery_date, 'phieu nhap xe bon');

  v_delivery_type := UPPER(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'delivery_type', '')), ''), 'TANKER_RECEIPT'));
  IF v_delivery_type NOT IN ('XML_INVOICE', 'TANKER_RECEIPT', 'INTERNAL_CPNB') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: delivery_type khong hop le!';
  END IF;

  v_photo_path := NULLIF(TRIM(COALESCE(p_payload->>'photo_path', '')), '');
  IF NOT public.is_safe_storage_path(v_photo_path) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: Duong dan anh phieu nhap bon khong hop le!';
  END IF;

  IF jsonb_typeof(p_payload->'items') = 'array' AND jsonb_array_length(p_payload->'items') > 0 THEN
    v_items := p_payload->'items';
  ELSE
    v_items := jsonb_build_array(p_payload);
  END IF;

  v_receipt_group_id := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'receipt_group_id', '')), '')::UUID,
    CASE WHEN jsonb_array_length(v_items) > 1 OR v_delivery_type = 'TANKER_RECEIPT' THEN gen_random_uuid() ELSE NULL END
  );

  -- Duyet theo thu tu tank_id tang dan de khoa FOR UPDATE khong bao gio deadlock
  FOR v_item IN
    SELECT elem
      FROM jsonb_array_elements(v_items) AS elem
     ORDER BY COALESCE(elem->>'tank_id', '') ASC
  LOOP
    v_tank_id := NULLIF(TRIM(COALESCE(v_item->>'tank_id', '')), '')::UUID;
    IF v_tank_id IS NULL THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Moi dong nhap bon bat buoc phai chon tank_id!';
    END IF;

    SELECT * INTO v_tank
      FROM public.tanks
     WHERE id = v_tank_id
       AND company_id = v_profile.company_id
       AND station_id = v_station_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'TANK_STATION_MISMATCH: Bon % khong thuoc tram nay!', v_tank_id;
    END IF;

    v_actual_liters := ROUND(COALESCE(NULLIF(TRIM(COALESCE(v_item->>'actual_liters', v_item->>'liters', '')), '')::NUMERIC, 0), 3);
    IF v_actual_liters <= 0 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: So lit thuc nhap (actual_liters) phai > 0!';
    END IF;

    v_doc_liters := ROUND(COALESCE(NULLIF(TRIM(COALESCE(v_item->>'doc_liters', '')), '')::NUMERIC, v_actual_liters), 3);
    v_loss_liters := ROUND(COALESCE(NULLIF(TRIM(COALESCE(v_item->>'transport_loss_liters', '')), '')::NUMERIC, v_doc_liters - v_actual_liters), 3);
    v_unit_price := ROUND(GREATEST(0, COALESCE(NULLIF(TRIM(COALESCE(v_item->>'unit_price', '')), '')::NUMERIC, 0)), 2);
    v_amount := ROUND(GREATEST(0, COALESCE(NULLIF(TRIM(COALESCE(v_item->>'amount', '')), '')::NUMERIC, v_actual_liters * v_unit_price)), 2);

    IF NOT public.is_safe_storage_path(NULLIF(TRIM(COALESCE(v_item->>'photo_path', '')), '')) THEN
      RAISE EXCEPTION 'INVALID_STORAGE_PATH: Duong dan anh tren dong nhap bon khong hop le!';
    END IF;

    INSERT INTO public.tank_deliveries (
      company_id, station_id, tank_id, delivery_type, receipt_group_id,
      delivery_date, invoice_no, supplier_id, supplier_name,
      fuel_category_id, item_code, doc_liters, actual_liters,
      temperature_c, vcf, transport_loss_liters, unit_price, amount,
      vehicle_plate, driver_name, transport_company, photo_path,
      purchase_invoice_id, note, created_by
    )
    VALUES (
      v_profile.company_id, v_station_id, v_tank_id,
      UPPER(COALESCE(NULLIF(TRIM(COALESCE(v_item->>'delivery_type', '')), ''), v_delivery_type)),
      v_receipt_group_id,
      v_delivery_date,
      NULLIF(TRIM(COALESCE(v_item->>'invoice_no', p_payload->>'invoice_no', '')), ''),
      NULLIF(TRIM(COALESCE(v_item->>'supplier_id', p_payload->>'supplier_id', '')), '')::UUID,
      NULLIF(TRIM(COALESCE(v_item->>'supplier_name', p_payload->>'supplier_name', '')), ''),
      COALESCE(NULLIF(TRIM(COALESCE(v_item->>'fuel_category_id', '')), '')::UUID, v_tank.fuel_category_id),
      COALESCE(NULLIF(TRIM(COALESCE(v_item->>'item_code', '')), ''), v_tank.item_code),
      v_doc_liters, v_actual_liters,
      NULLIF(TRIM(COALESCE(v_item->>'temperature_c', '')), '')::NUMERIC,
      NULLIF(TRIM(COALESCE(v_item->>'vcf', '')), '')::NUMERIC,
      v_loss_liters, v_unit_price, v_amount,
      UPPER(NULLIF(TRIM(COALESCE(v_item->>'vehicle_plate', p_payload->>'vehicle_plate', '')), '')),
      NULLIF(TRIM(COALESCE(v_item->>'driver_name', p_payload->>'driver_name', '')), ''),
      NULLIF(TRIM(COALESCE(v_item->>'transport_company', p_payload->>'transport_company', '')), ''),
      COALESCE(NULLIF(TRIM(COALESCE(v_item->>'photo_path', '')), ''), v_photo_path),
      NULLIF(TRIM(COALESCE(v_item->>'purchase_invoice_id', p_payload->>'purchase_invoice_id', '')), '')::UUID,
      NULLIF(TRIM(COALESCE(v_item->>'note', p_payload->>'note', '')), ''),
      v_uid
    )
    RETURNING id INTO v_row_id;

    UPDATE public.tanks
       SET current_book_liters = current_book_liters + v_actual_liters,
           version = version + 1
     WHERE id = v_tank_id;

    v_inserted_ids := array_append(v_inserted_ids, v_row_id);
    v_total_liters := v_total_liters + v_actual_liters;
  END LOOP;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_station_id, v_uid, v_role, v_profile.full_name,
    'RECORD_TANK_DELIVERY', 'tank_deliveries',
    COALESCE(v_receipt_group_id::TEXT, v_inserted_ids[1]::TEXT),
    jsonb_build_object(
      'delivery_type', v_delivery_type,
      'delivery_date', v_delivery_date,
      'delivery_ids', v_inserted_ids,
      'total_actual_liters', v_total_liters
    ),
    'SUCCESS', NULLIF(TRIM(COALESCE(p_payload->>'note', '')), '')
  );

  v_result := jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'receipt_group_id', v_receipt_group_id,
    'delivery_ids', v_inserted_ids,
    'total_actual_liters', v_total_liters
  );

  IF v_idem IS NOT NULL THEN
    INSERT INTO public.idempotency_keys (company_id, idempotency_key, payload_hash, result_json)
    VALUES (v_profile.company_id, v_idem, v_payload_hash, v_result)
    ON CONFLICT (company_id, idempotency_key) DO NOTHING;
  END IF;

  RETURN v_result;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4.4 create_request_rpc: Tao de nghi chi / tam ung voi so phieu don dieu
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_request_rpc(p_payload JSONB)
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
  v_existing RECORD;
  v_station_id UUID;
  v_req_type VARCHAR(24);
  v_prefix TEXT;
  v_req_code TEXT;
  v_amount NUMERIC(18,2);
  v_title TEXT;
  v_attach_path TEXT;
  v_req_id UUID;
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

  v_idem := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
  IF v_idem IS NOT NULL THEN
    SELECT id, request_code, status, version
      INTO v_existing
      FROM public.requests
     WHERE idempotency_key = v_idem
       AND company_id = v_profile.company_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', TRUE,
        'request_id', v_existing.id,
        'request_code', v_existing.request_code,
        'status', v_existing.status,
        'version', v_existing.version
      );
    END IF;
  END IF;

  v_station_id := NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID;
  IF v_role = 'STATION_MGR' THEN
    IF v_station_id IS NULL OR NOT (v_station_id = ANY(COALESCE(v_profile.allowed_station_ids, '{}'::UUID[]))) THEN
      RAISE EXCEPTION 'RBAC_DENIED: Cua hang truong chi duoc lap de nghi cho tram duoc phan quyen!';
    END IF;
  ELSIF v_station_id IS NOT NULL THEN
    PERFORM 1
      FROM public.stations
     WHERE id = v_station_id
       AND company_id = v_profile.company_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Tram khong thuoc cong ty cua ban!';
    END IF;
  END IF;

  v_req_type := UPPER(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'request_type', '')), ''), 'PAYMENT'));
  IF v_req_type NOT IN ('PAYMENT', 'ADVANCE', 'PROPOSAL', 'REPORT', 'EXPENSE', 'SUPPLIER_PAY', 'PAYROLL') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Loai de nghi [%] khong hop le!', v_req_type;
  END IF;

  v_title := TRIM(COALESCE(p_payload->>'title', ''));
  v_amount := ROUND(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'amount', '')), '')::NUMERIC, 0), 2);
  IF v_title = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Bat buoc nhap tieu de de nghi!';
  END IF;
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: So tien de nghi phai lon hon 0!';
  END IF;

  v_attach_path := NULLIF(TRIM(COALESCE(p_payload->>'attachment_path', '')), '');
  IF NOT public.is_safe_storage_path(v_attach_path) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: Duong dan tep dinh kem khong hop le (cam data: hoac blob:)!';
  END IF;

  v_prefix := CASE
    WHEN v_req_type = 'ADVANCE' THEN 'TU'
    WHEN v_req_type = 'PROPOSAL' THEN 'TT'
    WHEN v_req_type = 'SUPPLIER_PAY' THEN 'UNC'
    ELSE REPLACE(UPPER(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'prefix', '')), ''), 'DNTT')), '#', '')
  END;

  v_req_code := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'request_code', '')), ''),
    '#' || public.next_voucher_no_tx(v_profile.company_id, v_prefix, (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE)
  );

  INSERT INTO public.requests (
    company_id, station_id, request_code, request_type, title,
    beneficiary_info, reason, partner_id, amount, status,
    is_tax_valid, is_printed, requester_name, requester_email,
    attachment_path, attachment_name, approvals,
    created_by, idempotency_key
  )
  VALUES (
    v_profile.company_id, v_station_id, v_req_code, v_req_type, v_title,
    COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'beneficiary_info', '')), ''), v_profile.full_name),
    NULLIF(TRIM(COALESCE(p_payload->>'reason', '')), ''),
    NULLIF(TRIM(COALESCE(p_payload->>'partner_id', '')), '')::UUID,
    v_amount, 'PENDING',
    COALESCE((p_payload->>'is_tax_valid')::BOOLEAN, TRUE),
    FALSE,
    v_profile.full_name, v_profile.email,
    v_attach_path,
    NULLIF(TRIM(COALESCE(p_payload->>'attachment_name', '')), ''),
    '[]'::JSONB,
    v_uid, v_idem
  )
  RETURNING id INTO v_req_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_station_id, v_uid, v_role, v_profile.full_name,
    'CREATE_REQUEST', 'requests', v_req_id::TEXT,
    jsonb_build_object('request_code', v_req_code, 'request_type', v_req_type, 'amount', v_amount),
    'SUCCESS', v_title
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'request_id', v_req_id,
    'request_code', v_req_code,
    'status', 'PENDING',
    'version', 1
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4.5 approve_request_rpc: Maker-Checker + chong deadlock (DIRECTOR duyet PENDING/CHECKED) + append approvals
-- -----------------------------------------------------------------------------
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
SET search_path = public, auth, extensions, pg_temp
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
  v_approval_entry JSONB;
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
    FROM public.requests
   WHERE id = p_request_id
     AND company_id = v_profile.company_id
   FOR UPDATE;

  IF FOUND THEN
    v_use_requests_tbl := TRUE;
  ELSE
    SELECT * INTO v_req
      FROM public.approval_requests
     WHERE id = p_request_id
       AND company_id = v_profile.company_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Khong tim thay de nghi chi trong cong ty!';
    END IF;
  END IF;

  IF v_req.version <> p_expected_version THEN
    RAISE EXCEPTION 'OPTIMISTIC_LOCK_CONFLICT: De nghi % da bi thay doi (version %, gui %)!',
      v_req.request_code, v_req.version, p_expected_version;
  END IF;

  -- Maker-Checker tuyet doi: nguoi lap KHONG bao gio tu kiem tra hoac tu duyet phieu cua minh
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

  -- Luong chong deadlock:
  --   ACCOUNTANT: PENDING -> CHECKED / REJECTED
  --   DIRECTOR  : PENDING -> APPROVED / REJECTED  VA  CHECKED -> APPROVED / REJECTED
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
    IF v_req.status NOT IN ('PENDING', 'CHECKED') THEN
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

  v_approval_entry := jsonb_build_object(
    'id', gen_random_uuid()::TEXT,
    'approver_id', v_uid,
    'approver_name', v_profile.full_name,
    'approver_role', v_caller_role,
    'action_status', v_target_status,
    'note', COALESCE(NULLIF(TRIM(COALESCE(p_rejection_reason, '')), ''), 'Da xu ly chung tu'),
    'acted_at', NOW()
  );

  IF v_use_requests_tbl THEN
    UPDATE public.requests
       SET status = v_target_status,
           checked_by = CASE WHEN v_target_status = 'CHECKED' THEN v_uid ELSE checked_by END,
           approved_by = CASE WHEN v_target_status IN ('APPROVED', 'REJECTED') THEN v_uid ELSE approved_by END,
           approved_at = CASE WHEN v_target_status IN ('APPROVED', 'REJECTED') THEN NOW() ELSE approved_at END,
           rejection_reason = CASE WHEN v_target_status = 'REJECTED' THEN p_rejection_reason ELSE rejection_reason END,
           approvals = COALESCE(approvals, '[]'::JSONB) || jsonb_build_array(v_approval_entry),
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

-- -----------------------------------------------------------------------------
-- 4.6 submit_cash_deposit_rpc: Tram bao nop tien ve Ngan hang / Quy VP (PENDING_CONFIRM)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_cash_deposit_rpc(p_payload JSONB)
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
  v_existing RECORD;
  v_station_id UUID;
  v_shift_id UUID;
  v_deposit_date DATE;
  v_amount NUMERIC(18,2);
  v_dest_type VARCHAR(20);
  v_target_acc VARCHAR(40);
  v_photo_path TEXT;
  v_deposit_id UUID;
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
  IF v_role NOT IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong co quyen lap phieu nop tien tram!';
  END IF;

  v_idem := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
  IF v_idem IS NOT NULL THEN
    SELECT id, status, amount, version
      INTO v_existing
      FROM public.cash_deposits
     WHERE idempotency_key = v_idem
       AND company_id = v_profile.company_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', TRUE,
        'cash_deposit_id', v_existing.id,
        'status', v_existing.status,
        'amount', v_existing.amount,
        'version', v_existing.version
      );
    END IF;
  END IF;

  v_station_id := NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID;
  IF v_station_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Thieu station_id khi nop tien!';
  END IF;

  IF v_role = 'STATION_MGR' AND NOT (v_station_id = ANY(COALESCE(v_profile.allowed_station_ids, '{}'::UUID[]))) THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong duoc bao nop tien cho tram khac!';
  END IF;

  PERFORM 1 FROM public.stations WHERE id = v_station_id AND company_id = v_profile.company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Tram khong thuoc cong ty cua ban!';
  END IF;

  v_shift_id := NULLIF(TRIM(COALESCE(p_payload->>'shift_log_id', '')), '')::UUID;
  IF v_shift_id IS NOT NULL THEN
    PERFORM 1
      FROM public.shift_logs
     WHERE id = v_shift_id
       AND company_id = v_profile.company_id
       AND station_id = v_station_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Ca chot % khong ton tai hoac khong thuoc tram nay!', v_shift_id;
    END IF;
  END IF;

  v_deposit_date := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'deposit_date', '')), '')::DATE,
    (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE
  );
  PERFORM public.assert_date_not_period_locked(v_profile.company_id, v_deposit_date, 'phieu nop tien tram');

  v_amount := ROUND(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'amount', '')), '')::NUMERIC, 0), 2);
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: So tien nop phai lon hon 0!';
  END IF;

  v_dest_type := CASE
    WHEN UPPER(COALESCE(p_payload->>'destination_type', 'BANK')) = 'OFFICE_CASH' THEN 'OFFICE_CASH'
    ELSE 'BANK'
  END;
  v_target_acc := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'target_account_code', '')), ''),
    CASE WHEN v_dest_type = 'OFFICE_CASH' THEN '1111-VP' ELSE '1121.VCB' END
  );

  v_photo_path := NULLIF(TRIM(COALESCE(p_payload->>'receipt_photo_path', '')), '');
  IF NOT public.is_safe_storage_path(v_photo_path) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: Duong dan anh bien lai nop tien khong hop le (cam data: hoac blob:)!';
  END IF;

  INSERT INTO public.cash_deposits (
    company_id, station_id, shift_log_id, deposit_date, amount,
    destination_type, target_account_code, depositor_name, status,
    receipt_photo_path, note, created_by, idempotency_key
  )
  VALUES (
    v_profile.company_id, v_station_id, v_shift_id, v_deposit_date, v_amount,
    v_dest_type, v_target_acc,
    COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'depositor_name', '')), ''), v_profile.full_name),
    'PENDING_CONFIRM',
    v_photo_path,
    NULLIF(TRIM(COALESCE(p_payload->>'note', '')), ''),
    v_uid, v_idem
  )
  RETURNING id INTO v_deposit_id;

  IF v_shift_id IS NOT NULL THEN
    UPDATE public.shift_logs
       SET bank_deposit_status = 'PENDING_CONFIRM',
           version = version + 1
     WHERE id = v_shift_id;
  END IF;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_station_id, v_uid, v_role, v_profile.full_name,
    'SUBMIT_CASH_DEPOSIT', 'cash_deposits', v_deposit_id::TEXT,
    jsonb_build_object(
      'shift_log_id', v_shift_id,
      'amount', v_amount,
      'destination_type', v_dest_type,
      'target_account_code', v_target_acc
    ),
    'SUCCESS', NULLIF(TRIM(COALESCE(p_payload->>'note', '')), '')
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'cash_deposit_id', v_deposit_id,
    'status', 'PENDING_CONFIRM',
    'amount', v_amount,
    'version', 1
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4.7 confirm_cash_deposit_rpc: Ke toan/Giam doc xac nhan / tu choi nop tien (cong don dung nhieu phieu/ca)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_cash_deposit_rpc(
  p_deposit_id UUID,
  p_expected_version INT,
  p_decision TEXT, -- 'CONFIRMED' | 'CONFIRM' | 'REJECTED' | 'REJECT'
  p_confirmed_amount NUMERIC DEFAULT NULL,
  p_destination_type TEXT DEFAULT NULL,
  p_target_account_code TEXT DEFAULT NULL,
  p_note TEXT DEFAULT NULL,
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
  v_action TEXT := UPPER(TRIM(COALESCE(p_decision, '')));
  v_target_status TEXT;
  v_dep RECORD;
  v_idem_rec RECORD;
  v_payload_hash TEXT;
  v_final_amount NUMERIC(18,2);
  v_final_dest VARCHAR(20);
  v_final_acc VARCHAR(40);
  v_sum_confirmed NUMERIC(18,2);
  v_pending_cnt INT;
  v_confirmed_cnt INT;
  v_rejected_cnt INT;
  v_next_shift_status VARCHAR(24);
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

  v_role := UPPER(COALESCE(v_profile.role_code, v_profile.role));
  IF v_role NOT IN ('DIRECTOR', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Chi Giam doc hoac Ke toan moi co quyen xac nhan/tu choi tien nop ve quy/ngan hang!';
  END IF;

  v_target_status := CASE
    WHEN v_action IN ('CONFIRM', 'CONFIRMED') THEN 'CONFIRMED'
    WHEN v_action IN ('REJECT', 'REJECTED') THEN 'REJECTED'
    ELSE NULL
  END;
  IF v_target_status IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Quyet dinh [%] khong hop le (phai la CONFIRMED hoac REJECTED)!', v_action;
  END IF;

  IF NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '') IS NOT NULL THEN
    v_payload_hash := encode(
      digest(
        convert_to(jsonb_build_object(
          'deposit_id', p_deposit_id,
          'expected_version', p_expected_version,
          'decision', v_target_status,
          'confirmed_amount', p_confirmed_amount
        )::TEXT, 'UTF8'),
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
        RAISE EXCEPTION 'IDEMPOTENCY_PAYLOAD_MISMATCH: Khoa idempotency_key da dung cho du lieu khac!';
      END IF;
      RETURN v_idem_rec.result_json || jsonb_build_object('idempotent_replay', TRUE);
    END IF;
  END IF;

  SELECT * INTO v_dep
    FROM public.cash_deposits
   WHERE id = p_deposit_id
     AND company_id = v_profile.company_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay phieu nop tien trong cong ty!';
  END IF;

  IF v_dep.version <> p_expected_version THEN
    RAISE EXCEPTION 'OPTIMISTIC_LOCK_CONFLICT: Phieu nop tien da bi thay doi (version %, gui %)!',
      v_dep.version, p_expected_version;
  END IF;

  IF v_dep.status <> 'PENDING_CONFIRM' THEN
    RAISE EXCEPTION 'INVALID_STATE: Chi xu ly duoc phieu o trang thai PENDING_CONFIRM (hien tai: %)!', v_dep.status;
  END IF;

  PERFORM public.assert_date_not_period_locked(v_profile.company_id, v_dep.deposit_date, 'xac nhan nop tien tram');

  v_final_dest := CASE
    WHEN UPPER(COALESCE(NULLIF(TRIM(COALESCE(p_destination_type, '')), ''), v_dep.destination_type)) = 'OFFICE_CASH' THEN 'OFFICE_CASH'
    ELSE 'BANK'
  END;
  v_final_acc := COALESCE(
    NULLIF(TRIM(COALESCE(p_target_account_code, '')), ''),
    CASE WHEN v_final_dest = 'OFFICE_CASH' THEN '1111-VP' ELSE v_dep.target_account_code END
  );

  IF v_target_status = 'CONFIRMED' THEN
    v_final_amount := ROUND(COALESCE(p_confirmed_amount, v_dep.amount), 2);
    IF v_final_amount <= 0 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: So tien xac nhan thuc thu phai lon hon 0!';
    END IF;
  ELSE
    v_final_amount := NULL;
  END IF;

  UPDATE public.cash_deposits
     SET status = v_target_status,
         confirmed_amount = v_final_amount,
         destination_type = v_final_dest,
         target_account_code = v_final_acc,
         confirmed_by = v_uid,
         confirmed_by_name = v_profile.full_name,
         confirmed_at = NOW(),
         rejection_reason = CASE WHEN v_target_status = 'REJECTED' THEN NULLIF(TRIM(COALESCE(p_note, '')), '') ELSE rejection_reason END,
         note = CASE WHEN v_target_status = 'CONFIRMED' AND NULLIF(TRIM(COALESCE(p_note, '')), '') IS NOT NULL THEN TRIM(p_note) ELSE note END,
         version = version + 1
   WHERE id = v_dep.id;

  -- Khoa chong ghi de khi 1 ca co >= 2 phieu nop tien: tinh SUM toan bo phieu CONFIRMED cua shift_log_id
  IF v_dep.shift_log_id IS NOT NULL THEN
    PERFORM 1 FROM public.shift_logs WHERE id = v_dep.shift_log_id FOR UPDATE;

    SELECT
      COALESCE(SUM(CASE WHEN status = 'CONFIRMED' THEN COALESCE(confirmed_amount, amount) ELSE 0 END), 0),
      COUNT(*) FILTER (WHERE status = 'PENDING_CONFIRM'),
      COUNT(*) FILTER (WHERE status = 'CONFIRMED'),
      COUNT(*) FILTER (WHERE status = 'REJECTED')
      INTO v_sum_confirmed, v_pending_cnt, v_confirmed_cnt, v_rejected_cnt
      FROM public.cash_deposits
     WHERE shift_log_id = v_dep.shift_log_id
       AND company_id = v_profile.company_id;

    v_next_shift_status := CASE
      WHEN v_pending_cnt > 0 THEN 'PENDING_CONFIRM'
      WHEN v_confirmed_cnt > 0 THEN 'CONFIRMED'
      WHEN v_rejected_cnt > 0 THEN 'REJECTED'
      ELSE NULL
    END;

    UPDATE public.shift_logs
       SET bank_deposited = v_sum_confirmed,
           bank_deposit_status = v_next_shift_status,
           bank_confirmed_at = CASE WHEN v_confirmed_cnt > 0 THEN NOW() ELSE bank_confirmed_at END,
           bank_confirmed_by = CASE WHEN v_confirmed_cnt > 0 THEN v_uid ELSE bank_confirmed_by END,
           target_destination = v_final_dest,
           target_bank_account = v_final_acc,
           version = version + 1
     WHERE id = v_dep.shift_log_id;
  END IF;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, before_data, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_dep.station_id, v_uid, v_role, v_profile.full_name,
    CASE WHEN v_target_status = 'CONFIRMED' THEN 'CONFIRM_CASH_DEPOSIT' ELSE 'REJECT_CASH_DEPOSIT' END,
    'cash_deposits', v_dep.id::TEXT,
    jsonb_build_object('status', v_dep.status, 'amount', v_dep.amount, 'version', v_dep.version),
    jsonb_build_object(
      'status', v_target_status,
      'confirmed_amount', v_final_amount,
      'destination_type', v_final_dest,
      'target_account_code', v_final_acc,
      'shift_bank_deposited_sum', v_sum_confirmed,
      'shift_bank_deposit_status', v_next_shift_status,
      'version', v_dep.version + 1
    ),
    'SUCCESS', NULLIF(TRIM(COALESCE(p_note, '')), '')
  );

  v_result := jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'cash_deposit_id', v_dep.id,
    'shift_log_id', v_dep.shift_log_id,
    'status', v_target_status,
    'confirmed_amount', v_final_amount,
    'shift_bank_deposited', v_sum_confirmed,
    'shift_bank_deposit_status', v_next_shift_status,
    'version', v_dep.version + 1
  );

  IF NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '') IS NOT NULL THEN
    INSERT INTO public.idempotency_keys (company_id, idempotency_key, payload_hash, result_json)
    VALUES (v_profile.company_id, TRIM(p_idempotency_key), v_payload_hash, v_result)
    ON CONFLICT (company_id, idempotency_key) DO NOTHING;
  END IF;

  RETURN v_result;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4.8 record_cash_count_rpc: Bien ban kiem ke ket sat tien mat (chan STATION_MGR kiem ke 1111-VP)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_cash_count_rpc(p_payload JSONB)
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
  v_existing RECORD;
  v_station_id UUID;
  v_safe_code VARCHAR(40);
  v_count_date DATE;
  v_book_amt NUMERIC(18,2);
  v_actual_amt NUMERIC(18,2);
  v_diff_amt NUMERIC(18,2);
  v_photo_path TEXT;
  v_log_id UUID;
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
  IF v_role NOT IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong co quyen lap bien ban kiem ke ket sat!';
  END IF;

  v_idem := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
  IF v_idem IS NOT NULL THEN
    SELECT id, safe_account_code, actual_amount, diff_amount
      INTO v_existing
      FROM public.cash_count_logs
     WHERE idempotency_key = v_idem
       AND company_id = v_profile.company_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', TRUE,
        'cash_count_id', v_existing.id,
        'safe_account_code', v_existing.safe_account_code,
        'actual_amount', v_existing.actual_amount,
        'diff_amount', v_existing.diff_amount
      );
    END IF;
  END IF;

  v_station_id := NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID;
  v_safe_code := UPPER(TRIM(COALESCE(p_payload->>'safe_account_code', '')));
  IF v_safe_code = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Bat buoc cung cap safe_account_code (VD: 1111-CH01 hoac 1111-VP)!';
  END IF;

  IF v_role = 'STATION_MGR' THEN
    IF v_station_id IS NULL OR v_safe_code = '1111-VP' THEN
      RAISE EXCEPTION 'RBAC_DENIED: Cua hang truong khong duoc kiem ke Quy Van phong (1111-VP)!';
    END IF;
    IF NOT (v_station_id = ANY(COALESCE(v_profile.allowed_station_ids, '{}'::UUID[]))) THEN
      RAISE EXCEPTION 'RBAC_DENIED: Khong duoc kiem ke ket cua tram khac!';
    END IF;
  ELSIF v_station_id IS NOT NULL THEN
    PERFORM 1 FROM public.stations WHERE id = v_station_id AND company_id = v_profile.company_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Tram khong thuoc cong ty cua ban!';
    END IF;
  END IF;

  v_count_date := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'count_date', '')), '')::DATE,
    (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE
  );
  PERFORM public.assert_date_not_period_locked(v_profile.company_id, v_count_date, 'bien ban kiem ke ket sat');

  v_photo_path := NULLIF(TRIM(COALESCE(p_payload->>'photo_path', '')), '');
  IF NOT public.is_safe_storage_path(v_photo_path) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: Duong dan anh kiem ke ket khong hop le (cam data: hoac blob:)!';
  END IF;

  v_book_amt := ROUND(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'book_amount', '')), '')::NUMERIC, 0), 2);
  v_actual_amt := ROUND(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'actual_amount', '')), '')::NUMERIC, 0), 2);
  IF v_actual_amt < 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Tien kiem dem thuc te phai >= 0!';
  END IF;
  v_diff_amt := ROUND(v_actual_amt - v_book_amt, 2);

  INSERT INTO public.cash_count_logs (
    company_id, station_id, safe_account_code, count_date,
    book_amount, actual_amount, diff_amount, denominations,
    photo_path, note, created_by, created_by_name, idempotency_key
  )
  VALUES (
    v_profile.company_id, v_station_id, v_safe_code, v_count_date,
    v_book_amt, v_actual_amt, v_diff_amt,
    COALESCE(p_payload->'denominations', '[]'::JSONB),
    v_photo_path,
    NULLIF(TRIM(COALESCE(p_payload->>'note', '')), ''),
    v_uid, v_profile.full_name, v_idem
  )
  RETURNING id INTO v_log_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_station_id, v_uid, v_role, v_profile.full_name,
    'RECORD_CASH_COUNT', 'cash_count_logs', v_log_id::TEXT,
    jsonb_build_object(
      'safe_account_code', v_safe_code,
      'count_date', v_count_date,
      'book_amount', v_book_amt,
      'actual_amount', v_actual_amt,
      'diff_amount', v_diff_amt
    ),
    'SUCCESS', NULLIF(TRIM(COALESCE(p_payload->>'note', '')), '')
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'cash_count_id', v_log_id,
    'safe_account_code', v_safe_code,
    'book_amount', v_book_amt,
    'actual_amount', v_actual_amt,
    'diff_amount', v_diff_amt
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4.9 get_station_safe_cash_summary_rpc: Tinh so du ket toan thoi gian tren PostgreSQL (chong tru trung)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_station_safe_cash_summary_rpc(
  p_station_id UUID DEFAULT NULL
)
RETURNS TABLE (
  station_id UUID,
  station_code VARCHAR(32),
  station_name TEXT,
  safe_cash_limit NUMERIC(18,2),
  shift_net_cash NUMERIC(18,2),
  confirmed_deposit_amount NUMERIC(18,2),
  pending_deposit_amount NUMERIC(18,2),
  safe_cash_balance NUMERIC(18,2),
  is_over_limit BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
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
  IF v_role NOT IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong co quyen xem tong hop ket tien mat tram!';
  END IF;

  IF p_station_id IS NOT NULL
     AND v_role = 'STATION_MGR'
     AND NOT (p_station_id = ANY(COALESCE(v_profile.allowed_station_ids, '{}'::UUID[]))) THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong duoc xem so du ket cua tram khac!';
  END IF;

  -- Cong thuc chong tru trung:
  --   shift_net_cash = SUM(cash_collected - shift_expense_amount - pump_calibration_amount + debt_collected_amount)
  --   confirmed_deposit_amount = SUM(COALESCE(confirmed_amount, amount)) tu cash_deposits WHERE status = 'CONFIRMED'
  --   pending_deposit_amount   = SUM(amount) tu cash_deposits WHERE status = 'PENDING_CONFIRM'
  --   safe_cash_balance = shift_net_cash - confirmed_deposit_amount (tuyet doi KHONG tru them shift_logs.bank_deposited)
  RETURN QUERY
  WITH scoped_stations AS (
    SELECT st.id, st.station_code, st.station_name, COALESCE(st.safe_cash_limit, 60000000)::NUMERIC(18,2) AS safe_limit
      FROM public.stations st
     WHERE st.company_id = v_profile.company_id
       AND (p_station_id IS NULL OR st.id = p_station_id)
       AND (
         v_role IN ('DIRECTOR', 'ACCOUNTANT')
         OR st.id = ANY(COALESCE(v_profile.allowed_station_ids, '{}'::UUID[]))
       )
  ),
  shift_agg AS (
    SELECT
      sl.station_id,
      COALESCE(SUM(
        COALESCE(sl.cash_collected, 0)
        - COALESCE(sl.shift_expense_amount, 0)
        - COALESCE(sl.pump_calibration_amount, 0)
        + COALESCE(sl.debt_collected_amount, 0)
      ), 0)::NUMERIC(18,2) AS net_cash
      FROM public.shift_logs sl
      JOIN scoped_stations ss ON ss.id = sl.station_id
     WHERE sl.company_id = v_profile.company_id
     GROUP BY sl.station_id
  ),
  deposit_agg AS (
    SELECT
      cd.station_id,
      COALESCE(SUM(CASE WHEN cd.status = 'CONFIRMED' THEN COALESCE(cd.confirmed_amount, cd.amount) ELSE 0 END), 0)::NUMERIC(18,2) AS confirmed_amt,
      COALESCE(SUM(CASE WHEN cd.status = 'PENDING_CONFIRM' THEN cd.amount ELSE 0 END), 0)::NUMERIC(18,2) AS pending_amt
      FROM public.cash_deposits cd
      JOIN scoped_stations ss ON ss.id = cd.station_id
     WHERE cd.company_id = v_profile.company_id
     GROUP BY cd.station_id
  )
  SELECT
    ss.id AS station_id,
    ss.station_code,
    ss.station_name,
    ss.safe_limit AS safe_cash_limit,
    COALESCE(sa.net_cash, 0)::NUMERIC(18,2) AS shift_net_cash,
    COALESCE(da.confirmed_amt, 0)::NUMERIC(18,2) AS confirmed_deposit_amount,
    COALESCE(da.pending_amt, 0)::NUMERIC(18,2) AS pending_deposit_amount,
    (COALESCE(sa.net_cash, 0) - COALESCE(da.confirmed_amt, 0))::NUMERIC(18,2) AS safe_cash_balance,
    ((COALESCE(sa.net_cash, 0) - COALESCE(da.confirmed_amt, 0)) > ss.safe_limit) AS is_over_limit
    FROM scoped_stations ss
    LEFT JOIN shift_agg sa ON sa.station_id = ss.id
    LEFT JOIN deposit_agg da ON da.station_id = ss.id
   ORDER BY ss.station_code ASC;
END;
$$;

-- Cap quyen EXECUTE tren 9 RPC cho authenticated (chan anon)
REVOKE ALL ON FUNCTION
  public.is_safe_storage_path(TEXT),
  public.is_safe_storage_paths(TEXT[]),
  public.assert_date_not_period_locked(UUID, DATE, TEXT),
  public.submit_shift_m16_rpc(JSONB),
  public.record_tank_loss_rpc(JSONB),
  public.record_tank_delivery_rpc(JSONB),
  public.create_request_rpc(JSONB),
  public.approve_request_rpc(UUID, INT, TEXT, TEXT, TEXT),
  public.submit_cash_deposit_rpc(JSONB),
  public.confirm_cash_deposit_rpc(UUID, INT, TEXT, NUMERIC, TEXT, TEXT, TEXT, TEXT),
  public.record_cash_count_rpc(JSONB),
  public.get_station_safe_cash_summary_rpc(UUID)
FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION
  public.is_safe_storage_path(TEXT),
  public.is_safe_storage_paths(TEXT[]),
  public.submit_shift_m16_rpc(JSONB),
  public.record_tank_loss_rpc(JSONB),
  public.record_tank_delivery_rpc(JSONB),
  public.create_request_rpc(JSONB),
  public.approve_request_rpc(UUID, INT, TEXT, TEXT, TEXT),
  public.submit_cash_deposit_rpc(JSONB),
  public.confirm_cash_deposit_rpc(UUID, INT, TEXT, NUMERIC, TEXT, TEXT, TEXT, TEXT),
  public.record_cash_count_rpc(JSONB),
  public.get_station_safe_cash_summary_rpc(UUID)
TO authenticated;

-- =============================================================================
-- 5. BAO MAT RLS (ENABLE + FORCE), QUYEN & CHONG XOA CUNG TREN 6 BANG DOT 3A
-- =============================================================================

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'shift_logs',
    'tank_losses',
    'tank_deliveries',
    'requests',
    'cash_deposits',
    'cash_count_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon;', t);
    EXECUTE format('REVOKE DELETE, TRUNCATE ON TABLE public.%I FROM authenticated;', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO authenticated;', t);
  END LOOP;
END $$;

-- 5.1 shift_logs (nang cap sang current_user_* + them UPDATE chi DIRECTOR/ACCOUNTANT)
DROP POLICY IF EXISTS shift_logs_select ON public.shift_logs;
DROP POLICY IF EXISTS shift_logs_insert ON public.shift_logs;
DROP POLICY IF EXISTS shift_logs_update_admin ON public.shift_logs;

CREATE POLICY shift_logs_select ON public.shift_logs
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY shift_logs_insert ON public.shift_logs
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND created_by = auth.uid()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY shift_logs_update_admin ON public.shift_logs
FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 5.2 tank_losses (nang cap sang current_user_is_active())
DROP POLICY IF EXISTS tank_losses_select ON public.tank_losses;
DROP POLICY IF EXISTS tank_losses_insert ON public.tank_losses;
DROP POLICY IF EXISTS tank_losses_update_admin ON public.tank_losses;

CREATE POLICY tank_losses_select ON public.tank_losses
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY tank_losses_insert ON public.tank_losses
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY tank_losses_update_admin ON public.tank_losses
FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 5.3 tank_deliveries
DROP POLICY IF EXISTS tank_deliveries_select ON public.tank_deliveries;
DROP POLICY IF EXISTS tank_deliveries_insert ON public.tank_deliveries;
DROP POLICY IF EXISTS tank_deliveries_update_admin ON public.tank_deliveries;

CREATE POLICY tank_deliveries_select ON public.tank_deliveries
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY tank_deliveries_insert ON public.tank_deliveries
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND created_by = auth.uid()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY tank_deliveries_update_admin ON public.tank_deliveries
FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 5.4 requests (bo sung UPDATE cho DIRECTOR/ACCOUNTANT; STATION_MGR/SALES khong tu sua status)
DROP POLICY IF EXISTS requests_select ON public.requests;
DROP POLICY IF EXISTS requests_insert ON public.requests;
DROP POLICY IF EXISTS requests_update_admin ON public.requests;

CREATE POLICY requests_select ON public.requests
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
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

CREATE POLICY requests_insert ON public.requests
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND created_by = auth.uid()
  AND status = 'PENDING'
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY requests_update_admin ON public.requests
FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 5.5 cash_deposits (STATION_MGR chi tao PENDING_CONFIRM dung tram; CHI DIRECTOR/ACCOUNTANT duoc UPDATE)
DROP POLICY IF EXISTS cash_deposits_select ON public.cash_deposits;
DROP POLICY IF EXISTS cash_deposits_insert ON public.cash_deposits;
DROP POLICY IF EXISTS cash_deposits_update_admin ON public.cash_deposits;

CREATE POLICY cash_deposits_select ON public.cash_deposits
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY cash_deposits_insert ON public.cash_deposits
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND created_by = auth.uid()
  AND status = 'PENDING_CONFIRM'
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY cash_deposits_update_admin ON public.cash_deposits
FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 5.6 cash_count_logs (STATION_MGR chi xem/tao dung tram, BI CHAN 1111-VP station_id IS NULL)
DROP POLICY IF EXISTS cash_count_logs_select ON public.cash_count_logs;
DROP POLICY IF EXISTS cash_count_logs_insert ON public.cash_count_logs;
DROP POLICY IF EXISTS cash_count_logs_update_admin ON public.cash_count_logs;

CREATE POLICY cash_count_logs_select ON public.cash_count_logs
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id IS NOT NULL
      AND safe_account_code <> '1111-VP'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY cash_count_logs_insert ON public.cash_count_logs
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND created_by = auth.uid()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id IS NOT NULL
      AND safe_account_code <> '1111-VP'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY cash_count_logs_update_admin ON public.cash_count_logs
FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- =============================================================================
-- 6. CHUAN HOA STORAGE RLS BUCKET erp-attachments (+ POLICY DELETE 10 PHUT ROLLBACK)
-- =============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'erp-attachments',
  'erp-attachments',
  FALSE,
  5242880, -- 5 MB
  ARRAY['image/webp', 'image/jpeg', 'image/png', 'application/pdf', 'application/xml', 'text/xml']
)
ON CONFLICT (id) DO UPDATE SET
  public = FALSE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS erp_attachments_select ON storage.objects;
DROP POLICY IF EXISTS erp_attachments_insert ON storage.objects;
DROP POLICY IF EXISTS erp_attachments_delete ON storage.objects;

CREATE POLICY erp_attachments_select ON storage.objects
FOR SELECT TO authenticated
USING (
  bucket_id = 'erp-attachments'
  AND public.current_user_is_active()
  AND (storage.foldername(name))[1] = public.current_user_company_id()::TEXT
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND (storage.foldername(name))[2] = ANY(
        ARRAY(SELECT UNNEST(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))::TEXT)
      )
    )
    OR (
      public.current_user_role_code() = 'SALES'
      AND (
        (storage.foldername(name))[2] IN ('sales-b2b', 'contracts', 'VP')
        OR (storage.foldername(name))[2] = ANY(
          ARRAY(SELECT UNNEST(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))::TEXT)
        )
      )
    )
  )
);

CREATE POLICY erp_attachments_insert ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'erp-attachments'
  AND public.current_user_is_active()
  AND (storage.foldername(name))[1] = public.current_user_company_id()::TEXT
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND (storage.foldername(name))[2] = ANY(
        ARRAY(SELECT UNNEST(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))::TEXT)
      )
    )
    OR (
      public.current_user_role_code() = 'SALES'
      AND (
        (storage.foldername(name))[2] IN ('sales-b2b', 'contracts', 'VP')
        OR (storage.foldername(name))[2] = ANY(
          ARRAY(SELECT UNNEST(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))::TEXT)
        )
      )
    )
  )
);

-- Policy DELETE an toan:
--   DIRECTOR/ACCOUNTANT: xoa trong <company_id>/...
--   STATION_MGR/SALES  : CHI xoa file cua chinh minh (owner = auth.uid()) trong pham vi tram/VP
--                        VA trong vong 10 phut sau upload (du de rollback file mo coi khi RPC loi, chan xoa anh ca cu)
CREATE POLICY erp_attachments_delete ON storage.objects
FOR DELETE TO authenticated
USING (
  bucket_id = 'erp-attachments'
  AND public.current_user_is_active()
  AND (storage.foldername(name))[1] = public.current_user_company_id()::TEXT
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      owner = auth.uid()
      AND created_at > NOW() - INTERVAL '10 minutes'
      AND (
        (
          public.current_user_role_code() = 'STATION_MGR'
          AND (storage.foldername(name))[2] = ANY(
            ARRAY(SELECT UNNEST(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))::TEXT)
          )
        )
        OR (
          public.current_user_role_code() = 'SALES'
          AND (
            (storage.foldername(name))[2] IN ('sales-b2b', 'contracts', 'VP')
            OR (storage.foldername(name))[2] = ANY(
              ARRAY(SELECT UNNEST(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))::TEXT)
            )
          )
        )
      )
    )
  )
);

-- =============================================================================
-- 7. BAT SUPABASE REALTIME PUBLICATION AN TOAN CHO 6 BANG VAN HANH DOT 3A
-- =============================================================================

DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_tbl IN ARRAY ARRAY[
      'shift_logs',
      'tank_losses',
      'tank_deliveries',
      'requests',
      'cash_deposits',
      'cash_count_logs'
    ]
    LOOP
      IF NOT EXISTS (
        SELECT 1
          FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime'
           AND schemaname = 'public'
           AND tablename = v_tbl
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', v_tbl);
      END IF;
    END LOOP;
  END IF;
END $$;
