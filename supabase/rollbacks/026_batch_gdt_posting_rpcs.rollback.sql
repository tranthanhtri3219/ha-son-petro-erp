-- Rollback Migration 026: Xóa 2 hàm gom lô GDT batch posting
DROP FUNCTION IF EXISTS public.post_sales_batch_from_gdt_rpc(JSONB);
DROP FUNCTION IF EXISTS public.post_purchase_batch_from_gdt_rpc(JSONB);
