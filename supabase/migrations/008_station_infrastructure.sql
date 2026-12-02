-- =============================================================================
-- MIGRATION 008: STATION INFRASTRUCTURE, BCC VOLUME TIERS (TT99) & PUMP NOZZLES
-- Chuan hoa tang du lieu:
--   1. Seed idempotent 4 mat hang loi (fuel_categories) & 6 tieu khoan BCC TT99 (chart_of_accounts)
--   2. Mo rong & chuan hoa public.stations + cap nhat create_station_rpc & tao update_station_rpc
--   3. Cau hinh Hop dong BCC 3NF: public.bcc_contracts & public.bcc_volume_tiers ([min, max) no-overlap)
--   4. Chuan hoa public.tanks, public.tank_calibration_charts & public.tank_losses
--   5. Tao moi public.pump_nozzles (Composite FK chong gan cheo tram, ke thua mat hang tu bon)
--   6. ENABLE + FORCE RLS, REVOKE anon & hard-delete, bat Realtime 6 bang
-- =============================================================================

-- =============================================================================
-- 1. SEED DANH MUC NEN IDEMPOTENT (4 MAT HANG LOI & 6 TIEU KHOAN BCC TT99)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.seed_company_station_infrastructure_catalog(p_company_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_company_id IS NULL THEN
    RETURN;
  END IF;

  -- 1.1 Seed 4 mat hang xang dau loi dong nhat 100% ma Giai doan 1
  INSERT INTO public.fuel_categories (
    company_id, item_code, item_name, item_type, unit, vat_rate,
    env_tax_per_unit, warehouse_account, retail_price_zone1, retail_price_zone2, is_active
  )
  VALUES
    (p_company_id, 'RON95-E10-M3', 'Xăng E10 RON95 Mức 3',  'HANG_HOA', 'Lít', '10%', 2000, '1561', 0, 0, TRUE),
    (p_company_id, 'RON92-E5-M2',  'Xăng E5 RON 92 Mức 2',  'HANG_HOA', 'Lít', '10%', 1900, '1561', 0, 0, TRUE),
    (p_company_id, 'DO-005S-M2',   'Dầu Điêzen 0,05S Mức 2','HANG_HOA', 'Lít', '10%', 1000, '1561', 0, 0, TRUE),
    (p_company_id, 'DO-0001S-M5',  'Dầu Điêzen 0,001S Mức 5','HANG_HOA','Lít', '10%', 1000, '1561', 0, 0, TRUE)
  ON CONFLICT (company_id, item_code) DO NOTHING;

  -- 1.2 Seed 6 tieu khoan chi tiet rieng cho hoat dong BCC theo Thong tu 99/2025/TT-BTC
  INSERT INTO public.chart_of_accounts (
    company_id, account_code, account_name, category, normal_side,
    account_origin, parent_standard_code, requires_partner, requires_station,
    is_tax_deductible, is_obsolete, is_active
  )
  VALUES
    (
      p_company_id, '5113-BCC',
      'Doanh thu được chia từ Hợp đồng BCC',
      'DOANH_THU', 'CREDIT', 'COMPANY_SUB', '511', FALSE, TRUE, TRUE, FALSE, TRUE
    ),
    (
      p_company_id, '632-BCC',
      'Giá vốn / Chi phí trực tiếp nhận về từ Hợp đồng BCC',
      'CHI_PHI', 'DEBIT', 'COMPANY_SUB', '632', FALSE, TRUE, TRUE, FALSE, TRUE
    ),
    (
      p_company_id, '641-BCC',
      'Chi phí bán hàng / Chi phí hoạt động nhận về Trạm BCC',
      'CHI_PHI', 'DEBIT', 'COMPANY_SUB', '641', FALSE, TRUE, TRUE, FALSE, TRUE
    ),
    (
      p_company_id, '1388-BCC',
      'Phải thu đối chiếu Hợp đồng BCC',
      'TAI_SAN', 'DEBIT', 'COMPANY_SUB', '138', TRUE, TRUE, TRUE, FALSE, TRUE
    ),
    (
      p_company_id, '3388-BCC',
      'Phải trả / Thanh toán bù trừ Hợp đồng BCC',
      'NO_PHAI_TRA', 'CREDIT', 'COMPANY_SUB', '338', TRUE, TRUE, TRUE, FALSE, TRUE
    ),
    (
      p_company_id, '33311-BCC',
      'Thuế GTGT đầu ra hoạt động BCC',
      'NO_PHAI_TRA', 'CREDIT', 'COMPANY_SUB', '333', FALSE, TRUE, TRUE, FALSE, TRUE
    )
  ON CONFLICT (company_id, account_code) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.seed_company_station_infrastructure_catalog(UUID) FROM PUBLIC, anon, authenticated;

-- Chay seed idempotent cho moi cong ty hien huu trong public.companies
DO $$
DECLARE
  v_comp RECORD;
BEGIN
  FOR v_comp IN SELECT id FROM public.companies LOOP
    PERFORM public.seed_company_station_infrastructure_catalog(v_comp.id);
  END LOOP;
END $$;

-- =============================================================================
-- 2. MO RONG & CHUAN HOA public.stations + RPC TAO / CAP NHAT TRAM
-- =============================================================================

ALTER TABLE public.stations
  ADD COLUMN IF NOT EXISTS safe_cash_limit NUMERIC(18,2) NOT NULL DEFAULT 60000000 CHECK (safe_cash_limit >= 0),
  ADD COLUMN IF NOT EXISTS default_qr_bank_account VARCHAR(40),
  ADD COLUMN IF NOT EXISTS phone VARCHAR(30),
  ADD COLUMN IF NOT EXISTS manager_name TEXT;

-- Dam bao UNIQUE (company_id, id) cho Composite FK tu bcc_contracts, tanks, pump_nozzles
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'public.stations'::regclass
       AND conname = 'uq_stations_company_id'
  ) THEN
    ALTER TABLE public.stations
      ADD CONSTRAINT uq_stations_company_id UNIQUE (company_id, id);
  END IF;
END $$;

-- 2.1 Cap nhat create_station_rpc (giu nguyen chu ky p_payload JSONB, map an toan OWNED_100 -> OWNED)
CREATE OR REPLACE FUNCTION public.create_station_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_code TEXT;
  v_name TEXT;
  v_ownership TEXT;
  v_zone SMALLINT;
  v_safe_limit NUMERIC(18,2);
  v_cash_acc TEXT;
  v_seq INT;
  v_station_id UUID;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc tao tram moi!';
  END IF;

  v_code := UPPER(TRIM(COALESCE(p_payload->>'station_code', '')));
  v_name := TRIM(COALESCE(p_payload->>'station_name', ''));
  IF v_code = '' OR v_name = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Bat buoc nhap ma tram (station_code) va ten tram (station_name)!';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.stations
     WHERE company_id = v_profile.company_id
       AND UPPER(TRIM(station_code)) = v_code
  ) THEN
    RAISE EXCEPTION 'DUPLICATE_STATION_CODE: Ma tram % da ton tai trong cong ty!', v_code;
  END IF;

  v_ownership := UPPER(TRIM(COALESCE(p_payload->>'ownership_type', 'OWNED')));
  IF v_ownership IN ('OWNED_100', 'OWNED', '') THEN
    v_ownership := 'OWNED';
  ELSIF v_ownership <> 'BCC' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: ownership_type chi chap nhan OWNED hoac BCC!';
  END IF;

  v_zone := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'region_zone', '')), '')::SMALLINT,
    CASE WHEN UPPER(TRIM(COALESCE(p_payload->>'price_zone', ''))) = 'ZONE_2' THEN 2::SMALLINT ELSE 1::SMALLINT END
  );
  IF v_zone NOT IN (1, 2) THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: region_zone chi chap nhan 1 hoac 2!';
  END IF;

  v_safe_limit := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'safe_cash_limit', '')), '')::NUMERIC(18,2), 60000000);
  IF v_safe_limit < 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Han muc ket sat (safe_cash_limit) khong duoc am!';
  END IF;

  v_cash_acc := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'cash_account_code', '')), ''),
    '1111-' || REPLACE(v_code, 'HSP-', '')
  );

  INSERT INTO public.station_sequences (company_id, last_seq)
  VALUES (v_profile.company_id, 1)
  ON CONFLICT (company_id)
  DO UPDATE SET
    last_seq = public.station_sequences.last_seq + 1,
    updated_at = NOW()
  RETURNING last_seq INTO v_seq;

  INSERT INTO public.stations (
    company_id, station_code, station_name, station_seq,
    ownership_type, region_zone, address, phone, manager_name,
    safe_cash_limit, default_qr_bank_account, cash_account_code, is_active
  )
  VALUES (
    v_profile.company_id,
    v_code,
    v_name,
    v_seq,
    v_ownership,
    v_zone,
    NULLIF(TRIM(COALESCE(p_payload->>'address', '')), ''),
    NULLIF(TRIM(COALESCE(p_payload->>'phone', '')), ''),
    NULLIF(TRIM(COALESCE(p_payload->>'manager_name', '')), ''),
    v_safe_limit,
    NULLIF(TRIM(COALESCE(p_payload->>'default_qr_bank_account', '')), ''),
    v_cash_acc,
    TRUE
  )
  RETURNING id INTO v_station_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status
  )
  VALUES (
    v_profile.company_id,
    v_station_id,
    v_uid,
    v_role,
    v_profile.full_name,
    'CREATE_STATION',
    'stations',
    v_station_id::TEXT,
    jsonb_build_object(
      'station_code', v_code,
      'station_name', v_name,
      'station_seq', v_seq,
      'ownership_type', v_ownership,
      'region_zone', v_zone,
      'safe_cash_limit', v_safe_limit
    ),
    'SUCCESS'
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'station_id', v_station_id,
    'station_seq', v_seq,
    'station_code', v_code,
    'station_name', v_name,
    'ownership_type', v_ownership,
    'region_zone', v_zone
  );
END;
$$;

-- 2.2 Tao moi update_station_rpc (khóa lạc quan version, chặn đổi OWNED khi đang có HĐ BCC active, hỗ trợ is_active = FALSE)
CREATE OR REPLACE FUNCTION public.update_station_rpc(
  p_station_id UUID,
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
  v_existing RECORD;
  v_next_name TEXT;
  v_next_ownership TEXT;
  v_next_zone SMALLINT;
  v_next_safe_limit NUMERIC(18,2);
  v_next_active BOOLEAN;
  v_next_version INT;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc cap nhat tram!';
  END IF;

  SELECT * INTO v_existing
    FROM public.stations
   WHERE id = p_station_id
     AND company_id = v_profile.company_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'STATION_NOT_FOUND: Khong tim thay tram thuoc cong ty hien tai!';
  END IF;

  -- Khoa lac quan (neu client truyen version)
  IF p_payload ? 'version' AND NULLIF(TRIM(COALESCE(p_payload->>'version', '')), '') IS NOT NULL THEN
    IF (p_payload->>'version')::INT <> v_existing.version THEN
      RAISE EXCEPTION 'OPTIMISTIC_LOCK_CONFLICT: Thong tin tram da duoc cap nhat boi phien khac (version hien tai: %)!', v_existing.version;
    END IF;
  END IF;

  v_next_name := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'station_name', '')), ''), v_existing.station_name);

  IF p_payload ? 'ownership_type' THEN
    v_next_ownership := UPPER(TRIM(COALESCE(p_payload->>'ownership_type', v_existing.ownership_type)));
    IF v_next_ownership = 'OWNED_100' THEN v_next_ownership := 'OWNED'; END IF;
    IF v_next_ownership NOT IN ('OWNED', 'BCC') THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: ownership_type chi chap nhan OWNED hoac BCC!';
    END IF;
  ELSE
    v_next_ownership := v_existing.ownership_type;
  END IF;

  -- Chan doi tu BCC sang OWNED neu tram dang co hop dong BCC hoat dong
  IF v_existing.ownership_type = 'BCC' AND v_next_ownership = 'OWNED' THEN
    IF EXISTS (
      SELECT 1 FROM public.bcc_contracts
       WHERE company_id = v_profile.company_id
         AND station_id = p_station_id
         AND is_active = TRUE
    ) THEN
      RAISE EXCEPTION 'ACTIVE_BCC_CONTRACT_EXISTS: Khong the chuyen tram sang OWNED khi dang co hop dong BCC hoat dong!';
    END IF;
  END IF;

  IF p_payload ? 'region_zone' AND NULLIF(TRIM(COALESCE(p_payload->>'region_zone', '')), '') IS NOT NULL THEN
    v_next_zone := (p_payload->>'region_zone')::SMALLINT;
  ELSIF p_payload ? 'price_zone' THEN
    v_next_zone := CASE WHEN UPPER(TRIM(COALESCE(p_payload->>'price_zone', ''))) = 'ZONE_2' THEN 2::SMALLINT ELSE 1::SMALLINT END;
  ELSE
    v_next_zone := v_existing.region_zone;
  END IF;
  IF v_next_zone NOT IN (1, 2) THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: region_zone chi chap nhan 1 hoac 2!';
  END IF;

  IF p_payload ? 'safe_cash_limit' AND NULLIF(TRIM(COALESCE(p_payload->>'safe_cash_limit', '')), '') IS NOT NULL THEN
    v_next_safe_limit := (p_payload->>'safe_cash_limit')::NUMERIC(18,2);
    IF v_next_safe_limit < 0 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Han muc ket sat (safe_cash_limit) khong duoc am!';
    END IF;
  ELSE
    v_next_safe_limit := v_existing.safe_cash_limit;
  END IF;

  v_next_active := CASE
    WHEN p_payload ? 'is_active' THEN COALESCE((p_payload->>'is_active')::BOOLEAN, v_existing.is_active)
    ELSE v_existing.is_active
  END;

  v_next_version := v_existing.version + 1;

  UPDATE public.stations
     SET station_name = v_next_name,
         ownership_type = v_next_ownership,
         region_zone = v_next_zone,
         address = CASE WHEN p_payload ? 'address' THEN NULLIF(TRIM(COALESCE(p_payload->>'address', '')), '') ELSE address END,
         phone = CASE WHEN p_payload ? 'phone' THEN NULLIF(TRIM(COALESCE(p_payload->>'phone', '')), '') ELSE phone END,
         manager_name = CASE WHEN p_payload ? 'manager_name' THEN NULLIF(TRIM(COALESCE(p_payload->>'manager_name', '')), '') ELSE manager_name END,
         safe_cash_limit = v_next_safe_limit,
         default_qr_bank_account = CASE WHEN p_payload ? 'default_qr_bank_account' THEN NULLIF(TRIM(COALESCE(p_payload->>'default_qr_bank_account', '')), '') ELSE default_qr_bank_account END,
         cash_account_code = CASE WHEN p_payload ? 'cash_account_code' THEN COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'cash_account_code', '')), ''), cash_account_code) ELSE cash_account_code END,
         is_active = v_next_active,
         version = v_next_version,
         updated_at = NOW()
   WHERE id = p_station_id
     AND company_id = v_profile.company_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, before_data, after_data, status
  )
  VALUES (
    v_profile.company_id,
    p_station_id,
    v_uid,
    v_role,
    v_profile.full_name,
    'UPDATE_STATION',
    'stations',
    p_station_id::TEXT,
    jsonb_build_object(
      'station_name', v_existing.station_name,
      'ownership_type', v_existing.ownership_type,
      'region_zone', v_existing.region_zone,
      'safe_cash_limit', v_existing.safe_cash_limit,
      'is_active', v_existing.is_active,
      'version', v_existing.version
    ),
    jsonb_build_object(
      'station_name', v_next_name,
      'ownership_type', v_next_ownership,
      'region_zone', v_next_zone,
      'safe_cash_limit', v_next_safe_limit,
      'is_active', v_next_active,
      'version', v_next_version
    ),
    'SUCCESS'
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'station_id', p_station_id,
    'station_code', v_existing.station_code,
    'station_name', v_next_name,
    'ownership_type', v_next_ownership,
    'region_zone', v_next_zone,
    'is_active', v_next_active,
    'version', v_next_version
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_station_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_station_rpc(JSONB) TO authenticated;

REVOKE ALL ON FUNCTION public.update_station_rpc(UUID, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_station_rpc(UUID, JSONB) TO authenticated;

-- =============================================================================
-- 3. CAU HINH HOP DONG BCC CHUAN HOA (3NF) & BAC SAN LUONG LIT
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.bcc_contracts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NOT NULL,
  partner_id UUID NOT NULL REFERENCES public.partners(id) ON DELETE RESTRICT,
  contract_no VARCHAR(60) NOT NULL,
  contract_name TEXT,
  effective_from DATE NOT NULL,
  effective_to DATE NULL CHECK (effective_to IS NULL OR effective_to >= effective_from),
  tier_calc_mode VARCHAR(20) NOT NULL DEFAULT 'PROGRESSIVE'
    CHECK (tier_calc_mode IN ('PROGRESSIVE', 'FLAT_SLAB')),
  settlement_cycle VARCHAR(20) NOT NULL DEFAULT 'MONTHLY'
    CHECK (settlement_cycle IN ('MONTHLY', 'BIWEEKLY', 'QUARTERLY')),
  expense_allocation_mode VARCHAR(32) NOT NULL DEFAULT 'ACTUAL_REIMBURSEMENT'
    CHECK (expense_allocation_mode IN ('ACTUAL_REIMBURSEMENT', 'DEDUCT_IN_RECONCILIATION', 'FIXED_MONTHLY', 'SHARED_RATIO')),
  expense_policy_note TEXT,
  revenue_account_code VARCHAR(30) NOT NULL DEFAULT '5113-BCC',
  received_expense_account_code VARCHAR(30) NOT NULL DEFAULT '632-BCC',
  partner_clearing_account_code VARCHAR(30) NOT NULL DEFAULT '1388-BCC',
  tax_account_code VARCHAR(30) NOT NULL DEFAULT '33311-BCC',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  version INT NOT NULL DEFAULT 1,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, contract_no),
  UNIQUE (company_id, id),
  CONSTRAINT fk_bcc_contracts_station
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_bcc_contracts_rev_acc
    FOREIGN KEY (company_id, revenue_account_code)
    REFERENCES public.chart_of_accounts (company_id, account_code)
    ON DELETE RESTRICT,
  CONSTRAINT fk_bcc_contracts_exp_acc
    FOREIGN KEY (company_id, received_expense_account_code)
    REFERENCES public.chart_of_accounts (company_id, account_code)
    ON DELETE RESTRICT,
  CONSTRAINT fk_bcc_contracts_clr_acc
    FOREIGN KEY (company_id, partner_clearing_account_code)
    REFERENCES public.chart_of_accounts (company_id, account_code)
    ON DELETE RESTRICT,
  CONSTRAINT fk_bcc_contracts_tax_acc
    FOREIGN KEY (company_id, tax_account_code)
    REFERENCES public.chart_of_accounts (company_id, account_code)
    ON DELETE RESTRICT
);

-- Moi tram BCC chi co 1 hop dong dang hoat dong tai mot thoi diem
CREATE UNIQUE INDEX IF NOT EXISTS uq_bcc_contracts_one_active_per_station
  ON public.bcc_contracts (company_id, station_id)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_bcc_contracts_company_station
  ON public.bcc_contracts (company_id, station_id, is_active);

-- Trigger bat buoc station phai co ownership_type = 'BCC' va partner cung company_id
CREATE OR REPLACE FUNCTION public.validate_bcc_contract_refs()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_st_ownership TEXT;
  v_partner_company UUID;
BEGIN
  SELECT ownership_type INTO v_st_ownership
    FROM public.stations
   WHERE id = NEW.station_id
     AND company_id = NEW.company_id;

  IF NOT FOUND OR v_st_ownership <> 'BCC' THEN
    RAISE EXCEPTION 'BCC_STATION_REQUIRED: Chi duoc gan Hop dong BCC cho tram co ownership_type = BCC!';
  END IF;

  SELECT company_id INTO v_partner_company
    FROM public.partners
   WHERE id = NEW.partner_id;

  IF NOT FOUND OR v_partner_company <> NEW.company_id THEN
    RAISE EXCEPTION 'CROSS_TENANT_PARTNER_DENIED: Doi tac BCC khong thuoc cung cong ty!';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bcc_contracts_require_bcc_station ON public.bcc_contracts;
CREATE TRIGGER trg_bcc_contracts_require_bcc_station
BEFORE INSERT OR UPDATE ON public.bcc_contracts
FOR EACH ROW EXECUTE FUNCTION public.validate_bcc_contract_refs();

-- Bang bac san luong lit (x lit * y dong/lit)
CREATE TABLE IF NOT EXISTS public.bcc_volume_tiers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  contract_id UUID NOT NULL,
  purpose_type VARCHAR(24) NOT NULL DEFAULT 'ALL'
    CHECK (purpose_type IN ('ALL', 'RETAIL', 'B2B', 'INTERNAL', 'WHOLESALE', 'OTHER')),
  purpose_label TEXT,
  fuel_category_id UUID NULL REFERENCES public.fuel_categories(id) ON DELETE RESTRICT,
  tier_order SMALLINT NOT NULL DEFAULT 1 CHECK (tier_order >= 1),
  min_liters NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (min_liters >= 0),
  max_liters NUMERIC(18,3) NULL CHECK (max_liters IS NULL OR max_liters > min_liters),
  rate_vnd_per_liter NUMERIC(12,2) NOT NULL CHECK (rate_vnd_per_liter >= 0),
  note TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_bcc_tiers_contract
    FOREIGN KEY (company_id, contract_id)
    REFERENCES public.bcc_contracts (company_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_bcc_volume_tiers_contract_group
  ON public.bcc_volume_tiers (contract_id, purpose_type, fuel_category_id, tier_order);

-- Trigger chong chong lan bac san luong theo quy uoc khoang nua mo [min_liters, max_liters)
CREATE OR REPLACE FUNCTION public.validate_bcc_volume_tier_no_overlap()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_fc_company UUID;
  v_conflict RECORD;
BEGIN
  IF NEW.fuel_category_id IS NOT NULL THEN
    SELECT company_id INTO v_fc_company
      FROM public.fuel_categories
     WHERE id = NEW.fuel_category_id;
    IF NOT FOUND OR v_fc_company <> NEW.company_id THEN
      RAISE EXCEPTION 'CROSS_TENANT_FUEL_DENIED: Mat hang khong thuoc cung cong ty!';
    END IF;
  END IF;

  IF NEW.is_active IS TRUE THEN
    -- Khoa advisory theo contract de tranh race condition khi nhap dong thoi
    PERFORM pg_advisory_xact_lock(hashtext('bcc_tier_overlap:' || NEW.contract_id::TEXT));

    SELECT id, min_liters, max_liters
      INTO v_conflict
      FROM public.bcc_volume_tiers t
     WHERE t.contract_id = NEW.contract_id
       AND t.purpose_type = NEW.purpose_type
       AND COALESCE(t.fuel_category_id, '00000000-0000-0000-0000-000000000000'::UUID)
         = COALESCE(NEW.fuel_category_id, '00000000-0000-0000-0000-000000000000'::UUID)
       AND t.is_active = TRUE
       AND (NEW.id IS NULL OR t.id <> NEW.id)
       -- Quy uoc khoang nua mo [min, max): chong lan khi a_min < b_max AND b_min < a_max
       AND (NEW.max_liters IS NULL OR t.min_liters < NEW.max_liters)
       AND (t.max_liters IS NULL OR NEW.min_liters < t.max_liters)
     LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'BCC_TIER_OVERLAP: Khoang san luong [%, %) bi chong lan voi bac da ton tai [%, %)!',
        NEW.min_liters,
        COALESCE(NEW.max_liters::TEXT, '∞'),
        v_conflict.min_liters,
        COALESCE(v_conflict.max_liters::TEXT, '∞');
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bcc_volume_tiers_no_overlap ON public.bcc_volume_tiers;
CREATE TRIGGER trg_bcc_volume_tiers_no_overlap
BEFORE INSERT OR UPDATE ON public.bcc_volume_tiers
FOR EACH ROW EXECUTE FUNCTION public.validate_bcc_volume_tier_no_overlap();

-- =============================================================================
-- 4. CHUAN HOA public.tanks, public.tank_calibration_charts & public.tank_losses
-- =============================================================================

-- 4.1 public.tanks: bo sung allowed_loss_percent (cho phep 0), UNIQUE (company_id, station_id, id) & go CHECK >= 0 tren current_book_liters
ALTER TABLE public.tanks
  ADD COLUMN IF NOT EXISTS allowed_loss_percent NUMERIC(8,4) NOT NULL DEFAULT 0.12
    CHECK (allowed_loss_percent >= 0 AND allowed_loss_percent <= 10);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'public.tanks'::regclass
       AND conname = 'uq_tanks_company_station_id'
  ) THEN
    ALTER TABLE public.tanks
      ADD CONSTRAINT uq_tanks_company_station_id UNIQUE (company_id, station_id, id);
  END IF;
END $$;

-- Go an toan constraint current_book_liters >= 0 bang cach tra pg_constraint (khong doan ten)
DO $$
DECLARE
  v_con RECORD;
BEGIN
  FOR v_con IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.tanks'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%current_book_liters%'
  LOOP
    EXECUTE format('ALTER TABLE public.tanks DROP CONSTRAINT IF EXISTS %I;', v_con.conname);
  END LOOP;
END $$;

-- 4.2 Tao moi public.pump_nozzles (dat truoc trigger khoa tanks de trigger tham chieu bang hop le)
CREATE TABLE IF NOT EXISTS public.pump_nozzles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NOT NULL,
  tank_id UUID NOT NULL,
  pump_code VARCHAR(32) NOT NULL,
  nozzle_code VARCHAR(32) NOT NULL,
  nozzle_name TEXT NOT NULL,
  is_internal BOOLEAN NOT NULL DEFAULT FALSE,
  initial_elec_meter NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (initial_elec_meter >= 0),
  initial_mech_meter NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (initial_mech_meter >= 0),
  meter_max_value NUMERIC(18,3) NOT NULL DEFAULT 999999.999 CHECK (meter_max_value > 0),
  sort_order SMALLINT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, station_id, nozzle_code),
  CONSTRAINT fk_pump_nozzles_tank_same_station
    FOREIGN KEY (company_id, station_id, tank_id)
    REFERENCES public.tanks (company_id, station_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_pump_nozzles_company_station_sort
  ON public.pump_nozzles (company_id, station_id, is_active, sort_order);

CREATE INDEX IF NOT EXISTS idx_pump_nozzles_tank
  ON public.pump_nozzles (tank_id);

-- 4.3 Trigger trg_tanks_validate_and_lock: kiem tra company_id, dong bo item_code & chan doi station/fuel khi bon da co voi hoac do bon
CREATE OR REPLACE FUNCTION public.validate_and_lock_tank_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_st_company UUID;
  v_fc RECORD;
BEGIN
  SELECT company_id INTO v_st_company
    FROM public.stations
   WHERE id = NEW.station_id;

  IF NOT FOUND OR v_st_company <> NEW.company_id THEN
    RAISE EXCEPTION 'CROSS_TENANT_STATION_DENIED: Tram cua bon chua khong thuoc cung cong ty!';
  END IF;

  IF NEW.fuel_category_id IS NOT NULL THEN
    SELECT id, company_id, item_code INTO v_fc
      FROM public.fuel_categories
     WHERE id = NEW.fuel_category_id;

    IF NOT FOUND OR v_fc.company_id <> NEW.company_id THEN
      RAISE EXCEPTION 'CROSS_TENANT_FUEL_DENIED: Mat hang cua bon chua khong thuoc cung cong ty!';
    END IF;
    -- Dong bo item_code theo fuel_categories de khong lech DO_0001S vs DO-0001S
    NEW.item_code := v_fc.item_code;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.station_id IS DISTINCT FROM OLD.station_id
       OR NEW.fuel_category_id IS DISTINCT FROM OLD.fuel_category_id THEN
      IF EXISTS (SELECT 1 FROM public.pump_nozzles WHERE tank_id = OLD.id)
         OR EXISTS (SELECT 1 FROM public.tank_losses WHERE tank_id = OLD.id) THEN
        RAISE EXCEPTION 'TANK_IN_USE_LOCKED: Khong duoc doi tram hoac mat hang cua bon % vi da gan voi bom hoac phat sinh do bon!', OLD.tank_code;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tanks_validate_and_lock ON public.tanks;
CREATE TRIGGER trg_tanks_validate_and_lock
BEFORE INSERT OR UPDATE ON public.tanks
FOR EACH ROW EXECUTE FUNCTION public.validate_and_lock_tank_changes();

-- 4.4 Trigger chong cheo station_id giua tank_calibration_charts va tanks
CREATE OR REPLACE FUNCTION public.validate_tank_chart_matches_tank_station()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM public.tanks t
     WHERE t.id = NEW.tank_id
       AND t.company_id = NEW.company_id
       AND t.station_id = NEW.station_id
  ) THEN
    RAISE EXCEPTION 'TANK_CHART_STATION_MISMATCH: Moc Barem khong khop (company_id, station_id) voi bon chua tuong ung!';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tank_charts_match_tank_station ON public.tank_calibration_charts;
CREATE TRIGGER trg_tank_charts_match_tank_station
BEFORE INSERT OR UPDATE ON public.tank_calibration_charts
FOR EACH ROW EXECUTE FUNCTION public.validate_tank_chart_matches_tank_station();

-- 4.5 Bo sung cot do thuoc nullable tren public.tank_losses
ALTER TABLE public.tank_losses
  ADD COLUMN IF NOT EXISTS dip_value NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS dip_unit VARCHAR(10) CHECK (dip_unit IS NULL OR dip_unit IN ('MM', 'CM')),
  ADD COLUMN IF NOT EXISTS note TEXT;

-- Triggers updated_at cho cac bang moi
DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['bcc_contracts', 'bcc_volume_tiers', 'pump_nozzles']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I;', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_column();',
      t, t
    );
  END LOOP;
END $$;

-- =============================================================================
-- 5. BAO MAT RLS (ENABLE + FORCE), QUYEN & CHONG XOA CUNG
-- =============================================================================

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'stations',
    'bcc_contracts',
    'bcc_volume_tiers',
    'tanks',
    'tank_calibration_charts',
    'tank_losses',
    'pump_nozzles'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon;', t);
  END LOOP;
END $$;

-- Chan DELETE cung tu client tren 4 bang danh muc ha tang (bat buoc dung is_active = FALSE)
REVOKE DELETE, TRUNCATE ON TABLE public.stations, public.bcc_contracts, public.tanks, public.pump_nozzles FROM authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.stations, public.bcc_contracts, public.tanks, public.pump_nozzles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.bcc_volume_tiers, public.tank_calibration_charts TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.tank_losses TO authenticated;

-- 5.1 stations
DROP POLICY IF EXISTS stations_select ON public.stations;
DROP POLICY IF EXISTS stations_write_admin ON public.stations;
DROP POLICY IF EXISTS stations_insert_admin ON public.stations;
DROP POLICY IF EXISTS stations_update_admin ON public.stations;

CREATE POLICY stations_select ON public.stations
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY stations_insert_admin ON public.stations
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY stations_update_admin ON public.stations
FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 5.2 bcc_contracts (STATION_MGR chi xem tram minh duoc gan; SALES bi chan)
DROP POLICY IF EXISTS bcc_contracts_select_scoped ON public.bcc_contracts;
DROP POLICY IF EXISTS bcc_contracts_insert_admin ON public.bcc_contracts;
DROP POLICY IF EXISTS bcc_contracts_update_admin ON public.bcc_contracts;

CREATE POLICY bcc_contracts_select_scoped ON public.bcc_contracts
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY bcc_contracts_insert_admin ON public.bcc_contracts
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY bcc_contracts_update_admin ON public.bcc_contracts
FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 5.3 bcc_volume_tiers (fail-closed theo quyen xem bcc_contracts cha)
DROP POLICY IF EXISTS bcc_tiers_select_scoped ON public.bcc_volume_tiers;
DROP POLICY IF EXISTS bcc_tiers_insert_admin ON public.bcc_volume_tiers;
DROP POLICY IF EXISTS bcc_tiers_update_admin ON public.bcc_volume_tiers;
DROP POLICY IF EXISTS bcc_tiers_delete_admin ON public.bcc_volume_tiers;

CREATE POLICY bcc_tiers_select_scoped ON public.bcc_volume_tiers
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND EXISTS (
        SELECT 1
          FROM public.bcc_contracts bc
         WHERE bc.id = contract_id
           AND bc.company_id = public.current_user_company_id()
           AND bc.station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
      )
    )
  )
);

CREATE POLICY bcc_tiers_insert_admin ON public.bcc_volume_tiers
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY bcc_tiers_update_admin ON public.bcc_volume_tiers
FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY bcc_tiers_delete_admin ON public.bcc_volume_tiers
FOR DELETE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 5.4 tanks (fail-closed theo allowed_station_ids, khong cho DELETE cung)
DROP POLICY IF EXISTS tanks_select ON public.tanks;
DROP POLICY IF EXISTS tanks_write ON public.tanks;
DROP POLICY IF EXISTS tanks_insert_admin ON public.tanks;
DROP POLICY IF EXISTS tanks_update_admin ON public.tanks;

CREATE POLICY tanks_select ON public.tanks
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY tanks_insert_admin ON public.tanks
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY tanks_update_admin ON public.tanks
FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 5.5 tank_calibration_charts
DROP POLICY IF EXISTS tank_charts_select ON public.tank_calibration_charts;
DROP POLICY IF EXISTS tank_charts_write_admin ON public.tank_calibration_charts;
DROP POLICY IF EXISTS tank_charts_insert_admin ON public.tank_calibration_charts;
DROP POLICY IF EXISTS tank_charts_update_admin ON public.tank_calibration_charts;
DROP POLICY IF EXISTS tank_charts_delete_admin ON public.tank_calibration_charts;

CREATE POLICY tank_charts_select ON public.tank_calibration_charts
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY tank_charts_insert_admin ON public.tank_calibration_charts
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY tank_charts_update_admin ON public.tank_calibration_charts
FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY tank_charts_delete_admin ON public.tank_calibration_charts
FOR DELETE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 5.6 tank_losses: bo sung policy UPDATE chi cho DIRECTOR/ACCOUNTANT cung company_id
DROP POLICY IF EXISTS tank_losses_update_admin ON public.tank_losses;
CREATE POLICY tank_losses_update_admin ON public.tank_losses
FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 5.7 pump_nozzles (fail-closed theo allowed_station_ids, khong cho DELETE cung)
DROP POLICY IF EXISTS pump_nozzles_select_scoped ON public.pump_nozzles;
DROP POLICY IF EXISTS pump_nozzles_insert_admin ON public.pump_nozzles;
DROP POLICY IF EXISTS pump_nozzles_update_admin ON public.pump_nozzles;

CREATE POLICY pump_nozzles_select_scoped ON public.pump_nozzles
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY pump_nozzles_insert_admin ON public.pump_nozzles
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY pump_nozzles_update_admin ON public.pump_nozzles
FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- =============================================================================
-- 6. BAT SUPABASE REALTIME PUBLICATION AN TOAN CHO 6 BANG HA TANG TRAM
-- =============================================================================

DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_tbl IN ARRAY ARRAY[
      'stations',
      'bcc_contracts',
      'bcc_volume_tiers',
      'tanks',
      'tank_calibration_charts',
      'pump_nozzles'
    ]
    LOOP
      IF NOT EXISTS (
        SELECT 1
          FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime'
           AND schemaname = 'public'
           AND tablename = v_tbl
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I;', v_tbl);
      END IF;
    END LOOP;
  END IF;
END $$;
