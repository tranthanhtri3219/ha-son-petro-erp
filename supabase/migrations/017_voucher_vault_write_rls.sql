-- =============================================================================
-- MIGRATION 017: BO SUNG RLS GHI (INSERT / UPDATE) & REALTIME CHO KHO CHUNG TU
--                (public.voucher_vault) — DAM BAO SINGLE SOURCE OF TRUTH
-- ERP Xang Dau Ha Son Petro — Multi-Company, Station Fail-Closed, Zero Anon
-- =============================================================================

ALTER TABLE public.voucher_vault ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voucher_vault FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.voucher_vault FROM anon;

-- 1. Policy SELECT (giu chat fail-closed + kiem tra ACTIVE)
DROP POLICY IF EXISTS voucher_vault_select ON public.voucher_vault;
CREATE POLICY voucher_vault_select ON public.voucher_vault
FOR SELECT TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

-- 2. Policy INSERT (cho phep DIRECTOR / ACCOUNTANT toan cong ty; STATION_MGR / SALES theo tram duoc gan)
DROP POLICY IF EXISTS voucher_vault_insert ON public.voucher_vault;
CREATE POLICY voucher_vault_insert ON public.voucher_vault
FOR INSERT TO authenticated
WITH CHECK (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

-- 3. Policy UPDATE (cho phep cap nhat metadata / in an / dinh kem cung company_id)
DROP POLICY IF EXISTS voucher_vault_update ON public.voucher_vault;
CREATE POLICY voucher_vault_update ON public.voucher_vault
FOR UPDATE TO authenticated
USING (
  public.current_user_is_active()
  AND company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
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
    OR (
      public.current_user_role_code() IN ('STATION_MGR', 'SALES')
      AND station_id IS NOT NULL
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

-- 4. Index ho tro tra cuu nhanh theo cong ty & ngay chung tu
CREATE INDEX IF NOT EXISTS idx_voucher_vault_company_date
  ON public.voucher_vault (company_id, voucher_date DESC, created_at DESC);

-- 5. Bat Realtime cho voucher_vault (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime'
       AND schemaname = 'public'
       AND tablename = 'voucher_vault'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.voucher_vault;
  END IF;
END $$;
