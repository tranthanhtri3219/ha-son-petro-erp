# Supabase Edge Function: `minvoice-sync` (Hà Sơn Petro)

Edge Function đồng bộ hóa đơn điện tử bán ra từ cổng **M-Invoice** về hệ thống ERP & Kế toán Hà Sơn Petro - E-Office.

---

## 1. Thiết lập biến môi trường bí mật (Secrets)
Chạy lệnh Supabase CLI để cấu hình thông tin đăng nhập API M-Invoice mà không lưu lộ trên mã nguồn:

```bash
# Thiết lập thông tin kết nối cổng M-Invoice
supabase secrets set MINVOICE_BASE_URL="https://0317729257.minvoice.app"
supabase secrets set MINVOICE_TAX_CODE="0317729257"
supabase secrets set MINVOICE_USERNAME="tai_khoan_api_minvoice"
supabase secrets set MINVOICE_PASSWORD="mat_khau_api_minvoice"
```

---

## 2. Deploy Edge Function lên Supabase Project

```bash
# Deploy function lên Supabase Cloud
supabase functions deploy minvoice-sync --no-verify-jwt
```

---

## 3. Kiểm tra thực thi (Test Curl)

```bash
curl -i --location --request POST 'https://<PROJECT-REF>.supabase.co/functions/v1/minvoice-sync' \
  --header 'Content-Type: application/json' \
  --data '{"fromDate":"2026-11-12","toDate":"2026-11-12","serials":["1C26THS"]}'
```
