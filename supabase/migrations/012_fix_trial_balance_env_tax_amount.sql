-- Fix 42702 ambiguous env_tax_amount inside get_trial_balance_and_tax_summary_rpc
CREATE OR REPLACE FUNCTION public.get_trial_balance_and_tax_summary_rpc(p_period_from date, p_period_to date, p_station_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'auth', 'extensions', 'pg_temp'
AS $function$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_role TEXT;
  v_tb JSONB;
  v_in_groups JSONB;
  v_in_g5 RECORD;
  v_in_totals RECORD;
  v_out_sales RECORD;
  v_out_m16 RECORD;
  v_cit_b4 NUMERIC(18,2);
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Nguoi dung chua dang nhap!';
  END IF;

  SELECT * INTO v_profile
    FROM public.user_profiles
   WHERE id = v_uid
     AND is_active = TRUE
     AND COALESCE(status, 'ACTIVE') = 'ACTIVE';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'FORBIDDEN_INACTIVE_USER: Tai khoan khong hoat dong!';
  END IF;

  v_role := UPPER(COALESCE(v_profile.role_code, v_profile.role));
  IF v_role NOT IN ('DIRECTOR', 'ACCOUNTANT') THEN
    RAISE EXCEPTION 'RBAC_DENIED: Chi DIRECTOR hoac ACCOUNTANT duoc xem CDPS va bao cao thue!';
  END IF;

  IF p_period_from IS NULL OR p_period_to IS NULL OR p_period_to < p_period_from THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Ky bao cao (p_period_from <= p_period_to) khong hop le!';
  END IF;

  WITH posted_legs AS (
    SELECT vl.debit_account AS account_code, v.voucher_date, vl.debit_amount AS dr, 0::NUMERIC(18,2) AS cr
      FROM public.voucher_lines vl
      JOIN public.vouchers v ON v.id = vl.voucher_id
     WHERE v.company_id = v_profile.company_id
       AND v.status = 'POSTED'
       AND v.voucher_date <= p_period_to
       AND (p_station_id IS NULL OR vl.station_id = p_station_id)
    UNION ALL
    SELECT vl.credit_account AS account_code, v.voucher_date, 0::NUMERIC(18,2) AS dr, vl.credit_amount AS cr
      FROM public.voucher_lines vl
      JOIN public.vouchers v ON v.id = vl.voucher_id
     WHERE v.company_id = v_profile.company_id
       AND v.status = 'POSTED'
       AND v.voucher_date <= p_period_to
       AND (p_station_id IS NULL OR vl.station_id = p_station_id)
  ),
  agg AS (
    SELECT
      account_code,
      SUM(CASE WHEN voucher_date < p_period_from THEN dr ELSE 0 END) AS raw_open_dr,
      SUM(CASE WHEN voucher_date < p_period_from THEN cr ELSE 0 END) AS raw_open_cr,
      SUM(CASE WHEN voucher_date BETWEEN p_period_from AND p_period_to THEN dr ELSE 0 END) AS period_dr,
      SUM(CASE WHEN voucher_date BETWEEN p_period_from AND p_period_to THEN cr ELSE 0 END) AS period_cr
    FROM posted_legs
    GROUP BY account_code
  ),
  bal AS (
    SELECT
      a.account_code,
      COALESCE(coa.account_name, a.account_code) AS account_name,
      GREATEST(0, a.raw_open_dr - a.raw_open_cr) AS opening_debit,
      GREATEST(0, a.raw_open_cr - a.raw_open_dr) AS opening_credit,
      a.period_dr AS period_debit,
      a.period_cr AS period_credit,
      GREATEST(0, (a.raw_open_dr + a.period_dr) - (a.raw_open_cr + a.period_cr)) AS closing_debit,
      GREATEST(0, (a.raw_open_cr + a.period_cr) - (a.raw_open_dr + a.period_dr)) AS closing_credit
    FROM agg a
    LEFT JOIN public.chart_of_accounts coa
      ON coa.company_id = v_profile.company_id
     AND coa.account_code = a.account_code
    ORDER BY a.account_code
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(bal)), '[]'::JSONB) INTO v_tb FROM bal;

  WITH valid_in AS (
    SELECT
      pi.vat_group,
      COALESCE(pi.subtotal_amount, 0) AS subtotal_amount,
      COALESCE(pi.env_tax_amount, 0) AS env_tax_amount,
      COALESCE(pi.vat_amount, 0) AS vat_amount,
      COALESCE(pi.total_amount, 0) AS total_amount
      FROM public.purchase_invoices pi
      LEFT JOIN public.gdt_invoices g ON g.id = pi.gdt_invoice_id
     WHERE pi.company_id = v_profile.company_id
       AND pi.invoice_date BETWEEN p_period_from AND p_period_to
       AND pi.status NOT IN ('DRAFT', 'REVERSED', 'VOIDED')
       AND (p_station_id IS NULL OR pi.station_id = p_station_id)
       AND (g.id IS NULL OR g.tct_status NOT IN ('CANCELLED', 'REPLACED'))
  )
  SELECT COALESCE(jsonb_object_agg('group_' || s.vat_group::TEXT, s.grp_obj), '{}'::JSONB)
    INTO v_in_groups
    FROM (
      SELECT
        vi.vat_group,
        jsonb_build_object(
          'count', COUNT(*),
          'net_amount', COALESCE(SUM(vi.subtotal_amount + vi.env_tax_amount), 0),
          'vat_amount', COALESCE(SUM(vi.vat_amount), 0),
          'deductible_vat', CASE WHEN vi.vat_group IN (1, 3, 4) THEN COALESCE(SUM(vi.vat_amount), 0) ELSE 0 END
        ) AS grp_obj
      FROM valid_in vi
      WHERE vi.vat_group IN (1, 2, 3, 4)
      GROUP BY vi.vat_group
    ) s;

  SELECT
    COUNT(*) AS cnt,
    COALESCE(SUM(pi.subtotal_amount + pi.env_tax_amount), 0) AS net_amount,
    COALESCE(SUM(pi.vat_amount), 0) AS vat_amount,
    COALESCE(SUM(CASE WHEN pi.vat_group IN (1, 3, 4) THEN pi.vat_amount ELSE 0 END), 0) AS deductible_vat
    INTO v_in_totals
    FROM public.purchase_invoices pi
    LEFT JOIN public.gdt_invoices g ON g.id = pi.gdt_invoice_id
   WHERE pi.company_id = v_profile.company_id
     AND pi.invoice_date BETWEEN p_period_from AND p_period_to
     AND pi.status NOT IN ('DRAFT', 'REVERSED', 'VOIDED')
     AND (p_station_id IS NULL OR pi.station_id = p_station_id)
     AND (g.id IS NULL OR g.tct_status NOT IN ('CANCELLED', 'REPLACED'))
     AND pi.vat_group IN (1, 2, 3, 4);

  SELECT
    COUNT(*) AS cnt,
    COALESCE(SUM(pi.total_amount), 0) AS total_amount
    INTO v_in_g5
    FROM public.purchase_invoices pi
    LEFT JOIN public.gdt_invoices g ON g.id = pi.gdt_invoice_id
   WHERE pi.company_id = v_profile.company_id
     AND pi.invoice_date BETWEEN p_period_from AND p_period_to
     AND pi.status NOT IN ('DRAFT', 'REVERSED', 'VOIDED')
     AND (p_station_id IS NULL OR pi.station_id = p_station_id)
     AND (g.id IS NULL OR g.tct_status NOT IN ('CANCELLED', 'REPLACED'))
     AND pi.vat_group = 5;

  SELECT
    COUNT(*) AS cnt,
    COALESCE(SUM(si.subtotal_amount + si.env_tax_amount), 0) AS net_amount,
    COALESCE(SUM(si.vat_amount), 0) AS vat_amount,
    COALESCE(SUM(si.total_amount), 0) AS total_amount
    INTO v_out_sales
    FROM public.sales_invoices si
    LEFT JOIN public.gdt_invoices g ON g.id = si.gdt_invoice_id
   WHERE si.company_id = v_profile.company_id
     AND si.invoice_date BETWEEN p_period_from AND p_period_to
     AND si.status NOT IN ('DRAFT', 'REVERSED', 'VOIDED')
     AND (p_station_id IS NULL OR si.station_id = p_station_id)
     AND (g.id IS NULL OR g.tct_status NOT IN ('CANCELLED', 'REPLACED'));

  SELECT
    COUNT(*) AS cnt,
    COALESCE(SUM(g.total_before_tax + g.env_tax_amount), 0) AS net_amount,
    COALESCE(SUM(g.total_tax), 0) AS vat_amount,
    COALESCE(SUM(g.total_amount), 0) AS total_amount
    INTO v_out_m16
    FROM public.gdt_invoices g
   WHERE g.company_id = v_profile.company_id
     AND g.direction = 'OUTBOUND'
     AND g.invoice_date BETWEEN p_period_from AND p_period_to
     AND g.accounting_status = 'MATCHED_M16'
     AND g.linked_sales_invoice_id IS NULL
     AND g.tct_status NOT IN ('CANCELLED', 'REPLACED')
     AND (p_station_id IS NULL OR g.station_id = p_station_id);

  SELECT COALESCE(SUM(
    CASE
      WHEN vl.debit_account ~ '^(6|8)' THEN vl.debit_amount
      WHEN vl.credit_account ~ '^(6|8)' THEN -vl.credit_amount
      ELSE 0
    END
  ), 0)
    INTO v_cit_b4
    FROM public.voucher_lines vl
    JOIN public.vouchers v ON v.id = vl.voucher_id
   WHERE v.company_id = v_profile.company_id
     AND v.status = 'POSTED'
     AND v.voucher_date BETWEEN p_period_from AND p_period_to
     AND (p_station_id IS NULL OR vl.station_id = p_station_id)
     AND (vl.is_cit_deductible = FALSE OR vl.tax_non_deductible_b4 = TRUE);

  RETURN jsonb_build_object(
    'period_from', p_period_from,
    'period_to', p_period_to,
    'station_id', p_station_id,
    'trial_balance', v_tb,
    'vat_01gtgt', jsonb_build_object(
      'inbound', jsonb_build_object(
        'count', COALESCE(v_in_totals.cnt, 0),
        'net_amount', COALESCE(v_in_totals.net_amount, 0),
        'vat_amount', COALESCE(v_in_totals.vat_amount, 0),
        'deductible_vat', COALESCE(v_in_totals.deductible_vat, 0),
        'groups', v_in_groups,
        'excluded_group_5_count', COALESCE(v_in_g5.cnt, 0),
        'excluded_group_5_amount', COALESCE(v_in_g5.total_amount, 0)
      ),
      'outbound', jsonb_build_object(
        'sales_invoices_count', COALESCE(v_out_sales.cnt, 0),
        'matched_m16_count', COALESCE(v_out_m16.cnt, 0),
        'total_count', COALESCE(v_out_sales.cnt, 0) + COALESCE(v_out_m16.cnt, 0),
        'net_amount', COALESCE(v_out_sales.net_amount, 0) + COALESCE(v_out_m16.net_amount, 0),
        'vat_amount', COALESCE(v_out_sales.vat_amount, 0) + COALESCE(v_out_m16.vat_amount, 0),
        'total_amount', COALESCE(v_out_sales.total_amount, 0) + COALESCE(v_out_m16.total_amount, 0)
      )
    ),
    'cit_b4_non_deductible', GREATEST(0, COALESCE(v_cit_b4, 0))
  );
END;
$function$;