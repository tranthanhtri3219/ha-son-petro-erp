# AGENTS.md — Quy Tắc Bắt Buộc Cho AI Agent (ERP Hà Sơn Petro)

Mọi AI Agent làm việc trên kho mã nguồn này bắt buộc tuân thủ đầy đủ quy tắc kiến trúc tại tài liệu gốc:

@[ARCHITECTURE_RULES.md](ARCHITECTURE_RULES.md)

## Tóm tắt nhanh các chốt chặn không được vi phạm

1. **Single Source of Truth:** Không lưu dữ liệu nghiệp vụ chỉ trên `localStorage`/`sessionStorage` làm bản vá tạm; không lưu file ảnh/PDF dạng `base64` vào state kéo dài hay cột Database (bắt buộc dùng Supabase Storage private bucket + Signed URL).
2. **Database & Migration:** Mọi thay đổi schema/bucket phải nằm trong `supabase/migrations/` kèm `ENABLE + FORCE ROW LEVEL SECURITY` và RLS đa công ty/đa trạm fail-closed; giữ nguyên toàn vẹn khóa ngoại chuỗi `Trạm -> Bồn -> Trụ -> Kỳ giá -> Chốt ca -> Bút toán`.
3. **Chống phình `DataContext.jsx`:** File `src/contexts/DataContext.jsx` đã vượt 10.000 dòng — cấm viết thêm nghiệp vụ phức tạp hoặc hàm fetch/mutation dài trực tiếp vào đây; bắt buộc tách ra `src/services/` và `src/utils/`.
4. **Kế toán TT99 & Đa trạm:** Bảo toàn hạch toán theo Thông tư 99/2025/TT-BTC, tách bạch trạm sở hữu (`OWNED`) và trạm BCC, không làm sai lệch công thức hao hụt, tồn bồn, công nợ, giá vốn và thuế.
5. **Quy trình làm việc:** Luôn lập **Plan** trước khi sửa kiến trúc/nhiều file; sau khi sửa luôn chạy `npm run build` (và `npm run test:security`), báo rõ danh sách file đã sửa và không để lại mã vá tạm hay console error.
