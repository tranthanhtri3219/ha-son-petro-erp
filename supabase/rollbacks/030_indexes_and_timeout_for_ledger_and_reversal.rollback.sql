-- Rollback Migration 030
ALTER FUNCTION public.reverse_voucher_rpc(uuid, date, text, text, boolean, text)
  RESET statement_timeout;

DROP INDEX IF EXISTS public.idx_vouchers_reverses_entry;
DROP INDEX IF EXISTS public.idx_credit_transactions_voucher;
DROP INDEX IF EXISTS public.idx_journal_entries_voucher;
DROP INDEX IF EXISTS public.idx_journal_entries_comp_date;
