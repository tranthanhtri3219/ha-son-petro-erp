import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

function normalizeSearchVi(str = '') {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .trim();
}

/**
 * SearchableSelect — Dropdown gõ tìm kiếm gợi ý tức thì (hỗ trợ tiếng Việt không dấu, MST, mã TK).
 * Dùng React Portal định vị cố định theo bounding rect nên KHÔNG bao giờ bị cắt (clip) trong bảng cuộn hoặc Modal.
 */
export default function SearchableSelect({
  value = '',
  onChange,
  options = [], // [{ value, label, sublabel?, keywords? }]
  placeholder = '-- Chọn --',
  searchPlaceholder = 'Gõ tên, MST hoặc mã để tìm nhanh...',
  emptyLabel = '-- Không chọn --',
  allowEmpty = false,
  disabled = false,
  className = '',
  dropdownMinWidth = 260,
  maxVisible = 60,
  size = 'sm', // 'xs' | 'sm'
  selectedDisplay = 'label', // 'label' | 'value'
}) {
  const triggerRef = useRef(null);
  const inputRef = useRef(null);
  const menuRef = useRef(null);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const [pos, setPos] = useState({ top: 0, left: 0, width: 260, openUp: false });

  const normalizedOptions = useMemo(() => {
    return (Array.isArray(options) ? options : []).map((opt) => {
      const val = opt?.value !== undefined ? String(opt.value) : String(opt?.code ?? opt?.id ?? '');
      const label = String(opt?.label ?? opt?.name ?? val);
      const sublabel = opt?.sublabel ? String(opt.sublabel) : '';
      const searchBlob = normalizeSearchVi(`${val} ${label} ${sublabel} ${opt?.keywords || ''}`);
      return { value: val, label, sublabel, searchBlob, raw: opt };
    });
  }, [options]);

  const selectedOption = useMemo(() => {
    const target = value === null || value === undefined ? '' : String(value);
    if (!target) return null;
    return normalizedOptions.find((o) => o.value === target) || { value: target, label: target, sublabel: '' };
  }, [normalizedOptions, value]);

  const filteredOptions = useMemo(() => {
    const q = normalizeSearchVi(query);
    if (!q) return normalizedOptions;
    const parts = q.split(/\s+/).filter(Boolean);
    return normalizedOptions.filter((o) => parts.every((p) => o.searchBlob.includes(p)));
  }, [normalizedOptions, query]);

  const visibleOptions = useMemo(() => {
    const list = [];
    if (allowEmpty && !query.trim()) {
      list.push({ value: '', label: emptyLabel, sublabel: '', isEmptyOption: true });
    }
    return [...list, ...filteredOptions.slice(0, maxVisible)];
  }, [allowEmpty, emptyLabel, filteredOptions, maxVisible, query]);

  const updatePosition = () => {
    if (!triggerRef.current || typeof window === 'undefined') return;
    const rect = triggerRef.current.getBoundingClientRect();
    const width = Math.max(rect.width, dropdownMinWidth);
    const spaceBelow = window.innerHeight - rect.bottom;
    const estHeight = 290;
    const openUp = spaceBelow < estHeight && rect.top > spaceBelow;
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    setPos({
      top: openUp ? Math.max(8, rect.top - 4) : Math.min(window.innerHeight - 8, rect.bottom + 4),
      left,
      width,
      openUp,
    });
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();
    setHighlightIdx(0);
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 10);

    const handleDocClick = (e) => {
      if (
        triggerRef.current?.contains(e.target) ||
        menuRef.current?.contains(e.target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleViewportChange = () => updatePosition();

    document.addEventListener('mousedown', handleDocClick);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleDocClick);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [open]);

  const handleSelect = (val) => {
    setOpen(false);
    setQuery('');
    onChange?.(val);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIdx((i) => Math.min(visibleOptions.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIdx((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = visibleOptions[highlightIdx];
      if (target) handleSelect(target.value);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    }
  };

  const padCls = size === 'xs' ? 'px-2 py-1.5 text-[11px]' : 'px-2.5 py-1.5 text-xs';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          setQuery('');
          setOpen((v) => !v);
        }}
        title={selectedOption?.label || placeholder}
        className={`w-full min-w-0 flex items-center justify-between gap-1 border rounded bg-white text-left outline-none transition-colors ${padCls} ${
          disabled
            ? 'bg-slate-100 text-slate-500 border-slate-200 cursor-not-allowed'
            : 'border-slate-200 hover:border-teal-400 focus:border-teal-500 cursor-pointer'
        } ${className}`}
      >
        <span className={`truncate flex-1 min-w-0 ${selectedOption ? 'text-slate-800 font-medium' : 'text-slate-400'}`}>
          {selectedOption
            ? selectedDisplay === 'value'
              ? selectedOption.value
              : selectedOption.label
            : placeholder}
        </span>
        <span className="inline-flex items-center gap-0.5 shrink-0 text-slate-400">
          {allowEmpty && selectedOption && !disabled && (
            <span
              role="button"
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                handleSelect('');
              }}
              title="Xóa chọn"
              className="hover:text-rose-600 px-0.5"
            >
              ×
            </span>
          )}
          <i className={`ph ${open ? 'ph-caret-up' : 'ph-caret-down'} text-[11px]`} />
        </span>
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: 'fixed',
              left: `${pos.left}px`,
              width: `${pos.width}px`,
              ...(pos.openUp
                ? { bottom: `${window.innerHeight - pos.top}px` }
                : { top: `${pos.top}px` }),
              zIndex: 250,
            }}
            className="bg-white rounded-xl shadow-2xl border border-slate-200/90 overflow-hidden flex flex-col"
          >
            <div className="p-2 border-b border-slate-100 bg-slate-50/80">
              <div className="relative flex items-center">
                <i className="ph ph-magnifying-glass text-slate-400 text-xs absolute left-2.5 pointer-events-none" />
                <input
                  ref={inputRef}
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setHighlightIdx(0);
                  }}
                  onKeyDown={handleKeyDown}
                  placeholder={searchPlaceholder}
                  className="w-full pl-7 pr-6 py-1.5 bg-white border border-slate-200 focus:border-teal-500 rounded-lg text-xs text-slate-800 outline-none"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      inputRef.current?.focus();
                    }}
                    className="absolute right-2 text-slate-400 hover:text-slate-700 text-xs cursor-pointer"
                  >
                    ×
                  </button>
                )}
              </div>
            </div>

            <div className="max-h-60 overflow-y-auto divide-y divide-slate-50">
              {visibleOptions.length === 0 ? (
                <div className="px-3 py-5 text-center text-xs text-slate-400">
                  Không tìm thấy kết quả phù hợp cho &ldquo;{query}&rdquo;
                </div>
              ) : (
                visibleOptions.map((opt, idx) => {
                  const isCurrent = String(value ?? '') === opt.value;
                  const isHighlighted = idx === highlightIdx;
                  return (
                    <button
                      key={`${opt.value}-${idx}`}
                      type="button"
                      onMouseEnter={() => setHighlightIdx(idx)}
                      onClick={() => handleSelect(opt.value)}
                      className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                        isCurrent
                          ? 'bg-teal-50 text-teal-900 font-bold'
                          : isHighlighted
                            ? 'bg-slate-100 text-slate-900'
                            : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className={`truncate ${opt.isEmptyOption ? 'italic text-slate-400' : ''}`}>
                          {opt.label}
                        </div>
                        {opt.sublabel && (
                          <div className="text-[10px] text-slate-400 truncate font-mono">{opt.sublabel}</div>
                        )}
                      </div>
                      {isCurrent && <i className="ph ph-check text-teal-700 text-sm shrink-0" />}
                    </button>
                  );
                })
              )}
            </div>

            {filteredOptions.length > maxVisible && (
              <div className="px-3 py-1.5 bg-slate-50 border-t border-slate-100 text-[10px] text-slate-500 text-center">
                Đang hiện {maxVisible}/{filteredOptions.length} mục — gõ thêm tên/mã để lọc nhanh hơn
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
