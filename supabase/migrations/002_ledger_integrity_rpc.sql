-- =============================================================================
-- MIGRATION 002: APPEND-ONLY LEDGER, CONSTRAINT TRIGGERS, SEQUENCE & ATOMIC RPC
-- ERP Xang Dau - Chuan TT99/2025/TT-BTC
-- =============================================================================

-- Tao khung bang audit_logs de cac RPC ghi log truc tiep trong transaction;
-- RLS + khoa UPDATE/DELETE tuyet doi duoc thiet lap trong Migration 003.
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
  actor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_role VARCHAR(24),
  actor_name TEXT,
  action VARCHAR(80) NOT NULL,
  table_name VARCHAR(60),
  record_id TEXT,
  before_data JSONB,
  after_data JSONB,
  status VARCHAR(20) NOT NULL DEFAULT 'SUCCESS' CHECK (status IN ('SUCCESS', 'BLOCKED', 'FAILED')),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- =============================================================================
-- 1. APPEND-ONLY SO CAI: CAM UPDATE / DELETE CHUNG TU DA POSTED
-- =============================================================================
CREATE OR REPLACE FUNCTION public.enforce_vouchers_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('POSTED', 'REVERSED') THEN
      RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: Khong duoc xoa chung tu % da ghi so (%). Hay dung reverse_voucher_rpc de lap but toan dao!', OLD.voucher_no, OLD.status;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.status IN ('POSTED', 'REVERSED') THEN
      RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: Chung tu % da ghi so (%) la bat bien. Khong duoc sua truc tiep!', OLD.voucher_no, OLD.status;
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_vouchers_immutable ON public.vouchers;
CREATE TRIGGER trg_vouchers_immutable
BEFORE UPDATE OR DELETE ON public.vouchers
FOR EACH ROW EXECUTE FUNCTION public.enforce_vouchers_append_only();

CREATE OR REPLACE FUNCTION public.enforce_voucher_lines_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_parent_status VARCHAR(16);
  v_parent_no VARCHAR(40);
BEGIN
  SELECT status, voucher_no
    INTO v_parent_status, v_parent_no
    FROM public.vouchers
   WHERE id = COALESCE(NEW.voucher_id, OLD.voucher_id);

  IF v_parent_status IN ('POSTED', 'REVERSED') THEN
    RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: Khong duoc % dong dinh khoan cua chung tu % da ghi so (%)!', TG_OP, v_parent_no, v_parent_status;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_voucher_lines_immutable ON public.voucher_lines;
CREATE TRIGGER trg_voucher_lines_immutable
BEFORE INSERT OR UPDATE OR DELETE ON public.voucher_lines
FOR EACH ROW EXECUTE FUNCTION public.enforce_voucher_lines_append_only();

-- =============================================================================
-- 2. CONSTRAINT TRIGGER (DEFERRABLE INITIALLY DEFERRED):
--    KIEM TRA CAN BANG NO = CO VA LOCK_DATE TAI THOI DIEM COMMIT
-- =============================================================================
CREATE OR REPLACE FUNCTION public.verify_posted_voucher_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_voucher_id UUID;
  v_voucher RECORD;
  v_sum_debit NUMERIC(18,2);
  v_sum_credit NUMERIC(18,2);
  v_line_count INT;
  v_lock_date DATE;
BEGIN
  v_voucher_id := CASE WHEN TG_TABLE_NAME = 'vouchers' THEN COALESCE(NEW.id, OLD.id) ELSE COALESCE(NEW.voucher_id, OLD.voucher_id) END;
  IF v_voucher_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_voucher FROM public.vouchers WHERE id = v_voucher_id;
  IF NOT FOUND OR v_voucher.status <> 'POSTED' THEN
    RETURN NULL;
  END IF;

  -- Kiem tra lock_date cap Database
  SELECT MAX(lock_date) INTO v_lock_date
    FROM public.period_locks
   WHERE company_id = v_voucher.company_id
     AND is_active = TRUE;

  IF v_lock_date IS NOT NULL AND v_voucher.voucher_date <= v_lock_date THEN
    RAISE EXCEPTION 'PERIOD_LOCKED: Chung tu % co ngay % <= ngay khoa so (%). Khong the ghi so!', v_voucher.voucher_no, v_voucher.voucher_date, v_lock_date;
  END IF;

  -- Kiem tra can bang Tong No = Tong Co va co it nhat 1 dong
  SELECT COUNT(*), COALESCE(SUM(debit_amount), 0), COALESCE(SUM(credit_amount), 0)
    INTO v_line_count, v_sum_debit, v_sum_credit
    FROM public.voucher_lines
   WHERE voucher_id = v_voucher_id;

  IF v_line_count = 0 THEN
    RAISE EXCEPTION 'UNBALANCED_VOUCHER: Chung tu % khong co dong dinh khoan nao!', v_voucher.voucher_no;
  END IF;

  IF v_sum_debit <= 0 OR v_sum_debit <> v_sum_credit THEN
    RAISE EXCEPTION 'UNBALANCED_VOUCHER: Chung tu % mat can doi (Tong No = %, Tong Co = %)!', v_voucher.voucher_no, v_sum_debit, v_sum_credit;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_verify_voucher_on_vouchers ON public.vouchers;
CREATE CONSTRAINT TRIGGER trg_verify_voucher_on_vouchers
AFTER INSERT OR UPDATE ON public.vouchers
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.verify_posted_voucher_integrity();

DROP TRIGGER IF EXISTS trg_verify_voucher_on_lines ON public.voucher_lines;
CREATE CONSTRAINT TRIGGER trg_verify_voucher_on_lines
AFTER INSERT OR UPDATE OR DELETE ON public.voucher_lines
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.verify_posted_voucher_integrity();

-- =============================================================================
-- 3. CAP SO CHUNG TU AN TOAN DONG THOI (SEQUENCE PER COMPANY + PREFIX + YYMM)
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
BEGIN
  v_clean_prefix := UPPER(TRIM(COALESCE(p_prefix, 'NVK')));
  v_yymm := TO_CHAR(COALESCE(p_voucher_date, CURRENT_DATE), 'YYMM');

  INSERT INTO public.voucher_sequences (company_id, prefix, year_month, last_seq)
  VALUES (p_company_id, v_clean_prefix, v_yymm, 1)
  ON CONFLICT (company_id, prefix, year_month)
  DO UPDATE SET
    last_seq = public.voucher_sequences.last_seq + 1,
    updated_at = NOW()
  RETURNING last_seq INTO v_seq;

  RETURN v_clean_prefix || '-' || v_yymm || '-' || LPAD(v_seq::TEXT, 4, '0');
END;
$$;

-- Helper cap nhat bang tong hop account_period_balances trong cung transaction
CREATE OR REPLACE FUNCTION public.apply_voucher_to_period_balances_tx(p_voucher_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_voucher RECORD;
  v_period VARCHAR(7);
  v_ln RECORD;
  v_parent_dr VARCHAR(20);
  v_parent_cr VARCHAR(20);
BEGIN
  SELECT * INTO v_voucher FROM public.vouchers WHERE id = p_voucher_id;
  IF NOT FOUND OR v_voucher.status <> 'POSTED' THEN
    RETURN;
  END IF;

  v_period := TO_CHAR(v_voucher.voucher_date, 'YYYY-MM');

  FOR v_ln IN SELECT * FROM public.voucher_lines WHERE voucher_id = p_voucher_id LOOP
    SELECT COALESCE(parent_standard_code, LEFT(v_ln.debit_account, 3))
      INTO v_parent_dr
      FROM public.chart_of_accounts
     WHERE company_id = v_voucher.company_id AND account_code = v_ln.debit_account
     LIMIT 1;
    v_parent_dr := COALESCE(v_parent_dr, LEFT(v_ln.debit_account, 3));

    SELECT COALESCE(parent_standard_code, LEFT(v_ln.credit_account, 3))
      INTO v_parent_cr
      FROM public.chart_of_accounts
     WHERE company_id = v_voucher.company_id AND account_code = v_ln.credit_account
     LIMIT 1;
    v_parent_cr := COALESCE(v_parent_cr, LEFT(v_ln.credit_account, 3));

    -- Tang Phat sinh No cho debit_account
    INSERT INTO public.account_period_balances (
      company_id, station_id, period_month, account_code, parent_standard_code,
      period_debit, closing_debit, last_rebuilt_at
    )
    VALUES (
      v_voucher.company_id, COALESCE(v_ln.station_id, v_voucher.station_id), v_period,
      v_ln.debit_account, v_parent_dr, v_ln.debit_amount, v_ln.debit_amount, NOW()
    )
    ON CONFLICT (company_id, COALESCE(station_id, '00000000-0000-0000-0000-000000000000'::UUID), period_month, account_code)
    DO UPDATE SET
      period_debit = public.account_period_balances.period_debit + EXCLUDED.period_debit,
      closing_debit = public.account_period_balances.closing_debit + EXCLUDED.period_debit,
      last_rebuilt_at = NOW(),
      version = public.account_period_balances.version + 1;

    -- Tang Phat sinh Co cho credit_account
    INSERT INTO public.account_period_balances (
      company_id, station_id, period_month, account_code, parent_standard_code,
      period_credit, closing_credit, last_rebuilt_at
    )
    VALUES (
      v_voucher.company_id, COALESCE(v_ln.station_id, v_voucher.station_id), v_period,
      v_ln.credit_account, v_parent_cr, v_ln.credit_amount, v_ln.credit_amount, NOW()
    )
    ON CONFLICT (company_id, COALESCE(station_id, '00000000-0000-0000-0000-000000000000'::UUID), period_month, account_code)
    DO UPDATE SET
      period_credit = public.account_period_balances.period_credit + EXCLUDED.period_credit,
      closing_credit = public.account_period_balances.closing_credit + EXCLUDED.period_credit,
      last_rebuilt_at = NOW(),
      version = public.account_period_balances.version + 1;
  END LOOP;
END;
$$;

-- =============================================================================
-- 4. ATOMIC RPC 1: post_voucher_rpc (GHI SO CHUNG TU DA DONG CHUAN TT99)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.post_voucher_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_idem TEXT;
  v_existing RECORD;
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
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Nguoi dung chua dang nhap!';
  END IF;

  SELECT * INTO v_profile FROM public.user_profiles WHERE id = v_uid AND is_active = TRUE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN: Tai khoan khong ton tai hoac da bi vo hieu hoa!';
  END IF;

  -- Idempotency check
  v_idem := NULLIF(TRIM(p_payload->>'idempotency_key'), '');
  IF v_idem IS NOT NULL THEN
    SELECT id, voucher_no, status, total_amount
      INTO v_existing
      FROM public.vouchers
     WHERE idempotency_key = v_idem;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', TRUE,
        'voucher_id', v_existing.id,
        'voucher_no', v_existing.voucher_no,
        'status', v_existing.status,
        'total_amount', v_existing.total_amount
      );
    END IF;
  END IF;

  v_vtype := UPPER(COALESCE(p_payload->>'voucher_type', 'NVK'));
  v_vdate := COALESCE((p_payload->>'voucher_date')::DATE, CURRENT_DATE);
  v_station_id := NULLIF(p_payload->>'station_id', '')::UUID;

  -- Kiem tra pham vi quyen theo role (KHONG tin company_id tu frontend)
  IF v_profile.role = 'STATION_MGR' THEN
    IF v_vtype NOT IN ('PT', 'PC', 'KKQ', 'PNK', 'PXK', 'M16') THEN
      RAISE EXCEPTION 'RBAC_DENIED: Cua hang truong khong co quyen lap loai chung tu %!', v_vtype;
    END IF;
    IF v_station_id IS NULL OR NOT (v_station_id = ANY(v_profile.allowed_station_ids)) THEN
      RAISE EXCEPTION 'RBAC_DENIED: Tram % khong thuoc pham vi quan ly cua Cua hang truong!', v_station_id;
    END IF;
  ELSIF v_profile.role = 'SALES' THEN
    IF v_vtype NOT IN ('PT', 'BC', 'PXK', 'BBDCCN') THEN
      RAISE EXCEPTION 'RBAC_DENIED: Nhan vien kinh doanh chi duoc thao tac chung tu ban hang/thu no (131)!';
    END IF;
  END IF;

  SELECT MAX(lock_date) INTO v_lock_date
    FROM public.period_locks
   WHERE company_id = v_profile.company_id AND is_active = TRUE;

  IF v_lock_date IS NOT NULL AND v_vdate <= v_lock_date THEN
    RAISE EXCEPTION 'PERIOD_LOCKED: Ngay chung tu % <= ngay khoa so (%). Hay dung reverse_voucher_rpc de lap dieu chinh!', v_vdate, v_lock_date;
  END IF;

  -- Neu la cap nhat tu DRAFT len POSTED -> kiem tra Optimistic Locking (version)
  v_draft_id := NULLIF(p_payload->>'draft_voucher_id', '')::UUID;
  v_expected_version := NULLIF(p_payload->>'expected_version', '')::INT;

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
      RAISE EXCEPTION 'CONFLICT_OR_LOCKED: Chung tu nhap da bi thay doi boi phien khac hoac da POSTED!';
    END IF;
  ELSE
    v_vno := public.next_voucher_no_tx(v_profile.company_id, v_vtype, v_vdate);
    INSERT INTO public.vouchers (
      company_id, station_id, voucher_no, voucher_type, voucher_date, status,
      description, partner_id, adjusted_voucher_id, requires_tax_amendment,
      khbs_status, is_internal_transfer, is_auto, source_module, source_ref_id,
      created_by, idempotency_key
    )
    VALUES (
      v_profile.company_id,
      v_station_id,
      v_vno,
      v_vtype,
      v_vdate,
      'DRAFT',
      COALESCE(NULLIF(TRIM(p_payload->>'description'), ''), 'Chung tu ke toan TT99'),
      NULLIF(p_payload->>'partner_id', '')::UUID,
      NULLIF(p_payload->>'adjusted_voucher_id', '')::UUID,
      COALESCE((p_payload->>'requires_tax_amendment')::BOOLEAN, FALSE),
      NULLIF(p_payload->>'khbs_status', ''),
      COALESCE((p_payload->>'is_internal_transfer')::BOOLEAN, FALSE),
      COALESCE((p_payload->>'is_auto')::BOOLEAN, FALSE),
      NULLIF(p_payload->>'source_module', ''),
      NULLIF(p_payload->>'source_ref_id', ''),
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
    v_partner_id := NULLIF(v_line->>'partner_id', '')::UUID;
    v_line_station_id := COALESCE(NULLIF(v_line->>'station_id', '')::UUID, v_station_id);

    IF v_dr_acc = '' OR v_cr_acc = '' OR v_dr_acc = v_cr_acc THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Dong % co TK No/Co khong hop le hoac trung nhau!', v_line_idx;
    END IF;
    IF v_dr_amt <= 0 OR v_cr_amt <= 0 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Dong % co so tien <= 0!', v_line_idx;
    END IF;
    IF (v_dr_acc ~ '^(131|331|141)' OR v_cr_acc ~ '^(131|331|141)') AND v_partner_id IS NULL THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Dong % dinh khoan TK %/% bat buoc chon Doi tuong (partner_id)!', v_line_idx, v_dr_acc, v_cr_acc;
    END IF;
    IF (v_dr_acc ~ '^(511|632|641)' OR v_cr_acc ~ '^(511|632|641)') AND v_line_station_id IS NULL THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Dong % dinh khoan TK %/% bat buoc chon Tram/Don vi (station_id)!', v_line_idx, v_dr_acc, v_cr_acc;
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
      NULLIF(v_line->>'fuel_category_id', '')::UUID,
      NULLIF(v_line->>'quantity', '')::NUMERIC,
      NULLIF(v_line->>'unit_price', '')::NUMERIC,
      COALESCE((v_line->>'is_tax_valid')::BOOLEAN, TRUE),
      COALESCE((v_line->>'tax_non_deductible_b4')::BOOLEAN, v_dr_acc LIKE '811%')
    );
  END LOOP;

  IF v_total_dr <> v_total_cr THEN
    RAISE EXCEPTION 'UNBALANCED_VOUCHER: Tong No (%) khac Tong Co (%)!', v_total_dr, v_total_cr;
  END IF;

  -- Chot sang POSTED (Constraint Trigger DEFERRABLE se kiem tra lai khi COMMIT)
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
    v_profile.company_id, v_station_id, v_uid, v_profile.role, v_profile.full_name,
    'POST_VOUCHER', 'vouchers', v_voucher_id::TEXT,
    jsonb_build_object('voucher_no', v_vno, 'voucher_type', v_vtype, 'voucher_date', v_vdate, 'total_amount', v_total_dr),
    'SUCCESS'
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'voucher_id', v_voucher_id,
    'voucher_no', v_vno,
    'status', 'POSTED',
    'total_amount', v_total_dr
  );
END;
$$;

-- =============================================================================
-- 5. ATOMIC RPC 2: submit_shift_m16_rpc (CHOT CA M16 + CHAN BON AM + GHI SO)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.submit_shift_m16_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_idem TEXT;
  v_existing_shift RECORD;
  v_station_id UUID;
  v_shift_date DATE;
  v_shift_code TEXT;
  v_tank_id UUID;
  v_tank RECORD;
  v_sold_liters NUMERIC(18,3);
  v_allow_override BOOLEAN := COALESCE((p_payload->>'allow_negative_override')::BOOLEAN, FALSE);
  v_override_reason TEXT := TRIM(COALESCE(p_payload->>'override_reason', ''));
  v_egas_rev NUMERIC(18,2);
  v_cash_col NUMERIC(18,2);
  v_qr_col NUMERIC(18,2);
  v_pos_col NUMERIC(18,2);
  v_credit_amt NUMERIC(18,2);
  v_bank_dep NUMERIC(18,2);
  v_station_code TEXT;
  v_cash_acc TEXT;
  v_lines JSONB := '[]'::JSONB;
  v_voucher_res JSONB;
  v_voucher_id UUID;
  v_shift_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Nguoi dung chua dang nhap!';
  END IF;

  SELECT * INTO v_profile FROM public.user_profiles WHERE id = v_uid AND is_active = TRUE;
  IF NOT FOUND OR v_profile.role NOT IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong co quyen chot ca M16!';
  END IF;

  v_idem := NULLIF(TRIM(p_payload->>'idempotency_key'), '');
  IF v_idem IS NOT NULL THEN
    SELECT id, shift_code, voucher_id INTO v_existing_shift FROM public.shift_logs WHERE idempotency_key = v_idem;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', TRUE,
        'shift_id', v_existing_shift.id,
        'shift_code', v_existing_shift.shift_code,
        'voucher_id', v_existing_shift.voucher_id
      );
    END IF;
  END IF;

  v_station_id := NULLIF(p_payload->>'station_id', '')::UUID;
  IF v_station_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Thieu station_id khi chot ca M16!';
  END IF;

  IF v_profile.role = 'STATION_MGR' AND NOT (v_station_id = ANY(v_profile.allowed_station_ids)) THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong duoc chot ca cho tram khac!';
  END IF;

  SELECT station_code INTO v_station_code FROM public.stations WHERE id = v_station_id AND company_id = v_profile.company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Tram khong thuoc cong ty cua ban!';
  END IF;

  v_shift_date := COALESCE((p_payload->>'shift_date')::DATE, CURRENT_DATE);
  v_shift_code := COALESCE(NULLIF(TRIM(p_payload->>'shift_code'), ''), public.next_voucher_no_tx(v_profile.company_id, 'M16', v_shift_date));

  -- Chan ton kho / bon am neu co tank_id & sold_liters
  v_tank_id := NULLIF(p_payload->>'tank_id', '')::UUID;
  v_sold_liters := COALESCE((p_payload->>'sold_liters')::NUMERIC, 0);
  IF v_tank_id IS NOT NULL AND v_sold_liters > 0 THEN
    SELECT * INTO v_tank FROM public.tanks WHERE id = v_tank_id AND station_id = v_station_id FOR UPDATE;
    IF FOUND AND (v_tank.current_book_liters - v_sold_liters) < 0 THEN
      IF NOT (v_profile.role IN ('ACCOUNTANT', 'DIRECTOR') AND v_allow_override AND LENGTH(v_override_reason) >= 5) THEN
        RAISE EXCEPTION 'NEGATIVE_STOCK_BLOCKED: Xuat % L lam ton bon % am (% L). Can Ke toan truong phe duyet ghi de co ly do!',
          v_sold_liters, v_tank.tank_code, (v_tank.current_book_liters - v_sold_liters);
      END IF;
      INSERT INTO public.audit_logs (
        company_id, station_id, actor_id, actor_role, actor_name,
        action, table_name, record_id, after_data, status, note
      )
      VALUES (
        v_profile.company_id, v_station_id, v_uid, v_profile.role, v_profile.full_name,
        'NEGATIVE_STOCK_OVERRIDE', 'tanks', v_tank_id::TEXT,
        jsonb_build_object('sold_liters', v_sold_liters, 'before_liters', v_tank.current_book_liters),
        'SUCCESS', v_override_reason
      );
    END IF;
    IF FOUND THEN
      UPDATE public.tanks
         SET current_book_liters = GREATEST(0, current_book_liters - v_sold_liters),
             version = version + 1
       WHERE id = v_tank_id;
    END IF;
  END IF;

  v_egas_rev := ROUND(COALESCE((p_payload->>'egas_revenue')::NUMERIC, 0), 2);
  v_cash_col := ROUND(COALESCE((p_payload->>'cash_collected')::NUMERIC, 0), 2);
  v_qr_col := ROUND(COALESCE((p_payload->>'qr_collected')::NUMERIC, 0), 2);
  v_pos_col := ROUND(COALESCE((p_payload->>'pos_collected')::NUMERIC, 0), 2);
  v_credit_amt := ROUND(COALESCE((p_payload->>'credit_sales_amount')::NUMERIC, 0), 2);
  v_bank_dep := ROUND(COALESCE((p_payload->>'bank_deposited')::NUMERIC, 0), 2);

  v_cash_acc := '1111-' || REPLACE(v_station_code, 'HSP-', '');

  IF v_cash_col > 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'description', 'Doanh thu tien mat ca ' || v_shift_code,
      'debit_account', v_cash_acc, 'credit_account', '5111', 'amount', v_cash_col, 'station_id', v_station_id
    ));
  END IF;
  IF v_qr_col > 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'description', 'Doanh thu QR chuyen khoan ca ' || v_shift_code,
      'debit_account', COALESCE(p_payload->>'qr_bank_account', '1121.ACB'), 'credit_account', '5111', 'amount', v_qr_col, 'station_id', v_station_id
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
      'description', 'Chot ca ban le M16 so ' || v_shift_code || ' (' || v_station_code || ')',
      'is_auto', TRUE,
      'source_module', 'SHIFT_M16',
      'source_ref_id', v_shift_code,
      'lines', v_lines
    ));
    v_voucher_id := (v_voucher_res->>'voucher_id')::UUID;
  END IF;

  INSERT INTO public.shift_logs (
    company_id, station_id, shift_code, shift_date, shift_type, seller_name,
    nozzle_readings, lube_sales, egas_revenue, cash_collected, qr_collected,
    pos_collected, credit_sales_amount, bank_deposited, bank_deposit_status,
    voucher_id, status, created_by, idempotency_key
  )
  VALUES (
    v_profile.company_id, v_station_id, v_shift_code, v_shift_date,
    COALESCE(p_payload->>'shift_type', 'CA_NGAY'),
    COALESCE(p_payload->>'seller_name', v_profile.full_name),
    COALESCE(p_payload->'nozzle_readings', '[]'::JSONB),
    COALESCE(p_payload->'lube_sales', '[]'::JSONB),
    v_egas_rev, v_cash_col, v_qr_col, v_pos_col, v_credit_amt, v_bank_dep,
    CASE WHEN v_bank_dep > 0 THEN 'PENDING_CONFIRM' ELSE NULL END,
    v_voucher_id, 'CONFIRMED', v_uid, v_idem
  )
  RETURNING id INTO v_shift_id;

  RETURN jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'shift_id', v_shift_id,
    'shift_code', v_shift_code,
    'voucher_id', v_voucher_id
  );
END;
$$;

-- =============================================================================
-- 6. ATOMIC RPC 3: approve_request_rpc (MAKER-CHECKER + OPTIMISTIC LOCKING)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.approve_request_rpc(
  p_request_id UUID,
  p_expected_version INT,
  p_decision TEXT, -- 'APPROVED' | 'REJECTED'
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
  v_company RECORD;
  v_req RECORD;
  v_decision TEXT := UPPER(TRIM(COALESCE(p_decision, '')));
  v_is_self_approval BOOLEAN := FALSE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Nguoi dung chua dang nhap!';
  END IF;

  SELECT * INTO v_profile FROM public.user_profiles WHERE id = v_uid AND is_active = TRUE;
  IF NOT FOUND OR v_profile.role NOT IN ('DIRECTOR', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Chi Giam doc hoac Ke toan truong moi co quyen phe duyet!';
  END IF;

  IF v_decision NOT IN ('APPROVED', 'REJECTED') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Quyet dinh phai la APPROVED hoac REJECTED!';
  END IF;

  IF NULLIF(TRIM(p_idempotency_key), '') IS NOT NULL THEN
    SELECT * INTO v_req
      FROM public.approval_requests
     WHERE id = p_request_id AND idempotency_key = p_idempotency_key AND status = v_decision;
    IF FOUND THEN
      RETURN jsonb_build_object('success', TRUE, 'idempotent_replay', TRUE, 'request_id', v_req.id, 'status', v_req.status, 'version', v_req.version);
    END IF;
  END IF;

  SELECT * INTO v_req
    FROM public.approval_requests
   WHERE id = p_request_id AND company_id = v_profile.company_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay de nghi chi trong cong ty!';
  END IF;

  -- Optimistic Locking check
  IF v_req.version <> p_expected_version THEN
    RAISE EXCEPTION 'OPTIMISTIC_LOCK_CONFLICT: De nghi % da bi thay doi (version hien tai: %, ban gui: %)!',
      v_req.request_code, v_req.version, p_expected_version;
  END IF;

  IF v_req.status NOT IN ('PENDING', 'CHECKED') THEN
    RAISE EXCEPTION 'INVALID_STATE: De nghi % dang o trang thai %, khong the duyet lai!', v_req.request_code, v_req.status;
  END IF;

  -- MAKER-CHECKER: Cam tu duyet chung tu do chinh minh lap (ke ca Giam doc)
  -- Ngoai le duy nhat: Cong ty bat allow_single_owner_self_approval = TRUE va nguoi duyet la DIRECTOR
  SELECT * INTO v_company FROM public.companies WHERE id = v_profile.company_id;
  IF v_uid = v_req.created_by THEN
    IF v_profile.role = 'DIRECTOR' AND COALESCE(v_company.allow_single_owner_self_approval, FALSE) = TRUE THEN
      v_is_self_approval := TRUE;
    ELSE
      INSERT INTO public.audit_logs (
        company_id, station_id, actor_id, actor_role, actor_name,
        action, table_name, record_id, status, note
      )
      VALUES (
        v_profile.company_id, v_req.station_id, v_uid, v_profile.role, v_profile.full_name,
        'MAKER_CHECKER_BLOCKED', 'approval_requests', v_req.id::TEXT, 'BLOCKED',
        'Tu choi tu duyet phieu chi do chinh minh tao (' || v_req.request_code || ')'
      );
      RAISE EXCEPTION 'MAKER_CHECKER_VIOLATION: Khong duoc phep tu duyet de nghi chi (%) do chinh ban lap!', v_req.request_code;
    END IF;
  END IF;

  UPDATE public.approval_requests
     SET status = v_decision,
         approved_by = v_uid,
         approved_at = NOW(),
         rejection_reason = CASE WHEN v_decision = 'REJECTED' THEN p_rejection_reason ELSE NULL END,
         version = version + 1,
         idempotency_key = COALESCE(NULLIF(TRIM(p_idempotency_key), ''), idempotency_key)
   WHERE id = v_req.id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, before_data, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_req.station_id, v_uid, v_profile.role, v_profile.full_name,
    CASE WHEN v_is_self_approval THEN 'SINGLE_OWNER_SELF_APPROVAL_EXCEPTION' ELSE 'APPROVE_REQUEST_' || v_decision END,
    'approval_requests', v_req.id::TEXT,
    jsonb_build_object('status', v_req.status, 'version', v_req.version),
    jsonb_build_object('status', v_decision, 'version', v_req.version + 1, 'self_approval_exception', v_is_self_approval),
    'SUCCESS',
    COALESCE(p_rejection_reason, CASE WHEN v_is_self_approval THEN 'Ngoai le chu so huu duy nhat' ELSE NULL END)
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'request_id', v_req.id,
    'request_code', v_req.request_code,
    'status', v_decision,
    'version', v_req.version + 1,
    'self_approval_exception', v_is_self_approval
  );
END;
$$;

-- =============================================================================
-- 7. ATOMIC RPC 4: reverse_voucher_rpc (DIEU CHINH / THAY THE KY KHOA SO + KHBS)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.reverse_voucher_rpc(
  p_original_voucher_id UUID,
  p_adjustment_date DATE,
  p_reason TEXT,
  p_adjustment_kind TEXT DEFAULT 'TAX_INVOICE_ADJUST',
  p_requires_tax_amendment BOOLEAN DEFAULT TRUE,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_orig RECORD;
  v_rev_lines JSONB := '[]'::JSONB;
  v_ln RECORD;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED';
  END IF;

  SELECT * INTO v_orig FROM public.vouchers WHERE id = p_original_voucher_id;
  IF NOT FOUND OR v_orig.status <> 'POSTED' THEN
    RAISE EXCEPTION 'NOT_FOUND_OR_NOT_POSTED: Khong tim thay chung tu POSTED de lap but toan dao!';
  END IF;

  FOR v_ln IN SELECT * FROM public.voucher_lines WHERE voucher_id = p_original_voucher_id LOOP
    v_rev_lines := v_rev_lines || jsonb_build_array(jsonb_build_object(
      'description', COALESCE(p_reason, 'Dao chung tu ' || v_orig.voucher_no),
      'debit_account', v_ln.credit_account,
      'credit_account', v_ln.debit_account,
      'debit_amount', v_ln.credit_amount,
      'credit_amount', v_ln.debit_amount,
      'partner_id', v_ln.partner_id,
      'station_id', v_ln.station_id
    ));
  END LOOP;

  RETURN public.post_voucher_rpc(jsonb_build_object(
    'voucher_type', 'NVK',
    'voucher_date', p_adjustment_date,
    'station_id', v_orig.station_id,
    'partner_id', v_orig.partner_id,
    'adjusted_voucher_id', v_orig.id,
    'requires_tax_amendment', COALESCE(p_requires_tax_amendment, TRUE),
    'khbs_status', CASE WHEN COALESCE(p_requires_tax_amendment, TRUE) THEN 'PENDING_KHBS' ELSE NULL END,
    'source_module', COALESCE(p_adjustment_kind, 'REVERSAL'),
    'source_ref_id', v_orig.voucher_no,
    'description', 'Dieu chinh (' || COALESCE(p_adjustment_kind, 'REVERSAL') || ') cho ' || v_orig.voucher_no || ': ' || COALESCE(p_reason, ''),
    'idempotency_key', p_idempotency_key,
    'lines', v_rev_lines
  ));
END;
$$;
