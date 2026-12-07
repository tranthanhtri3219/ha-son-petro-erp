-- =============================================================================
-- MIGRATION 014: FIX TRIGGER verify_posted_voucher_integrity & enforce_voucher_lines_append_only
-- ERP Xang Dau Ha Son Petro — Chuan TT99/2025/TT-BTC
-- =============================================================================
-- Nguyen nhan goc:
--   Ham trigger public.verify_posted_voucher_integrity() duoc gan tren ca 2 bang:
--     1. public.vouchers       (trg_verify_voucher_on_vouchers, AFTER INSERT OR UPDATE)
--     2. public.voucher_lines  (trg_verify_voucher_on_lines, AFTER INSERT OR UPDATE OR DELETE)
--   Cau lenh cu dung 1 bieu thuc CASE don:
--     v_voucher_id := CASE WHEN TG_TABLE_NAME = 'vouchers'
--       THEN COALESCE(NEW.id, OLD.id)
--       ELSE COALESCE(NEW.voucher_id, OLD.voucher_id) END;
--   Trong PostgreSQL PL/pgSQL, toan bo bieu thuc SQL trong CASE duoc phan giai
--   field cua ban ghi NEW/OLD truoc khi danh gia nhanh. Khi trigger chay tren
--   bang public.vouchers (khong co cot voucher_id), Postgres bao loi ngay tai
--   thoi diem COMMIT:
--     ERROR: record "new" has no field "voucher_id"
--   khien moi RPC hach toan chung tu (post_voucher_rpc, post_sales_from_gdt_rpc,
--   post_purchase_from_gdt_rpc, submit_shift_m16_rpc, ...) deu bi rollback.
--
-- Khac phuc:
--   1. Tach nhanh IF TG_TABLE_NAME = 'vouchers' / ELSE va tach ro IF TG_OP = 'DELETE'
--      de PL/pgSQL chi bien dich va truy cap dung truong cua bang dang kich hoat.
--   2. Cho phep bo qua kiem tra period_locks khi reverse_voucher_rpc gan co
--      is_reversed = TRUE tren chung tu goc da POSTED (but toan dao van bi kiem tra
--      ngay khoa so & can bang No = Co day du).
--   3. Chuan hoa tuong tu cho enforce_voucher_lines_append_only() theo TG_OP.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.enforce_voucher_lines_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_voucher_id UUID;
  v_parent_status VARCHAR(16);
  v_parent_no VARCHAR(40);
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_voucher_id := OLD.voucher_id;
  ELSE
    v_voucher_id := NEW.voucher_id;
  END IF;

  SELECT status, voucher_no
    INTO v_parent_status, v_parent_no
    FROM public.vouchers
   WHERE id = v_voucher_id;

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
  IF TG_TABLE_NAME = 'vouchers' THEN
    -- Bo qua kiem tra khoa so khi reverse_voucher_rpc chi gan co is_reversed = TRUE tren chung tu goc
    IF TG_OP = 'UPDATE' THEN
      IF OLD.status = 'POSTED'
         AND NEW.status = 'POSTED'
         AND COALESCE(OLD.is_reversed, FALSE) = FALSE
         AND COALESCE(NEW.is_reversed, FALSE) = TRUE
         AND NEW.total_amount = OLD.total_amount
         AND NEW.voucher_date = OLD.voucher_date
         AND NEW.voucher_no = OLD.voucher_no THEN
        RETURN NULL;
      END IF;
    END IF;

    IF TG_OP = 'DELETE' THEN
      v_voucher_id := OLD.id;
    ELSE
      v_voucher_id := NEW.id;
    END IF;
  ELSE
    IF TG_OP = 'DELETE' THEN
      v_voucher_id := OLD.voucher_id;
    ELSE
      v_voucher_id := NEW.voucher_id;
    END IF;
  END IF;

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
    RAISE EXCEPTION 'PERIOD_LOCKED: Chung tu % co ngay % <= ngay khoa so (%). Khong the ghi so!',
      v_voucher.voucher_no, v_voucher.voucher_date, v_lock_date;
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
    RAISE EXCEPTION 'UNBALANCED_VOUCHER: Chung tu % mat can doi (Tong No = %, Tong Co = %)!',
      v_voucher.voucher_no, v_sum_debit, v_sum_credit;
  END IF;

  RETURN NULL;
END;
$$;
