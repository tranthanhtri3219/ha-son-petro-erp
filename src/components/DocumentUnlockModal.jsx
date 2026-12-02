import React, { useState, useEffect, useRef } from 'react';
import { Badge, Button } from './ui/IndustrialUI';

/**
 * Modal chuẩn hóa mở khóa chứng từ đã khóa sổ (POSTED -> DRAFT)
 * Bắt buộc nhập lý do mở khóa >= 5 ký tự và tự động ghi nhận Audit Log
 */
export default function DocumentUnlockModal({
  isOpen,
  docInfo,
  onClose,
  onConfirm,
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const textareaRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      setReason('');
      setError('');
      setTimeout(() => {
        textareaRef.current?.focus();
      }, 100);
    }
  }, [isOpen]);

  if (!isOpen || !docInfo) return null;

  const trimmed = reason.trim();
  const isValid = trimmed.length >= 5;

  const handleSubmit = (e) => {
    e?.preventDefault();
    if (!isValid) {
      setError('Vui lòng nhập lý do mở khóa cụ thể (ít nhất 5 ký tự).');
      return;
    }
    onConfirm(trimmed);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      handleSubmit();
    }
  };

  return (
    <div className="fixed inset-0 bg-[#12232B]/40 flex items-center justify-center p-4 z-50">
      <div className="bg-[var(--surface)] rounded-[var(--radius-md)] border border-[var(--line)] max-w-md w-full overflow-hidden text-[var(--ink)]">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-[var(--radius-md)] bg-[var(--fuel-soft)] text-[var(--ink)] flex items-center justify-center shrink-0">
              <i className="ph ph-lock-open text-[16px] leading-none" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h3 className="erp-card-title">Mở khóa sửa chứng từ</h3>
              <p className="text-[11px] leading-4 text-[var(--mute)]">
                Chuyển chứng từ về bản nháp để hiệu chỉnh
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            type="button"
            aria-label="Đóng hộp thoại mở khóa"
            className="w-8 h-8 rounded-[var(--radius-md)] text-[var(--mute)] hover:text-[var(--ink)] flex items-center justify-center cursor-pointer shrink-0"
          >
            <i className="ph ph-x text-[16px] leading-none" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3.5">
          {/* Thông tin snapshot chứng từ */}
          <div className="bg-[var(--surface-muted)] border border-[var(--line)] rounded-[var(--radius-md)] p-3 text-[12px] space-y-1.5">
            <div className="flex justify-between gap-2">
              <span className="text-[var(--mute)]">Mã chứng từ:</span>
              <span className="erp-mono font-semibold text-[var(--ink)]">{docInfo.code || '—'}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-[var(--mute)]">Nội dung:</span>
              <span className="font-semibold text-[var(--ink)] text-right max-w-[65%] truncate">
                {docInfo.title || '—'}
              </span>
            </div>
            {docInfo.amount !== undefined && docInfo.amount !== null && (
              <div className="flex justify-between gap-2">
                <span className="text-[var(--mute)]">Giá trị chứng từ:</span>
                <span className="font-semibold text-[var(--teal)] tabular-nums">
                  {Number(docInfo.amount || 0).toLocaleString('vi-VN')} ₫
                </span>
              </div>
            )}
            <div className="flex justify-between items-center pt-1.5 border-t border-[var(--line)]">
              <span className="text-[var(--mute)]">Trạng thái hiện tại:</span>
              <Badge tone="teal" variant="soft" icon="ph-lock-simple">
                Đã khóa sổ (POSTED)
              </Badge>
            </div>
          </div>

          {/* Lý do */}
          <div>
            <label className="block erp-label mb-1">
              Lý do mở khóa sửa chứng từ <span className="text-[var(--flame)]">*</span>
            </label>
            <textarea
              ref={textareaRef}
              rows={3}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (error) setError('');
              }}
              onKeyDown={handleKeyDown}
              placeholder="Nhập lý do chi tiết (ví dụ: Sai lệch số cơ trụ bơm theo biên bản kiểm kê số 04)..."
              className={`w-full px-3 py-2 text-[13px] leading-5 bg-[var(--surface)] border rounded-[var(--radius-md)] text-[var(--ink)] placeholder:text-[var(--mute)] focus:outline-none ${
                error
                  ? 'border-[var(--flame)] focus:border-[var(--flame)]'
                  : 'border-[var(--line)] focus:border-[var(--teal)]'
              }`}
            />
            <div className="flex justify-between text-[11px] leading-4 mt-1">
              <span className={trimmed.length >= 5 ? 'text-[var(--ok)] font-medium' : 'text-[var(--mute)]'}>
                {trimmed.length >= 5 ? 'Đủ độ dài yêu cầu' : `Tối thiểu 5 ký tự (${trimmed.length}/5)`}
              </span>
              <span className="text-[var(--mute)]">Nhấn Ctrl + Enter để lưu nhanh</span>
            </div>
            {error && (
              <p className="text-[11px] text-[var(--flame)] font-medium mt-1 flex items-center gap-1">
                <i className="ph ph-warning-circle text-[12px]" aria-hidden="true" /> {error}
              </p>
            )}
          </div>

          {/* Cảnh báo Audit Log */}
          <div className="p-2.5 bg-[var(--fuel-soft)] border border-[var(--line)] rounded-[var(--radius-md)] text-[11px] leading-4 text-[var(--ink)] flex items-start gap-2">
            <i className="ph ph-shield-check text-[14px] text-[var(--ink)] shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Thao tác này được ghi nhận vào <b>Nhật ký kiểm toán (Audit Logs)</b> kèm danh tính, thời gian và lý do mở khóa.
            </span>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--line)]">
            <Button variant="secondary" size="lg" onClick={onClose}>
              Hủy bỏ
            </Button>
            <Button variant="primary" size="lg" type="submit" icon="ph-lock-open" disabled={!isValid}>
              Xác nhận mở khóa
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
