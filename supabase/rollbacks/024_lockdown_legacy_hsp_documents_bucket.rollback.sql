-- Rollback for 024_lockdown_legacy_hsp_documents_bucket.sql
-- Khong khuyen khich mo lai bucket public; chi tao lai o che do Private neu can tuong thich.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'hsp-documents',
  'hsp-documents',
  FALSE,
  5242880,
  ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']::TEXT[]
)
ON CONFLICT (id) DO UPDATE
  SET public = FALSE,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;
