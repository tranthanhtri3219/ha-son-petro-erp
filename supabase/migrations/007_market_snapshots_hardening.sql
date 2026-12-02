-- =============================================================================
-- MIGRATION 007: MARKET SNAPSHOTS HARDENING (FORCE RLS, RBAC & REALTIME)
-- Sia chat phan quyen bang dung chung public.market_snapshots:
--   - ENABLE + FORCE ROW LEVEL SECURITY, REVOKE ALL FROM anon.
--   - SELECT: Moi tai khoan ACTIVE cung company_id deu doc duoc ban tin dung chung.
--   - INSERT / UPDATE: Chi DIRECTOR va ACCOUNTANT (ACTIVE, cung company_id) duoc ghi/upsert,
--     chan tuyet doi tai khoan tram (STATION_MGR / SALES) ghi de nguoc ban tin toan cong ty.
--   - DELETE: Khong cap policy DELETE & thu hoi quyen DELETE tu client.
--   - Bat Supabase Realtime publication an toan cho public.market_snapshots.
-- =============================================================================

-- 1. Bat & cuong che Row Level Security + thu hoi quyen anon / DELETE client
ALTER TABLE public.market_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_snapshots FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.market_snapshots FROM anon;
REVOKE DELETE, TRUNCATE ON TABLE public.market_snapshots FROM authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.market_snapshots TO authenticated;

-- 2. Go bo cac policy cu cua Migration 005 & policy trung ten (idempotent)
DROP POLICY IF EXISTS market_snapshots_select_company ON public.market_snapshots;
DROP POLICY IF EXISTS market_snapshots_insert_company ON public.market_snapshots;
DROP POLICY IF EXISTS market_snapshots_update_company ON public.market_snapshots;
DROP POLICY IF EXISTS market_snapshots_insert_admin ON public.market_snapshots;
DROP POLICY IF EXISTS market_snapshots_update_admin ON public.market_snapshots;
DROP POLICY IF EXISTS market_snapshots_delete_company ON public.market_snapshots;
DROP POLICY IF EXISTS market_snapshots_delete_admin ON public.market_snapshots;

-- 2.1 SELECT: Moi tai khoan ACTIVE cung company_id duoc doc
CREATE POLICY market_snapshots_select_company ON public.market_snapshots
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
);

-- 2.2 INSERT: Chi DIRECTOR va ACCOUNTANT (ACTIVE, cung company_id) duoc chen moi
CREATE POLICY market_snapshots_insert_admin ON public.market_snapshots
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
  AND (updated_by IS NULL OR updated_by = auth.uid())
);

-- 2.3 UPDATE: Chi DIRECTOR va ACCOUNTANT (ACTIVE, cung company_id) duoc cap nhat / upsert
CREATE POLICY market_snapshots_update_admin ON public.market_snapshots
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
  AND (updated_by IS NULL OR updated_by = auth.uid())
);

-- 2.4 DELETE: Khong tao policy DELETE -> mac dinh chan tuyet doi xoa cung tu client

-- 3. Bat Supabase Realtime publication an toan (khong loi neu da ton tai)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
        FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = 'market_snapshots'
    ) THEN
      EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.market_snapshots;';
    END IF;
  END IF;
END $$;
