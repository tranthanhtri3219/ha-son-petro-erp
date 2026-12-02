# Bộ Kiểm Thử Bảo Mật & Toàn Vẹn Kế Toán (T01 – T10)

## 1. Cấu trúc thư mục
- `run_suite.mjs`: Bộ chạy test tự động bằng Node.js cho toàn bộ 10 kịch bản `T01` – `T10` ở cả **Local (Unit/Mock Contract)** và **Supabase Staging (Integration thật)**, kèm bảng báo cáo 5 trạng thái (`Đã viết | Đã chạy | Đạt | Chưa đạt | Chờ chạy trên Supabase Staging`).
- `stagingClient.mjs`: Cấu hình kết nối project Supabase Staging qua biến môi trường.
- `sql_integrity_tests.sql`: Kịch bản SQL chạy trực tiếp trên PostgreSQL/Supabase Staging trong block `BEGIN ... ROLLBACK` để kiểm chứng Trigger, RLS và RPC mà không làm bẩn dữ liệu Staging.

## 2. Chạy kiểm thử Local (không cần Internet/Supabase)
```bash
npm run test:security
```

## 3. Chạy kiểm thử Integration trên Supabase Staging
1. Cấp biến môi trường Staging (KHÔNG dùng key Production):
   - `RUN_SUPABASE_STAGING=1`
   - `STAGING_SUPABASE_URL=https://<staging-ref>.supabase.co`
   - `STAGING_SUPABASE_ANON_KEY=<staging-anon-key>`
   - `STAGING_SUPABASE_SERVICE_ROLE_KEY=<staging-service-role-key>` (tuỳ chọn cho kiểm tra cấp Admin/SQL)
   - Các tài khoản test `STAGING_TEST_DIRECTOR_*`, `STAGING_TEST_ACCOUNTANT_*`, `STAGING_TEST_STATION_MGR_*`, `STAGING_TEST_SALES_*`, `STAGING_TEST_OTHER_COMPANY_*`.
2. Chạy lệnh:
   ```bash
   RUN_SUPABASE_STAGING=1 node tests/security_and_integrity/run_suite.mjs
   ```
3. Chạy bộ kiểm thử SQL trực tiếp trên Supabase SQL Editor hoặc `psql`:
   ```bash
   psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/security_and_integrity/sql_integrity_tests.sql
   ```
