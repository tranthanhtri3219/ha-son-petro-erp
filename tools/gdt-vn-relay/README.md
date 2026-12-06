# GDT VN Relay (`tools/gdt-vn-relay`)

Máy chủ chuyển tiếp (Reverse Proxy) siêu nhẹ chạy trên IP Việt Nam cho Supabase Edge Function `gdt-invoice-proxy`.
Đã nâng cấp theo chuẩn `QuanLyHoaDon 1.7.0`: chuyển tiếp đầy đủ `End-Point`, `request-id`, `Accept-Language`, `ckey`/`cvalue`, **Cookie Jar (`X-GDT-Cookie` ↔ `X-GDT-Set-Cookie`)** và tự giãn cách tối thiểu `1000ms`/request để tránh tường lửa CQT chặn IP.

## 1. Chạy test ngay trên máy Windows cá nhân (IP mạng nhà/văn phòng VN)

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\gdt-vn-relay\start-local-tunnel.ps1
```

Sau khi cửa sổ hiện URL `https://xxxx.trycloudflare.com` và chuỗi `GDT_PROXY_SECRET`:
1. Kiểm tra nhanh relay trên máy chạm CQT thông suốt chưa (mở 1 cửa sổ PowerShell khác):
   ```powershell
   Invoke-RestMethod -Uri "http://127.0.0.1:8787/health/gdt" -Headers @{ "X-Proxy-Secret" = "<CHUOI_SECRET_HIEN_THI>" }
   ```
   Nếu trả về `ok: True`, `status: 200`, `hasKey: True` là kết nối CQT từ IP Việt Nam **thông suốt 100%**.
2. Cập nhật 2 Secrets trên **Supabase Dashboard → Project Settings → Edge Functions → Secrets**:
   - `GDT_PROXY_URL` = `https://xxxx.trycloudflare.com`
   - `GDT_PROXY_SECRET` = `<CHUOI_SECRET_HIEN_THI>`
3. Deploy lại Edge Function (chỉ cần chạy 1 lần sau khi nâng cấp):
   ```bash
   supabase functions deploy gdt-invoice-proxy
   ```

## 2. Chuyển sang VPS Việt Nam (Production 24/7)

> **Lưu ý chọn VPS:** Nên chọn nhà cung cấp VPS có dải IP dân cư/ISP Việt Nam sạch (Viettel IDC, VNPT, FPT, Vietnix, Nhân Hòa...). Mở cổng `443/tcp` (HTTPS) trên UFW/Cloud Firewall; **không** mở cổng `8787` ra công khai (chỉ để `127.0.0.1:8787` sau Nginx HTTPS).

### Khuyến nghị: Chạy `server.mjs` bằng PM2/systemd + Nginx SSL làm reverse proxy phía trước
Cách này giữ nguyên toàn bộ tính năng giãn cách 1s/request, chuyển đổi `X-GDT-Cookie` ↔ `Cookie`, đóng gói `X-GDT-Set-Cookie` và endpoint `/health/gdt`:

```bash
# Chạy relay nội bộ trên VPS (chỉ lắng nghe 127.0.0.1:8787)
HOST=127.0.0.1 PORT=8787 GDT_PROXY_SECRET="THAY_BANG_CHUOI_BI_MAT_32_KY_TU" node server.mjs
```

Cấu hình Nginx HTTPS trỏ về `127.0.0.1:8787`:

```nginx
server {
    listen 443 ssl http2;
    server_name gdt-relay.hasonpetro.vn;

    ssl_certificate     /etc/letsencrypt/live/gdt-relay.hasonpetro.vn/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/gdt-relay.hasonpetro.vn/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_connect_timeout 15s;
        proxy_read_timeout 35s;
    }
}
```

Khi chuyển từ máy cá nhân sang VPS, chỉ cần đổi lại duy nhất giá trị `GDT_PROXY_URL` trên Supabase Secrets thành `https://gdt-relay.hasonpetro.vn`.
