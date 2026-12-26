-- ============================================================================
-- MIGRATION 035: ĐỀ NGHỊ THANH TOÁN LIÊN KẾT HÓA ĐƠN + XÁC NHẬN SẾP KÝ GIẤY/ZALO
-- ============================================================================
-- 1. Thêm cột `approval_channel` (APP | PAPER_SIGNED | ZALO_APPROVED) và
--    `approval_proof_path` (ảnh bản ký giấy / chụp màn hình Zalo lưu Private Bucket)
--    trên bảng `public.requests`.
-- 2. Nâng cấp `create_request_rpc` để lưu đầy đủ: `linked_invoice_ids`,
--    `payment_line_items`, `purchase_order_id`, `purchase_order_no`,
--    `payment_method`, `due_date`, `beneficiary_bank_account`, `beneficiary_bank_name`.
-- 3. Tạo 2 RPC nguyên tử (SECURITY DEFINER + RBAC + audit_logs):
--    - `confirm_offline_director_approval_rpc`: Kế toán xác nhận Sếp đã ký giấy / duyệt Zalo
--      -> chuyển phiếu sang APPROVED để mở nút Chi tiền (UNC/PC) không bị nghẽn việc.
--    - `link_existing_voucher_to_request_rpc`: Gắn số chứng từ BN/PC đã nạp từ Sao kê
--      vào ĐNTT -> chuyển PAID & đóng công nợ hóa đơn mà KHÔNG ghi trùng bút toán.
-- ============================================================================

ALTER TABLE public.requests
  ADD COLUMN IF NOT EXISTS approval_channel VARCHAR(24) NOT NULL DEFAULT 'APP',
  ADD COLUMN IF NOT EXISTS approval_proof_path TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.requests'::regclass
       AND conname = 'chk_requests_approval_channel'
  ) THEN
    ALTER TABLE public.requests
      ADD CONSTRAINT chk_requests_approval_channel
      CHECK (approval_channel IN ('APP', 'PAPER_SIGNED', 'ZALO_APPROVED'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.requests'::regclass
       AND conname = 'chk_requests_safe_approval_proof_path'
  ) THEN
    ALTER TABLE public.requests
      ADD CONSTRAINT chk_requests_safe_approval_proof_path
      CHECK (public.is_safe_storage_path(approval_proof_path));
  END IF;
END $$;

-- Nâng cấp create_request_rpc để lưu đủ thông tin hóa đơn & đơn hàng liên kết
CREATE OR REPLACE FUNCTION public.create_request_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions', 'pg_temp'
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_idem TEXT;
  v_existing RECORD;
  v_station_id UUID;
  v_req_type TEXT;
  v_title TEXT;
  v_amount NUMERIC(18,2);
  v_attach_path TEXT;
  v_prefix TEXT;
  v_req_code TEXT;
  v_req_id UUID;
  v_po_id UUID;
  v_po_no TEXT;
  v_linked_inv_ids JSONB;
  v_line_items JSONB;
  v_pay_method TEXT;
  v_due_date DATE;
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

  v_idem := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
  IF v_idem IS NOT NULL THEN
    SELECT id, request_code, status, version
      INTO v_existing
      FROM public.requests
     WHERE idempotency_key = v_idem
       AND company_id = v_profile.company_id;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', TRUE,
        'request_id', v_existing.id,
        'request_code', v_existing.request_code,
        'status', v_existing.status,
        'version', v_existing.version
      );
    END IF;
  END IF;

  v_station_id := NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID;
  IF v_role = 'STATION_MGR' THEN
    IF v_station_id IS NULL OR NOT (v_station_id = ANY(COALESCE(v_profile.allowed_station_ids, '{}'::UUID[]))) THEN
      RAISE EXCEPTION 'RBAC_DENIED: Cua hang truong chi duoc lap de nghi cho tram duoc phan quyen!';
    END IF;
  ELSIF v_station_id IS NOT NULL THEN
    PERFORM 1
      FROM public.stations
     WHERE id = v_station_id
       AND company_id = v_profile.company_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Tram khong thuoc cong ty cua ban!';
    END IF;
  END IF;

  v_req_type := UPPER(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'request_type', '')), ''), 'PAYMENT'));
  IF v_req_type NOT IN ('PAYMENT', 'ADVANCE', 'PROPOSAL', 'REPORT', 'EXPENSE', 'SUPPLIER_PAY', 'PAYROLL') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Loai de nghi [%] khong hop le!', v_req_type;
  END IF;

  v_title := TRIM(COALESCE(p_payload->>'title', ''));
  v_amount := ROUND(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'amount', '')), '')::NUMERIC, 0), 2);
  IF v_title = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Bat buoc nhap tieu de de nghi!';
  END IF;
  IF v_amount <= 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: So tien de nghi phai lon hon 0!';
  END IF;

  v_attach_path := NULLIF(TRIM(COALESCE(p_payload->>'attachment_path', '')), '');
  IF NOT public.is_safe_storage_path(v_attach_path) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: Duong dan tep dinh kem khong hop le (cam data: hoac blob:)!';
  END IF;

  v_po_id := NULLIF(TRIM(COALESCE(p_payload->>'purchase_order_id', '')), '')::UUID;
  v_po_no := NULLIF(TRIM(COALESCE(p_payload->>'purchase_order_no', '')), '');
  v_linked_inv_ids := CASE
    WHEN jsonb_typeof(p_payload->'linked_invoice_ids') = 'array' THEN p_payload->'linked_invoice_ids'
    ELSE '[]'::JSONB
  END;
  v_line_items := CASE
    WHEN jsonb_typeof(p_payload->'payment_line_items') = 'array' THEN p_payload->'payment_line_items'
    ELSE '[]'::JSONB
  END;
  v_pay_method := UPPER(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'payment_method', '')), ''), 'BANK_TRANSFER'));
  v_due_date := NULLIF(TRIM(COALESCE(p_payload->>'due_date', '')), '')::DATE;

  v_prefix := CASE
    WHEN v_req_type = 'ADVANCE' THEN 'TU'
    WHEN v_req_type = 'PROPOSAL' THEN 'TT'
    WHEN v_req_type = 'SUPPLIER_PAY' THEN 'UNC'
    ELSE REPLACE(UPPER(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'prefix', '')), ''), 'DNTT')), '#', '')
  END;

  v_req_code := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'request_code', '')), ''),
    '#' || public.next_voucher_no_tx(v_profile.company_id, v_prefix, (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE)
  );

  INSERT INTO public.requests (
    company_id, station_id, request_code, request_type, title,
    beneficiary_info, reason, partner_id, amount, status,
    is_tax_valid, is_printed, requester_name, requester_email,
    attachment_path, attachment_name, approvals,
    purchase_order_id, purchase_order_no,
    linked_invoice_ids, payment_line_items,
    payment_method, due_date,
    beneficiary_bank_account, beneficiary_bank_name,
    approval_channel,
    created_by, idempotency_key
  )
  VALUES (
    v_profile.company_id, v_station_id, v_req_code, v_req_type, v_title,
    COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'beneficiary_info', '')), ''), v_profile.full_name),
    NULLIF(TRIM(COALESCE(p_payload->>'reason', '')), ''),
    NULLIF(TRIM(COALESCE(p_payload->>'partner_id', '')), '')::UUID,
    v_amount, 'PENDING',
    COALESCE((p_payload->>'is_tax_valid')::BOOLEAN, TRUE),
    FALSE,
    v_profile.full_name, v_profile.email,
    v_attach_path,
    NULLIF(TRIM(COALESCE(p_payload->>'attachment_name', '')), ''),
    '[]'::JSONB,
    v_po_id, v_po_no,
    v_linked_inv_ids, v_line_items,
    v_pay_method, v_due_date,
    NULLIF(TRIM(COALESCE(p_payload->>'beneficiary_bank_account', '')), ''),
    NULLIF(TRIM(COALESCE(p_payload->>'beneficiary_bank_name', '')), ''),
    'APP',
    v_uid, v_idem
  )
  RETURNING id INTO v_req_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_station_id, v_uid, v_role, v_profile.full_name,
    'CREATE_REQUEST', 'requests', v_req_id::TEXT,
    jsonb_build_object(
      'request_code', v_req_code,
      'request_type', v_req_type,
      'amount', v_amount,
      'linked_invoice_count', jsonb_array_length(v_linked_inv_ids)
    ),
    'SUCCESS', v_title
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'request_id', v_req_id,
    'request_code', v_req_code,
    'status', 'PENDING',
    'version', 1
  );
END;
$$;

-- RPC 1: Xác nhận Sếp đã ký giấy trực tiếp hoặc duyệt qua Zalo (mở luồng chi quỹ cho Kế toán)
CREATE OR REPLACE FUNCTION public.confirm_offline_director_approval_rpc(
  p_request_id UUID,
  p_channel TEXT DEFAULT 'PAPER_SIGNED',
  p_proof_path TEXT DEFAULT NULL,
  p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions', 'pg_temp'
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_req RECORD;
  v_channel TEXT := UPPER(TRIM(COALESCE(p_channel, 'PAPER_SIGNED')));
  v_proof TEXT := NULLIF(TRIM(COALESCE(p_proof_path, '')), '');
  v_label TEXT;
  v_entry JSONB;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc xac nhan duyet giay/Zalo!';
  END IF;

  IF v_channel NOT IN ('PAPER_SIGNED', 'ZALO_APPROVED') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Kenh xac nhan [%] khong hop le (PAPER_SIGNED / ZALO_APPROVED)!', v_channel;
  END IF;

  IF NOT public.is_safe_storage_path(v_proof) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: Duong dan anh bang chung duyet giay/Zalo khong hop le!';
  END IF;

  SELECT * INTO v_req
    FROM public.requests
   WHERE id = p_request_id
     AND company_id = v_profile.company_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay de nghi thanh toan!';
  END IF;

  IF v_req.status NOT IN ('PENDING', 'CHECKED') THEN
    RAISE EXCEPTION 'INVALID_STATE: Phieu % dang o trang thai %, khong can xac nhan duyet nua!',
      v_req.request_code, v_req.status;
  END IF;

  v_label := CASE
    WHEN v_channel = 'ZALO_APPROVED' THEN 'Xác nhận Giám đốc đã duyệt qua Zalo'
    ELSE 'Xác nhận Giám đốc đã ký duyệt bản giấy A4'
  END;

  v_entry := jsonb_build_object(
    'step', 'OFFLINE_DIRECTOR_APPROVED',
    'channel', v_channel,
    'actor_id', v_uid,
    'actor_name', v_profile.full_name,
    'actor_role', v_role,
    'note', COALESCE(NULLIF(TRIM(p_note), ''), v_label),
    'proof_path', v_proof,
    'at', NOW()
  );

  UPDATE public.requests
     SET status = 'APPROVED',
         approval_channel = v_channel,
         approval_proof_path = COALESCE(v_proof, approval_proof_path),
         approved_by = v_uid,
         approved_at = NOW(),
         approvals = COALESCE(approvals, '[]'::JSONB) || jsonb_build_array(v_entry),
         version = version + 1,
         updated_at = NOW()
   WHERE id = v_req.id
     AND company_id = v_profile.company_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, before_data, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_req.station_id, v_uid, v_role, v_profile.full_name,
    'OFFLINE_APPROVAL_CONFIRMED', 'requests', v_req.id::TEXT,
    jsonb_build_object('request_code', v_req.request_code, 'status', v_req.status),
    jsonb_build_object('request_code', v_req.request_code, 'status', 'APPROVED', 'approval_channel', v_channel, 'proof_path', v_proof),
    'SUCCESS',
    COALESCE(NULLIF(TRIM(p_note), ''), v_label)
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'request_id', v_req.id,
    'request_code', v_req.request_code,
    'status', 'APPROVED',
    'approval_channel', v_channel,
    'version', v_req.version + 1
  );
END;
$$;

-- RPC 2: Gắn chứng từ đã chi (từ Sao kê NH / Phiếu chi) vào ĐNTT -> tự đóng PAID & cập nhật hóa đơn (KHÔNG ghi trùng)
CREATE OR REPLACE FUNCTION public.link_existing_voucher_to_request_rpc(
  p_request_id UUID,
  p_voucher_no TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions', 'pg_temp'
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_req RECORD;
  v_voucher RECORD;
  v_vno TEXT := TRIM(COALESCE(p_voucher_no, ''));
  v_updated_pi INT := 0;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc gan chung tu chi vao de nghi!';
  END IF;

  IF v_vno = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Vui long nhap hoac chon so chung tu chi (BN/PC)!';
  END IF;

  SELECT * INTO v_req
    FROM public.requests
   WHERE id = p_request_id
     AND company_id = v_profile.company_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay de nghi thanh toan!';
  END IF;

  SELECT id, voucher_no, voucher_date, total_amount, status
    INTO v_voucher
    FROM public.vouchers
   WHERE company_id = v_profile.company_id
     AND UPPER(voucher_no) = UPPER(v_vno)
     AND status = 'POSTED'
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VOUCHER_NOT_FOUND: Khong tim thay chung tu da ghi so [%] trong so cai!', v_vno;
  END IF;

  UPDATE public.requests
     SET status = 'PAID',
         disbursed_voucher_id = v_voucher.id,
         disbursed_voucher_no = v_voucher.voucher_no,
         ledger_posted_at = NOW(),
         version = version + 1,
         updated_at = NOW()
   WHERE id = v_req.id
     AND company_id = v_profile.company_id;

  -- Cập nhật trạng thái đã thanh toán cho các purchase_invoices liên kết (nếu có)
  IF jsonb_typeof(v_req.linked_invoice_ids) = 'array' AND jsonb_array_length(v_req.linked_invoice_ids) > 0 THEN
    UPDATE public.purchase_invoices
       SET payment_status = 'PAID',
           paid_amount = total_amount,
           paid_voucher_no = v_voucher.voucher_no,
           payment_date = v_voucher.voucher_date,
           version = version + 1,
           updated_at = NOW()
     WHERE company_id = v_profile.company_id
       AND (
         id::TEXT IN (SELECT jsonb_array_elements_text(v_req.linked_invoice_ids))
         OR id IN (
           SELECT linked_purchase_invoice_id
             FROM public.gdt_invoices
            WHERE company_id = v_profile.company_id
              AND id::TEXT IN (SELECT jsonb_array_elements_text(v_req.linked_invoice_ids))
              AND linked_purchase_invoice_id IS NOT NULL
         )
       );
    GET DIAGNOSTICS v_updated_pi = ROW_COUNT;
  END IF;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_req.station_id, v_uid, v_role, v_profile.full_name,
    'LINK_VOUCHER_TO_REQUEST', 'requests', v_req.id::TEXT,
    jsonb_build_object(
      'request_code', v_req.request_code,
      'disbursed_voucher_no', v_voucher.voucher_no,
      'updated_purchase_invoices', v_updated_pi
    ),
    'SUCCESS',
    'Gắn chứng từ đã chi ' || v_voucher.voucher_no || ' vào ĐNTT ' || v_req.request_code
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'request_id', v_req.id,
    'status', 'PAID',
    'disbursed_voucher_no', v_voucher.voucher_no,
    'updated_purchase_invoices', v_updated_pi
  );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_offline_director_approval_rpc(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.link_existing_voucher_to_request_rpc(UUID, TEXT) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.confirm_offline_director_approval_rpc(UUID, TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.link_existing_voucher_to_request_rpc(UUID, TEXT) TO authenticated;
