-- =============================================================================
-- MIGRATION 024: LOCKDOWN LEGACY PUBLIC BUCKET `hsp-documents` (FAIL-CLOSED)
-- ERP Xang Dau Ha Son Petro — Tuan thu ARCHITECTURE_RULES.md (Private Storage Only)
-- =============================================================================
-- Muc tieu:
-- 1. Go bo 2 RLS policy mo long cu tren storage.objects cho bucket `hsp-documents`
--    (khong kiem tra company_id / current_user_is_active()).
-- 2. Chuyen bucket `hsp-documents` ve Private (public = FALSE), khoa cung MIME &
--    gioi han dung luong (fail-closed hoan toan; toan bo tep dinh kem nghiep vu
--    hien dung Private Bucket `erp-attachments` + Signed URL).
-- =============================================================================

DROP POLICY IF EXISTS "Cho phép nhân sự tải lên chứng từ" ON storage.objects;
DROP POLICY IF EXISTS "Cho phép nhân sự xem chứng từ" ON storage.objects;

UPDATE storage.buckets
SET public = FALSE,
    file_size_limit = 1,
    allowed_mime_types = ARRAY[]::TEXT[]
WHERE id = 'hsp-documents';
