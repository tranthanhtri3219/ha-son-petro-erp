-- Rollback Migration 020: Invoice payment tracking columns
DROP INDEX IF EXISTS public.idx_sales_invoices_payment_status;
DROP INDEX IF EXISTS public.idx_purchase_invoices_payment_status;

ALTER TABLE public.sales_invoices
  DROP COLUMN IF EXISTS payment_date,
  DROP COLUMN IF EXISTS paid_voucher_no,
  DROP COLUMN IF EXISTS payment_status,
  DROP COLUMN IF EXISTS paid_amount;

ALTER TABLE public.purchase_invoices
  DROP COLUMN IF EXISTS payment_date,
  DROP COLUMN IF EXISTS paid_voucher_no,
  DROP COLUMN IF EXISTS payment_status,
  DROP COLUMN IF EXISTS paid_amount;
