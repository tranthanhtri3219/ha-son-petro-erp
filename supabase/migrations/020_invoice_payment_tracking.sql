-- =============================================================================
-- Migration 020: Bổ sung cột theo dõi thanh toán cho purchase_invoices & sales_invoices
-- Mục đích: Đảm bảo trạng thái thanh toán hóa đơn (331 / 131) đồng bộ 100% trên
-- Supabase PostgreSQL (không còn mất sau F5) và liên thông trực tiếp với
-- phân hệ Nhắc lịch chi & Đối chiếu công nợ.
-- =============================================================================

ALTER TABLE public.purchase_invoices
  ADD COLUMN IF NOT EXISTS paid_amount numeric(18, 2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'UNPAID',
  ADD COLUMN IF NOT EXISTS paid_voucher_no text,
  ADD COLUMN IF NOT EXISTS payment_date date;

ALTER TABLE public.sales_invoices
  ADD COLUMN IF NOT EXISTS paid_amount numeric(18, 2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'UNPAID',
  ADD COLUMN IF NOT EXISTS paid_voucher_no text,
  ADD COLUMN IF NOT EXISTS payment_date date;

CREATE INDEX IF NOT EXISTS idx_purchase_invoices_payment_status
  ON public.purchase_invoices (company_id, payment_status, invoice_date DESC);

CREATE INDEX IF NOT EXISTS idx_sales_invoices_payment_status
  ON public.sales_invoices (company_id, payment_status, invoice_date DESC);
