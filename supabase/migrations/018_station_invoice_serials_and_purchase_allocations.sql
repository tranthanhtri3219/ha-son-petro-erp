-- =============================================================================
-- MIGRATION 018: ANH XA KY HIEU HOA DON BAN RA THEO TRAM (CH22: 2 MAU, CH18: 3 MAU)
--                VA PHAN BO HOA DON MUA XANG DAU / CUOC VE 1 HOAC NHIEU TRAM (XE GHEP)
-- ERP Xang Dau Ha Son Petro — Single Source of Truth, Multi-Company, RLS Fail-Closed
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. BANG ANH XA KY HIEU / MAU HOA DON BAN RA -> CUA HANG (station_invoice_serials)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.station_invoice_serials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE RESTRICT,
  template_code VARCHAR(20) NOT NULL DEFAULT '1',
  invoice_serial VARCHAR(40) NOT NULL,
  channel_type VARCHAR(24) NOT NULL DEFAULT 'MIXED'
    CHECK (channel_type IN ('POS_RETAIL', 'B2B_CONTRACT', 'MIXED')),
  note TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_station_invoice_serial_company UNIQUE (company_id, invoice_serial)
);

CREATE INDEX IF NOT EXISTS idx_station_invoice_serials_company_station
  ON public.station_invoice_serials (company_id, station_id, is_active);

-- -----------------------------------------------------------------------------
-- 2. BANG PHAN BO HOA DON MUA XANG DAU / CUOC VE TUNG TRAM & BON (purchase_invoice_allocations)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.purchase_invoice_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  purchase_invoice_id UUID NOT NULL REFERENCES public.purchase_invoices(id) ON DELETE CASCADE,
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE RESTRICT,
  tank_id UUID NULL REFERENCES public.tanks(id) ON DELETE RESTRICT,
  purchase_order_id UUID NULL REFERENCES public.fuel_purchase_orders(id) ON DELETE SET NULL,
  allocation_type VARCHAR(24) NOT NULL DEFAULT 'FUEL_1561'
    CHECK (allocation_type IN ('FUEL_1561', 'FREIGHT_1562')),
  item_code VARCHAR(60),
  item_name TEXT,
  quantity_liters NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (quantity_liters >= 0),
  amount NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  ratio_pct NUMERIC(9,4) NOT NULL DEFAULT 100 CHECK (ratio_pct >= 0 AND ratio_pct <= 100),
  note TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_purchase_alloc_company_station
  ON public.purchase_invoice_allocations (company_id, station_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_purchase_alloc_invoice
  ON public.purchase_invoice_allocations (purchase_invoice_id);

-- -----------------------------------------------------------------------------
-- 3. RLS FAIL-CLOSED + REVOKE ANON
-- -----------------------------------------------------------------------------
ALTER TABLE public.station_invoice_serials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.station_invoice_serials FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.station_invoice_serials FROM anon;

ALTER TABLE public.purchase_invoice_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_invoice_allocations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.purchase_invoice_allocations FROM anon;

-- 3.1 RLS: station_invoice_serials
DROP POLICY IF EXISTS station_invoice_serials_select ON public.station_invoice_serials;
DROP POLICY IF EXISTS station_invoice_serials_insert ON public.station_invoice_serials;
DROP POLICY IF EXISTS station_invoice_serials_update ON public.station_invoice_serials;
DROP POLICY IF EXISTS station_invoice_serials_delete ON public.station_invoice_serials;

CREATE POLICY station_invoice_serials_select ON public.station_invoice_serials
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
);

CREATE POLICY station_invoice_serials_insert ON public.station_invoice_serials
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY station_invoice_serials_update ON public.station_invoice_serials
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

CREATE POLICY station_invoice_serials_delete ON public.station_invoice_serials
FOR DELETE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 3.2 RLS: purchase_invoice_allocations
DROP POLICY IF EXISTS purchase_invoice_allocations_select ON public.purchase_invoice_allocations;
DROP POLICY IF EXISTS purchase_invoice_allocations_insert ON public.purchase_invoice_allocations;
DROP POLICY IF EXISTS purchase_invoice_allocations_update ON public.purchase_invoice_allocations;
DROP POLICY IF EXISTS purchase_invoice_allocations_delete ON public.purchase_invoice_allocations;

CREATE POLICY purchase_invoice_allocations_select ON public.purchase_invoice_allocations
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY purchase_invoice_allocations_insert ON public.purchase_invoice_allocations
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY purchase_invoice_allocations_update ON public.purchase_invoice_allocations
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

CREATE POLICY purchase_invoice_allocations_delete ON public.purchase_invoice_allocations
FOR DELETE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- -----------------------------------------------------------------------------
-- 4. NANG CAP post_purchase_from_gdt_rpc: HO TRO PHAN BO XE GHEP NHIEU TRAM
--    (station_allocations -> tach dong No 1561/1562 theo tung tram, giu 1 Co 331)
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
  -- Bien ho tro tach phan bo nhieu tram (station_allocations)
  v_has_station_splits BOOLEAN := FALSE;
  v_split JSONB;
  v_split_st_id UUID;
  v_split_tank_id UUID;
  v_split_po_id UUID;
  v_split_amt NUMERIC(18,2);
  v_split_liters NUMERIC(18,3);
  v_split_sum_amt NUMERIC(18,2) := 0;
  v_split_st_code TEXT;
  v_alloc_type TEXT;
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
  END IF;

  v_has_station_splits :=
    jsonb_typeof(p_payload->'station_allocations') = 'array'
    AND jsonb_array_length(p_payload->'station_allocations') > 0;

  IF v_has_station_splits THEN
    v_split_sum_amt := 0;
    FOR v_split IN SELECT * FROM jsonb_array_elements(p_payload->'station_allocations') LOOP
      v_split_st_id := NULLIF(TRIM(COALESCE(v_split->>'station_id', '')), '')::UUID;
      v_split_amt := ROUND(COALESCE((v_split->>'amount')::NUMERIC, 0), 2);
      IF v_split_st_id IS NULL OR v_split_amt <= 0 THEN
        RAISE EXCEPTION 'VALIDATION_ERROR: Dong phan bo tram phai co station_id va so tien > 0!';
      END IF;
      SELECT station_code INTO v_split_st_code
        FROM public.stations
       WHERE id = v_split_st_id AND company_id = v_profile.company_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Tram phan bo % khong thuoc cong ty!', v_split_st_id;
      END IF;
      v_split_sum_amt := v_split_sum_amt + v_split_amt;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'description', v_desc || ' [' || COALESCE(v_split_st_code, 'TRAM') || ']',
        'debit_account', v_debit_acc,
        'credit_account', v_credit_acc,
        'debit_amount', v_split_amt,
        'credit_amount', v_split_amt,
        'partner_id', v_supplier_id,
        'station_id', v_split_st_id,
        'vat_group', v_vat_group,
        'is_cit_deductible', v_is_cit_deduct,
        'tax_non_deductible_b4', NOT v_is_cit_deduct
      ));
    END LOOP;

    IF ABS(v_split_sum_amt - v_base_debit) > 10 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Tong tien phan bo tram (%) khong khop gia tri hoa don (%)!',
        v_split_sum_amt, v_base_debit;
    END IF;

    IF v_vat_group NOT IN (2, 5) AND v_vat_amt > 0 THEN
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
  ELSE
    IF v_vat_group IN (2, 5) THEN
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

  -- Luu chi tiet phan bo tram vao purchase_invoice_allocations (1561 hoac 1562)
  v_alloc_type := CASE WHEN v_debit_acc LIKE '1562%' THEN 'FREIGHT_1562' ELSE 'FUEL_1561' END;
  IF v_has_station_splits THEN
    FOR v_split IN SELECT * FROM jsonb_array_elements(p_payload->'station_allocations') LOOP
      v_split_st_id := NULLIF(TRIM(COALESCE(v_split->>'station_id', '')), '')::UUID;
      v_split_tank_id := NULLIF(TRIM(COALESCE(v_split->>'tank_id', '')), '')::UUID;
      v_split_po_id := NULLIF(TRIM(COALESCE(v_split->>'purchase_order_id', '')), '')::UUID;
      v_split_amt := ROUND(COALESCE((v_split->>'amount')::NUMERIC, 0), 2);
      v_split_liters := ROUND(COALESCE((v_split->>'quantity_liters')::NUMERIC, (v_split->>'liters')::NUMERIC, 0), 3);

      INSERT INTO public.purchase_invoice_allocations (
        company_id, purchase_invoice_id, station_id, tank_id, purchase_order_id,
        allocation_type, item_code, item_name, quantity_liters, amount, ratio_pct, note, created_by
      )
      VALUES (
        v_profile.company_id, v_pi_id, v_split_st_id, v_split_tank_id, v_split_po_id,
        v_alloc_type,
        NULLIF(TRIM(COALESCE(v_split->>'item_code', '')), ''),
        NULLIF(TRIM(COALESCE(v_split->>'item_name', '')), ''),
        v_split_liters,
        v_split_amt,
        CASE WHEN v_base_debit > 0 THEN LEAST(100, GREATEST(0, ROUND((v_split_amt / v_base_debit) * 100, 4))) ELSE 100 END,
        NULLIF(TRIM(COALESCE(v_split->>'note', '')), ''),
        v_uid
      );
    END LOOP;
  ELSIF v_station_id IS NOT NULL AND v_debit_acc ~ '^(1561|1562)' THEN
    INSERT INTO public.purchase_invoice_allocations (
      company_id, purchase_invoice_id, station_id, allocation_type,
      quantity_liters, amount, ratio_pct, note, created_by
    )
    VALUES (
      v_profile.company_id, v_pi_id, v_station_id, v_alloc_type,
      0, v_base_debit, 100, 'Phan bo 100% ve 1 cua hang', v_uid
    );
  END IF;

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
    'prepaid_tool_id', v_tool_id,
    'split_stations', v_has_station_splits
  );
END;
$$;

REVOKE ALL ON FUNCTION public.post_purchase_from_gdt_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_purchase_from_gdt_rpc(JSONB) TO authenticated;

-- -----------------------------------------------------------------------------
-- 5. RPC DONG BO LAI TRAM CHO HOA DON BAN RA CU THEO BANG ANH XA KY HIEU
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.relink_sales_invoices_by_serials_rpc()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_gdt_updated INT := 0;
  v_si_updated INT := 0;
  v_v_updated INT := 0;
  v_vl_updated INT := 0;
  v_je_updated INT := 0;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc dong bo lai tram hoa don!';
  END IF;

  -- 1. Cap nhat gdt_invoices (OUTBOUND)
  UPDATE public.gdt_invoices g
     SET station_id = s.station_id
    FROM public.station_invoice_serials s
   WHERE g.company_id = v_profile.company_id
     AND s.company_id = v_profile.company_id
     AND s.is_active = TRUE
     AND g.direction = 'OUTBOUND'
     AND UPPER(REGEXP_REPLACE(COALESCE(g.invoice_series, ''), '\s+', '', 'g')) =
         UPPER(REGEXP_REPLACE(COALESCE(s.invoice_serial, ''), '\s+', '', 'g'))
     AND g.station_id IS DISTINCT FROM s.station_id;
  GET DIAGNOSTICS v_gdt_updated = ROW_COUNT;

  -- 2. Cap nhat sales_invoices
  UPDATE public.sales_invoices si
     SET station_id = s.station_id
    FROM public.station_invoice_serials s
   WHERE si.company_id = v_profile.company_id
     AND s.company_id = v_profile.company_id
     AND s.is_active = TRUE
     AND UPPER(REGEXP_REPLACE(COALESCE(si.invoice_serial, ''), '\s+', '', 'g')) =
         UPPER(REGEXP_REPLACE(COALESCE(s.invoice_serial, ''), '\s+', '', 'g'))
     AND si.station_id IS DISTINCT FROM s.station_id;
  GET DIAGNOSTICS v_si_updated = ROW_COUNT;

  -- 3. Cap nhat vouchers / voucher_lines / journal_entries gan voi sales_invoices da cap nhat
  UPDATE public.vouchers v
     SET station_id = si.station_id
    FROM public.sales_invoices si
   WHERE v.company_id = v_profile.company_id
     AND si.company_id = v_profile.company_id
     AND si.voucher_id = v.id
     AND si.station_id IS NOT NULL
     AND v.station_id IS DISTINCT FROM si.station_id;
  GET DIAGNOSTICS v_v_updated = ROW_COUNT;

  UPDATE public.voucher_lines vl
     SET station_id = si.station_id
    FROM public.sales_invoices si
   WHERE vl.company_id = v_profile.company_id
     AND si.company_id = v_profile.company_id
     AND si.voucher_id = vl.voucher_id
     AND si.station_id IS NOT NULL
     AND vl.station_id IS DISTINCT FROM si.station_id;
  GET DIAGNOSTICS v_vl_updated = ROW_COUNT;

  UPDATE public.journal_entries je
     SET station_id = si.station_id
    FROM public.sales_invoices si
   WHERE je.company_id = v_profile.company_id
     AND si.company_id = v_profile.company_id
     AND si.voucher_id = je.voucher_id
     AND si.station_id IS NOT NULL
     AND je.station_id IS DISTINCT FROM si.station_id;
  GET DIAGNOSTICS v_je_updated = ROW_COUNT;

  RETURN jsonb_build_object(
    'success', TRUE,
    'gdt_updated', v_gdt_updated,
    'sales_invoices_updated', v_si_updated,
    'vouchers_updated', v_v_updated,
    'voucher_lines_updated', v_vl_updated,
    'journal_entries_updated', v_je_updated
  );
END;
$$;

REVOKE ALL ON FUNCTION public.relink_sales_invoices_by_serials_rpc() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.relink_sales_invoices_by_serials_rpc() TO authenticated;

-- -----------------------------------------------------------------------------
-- 6. BAT REALTIME CHO 2 BANG MOI (IDEMPOTENT)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOR v_tbl IN SELECT unnest(ARRAY[
    'station_invoice_serials',
    'purchase_invoice_allocations'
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
