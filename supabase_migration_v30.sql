-- =============================================================================
-- HÀ SƠN PETRO - E-OFFICE (PETROLEUM ERP SYSTEM)
-- MIGRATION V30: ĐỒNG BỘ ĐA TRẠM QUA SUPABASE (POSTGRESQL + RLS + REALTIME)
-- Tuân thủ: Thông tư 99/2025/TT-BTC & Nghị định 70/2025/NĐ-CP
-- Egress Guard: Tối ưu 500MB Database và 5GB Băng thông Supabase Free Tier
-- =============================================================================

-- Bật tiện ích mở rộng tạo UUID
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- =============================================================================
-- 1. HÀM TỰ ĐỘNG CẬP NHẬT updated_at KHI CÓ THAY ĐỔI DỮ LIỆU
-- =============================================================================
CREATE OR REPLACE FUNCTION set_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- =============================================================================
-- 2. ĐỊNH NGHĨA CÁC BẢNG DANH MỤC & CẤU TRÚC TỔ CHỨC
-- =============================================================================

-- 2.1 Bảng Danh Mục Trạm Xăng Dầu & Văn Phòng (stations)
CREATE TABLE IF NOT EXISTS stations (
  id SERIAL PRIMARY KEY,
  station_code VARCHAR(20) UNIQUE NOT NULL,
  station_name VARCHAR(150) NOT NULL,
  address TEXT NOT NULL,
  manager_name VARCHAR(100),
  phone VARCHAR(20),
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TRIGGER update_stations_updated_at
BEFORE UPDATE ON stations
FOR EACH ROW EXECUTE FUNCTION set_updated_at_column();

-- 2.2 Bảng Thông Tin Người Dùng & Phân Quyền (profiles)
CREATE TABLE IF NOT EXISTS profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email VARCHAR(150) UNIQUE NOT NULL,
  full_name VARCHAR(100) NOT NULL,
  role_code VARCHAR(30) NOT NULL CHECK (role_code IN ('DIRECTOR', 'ACCOUNTANT', 'SALES', 'STATION_MGR')),
  station_id INT REFERENCES stations(id) ON DELETE SET NULL,
  phone_number VARCHAR(20),
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TRIGGER update_profiles_updated_at
BEFORE UPDATE ON profiles
FOR EACH ROW EXECUTE FUNCTION set_updated_at_column();

-- 2.3 Bảng Danh Mục Vật Tư, Hàng Hóa, CCDC & Dịch Vụ (items_catalog - TT 99/2025)
CREATE TABLE IF NOT EXISTS items_catalog (
  id SERIAL PRIMARY KEY,
  item_code VARCHAR(50) UNIQUE NOT NULL,
  item_name VARCHAR(255) NOT NULL,
  item_type VARCHAR(30) NOT NULL CHECK (item_type IN ('HANG_HOA', 'VAT_TU', 'CCDC', 'DICH_VU')),
  item_group VARCHAR(100) NOT NULL,
  unit VARCHAR(30) NOT NULL,
  conversion_unit VARCHAR(30),
  conversion_rate NUMERIC(15, 4) DEFAULT 1,
  vat_rate VARCHAR(20) DEFAULT '10',
  env_tax_per_unit NUMERIC(15, 2) DEFAULT 0,
  warehouse_account VARCHAR(20) DEFAULT '1561',
  revenue_account VARCHAR(20) DEFAULT '5111',
  expense_cogs_account VARCHAR(20) DEFAULT '632',
  costing_method VARCHAR(20) DEFAULT 'BQGQ',
  min_stock NUMERIC(15, 2) DEFAULT 0,
  is_active BOOLEAN DEFAULT true,
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TRIGGER update_items_catalog_updated_at
BEFORE UPDATE ON items_catalog
FOR EACH ROW EXECUTE FUNCTION set_updated_at_column();

-- 2.4 Bảng Danh Mục Khách Hàng Hợp Đồng B2B (customers)
CREATE TABLE IF NOT EXISTS customers (
  id SERIAL PRIMARY KEY,
  customer_code VARCHAR(50) UNIQUE NOT NULL,
  company_name VARCHAR(255) NOT NULL,
  tax_code VARCHAR(30),
  address TEXT,
  contact_person VARCHAR(100),
  phone_number VARCHAR(30),
  credit_limit_amount NUMERIC(15, 2) DEFAULT 0,
  credit_limit_liters NUMERIC(15, 2) DEFAULT 0,
  credit_term_days INT DEFAULT 30,
  current_debt NUMERIC(15, 2) DEFAULT 0,
  warning_level VARCHAR(30) DEFAULT 'SAFE',
  is_locked BOOLEAN DEFAULT false,
  station_id INT REFERENCES stations(id) ON DELETE SET NULL,
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TRIGGER update_customers_updated_at
BEFORE UPDATE ON customers
FOR EACH ROW EXECUTE FUNCTION set_updated_at_column();

-- =============================================================================
-- 3. CÁC BẢNG GIAO DỊCH NGHIỆP VỤ CỐT LÕI (TRANSACTION TABLES)
-- =============================================================================

-- 3.1 Bảng Chốt Ca & Sổ Quỹ Mẫu M16 (shift_logs)
CREATE TABLE IF NOT EXISTS shift_logs (
  id BIGSERIAL PRIMARY KEY,
  station_id INT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  station_code VARCHAR(20) NOT NULL,
  manager_name VARCHAR(100),
  seller_name VARCHAR(100),
  shift_date DATE NOT NULL,
  shift_type VARCHAR(50) NOT NULL,
  shift_time_label VARCHAR(150),
  is_price_change_shift BOOLEAN DEFAULT false,
  opening_cash_balance NUMERIC(15, 2) DEFAULT 0,
  egas_revenue NUMERIC(15, 2) DEFAULT 0,
  customer_bank_transfer NUMERIC(15, 2) DEFAULT 0,
  pump_calibration_amount NUMERIC(15, 2) DEFAULT 0,
  shift_expense_amount NUMERIC(15, 2) DEFAULT 0,
  debt_collected_amount NUMERIC(15, 2) DEFAULT 0,
  bank_deposited NUMERIC(15, 2) DEFAULT 0,
  bank_deposit_status VARCHAR(30) DEFAULT 'PENDING_BANK_CONFIRM',
  deposit_receipt_url TEXT,
  mech_meter_img_url TEXT,
  cash_handed_over NUMERIC(15, 2) DEFAULT 0,
  nozzle_readings JSONB DEFAULT '[]'::jsonb,
  lube_sales JSONB DEFAULT '[]'::jsonb,
  shift_credit_items JSONB DEFAULT '[]'::jsonb,
  note TEXT,
  doc_status VARCHAR(20) DEFAULT 'DRAFT' CHECK (doc_status IN ('DRAFT', 'PENDING', 'POSTED')),
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  last_unlocked_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  last_unlocked_at TIMESTAMPTZ,
  unlock_reason TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TRIGGER update_shift_logs_updated_at
BEFORE UPDATE ON shift_logs
FOR EACH ROW EXECUTE FUNCTION set_updated_at_column();

-- 3.2 Bảng Nhập Hàng Bồn Chứa từ Hóa Đơn XML (tank_deliveries)
CREATE TABLE IF NOT EXISTS tank_deliveries (
  id BIGSERIAL PRIMARY KEY,
  invoice_no VARCHAR(50) NOT NULL,
  invoice_date DATE NOT NULL,
  supplier_name VARCHAR(255) NOT NULL,
  item_code VARCHAR(50) NOT NULL,
  fuel_name VARCHAR(150) NOT NULL,
  station_id INT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  tank_id INT NOT NULL,
  liters NUMERIC(15, 2) NOT NULL,
  unit_price NUMERIC(15, 2) NOT NULL,
  amount NUMERIC(15, 2) NOT NULL,
  doc_status VARCHAR(20) DEFAULT 'POSTED' CHECK (doc_status IN ('DRAFT', 'PENDING', 'POSTED')),
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TRIGGER update_tank_deliveries_updated_at
BEFORE UPDATE ON tank_deliveries
FOR EACH ROW EXECUTE FUNCTION set_updated_at_column();

-- 3.3 Bảng Đo Bồn & Hao Hụt Xăng Dầu (tank_loss_logs)
CREATE TABLE IF NOT EXISTS tank_loss_logs (
  id BIGSERIAL PRIMARY KEY,
  station_id INT NOT NULL REFERENCES stations(id) ON DELETE CASCADE,
  log_date DATE NOT NULL,
  tank_id INT NOT NULL,
  fuel_code VARCHAR(50) NOT NULL,
  dip_height_mm NUMERIC(10, 2) DEFAULT 0,
  actual_liters NUMERIC(15, 2) NOT NULL,
  book_liters NUMERIC(15, 2) NOT NULL,
  variance_liters NUMERIC(15, 2) NOT NULL,
  variance_percent NUMERIC(10, 4) NOT NULL,
  temperature_c NUMERIC(6, 2) DEFAULT 30.0,
  water_height_mm NUMERIC(10, 2) DEFAULT 0,
  doc_status VARCHAR(20) DEFAULT 'POSTED' CHECK (doc_status IN ('DRAFT', 'PENDING', 'POSTED')),
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TRIGGER update_tank_loss_logs_updated_at
BEFORE UPDATE ON tank_loss_logs
FOR EACH ROW EXECUTE FUNCTION set_updated_at_column();

-- 3.4 Bảng Đề Nghị Chi, Tạm Ứng & Phê Duyệt (requests)
CREATE TABLE IF NOT EXISTS requests (
  id BIGSERIAL PRIMARY KEY,
  request_code VARCHAR(50) UNIQUE NOT NULL,
  station_id INT REFERENCES stations(id) ON DELETE SET NULL,
  station_name VARCHAR(150),
  requester_name VARCHAR(100) NOT NULL,
  requester_email VARCHAR(150),
  request_type VARCHAR(30) NOT NULL CHECK (request_type IN ('PAYMENT', 'ADVANCE', 'EXPENSE')),
  title VARCHAR(255) NOT NULL,
  amount NUMERIC(15, 2) NOT NULL,
  beneficiary_info TEXT,
  reason TEXT,
  payment_method VARCHAR(20) DEFAULT 'BANK' CHECK (payment_method IN ('CASH', 'BANK')),
  status VARCHAR(30) DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CHECKED', 'APPROVED', 'REJECTED', 'PAID')),
  doc_status VARCHAR(20) DEFAULT 'DRAFT' CHECK (doc_status IN ('DRAFT', 'PENDING', 'POSTED')),
  is_tax_valid BOOLEAN DEFAULT true,
  is_printed BOOLEAN DEFAULT false,
  attachment_url TEXT,
  approvals JSONB DEFAULT '[]'::jsonb,
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  last_unlocked_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  last_unlocked_at TIMESTAMPTZ,
  unlock_reason TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TRIGGER update_requests_updated_at
BEFORE UPDATE ON requests
FOR EACH ROW EXECUTE FUNCTION set_updated_at_column();

-- 3.5 Bảng Khế Ước Nhận Nợ & Vay Ngân Hàng (bank_loans - TK 3411)
CREATE TABLE IF NOT EXISTS bank_loans (
  id BIGSERIAL PRIMARY KEY,
  bank_name VARCHAR(50) NOT NULL,
  contract_no VARCHAR(100) UNIQUE NOT NULL,
  disbursement_date DATE NOT NULL,
  due_date DATE NOT NULL,
  principal_amount NUMERIC(15, 2) NOT NULL,
  interest_rate_yearly NUMERIC(6, 2) NOT NULL,
  status VARCHAR(20) DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'PAID', 'OVERDUE')),
  collateral_note TEXT,
  purpose_note TEXT,
  settled_date DATE,
  settled_amount NUMERIC(15, 2),
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TRIGGER update_bank_loans_updated_at
BEFORE UPDATE ON bank_loans
FOR EACH ROW EXECUTE FUNCTION set_updated_at_column();

-- 3.6 Bảng Sổ Nhật Ký Chung & Bút Toán Kế Toán Kép (journal_entries - TT 99/2025)
CREATE TABLE IF NOT EXISTS journal_entries (
  id BIGSERIAL PRIMARY KEY,
  entry_date DATE NOT NULL,
  voucher_no VARCHAR(50) NOT NULL,
  source_module VARCHAR(100) NOT NULL,
  station_id INT REFERENCES stations(id) ON DELETE SET NULL,
  station_code VARCHAR(20),
  description TEXT NOT NULL,
  debit_account VARCHAR(20) NOT NULL,
  credit_account VARCHAR(20) NOT NULL,
  amount NUMERIC(15, 2) NOT NULL,
  partner_id VARCHAR(50),
  partner_name VARCHAR(255),
  doc_status VARCHAR(20) DEFAULT 'POSTED' CHECK (doc_status IN ('DRAFT', 'PENDING', 'POSTED')),
  created_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  last_unlocked_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  last_unlocked_at TIMESTAMPTZ,
  unlock_reason TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TRIGGER update_journal_entries_updated_at
BEFORE UPDATE ON journal_entries
FOR EACH ROW EXECUTE FUNCTION set_updated_at_column();

-- 3.7 Bảng Nhật Ký Kiểm Vết Hoạt Động (audit_logs)
CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGSERIAL PRIMARY KEY,
  action VARCHAR(100) NOT NULL,
  actor_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  actor_name VARCHAR(100) NOT NULL,
  actor_role VARCHAR(30) NOT NULL,
  station_id INT REFERENCES stations(id) ON DELETE SET NULL,
  entity_type VARCHAR(50) NOT NULL,
  entity_id VARCHAR(100) NOT NULL,
  details JSONB DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- =============================================================================
-- 4. TỐI ƯU HÓA HIỆU NĂNG TRUY VẤN (INDEXES FOR HIGH PERFORMANCE & LOW EGRESS)
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_shift_logs_station_created ON shift_logs(station_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shift_logs_date ON shift_logs(shift_date DESC);
CREATE INDEX IF NOT EXISTS idx_tank_deliveries_station_created ON tank_deliveries(station_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tank_loss_station_created ON tank_loss_logs(station_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_requests_station_created ON requests(station_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_journal_entries_station_created ON journal_entries(station_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_journal_entries_date ON journal_entries(entry_date DESC);
CREATE INDEX IF NOT EXISTS idx_journal_entries_accounts ON journal_entries(debit_account, credit_account);
CREATE INDEX IF NOT EXISTS idx_audit_logs_station_created ON audit_logs(station_id, created_at DESC);

-- =============================================================================
-- 5. HỆ THỐNG BẢO MẬT PHÂN QUYỀN HÀNG (ROW LEVEL SECURITY - RLS)
-- =============================================================================

-- Hàm tiện ích lấy role và station_id của người dùng hiện hành từ profiles
CREATE OR REPLACE FUNCTION get_current_user_role()
RETURNS VARCHAR AS $$
  SELECT role_code FROM profiles WHERE id = auth.uid() LIMIT 1;
$$ LANGUAGE sql STABLE SECURITY DEFINER;

CREATE OR REPLACE FUNCTION get_current_user_station()
RETURNS INT AS $$
  SELECT station_id FROM profiles WHERE id = auth.uid() LIMIT 1;
$$ LANGUAGE sql STABLE SECURITY DEFINER;

-- BẬT RLS CHO TẤT CẢ CÁC BẢNG CỐT LÕI
ALTER TABLE stations ENABLE ROW LEVEL SECURITY;
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE items_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE shift_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE tank_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE tank_loss_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_loans ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- CHÍNH SÁCH RLS CHO BẢNG shift_logs (Chốt ca trạm)
-- -----------------------------------------------------------------------------
-- 1. Xem: DIRECTOR & ACCOUNTANT xem tất cả; STATION_MGR xem trạm mình
CREATE POLICY "shift_logs_select_policy" ON shift_logs
FOR SELECT USING (
  get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT')
  OR (get_current_user_role() = 'STATION_MGR' AND station_id = get_current_user_station())
);

-- 2. Thêm: Cho phép thêm mới theo trạm
CREATE POLICY "shift_logs_insert_policy" ON shift_logs
FOR INSERT WITH CHECK (
  get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT')
  OR (get_current_user_role() = 'STATION_MGR' AND station_id = get_current_user_station())
);

-- 3. Sửa: Cấm STATION_MGR sửa khi doc_status = 'POSTED'
CREATE POLICY "shift_logs_update_policy" ON shift_logs
FOR UPDATE USING (
  get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT')
  OR (
    get_current_user_role() = 'STATION_MGR'
    AND station_id = get_current_user_station()
    AND (doc_status IS NULL OR doc_status <> 'POSTED')
  )
);

-- 4. Xóa: Cấm xóa khi đã POSTED
CREATE POLICY "shift_logs_delete_policy" ON shift_logs
FOR DELETE USING (
  get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT')
  OR (
    get_current_user_role() = 'STATION_MGR'
    AND station_id = get_current_user_station()
    AND (doc_status IS NULL OR doc_status <> 'POSTED')
  )
);

-- -----------------------------------------------------------------------------
-- CHÍNH SÁCH RLS CHO BẢNG requests (Đề nghị chi & tạm ứng)
-- -----------------------------------------------------------------------------
CREATE POLICY "requests_select_policy" ON requests
FOR SELECT USING (
  get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT')
  OR station_id = get_current_user_station()
  OR created_by = auth.uid()
);

CREATE POLICY "requests_insert_policy" ON requests
FOR INSERT WITH CHECK (
  get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT', 'STATION_MGR', 'SALES')
);

CREATE POLICY "requests_update_policy" ON requests
FOR UPDATE USING (
  get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT')
  OR (
    created_by = auth.uid()
    AND (doc_status IS NULL OR doc_status = 'DRAFT')
  )
);

-- -----------------------------------------------------------------------------
-- CHÍNH SÁCH RLS CHO BẢNG tank_deliveries & tank_loss_logs
-- -----------------------------------------------------------------------------
CREATE POLICY "tank_deliveries_select_policy" ON tank_deliveries
FOR SELECT USING (
  get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT')
  OR station_id = get_current_user_station()
);

CREATE POLICY "tank_deliveries_all_policy" ON tank_deliveries
FOR ALL USING (
  get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT')
);

CREATE POLICY "tank_loss_select_policy" ON tank_loss_logs
FOR SELECT USING (
  get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT')
  OR station_id = get_current_user_station()
);

CREATE POLICY "tank_loss_write_policy" ON tank_loss_logs
FOR ALL USING (
  get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT')
  OR (
    get_current_user_role() = 'STATION_MGR'
    AND station_id = get_current_user_station()
    AND (doc_status IS NULL OR doc_status <> 'POSTED')
  )
);

-- -----------------------------------------------------------------------------
-- CHÍNH SÁCH RLS CHO DANH MỤC DÙNG CHUNG (items_catalog, stations, customers)
-- -----------------------------------------------------------------------------
CREATE POLICY "items_catalog_read_all" ON items_catalog
FOR SELECT USING (true);

CREATE POLICY "items_catalog_write_hq" ON items_catalog
FOR ALL USING (get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT'));

CREATE POLICY "stations_read_all" ON stations
FOR SELECT USING (true);

CREATE POLICY "customers_read_all" ON customers
FOR SELECT USING (true);

CREATE POLICY "customers_write_hq" ON customers
FOR ALL USING (get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT', 'SALES'));

-- -----------------------------------------------------------------------------
-- CHÍNH SÁCH RLS CHO KẾ TOÁN & TÀI CHÍNH (journal_entries, bank_loans, audit_logs)
-- -----------------------------------------------------------------------------
CREATE POLICY "journal_entries_policy" ON journal_entries
FOR ALL USING (get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT'));

CREATE POLICY "bank_loans_policy" ON bank_loans
FOR ALL USING (get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT'));

CREATE POLICY "audit_logs_select" ON audit_logs
FOR SELECT USING (get_current_user_role() IN ('DIRECTOR', 'ACCOUNTANT'));

CREATE POLICY "audit_logs_insert" ON audit_logs
FOR INSERT WITH CHECK (true);

-- =============================================================================
-- 6. CẤU HÌNH SUPABASE STORAGE CHO ẢNH CHỨNG TỪ (BẢO VỆ EGRESS)
-- =============================================================================
-- Tạo bucket 'field-evidence' công khai để lưu URL ảnh hiện trường đã nén
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'field-evidence',
  'field-evidence',
  true,
  2097152, -- Giới hạn 2MB/file (ảnh sau nén thực tế < 100KB)
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = true,
  file_size_limit = 2097152,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

-- Chính sách đọc ảnh công khai qua public URL
CREATE POLICY "field_evidence_public_read" ON storage.objects
FOR SELECT USING (bucket_id = 'field-evidence');

-- Chính sách upload ảnh cho người dùng đã xác thực
CREATE POLICY "field_evidence_user_upload" ON storage.objects
FOR INSERT WITH CHECK (
  bucket_id = 'field-evidence'
  AND auth.role() = 'authenticated'
);

-- =============================================================================
-- 7. KÍCH HOẠT REALTIME REPLICATION CHO CÁC BẢNG SỰ KIỆN NÓNG
-- =============================================================================
-- Kích hoạt Realtime cho shift_logs và requests để Cửa hàng trưởng chốt ca
-- thì Kế toán Văn phòng thấy ngay lập tức mà không cần F5
ALTER PUBLICATION supabase_realtime ADD TABLE shift_logs;
ALTER PUBLICATION supabase_realtime ADD TABLE requests;

-- =============================================================================
-- 8. KHỞI TẠO DỮ LIỆU MẪU CƠ BẢN CHO TRẠM XĂNG DẦU
-- =============================================================================
INSERT INTO stations (station_code, station_name, address, manager_name, phone)
VALUES
  ('HSP-CH01', 'Trạm Xăng Dầu Hà Sơn 01 (Tô Ký)', '246 Tô Ký, P. Trung Mỹ Tây, Quận 12, TP.HCM', 'Lê Trọng Hùng', '0972 27 1515'),
  ('HSP-CH02', 'Trạm Xăng Dầu Hà Sơn 02 (Bình Chiểu)', 'Đường số 6, KCN Bình Chiểu, TP. Thủ Đức, TP.HCM', 'Nguyễn Văn Nam', '0988 12 3456'),
  ('HSP-VP', 'Văn Phòng Điều Hành Hà Sơn Petro', '36/68 Nguyễn Gia Trí, P. Thạnh Mỹ Tây, Bình Thạnh, TP.HCM', 'Trần Thành Trí', '028 3891 8888')
ON CONFLICT (station_code) DO NOTHING;
