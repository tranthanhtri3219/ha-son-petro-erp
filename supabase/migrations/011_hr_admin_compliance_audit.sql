-- =============================================================================
-- MIGRATION 011: NHAN SU, CHAM CONG, BANG LUONG 2026 (TT99), PHAP LY, BAO TRI,
-- GIAO VIEC, CHIET KHAU NCC, CAU HINH PHAP NHAN, KET SAT & NHAT KY KIEM TOAN (DOT 3C)
-- ERP Xang Dau Ha Son Petro (Chuan TT99/2025/TT-BTC + Multi-Company + Fail-Closed)
--
-- Pham vi:
--   1. Dam bao khoa UNIQUE tien de (stations, tanks, pump_nozzles, employees_basic)
--      & Seed idempotent tieu khoan Luong TT99 (6411, 6421, 641-BCC, 632-BCC, 334, 338, 3382, 3335)
--   2. Hoan thien 5 bang co san:
--      - public.system_configs (+ trigger chan Base64 JSONB + get_public_company_branding)
--      - public.employees_basic & public.employees_sensitive (chuan mau luong 2026)
--      - public.accountant_vault & public.accountant_vault_logs (bat bien + attachment_paths)
--      - public.audit_logs (+ RPC log_client_audit_event_rpc chong gia mao)
--   3. Tao moi 6 bang 3NF:
--      - public.attendance_records
--      - public.payroll_records
--      - public.compliance_docs
--      - public.maintenance_logs (FK 3 cot tank_id & pump_nozzle_id)
--      - public.tasks
--      - public.supplier_discount_logs
--   4. 4 RPC nghiep vu loi & trigger dong bo dao but toan:
--      - post_payroll_to_ledger_rpc (qua post_voucher_rpc loai PKT, tach 6411/641-BCC/632-BCC/6421, KPCD 3382 bat/tat)
--      - upsert_attendance_batch_rpc
--      - lock_attendance_month_rpc & unlock_attendance_month_rpc
--      - Trigger AFTER UPDATE tren public.vouchers: tu dong tra payroll_records ve CONFIRMED khi dao but toan
--   5. ENABLE + FORCE RLS, REVOKE anon/DELETE, Bucket company-branding & co lap vault tren erp-attachments
--   6. Bat Realtime an toan cho 7 bang nghiep vu Dot 3C
-- =============================================================================

-- =============================================================================
-- 1. KHOA UNIQUE TIEN DE & SEED IDEMPOTENT TIEU KHOAN LUONG TT99
-- =============================================================================

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.stations'::regclass
       AND conname = 'uq_stations_company_id'
  ) THEN
    ALTER TABLE public.stations
      ADD CONSTRAINT uq_stations_company_id UNIQUE (company_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.tanks'::regclass
       AND conname = 'uq_tanks_company_station_id'
  ) THEN
    ALTER TABLE public.tanks
      ADD CONSTRAINT uq_tanks_company_station_id UNIQUE (company_id, station_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.pump_nozzles'::regclass
       AND conname = 'uq_pump_nozzles_company_station_id'
  ) THEN
    ALTER TABLE public.pump_nozzles
      ADD CONSTRAINT uq_pump_nozzles_company_station_id UNIQUE (company_id, station_id, id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.employees_basic'::regclass
       AND conname = 'uq_employees_basic_company_id'
  ) THEN
    ALTER TABLE public.employees_basic
      ADD CONSTRAINT uq_employees_basic_company_id UNIQUE (company_id, id);
  END IF;
END $$;

-- Seed idempotent cac tai khoan can thiet cho hach toan Luong & Bao hiem TT99/2025/TT-BTC
CREATE OR REPLACE FUNCTION public.seed_company_payroll_tt99_accounts(p_company_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_company_id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO public.chart_of_accounts (
    company_id, account_code, account_name, category, normal_side,
    account_origin, parent_standard_code, requires_partner, requires_station,
    is_tax_deductible, is_obsolete, is_active
  )
  VALUES
    (
      p_company_id, '6411',
      'Chi phí nhân viên bán hàng (Trạm xăng dầu)',
      'CHI_PHI', 'DEBIT', 'TT99_STANDARD', '641', FALSE, TRUE, TRUE, FALSE, TRUE
    ),
    (
      p_company_id, '6421',
      'Chi phí nhân viên quản lý doanh nghiệp (Văn phòng)',
      'CHI_PHI', 'DEBIT', 'TT99_STANDARD', '642', FALSE, FALSE, TRUE, FALSE, TRUE
    ),
    (
      p_company_id, '641-BCC',
      'Chi phí bán hàng / Chi phí hoạt động nhận về Trạm BCC',
      'CHI_PHI', 'DEBIT', 'COMPANY_SUB', '641', FALSE, TRUE, TRUE, FALSE, TRUE
    ),
    (
      p_company_id, '632-BCC',
      'Giá vốn / Chi phí trực tiếp nhận về từ Hợp đồng BCC',
      'CHI_PHI', 'DEBIT', 'COMPANY_SUB', '632', FALSE, TRUE, TRUE, FALSE, TRUE
    ),
    (
      p_company_id, '334',
      'Phải trả người lao động',
      'NO_PHAI_TRA', 'CREDIT', 'TT99_STANDARD', '334', FALSE, FALSE, TRUE, FALSE, TRUE
    ),
    (
      p_company_id, '338',
      'Phải trả, phải nộp khác (BHXH, BHYT, BHTN)',
      'NO_PHAI_TRA', 'CREDIT', 'TT99_STANDARD', '338', FALSE, FALSE, TRUE, FALSE, TRUE
    ),
    (
      p_company_id, '3382',
      'Kinh phí công đoàn',
      'NO_PHAI_TRA', 'CREDIT', 'TT99_STANDARD', '338', FALSE, FALSE, TRUE, FALSE, TRUE
    ),
    (
      p_company_id, '3335',
      'Thuế thu nhập cá nhân',
      'NO_PHAI_TRA', 'CREDIT', 'TT99_STANDARD', '333', FALSE, FALSE, TRUE, FALSE, TRUE
    )
  ON CONFLICT (company_id, account_code) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.seed_company_payroll_tt99_accounts(UUID) FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_comp RECORD;
BEGIN
  FOR v_comp IN SELECT id FROM public.companies LOOP
    PERFORM public.seed_company_payroll_tt99_accounts(v_comp.id);
  END LOOP;
END $$;

-- Helper RLS kiem tra chinh sach MFA: chi doi AAL2 neu tai khoan thuc su bat mfa_required = TRUE
CREATE OR REPLACE FUNCTION public.current_user_passes_mfa_policy()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.user_profiles up
     WHERE up.id = auth.uid()
       AND up.is_active = TRUE
       AND COALESCE(up.status, 'ACTIVE') = 'ACTIVE'
       AND (
         COALESCE(up.mfa_required, FALSE) = FALSE
         OR public.current_auth_aal() = 'aal2'
       )
  );
$$;

REVOKE ALL ON FUNCTION public.current_user_passes_mfa_policy() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_passes_mfa_policy() TO authenticated;

-- =============================================================================
-- 2. HOAN THIEN 5 BANG CO SAN
-- =============================================================================

-- 2.1 public.system_configs (Phap nhan, TK NH mac dinh, Logo/Favicon Storage, extra_config payroll_policy 2026)
ALTER TABLE public.system_configs
  ADD COLUMN IF NOT EXISTS company_name TEXT,
  ADD COLUMN IF NOT EXISTS short_name TEXT,
  ADD COLUMN IF NOT EXISTS tax_code VARCHAR(32),
  ADD COLUMN IF NOT EXISTS address TEXT,
  ADD COLUMN IF NOT EXISTS phone VARCHAR(40),
  ADD COLUMN IF NOT EXISTS hotline VARCHAR(40),
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS website TEXT,
  ADD COLUMN IF NOT EXISTS director_name TEXT,
  ADD COLUMN IF NOT EXISTS chief_accountant_name TEXT,
  ADD COLUMN IF NOT EXISTS treasurer_name TEXT,
  ADD COLUMN IF NOT EXISTS storekeeper_name TEXT,
  ADD COLUMN IF NOT EXISTS default_bank_accounts JSONB NOT NULL DEFAULT '[]'::JSONB,
  ADD COLUMN IF NOT EXISTS logo_storage_path TEXT,
  ADD COLUMN IF NOT EXISTS favicon_storage_path TEXT,
  ADD COLUMN IF NOT EXISTS extra_config JSONB NOT NULL DEFAULT '{}'::JSONB;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.system_configs'::regclass
       AND conname = 'chk_system_configs_logo_path_safe'
  ) THEN
    ALTER TABLE public.system_configs
      ADD CONSTRAINT chk_system_configs_logo_path_safe
      CHECK (public.is_safe_storage_path(logo_storage_path));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.system_configs'::regclass
       AND conname = 'chk_system_configs_favicon_path_safe'
  ) THEN
    ALTER TABLE public.system_configs
      ADD CONSTRAINT chk_system_configs_favicon_path_safe
      CHECK (public.is_safe_storage_path(favicon_storage_path));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.system_configs'::regclass
       AND conname = 'chk_system_configs_bank_accounts_arr'
  ) THEN
    ALTER TABLE public.system_configs
      ADD CONSTRAINT chk_system_configs_bank_accounts_arr
      CHECK (jsonb_typeof(default_bank_accounts) = 'array');
  END IF;
END $$;

-- Trigger chan tuyet doi Base64/blob: ben trong JSONB company_legal (logoDataUrl / faviconDataUrl)
CREATE OR REPLACE FUNCTION public.enforce_system_configs_no_base64()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_logo_json TEXT;
  v_fav_json TEXT;
BEGIN
  IF NEW.company_legal IS NOT NULL AND jsonb_typeof(NEW.company_legal) = 'object' THEN
    v_logo_json := TRIM(COALESCE(NEW.company_legal->>'logoDataUrl', ''));
    v_fav_json  := TRIM(COALESCE(NEW.company_legal->>'faviconDataUrl', ''));

    IF v_logo_json ILIKE 'data:%' OR v_logo_json ILIKE 'blob:%' THEN
      RAISE EXCEPTION 'INVALID_STORAGE_PATH: Cam luu logoDataUrl dang Base64/blob: trong system_configs.company_legal! Hay upload len Storage company-branding.';
    END IF;
    IF v_fav_json ILIKE 'data:%' OR v_fav_json ILIKE 'blob:%' THEN
      RAISE EXCEPTION 'INVALID_STORAGE_PATH: Cam luu faviconDataUrl dang Base64/blob: trong system_configs.company_legal! Hay upload len Storage company-branding.';
    END IF;
  END IF;

  IF NOT public.is_safe_storage_path(NEW.logo_storage_path) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: logo_storage_path khong hop le (cam data:, blob:, ..)!';
  END IF;
  IF NOT public.is_safe_storage_path(NEW.favicon_storage_path) THEN
    RAISE EXCEPTION 'INVALID_STORAGE_PATH: favicon_storage_path khong hop le (cam data:, blob:, ..)!';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_system_configs_no_base64 ON public.system_configs;
CREATE TRIGGER trg_system_configs_no_base64
BEFORE INSERT OR UPDATE ON public.system_configs
FOR EACH ROW EXECUTE FUNCTION public.enforce_system_configs_no_base64();

DROP TRIGGER IF EXISTS trg_system_configs_updated_at ON public.system_configs;
CREATE TRIGGER trg_system_configs_updated_at
BEFORE UPDATE ON public.system_configs
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_column();

-- RPC cong khai chi tra dung 4 truong nhan dien thuong hieu cho man hinh Login (khong lo MST/NH/extra_config)
CREATE OR REPLACE FUNCTION public.get_public_company_branding()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    (
      SELECT jsonb_build_object(
        'company_name', COALESCE(NULLIF(TRIM(sc.company_name), ''), NULLIF(TRIM(sc.company_legal->>'companyName'), ''), c.company_name),
        'short_name',   COALESCE(NULLIF(TRIM(sc.short_name), ''),   NULLIF(TRIM(sc.company_legal->>'shortName'), ''),   c.short_name, c.company_name),
        'logo_storage_path',    sc.logo_storage_path,
        'favicon_storage_path', sc.favicon_storage_path
      )
        FROM public.companies c
        LEFT JOIN public.system_configs sc ON sc.company_id = c.id
       WHERE c.is_active = TRUE
       ORDER BY c.created_at ASC
       LIMIT 1
    ),
    jsonb_build_object(
      'company_name', 'Petro ERP',
      'short_name', 'Petro ERP',
      'logo_storage_path', NULL,
      'favicon_storage_path', NULL
    )
  );
$$;

REVOKE ALL ON FUNCTION public.get_public_company_branding() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_company_branding() TO anon, authenticated;

-- 2.2 public.employees_basic & public.employees_sensitive (chuan hoa mau luong 2026 & FK kep)
ALTER TABLE public.employees_basic
  ADD COLUMN IF NOT EXISTS date_of_birth DATE,
  ADD COLUMN IF NOT EXISTS gender VARCHAR(16),
  ADD COLUMN IF NOT EXISTS hire_date DATE,
  ADD COLUMN IF NOT EXISTS resigned_date DATE,
  ADD COLUMN IF NOT EXISTS employment_status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS contract_type VARCHAR(16) NOT NULL DEFAULT 'HĐLĐ',
  ADD COLUMN IF NOT EXISTS probation_from DATE,
  ADD COLUMN IF NOT EXISTS probation_to DATE,
  ADD COLUMN IF NOT EXISTS official_contract_date DATE,
  ADD COLUMN IF NOT EXISTS pit_method VARCHAR(16) NOT NULL DEFAULT 'PROGRESSIVE',
  ADD COLUMN IF NOT EXISTS annual_leave_balance NUMERIC(6,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_station_bonus_lead BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS expense_account VARCHAR(16) NOT NULL DEFAULT '6411',
  ADD COLUMN IF NOT EXISTS user_profile_id UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.employees_basic'::regclass
       AND conname = 'chk_employees_basic_status'
  ) THEN
    ALTER TABLE public.employees_basic
      ADD CONSTRAINT chk_employees_basic_status
      CHECK (employment_status IN ('ACTIVE', 'RESIGNED', 'ON_LEAVE'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.employees_basic'::regclass
       AND conname = 'chk_employees_basic_contract_type'
  ) THEN
    ALTER TABLE public.employees_basic
      ADD CONSTRAINT chk_employees_basic_contract_type
      CHECK (contract_type IN ('HĐLĐ', 'HĐTV', 'HV', 'CTV'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.employees_basic'::regclass
       AND conname = 'chk_employees_basic_pit_method'
  ) THEN
    ALTER TABLE public.employees_basic
      ADD CONSTRAINT chk_employees_basic_pit_method
      CHECK (pit_method IN ('PROGRESSIVE', 'FLAT_10'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.employees_basic'::regclass
       AND conname = 'chk_employees_basic_expense_account'
  ) THEN
    ALTER TABLE public.employees_basic
      ADD CONSTRAINT chk_employees_basic_expense_account
      CHECK (expense_account IN ('641', '6411', '642', '6421', '641-BCC', '632-BCC'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.employees_basic'::regclass
       AND conname = 'fk_employees_basic_station_company'
  ) THEN
    ALTER TABLE public.employees_basic
      ADD CONSTRAINT fk_employees_basic_station_company
      FOREIGN KEY (company_id, station_id)
      REFERENCES public.stations (company_id, id)
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_employees_basic_user_profile
  ON public.employees_basic (user_profile_id)
  WHERE user_profile_id IS NOT NULL;

ALTER TABLE public.employees_sensitive
  ADD COLUMN IF NOT EXISTS probation_salary NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (probation_salary >= 0),
  ADD COLUMN IF NOT EXISTS responsibility_salary NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (responsibility_salary >= 0),
  ADD COLUMN IF NOT EXISTS hazard_allowance NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (hazard_allowance >= 0),
  ADD COLUMN IF NOT EXISTS meal_allowance NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (meal_allowance >= 0),
  ADD COLUMN IF NOT EXISTS fuel_phone_allowance NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (fuel_phone_allowance >= 0),
  ADD COLUMN IF NOT EXISTS seniority_allowance NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (seniority_allowance >= 0),
  ADD COLUMN IF NOT EXISTS insurance_salary NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (insurance_salary >= 0),
  ADD COLUMN IF NOT EXISTS commission_per_liter NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (commission_per_liter >= 0),
  ADD COLUMN IF NOT EXISTS bank_branch TEXT;

-- 2.3 public.accountant_vault & public.accountant_vault_logs
ALTER TABLE public.accountant_vault
  ADD COLUMN IF NOT EXISTS kdf_iterations INT NOT NULL DEFAULT 600000,
  ADD COLUMN IF NOT EXISTS is_initialized BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS category VARCHAR(40) NOT NULL DEFAULT 'CREDENTIALS',
  ADD COLUMN IF NOT EXISTS title TEXT NOT NULL DEFAULT 'Két sắt Kế toán',
  ADD COLUMN IF NOT EXISTS attachment_paths TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  ADD COLUMN IF NOT EXISTS updated_by_id UUID REFERENCES auth.users(id) ON DELETE SET NULL;

-- Backfill company_id neu co ban ghi cu bi NULL va chuan hoa rang buoc UNIQUE (company_id, category)
DO $$
DECLARE
  v_default_comp UUID;
  v_con RECORD;
BEGIN
  SELECT id INTO v_default_comp
    FROM public.companies
   WHERE is_active = TRUE
   ORDER BY created_at ASC
   LIMIT 1;

  IF v_default_comp IS NOT NULL THEN
    UPDATE public.accountant_vault av
       SET company_id = COALESCE(
             (SELECT c.id FROM public.companies c WHERE c.tax_code = av.company_tax_code LIMIT 1),
             v_default_comp
           )
     WHERE av.company_id IS NULL;

    UPDATE public.accountant_vault_logs avl
       SET company_id = v_default_comp
     WHERE avl.company_id IS NULL;
  END IF;

  -- Go bo cac UNIQUE constraint cu xung dot tren accountant_vault (tru PRIMARY KEY va uq_accountant_vault_company_category)
  FOR v_con IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.accountant_vault'::regclass
       AND contype = 'u'
       AND conname <> 'uq_accountant_vault_company_category'
  LOOP
    EXECUTE format('ALTER TABLE public.accountant_vault DROP CONSTRAINT IF EXISTS %I;', v_con.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.accountant_vault'::regclass
       AND conname = 'uq_accountant_vault_company_category'
  ) THEN
    ALTER TABLE public.accountant_vault
      ADD CONSTRAINT uq_accountant_vault_company_category UNIQUE (company_id, category);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.accountant_vault'::regclass
       AND conname = 'chk_accountant_vault_kdf_iterations'
  ) THEN
    ALTER TABLE public.accountant_vault
      ADD CONSTRAINT chk_accountant_vault_kdf_iterations CHECK (kdf_iterations >= 100000);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.accountant_vault'::regclass
       AND conname = 'chk_accountant_vault_attachment_paths_safe'
  ) THEN
    ALTER TABLE public.accountant_vault
      ADD CONSTRAINT chk_accountant_vault_attachment_paths_safe
      CHECK (public.is_safe_storage_paths(attachment_paths));
  END IF;
END $$;

DROP TRIGGER IF EXISTS trg_accountant_vault_updated_at ON public.accountant_vault;
CREATE TRIGGER trg_accountant_vault_updated_at
BEFORE UPDATE ON public.accountant_vault
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_column();

-- Trigger bat bien cho public.accountant_vault_logs (cam UPDATE/DELETE)
CREATE OR REPLACE FUNCTION public.enforce_accountant_vault_logs_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'AUDIT_LOGS_IMMUTABLE: Nhat ky truy cap Ket sat Ke toan (accountant_vault_logs) la bat bien, cam tuyet doi %!', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS trg_accountant_vault_logs_immutable ON public.accountant_vault_logs;
CREATE TRIGGER trg_accountant_vault_logs_immutable
BEFORE UPDATE OR DELETE ON public.accountant_vault_logs
FOR EACH ROW EXECUTE FUNCTION public.enforce_accountant_vault_logs_immutable();

REVOKE UPDATE, DELETE, TRUNCATE ON public.accountant_vault_logs FROM PUBLIC, authenticated, anon;

-- 2.4 public.audit_logs + helper loc key nhay cam + RPC log_client_audit_event_rpc
ALTER TABLE public.audit_logs
  ADD COLUMN IF NOT EXISTS action_name TEXT,
  ADD COLUMN IF NOT EXISTS module VARCHAR(60),
  ADD COLUMN IF NOT EXISTS module_name TEXT,
  ADD COLUMN IF NOT EXISTS target_name TEXT,
  ADD COLUMN IF NOT EXISTS actor_email TEXT,
  ADD COLUMN IF NOT EXISTS ip_address VARCHAR(64);

CREATE INDEX IF NOT EXISTS idx_audit_logs_company_module_created
  ON public.audit_logs (company_id, module, created_at DESC);

CREATE OR REPLACE FUNCTION public.strip_sensitive_audit_json(p_val JSONB)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_res JSONB := '{}'::JSONB;
  v_key TEXT;
  v_item JSONB;
  v_arr JSONB := '[]'::JSONB;
BEGIN
  IF p_val IS NULL THEN
    RETURN NULL;
  END IF;

  IF jsonb_typeof(p_val) = 'object' THEN
    FOR v_key, v_item IN SELECT * FROM jsonb_each(p_val) LOOP
      IF LOWER(v_key) IN (
        'password', 'pin', 'pin_code', 'secret', 'token', 'gdttoken', 'gdt_token',
        'passphrase', 'private_key', 'master_key', 'salt', 'encrypted_payload',
        'tct_password', 'minvoice_password', 'api_key'
      ) THEN
        CONTINUE;
      END IF;
      v_res := v_res || jsonb_build_object(v_key, public.strip_sensitive_audit_json(v_item));
    END LOOP;
    RETURN v_res;
  ELSIF jsonb_typeof(p_val) = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_val) LOOP
      v_arr := v_arr || jsonb_build_array(public.strip_sensitive_audit_json(v_item));
    END LOOP;
    RETURN v_arr;
  END IF;

  RETURN p_val;
END;
$$;

CREATE OR REPLACE FUNCTION public.log_client_audit_event_rpc(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_station_id UUID;
  v_action TEXT;
  v_action_name TEXT;
  v_module TEXT;
  v_module_name TEXT;
  v_table_name TEXT;
  v_record_id TEXT;
  v_target_name TEXT;
  v_status TEXT;
  v_before JSONB;
  v_after JSONB;
  v_note TEXT;
  v_log_id UUID;
  v_created_at TIMESTAMPTZ;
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
    RAISE EXCEPTION 'FORBIDDEN_INACTIVE_USER: Tai khoan khong ton tai hoac khong o trang thai ACTIVE!';
  END IF;

  v_role := UPPER(COALESCE(v_profile.role_code, v_profile.role, 'SALES'));
  v_station_id := NULLIF(TRIM(COALESCE(p_payload->>'station_id', '')), '')::UUID;

  -- Chi chap nhan station_id thuoc cung cong ty
  IF v_station_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.stations s
       WHERE s.id = v_station_id
         AND s.company_id = v_profile.company_id
    ) THEN
      v_station_id := NULL;
    END IF;
  END IF;

  v_action := UPPER(LEFT(COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'action', '')), ''),
    NULLIF(TRIM(COALESCE(p_payload->>'action_type', '')), ''),
    'CLIENT_EVENT'
  ), 80));

  v_action_name := LEFT(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'action_name', '')), ''), v_action), 240);
  v_module      := LEFT(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'module', '')), ''), 'System'), 60);
  v_module_name := LEFT(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'module_name', '')), ''), v_module), 160);
  v_table_name  := LEFT(COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'table_name', '')), ''),
    NULLIF(TRIM(COALESCE(p_payload->>'target_table', '')), ''),
    v_module
  ), 60);
  v_record_id   := LEFT(COALESCE(
    NULLIF(TRIM(COALESCE(p_payload->>'record_id', '')), ''),
    NULLIF(TRIM(COALESCE(p_payload->>'target_id', '')), ''),
    ''
  ), 120);
  v_target_name := LEFT(COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'target_name', '')), ''), v_record_id), 240);

  v_status := UPPER(TRIM(COALESCE(p_payload->>'status', 'SUCCESS')));
  IF v_status NOT IN ('SUCCESS', 'BLOCKED', 'FAILED') THEN
    v_status := 'SUCCESS';
  END IF;

  v_before := public.strip_sensitive_audit_json(COALESCE(p_payload->'before_data', p_payload->'old_value'));
  v_after  := public.strip_sensitive_audit_json(COALESCE(p_payload->'after_data', p_payload->'new_value', p_payload->'details', p_payload->'metadata'));
  v_note   := LEFT(COALESCE(p_payload->>'note', ''), 2000);

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name, actor_email,
    action, action_type, action_name, module, module_name,
    table_name, target_table, record_id, target_id, target_name,
    before_data, after_data, details, status, note, ip_address
  )
  VALUES (
    v_profile.company_id,
    v_station_id,
    v_uid,
    v_role,
    COALESCE(v_profile.full_name, v_profile.email, 'User'),
    v_profile.email,
    v_action,
    v_action,
    v_action_name,
    v_module,
    v_module_name,
    v_table_name,
    v_table_name,
    v_record_id,
    v_record_id,
    v_target_name,
    v_before,
    v_after,
    v_after,
    v_status,
    v_note,
    NULL
  )
  RETURNING id, created_at INTO v_log_id, v_created_at;

  RETURN jsonb_build_object(
    'success', TRUE,
    'id', v_log_id,
    'company_id', v_profile.company_id,
    'actor_id', v_uid,
    'actor_role', v_role,
    'created_at', v_created_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.log_client_audit_event_rpc(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_client_audit_event_rpc(JSONB) TO authenticated;

-- =============================================================================
-- 3. TAO MOI 6 BANG 3NF
-- =============================================================================

-- 3.1 public.attendance_records (Cham cong chi tiet theo ngay / ma cong 2026)
CREATE TABLE IF NOT EXISTS public.attendance_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  employee_id UUID NOT NULL,
  station_id UUID NULL,
  work_date DATE NOT NULL,
  period_month VARCHAR(7) NOT NULL CHECK (period_month ~ '^\d{4}-\d{2}$'),
  shift_code VARCHAR(16) NOT NULL DEFAULT '1',
  work_units NUMERIC(5,2) NOT NULL DEFAULT 1 CHECK (work_units >= 0 AND work_units <= 3),
  overtime_hours NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (overtime_hours >= 0 AND overtime_hours <= 24),
  extra_shift_count NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (extra_shift_count >= 0),
  holiday_days NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (holiday_days >= 0),
  late_minutes INT NOT NULL DEFAULT 0 CHECK (late_minutes >= 0),
  leave_type VARCHAR(24) NOT NULL DEFAULT 'NONE',
  note TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED')),
  approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  unlock_reason TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  CONSTRAINT uq_attendance_company_emp_date UNIQUE (company_id, employee_id, work_date),
  CONSTRAINT fk_attendance_employee_company
    FOREIGN KEY (company_id, employee_id)
    REFERENCES public.employees_basic (company_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_attendance_station_company
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_attendance_company_period
  ON public.attendance_records (company_id, period_month, station_id);
CREATE INDEX IF NOT EXISTS idx_attendance_company_emp_period
  ON public.attendance_records (company_id, employee_id, period_month);

DROP TRIGGER IF EXISTS trg_attendance_records_updated_at ON public.attendance_records;
CREATE TRIGGER trg_attendance_records_updated_at
BEFORE UPDATE ON public.attendance_records
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_column();

-- 3.2 public.payroll_records (Bang luong 2026 + Phieu luong + Moc noi So cai TT99)
CREATE TABLE IF NOT EXISTS public.payroll_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  employee_id UUID NOT NULL,
  station_id UUID NULL,
  period_month VARCHAR(7) NOT NULL CHECK (period_month ~ '^\d{4}-\d{2}$'),
  expense_account VARCHAR(16) NOT NULL DEFAULT '6411'
    CHECK (expense_account IN ('641', '6411', '642', '6421', '641-BCC', '632-BCC')),

  -- Cong & Phep
  standard_days NUMERIC(5,2) NOT NULL DEFAULT 26 CHECK (standard_days > 0),
  calendar_days INT NOT NULL DEFAULT 30 CHECK (calendar_days BETWEEN 28 AND 31),
  probation_work_days NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (probation_work_days >= 0),
  official_work_days NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (official_work_days >= 0),
  holiday_days NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (holiday_days >= 0),
  paid_leave_days NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (paid_leave_days >= 0),
  unpaid_leave_days NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (unpaid_leave_days >= 0),
  regime_leave_days NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (regime_leave_days >= 0),
  annual_leave_remaining NUMERIC(6,2) NOT NULL DEFAULT 0,
  actual_work_units NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (actual_work_units >= 0),
  overtime_hours NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (overtime_hours >= 0),

  -- Thu nhap (cho phep shift_diff_adj va other_adjustment am/duong)
  probation_salary NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (probation_salary >= 0),
  base_salary NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (base_salary >= 0),
  responsibility_salary NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (responsibility_salary >= 0),
  workday_salary NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (workday_salary >= 0),
  hazard_allowance NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (hazard_allowance >= 0),
  meal_allowance NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (meal_allowance >= 0),
  fuel_phone_allowance NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (fuel_phone_allowance >= 0),
  seniority_allowance NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (seniority_allowance >= 0),
  allowance_amount NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (allowance_amount >= 0),
  volume_bonus NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (volume_bonus >= 0),
  shift_diff_adj NUMERIC(18,2) NOT NULL DEFAULT 0,
  unpaid_leave_deduction NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (unpaid_leave_deduction >= 0),
  extra_shift_allowance NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (extra_shift_allowance >= 0),
  other_adjustment NUMERIC(18,2) NOT NULL DEFAULT 0,
  bonus_commission NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (bonus_commission >= 0),
  deduction_penalty NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (deduction_penalty >= 0),
  gross_salary NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (gross_salary >= 0),

  -- Bao hiem, Cong doan (mac dinh 0 khi tat KPCD) & Thue TNCN
  insurance_salary NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (insurance_salary >= 0),
  employer_bhxh_bhyt_bhtn NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (employer_bhxh_bhyt_bhtn >= 0),
  employee_bhxh_bhyt_bhtn NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (employee_bhxh_bhyt_bhtn >= 0),
  employer_union_fee NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (employer_union_fee >= 0),
  employee_union_fee NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (employee_union_fee >= 0),
  taxable_income NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (taxable_income >= 0),
  personal_deduction NUMERIC(18,2) NOT NULL DEFAULT 15500000 CHECK (personal_deduction >= 0),
  dependent_deduction NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (dependent_deduction >= 0),
  dependents_count INT NOT NULL DEFAULT 0 CHECK (dependents_count >= 0),
  assessable_income NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (assessable_income >= 0),
  pit_tax NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (pit_tax >= 0),

  -- Thanh toan (DS CK & TM-G.LUONG)
  net_salary NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (net_salary >= 0),
  salary_advance_deducted NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (salary_advance_deducted >= 0),
  cash_or_hold_amount NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (cash_or_hold_amount >= 0),
  net_bank_transfer NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (net_bank_transfer >= 0),

  -- Moc noi So cai TT99
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'CONFIRMED', 'POSTED', 'PAID')),
  voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  ledger_posted_at TIMESTAMPTZ,
  paid_voucher_id UUID REFERENCES public.vouchers(id) ON DELETE RESTRICT,
  paid_at TIMESTAMPTZ,
  note TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,

  CONSTRAINT uq_payroll_company_emp_month UNIQUE (company_id, employee_id, period_month),
  CONSTRAINT fk_payroll_employee_company
    FOREIGN KEY (company_id, employee_id)
    REFERENCES public.employees_basic (company_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_payroll_station_company
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_payroll_company_period
  ON public.payroll_records (company_id, period_month, status);
CREATE INDEX IF NOT EXISTS idx_payroll_voucher
  ON public.payroll_records (voucher_id)
  WHERE voucher_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payroll_paid_voucher
  ON public.payroll_records (paid_voucher_id)
  WHERE paid_voucher_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_payroll_records_updated_at ON public.payroll_records;
CREATE TRIGGER trg_payroll_records_updated_at
BEFORE UPDATE ON public.payroll_records
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_column();

-- 3.3 public.compliance_docs (Ho so Phap ly & Kiem dinh)
CREATE TABLE IF NOT EXISTS public.compliance_docs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NULL,
  doc_type VARCHAR(40) NOT NULL,
  doc_no VARCHAR(80) NOT NULL,
  title TEXT NOT NULL,
  issued_by TEXT,
  issued_date DATE,
  expiry_date DATE NOT NULL,
  reminder_days INT NOT NULL DEFAULT 30 CHECK (reminder_days >= 0),
  status VARCHAR(20) NOT NULL DEFAULT 'VALID'
    CHECK (status IN ('VALID', 'EXPIRING_SOON', 'EXPIRED', 'RENEWED', 'ARCHIVED')),
  attachment_path TEXT CHECK (public.is_safe_storage_path(attachment_path)),
  note TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,
  CONSTRAINT fk_compliance_docs_station_company
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_compliance_docs_company_expiry
  ON public.compliance_docs (company_id, expiry_date ASC);
CREATE INDEX IF NOT EXISTS idx_compliance_docs_company_station
  ON public.compliance_docs (company_id, station_id);

DROP TRIGGER IF EXISTS trg_compliance_docs_updated_at ON public.compliance_docs;
CREATE TRIGGER trg_compliance_docs_updated_at
BEFORE UPDATE ON public.compliance_docs
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_column();

-- 3.4 public.maintenance_logs (Nhat ky Bao tri & Kep chi Tru bom — FK 3 COT CHONG GAN CHEO TRAM)
CREATE TABLE IF NOT EXISTS public.maintenance_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NOT NULL,
  tank_id UUID NULL,
  pump_nozzle_id UUID NULL,
  equipment_name TEXT NOT NULL,
  maintenance_type VARCHAR(30) NOT NULL DEFAULT 'CORRECTIVE'
    CHECK (maintenance_type IN ('PREVENTIVE', 'CORRECTIVE', 'CALIBRATION', 'SEAL_REPLACEMENT')),
  issue_description TEXT NOT NULL,
  action_taken TEXT,
  vendor_name TEXT,
  technician_name TEXT,
  seal_opened BOOLEAN NOT NULL DEFAULT FALSE,
  new_seal_no VARCHAR(60),
  cost_amount NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (cost_amount >= 0),
  performed_date DATE NOT NULL,
  next_due_date DATE,
  status VARCHAR(20) NOT NULL DEFAULT 'COMPLETED'
    CHECK (status IN ('OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
  photo_path TEXT CHECK (public.is_safe_storage_path(photo_path)),
  request_id UUID REFERENCES public.requests(id) ON DELETE SET NULL,
  voucher_id UUID REFERENCES public.vouchers(id) ON DELETE SET NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,

  CONSTRAINT fk_maintenance_station_company
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_maintenance_tank_same_station
    FOREIGN KEY (company_id, station_id, tank_id)
    REFERENCES public.tanks (company_id, station_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_maintenance_nozzle_same_station
    FOREIGN KEY (company_id, station_id, pump_nozzle_id)
    REFERENCES public.pump_nozzles (company_id, station_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_maintenance_logs_company_station_date
  ON public.maintenance_logs (company_id, station_id, performed_date DESC);

DROP TRIGGER IF EXISTS trg_maintenance_logs_updated_at ON public.maintenance_logs;
CREATE TRIGGER trg_maintenance_logs_updated_at
BEFORE UPDATE ON public.maintenance_logs
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_column();

-- 3.5 public.tasks (Giao viec VP <-> Tram)
CREATE TABLE IF NOT EXISTS public.tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NULL,
  task_code VARCHAR(40) NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  priority VARCHAR(16) NOT NULL DEFAULT 'MEDIUM'
    CHECK (priority IN ('LOW', 'MEDIUM', 'HIGH', 'URGENT')),
  assignee_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  assignee_employee_id UUID NULL,
  assignee_name TEXT,
  assignee_email TEXT,
  due_date DATE,
  status VARCHAR(20) NOT NULL DEFAULT 'TODO'
    CHECK (status IN ('TODO', 'IN_PROGRESS', 'DONE', 'CANCELLED')),
  report_note TEXT,
  attachment_path TEXT CHECK (public.is_safe_storage_path(attachment_path)),
  completion_photo_path TEXT CHECK (public.is_safe_storage_path(completion_photo_path)),
  completed_at TIMESTAMPTZ,
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE,

  CONSTRAINT uq_tasks_company_code UNIQUE (company_id, task_code),
  CONSTRAINT fk_tasks_station_company
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT fk_tasks_assignee_employee_company
    FOREIGN KEY (company_id, assignee_employee_id)
    REFERENCES public.employees_basic (company_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_tasks_company_status_due
  ON public.tasks (company_id, status, due_date ASC);
CREATE INDEX IF NOT EXISTS idx_tasks_company_assignee
  ON public.tasks (company_id, assignee_id)
  WHERE assignee_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_tasks_updated_at ON public.tasks;
CREATE TRIGGER trg_tasks_updated_at
BEFORE UPDATE ON public.tasks
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_column();

-- 3.6 public.supplier_discount_logs (Nhat ky Canh gia & Chiet khau NCC dau moi)
CREATE TABLE IF NOT EXISTS public.supplier_discount_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  log_date DATE NOT NULL,
  effective_time VARCHAR(16),
  supplier_id UUID REFERENCES public.partners(id) ON DELETE SET NULL,
  supplier_name TEXT NOT NULL,
  depot_name TEXT NOT NULL,
  depot_code VARCHAR(40),
  fuel_category_id UUID REFERENCES public.fuel_categories(id) ON DELETE SET NULL,
  item_code VARCHAR(40) NOT NULL,
  discount_vnd_per_liter NUMERIC(12,2) NOT NULL DEFAULT 0,
  transport_fee_vnd_per_liter NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (transport_fee_vnd_per_liter >= 0),
  net_discount_vnd_per_liter NUMERIC(12,2) GENERATED ALWAYS AS (discount_vnd_per_liter - transport_fee_vnd_per_liter) STORED,
  payment_term TEXT,
  raw_message TEXT,
  note TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version INT NOT NULL DEFAULT 1,
  idempotency_key TEXT UNIQUE
);

CREATE INDEX IF NOT EXISTS idx_supplier_discount_company_date_item
  ON public.supplier_discount_logs (company_id, log_date DESC, item_code);

DROP TRIGGER IF EXISTS trg_supplier_discount_logs_updated_at ON public.supplier_discount_logs;
CREATE TRIGGER trg_supplier_discount_logs_updated_at
BEFORE UPDATE ON public.supplier_discount_logs
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_column();

-- =============================================================================
-- 4. 4 RPC NGHIEP VU LOI & TRIGGER DONG BO DAO BUT TOAN LUONG
-- =============================================================================

-- 4.1 post_payroll_to_ledger_rpc:
--   - Bat buoc di qua public.post_voucher_rpc voi voucher_type = 'PKT'
--   - Tach chinh xac 6411 (tram so huu), 641-BCC / 632-BCC (tram BCC), 6421 (VP)
--   - Gom nhom theo (expense_account, station_id) de thoa quy tac 641* bat buoc station_id
--   - Chi sinh 3382 (KPCD / Doan phi) khi employer_union_fee > 0 / employee_union_fee > 0
CREATE OR REPLACE FUNCTION public.post_payroll_to_ledger_rpc(
  p_period_month VARCHAR(7),
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_entry_date DATE;
  v_total_rows INT := 0;
  v_already_posted INT := 0;
  v_lines JSONB := '[]'::JSONB;
  v_grp RECORD;
  v_total_gross NUMERIC(18,2) := 0;
  v_total_emp_ins NUMERIC(18,2) := 0;
  v_total_emp_union NUMERIC(18,2) := 0;
  v_total_nld_ins NUMERIC(18,2) := 0;
  v_total_nld_union NUMERIC(18,2) := 0;
  v_total_pit NUMERIC(18,2) := 0;
  v_total_net NUMERIC(18,2) := 0;
  v_voucher_res JSONB;
  v_voucher_id UUID;
  v_voucher_no TEXT;
  v_clean_idem TEXT := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc hach toan bang luong vao So cai!';
  END IF;

  IF p_period_month IS NULL OR p_period_month !~ '^\d{4}-\d{2}$' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Ky luong (%) khong dung dinh dang YYYY-MM!', COALESCE(p_period_month, '');
  END IF;

  -- Ngay hach toan = ngay cuoi thang cua ky luong
  v_entry_date := (TO_DATE(p_period_month || '-01', 'YYYY-MM-DD') + INTERVAL '1 month - 1 day')::DATE;

  -- Kiem tra khoa ky ke toan GMT+7
  PERFORM public.assert_date_not_period_locked(
    v_profile.company_id,
    v_entry_date,
    'bang luong ky ' || p_period_month
  );

  -- Dam bao tieu khoan luong TT99 da ton tai trong chart_of_accounts
  PERFORM public.seed_company_payroll_tt99_accounts(v_profile.company_id);

  -- Khoa FOR UPDATE toan bo bang luong cua ky nay
  PERFORM 1
    FROM public.payroll_records pr
   WHERE pr.company_id = v_profile.company_id
     AND pr.period_month = p_period_month
   FOR UPDATE;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE pr.status IN ('POSTED', 'PAID') OR pr.voucher_id IS NOT NULL),
    COALESCE(SUM(pr.gross_salary), 0),
    COALESCE(SUM(pr.employer_bhxh_bhyt_bhtn), 0),
    COALESCE(SUM(pr.employer_union_fee), 0),
    COALESCE(SUM(pr.employee_bhxh_bhyt_bhtn), 0),
    COALESCE(SUM(pr.employee_union_fee), 0),
    COALESCE(SUM(pr.pit_tax), 0),
    COALESCE(SUM(pr.net_salary), 0)
    INTO
      v_total_rows,
      v_already_posted,
      v_total_gross,
      v_total_emp_ins,
      v_total_emp_union,
      v_total_nld_ins,
      v_total_nld_union,
      v_total_pit,
      v_total_net
    FROM public.payroll_records pr
   WHERE pr.company_id = v_profile.company_id
     AND pr.period_month = p_period_month;

  IF v_total_rows = 0 THEN
    RAISE EXCEPTION 'PAYROLL_EMPTY: Khong co du lieu bang luong cho ky %!', p_period_month;
  END IF;

  IF v_already_posted > 0 THEN
    RAISE EXCEPTION 'PAYROLL_ALREADY_POSTED: Bang luong ky % da duoc hach toan truoc do (% dong da ghi so). Hay dao chung tu cu neu can lap lai!',
      p_period_month, v_already_posted;
  END IF;

  IF v_total_gross <= 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Tong luong Gross ky % phai lon hon 0!', p_period_month;
  END IF;

  -- 1. Gom nhom chi phi luong Gross, BHXH DN (21.5%%) va KPCD DN (2%% neu bat) theo (eff_account, eff_station_id)
  FOR v_grp IN
    WITH resolved AS (
      SELECT
        pr.gross_salary,
        pr.employer_bhxh_bhyt_bhtn,
        pr.employer_union_fee,
        CASE
          WHEN pr.station_id IS NULL THEN '6421'
          WHEN UPPER(COALESCE(s.ownership_type, 'OWNED')) = 'BCC' THEN
            CASE WHEN pr.expense_account = '632-BCC' THEN '632-BCC' ELSE '641-BCC' END
          ELSE
            CASE WHEN pr.expense_account IN ('642', '6421') THEN '6421' ELSE '6411' END
        END AS eff_account,
        CASE
          WHEN pr.station_id IS NULL THEN NULL::UUID
          ELSE pr.station_id
        END AS eff_station_id,
        COALESCE(s.station_code, 'VP') AS eff_station_code
      FROM public.payroll_records pr
      LEFT JOIN public.stations s
        ON s.id = pr.station_id
       AND s.company_id = pr.company_id
     WHERE pr.company_id = v_profile.company_id
       AND pr.period_month = p_period_month
    )
    SELECT
      eff_account,
      eff_station_id,
      MAX(eff_station_code) AS station_code,
      ROUND(SUM(gross_salary), 2) AS sum_gross,
      ROUND(SUM(employer_bhxh_bhyt_bhtn), 2) AS sum_emp_ins,
      ROUND(SUM(employer_union_fee), 2) AS sum_emp_union
    FROM resolved
    GROUP BY eff_account, eff_station_id
    ORDER BY eff_account ASC, station_code ASC
  LOOP
    IF v_grp.sum_gross > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'description', 'Hach toan luong phai tra ky ' || p_period_month || ' (' || v_grp.station_code || ' - ' || v_grp.eff_account || ')',
        'debit_account', v_grp.eff_account,
        'credit_account', '334',
        'debit_amount', v_grp.sum_gross,
        'credit_amount', v_grp.sum_gross,
        'station_id', v_grp.eff_station_id
      ));
    END IF;

    IF v_grp.sum_emp_ins > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'description', 'Trich BHXH/BHYT/BHTN phan DN chiu (21.5%) ky ' || p_period_month || ' (' || v_grp.station_code || ')',
        'debit_account', v_grp.eff_account,
        'credit_account', '338',
        'debit_amount', v_grp.sum_emp_ins,
        'credit_amount', v_grp.sum_emp_ins,
        'station_id', v_grp.eff_station_id
      ));
    END IF;

    IF v_grp.sum_emp_union > 0 THEN
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'description', 'Trich Kinh phi cong doan phan DN chiu (2%) ky ' || p_period_month || ' (' || v_grp.station_code || ')',
        'debit_account', v_grp.eff_account,
        'credit_account', '3382',
        'debit_amount', v_grp.sum_emp_union,
        'credit_amount', v_grp.sum_emp_union,
        'station_id', v_grp.eff_station_id
      ));
    END IF;
  END LOOP;

  -- 2. Khau tru BHXH/BHYT/BHTN phan NLD chiu (10.5%%): No 334 / Co 338
  IF ROUND(v_total_nld_ins, 2) > 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'description', 'Khau tru BHXH/BHYT/BHTN phan NLD (10.5%) ky ' || p_period_month,
      'debit_account', '334',
      'credit_account', '338',
      'debit_amount', ROUND(v_total_nld_ins, 2),
      'credit_amount', ROUND(v_total_nld_ins, 2),
      'station_id', NULL
    ));
  END IF;

  -- 3. Khau tru Doan phi cong doan phan NLD (1%%, CHI sinh khi > 0): No 334 / Co 3382
  IF ROUND(v_total_nld_union, 2) > 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'description', 'Khau tru Doan phi cong doan phan NLD (1%) ky ' || p_period_month,
      'debit_account', '334',
      'credit_account', '3382',
      'debit_amount', ROUND(v_total_nld_union, 2),
      'credit_amount', ROUND(v_total_nld_union, 2),
      'station_id', NULL
    ));
  END IF;

  -- 4. Khau tru Thue TNCN: No 334 / Co 3335
  IF ROUND(v_total_pit, 2) > 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'description', 'Khau tru Thue TNCN ky ' || p_period_month,
      'debit_account', '334',
      'credit_account', '3335',
      'debit_amount', ROUND(v_total_pit, 2),
      'credit_amount', ROUND(v_total_pit, 2),
      'station_id', NULL
    ));
  END IF;

  -- 5. Goi post_voucher_rpc voi voucher_type = 'PKT' (sinh du vouchers + voucher_lines + journal_entries + period_balances)
  v_voucher_res := public.post_voucher_rpc(jsonb_build_object(
    'voucher_type', 'PKT',
    'voucher_date', v_entry_date,
    'station_id', NULL,
    'is_auto', TRUE,
    'source_module', 'PAYROLL',
    'source_ref_id', p_period_month,
    'description', 'Hach toan bang luong & trich cac khoan theo luong ky ' || p_period_month,
    'idempotency_key', CASE WHEN v_clean_idem IS NOT NULL THEN v_clean_idem || ':pkt' ELSE NULL END,
    'lines', v_lines
  ));

  v_voucher_id := (v_voucher_res->>'voucher_id')::UUID;
  v_voucher_no := v_voucher_res->>'voucher_no';

  -- 6. Cap nhat toan bo payroll_records cua ky sang POSTED & gan voucher_id
  UPDATE public.payroll_records
     SET status = 'POSTED',
         voucher_id = v_voucher_id,
         ledger_posted_at = NOW(),
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND period_month = p_period_month;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name, actor_email,
    action, action_type, action_name, module, module_name,
    table_name, target_table, record_id, target_id, target_name,
    after_data, details, status, note
  )
  VALUES (
    v_profile.company_id,
    NULL,
    v_uid,
    v_role,
    v_profile.full_name,
    v_profile.email,
    'POST_PAYROLL_LEDGER',
    'POST_PAYROLL_LEDGER',
    'Hach toan Bang luong TT99 ky ' || p_period_month,
    'HRPayroll',
    'Nhan su & Tien luong',
    'payroll_records',
    'payroll_records',
    p_period_month,
    p_period_month,
    'Bang luong ' || p_period_month || ' (' || v_voucher_no || ')',
    jsonb_build_object(
      'period_month', p_period_month,
      'voucher_id', v_voucher_id,
      'voucher_no', v_voucher_no,
      'posted_count', v_total_rows,
      'total_gross', v_total_gross,
      'total_employer_ins', v_total_emp_ins,
      'total_employer_union', v_total_emp_union,
      'total_employee_ins', v_total_nld_ins,
      'total_employee_union', v_total_nld_union,
      'total_pit', v_total_pit,
      'total_net', v_total_net
    ),
    jsonb_build_object(
      'period_month', p_period_month,
      'voucher_id', v_voucher_id,
      'voucher_no', v_voucher_no
    ),
    'SUCCESS',
    'Hach toan qua post_voucher_rpc (PKT)'
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'period_month', p_period_month,
    'voucher_id', v_voucher_id,
    'voucher_no', v_voucher_no,
    'posted_count', v_total_rows,
    'total_gross', v_total_gross,
    'total_employer_ins', v_total_emp_ins,
    'total_employer_union', v_total_emp_union,
    'total_employee_ins', v_total_nld_ins,
    'total_employee_union', v_total_nld_union,
    'total_pit', v_total_pit,
    'total_net', v_total_net
  );
END;
$$;

REVOKE ALL ON FUNCTION public.post_payroll_to_ledger_rpc(VARCHAR, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.post_payroll_to_ledger_rpc(VARCHAR, TEXT) TO authenticated;

-- Trigger dong bo: khi chung tu luong bi reverse_voucher_rpc (is_reversed = TRUE hoac status = 'REVERSED'),
-- tu dong tra payroll_records ve CONFIRMED + voucher_id = NULL
CREATE OR REPLACE FUNCTION public.fn_sync_payroll_on_voucher_reversal()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF (COALESCE(NEW.is_reversed, FALSE) = TRUE AND COALESCE(OLD.is_reversed, FALSE) = FALSE)
     OR (NEW.status = 'REVERSED' AND OLD.status <> 'REVERSED') THEN
    UPDATE public.payroll_records
       SET status = 'CONFIRMED',
           voucher_id = NULL,
           ledger_posted_at = NULL,
           version = version + 1
     WHERE company_id = NEW.company_id
       AND voucher_id = NEW.id;

    UPDATE public.payroll_records
       SET status = CASE WHEN voucher_id IS NOT NULL THEN 'POSTED' ELSE 'CONFIRMED' END,
           paid_voucher_id = NULL,
           paid_at = NULL,
           version = version + 1
     WHERE company_id = NEW.company_id
       AND paid_voucher_id = NEW.id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_vouchers_sync_payroll_reversal ON public.vouchers;
CREATE TRIGGER trg_vouchers_sync_payroll_reversal
AFTER UPDATE ON public.vouchers
FOR EACH ROW EXECUTE FUNCTION public.fn_sync_payroll_on_voucher_reversal();

-- 4.2 upsert_attendance_batch_rpc (STATION_MGR chi cham cong nhan vien thuoc allowed_station_ids, chan sua APPROVED)
CREATE OR REPLACE FUNCTION public.upsert_attendance_batch_rpc(
  p_period_month VARCHAR(7),
  p_rows JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_row JSONB;
  v_emp RECORD;
  v_work_date DATE;
  v_existing RECORD;
  v_upserted INT := 0;
  v_shift_code VARCHAR(16);
  v_work_units NUMERIC(5,2);
  v_ot_hours NUMERIC(5,2);
  v_extra_shift NUMERIC(5,2);
  v_holiday_days NUMERIC(5,2);
  v_late_min INT;
  v_leave_type VARCHAR(24);
  v_note TEXT;
  v_row_status VARCHAR(20);
  v_idem TEXT;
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
    RAISE EXCEPTION 'RBAC_DENIED: Vai tro % khong duoc phep cham cong!', v_role;
  END IF;

  IF p_period_month IS NULL OR p_period_month !~ '^\d{4}-\d{2}$' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Ky cham cong (%) khong dung dinh dang YYYY-MM!', COALESCE(p_period_month, '');
  END IF;

  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: p_rows bat buoc la mang JSON!';
  END IF;

  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    SELECT id, station_id, full_name
      INTO v_emp
      FROM public.employees_basic
     WHERE id = (v_row->>'employee_id')::UUID
       AND company_id = v_profile.company_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Khong tim thay nhan vien % trong cong ty!', COALESCE(v_row->>'employee_id', '');
    END IF;

    IF v_role = 'STATION_MGR' THEN
      IF v_emp.station_id IS NULL
         OR NOT (v_emp.station_id = ANY(COALESCE(v_profile.allowed_station_ids, '{}'::UUID[]))) THEN
        RAISE EXCEPTION 'RBAC_DENIED: Cua hang truong khong duoc cham cong nhan vien ngoai pham vi tram duoc gan!';
      END IF;
    END IF;

    v_work_date := (v_row->>'work_date')::DATE;
    IF TO_CHAR(v_work_date, 'YYYY-MM') <> p_period_month THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Ngay cham cong % khong thuoc ky %!', v_work_date, p_period_month;
    END IF;

    SELECT id, status INTO v_existing
      FROM public.attendance_records
     WHERE company_id = v_profile.company_id
       AND employee_id = v_emp.id
       AND work_date = v_work_date
     FOR UPDATE;

    IF FOUND AND v_existing.status = 'APPROVED' THEN
      RAISE EXCEPTION 'ATTENDANCE_LOCKED: Bang cong ngay % cua % da duoc CHOT (APPROVED), khong the chinh sua!',
        v_work_date, v_emp.full_name;
    END IF;

    v_shift_code   := LEFT(COALESCE(NULLIF(TRIM(COALESCE(v_row->>'shift_code', '')), ''), '1'), 16);
    v_work_units   := COALESCE((v_row->>'work_units')::NUMERIC, 1);
    v_ot_hours     := COALESCE((v_row->>'overtime_hours')::NUMERIC, 0);
    v_extra_shift  := COALESCE((v_row->>'extra_shift_count')::NUMERIC, 0);
    v_holiday_days := COALESCE((v_row->>'holiday_days')::NUMERIC, 0);
    v_late_min     := COALESCE((v_row->>'late_minutes')::INT, 0);
    v_leave_type   := LEFT(COALESCE(NULLIF(TRIM(COALESCE(v_row->>'leave_type', '')), ''), 'NONE'), 24);
    v_note         := v_row->>'note';
    v_row_status   := UPPER(COALESCE(NULLIF(TRIM(COALESCE(v_row->>'status', '')), ''), 'DRAFT'));
    IF v_row_status NOT IN ('DRAFT', 'SUBMITTED') THEN
      v_row_status := 'DRAFT';
    END IF;
    v_idem := NULLIF(TRIM(COALESCE(v_row->>'idempotency_key', '')), '');

    INSERT INTO public.attendance_records (
      company_id, employee_id, station_id, work_date, period_month,
      shift_code, work_units, overtime_hours, extra_shift_count, holiday_days,
      late_minutes, leave_type, note, status, created_by, idempotency_key
    )
    VALUES (
      v_profile.company_id, v_emp.id, v_emp.station_id, v_work_date, p_period_month,
      v_shift_code, v_work_units, v_ot_hours, v_extra_shift, v_holiday_days,
      v_late_min, v_leave_type, v_note, v_row_status, v_uid, v_idem
    )
    ON CONFLICT (company_id, employee_id, work_date)
    DO UPDATE SET
      station_id        = EXCLUDED.station_id,
      shift_code        = EXCLUDED.shift_code,
      work_units        = EXCLUDED.work_units,
      overtime_hours    = EXCLUDED.overtime_hours,
      extra_shift_count = EXCLUDED.extra_shift_count,
      holiday_days      = EXCLUDED.holiday_days,
      late_minutes      = EXCLUDED.late_minutes,
      leave_type        = EXCLUDED.leave_type,
      note              = EXCLUDED.note,
      status            = EXCLUDED.status,
      version           = public.attendance_records.version + 1;

    v_upserted := v_upserted + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'success', TRUE,
    'period_month', p_period_month,
    'upserted_count', v_upserted
  );
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_attendance_batch_rpc(VARCHAR, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_attendance_batch_rpc(VARCHAR, JSONB) TO authenticated;

-- 4.3 lock_attendance_month_rpc & unlock_attendance_month_rpc
CREATE OR REPLACE FUNCTION public.lock_attendance_month_rpc(
  p_period_month VARCHAR(7),
  p_station_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_locked_count INT := 0;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc chot bang cong thang!';
  END IF;

  IF p_period_month IS NULL OR p_period_month !~ '^\d{4}-\d{2}$' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Ky cham cong (%) khong dung dinh dang YYYY-MM!', COALESCE(p_period_month, '');
  END IF;

  UPDATE public.attendance_records
     SET status = 'APPROVED',
         approved_by = v_uid,
         approved_at = NOW(),
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND period_month = p_period_month
     AND (p_station_id IS NULL OR station_id = p_station_id)
     AND status <> 'APPROVED';

  GET DIAGNOSTICS v_locked_count = ROW_COUNT;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name, actor_email,
    action, action_type, action_name, module, module_name,
    table_name, target_table, record_id, target_id, target_name,
    after_data, details, status, note
  )
  VALUES (
    v_profile.company_id, p_station_id, v_uid, v_role, v_profile.full_name, v_profile.email,
    'LOCK_ATTENDANCE', 'LOCK_ATTENDANCE', 'Chot bang cong thang ' || p_period_month,
    'HRPayroll', 'Cham cong & Tien luong',
    'attendance_records', 'attendance_records', p_period_month, p_period_month,
    'Bang cong ' || p_period_month,
    jsonb_build_object('period_month', p_period_month, 'station_id', p_station_id, 'locked_count', v_locked_count),
    jsonb_build_object('period_month', p_period_month, 'station_id', p_station_id, 'locked_count', v_locked_count),
    'SUCCESS', 'Chot bang cong thang ' || p_period_month
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'period_month', p_period_month,
    'locked_count', v_locked_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.lock_attendance_month_rpc(VARCHAR, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lock_attendance_month_rpc(VARCHAR, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.unlock_attendance_month_rpc(
  p_period_month VARCHAR(7),
  p_reason TEXT,
  p_station_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_clean_reason TEXT := TRIM(COALESCE(p_reason, ''));
  v_unlocked_count INT := 0;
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
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc mo khoa bang cong thang!';
  END IF;

  IF p_period_month IS NULL OR p_period_month !~ '^\d{4}-\d{2}$' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Ky cham cong (%) khong dung dinh dang YYYY-MM!', COALESCE(p_period_month, '');
  END IF;

  IF LENGTH(v_clean_reason) < 5 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Bat buoc nhap ly do mo khoa bang cong toi thieu 5 ky tu!';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.payroll_records pr
     WHERE pr.company_id = v_profile.company_id
       AND pr.period_month = p_period_month
       AND (p_station_id IS NULL OR pr.station_id = p_station_id)
       AND (pr.status IN ('POSTED', 'PAID') OR pr.voucher_id IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'PAYROLL_ALREADY_POSTED: Bang luong ky % da ghi so cai, hay dao chung tu luong truoc khi mo khoa bang cong!',
      p_period_month;
  END IF;

  UPDATE public.attendance_records
     SET status = 'DRAFT',
         unlock_reason = v_clean_reason,
         version = version + 1
   WHERE company_id = v_profile.company_id
     AND period_month = p_period_month
     AND (p_station_id IS NULL OR station_id = p_station_id)
     AND status = 'APPROVED';

  GET DIAGNOSTICS v_unlocked_count = ROW_COUNT;

  INSERT INTO public.audit_logs (
    company_id, station_id, actor_id, actor_role, actor_name, actor_email,
    action, action_type, action_name, module, module_name,
    table_name, target_table, record_id, target_id, target_name,
    after_data, details, status, note
  )
  VALUES (
    v_profile.company_id, p_station_id, v_uid, v_role, v_profile.full_name, v_profile.email,
    'UNLOCK_ATTENDANCE', 'UNLOCK_ATTENDANCE', 'Mo khoa bang cong thang ' || p_period_month,
    'HRPayroll', 'Cham cong & Tien luong',
    'attendance_records', 'attendance_records', p_period_month, p_period_month,
    'Bang cong ' || p_period_month,
    jsonb_build_object('period_month', p_period_month, 'station_id', p_station_id, 'unlocked_count', v_unlocked_count, 'reason', v_clean_reason),
    jsonb_build_object('period_month', p_period_month, 'station_id', p_station_id, 'unlocked_count', v_unlocked_count, 'reason', v_clean_reason),
    'SUCCESS', v_clean_reason
  );

  RETURN jsonb_build_object(
    'success', TRUE,
    'period_month', p_period_month,
    'unlocked_count', v_unlocked_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.unlock_attendance_month_rpc(VARCHAR, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unlock_attendance_month_rpc(VARCHAR, TEXT, UUID) TO authenticated;

-- =============================================================================
-- 5. BAO MAT RLS (ENABLE + FORCE RLS, REVOKE anon & DELETE, FAIL-CLOSED)
-- =============================================================================

DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY[
    'system_configs',
    'employees_basic',
    'employees_sensitive',
    'accountant_vault',
    'accountant_vault_logs',
    'audit_logs',
    'attendance_records',
    'payroll_records',
    'compliance_docs',
    'maintenance_logs',
    'tasks',
    'supplier_discount_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', v_tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY;', v_tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon;', v_tbl);
    EXECUTE format('REVOKE DELETE, TRUNCATE ON TABLE public.%I FROM authenticated;', v_tbl);
  END LOOP;
END $$;

-- 5.1 public.system_configs
DROP POLICY IF EXISTS system_configs_select ON public.system_configs;
DROP POLICY IF EXISTS system_configs_write_admin ON public.system_configs;
DROP POLICY IF EXISTS system_configs_insert_admin ON public.system_configs;
DROP POLICY IF EXISTS system_configs_update_admin ON public.system_configs;

CREATE POLICY system_configs_select ON public.system_configs
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
);

CREATE POLICY system_configs_insert_admin ON public.system_configs
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY system_configs_update_admin ON public.system_configs
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 5.2 public.employees_basic
DROP POLICY IF EXISTS employees_basic_select ON public.employees_basic;
DROP POLICY IF EXISTS employees_basic_write_admin ON public.employees_basic;
DROP POLICY IF EXISTS employees_basic_insert_admin ON public.employees_basic;
DROP POLICY IF EXISTS employees_basic_update_admin ON public.employees_basic;

CREATE POLICY employees_basic_select ON public.employees_basic
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
    OR (
      public.current_user_role_code() = 'SALES'
      AND user_profile_id = auth.uid()
    )
  )
);

CREATE POLICY employees_basic_insert_admin ON public.employees_basic
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY employees_basic_update_admin ON public.employees_basic
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 5.3 public.employees_sensitive (chong tu khoa man hinh luong: chi doi AAL2 khi mfa_required = TRUE)
DROP POLICY IF EXISTS employees_sensitive_admin_only ON public.employees_sensitive;
DROP POLICY IF EXISTS employees_sensitive_select_admin ON public.employees_sensitive;
DROP POLICY IF EXISTS employees_sensitive_insert_admin ON public.employees_sensitive;
DROP POLICY IF EXISTS employees_sensitive_update_admin ON public.employees_sensitive;

CREATE POLICY employees_sensitive_select_admin ON public.employees_sensitive
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND public.current_user_passes_mfa_policy()
);

CREATE POLICY employees_sensitive_insert_admin ON public.employees_sensitive
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND public.current_user_passes_mfa_policy()
);

CREATE POLICY employees_sensitive_update_admin ON public.employees_sensitive
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND public.current_user_passes_mfa_policy()
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND public.current_user_passes_mfa_policy()
);

-- 5.4 public.accountant_vault & public.accountant_vault_logs (xoa dieu kien company_id IS NULL, mo cho ca DIRECTOR & ACCOUNTANT)
DROP POLICY IF EXISTS accountant_vault_strict_policy ON public.accountant_vault;
DROP POLICY IF EXISTS accountant_vault_select_admin ON public.accountant_vault;
DROP POLICY IF EXISTS accountant_vault_insert_admin ON public.accountant_vault;
DROP POLICY IF EXISTS accountant_vault_update_admin ON public.accountant_vault;

CREATE POLICY accountant_vault_select_admin ON public.accountant_vault
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND public.current_user_passes_mfa_policy()
);

CREATE POLICY accountant_vault_insert_admin ON public.accountant_vault
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND public.current_user_passes_mfa_policy()
);

CREATE POLICY accountant_vault_update_admin ON public.accountant_vault
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND public.current_user_passes_mfa_policy()
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND public.current_user_passes_mfa_policy()
);

DROP POLICY IF EXISTS accountant_vault_logs_select_strict ON public.accountant_vault_logs;
DROP POLICY IF EXISTS accountant_vault_logs_insert_strict ON public.accountant_vault_logs;

CREATE POLICY accountant_vault_logs_select_strict ON public.accountant_vault_logs
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY accountant_vault_logs_insert_strict ON public.accountant_vault_logs
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND (actor_id IS NULL OR actor_id = auth.uid())
);

-- 5.5 public.audit_logs (DIRECTOR/ACCOUNTANT SELECT; INSERT siet chat actor_id = auth.uid())
DROP POLICY IF EXISTS audit_logs_select_admin ON public.audit_logs;
DROP POLICY IF EXISTS audit_logs_insert_authenticated ON public.audit_logs;

CREATE POLICY audit_logs_select_admin ON public.audit_logs
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY audit_logs_insert_authenticated ON public.audit_logs
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND actor_id = auth.uid()
);

-- 5.6 public.attendance_records
DROP POLICY IF EXISTS attendance_records_select ON public.attendance_records;
DROP POLICY IF EXISTS attendance_records_insert ON public.attendance_records;
DROP POLICY IF EXISTS attendance_records_update ON public.attendance_records;

CREATE POLICY attendance_records_select ON public.attendance_records
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY attendance_records_insert ON public.attendance_records
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
      AND status <> 'APPROVED'
    )
  )
);

CREATE POLICY attendance_records_update ON public.attendance_records
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
      AND status <> 'APPROVED'
    )
  )
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
      AND status <> 'APPROVED'
    )
  )
);

-- 5.7 public.payroll_records (CHI DIRECTOR & ACCOUNTANT; STATION_MGR/SALES = 0 dong)
DROP POLICY IF EXISTS payroll_records_select_admin ON public.payroll_records;
DROP POLICY IF EXISTS payroll_records_insert_admin ON public.payroll_records;
DROP POLICY IF EXISTS payroll_records_update_admin ON public.payroll_records;

CREATE POLICY payroll_records_select_admin ON public.payroll_records
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY payroll_records_insert_admin ON public.payroll_records
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY payroll_records_update_admin ON public.payroll_records
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND status NOT IN ('POSTED', 'PAID')
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND status NOT IN ('POSTED', 'PAID')
);

-- 5.8 public.compliance_docs (STATION_MGR CHI DUOC SELECT, CAM UPDATE/INSERT!)
DROP POLICY IF EXISTS compliance_docs_select ON public.compliance_docs;
DROP POLICY IF EXISTS compliance_docs_insert_admin ON public.compliance_docs;
DROP POLICY IF EXISTS compliance_docs_update_admin ON public.compliance_docs;

CREATE POLICY compliance_docs_select ON public.compliance_docs
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND (
        station_id IS NULL
        OR station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
      )
    )
  )
);

CREATE POLICY compliance_docs_insert_admin ON public.compliance_docs
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY compliance_docs_update_admin ON public.compliance_docs
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 5.9 public.maintenance_logs
DROP POLICY IF EXISTS maintenance_logs_select ON public.maintenance_logs;
DROP POLICY IF EXISTS maintenance_logs_insert ON public.maintenance_logs;
DROP POLICY IF EXISTS maintenance_logs_update ON public.maintenance_logs;

CREATE POLICY maintenance_logs_select ON public.maintenance_logs
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY maintenance_logs_insert ON public.maintenance_logs
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY maintenance_logs_update ON public.maintenance_logs
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

-- 5.10 public.tasks
DROP POLICY IF EXISTS tasks_select ON public.tasks;
DROP POLICY IF EXISTS tasks_insert_admin ON public.tasks;
DROP POLICY IF EXISTS tasks_update ON public.tasks;

CREATE POLICY tasks_select ON public.tasks
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR assignee_id = auth.uid()
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY tasks_insert_admin ON public.tasks
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY tasks_update ON public.tasks
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR assignee_id = auth.uid()
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR assignee_id = auth.uid()
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

-- 5.11 public.supplier_discount_logs (CHI DIRECTOR & ACCOUNTANT; STATION_MGR/SALES = 0 dong)
DROP POLICY IF EXISTS supplier_discount_logs_select_admin ON public.supplier_discount_logs;
DROP POLICY IF EXISTS supplier_discount_logs_insert_admin ON public.supplier_discount_logs;
DROP POLICY IF EXISTS supplier_discount_logs_update_admin ON public.supplier_discount_logs;

CREATE POLICY supplier_discount_logs_select_admin ON public.supplier_discount_logs
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY supplier_discount_logs_insert_admin ON public.supplier_discount_logs
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY supplier_discount_logs_update_admin ON public.supplier_discount_logs
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- =============================================================================
-- 6. STORAGE: BUCKET company-branding & CO LAP vault TREN erp-attachments
-- =============================================================================

-- 6.1 Bucket public-read company-branding (Logo & Favicon; ghi/sua/xoa chi DIRECTOR/ACCOUNTANT cung cong ty)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'company-branding',
  'company-branding',
  TRUE,
  2097152, -- 2 MB
  ARRAY[
    'image/png',
    'image/webp',
    'image/jpeg',
    'image/svg+xml',
    'image/x-icon',
    'image/vnd.microsoft.icon'
  ]
)
ON CONFLICT (id) DO UPDATE SET
  public = TRUE,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS company_branding_public_select ON storage.objects;
DROP POLICY IF EXISTS company_branding_admin_insert ON storage.objects;
DROP POLICY IF EXISTS company_branding_admin_update ON storage.objects;
DROP POLICY IF EXISTS company_branding_admin_delete ON storage.objects;

CREATE POLICY company_branding_public_select ON storage.objects
FOR SELECT TO anon, authenticated
USING (bucket_id = 'company-branding');

CREATE POLICY company_branding_admin_insert ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'company-branding'
  AND public.current_user_is_active()
  AND (storage.foldername(name))[1] = public.current_user_company_id()::TEXT
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY company_branding_admin_update ON storage.objects
FOR UPDATE TO authenticated
USING (
  bucket_id = 'company-branding'
  AND public.current_user_is_active()
  AND (storage.foldername(name))[1] = public.current_user_company_id()::TEXT
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  bucket_id = 'company-branding'
  AND public.current_user_is_active()
  AND (storage.foldername(name))[1] = public.current_user_company_id()::TEXT
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY company_branding_admin_delete ON storage.objects
FOR DELETE TO authenticated
USING (
  bucket_id = 'company-branding'
  AND public.current_user_is_active()
  AND (storage.foldername(name))[1] = public.current_user_company_id()::TEXT
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

-- 6.2 Siet chat erp-attachments: co lap tuyet doi thu muc <company_id>/vault/... va .../vault/... (CHI DIRECTOR/ACCOUNTANT)
DROP POLICY IF EXISTS erp_attachments_select ON storage.objects;
DROP POLICY IF EXISTS erp_attachments_insert ON storage.objects;
DROP POLICY IF EXISTS erp_attachments_delete ON storage.objects;

CREATE POLICY erp_attachments_select ON storage.objects
FOR SELECT TO authenticated
USING (
  bucket_id = 'erp-attachments'
  AND public.current_user_is_active()
  AND (storage.foldername(name))[1] = public.current_user_company_id()::TEXT
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      COALESCE((storage.foldername(name))[2], '') <> 'vault'
      AND COALESCE((storage.foldername(name))[3], '') <> 'vault'
      AND (
        (
          public.current_user_role_code() = 'STATION_MGR'
          AND (storage.foldername(name))[2] = ANY(
            ARRAY(SELECT UNNEST(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))::TEXT)
          )
        )
        OR (
          public.current_user_role_code() = 'SALES'
          AND (
            (storage.foldername(name))[2] IN ('sales-b2b', 'contracts', 'VP')
            OR (storage.foldername(name))[2] = ANY(
              ARRAY(SELECT UNNEST(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))::TEXT)
            )
          )
        )
      )
    )
  )
);

CREATE POLICY erp_attachments_insert ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'erp-attachments'
  AND public.current_user_is_active()
  AND (storage.foldername(name))[1] = public.current_user_company_id()::TEXT
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      COALESCE((storage.foldername(name))[2], '') <> 'vault'
      AND COALESCE((storage.foldername(name))[3], '') <> 'vault'
      AND (
        (
          public.current_user_role_code() = 'STATION_MGR'
          AND (storage.foldername(name))[2] = ANY(
            ARRAY(SELECT UNNEST(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))::TEXT)
          )
        )
        OR (
          public.current_user_role_code() = 'SALES'
          AND (
            (storage.foldername(name))[2] IN ('sales-b2b', 'contracts', 'VP')
            OR (storage.foldername(name))[2] = ANY(
              ARRAY(SELECT UNNEST(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))::TEXT)
            )
          )
        )
      )
    )
  )
);

CREATE POLICY erp_attachments_delete ON storage.objects
FOR DELETE TO authenticated
USING (
  bucket_id = 'erp-attachments'
  AND public.current_user_is_active()
  AND (storage.foldername(name))[1] = public.current_user_company_id()::TEXT
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      owner = auth.uid()
      AND created_at > NOW() - INTERVAL '10 minutes'
      AND COALESCE((storage.foldername(name))[2], '') <> 'vault'
      AND COALESCE((storage.foldername(name))[3], '') <> 'vault'
      AND (
        (
          public.current_user_role_code() = 'STATION_MGR'
          AND (storage.foldername(name))[2] = ANY(
            ARRAY(SELECT UNNEST(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))::TEXT)
          )
        )
        OR (
          public.current_user_role_code() = 'SALES'
          AND (
            (storage.foldername(name))[2] IN ('sales-b2b', 'contracts', 'VP')
            OR (storage.foldername(name))[2] = ANY(
              ARRAY(SELECT UNNEST(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))::TEXT)
            )
          )
        )
      )
    )
  )
);

-- =============================================================================
-- 7. BAT SUPABASE REALTIME PUBLICATION AN TOAN CHO 7 BANG DOT 3C
-- =============================================================================

DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_tbl IN ARRAY ARRAY[
      'system_configs',
      'attendance_records',
      'payroll_records',
      'compliance_docs',
      'maintenance_logs',
      'tasks',
      'supplier_discount_logs'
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
