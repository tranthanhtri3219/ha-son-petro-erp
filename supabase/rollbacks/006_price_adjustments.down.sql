-- =============================================================================
-- ROLLBACK 006: GO BO BANG, RPC, TRIGGER, REALTIME & STORAGE POLICIES KY GIA
-- Luu y: Khong xoa bucket storage.buckets neu da co objects ton tai; chi go policy.
-- =============================================================================

-- 1. Go Storage RLS policies cua bucket 'price-notices'
DROP POLICY IF EXISTS price_notices_delete ON storage.objects;
DROP POLICY IF EXISTS price_notices_insert ON storage.objects;
DROP POLICY IF EXISTS price_notices_select ON storage.objects;

-- 2. Go khoi Supabase Realtime publication (an toan neu chua them)
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_tbl IN ARRAY ARRAY['price_adjustments', 'price_adjustment_station_acks']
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

-- 3. Go 3 RPC
DROP FUNCTION IF EXISTS public.void_price_adjustment_rpc(UUID, TEXT);
DROP FUNCTION IF EXISTS public.acknowledge_price_adjustment_rpc(UUID, UUID, TEXT);
DROP FUNCTION IF EXISTS public.publish_price_adjustment_rpc(JSONB);

-- 4. Go triggers & ham trigger
DROP TRIGGER IF EXISTS trg_price_adjustments_no_hard_delete ON public.price_adjustments;
DROP FUNCTION IF EXISTS public.prevent_hard_delete_published_price_adjustment();

DROP TRIGGER IF EXISTS trg_price_adjustment_station_acks_updated_at ON public.price_adjustment_station_acks;
DROP TRIGGER IF EXISTS trg_price_adjustment_items_updated_at ON public.price_adjustment_items;
DROP TRIGGER IF EXISTS trg_price_adjustments_updated_at ON public.price_adjustments;

-- 5. Go RLS policies
DROP POLICY IF EXISTS price_adj_acks_update_scoped ON public.price_adjustment_station_acks;
DROP POLICY IF EXISTS price_adj_acks_insert_admin ON public.price_adjustment_station_acks;
DROP POLICY IF EXISTS price_adj_acks_select_scoped ON public.price_adjustment_station_acks;

DROP POLICY IF EXISTS price_adj_items_delete_draft_only ON public.price_adjustment_items;
DROP POLICY IF EXISTS price_adj_items_update_admin ON public.price_adjustment_items;
DROP POLICY IF EXISTS price_adj_items_write_admin ON public.price_adjustment_items;
DROP POLICY IF EXISTS price_adj_items_select_company ON public.price_adjustment_items;

DROP POLICY IF EXISTS price_adjustments_delete_draft_only ON public.price_adjustments;
DROP POLICY IF EXISTS price_adjustments_update_admin ON public.price_adjustments;
DROP POLICY IF EXISTS price_adjustments_insert_admin ON public.price_adjustments;
DROP POLICY IF EXISTS price_adjustments_select_company ON public.price_adjustments;

-- 6. Go 3 bang theo thu tu phu thuoc khoa ngoai
DROP TABLE IF EXISTS public.price_adjustment_station_acks;
DROP TABLE IF EXISTS public.price_adjustment_items;
DROP TABLE IF EXISTS public.price_adjustments;
