import React from 'react';

const STATUS_STYLES = {
  PENDING: {
    wrapper: 'bg-[var(--teal-soft)] text-[var(--teal)] border-transparent',
    dot: 'bg-[var(--teal)]',
    label: 'Chờ kiểm tra',
  },
  CHECKED: {
    wrapper: 'bg-[var(--fuel-soft)] text-[var(--ink)] border-transparent',
    dot: 'bg-[var(--fuel)]',
    label: 'Chờ duyệt',
  },
  APPROVED: {
    wrapper: 'bg-[var(--ok-soft)] text-[var(--ok)] border-transparent',
    icon: 'ph ph-check text-[var(--ok)] text-[12px]',
    label: 'Đã duyệt',
  },
  REJECTED: {
    wrapper: 'bg-[var(--flame-soft)] text-[var(--flame)] border-transparent',
    icon: 'ph ph-x text-[var(--flame)] text-[12px]',
    label: 'Từ chối',
  },
};

export const UNKNOWN_STATUS_BADGE = {
  wrapper: 'bg-[var(--surface-muted)] text-[var(--mute)] border-transparent',
  dot: 'bg-[var(--mute)]',
  label: 'Không xác định',
};

export function isKnownDocStatus(status) {
  const key = String(status || '').trim().toUpperCase();
  return Object.prototype.hasOwnProperty.call(STATUS_STYLES, key);
}

export function resolveStatusBadgeMeta(status) {
  const key = String(status || '').trim().toUpperCase();
  return STATUS_STYLES[key] || UNKNOWN_STATUS_BADGE;
}

export default function StatusBadge({ status }) {
  const current = resolveStatusBadgeMeta(status);

  return (
    <span
      className={`inline-flex items-center gap-1.5 h-[20px] px-[6px] rounded-[var(--radius-sm)] text-[11px] font-semibold leading-4 border whitespace-nowrap ${current.wrapper}`}
    >
      {current.icon ? (
        <i className={current.icon} aria-hidden="true"></i>
      ) : (
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${current.dot}`}></span>
      )}
      {current.label}
    </span>
  );
}
