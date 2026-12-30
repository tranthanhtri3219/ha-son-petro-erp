-- =============================================================================
-- Migration 037: Tối ưu hóa toàn diện cho hạ tầng Supabase Pro (Micro 1GB RAM / 100GB Storage)
-- 1. RPC `get_gdt_invoices_summary_rpc`: Tổng hợp Kho HĐĐT trực tiếp trên PostgreSQL (~10ms,
--    không giới hạn 10.000 dòng, thay thế vòng lặp 10 chunk trên trình duyệt).
-- 2. Bổ sung Composite & Partial Indexes cho gdt_invoices, purchase_invoices, sales_invoices,
--    vouchers để loại bỏ Seq Scan & chạy ANALYZE.
-- 3. Nâng statement_timeout lên 120s cho các Bulk RPC (HĐĐT + Sao kê + Import bảng kê).
-- 4. Nâng file_size_limit Private Storage Buckets (erp-attachments, price-notices) lên 20 MB.
-- =============================================================================

-- 1. RPC TỔNG HỢP KHO HÓA ĐƠN ĐIỆN TỬ PHÍA SERVER (BẢO TOÀN 100% RLS MULTI-COMPANY)
CREATE OR REPLACE FUNCTION public.get_gdt_invoices_summary_rpc(
  p_direction TEXT DEFAULT NULL,
  p_period_from DATE DEFAULT NULL,
  p_period_to DATE DEFAULT NULL,
  p_accounting_status TEXT DEFAULT NULL,
  p_tct_status TEXT DEFAULT NULL,
  p_only_alerts BOOLEAN DEFAULT FALSE,
  p_only_missing_original BOOLEAN DEFAULT FALSE,
  p_search TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions, pg_temp
SET statement_timeout = '30s'
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_profile RECORD;
  v_company_id UUID;
  v_dir TEXT := NULLIF(UPPER(TRIM(COALESCE(p_direction, ''))), '');
  v_acct TEXT := NULLIF(UPPER(TRIM(COALESCE(p_accounting_status, ''))), '');
  v_tct TEXT := NULLIF(UPPER(TRIM(COALESCE(p_tct_status, ''))), '');
  v_search TEXT := NULLIF(TRIM(REGEXP_REPLACE(COALESCE(p_search, ''), '[,%()]', '', 'g')), '');
  v_res RECORD;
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

  v_company_id := v_profile.company_id;
  IF v_dir = 'ALL' THEN v_dir := NULL; END IF;
  IF v_acct = 'ALL' THEN v_acct := NULL; END IF;
  IF v_tct = 'ALL' THEN v_tct := NULL; END IF;

  SELECT
    COUNT(*)::INT AS total_rows,
    COUNT(*) FILTER (WHERE xml_storage_path IS NULL)::INT AS missing_original_count,
    COUNT(*) FILTER (
      WHERE UPPER(COALESCE(tct_status, 'ORIGINAL')) NOT IN ('CANCELLED', 'REPLACED')
        AND UPPER(COALESCE(accounting_status, 'UNPOSTED')) = 'UNPOSTED'
    )::INT AS unposted_valid_count,
    COUNT(*) FILTER (
      WHERE UPPER(COALESCE(tct_status, 'ORIGINAL')) NOT IN ('CANCELLED', 'REPLACED')
        AND UPPER(COALESCE(accounting_status, 'UNPOSTED')) IN ('POSTED', 'MATCHED_M16')
    )::INT AS posted_count,
    COUNT(*) FILTER (
      WHERE (v_acct IS NULL OR UPPER(COALESCE(accounting_status, 'UNPOSTED')) = v_acct)
        AND (v_tct IS NULL OR UPPER(COALESCE(tct_status, 'ORIGINAL')) = v_tct)
        AND (NOT COALESCE(p_only_missing_original, FALSE) OR xml_storage_path IS NULL)
        AND (
          v_acct IS NULL
          AND v_tct IS NULL
          AND (
            UPPER(COALESCE(tct_status, 'ORIGINAL')) IN ('CANCELLED', 'REPLACED')
            OR UPPER(COALESCE(accounting_status, 'UNPOSTED')) = 'IGNORED'
          )
        )
    )::INT AS excluded_count,
    COUNT(*) FILTER (
      WHERE (v_acct IS NULL OR UPPER(COALESCE(accounting_status, 'UNPOSTED')) = v_acct)
        AND (v_tct IS NULL OR UPPER(COALESCE(tct_status, 'ORIGINAL')) = v_tct)
        AND (NOT COALESCE(p_only_missing_original, FALSE) OR xml_storage_path IS NULL)
        AND NOT (
          v_acct IS NULL
          AND v_tct IS NULL
          AND (
            UPPER(COALESCE(tct_status, 'ORIGINAL')) IN ('CANCELLED', 'REPLACED')
            OR UPPER(COALESCE(accounting_status, 'UNPOSTED')) = 'IGNORED'
          )
        )
    )::INT AS valid_count,
    COALESCE(ROUND(SUM(
      CASE
        WHEN COALESCE(total_before_tax, 0) <> 0 THEN total_before_tax
        ELSE COALESCE(total_amount, 0) - COALESCE(env_tax_amount, 0) - COALESCE(total_tax, 0)
      END
    ) FILTER (
      WHERE (v_acct IS NULL OR UPPER(COALESCE(accounting_status, 'UNPOSTED')) = v_acct)
        AND (v_tct IS NULL OR UPPER(COALESCE(tct_status, 'ORIGINAL')) = v_tct)
        AND (NOT COALESCE(p_only_missing_original, FALSE) OR xml_storage_path IS NULL)
        AND NOT (
          v_acct IS NULL
          AND v_tct IS NULL
          AND (
            UPPER(COALESCE(tct_status, 'ORIGINAL')) IN ('CANCELLED', 'REPLACED')
            OR UPPER(COALESCE(accounting_status, 'UNPOSTED')) = 'IGNORED'
          )
        )
    )), 0)::NUMERIC AS pre_tax_total,
    COALESCE(ROUND(SUM(COALESCE(env_tax_amount, 0)) FILTER (
      WHERE (v_acct IS NULL OR UPPER(COALESCE(accounting_status, 'UNPOSTED')) = v_acct)
        AND (v_tct IS NULL OR UPPER(COALESCE(tct_status, 'ORIGINAL')) = v_tct)
        AND (NOT COALESCE(p_only_missing_original, FALSE) OR xml_storage_path IS NULL)
        AND NOT (
          v_acct IS NULL
          AND v_tct IS NULL
          AND (
            UPPER(COALESCE(tct_status, 'ORIGINAL')) IN ('CANCELLED', 'REPLACED')
            OR UPPER(COALESCE(accounting_status, 'UNPOSTED')) = 'IGNORED'
          )
        )
    )), 0)::NUMERIC AS env_tax_total,
    COALESCE(ROUND(SUM(COALESCE(total_tax, 0)) FILTER (
      WHERE (v_acct IS NULL OR UPPER(COALESCE(accounting_status, 'UNPOSTED')) = v_acct)
        AND (v_tct IS NULL OR UPPER(COALESCE(tct_status, 'ORIGINAL')) = v_tct)
        AND (NOT COALESCE(p_only_missing_original, FALSE) OR xml_storage_path IS NULL)
        AND NOT (
          v_acct IS NULL
          AND v_tct IS NULL
          AND (
            UPPER(COALESCE(tct_status, 'ORIGINAL')) IN ('CANCELLED', 'REPLACED')
            OR UPPER(COALESCE(accounting_status, 'UNPOSTED')) = 'IGNORED'
          )
        )
    )), 0)::NUMERIC AS vat_total,
    COALESCE(ROUND(SUM(COALESCE(total_amount, 0)) FILTER (
      WHERE (v_acct IS NULL OR UPPER(COALESCE(accounting_status, 'UNPOSTED')) = v_acct)
        AND (v_tct IS NULL OR UPPER(COALESCE(tct_status, 'ORIGINAL')) = v_tct)
        AND (NOT COALESCE(p_only_missing_original, FALSE) OR xml_storage_path IS NULL)
        AND NOT (
          v_acct IS NULL
          AND v_tct IS NULL
          AND (
            UPPER(COALESCE(tct_status, 'ORIGINAL')) IN ('CANCELLED', 'REPLACED')
            OR UPPER(COALESCE(accounting_status, 'UNPOSTED')) = 'IGNORED'
          )
        )
    )), 0)::NUMERIC AS grand_total
  INTO v_res
  FROM public.gdt_invoices
  WHERE company_id = v_company_id
    AND (v_dir IS NULL OR direction = v_dir)
    AND (p_period_from IS NULL OR invoice_date >= p_period_from)
    AND (p_period_to IS NULL OR invoice_date <= p_period_to)
    AND (NOT COALESCE(p_only_alerts, FALSE) OR tct_alert_flag = TRUE)
    AND (
      v_search IS NULL
      OR invoice_no ILIKE ('%' || v_search || '%')
      OR invoice_series ILIKE ('%' || v_search || '%')
      OR seller_tax_code ILIKE ('%' || v_search || '%')
      OR seller_name ILIKE ('%' || v_search || '%')
      OR buyer_tax_code ILIKE ('%' || v_search || '%')
      OR buyer_name ILIKE ('%' || v_search || '%')
    );

  RETURN jsonb_build_object(
    'totalRows', COALESCE(v_res.total_rows, 0),
    'validCount', COALESCE(v_res.valid_count, 0),
    'excludedCount', COALESCE(v_res.excluded_count, 0),
    'postedCount', COALESCE(v_res.posted_count, 0),
    'unpostedValidCount', COALESCE(v_res.unposted_valid_count, 0),
    'missingOriginalCount', COALESCE(v_res.missing_original_count, 0),
    'preTaxTotal', COALESCE(v_res.pre_tax_total, 0),
    'envTaxTotal', COALESCE(v_res.env_tax_total, 0),
    'vatTotal', COALESCE(v_res.vat_total, 0),
    'grandTotal', COALESCE(v_res.grand_total, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_gdt_invoices_summary_rpc(TEXT, DATE, DATE, TEXT, TEXT, BOOLEAN, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_gdt_invoices_summary_rpc(TEXT, DATE, DATE, TEXT, TEXT, BOOLEAN, BOOLEAN, TEXT) TO authenticated;

-- 2. BỔ SUNG COMPOSITE & PARTIAL INDEXES CHO HIỆU NĂNG PRO
CREATE INDEX IF NOT EXISTS idx_gdt_invoices_comp_dir_date_status
  ON public.gdt_invoices (company_id, direction, invoice_date DESC, accounting_status);

CREATE INDEX IF NOT EXISTS idx_gdt_invoices_comp_series_no
  ON public.gdt_invoices (company_id, invoice_series, invoice_no);

CREATE INDEX IF NOT EXISTS idx_gdt_invoices_comp_missing_xml
  ON public.gdt_invoices (company_id, direction, invoice_date DESC)
  WHERE xml_storage_path IS NULL;

CREATE INDEX IF NOT EXISTS idx_purchase_invoices_comp_date
  ON public.purchase_invoices (company_id, invoice_date DESC);

CREATE INDEX IF NOT EXISTS idx_sales_invoices_comp_date
  ON public.sales_invoices (company_id, invoice_date DESC);

CREATE INDEX IF NOT EXISTS idx_vouchers_comp_date_status
  ON public.vouchers (company_id, voucher_date DESC, status);

-- 3. NÂNG STATEMENT TIMEOUT LÊN 120s CHO CÁC BULK RPC TRÊN SUPABASE PRO
ALTER FUNCTION public.post_sales_batch_from_gdt_rpc(JSONB) SET statement_timeout = '120s';
ALTER FUNCTION public.post_purchase_batch_from_gdt_rpc(JSONB) SET statement_timeout = '120s';
ALTER FUNCTION public.post_vouchers_batch_rpc(JSONB) SET statement_timeout = '120s';
ALTER FUNCTION public.upsert_gdt_invoices_batch_rpc(JSONB) SET statement_timeout = '120s';

-- 4. NÂNG HẠN MỨC FILE PRIVATE STORAGE BUCKETS CHO PRO (100 GB STORAGE)
UPDATE storage.buckets
   SET file_size_limit = 20971520 -- 20 MB/file (giữ nguyên public = FALSE & MIME whitelist)
 WHERE id IN ('erp-attachments', 'price-notices')
   AND public = FALSE;

-- 5. CẬP NHẬT THỐNG KÊ QUERY PLANNER
ANALYZE public.gdt_invoices;
ANALYZE public.purchase_invoices;
ANALYZE public.sales_invoices;
ANALYZE public.vouchers;
ANALYZE public.journal_entries;
