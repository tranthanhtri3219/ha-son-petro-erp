-- =============================================================================
-- ROLLBACK 007: HOAN TAC HARDENING & REALTIME CUA public.market_snapshots
-- Khoi phuc lai trang thai policies va publication giong Migration 005.
-- =============================================================================

-- 1. Go public.market_snapshots khoi Supabase Realtime publication (an toan neu chua them)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF EXISTS (
      SELECT 1
        FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = 'market_snapshots'
    ) THEN
      EXECUTE 'ALTER PUBLICATION supabase_realtime DROP TABLE public.market_snapshots;';
    END IF;
  END IF;
END $$;

-- 2. Go cac policy siet quyen cua Migration 007
DROP POLICY IF EXISTS market_snapshots_update_admin ON public.market_snapshots;
DROP POLICY IF EXISTS market_snapshots_insert_admin ON public.market_snapshots;
DROP POLICY IF EXISTS market_snapshots_select_company ON public.market_snapshots;

-- 3. Khoi phuc lai 3 policy ban dau cua Migration 005
CREATE POLICY market_snapshots_select_company ON public.market_snapshots
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
);

CREATE POLICY market_snapshots_insert_company ON public.market_snapshots
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (updated_by IS NULL OR updated_by = auth.uid())
);

CREATE POLICY market_snapshots_update_company ON public.market_snapshots
FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (updated_by IS NULL OR updated_by = auth.uid())
);

-- Giu nguyen trang thai bao mat toi thieu tu Migration 005
ALTER TABLE public.market_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_snapshots FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.market_snapshots FROM anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.market_snapshots TO authenticated;
