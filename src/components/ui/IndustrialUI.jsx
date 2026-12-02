import React from 'react';

const BUTTON_VARIANTS = {
  primary:
    'bg-[var(--teal)] text-white border border-transparent hover:bg-[var(--teal-hover)] disabled:opacity-50',
  secondary:
    'bg-[var(--surface)] text-[var(--ink)] border border-[var(--line)] hover:border-[var(--line-strong)] disabled:opacity-50',
  danger:
    'bg-[var(--surface)] text-[var(--flame)] border border-[var(--flame)] hover:bg-[var(--flame-soft)] disabled:opacity-50',
  ghost:
    'bg-transparent text-[var(--teal)] border border-transparent hover:bg-[var(--teal-soft)] disabled:opacity-50',
  link:
    'bg-transparent text-[var(--teal)] border border-transparent hover:underline px-0 disabled:opacity-50',
};

const BUTTON_SIZES = {
  sm: 'h-[28px]',
  md: 'h-[32px]',
  lg: 'h-[40px]',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  icon = '',
  type = 'button',
  className = '',
  children,
  ...props
}) {
  const vCls = BUTTON_VARIANTS[variant] || BUTTON_VARIANTS.secondary;
  const sCls = BUTTON_SIZES[size] || BUTTON_SIZES.md;
  const padCls = variant === 'link' ? 'px-1' : 'px-3';

  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center gap-1.5 ${sCls} ${padCls} rounded-[var(--radius-md)] text-[13px] font-semibold leading-5 cursor-pointer select-none transition-colors ${vCls} ${className}`.trim()}
      {...props}
    >
      {icon && <i className={`ph ${icon} text-[16px] leading-none shrink-0`} />}
      {children}
    </button>
  );
}

export function FieldInput({
  label,
  error,
  hint,
  id,
  className = '',
  inputClassName = '',
  ...props
}) {
  const inputId = id || props.name || undefined;
  return (
    <div className={`space-y-1 ${className}`.trim()}>
      {label && (
        <label
          htmlFor={inputId}
          className="block text-[11px] font-semibold leading-4 text-[var(--mute)]"
        >
          {label}
        </label>
      )}
      <input
        id={inputId}
        className={`w-full h-[32px] px-2.5 bg-[var(--surface)] border rounded-[var(--radius-md)] text-[13px] leading-5 text-[var(--ink)] placeholder:text-[var(--mute)] focus:outline-none ${
          error
            ? 'border-[var(--flame)] focus:border-[var(--flame)]'
            : 'border-[var(--line)] focus:border-[var(--teal)]'
        } ${inputClassName}`.trim()}
        {...props}
      />
      {error ? (
        <p className="text-[11px] leading-4 text-[var(--flame)]">{error}</p>
      ) : hint ? (
        <p className="text-[11px] leading-4 text-[var(--mute)]">{hint}</p>
      ) : null}
    </div>
  );
}

const BADGE_TONES = {
  teal: {
    soft: 'bg-[var(--teal-soft)] text-[var(--teal)] border border-transparent',
    outline: 'bg-[var(--surface)] text-[var(--teal)] border border-[var(--teal)]',
    dot: 'bg-[var(--teal-soft)] text-[var(--teal)] border border-transparent',
    dotColor: 'bg-[var(--teal)]',
  },
  ok: {
    soft: 'bg-[var(--ok-soft)] text-[var(--ok)] border border-transparent',
    outline: 'bg-[var(--surface)] text-[var(--ok)] border border-[var(--ok)]',
    dot: 'bg-[var(--ok-soft)] text-[var(--ok)] border border-transparent',
    dotColor: 'bg-[var(--ok)]',
  },
  flame: {
    soft: 'bg-[var(--flame-soft)] text-[var(--flame)] border border-transparent',
    outline: 'bg-[var(--surface)] text-[var(--flame)] border border-[var(--flame)]',
    dot: 'bg-[var(--flame-soft)] text-[var(--flame)] border border-transparent',
    dotColor: 'bg-[var(--flame)]',
  },
  fuel: {
    soft: 'bg-[var(--fuel-soft)] text-[var(--ink)] border border-transparent',
    outline: 'bg-[var(--surface)] text-[var(--ink-2)] border border-[var(--fuel)]',
    dot: 'bg-[var(--fuel-soft)] text-[var(--ink)] border border-transparent',
    dotColor: 'bg-[var(--fuel)]',
  },
  neutral: {
    soft: 'bg-[var(--surface-muted)] text-[var(--ink-2)] border border-transparent',
    outline: 'bg-[var(--surface)] text-[var(--ink-2)] border border-[var(--line)]',
    dot: 'bg-[var(--surface-muted)] text-[var(--ink-2)] border border-transparent',
    dotColor: 'bg-[var(--mute)]',
  },
};

export function Badge({
  tone = 'neutral',
  variant = 'soft',
  icon = '',
  className = '',
  children,
  ...props
}) {
  const palette = BADGE_TONES[tone] || BADGE_TONES.neutral;
  const styleCls = palette[variant] || palette.soft;
  return (
    <span
      className={`inline-flex items-center gap-1.5 h-[20px] px-[6px] rounded-[var(--radius-sm)] text-[11px] font-semibold leading-4 whitespace-nowrap ${styleCls} ${className}`.trim()}
      {...props}
    >
      {variant === 'dot' && (
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${palette.dotColor}`} />
      )}
      {icon && variant !== 'dot' && (
        <i className={`ph ${icon} text-[12px] leading-none shrink-0`} />
      )}
      {children}
    </span>
  );
}

export function DataTableShell({ className = '', children }) {
  return (
    <div
      className={`bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] overflow-hidden ${className}`.trim()}
    >
      <div className="erp-table-wrap">{children}</div>
    </div>
  );
}

export function SortArrow({ active = false, direction = 'asc' }) {
  return (
    <i
      className={`ph ${
        active
          ? direction === 'desc'
            ? 'ph-arrow-down'
            : 'ph-arrow-up'
          : 'ph-arrows-down-up'
      } sort-arrow`}
      aria-hidden="true"
    />
  );
}

export function EmptyState({
  message = 'Chưa có dữ liệu hiển thị.',
  actionHint = '',
  actionLabel = '',
  onAction,
  className = '',
}) {
  return (
    <div
      className={`py-8 px-4 text-center bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] space-y-1.5 ${className}`.trim()}
    >
      <p className="text-[13px] leading-5 text-[var(--mute)]">{message}</p>
      {(actionHint || (actionLabel && onAction)) && (
        <div className="flex items-center justify-center gap-2 text-[11px] leading-4 text-[var(--mute)]">
          {actionHint && <span>{actionHint}</span>}
          {actionLabel && onAction && (
            <Button variant="link" size="sm" onClick={onAction}>
              {actionLabel}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function LoadingSkeleton({ rows = 4, className = '' }) {
  const safeRows = Math.max(1, Number(rows) || 4);
  return (
    <div
      className={`bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] p-4 space-y-3 ${className}`.trim()}
      aria-busy="true"
      aria-label="Đang tải dữ liệu"
    >
      <div className="h-5 w-48 bg-[var(--surface-muted)] rounded-[var(--radius-sm)]" />
      <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
        <div className="h-16 bg-[var(--surface-muted)] rounded-[var(--radius-md)]" />
        <div className="h-16 bg-[var(--surface-muted)] rounded-[var(--radius-md)]" />
        <div className="h-16 bg-[var(--surface-muted)] rounded-[var(--radius-md)]" />
        <div className="h-16 bg-[var(--surface-muted)] rounded-[var(--radius-md)]" />
      </div>
      <div className="space-y-2 pt-1">
        {Array.from({ length: safeRows }).map((_, idx) => (
          <div
            key={idx}
            className="h-9 w-full bg-[var(--surface-muted)] rounded-[var(--radius-sm)]"
          />
        ))}
      </div>
    </div>
  );
}

export function ErrorState({
  message = 'Không thể tải dữ liệu từ hệ thống.',
  onRetry,
  className = '',
}) {
  const cleanMessage = String(message || '').replace(/!+$/g, '');
  return (
    <div
      className={`p-4 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${className}`.trim()}
    >
      <p className="text-[13px] leading-5 text-[var(--flame)] font-medium">
        {cleanMessage}
      </p>
      {typeof onRetry === 'function' && (
        <Button variant="secondary" size="sm" icon="ph-arrows-clockwise" onClick={onRetry}>
          Thử lại
        </Button>
      )}
    </div>
  );
}
