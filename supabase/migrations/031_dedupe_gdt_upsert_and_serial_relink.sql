-- =============================================================================
-- Migration 031:
-- 1) Đăng ký thêm 3 ký hiệu HĐ bán ra cho Cửa hàng 18 (HSP-CH18):
--    1C26MPA, 1C26MPB, 1C26MPC (POS_RETAIL, mẫu số 1)
-- 2) Nâng cấp relink_sales_invoices_by_serials_rpc() chuẩn hóa tiền tố mẫu số 1
--    (1C26MPA <-> C26MPA, 1C26THS <-> C26THS)
-- 3) Nâng cấp upsert_gdt_invoices_batch_rpc() chống trùng hóa đơn xuất tự động:
--    - Khử trùng xuyên chuẩn ký hiệu (1C26xxx <-> C26xxx) & số 0 đầu (000123 <-> 123)
--    - Chặn trùng BL-YYYYMMDD với hóa đơn bán lẻ rời cùng ngày + ký hiệu
-- =============================================================================

-- 1) Bổ sung 3 ký hiệu mới (1C26MPA, 1C26MPB, 1C26MPC) cho HSP-CH18 (idempotent)
INSERT INTO public.station_invoice_serials (
  company_id,
  station_id,
  template_code,
  invoice_serial,
  channel_type,
  note,
  is_active
)
SELECT
  s.company_id,
  s.id AS station_id,
  '1' AS template_code,
  ser.invoice_serial,
  'POS_RETAIL' AS channel_type,
  'Mở bổ sung cho Cửa hàng 18 (MPA/MPB/MPC)' AS note,
  TRUE AS is_active
FROM public.stations s
CROSS JOIN (
  VALUES ('1C26MPA'), ('1C26MPB'), ('1C26MPC')
) AS ser(invoice_serial)
WHERE UPPER(TRIM(s.station_code)) = 'HSP-CH18'
ON CONFLICT (company_id, invoice_serial)
DO UPDATE SET
  station_id = EXCLUDED.station_id,
  template_code = EXCLUDED.template_code,
  channel_type = EXCLUDED.channel_type,
  is_active = TRUE,
  updated_at = NOW();

-- 2) Nâng cấp relink_sales_invoices_by_serials_rpc(): khớp cả dạng có/không có tiền tố mẫu số 1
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

  UPDATE public.gdt_invoices g
     SET station_id = s.station_id
    FROM public.station_invoice_serials s
   WHERE g.company_id = v_profile.company_id
     AND s.company_id = v_profile.company_id
     AND s.is_active = TRUE
     AND g.direction = 'OUTBOUND'
     AND REGEXP_REPLACE(UPPER(REGEXP_REPLACE(COALESCE(g.invoice_series, ''), '\s+', '', 'g')), '^[1-6](?=[CK][0-9]{2})', '') =
         REGEXP_REPLACE(UPPER(REGEXP_REPLACE(COALESCE(s.invoice_serial, ''), '\s+', '', 'g')), '^[1-6](?=[CK][0-9]{2})', '')
     AND g.station_id IS DISTINCT FROM s.station_id;
  GET DIAGNOSTICS v_gdt_updated = ROW_COUNT;

  UPDATE public.sales_invoices si
     SET station_id = s.station_id
    FROM public.station_invoice_serials s
   WHERE si.company_id = v_profile.company_id
     AND s.company_id = v_profile.company_id
     AND s.is_active = TRUE
     AND REGEXP_REPLACE(UPPER(REGEXP_REPLACE(COALESCE(si.invoice_serial, ''), '\s+', '', 'g')), '^[1-6](?=[CK][0-9]{2})', '') =
         REGEXP_REPLACE(UPPER(REGEXP_REPLACE(COALESCE(s.invoice_serial, ''), '\s+', '', 'g')), '^[1-6](?=[CK][0-9]{2})', '')
     AND si.station_id IS DISTINCT FROM s.station_id;
  GET DIAGNOSTICS v_si_updated = ROW_COUNT;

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

-- 3) Nâng cấp upsert_gdt_invoices_batch_rpc(): chuẩn hóa series/invoice_no & chặn trùng BL vs HĐ lẻ rời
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
  v_series_core TEXT;
  v_inv_no TEXT;
  v_inv_no_norm TEXT;
  v_inv_date DATE;
  v_raw_tct TEXT;
  v_tct_status TEXT;
  v_vat_group SMALLINT;
  v_xml_path TEXT;
  v_pdf_path TEXT;
  v_station_id UUID;
  v_buyer_tax TEXT;
  v_existing RECORD;
  v_new_id UUID;
  v_new_items JSONB;
  v_should_enrich_items BOOLEAN := FALSE;
  v_existing_has_generic BOOLEAN := FALSE;
  v_has_retail_conflict BOOLEAN := FALSE;
  v_inserted INT := 0;
  v_updated INT := 0;
  v_skipped_conflicts INT := 0;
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
    v_series := UPPER(REGEXP_REPLACE(TRIM(COALESCE(v_item->>'invoice_series', '')), '\s+', '', 'g'));
    v_series_core := REGEXP_REPLACE(v_series, '^[1-6](?=[CK][0-9]{2})', '');
    v_inv_no := TRIM(COALESCE(v_item->>'invoice_no', ''));
    v_inv_no_norm := COALESCE(NULLIF(LTRIM(v_inv_no, '0'), ''), v_inv_no);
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
    v_buyer_tax := NULLIF(TRIM(COALESCE(v_item->>'buyer_tax_code', '')), '');
    v_new_items := CASE WHEN jsonb_typeof(v_item->'items') = 'array' THEN v_item->'items' ELSE NULL END;

    -- 1. Tìm bản ghi trùng khớp (chuẩn hóa tiền tố số mẫu 1 và số 0 đầu của số hóa đơn)
    SELECT * INTO v_existing
      FROM public.gdt_invoices
     WHERE company_id = v_profile.company_id
       AND direction = v_direction
       AND seller_tax_code = v_seller_tax
       AND (
         invoice_series = v_series
         OR REGEXP_REPLACE(UPPER(REGEXP_REPLACE(TRIM(invoice_series), '\s+', '', 'g')), '^[1-6](?=[CK][0-9]{2})', '') = v_series_core
       )
       AND (
         invoice_no = v_inv_no
         OR COALESCE(NULLIF(LTRIM(TRIM(invoice_no), '0'), ''), TRIM(invoice_no)) = v_inv_no_norm
       )
     ORDER BY CASE WHEN invoice_series = v_series AND invoice_no = v_inv_no THEN 0 ELSE 1 END
     LIMIT 1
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
          'type', 'TCT_STATUS_CHANGED',
          'gdt_invoice_id', v_existing.id,
          'invoice_series', v_existing.invoice_series,
          'invoice_no', v_existing.invoice_no,
          'seller_tax_code', v_seller_tax,
          'previous_tct_status', v_existing.tct_status,
          'new_tct_status', v_tct_status,
          'accounting_status', v_existing.accounting_status,
          'linked_voucher_id', v_existing.linked_voucher_id
        ));
      ELSE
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
               buyer_tax_code = COALESCE(v_buyer_tax, buyer_tax_code),
               buyer_name = COALESCE(NULLIF(TRIM(COALESCE(v_item->>'buyer_name', '')), ''), buyer_name),
               invoice_form = COALESCE(NULLIF(TRIM(COALESCE(v_item->>'invoice_form', '')), ''), invoice_form),
               lookup_code = COALESCE(NULLIF(TRIM(COALESCE(v_item->>'lookup_code', '')), ''), lookup_code),
               is_pos_sco = COALESCE((v_item->>'is_pos_sco')::BOOLEAN, is_pos_sco),
               station_id = COALESCE(v_station_id, station_id),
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
      -- 2. Chặn trùng chéo giữa bảng tổng hợp bán lẻ ngày (BL-YYYYMMDD) và HĐ bán lẻ rời (không MST mua)
      v_has_retail_conflict := FALSE;
      IF v_direction = 'OUTBOUND' AND v_tct_status NOT IN ('CANCELLED', 'REPLACED') THEN
        IF v_inv_no LIKE 'BL-%' THEN
          SELECT EXISTS (
            SELECT 1
              FROM public.gdt_invoices g
             WHERE g.company_id = v_profile.company_id
               AND g.direction = 'OUTBOUND'
               AND g.invoice_date = v_inv_date
               AND g.invoice_no NOT LIKE 'BL-%'
               AND NULLIF(TRIM(COALESCE(g.buyer_tax_code, '')), '') IS NULL
               AND g.tct_status NOT IN ('CANCELLED', 'REPLACED')
               AND g.accounting_status <> 'IGNORED'
               AND REGEXP_REPLACE(UPPER(REGEXP_REPLACE(TRIM(g.invoice_series), '\s+', '', 'g')), '^[1-6](?=[CK][0-9]{2})', '') = v_series_core
          ) INTO v_has_retail_conflict;
        ELSIF v_buyer_tax IS NULL THEN
          SELECT EXISTS (
            SELECT 1
              FROM public.gdt_invoices g
             WHERE g.company_id = v_profile.company_id
               AND g.direction = 'OUTBOUND'
               AND g.invoice_date = v_inv_date
               AND g.invoice_no LIKE 'BL-%'
               AND g.tct_status NOT IN ('CANCELLED', 'REPLACED')
               AND g.accounting_status <> 'IGNORED'
               AND REGEXP_REPLACE(UPPER(REGEXP_REPLACE(TRIM(g.invoice_series), '\s+', '', 'g')), '^[1-6](?=[CK][0-9]{2})', '') = v_series_core
          ) INTO v_has_retail_conflict;
        END IF;
      END IF;

      IF v_has_retail_conflict THEN
        v_skipped_conflicts := v_skipped_conflicts + 1;
        v_alerts := v_alerts || jsonb_build_array(jsonb_build_object(
          'type', 'DUPLICATE_RETAIL_CONFLICT',
          'invoice_series', v_series,
          'invoice_no', v_inv_no,
          'invoice_date', v_inv_date,
          'message', 'Chặn trùng bán lẻ: ngày ' || v_inv_date::TEXT || ' ký hiệu ' || v_series || ' đã tồn tại bảng gộp BL hoặc HĐ bán lẻ rời.'
        ));
        CONTINUE;
      END IF;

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
        v_buyer_tax,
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
    'skipped_conflicts', v_skipped_conflicts,
    'alert_count', jsonb_array_length(v_alerts),
    'alerts', v_alerts,
    'ids', v_ids
  );
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_gdt_invoices_batch_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_gdt_invoices_batch_rpc(JSONB) TO authenticated;
