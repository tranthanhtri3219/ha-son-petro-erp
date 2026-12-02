# Sổ Tay Diễn Tập Sao Lưu & Phục Hồi Dữ Liệu (Backup & Recovery Runbook)

> **Phạm vi áp dụng:** Hệ thống ERP & Kế toán Xăng dầu chuẩn Thông tư 99/2025/TT-BTC vận hành trên Supabase (`PostgreSQL` + `Auth` + Private Storage Bucket `erp-attachments`).  
> **Nguyên tắc vàng:** *Một bản sao lưu chưa từng được phục hồi thử nghiệm trên môi trường tách biệt (Staging) coi như chưa tồn tại.*

---

## 1. Cấu Hình Sao Lưu Định Kỳ (Production Guardrails)

### 1.1. Cơ sở dữ liệu PostgreSQL (Supabase Daily Backup + PITR)
1. **Daily Automated Backups:** Bật mặc định theo ngày trên Supabase Dashboard (`Project Settings → Database → Backups`), lưu tối thiểu **30 ngày** (hoặc **90 ngày** theo gói Pro/Team cho dữ liệu kế toán).
2. **Point-in-Time Recovery (PITR):**
   - Kích hoạt **PITR** (`WAL archiving` mỗi 5 phút) đối với môi trường Production để khôi phục chính xác về thời điểm **ngay trước sự cố** (`RPO <= 5 phút`, `RTO <= 60 phút`).
3. **Bản sao lưu Logic ngoại tuyến (Logical Dump `pg_dump` trước mỗi đợt nâng cấp lớn):**
   ```bash
   # Xuất cấu trúc + dữ liệu (chỉ thực hiện từ máy quản trị bảo mật, KHÔNG lưu file dump lên Git)
   pg_dump "$PROD_DB_DIRECT_URL" \
     --format=custom \
     --no-owner \
     --no-privileges \
     --file="backup_erp_$(date +%Y%m%d_%H%M).dump"
   ```
   - Nén và mã hóa AES-256 trước khi đẩy sang kho lưu trữ lạnh (Object Storage độc lập / Ổ cứng bảo mật của Kế toán trưởng).

### 1.2. Sao Lưu Tệp Đính Kèm Private Bucket (`erp-attachments`)
Bucket `erp-attachments` lưu ảnh chốt ca M16, biên bản đo bồn và hóa đơn XML/PDF theo đường dẫn `<company_id>/<station_id_or_vp>/<filename>` (KHÔNG nằm trong `pg_dump`).
- **Tần suất đồng bộ:** Hằng đêm lúc `02:00 GMT+7` (hoặc đồng bộ tăng dần hằng ngày bằng `rclone` / Supabase Storage API sử dụng khóa `SERVICE_ROLE` chỉ đọc tại máy chủ Backup riêng):
  ```bash
  # Đồng bộ 1 chiều từ Supabase S3-compatible Endpoint về thư mục/bucket dự phòng
  rclone sync supabase-prod:erp-attachments cold-backup:erp-attachments-archive \
    --fast-list --transfers=4 --log-file="storage_sync_$(date +%Y%m%d).log"
  ```
- Kiểm tra chéo số lượng tệp nguồn và đích khớp nhau mỗi cuối tháng trước khi khóa sổ.

---

## 2. Quy Trình Diễn Tập Khôi Phục Hàng Quý Trên Supabase Staging

> **Lịch thực hiện bắt buộc:** Tối đa 90 ngày/lần (Tuần đầu của Quý I, II, III, IV) trên **1 Project Supabase phụ hoàn toàn độc lập (`Staging`)**. Tuyệt đối KHÔNG chạy lệnh `restore` đè lên Production trong khi diễn tập.

### Bước 1: Chuẩn bị môi trường Staging sạch
1. Tạo hoặc Reset một Project Supabase Staging riêng biệt (có `STAGING_SUPABASE_URL` và `STAGING_DB_URL` riêng).
2. Chọn mốc thời gian phục hồi mục tiêu `T_target` (ví dụ: cuối ngày khóa sổ kỳ trước `23:59:59 GMT+7`) để đối chiếu với số liệu thực tế tại `T_target`.

### Bước 2: Thực thi khôi phục Database & Storage lên Staging
1. **Khôi phục qua PITR / Backup của Supabase** (hoặc nạp file `.dump` ngoại tuyến vào Staging):
   ```bash
   pg_restore --clean --if-exists --no-owner --no-privileges \
     --dbname="$STAGING_DB_URL" "backup_erp_YYYYMMDD_HHMM.dump"
   ```
2. **Kiểm tra tái lập Trigger, RLS & Private Bucket:**
   - Xác minh toàn bộ bảng trong `public` đều có `ROW LEVEL SECURITY ENABLED`.
   - Đồng bộ ngược một phần/toàn bộ dữ liệu mẫu từ kho lưu trữ lạnh vào bucket `erp-attachments` trên Staging.

### Bước 3: Kiểm chứng Toàn Vẹn Kế Toán (`8/8 Đạt`) & Bảo Mật (`T01 - T10`)
1. Chạy bộ test SQL toàn vẹn trên Staging:
   ```bash
   psql "$STAGING_DB_URL" -v ON_ERROR_STOP=1 -f tests/security_and_integrity/sql_integrity_tests.sql
   ```
2. Chạy bộ kiểm thử tự động Node đối chiếu Staging:
   ```bash
   RUN_SUPABASE_STAGING=1 node tests/security_and_integrity/run_suite.mjs
   ```
3. Kết nối bản build thử nghiệm (`VITE_DATA_MODE=supabase`) trỏ vào `STAGING_SUPABASE_URL`, đăng nhập bằng tài khoản `ACCOUNTANT` (có MFA TOTP):
   - Mở **Kế toán Tổng hợp → Kiểm tra sức khỏe sổ sách** (`accountingHealthCheck.js`) và xác nhận **đạt `8/8 Đạt` (0 Lỗi, 0 Cảnh báo bất thường)**.
   - Kiểm tra xem 5 chứng từ có ảnh đính kèm M16 ngẫu nhiên trả về **Signed URL** hợp lệ (hết hạn 300 giây) và xem được ảnh.

### Bước 4: Bảng Nghiệm Thu Diễn Tập Khôi Phục Hàng Quý

| STT | Hạng mục kiểm chứng sau khôi phục Staging | Tiêu chí Đạt (Pass) | Kết quả thực tế | Ghi chú / Bằng chứng |
| :-: | :--- | :--- | :---: | :--- |
| 1 | Thời gian khôi phục hoàn tất (`RTO`) | ≤ 60 phút kể từ lúc kích hoạt | ☐ Đạt / ☐ Chưa | Ghi giờ bắt đầu & kết thúc |
| 2 | Mất mát dữ liệu (`RPO`) so với mốc `T_target` | 0 chứng từ đã `POSTED` bị thiếu trước `T_target` | ☐ Đạt / ☐ Chưa | Đối chiếu `COUNT(*)` bảng `vouchers`, `shift_logs` |
| 3 | Kiểm tra tự động Sổ sách (`accountingHealthCheck.js`) | **`8/8 Đạt`** (`passedCount = 8`, `errorCount = 0`) | ☐ Đạt / ☐ Chưa | Đính kèm ảnh chụp / log JSON |
| 4 | Khớp tổng phát sinh Nợ = Có trên Sổ cái & `account_period_balances` | Chênh lệch = `0 VNĐ` | ☐ Đạt / ☐ Chưa | So sánh với Báo cáo kỳ khóa sổ gốc |
| 5 | Bộ kiểm thử bảo mật & RLS (`T01 – T10` + `sql_integrity_tests.sql`) | **10/10 Kịch bản Đạt** | ☐ Đạt / ☐ Chưa | Log lệnh `run_suite.mjs` |
| 6 | Phục hồi tệp Private Bucket (`erp-attachments`) & Signed URL | Mở được tối thiểu 5/5 ảnh/HĐ ngẫu nhiên | ☐ Đạt / ☐ Chưa | Kiểm tra HTTP 200 từ Signed URL |

- **Người xác nhận:** Kỹ sư vận hành Hệ thống + Kế toán trưởng ký tên lưu hồ sơ kiểm toán quý.

---

## 3. Quy Trình Xử Lý Khi Migration Thất Bại (Rollback SOP)

### 3.1. Nguyên tắc trước khi chạy Migration mới
- **BẮT BUỘC** chạy `pg_dump` trước khi áp dụng bất kỳ file SQL nào lên Production.
- Luôn kiểm thử migration trên **Staging** trước khi đẩy lên Production.

### 3.2. Thứ tự Rollback khi phát hiện lỗi Migration
Hệ thống đã trang bị sẵn 3 file Rollback tương ứng tại `supabase/rollbacks/`. Nếu quá trình triển khai gặp lỗi hoặc sai lệch logic, thực hiện rollback **ngược thứ tự cài đặt** (`003 -> 002 -> 001` tùy tầng bị lỗi):

1. **Bước 1 — Đưa ứng dụng về chế độ bảo trì / tạm dừng ghi mới** để tránh phát sinh chứng từ dở dang.
2. **Bước 2 — Chạy file Rollback tương ứng từng tầng:**
   - Nếu lỗi ở tầng RLS / Audit Trigger / Storage (`003`):
     ```bash
     psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/rollbacks/003_rls_audit_storage.down.sql
     ```
   - Nếu lỗi ở tầng RPC ghi sổ / Trigger bất biến / Idempotency (`002`):
     ```bash
     psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/rollbacks/002_ledger_integrity_rpc.down.sql
     ```
   - Nếu cần gỡ toàn bộ schema lõi (`001` — **chỉ thực hiện khi chưa có dữ liệu thật hoặc đã có bản dump trước đó**):
     ```bash
     psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/rollbacks/001_core_schema.down.sql
     ```
3. **Bước 3 — Khôi phục từ Backup/PITR nếu schema rollback liên quan tới mất cột/bảng:** Khôi phục về mốc ngay trước khi chạy migration bằng PITR hoặc `pg_restore`.
4. **Bước 4 — Kiểm tra lại sau Rollback:** Chạy lại `npm run build`, `npm run test:security` và kiểm tra sức khỏe sổ sách `8/8 Đạt` trước khi mở lại cho người dùng.
