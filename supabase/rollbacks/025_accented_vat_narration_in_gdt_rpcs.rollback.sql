-- Rollback Migration 025: Khôi phục diễn giải cũ trong post_purchase_from_gdt_rpc & post_sales_from_gdt_rpc
-- Chạy lại đoạn hàm từ supabase/migrations/018_station_invoice_serials_and_purchase_allocations.sql
-- và supabase/migrations/015_fix_gdt_repost_reversal_and_retail_partner.sql nếu cần hoàn tác.
SELECT 'Rollback 025 ready — re-apply functions from 018 & 015 if needed.' AS info;
