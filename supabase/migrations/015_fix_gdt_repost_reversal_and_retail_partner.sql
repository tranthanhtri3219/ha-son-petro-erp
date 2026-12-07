-- =============================================================================
-- MIGRATION 015: HOAN THIEN GHI DAO -> HACH TOAN LAI GDT & TREO 131 KHACH_LE
-- ERP Xang Dau Ha Son Petro — Chuan TT99/2025/TT-BTC
-- =============================================================================
-- 1. reverse_voucher_rpc:
--    - Khi dao chung tu mua xang dau (HDM): tu dong tru nguoc so lit da cong vao
--      tanks.current_book_liters va danh dau tank_deliveries da ghi dao.
--    - Khi dao chung tu ban hang cong no (HDB): tu dong ghi but toan dieu chinh am
--      (ADJUSTMENT) tren credit_transactions de cong no 131 khop 100%.
--    - Gan hau to ':rev:<so_ct_dao>' cho idempotency_key tren purchase_invoices &
--      sales_invoices da REVERSED de khong can tro viec hach toan lai.
-- 2. post_purchase_from_gdt_rpc & post_sales_from_gdt_rpc:
--    - Bo qua ban ghi REVERSED/VOIDED khi kiem tra idempotency_key.
--    - Trong post_sales_from_gdt_rpc: khi hach toan doanh thu khach le (khong MST
--      hoac use_retail_partner = true) vao TK 131 ma chua truyen customer_id,
--      tu dong tim hoac tao idempotent doi tuong chuan KHACH_LE ('Khách lẻ tại trạm
--      (Tiền mặt / QR / POS)') de treo 131 sach se, phuc vu doi chieu Tien mat & QR/POS.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Nang cap reverse_voucher_rpc (giu nguyen chu ky 6 tham so)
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
  v_rev_voucher_id UUID;
  v_rev_vno TEXT;
  v_deliv RECORD;
  v_ct RECORD;
  v_unlinked_gdt INT := 0;
  v_unlinked_pi INT := 0;
  v_unlinked_si INT := 0;
  v_voided_bcc INT := 0;
  v_rolled_back_liters NUMERIC(18,3) := 0;
  v_reversed_credit_txs INT := 0;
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

  v_rev_voucher_id := (v_rev_res->>'voucher_id')::UUID;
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

  -- Tru nguoc ton bon (current_book_liters) neu chung tu dao co phieu nhap bon (tank_deliveries)
  FOR v_deliv IN
    SELECT id, tank_id, actual_liters
      FROM public.tank_deliveries
     WHERE company_id = v_profile.company_id
       AND voucher_id = v_orig.id
     FOR UPDATE
  LOOP
    UPDATE public.tanks
       SET current_book_liters = GREATEST(0, current_book_liters - COALESCE(v_deliv.actual_liters, 0)),
           version = version + 1
     WHERE id = v_deliv.tank_id
       AND company_id = v_profile.company_id;
    v_rolled_back_liters := v_rolled_back_liters + COALESCE(v_deliv.actual_liters, 0);
  END LOOP;

  -- Ghi but toan dieu chinh am cong no neu chung tu dao da phat sinh CREDIT_SALE tren credit_transactions
  FOR v_ct IN
    SELECT *
      FROM public.credit_transactions
     WHERE company_id = v_profile.company_id
       AND voucher_id = v_orig.id
       AND tx_type = 'CREDIT_SALE'
       AND amount > 0
  LOOP
    INSERT INTO public.credit_transactions (
      company_id, station_id, b2b_customer_id, partner_id, tx_type, tx_date,
      amount, sales_invoice_id, voucher_id, note, created_by
    )
    VALUES (
      v_profile.company_id, v_ct.station_id, v_ct.b2b_customer_id, v_ct.partner_id,
      'ADJUSTMENT', v_adj_date, -v_ct.amount, v_ct.sales_invoice_id, v_rev_voucher_id,
      'Dao cong no do ghi dao chung tu ' || v_orig.voucher_no || ' (' || v_rev_vno || ')',
      v_uid
    );
    v_reversed_credit_txs := v_reversed_credit_txs + 1;
  END LOOP;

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
         idempotency_key = CASE WHEN idempotency_key IS NOT NULL THEN idempotency_key || ':rev:' || v_rev_vno ELSE NULL END,
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND voucher_id = v_orig.id
     AND status <> 'REVERSED';
  GET DIAGNOSTICS v_unlinked_pi = ROW_COUNT;

  UPDATE public.sales_invoices
     SET status = 'REVERSED',
         idempotency_key = CASE WHEN idempotency_key IS NOT NULL THEN idempotency_key || ':rev:' || v_rev_vno ELSE NULL END,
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
         purchase_invoice_id = NULL,
         ledger_posted_at = NULL,
         note = COALESCE(note, '') || ' [DA GHI DAO ' || v_rev_vno || ']',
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
      'reversal_voucher_id', v_rev_voucher_id,
      'unlinked_gdt_count', v_unlinked_gdt,
      'reversed_purchase_invoices', v_unlinked_pi,
      'reversed_sales_invoices', v_unlinked_si,
      'voided_bcc_settlements', v_voided_bcc,
      'rolled_back_tank_liters', v_rolled_back_liters,
      'reversed_credit_txs', v_reversed_credit_txs
    ),
    'SUCCESS',
    p_reason
  );

  RETURN v_rev_res || jsonb_build_object(
    'original_voucher_id', v_orig.id,
    'reversed_by', v_rev_vno,
    'reverses_entry_id', v_orig.id,
    'unlinked_gdt_count', v_unlinked_gdt,
    'voided_bcc_settlements', v_voided_bcc,
    'rolled_back_tank_liters', v_rolled_back_liters,
    'reversed_credit_txs', v_reversed_credit_txs
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reverse_voucher_rpc(UUID, DATE, TEXT, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reverse_voucher_rpc(UUID, DATE, TEXT, TEXT, BOOLEAN, TEXT) TO authenticated;

-- -----------------------------------------------------------------------------
-- 2. Cap nhat post_purchase_from_gdt_rpc: bo qua ban ghi REVERSED/VOIDED khi check idempotency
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
       AND idempotency_key = v_idem
       AND status NOT IN ('REVERSED', 'VOIDED');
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
-- 3. Cap nhat post_sales_from_gdt_rpc:
--    - Bo qua ban ghi REVERSED/VOIDED khi check idempotency
--    - Tu dong tao / gan doi tuong chuan KHACH_LE cho hoa don ban le treo No 131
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
       AND idempotency_key = v_idem
       AND status NOT IN ('REVERSED', 'VOIDED');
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

  v_inv_no := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'invoice_no', '')), ''), CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.invoice_no ELSE '' END);
  v_inv_series := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'invoice_serial', '')), ''), CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.invoice_series ELSE '' END);
  v_inv_form := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'invoice_form', '')), ''), CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.invoice_form ELSE NULL END);
  v_inv_date := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'invoice_date', '')), '')::DATE,
    CASE WHEN v_gdt_id IS NOT NULL THEN v_gdt.invoice_date ELSE (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE END
  );
  v_buyer_tax := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'buyer_tax_code', '')), ''), CASE WHEN v_gdt_id IS NOT NULL THEN NULLIF(TRIM(COALESCE(v_gdt.buyer_tax_code, '')), '') ELSE NULL END);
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

  -- Neu la hoa don ban le (khong MST hoac co use_retail_partner = true) treo No 131 ma chua chon customer_id:
  -- tu dong tim / tao doi tuong chuan KHACH_LE de theo doi & can tru Tien mat (1111) + Sao ke QR/POS (1121)
  IF v_debit_acc LIKE '131%'
     AND v_debit_acc <> '131-POS'
     AND v_customer_id IS NULL
     AND (COALESCE((p_payload->>'use_retail_partner')::BOOLEAN, FALSE) OR v_buyer_tax IS NULL) THEN
    INSERT INTO public.partners (
      company_id, partner_code, partner_name, partner_type,
      is_customer, is_supplier, is_active
    )
    VALUES (
      v_profile.company_id,
      'KHACH_LE',
      'Khách lẻ tại trạm (Tiền mặt / QR / POS)',
      'CUSTOMER',
      TRUE,
      FALSE,
      TRUE
    )
    ON CONFLICT (company_id, partner_code) DO NOTHING;

    SELECT id INTO v_customer_id
      FROM public.partners
     WHERE company_id = v_profile.company_id
       AND partner_code = 'KHACH_LE'
     LIMIT 1;
  END IF;

  IF v_b2b_cust_id IS NULL AND v_customer_id IS NOT NULL THEN
    SELECT id INTO v_b2b_cust_id
      FROM public.b2b_customers
     WHERE company_id = v_profile.company_id
       AND partner_id = v_customer_id
     LIMIT 1;
  END IF;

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
    'credit_transaction_id', v_credit_tx_id,
    'customer_id', v_customer_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.post_sales_from_gdt_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_sales_from_gdt_rpc(JSONB) TO authenticated;
