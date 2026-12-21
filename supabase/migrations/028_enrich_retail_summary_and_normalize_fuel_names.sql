-- =============================================================================
-- Migration 028:
-- 1) Mở rộng upsert_gdt_invoices_batch_rpc để coi code='RETAIL_DAILY_SUMMARY' là
--    dòng gộp chung cần được nâng cấp/tách mặt hàng xăng dầu khi nạp lại Excel.
-- 2) Chuẩn hóa tên mặt hàng (chỉ key 'name' trong JSONB items) cho các hóa đơn
--    1C26MHS đã nạp có tên chung "Hàng hóa, dịch vụ" nhưng có sẵn mã hàng chuẩn
--    (E10, A95, RON95, DO005, DO5S, DO0001, Dau0001SV, HH00002). Không đụng sổ cái.
-- =============================================================================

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
  v_new_items JSONB;
  v_should_enrich_items BOOLEAN := FALSE;
  v_existing_has_generic BOOLEAN := FALSE;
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
    v_new_items := CASE WHEN jsonb_typeof(v_item->'items') = 'array' THEN v_item->'items' ELSE NULL END;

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
        -- Cho phép làm giàu/tách lại items nếu chưa hạch toán HOẶC dữ liệu cũ đang là tên chung / RETAIL_DAILY_SUMMARY
        v_existing_has_generic := EXISTS (
          SELECT 1
            FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(v_existing.items) = 'array' THEN v_existing.items ELSE '[]'::JSONB END
            ) AS el
           WHERE LOWER(TRIM(COALESCE(el->>'name', ''))) IN ('hàng hóa, dịch vụ', 'hang hoa, dich vu', 'hàng hóa / dịch vụ', 'hàng hóa', 'hhdv', '')
              OR COALESCE(el->>'code', '') = 'RETAIL_DAILY_SUMMARY'
        );
        v_should_enrich_items :=
          v_new_items IS NOT NULL
          AND jsonb_array_length(v_new_items) > 0
          AND (
            v_existing.accounting_status = 'UNPOSTED'
            OR jsonb_typeof(v_existing.items) <> 'array'
            OR jsonb_array_length(v_existing.items) = 0
            OR jsonb_array_length(v_new_items) > jsonb_array_length(v_existing.items)
            OR v_existing_has_generic
          );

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
               items = CASE WHEN v_should_enrich_items THEN v_new_items ELSE items END,
               xml_storage_path = COALESCE(v_xml_path, xml_storage_path),
               pdf_storage_path = COALESCE(v_pdf_path, pdf_storage_path),
               synced_at = NOW(),
               version = version + 1
         WHERE id = v_existing.id;

        IF v_should_enrich_items AND v_existing.accounting_status = 'POSTED' THEN
          IF v_direction = 'OUTBOUND' AND v_existing.linked_sales_invoice_id IS NOT NULL THEN
            UPDATE public.sales_invoices
               SET items = v_new_items
             WHERE id = v_existing.linked_sales_invoice_id
               AND company_id = v_profile.company_id;
          ELSIF v_direction = 'INBOUND' AND v_existing.linked_purchase_invoice_id IS NOT NULL THEN
            UPDATE public.purchase_invoices
               SET items = v_new_items
             WHERE id = v_existing.linked_purchase_invoice_id
               AND company_id = v_profile.company_id;
          END IF;
        END IF;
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
        COALESCE(v_new_items, '[]'::JSONB),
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

-- 2) Chuẩn hóa ngay tên mặt hàng cho các hóa đơn đã lưu có name='Hàng hóa, dịch vụ' nhưng đã có sẵn code xăng dầu chuẩn
WITH normalized AS (
  SELECT
    g.id,
    g.linked_sales_invoice_id,
    (
      SELECT jsonb_agg(
        CASE
          WHEN LOWER(TRIM(COALESCE(el->>'name', ''))) IN ('hàng hóa, dịch vụ', 'hang hoa, dich vu', 'hàng hóa / dịch vụ', 'hàng hóa', 'hhdv', '') THEN
            CASE UPPER(TRIM(COALESCE(el->>'code', '')))
              WHEN 'E10' THEN jsonb_set(el, '{name}', '"Xăng E10 RON 95-III"'::jsonb)
              WHEN 'A95' THEN jsonb_set(el, '{name}', '"Xăng E10 RON 95-III"'::jsonb)
              WHEN 'A95-III' THEN jsonb_set(el, '{name}', '"Xăng E10 RON 95-III"'::jsonb)
              WHEN 'RON95' THEN jsonb_set(el, '{name}', '"Xăng E10 RON 95-III"'::jsonb)
              WHEN 'DO005' THEN jsonb_set(el, '{name}', '"Dầu Điêzen 0,05S Mức 2"'::jsonb)
              WHEN 'DO5S' THEN jsonb_set(el, '{name}', '"Dầu Điêzen 0,05S Mức 2"'::jsonb)
              WHEN 'HH00002' THEN jsonb_set(el, '{name}', '"Dầu Điêzen 0,05S Mức 2"'::jsonb)
              WHEN 'DO0001' THEN jsonb_set(el, '{name}', '"Dầu Điêzen 0,001S Mức 5"'::jsonb)
              WHEN 'DAU0001SV' THEN jsonb_set(el, '{name}', '"Dầu Điêzen 0,001S Mức 5"'::jsonb)
              ELSE el
            END
          ELSE el
        END
      )
      FROM jsonb_array_elements(g.items) AS el
    ) AS new_items
  FROM public.gdt_invoices g
  WHERE jsonb_typeof(g.items) = 'array'
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(g.items) AS el
      WHERE LOWER(TRIM(COALESCE(el->>'name', ''))) IN ('hàng hóa, dịch vụ', 'hang hoa, dich vu', 'hàng hóa / dịch vụ', 'hàng hóa', 'hhdv', '')
        AND UPPER(TRIM(COALESCE(el->>'code', ''))) IN ('E10', 'A95', 'A95-III', 'RON95', 'DO005', 'DO5S', 'HH00002', 'DO0001', 'DAU0001SV')
    )
),
upd_gdt AS (
  UPDATE public.gdt_invoices g
     SET items = n.new_items
    FROM normalized n
   WHERE g.id = n.id
     AND n.new_items IS NOT NULL
  RETURNING g.id, n.linked_sales_invoice_id, n.new_items
)
UPDATE public.sales_invoices s
   SET items = u.new_items
  FROM upd_gdt u
 WHERE s.id = u.linked_sales_invoice_id
   AND u.linked_sales_invoice_id IS NOT NULL;
