-- =============================================================================
-- MIGRATION 016: DAT HANG XANG DAU (NHUONG QUYEN PETROLIMEX), BANG CHIET KHAU
--                NGAY, DE XUAT MUA HANG (DXMH) & LIEN THONG DE NGHI THANH TOAN
-- ERP Xang Dau Ha Son Petro — Single Source of Truth, Multi-Company, RLS Fail-Closed
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. BANG CHIET KHAU DAU MOI HANG NGAY (public.supplier_discount_schedules)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.supplier_discount_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  supplier_id UUID NULL REFERENCES public.partners(id) ON DELETE RESTRICT,
  supplier_name TEXT NOT NULL DEFAULT 'CÔNG TY TNHH MTV PETROLIMEX SÀI GÒN',
  depot_name TEXT NOT NULL DEFAULT 'Kho Petrolimex NB',
  effective_date DATE NOT NULL,
  price_zone SMALLINT NOT NULL DEFAULT 1 CHECK (price_zone IN (1, 2)),
  items JSONB NOT NULL DEFAULT '[]'::JSONB,
  source_method VARCHAR(30) NOT NULL DEFAULT 'MANUAL'
    CHECK (source_method IN ('MANUAL', 'OCR_IMAGE', 'TEXT_PARSE_AI', 'ZALO_TEXT')),
  note TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_name TEXT,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_supplier_discount_daily UNIQUE (company_id, supplier_name, depot_name, effective_date)
);

CREATE INDEX IF NOT EXISTS idx_supplier_discount_comp_date
  ON public.supplier_discount_schedules (company_id, effective_date DESC, created_at DESC);

-- -----------------------------------------------------------------------------
-- 2. DE XUAT MUA HANG (public.fuel_purchase_requisitions)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fuel_purchase_requisitions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NULL,
  requisition_no VARCHAR(60) NOT NULL,
  requisition_date DATE NOT NULL DEFAULT ((NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE),
  supplier_id UUID NULL REFERENCES public.partners(id) ON DELETE RESTRICT,
  supplier_name TEXT NOT NULL DEFAULT 'CÔNG TY TNHH MTV PETROLIMEX SÀI GÒN',
  depot_name TEXT NOT NULL DEFAULT 'Kho Petrolimex NB',
  expected_delivery_date DATE NOT NULL DEFAULT ((NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE),
  discount_schedule_id UUID NULL REFERENCES public.supplier_discount_schedules(id) ON DELETE SET NULL,
  items JSONB NOT NULL DEFAULT '[]'::JSONB,
  total_liters NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (total_liters >= 0),
  total_amount NUMERIC(18,0) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  reason TEXT,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('DRAFT', 'PENDING', 'APPROVED', 'REJECTED', 'CONVERTED')),
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_name TEXT,
  approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_by_name TEXT,
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT,
  idempotency_key TEXT UNIQUE,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_fuel_purchase_requisitions_no UNIQUE (company_id, requisition_no),
  CONSTRAINT fk_fuel_req_company_station
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_fuel_req_comp_date
  ON public.fuel_purchase_requisitions (company_id, requisition_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_fuel_req_comp_status
  ON public.fuel_purchase_requisitions (company_id, status);

-- -----------------------------------------------------------------------------
-- 3. DON DAT HANG XANG DAU (public.fuel_purchase_orders — So: 01-11.12/2026/DDH)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.fuel_purchase_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  station_id UUID NULL,
  requisition_id UUID NULL REFERENCES public.fuel_purchase_requisitions(id) ON DELETE SET NULL,
  discount_schedule_id UUID NULL REFERENCES public.supplier_discount_schedules(id) ON DELETE SET NULL,
  order_no VARCHAR(60) NOT NULL,
  order_date DATE NOT NULL DEFAULT ((NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE),
  supplier_id UUID NULL REFERENCES public.partners(id) ON DELETE RESTRICT,
  supplier_name TEXT NOT NULL DEFAULT 'CÔNG TY TNHH MTV PETROLIMEX SÀI GÒN',
  depot_name TEXT NOT NULL DEFAULT 'Kho Petrolimex NB',
  vehicle_info TEXT NOT NULL DEFAULT 'Thông báo khi nhận hàng',
  receiver_info TEXT NOT NULL DEFAULT 'Thông báo khi nhận hàng',
  delivery_date DATE NOT NULL DEFAULT ((NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::DATE),
  payment_terms TEXT NOT NULL DEFAULT 'Theo thỏa thuận giữa hai bên',
  items JSONB NOT NULL DEFAULT '[]'::JSONB,
  total_liters NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (total_liters >= 0),
  total_amount NUMERIC(18,0) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
  note TEXT,
  status VARCHAR(24) NOT NULL DEFAULT 'SENT'
    CHECK (status IN ('DRAFT', 'SENT', 'DELIVERING', 'RECEIVED', 'CANCELLED')),
  linked_request_id UUID NULL REFERENCES public.requests(id) ON DELETE SET NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by_name TEXT,
  idempotency_key TEXT UNIQUE,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_fuel_purchase_orders_no UNIQUE (company_id, order_no),
  CONSTRAINT fk_fuel_po_company_station
    FOREIGN KEY (company_id, station_id)
    REFERENCES public.stations (company_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_fuel_po_comp_date
  ON public.fuel_purchase_orders (company_id, order_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_fuel_po_comp_status
  ON public.fuel_purchase_orders (company_id, status);

-- -----------------------------------------------------------------------------
-- 4. MO RONG BANG public.requests DE LIEN THONG DE NGHI THANH TOAN TU DDH / HD 331
-- -----------------------------------------------------------------------------
ALTER TABLE public.requests
  ADD COLUMN IF NOT EXISTS purchase_order_id UUID NULL REFERENCES public.fuel_purchase_orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS purchase_order_no VARCHAR(60) NULL,
  ADD COLUMN IF NOT EXISTS linked_invoice_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
  ADD COLUMN IF NOT EXISTS payment_line_items JSONB NOT NULL DEFAULT '[]'::JSONB,
  ADD COLUMN IF NOT EXISTS payment_method VARCHAR(30) NOT NULL DEFAULT 'BANK_TRANSFER',
  ADD COLUMN IF NOT EXISTS due_date DATE NULL,
  ADD COLUMN IF NOT EXISTS beneficiary_bank_account TEXT NULL,
  ADD COLUMN IF NOT EXISTS beneficiary_bank_name TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_requests_purchase_order_id
  ON public.requests (company_id, purchase_order_id)
  WHERE purchase_order_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 5. RLS ENABLE + FORCE + REVOKE ANON CHO 3 BANG MOI
-- -----------------------------------------------------------------------------
REVOKE ALL ON public.supplier_discount_schedules FROM PUBLIC, anon;
REVOKE ALL ON public.fuel_purchase_requisitions FROM PUBLIC, anon;
REVOKE ALL ON public.fuel_purchase_orders FROM PUBLIC, anon;

GRANT SELECT, INSERT, UPDATE ON public.supplier_discount_schedules TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.fuel_purchase_requisitions TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.fuel_purchase_orders TO authenticated;

ALTER TABLE public.supplier_discount_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_discount_schedules FORCE ROW LEVEL SECURITY;

ALTER TABLE public.fuel_purchase_requisitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fuel_purchase_requisitions FORCE ROW LEVEL SECURITY;

ALTER TABLE public.fuel_purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fuel_purchase_orders FORCE ROW LEVEL SECURITY;

-- 5.1 RLS: supplier_discount_schedules
DROP POLICY IF EXISTS supplier_discount_schedules_select ON public.supplier_discount_schedules;
DROP POLICY IF EXISTS supplier_discount_schedules_insert ON public.supplier_discount_schedules;
DROP POLICY IF EXISTS supplier_discount_schedules_update ON public.supplier_discount_schedules;

CREATE POLICY supplier_discount_schedules_select ON public.supplier_discount_schedules
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES', 'STATION_MGR')
);

CREATE POLICY supplier_discount_schedules_insert ON public.supplier_discount_schedules
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
);

CREATE POLICY supplier_discount_schedules_update ON public.supplier_discount_schedules
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
);

-- 5.2 RLS: fuel_purchase_requisitions
DROP POLICY IF EXISTS fuel_purchase_requisitions_select ON public.fuel_purchase_requisitions;
DROP POLICY IF EXISTS fuel_purchase_requisitions_insert ON public.fuel_purchase_requisitions;
DROP POLICY IF EXISTS fuel_purchase_requisitions_update ON public.fuel_purchase_requisitions;

CREATE POLICY fuel_purchase_requisitions_select ON public.fuel_purchase_requisitions
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND (station_id IS NULL OR station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[])))
    )
  )
);

CREATE POLICY fuel_purchase_requisitions_insert ON public.fuel_purchase_requisitions
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND (station_id IS NULL OR station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[])))
    )
  )
);

CREATE POLICY fuel_purchase_requisitions_update ON public.fuel_purchase_requisitions
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'SALES'
      AND status IN ('DRAFT', 'PENDING', 'CONVERTED')
    )
  )
);

-- 5.3 RLS: fuel_purchase_orders
DROP POLICY IF EXISTS fuel_purchase_orders_select ON public.fuel_purchase_orders;
DROP POLICY IF EXISTS fuel_purchase_orders_insert ON public.fuel_purchase_orders;
DROP POLICY IF EXISTS fuel_purchase_orders_update ON public.fuel_purchase_orders;

CREATE POLICY fuel_purchase_orders_select ON public.fuel_purchase_orders
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND (station_id IS NULL OR station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[])))
    )
  )
);

CREATE POLICY fuel_purchase_orders_insert ON public.fuel_purchase_orders
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
);

CREATE POLICY fuel_purchase_orders_update ON public.fuel_purchase_orders
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
)
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES')
);

-- 5.4 Bat Realtime cho 3 bang moi (idempotent)
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOR v_tbl IN SELECT unnest(ARRAY[
    'supplier_discount_schedules',
    'fuel_purchase_requisitions',
    'fuel_purchase_orders'
  ])
  LOOP
    IF NOT EXISTS (
      SELECT 1
        FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = v_tbl
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_tbl);
    END IF;
  END LOOP;
END $$;
