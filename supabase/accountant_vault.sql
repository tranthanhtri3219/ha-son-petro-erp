-- =============================================================================
-- HÀ SƠN PETRO - E-OFFICE (PETROLEUM ERP SYSTEM)
-- MODULE: KÉT SẮT TÀI KHOẢN KẾ TOÁN (ACCOUNTANT CREDENTIAL VAULT)
-- BẢO MẬT 3 LỚP: RBAC TUYỆT ĐỐI (ACCOUNTANT) + AES-GCM 256-BIT (ZERO-KNOWLEDGE) + AUTO-LOCK & AUDIT
-- =============================================================================

-- 1. BẢNG LƯU TRỮ PAYLOAD KÉT SẮT ĐÃ MÃ HÓA (accountant_vault)
-- TUYỆT ĐỐI KHÔNG LƯU MẬT KHẨU HAY CHÌA KHÓA DẠNG CHỮ THƯỜNG (PLAINTEXT)
CREATE TABLE IF NOT EXISTS public.accountant_vault (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_tax_code VARCHAR(20) NOT NULL DEFAULT '0317729257',
  version INT NOT NULL DEFAULT 1,
  salt TEXT NOT NULL,                         -- Muối CSPRNG Base64 dùng cho PBKDF2 (250,000 iterations)
  verifier_iv TEXT NOT NULL,                  -- IV 12-byte của token xác thực Mật khẩu Két
  verifier_ciphertext TEXT NOT NULL,          -- Ciphertext token xác thực Mật khẩu Két
  payload_iv TEXT NOT NULL,                   -- IV 12-byte của danh sách tài khoản
  encrypted_payload TEXT NOT NULL,            -- Ciphertext danh sách tài khoản đã mã hóa AES-GCM 256-bit
  item_count INT NOT NULL DEFAULT 0,          -- Số lượng bản ghi tài khoản đang bảo mật
  updated_by VARCHAR(100) NOT NULL,           -- Tên kế toán thực hiện cập nhật gần nhất
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Trigger cập nhật updated_at tự động
DROP TRIGGER IF EXISTS trg_accountant_vault_updated_at ON public.accountant_vault;
CREATE TRIGGER trg_accountant_vault_updated_at
BEFORE UPDATE ON public.accountant_vault
FOR EACH ROW EXECUTE FUNCTION set_updated_at_column();

-- Chỉ mục tìm kiếm theo mã số thuế công ty
CREATE INDEX IF NOT EXISTS idx_accountant_vault_tax_code 
ON public.accountant_vault(company_tax_code);

-- 2. BẢNG NHẬT KÝ KIỂM TOÁN BẤT BIẾN KÉT SẮT (accountant_vault_logs)
-- Ghi nhận lịch sử Mở két, Đổi MK, Xem/Chép mật khẩu (CẤM ghi plaintext password)
CREATE TABLE IF NOT EXISTS public.accountant_vault_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  action VARCHAR(50) NOT NULL,               -- VAULT_UNLOCK, VAULT_COPY_SECRET, VAULT_REVEAL_SECRET, v.v.
  action_name VARCHAR(150) NOT NULL,         -- Tên thao tác mô tả rõ ràng
  target_service VARCHAR(150),               -- Tên dịch vụ bị thao tác (eTax, M-Invoice, v.v.)
  actor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_name VARCHAR(100),
  actor_role VARCHAR(30) NOT NULL DEFAULT 'ACCOUNTANT',
  ip_address VARCHAR(50) DEFAULT '192.168.1.18',
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Chỉ mục tối ưu truy vấn kiểm toán theo thời gian
CREATE INDEX IF NOT EXISTS idx_accountant_vault_logs_created 
ON public.accountant_vault_logs(created_at DESC);

-- =============================================================================
-- 3. CHÍNH SÁCH BẢO MẬT HÀNG (ROW LEVEL SECURITY - RLS)
-- NGUYÊN TẮC: CHỈ DUY NHẤT VAI TRÒ 'ACCOUNTANT' ĐƯỢC PHÉP TRUY CẬP KÉT SẮT
-- CẢ GIÁM ĐỐC (DIRECTOR), TRƯỞNG TRẠM (STATION_MGR), SALE ĐỀU BỊ TỪ CHỐI (DENY)
-- =============================================================================

ALTER TABLE public.accountant_vault ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accountant_vault_logs ENABLE ROW LEVEL SECURITY;

-- 3.1 CHÍNH SÁCH CHO BẢNG accountant_vault
DROP POLICY IF EXISTS "accountant_vault_select_policy" ON public.accountant_vault;
CREATE POLICY "accountant_vault_select_policy" ON public.accountant_vault
FOR SELECT USING (
  get_current_user_role() = 'ACCOUNTANT'
);

DROP POLICY IF EXISTS "accountant_vault_insert_policy" ON public.accountant_vault;
CREATE POLICY "accountant_vault_insert_policy" ON public.accountant_vault
FOR INSERT WITH CHECK (
  get_current_user_role() = 'ACCOUNTANT'
);

DROP POLICY IF EXISTS "accountant_vault_update_policy" ON public.accountant_vault;
CREATE POLICY "accountant_vault_update_policy" ON public.accountant_vault
FOR UPDATE USING (
  get_current_user_role() = 'ACCOUNTANT'
);

DROP POLICY IF EXISTS "accountant_vault_delete_policy" ON public.accountant_vault;
CREATE POLICY "accountant_vault_delete_policy" ON public.accountant_vault
FOR DELETE USING (
  get_current_user_role() = 'ACCOUNTANT'
);

-- 3.2 CHÍNH SÁCH CHO BẢNG accountant_vault_logs (NHẬT KÝ BẤT BIẾN)
DROP POLICY IF EXISTS "accountant_vault_logs_select_policy" ON public.accountant_vault_logs;
CREATE POLICY "accountant_vault_logs_select_policy" ON public.accountant_vault_logs
FOR SELECT USING (
  get_current_user_role() = 'ACCOUNTANT'
);

DROP POLICY IF EXISTS "accountant_vault_logs_insert_policy" ON public.accountant_vault_logs;
CREATE POLICY "accountant_vault_logs_insert_policy" ON public.accountant_vault_logs
FOR INSERT WITH CHECK (
  get_current_user_role() = 'ACCOUNTANT'
);

-- KHÔNG TẠO CHÍNH SÁCH UPDATE VÀ DELETE CHO BẢNG LOGS
-- ĐẢM BẢO NHẬT KÝ LÀ HOÀN TOÀN BẤT BIẾN (IMMUTABLE AUDIT TRAIL)
