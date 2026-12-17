-- =============================================================================
-- ROLLBACK 021: XOA 3 BANG SO VON THUC CO DONG & TRUY VET GIAI NGAN DU NCC
-- =============================================================================

DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  FOR v_tbl IN SELECT unnest(ARRAY[
    'supplier_disbursement_audits',
    'shareholder_capital_txs',
    'shareholder_profiles'
  ])
  LOOP
    IF EXISTS (
      SELECT 1
        FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = v_tbl
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', v_tbl);
    END IF;
  END LOOP;
END $$;

DROP TABLE IF EXISTS public.supplier_disbursement_audits CASCADE;
DROP TABLE IF EXISTS public.shareholder_capital_txs CASCADE;
DROP TABLE IF EXISTS public.shareholder_profiles CASCADE;
