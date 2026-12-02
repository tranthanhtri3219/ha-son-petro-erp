# ARCHITECTURE RULES — ERP XĂNG DẦU HÀ SƠN PETRO

Tài liệu này là **bộ quy tắc kiến trúc bắt buộc** cho mọi kỹ sư và AI Agent làm việc trên kho mã nguồn ERP Xăng dầu Hà Sơn Petro (`React + Vite + Tailwind + Supabase`). Mọi đề xuất thiết kế, viết mới hoặc tái cấu trúc đều phải tuân thủ tuyệt đối 5 nguyên tắc dưới đây.

---

## 1. Single Source of Truth (Supabase là nguồn dữ liệu duy nhất)

1. **Cấm bản vá tạm bằng `localStorage` / `sessionStorage` cho dữ liệu nghiệp vụ:**
   - Tuyệt đối **không** lưu dữ liệu vận hành/nghiệp vụ (kỳ điều hành giá, chốt ca M16, đo bồn, trụ bơm, nhập/xuất kho, công nợ B2B, hóa đơn mua/bán, chứng từ, sổ kế toán, chấm công/lương, két sắt kế toán) chỉ trên `localStorage` hoặc `sessionStorage` để chống mất dữ liệu tạm thời.
   - `localStorage` chỉ được phép lưu tùy chọn giao diện không nhạy cảm (UI preferences) và bộ đệm đọc công khai đã được kiểm duyệt trong whitelist của `src/utils/dataMode.js`.
   - Ở môi trường `VITE_DATA_MODE=supabase` / Production, dữ liệu nghiệp vụ bắt buộc phải đọc/ghi qua Supabase PostgreSQL (qua RLS/RPC) để đảm bảo đồng bộ đa máy, đa trạm và an toàn khi tải lại trang (`F5`).

2. **Cấm lưu tệp đính kèm dạng chuỗi `base64` vào state kéo dài hoặc Database:**
   - Tuyệt đối **không** lưu file PDF, ảnh công văn điều hành giá, ảnh chụp trụ bơm, ảnh thước đo bồn, hay ảnh chứng từ gốc dưới dạng chuỗi `data:...;base64,` vào state lưu trữ lâu dài, `localStorage`, hay cột Database PostgreSQL.
   - Mọi tập tin đính kèm bắt buộc đi qua **Supabase Storage (Private Bucket)** với Signed URL thời hạn ngắn; bảng SQL chỉ lưu metadata và đường dẫn tương đối (`*_path`, `file_name`, `mime_type`, `file_size`).
   - Dữ liệu `base64` chỉ được phép tồn tại tạm thời trong bộ nhớ RAM trong tích tắc để gọi xử lý OCR/AI phía Edge Function rồi giải phóng ngay, không được persist.

---

## 2. Kỷ Luật Database & Migration

1. **Mọi thay đổi schema phải đi qua `supabase/migrations/`:**
   - Mọi thao tác tạo bảng, thêm/sửa cột, tạo index, trigger, RPC hoặc khai báo Storage Bucket bắt buộc có file SQL chuẩn đánh số tuần tự trong `supabase/migrations/` (và khuyến nghị có file rollback tương ứng trong `supabase/rollbacks/`).
   - **100% bảng nghiệp vụ mới** bắt buộc bật `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`, `REVOKE ALL FROM anon`, và định nghĩa đầy đủ RLS policies theo chuẩn phân quyền đa công ty (`company_id`), đa trạm fail-closed (`allowed_station_ids`), vai trò (`DIRECTOR`, `ACCOUNTANT`, `STATION_MGR`, `SALES`) và trạng thái `ACTIVE` hiện hữu trong hệ thống.
   - Mọi Storage Bucket mới bắt buộc là **Private Bucket** có giới hạn dung lượng, giới hạn MIME type và RLS policy trên `storage.objects` tách theo prefix `<company_id>/...`.

2. **Bảo toàn toàn vẹn dữ liệu & khóa ngoại nghiệp vụ:**
   - Không làm gãy hoặc bỏ qua tính toàn vẹn khóa ngoại và liên kết nghiệp vụ xuyên suốt chuỗi cốt lõi:
     `Công ty (companies)` → `Trạm xăng (stations)` → `Bồn chứa (tanks)` → `Trụ bơm / Vòi bơm` → `Kỳ điều hành giá` → `Chốt ca bán hàng (shift_logs)` → `Chứng từ & Bút toán kế toán (vouchers / journal_entries)`.
   - Giữ chặt các ràng buộc toàn vẹn (`CHECK` không âm giá/số lượng, `UNIQUE` chống trùng số chứng từ/kỳ hiệu lực, `idempotency_key` chống ghi trùng khi bấm đúp, `version` khóa lạc quan và dấu vết người thực hiện + thời điểm hiệu lực).

---

## 3. Chống Phình `src/contexts/DataContext.jsx`

1. **Đóng băng kích thước `src/contexts/DataContext.jsx`:**
   - `src/contexts/DataContext.jsx` đã vượt quá **10.000 dòng (~446 KB)** và là điểm nghẽn bảo trì/hiệu năng lớn nhất của frontend.
   - **Cấm** viết thêm logic nghiệp vụ phức tạp, thuật toán tính toán dài, hàm gọi Supabase trực tiếp, hoặc thêm state/handler phình to trực tiếp vào `DataContext.jsx`.

2. **Tách tầng theo mô-đun (`src/services/` + hooks/utils chuyên biệt):**
   - Mọi phân hệ mới hoặc phân hệ đang tái cấu trúc bắt buộc tách lớp giao tiếp Supabase (query, RPC, Storage upload, Realtime subscription, chuẩn hóa payload) ra file service riêng trong `src/services/` (ví dụ: `src/services/priceAdjustmentService.js`, `src/services/shiftService.js`, `src/services/voucherService.js`).
   - Logic tính toán thuần túy (pure business engines) đặt trong `src/utils/`.
   - `DataContext.jsx` chỉ đóng vai trò **lớp nối state mỏng (thin adapter)** để giữ tương thích cho các màn hình đang tiêu thụ context cho tới khi tách dần thành các context/hook theo miền nghiệp vụ.

---

## 4. Chuẩn Nghiệp Vụ Kế Toán & Đa Trạm

1. **Tuân thủ Thông tư 99/2025/TT-BTC & tách bạch Trạm sở hữu vs. Trạm BCC:**
   - Bảo toàn 100% logic định khoản, sổ cái bất biến, khóa sổ kỳ kế toán, số chứng từ tăng tiến đơn điệu và cơ chế bút toán đảo/điều chỉnh theo **Thông tư 99/2025/TT-BTC**.
   - Tuyệt đối tách bạch sổ sách, doanh thu, chi phí, quỹ tiền mặt và quyết toán chia lãi (TK 3388) giữa **Trạm sở hữu trực tiếp (`OWNED`)** và **Trạm Hợp tác kinh doanh (`BCC`)**.

2. **Cấm tự ý sai lệch công thức định lượng & thuế:**
   - Không tự ý xóa, làm tròn sai quy chuẩn (VND nguyên, làm tròn giá Vùng 2 `+2%` bội số 10 đ, tỷ lệ thuế GTGT/BVMT/TTĐB/TNDN) hoặc bỏ qua các công thức nghiệp vụ đã chốt:
     - Tính hao hụt xăng dầu theo định mức từng kỳ (`allowed_loss_percent`, `resolveLossNormVersion`).
     - Tính tồn bồn thực tế vs. tồn sổ sách (Barem đo bồn, nhập xe bồn, xuất qua vòi bơm loại trừ xả e/kiểm định).
     - Tính giá vốn bình quân gia quyền (BQGQ), đối chiếu 3 chiều EGAS–M16–HĐĐT, công nợ khách hàng B2B (131) & nhà cung cấp (331).

---

## 5. Quy Trình Làm Việc Bắt Buộc

1. **Lập kế hoạch trước khi sửa code (Plan-Before-Code):**
   - Mọi thay đổi kiến trúc, thêm/sửa schema Database, hoặc chỉnh sửa từ nhiều file trở lên bắt buộc phải xuất **Technical Plan** rõ ràng (luồng dữ liệu, thiết kế SQL/RLS, Storage, phân rã service/frontend, danh sách file tác động, kịch bản test) để duyệt trước khi viết code.

2. **Kiểm chứng & bàn giao sạch sau mỗi lần sửa code:**
   - Luôn chạy kiểm tra đóng gói (`npm run build`) và bộ kiểm thử bảo mật/toàn vẹn (`npm run test:security`) sau khi sửa code, đảm bảo `0` lỗi build, `0` lỗi TDZ, `0` lộ bí mật (`GEMINI_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`).
   - Không để lại lỗi runtime/console, không để lại mã vá tạm (`TODO` hack, fallback số liệu giả ở Production, hoặc gọi Edge Function đã ngừng dùng).
   - Báo cáo ngắn gọn, chính xác danh sách các file đã tạo/sửa và kết quả kiểm chứng thực tế.
