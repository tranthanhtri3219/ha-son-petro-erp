-- Rollback Migration 017: go bo policy INSERT / UPDATE tren public.voucher_vault
DROP POLICY IF EXISTS voucher_vault_insert ON public.voucher_vault;
DROP POLICY IF EXISTS voucher_vault_update ON public.voucher_vault;
DROP INDEX IF EXISTS public.idx_voucher_vault_company_date;
