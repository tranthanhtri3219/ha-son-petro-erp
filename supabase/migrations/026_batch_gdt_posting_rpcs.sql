-- =============================================================================
-- Migration 026: Bulk RPC gom lô hạch toán Hóa đơn Điện tử (Bán ra & Mua vào)
-- Giảm 95% độ trễ mạng (40 tờ / 1 lần gọi RPC thay vì 1 tờ / 1 HTTP request)
-- và bảo toàn 100% chuẩn TT99, RBAC, khóa kỳ, idempotency & savepoint từng tờ.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.post_sales_batch_from_gdt_rpc(p_items JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_total INT := 0;
  v_ok INT := 0;
  v_failed INT := 0;
  v_item JSONB;
  v_res JSONB;
  v_results JSONB := '[]'::JSONB;
  v_gdt_id TEXT;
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

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: p_items phai la mang JSON!';
  END IF;

  v_total := jsonb_array_length(p_items);
  IF v_total = 0 THEN
    RETURN jsonb_build_object(
      'success', TRUE,
      'total', 0,
      'ok_count', 0,
      'failed_count', 0,
      'results', '[]'::JSONB
    );
  END IF;
  IF v_total > 100 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Moi lo toi da 100 hoa don (nhan duoc %)!', v_total;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_gdt_id := COALESCE(v_item->>'gdt_invoice_id', '');
    BEGIN
      v_res := public.post_sales_from_gdt_rpc(v_item);
      v_ok := v_ok + 1;
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'gdt_invoice_id', v_gdt_id,
        'ok', TRUE,
        'voucher_no', COALESCE(v_res->>'voucher_no', 'POSTED'),
        'voucher_id', v_res->>'voucher_id',
        'customer_id', v_res->>'customer_id',
        'idempotent_replay', COALESCE((v_res->>'idempotent_replay')::BOOLEAN, FALSE)
      ));
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'gdt_invoice_id', v_gdt_id,
        'ok', FALSE,
        'error', SQLERRM
      ));
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'success', TRUE,
    'total', v_total,
    'ok_count', v_ok,
    'failed_count', v_failed,
    'results', v_results
  );
END;
$$;

REVOKE ALL ON FUNCTION public.post_sales_batch_from_gdt_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_sales_batch_from_gdt_rpc(JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION public.post_purchase_batch_from_gdt_rpc(p_items JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_total INT := 0;
  v_ok INT := 0;
  v_failed INT := 0;
  v_item JSONB;
  v_res JSONB;
  v_results JSONB := '[]'::JSONB;
  v_gdt_id TEXT;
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

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: p_items phai la mang JSON!';
  END IF;

  v_total := jsonb_array_length(p_items);
  IF v_total = 0 THEN
    RETURN jsonb_build_object(
      'success', TRUE,
      'total', 0,
      'ok_count', 0,
      'failed_count', 0,
      'results', '[]'::JSONB
    );
  END IF;
  IF v_total > 100 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Moi lo toi da 100 hoa don (nhan duoc %)!', v_total;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_gdt_id := COALESCE(v_item->>'gdt_invoice_id', '');
    BEGIN
      v_res := public.post_purchase_from_gdt_rpc(v_item);
      v_ok := v_ok + 1;
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'gdt_invoice_id', v_gdt_id,
        'ok', TRUE,
        'voucher_no', COALESCE(v_res->>'voucher_no', 'POSTED'),
        'voucher_id', v_res->>'voucher_id',
        'idempotent_replay', COALESCE((v_res->>'idempotent_replay')::BOOLEAN, FALSE)
      ));
    EXCEPTION WHEN OTHERS THEN
      v_failed := v_failed + 1;
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'gdt_invoice_id', v_gdt_id,
        'ok', FALSE,
        'error', SQLERRM
      ));
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'success', TRUE,
    'total', v_total,
    'ok_count', v_ok,
    'failed_count', v_failed,
    'results', v_results
  );
END;
$$;

REVOKE ALL ON FUNCTION public.post_purchase_batch_from_gdt_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_purchase_batch_from_gdt_rpc(JSONB) TO authenticated;
