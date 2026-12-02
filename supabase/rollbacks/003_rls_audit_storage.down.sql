-- =============================================================================
-- ROLLBACK 003: GO BO POLICIES STORAGE, RLS, AUDIT TRIGGERS & AUTH HELPER
-- =============================================================================

DROP POLICY IF EXISTS erp_attachments_insert ON storage.objects;
DROP POLICY IF EXISTS erp_attachments_select ON storage.objects;

DROP POLICY IF EXISTS audit_logs_insert_authenticated ON public.audit_logs;
DROP POLICY IF EXISTS audit_logs_select_admin ON public.audit_logs;
DROP POLICY IF EXISTS employees_sensitive_admin_only ON public.employees_sensitive;
DROP POLICY IF EXISTS employees_basic_write_admin ON public.employees_basic;
DROP POLICY IF EXISTS employees_basic_select ON public.employees_basic;
DROP POLICY IF EXISTS voucher_sequences_admin ON public.voucher_sequences;
DROP POLICY IF EXISTS acc_period_bal_select ON public.account_period_balances;
DROP POLICY IF EXISTS period_locks_write_admin ON public.period_locks;
DROP POLICY IF EXISTS period_locks_select ON public.period_locks;
DROP POLICY IF EXISTS approval_requests_insert ON public.approval_requests;
DROP POLICY IF EXISTS approval_requests_select ON public.approval_requests;
DROP POLICY IF EXISTS bank_loans_admin_only ON public.bank_loans;
DROP POLICY IF EXISTS shift_logs_insert ON public.shift_logs;
DROP POLICY IF EXISTS shift_logs_select ON public.shift_logs;
DROP POLICY IF EXISTS voucher_lines_select ON public.voucher_lines;
DROP POLICY IF EXISTS vouchers_insert ON public.vouchers;
DROP POLICY IF EXISTS vouchers_select ON public.vouchers;
DROP POLICY IF EXISTS tank_charts_write_admin ON public.tank_calibration_charts;
DROP POLICY IF EXISTS tank_charts_select ON public.tank_calibration_charts;
DROP POLICY IF EXISTS tanks_write ON public.tanks;
DROP POLICY IF EXISTS tanks_select ON public.tanks;
DROP POLICY IF EXISTS fuel_cat_write_admin ON public.fuel_categories;
DROP POLICY IF EXISTS fuel_cat_select ON public.fuel_categories;
DROP POLICY IF EXISTS partners_write ON public.partners;
DROP POLICY IF EXISTS partners_select ON public.partners;
DROP POLICY IF EXISTS coa_write_admin ON public.chart_of_accounts;
DROP POLICY IF EXISTS coa_select ON public.chart_of_accounts;
DROP POLICY IF EXISTS user_profiles_manage_admin ON public.user_profiles;
DROP POLICY IF EXISTS user_profiles_select ON public.user_profiles;
DROP POLICY IF EXISTS stations_write_admin ON public.stations;
DROP POLICY IF EXISTS stations_select ON public.stations;
DROP POLICY IF EXISTS companies_update_admin ON public.companies;
DROP POLICY IF EXISTS companies_select ON public.companies;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'companies', 'stations', 'user_profiles', 'chart_of_accounts', 'partners',
    'fuel_categories', 'tanks', 'tank_calibration_charts', 'voucher_sequences',
    'vouchers', 'voucher_lines', 'shift_logs', 'bank_loans', 'approval_requests',
    'period_locks', 'account_period_balances', 'employees_basic',
    'employees_sensitive', 'audit_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE IF EXISTS public.%I DISABLE ROW LEVEL SECURITY;', t);
  END LOOP;
END $$;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['period_locks', 'user_profiles', 'employees_sensitive', 'bank_loans', 'approval_requests']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_audit_%I ON public.%I;', t, t);
  END LOOP;
END $$;

DROP FUNCTION IF EXISTS public.fn_server_audit_trigger();
DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON public.audit_logs;
DROP FUNCTION IF EXISTS public.enforce_audit_logs_immutable();

DROP TRIGGER IF EXISTS trg_protect_user_profile_escalation ON public.user_profiles;
DROP FUNCTION IF EXISTS public.protect_user_profile_privilege_escalation();
DROP FUNCTION IF EXISTS public.auth_user_context();
