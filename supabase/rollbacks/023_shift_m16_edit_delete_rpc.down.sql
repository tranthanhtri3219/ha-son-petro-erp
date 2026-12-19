-- =============================================================================
-- ROLLBACK 023: GO BO RPC SUA & XOA CA CHOT M16
-- =============================================================================

DROP FUNCTION IF EXISTS public.update_shift_m16_rpc(UUID, JSONB);
DROP FUNCTION IF EXISTS public.delete_shift_m16_rpc(UUID, TEXT);
DROP FUNCTION IF EXISTS public._calc_shift_tank_deductions(UUID, UUID, JSONB);
