-- Rollback Migration 018
DROP FUNCTION IF EXISTS public.relink_sales_invoices_by_serials_rpc();
DROP TABLE IF EXISTS public.purchase_invoice_allocations;
DROP TABLE IF EXISTS public.station_invoice_serials;
