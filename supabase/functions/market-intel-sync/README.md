# Supabase Edge Function: `market-intel-sync`

Function đồng bộ thị trường dầu khí quốc tế, Tỷ giá Vietcombank chính thức và Trích xuất Dự báo `ΔP` 15h Thứ Năm phục vụ Bàn Điều hành Nhập hàng Real-time (Fuel Trading Desk) của **Hà Sơn Petro - E-Office**.

## 1. Cấu hình Secret (Tùy chọn cho Gemini AI):
Nếu muốn kích hoạt trích xuất dự báo và phân tích tin tức năng lượng bằng trí tuệ nhân tạo Gemini 2.5 Flash:

```bash
# Thiết lập secret GEMINI_API_KEY trên Supabase Dashboard hoặc qua Supabase CLI:
supabase secrets set GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
```

*Lưu ý: Nếu không cấu hình `GEMINI_API_KEY`, Edge Function tự động kích hoạt mô hình định lượng tương quan tuyến tính chuẩn giữa RBOB/Gasoil + Tỷ giá VCB để tính `ΔP` dự báo và cung cấp bản tin năng lượng chuẩn xác.*

## 2. Deploy Edge Function:
```bash
supabase functions deploy market-intel-sync --no-verify-jwt
```

## 3. Cơ chế Bảo vệ Egress (supabase-egress-guard):
- Bộ nhớ đệm in-memory TTL 15 phút giữa các lần gọi liên tiếp.
- Client có thể truyền `{ "forceRefresh": true }` để yêu cầu kéo dữ liệu mới nhất ngay lập tức khi người dùng bấm nút **Cập nhật Real-time**.
- Xử lý CORS headers đầy đủ cho các phương thức `POST`, `GET`, `OPTIONS`.
