-- =============================================================================
-- ROLLBACK 014: KHOI PHUC BAN GOC TU MIGRATION 002 (CHI DUNG KHI CAN ROLLBACK)
-- =============================================================================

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
    RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: Khong duoc % dong dinh khoan cua chung tu % da ghi so (%)!',
      TG_OP, v_parent_no, v_parent_status;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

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

  SELECT MAX(lock_date) INTO v_lock_date
    FROM public.period_locks
   WHERE company_id = v_voucher.company_id
     AND is_active = TRUE;

  IF v_lock_date IS NOT NULL AND v_voucher.voucher_date <= v_lock_date THEN
    RAISE EXCEPTION 'PERIOD_LOCKED: Chung tu % co ngay % <= ngay khoa so (%). Khong the ghi so!',
      v_voucher.voucher_no, v_voucher.voucher_date, v_lock_date;
  END IF;

  SELECT COUNT(*), COALESCE(SUM(debit_amount), 0), COALESCE(SUM(credit_amount), 0)
    INTO v_line_count, v_sum_debit, v_sum_credit
    FROM public.voucher_lines
   WHERE voucher_id = v_voucher_id;

  IF v_line_count = 0 THEN
    RAISE EXCEPTION 'UNBALANCED_VOUCHER: Chung tu % khong co dong dinh khoan nao!', v_voucher.voucher_no;
  END IF;

  IF v_sum_debit <= 0 OR v_sum_debit <> v_sum_credit THEN
    RAISE EXCEPTION 'UNBALANCED_VOUCHER: Chung tu % mat can doi (Tong No = %, Tong Co = %)!',
      v_voucher.voucher_no, v_sum_debit, v_sum_credit;
  END IF;

  RETURN NULL;
END;
$$;
