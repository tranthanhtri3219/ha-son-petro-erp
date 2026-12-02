# Checklist Go-Live & Chạy Song Song 1 Trạm Thực Tế (Parallel Run SOP)

> **Mục tiêu:** Bảo đảm hệ thống ERP mới vận hành chính xác tuyệt đối đến từng đồng so với phần mềm kế toán hiện hành (MISA / Smart Pro / Excel sổ sách) trước khi cắt chuyển hoàn toàn (**Cut-over**) cho toàn bộ chuỗi cửa hàng xăng dầu.  
> **Thời gian chạy song song khuyến nghị:** **01 đến 02 kỳ kế toán liên tiếp (tối thiểu 30–60 ngày)** trên **01 trạm thí điểm** có đầy đủ nghiệp vụ (bán lẻ cột bơm, công nợ B2B, giao dịch chuyển khoản/POS, nhập xe bồn XML, đo bồn & hao hụt).

---

## 1. Giai Đoạn Chuẩn Bị Trước Ngày Bắt Đầu Song Song (`D-7` đến `D-1`)

- [ ] **Chốt số dư đầu kỳ tại ngày `T0`** (ví dụ `01/12/2026` hoặc `01/01/2027`) giữa 2 hệ thống:
  - Tiền mặt tại két trạm (`1111-CHxx`), tiền mặt VP (`1111-VP`), tiền gửi từng ngân hàng (`1121.*`).
  - Công nợ phải thu từng khách hàng B2B (`131`) & công nợ phải trả từng NCC xăng dầu/vận tải (`331`).
  - Tồn kho xăng dầu theo từng bồn (`1561` — Lít thực tế, Lít V15 nếu áp dụng, Đơn giá bình quân đầu kỳ & Thành tiền) và Chi phí mua hàng chưa phân bổ (`1562`).
  - Thuế GTGT còn được khấu trừ kỳ trước chuyển sang (`1331` — Chỉ tiêu `[22]` trên Tờ khai `01/GTGT`).
- [ ] **Nạp danh mục chuẩn hóa lên App mới (`VITE_DATA_MODE=supabase`):**
  - Bảng Barem bồn chứa từng trạm (`tank_calibration_charts`), bảng định mức hao hụt có ngày hiệu lực (`effective_from`), hệ thống tài khoản TT99 (`TT99_STANDARD` & `COMPANY_SUB`), bảng giá bán lẻ niêm yết.
- [ ] **Thiết lập tài khoản & Bảo mật thực tế:**
  - Cấp tài khoản Supabase Auth cho `DIRECTOR`, `ACCOUNTANT`, `STATION_MGR` (trạm thí điểm), `SALES`.
  - Bắt buộc `DIRECTOR` & `ACCOUNTANT` kích hoạt **MFA (TOTP)** trong `Cài đặt → Sao lưu & Khôi phục`.
  - Đã chạy thông **10/10 kịch bản kiểm thử (`tests/security_and_integrity/`)** trên môi trường Staging/Production.

---

## 2. Quy Trình Nhập Liệu & Đối Chiếu Trong Thời Gian Chạy Song Song (01–02 Tháng)

### 2.1. Hằng ngày (Cửa hàng trưởng & Kế toán viên)
1. **Tại Trạm thí điểm (`STATION_MGR`):**
   - Thực hiện chốt ca M16 cuối mỗi ca/ngày trên App mới (chụp ảnh đồng hồ cơ/điện tử lưu lên bucket riêng tư `erp-attachments`).
   - Ghi nhận biên bản đo bồn kiểm kê định kỳ/khi nhập hàng để hệ thống tự tính hao hụt theo định mức hiệu lực.
2. **Tại Văn phòng (`ACCOUNTANT`):**
   - Nhập đồng thời hóa đơn đầu vào XML (`1561/1562`, xử lý BVMT & chiết khấu âm) và sao kê ngân hàng lên cả **Phần mềm cũ** và **App ERP mới**.
   - Cuối ngày đối chiếu **Tổng doanh thu vòi bơm**, **Tiền mặt nộp két `1111-CHxx`** và **Số lít xuất kho**.

### 2.2. Cuối kỳ (Chốt tháng thứ 1 & tháng thứ 2)
- Chạy **Tính giá vốn Bình quân gia quyền (BQGQ)**, phân bổ `1562`, hạch toán lương & bảo hiểm, đối trừ công nợ, và chạy **`accountingHealthCheck.js`** (yêu cầu **`8/8 Đạt`**).
- Xuất toàn bộ 6 báo cáo đối chiếu từ **App mới** (có footer Audit watermark) và **Phần mềm cũ** để điền vào Bảng Đối Chiếu 6 Chỉ Tiêu bên dưới.

---

## 3. Bảng Đối Chiếu 6 Chỉ Tiêu Khớp Từng Đồng (`0 VNĐ` Sai Lệch Trọng Yếu)

| STT | Chỉ tiêu / Báo cáo đối chiếu | Nguồn từ App ERP mới | Nguồn từ Phần mềm cũ | Giá trị App mới (VNĐ) | Giá trị PM cũ (VNĐ) | Chênh lệch (VNĐ) | Yêu cầu khớp |
| :-: | :--- | :--- | :--- | :---: | :---: | :---: | :--- |
| **1** | **Bảng Cân đối Phát sinh (`CĐPS`)** | Tổng PS Nợ, Tổng PS Có, Số dư cuối kỳ từng TK (`111..911`) | Sổ CĐPS cùng kỳ | `...` | `...` | **`0`** | Khớp tuyệt đối từng TK cấp 1 & chi tiết |
| **2** | **Sổ quỹ Tiền mặt (`S07-DN`)** | Tổng Thu, Tổng Chi, Tồn quỹ cuối kỳ (`1111-CHxx`, `1111-VP`) | Sổ quỹ tiền mặt `S07-DN` | `...` | `...` | **`0`** | Không âm quỹ bất kỳ thời điểm nào |
| **3** | **Sổ tiền gửi Ngân hàng (`S08-DN`)** | Tổng Thu (`Có 1121`), Tổng Chi (`Nợ 1121`), Tồn cuối từng TK | Sổ TGNH / Sao kê cuối tháng | `...` | `...` | **`0`** | Khớp từng đồng với Sao kê Ngân hàng |
| **4** | **Tồn kho & VTHH (`S10-DN` / `1561`)** | Tổng Lít nhập/xuất/tồn & Giá trị tồn kho cuối kỳ (BQGQ) | Bảng tổng hợp NXT kho (`1561`) | `...` | `...` | **`0`** (hoặc `<= dung sai làm tròn đơn giá <= 10đ` nếu khác quy tắc làm tròn lẻ) | Khớp tuyệt đối số Lít & Giá vốn xuất `632` |
| **5** | **Tờ khai Thuế GTGT (`01/GTGT`)** | Chỉ tiêu `[22]`, `[23]`, `[24]`, `[25]`, `[27]-[36]`, `[40]`/`[43]` | Tờ khai `01/GTGT` trên HTKK / PM cũ | `...` | `...` | **`0`** | Khớp **100%** từng chỉ tiêu để nộp HTKK |
| **6** | **Báo cáo Tình hình Tài chính (`B01-DN`)** | Tổng Tài sản (`Mã 270`) = Tổng Nguồn vốn (`Mã 440`) | `B01-DN` cuối kỳ | `...` | `...` | **`0`** | Khớp từng chỉ tiêu Tài sản & Nguồn vốn |

> **Lưu ý xử lý sai lệch (nếu có):** Ghi rõ mã chứng từ gây lệch (thường do hóa đơn âm chiết khấu, làm tròn `131-KL`, hoặc ngày hạch toán chứng từ qua ranh giới 00:00 GMT+7), khắc phục tận gốc rồi mới chốt kết thúc kỳ song song.

---

## 4. Tiêu Chí Đậu Để Cut-Over Sang Toàn Bộ Các Trạm Còn Lại

Chỉ ban hành quyết định **Cut-over chính thức** (ngừng nhập liệu phần mềm kế toán cũ và nhân rộng ra 100% các cửa hàng xăng dầu) khi đạt **ĐẦY ĐỦ 7 TIÊU CHÍ** sau:

1. **Khớp số liệu 6/6 chỉ tiêu:** Toàn bộ 6 bảng trong Mục 3 đạt **chênh lệch = `0 VNĐ`** ở ít nhất **01 kỳ chốt sổ hoàn chỉnh liên tiếp** (khuyến nghị đủ 02 kỳ liên tiếp đối với trạm có nghiệp vụ phức tạp/BCC).
2. **Sức khỏe sổ sách tự động:** Bộ kiểm tra `accountingHealthCheck.js` đạt **`8/8 Đạt` (`0 ERROR`, `0 WARNING` chưa giải trình)** trong suốt thời gian chạy song song.
3. **Không tồn đọng đồng bộ Offline:** Số ca M16 nằm trong hàng đợi Offline IndexedDB tại trạm thí điểm bằng **`0`**, toàn bộ ảnh hiện trường tải thành công lên private bucket `erp-attachments`.
4. **Kiểm thử Bảo mật & Toàn vẹn DB Đạt 100%:** Toàn bộ **10/10 kịch bản (`T01 – T10`)** + `sql_integrity_tests.sql` đạt **100%** trên môi trường Supabase thật (`Staging` giống cấu hình Production).
5. **Diễn tập Sao lưu & Phục hồi thành công:** Đã hoàn tất tối thiểu **01 lần diễn tập Restore Staging** theo [BACKUP_AND_RECOVERY_RUNBOOK.md](file:///d:/HA_SON_PETRO/docs/BACKUP_AND_RECOVERY_RUNBOOK.md) và đạt 6/6 hạng mục nghiệm thu.
6. **Chứng từ in & Thuế hợp lệ:** Kế toán trưởng kiểm duyệt mẫu in `PC/PT/PNK/PXK/UNC/B01-DN` chuẩn Thông tư 99/2025/TT-BTC và file xuất Excel có footer Audit watermark hoạt động đúng RBAC.
7. **Biên bản phê duyệt Cut-over:** Có chữ ký nghiệm thu chính thức của **Cửa hàng trưởng trạm thí điểm**, **Kế toán trưởng** và **Giám đốc** trước ngày chuyển đổi hệ thống toàn công ty (`T_cutover`).
