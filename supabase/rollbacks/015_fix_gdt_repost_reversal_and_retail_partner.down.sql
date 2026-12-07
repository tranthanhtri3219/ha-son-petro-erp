-- =============================================================================
-- ROLLBACK 015: CHI CAN CHAY LAI PHAN 4.2, 4.5, 4.6 CUA MIGRATION 010 NEU ROLLBACK
-- =============================================================================
-- Khong xoa cot/bang nao trong 015 (chi CREATE OR REPLACE 3 RPC:
-- reverse_voucher_rpc, post_purchase_from_gdt_rpc, post_sales_from_gdt_rpc).
-- De rollback, thuc thi lai dinh nghia 3 ham tuong ung trong:
--   supabase/migrations/010_accounting_invoices_bcc.sql
SELECT 'Run sections 4.2, 4.5, 4.6 of 010_accounting_invoices_bcc.sql to restore previous RPC definitions' AS rollback_note;
