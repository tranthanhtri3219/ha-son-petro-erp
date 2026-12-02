# Kế hoạch Triển khai Cơ sở dữ liệu Supabase — ERP Xăng Dầu (TT99/2025)

Bộ migration này thiết kế cho **1 Project Supabase độc lập** theo mô hình **Công ty mẹ (`companies`) — Nhiều Chi nhánh/Trạm (`stations`)**, đảm bảo toàn vẹn kế toán kép, khóa sổ, tách Maker–Checker và bảo mật dữ liệu nhiều tầng ở ngay Database PostgreSQL.

---

## 1. Cấu trúc File Migration & Rollback

| Thứ tự | Migration File | Rollback File | Mục tiêu chính |
| :--- | :--- | :--- | :--- |
| **001** | `supabase/migrations/001_core_schema.sql` | `supabase/rollbacks/001_core_schema.down.sql` | 18 bảng cốt lõi (`company_id`, `station_id`, `version`, `idempotency_key`), tách PII (`employees_basic` vs `employees_sensitive`), bảng tổng hợp `account_period_balances` & hệ thống Index báo cáo. |
| **002** | `supabase/migrations/002_ledger_integrity_rpc.sql` | `supabase/rollbacks/002_ledger_integrity_rpc.down.sql` | Trigger **Append-only** Sổ cái, `CONSTRAINT TRIGGER DEFERRABLE` khóa cân `Nợ = Có` & `lock_date`, cấp số chứng từ concurrent (`voucher_sequences`) và 4 RPC nguyên tử (`post_voucher_rpc`, `submit_shift_m16_rpc`, `approve_request_rpc`, `reverse_voucher_rpc`). |
| **003** | `supabase/migrations/003_rls_audit_storage.sql` | `supabase/rollbacks/003_rls_audit_storage.down.sql` | `ENABLE ROW LEVEL SECURITY` trên 100% bảng, helper `auth_user_context()`, chống leo thang `user_profiles`, `audit_logs` bất biến phía server và Private Bucket `erp-attachments` (Signed URL). |

---

## 2. Sơ đồ Phân tách Dữ liệu & Kiểm soát Nội bộ

1. **Sổ cái Tập trung & Tổng hợp Kỳ:**
   - `vouchers` + `voucher_lines`: Sau khi chuyển `status = 'POSTED'`, mọi lệnh `UPDATE` hoặc `DELETE` đều bị Trigger `trg_vouchers_immutable` / `trg_voucher_lines_immutable` từ chối tuyệt đối.
   - Mọi chỉnh sửa kỳ cũ (bao gồm hóa đơn điều chỉnh/thay thế kỳ khóa sổ) phải gọi `reverse_voucher_rpc(...)` để sinh chứng từ `NVK` mới trong kỳ đang mở với `adjusted_voucher_id` và cờ `requires_tax_amendment = TRUE`.
   - `account_period_balances` được cập nhật đồng bộ trong Transaction bởi `apply_voucher_to_period_balances_tx()` để truy vấn BCTC tức thì.

2. **Chống Trùng lặp, Xung đột & Tự duyệt (Maker–Checker):**
   - **Idempotency:** Mọi bảng giao dịch và RPC kiểm tra `idempotency_key` (`UNIQUE`), trả lại bản ghi cũ nếu client gửi trùng request.
   - **Optimistic Locking:** Cột `version` tăng tự động; `approve_request_rpc` và cập nhật nháp yêu cầu khớp `expected_version`.
   - **Maker–Checker:** `approve_request_rpc` chặn cứng `auth.uid() = created_by` (kể cả `DIRECTOR`), trừ khi công ty bật `companies.allow_single_owner_self_approval = TRUE` (khi đó hệ thống bắt buộc ghi `SINGLE_OWNER_SELF_APPROVAL_EXCEPTION` vào `audit_logs`).

3. **Tách PII Nhân sự:**
   - `employees_basic`: Thông tin công việc phục vụ phân ca, chấm công tại trạm.
   - `employees_sensitive`: CCCD, MST cá nhân, số TK ngân hàng, mức lương, BHXH, người phụ thuộc — cô lập hoàn toàn khỏi `STATION_MGR` và `SALES`.

---

## 3. Ma trận Phân quyền RLS 2 Tầng (`auth_user_context()`)

Hàm `public.auth_user_context()` đọc trực tiếp `company_id`, `role`, `allowed_station_ids` từ `public.user_profiles` theo `auth.uid()` — **tuyệt đối không tin** `company_id` hay `station_id` từ client.

| Vai trò | Phạm vi `company_id` | Trạm / Két (`1111`) | Tiền gửi (`1121`) & Vay (`341`) | Khách hàng & Doanh thu (`131/511`) | Giá vốn (`632`) | PII Nhân sự (`employees_sensitive`) | `audit_logs` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`DIRECTOR`** | Toàn công ty | Tất cả | Đọc & Ghi | Đọc & Ghi | Đọc | **Đọc & Ghi** | Chỉ Đọc & Ghi mới |
| **`ACCOUNTANT`** | Toàn công ty | Tất cả | Đọc & Ghi | Đọc & Ghi | Đọc & Ghi | **Đọc & Ghi** | Chỉ Đọc & Ghi mới |
| **`STATION_MGR`** | Công ty mình | Chỉ `allowed_station_ids` (cấm `1111-VP`) | **Bị chặn** | Theo trạm được giao | **Bị chặn** | **Bị chặn** | **Không được xem** |
| **`SALES`** | Công ty mình | **Bị chặn** | **Bị chặn** | Chỉ Khách B2B, `PT/BC/PXK/BBĐCCN` | **Bị chặn** | **Bị chặn** | **Không được xem** |

### Storage Bảo mật (`erp-attachments`)
- Bucket cấu hình **`public = FALSE`** (Private).
- Quy ước đường dẫn: `<company_id>/<station_id_hoac_vp>/<ten_file>`.
- Client bắt buộc dùng `createSignedUrl(..., 300)` có thời hạn ngắn để hiển thị ảnh chứng từ.

---

## 4. Hướng dẫn Chạy lên Supabase CLI & Rollback

### Cài đặt & Đẩy Migration lên Project Supabase
```bash
# 1. Đăng nhập và liên kết Project Supabase độc lập
npx supabase login
npx supabase link --project-ref <YOUR_PROJECT_REF>

# 2. Kiểm tra trạng thái local và đẩy lần lượt 001 -> 002 -> 003
npx supabase db push
```

*(Hoặc chạy thủ công từng file `001_core_schema.sql` -> `002_ledger_integrity_rpc.sql` -> `003_rls_audit_storage.sql` trong **Supabase SQL Editor**).*

### Quy trình Rollback (Theo thứ tự ngược 003 -> 002 -> 001)
Chạy trong SQL Editor khi cần hoàn nguyên:
1. `supabase/rollbacks/003_rls_audit_storage.down.sql`
2. `supabase/rollbacks/002_ledger_integrity_rpc.down.sql`
3. `supabase/rollbacks/001_core_schema.down.sql`
