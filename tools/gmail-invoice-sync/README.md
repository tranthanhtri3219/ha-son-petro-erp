# Đồng bộ Hóa đơn Gốc (XML + PDF) từ Gmail bằng Google Apps Script (0 đồng, 24/7)

## Cơ chế bảo mật 3 cửa lọc cứng (an toàn tuyệt đối cho Gmail cá nhân)
1. **Cửa 1 (Định dạng):** Chỉ đọc thư có đính kèm `.xml` hoặc `.zip` chứa `.xml`. Toàn bộ sao kê ngân hàng, sao kê cá nhân, phiếu xuất kho, PDF lẻ, Excel bị bỏ qua 100% ngay trong Gmail.
2. **Cửa 2 (Chuẩn NĐ 123):** File `.xml` bắt buộc chứa thẻ `<HDon>` và `<DLHDon>` của Hóa đơn Điện tử.
3. **Cửa 3 (Đúng MST Công ty):** Bắt buộc thẻ `<MST>` trong `<NMua>` hoặc `<NBan>` khớp đúng MST `0317729257` của Hà Sơn Petro (loại sạch hóa đơn mua sắm cá nhân và công ty khác).

## Hướng dẫn cài đặt 1 lần (3 phút)
1. Deploy Edge Function trên Supabase:
   ```bash
   supabase functions deploy invoice-email-ingest --no-verify-jwt
   ```
2. Vào **Supabase Dashboard → Edge Functions → Secrets**, tạo 2 biến:
   - `INVOICE_INGEST_SECRET` = chuỗi bí mật ngẫu nhiên (≥ 32 ký tự)
   - `INVOICE_INGEST_TAX_CODE` = `0317729257`
3. Mở https://script.google.com bằng chính tài khoản Gmail nhận hóa đơn → bấm **Dự án mới (New Project)** → đặt tên `HaSonPetro_SyncHoaDon`.
4. Dán toàn bộ nội dung file [Code.gs](./Code.gs) vào, thay `CONFIG.INGEST_SECRET` giống hệt bước 2.
5. Chọn hàm `dongBoHoaDonTuGmail` → bấm **Run** (lần đầu cấp quyền đọc Gmail cho chính script của anh) → kiểm tra Log thấy đẩy hóa đơn thành công.
6. Chọn hàm `caiDatTuDongMoi10Phut` → bấm **Run** 1 lần → xong! Từ đó Google tự chạy mỗi 10 phút 24/7 kể cả khi tắt máy tính.
