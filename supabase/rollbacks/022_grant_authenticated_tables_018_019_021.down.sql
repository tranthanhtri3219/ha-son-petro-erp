-- =============================================================================
-- ROLLBACK 022: THU HOI QUYEN GRANT CUA MIGRATION 022
-- =============================================================================

REVOKE SELECT, INSERT, UPDATE, DELETE ON public.station_invoice_serials FROM authenticated;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.purchase_invoice_allocations FROM authenticated;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.recurring_payment_schedules FROM authenticated;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.recurring_payment_logs FROM authenticated;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.shareholder_profiles FROM authenticated;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.shareholder_capital_txs FROM authenticated;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.supplier_disbursement_audits FROM authenticated;
