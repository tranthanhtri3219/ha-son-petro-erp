-- ============================================================================
-- MIGRATION 033: MISA-STYLE UNPOST -> EDIT -> REPOST / DELETE DRAFT WORKFLOW
-- ============================================================================
-- Mục tiêu:
--   1. Giữ nguyên bất biến tuyệt đối (IMMUTABLE_LEDGER_USE_REVERSAL) khi thao tác
--      UPDATE/DELETE trực tiếp ngoài RPC hoặc khi kỳ kế toán ĐÃ KHÓA SỔ (TT99).
--   2. Khi kỳ kế toán ĐANG MỞ (voucher_date > lock_date), cho phép DIRECTOR / ACCOUNTANT
--      thao tác chuẩn MISA thông qua 5 RPC nguyên tử (SECURITY DEFINER + audit_logs):
--        - get_voucher_detail_rpc(p_voucher_id)
--        - unpost_voucher_rpc(p_voucher_id, p_reason)       : POSTED -> DRAFT
--        - update_draft_voucher_rpc(p_voucher_id, ...)      : Sửa chứng từ đang DRAFT
--        - repost_draft_voucher_rpc(p_voucher_id)           : DRAFT -> POSTED
--        - delete_draft_voucher_rpc(p_voucher_id, p_reason) : Xóa nháp & trả nguồn về UNPOSTED
--   3. Dọn sạch các cặp chứng từ ghi đảo cũ (nếu có) không làm phình phát sinh sổ cái.
-- ============================================================================

-- 1. Cập nhật trigger enforce_vouchers_append_only: vẫn chặn 100% thao tác ngoài RPC,
--    chỉ cho phép cờ giao dịch nội bộ app.internal_unpost_tx = 'on' (chỉ set trong RPC).
CREATE OR REPLACE FUNCTION public.enforce_vouchers_append_only()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('POSTED', 'REVERSED') THEN
      IF COALESCE(current_setting('app.internal_unpost_tx', TRUE), '') = 'on' THEN
        RETURN OLD;
      END IF;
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
      IF COALESCE(current_setting('app.internal_unpost_tx', TRUE), '') = 'on'
         AND OLD.status = 'POSTED'
         AND NEW.status = 'DRAFT' THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'IMMUTABLE_LEDGER_USE_REVERSAL: Chung tu % da ghi so (%) la bat bien. Khong duoc sua truc tiep!', OLD.voucher_no, OLD.status;
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

-- 2. Cập nhật trigger enforce_journal_entries_immutable: vẫn chặn 100% thao tác ngoài RPC,
--    chỉ cho phép cờ giao dịch nội bộ app.internal_unpost_tx = 'on'.
CREATE OR REPLACE FUNCTION public.enforce_journal_entries_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF COALESCE(current_setting('app.internal_unpost_tx', TRUE), '') = 'on' THEN
      RETURN OLD;
    END IF;
    IF OLD.doc_status = 'POSTED' OR OLD.is_auto = TRUE THEN
      RAISE EXCEPTION 'IMMUTABLE_LEDGER_USE_REVERSAL: Khong duoc xoa but toan % da POSTED hoac sinh tu dong!', OLD.voucher_no;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF COALESCE(current_setting('app.internal_unpost_tx', TRUE), '') = 'on' THEN
      RETURN NEW;
    END IF;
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

-- Helper nội bộ: lấy ngày khóa sổ hiện hành của công ty
CREATE OR REPLACE FUNCTION public._get_company_lock_date(p_company_id UUID)
RETURNS DATE
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_lock_date DATE;
  v_cfg_lock_date DATE;
BEGIN
  SELECT MAX(lock_date) INTO v_lock_date
    FROM public.period_locks
   WHERE company_id = p_company_id
     AND is_active = TRUE;

  SELECT MAX(accounting_lock_date) INTO v_cfg_lock_date
    FROM public.system_configs
   WHERE company_id = p_company_id
     AND accounting_lock_date IS NOT NULL;

  IF v_cfg_lock_date IS NOT NULL AND (v_lock_date IS NULL OR v_cfg_lock_date > v_lock_date) THEN
    v_lock_date := v_cfg_lock_date;
  END IF;

  RETURN v_lock_date;
END;
$$;

-- 3. RPC Xem chi tiết chứng từ (dùng cho Modal Xem / Bỏ ghi / Sửa toàn hệ thống)
CREATE OR REPLACE FUNCTION public.get_voucher_detail_rpc(p_voucher_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_voucher RECORD;
  v_partner_code TEXT := '';
  v_partner_name TEXT := '';
  v_partner_tax_code TEXT := '';
  v_station_code TEXT := '';
  v_station_name TEXT := '';
  v_lock_date DATE;
  v_lines JSONB := '[]'::JSONB;
  v_linked_gdt JSONB := '[]'::JSONB;
  v_linked_pi JSONB := '[]'::JSONB;
  v_linked_si JSONB := '[]'::JSONB;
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

  SELECT * INTO v_voucher
    FROM public.vouchers
   WHERE id = p_voucher_id
     AND company_id = v_profile.company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay chung tu!';
  END IF;

  IF v_voucher.partner_id IS NOT NULL THEN
    SELECT COALESCE(partner_code, ''), COALESCE(partner_name, ''), COALESCE(tax_code, '')
      INTO v_partner_code, v_partner_name, v_partner_tax_code
      FROM public.partners
     WHERE id = v_voucher.partner_id;
  END IF;

  IF v_voucher.station_id IS NOT NULL THEN
    SELECT COALESCE(station_code, ''), COALESCE(station_name, '')
      INTO v_station_code, v_station_name
      FROM public.stations
     WHERE id = v_voucher.station_id;
  END IF;

  v_lock_date := public._get_company_lock_date(v_profile.company_id);

  -- Ưu tiên lấy dòng định khoản từ journal_entries (vì có đủ cặp Nợ/Có khớp sổ cái)
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', je.id,
      'description', COALESCE(je.description, v_voucher.description),
      'debit_account', je.debit_account,
      'credit_account', je.credit_account,
      'amount', je.amount,
      'partner_id', COALESCE(je.partner_id, v_voucher.partner_id),
      'station_id', COALESCE(je.station_id, v_voucher.station_id),
      'doc_status', je.doc_status,
      'vat_group', je.vat_group,
      'is_cit_deductible', je.is_cit_deductible
    ) ORDER BY je.created_at, je.id
  ), '[]'::JSONB) INTO v_lines
    FROM public.journal_entries je
   WHERE je.voucher_id = v_voucher.id
     AND je.company_id = v_profile.company_id;

  IF jsonb_array_length(v_lines) = 0 THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'id', vl.id,
        'description', COALESCE(vl.description, v_voucher.description),
        'debit_account', vl.debit_account,
        'credit_account', vl.credit_account,
        'amount', GREATEST(COALESCE(vl.debit_amount, 0), COALESCE(vl.credit_amount, 0)),
        'partner_id', COALESCE(vl.partner_id, v_voucher.partner_id),
        'station_id', COALESCE(vl.station_id, v_voucher.station_id),
        'doc_status', v_voucher.status,
        'vat_group', vl.vat_group,
        'is_cit_deductible', vl.is_cit_deductible
      ) ORDER BY vl.line_no, vl.id
    ), '[]'::JSONB) INTO v_lines
      FROM public.voucher_lines vl
     WHERE vl.voucher_id = v_voucher.id
       AND vl.company_id = v_profile.company_id;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', g.id, 'direction', g.direction, 'serial', g.invoice_series, 'invoice_no', g.invoice_no,
    'invoice_date', g.invoice_date,
    'counterparty_name', CASE WHEN g.direction = 'INBOUND' THEN g.seller_name ELSE COALESCE(g.buyer_name, 'Khách lẻ') END,
    'total_amount', g.total_amount, 'accounting_status', g.accounting_status
  )), '[]'::JSONB) INTO v_linked_gdt
    FROM public.gdt_invoices g
   WHERE g.company_id = v_profile.company_id
     AND g.linked_voucher_id = v_voucher.id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', p.id, 'invoice_no', p.invoice_no, 'invoice_date', p.invoice_date,
    'seller_name', p.seller_name, 'total_amount', p.total_amount, 'status', p.status
  )), '[]'::JSONB) INTO v_linked_pi
    FROM public.purchase_invoices p
   WHERE p.company_id = v_profile.company_id
     AND p.voucher_id = v_voucher.id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', s.id, 'invoice_no', s.invoice_no, 'invoice_date', s.invoice_date,
    'buyer_name', s.buyer_name, 'total_amount', s.total_amount, 'status', s.status
  )), '[]'::JSONB) INTO v_linked_si
    FROM public.sales_invoices s
   WHERE s.company_id = v_profile.company_id
     AND (s.voucher_id = v_voucher.id OR s.cogs_voucher_id = v_voucher.id);

  RETURN jsonb_build_object(
    'voucher', jsonb_build_object(
      'id', v_voucher.id,
      'voucher_no', v_voucher.voucher_no,
      'voucher_type', v_voucher.voucher_type,
      'voucher_date', v_voucher.voucher_date,
      'status', v_voucher.status,
      'description', v_voucher.description,
      'total_amount', v_voucher.total_amount,
      'partner_id', v_voucher.partner_id,
      'partner_code', COALESCE(v_partner_code, ''),
      'partner_name', COALESCE(v_partner_name, ''),
      'partner_tax_code', COALESCE(v_partner_tax_code, ''),
      'station_id', v_voucher.station_id,
      'station_code', COALESCE(v_station_code, ''),
      'station_name', COALESCE(v_station_name, ''),
      'source_module', v_voucher.source_module,
      'is_auto', v_voucher.is_auto,
      'is_reversed', v_voucher.is_reversed,
      'reversed_by', v_voucher.reversed_by,
      'version', v_voucher.version
    ),
    'lines', v_lines,
    'linked_gdt', v_linked_gdt,
    'linked_purchase_invoices', v_linked_pi,
    'linked_sales_invoices', v_linked_si,
    'lock_date', v_lock_date,
    'is_period_locked', (v_lock_date IS NOT NULL AND v_voucher.voucher_date <= v_lock_date)
  );
END;
$$;

-- 4. RPC Bỏ ghi chứng từ (MISA-style: POSTED -> DRAFT khi kỳ ĐANG MỞ)
CREATE OR REPLACE FUNCTION public.unpost_voucher_rpc(
  p_voucher_id UUID,
  p_reason TEXT DEFAULT 'Bỏ ghi chứng từ để chỉnh sửa (MISA)'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions', 'pg_temp'
SET statement_timeout TO '30s'
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_orig RECORD;
  v_lock_date DATE;
  v_before_lines JSONB;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc Bo ghi chung tu!';
  END IF;

  SELECT * INTO v_orig
    FROM public.vouchers
   WHERE id = p_voucher_id
     AND company_id = v_profile.company_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay chung tu!';
  END IF;

  IF v_orig.status = 'DRAFT' THEN
    RETURN jsonb_build_object(
      'voucher_id', v_orig.id,
      'voucher_no', v_orig.voucher_no,
      'status', 'DRAFT',
      'already_draft', TRUE
    );
  END IF;

  IF v_orig.status <> 'POSTED' THEN
    RAISE EXCEPTION 'INVALID_STATUS: Chi duoc Bo ghi chung tu dang POSTED (hien tai: %)!', v_orig.status;
  END IF;

  IF COALESCE(v_orig.is_reversed, FALSE) = TRUE THEN
    RAISE EXCEPTION 'ALREADY_REVERSED: Chung tu % da co but toan dao (%), khong the Bo ghi!', v_orig.voucher_no, v_orig.reversed_by;
  END IF;

  v_lock_date := public._get_company_lock_date(v_profile.company_id);
  IF v_lock_date IS NOT NULL AND v_orig.voucher_date <= v_lock_date THEN
    RAISE EXCEPTION 'PERIOD_LOCKED_USE_REVERSAL: Ky ke toan da khoa so toi %. Chung tu % khong duoc Bo ghi — hay dung Ghi dao theo TT99!',
      v_lock_date, v_orig.voucher_no;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'debit_account', debit_account, 'credit_account', credit_account, 'amount', amount, 'description', description
  )), '[]'::JSONB) INTO v_before_lines
    FROM public.journal_entries
   WHERE voucher_id = v_orig.id AND company_id = v_profile.company_id;

  PERFORM set_config('app.internal_unpost_tx', 'on', TRUE);

  UPDATE public.journal_entries
     SET doc_status = 'DRAFT',
         updated_at = NOW()
   WHERE voucher_id = v_orig.id
     AND company_id = v_profile.company_id;

  UPDATE public.vouchers
     SET status = 'DRAFT',
         posted_by = NULL,
         posted_at = NULL,
         version = version + 1,
         updated_at = NOW()
   WHERE id = v_orig.id
     AND company_id = v_profile.company_id;

  UPDATE public.voucher_vault
     SET status = 'DRAFT',
         version = version + 1,
         updated_at = NOW()
   WHERE voucher_id = v_orig.id
     AND company_id = v_profile.company_id;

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
    'UNPOST_VOUCHER',
    'vouchers',
    v_orig.id::TEXT,
    jsonb_build_object(
      'voucher_no', v_orig.voucher_no,
      'voucher_date', v_orig.voucher_date,
      'total_amount', v_orig.total_amount,
      'status', 'POSTED',
      'lines', v_before_lines
    ),
    jsonb_build_object('voucher_no', v_orig.voucher_no, 'status', 'DRAFT'),
    'SUCCESS',
    COALESCE(NULLIF(TRIM(p_reason), ''), 'Bỏ ghi chứng từ để chỉnh sửa (MISA)')
  );

  RETURN jsonb_build_object(
    'voucher_id', v_orig.id,
    'voucher_no', v_orig.voucher_no,
    'status', 'DRAFT'
  );
END;
$$;

-- 5. RPC Sửa chứng từ đang DRAFT (ngày, diễn giải, trạm, đối tượng, và các dòng Nợ/Có/Số tiền)
CREATE OR REPLACE FUNCTION public.update_draft_voucher_rpc(
  p_voucher_id UUID,
  p_voucher_date DATE DEFAULT NULL,
  p_description TEXT DEFAULT NULL,
  p_partner_id UUID DEFAULT NULL,
  p_clear_partner BOOLEAN DEFAULT FALSE,
  p_station_id UUID DEFAULT NULL,
  p_clear_station BOOLEAN DEFAULT FALSE,
  p_lines JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions', 'pg_temp'
SET statement_timeout TO '30s'
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_orig RECORD;
  v_lock_date DATE;
  v_new_date DATE;
  v_new_desc TEXT;
  v_new_partner_id UUID;
  v_new_station_id UUID;
  v_new_total NUMERIC(18,2) := 0;
  v_line JSONB;
  v_idx INT := 0;
  v_dr TEXT;
  v_cr TEXT;
  v_amt NUMERIC(18,2);
  v_ldesc TEXT;
  v_lpartner UUID;
  v_lstation UUID;
  v_vat_group SMALLINT;
  v_is_cit BOOLEAN;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc sua chung tu!';
  END IF;

  SELECT * INTO v_orig
    FROM public.vouchers
   WHERE id = p_voucher_id
     AND company_id = v_profile.company_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay chung tu!';
  END IF;

  IF v_orig.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'MUST_UNPOST_FIRST: Chung tu % dang ở trang thai %. Hay bam "Bo ghi" truoc khi sua!',
      v_orig.voucher_no, v_orig.status;
  END IF;

  v_new_date := COALESCE(p_voucher_date, v_orig.voucher_date);
  v_lock_date := public._get_company_lock_date(v_profile.company_id);
  IF v_lock_date IS NOT NULL AND v_new_date <= v_lock_date THEN
    RAISE EXCEPTION 'PERIOD_LOCKED: Ngay chung tu moi (%) <= ngay khoa so (%). Khong the luu!',
      v_new_date, v_lock_date;
  END IF;

  v_new_desc := COALESCE(NULLIF(TRIM(p_description), ''), v_orig.description);
  v_new_partner_id := CASE WHEN p_clear_partner THEN NULL ELSE COALESCE(p_partner_id, v_orig.partner_id) END;
  v_new_station_id := CASE WHEN p_clear_station THEN NULL ELSE COALESCE(p_station_id, v_orig.station_id) END;

  PERFORM set_config('app.internal_unpost_tx', 'on', TRUE);

  IF p_lines IS NOT NULL AND jsonb_typeof(p_lines) = 'array' AND jsonb_array_length(p_lines) > 0 THEN
    DELETE FROM public.journal_entries
     WHERE voucher_id = v_orig.id
       AND company_id = v_profile.company_id;

    DELETE FROM public.voucher_lines
     WHERE voucher_id = v_orig.id
       AND company_id = v_profile.company_id;

    FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
      v_idx := v_idx + 1;
      v_dr := TRIM(COALESCE(v_line->>'debit_account', ''));
      v_cr := TRIM(COALESCE(v_line->>'credit_account', ''));
      v_amt := ROUND(COALESCE((v_line->>'amount')::NUMERIC, 0), 2);
      v_ldesc := COALESCE(NULLIF(TRIM(v_line->>'description'), ''), v_new_desc);
      v_lpartner := CASE
        WHEN COALESCE(TRIM(v_line->>'partner_id'), '') <> '' THEN (v_line->>'partner_id')::UUID
        ELSE v_new_partner_id
      END;
      v_lstation := CASE
        WHEN COALESCE(TRIM(v_line->>'station_id'), '') <> '' THEN (v_line->>'station_id')::UUID
        ELSE v_new_station_id
      END;
      v_vat_group := COALESCE(NULLIF(TRIM(v_line->>'vat_group'), '')::SMALLINT, 1);
      v_is_cit := COALESCE((v_line->>'is_cit_deductible')::BOOLEAN, TRUE);

      IF v_dr = '' OR v_cr = '' THEN
        RAISE EXCEPTION 'INVALID_LINE: Dong % thieu TK No hoac TK Co!', v_idx;
      END IF;
      IF v_dr = v_cr THEN
        RAISE EXCEPTION 'INVALID_LINE: Dong % co TK No trung TK Co (%)!', v_idx, v_dr;
      END IF;
      IF v_amt <= 0 THEN
        RAISE EXCEPTION 'INVALID_LINE: Dong % co so tien phai > 0!', v_idx;
      END IF;

      v_new_total := v_new_total + v_amt;

      INSERT INTO public.voucher_lines (
        company_id, station_id, voucher_id, line_no, description,
        debit_account, credit_account, debit_amount, credit_amount,
        partner_id, vat_group, is_cit_deductible
      )
      VALUES (
        v_profile.company_id, v_lstation, v_orig.id, v_idx, v_ldesc,
        v_dr, v_cr, v_amt, v_amt,
        v_lpartner, v_vat_group, v_is_cit
      );

      INSERT INTO public.journal_entries (
        company_id, station_id, voucher_id, voucher_no, entry_date,
        debit_account, credit_account, amount, debit_amount, credit_amount,
        description, partner_id, is_auto, doc_status,
        vat_group, is_cit_deductible, created_by
      )
      VALUES (
        v_profile.company_id, v_lstation, v_orig.id, v_orig.voucher_no, v_new_date,
        v_dr, v_cr, v_amt, v_amt, v_amt,
        v_ldesc, v_lpartner, v_orig.is_auto, 'DRAFT',
        v_vat_group, v_is_cit, v_uid
      );
    END LOOP;
  ELSE
    v_new_total := v_orig.total_amount;
    UPDATE public.journal_entries
       SET entry_date = v_new_date,
           description = v_new_desc,
           partner_id = v_new_partner_id,
           station_id = v_new_station_id,
           updated_at = NOW()
     WHERE voucher_id = v_orig.id
       AND company_id = v_profile.company_id;

    UPDATE public.voucher_lines
       SET description = v_new_desc,
           partner_id = v_new_partner_id,
           station_id = v_new_station_id,
           updated_at = NOW()
     WHERE voucher_id = v_orig.id
       AND company_id = v_profile.company_id;
  END IF;

  UPDATE public.vouchers
     SET voucher_date = v_new_date,
         description = v_new_desc,
         partner_id = v_new_partner_id,
         station_id = v_new_station_id,
         total_amount = v_new_total,
         version = version + 1,
         updated_at = NOW()
   WHERE id = v_orig.id
     AND company_id = v_profile.company_id;

  -- Đồng bộ trạm/đối tác sang hóa đơn mua/bán liên kết (nếu có)
  UPDATE public.purchase_invoices
     SET station_id = COALESCE(v_new_station_id, station_id),
         supplier_id = COALESCE(v_new_partner_id, supplier_id),
         version = version + 1,
         updated_at = NOW()
   WHERE company_id = v_profile.company_id
     AND voucher_id = v_orig.id;

  UPDATE public.sales_invoices
     SET station_id = COALESCE(v_new_station_id, station_id),
         customer_id = COALESCE(v_new_partner_id, customer_id),
         version = version + 1,
         updated_at = NOW()
   WHERE company_id = v_profile.company_id
     AND voucher_id = v_orig.id;

  UPDATE public.voucher_vault
     SET voucher_date = v_new_date,
         station_id = v_new_station_id,
         total_amount = v_new_total,
         version = version + 1,
         updated_at = NOW()
   WHERE voucher_id = v_orig.id
     AND company_id = v_profile.company_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, before_data, after_data, status, note
  )
  VALUES (
    v_profile.company_id,
    v_new_station_id,
    v_uid,
    v_role,
    v_profile.full_name,
    'UPDATE_DRAFT_VOUCHER',
    'vouchers',
    v_orig.id::TEXT,
    jsonb_build_object(
      'voucher_no', v_orig.voucher_no,
      'voucher_date', v_orig.voucher_date,
      'description', v_orig.description,
      'total_amount', v_orig.total_amount,
      'partner_id', v_orig.partner_id,
      'station_id', v_orig.station_id
    ),
    jsonb_build_object(
      'voucher_no', v_orig.voucher_no,
      'voucher_date', v_new_date,
      'description', v_new_desc,
      'total_amount', v_new_total,
      'partner_id', v_new_partner_id,
      'station_id', v_new_station_id
    ),
    'SUCCESS',
    'Sửa chứng từ đang Bỏ ghi (MISA)'
  );

  RETURN jsonb_build_object(
    'voucher_id', v_orig.id,
    'voucher_no', v_orig.voucher_no,
    'status', 'DRAFT',
    'total_amount', v_new_total
  );
END;
$$;

-- 6. RPC Ghi sổ lại chứng từ đang DRAFT -> POSTED
CREATE OR REPLACE FUNCTION public.repost_draft_voucher_rpc(p_voucher_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions', 'pg_temp'
SET statement_timeout TO '30s'
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_orig RECORD;
  v_lock_date DATE;
  v_sum_debit NUMERIC(18,2);
  v_sum_credit NUMERIC(18,2);
  v_je_count INT;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc Ghi so chung tu!';
  END IF;

  SELECT * INTO v_orig
    FROM public.vouchers
   WHERE id = p_voucher_id
     AND company_id = v_profile.company_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay chung tu!';
  END IF;

  IF v_orig.status = 'POSTED' THEN
    RETURN jsonb_build_object(
      'voucher_id', v_orig.id,
      'voucher_no', v_orig.voucher_no,
      'status', 'POSTED',
      'already_posted', TRUE
    );
  END IF;

  IF v_orig.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'INVALID_STATUS: Chung tu % khong o trang thai DRAFT!', v_orig.voucher_no;
  END IF;

  v_lock_date := public._get_company_lock_date(v_profile.company_id);
  IF v_lock_date IS NOT NULL AND v_orig.voucher_date <= v_lock_date THEN
    RAISE EXCEPTION 'PERIOD_LOCKED: Chung tu % co ngay % <= ngay khoa so (%). Khong the ghi so!',
      v_orig.voucher_no, v_orig.voucher_date, v_lock_date;
  END IF;

  SELECT COUNT(*), COALESCE(SUM(debit_amount), 0), COALESCE(SUM(credit_amount), 0)
    INTO v_je_count, v_sum_debit, v_sum_credit
    FROM public.journal_entries
   WHERE voucher_id = v_orig.id
     AND company_id = v_profile.company_id;

  IF v_je_count = 0 OR v_sum_debit <= 0 OR v_sum_debit <> v_sum_credit THEN
    RAISE EXCEPTION 'UNBALANCED_VOUCHER: Chung tu % mat can doi (No = %, Co = %)!',
      v_orig.voucher_no, v_sum_debit, v_sum_credit;
  END IF;

  PERFORM set_config('app.internal_unpost_tx', 'on', TRUE);

  -- Đảm bảo voucher_lines tồn tại (trường hợp chứng từ cũ chỉ có journal_entries)
  IF NOT EXISTS (SELECT 1 FROM public.voucher_lines WHERE voucher_id = v_orig.id) THEN
    INSERT INTO public.voucher_lines (
      company_id, station_id, voucher_id, line_no, description,
      debit_account, credit_account, debit_amount, credit_amount,
      partner_id, vat_group, is_cit_deductible
    )
    SELECT
      company_id, station_id, voucher_id,
      ROW_NUMBER() OVER (ORDER BY created_at, id),
      description, debit_account, credit_account, debit_amount, credit_amount,
      partner_id, vat_group, is_cit_deductible
      FROM public.journal_entries
     WHERE voucher_id = v_orig.id
       AND company_id = v_profile.company_id;
  END IF;

  UPDATE public.journal_entries
     SET doc_status = 'POSTED',
         updated_at = NOW()
   WHERE voucher_id = v_orig.id
     AND company_id = v_profile.company_id;

  UPDATE public.vouchers
     SET status = 'POSTED',
         posted_by = v_uid,
         posted_at = NOW(),
         total_amount = v_sum_debit,
         version = version + 1,
         updated_at = NOW()
   WHERE id = v_orig.id
     AND company_id = v_profile.company_id;

  UPDATE public.voucher_vault
     SET status = 'POSTED',
         version = version + 1,
         updated_at = NOW()
   WHERE voucher_id = v_orig.id
     AND company_id = v_profile.company_id;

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
    'REPOST_VOUCHER',
    'vouchers',
    v_orig.id::TEXT,
    jsonb_build_object('voucher_no', v_orig.voucher_no, 'status', 'DRAFT'),
    jsonb_build_object('voucher_no', v_orig.voucher_no, 'status', 'POSTED', 'total_amount', v_sum_debit),
    'SUCCESS',
    'Ghi sổ lại chứng từ sau khi chỉnh sửa (MISA)'
  );

  RETURN jsonb_build_object(
    'voucher_id', v_orig.id,
    'voucher_no', v_orig.voucher_no,
    'status', 'POSTED',
    'total_amount', v_sum_debit
  );
END;
$$;

-- 7. RPC Xóa chứng từ đang DRAFT (tự động trả hóa đơn GDT & chứng từ nguồn về UNPOSTED sạch sẽ)
CREATE OR REPLACE FUNCTION public.delete_draft_voucher_rpc(
  p_voucher_id UUID,
  p_reason TEXT DEFAULT 'Xóa chứng từ chưa ghi sổ (MISA)'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions', 'pg_temp'
SET statement_timeout TO '30s'
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_orig RECORD;
  v_lock_date DATE;
  v_deliv RECORD;
  v_before_lines JSONB;
  v_unlinked_gdt INT := 0;
  v_deleted_pi INT := 0;
  v_deleted_si INT := 0;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc xoa chung tu!';
  END IF;

  SELECT * INTO v_orig
    FROM public.vouchers
   WHERE id = p_voucher_id
     AND company_id = v_profile.company_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay chung tu!';
  END IF;

  IF v_orig.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'MUST_UNPOST_FIRST: Chung tu % dang ở trang thai %. Hay bam "Bo ghi" truoc khi xoa!',
      v_orig.voucher_no, v_orig.status;
  END IF;

  v_lock_date := public._get_company_lock_date(v_profile.company_id);
  IF v_lock_date IS NOT NULL AND v_orig.voucher_date <= v_lock_date THEN
    RAISE EXCEPTION 'PERIOD_LOCKED: Chung tu % thuoc ky da khoa so (%). Khong the xoa!',
      v_orig.voucher_no, v_lock_date;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.vouchers
     WHERE company_id = v_profile.company_id
       AND (reverses_entry_id = v_orig.id OR adjusted_voucher_id = v_orig.id)
  ) THEN
    RAISE EXCEPTION 'HAS_REFERENCING_VOUCHER: Co chung tu dieu chinh/dao dang tham chieu toi %!', v_orig.voucher_no;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'debit_account', debit_account, 'credit_account', credit_account, 'amount', amount, 'description', description
  )), '[]'::JSONB) INTO v_before_lines
    FROM public.journal_entries
   WHERE voucher_id = v_orig.id AND company_id = v_profile.company_id;

  PERFORM set_config('app.internal_unpost_tx', 'on', TRUE);

  -- 1. Hoàn tác tồn bồn (nếu chứng từ gắn phiếu nhập bồn)
  FOR v_deliv IN
    SELECT id, tank_id, COALESCE(actual_liters, 0) AS liters
      FROM public.tank_deliveries
     WHERE company_id = v_profile.company_id
       AND voucher_id = v_orig.id
  LOOP
    IF v_deliv.tank_id IS NOT NULL AND v_deliv.liters > 0 THEN
      UPDATE public.tanks
         SET current_book_liters = GREATEST(0, COALESCE(current_book_liters, 0) - v_deliv.liters),
             updated_at = NOW()
       WHERE id = v_deliv.tank_id
         AND company_id = v_profile.company_id;
    END IF;
  END LOOP;

  -- 2. Gỡ toàn bộ liên kết FK an toàn (trả chứng từ nguồn về chưa hạch toán)
  UPDATE public.gdt_invoices
     SET accounting_status = 'UNPOSTED',
         linked_voucher_id = NULL,
         linked_purchase_invoice_id = NULL,
         linked_sales_invoice_id = NULL,
         version = version + 1,
         updated_at = NOW()
   WHERE company_id = v_profile.company_id
     AND (
       linked_voucher_id = v_orig.id
       OR linked_purchase_invoice_id IN (SELECT id FROM public.purchase_invoices WHERE company_id = v_profile.company_id AND voucher_id = v_orig.id)
       OR linked_sales_invoice_id IN (SELECT id FROM public.sales_invoices WHERE company_id = v_profile.company_id AND (voucher_id = v_orig.id OR cogs_voucher_id = v_orig.id))
     );
  GET DIAGNOSTICS v_unlinked_gdt = ROW_COUNT;

  UPDATE public.tank_deliveries
     SET voucher_id = NULL,
         purchase_invoice_id = NULL,
         ledger_posted_at = NULL,
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND (
       voucher_id = v_orig.id
       OR purchase_invoice_id IN (SELECT id FROM public.purchase_invoices WHERE company_id = v_profile.company_id AND voucher_id = v_orig.id)
     );

  UPDATE public.fixed_assets
     SET purchase_invoice_id = NULL
   WHERE company_id = v_profile.company_id
     AND purchase_invoice_id IN (SELECT id FROM public.purchase_invoices WHERE company_id = v_profile.company_id AND voucher_id = v_orig.id);

  UPDATE public.prepaid_tools
     SET purchase_invoice_id = NULL
   WHERE company_id = v_profile.company_id
     AND purchase_invoice_id IN (SELECT id FROM public.purchase_invoices WHERE company_id = v_profile.company_id AND voucher_id = v_orig.id);

  DELETE FROM public.credit_transactions
   WHERE company_id = v_profile.company_id
     AND (
       voucher_id = v_orig.id
       OR sales_invoice_id IN (SELECT id FROM public.sales_invoices WHERE company_id = v_profile.company_id AND voucher_id = v_orig.id)
     );

  DELETE FROM public.purchase_invoices
   WHERE company_id = v_profile.company_id
     AND voucher_id = v_orig.id;
  GET DIAGNOSTICS v_deleted_pi = ROW_COUNT;

  UPDATE public.sales_invoices
     SET cogs_voucher_id = NULL
   WHERE company_id = v_profile.company_id
     AND cogs_voucher_id = v_orig.id;

  DELETE FROM public.sales_invoices
   WHERE company_id = v_profile.company_id
     AND voucher_id = v_orig.id;
  GET DIAGNOSTICS v_deleted_si = ROW_COUNT;

  UPDATE public.shift_logs SET voucher_id = NULL, ledger_posted_at = NULL, version = version + 1
   WHERE company_id = v_profile.company_id AND voucher_id = v_orig.id;

  UPDATE public.tank_losses SET voucher_id = NULL, ledger_posted_at = NULL, version = version + 1
   WHERE company_id = v_profile.company_id AND voucher_id = v_orig.id;

  UPDATE public.cash_deposits SET voucher_id = NULL, voucher_no = NULL, ledger_posted_at = NULL, version = version + 1
   WHERE company_id = v_profile.company_id AND voucher_id = v_orig.id;

  UPDATE public.cash_count_logs SET voucher_id = NULL, voucher_no = NULL, ledger_posted_at = NULL, version = version + 1
   WHERE company_id = v_profile.company_id AND voucher_id = v_orig.id;

  UPDATE public.requests SET disbursed_voucher_id = NULL, disbursed_voucher_no = NULL, ledger_posted_at = NULL, version = version + 1
   WHERE company_id = v_profile.company_id AND disbursed_voucher_id = v_orig.id;

  UPDATE public.approval_requests SET disbursed_voucher_id = NULL
   WHERE company_id = v_profile.company_id AND disbursed_voucher_id = v_orig.id;

  UPDATE public.bank_loans SET disbursement_voucher_id = NULL
   WHERE company_id = v_profile.company_id AND disbursement_voucher_id = v_orig.id;

  UPDATE public.bank_loans SET settlement_voucher_id = NULL
   WHERE company_id = v_profile.company_id AND settlement_voucher_id = v_orig.id;

  UPDATE public.bcc_settlements SET status = 'DRAFT', voucher_id = NULL, version = version + 1
   WHERE company_id = v_profile.company_id AND voucher_id = v_orig.id;

  UPDATE public.bcc_settlements SET payout_voucher_id = NULL, version = version + 1
   WHERE company_id = v_profile.company_id AND payout_voucher_id = v_orig.id;

  UPDATE public.payroll_records SET status = 'CONFIRMED', voucher_id = NULL, ledger_posted_at = NULL, version = version + 1
   WHERE company_id = v_profile.company_id AND voucher_id = v_orig.id;

  UPDATE public.payroll_records SET paid_voucher_id = NULL, paid_at = NULL, version = version + 1
   WHERE company_id = v_profile.company_id AND paid_voucher_id = v_orig.id;

  -- 3. Xóa sạch bản ghi chứng từ nháp (audit_logs giữ nguyên lịch sử)
  DELETE FROM public.voucher_vault
   WHERE voucher_id = v_orig.id AND company_id = v_profile.company_id;

  DELETE FROM public.journal_entries
   WHERE voucher_id = v_orig.id AND company_id = v_profile.company_id;

  DELETE FROM public.vouchers
   WHERE id = v_orig.id AND company_id = v_profile.company_id;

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
    'DELETE_DRAFT_VOUCHER',
    'vouchers',
    v_orig.id::TEXT,
    jsonb_build_object(
      'voucher_no', v_orig.voucher_no,
      'voucher_type', v_orig.voucher_type,
      'voucher_date', v_orig.voucher_date,
      'description', v_orig.description,
      'total_amount', v_orig.total_amount,
      'lines', v_before_lines
    ),
    jsonb_build_object(
      'deleted', TRUE,
      'unlinked_gdt_count', v_unlinked_gdt,
      'deleted_purchase_invoices', v_deleted_pi,
      'deleted_sales_invoices', v_deleted_si
    ),
    'SUCCESS',
    COALESCE(NULLIF(TRIM(p_reason), ''), 'Xóa chứng từ chưa ghi sổ (MISA)')
  );

  RETURN jsonb_build_object(
    'deleted_voucher_id', v_orig.id,
    'deleted_voucher_no', v_orig.voucher_no,
    'unlinked_gdt_count', v_unlinked_gdt,
    'deleted_purchase_invoices', v_deleted_pi,
    'deleted_sales_invoices', v_deleted_si
  );
END;
$$;

-- Phân quyền EXECUTE chặt chẽ (chỉ authenticated, cấm anon)
REVOKE ALL ON FUNCTION public._get_company_lock_date(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_voucher_detail_rpc(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.unpost_voucher_rpc(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_draft_voucher_rpc(UUID, DATE, TEXT, UUID, BOOLEAN, UUID, BOOLEAN, JSONB) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.repost_draft_voucher_rpc(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.delete_draft_voucher_rpc(UUID, TEXT) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_voucher_detail_rpc(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.unpost_voucher_rpc(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_draft_voucher_rpc(UUID, DATE, TEXT, UUID, BOOLEAN, UUID, BOOLEAN, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.repost_draft_voucher_rpc(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_draft_voucher_rpc(UUID, TEXT) TO authenticated;
