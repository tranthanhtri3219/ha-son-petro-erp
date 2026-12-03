# `invoice-email-ingest` Edge Function

Nhận tự động hóa đơn điện tử gốc (`.xml` + `.pdf` đi kèm) từ **Google Apps Script** chạy trên Gmail công ty/cá nhân với cơ chế lọc cứng 2 tầng (bỏ qua 100% sao kê ngân hàng, sao kê cá nhân, phiếu xuất kho và hóa đơn không khớp MST công ty).

## 1. Deploy lên Supabase (tắt verify_jwt vì dùng `X-Ingest-Secret` server-to-server)

```bash
supabase functions deploy invoice-email-ingest --no-verify-jwt
```

## 2. Cấu hình Secrets trên Supabase Dashboard (`Edge Functions → Secrets`)

| Secret Name | Bắt buộc | Mô tả |
|---|---|---|
| `INVOICE_INGEST_SECRET` | Có | Chuỗi bí mật ngẫu nhiên ≥ 32 ký tự (dán giống hệt vào `Code.gs`) |
| `INVOICE_INGEST_TAX_CODE` | Có | Mã số thuế công ty (VD: `0317729257`) |
| `INVOICE_INGEST_COMPANY_ID` | Tùy chọn | UUID `companies.id` (nếu không đặt sẽ tự tra theo `INVOICE_INGEST_TAX_CODE`) |
