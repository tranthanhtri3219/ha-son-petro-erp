-- =============================================================================
-- ROLLBACK 001: XOA CORE SCHEMA (CHAY NGUOC THU TU PHU THUOC)
-- =============================================================================

DROP TABLE IF EXISTS public.employees_sensitive CASCADE;
DROP TABLE IF EXISTS public.employees_basic CASCADE;
DROP TABLE IF EXISTS public.account_period_balances CASCADE;
DROP TABLE IF EXISTS public.period_locks CASCADE;
DROP TABLE IF EXISTS public.approval_requests CASCADE;
DROP TABLE IF EXISTS public.bank_loans CASCADE;
DROP TABLE IF EXISTS public.shift_logs CASCADE;
DROP TABLE IF EXISTS public.voucher_lines CASCADE;
DROP TABLE IF EXISTS public.vouchers CASCADE;
DROP TABLE IF EXISTS public.voucher_sequences CASCADE;
DROP TABLE IF EXISTS public.tank_calibration_charts CASCADE;
DROP TABLE IF EXISTS public.tanks CASCADE;
DROP TABLE IF EXISTS public.fuel_categories CASCADE;
DROP TABLE IF EXISTS public.partners CASCADE;
DROP TABLE IF EXISTS public.chart_of_accounts CASCADE;
DROP TABLE IF EXISTS public.user_profiles CASCADE;
DROP TABLE IF EXISTS public.stations CASCADE;
DROP TABLE IF EXISTS public.companies CASCADE;
