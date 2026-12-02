-- =============================================================================
-- ROLLBACK 009: HOAN TAC VAN HANH TRAM HANG NGAY (DOT 3A)
-- Luu y:
--   - Sau khi chay rollback nay, neu can khoi phuc phien ban cu cua
--     submit_shift_m16_rpc(JSONB) va approve_request_rpc(UUID, INT, TEXT, TEXT, TEXT),
--     hay chay lai 2 ham tu supabase/migrations/004_note6a_security_rls_rpc.sql.
--   - Khong xoa bucket erp-attachments de tranh mat chung tu goc dang luu tren Storage.
-- =============================================================================

-- 1. Go 6 bang van hanh Dot 3A khoi Supabase Realtime publication (an toan)
DO $$
DECLARE
  v_tbl TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH v_tbl IN ARRAY ARRAY[
      'cash_count_logs',
      'cash_deposits',
      'requests',
      'tank_deliveries',
      'tank_losses',
      'shift_logs'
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

-- 2. Go Storage DELETE policy bo sung o Migration 009
DROP POLICY IF EXISTS erp_attachments_delete ON storage.objects;

-- 3. Go RLS policies cua Migration 009 tren 6 bang
DROP POLICY IF EXISTS cash_count_logs_update_admin ON public.cash_count_logs;
DROP POLICY IF EXISTS cash_count_logs_insert ON public.cash_count_logs;
DROP POLICY IF EXISTS cash_count_logs_select ON public.cash_count_logs;

DROP POLICY IF EXISTS cash_deposits_update_admin ON public.cash_deposits;
DROP POLICY IF EXISTS cash_deposits_insert ON public.cash_deposits;
DROP POLICY IF EXISTS cash_deposits_select ON public.cash_deposits;

DROP POLICY IF EXISTS tank_deliveries_update_admin ON public.tank_deliveries;
DROP POLICY IF EXISTS tank_deliveries_insert ON public.tank_deliveries;
DROP POLICY IF EXISTS tank_deliveries_select ON public.tank_deliveries;

DROP POLICY IF EXISTS requests_update_admin ON public.requests;
DROP POLICY IF EXISTS requests_insert ON public.requests;
DROP POLICY IF EXISTS requests_select ON public.requests;

DROP POLICY IF EXISTS tank_losses_update_admin ON public.tank_losses;
DROP POLICY IF EXISTS tank_losses_insert ON public.tank_losses;
DROP POLICY IF EXISTS tank_losses_select ON public.tank_losses;

DROP POLICY IF EXISTS shift_logs_update_admin ON public.shift_logs;
DROP POLICY IF EXISTS shift_logs_insert ON public.shift_logs;
DROP POLICY IF EXISTS shift_logs_select ON public.shift_logs;

-- 4. Go 7 RPC moi va 3 helper cua Migration 009
DROP FUNCTION IF EXISTS public.get_station_safe_cash_summary_rpc(UUID);
DROP FUNCTION IF EXISTS public.record_cash_count_rpc(JSONB);
DROP FUNCTION IF EXISTS public.confirm_cash_deposit_rpc(UUID, INT, TEXT, NUMERIC, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.submit_cash_deposit_rpc(JSONB);
DROP FUNCTION IF EXISTS public.create_request_rpc(JSONB);
DROP FUNCTION IF EXISTS public.record_tank_delivery_rpc(JSONB);
DROP FUNCTION IF EXISTS public.record_tank_loss_rpc(JSONB);

-- 5. Go 3 bang moi theo thu tu phu thuoc khoa ngoai
DROP TABLE IF EXISTS public.cash_count_logs;
DROP TABLE IF EXISTS public.cash_deposits;
DROP TABLE IF EXISTS public.tank_deliveries;

-- 6. Go constraints, indexes va cot bo sung cua 009 tren requests, tank_losses, shift_logs
DROP INDEX IF EXISTS public.idx_requests_comp_station_created;
DROP INDEX IF EXISTS public.idx_requests_comp_status_created;
ALTER TABLE public.requests DROP CONSTRAINT IF EXISTS chk_requests_safe_attachment_path;
ALTER TABLE public.requests DROP CONSTRAINT IF EXISTS fk_requests_company_station;
ALTER TABLE public.requests DROP CONSTRAINT IF EXISTS chk_requests_request_type;
ALTER TABLE public.requests
  DROP COLUMN IF EXISTS ledger_posted_at,
  DROP COLUMN IF EXISTS disbursed_voucher_no,
  DROP COLUMN IF EXISTS disbursed_voucher_id,
  DROP COLUMN IF EXISTS approvals,
  DROP COLUMN IF EXISTS attachment_name,
  DROP COLUMN IF EXISTS attachment_path,
  DROP COLUMN IF EXISTS requester_email,
  DROP COLUMN IF EXISTS requester_name,
  DROP COLUMN IF EXISTS is_printed,
  DROP COLUMN IF EXISTS is_tax_valid,
  DROP COLUMN IF EXISTS partner_id,
  DROP COLUMN IF EXISTS reason,
  DROP COLUMN IF EXISTS beneficiary_info;

DROP INDEX IF EXISTS public.idx_tank_losses_comp_tank_date;
DROP INDEX IF EXISTS public.idx_tank_losses_comp_station_date;
ALTER TABLE public.tank_losses DROP CONSTRAINT IF EXISTS chk_tank_losses_allowed_pct;
ALTER TABLE public.tank_losses DROP CONSTRAINT IF EXISTS chk_tank_losses_safe_photo_path;
ALTER TABLE public.tank_losses DROP CONSTRAINT IF EXISTS fk_tank_losses_tank_same_station;
ALTER TABLE public.tank_losses DROP CONSTRAINT IF EXISTS fk_tank_losses_company_station;
ALTER TABLE public.tank_losses
  DROP COLUMN IF EXISTS ledger_posted_at,
  DROP COLUMN IF EXISTS voucher_id,
  DROP COLUMN IF EXISTS recorded_by_name,
  DROP COLUMN IF EXISTS photo_path,
  DROP COLUMN IF EXISTS diff_liters,
  DROP COLUMN IF EXISTS book_closing_liters;

DROP INDEX IF EXISTS public.idx_shift_logs_pending_deposit;
DROP INDEX IF EXISTS public.idx_shift_logs_comp_station_date_created;
ALTER TABLE public.shift_logs DROP CONSTRAINT IF EXISTS chk_shift_logs_safe_paths;
ALTER TABLE public.shift_logs DROP CONSTRAINT IF EXISTS chk_shift_logs_target_destination;
ALTER TABLE public.shift_logs DROP CONSTRAINT IF EXISTS chk_shift_logs_bank_deposit_status;
ALTER TABLE public.shift_logs DROP CONSTRAINT IF EXISTS chk_shift_logs_non_neg_amounts;
ALTER TABLE public.shift_logs DROP CONSTRAINT IF EXISTS fk_shift_logs_company_station;
ALTER TABLE public.shift_logs
  DROP COLUMN IF EXISTS ledger_posted_at,
  DROP COLUMN IF EXISTS note,
  DROP COLUMN IF EXISTS report_file_name,
  DROP COLUMN IF EXISTS deposit_receipt_path,
  DROP COLUMN IF EXISTS mech_meter_photo_path,
  DROP COLUMN IF EXISTS target_bank_account,
  DROP COLUMN IF EXISTS target_destination,
  DROP COLUMN IF EXISTS bank_confirmed_by,
  DROP COLUMN IF EXISTS bank_confirmed_at,
  DROP COLUMN IF EXISTS discrepancy_reason,
  DROP COLUMN IF EXISTS qr_bank_account,
  DROP COLUMN IF EXISTS shift_credit_items,
  DROP COLUMN IF EXISTS cash_handed_over,
  DROP COLUMN IF EXISTS debt_collected_amount,
  DROP COLUMN IF EXISTS shift_expense_amount,
  DROP COLUMN IF EXISTS pump_calibration_amount,
  DROP COLUMN IF EXISTS opening_cash_balance,
  DROP COLUMN IF EXISTS is_price_change_shift,
  DROP COLUMN IF EXISTS shift_time_label;

-- Go 3 ham helper sau khi da go toan bo CHECK constraint tham chieu
DROP FUNCTION IF EXISTS public.assert_date_not_period_locked(UUID, DATE, TEXT);
DROP FUNCTION IF EXISTS public.is_safe_storage_paths(TEXT[]);
DROP FUNCTION IF EXISTS public.is_safe_storage_path(TEXT);

-- 7. Khoi phuc lai policies goc cua 004/008 cho shift_logs, tank_losses, requests (giu fail-closed)
CREATE POLICY shift_logs_select ON public.shift_logs FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY shift_logs_insert ON public.shift_logs FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_is_active()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY tank_losses_select ON public.tank_losses FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY tank_losses_insert ON public.tank_losses FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
  )
);

CREATE POLICY tank_losses_update_admin ON public.tank_losses FOR UPDATE TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
)
WITH CHECK (
  company_id = public.current_user_company_id()
  AND public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY requests_select ON public.requests FOR SELECT TO authenticated
USING (
  company_id = public.current_user_company_id()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
    OR (
      public.current_user_role_code() = 'SALES'
      AND (
        created_by = auth.uid()
        OR station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
      )
    )
  )
);

CREATE POLICY requests_insert ON public.requests FOR INSERT TO authenticated
WITH CHECK (
  company_id = public.current_user_company_id()
  AND created_by = auth.uid()
  AND (
    public.current_user_role_code() IN ('DIRECTOR', 'ACCOUNTANT')
    OR (
      public.current_user_role_code() = 'STATION_MGR'
      AND station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
    )
    OR (
      public.current_user_role_code() = 'SALES'
      AND (
        station_id IS NULL
        OR station_id = ANY(COALESCE(public.current_user_allowed_stations(), '{}'::UUID[]))
      )
    )
  )
);
