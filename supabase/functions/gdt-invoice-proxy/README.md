# Edge Function: `gdt-invoice-proxy`

Cầu nối 100% Web-native giữa ERP Hà Sơn Petro và Cổng Hóa đơn Điện tử Tổng cục Thuế (`https://hoadondientu.gdt.gov.vn:30000`), chạy trực tiếp trên Supabase Edge Functions (Deno) mà không yêu cầu cài đặt Python hay công cụ máy trạm.

## Bảo mật
- Bắt buộc xác thực Supabase JWT + kiểm tra `status = ACTIVE` + chỉ cho phép vai trò `DIRECTOR` hoặc `ACCOUNTANT` thông qua `_shared/security.ts` (`enforceEdgeSecurity`).
- Rate Limit `40` yêu cầu / phút / User + IP.
- CORS theo whitelist `ALLOWED_ORIGINS` (`buildWhitelistCorsHeaders`).
- Tuyệt đối không ghi log mật khẩu Cổng thuế, `gdtToken`, hay mã Captcha.
- Lưu tệp XML gốc bằng chính JWT của người dùng vào Private Bucket `erp-attachments/<company_id>/gdt-invoices/<direction>/<yyyy-mm>/<uuid>.xml`.

## Các Action hỗ trợ (`POST /functions/v1/gdt-invoice-proxy`)
1. `get_captcha` — Gọi `GET /captcha`, làm sạch SVG (chống XSS) và trả `{ ok, ckey, captchaSvg }`.
2. `authenticate` — Gọi `POST /security-taxpayer/authenticate` và trả `{ ok, gdtToken, expiresHintSec: 1800 }`.
3. `fetch_page` — Kéo từng trang hóa đơn (`INBOUND`/`OUTBOUND`, hỗ trợ cả `REGULAR` và `POS_SCO` máy tính tiền `/sco-query/...`), map đầy đủ 6 trạng thái `tthai` (`1..6`) của TCT.
4. `download_xml` — Tải `export-xml`, tự động giải nén `.zip` ngay trên Edge Function lấy đúng tệp `.xml` gốc (fallback `/detail` nếu không có XML), lưu lên Private Bucket `erp-attachments` và trả `{ ok, xmlStoragePath, items }`.

## Lệnh triển khai (Deploy)
```bash
supabase functions deploy gdt-invoice-proxy
```

## Cấu hình biến môi trường (Supabase Dashboard -> Edge Functions -> Secrets)
| Biến môi trường | Bắt buộc | Mặc định | Mô tả |
| :--- | :---: | :--- | :--- |
| `ALLOWED_ORIGINS` | Khuyến nghị (Prod) | Localhost (dev) | Danh sách domain ERP được phép gọi CORS, cách nhau bởi dấu phẩy |
| `GDT_API_BASE_URL` | Tùy chọn | `https://hoadondientu.gdt.gov.vn:30000` | Base URL API Cổng Hóa đơn điện tử TCT (không thêm `/s-api`) |
| `GDT_PROXY_URL` | Tùy chọn | *(trống — gọi trực tiếp)* | URL reverse proxy đặt tại IP Việt Nam trong trường hợp Cổng TCT chặn IP nước ngoài của Supabase Edge |
| `GDT_PROXY_SECRET` | Tùy chọn | *(trống)* | Mã bí mật gửi qua header `X-Proxy-Secret` khi dùng `GDT_PROXY_URL` |
