-- ============================================================================
-- ROLLBACK 033: MISA-STYLE UNPOST -> EDIT -> REPOST / DELETE DRAFT WORKFLOW
-- ============================================================================
DROP FUNCTION IF EXISTS public.delete_draft_voucher_rpc(UUID, TEXT);
DROP FUNCTION IF EXISTS public.repost_draft_voucher_rpc(UUID);
DROP FUNCTION IF EXISTS public.update_draft_voucher_rpc(UUID, DATE, TEXT, UUID, BOOLEAN, UUID, BOOLEAN, JSONB);
DROP FUNCTION IF EXISTS public.unpost_voucher_rpc(UUID, TEXT);
DROP FUNCTION IF EXISTS public.get_voucher_detail_rpc(UUID);
DROP FUNCTION IF EXISTS public._get_company_lock_date(UUID);
