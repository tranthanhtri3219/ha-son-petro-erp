-- =============================================================================
-- ROLLBACK 010: HOAN TAC DOT 3B (KHO HDDT, HACH TOAN MISA, SO CAI, BCC BAC LIT)
-- Luu y: Chay tren Staging/Prod khi can go bo hoan toan Migration 010.
-- Sau khi chay file nay, neu muon dua post_voucher_rpc va reverse_voucher_rpc
-- ve phien ban 004, chay lai doan tao 2 ham do tu 004_note6a_security_rls_rpc.sql.
-- =============================================================================

-- 1. Go cac bang Dot 3B khoi publication supabase_realtime
DO $$
DECLARE
  t TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH t IN ARRAY ARRAY[
      'gdt_invoices', 'purchase_invoices', 'sales_invoices',
      'daily_reconciliations', 'credit_transactions', 'vouchers', 'bcc_settlements'
    ]
    LOOP
      IF EXISTS (
        SELECT 1
          FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime'
           AND schemaname = 'public'
           AND tablename = t
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I;', t);
      END IF;
    END LOOP;
  END IF;
END $$;

-- 2. Go cac RPC moi cua Migration 010
DROP FUNCTION IF EXISTS public.get_trial_balance_and_tax_summary_rpc(DATE, DATE, UUID);
DROP FUNCTION IF EXISTS public.create_and_post_bcc_settlement_rpc(JSONB);
DROP FUNCTION IF EXISTS public.post_operational_doc_to_ledger_rpc(TEXT, UUID, JSONB);
DROP FUNCTION IF EXISTS public.unmatch_retail_gdt_invoices_from_m16_rpc(UUID[], TEXT);
DROP FUNCTION IF EXISTS public.match_retail_gdt_invoices_to_m16_rpc(JSONB);
DROP FUNCTION IF EXISTS public.post_sales_from_gdt_rpc(JSONB);
DROP FUNCTION IF EXISTS public.post_purchase_from_gdt_rpc(JSONB);
DROP FUNCTION IF EXISTS public.upsert_gdt_invoices_batch_rpc(JSONB);
DROP FUNCTION IF EXISTS public.lock_accounting_period_rpc(DATE, TEXT);

-- 3. Go cac cot/FK mo rong tren bang cu truoc khi drop bang moi
ALTER TABLE public.purchase_invoices
  DROP CONSTRAINT IF EXISTS chk_purchase_invoices_status,
  DROP CONSTRAINT IF EXISTS chk_purchase_invoices_vat_group,
  DROP CONSTRAINT IF EXISTS chk_purchase_invoices_posting_mode,
  DROP CONSTRAINT IF EXISTS chk_purchase_invoices_safe_attachment,
  DROP COLUMN IF EXISTS gdt_invoice_id,
  DROP COLUMN IF EXISTS invoice_form,
  DROP COLUMN IF EXISTS seller_tax_code,
  DROP COLUMN IF EXISTS seller_name,
  DROP COLUMN IF EXISTS subtotal_amount,
  DROP COLUMN IF EXISTS vat_group,
  DROP COLUMN IF EXISTS is_cit_deductible,
  DROP COLUMN IF EXISTS tax_exclusion_reason,
  DROP COLUMN IF EXISTS posting_mode,
  DROP COLUMN IF EXISTS items,
  DROP COLUMN IF EXISTS ledger_posted_at;

ALTER TABLE public.sales_invoices
  DROP CONSTRAINT IF EXISTS fk_sales_invoices_reconciliation,
  DROP CONSTRAINT IF EXISTS chk_sales_invoices_status,
  DROP CONSTRAINT IF EXISTS chk_sales_invoices_vat_group,
  DROP COLUMN IF EXISTS gdt_invoice_id,
  DROP COLUMN IF EXISTS invoice_form,
  DROP COLUMN IF EXISTS buyer_tax_code,
  DROP COLUMN IF EXISTS buyer_name,
  DROP COLUMN IF EXISTS subtotal_amount,
  DROP COLUMN IF EXISTS env_tax_amount,
  DROP COLUMN IF EXISTS vat_group,
  DROP COLUMN IF EXISTS is_cit_deductible,
  DROP COLUMN IF EXISTS tax_exclusion_reason,
  DROP COLUMN IF EXISTS is_retail_m16_matched,
  DROP COLUMN IF EXISTS shift_log_id,
  DROP COLUMN IF EXISTS reconciliation_id,
  DROP COLUMN IF EXISTS cogs_voucher_id,
  DROP COLUMN IF EXISTS items,
  DROP COLUMN IF EXISTS ledger_posted_at;

ALTER TABLE public.vouchers
  DROP CONSTRAINT IF EXISTS chk_vouchers_safe_attachment_paths;

ALTER TABLE public.voucher_lines
  DROP CONSTRAINT IF EXISTS chk_voucher_lines_vat_group,
  DROP COLUMN IF EXISTS vat_group,
  DROP COLUMN IF EXISTS is_cit_deductible;

ALTER TABLE public.journal_entries
  DROP CONSTRAINT IF EXISTS chk_journal_entries_vat_group,
  DROP COLUMN IF EXISTS source_module,
  DROP COLUMN IF EXISTS vat_group,
  DROP COLUMN IF EXISTS is_cit_deductible,
  DROP COLUMN IF EXISTS tax_non_deductible_b4;

ALTER TABLE public.voucher_vault
  DROP CONSTRAINT IF EXISTS chk_voucher_vault_safe_paths,
  DROP COLUMN IF EXISTS voucher_id,
  DROP COLUMN IF EXISTS attachment_paths,
  DROP COLUMN IF EXISTS is_printed;

ALTER TABLE public.b2b_customers
  DROP COLUMN IF EXISTS partner_id,
  DROP COLUMN IF EXISTS is_locked,
  DROP COLUMN IF EXISTS manual_unlock,
  DROP COLUMN IF EXISTS opening_balance,
  DROP COLUMN IF EXISTS vehicle_plates,
  DROP COLUMN IF EXISTS contact_phone,
  DROP COLUMN IF EXISTS contract_no;

ALTER TABLE public.bank_loans
  DROP CONSTRAINT IF EXISTS chk_bank_loans_settled_non_neg,
  DROP COLUMN IF EXISTS settled_date,
  DROP COLUMN IF EXISTS settled_amount,
  DROP COLUMN IF EXISTS disbursement_voucher_id,
  DROP COLUMN IF EXISTS settlement_voucher_id,
  DROP COLUMN IF EXISTS accrued_interest_total;

-- 4. Drop 7 bang moi theo dung thu tu khoa ngoai
DROP TABLE IF EXISTS public.bcc_settlements CASCADE;
DROP TABLE IF EXISTS public.b09_notes CASCADE;
DROP TABLE IF EXISTS public.prepaid_tools CASCADE;
DROP TABLE IF EXISTS public.fixed_assets CASCADE;
DROP TABLE IF EXISTS public.credit_transactions CASCADE;
DROP TABLE IF EXISTS public.gdt_invoices CASCADE;
DROP TABLE IF EXISTS public.daily_reconciliations CASCADE;
