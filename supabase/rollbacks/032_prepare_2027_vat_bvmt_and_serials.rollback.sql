-- =============================================================================
-- Rollback Migration 032
-- =============================================================================

-- 1) Ngưng kích hoạt (hoặc xóa nếu chưa dùng) dải ký hiệu năm 2027
DELETE FROM public.station_invoice_serials
WHERE invoice_serial IN (
  '1C27MHS', '1C27THS',
  '1C27MPT', '1C27MSP', '1C27MYY', '1C27MPA', '1C27MPB', '1C27MPC'
);

-- 2) Gỡ 2 key cấu hình kkkntEndDate & postKkkntVatRate trong system_configs.extra_config
UPDATE public.system_configs
SET
  extra_config = jsonb_set(
    COALESCE(extra_config, '{}'::jsonb),
    '{accountingTax}',
    (COALESCE(extra_config->'accountingTax', '{}'::jsonb) - 'kkkntEndDate' - 'postKkkntVatRate'),
    TRUE
  ),
  updated_at = NOW();

-- Lưu ý: để khôi phục phiên bản cũ của submit_shift_m16_rpc, chạy lại phần 4.1 trong 009_station_operations.sql.
