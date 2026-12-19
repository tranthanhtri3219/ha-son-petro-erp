-- =============================================================================
-- MIGRATION 023: SUA & XOA CA CHOT M16 AN TOAN TREN SUPABASE
--                (public.update_shift_m16_rpc & public.delete_shift_m16_rpc)
-- ERP Xang Dau Ha Son Petro — Single Source of Truth, Multi-Company, Audit Trail
--
-- Quy tac an toan:
--   1. Chi role DIRECTOR hoac ACCOUNTANT cung company_id moi duoc Sua / Xoa ca M16.
--   2. Chan Sua / Xoa neu:
--      - Ngay ca da khoa so ke toan (assert_date_not_period_locked).
--      - Ca da ghi so cai doanh thu (voucher_id IS NOT NULL).
--      - Co phieu nop tien tram (cash_deposits) da o trang thai CONFIRMED.
--   3. Tu dong tinh & hoan tra / dieu chinh lai chinh xac ton bon vat ly
--      (tanks.current_book_liters) theo tung tank_id va ghi log vao audit_logs.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. HAM PHU NOI BO: GOM TONG LIT XUAT VAT LY THEO TUNG tank_id TU nozzle_readings
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._calc_shift_tank_deductions(
  p_company_id UUID,
  p_station_id UUID,
  p_readings JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_item JSONB;
  v_nozzle_id UUID;
  v_tank_id UUID;
  v_nozzle RECORD;
  v_elec_open NUMERIC(18,3);
  v_elec_close NUMERIC(18,3);
  v_mech_open NUMERIC(18,3);
  v_mech_close NUMERIC(18,3);
  v_meter_max NUMERIC(18,3);
  v_is_rollover BOOLEAN;
  v_venting NUMERIC(18,3);
  v_cal_return NUMERIC(18,3);
  v_raw_elec NUMERIC(18,3);
  v_physical_out NUMERIC(18,3);
  v_tank_deduct JSONB := '{}'::JSONB;
  v_tank_key TEXT;
BEGIN
  IF p_readings IS NULL OR jsonb_typeof(p_readings) <> 'array' THEN
    RETURN v_tank_deduct;
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_readings)
  LOOP
    v_nozzle_id := NULLIF(TRIM(COALESCE(v_item->>'nozzle_id', '')), '')::UUID;
    v_tank_id := NULLIF(TRIM(COALESCE(v_item->>'tank_id', '')), '')::UUID;
    v_meter_max := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'meter_max_value', '')), '')::NUMERIC, 999999.999);

    IF v_nozzle_id IS NOT NULL THEN
      SELECT tank_id, meter_max_value
        INTO v_nozzle
        FROM public.pump_nozzles
       WHERE id = v_nozzle_id
         AND company_id = p_company_id
         AND station_id = p_station_id;
      IF FOUND THEN
        v_tank_id := COALESCE(v_tank_id, v_nozzle.tank_id);
        v_meter_max := COALESCE(v_nozzle.meter_max_value, v_meter_max);
      END IF;
    END IF;

    v_elec_open := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'elec_open', '')), '')::NUMERIC, 0);
    v_elec_close := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'elec_close', '')), '')::NUMERIC, v_elec_open);
    v_mech_open := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'mech_open', '')), '')::NUMERIC, 0);
    v_mech_close := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'mech_close', '')), '')::NUMERIC, v_mech_open);
    v_is_rollover := COALESCE((v_item->>'is_rollover')::BOOLEAN, (v_item->>'is_elec_rollover')::BOOLEAN, FALSE);
    v_venting := GREATEST(0, COALESCE(NULLIF(TRIM(COALESCE(v_item->>'venting_liters', '')), '')::NUMERIC, 0));
    v_cal_return := GREATEST(0, COALESCE(NULLIF(TRIM(COALESCE(v_item->>'calibration_return_liters', '')), '')::NUMERIC, 0));

    IF v_elec_close < v_elec_open THEN
      IF v_meter_max > 0 AND (v_is_rollover OR v_elec_open > (v_meter_max * 0.8)) THEN
        v_raw_elec := (v_meter_max - v_elec_open) + v_elec_close;
      ELSE
        RAISE EXCEPTION 'METER_ROLLOVER_BLOCKED: So dien tu cuoi (%) nho hon so dau (%) va khong hop le quay vong!',
          v_elec_close, v_elec_open;
      END IF;
    ELSE
      v_raw_elec := v_elec_close - v_elec_open;
    END IF;

    IF v_mech_close < v_mech_open THEN
      IF NOT (v_meter_max > 0 AND (v_is_rollover OR COALESCE((v_item->>'is_mech_rollover')::BOOLEAN, FALSE) OR v_mech_open > (v_meter_max * 0.8))) THEN
        RAISE EXCEPTION 'METER_ROLLOVER_BLOCKED: So co cuoi (%) nho hon so dau (%) va khong hop le quay vong!',
          v_mech_close, v_mech_open;
      END IF;
    END IF;

    v_physical_out := ROUND(GREATEST(0, v_raw_elec - v_venting - v_cal_return), 3);

    IF v_tank_id IS NOT NULL AND v_physical_out > 0 THEN
      v_tank_key := v_tank_id::TEXT;
      v_tank_deduct := jsonb_set(
        v_tank_deduct,
        ARRAY[v_tank_key],
        to_jsonb(COALESCE((v_tank_deduct->>v_tank_key)::NUMERIC, 0) + v_physical_out),
        TRUE
      );
    END IF;
  END LOOP;

  RETURN v_tank_deduct;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. RPC XOA CA M16 AN TOAN: public.delete_shift_m16_rpc
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_shift_m16_rpc(
  p_shift_id UUID,
  p_reason TEXT DEFAULT 'Xoa ca chot M16 nhap sai'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_shift RECORD;
  v_confirmed_dep_cnt INT := 0;
  v_old_deduct JSONB := '{}'::JSONB;
  v_tank_key TEXT;
  v_tank_out NUMERIC(18,3);
  v_restored_liters NUMERIC(18,3) := 0;
  v_clean_reason TEXT := COALESCE(NULLIF(TRIM(COALESCE(p_reason, '')), ''), 'Xoa ca chot M16 nhap sai');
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi Giam doc hoac Ke toan truong moi duoc xoa ca chot M16!';
  END IF;

  SELECT * INTO v_shift
    FROM public.shift_logs
   WHERE id = p_shift_id
     AND company_id = v_profile.company_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay ca chot M16 can xoa!';
  END IF;

  PERFORM public.assert_date_not_period_locked(v_profile.company_id, v_shift.shift_date, 'xoa ca chot M16');

  IF v_shift.voucher_id IS NOT NULL THEN
    RAISE EXCEPTION 'SHIFT_HAS_POSTED_VOUCHER: Ca % da sinh chung tu So Cai — phai ghi dao chung tu truoc khi xoa!', v_shift.shift_code;
  END IF;

  SELECT COUNT(*) INTO v_confirmed_dep_cnt
    FROM public.cash_deposits
   WHERE company_id = v_profile.company_id
     AND shift_log_id = v_shift.id
     AND status = 'CONFIRMED';

  IF v_confirmed_dep_cnt > 0 THEN
    RAISE EXCEPTION 'SHIFT_HAS_CONFIRMED_DEPOSIT: Ca % da co phieu nop tien duoc xac nhan (CONFIRMED), khong the xoa truc tiep!', v_shift.shift_code;
  END IF;

  -- Hoan tra lai so lit da tru khoi bon chua (tanks.current_book_liters)
  v_old_deduct := public._calc_shift_tank_deductions(v_profile.company_id, v_shift.station_id, v_shift.nozzle_readings);
  FOR v_tank_key, v_tank_out IN
    SELECT key, value::NUMERIC
      FROM jsonb_each_text(v_old_deduct)
     ORDER BY key ASC
  LOOP
    UPDATE public.tanks
       SET current_book_liters = current_book_liters + v_tank_out,
           version = version + 1
     WHERE id = v_tank_key::UUID
       AND company_id = v_profile.company_id
       AND station_id = v_shift.station_id;
    v_restored_liters := v_restored_liters + v_tank_out;
  END LOOP;

  -- Xoa phieu nop tien cho xac nhan (neu co) & go lien ket tren gdt_invoices
  DELETE FROM public.cash_deposits
   WHERE company_id = v_profile.company_id
     AND shift_log_id = v_shift.id
     AND status <> 'CONFIRMED';

  UPDATE public.gdt_invoices
     SET linked_shift_log_id = NULL
   WHERE company_id = v_profile.company_id
     AND linked_shift_log_id = v_shift.id;

  DELETE FROM public.shift_logs
   WHERE id = v_shift.id
     AND company_id = v_profile.company_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, before_data, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_shift.station_id, v_uid, v_role, v_profile.full_name,
    'DELETE_SHIFT_M16', 'shift_logs', v_shift.id::TEXT,
    jsonb_build_object(
      'shift_code', v_shift.shift_code,
      'shift_date', v_shift.shift_date,
      'egas_revenue', v_shift.egas_revenue,
      'cash_collected', v_shift.cash_collected,
      'qr_collected', v_shift.qr_collected
    ),
    jsonb_build_object('restored_tank_liters', v_restored_liters),
    'SUCCESS', v_clean_reason
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'deleted_shift_id', v_shift.id,
    'shift_code', v_shift.shift_code,
    'restored_tank_liters', v_restored_liters
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. RPC SUA CA M16 AN TOAN: public.update_shift_m16_rpc
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_shift_m16_rpc(
  p_shift_id UUID,
  p_payload JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_shift RECORD;
  v_new_date DATE;
  v_confirmed_dep_cnt INT := 0;
  v_old_deduct JSONB := '{}'::JSONB;
  v_new_deduct JSONB := '{}'::JSONB;
  v_all_tank_keys TEXT[];
  v_tank_key TEXT;
  v_old_out NUMERIC(18,3);
  v_new_out NUMERIC(18,3);
  v_delta NUMERIC(18,3);
  v_tank RECORD;
  v_allow_override BOOLEAN := COALESCE((p_payload->>'allow_negative_override')::BOOLEAN, FALSE);
  v_override_reason TEXT := TRIM(COALESCE(p_payload->>'override_reason', ''));
  v_readings JSONB;
  v_egas_rev NUMERIC(18,2);
  v_cash_col NUMERIC(18,2);
  v_qr_col NUMERIC(18,2);
  v_pos_col NUMERIC(18,2);
  v_credit_amt NUMERIC(18,2);
  v_opening_cash NUMERIC(18,2);
  v_cal_amt NUMERIC(18,2);
  v_exp_amt NUMERIC(18,2);
  v_debt_col NUMERIC(18,2);
  v_cash_handed NUMERIC(18,2);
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi Giam doc hoac Ke toan truong moi duoc sua ca chot M16!';
  END IF;

  SELECT * INTO v_shift
    FROM public.shift_logs
   WHERE id = p_shift_id
     AND company_id = v_profile.company_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay ca chot M16 can sua!';
  END IF;

  v_new_date := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'shift_date', '')), '')::DATE,
    v_shift.shift_date
  );

  PERFORM public.assert_date_not_period_locked(v_profile.company_id, v_shift.shift_date, 'sua ca chot M16 (ngay cu)');
  PERFORM public.assert_date_not_period_locked(v_profile.company_id, v_new_date, 'sua ca chot M16 (ngay moi)');

  IF v_shift.voucher_id IS NOT NULL THEN
    RAISE EXCEPTION 'SHIFT_HAS_POSTED_VOUCHER: Ca % da ghi So Cai, khong the sua truc tiep!', v_shift.shift_code;
  END IF;

  SELECT COUNT(*) INTO v_confirmed_dep_cnt
    FROM public.cash_deposits
   WHERE company_id = v_profile.company_id
     AND shift_log_id = v_shift.id
     AND status = 'CONFIRMED';

  IF v_confirmed_dep_cnt > 0 THEN
    RAISE EXCEPTION 'SHIFT_HAS_CONFIRMED_DEPOSIT: Ca % da co phieu nop tien CONFIRMED, khong the sua truc tiep!', v_shift.shift_code;
  END IF;

  v_readings := COALESCE(p_payload->'nozzle_readings', v_shift.nozzle_readings, '[]'::JSONB);
  v_old_deduct := public._calc_shift_tank_deductions(v_profile.company_id, v_shift.station_id, v_shift.nozzle_readings);
  v_new_deduct := public._calc_shift_tank_deductions(v_profile.company_id, v_shift.station_id, v_readings);

  SELECT ARRAY(
    SELECT DISTINCT k
      FROM (
        SELECT key AS k FROM jsonb_each_text(v_old_deduct)
        UNION
        SELECT key AS k FROM jsonb_each_text(v_new_deduct)
      ) t
     ORDER BY k ASC
  ) INTO v_all_tank_keys;

  IF v_all_tank_keys IS NOT NULL THEN
    FOREACH v_tank_key IN ARRAY v_all_tank_keys
    LOOP
      v_old_out := COALESCE((v_old_deduct->>v_tank_key)::NUMERIC, 0);
      v_new_out := COALESCE((v_new_deduct->>v_tank_key)::NUMERIC, 0);
      v_delta := v_new_out - v_old_out; -- > 0 la tru them, < 0 la cong tra bon

      IF v_delta <> 0 THEN
        SELECT * INTO v_tank
          FROM public.tanks
         WHERE id = v_tank_key::UUID
           AND company_id = v_profile.company_id
           AND station_id = v_shift.station_id
         FOR UPDATE;

        IF FOUND THEN
          IF (v_tank.current_book_liters - v_delta) < 0 AND NOT (v_allow_override AND LENGTH(v_override_reason) >= 5) THEN
            RAISE EXCEPTION 'NEGATIVE_STOCK_BLOCKED: Sua ca lam ton bon % am (% L). Nhap ly do ghi de >= 5 ky tu neu can!',
              v_tank.tank_code, (v_tank.current_book_liters - v_delta);
          END IF;

          UPDATE public.tanks
             SET current_book_liters = current_book_liters - v_delta,
                 version = version + 1
           WHERE id = v_tank.id;
        END IF;
      END IF;
    END LOOP;
  END IF;

  v_egas_rev := ROUND(COALESCE((p_payload->>'egas_revenue')::NUMERIC, v_shift.egas_revenue, 0), 2);
  v_cash_col := ROUND(COALESCE((p_payload->>'cash_collected')::NUMERIC, v_shift.cash_collected, 0), 2);
  v_qr_col := ROUND(COALESCE((p_payload->>'qr_collected')::NUMERIC, (p_payload->>'customer_bank_transfer')::NUMERIC, v_shift.qr_collected, 0), 2);
  v_pos_col := ROUND(COALESCE((p_payload->>'pos_collected')::NUMERIC, (p_payload->>'pos_card_collected')::NUMERIC, v_shift.pos_collected, 0), 2);
  v_credit_amt := ROUND(COALESCE((p_payload->>'credit_sales_amount')::NUMERIC, v_shift.credit_sales_amount, 0), 2);
  v_opening_cash := ROUND(COALESCE((p_payload->>'opening_cash_balance')::NUMERIC, v_shift.opening_cash_balance, 0), 2);
  v_cal_amt := ROUND(GREATEST(0, COALESCE((p_payload->>'pump_calibration_amount')::NUMERIC, v_shift.pump_calibration_amount, 0)), 2);
  v_exp_amt := ROUND(GREATEST(0, COALESCE((p_payload->>'shift_expense_amount')::NUMERIC, v_shift.shift_expense_amount, 0)), 2);
  v_debt_col := ROUND(GREATEST(0, COALESCE((p_payload->>'debt_collected_amount')::NUMERIC, v_shift.debt_collected_amount, 0)), 2);
  v_cash_handed := ROUND(
    COALESCE(
      NULLIF(TRIM(COALESCE(p_payload->>'cash_handed_over', '')), '')::NUMERIC,
      v_opening_cash + v_cash_col - v_cal_amt - v_exp_amt + v_debt_col
    ),
    2
  );

  UPDATE public.shift_logs
     SET shift_date = v_new_date,
         shift_type = COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'shift_type', '')), ''), shift_type),
         shift_time_label = COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'shift_time_label', '')), ''), shift_time_label),
         is_price_change_shift = COALESCE((p_payload->>'is_price_change_shift')::BOOLEAN, is_price_change_shift),
         seller_name = COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'seller_name', '')), ''), seller_name),
         nozzle_readings = v_readings,
         lube_sales = COALESCE(p_payload->'lube_sales', lube_sales),
         shift_credit_items = COALESCE(p_payload->'shift_credit_items', shift_credit_items),
         egas_revenue = v_egas_rev,
         cash_collected = v_cash_col,
         qr_collected = v_qr_col,
         pos_collected = v_pos_col,
         credit_sales_amount = v_credit_amt,
         opening_cash_balance = v_opening_cash,
         pump_calibration_amount = v_cal_amt,
         shift_expense_amount = v_exp_amt,
         debt_collected_amount = v_debt_col,
         cash_handed_over = v_cash_handed,
         discrepancy_reason = COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'discrepancy_reason', '')), ''), discrepancy_reason),
         note = CASE WHEN p_payload ? 'note' THEN NULLIF(TRIM(COALESCE(p_payload->>'note', '')), '') ELSE note END,
         version = version + 1,
         updated_at = NOW()
   WHERE id = v_shift.id
     AND company_id = v_profile.company_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, before_data, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_shift.station_id, v_uid, v_role, v_profile.full_name,
    'UPDATE_SHIFT_M16', 'shift_logs', v_shift.id::TEXT,
    jsonb_build_object(
      'shift_date', v_shift.shift_date,
      'egas_revenue', v_shift.egas_revenue,
      'cash_collected', v_shift.cash_collected,
      'qr_collected', v_shift.qr_collected
    ),
    jsonb_build_object(
      'shift_date', v_new_date,
      'egas_revenue', v_egas_rev,
      'cash_collected', v_cash_col,
      'qr_collected', v_qr_col
    ),
    'SUCCESS',
    COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'edit_reason', '')), ''), 'Cap nhat lai so lieu ca chot M16')
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'shift_id', v_shift.id,
    'shift_code', v_shift.shift_code
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. PHAN QUYEN EXECUTE (CHI authenticated, CAM anon)
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public._calc_shift_tank_deductions(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.delete_shift_m16_rpc(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_shift_m16_rpc(UUID, JSONB) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.delete_shift_m16_rpc(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_shift_m16_rpc(UUID, JSONB) TO authenticated;
