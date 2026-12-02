# Supabase Edge Function: `fuel-price-sync`

Edge Function hỗ trợ tự động hóa luồng **Điều hành Giá Bán lẻ 15h Thứ Năm** cho dự án **Hà Sơn Petro - E-Office**:
1. `OCR_PARSE`: Nhận ảnh/PDF thông báo giá xăng dầu (gửi qua Zalo hoặc văn bản quét), sử dụng Gemini 2.5 Flash Multimodal Vision API để trích xuất cấu trúc JSON: Số công văn BCT, ngày/giờ hiệu lực, bảng giá Vùng 1 & Vùng 2 chi tiết.
2. `FETCH_ONLINE`: Kéo tự động bảng giá bán lẻ xăng dầu niêm yết mới nhất từ cổng thông tin giá chính thức.

---

## 1. Thiết lập Biến Môi trường (Secret)

Trước khi deploy, thiết lập Gemini API Key cho dự án Supabase:

```bash
# Thiết lập API key của Google Gemini
supabase secrets set GEMINI_API_KEY=your_gemini_api_key_here
```

---

## 2. Deploy Edge Function

Triển khai function lên Supabase:

```bash
# Deploy function không cần xác thực JWT cho webhook/client app
supabase functions deploy fuel-price-sync --no-verify-jwt
```

---

## 3. Schema Dữ Liệu Phản Hồi

```json
{
  "ok": true,
  "source": "GEMINI_VISION",
  "data": {
    "bct_dispatch_no": "9846/BCT-TTTN",
    "bct_dispatch_date": "2026-11-19",
    "effective_time": "15:00",
    "effective_date": "2026-11-19",
    "items": [
      {
        "item_code": "RON95-E10-M3",
        "item_name": "Xăng E10 RON95 Mức 3",
        "zone1_old": 19840,
        "zone1_new": 19100,
        "zone1_diff": -740,
        "zone2_old": 20230,
        "zone2_new": 19480,
        "zone2_diff": -750
      }
    ]
  }
}
```
