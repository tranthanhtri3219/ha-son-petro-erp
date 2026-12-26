-- ROLLBACK 035: Đề nghị thanh toán liên kết hóa đơn & Xác nhận duyệt giấy/Zalo
DROP FUNCTION IF EXISTS public.link_existing_voucher_to_request_rpc(UUID, TEXT);
DROP FUNCTION IF EXISTS public.confirm_offline_director_approval_rpc(UUID, TEXT, TEXT, TEXT);
ALTER TABLE public.requests
  DROP CONSTRAINT IF EXISTS chk_requests_safe_approval_proof_path,
  DROP CONSTRAINT IF EXISTS chk_requests_approval_channel,
  DROP COLUMN IF EXISTS approval_proof_path,
  DROP COLUMN IF EXISTS approval_channel;
