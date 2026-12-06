# Edge Function: `gdt-invoice-proxy`

Cầu nối 100% Web-native giữa ERP Hà Sơn Petro và Cổng Hóa đơn Điện tử Tổng cục Thuế (`https://hoadondientu.gdt.gov.vn/api`), chạy trên Supabase Edge Functions (Deno) và kết nối qua Relay IP Việt Nam (`tools/gdt-vn-relay`).

## Bảo mật
- Bắt buộc xác thực Supabase JWT + kiểm tra `status = ACTIVE` + chỉ cho phép vai trò `DIRECTOR` hoặc `ACCOUNTANT` thông qua `_shared/security.ts` (`enforceEdgeSecurity`).
- Rate Limit `40` yêu cầu / phút / User + IP.
- CORS theo whitelist `ALLOWED_ORIGINS` (`buildWhitelistCorsHeaders`).
- Tuyệt đối không ghi log mật khẩu Cổng thuế, `gdtToken`, `gdtCookies`, hay mã Captcha.
- Làm sạch SVG Captcha theo **whitelist** thuộc tính hình học (`<svg>`/`<path>`), giải nén ZIP chống zip-bomb (`safeUnzip`), chặn XXE (`<!DOCTYPE`/`<!ENTITY`), đối chiếu định danh XML trước khi lưu Private Bucket `erp-attachments/<company_id>/gdt-invoices/<direction>/<yyyy-mm>/<uuid>.xml`.

## Các Action hỗ trợ (`POST /functions/v1/gdt-invoice-proxy`)
1. `check_connection` — Chẩn đoán nhanh Relay IP Việt Nam (`/health/gdt`) hoặc kết nối trực tiếp tới CQT.
2. `get_captcha` — Gọi `GET /captcha`, giữ Cookie Jar (`gdtCookies`), làm sạch SVG theo whitelist và trả `{ ok, ckey, captchaSvg, captchaImage, gdtCookies }`.
3. `authenticate` — Gọi `POST /security-taxpayer/authenticate` kèm `gdtCookies` và trả `{ ok, gdtToken, gdtCookies, expiresHintSec: 1800 }`.
4. `fetch_page` — Kéo từng trang hóa đơn (`INBOUND`/`OUTBOUND`), hỗ trợ lọc `ttxly` (`5/6/7/8`), hỗ trợ truyền CAPTCHA riêng (`ckey`/`cvalue`) cho nhánh máy tính tiền `POS_SCO` (`/sco-query/...`), tự retry 429/5xx, trả `gdtCookies`, `total`, `nextState`, map đủ 6 trạng thái `tthai` (`1..6`) và thuế BVMT (`env_tax_amount`).
5. `download_xml` — Tải `export-xml` (tự fallback `query` ↔ `sco-query`), giải nén an toàn lấy `.xml`, đối chiếu định danh, lưu Private Bucket `erp-attachments` (fallback `/detail` nếu không có XML).
6. `view_html` — Dựng bản thể hiện HTML tự chứa từ gói ZIP của CQT kèm CSP nghiêm ngặt (chỉ hiển thị trong `<iframe sandbox="allow-scripts">`, không lưu DB).

## Lệnh triển khai (Deploy)
```bash
supabase functions deploy gdt-invoice-proxy
```

## Cấu hình biến môi trường (Supabase Dashboard -> Edge Functions -> Secrets)
| Biến môi trường | Bắt buộc | Mặc định | Mô tả |
| :--- | :---: | :--- | :--- |
| `ALLOWED_ORIGINS` | Khuyến nghị (Prod) | Localhost (dev) | Danh sách domain ERP được phép gọi CORS, cách nhau bởi dấu phẩy |
| `GDT_API_BASE_URL` | Tùy chọn | `https://hoadondientu.gdt.gov.vn/api` | Base URL API Cổng Hóa đơn điện tử TCT |
| `GDT_PROXY_URL` | Bắt buộc khi chạy Supabase Cloud | *(trống — gọi trực tiếp)* | URL Relay IP Việt Nam (`tools/gdt-vn-relay`) |
| `GDT_PROXY_SECRET` | Bắt buộc khi dùng `GDT_PROXY_URL` | *(trống)* | Mã bí mật gửi qua header `X-Proxy-Secret` |
