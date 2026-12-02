-- =============================================================================
-- MIGRATION 006: DIEU HANH GIA BAN LE (PRICE ADJUSTMENTS) + STORAGE BUCKET
-- Single Source of Truth tren Supabase PostgreSQL + Private Storage 'price-notices'
-- Tuan thu: ENABLE + FORCE RLS, da cong ty, fail-closed da tram, cam Base64.
-- =============================================================================

-- =============================================================================
-- 1. CAC BANG CHUAN HOA (3NF)
-- =============================================================================

-- 1.1 Dau muc ky dieu hanh gia ban le
CREATE TABLE IF NOT EXISTS public.price_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  decision_no VARCHAR(40) NOT NULL,
  bct_dispatch_no VARCHAR(80) NOT NULL,
  bct_dispatch_date DATE NOT NULL,
  effective_date DATE NOT NULL,
  effective_time TIME NOT NULL DEFAULT TIME '15:00:00',
  effective_at TIMESTAMPTZ NOT NULL,
  recipient_text TEXT NOT NULL DEFAULT 'Quý Khách Hàng; Quý Đối Tác & Các Cửa Hàng Trực Thuộc',
  source_method VARCHAR(32) NOT NULL DEFAULT 'MANUAL'
    CHECK (source_method IN ('MANUAL', 'OCR_IMAGE', 'OCR_PDF', 'ONLINE_SYNC', 'TEXT_PARSE', 'TEXT_PARSE_AI')),
  status VARCHAR(20) NOT NULL DEFAULT 'PUBLISHED'
    CHECK (status IN ('DRAFT', 'PUBLISHED', 'VOIDED')),
  notice_file_path TEXT NULL
    CHECK (notice_file_path IS NULL OR (notice_file_path NOT ILIKE 'data:%' AND notice_file_path NOT LIKE '%..%')),
  notice_file_name TEXT NULL,
  notice_file_mime VARCHAR(80) NULL,
  notice_file_size INT NULL CHECK (notice_file_size IS NULL OR notice_file_size > 0),
  published_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  published_by_name TEXT NOT NULL DEFAULT '',
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  voided_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  voided_at TIMESTAMPTZ NULL,
  void_reason TEXT NULL,
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, decision_no),
  CHECK (
    status <> 'VOIDED'
    OR (voided_at IS NOT NULL AND TRIM(COALESCE(void_reason, '')) <> '')
  )
);

-- Chong ban hanh trung 2 ky gia dang hieu luc tai cung mot moc thoi diem trong cong ty
CREATE UNIQUE INDEX IF NOT EXISTS uq_price_adjustments_company_effective_published
  ON public.price_adjustments (company_id, effective_at)
  WHERE status = 'PUBLISHED';

CREATE INDEX IF NOT EXISTS idx_price_adjustments_company_status_eff
  ON public.price_adjustments (company_id, status, effective_at DESC);

-- 1.2 Chi tiet gia theo mat hang & Vung 1 / Vung 2
CREATE TABLE IF NOT EXISTS public.price_adjustment_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  adjustment_id UUID NOT NULL REFERENCES public.price_adjustments(id) ON DELETE CASCADE,
  fuel_category_id UUID NULL REFERENCES public.fuel_categories(id) ON DELETE SET NULL,
  item_code VARCHAR(40) NOT NULL,
  item_name TEXT NOT NULL,
  zone1_old NUMERIC(12,0) NOT NULL DEFAULT 0 CHECK (zone1_old >= 0),
  zone1_new NUMERIC(12,0) NOT NULL CHECK (zone1_new > 0 AND zone1_new <= 200000),
  zone1_diff NUMERIC(12,0) NOT NULL DEFAULT 0,
  zone2_old NUMERIC(12,0) NOT NULL DEFAULT 0 CHECK (zone2_old >= 0),
  zone2_new NUMERIC(12,0) NOT NULL CHECK (zone2_new > 0 AND zone2_new <= 200000),
  zone2_diff NUMERIC(12,0) NOT NULL DEFAULT 0,
  sort_order SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (adjustment_id, item_code)
);

CREATE INDEX IF NOT EXISTS idx_price_adj_items_adj_sort
  ON public.price_adjustment_items (adjustment_id, sort_order);

CREATE INDEX IF NOT EXISTS idx_price_adj_items_company
  ON public.price_adjustment_items (company_id);

-- 1.3 Tien do xac nhan doi gia tru bom theo tung tram
CREATE TABLE IF NOT EXISTS public.price_adjustment_station_acks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  adjustment_id UUID NOT NULL REFERENCES public.price_adjustments(id) ON DELETE CASCADE,
  station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE RESTRICT,
  station_code VARCHAR(32) NOT NULL,
  station_name TEXT NOT NULL,
  region_zone SMALLINT NOT NULL DEFAULT 1 CHECK (region_zone IN (1, 2)),
  acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  acknowledged_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  acknowledged_by_name TEXT NULL,
  acknowledged_at TIMESTAMPTZ NULL,
  pump_photo_path TEXT NULL
    CHECK (pump_photo_path IS NULL OR (pump_photo_path NOT ILIKE 'data:%' AND pump_photo_path NOT LIKE '%..%')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (adjustment_id, station_id)
);

CREATE INDEX IF NOT EXISTS idx_price_adj_acks_adj_station
  ON public.price_adjustment_station_acks (adjustment_id, station_id);

CREATE INDEX IF NOT EXISTS idx_price_adj_acks_company_station
  ON public.price_adjustment_station_acks (company_id, station_id);

-- =============================================================================
-- 2. TRIGGERS CAP NHAT updated_at & CHAN XOA CUNG KY DA BAN HANH
-- =============================================================================

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'price_adjustments',
    'price_adjustment_items',
    'price_adjustment_station_acks'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I;', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_column();',
      t, t
    );
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.prevent_hard_delete_published_price_adjustment()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD.status IN ('PUBLISHED', 'VOIDED') THEN
    RAISE EXCEPTION 'PUBLISHED_PRICE_IMMUTABLE: Khong duoc xoa cung ky dieu hanh gia % (trang thai %). Hay dung void_price_adjustment_rpc de thu hoi!',
      OLD.decision_no, OLD.status;
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_price_adjustments_no_hard_delete ON public.price_adjustments;
CREATE TRIGGER trg_price_adjustments_no_hard_delete
BEFORE DELETE ON public.price_adjustments
FOR EACH ROW EXECUTE FUNCTION public.prevent_hard_delete_published_price_adjustment();

-- =============================================================================
-- 3. 3 ATOMIC RPC (SECURITY DEFINER)
-- =============================================================================

-- 3.1 Ban hanh ky dieu hanh gia nguyen tu
CREATE OR REPLACE FUNCTION public.publish_price_adjustment_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_company_id UUID;
  v_idem_key TEXT;
  v_existing RECORD;
  v_bct_no TEXT;
  v_bct_date DATE;
  v_eff_date DATE;
  v_eff_time TIME;
  v_eff_at TIMESTAMPTZ;
  v_recipient TEXT;
  v_source_method TEXT;
  v_notice_path TEXT;
  v_notice_name TEXT;
  v_notice_mime TEXT;
  v_notice_size INT;
  v_yymm TEXT;
  v_decision_no TEXT;
  v_max_seq INT;
  v_adj_id UUID;
  v_items JSONB;
  v_item JSONB;
  v_idx SMALLINT := 0;
  v_item_code TEXT;
  v_item_name TEXT;
  v_z1_old NUMERIC(12,0);
  v_z1_new NUMERIC(12,0);
  v_z1_diff NUMERIC(12,0);
  v_z2_old NUMERIC(12,0);
  v_z2_new NUMERIC(12,0);
  v_z2_diff NUMERIC(12,0);
  v_fuel_cat_id UUID;
  v_canonical_cat_code TEXT;
  v_synced_catalog BOOLEAN := FALSE;
  v_ack_count INT := 0;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc ban hanh ky dieu hanh gia!';
  END IF;

  v_company_id := v_profile.company_id;
  v_idem_key := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');

  -- Idempotency check chong bam dup
  IF v_idem_key IS NOT NULL THEN
    SELECT id, decision_no, status, effective_at INTO v_existing
      FROM public.price_adjustments
     WHERE company_id = v_company_id
       AND idempotency_key = v_idem_key
     LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'ok', TRUE,
        'idempotent', TRUE,
        'adjustment_id', v_existing.id,
        'decision_no', v_existing.decision_no,
        'status', v_existing.status,
        'effective_at', v_existing.effective_at
      );
    END IF;
  END IF;

  v_bct_no := TRIM(COALESCE(p_payload->>'bct_dispatch_no', p_payload->>'dispatchNumber', ''));
  IF v_bct_no = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Thieu so cong van dieu hanh gia (bct_dispatch_no)!';
  END IF;

  v_eff_date := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'effective_date', p_payload->>'effectiveDate', '')), '')::DATE,
    (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE
  );
  v_bct_date := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'bct_dispatch_date', '')), '')::DATE,
    v_eff_date
  );
  v_eff_time := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'effective_time', p_payload->>'effectiveTime', '')), '')::TIME,
    TIME '15:00:00'
  );
  v_eff_at := ((v_eff_date::TEXT || ' ' || v_eff_time::TEXT)::TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh');

  v_recipient := COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'recipient_text', '')), ''),
    'Quý Khách Hàng; Quý Đối Tác & Các Cửa Hàng Trực Thuộc'
  );
  v_source_method := UPPER(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'source_method', '')), ''), 'MANUAL'));
  IF v_source_method NOT IN ('MANUAL', 'OCR_IMAGE', 'OCR_PDF', 'ONLINE_SYNC', 'TEXT_PARSE', 'TEXT_PARSE_AI') THEN
    v_source_method := 'MANUAL';
  END IF;

  v_notice_path := NULLIF(TRIM(COALESCE(p_payload->>'notice_file_path', '')), '');
  v_notice_name := NULLIF(TRIM(COALESCE(p_payload->>'notice_file_name', '')), '');
  v_notice_mime := NULLIF(TRIM(COALESCE(p_payload->>'notice_file_mime', '')), '');
  v_notice_size := NULLIF(TRIM(COALESCE(p_payload->>'notice_file_size', '')), '')::INT;

  IF v_notice_path IS NOT NULL THEN
    IF v_notice_path ILIKE 'data:%' THEN
      RAISE EXCEPTION 'BASE64_FORBIDDEN: Cam luu file cong van dang base64 vao Database!';
    END IF;
    IF v_notice_path LIKE '%..%' OR v_notice_path NOT LIKE (v_company_id::TEXT || '/dispatches/%') THEN
      RAISE EXCEPTION 'INVALID_STORAGE_PATH: Duong dan file cong van phai thuoc thu muc %/dispatches/...!', v_company_id::TEXT;
    END IF;
  END IF;

  v_items := p_payload->'items';
  IF v_items IS NULL OR jsonb_typeof(v_items) <> 'array' OR jsonb_array_length(v_items) = 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Danh sach mat hang gia ban le (items) khong duoc rong!';
  END IF;

  -- Khoa advisory theo company + YYMM de sinh so QDDG-YYMM-XX don dieu khong race condition
  v_yymm := TO_CHAR(v_eff_date, 'YYMM');
  PERFORM pg_advisory_xact_lock(hashtext('price_adj_seq:' || v_company_id::TEXT || ':' || v_yymm));

  v_decision_no := NULLIF(TRIM(COALESCE(p_payload->>'decision_no', '')), '');
  IF v_decision_no IS NULL THEN
    SELECT COALESCE(
      MAX(
        CASE
          WHEN decision_no ~ ('^QĐDG-' || v_yymm || '-[0-9]+$')
          THEN SUBSTRING(decision_no FROM '([0-9]+)$')::INT
          ELSE 0
        END
      ),
      0
    )
    INTO v_max_seq
    FROM public.price_adjustments
    WHERE company_id = v_company_id
      AND decision_no LIKE ('QĐDG-' || v_yymm || '-%');

    v_decision_no := 'QĐDG-' || v_yymm || '-' || LPAD((v_max_seq + 1)::TEXT, 2, '0');
  END IF;

  INSERT INTO public.price_adjustments (
    company_id,
    decision_no,
    bct_dispatch_no,
    bct_dispatch_date,
    effective_date,
    effective_time,
    effective_at,
    recipient_text,
    source_method,
    status,
    notice_file_path,
    notice_file_name,
    notice_file_mime,
    notice_file_size,
    published_by,
    published_by_name,
    published_at,
    idempotency_key
  )
  VALUES (
    v_company_id,
    v_decision_no,
    v_bct_no,
    v_bct_date,
    v_eff_date,
    v_eff_time,
    v_eff_at,
    v_recipient,
    v_source_method,
    'PUBLISHED',
    v_notice_path,
    v_notice_name,
    v_notice_mime,
    v_notice_size,
    v_uid,
    COALESCE(NULLIF(TRIM(v_profile.full_name), ''), v_role),
    NOW(),
    v_idem_key
  )
  RETURNING id INTO v_adj_id;

  -- Chen chi tiet gia mat hang va chi dong bo fuel_categories khi effective_at <= NOW()
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
  LOOP
    v_idx := v_idx + 1;
    v_item_code := UPPER(TRIM(COALESCE(v_item->>'item_code', '')));
    v_item_name := TRIM(COALESCE(v_item->>'item_name', v_item_code));
    IF v_item_code = '' THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Dong mat hang thu % thieu item_code!', v_idx;
    END IF;

    v_z1_new := ROUND(COALESCE(NULLIF(TRIM(COALESCE(v_item->>'zone1_new', v_item->>'region1', '')), '')::NUMERIC, 0));
    IF v_z1_new <= 0 OR v_z1_new > 200000 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Don gia Vung 1 cua % phai > 0 va <= 200.000 d/lit!', v_item_code;
    END IF;

    v_z2_new := ROUND(
      COALESCE(
        NULLIF(TRIM(COALESCE(v_item->>'zone2_new', v_item->>'region2', '')), '')::NUMERIC,
        ROUND((v_z1_new * 1.02) / 10.0) * 10
      )
    );
    IF v_z2_new <= 0 OR v_z2_new > 200000 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Don gia Vung 2 cua % phai > 0 va <= 200.000 d/lit!', v_item_code;
    END IF;

    v_z1_old := GREATEST(0, ROUND(COALESCE(NULLIF(TRIM(COALESCE(v_item->>'zone1_old', v_item->>'oldRegion1', '')), '')::NUMERIC, 0)));
    v_z2_old := GREATEST(0, ROUND(COALESCE(NULLIF(TRIM(COALESCE(v_item->>'zone2_old', '')), '')::NUMERIC, 0)));

    v_z1_diff := ROUND(
      COALESCE(
        NULLIF(TRIM(COALESCE(v_item->>'zone1_diff', v_item->>'deltaRegion1', '')), '')::NUMERIC,
        CASE WHEN v_z1_old > 0 THEN v_z1_new - v_z1_old ELSE 0 END
      )
    );
    v_z2_diff := ROUND(
      COALESCE(
        NULLIF(TRIM(COALESCE(v_item->>'zone2_diff', '')), '')::NUMERIC,
        CASE WHEN v_z2_old > 0 THEN v_z2_new - v_z2_old ELSE 0 END
      )
    );

    -- Anh xa sang item_code cua fuel_categories (ho tro ca RON95-E10-M3 lan RON95_III)
    v_canonical_cat_code := CASE
      WHEN v_item_code LIKE '%RON95%' THEN 'RON95_III'
      WHEN v_item_code LIKE '%RON92%' OR v_item_code LIKE '%E5%' THEN 'E5_RON92'
      WHEN v_item_code LIKE '%0001S%' THEN 'DO_0001S'
      WHEN v_item_code LIKE '%005S%' THEN 'DO_005S'
      ELSE v_item_code
    END;

    SELECT id INTO v_fuel_cat_id
      FROM public.fuel_categories
     WHERE company_id = v_company_id
       AND (UPPER(item_code) = v_item_code OR UPPER(item_code) = v_canonical_cat_code)
     ORDER BY (UPPER(item_code) = v_item_code) DESC
     LIMIT 1;

    INSERT INTO public.price_adjustment_items (
      company_id,
      adjustment_id,
      fuel_category_id,
      item_code,
      item_name,
      zone1_old,
      zone1_new,
      zone1_diff,
      zone2_old,
      zone2_new,
      zone2_diff,
      sort_order
    )
    VALUES (
      v_company_id,
      v_adj_id,
      v_fuel_cat_id,
      v_item_code,
      v_item_name,
      v_z1_old,
      v_z1_new,
      v_z1_diff,
      v_z2_old,
      v_z2_new,
      v_z2_diff,
      v_idx
    );

    -- Chi cap nhat gia hien hanh vao fuel_categories khi ky gia da den gio hieu luc (effective_at <= NOW())
    IF v_eff_at <= NOW() AND v_fuel_cat_id IS NOT NULL THEN
      UPDATE public.fuel_categories
         SET retail_price_zone1 = v_z1_new,
             retail_price_zone2 = v_z2_new,
             version = version + 1
       WHERE id = v_fuel_cat_id
         AND company_id = v_company_id;
      v_synced_catalog := TRUE;
    END IF;
  END LOOP;

  -- Tu dong khoi tao dong xac nhan doi gia cho toan bo tram dang hoat dong cua cong ty
  INSERT INTO public.price_adjustment_station_acks (
    company_id,
    adjustment_id,
    station_id,
    station_code,
    station_name,
    region_zone,
    acknowledged
  )
  SELECT
    v_company_id,
    v_adj_id,
    s.id,
    s.station_code,
    s.station_name,
    s.region_zone,
    FALSE
  FROM public.stations s
  WHERE s.company_id = v_company_id
    AND s.is_active = TRUE
  ORDER BY s.station_code ASC;

  GET DIAGNOSTICS v_ack_count = ROW_COUNT;

  -- Ghi audit_logs trong cung transaction
  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status, note
  )
  VALUES (
    v_company_id,
    NULL,
    v_uid,
    v_role,
    v_profile.full_name,
    'PUBLISH_PRICE_DECISION',
    'price_adjustments',
    v_adj_id::TEXT,
    jsonb_build_object(
      'decision_no', v_decision_no,
      'bct_dispatch_no', v_bct_no,
      'effective_at', v_eff_at,
      'source_method', v_source_method,
      'notice_file_path', v_notice_path,
      'stations_initialized', v_ack_count,
      'fuel_categories_synced', v_synced_catalog
    ),
    'SUCCESS',
    'Ban hanh Quyet dinh dieu chinh gia ' || v_decision_no || ' (CV ' || v_bct_no || ')'
  );

  RETURN jsonb_build_object(
    'ok', TRUE,
    'idempotent', FALSE,
    'adjustment_id', v_adj_id,
    'decision_no', v_decision_no,
    'status', 'PUBLISHED',
    'effective_at', v_eff_at,
    'stations_initialized', v_ack_count,
    'fuel_categories_synced', v_synced_catalog
  );
END;
$$;

-- 3.2 Xac nhan doi gia tru bom tai tram (chong cheo file & fail-closed tram)
CREATE OR REPLACE FUNCTION public.acknowledge_price_adjustment_rpc(
  p_adjustment_id UUID,
  p_station_id UUID,
  p_pump_photo_path TEXT DEFAULT NULL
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
  v_company_id UUID;
  v_adj RECORD;
  v_ack RECORD;
  v_clean_path TEXT;
  v_expected_prefix TEXT;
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
  v_company_id := v_profile.company_id;

  IF v_role NOT IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Vai tro % khong duoc xac nhan doi gia tru bom!', v_role;
  END IF;

  IF v_role = 'STATION_MGR' THEN
    IF NOT (p_station_id = ANY(COALESCE(v_profile.allowed_station_ids, '{}'::UUID[]))) THEN
      RAISE EXCEPTION 'STATION_SCOPE_DENIED: Ban khong duoc phan quyen xac nhan doi gia cho tram nay!';
    END IF;
  END IF;

  SELECT * INTO v_adj
    FROM public.price_adjustments
   WHERE id = p_adjustment_id
     AND company_id = v_company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay ky dieu hanh gia thuoc cong ty hien tai!';
  END IF;
  IF v_adj.status <> 'PUBLISHED' THEN
    RAISE EXCEPTION 'INVALID_STATUS: Ky dieu hanh gia % dang o trang thai %, khong the xac nhan!', v_adj.decision_no, v_adj.status;
  END IF;

  v_clean_path := NULLIF(TRIM(COALESCE(p_pump_photo_path, '')), '');
  IF v_clean_path IS NOT NULL THEN
    IF v_clean_path ILIKE 'data:%' THEN
      RAISE EXCEPTION 'BASE64_FORBIDDEN: Cam luu anh tru bom dang base64 vao Database!';
    END IF;
    v_expected_prefix := v_company_id::TEXT || '/stations/' || p_station_id::TEXT || '/';
    IF v_clean_path LIKE '%..%' OR LEFT(v_clean_path, LENGTH(v_expected_prefix)) <> v_expected_prefix THEN
      RAISE EXCEPTION 'CROSS_STATION_FILE_DENIED: Duong dan anh tru bom phai co tien to %!', v_expected_prefix;
    END IF;
  END IF;

  UPDATE public.price_adjustment_station_acks
     SET acknowledged = TRUE,
         acknowledged_by = v_uid,
         acknowledged_by_name = COALESCE(NULLIF(TRIM(v_profile.full_name), ''), v_role),
         acknowledged_at = NOW(),
         pump_photo_path = COALESCE(v_clean_path, pump_photo_path)
   WHERE adjustment_id = p_adjustment_id
     AND station_id = p_station_id
     AND company_id = v_company_id
  RETURNING * INTO v_ack;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay ban ghi tram % trong ky dieu hanh gia %!', p_station_id, v_adj.decision_no;
  END IF;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, after_data, status, note
  )
  VALUES (
    v_company_id,
    p_station_id,
    v_uid,
    v_role,
    v_profile.full_name,
    'ACKNOWLEDGE_PRICE_CHANGE',
    'price_adjustment_station_acks',
    v_ack.id::TEXT,
    jsonb_build_object(
      'adjustment_id', p_adjustment_id,
      'decision_no', v_adj.decision_no,
      'station_code', v_ack.station_code,
      'acknowledged_at', v_ack.acknowledged_at,
      'pump_photo_path', v_ack.pump_photo_path
    ),
    'SUCCESS',
    'Xac nhan doi gia tru bom tai ' || v_ack.station_name || ' (' || v_adj.decision_no || ')'
  );

  RETURN jsonb_build_object(
    'ok', TRUE,
    'ack_id', v_ack.id,
    'decision_no', v_adj.decision_no,
    'station_id', p_station_id,
    'station_name', v_ack.station_name,
    'acknowledged_at', v_ack.acknowledged_at,
    'pump_photo_path', v_ack.pump_photo_path
  );
END;
$$;

-- 3.3 Thu hoi ky dieu hanh gia (VOIDED - giu vet kiem toan, chan neu da phat sinh chot ca)
CREATE OR REPLACE FUNCTION public.void_price_adjustment_rpc(
  p_adjustment_id UUID,
  p_reason TEXT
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
  v_company_id UUID;
  v_clean_reason TEXT;
  v_adj RECORD;
  v_eff_vn_date DATE;
  v_shift_count INT := 0;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc thu hoi ky dieu hanh gia!';
  END IF;

  v_clean_reason := TRIM(COALESCE(p_reason, ''));
  IF v_clean_reason = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Bat buoc nhap ly do thu hoi ky dieu hanh gia (p_reason)!';
  END IF;

  v_company_id := v_profile.company_id;

  SELECT * INTO v_adj
    FROM public.price_adjustments
   WHERE id = p_adjustment_id
     AND company_id = v_company_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Khong tim thay ky dieu hanh gia thuoc cong ty hien tai!';
  END IF;

  IF v_adj.status = 'VOIDED' THEN
    RAISE EXCEPTION 'ALREADY_VOIDED: Ky dieu hanh gia % da bi thu hoi truoc do!', v_adj.decision_no;
  END IF;

  -- Kiem tra shift_logs (cac cot thuc te: company_id, shift_date DATE, created_at TIMESTAMPTZ)
  v_eff_vn_date := (v_adj.effective_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE;
  SELECT COUNT(*) INTO v_shift_count
    FROM public.shift_logs sl
   WHERE sl.company_id = v_company_id
     AND (
       sl.shift_date > v_eff_vn_date
       OR (sl.shift_date = v_eff_vn_date AND sl.created_at >= v_adj.effective_at)
     );

  IF v_shift_count > 0 THEN
    RAISE EXCEPTION 'SHIFT_LOGS_EXIST_AFTER_EFFECTIVE: Khong the thu hoi ky gia % vi da phat sinh % ban ghi chot ca (shift_logs) sau moc hieu luc %!',
      v_adj.decision_no, v_shift_count, v_adj.effective_at;
  END IF;

  UPDATE public.price_adjustments
     SET status = 'VOIDED',
         voided_by = v_uid,
         voided_at = NOW(),
         void_reason = v_clean_reason,
         version = version + 1
   WHERE id = p_adjustment_id
     AND company_id = v_company_id;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name,
    action, table_name, record_id, before_data, after_data, status, note
  )
  VALUES (
    v_company_id,
    NULL,
    v_uid,
    v_role,
    v_profile.full_name,
    'VOID_PRICE_DECISION',
    'price_adjustments',
    p_adjustment_id::TEXT,
    jsonb_build_object('decision_no', v_adj.decision_no, 'status', v_adj.status, 'effective_at', v_adj.effective_at),
    jsonb_build_object('decision_no', v_adj.decision_no, 'status', 'VOIDED', 'void_reason', v_clean_reason),
    'SUCCESS',
    'Thu hoi ky dieu hanh gia ' || v_adj.decision_no || ': ' || v_clean_reason
  );

  RETURN jsonb_build_object(
    'ok', TRUE,
    'adjustment_id', p_adjustment_id,
    'decision_no', v_adj.decision_no,
    'status', 'VOIDED',
    'void_reason', v_clean_reason
  );
END;
$$;

-- =============================================================================
-- 4. BAT RLS + FORCE RLS & CHINH SACH PHAN QUYEN DA CONG TY / DA TRAM
-- =============================================================================

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'price_adjustments',
    'price_adjustment_items',
    'price_adjustment_station_acks'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon;', t);
  END LOOP;
END $$;

-- 4.1 price_adjustments
DROP POLICY IF EXISTS price_adjustments_select_company ON public.price_adjustments;
CREATE POLICY price_adjustments_select_company ON public.price_adjustments
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
);

DROP POLICY IF EXISTS price_adjustments_insert_admin ON public.price_adjustments;
CREATE POLICY price_adjustments_insert_admin ON public.price_adjustments
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND (published_by IS NULL OR published_by = auth.uid())
);

DROP POLICY IF EXISTS price_adjustments_update_admin ON public.price_adjustments;
CREATE POLICY price_adjustments_update_admin ON public.price_adjustments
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

DROP POLICY IF EXISTS price_adjustments_delete_draft_only ON public.price_adjustments;
CREATE POLICY price_adjustments_delete_draft_only ON public.price_adjustments
FOR DELETE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND status = 'DRAFT'
);

-- 4.2 price_adjustment_items
DROP POLICY IF EXISTS price_adj_items_select_company ON public.price_adjustment_items;
CREATE POLICY price_adj_items_select_company ON public.price_adjustment_items
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
);

DROP POLICY IF EXISTS price_adj_items_write_admin ON public.price_adjustment_items;
CREATE POLICY price_adj_items_write_admin ON public.price_adjustment_items
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

DROP POLICY IF EXISTS price_adj_items_update_admin ON public.price_adjustment_items;
CREATE POLICY price_adj_items_update_admin ON public.price_adjustment_items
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

DROP POLICY IF EXISTS price_adj_items_delete_draft_only ON public.price_adjustment_items;
CREATE POLICY price_adj_items_delete_draft_only ON public.price_adjustment_items
FOR DELETE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND EXISTS (
    SELECT 1 FROM public.price_adjustments pa
     WHERE pa.id = adjustment_id
       AND pa.company_id = public.current_user_company_id()
       AND pa.status = 'DRAFT'
  )
);

-- 4.3 price_adjustment_station_acks (fail-closed theo allowed_station_ids)
DROP POLICY IF EXISTS price_adj_acks_select_scoped ON public.price_adjustment_station_acks;
CREATE POLICY price_adj_acks_select_scoped ON public.price_adjustment_station_acks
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

DROP POLICY IF EXISTS price_adj_acks_insert_admin ON public.price_adjustment_station_acks;
CREATE POLICY price_adj_acks_insert_admin ON public.price_adjustment_station_acks
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

DROP POLICY IF EXISTS price_adj_acks_update_scoped ON public.price_adjustment_station_acks;
CREATE POLICY price_adj_acks_update_scoped ON public.price_adjustment_station_acks
FOR UPDATE TO authenticated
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
)
WITH CHECK (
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

GRANT SELECT, INSERT, UPDATE, DELETE ON public.price_adjustments TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.price_adjustment_items TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.price_adjustment_station_acks TO authenticated;

REVOKE ALL ON FUNCTION public.publish_price_adjustment_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.publish_price_adjustment_rpc(JSONB) TO authenticated;

REVOKE ALL ON FUNCTION public.acknowledge_price_adjustment_rpc(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.acknowledge_price_adjustment_rpc(UUID, UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.void_price_adjustment_rpc(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_price_adjustment_rpc(UUID, TEXT) TO authenticated;

-- =============================================================================
-- 5. SUPABASE REALTIME PUBLICATION (AN TOAN NEU DA TON TAI)
-- =============================================================================

DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_tbl IN ARRAY ARRAY['price_adjustments', 'price_adjustment_station_acks']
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

-- =============================================================================
-- 6. SUPABASE STORAGE PRIVATE BUCKET 'price-notices' + 3 STORAGE RLS POLICIES
-- Quy uoc duong dan:
--   Cong van goc: <company_id>/dispatches/<YYYY-MM>/<uuid>.<ext>
--   Anh tru bom : <company_id>/stations/<station_id>/<file>
-- =============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'price-notices',
  'price-notices',
  FALSE,
  10485760, -- 10MB/file
  ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = FALSE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS price_notices_select ON storage.objects;
CREATE POLICY price_notices_select ON storage.objects
FOR SELECT TO authenticated
USING (
  bucket_id = 'price-notices'
  AND public.current_user_is_active()
  AND (storage.foldername(name))[1] = public.current_user_company_id()::TEXT
  AND (
    (storage.foldername(name))[2] = 'dispatches'
    OR (
      (storage.foldername(name))[2] = 'stations'
      AND (
        public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
        OR (
          public.current_user_role_code() = 'STATION_MGR'
          AND (storage.foldername(name))[3] = ANY(
            ARRAY(SELECT UNNEST(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))::TEXT)
          )
        )
      )
    )
  )
);

DROP POLICY IF EXISTS price_notices_insert ON storage.objects;
CREATE POLICY price_notices_insert ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'price-notices'
  AND public.current_user_is_active()
  AND (storage.foldername(name))[1] = public.current_user_company_id()::TEXT
  AND (
    (
      (storage.foldername(name))[2] = 'dispatches'
      AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    )
    OR (
      (storage.foldername(name))[2] = 'stations'
      AND (
        public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
        OR (
          public.current_user_role_code() = 'STATION_MGR'
          AND (storage.foldername(name))[3] = ANY(
            ARRAY(SELECT UNNEST(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))::TEXT)
          )
        )
      )
    )
  )
);

DROP POLICY IF EXISTS price_notices_delete ON storage.objects;
CREATE POLICY price_notices_delete ON storage.objects
FOR DELETE TO authenticated
USING (
  bucket_id = 'price-notices'
  AND public.current_user_is_active()
  AND (storage.foldername(name))[1] = public.current_user_company_id()::TEXT
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);
