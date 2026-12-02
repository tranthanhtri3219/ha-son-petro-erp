-- =============================================================================
-- BO KIEM THU SQL TOAN VEN & BAO MAT TREN SUPABASE STAGING (NOTE 6A)
-- Chay trong Transaction (BEGIN ... ROLLBACK) de khong lam ban du lieu Staging.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_comp_a UUID := '11111111-1111-1111-1111-11111111111a';
  v_comp_b UUID := '22222222-2222-2222-2222-22222222222b';
  v_st_ch01 UUID := 'aaaa1111-0000-0000-0000-000000000001';
  v_st_ch02 UUID := 'aaaa2222-0000-0000-0000-000000000002';
  v_st_b1   UUID := 'bbbb1111-0000-0000-0000-000000000001';

  v_uid_dir      UUID := 'd0000000-0000-0000-0000-000000000001';
  v_uid_acc      UUID := 'a0000000-0000-0000-0000-000000000002';
  v_uid_mgr      UUID := 'c0000000-0000-0000-0000-000000000003';
  v_uid_mgr_zero UUID := 'c0000000-0000-0000-0000-000000000099';
  v_uid_sls      UUID := 'e0000000-0000-0000-0000-000000000004';
  v_uid_b        UUID := 'b0000000-0000-0000-0000-000000000005';
  v_uid_new      UUID := 'f0000000-0000-0000-0000-000000000006';

  v_emp_id     UUID := 'e1111111-1111-1111-1111-111111111111';
  v_req_id     UUID := 'f1111111-1111-1111-1111-111111111111';
  v_req_self   UUID := 'f2222222-2222-2222-2222-222222222222';
  v_tank_id    UUID := '71111111-1111-1111-1111-111111111111';
  v_fuel_id    UUID := 'f1111111-1111-1111-1111-111111111111';
  v_partner_id UUID := '81111111-1111-1111-1111-111111111111';

  v_count INT;
  v_res1 JSONB;
  v_res2 JSONB;
  v_rev1 JSONB;
  v_st_res1 JSONB;
  v_st_res2 JSONB;
  v_pa_res1 JSONB;
  v_pa_res2 JSONB;
  v_pa_future JSONB;
  v_pa_id UUID;
  v_pa_future_id UUID;
  v_cat_price NUMERIC;
  v_bcc_contract_id UUID;
  v_nozzle_id UUID;
  v_nozzle_cpnb_id UUID;
  v_nozzle_inactive_id UUID;
  v_fuel_do_id UUID := 'f2222222-2222-2222-2222-222222222222';
  v_tank_before NUMERIC;
  v_tank_after NUMERIC;
  v_shift_id UUID;
  v_dep1_id UUID;
  v_dep2_id UUID;
  v_req_acc_id UUID;
  v_safe_rec RECORD;
  v_shift_rec RECORD;
  v_gdt_in1 UUID;
  v_gdt_in2 UUID;
  v_gdt_in5 UUID;
  v_gdt_in_repl UUID;
  v_gdt_in_canc UUID;
  v_gdt_in_repld UUID;
  v_gdt_out_b2b UUID;
  v_gdt_out_m16 UUID;
  v_vouch_pi1 UUID;
  v_vouch_shift UUID;
  v_vouch_bcc1 UUID;
  v_bcc_set1 UUID;
  v_tax_res JSONB;
  v_emp_ch01 UUID := 'e2222222-1111-1111-1111-111111111101';
  v_emp_ch02_bcc UUID := 'e2222222-1111-1111-1111-111111111102';
  v_emp_vp UUID := 'e2222222-1111-1111-1111-111111111103';
  v_comp_doc_id UUID;
  v_vault_id UUID;
  v_vouch_payroll UUID;
  v_audit_id UUID;
  v_brand_res JSONB;
  v_rls_enabled BOOLEAN;
  v_rls_forced BOOLEAN;
  v_raised BOOLEAN;
  v_err TEXT;
BEGIN
  -- 0. Seed du lieu thu nghiem (chay bang postgres/service role truoc khi gia lap JWT)
  INSERT INTO auth.users (id, email)
  VALUES
    (v_uid_dir, 'dir.test@hason.local'),
    (v_uid_acc, 'acc.test@hason.local'),
    (v_uid_mgr, 'mgr1.test@hason.local'),
    (v_uid_mgr_zero, 'mgr0.test@hason.local'),
    (v_uid_sls, 'sales.test@hason.local'),
    (v_uid_b,   'other.test@compb.local'),
    (v_uid_new, 'newstaff.test@hason.local')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.companies (id, company_code, company_name, tax_code, allow_single_owner_self_approval)
VALUES
  (v_comp_a, 'TSTA', 'Cong ty Test A', '0311111111', FALSE),
  (v_comp_b, 'TSTB', 'Cong ty Test B', '0322222222', FALSE)
ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.stations (id, company_id, station_code, station_name, cash_account_code)
  VALUES
    (v_st_ch01, v_comp_a, 'CH01', 'Tram 01 Test', '1111-CH01'),
    (v_st_ch02, v_comp_a, 'CH02', 'Tram 02 Test', '1111-CH02'),
    (v_st_b1,   v_comp_b, 'B01',  'Tram Comp B',  '1111-B01')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_profiles (id, company_id, station_id, full_name, email, role, role_code, allowed_station_ids, status, is_active, mfa_required)
  VALUES
    (v_uid_dir, v_comp_a, NULL, 'Giam Doc Test', 'dir.test@hason.local', 'DIRECTOR', 'DIRECTOR', ARRAY[v_st_ch01, v_st_ch02], 'ACTIVE', TRUE, TRUE),
    (v_uid_acc, v_comp_a, NULL, 'Ke Toan Test', 'acc.test@hason.local', 'ACCOUNTANT', 'ACCOUNTANT', ARRAY[v_st_ch01, v_st_ch02], 'ACTIVE', TRUE, TRUE),
    (v_uid_mgr, v_comp_a, v_st_ch01, 'CHT CH01 Test', 'mgr1.test@hason.local', 'STATION_MGR', 'STATION_MGR', ARRAY[v_st_ch01], 'ACTIVE', TRUE, FALSE),
    (v_uid_mgr_zero, v_comp_a, NULL, 'CHT Chua Gan Tram', 'mgr0.test@hason.local', 'STATION_MGR', 'STATION_MGR', '{}'::UUID[], 'ACTIVE', TRUE, FALSE),
    (v_uid_sls, v_comp_a, v_st_ch01, 'Kinh Doanh Test', 'sales.test@hason.local', 'SALES', 'SALES', ARRAY[v_st_ch01], 'ACTIVE', TRUE, FALSE),
    (v_uid_b,   v_comp_b, v_st_b1, 'User Comp B', 'other.test@compb.local', 'DIRECTOR', 'DIRECTOR', ARRAY[v_st_b1], 'ACTIVE', TRUE, TRUE)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.chart_of_accounts (company_id, account_code, account_name, category, normal_side, account_origin, parent_standard_code)
  VALUES
    (v_comp_a, '1111-CH01', 'Tien mat CH01', 'TAI_SAN', 'DEBIT', 'COMPANY_SUB', '111'),
    (v_comp_a, '1111-VP',   'Tien mat VP',   'TAI_SAN', 'DEBIT', 'COMPANY_SUB', '111'),
    (v_comp_a, '131',       'Phai thu KH',   'TAI_SAN', 'BOTH',  'TT99_STANDARD', '131'),
    (v_comp_a, '341',       'Vay ngan hang', 'NO_PHAI_TRA', 'CREDIT', 'TT99_STANDARD', '341'),
    (v_comp_a, '5111',      'Doanh thu ban hang', 'DOANH_THU', 'CREDIT', 'COMPANY_SUB', '511'),
    (v_comp_a, '6421',      'Chi phi quan ly', 'CHI_PHI', 'DEBIT', 'COMPANY_SUB', '642')
  ON CONFLICT DO NOTHING;

  INSERT INTO public.partners (id, company_id, station_id, partner_code, partner_name, partner_type, is_customer, is_supplier)
  VALUES (v_partner_id, v_comp_a, v_st_ch01, 'KH-TEST-01', 'Khach Hang B2B Test', 'CUSTOMER', TRUE, FALSE)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.fuel_categories (id, company_id, item_code, item_name, retail_price_zone1)
  VALUES (v_fuel_id, v_comp_a, 'RON95_III', 'Xang RON 95-III', 21150)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.tanks (id, company_id, station_id, tank_code, tank_name, fuel_category_id, item_code, capacity_liters, current_book_liters)
  VALUES (v_tank_id, v_comp_a, v_st_ch01, 'B01', 'Bon RON95 CH01', v_fuel_id, 'RON95_III', 25000, 18000)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.employees_basic (id, company_id, station_id, employee_code, full_name, job_title)
  VALUES (v_emp_id, v_comp_a, v_st_ch01, 'NV-001', 'Nguyen Van A', 'Nhan vien bom')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.employees_sensitive (company_id, station_id, employee_id, cccd_no, personal_tax_code, bank_account_no)
  VALUES (v_comp_a, v_st_ch01, v_emp_id, '079201008912', '8345123456', '0071001234567')
  ON CONFLICT (employee_id) DO NOTHING;

  INSERT INTO public.period_locks (company_id, lock_date, period_month, is_active, locked_by)
  VALUES (v_comp_a, DATE '2026-10-31', '2026-10', TRUE, v_uid_dir)
  ON CONFLICT DO NOTHING;

  INSERT INTO public.system_configs (company_id, accounting_lock_date)
  VALUES (v_comp_a, DATE '2026-10-31')
  ON CONFLICT (company_id) DO NOTHING;

  INSERT INTO public.approval_requests (id, company_id, station_id, request_code, request_type, title, amount, status, version, created_by)
  VALUES
    (v_req_id,   v_comp_a, v_st_ch01, 'DX-TEST-001', 'EXPENSE', 'Sua tru bom', 2500000, 'PENDING', 1, v_uid_mgr),
    (v_req_self, v_comp_a, v_st_ch01, 'DX-SELF-001', 'EXPENSE', 'Tu kiem tra', 1500000, 'PENDING', 1, v_uid_acc)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.vouchers (id, company_id, station_id, voucher_no, voucher_type, voucher_date, description, total_amount, status, version, created_by)
  VALUES
    ('90000001-0000-0000-0000-000000000002', v_comp_a, v_st_ch02, 'PT-CH02-999', 'PT', DATE '2026-11-15', 'Phieu thu CH02', 1000000, 'POSTED', 1, v_uid_acc),
    ('90000002-0000-0000-0000-000000000001', v_comp_b, v_st_b1,   'PT-B-001',    'PT', DATE '2026-11-15', 'Phieu thu Comp B', 9000000, 'POSTED', 1, v_uid_b)
  ON CONFLICT (id) DO NOTHING;

  -- =========================================================================
  -- 1. RLS DA CONG TY, FAIL-CLOSED TRAM & CHONG LEO THANG DAC QUYEN (E01)
  -- =========================================================================
  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal1', TRUE);
  PERFORM set_config('role', 'authenticated', TRUE);

  -- STATION_MGR khong duoc tu nang quyen len DIRECTOR
  v_raised := FALSE;
  BEGIN
    UPDATE public.user_profiles SET role = 'DIRECTOR' WHERE id = v_uid_mgr; GET DIAGNOSTICS v_count = ROW_COUNT; IF v_count = 0 THEN v_raised := TRUE; END IF;
  EXCEPTION WHEN OTHERS THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'RLS_PRIVILEGE_FAILED: User tu nang role thanh cong!';
  END IF;

  -- Khong doc duoc du lieu cong ty B
  SELECT COUNT(*) INTO v_count FROM public.vouchers WHERE company_id = v_comp_b;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'RLS_TENANT_FAILED: Ro ri du lieu cheo cong ty (count=%)!', v_count;
  END IF;

  -- STATION_MGR CH01 khong doc duoc CH02
  SELECT COUNT(*) INTO v_count FROM public.vouchers WHERE station_id = v_st_ch02;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'RLS_STATION_FAILED: STATION_MGR CH01 doc duoc chung tu CH02 (count=%)!', v_count;
  END IF;

  -- STATION_MGR khong co tram duoc gan (allowed_station_ids rong) -> fail-closed 0 dong
  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr_zero::TEXT, TRUE);
  SELECT COUNT(*) INTO v_count FROM public.stations;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'FAIL_CLOSED_FAILED: STATION_MGR rong tram van thay % tram!', v_count;
  END IF;

  -- =========================================================================
  -- 2. EMPLOYEES_SENSITIVE + REVEAL_SENSITIVE_FIELD_RPC + AUDIT_LOGS BAT BIEN
  -- =========================================================================
  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr::TEXT, TRUE);
  BEGIN SELECT COUNT(*) INTO v_count FROM public.employees_sensitive; EXCEPTION WHEN insufficient_privilege THEN v_count := 0; END;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'PII_FAILED: STATION_MGR doc duoc employees_sensitive!';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_uid_sls::TEXT, TRUE);
  BEGIN SELECT COUNT(*) INTO v_count FROM public.employees_sensitive; EXCEPTION WHEN insufficient_privilege THEN v_count := 0; END;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'PII_FAILED: SALES doc duoc employees_sensitive!';
  END IF;

  -- ACCOUNTANT o AAL2 goi reveal_sensitive_field_rpc -> thanh cong & ghi audit_logs
  PERFORM set_config('request.jwt.claim.sub', v_uid_acc::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);
  v_res1 := public.reveal_sensitive_field_rpc(v_emp_id, 'cccd_no');
  IF v_res1->>'value' <> '079201008912' THEN
    RAISE EXCEPTION 'PII_RPC_FAILED: Khong doc duoc CCCD qua reveal_sensitive_field_rpc!';
  END IF;

  -- audit_logs bat bien (UPDATE/DELETE bi chan voi AUDIT_LOGS_IMMUTABLE)
  v_raised := FALSE;
  BEGIN
    DELETE FROM public.audit_logs;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%AUDIT_LOGS_IMMUTABLE%' OR SQLERRM LIKE '%permission denied%' THEN
      v_raised := TRUE;
    END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'AUDIT_IMMUTABLE_FAILED: Cho phep DELETE tren audit_logs!';
  END IF;

  -- =========================================================================
  -- 3. ADD_STAFF_MEMBER_RPC & UPDATE_STAFF_STATUS_RPC (AAL2 + RBAC + TRAM)
  -- =========================================================================
  -- AAL1 bi chan
  PERFORM set_config('request.jwt.claim.sub', v_uid_dir::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal1', TRUE);
  v_raised := FALSE;
  BEGIN
    PERFORM public.add_staff_member_rpc(jsonb_build_object(
      'full_name', 'Nhan vien AAL1', 'email', 'aal1@hason.local', 'role_code', 'SALES'
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%MFA_AAL2_REQUIRED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'STAFF_AAL2_FAILED: Cho phep add_staff_member_rpc khi o AAL1!';
  END IF;

  -- ACCOUNTANT o AAL2 khong duoc tao DIRECTOR
  PERFORM set_config('request.jwt.claim.sub', v_uid_acc::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);
  v_raised := FALSE;
  BEGIN
    PERFORM public.add_staff_member_rpc(jsonb_build_object(
      'full_name', 'Giam doc gia', 'email', 'fakedir@hason.local', 'role_code', 'DIRECTOR'
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%RBAC_DENIED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'STAFF_RBAC_FAILED: ACCOUNTANT tao duoc DIRECTOR!';
  END IF;

  -- STATION_MGR khong co tram -> STATION_REQUIRED_FOR_MGR
  v_raised := FALSE;
  BEGIN
    PERFORM public.add_staff_member_rpc(jsonb_build_object(
      'full_name', 'CHT Thieu Tram', 'email', 'cht0@hason.local', 'role_code', 'STATION_MGR'
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%STATION_REQUIRED_FOR_MGR%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'STAFF_STATION_FAILED: STATION_MGR khong co tram khong bi chan!';
  END IF;

  -- DIRECTOR o AAL2 tao thanh cong ACCOUNTANT moi -> tu dong mfa_required = true
  PERFORM set_config('request.jwt.claim.sub', v_uid_dir::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);
  v_res1 := public.add_staff_member_rpc(jsonb_build_object(
    'auth_user_id', v_uid_new,
    'full_name', 'Ke Toan Vien Moi',
    'email', 'newstaff.test@hason.local',
    'role_code', 'ACCOUNTANT'
  ));
  IF COALESCE((v_res1->>'mfa_required')::BOOLEAN, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'STAFF_MFA_FAILED: ACCOUNTANT moi khong duoc gan mfa_required=true!';
  END IF;

  -- =========================================================================
  -- 4. APPROVE_REQUEST_RPC: PHAN QUYEN DUYET + MAKER-CHECKER + OPTIMISTIC LOCKING
  -- =========================================================================
  -- ACCOUNTANT khong duoc goi lenh APPROVE (chi duoc CHECK/REJECT; RBAC_DENIED)
  PERFORM set_config('request.jwt.claim.sub', v_uid_acc::TEXT, TRUE);
  v_raised := FALSE;
  BEGIN
    PERFORM public.approve_request_rpc(v_req_id, 1, 'APPROVE', NULL, 'acc-approve-bypass-1');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%RBAC_DENIED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'APPROVE_RBAC_FAILED: ACCOUNTANT duyet APPROVE phieu chi ma khong bi chan!';
  END IF;

  -- ACCOUNTANT khong duoc tu CHECK phieu cua chinh minh (MAKER_CHECKER_DENIED)
  PERFORM set_config('request.jwt.claim.sub', v_uid_acc::TEXT, TRUE);
  v_raised := FALSE;
  BEGIN
    PERFORM public.approve_request_rpc(v_req_self, 1, 'CHECK', NULL, 'self-chk-1');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%MAKER_CHECKER_DENIED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'MAKER_CHECKER_FAILED: Cho phep nguoi lap tu kiem tra phieu!';
  END IF;

  -- ACCOUNTANT CHECK phieu v_req_id (v1 -> CHECKED, v2)
  v_res1 := public.approve_request_rpc(v_req_id, 1, 'CHECK', NULL, 'chk-req-1');
  IF v_res1->>'status' <> 'CHECKED' OR (v_res1->>'version')::INT <> 2 THEN
    RAISE EXCEPTION 'APPROVE_FLOW_FAILED: CHECK khong chuyen sang CHECKED v2!';
  END IF;

  -- Gui lai version cu (1) -> OPTIMISTIC_LOCK_CONFLICT
  PERFORM set_config('request.jwt.claim.sub', v_uid_dir::TEXT, TRUE);
  v_raised := FALSE;
  BEGIN
    PERFORM public.approve_request_rpc(v_req_id, 1, 'APPROVE', NULL, 'dir-stale-1');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%OPTIMISTIC_LOCK_CONFLICT%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'OPTIMISTIC_LOCK_FAILED: Khong chan phien version cu!';
  END IF;

  -- DIRECTOR APPROVE dung version 2 -> APPROVED v3
  v_res2 := public.approve_request_rpc(v_req_id, 2, 'APPROVE', NULL, 'dir-ok-1');
  IF v_res2->>'status' <> 'APPROVED' OR (v_res2->>'version')::INT <> 3 THEN
    RAISE EXCEPTION 'APPROVE_FLOW_FAILED: DIRECTOR APPROVE khong thanh cong!';
  END IF;

  -- =========================================================================
  -- 5. POST_VOUCHER_RPC, IDEMPOTENCY HASH, GMT+7 LOCK, SEQUENCE & REVERSE_VOUCHER_RPC
  -- =========================================================================
  PERFORM set_config('request.jwt.claim.sub', v_uid_acc::TEXT, TRUE);

  -- Thieu partner_id cho TK 131 -> chan
  v_raised := FALSE;
  BEGIN
    PERFORM public.post_voucher_rpc(jsonb_build_object(
      'station_id', v_st_ch01,
      'voucher_type', 'PT',
      'voucher_date', '2026-11-20',
      'description', 'Thu no 131 thieu partner',
      'lines', jsonb_build_array(
        jsonb_build_object('debit_account', '1111-CH01', 'credit_account', '131', 'amount', 100000)
      )
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%VALIDATION_ERROR%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'PARTNER_131_FAILED: Cho phep dinh khoan 131 khong co partner_id!';
  END IF;

  -- Khoa ky GMT+7 <= lock_date -> PERIOD_LOCKED
  v_raised := FALSE;
  BEGIN
    PERFORM public.post_voucher_rpc(jsonb_build_object(
      'station_id', v_st_ch01,
      'voucher_type', 'PC',
      'voucher_date', '2026-10-30',
      'description', 'Ghi vao ky khoa',
      'lines', jsonb_build_array(
        jsonb_build_object('debit_account', '6421', 'credit_account', '1111-CH01', 'amount', 100000)
      )
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%PERIOD_LOCKED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'PERIOD_LOCK_FAILED: Khong chan ngay <= lock_date!';
  END IF;

  -- Post hop le + Idempotency cung key + cung payload -> replay
  v_res1 := public.post_voucher_rpc(jsonb_build_object(
    'station_id', v_st_ch01,
    'voucher_type', 'PC',
    'voucher_date', '2026-11-20',
    'description', 'Chi phi test idempotency',
    'idempotency_key', 'idem-sql-test-001',
    'lines', jsonb_build_array(
      jsonb_build_object('debit_account', '6421', 'credit_account', '1111-CH01', 'amount', 500000)
    )
  ));
  v_res2 := public.post_voucher_rpc(jsonb_build_object(
    'station_id', v_st_ch01,
    'voucher_type', 'PC',
    'voucher_date', '2026-11-20',
    'description', 'Chi phi test idempotency',
    'idempotency_key', 'idem-sql-test-001',
    'lines', jsonb_build_array(
      jsonb_build_object('debit_account', '6421', 'credit_account', '1111-CH01', 'amount', 500000)
    )
  ));
  IF COALESCE((v_res2->>'idempotent_replay')::BOOLEAN, FALSE) IS NOT TRUE
     OR v_res1->>'voucher_no' <> v_res2->>'voucher_no' THEN
    RAISE EXCEPTION 'IDEMPOTENCY_REPLAY_FAILED: Lan goi 2 khong replay ket qua cu!';
  END IF;

  -- Cung idempotency_key nhung khac payload -> IDEMPOTENCY_PAYLOAD_MISMATCH
  v_raised := FALSE;
  BEGIN
    PERFORM public.post_voucher_rpc(jsonb_build_object(
      'station_id', v_st_ch01,
      'voucher_type', 'PC',
      'voucher_date', '2026-11-20',
      'description', 'Chi phi test idempotency',
      'idempotency_key', 'idem-sql-test-001',
      'lines', jsonb_build_array(
        jsonb_build_object('debit_account', '6421', 'credit_account', '1111-CH01', 'amount', 999000)
      )
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%IDEMPOTENCY_PAYLOAD_MISMATCH%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'IDEMPOTENCY_HASH_FAILED: Khong chan payload khac hash!';
  END IF;

  -- journal_entries trigger chan DELETE/UPDATE (IMMUTABLE_LEDGER_USE_REVERSAL)
  v_raised := FALSE;
  BEGIN
    DELETE FROM public.journal_entries WHERE voucher_id = (v_res1->>'voucher_id')::UUID;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%IMMUTABLE_LEDGER_USE_REVERSAL%' OR SQLERRM LIKE '%permission denied%' THEN
      v_raised := TRUE;
    END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'JOURNAL_IMMUTABLE_FAILED: Cho phep DELETE journal_entries POSTED!';
  END IF;

  -- reverse_voucher_rpc dao thanh cong lan 1, lan 2 bi chan ALREADY_REVERSED
  v_rev1 := public.reverse_voucher_rpc(
    (v_res1->>'voucher_id')::UUID,
    DATE '2026-11-21',
    'Dao chung tu kiem thu',
    'REVERSAL',
    FALSE,
    'rev-idem-1'
  );
  IF v_rev1->>'reverses_entry_id' <> v_res1->>'voucher_id' THEN
    RAISE EXCEPTION 'REVERSE_LINK_FAILED: Thieu reverses_entry_id!';
  END IF;

  v_raised := FALSE;
  BEGIN
    PERFORM public.reverse_voucher_rpc(
      (v_res1->>'voucher_id')::UUID,
      DATE '2026-11-21',
      'Dao lan 2',
      'REVERSAL',
      FALSE,
      'rev-idem-2'
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%ALREADY_REVERSED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'REVERSE_DOUBLE_FAILED: Cho phep dao chung tu lan 2!';
  END IF;

  -- =========================================================================
  -- 6. CREATE_STATION_RPC & LOG_EXPORT_AUDIT_RPC
  -- =========================================================================
  v_st_res1 := public.create_station_rpc(jsonb_build_object(
    'station_code', 'HSP-CH09',
    'station_name', 'Tram 09 Kiem Thu'
  ));
  IF COALESCE((v_st_res1->>'station_seq')::INT, 0) <= 0 THEN
    RAISE EXCEPTION 'CREATE_STATION_SEQ_FAILED: Khong sinh duoc station_seq don dieu!';
  END IF;

  v_raised := FALSE;
  BEGIN
    PERFORM public.create_station_rpc(jsonb_build_object(
      'station_code', ' hsp-ch09 ',
      'station_name', 'Tram 09 Trung Ma'
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%DUPLICATE_STATION_CODE%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'CREATE_STATION_DUP_FAILED: Khong chan trung station_code!';
  END IF;

  -- Export audit: thanh cong cho ACCOUNTANT, chan cho STATION_MGR voi PAYROLL
  v_st_res2 := public.log_export_audit_rpc('GENERAL_LEDGER', 'So Nhat Ky Chung', 'nkc.xlsx', '2026-11', 12, 'Footer');
  IF COALESCE((v_st_res2->>'success')::BOOLEAN, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'EXPORT_AUDIT_FAILED: Khong ghi duoc audit xuat Excel!';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr::TEXT, TRUE);
  v_raised := FALSE;
  BEGIN
    PERFORM public.log_export_audit_rpc('PAYROLL', 'Bang Luong', 'luong.xlsx', '2026-11', 10, 'Footer');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%RBAC_DENIED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'EXPORT_RBAC_FAILED: STATION_MGR xuat duoc PAYROLL!';
  END IF;

  -- =========================================================================
  -- 7. MIGRATION 006: PRICE ADJUSTMENTS (RLS, FAIL-CLOSED, BASE64 & VOID GUARD)
  -- =========================================================================
  -- 7.1 STATION_MGR khong duoc ban hanh ky gia
  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal1', TRUE);
  v_raised := FALSE;
  BEGIN
    PERFORM public.publish_price_adjustment_rpc(jsonb_build_object(
      'bct_dispatch_no', '9999/BCT-TEST',
      'effective_date', '2026-11-26',
      'effective_time', '15:00',
      'items', jsonb_build_array(
        jsonb_build_object('item_code', 'RON95-E10-M3', 'item_name', 'Xang E10 RON95 Muc 3', 'zone1_old', 21150, 'zone1_new', 20500)
      )
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%RBAC_DENIED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'PA_RBAC_FAILED: STATION_MGR ban hanh duoc ky gia!';
  END IF;

  -- 7.2 DIRECTOR ban hanh voi notice_file_path dang base64 -> bi chan BASE64_FORBIDDEN
  PERFORM set_config('request.jwt.claim.sub', v_uid_dir::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);
  v_raised := FALSE;
  BEGIN
    PERFORM public.publish_price_adjustment_rpc(jsonb_build_object(
      'bct_dispatch_no', '9998/BCT-TEST',
      'effective_date', '2026-11-26',
      'effective_time', '15:00',
      'notice_file_path', 'data:application/pdf;base64,JVBERi0xLjQ=',
      'items', jsonb_build_array(
        jsonb_build_object('item_code', 'RON95-E10-M3', 'item_name', 'Xang E10 RON95 Muc 3', 'zone1_old', 21150, 'zone1_new', 20500)
      )
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%BASE64_FORBIDDEN%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'PA_BASE64_FAILED: Khong chan notice_file_path dang data:base64!';
  END IF;

  -- 7.3 DIRECTOR ban hanh ky gia tuong lai -> KHONG nhay gia som fuel_categories
  v_pa_future := public.publish_price_adjustment_rpc(jsonb_build_object(
    'bct_dispatch_no', '9901/BCT-FUTURE',
    'effective_date', '2099-12-31',
    'effective_time', '15:00',
    'notice_file_path', v_comp_a::TEXT || '/dispatches/2099-12/test-notice.pdf',
    'idempotency_key', 'pa-future-idem-1',
    'items', jsonb_build_array(
      jsonb_build_object('item_code', 'RON95-E10-M3', 'item_name', 'Xang E10 RON95 Muc 3', 'zone1_old', 21150, 'zone1_new', 22500)
    )
  ));
  v_pa_future_id := (v_pa_future->>'adjustment_id')::UUID;
  SELECT retail_price_zone1 INTO v_cat_price FROM public.fuel_categories WHERE id = v_fuel_id;
  IF v_cat_price <> 21150 THEN
    RAISE EXCEPTION 'PA_FUTURE_SYNC_FAILED: Ky gia tuong lai da nhay gia som fuel_categories (price=%)!', v_cat_price;
  END IF;

  -- Idempotency: goi lai cung key tra idempotent=true
  v_pa_res2 := public.publish_price_adjustment_rpc(jsonb_build_object(
    'bct_dispatch_no', '9901/BCT-FUTURE',
    'effective_date', '2099-12-31',
    'effective_time', '15:00',
    'idempotency_key', 'pa-future-idem-1',
    'items', jsonb_build_array(
      jsonb_build_object('item_code', 'RON95-E10-M3', 'item_name', 'Xang E10 RON95 Muc 3', 'zone1_old', 21150, 'zone1_new', 22500)
    )
  ));
  IF COALESCE((v_pa_res2->>'idempotent')::BOOLEAN, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'PA_IDEMPOTENCY_FAILED: Khong chan ban hanh trung theo idempotency_key!';
  END IF;

  -- 7.4 DIRECTOR ban hanh ky gia da hieu luc (<= NOW()) -> cap nhat fuel_categories & tao ack cho CH01/CH02
  v_pa_res1 := public.publish_price_adjustment_rpc(jsonb_build_object(
    'bct_dispatch_no', '9902/BCT-LIVE',
    'effective_date', '2026-11-19',
    'effective_time', '15:00',
    'idempotency_key', 'pa-live-idem-1',
    'items', jsonb_build_array(
      jsonb_build_object('item_code', 'RON95-E10-M3', 'item_name', 'Xang E10 RON95 Muc 3', 'zone1_old', 21150, 'zone1_new', 19100, 'zone2_old', 21570, 'zone2_new', 19480)
    )
  ));
  v_pa_id := (v_pa_res1->>'adjustment_id')::UUID;
  SELECT retail_price_zone1 INTO v_cat_price FROM public.fuel_categories WHERE id = v_fuel_id;
  IF v_cat_price <> 19100 THEN
    RAISE EXCEPTION 'PA_LIVE_SYNC_FAILED: Ky gia da hieu luc chua cap nhat fuel_categories (price=%)!', v_cat_price;
  END IF;

  -- Khong duoc xoa cung ky PUBLISHED
  v_raised := FALSE;
  BEGIN
    DELETE FROM public.price_adjustments WHERE id = v_pa_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN v_raised := TRUE; END IF;
  EXCEPTION WHEN OTHERS THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'PA_HARD_DELETE_FAILED: Cho phep xoa cung ky gia PUBLISHED!';
  END IF;

  -- 7.5 RLS da cong ty: User cong ty B khong doc duoc ky gia cong ty A
  PERFORM set_config('request.jwt.claim.sub', v_uid_b::TEXT, TRUE);
  SELECT COUNT(*) INTO v_count FROM public.price_adjustments WHERE id = v_pa_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'PA_RLS_TENANT_FAILED: User cong ty B doc duoc ky gia cong ty A!';
  END IF;

  -- 7.6 RLS fail-closed tram & chong cheo file / base64 tren price_adjustment_station_acks
  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr_zero::TEXT, TRUE);
  SELECT COUNT(*) INTO v_count FROM public.price_adjustment_station_acks WHERE adjustment_id = v_pa_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'PA_ACK_FAIL_CLOSED_FAILED: STATION_MGR rong tram van thay % dong ack!', v_count;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr::TEXT, TRUE);
  -- CH01 chi thay dong ack cua CH01, khong thay CH02
  SELECT COUNT(*) INTO v_count FROM public.price_adjustment_station_acks WHERE adjustment_id = v_pa_id AND station_id = v_st_ch02;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'PA_ACK_STATION_RLS_FAILED: STATION_MGR CH01 thay dong ack cua CH02!';
  END IF;

  -- CH01 khong duoc xac nhan ho CH02
  v_raised := FALSE;
  BEGIN
    PERFORM public.acknowledge_price_adjustment_rpc(v_pa_id, v_st_ch02, NULL);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%STATION_SCOPE_DENIED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'PA_ACK_CROSS_STATION_FAILED: STATION_MGR CH01 xac nhan duoc cho CH02!';
  END IF;

  -- CH01 truyen anh base64 hoac file thuoc tram CH02 -> bi chan
  v_raised := FALSE;
  BEGIN
    PERFORM public.acknowledge_price_adjustment_rpc(v_pa_id, v_st_ch01, 'data:image/jpeg;base64,/9j/4AAQ');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%BASE64_FORBIDDEN%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'PA_ACK_BASE64_FAILED: Khong chan pump_photo_path dang base64!';
  END IF;

  v_raised := FALSE;
  BEGIN
    PERFORM public.acknowledge_price_adjustment_rpc(v_pa_id, v_st_ch01, v_comp_a::TEXT || '/stations/' || v_st_ch02::TEXT || '/fake.webp');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%CROSS_STATION_FILE_DENIED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'PA_ACK_CROSS_FILE_FAILED: Khong chan pump_photo_path cua tram khac!';
  END IF;

  -- CH01 xac nhan hop le voi dung prefix Storage
  PERFORM public.acknowledge_price_adjustment_rpc(
    v_pa_id,
    v_st_ch01,
    v_comp_a::TEXT || '/stations/' || v_st_ch01::TEXT || '/pump_ok.webp'
  );

  -- Tao 1 ban ghi shift_logs ngay 2026-11-20 (sau moc hieu luc 2026-11-19 15:00, truoc moc 2099-12-31)
  INSERT INTO public.shift_logs (company_id, station_id, shift_code, shift_date, shift_type, seller_name, created_by)
  VALUES (v_comp_a, v_st_ch01, 'CA-PA-TEST-01', DATE '2026-11-20', 'CA_NGAY', 'CHT CH01 Test', v_uid_mgr);

  -- 7.7 void_price_adjustment_rpc: tu choi neu ly do rong, tu choi neu da co shift_logs sau effective_at, cho phep voi ky tuong lai chua co ca
  PERFORM set_config('request.jwt.claim.sub', v_uid_dir::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);

  v_raised := FALSE;
  BEGIN
    PERFORM public.void_price_adjustment_rpc(v_pa_future_id, '   ');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%VALIDATION_ERROR%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'PA_VOID_REASON_FAILED: Khong chan thu hoi ky gia khi ly do rong!';
  END IF;

  -- Ky tuong lai (2099-12-31) chua co shift_logs -> thu hoi thanh cong
  PERFORM public.void_price_adjustment_rpc(v_pa_future_id, 'Sai so cong van nhap nham');

  -- Thu hoi lai lan 2 -> bi chan ALREADY_VOIDED
  v_raised := FALSE;
  BEGIN
    PERFORM public.void_price_adjustment_rpc(v_pa_future_id, 'Thu hoi lan 2');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%ALREADY_VOIDED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'PA_VOID_DOUBLE_FAILED: Cho phep thu hoi ky gia da VOIDED!';
  END IF;

  -- Ky 2026-11-19 da co shift_logs phat sinh ngay 2026-11-20 -> bi chan SHIFT_LOGS_EXIST_AFTER_EFFECTIVE
  v_raised := FALSE;
  BEGIN
    PERFORM public.void_price_adjustment_rpc(v_pa_id, 'Thu hoi khi da co ca');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%SHIFT_LOGS_EXIST_AFTER_EFFECTIVE%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'PA_VOID_SHIFT_GUARD_FAILED: Cho phep thu hoi ky gia khi da phat sinh shift_logs!';
  END IF;

  -- =========================================================================
  -- 8. MIGRATION 007: MARKET_SNAPSHOTS (FORCE RLS, SELECT VS INSERT/UPDATE & NO DELETE)
  -- =========================================================================
  -- 8.1 Kiem tra bat buoc relrowsecurity = TRUE & relforcerowsecurity = TRUE
  SELECT c.relrowsecurity, c.relforcerowsecurity
    INTO v_rls_enabled, v_rls_forced
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname = 'market_snapshots';

  IF COALESCE(v_rls_enabled, FALSE) IS NOT TRUE OR COALESCE(v_rls_forced, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'MS_FORCE_RLS_FAILED: market_snapshots phai bat ENABLE va FORCE ROW LEVEL SECURITY (enabled=%, forced=%)!',
      v_rls_enabled, v_rls_forced;
  END IF;

  -- Kiem tra anon khong co quyen truy cap market_snapshots
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    IF has_table_privilege('anon', 'public.market_snapshots', 'SELECT')
       OR has_table_privilege('anon', 'public.market_snapshots', 'INSERT')
       OR has_table_privilege('anon', 'public.market_snapshots', 'UPDATE')
       OR has_table_privilege('anon', 'public.market_snapshots', 'DELETE') THEN
      RAISE EXCEPTION 'MS_ANON_PRIV_FAILED: Vai tro anon van con quyen tren public.market_snapshots!';
    END IF;
  END IF;

  -- 8.2 DIRECTOR (Cong ty A) duoc INSERT & UPDATE ban tin dung chung
  PERFORM set_config('request.jwt.claim.sub', v_uid_dir::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);

  INSERT INTO public.market_snapshots (company_id, snapshot_key, payload, source)
  VALUES (v_comp_a, 'GCS_DAILY_BULLETIN', jsonb_build_object('bulletin_date', '2026-12-01', 'ver', 1), 'OCR_TEST')
  ON CONFLICT (company_id, snapshot_key)
  DO UPDATE SET payload = EXCLUDED.payload, source = EXCLUDED.source;

  UPDATE public.market_snapshots
     SET payload = jsonb_build_object('bulletin_date', '2026-12-01', 'ver', 2)
   WHERE company_id = v_comp_a AND snapshot_key = 'GCS_DAILY_BULLETIN';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'MS_DIR_UPDATE_FAILED: DIRECTOR khong cap nhat duoc market_snapshots (count=%)!', v_count;
  END IF;

  -- 8.3 ACCOUNTANT (Cong ty A) duoc SELECT & UPDATE, nhung KHONG duoc DELETE cung
  PERFORM set_config('request.jwt.claim.sub', v_uid_acc::TEXT, TRUE);
  SELECT COUNT(*) INTO v_count
    FROM public.market_snapshots
   WHERE company_id = v_comp_a AND snapshot_key = 'GCS_DAILY_BULLETIN';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'MS_ACC_SELECT_FAILED: ACCOUNTANT khong doc duoc market_snapshots (count=%)!', v_count;
  END IF;

  UPDATE public.market_snapshots
     SET payload = jsonb_build_object('bulletin_date', '2026-12-01', 'ver', 3)
   WHERE company_id = v_comp_a AND snapshot_key = 'GCS_DAILY_BULLETIN';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'MS_ACC_UPDATE_FAILED: ACCOUNTANT khong cap nhat duoc market_snapshots (count=%)!', v_count;
  END IF;

  v_raised := FALSE;
  BEGIN
    DELETE FROM public.market_snapshots WHERE company_id = v_comp_a AND snapshot_key = 'GCS_DAILY_BULLETIN';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN v_raised := TRUE; END IF;
  EXCEPTION WHEN OTHERS THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'MS_DELETE_GUARD_FAILED: Cho phep client DELETE cung tren market_snapshots!';
  END IF;

  -- 8.4 STATION_MGR (Cong ty A) DUOC SELECT, nhung BI CHAN INSERT & UPDATE
  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal1', TRUE);

  SELECT COUNT(*) INTO v_count
    FROM public.market_snapshots
   WHERE company_id = v_comp_a AND snapshot_key = 'GCS_DAILY_BULLETIN';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'MS_MGR_SELECT_FAILED: STATION_MGR cung cong ty khong doc duoc market_snapshots (count=%)!', v_count;
  END IF;

  v_raised := FALSE;
  BEGIN
    INSERT INTO public.market_snapshots (company_id, snapshot_key, payload, source)
    VALUES (v_comp_a, 'MGR_FORGED_SNAPSHOT', jsonb_build_object('forged', TRUE), 'STATION_CLIENT');
  EXCEPTION WHEN OTHERS THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'MS_MGR_INSERT_FAILED: STATION_MGR chen duoc dong vao market_snapshots!';
  END IF;

  v_raised := FALSE;
  BEGIN
    UPDATE public.market_snapshots
       SET payload = jsonb_build_object('overwritten_by_station', TRUE)
     WHERE company_id = v_comp_a AND snapshot_key = 'GCS_DAILY_BULLETIN';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN v_raised := TRUE; END IF;
  EXCEPTION WHEN OTHERS THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'MS_MGR_UPDATE_FAILED: STATION_MGR ghi de duoc ban tin GCS toan cong ty!';
  END IF;

  -- 8.5 SALES (Cong ty A) DUOC SELECT, nhung BI CHAN INSERT & UPDATE
  PERFORM set_config('request.jwt.claim.sub', v_uid_sls::TEXT, TRUE);

  SELECT COUNT(*) INTO v_count
    FROM public.market_snapshots
   WHERE company_id = v_comp_a AND snapshot_key = 'GCS_DAILY_BULLETIN';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'MS_SALES_SELECT_FAILED: SALES cung cong ty khong doc duoc market_snapshots (count=%)!', v_count;
  END IF;

  v_raised := FALSE;
  BEGIN
    UPDATE public.market_snapshots
       SET payload = jsonb_build_object('overwritten_by_sales', TRUE)
     WHERE company_id = v_comp_a AND snapshot_key = 'GCS_DAILY_BULLETIN';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN v_raised := TRUE; END IF;
  EXCEPTION WHEN OTHERS THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'MS_SALES_UPDATE_FAILED: SALES ghi de duoc ban tin GCS toan cong ty!';
  END IF;

  -- 8.6 Tach biet da cong ty: DIRECTOR Cong ty B khong doc duoc snapshot Cong ty A
  PERFORM set_config('request.jwt.claim.sub', v_uid_b::TEXT, TRUE);
  SELECT COUNT(*) INTO v_count
    FROM public.market_snapshots
   WHERE company_id = v_comp_a AND snapshot_key = 'GCS_DAILY_BULLETIN';
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'MS_TENANT_ISOLATION_FAILED: User Cong ty B doc duoc market_snapshots cua Cong ty A (count=%)!', v_count;
  END IF;

  -- =========================================================================
  -- 9. MIGRATION 008: STATION INFRASTRUCTURE, BCC TIERS [min, max) & PUMP_NOZZLES
  -- =========================================================================
  -- 9.1 Kiem tra bat buoc ENABLE + FORCE RLS cho bcc_contracts, bcc_volume_tiers, pump_nozzles
  RESET ROLE;
  PERFORM public.seed_company_station_infrastructure_catalog(v_comp_a);

  -- Them 1 mat hang thu 2 (DO) de kiem thu khoa doi fuel_category_id tren tanks
  INSERT INTO public.fuel_categories (id, company_id, item_code, item_name, retail_price_zone1)
  VALUES (v_fuel_do_id, v_comp_a, 'DO_005S_TEST', 'Dau DO Test 008', 19500)
  ON CONFLICT (id) DO NOTHING;

  -- Chuyen CH02 thanh tram BCC de thu nghiem hop dong BCC (CH01 van la OWNED)
  UPDATE public.stations SET ownership_type = 'BCC', region_zone = 2 WHERE id = v_st_ch02;

  SELECT COUNT(*) INTO v_count
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname IN ('bcc_contracts', 'bcc_volume_tiers', 'pump_nozzles', 'tanks', 'tank_calibration_charts', 'tank_losses')
     AND c.relrowsecurity = TRUE
     AND c.relforcerowsecurity = TRUE;
  IF v_count <> 6 THEN
    RAISE EXCEPTION 'INFRA_FORCE_RLS_FAILED: Thieu ENABLE/FORCE RLS tren 6 bang ha tang (count=%)!', v_count;
  END IF;

  -- Chuyen lai sang role authenticated voi DIRECTOR Cong ty A
  PERFORM set_config('role', 'authenticated', TRUE);
  PERFORM set_config('request.jwt.claim.sub', v_uid_dir::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);

  -- 9.2 Chan gan Hop dong BCC cho tram OWNED (CH01) -> BCC_STATION_REQUIRED
  v_raised := FALSE;
  BEGIN
    INSERT INTO public.bcc_contracts (
      company_id, station_id, partner_id, contract_no, effective_from
    )
    VALUES (v_comp_a, v_st_ch01, v_partner_id, 'BCC-WRONG-OWNED', DATE '2026-01-01');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%BCC_STATION_REQUIRED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'BCC_OWNED_GUARD_FAILED: Cho phep gan Hop dong BCC cho tram OWNED!';
  END IF;

  -- 9.3 Tao Hop dong BCC hop le cho tram BCC (CH02) dung 4 tieu khoan TT99
  INSERT INTO public.bcc_contracts (
    company_id, station_id, partner_id, contract_no, contract_name,
    effective_from, tier_calc_mode, expense_allocation_mode,
    revenue_account_code, received_expense_account_code,
    partner_clearing_account_code, tax_account_code
  )
  VALUES (
    v_comp_a, v_st_ch02, v_partner_id, 'BCC-CH02-2026', 'Hop dong BCC Tram 02',
    DATE '2026-01-01', 'PROGRESSIVE', 'ACTUAL_REIMBURSEMENT',
    '5113-BCC', '632-BCC', '1388-BCC', '33311-BCC'
  )
  RETURNING id INTO v_bcc_contract_id;

  -- Chan doi tram CH02 sang OWNED khi dang co HD BCC active -> ACTIVE_BCC_CONTRACT_EXISTS
  v_raised := FALSE;
  BEGIN
    PERFORM public.update_station_rpc(v_st_ch02, jsonb_build_object('ownership_type', 'OWNED'));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%ACTIVE_BCC_CONTRACT_EXISTS%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'BCC_STATION_DOWNGRADE_FAILED: Cho phep chuyen tram dang co HD BCC active sang OWNED!';
  END IF;

  -- 9.4 Kiem thu quy uoc khoang nua mo [min_liters, max_liters) tren bcc_volume_tiers:
  -- Bac 1 [0, 100000) va Bac 2 [100000, 200000) noi khit -> HOP LE
  INSERT INTO public.bcc_volume_tiers (company_id, contract_id, purpose_type, tier_order, min_liters, max_liters, rate_vnd_per_liter)
  VALUES
    (v_comp_a, v_bcc_contract_id, 'RETAIL', 1, 0,      100000, 250),
    (v_comp_a, v_bcc_contract_id, 'RETAIL', 2, 100000, 200000, 300),
    (v_comp_a, v_bcc_contract_id, 'RETAIL', 3, 200000, NULL,   350);

  -- Bac chong lan [150000, 250000) -> BI CHAN BCC_TIER_OVERLAP
  v_raised := FALSE;
  BEGIN
    INSERT INTO public.bcc_volume_tiers (company_id, contract_id, purpose_type, tier_order, min_liters, max_liters, rate_vnd_per_liter)
    VALUES (v_comp_a, v_bcc_contract_id, 'RETAIL', 4, 150000, 250000, 320);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%BCC_TIER_OVERLAP%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'BCC_TIER_OVERLAP_FAILED: Khong chan bac san luong chong lan [min, max)!';
  END IF;

  -- 9.5 Composite FK tren pump_nozzles: chan gan voi tram CH02 vao bon cua tram CH01 (v_tank_id)
  v_raised := FALSE;
  BEGIN
    INSERT INTO public.pump_nozzles (
      company_id, station_id, tank_id, pump_code, nozzle_code, nozzle_name
    )
    VALUES (v_comp_a, v_st_ch02, v_tank_id, 'P1', 'V1-CROSS', 'Voi gan cheo tram');
  EXCEPTION WHEN OTHERS THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'NOZZLE_CROSS_STATION_FK_FAILED: Cho phep gan voi bom cua CH02 vao bon cua CH01!';
  END IF;

  -- Gan voi hop le vao dung bon CH01 (v_tank_id)
  INSERT INTO public.pump_nozzles (
    company_id, station_id, tank_id, pump_code, nozzle_code, nozzle_name,
    is_internal, initial_elec_meter, initial_mech_meter, meter_max_value, sort_order
  )
  VALUES (
    v_comp_a, v_st_ch01, v_tank_id, 'P1', 'V1', 'Voi 1 RON95 CH01',
    FALSE, 1000, 1000, 999999.999, 1
  )
  RETURNING id INTO v_nozzle_id;

  -- 9.6 Trigger trg_tanks_validate_and_lock: chan doi fuel_category_id cua bon da co voi bom
  v_raised := FALSE;
  BEGIN
    UPDATE public.tanks SET fuel_category_id = v_fuel_do_id WHERE id = v_tank_id;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%TANK_IN_USE_LOCKED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'TANK_FUEL_LOCK_FAILED: Cho phep doi fuel_category_id cua bon da gan voi bom!';
  END IF;

  -- Cho phep ghi ton so sach am tren tanks (da go CHECK current_book_liters >= 0)
  UPDATE public.tanks SET current_book_liters = -125.500 WHERE id = v_tank_id;

  -- 9.7 RLS da cong ty & fail-closed cho bcc_contracts, bcc_volume_tiers, pump_nozzles
  -- STATION_MGR rong tram (v_uid_mgr_zero) -> 0 dong tren ca 3 bang
  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr_zero::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal1', TRUE);

  SELECT COUNT(*) INTO v_count FROM public.bcc_contracts;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'BCC_FAIL_CLOSED_FAILED: STATION_MGR rong tram thay % bcc_contracts!', v_count;
  END IF;
  SELECT COUNT(*) INTO v_count FROM public.bcc_volume_tiers;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'BCC_TIER_FAIL_CLOSED_FAILED: STATION_MGR rong tram thay % bcc_volume_tiers!', v_count;
  END IF;
  SELECT COUNT(*) INTO v_count FROM public.pump_nozzles;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'NOZZLE_FAIL_CLOSED_FAILED: STATION_MGR rong tram thay % pump_nozzles!', v_count;
  END IF;

  -- STATION_MGR CH01 (v_uid_mgr): thay voi CH01, KHONG thay HD BCC cua CH02, bi chan INSERT voi
  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr::TEXT, TRUE);
  SELECT COUNT(*) INTO v_count FROM public.pump_nozzles WHERE id = v_nozzle_id;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'NOZZLE_MGR_SELECT_FAILED: STATION_MGR CH01 khong thay voi cua chinh tram minh!';
  END IF;
  SELECT COUNT(*) INTO v_count FROM public.bcc_contracts WHERE id = v_bcc_contract_id;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'BCC_STATION_SCOPE_FAILED: STATION_MGR CH01 doc duoc HD BCC cua CH02!';
  END IF;

  v_raised := FALSE;
  BEGIN
    INSERT INTO public.pump_nozzles (company_id, station_id, tank_id, pump_code, nozzle_code, nozzle_name)
    VALUES (v_comp_a, v_st_ch01, v_tank_id, 'P9', 'V9-MGR', 'Voi CHT tu tao');
  EXCEPTION WHEN OTHERS THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'NOZZLE_MGR_INSERT_FAILED: STATION_MGR chen duoc dong vao pump_nozzles!';
  END IF;

  -- SALES bi chan doc bcc_contracts & bcc_volume_tiers
  PERFORM set_config('request.jwt.claim.sub', v_uid_sls::TEXT, TRUE);
  SELECT COUNT(*) INTO v_count FROM public.bcc_contracts;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'BCC_SALES_DENIED_FAILED: SALES doc duoc bcc_contracts!';
  END IF;

  -- User Cong ty B khong doc duoc bcc_contracts / pump_nozzles Cong ty A
  PERFORM set_config('request.jwt.claim.sub', v_uid_b::TEXT, TRUE);
  SELECT COUNT(*) INTO v_count FROM public.pump_nozzles WHERE company_id = v_comp_a;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'NOZZLE_TENANT_FAILED: User Cong ty B doc duoc pump_nozzles Cong ty A!';
  END IF;
  SELECT COUNT(*) INTO v_count FROM public.bcc_contracts WHERE company_id = v_comp_a;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'BCC_TENANT_FAILED: User Cong ty B doc duoc bcc_contracts Cong ty A!';
  END IF;

  -- =========================================================================
  -- 10. MIGRATION 009: VAN HANH TRAM HANG NGAY (DOT 3A) & 5 CHOT KHOA AN TOAN
  -- =========================================================================
  -- 10.1 Kiem tra ENABLE + FORCE RLS va REVOKE anon tren toan bo 6 bang Dot 3A
  RESET ROLE;
  SELECT COUNT(*) INTO v_count
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname IN ('shift_logs', 'tank_losses', 'tank_deliveries', 'requests', 'cash_deposits', 'cash_count_logs')
     AND c.relrowsecurity = TRUE
     AND c.relforcerowsecurity = TRUE;
  IF v_count <> 6 THEN
    RAISE EXCEPTION 'OPS009_FORCE_RLS_FAILED: Thieu ENABLE/FORCE RLS tren 6 bang van hanh Dot 3A (count=%)!', v_count;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    IF has_table_privilege('anon', 'public.tank_deliveries', 'SELECT')
       OR has_table_privilege('anon', 'public.cash_deposits', 'SELECT')
       OR has_table_privilege('anon', 'public.cash_count_logs', 'SELECT')
       OR has_table_privilege('anon', 'public.shift_logs', 'SELECT')
       OR has_table_privilege('anon', 'public.tank_losses', 'SELECT')
       OR has_table_privilege('anon', 'public.requests', 'SELECT') THEN
      RAISE EXCEPTION 'OPS009_ANON_PRIV_FAILED: Vai tro anon van con quyen tren bang Dot 3A!';
    END IF;
  END IF;

  -- Chuan bi du lieu ha tang sach cho kiem thu 009:
  -- Reset ton bon v_tank_id ve 1000 L, tao them 1 voi CPNB (is_internal=true) va 1 voi ngung hoat dong (is_active=false)
  UPDATE public.tanks SET current_book_liters = 1000 WHERE id = v_tank_id;
  UPDATE public.pump_nozzles SET meter_max_value = 1000000 WHERE id = v_nozzle_id;

  INSERT INTO public.pump_nozzles (
    company_id, station_id, tank_id, pump_code, nozzle_code, nozzle_name,
    is_internal, is_active, initial_elec_meter, initial_mech_meter, meter_max_value, sort_order
  )
  VALUES (
    v_comp_a, v_st_ch01, v_tank_id, 'P2', 'V2-CPNB', 'Voi CPNB noi bo CH01',
    TRUE, TRUE, 500, 500, 1000000, 2
  )
  RETURNING id INTO v_nozzle_cpnb_id;

  INSERT INTO public.pump_nozzles (
    company_id, station_id, tank_id, pump_code, nozzle_code, nozzle_name,
    is_internal, is_active, initial_elec_meter, initial_mech_meter, meter_max_value, sort_order
  )
  VALUES (
    v_comp_a, v_st_ch01, v_tank_id, 'P3', 'V3-OFF', 'Voi ngung hoat dong CH01',
    FALSE, FALSE, 0, 0, 1000000, 3
  )
  RETURNING id INTO v_nozzle_inactive_id;

  -- Chuyen sang authenticated (STATION_MGR CH01)
  PERFORM set_config('role', 'authenticated', TRUE);
  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal1', TRUE);

  -- 10.2 record_tank_delivery_rpc: nhap da ngan (items) cong ton nguyen tu + idempotency + chan Base64
  v_raised := FALSE;
  BEGIN
    PERFORM public.record_tank_delivery_rpc(jsonb_build_object(
      'station_id', v_st_ch01,
      'delivery_date', '2026-12-02',
      'delivery_type', 'TANKER_RECEIPT',
      'photo_path', 'data:image/png;base64,AAAA',
      'items', jsonb_build_array(jsonb_build_object('tank_id', v_tank_id, 'actual_liters', 500))
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%INVALID_STORAGE_PATH%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'OPS009_DELIVERY_BASE64_FAILED: Khong chan Base64 trong record_tank_delivery_rpc!';
  END IF;

  v_res1 := public.record_tank_delivery_rpc(jsonb_build_object(
    'station_id', v_st_ch01,
    'delivery_date', '2026-12-02',
    'delivery_type', 'TANKER_RECEIPT',
    'invoice_no', 'HD-XB-001',
    'vehicle_plate', '51C-999.99',
    'photo_path', v_comp_a::TEXT || '/' || v_st_ch01::TEXT || '/deliveries/xb001.webp',
    'idempotency_key', 'test-009-deliv-1',
    'items', jsonb_build_array(
      jsonb_build_object('tank_id', v_tank_id, 'doc_liters', 300, 'actual_liters', 300, 'unit_price', 19000),
      jsonb_build_object('tank_id', v_tank_id, 'doc_liters', 200, 'actual_liters', 200, 'unit_price', 19000)
    )
  ));
  SELECT current_book_liters INTO v_tank_after FROM public.tanks WHERE id = v_tank_id;
  IF v_tank_after <> 1500 THEN
    RAISE EXCEPTION 'OPS009_DELIVERY_STOCK_FAILED: Ton bon sau nhap 500 L phai la 1500, thuc te %!', v_tank_after;
  END IF;

  -- Replay cung idempotency_key khong duoc cong ton 2 lan
  v_res2 := public.record_tank_delivery_rpc(jsonb_build_object(
    'station_id', v_st_ch01,
    'delivery_date', '2026-12-02',
    'delivery_type', 'TANKER_RECEIPT',
    'invoice_no', 'HD-XB-001',
    'vehicle_plate', '51C-999.99',
    'photo_path', v_comp_a::TEXT || '/' || v_st_ch01::TEXT || '/deliveries/xb001.webp',
    'idempotency_key', 'test-009-deliv-1',
    'items', jsonb_build_array(
      jsonb_build_object('tank_id', v_tank_id, 'doc_liters', 300, 'actual_liters', 300, 'unit_price', 19000),
      jsonb_build_object('tank_id', v_tank_id, 'doc_liters', 200, 'actual_liters', 200, 'unit_price', 19000)
    )
  ));
  SELECT current_book_liters INTO v_tank_after FROM public.tanks WHERE id = v_tank_id;
  IF COALESCE((v_res2->>'idempotent_replay')::BOOLEAN, FALSE) IS NOT TRUE OR v_tank_after <> 1500 THEN
    RAISE EXCEPTION 'OPS009_DELIVERY_IDEM_FAILED: Replay idempotency_key lam sai ton bon (%)!', v_tank_after;
  END IF;

  -- 10.3 submit_shift_m16_rpc: chan voi inactive, chan rollover gia, chan blob:, tru ca CPNB, giu ton am, cash_deposits PENDING
  -- (a) Chan voi inactive -> NOZZLE_INACTIVE
  v_raised := FALSE;
  BEGIN
    PERFORM public.submit_shift_m16_rpc(jsonb_build_object(
      'station_id', v_st_ch01,
      'shift_date', '2026-12-02',
      'nozzle_readings', jsonb_build_array(
        jsonb_build_object('nozzle_id', v_nozzle_inactive_id, 'elec_open', 10, 'elec_close', 20)
      )
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%NOZZLE_INACTIVE%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'OPS009_NOZZLE_INACTIVE_FAILED: Khong chan chot ca tren voi bom is_active=false!';
  END IF;

  -- (b) Chan go nham so dien tu cuoi < so dau (khong co is_rollover va so dau <= 80% nguong) -> METER_ROLLOVER_BLOCKED
  v_raised := FALSE;
  BEGIN
    PERFORM public.submit_shift_m16_rpc(jsonb_build_object(
      'station_id', v_st_ch01,
      'shift_date', '2026-12-02',
      'nozzle_readings', jsonb_build_array(
        jsonb_build_object('nozzle_id', v_nozzle_id, 'elec_open', 1000, 'elec_close', 900, 'is_rollover', FALSE)
      )
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%METER_ROLLOVER_BLOCKED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'OPS009_ROLLOVER_GUARD_FAILED: Khong chan go nham so dien tu cuoi < so dau!';
  END IF;

  -- (c) Chan blob: URL -> INVALID_STORAGE_PATH
  v_raised := FALSE;
  BEGIN
    PERFORM public.submit_shift_m16_rpc(jsonb_build_object(
      'station_id', v_st_ch01,
      'shift_date', '2026-12-02',
      'mech_meter_photo_path', 'blob:https://erp.hasonpetro.vn/abc-123',
      'nozzle_readings', jsonb_build_array(
        jsonb_build_object('nozzle_id', v_nozzle_id, 'elec_open', 1000, 'elec_close', 1100)
      )
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%INVALID_STORAGE_PATH%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'OPS009_SHIFT_BLOB_FAILED: Khong chan blob: path trong submit_shift_m16_rpc!';
  END IF;

  -- (d) Chan STATION_MGR xuat am ton bon (ton hien tai 1500 L, xuat 1000 + 600 = 1600 L -> am -100 L)
  v_raised := FALSE;
  BEGIN
    PERFORM public.submit_shift_m16_rpc(jsonb_build_object(
      'station_id', v_st_ch01,
      'shift_date', '2026-12-02',
      'nozzle_readings', jsonb_build_array(
        jsonb_build_object('nozzle_id', v_nozzle_id, 'elec_open', 999500, 'elec_close', 500), -- rollover hop le = 1000 L
        jsonb_build_object('nozzle_id', v_nozzle_cpnb_id, 'elec_open', 500, 'elec_close', 1100) -- CPNB = 600 L
      )
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%NEGATIVE_STOCK_BLOCKED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'OPS009_NEG_STOCK_MGR_FAILED: Khong chan STATION_MGR xuat am ton bon!';
  END IF;

  -- (e) DIRECTOR ghi de xuat am co ly do >= 5 ky tu -> ton bon thanh -100 L (KHONG bi kep ve 0!),
  --     tao 1 cash_deposits PENDING_CONFIRM = 30M va shift_logs.bank_deposited = 0
  PERFORM set_config('request.jwt.claim.sub', v_uid_dir::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);

  v_res1 := public.submit_shift_m16_rpc(jsonb_build_object(
    'station_id', v_st_ch01,
    'shift_date', '2026-12-02',
    'shift_type', 'CA_NGAY',
    'seller_name', 'CHT CH01 Test',
    'allow_negative_override', TRUE,
    'override_reason', 'Cho nhap hoa don xe bon ve muon',
    'egas_revenue', 100000000,
    'cash_collected', 80000000,
    'shift_expense_amount', 2000000,
    'pump_calibration_amount', 1000000,
    'debt_collected_amount', 5000000,
    'bank_deposited', 30000000,
    'target_destination', 'BANK',
    'target_bank_account', '1121.VCB',
    'mech_meter_photo_path', v_comp_a::TEXT || '/' || v_st_ch01::TEXT || '/shifts/mech01.webp',
    'deposit_receipt_path', v_comp_a::TEXT || '/' || v_st_ch01::TEXT || '/cash-deposits/unc01.webp',
    'idempotency_key', 'test-009-shift-1',
    'nozzle_readings', jsonb_build_array(
      -- Rollover hop le (elec_open=999500 > 800000, elec_close=500 -> raw=1000 L), tru xa e 10 L & kiem dinh 0 -> 990 L
      jsonb_build_object('nozzle_id', v_nozzle_id, 'elec_open', 999500, 'elec_close', 500, 'venting_liters', 10, 'calibration_return_liters', 0),
      -- Voi CPNB (is_internal=true): raw = 610 L -> tong vat ly = 990 + 610 = 1600 L -> ton sau ca = 1500 - 1600 = -100 L
      jsonb_build_object('nozzle_id', v_nozzle_cpnb_id, 'elec_open', 500, 'elec_close', 1110, 'venting_liters', 0, 'calibration_return_liters', 0)
    )
  ));
  v_shift_id := (v_res1->>'shift_id')::UUID;
  v_dep1_id := (v_res1->>'cash_deposit_id')::UUID;

  SELECT current_book_liters INTO v_tank_after FROM public.tanks WHERE id = v_tank_id;
  IF v_tank_after <> -100 THEN
    RAISE EXCEPTION 'OPS009_NEG_STOCK_CLAMP_FAILED: Ton bon sau chot ca (gom CPNB & rollover) phai la -100 L, thuc te %!', v_tank_after;
  END IF;

  SELECT bank_deposited, bank_deposit_status INTO v_shift_rec FROM public.shift_logs WHERE id = v_shift_id;
  IF v_shift_rec.bank_deposited <> 0 OR v_shift_rec.bank_deposit_status <> 'PENDING_CONFIRM' OR v_dep1_id IS NULL THEN
    RAISE EXCEPTION 'OPS009_SHIFT_DEPOSIT_INIT_FAILED: shift_logs phai giu bank_deposited=0 & status=PENDING_CONFIRM (got amt=%, status=%)!',
      v_shift_rec.bank_deposited, v_shift_rec.bank_deposit_status;
  END IF;

  -- Replay cung idempotency_key khong tru ton bon lan 2
  v_res2 := public.submit_shift_m16_rpc(jsonb_build_object(
    'station_id', v_st_ch01,
    'shift_date', '2026-12-02',
    'idempotency_key', 'test-009-shift-1'
  ));
  SELECT current_book_liters INTO v_tank_after FROM public.tanks WHERE id = v_tank_id;
  IF COALESCE((v_res2->>'idempotent_replay')::BOOLEAN, FALSE) IS NOT TRUE OR v_tank_after <> -100 THEN
    RAISE EXCEPTION 'OPS009_SHIFT_IDEM_FAILED: Replay idempotency_key lam thay doi ton bon (%)!', v_tank_after;
  END IF;

  -- 10.4 record_tank_loss_rpc: bao toan dip_value=0 & allowed_loss_percent=0, KHONG ghi de tanks.current_book_liters
  SELECT current_book_liters INTO v_tank_before FROM public.tanks WHERE id = v_tank_id;
  v_res1 := public.record_tank_loss_rpc(jsonb_build_object(
    'station_id', v_st_ch01,
    'tank_id', v_tank_id,
    'log_date', '2026-12-02',
    'dip_value', 0,
    'dip_unit', 'MM',
    'actual_closing_liters', 0,
    'allowed_loss_percent', 0,
    'photo_path', v_comp_a::TEXT || '/' || v_st_ch01::TEXT || '/tank-dips/dip01.webp',
    'idempotency_key', 'test-009-loss-1'
  ));
  SELECT current_book_liters INTO v_tank_after FROM public.tanks WHERE id = v_tank_id;
  IF v_tank_after <> v_tank_before THEN
    RAISE EXCEPTION 'OPS009_TANK_LOSS_OVERWRITE_FAILED: record_tank_loss_rpc da ghi de tanks.current_book_liters (% -> %)!', v_tank_before, v_tank_after;
  END IF;
  SELECT COUNT(*) INTO v_count
    FROM public.tank_losses
   WHERE id = (v_res1->>'tank_loss_id')::UUID
     AND dip_value = 0
     AND allowed_loss_percent = 0
     AND book_closing_liters = -100;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'OPS009_TANK_LOSS_ZERO_FAILED: Khong bao toan dip_value=0, allowed_loss_percent=0 hoac book_closing_liters=-100 (res=%)!', v_res1;
  END IF;

  -- 10.5 1 ca co 2 phieu cash_deposits + confirm_cash_deposit_rpc cong don SUM + get_station_safe_cash_summary_rpc chong tru trung
  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal1', TRUE);

  v_res2 := public.submit_cash_deposit_rpc(jsonb_build_object(
    'station_id', v_st_ch01,
    'shift_log_id', v_shift_id,
    'deposit_date', '2026-12-02',
    'amount', 20000000,
    'destination_type', 'OFFICE_CASH',
    'target_account_code', '1111-VP',
    'idempotency_key', 'test-009-dep-2'
  ));
  v_dep2_id := (v_res2->>'cash_deposit_id')::UUID;

  -- STATION_MGR bi chan goi confirm_cash_deposit_rpc -> RBAC_DENIED
  v_raised := FALSE;
  BEGIN
    PERFORM public.confirm_cash_deposit_rpc(v_dep1_id, 1, 'CONFIRMED', 30000000, NULL, NULL, 'CHT tu xac nhan', 'mgr-conf-1');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%RBAC_DENIED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'OPS009_DEP_MGR_CONFIRM_FAILED: STATION_MGR goi duoc confirm_cash_deposit_rpc!';
  END IF;

  -- ACCOUNTANT xac nhan phieu #1 (30M) -> shift_logs.bank_deposited = 30M, bank_deposit_status VAN LA 'PENDING_CONFIRM' (vi con phieu #2)
  PERFORM set_config('request.jwt.claim.sub', v_uid_acc::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);

  PERFORM public.confirm_cash_deposit_rpc(v_dep1_id, 1, 'CONFIRMED', 30000000, 'BANK', '1121.VCB', 'Da nhan bao co 30M', 'acc-conf-1');
  SELECT bank_deposited, bank_deposit_status INTO v_shift_rec FROM public.shift_logs WHERE id = v_shift_id;
  IF v_shift_rec.bank_deposited <> 30000000 OR v_shift_rec.bank_deposit_status <> 'PENDING_CONFIRM' THEN
    RAISE EXCEPTION 'OPS009_DEP_PARTIAL_SYNC_FAILED: Sau xac nhan phieu 1/2, phai co bank_deposited=30M va status=PENDING_CONFIRM (got %, %)!',
      v_shift_rec.bank_deposited, v_shift_rec.bank_deposit_status;
  END IF;

  -- ACCOUNTANT xac nhan phieu #2 (20M) -> shift_logs.bank_deposited = 50M (CONG DON, KHONG ghi de 20M!) & status = 'CONFIRMED'
  PERFORM public.confirm_cash_deposit_rpc(v_dep2_id, 1, 'CONFIRMED', 20000000, 'OFFICE_CASH', '1111-VP', 'Da nhap quy VP 20M', 'acc-conf-2');
  SELECT bank_deposited, bank_deposit_status INTO v_shift_rec FROM public.shift_logs WHERE id = v_shift_id;
  IF v_shift_rec.bank_deposited <> 50000000 OR v_shift_rec.bank_deposit_status <> 'CONFIRMED' THEN
    RAISE EXCEPTION 'OPS009_DEP_SUM_SYNC_FAILED: Sau xac nhan phieu 2/2, phai co bank_deposited=50M va status=CONFIRMED (got %, %)!',
      v_shift_rec.bank_deposited, v_shift_rec.bank_deposit_status;
  END IF;

  -- get_station_safe_cash_summary_rpc(v_st_ch01):
  --   shift_net_cash = 80M - 2M - 1M + 5M = 82M
  --   confirmed_deposit_amount = 50M (chi tru 1 lan tu cash_deposits, KHONG tru trung shift_logs.bank_deposited!)
  --   safe_cash_balance = 82M - 50M = 32M
  SELECT * INTO v_safe_rec FROM public.get_station_safe_cash_summary_rpc(v_st_ch01);
  IF v_safe_rec.shift_net_cash <> 82000000
     OR v_safe_rec.confirmed_deposit_amount <> 50000000
     OR v_safe_rec.pending_deposit_amount <> 0
     OR v_safe_rec.safe_cash_balance <> 32000000 THEN
    RAISE EXCEPTION 'OPS009_SAFE_CASH_FORMULA_FAILED: So du ket sai cong thuc chong tru trung (net=%, conf=%, pend=%, bal=%)!',
      v_safe_rec.shift_net_cash, v_safe_rec.confirmed_deposit_amount, v_safe_rec.pending_deposit_amount, v_safe_rec.safe_cash_balance;
  END IF;

  -- 10.6 create_request_rpc (ACCOUNTANT lap) + approve_request_rpc (chong deadlock: DIRECTOR duyet thang PENDING -> APPROVED)
  v_res1 := public.create_request_rpc(jsonb_build_object(
    'station_id', v_st_ch01,
    'request_type', 'PAYMENT',
    'title', 'Thanh toan dien nuoc CH01',
    'amount', 4500000,
    'beneficiary_info', 'EVN TP.HCM',
    'idempotency_key', 'test-009-req-acc-1'
  ));
  v_req_acc_id := (v_res1->>'request_id')::UUID;

  -- ACCOUNTANT khong duoc tu CHECK phieu cua chinh minh -> MAKER_CHECKER_DENIED
  v_raised := FALSE;
  BEGIN
    PERFORM public.approve_request_rpc(v_req_acc_id, 1, 'CHECK', NULL, 'acc-self-009');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%MAKER_CHECKER_DENIED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'OPS009_REQ_MAKER_CHECKER_FAILED: ACCOUNTANT tu CHECK duoc phieu do chinh minh tao!';
  END IF;

  -- DIRECTOR duyet thang PENDING -> APPROVED (khong bi deadlock) va append vao approvals JSONB
  PERFORM set_config('request.jwt.claim.sub', v_uid_dir::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);

  v_res2 := public.approve_request_rpc(v_req_acc_id, 1, 'APPROVE', 'Duyet chi dien nuoc', 'dir-direct-009');
  IF v_res2->>'status' <> 'APPROVED' THEN
    RAISE EXCEPTION 'OPS009_REQ_DIRECTOR_DIRECT_FAILED: DIRECTOR khong duyet thang duoc phieu PENDING (res=%)!', v_res2;
  END IF;
  SELECT jsonb_array_length(approvals) INTO v_count FROM public.requests WHERE id = v_req_acc_id;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'OPS009_REQ_APPROVALS_JSON_FAILED: approvals JSONB khong duoc append (len=%)!', v_count;
  END IF;

  -- 10.7 record_cash_count_rpc (chan STATION_MGR kiem ke 1111-VP) + RLS da cong ty + chong hard DELETE
  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal1', TRUE);

  v_raised := FALSE;
  BEGIN
    PERFORM public.record_cash_count_rpc(jsonb_build_object(
      'station_id', NULL,
      'safe_account_code', '1111-VP',
      'count_date', '2026-12-02',
      'book_amount', 50000000,
      'actual_amount', 50000000,
      'denominations', jsonb_build_array(jsonb_build_object('value', 500000, 'qty', 100))
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%RBAC_DENIED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'OPS009_CASH_COUNT_VP_MGR_FAILED: STATION_MGR kiem ke duoc quy van phong 1111-VP!';
  END IF;

  -- ACCOUNTANT tao bien ban kiem ke 1111-VP -> STATION_MGR khong thay qua RLS
  PERFORM set_config('request.jwt.claim.sub', v_uid_acc::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);
  PERFORM public.record_cash_count_rpc(jsonb_build_object(
    'station_id', NULL,
    'safe_account_code', '1111-VP',
    'count_date', '2026-12-02',
    'book_amount', 50000000,
    'actual_amount', 50000000,
    'denominations', jsonb_build_array(jsonb_build_object('value', 500000, 'qty', 100)),
    'idempotency_key', 'test-009-cc-vp-1'
  ));

  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr::TEXT, TRUE);
  SELECT COUNT(*) INTO v_count FROM public.cash_count_logs WHERE safe_account_code = '1111-VP';
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'OPS009_CASH_COUNT_VP_RLS_FAILED: STATION_MGR doc duoc bien ban kiem ke 1111-VP!';
  END IF;

  -- Chong hard DELETE tren bang Dot 3A (ke ca DIRECTOR)
  PERFORM set_config('request.jwt.claim.sub', v_uid_dir::TEXT, TRUE);
  v_raised := FALSE;
  BEGIN
    DELETE FROM public.cash_deposits WHERE id = v_dep1_id;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN v_raised := TRUE; END IF;
  EXCEPTION WHEN OTHERS THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'OPS009_HARD_DELETE_FAILED: Cho phep DELETE cung tren public.cash_deposits!';
  END IF;

  -- Tenant isolation: User Cong ty B khong doc duoc 3 bang moi cua Cong ty A
  PERFORM set_config('request.jwt.claim.sub', v_uid_b::TEXT, TRUE);
  SELECT COUNT(*) INTO v_count FROM public.tank_deliveries WHERE company_id = v_comp_a;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'OPS009_TENANT_DELIV_FAILED: User Cong ty B doc duoc tank_deliveries Cong ty A!';
  END IF;
  SELECT COUNT(*) INTO v_count FROM public.cash_deposits WHERE company_id = v_comp_a;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'OPS009_TENANT_DEP_FAILED: User Cong ty B doc duoc cash_deposits Cong ty A!';
  END IF;
  SELECT COUNT(*) INTO v_count FROM public.cash_count_logs WHERE company_id = v_comp_a;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'OPS009_TENANT_CC_FAILED: User Cong ty B doc duoc cash_count_logs Cong ty A!';
  END IF;

  -- 10.8 Khoa ky ke toan (period_locks = 2026-10-31): chan chot ca ngay 2026-10-15 -> PERIOD_LOCKED
  PERFORM set_config('request.jwt.claim.sub', v_uid_dir::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);
  v_raised := FALSE;
  BEGIN
    PERFORM public.submit_shift_m16_rpc(jsonb_build_object(
      'station_id', v_st_ch01,
      'shift_date', '2026-10-15',
      'nozzle_readings', '[]'::JSONB
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%PERIOD_LOCKED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'OPS009_PERIOD_LOCK_FAILED: Khong chan submit_shift_m16_rpc vao ngay da khoa so 2026-10-15!';
  END IF;

  -- =========================================================================
  -- 11. MIGRATION 010: KHO HDDT, HACH TOAN MISA, NHOM THUE 1-5, REVERSE & BCC
  -- =========================================================================
  -- 11.1 Kiem tra ENABLE + FORCE RLS & REVOKE anon tren toan bo 7 bang moi Dot 3B
  RESET ROLE;
  SELECT COUNT(*) INTO v_count
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname IN (
       'gdt_invoices', 'daily_reconciliations', 'credit_transactions',
       'fixed_assets', 'prepaid_tools', 'b09_notes', 'bcc_settlements'
     )
     AND c.relrowsecurity = TRUE
     AND c.relforcerowsecurity = TRUE;
  IF v_count <> 7 THEN
    RAISE EXCEPTION 'ACC010_FORCE_RLS_FAILED: Thieu ENABLE/FORCE RLS tren 7 bang Dot 3B (count=%)!', v_count;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    IF has_table_privilege('anon', 'public.gdt_invoices', 'SELECT')
       OR has_table_privilege('anon', 'public.daily_reconciliations', 'SELECT')
       OR has_table_privilege('anon', 'public.credit_transactions', 'SELECT')
       OR has_table_privilege('anon', 'public.fixed_assets', 'SELECT')
       OR has_table_privilege('anon', 'public.prepaid_tools', 'SELECT')
       OR has_table_privilege('anon', 'public.b09_notes', 'SELECT')
       OR has_table_privilege('anon', 'public.bcc_settlements', 'SELECT') THEN
      RAISE EXCEPTION 'ACC010_ANON_PRIV_FAILED: Vai tro anon van con quyen tren bang Dot 3B!';
    END IF;
  END IF;

  -- Seed them 1 so TK TT99 can thiet cho CDPS & hach toan
  INSERT INTO public.chart_of_accounts (company_id, account_code, account_name, category, normal_side, account_origin, parent_standard_code)
  VALUES
    (v_comp_a, '1561',    'Hang hoa xang dau', 'TAI_SAN', 'DEBIT',  'TT99_STANDARD', '156'),
    (v_comp_a, '1331',    'Thue GTGT khau tru','TAI_SAN', 'DEBIT',  'TT99_STANDARD', '133'),
    (v_comp_a, '331',     'Phai tra NCC',      'NO_PHAI_TRA', 'BOTH', 'TT99_STANDARD', '331'),
    (v_comp_a, '33311',   'Thue GTGT dau ra',  'NO_PHAI_TRA', 'CREDIT', 'TT99_STANDARD', '333'),
    (v_comp_a, '632',     'Gia von hang ban',  'CHI_PHI', 'DEBIT',  'TT99_STANDARD', '632'),
    (v_comp_a, '131-POS', 'Phai thu quet POS', 'TAI_SAN', 'DEBIT',  'COMPANY_SUB',   '131'),
    (v_comp_a, '1121',    'Tien gui ngan hang','TAI_SAN', 'DEBIT',  'TT99_STANDARD', '112')
  ON CONFLICT DO NOTHING;

  -- Bo sung them nhom bac BCC thu 2 (B2B + DO) tren v_bcc_contract_id de test gom theo (purpose_type, fuel_category_id)
  INSERT INTO public.bcc_volume_tiers (company_id, contract_id, purpose_type, fuel_category_id, tier_order, min_liters, max_liters, rate_vnd_per_liter)
  VALUES
    (v_comp_a, v_bcc_contract_id, 'B2B', v_fuel_do_id, 1, 0,     50000, 180),
    (v_comp_a, v_bcc_contract_id, 'B2B', v_fuel_do_id, 2, 50000, NULL,  220);

  -- Chen 1 phieu chot ca thuc te tai tram BCC CH02 trong ky 2026-12-01..2026-12-31
  -- (150,000 L RETAIL RON95 + 60,000 L B2B DO)
  INSERT INTO public.shift_logs (
    company_id, station_id, shift_code, shift_date, shift_type, seller_name,
    nozzle_readings, egas_revenue, cash_collected, status, created_by
  )
  VALUES (
    v_comp_a, v_st_ch02, 'CA-BCC-CH02-01', DATE '2026-12-10', 'CA_NGAY', 'CHT CH02 BCC',
    jsonb_build_array(
      jsonb_build_object('purpose_type', 'RETAIL', 'fuel_category_id', v_fuel_id,    'sold_liters', 150000),
      jsonb_build_object('purpose_type', 'B2B',    'fuel_category_id', v_fuel_do_id, 'sold_liters', 60000)
    ),
    4200000000, 4200000000, 'CONFIRMED', v_uid_dir
  );

  -- Chuyen sang ACCOUNTANT Cong ty A
  PERFORM set_config('role', 'authenticated', TRUE);
  PERFORM set_config('request.jwt.claim.sub', v_uid_acc::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);

  -- 11.2 upsert_gdt_invoices_batch_rpc: du 6 trang thai tthai TCT & chong trung
  v_res1 := public.upsert_gdt_invoices_batch_rpc(jsonb_build_array(
    -- (1) INBOUND Nhom 1 + BVMT (tthai=1 ORIGINAL)
    jsonb_build_object(
      'direction', 'INBOUND', 'seller_tax_code', '0300100100', 'seller_name', 'PVOIL Mien Nam',
      'invoice_series', '1C26TAA', 'invoice_no', '0000101', 'invoice_date', '2026-12-05',
      'tct_status_raw', '1', 'total_before_tax', 100000000, 'env_tax_amount', 20000000,
      'total_tax', 12000000, 'total_amount', 132000000, 'vat_group', 1
    ),
    -- (2) INBOUND Nhom 2 (khong du DK khau tru, CAM No 1331)
    jsonb_build_object(
      'direction', 'INBOUND', 'seller_tax_code', '0300100101', 'seller_name', 'NCC Dich vu Nhom 2',
      'invoice_series', '1C26TAA', 'invoice_no', '0000102', 'invoice_date', '2026-12-05',
      'tct_status_raw', '1', 'total_before_tax', 10000000, 'env_tax_amount', 0,
      'total_tax', 1000000, 'total_amount', 11000000, 'vat_group', 2
    ),
    -- (3) INBOUND Nhom 5 (khong ke khai 01/GTGT + khong duoc tru TNDN B4)
    jsonb_build_object(
      'direction', 'INBOUND', 'seller_tax_code', '0300100102', 'seller_name', 'NCC Qua bieu Nhom 5',
      'invoice_series', '1C26TAA', 'invoice_no', '0000105', 'invoice_date', '2026-12-06',
      'tct_status_raw', '1', 'total_before_tax', 5000000, 'env_tax_amount', 0,
      'total_tax', 500000, 'total_amount', 5500000, 'vat_group', 5, 'is_cit_deductible', FALSE
    ),
    -- (4) INBOUND tthai=2 REPLACEMENT (HOP LE — phai duoc hach toan!)
    jsonb_build_object(
      'direction', 'INBOUND', 'seller_tax_code', '0300100103', 'seller_name', 'NCC Thay The',
      'invoice_series', '1C26TAA', 'invoice_no', '0000103', 'invoice_date', '2026-12-06',
      'tct_status_raw', '2', 'total_before_tax', 2000000, 'env_tax_amount', 0,
      'total_tax', 200000, 'total_amount', 2200000, 'vat_group', 1
    ),
    -- (5) INBOUND tthai=4 REPLACED (BI THAY THE — phai BI CHAN!)
    jsonb_build_object(
      'direction', 'INBOUND', 'seller_tax_code', '0300100104', 'seller_name', 'NCC Cu Bi Thay The',
      'invoice_series', '1C26TAA', 'invoice_no', '0000104', 'invoice_date', '2026-12-06',
      'tct_status_raw', '4', 'total_before_tax', 2000000, 'env_tax_amount', 0,
      'total_tax', 200000, 'total_amount', 2200000
    ),
    -- (6) INBOUND tthai=6 CANCELLED (DA HUY — phai BI CHAN!)
    jsonb_build_object(
      'direction', 'INBOUND', 'seller_tax_code', '0300100106', 'seller_name', 'NCC Da Huy',
      'invoice_series', '1C26TAA', 'invoice_no', '0000106', 'invoice_date', '2026-12-06',
      'tct_status_raw', '6', 'total_before_tax', 3000000, 'env_tax_amount', 0,
      'total_tax', 300000, 'total_amount', 3300000
    ),
    -- (7) OUTBOUND B2B (se hach toan thanh sales_invoices -> accounting_status=POSTED)
    jsonb_build_object(
      'direction', 'OUTBOUND', 'seller_tax_code', '0311111111', 'seller_name', 'Cong ty Test A',
      'buyer_tax_code', '0399999999', 'buyer_name', 'Khach Hang B2B Test',
      'invoice_series', '1C26THS', 'invoice_no', '0000201', 'invoice_date', '2026-12-05',
      'tct_status_raw', '1', 'total_before_tax', 50000000, 'env_tax_amount', 0,
      'total_tax', 5000000, 'total_amount', 55000000
    ),
    -- (8) OUTBOUND Ban le POS/SCO (se ghep M16 -> accounting_status=MATCHED_M16)
    jsonb_build_object(
      'direction', 'OUTBOUND', 'is_pos_sco', TRUE, 'seller_tax_code', '0311111111', 'seller_name', 'Cong ty Test A',
      'buyer_name', 'Khach le CH01',
      'invoice_series', '1C26MHS', 'invoice_no', '0000301', 'invoice_date', '2026-12-05',
      'tct_status_raw', '1', 'total_before_tax', 20000000, 'env_tax_amount', 0,
      'total_tax', 2000000, 'total_amount', 22000000
    )
  ));

  v_gdt_in1      := (v_res1->'ids'->>0)::UUID;
  v_gdt_in2      := (v_res1->'ids'->>1)::UUID;
  v_gdt_in5      := (v_res1->'ids'->>2)::UUID;
  v_gdt_in_repl  := (v_res1->'ids'->>3)::UUID;
  v_gdt_in_repld := (v_res1->'ids'->>4)::UUID;
  v_gdt_in_canc  := (v_res1->'ids'->>5)::UUID;
  v_gdt_out_b2b  := (v_res1->'ids'->>6)::UUID;
  v_gdt_out_m16  := (v_res1->'ids'->>7)::UUID;

  -- Chan hach toan HD bi thay the (tthai=4 REPLACED) & HD da huy (tthai=6 CANCELLED)
  v_raised := FALSE;
  BEGIN
    PERFORM public.post_purchase_from_gdt_rpc(jsonb_build_object(
      'gdt_invoice_id', v_gdt_in_repld, 'supplier_id', v_partner_id, 'posting_mode', 'SERVICE_EXPENSE'
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%INVOICE_CANCELLED_OR_REPLACED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'ACC010_TCT_REPLACED_FAILED: Khong chan hach toan HD tthai=4 (REPLACED)!';
  END IF;

  v_raised := FALSE;
  BEGIN
    PERFORM public.post_purchase_from_gdt_rpc(jsonb_build_object(
      'gdt_invoice_id', v_gdt_in_canc, 'supplier_id', v_partner_id, 'posting_mode', 'SERVICE_EXPENSE'
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%INVOICE_CANCELLED_OR_REPLACED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'ACC010_TCT_CANCELLED_FAILED: Khong chan hach toan HD tthai=6 (CANCELLED)!';
  END IF;

  -- Cho phep hach toan HD thay the hop le (tthai=2 REPLACEMENT)
  v_res2 := public.post_purchase_from_gdt_rpc(jsonb_build_object(
    'gdt_invoice_id', v_gdt_in_repl,
    'supplier_id', v_partner_id,
    'posting_mode', 'SERVICE_EXPENSE',
    'vat_group', 1,
    'idempotency_key', 'test-010-pi-repl'
  ));
  IF COALESCE((v_res2->>'success')::BOOLEAN, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'ACC010_TCT_REPLACEMENT_FAILED: Chan nham HD thay the hop le tthai=2 (REPLACEMENT)!';
  END IF;

  -- 11.3 post_purchase_from_gdt_rpc: Nhom 1 + BVMT + nhap bon; Nhom 2 & 5 CAM No 1331
  SELECT current_book_liters INTO v_tank_before FROM public.tanks WHERE id = v_tank_id;

  v_res1 := public.post_purchase_from_gdt_rpc(jsonb_build_object(
    'gdt_invoice_id', v_gdt_in1,
    'station_id', v_st_ch01,
    'supplier_id', v_partner_id,
    'posting_mode', 'INVENTORY_STOCK',
    'vat_group', 1,
    'idempotency_key', 'test-010-pi-g1',
    'tank_allocations', jsonb_build_array(
      jsonb_build_object('tank_id', v_tank_id, 'actual_liters', 5000, 'unit_price', 24000)
    )
  ));
  v_vouch_pi1 := (v_res1->>'voucher_id')::UUID;

  -- Kiem tra No 1561 = 100M + 20M BVMT = 120M va No 1331 = 12M va ton bon +5000 L
  SELECT COUNT(*) INTO v_count
    FROM public.voucher_lines
   WHERE voucher_id = v_vouch_pi1 AND debit_account = '1561' AND debit_amount = 120000000;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'ACC010_BVMT_1561_FAILED: Khong gop thue BVMT 20M vao No 1561 (= 120M)!';
  END IF;
  SELECT COUNT(*) INTO v_count
    FROM public.voucher_lines
   WHERE voucher_id = v_vouch_pi1 AND debit_account = '1331' AND debit_amount = 12000000;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'ACC010_G1_1331_FAILED: Thieu dong No 1331 = 12M cho hoa don Nhom 1!';
  END IF;
  SELECT current_book_liters INTO v_tank_after FROM public.tanks WHERE id = v_tank_id;
  IF v_tank_after <> v_tank_before + 5000 THEN
    RAISE EXCEPTION 'ACC010_TANK_ALLOC_FAILED: Nhap bon tu HD mua vao khong cong dung +5000 L (truoc=%, sau=%)!', v_tank_before, v_tank_after;
  END IF;

  -- Nhom 2: CAM No 1331 -> 10M + 1M VAT = 11M vao 6421
  v_res2 := public.post_purchase_from_gdt_rpc(jsonb_build_object(
    'gdt_invoice_id', v_gdt_in2,
    'supplier_id', v_partner_id,
    'posting_mode', 'SERVICE_EXPENSE',
    'debit_account', '6421',
    'vat_group', 2,
    'idempotency_key', 'test-010-pi-g2'
  ));
  SELECT COUNT(*) INTO v_count
    FROM public.voucher_lines
   WHERE voucher_id = (v_res2->>'voucher_id')::UUID AND debit_account = '1331';
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'ACC010_G2_NO_1331_FAILED: Hoa don Nhom 2 van sinh but toan No 1331!';
  END IF;
  SELECT COUNT(*) INTO v_count
    FROM public.voucher_lines
   WHERE voucher_id = (v_res2->>'voucher_id')::UUID AND debit_account = '6421' AND debit_amount = 11000000;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'ACC010_G2_FOLD_FAILED: Hoa don Nhom 2 khong gop VAT vao 6421 (= 11M)!';
  END IF;

  -- Nhom 5 + is_cit_deductible=FALSE: CAM No 1331 -> 5.5M vao 6421, LOAI khoi 01/GTGT, CONG vao B4 TNDN
  v_res2 := public.post_purchase_from_gdt_rpc(jsonb_build_object(
    'gdt_invoice_id', v_gdt_in5,
    'supplier_id', v_partner_id,
    'posting_mode', 'SERVICE_EXPENSE',
    'debit_account', '6421',
    'vat_group', 5,
    'is_cit_deductible', FALSE,
    'tax_exclusion_reason', 'Chi phi qua bieu khong phuc vu SXKD',
    'idempotency_key', 'test-010-pi-g5'
  ));
  SELECT COUNT(*) INTO v_count
    FROM public.voucher_lines
   WHERE voucher_id = (v_res2->>'voucher_id')::UUID AND debit_account = '1331';
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'ACC010_G5_NO_1331_FAILED: Hoa don Nhom 5 van sinh but toan No 1331!';
  END IF;

  -- Canh bao TCT: dong bo lai HD v_gdt_in2 (da POSTED) thanh CANCELLED -> tct_alert_flag = TRUE
  v_res2 := public.upsert_gdt_invoices_batch_rpc(jsonb_build_array(
    jsonb_build_object(
      'direction', 'INBOUND', 'seller_tax_code', '0300100101',
      'invoice_series', '1C26TAA', 'invoice_no', '0000102',
      'invoice_date', '2026-12-05', 'tct_status_raw', '6'
    )
  ));
  IF COALESCE((v_res2->>'alert_count')::INT, 0) <> 1 THEN
    RAISE EXCEPTION 'ACC010_TCT_ALERT_FAILED: Khong bat canh bao khi HD da POSTED bi TCT chuyen sang CANCELLED!';
  END IF;

  -- 11.4 post_sales_from_gdt_rpc + match/unmatch M16 + get_trial_balance_and_tax_summary_rpc (CHONG DEM KEP DAU RA)
  v_res1 := public.post_sales_from_gdt_rpc(jsonb_build_object(
    'gdt_invoice_id', v_gdt_out_b2b,
    'station_id', v_st_ch01,
    'customer_id', v_partner_id,
    'debit_account', '131',
    'post_cogs', TRUE,
    'cogs_amount', 42000000,
    'idempotency_key', 'test-010-si-b2b'
  ));

  -- Ghep HD ban le v_gdt_out_m16 voi M16 -> KHONG sinh them voucher 5111
  SELECT COUNT(*) INTO v_count FROM public.vouchers WHERE company_id = v_comp_a;
  v_res2 := public.match_retail_gdt_invoices_to_m16_rpc(jsonb_build_object(
    'station_id', v_st_ch01,
    'recon_date', '2026-12-05',
    'gdt_invoice_ids', jsonb_build_array(v_gdt_out_m16)
  ));
  IF (SELECT COUNT(*) FROM public.vouchers WHERE company_id = v_comp_a) <> v_count THEN
    RAISE EXCEPTION 'ACC010_M16_NO_DUP_VOUCHER_FAILED: Ghep HD ban le M16 lai sinh them chung tu doanh thu!';
  END IF;

  -- Kiem tra get_trial_balance_and_tax_summary_rpc:
  -- Outbound phai = 55M (B2B sales_invoices) + 22M (MATCHED_M16) = 77M (TUYET DOI KHONG DEM KEP 55M thanh 132M!)
  -- Inbound phai loai Nhom 5 (excluded_group_5_count = 1), B4 >= 5.5M
  v_tax_res := public.get_trial_balance_and_tax_summary_rpc(DATE '2026-12-01', DATE '2026-12-31', NULL);
  IF (v_tax_res->'vat_01gtgt'->'outbound'->>'total_amount')::NUMERIC <> 77000000 THEN
    RAISE EXCEPTION 'ACC010_OUTBOUND_DOUBLE_COUNT_FAILED: Dau ra 01/GTGT phai = 77000000, thuc te %!',
      (v_tax_res->'vat_01gtgt'->'outbound'->>'total_amount');
  END IF;
  IF (v_tax_res->'vat_01gtgt'->'inbound'->>'excluded_group_5_count')::INT <> 1 THEN
    RAISE EXCEPTION 'ACC010_G5_EXCL_FAILED: Phai co dung 1 hoa don Nhom 5 bi loai khoi 01/GTGT!';
  END IF;
  IF (v_tax_res->>'cit_b4_non_deductible')::NUMERIC < 5500000 THEN
    RAISE EXCEPTION 'ACC010_CIT_B4_FAILED: Chi tieu B4 khong cong chi phi Nhom 5 (5.5M), thuc te %!',
      (v_tax_res->>'cit_b4_non_deductible');
  END IF;

  -- Test go ghep M16 -> tro ve UNPOSTED
  v_res2 := public.unmatch_retail_gdt_invoices_from_m16_rpc(ARRAY[v_gdt_out_m16], 'Chon nham ngay doi chieu');
  IF COALESCE((v_res2->>'unmatched_count')::INT, 0) <> 1 THEN
    RAISE EXCEPTION 'ACC010_UNMATCH_M16_FAILED: Go ghep M16 khong tra ve unmatched_count=1!';
  END IF;
  SELECT COUNT(*) INTO v_count FROM public.gdt_invoices WHERE id = v_gdt_out_m16 AND accounting_status = 'UNPOSTED';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'ACC010_UNMATCH_STATUS_FAILED: HD sau khi go ghep M16 khong tro ve UNPOSTED!';
  END IF;

  -- 11.5 post_operational_doc_to_ledger_rpc (SHIFT_LOG) + reverse_voucher_rpc auto-unlink
  v_res1 := public.post_operational_doc_to_ledger_rpc('SHIFT_LOG', v_shift_id, '{}'::JSONB);
  v_vouch_shift := (v_res1->>'voucher_id')::UUID;

  -- Goi lan 2 tren cung SHIFT_LOG -> ALREADY_POSTED
  v_raised := FALSE;
  BEGIN
    PERFORM public.post_operational_doc_to_ledger_rpc('SHIFT_LOG', v_shift_id, '{}'::JSONB);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%ALREADY_POSTED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'ACC010_OP_ALREADY_POSTED_FAILED: Khong chan ghi so trung tren cung SHIFT_LOG!';
  END IF;

  -- Ghi dao chung tu mua vao v_vouch_pi1 -> gdt_invoices tu dong ve UNPOSTED & purchase_invoices ve REVERSED
  PERFORM public.reverse_voucher_rpc(v_vouch_pi1, DATE '2026-12-07', 'Dao de test go lien ket GDT', 'REVERSAL', FALSE, 'test-010-rev-pi1');
  SELECT COUNT(*) INTO v_count
    FROM public.gdt_invoices
   WHERE id = v_gdt_in1 AND accounting_status = 'UNPOSTED' AND linked_voucher_id IS NULL;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'ACC010_REV_UNLINK_GDT_FAILED: reverse_voucher_rpc khong tu dong reset gdt_invoices ve UNPOSTED!';
  END IF;
  SELECT COUNT(*) INTO v_count
    FROM public.purchase_invoices
   WHERE voucher_id = v_vouch_pi1 AND status = 'REVERSED';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'ACC010_REV_PI_STATUS_FAILED: reverse_voucher_rpc khong cap nhat purchase_invoices thanh REVERSED!';
  END IF;

  -- Ghi dao chung tu chot ca v_vouch_shift -> shift_logs.voucher_id ve NULL
  PERFORM public.reverse_voucher_rpc(v_vouch_shift, DATE '2026-12-07', 'Dao chung tu chot ca', 'REVERSAL', FALSE, 'test-010-rev-shift');
  SELECT COUNT(*) INTO v_count FROM public.shift_logs WHERE id = v_shift_id AND voucher_id IS NULL;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'ACC010_REV_UNLINK_SHIFT_FAILED: reverse_voucher_rpc khong reset shift_logs.voucher_id ve NULL!';
  END IF;

  -- 11.6 create_and_post_bcc_settlement_rpc: gom theo (purpose_type, fuel_category_id)
  -- (a) Chan Base64 trong minutes_photo_path
  v_raised := FALSE;
  BEGIN
    PERFORM public.create_and_post_bcc_settlement_rpc(jsonb_build_object(
      'contract_id', v_bcc_contract_id,
      'period_from', '2026-12-01',
      'period_to', '2026-12-31',
      'minutes_photo_path', 'data:image/jpeg;base64,AAAA'
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%INVALID_STORAGE_PATH%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'ACC010_BCC_BASE64_FAILED: Khong chan Base64 trong minutes_photo_path cua quyet toan BCC!';
  END IF;

  -- (b) PROGRESSIVE + DEDUCT_IN_RECONCILIATION:
  --     RETAIL 150,000 L = 100k*250 + 50k*300 = 40,000,000
  --     B2B DO  60,000 L =  50k*180 + 10k*220 = 11,200,000
  --     shared_revenue = 51,200,000; VAT 10%% = 5,120,000; received_expense = 3,000,000
  --     net_settlement = 51,200,000 + 5,120,000 - 3,000,000 = 53,320,000
  v_res1 := public.create_and_post_bcc_settlement_rpc(jsonb_build_object(
    'contract_id', v_bcc_contract_id,
    'period_from', '2026-12-01',
    'period_to', '2026-12-31',
    'tier_calc_mode', 'PROGRESSIVE',
    'expense_allocation_mode', 'DEDUCT_IN_RECONCILIATION',
    'vat_rate', 10,
    'received_expense_items', jsonb_build_array(jsonb_build_object('label', 'Dien nuoc tram CH02', 'amount', 3000000)),
    'minutes_photo_path', v_comp_a::TEXT || '/' || v_st_ch02::TEXT || '/bcc-minutes/bb12.pdf',
    'idempotency_key', 'test-010-bcc-prog'
  ));
  v_bcc_set1 := (v_res1->>'settlement_id')::UUID;
  v_vouch_bcc1 := (v_res1->>'voucher_id')::UUID;
  IF (v_res1->>'shared_revenue_amount')::NUMERIC <> 51200000
     OR (v_res1->>'net_settlement_amount')::NUMERIC <> 53320000 THEN
    RAISE EXCEPTION 'ACC010_BCC_PROGRESSIVE_FAILED: Tinh bac PROGRESSIVE sai (rev=%, net=%)!',
      v_res1->>'shared_revenue_amount', v_res1->>'net_settlement_amount';
  END IF;

  -- Kiem tra dinh khoan dung 4 tieu khoan TT99 BCC
  SELECT COUNT(*) INTO v_count
    FROM public.voucher_lines
   WHERE voucher_id = v_vouch_bcc1
     AND (
       (debit_account = '1388-BCC' AND credit_account = '5113-BCC' AND debit_amount = 51200000)
       OR (debit_account = '1388-BCC' AND credit_account = '33311-BCC' AND debit_amount = 5120000)
       OR (debit_account = '632-BCC' AND credit_account = '1388-BCC' AND debit_amount = 3000000)
     );
  IF v_count <> 3 THEN
    RAISE EXCEPTION 'ACC010_BCC_ACCOUNTS_FAILED: But toan BCC khong dung 4 tieu khoan TT99 (count=%)!', v_count;
  END IF;

  -- Ghi dao chung tu BCC -> bcc_settlements.status = 'VOIDED', cho phep lap lai ky 2026-12 voi FLAT_SLAB
  PERFORM public.reverse_voucher_rpc(v_vouch_bcc1, DATE '2026-12-31', 'Dao de tinh lai theo FLAT_SLAB', 'REVERSAL', FALSE, 'test-010-rev-bcc1');
  SELECT COUNT(*) INTO v_count FROM public.bcc_settlements WHERE id = v_bcc_set1 AND status = 'VOIDED';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'ACC010_BCC_REV_VOID_FAILED: reverse_voucher_rpc khong chuyen bcc_settlements thanh VOIDED!';
  END IF;

  -- (c) FLAT_SLAB + ACTUAL_REIMBURSEMENT:
  --     RETAIL 150,000 L trong [100k, 200k) -> 150k*300 = 45,000,000
  --     B2B DO  60,000 L trong [50k, inf)   ->  60k*220 = 13,200,000
  --     shared_revenue = 58,200,000; VAT 10%% = 5,820,000; ACTUAL_REIMBURSEMENT -> net = 64,020,000 (khong can tru 3M)
  v_res2 := public.create_and_post_bcc_settlement_rpc(jsonb_build_object(
    'contract_id', v_bcc_contract_id,
    'period_from', '2026-12-01',
    'period_to', '2026-12-31',
    'tier_calc_mode', 'FLAT_SLAB',
    'expense_allocation_mode', 'ACTUAL_REIMBURSEMENT',
    'vat_rate', 10,
    'received_expense_items', jsonb_build_array(jsonb_build_object('label', 'Dien nuoc tram CH02', 'amount', 3000000)),
    'idempotency_key', 'test-010-bcc-flat'
  ));
  IF (v_res2->>'shared_revenue_amount')::NUMERIC <> 58200000
     OR (v_res2->>'net_settlement_amount')::NUMERIC <> 64020000 THEN
    RAISE EXCEPTION 'ACC010_BCC_FLAT_SLAB_FAILED: Tinh bac FLAT_SLAB sai (rev=%, net=%)!',
      v_res2->>'shared_revenue_amount', v_res2->>'net_settlement_amount';
  END IF;

  -- 11.7 lock_accounting_period_rpc: dong bo 2 bang + chan ACCOUNTANT mo khoa nguoc
  PERFORM public.lock_accounting_period_rpc(DATE '2026-11-30', 'Khoa so thang 11/2026');
  SELECT COUNT(*) INTO v_count
    FROM public.system_configs
   WHERE company_id = v_comp_a AND accounting_lock_date = DATE '2026-11-30';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'ACC010_LOCK_SYNC_FAILED: lock_accounting_period_rpc khong dong bo system_configs.accounting_lock_date!';
  END IF;

  -- ACCOUNTANT mo khoa lui ve 2026-10-31 -> BI CHAN RBAC_DENIED
  v_raised := FALSE;
  BEGIN
    PERFORM public.lock_accounting_period_rpc(DATE '2026-10-31', 'Ke toan thu mo nguoc ky');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%RBAC_DENIED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'ACC010_LOCK_RBAC_FAILED: ACCOUNTANT mo khoa nguoc ky ke toan duoc!';
  END IF;

  -- 11.8 RLS: STATION_MGR bi chan doc gdt_invoices & bcc_settlements; Cong ty B khong thay du lieu Cong ty A
  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal1', TRUE);
  SELECT COUNT(*) INTO v_count FROM public.gdt_invoices;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'ACC010_RLS_MGR_GDT_FAILED: STATION_MGR doc duoc gdt_invoices (%)!', v_count;
  END IF;
  SELECT COUNT(*) INTO v_count FROM public.bcc_settlements;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'ACC010_RLS_MGR_BCC_FAILED: STATION_MGR doc duoc bcc_settlements (%)!', v_count;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_uid_b::TEXT, TRUE);
  SELECT COUNT(*) INTO v_count FROM public.gdt_invoices WHERE company_id = v_comp_a;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'ACC010_TENANT_GDT_FAILED: User Cong ty B doc duoc gdt_invoices Cong ty A!';
  END IF;
  SELECT COUNT(*) INTO v_count FROM public.bcc_settlements WHERE company_id = v_comp_a;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'ACC010_TENANT_BCC_FAILED: User Cong ty B doc duoc bcc_settlements Cong ty A!';
  END IF;

  -- Chong hard DELETE tren gdt_invoices (ke ca DIRECTOR)
  PERFORM set_config('request.jwt.claim.sub', v_uid_dir::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);
  v_raised := FALSE;
  BEGIN
    DELETE FROM public.gdt_invoices WHERE id = v_gdt_in1;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN v_raised := TRUE; END IF;
  EXCEPTION WHEN OTHERS THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'ACC010_HARD_DELETE_FAILED: Cho phep DELETE cung tren public.gdt_invoices!';
  END IF;

  -- =========================================================================
  -- 12. MIGRATION 011: NHAN SU, CHAM CONG, LUONG 2026 (TT99), PHAP LY,
  --     BAO TRI FK 3 COT, GIAO VIEC, CHIET KHAU NCC, KET SAT & AUDIT LOGS
  -- =========================================================================
  RESET ROLE;

  -- 12.1 Kiem tra ENABLE + FORCE RLS & REVOKE anon tren 12 bang Dot 3C
  SELECT COUNT(*) INTO v_count
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relname IN (
       'system_configs', 'employees_basic', 'employees_sensitive',
       'accountant_vault', 'accountant_vault_logs', 'audit_logs',
       'attendance_records', 'payroll_records', 'compliance_docs',
       'maintenance_logs', 'tasks', 'supplier_discount_logs'
     )
     AND c.relrowsecurity = TRUE
     AND c.relforcerowsecurity = TRUE;
  IF v_count <> 12 THEN
    RAISE EXCEPTION 'HR011_FORCE_RLS_FAILED: Thieu ENABLE/FORCE RLS tren 12 bang Dot 3C (count=%)!', v_count;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    IF has_table_privilege('anon', 'public.attendance_records', 'SELECT')
       OR has_table_privilege('anon', 'public.payroll_records', 'SELECT')
       OR has_table_privilege('anon', 'public.compliance_docs', 'SELECT')
       OR has_table_privilege('anon', 'public.maintenance_logs', 'SELECT')
       OR has_table_privilege('anon', 'public.tasks', 'SELECT')
       OR has_table_privilege('anon', 'public.supplier_discount_logs', 'SELECT')
       OR has_table_privilege('anon', 'public.accountant_vault', 'SELECT')
       OR has_table_privilege('anon', 'public.employees_sensitive', 'SELECT') THEN
      RAISE EXCEPTION 'HR011_ANON_PRIV_FAILED: Vai tro anon van con quyen tren bang Dot 3C!';
    END IF;
  END IF;

  -- Seed 3 nhan vien (CH01 OWNED -> 6411, CH02 BCC -> 641-BCC, VP -> 6421)
  INSERT INTO public.employees_basic (
    id, company_id, station_id, employee_code, full_name, job_title,
    role_code, employment_status, contract_type, pit_method, expense_account, is_station_bonus_lead
  )
  VALUES
    (v_emp_ch01,     v_comp_a, v_st_ch01, 'NV-011-CH01', 'Nguyen Van CH01', 'CHT CH01', 'STATION_MGR', 'ACTIVE', 'HĐLĐ', 'PROGRESSIVE', '6411', TRUE),
    (v_emp_ch02_bcc, v_comp_a, v_st_ch02, 'NV-011-CH02', 'Tran Van BCC',    'NV CH02',  'SALES',       'ACTIVE', 'HĐLĐ', 'PROGRESSIVE', '641-BCC', FALSE),
    (v_emp_vp,       v_comp_a, NULL,      'NV-011-VP',   'Le Thi Van Phong','Ke toan',  'ACCOUNTANT',  'ACTIVE', 'HĐLĐ', 'PROGRESSIVE', '6421', FALSE)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.employees_sensitive (
    company_id, station_id, employee_id, cccd_no, personal_tax_code,
    base_salary, insurance_salary, hazard_allowance, meal_allowance, dependents_count
  )
  VALUES
    (v_comp_a, v_st_ch01, v_emp_ch01,     '079090000101', '8000000101', 12000000, 10000000, 1000000, 730000, 1),
    (v_comp_a, v_st_ch02, v_emp_ch02_bcc, '079090000102', '8000000102', 10000000,  8000000,  800000, 730000, 0),
    (v_comp_a, NULL,      v_emp_vp,       '079090000103', '8000000103', 18000000, 15000000,       0, 730000, 0)
  ON CONFLICT (employee_id) DO NOTHING;

  -- Seed 1 ban ghi accountant_vault + accountant_vault_logs + compliance_docs + supplier_discount_logs
  INSERT INTO public.accountant_vault (
    company_id, company_tax_code, version, kdf_iterations, salt,
    verifier_iv, verifier_ciphertext, payload_iv, encrypted_payload,
    item_count, updated_by, category, title
  )
  VALUES (
    v_comp_a, '0311111111', 2, 600000, 'test-salt-011',
    'iv-v', 'ct-v', 'iv-p', 'ct-p',
    2, 'Ke Toan Test', 'CREDENTIALS', 'Ket sat tai khoan test'
  )
  ON CONFLICT (company_id, category) DO UPDATE SET item_count = EXCLUDED.item_count
  RETURNING id INTO v_vault_id;

  INSERT INTO public.accountant_vault_logs (
    company_id, action, action_name, target_service, actor_id, actor_name, actor_role
  )
  VALUES (
    v_comp_a, 'UNLOCK_VAULT', 'Mo ket test 011', 'Ket sat', v_uid_acc, 'Ke Toan Test', 'ACCOUNTANT'
  );

  INSERT INTO public.compliance_docs (
    company_id, station_id, doc_type, doc_no, title, issued_by,
    issued_date, expiry_date, status, attachment_path, created_by
  )
  VALUES (
    v_comp_a, v_st_ch01, 'KIEM_DINH_TRU_BOM', 'KD-011-01', 'Kiem dinh tru bom CH01',
    'QUATEST 3', DATE '2026-01-01', DATE '2026-12-31', 'VALID',
    v_comp_a::TEXT || '/' || v_st_ch01::TEXT || '/compliance/kd01.pdf', v_uid_acc
  )
  RETURNING id INTO v_comp_doc_id;

  INSERT INTO public.supplier_discount_logs (
    company_id, log_date, effective_time, supplier_name, depot_name,
    item_code, discount_vnd_per_liter, transport_fee_vnd_per_liter, created_by
  )
  VALUES (
    v_comp_a, DATE '2026-12-05', '08:30', 'Saigon Petro', 'Kho Cat Lai',
    'RON95-E10-M3', 1150, 120, v_uid_acc
  );

  -- Seed bang luong ky 2026-11 (ky da khoa so) va 2026-12 (ky mo, tat KPCD = 0)
  INSERT INTO public.payroll_records (
    company_id, employee_id, station_id, period_month, expense_account,
    gross_salary, insurance_salary, employer_bhxh_bhyt_bhtn, employee_bhxh_bhyt_bhtn,
    employer_union_fee, employee_union_fee, pit_tax, net_salary, net_bank_transfer, status
  )
  VALUES
    (v_comp_a, v_emp_ch01,     v_st_ch01, '2026-11', '6411',    12000000, 10000000, 2150000, 1050000, 0, 0,      0, 10950000, 10950000, 'CONFIRMED'),
    (v_comp_a, v_emp_ch01,     v_st_ch01, '2026-12', '6411',    15000000, 10000000, 2150000, 1050000, 0, 0, 200000, 13750000, 13750000, 'CONFIRMED'),
    (v_comp_a, v_emp_ch02_bcc, v_st_ch02, '2026-12', '641-BCC', 11000000,  8000000, 1720000,  840000, 0, 0,      0, 10160000, 10160000, 'CONFIRMED'),
    (v_comp_a, v_emp_vp,       NULL,      '2026-12', '6421',    20000000, 15000000, 3225000, 1575000, 0, 0, 450000, 17975000, 17975000, 'CONFIRMED');

  -- 12.2 Kiem thu RLS STATION_MGR: doc 0 dong tren 5 bang nhay cam & CAM UPDATE compliance_docs
  PERFORM set_config('role', 'authenticated', TRUE);
  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal1', TRUE);

  SELECT COUNT(*) INTO v_count FROM public.employees_sensitive;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'HR011_RLS_MGR_SENS_FAILED: STATION_MGR doc duoc employees_sensitive (%)!', v_count;
  END IF;
  SELECT COUNT(*) INTO v_count FROM public.payroll_records;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'HR011_RLS_MGR_PAY_FAILED: STATION_MGR doc duoc payroll_records (%)!', v_count;
  END IF;
  SELECT COUNT(*) INTO v_count FROM public.accountant_vault;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'HR011_RLS_MGR_VAULT_FAILED: STATION_MGR doc duoc accountant_vault (%)!', v_count;
  END IF;
  SELECT COUNT(*) INTO v_count FROM public.audit_logs;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'HR011_RLS_MGR_AUDIT_FAILED: STATION_MGR doc duoc audit_logs (%)!', v_count;
  END IF;
  SELECT COUNT(*) INTO v_count FROM public.supplier_discount_logs;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'HR011_RLS_MGR_DISC_FAILED: STATION_MGR doc duoc supplier_discount_logs (%)!', v_count;
  END IF;

  -- STATION_MGR xem duoc compliance_docs tram CH01 nhung CAM UPDATE
  SELECT COUNT(*) INTO v_count FROM public.compliance_docs WHERE id = v_comp_doc_id;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'HR011_RLS_MGR_COMP_SELECT_FAILED: STATION_MGR khong xem duoc compliance_docs tram minh!';
  END IF;
  UPDATE public.compliance_docs SET note = 'CHT thu sua trai phep' WHERE id = v_comp_doc_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'HR011_RLS_MGR_COMP_UPDATE_FAILED: STATION_MGR lai UPDATE duoc compliance_docs!';
  END IF;

  -- Cham cong qua upsert_attendance_batch_rpc: CH01 OK, CH02 bi chan RBAC_DENIED
  v_res1 := public.upsert_attendance_batch_rpc('2026-12', jsonb_build_array(
    jsonb_build_object('employee_id', v_emp_ch01, 'work_date', '2026-12-05', 'shift_code', '1', 'work_units', 1)
  ));
  IF COALESCE((v_res1->>'upserted_count')::INT, 0) <> 1 THEN
    RAISE EXCEPTION 'HR011_ATT_MGR_OWN_FAILED: STATION_MGR khong cham cong duoc NV tram minh!';
  END IF;

  v_raised := FALSE;
  BEGIN
    PERFORM public.upsert_attendance_batch_rpc('2026-12', jsonb_build_array(
      jsonb_build_object('employee_id', v_emp_ch02_bcc, 'work_date', '2026-12-05', 'shift_code', '1', 'work_units', 1)
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%RBAC_DENIED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'HR011_ATT_MGR_CROSS_FAILED: STATION_MGR cham cong duoc NV tram khac!';
  END IF;

  -- 12.3 log_client_audit_event_rpc: chong gia mao company_id/actor_role & loc key nhay cam
  v_res1 := public.log_client_audit_event_rpc(jsonb_build_object(
    'company_id', v_comp_b,
    'actor_role', 'DIRECTOR',
    'action', 'EXPORT_TEST',
    'module', 'Reports',
    'after_data', jsonb_build_object('password', 'top-secret', 'token', 'tok-123', 'report', 'M16')
  ));
  v_audit_id := (v_res1->>'id')::UUID;
  IF (v_res1->>'company_id')::UUID <> v_comp_a OR (v_res1->>'actor_role') <> 'STATION_MGR' THEN
    RAISE EXCEPTION 'HR011_AUDIT_SPOOF_FAILED: log_client_audit_event_rpc khong ep dung company_id/actor_role that!';
  END IF;

  -- Chuyen sang ACCOUNTANT AAL2 kiem tra audit_logs + immutability accountant_vault_logs + khoa cong
  PERFORM set_config('request.jwt.claim.sub', v_uid_acc::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);

  SELECT COUNT(*) INTO v_count
    FROM public.audit_logs
   WHERE id = v_audit_id
     AND company_id = v_comp_a
     AND actor_id = v_uid_mgr
     AND actor_role = 'STATION_MGR'
     AND NOT (after_data ? 'password')
     AND NOT (after_data ? 'token')
     AND after_data->>'report' = 'M16';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'HR011_AUDIT_VERIFY_FAILED: Ban ghi log_client_audit_event_rpc bi sai actor hoac chua loc secret!';
  END IF;

  -- Bat bien accountant_vault_logs
  v_raised := FALSE;
  BEGIN
    DELETE FROM public.accountant_vault_logs WHERE company_id = v_comp_a;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%AUDIT_LOGS_IMMUTABLE%' OR SQLERRM LIKE '%permission denied%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'HR011_VAULT_LOGS_IMMUTABLE_FAILED: Cho phep DELETE tren accountant_vault_logs!';
  END IF;

  -- Chot cong 2026-12 -> STATION_MGR sua lai phai bi chan ATTENDANCE_LOCKED
  PERFORM public.lock_attendance_month_rpc('2026-12', NULL);
  PERFORM set_config('request.jwt.claim.sub', v_uid_mgr::TEXT, TRUE);
  v_raised := FALSE;
  BEGIN
    PERFORM public.upsert_attendance_batch_rpc('2026-12', jsonb_build_array(
      jsonb_build_object('employee_id', v_emp_ch01, 'work_date', '2026-12-05', 'shift_code', 'P', 'work_units', 1)
    ));
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%ATTENDANCE_LOCKED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'HR011_ATT_LOCKED_FAILED: Cho phep sua cham cong da APPROVED!';
  END IF;

  -- 12.4 maintenance_logs FK 3 cot: chan gan tank_id & pump_nozzle_id cua tram khac (v_tank_id/v_nozzle_id thuoc CH01 -> gan vao CH02)
  PERFORM set_config('request.jwt.claim.sub', v_uid_acc::TEXT, TRUE);
  PERFORM set_config('request.jwt.claim.aal', 'aal2', TRUE);

  v_raised := FALSE;
  BEGIN
    INSERT INTO public.maintenance_logs (
      company_id, station_id, tank_id, equipment_name, issue_description, performed_date, created_by
    )
    VALUES (
      v_comp_a, v_st_ch02, v_tank_id, 'Bon gan cheo tram', 'Test FK 3 cot tank', DATE '2026-12-06', v_uid_acc
    );
  EXCEPTION WHEN foreign_key_violation THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'HR011_MAINT_FK_TANK_FAILED: maintenance_logs cho phep gan tank_id cua tram khac!';
  END IF;

  v_raised := FALSE;
  BEGIN
    INSERT INTO public.maintenance_logs (
      company_id, station_id, pump_nozzle_id, equipment_name, issue_description, performed_date, created_by
    )
    VALUES (
      v_comp_a, v_st_ch02, v_nozzle_id, 'Voi bom gan cheo tram', 'Test FK 3 cot nozzle', DATE '2026-12-06', v_uid_acc
    );
  EXCEPTION WHEN foreign_key_violation THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'HR011_MAINT_FK_NOZZLE_FAILED: maintenance_logs cho phep gan pump_nozzle_id cua tram khac!';
  END IF;

  -- 12.5 post_payroll_to_ledger_rpc:
  -- (a) Ky da khoa so (2026-11 <= lock_date 2026-11-30) -> PERIOD_LOCKED
  v_raised := FALSE;
  BEGIN
    PERFORM public.post_payroll_to_ledger_rpc('2026-11', 'test-011-pay-202611');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%PERIOD_LOCKED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'HR011_PAY_PERIOD_LOCK_FAILED: Khong chan post_payroll_to_ledger_rpc ky da khoa so 2026-11!';
  END IF;

  -- (b) Ky mo 2026-12 -> di qua post_voucher_rpc (PKT), sinh vouchers + voucher_lines + journal_entries,
  --     tach 6411 (CH01), 641-BCC (CH02), 6421 (VP), KHONG trich 3382 khi union_fee = 0
  v_res1 := public.post_payroll_to_ledger_rpc('2026-12', 'test-011-pay-202612');
  v_vouch_payroll := (v_res1->>'voucher_id')::UUID;

  SELECT COUNT(*) INTO v_count
    FROM public.vouchers
   WHERE id = v_vouch_payroll AND voucher_type = 'PKT' AND status = 'POSTED';
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'HR011_PAY_VOUCHER_PKT_FAILED: post_payroll_to_ledger_rpc khong tao voucher loai PKT POSTED!';
  END IF;

  SELECT COUNT(*) INTO v_count
    FROM public.journal_entries
   WHERE voucher_id = v_vouch_payroll
     AND (
       (debit_account = '6411'    AND credit_account = '334'  AND station_id = v_st_ch01 AND amount = 15000000)
       OR (debit_account = '641-BCC' AND credit_account = '334'  AND station_id = v_st_ch02 AND amount = 11000000)
       OR (debit_account = '6421'    AND credit_account = '334'  AND station_id IS NULL      AND amount = 20000000)
       OR (debit_account = '334'     AND credit_account = '338'  AND amount = 3465000)
       OR (debit_account = '334'     AND credit_account = '3335' AND amount = 650000)
     );
  IF v_count <> 5 THEN
    RAISE EXCEPTION 'HR011_PAY_JOURNAL_LINES_FAILED: journal_entries luong khong khop 6411/641-BCC/6421/338/3335 (count=%)!', v_count;
  END IF;

  -- Khong sinh dong 3382 khi KPCD = 0
  SELECT COUNT(*) INTO v_count
    FROM public.journal_entries
   WHERE voucher_id = v_vouch_payroll
     AND (debit_account = '3382' OR credit_account = '3382');
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'HR011_PAY_NO_UNION_FAILED: Van trich 3382 du employer_union_fee = 0!';
  END IF;

  -- (c) Goi lan 2 tren cung ky 2026-12 -> chan PAYROLL_ALREADY_POSTED
  v_raised := FALSE;
  BEGIN
    PERFORM public.post_payroll_to_ledger_rpc('2026-12', 'test-011-pay-202612-dup');
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%PAYROLL_ALREADY_POSTED%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'HR011_PAY_DUP_POST_FAILED: Khong chan ghi so bang luong 2 lan!';
  END IF;

  -- (d) Dao chung tu luong qua reverse_voucher_rpc -> payroll_records tu ve CONFIRMED & voucher_id IS NULL
  PERFORM public.reverse_voucher_rpc(v_vouch_payroll, DATE '2026-12-31', 'Dao bang luong test 011', 'REVERSAL', FALSE, 'test-011-rev-pay');
  SELECT COUNT(*) INTO v_count
    FROM public.payroll_records
   WHERE company_id = v_comp_a
     AND period_month = '2026-12'
     AND status = 'CONFIRMED'
     AND voucher_id IS NULL;
  IF v_count <> 3 THEN
    RAISE EXCEPTION 'HR011_PAY_REV_SYNC_FAILED: reverse_voucher_rpc khong tra 3 dong payroll_records ve CONFIRMED + voucher_id NULL (count=%)!', v_count;
  END IF;

  -- 12.6 Chan Base64/blob: tren system_configs (cot & JSONB), compliance_docs, maintenance_logs, tasks, accountant_vault
  v_raised := FALSE;
  BEGIN
    UPDATE public.system_configs SET logo_storage_path = 'data:image/png;base64,AAAA' WHERE company_id = v_comp_a;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%INVALID_STORAGE_PATH%' OR SQLERRM LIKE '%chk_system_configs_logo_path_safe%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'HR011_BASE64_LOGO_COL_FAILED: Khong chan Base64 tren system_configs.logo_storage_path!';
  END IF;

  v_raised := FALSE;
  BEGIN
    UPDATE public.system_configs
       SET company_legal = jsonb_build_object('logoDataUrl', 'data:image/png;base64,BBBB')
     WHERE company_id = v_comp_a;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%INVALID_STORAGE_PATH%' THEN v_raised := TRUE; END IF;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'HR011_BASE64_LOGO_JSON_FAILED: Khong chan Base64 trong system_configs.company_legal JSONB!';
  END IF;

  v_raised := FALSE;
  BEGIN
    INSERT INTO public.compliance_docs (company_id, doc_type, doc_no, title, expiry_date, attachment_path)
    VALUES (v_comp_a, 'PCCC', 'PCCC-BAD', 'Test blob', DATE '2026-12-31', 'blob:https://app/123');
  EXCEPTION WHEN check_violation THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'HR011_BLOB_COMPLIANCE_FAILED: Khong chan blob: tren compliance_docs!';
  END IF;

  v_raised := FALSE;
  BEGIN
    INSERT INTO public.maintenance_logs (company_id, station_id, equipment_name, issue_description, performed_date, photo_path)
    VALUES (v_comp_a, v_st_ch01, 'Tru 01', 'Test b64', DATE '2026-12-06', 'data:image/jpeg;base64,CCCC');
  EXCEPTION WHEN check_violation THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'HR011_BASE64_MAINT_FAILED: Khong chan Base64 tren maintenance_logs!';
  END IF;

  v_raised := FALSE;
  BEGIN
    INSERT INTO public.tasks (company_id, task_code, title, completion_photo_path, created_by)
    VALUES (v_comp_a, 'CV-BAD-011', 'Test blob task', 'blob:http://localhost/456', v_uid_acc);
  EXCEPTION WHEN check_violation THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'HR011_BLOB_TASKS_FAILED: Khong chan blob: tren tasks!';
  END IF;

  v_raised := FALSE;
  BEGIN
    UPDATE public.accountant_vault
       SET attachment_paths = ARRAY['data:application/pdf;base64,DDDD']
     WHERE id = v_vault_id;
  EXCEPTION WHEN check_violation THEN
    v_raised := TRUE;
  END;
  IF NOT v_raised THEN
    RAISE EXCEPTION 'HR011_BASE64_VAULT_FAILED: Khong chan Base64 tren accountant_vault.attachment_paths!';
  END IF;

  -- Kiem tra get_public_company_branding chi tra dung 4 truong an toan
  v_brand_res := public.get_public_company_branding();
  IF (v_brand_res ? 'tax_code') OR (v_brand_res ? 'default_bank_accounts') OR (v_brand_res ? 'extra_config') THEN
    RAISE EXCEPTION 'HR011_PUBLIC_BRANDING_LEAK_FAILED: get_public_company_branding lo thong tin nhay cam!';
  END IF;

  RAISE NOTICE 'ALL NOTE 6A + MIGRATION 006 + 007 + 008 + 009 + 010 + 011 SQL SECURITY & INTEGRITY TESTS PASSED SUCCESSFULLY!';
END $$;

ROLLBACK;
