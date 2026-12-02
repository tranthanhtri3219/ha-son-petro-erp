-- =============================================================================
-- ROLLBACK 002: XOA RPC, TRIGGERS TOAN VEN SO CAI & AUDIT LOGS
-- =============================================================================

DROP FUNCTION IF EXISTS public.reverse_voucher_rpc(UUID, DATE, TEXT, TEXT, BOOLEAN, TEXT);
DROP FUNCTION IF EXISTS public.approve_request_rpc(UUID, INT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.submit_shift_m16_rpc(JSONB);
DROP FUNCTION IF EXISTS public.post_voucher_rpc(JSONB);
DROP FUNCTION IF EXISTS public.apply_voucher_to_period_balances_tx(UUID);
DROP FUNCTION IF EXISTS public.next_voucher_no_tx(UUID, TEXT, DATE);

DROP TRIGGER IF EXISTS trg_verify_voucher_on_lines ON public.voucher_lines;
DROP TRIGGER IF EXISTS trg_verify_voucher_on_vouchers ON public.vouchers;
DROP FUNCTION IF EXISTS public.verify_posted_voucher_integrity();

DROP TRIGGER IF EXISTS trg_voucher_lines_immutable ON public.voucher_lines;
DROP FUNCTION IF EXISTS public.enforce_voucher_lines_append_only();

DROP TRIGGER IF EXISTS trg_vouchers_immutable ON public.vouchers;
DROP FUNCTION IF EXISTS public.enforce_vouchers_append_only();

DROP TABLE IF EXISTS public.audit_logs CASCADE;
