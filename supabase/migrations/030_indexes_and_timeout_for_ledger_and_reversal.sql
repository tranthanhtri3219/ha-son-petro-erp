-- =============================================================================
-- Migration 030: Bổ sung Index còn thiếu cho sổ cái (journal_entries, vouchers,
-- credit_transactions) để loại bỏ seq_scan & tăng tốc reverse_voucher_rpc / nạp sổ,
-- đồng thời nâng statement_timeout của reverse_voucher_rpc lên 30s tránh timeout 8s.
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_journal_entries_comp_date
  ON public.journal_entries (company_id, entry_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_journal_entries_voucher
  ON public.journal_entries (voucher_id)
  WHERE voucher_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_credit_transactions_voucher
  ON public.credit_transactions (voucher_id)
  WHERE voucher_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_vouchers_reverses_entry
  ON public.vouchers (reverses_entry_id)
  WHERE reverses_entry_id IS NOT NULL;

ALTER FUNCTION public.reverse_voucher_rpc(uuid, date, text, text, boolean, text)
  SET statement_timeout = '30s';

ANALYZE public.journal_entries;
ANALYZE public.vouchers;
ANALYZE public.credit_transactions;
