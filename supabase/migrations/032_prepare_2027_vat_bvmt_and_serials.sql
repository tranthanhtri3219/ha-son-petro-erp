-- =============================================================================
-- Migration 032: Chuẩn bị chuyển giao năm tài chính 2027 & Cấu hình VAT/BVMT động
-- 1) Đăng ký trước trọn bộ 8 ký hiệu HĐ bán ra năm 2027 (1C27...) cho HSP-CH22 & HSP-CH18
-- 2) Khởi tạo trường cấu hình động accountingTax.kkkntEndDate ('', chưa chốt ngày kết thúc
--    để mặc định vẫn giữ KKKNT cho đến khi Kế toán bật VAT trong Cài đặt) & postKkkntVatRate
-- 3) Nâng cấp submit_shift_m16_rpc() đọc cấu hình accountingTax từ system_configs để tự động
--    tách Có 5111 + Có 33311 khi bật ghi sổ cái ở kỳ chịu thuế GTGT (giữ 100% Có 5111 ở kỳ KKKNT)
-- =============================================================================

-- 1) Đăng ký trước dải ký hiệu hóa đơn bán ra năm 2027 (1C27...) cho CH22 & CH18 (idempotent)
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
  ser.channel_type,
  ser.note,
  TRUE AS is_active
FROM public.stations s
JOIN (
  VALUES
    ('HSP-CH22', '1C27MHS', 'POS_RETAIL',   'Ký hiệu bán lẻ năm 2027 — CHXD Thiên An 22'),
    ('HSP-CH22', '1C27THS', 'B2B_CONTRACT', 'Ký hiệu bán B2B năm 2027 — CHXD Thiên An 22'),
    ('HSP-CH18', '1C27MPT', 'POS_RETAIL',   'Ký hiệu bán lẻ năm 2027 — CHXD số 18'),
    ('HSP-CH18', '1C27MSP', 'POS_RETAIL',   'Ký hiệu bán lẻ năm 2027 — CHXD số 18'),
    ('HSP-CH18', '1C27MYY', 'POS_RETAIL',   'Ký hiệu bán lẻ năm 2027 — CHXD số 18'),
    ('HSP-CH18', '1C27MPA', 'POS_RETAIL',   'Ký hiệu bán lẻ năm 2027 — CHXD số 18'),
    ('HSP-CH18', '1C27MPB', 'POS_RETAIL',   'Ký hiệu bán lẻ năm 2027 — CHXD số 18'),
    ('HSP-CH18', '1C27MPC', 'POS_RETAIL',   'Ký hiệu bán lẻ năm 2027 — CHXD số 18')
) AS ser(station_code, invoice_serial, channel_type, note)
  ON UPPER(TRIM(s.station_code)) = ser.station_code
ON CONFLICT (company_id, invoice_serial)
DO UPDATE SET
  station_id = EXCLUDED.station_id,
  template_code = EXCLUDED.template_code,
  channel_type = EXCLUDED.channel_type,
  is_active = TRUE,
  updated_at = NOW();

-- 2) Bổ sung key cấu hình động kkkntEndDate ('', không tự ép tắt KKKNT) & postKkkntVatRate (10)
--    và priorYearLossCarryforwardByYear['2027'] nếu chưa tồn tại trong system_configs.extra_config
UPDATE public.system_configs
SET
  extra_config = jsonb_set(
    COALESCE(extra_config, '{}'::jsonb),
    '{accountingTax}',
    COALESCE(extra_config->'accountingTax', '{}'::jsonb)
      || CASE
           WHEN NOT (COALESCE(extra_config->'accountingTax', '{}'::jsonb) ? 'kkkntEndDate')
           THEN jsonb_build_object('kkkntEndDate', '')
           ELSE '{}'::jsonb
         END
      || CASE
           WHEN NOT (COALESCE(extra_config->'accountingTax', '{}'::jsonb) ? 'postKkkntVatRate')
           THEN jsonb_build_object('postKkkntVatRate', 10)
           ELSE '{}'::jsonb
         END
      || jsonb_build_object(
           'priorYearLossCarryforwardByYear',
           jsonb_build_object('2026', 0, '2027', 0)
             || COALESCE(extra_config->'accountingTax'->'priorYearLossCarryforwardByYear', '{}'::jsonb)
         ),
    TRUE
  ),
  updated_at = NOW();

-- 3) Nâng cấp submit_shift_m16_rpc: đọc cấu hình kkkntEffectiveDate / kkkntEndDate / pre & post VAT rate
--    từ system_configs (hoặc p_payload->>'vat_rate' nếu truyền tường minh) để tự động tách 5111 & 33311
CREATE OR REPLACE FUNCTION public.submit_shift_m16_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_idem TEXT;
  v_existing_shift RECORD;
  v_station_id UUID;
  v_station RECORD;
  v_shift_date DATE;
  v_shift_code TEXT;
  v_allow_override BOOLEAN := COALESCE((p_payload->>'allow_negative_override')::BOOLEAN, FALSE);
  v_override_reason TEXT := TRIM(COALESCE(p_payload->>'override_reason', ''));
  v_post_to_ledger BOOLEAN := COALESCE((p_payload->>'post_to_ledger')::BOOLEAN, FALSE);

  v_readings JSONB := COALESCE(p_payload->'nozzle_readings', '[]'::JSONB);
  v_item JSONB;
  v_nozzle_id UUID;
  v_tank_id UUID;
  v_nozzle RECORD;
  v_tank RECORD;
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
  v_tank_out NUMERIC(18,3);

  v_mech_photo TEXT := NULLIF(TRIM(COALESCE(p_payload->>'mech_meter_photo_path', '')), '');
  v_dep_photo TEXT := NULLIF(TRIM(COALESCE(p_payload->>'deposit_receipt_path', '')), '');
  v_attach_paths TEXT[];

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
  v_req_bank_dep NUMERIC(18,2);
  v_dest_type TEXT;
  v_target_acc TEXT;

  v_acc_tax JSONB := '{}'::JSONB;
  v_kkknt_start TEXT;
  v_kkknt_end TEXT;
  v_pre_rate NUMERIC(10,2);
  v_post_rate NUMERIC(10,2);
  v_eff_vat_rate NUMERIC(10,2) := 0;
  v_shift_date_txt TEXT;
  v_pre_amt NUMERIC(18,2);
  v_vat_amt NUMERIC(18,2);
  v_qr_acc TEXT;

  v_cash_acc TEXT;
  v_lines JSONB := '[]'::JSONB;
  v_voucher_res JSONB;
  v_voucher_id UUID := NULL;
  v_shift_id UUID;
  v_deposit_id UUID := NULL;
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
  IF v_role NOT IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong co quyen chot ca M16!';
  END IF;

  v_idem := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
  IF v_idem IS NOT NULL THEN
    SELECT id, shift_code, voucher_id, bank_deposit_status
      INTO v_existing_shift
      FROM public.shift_logs
     WHERE idempotency_key = v_idem
       AND company_id = v_profile.company_id;
    IF FOUND THEN
      SELECT id INTO v_deposit_id
        FROM public.cash_deposits
       WHERE shift_log_id = v_existing_shift.id
       ORDER BY created_at ASC
       LIMIT 1;
      RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', TRUE,
        'shift_id', v_existing_shift.id,
        'shift_code', v_existing_shift.shift_code,
        'voucher_id', v_existing_shift.voucher_id,
        'cash_deposit_id', v_deposit_id
      );
    END IF;
  END IF;

  v_station_id := NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID;
  IF v_station_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Thieu station_id khi chot ca M16!';
  END IF;

  IF v_role = 'STATION_MGR' AND NOT (v_station_id = ANY(COALESCE(v_profile.allowed_station_ids, '{}'::UUID[]))) THEN
    RAISE EXCEPTION 'RBAC_DENIED: Khong duoc chot ca cho tram khac!';
  END IF;

  SELECT * INTO v_station
    FROM public.stations
   WHERE id = v_station_id
     AND company_id = v_profile.company_id
     AND is_active = TRUE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Tram khong ton tai hoac da ngung hoat dong trong cong ty!';
  END IF;

  v_shift_date := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'shift_date', '')), '')::DATE, (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE);
  PERFORM public.assert_date_not_period_locked(v_profile.company_id, v_shift_date, 'ca chot M16');

  -- Kiem tra anh chung tu (cam Base64 / blob:)
  IF NOT public.is_safe_storage_path(v_mech_photo) OR NOT public.is_safe_storage_path(v_dep_photo) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: Duong dan anh khong hop le (cam data: hoac blob:)!';
  END IF;

  IF jsonb_typeof(p_payload->'attachment_paths') = 'array' THEN
    SELECT ARRAY(SELECT jsonb_array_elements_text(p_payload->'attachment_paths')) INTO v_attach_paths;
  ELSE
    v_attach_paths := '{}'::TEXT[];
  END IF;
  IF NOT public.is_safe_storage_paths(v_attach_paths) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: Mang attachment_paths chua duong dan khong hop le (cam data: hoac blob:)!';
  END IF;

  -- Duyet toan bo nozzle_readings: xac thuc voi active, khoa rollover, gom san luong vat ly (gom ca CPNB) theo tank_id
  IF jsonb_typeof(v_readings) <> 'array' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: nozzle_readings phai la mang JSON!';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_readings)
  LOOP
    IF NOT public.is_safe_storage_path(NULLIF(TRIM(COALESCE(v_item->>'meter_photo_path', '')), ''))
       OR NOT public.is_safe_storage_path(NULLIF(TRIM(COALESCE(v_item->>'calibration_evidence_path', '')), '')) THEN
      RAISE EXCEPTION 'INVALID_STORAGE_PATH: Anh trong nozzle_readings khong hop le (cam data: hoac blob:)!';
    END IF;

    v_nozzle_id := NULLIF(TRIM(COALESCE(v_item->>'nozzle_id', '')), '')::UUID;
    v_tank_id := NULLIF(TRIM(COALESCE(v_item->>'tank_id', '')), '')::UUID;
    v_meter_max := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'meter_max_value', '')), '')::NUMERIC, 999999.999);

    IF v_nozzle_id IS NOT NULL THEN
      SELECT * INTO v_nozzle
        FROM public.pump_nozzles
       WHERE id = v_nozzle_id
         AND company_id = v_profile.company_id
         AND station_id = v_station_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'NOZZLE_STATION_MISMATCH: Voi bom % khong thuoc tram %!', v_nozzle_id, v_station.station_code;
      END IF;
      IF v_nozzle.is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'NOZZLE_INACTIVE: Voi bom % (%) da ngung hoat dong, khong the chot ca!', v_nozzle.nozzle_code, v_nozzle_id;
      END IF;
      IF v_tank_id IS NOT NULL AND v_tank_id <> v_nozzle.tank_id THEN
        RAISE EXCEPTION 'NOZZLE_TANK_MISMATCH: tank_id gui len khong khop bon gan voi voi bom %!', v_nozzle.nozzle_code;
      END IF;
      v_tank_id := v_nozzle.tank_id;
      v_meter_max := COALESCE(v_nozzle.meter_max_value, v_meter_max);
    ELSIF v_tank_id IS NOT NULL THEN
      PERFORM 1
        FROM public.tanks
       WHERE id = v_tank_id
         AND company_id = v_profile.company_id
         AND station_id = v_station_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'TANK_STATION_MISMATCH: Bon % khong thuoc tram %!', v_tank_id, v_station.station_code;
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
        RAISE EXCEPTION 'METER_ROLLOVER_BLOCKED: So dien tu cuoi (%) nho hon so dau (%) nhung khong du dieu kien quay vong (is_rollover=true hoac so dau > 80%% nguong %)!',
          v_elec_close, v_elec_open, v_meter_max;
      END IF;
    ELSE
      v_raw_elec := v_elec_close - v_elec_open;
    END IF;

    IF v_mech_close < v_mech_open THEN
      IF NOT (v_meter_max > 0 AND (v_is_rollover OR COALESCE((v_item->>'is_mech_rollover')::BOOLEAN, FALSE) OR v_mech_open > (v_meter_max * 0.8))) THEN
        RAISE EXCEPTION 'METER_ROLLOVER_BLOCKED: So co cuoi (%) nho hon so dau (%) nhung khong du dieu kien quay vong!',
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

  IF v_tank_deduct = '{}'::JSONB
     AND NULLIF(TRIM(COALESCE(p_payload->>'tank_id', '')), '') IS NOT NULL
     AND COALESCE((p_payload->>'sold_liters')::NUMERIC, 0) > 0 THEN
    v_tank_id := (p_payload->>'tank_id')::UUID;
    v_tank_deduct := jsonb_build_object(v_tank_id::TEXT, ROUND((p_payload->>'sold_liters')::NUMERIC, 3));
  END IF;

  FOR v_tank_key, v_tank_out IN
    SELECT key, value::NUMERIC
      FROM jsonb_each_text(v_tank_deduct)
     ORDER BY key ASC
  LOOP
    v_tank_id := v_tank_key::UUID;
    SELECT * INTO v_tank
      FROM public.tanks
     WHERE id = v_tank_id
       AND company_id = v_profile.company_id
       AND station_id = v_station_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'TANK_STATION_MISMATCH: Bon % khong thuoc tram %!', v_tank_id, v_station.station_code;
    END IF;

    IF (v_tank.current_book_liters - v_tank_out) < 0 THEN
      IF NOT (v_role IN ('ACCOUNTANT', 'DIRECTOR') AND v_allow_override AND LENGTH(v_override_reason) >= 5) THEN
        RAISE EXCEPTION 'NEGATIVE_STOCK_BLOCKED: Xuat % L lam ton bon % am (% L). Can Ke toan truong/Giam doc phe duyet ghi de co ly do >= 5 ky tu!',
          v_tank_out, v_tank.tank_code, (v_tank.current_book_liters - v_tank_out);
      END IF;

      INSERT INTO public.audit_logs (
        company_id, station_id, actor_id, actor_role, actor_name,
        action, table_name, record_id, before_data, after_data, status, note
      )
      VALUES (
        v_profile.company_id, v_station_id, v_uid, v_role, v_profile.full_name,
        'NEGATIVE_STOCK_OVERRIDE', 'tanks', v_tank_id::TEXT,
        jsonb_build_object('current_book_liters', v_tank.current_book_liters),
        jsonb_build_object('deduct_liters', v_tank_out, 'after_liters', v_tank.current_book_liters - v_tank_out),
        'SUCCESS', v_override_reason
      );
    END IF;

    UPDATE public.tanks
       SET current_book_liters = current_book_liters - v_tank_out,
           version = version + 1
     WHERE id = v_tank_id;
  END LOOP;

  v_shift_code := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'shift_code', '')), ''),
    public.next_voucher_no_tx(v_profile.company_id, 'M16', v_shift_date)
  );

  v_egas_rev := ROUND(COALESCE((p_payload->>'egas_revenue')::NUMERIC, 0), 2);
  v_cash_col := ROUND(COALESCE((p_payload->>'cash_collected')::NUMERIC, 0), 2);
  v_qr_col := ROUND(COALESCE((p_payload->>'qr_collected')::NUMERIC, (p_payload->>'customer_bank_transfer')::NUMERIC, 0), 2);
  v_pos_col := ROUND(COALESCE((p_payload->>'pos_collected')::NUMERIC, (p_payload->>'pos_card_collected')::NUMERIC, 0), 2);
  v_credit_amt := ROUND(COALESCE((p_payload->>'credit_sales_amount')::NUMERIC, 0), 2);
  v_opening_cash := ROUND(COALESCE((p_payload->>'opening_cash_balance')::NUMERIC, 0), 2);
  v_cal_amt := ROUND(GREATEST(0, COALESCE((p_payload->>'pump_calibration_amount')::NUMERIC, 0)), 2);
  v_exp_amt := ROUND(GREATEST(0, COALESCE((p_payload->>'shift_expense_amount')::NUMERIC, 0)), 2);
  v_debt_col := ROUND(GREATEST(0, COALESCE((p_payload->>'debt_collected_amount')::NUMERIC, 0)), 2);
  v_req_bank_dep := ROUND(GREATEST(0, COALESCE((p_payload->>'bank_deposited')::NUMERIC, 0)), 2);
  v_cash_handed := ROUND(
    COALESCE(
      NULLIF(TRIM(COALESCE(p_payload->>'cash_handed_over', '')), '')::NUMERIC,
      v_opening_cash + v_cash_col - v_cal_amt - v_exp_amt + v_debt_col
    ),
    2
  );
  v_dest_type := CASE
    WHEN UPPER(COALESCE(p_payload->>'target_destination', 'BANK')) = 'OFFICE_CASH' THEN 'OFFICE_CASH'
    ELSE 'BANK'
  END;
  v_target_acc := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'target_bank_account', '')), ''),
    CASE WHEN v_dest_type = 'OFFICE_CASH' THEN '1111-VP' ELSE COALESCE(NULLIF(v_station.default_qr_bank_account, ''), '1121.VCB') END
  );

  -- Xác định thuế suất GTGT áp dụng cho ca chốt M16 theo cấu hình động trong system_configs
  IF v_post_to_ledger THEN
    IF NULLIF(TRIM(COALESCE(p_payload->>'vat_rate', '')), '') IS NOT NULL THEN
      IF UPPER(TRIM(p_payload->>'vat_rate')) IN ('KKKNT', 'KKTNT', 'KCT') THEN
        v_eff_vat_rate := 0;
      ELSE
        v_eff_vat_rate := GREATEST(0, COALESCE((p_payload->>'vat_rate')::NUMERIC, 0));
      END IF;
    ELSE
      SELECT COALESCE(extra_config->'accountingTax', '{}'::JSONB)
        INTO v_acc_tax
        FROM public.system_configs
       WHERE company_id = v_profile.company_id
       LIMIT 1;

      v_shift_date_txt := TO_CHAR(v_shift_date, 'YYYY-MM-DD');
      v_kkknt_start := TRIM(COALESCE(v_acc_tax->>'kkkntEffectiveDate', '2026-04-01'));
      v_kkknt_end := TRIM(COALESCE(v_acc_tax->>'kkkntEndDate', ''));
      v_pre_rate := CASE
        WHEN UPPER(TRIM(COALESCE(v_acc_tax->>'preKkkntVatRate', '10'))) IN ('KKKNT', 'KKTNT', 'KCT') THEN 0
        ELSE GREATEST(0, COALESCE(NULLIF(TRIM(COALESCE(v_acc_tax->>'preKkkntVatRate', '')), '')::NUMERIC, 10))
      END;
      v_post_rate := CASE
        WHEN UPPER(TRIM(COALESCE(v_acc_tax->>'postKkkntVatRate', '10'))) IN ('KKKNT', 'KKTNT', 'KCT') THEN 0
        ELSE GREATEST(0, COALESCE(NULLIF(TRIM(COALESCE(v_acc_tax->>'postKkkntVatRate', '')), '')::NUMERIC, 10))
      END;

      IF v_kkknt_start = '' THEN
        v_eff_vat_rate := CASE
          WHEN UPPER(TRIM(COALESCE(v_acc_tax->>'defaultVatRate', '10'))) IN ('KKKNT', 'KKTNT', 'KCT') THEN 0
          ELSE GREATEST(0, COALESCE(NULLIF(TRIM(COALESCE(v_acc_tax->>'defaultVatRate', '')), '')::NUMERIC, 10))
        END;
      ELSIF v_shift_date_txt < v_kkknt_start THEN
        v_eff_vat_rate := v_pre_rate;
      ELSIF v_kkknt_end <> '' AND v_shift_date_txt > v_kkknt_end THEN
        v_eff_vat_rate := v_post_rate;
      ELSE
        v_eff_vat_rate := 0;
      END IF;
    END IF;

    v_cash_acc := COALESCE(NULLIF(TRIM(COALESCE(v_station.cash_account_code, '')), ''), '1111-' || REPLACE(v_station.station_code, 'HSP-', ''));
    v_qr_acc := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'qr_bank_account', '')), ''), NULLIF(v_station.default_qr_bank_account, ''), '1121.VCB');

    -- Tiền mặt: tách 5111 + 33311 nếu v_eff_vat_rate > 0 (đảm bảo pre + vat = gross)
    IF v_cash_col > 0 THEN
      IF v_eff_vat_rate > 0 THEN
        v_pre_amt := ROUND(v_cash_col / (1 + v_eff_vat_rate / 100.0), 0);
        v_vat_amt := v_cash_col - v_pre_amt;
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object(
            'description', 'Doanh thu tien mat ca ' || v_shift_code || ' (VAT ' || v_eff_vat_rate || '%)',
            'debit_account', v_cash_acc, 'credit_account', '5111', 'amount', v_pre_amt, 'station_id', v_station_id
          ),
          jsonb_build_object(
            'description', 'Thue GTGT dau ra (' || v_eff_vat_rate || '%) tien mat ca ' || v_shift_code,
            'debit_account', v_cash_acc, 'credit_account', '33311', 'amount', v_vat_amt, 'station_id', v_station_id
          )
        );
      ELSE
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'description', 'Doanh thu tien mat ca ' || v_shift_code,
          'debit_account', v_cash_acc, 'credit_account', '5111', 'amount', v_cash_col, 'station_id', v_station_id
        ));
      END IF;
    END IF;

    -- QR chuyển khoản
    IF v_qr_col > 0 THEN
      IF v_eff_vat_rate > 0 THEN
        v_pre_amt := ROUND(v_qr_col / (1 + v_eff_vat_rate / 100.0), 0);
        v_vat_amt := v_qr_col - v_pre_amt;
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object(
            'description', 'Doanh thu QR chuyen khoan ca ' || v_shift_code || ' (VAT ' || v_eff_vat_rate || '%)',
            'debit_account', v_qr_acc, 'credit_account', '5111', 'amount', v_pre_amt, 'station_id', v_station_id
          ),
          jsonb_build_object(
            'description', 'Thue GTGT dau ra (' || v_eff_vat_rate || '%) QR ca ' || v_shift_code,
            'debit_account', v_qr_acc, 'credit_account', '33311', 'amount', v_vat_amt, 'station_id', v_station_id
          )
        );
      ELSE
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'description', 'Doanh thu QR chuyen khoan ca ' || v_shift_code,
          'debit_account', v_qr_acc, 'credit_account', '5111', 'amount', v_qr_col, 'station_id', v_station_id
        ));
      END IF;
    END IF;

    -- Quẹt thẻ POS
    IF v_pos_col > 0 THEN
      IF v_eff_vat_rate > 0 THEN
        v_pre_amt := ROUND(v_pos_col / (1 + v_eff_vat_rate / 100.0), 0);
        v_vat_amt := v_pos_col - v_pre_amt;
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object(
            'description', 'Doanh thu quet the POS ca ' || v_shift_code || ' (VAT ' || v_eff_vat_rate || '%)',
            'debit_account', '131-POS', 'credit_account', '5111', 'amount', v_pre_amt, 'station_id', v_station_id
          ),
          jsonb_build_object(
            'description', 'Thue GTGT dau ra (' || v_eff_vat_rate || '%) POS ca ' || v_shift_code,
            'debit_account', '131-POS', 'credit_account', '33311', 'amount', v_vat_amt, 'station_id', v_station_id
          )
        );
      ELSE
        v_lines := v_lines || jsonb_build_array(jsonb_build_object(
          'description', 'Doanh thu quet the POS ca ' || v_shift_code,
          'debit_account', '131-POS', 'credit_account', '5111', 'amount', v_pos_col, 'station_id', v_station_id
        ));
      END IF;
    END IF;

    IF jsonb_array_length(v_lines) > 0 THEN
      v_voucher_res := public.post_voucher_rpc(jsonb_build_object(
        'voucher_type', 'M16',
        'voucher_date', v_shift_date,
        'station_id', v_station_id,
        'description', 'Chot ca ban le M16 so ' || v_shift_code || ' (' || v_station.station_code || ')',
        'is_auto', TRUE,
        'source_module', 'SHIFT_M16',
        'source_ref_id', v_shift_code,
        'lines', v_lines
      ));
      v_voucher_id := (v_voucher_res->>'voucher_id')::UUID;
    END IF;
  END IF;

  INSERT INTO public.shift_logs (
    company_id, station_id, shift_code, shift_date, shift_type, shift_time_label,
    is_price_change_shift, seller_name, nozzle_readings, lube_sales, shift_credit_items,
    egas_revenue, cash_collected, qr_collected, pos_collected, credit_sales_amount,
    opening_cash_balance, pump_calibration_amount, shift_expense_amount, debt_collected_amount,
    cash_handed_over, bank_deposited, bank_deposit_status,
    qr_bank_account, discrepancy_reason, target_destination, target_bank_account,
    mech_meter_photo_path, deposit_receipt_path, attachment_paths, report_file_name,
    note, voucher_id, ledger_posted_at, status, created_by, idempotency_key
  )
  VALUES (
    v_profile.company_id, v_station_id, v_shift_code, v_shift_date,
    COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'shift_type', '')), ''), 'CA_NGAY'),
    NULLIF(TRIM(COALESCE(p_payload->>'shift_time_label', '')), ''),
    COALESCE((p_payload->>'is_price_change_shift')::BOOLEAN, FALSE),
    COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'seller_name', '')), ''), v_profile.full_name),
    v_readings,
    COALESCE(p_payload->'lube_sales', '[]'::JSONB),
    COALESCE(p_payload->'shift_credit_items', '[]'::JSONB),
    v_egas_rev, v_cash_col, v_qr_col, v_pos_col, v_credit_amt,
    v_opening_cash, v_cal_amt, v_exp_amt, v_debt_col,
    v_cash_handed, 0,
    CASE WHEN v_req_bank_dep > 0 THEN 'PENDING_CONFIRM' ELSE NULL END,
    NULLIF(TRIM(COALESCE(p_payload->>'qr_bank_account', '')), ''),
    NULLIF(TRIM(COALESCE(p_payload->>'discrepancy_reason', '')), ''),
    CASE WHEN v_req_bank_dep > 0 THEN v_dest_type ELSE NULL END,
    CASE WHEN v_req_bank_dep > 0 THEN v_target_acc ELSE NULL END,
    v_mech_photo, v_dep_photo, v_attach_paths,
    NULLIF(TRIM(COALESCE(p_payload->>'report_file_name', '')), ''),
    NULLIF(TRIM(COALESCE(p_payload->>'note', '')), ''),
    v_voucher_id,
    CASE WHEN v_voucher_id IS NOT NULL THEN NOW() ELSE NULL END,
    'CONFIRMED', v_uid, v_idem
  )
  RETURNING id INTO v_shift_id;

  IF v_req_bank_dep > 0 THEN
    INSERT INTO public.cash_deposits (
      company_id, station_id, shift_log_id, deposit_date, amount,
      destination_type, target_account_code, depositor_name, status,
      receipt_photo_path, note, created_by, idempotency_key
    )
    VALUES (
      v_profile.company_id, v_station_id, v_shift_id, v_shift_date, v_req_bank_dep,
      v_dest_type, v_target_acc,
      COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'seller_name', '')), ''), v_profile.full_name),
      'PENDING_CONFIRM',
      v_dep_photo,
      'Nop tien kem chot ca ' || v_shift_code,
      v_uid,
      CASE WHEN v_idem IS NOT NULL THEN v_idem || ':deposit' ELSE NULL END
    )
    RETURNING id INTO v_deposit_id;
  END IF;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status, note
  )
  VALUES (
    v_profile.company_id, v_station_id, v_uid, v_role, v_profile.full_name,
    'SUBMIT_SHIFT_M16', 'shift_logs', v_shift_id::TEXT,
    jsonb_build_object(
      'shift_code', v_shift_code,
      'shift_date', v_shift_date,
      'egas_revenue', v_egas_rev,
      'cash_collected', v_cash_col,
      'effective_vat_rate', v_eff_vat_rate,
      'pending_deposit_amount', v_req_bank_dep,
      'tank_deductions', v_tank_deduct
    ),
    'SUCCESS', NULLIF(TRIM(COALESCE(p_payload->>'note', '')), '')
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'idempotent_replay', FALSE,
    'shift_id', v_shift_id,
    'shift_code', v_shift_code,
    'voucher_id', v_voucher_id,
    'cash_deposit_id', v_deposit_id,
    'effective_vat_rate', v_eff_vat_rate,
    'tank_deductions', v_tank_deduct
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_shift_m16_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_shift_m16_rpc(JSONB) TO authenticated;
