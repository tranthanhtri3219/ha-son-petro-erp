-- ============================================================================
-- MIGRATION 034: BATCH RPC post_vouchers_batch_rpc (Ghi sổ hàng loạt 1 round-trip)
-- ============================================================================
-- Mục tiêu:
--   Giảm thời gian ghi sổ sao kê ngân hàng / lô chứng từ từ 45–60 giây (N round-trip tuần tự)
--   xuống ~1 giây bằng 1 lời gọi RPC duy nhất cho mỗi lô 40–100 chứng từ.
--   - Mỗi phần tử trong p_items vẫn đi qua đúng `public.post_voucher_rpc(v_item)`
--     nên bảo toàn 100% RBAC, khóa kỳ, cân Nợ/Có, idempotency_key, audit_logs & số chứng từ đơn điệu.
--   - Mỗi dòng bọc savepoint BEGIN ... EXCEPTION WHEN OTHERS để 1 dòng lỗi không làm hỏng các dòng khác.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.post_vouchers_batch_rpc(p_items JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions', 'pg_temp'
SET statement_timeout TO '60s'
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_item JSONB;
  v_idx INT := 0;
  v_res JSONB;
  v_results JSONB := '[]'::JSONB;
  v_ok_count INT := 0;
  v_err_count INT := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Nguoi dung chua dang nhap!';
  END IF;

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_BATCH_PAYLOAD: p_items phai la mang JSON!';
  END IF;

  IF jsonb_array_length(p_items) > 200 THEN
    RAISE EXCEPTION 'BATCH_TOO_LARGE: Toi da 200 chung tu moi lan goi batch RPC!';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    BEGIN
      v_res := public.post_voucher_rpc(v_item);
      v_results := v_results || jsonb_build_array(
        jsonb_build_object('index', v_idx, 'ok', TRUE, 'data', v_res, 'error', NULL)
      );
      v_ok_count := v_ok_count + 1;
    EXCEPTION WHEN OTHERS THEN
      v_results := v_results || jsonb_build_array(
        jsonb_build_object('index', v_idx, 'ok', FALSE, 'data', NULL, 'error', SQLERRM)
      );
      v_err_count := v_err_count + 1;
    END;
    v_idx := v_idx + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'total', v_idx,
    'ok_count', v_ok_count,
    'error_count', v_err_count,
    'results', v_results
  );
END;
$$;

REVOKE ALL ON FUNCTION public.post_vouchers_batch_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_vouchers_batch_rpc(JSONB) TO authenticated;
