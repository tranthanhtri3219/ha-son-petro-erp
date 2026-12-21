import React, { useState, useCallback, useEffect } from 'react';
import { createSignedAttachmentUrl, SIGNED_URL_EXPIRES_SEC } from '../services/serviceUtils';

const isPdfAttachment = (path = '', fileName = '') => {
  const txt = `${path || ''} ${fileName || ''}`.toLowerCase();
  return txt.includes('.pdf') || txt.startsWith('data:application/pdf');
};

const isXmlAttachment = (path = '', fileName = '') => {
  const txt = `${path || ''} ${fileName || ''}`.toLowerCase();
  return txt.includes('.xml');
};

/**
 * PrivateAttachmentPreview — Xem ảnh / PDF chứng từ từ Supabase Private Storage ('erp-attachments')
 * - Lazy fetch: CHỈ gọi createSignedAttachmentUrl(path, 300) khi người dùng bấm mở xem
 * - Hỗ trợ 1 đường dẫn (storagePath) hoặc nhiều đường dẫn (storagePaths)
 * - Hỗ trợ zoom ảnh, mở tab mới, PDF iframe, xử lý loading/lỗi và nút "Tải lại liên kết" khi hết hạn 5 phút
 */
export default function PrivateAttachmentPreview({
  storagePath = null,
  storagePaths = null,
  label = 'Xem chứng từ',
  fileName = '',
  compact = false,
  expiresSec = SIGNED_URL_EXPIRES_SEC,
  className = '',
}) {
  const normalizedPaths = (() => {
    const raw = Array.isArray(storagePaths) ? storagePaths : storagePath ? [storagePath] : [];
    return raw
      .map((p) => (typeof p === 'string' ? p.trim() : ''))
      .filter(Boolean);
  })();

  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [signedUrl, setSignedUrl] = useState(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [zoomed, setZoomed] = useState(false);

  const activePath = normalizedPaths[activeIndex] || normalizedPaths[0] || '';
  const isPdf = isPdfAttachment(activePath, fileName);
  const isXml = isXmlAttachment(activePath, fileName);

  const handleDownloadBlob = useCallback(async () => {
    if (!signedUrl) return;
    setDownloading(true);
    try {
      const resp = await fetch(signedUrl);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const fallbackName = (activePath || '').split('/').pop() || (isXml ? 'hoa-don.xml' : 'chung-tu');
      a.href = objUrl;
      a.download = fileName || fallbackName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(objUrl), 5000);
    } catch (err) {
      setErrorMsg(`Không thể tải tệp về máy (${err?.message || 'lỗi mạng'}). Hãy bấm "Tải lại liên kết" rồi thử lại.`);
    } finally {
      setDownloading(false);
    }
  }, [signedUrl, activePath, fileName, isXml]);

  const fetchSignedUrl = useCallback(
    async (targetPath) => {
      if (!targetPath) {
        setSignedUrl(null);
        setErrorMsg('Không có đường dẫn tệp đính kèm.');
        return;
      }
      setLoading(true);
      setErrorMsg('');
      setSignedUrl(null);
      try {
        const res = await createSignedAttachmentUrl(targetPath, expiresSec);
        if (res?.error || !res?.signedUrl) {
          setErrorMsg(res?.error || 'Không tạo được liên kết xem tệp (tệp không tồn tại hoặc không đủ quyền).');
          setSignedUrl(null);
        } else {
          setSignedUrl(res.signedUrl);
        }
      } catch (err) {
        setErrorMsg(err?.message || 'Lỗi kết nối khi tạo Signed URL.');
      } finally {
        setLoading(false);
      }
    },
    [expiresSec]
  );

  useEffect(() => {
    if (!isOpen) return;
    setZoomed(false);
    fetchSignedUrl(activePath);
  }, [isOpen, activePath, fetchSignedUrl]);

  if (normalizedPaths.length === 0) return null;

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setActiveIndex(0);
          setIsOpen(true);
        }}
        className={
          compact
            ? `inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold border border-[var(--line)] bg-[var(--surface-2)] hover:bg-[var(--surface)] text-[var(--ink)] transition-colors cursor-pointer ${className}`
            : `inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-[var(--line)] bg-white hover:bg-[var(--surface-2)] text-[var(--ink)] transition-colors cursor-pointer ${className}`
        }
        title={fileName || label}
      >
        <i
          className={`ph ${isPdf ? 'ph-file-pdf text-[var(--flame)]' : 'ph-eye text-[var(--teal)]'} text-sm shrink-0`}
          aria-hidden="true"
        />
        <span className="truncate max-w-[160px]">{label}</span>
        {normalizedPaths.length > 1 && (
          <span className="px-1.5 py-0.5 rounded bg-[var(--teal)]/15 text-[var(--teal)] text-[10px] font-bold">
            {normalizedPaths.length}
          </span>
        )}
      </button>

      {isOpen && (
        <div
          className="fixed inset-0 z-[120] bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => setIsOpen(false)}
        >
          <div
            className="bg-white rounded-xl border border-[var(--line)] shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between gap-3 bg-[var(--surface-2)]">
              <div className="flex items-center gap-2 min-w-0">
                <i className="ph ph-paperclip text-base text-[var(--teal)] shrink-0" aria-hidden="true" />
                <div className="min-w-0">
                  <div className="text-sm font-bold text-[var(--ink)] truncate">
                    {fileName || label}
                  </div>
                  <div className="text-[11px] text-[var(--mute)] truncate">
                    Liên kết bảo mật Signed URL (tự hủy sau {Math.round(expiresSec / 60)} phút)
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {!isPdf && !isXml && signedUrl && (
                  <button
                    type="button"
                    onClick={() => setZoomed((z) => !z)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-[var(--line)] bg-white hover:bg-[var(--surface-2)] text-[var(--ink)] cursor-pointer"
                    title={zoomed ? 'Thu nhỏ' : 'Phóng to'}
                  >
                    <i className={`ph ${zoomed ? 'ph-magnifying-glass-minus' : 'ph-magnifying-glass-plus'} text-sm`} />
                    <span>{zoomed ? '1x' : '2x'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => fetchSignedUrl(activePath)}
                  disabled={loading}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-[var(--line)] bg-white hover:bg-[var(--surface-2)] text-[var(--ink)] disabled:opacity-50 cursor-pointer"
                  title="Tải lại liên kết nếu Signed URL hết hạn"
                >
                  <i className={`ph ph-arrows-clockwise text-sm ${loading ? 'animate-spin' : ''}`} />
                  <span>Tải lại liên kết</span>
                </button>

                {signedUrl && (
                  <a
                    href={signedUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-[var(--teal)] text-white hover:opacity-90"
                  >
                    <i className="ph ph-arrow-square-out text-sm" />
                    <span>Mở tab mới</span>
                  </a>
                )}

                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="p-1.5 rounded-lg hover:bg-black/10 text-[var(--ink-2)] cursor-pointer"
                  aria-label="Đóng xem chứng từ"
                >
                  <i className="ph ph-x text-base" />
                </button>
              </div>
            </div>

            {/* Danh sách tab nếu có nhiều tệp */}
            {normalizedPaths.length > 1 && (
              <div className="px-4 py-2 border-b border-[var(--line)] flex items-center gap-2 overflow-x-auto bg-white">
                {normalizedPaths.map((p, idx) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setActiveIndex(idx)}
                    className={`px-2.5 py-1 rounded text-xs font-semibold whitespace-nowrap border cursor-pointer ${
                      idx === activeIndex
                        ? 'bg-[var(--teal)] text-white border-[var(--teal)]'
                        : 'bg-[var(--surface-2)] text-[var(--ink-2)] border-[var(--line)] hover:bg-white'
                    }`}
                  >
                    Tệp #{idx + 1}
                  </button>
                ))}
              </div>
            )}

            {/* Nội dung */}
            <div className="flex-1 overflow-auto bg-[#0f172a]/5 p-4 flex items-center justify-center min-h-[340px]">
              {loading && (
                <div className="flex flex-col items-center gap-2 text-[var(--ink-2)]">
                  <i className="ph ph-spinner animate-spin text-2xl text-[var(--teal)]" />
                  <span className="text-xs font-medium">Đang tải liên kết bảo mật từ Private Storage...</span>
                </div>
              )}

              {!loading && errorMsg && (
                <div className="max-w-md bg-white border border-red-200 rounded-xl p-4 text-center space-y-2.5">
                  <i className="ph ph-warning-circle text-3xl text-red-500" />
                  <div className="text-sm font-bold text-red-700">Không thể hiển thị chứng từ</div>
                  <p className="text-xs text-[var(--ink-2)]">{errorMsg}</p>
                  <button
                    type="button"
                    onClick={() => fetchSignedUrl(activePath)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--teal)] text-white cursor-pointer"
                  >
                    <i className="ph ph-arrows-clockwise text-sm" />
                    <span>Thử tải lại liên kết</span>
                  </button>
                </div>
              )}

              {!loading && !errorMsg && signedUrl && isPdf && (
                <iframe
                  src={signedUrl}
                  title={fileName || 'Xem chứng từ PDF'}
                  className="w-full h-[70vh] rounded-lg border border-[var(--line)] bg-white"
                />
              )}

              {!loading && !errorMsg && signedUrl && isXml && (
                <div className="bg-white border border-[var(--line)] rounded-xl p-6 text-center space-y-3">
                  <i className="ph ph-file-code text-4xl text-[var(--teal)]" />
                  <div className="text-sm font-bold text-[var(--ink)]">Tệp hóa đơn điện tử XML</div>
                  <div className="flex items-center justify-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={handleDownloadBlob}
                      disabled={downloading}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--teal)] text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      <i className={`ph ${downloading ? 'ph-spinner animate-spin' : 'ph-download-simple'} text-sm`} />
                      <span>{downloading ? 'Đang tải về...' : 'Tải tệp XML về máy'}</span>
                    </button>
                    <a
                      href={signedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border border-[var(--line)] bg-white text-[var(--ink)] hover:bg-[var(--surface-2)]"
                    >
                      <i className="ph ph-arrow-square-out text-sm" />
                      <span>Xem trên tab mới</span>
                    </a>
                  </div>
                </div>
              )}

              {!loading && !errorMsg && signedUrl && !isPdf && !isXml && (
                <img
                  src={signedUrl}
                  alt={fileName || label}
                  onError={() =>
                    setErrorMsg('Ảnh không tải được hoặc Signed URL đã hết hạn. Vui lòng bấm "Tải lại liên kết".')
                  }
                  onClick={() => setZoomed((z) => !z)}
                  className={`rounded-lg shadow-md cursor-zoom-in transition-transform duration-200 ${
                    zoomed ? 'max-w-none w-[160%] cursor-zoom-out' : 'max-h-[70vh] max-w-full object-contain'
                  }`}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
