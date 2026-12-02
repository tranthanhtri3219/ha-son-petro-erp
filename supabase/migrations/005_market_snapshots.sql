-- =============================================================================
-- MIGRATION 005: SHARED MARKET SNAPSHOTS CACHE (MULTI-TENANT RLS)
-- Luu tru du lieu gia dau the gioi, ty gia VCB va du bao thi truong dung chung
-- theo tung cong ty (company_id) cho phan he Bang tin thi truong.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.market_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  snapshot_key VARCHAR(64) NOT NULL DEFAULT 'WORLD_MACRO_TICKERS',
  payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  source VARCHAR(40) NOT NULL DEFAULT 'AI_MARKET_PROXY',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (company_id, snapshot_key)
);

CREATE INDEX IF NOT EXISTS idx_market_snapshots_company_key_updated
  ON public.market_snapshots (company_id, snapshot_key, updated_at DESC);

CREATE OR REPLACE FUNCTION public.stamp_market_snapshot_metadata()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_ctx_company UUID;
BEGIN
  v_ctx_company := public.current_user_company_id();
  IF v_ctx_company IS NOT NULL THEN
    NEW.company_id := v_ctx_company;
  END IF;
  IF auth.uid() IS NOT NULL THEN
    NEW.updated_by := auth.uid();
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_market_snapshots_stamp ON public.market_snapshots;
CREATE TRIGGER trg_market_snapshots_stamp
BEFORE INSERT OR UPDATE ON public.market_snapshots
FOR EACH ROW EXECUTE FUNCTION public.stamp_market_snapshot_metadata();

ALTER TABLE public.market_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_snapshots FORCE ROW LEVEL SECURITY;

-- Moi tai khoan ACTIVE thuoc cung cong ty deu doc duoc snapshot dung chung
DROP POLICY IF EXISTS market_snapshots_select_company ON public.market_snapshots;
CREATE POLICY market_snapshots_select_company ON public.market_snapshots
FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
);

-- Tai khoan ACTIVE cung cong ty (DIRECTOR/ACCOUNTANT hoac nguoi kich hoat dong bo) ghi/upsert duoc
DROP POLICY IF EXISTS market_snapshots_insert_company ON public.market_snapshots;
CREATE POLICY market_snapshots_insert_company ON public.market_snapshots
FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (updated_by IS NULL OR updated_by = auth.uid())
);

DROP POLICY IF EXISTS market_snapshots_update_company ON public.market_snapshots;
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

REVOKE ALL ON public.market_snapshots FROM anon;
GRANT SELECT, INSERT, UPDATE ON public.market_snapshots TO authenticated;
