-- =============================================================================
-- ROLLBACK 011: HOAN TAC MIGRATION 011_hr_admin_compliance_audit.sql
-- CANH BAO: Chi chay khi can go bo toan bo doi tuong do Migration 011 tao ra!
-- =============================================================================

-- 1. Go 7 bang khoi supabase_realtime publication (neu dang co)
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_tbl IN ARRAY ARRAY[
      'system_configs',
      'attendance_records',
      'payroll_records',
      'compliance_docs',
      'maintenance_logs',
      'tasks',
      'supplier_discount_logs'
    ]
    LOOP
      IF EXISTS (
        SELECT 1
          FROM pg_publication_tables
         WHERE pubname = 'supabase_realtime'
           AND schemaname = 'public'
           AND tablename = v_tbl
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I;', v_tbl);
      END IF;
    END LOOP;
  END IF;
END $$;

-- 2. Go policy Storage bucket company-branding
DROP POLICY IF EXISTS company_branding_public_select ON storage.objects;
DROP POLICY IF EXISTS company_branding_admin_insert ON storage.objects;
DROP POLICY IF EXISTS company_branding_admin_update ON storage.objects;
DROP POLICY IF EXISTS company_branding_admin_delete ON storage.objects;

-- Chi xoa bucket company-branding neu khong con file nao
DELETE FROM storage.buckets
 WHERE id = 'company-branding'
   AND NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'company-branding');

-- 3. Go triggers & functions/RPCs do 011 tao
DROP TRIGGER IF EXISTS trg_vouchers_sync_payroll_reversal ON public.vouchers;
DROP FUNCTION IF EXISTS public.fn_sync_payroll_on_voucher_reversal();
DROP FUNCTION IF EXISTS public.post_payroll_to_ledger_rpc(VARCHAR, TEXT);
DROP FUNCTION IF EXISTS public.upsert_attendance_batch_rpc(VARCHAR, JSONB);
DROP FUNCTION IF EXISTS public.lock_attendance_month_rpc(VARCHAR, UUID);
DROP FUNCTION IF EXISTS public.unlock_attendance_month_rpc(VARCHAR, TEXT, UUID);
DROP FUNCTION IF EXISTS public.log_client_audit_event_rpc(JSONB);
DROP FUNCTION IF EXISTS public.strip_sensitive_audit_json(JSONB);
DROP FUNCTION IF EXISTS public.get_public_company_branding();

DROP TRIGGER IF EXISTS trg_system_configs_no_base64 ON public.system_configs;
DROP TRIGGER IF EXISTS trg_system_configs_updated_at ON public.system_configs;
DROP FUNCTION IF EXISTS public.enforce_system_configs_no_base64();

DROP TRIGGER IF EXISTS trg_accountant_vault_updated_at ON public.accountant_vault;
DROP TRIGGER IF EXISTS trg_accountant_vault_logs_immutable ON public.accountant_vault_logs;
DROP FUNCTION IF EXISTS public.enforce_accountant_vault_logs_immutable();

DROP FUNCTION IF EXISTS public.seed_company_payroll_tt99_accounts(UUID);

-- 4. Xoa 6 bang 3NF moi theo thu tu phu thuoc
DROP TABLE IF EXISTS public.supplier_discount_logs CASCADE;
DROP TABLE IF EXISTS public.tasks CASCADE;
DROP TABLE IF EXISTS public.maintenance_logs CASCADE;
DROP TABLE IF EXISTS public.compliance_docs CASCADE;
DROP TABLE IF EXISTS public.payroll_records CASCADE;
DROP TABLE IF EXISTS public.attendance_records CASCADE;

-- 5. Go cac cot & rang buoc da them vao 5 bang co san
ALTER TABLE public.audit_logs
  DROP COLUMN IF EXISTS action_name,
  DROP COLUMN IF EXISTS module,
  DROP COLUMN IF EXISTS module_name,
  DROP COLUMN IF EXISTS target_name,
  DROP COLUMN IF EXISTS actor_email,
  DROP COLUMN IF EXISTS ip_address;

DROP INDEX IF EXISTS public.idx_audit_logs_company_module_created;

ALTER TABLE public.accountant_vault
  DROP CONSTRAINT IF EXISTS chk_accountant_vault_attachment_paths_safe,
  DROP CONSTRAINT IF EXISTS chk_accountant_vault_kdf_iterations,
  DROP CONSTRAINT IF EXISTS uq_accountant_vault_company_category,
  DROP COLUMN IF EXISTS kdf_iterations,
  DROP COLUMN IF EXISTS is_initialized,
  DROP COLUMN IF EXISTS category,
  DROP COLUMN IF EXISTS title,
  DROP COLUMN IF EXISTS attachment_paths,
  DROP COLUMN IF EXISTS updated_by_id;

ALTER TABLE public.employees_sensitive
  DROP COLUMN IF EXISTS probation_salary,
  DROP COLUMN IF EXISTS responsibility_salary,
  DROP COLUMN IF EXISTS hazard_allowance,
  DROP COLUMN IF EXISTS meal_allowance,
  DROP COLUMN IF EXISTS fuel_phone_allowance,
  DROP COLUMN IF EXISTS seniority_allowance,
  DROP COLUMN IF EXISTS insurance_salary,
  DROP COLUMN IF EXISTS commission_per_liter,
  DROP COLUMN IF EXISTS bank_branch;

ALTER TABLE public.employees_basic
  DROP CONSTRAINT IF EXISTS fk_employees_basic_station_company,
  DROP CONSTRAINT IF EXISTS chk_employees_basic_expense_account,
  DROP CONSTRAINT IF EXISTS chk_employees_basic_pit_method,
  DROP CONSTRAINT IF EXISTS chk_employees_basic_contract_type,
  DROP CONSTRAINT IF EXISTS chk_employees_basic_status,
  DROP CONSTRAINT IF EXISTS uq_employees_basic_company_id,
  DROP COLUMN IF EXISTS date_of_birth,
  DROP COLUMN IF EXISTS gender,
  DROP COLUMN IF EXISTS hire_date,
  DROP COLUMN IF EXISTS resigned_date,
  DROP COLUMN IF EXISTS employment_status,
  DROP COLUMN IF EXISTS contract_type,
  DROP COLUMN IF EXISTS probation_from,
  DROP COLUMN IF EXISTS probation_to,
  DROP COLUMN IF EXISTS official_contract_date,
  DROP COLUMN IF EXISTS pit_method,
  DROP COLUMN IF EXISTS annual_leave_balance,
  DROP COLUMN IF EXISTS is_station_bonus_lead,
  DROP COLUMN IF EXISTS expense_account,
  DROP COLUMN IF EXISTS user_profile_id;

DROP INDEX IF EXISTS public.idx_employees_basic_user_profile;

ALTER TABLE public.system_configs
  DROP CONSTRAINT IF EXISTS chk_system_configs_logo_path_safe,
  DROP CONSTRAINT IF EXISTS chk_system_configs_favicon_path_safe,
  DROP CONSTRAINT IF EXISTS chk_system_configs_bank_accounts_arr,
  DROP COLUMN IF EXISTS company_name,
  DROP COLUMN IF EXISTS short_name,
  DROP COLUMN IF EXISTS tax_code,
  DROP COLUMN IF EXISTS address,
  DROP COLUMN IF EXISTS phone,
  DROP COLUMN IF EXISTS hotline,
  DROP COLUMN IF EXISTS email,
  DROP COLUMN IF EXISTS website,
  DROP COLUMN IF EXISTS director_name,
  DROP COLUMN IF EXISTS chief_accountant_name,
  DROP COLUMN IF EXISTS treasurer_name,
  DROP COLUMN IF EXISTS storekeeper_name,
  DROP COLUMN IF EXISTS default_bank_accounts,
  DROP COLUMN IF EXISTS logo_storage_path,
  DROP COLUMN IF EXISTS favicon_storage_path,
  DROP COLUMN IF EXISTS extra_config;

ALTER TABLE public.pump_nozzles
  DROP CONSTRAINT IF EXISTS uq_pump_nozzles_company_station_id;

-- Go policy dung helper current_user_passes_mfa_policy truoc khi xoa helper
DROP POLICY IF EXISTS employees_sensitive_select_admin ON public.employees_sensitive;
DROP POLICY IF EXISTS employees_sensitive_insert_admin ON public.employees_sensitive;
DROP POLICY IF EXISTS employees_sensitive_update_admin ON public.employees_sensitive;
DROP POLICY IF EXISTS accountant_vault_select_admin ON public.accountant_vault;
DROP POLICY IF EXISTS accountant_vault_insert_admin ON public.accountant_vault;
DROP POLICY IF EXISTS accountant_vault_update_admin ON public.accountant_vault;

DROP FUNCTION IF EXISTS public.current_user_passes_mfa_policy();
