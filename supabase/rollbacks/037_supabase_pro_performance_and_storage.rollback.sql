-- Rollback Migration 037: Khôi phục về cấu hình trước khi tối ưu Supabase Pro

DROP FUNCTION IF EXISTS public.get_gdt_invoices_summary_rpc(TEXT, DATE, DATE, TEXT, TEXT, BOOLEAN, BOOLEAN, TEXT);

DROP INDEX IF EXISTS public.idx_gdt_invoices_comp_dir_date_status;
DROP INDEX IF EXISTS public.idx_gdt_invoices_comp_series_no;
DROP INDEX IF EXISTS public.idx_gdt_invoices_comp_missing_xml;
DROP INDEX IF EXISTS public.idx_purchase_invoices_comp_date;
DROP INDEX IF EXISTS public.idx_sales_invoices_comp_date;
DROP INDEX IF EXISTS public.idx_vouchers_comp_date_status;

ALTER FUNCTION public.post_sales_batch_from_gdt_rpc(JSONB) SET statement_timeout = '60s';
ALTER FUNCTION public.post_purchase_batch_from_gdt_rpc(JSONB) SET statement_timeout = '60s';
ALTER FUNCTION public.post_vouchers_batch_rpc(JSONB) SET statement_timeout = '60s';
ALTER FUNCTION public.upsert_gdt_invoices_batch_rpc(JSONB) RESET statement_timeout;

UPDATE storage.buckets SET file_size_limit = 5242880 WHERE id = 'erp-attachments';
UPDATE storage.buckets SET file_size_limit = 10485760 WHERE id = 'price-notices';
