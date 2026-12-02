-- =============================================================================
-- ROLLBACK 008: HOAN TAC HA TANG TRAM, BCC 3NF, PUMP_NOZZLES & REALTIME
-- Luu y: Khong xoa cac dong seed fuel_categories / chart_of_accounts da ton tai
-- de tranh pha vo khoa ngoai neu da co giao dich tham chieu.
-- =============================================================================

-- 1. Go 6 bang khoi Supabase Realtime publication (an toan neu chua them)
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_tbl IN ARRAY ARRAY[
      'pump_nozzles',
      'tank_calibration_charts',
      'tanks',
      'bcc_volume_tiers',
      'bcc_contracts',
      'stations'
    ]
    LOOP
      IF EXISTS (
        SELECT 1
          FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime'
           AND schemaname = 'public'
           AND tablename = v_tbl
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I;', v_tbl);
      END IF;
    END LOOP;
  END IF;
END $$;

-- 2. Go policies cua Migration 008
DROP POLICY IF EXISTS pump_nozzles_update_admin ON public.pump_nozzles;
DROP POLICY IF EXISTS pump_nozzles_insert_admin ON public.pump_nozzles;
DROP POLICY IF EXISTS pump_nozzles_select_scoped ON public.pump_nozzles;

DROP POLICY IF EXISTS tank_losses_update_admin ON public.tank_losses;

DROP POLICY IF EXISTS tank_charts_delete_admin ON public.tank_calibration_charts;
DROP POLICY IF EXISTS tank_charts_update_admin ON public.tank_calibration_charts;
DROP POLICY IF EXISTS tank_charts_insert_admin ON public.tank_calibration_charts;
DROP POLICY IF EXISTS tank_charts_select ON public.tank_calibration_charts;

DROP POLICY IF EXISTS tanks_update_admin ON public.tanks;
DROP POLICY IF EXISTS tanks_insert_admin ON public.tanks;
DROP POLICY IF EXISTS tanks_select ON public.tanks;

DROP POLICY IF EXISTS bcc_tiers_delete_admin ON public.bcc_volume_tiers;
DROP POLICY IF EXISTS bcc_tiers_update_admin ON public.bcc_volume_tiers;
DROP POLICY IF EXISTS bcc_tiers_insert_admin ON public.bcc_volume_tiers;
DROP POLICY IF EXISTS bcc_tiers_select_scoped ON public.bcc_volume_tiers;

DROP POLICY IF EXISTS bcc_contracts_update_admin ON public.bcc_contracts;
DROP POLICY IF EXISTS bcc_contracts_insert_admin ON public.bcc_contracts;
DROP POLICY IF EXISTS bcc_contracts_select_scoped ON public.bcc_contracts;

DROP POLICY IF EXISTS stations_update_admin ON public.stations;
DROP POLICY IF EXISTS stations_insert_admin ON public.stations;
DROP POLICY IF EXISTS stations_select ON public.stations;

-- 3. Go triggers & ham trigger cua Migration 008
DROP TRIGGER IF EXISTS trg_tank_charts_match_tank_station ON public.tank_calibration_charts;
DROP FUNCTION IF EXISTS public.validate_tank_chart_matches_tank_station();

DROP TRIGGER IF EXISTS trg_tanks_validate_and_lock ON public.tanks;
DROP FUNCTION IF EXISTS public.validate_and_lock_tank_changes();

DROP TRIGGER IF EXISTS trg_pump_nozzles_updated_at ON public.pump_nozzles;
DROP TRIGGER IF EXISTS trg_bcc_volume_tiers_updated_at ON public.bcc_volume_tiers;
DROP TRIGGER IF EXISTS trg_bcc_contracts_updated_at ON public.bcc_contracts;

DROP TRIGGER IF EXISTS trg_bcc_volume_tiers_no_overlap ON public.bcc_volume_tiers;
DROP FUNCTION IF EXISTS public.validate_bcc_volume_tier_no_overlap();

DROP TRIGGER IF EXISTS trg_bcc_contracts_require_bcc_station ON public.bcc_contracts;
DROP FUNCTION IF EXISTS public.validate_bcc_contract_refs();

-- 4. Go RPC & helper moi
DROP FUNCTION IF EXISTS public.update_station_rpc(UUID, JSONB);
DROP FUNCTION IF EXISTS public.seed_company_station_infrastructure_catalog(UUID);

-- 5. Go 3 bang moi theo thu tu phu thuoc khoa ngoai
DROP TABLE IF EXISTS public.pump_nozzles;
DROP TABLE IF EXISTS public.bcc_volume_tiers;
DROP TABLE IF EXISTS public.bcc_contracts;

-- 6. Go rang buoc & cot bo sung tren tanks, tank_losses, stations
ALTER TABLE public.tanks DROP CONSTRAINT IF EXISTS uq_tanks_company_station_id;
ALTER TABLE public.tanks DROP COLUMN IF EXISTS allowed_loss_percent;

ALTER TABLE public.tank_losses DROP COLUMN IF EXISTS note;
ALTER TABLE public.tank_losses DROP COLUMN IF EXISTS dip_unit;
ALTER TABLE public.tank_losses DROP COLUMN IF EXISTS dip_value;

ALTER TABLE public.stations DROP CONSTRAINT IF EXISTS uq_stations_company_id;
ALTER TABLE public.stations DROP COLUMN IF EXISTS manager_name;
ALTER TABLE public.stations DROP COLUMN IF EXISTS phone;
ALTER TABLE public.stations DROP COLUMN IF EXISTS default_qr_bank_account;
ALTER TABLE public.stations DROP COLUMN IF EXISTS safe_cash_limit;

-- 7. Khoi phuc lai policies goc cua stations / tanks / tank_calibration_charts tu 003 & 004
CREATE POLICY stations_select ON public.stations FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY stations_write_admin ON public.stations FOR ALL TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY tanks_select ON public.tanks FOR SELECT TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR ((SELECT role FROM public.auth_user_context()) = 'STATION_MGR' AND station_id = ANY(COALESCE((SELECT allowed_station_ids FROM public.auth_user_context()), ARRAY[]::UUID[])))
  )
);

CREATE POLICY tanks_write ON public.tanks FOR ALL TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY tank_charts_select ON public.tank_calibration_charts FOR SELECT TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (
    (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
    OR ((SELECT role FROM public.auth_user_context()) = 'STATION_MGR' AND station_id = ANY(COALESCE((SELECT allowed_station_ids FROM public.auth_user_context()), ARRAY[]::UUID[])))
  )
);

CREATE POLICY tank_charts_write_admin ON public.tank_calibration_charts FOR ALL TO authenticated
USING (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = (SELECT company_id FROM public.auth_user_context())
  AND (SELECT role FROM public.auth_user_context()) IN ('DIRECTOR', 'ACCOUNTANT')
);
