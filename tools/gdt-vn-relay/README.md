# GDT VN Relay (`tools/gdt-vn-relay`)

Máy chủ chuyển tiếp (Reverse Proxy) siêu nhẹ chạy trên IP Việt Nam cho Supabase Edge Function `gdt-invoice-proxy`.
**Không ảnh hưởng 1 dòng code nào của ứng dụng ERP.**

## 1. Chạy test nhanh trên máy Windows cá nhân

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\gdt-vn-relay\start-local-tunnel.ps1
```

Sau đó mở **Supabase Dashboard → Project Settings → Edge Functions → Secrets** và cập nhật 2 biến:
- `GDT_PROXY_URL` = URL `https://xxxx.trycloudflare.com` hiển thị trên cửa sổ tunnel
- `GDT_PROXY_SECRET` = chuỗi bí mật hiển thị khi khởi chạy script

## 2. Chuyển sang VPS Việt Nam (Production)

Khi có VPS IP Việt Nam có tên miền HTTPS (ví dụ `https://gdt-relay.hasonpetro.vn`), anh chỉ cần **đổi lại duy nhất 1 giá trị `GDT_PROXY_URL`** trên Supabase Secrets.

### Cách A: Chạy bằng Nginx trực tiếp (khuyến nghị trên VPS Linux)

```nginx
server {
    listen 443 ssl http2;
    server_name gdt-relay.hasonpetro.vn;

    ssl_certificate     /etc/letsencrypt/live/gdt-relay.hasonpetro.vn/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/gdt-relay.hasonpetro.vn/privkey.pem;

    location = /health {
        default_type application/json;
        return 200 '{"ok":true,"service":"gdt-vn-relay-nginx"}';
    }

    location ~ ^/(captcha|security-taxpayer/authenticate|query/invoices/|sco-query/invoices/) {
        if ($http_x_proxy_secret != "THAY_BANG_GDT_PROXY_SECRET_CUA_BAN") {
            return 401 '{"ok":false,"error":"Unauthorized"}';
        }
        rewrite ^/(.*)$ /api/$1 break;
        proxy_pass https://hoadondientu.gdt.gov.vn;
        proxy_ssl_server_name on;
        proxy_set_header Host hoadondientu.gdt.gov.vn;
        proxy_set_header Origin https://hoadondientu.gdt.gov.vn;
        proxy_set_header Referer https://hoadondientu.gdt.gov.vn/;
        proxy_set_header X-Proxy-Secret "";
        proxy_set_header X-GDT-Target-Base "";
        proxy_connect_timeout 15s;
        proxy_read_timeout 20s;
    }

    location / {
        return 403 '{"ok":false,"error":"Forbidden"}';
    }
}
```

### Cách B: Chạy đúng file `server.mjs` bằng PM2 / systemd trên VPS

```bash
PORT=8787 GDT_PROXY_SECRET="THAY_BANG_GDT_PROXY_SECRET_CUA_BAN" node server.mjs
```
