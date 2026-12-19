-- =============================================================================
-- MIGRATION 022: CAP QUYEN TABLE-LEVEL GRANT CHO ROLE authenticated
--                TREN 7 BANG MOI CUA MIGRATION 018, 019, 021
--                (GIU NGUYEN REVOKE ALL FROM anon + FORCE ROW LEVEL SECURITY)
-- =============================================================================
-- Luu y:
--   - Ca 7 bang ben duoi da bat ENABLE + FORCE ROW LEVEL SECURITY va policy
--     fail-closed theo company_id + role_code (DIRECTOR/ACCOUNTANT).
--   - Trong PostgreSQL, role `authenticated` can quyen table-level GRANT truoc
--     khi RLS policy duoc danh gia; thieu GRANT gay loi 403 `permission denied`.
-- =============================================================================

GRANT SELECT, INSERT, UPDATE, DELETE ON public.station_invoice_serials TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.purchase_invoice_allocations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.recurring_payment_schedules TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.recurring_payment_logs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shareholder_profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shareholder_capital_txs TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.supplier_disbursement_audits TO authenticated;

-- Dam bao tuyet doi anon khong co quyen truy cap
REVOKE ALL ON public.station_invoice_serials FROM anon;
REVOKE ALL ON public.purchase_invoice_allocations FROM anon;
REVOKE ALL ON public.recurring_payment_schedules FROM anon;
REVOKE ALL ON public.recurring_payment_logs FROM anon;
REVOKE ALL ON public.shareholder_profiles FROM anon;
REVOKE ALL ON public.shareholder_capital_txs FROM anon;
REVOKE ALL ON public.supplier_disbursement_audits FROM anon;
