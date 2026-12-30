-- =============================================================================
-- Migration 036: Tối ưu tốc độ & nâng statement_timeout cho Bulk GDT Posting RPC
-- - Nâng statement_timeout lên 60s cho post_sales_batch_from_gdt_rpc & post_purchase_batch_from_gdt_rpc
--   (tránh bị Supabase ngắt mặc định 8s gây fallback về vòng lặp 1-tờ/1-HTTP rất chậm)
-- - Nâng statement_timeout lên 30s cho post_sales_from_gdt_rpc & post_purchase_from_gdt_rpc
-- - Bổ sung index cho các cột tra cứu nóng trong vòng lặp ghi sổ lô (idempotency_key, partner_id)
-- =============================================================================

ALTER FUNCTION public.post_sales_batch_from_gdt_rpc(JSONB) SET statement_timeout = '60s';
ALTER FUNCTION public.post_purchase_batch_from_gdt_rpc(JSONB) SET statement_timeout = '60s';
ALTER FUNCTION public.post_sales_from_gdt_rpc(JSONB) SET statement_timeout = '30s';
ALTER FUNCTION public.post_purchase_from_gdt_rpc(JSONB) SET statement_timeout = '30s';

CREATE INDEX IF NOT EXISTS idx_sales_invoices_company_idem
  ON public.sales_invoices (company_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_purchase_invoices_company_idem
  ON public.purchase_invoices (company_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_b2b_customers_company_partner
  ON public.b2b_customers (company_id, partner_id)
  WHERE partner_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_vouchers_company_idem
  ON public.vouchers (company_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
