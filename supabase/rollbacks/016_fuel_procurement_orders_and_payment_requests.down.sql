-- =============================================================================
-- ROLLBACK 016: FUEL PROCUREMENT ORDERS & PAYMENT REQUESTS LINKAGE
-- =============================================================================

ALTER TABLE public.requests
  DROP COLUMN IF EXISTS purchase_order_id,
  DROP COLUMN IF EXISTS purchase_order_no,
  DROP COLUMN IF EXISTS linked_invoice_ids,
  DROP COLUMN IF EXISTS payment_line_items,
  DROP COLUMN IF EXISTS payment_method,
  DROP COLUMN IF EXISTS due_date,
  DROP COLUMN IF EXISTS beneficiary_bank_account,
  DROP COLUMN IF EXISTS beneficiary_bank_name;

DROP TABLE IF EXISTS public.fuel_purchase_orders;
DROP TABLE IF EXISTS public.fuel_purchase_requisitions;
DROP TABLE IF EXISTS public.supplier_discount_schedules;
