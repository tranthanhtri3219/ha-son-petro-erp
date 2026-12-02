import React, { useState, useEffect, useRef, useLayoutEffect } from 'react';

/**
 * Parse một chuỗi số tiền / số lượng (chuẩn Việt Nam) về kiểu Number thuần.
 * - allowDecimal=true: CHỈ nhận dấu `,` làm thập phân (dấu `.` chỉ hợp lệ nếu phân nhóm đúng 3 chữ số hàng nghìn). Trả NaN nếu sai định dạng (vd: "1.5").
 * - allowDecimal=false: Chế độ số nguyên — từ chối mọi chuỗi có dấu thập phân `,` hoặc `.` (vd: "1,5" -> NaN, "100,5" -> NaN, thay vì ghép thành 15 hoặc 1005).
 */
export function parseCurrencyString(raw, { allowDecimal = false, maxDecimals = 2, allowNegative = false } = {}) {
  if (raw === null || raw === undefined || raw === '') return 0;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return Number.NaN;
    if (!allowDecimal && Math.abs(raw - Math.round(raw)) > 1e-9) {
      return Number.NaN;
    }
    const val = allowDecimal ? Number(raw.toFixed(maxDecimals)) : Math.round(raw);
    return !allowNegative && val < 0 ? Number.NaN : val;
  }

  let str = String(raw).trim();
  if (!str) return 0;

  let isNegative = false;
  if (str.startsWith('(') && str.endsWith(')')) {
    isNegative = true;
    str = str.slice(1, -1).trim();
  }
  if (str.startsWith('-')) {
    isNegative = true;
    str = str.slice(1);
  }
  if (isNegative && !allowNegative) return Number.NaN;

  // Loại bỏ đơn vị tiền tệ và khoảng trắng
  str = str.replace(/[₫đvndVNĐ\s]/g, '');
  if (!str) return 0;

  // Từ chối ký tự lạ
  if (/[^0-9.,]/.test(str)) {
    return Number.NaN;
  }

  const dotCount = (str.match(/\./g) || []).length;
  const commaCount = (str.match(/,/g) || []).length;
  const VN_THOUSANDS_DOT_RE = /^\d{1,3}(\.\d{3})+$/;
  const US_MULTI_THOUSANDS_COMMA_RE = /^\d{1,3}(,\d{3}){2,}$/;

  let normalized = str;

  if (allowDecimal) {
    // 1A (NOTE 5): Chế độ thập phân (nhập lít) CHỈ chấp nhận dấu phẩy ',' làm dấu thập phân.
    // Tuyệt đối từ chối mọi chuỗi có dấu chấm '.' (kể cả "1.500", "1.5", "10.000,5") -> trả NaN để ngăn lỗi x1000.
    if (dotCount > 0 || commaCount > 1) return Number.NaN;

    if (commaCount === 1) {
      const [intPart, decPart] = str.split(',');
      if (!intPart || !/^\d+$/.test(intPart) || !/^\d+$/.test(decPart || '')) return Number.NaN;
      normalized = `${intPart}.${decPart}`;
    } else {
      normalized = str;
    }
  } else {
    // Chế độ số nguyên: từ chối chuỗi thập phân ',' hoặc '.' (thay vì nối chữ số thành 15/1005)
    if (commaCount > 0 && dotCount > 0) return Number.NaN;
    if (commaCount > 0) {
      // Chỉ cho phép copy từ Excel US có từ 2 dấu phẩy phân nhóm hàng nghìn (vd: 50,000,000);
      // từ chối mọi chuỗi 1 dấu phẩy ("1,5", "100,5", "10,00", "1,500")
      if (!US_MULTI_THOUSANDS_COMMA_RE.test(str)) {
        return Number.NaN;
      }
      normalized = str.replace(/,/g, '');
    } else if (dotCount > 0) {
      if (!VN_THOUSANDS_DOT_RE.test(str)) {
        return Number.NaN;
      }
      normalized = str.replace(/\./g, '');
    }
  }

  if (!normalized) return 0;

  let num = Number(normalized);
  if (!Number.isFinite(num)) return Number.NaN;

  num = allowDecimal ? Number(num.toFixed(maxDecimals)) : Math.round(num);
  return isNegative ? -num : num;
}

export function validateTankVolumeInput(value, maxCapacity) {
  if (value === null || value === undefined || value === '') {
    return { valid: true, warning: null };
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    return { valid: false, warning: 'Giá trị số không hợp lệ.' };
  }
  if (Number.isFinite(Number(maxCapacity)) && Number(maxCapacity) > 0 && num > Number(maxCapacity)) {
    return {
      valid: false,
      warning: `Vượt dung tích thiết kế bồn (${Number(maxCapacity).toLocaleString('vi-VN')} L).`,
    };
  }
  return { valid: true, warning: null };
}

/**
 * Định dạng số (Number) sang chuỗi hiển thị kiểu Việt Nam: 50.000.000 hoặc 10.000,5
 */
export function formatCurrencyDisplay(value, { allowDecimal = false, maxDecimals = 2 } = {}) {
  if (value === '' || value === null || value === undefined) return '';
  const num = typeof value === 'number' ? value : parseCurrencyString(value, { allowDecimal, maxDecimals, allowNegative: true });
  if (!Number.isFinite(num)) return '';

  const isNeg = num < 0;
  const absNum = Math.abs(num);

  if (!allowDecimal) {
    const intStr = String(Math.round(absNum)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return isNeg && intStr !== '0' ? `-${intStr}` : intStr;
  }

  const fixed = absNum.toFixed(maxDecimals);
  const [intPart, rawDec] = fixed.split('.');
  const decPart = rawDec ? rawDec.replace(/0+$/, '') : '';
  const combined = decPart ? `${intPart},${decPart}` : intPart;
  return isNeg && combined !== '0' ? `-${combined}` : combined;
}

function formatLiveTypingText(rawInput, { allowDecimal = false, maxDecimals = 2, allowNegative = false } = {}) {
  if (!rawInput) return '';

  let working = String(rawInput).trim();
  const isNeg = allowNegative && working.startsWith('-');
  if (isNeg) working = working.slice(1);

  if (!allowDecimal) {
    const digits = working.replace(/\D/g, '');
    if (!digits) return isNeg ? '-' : '';
    const cleanDigits = digits.replace(/^0+(?=\d)/, '');
    const formatted = cleanDigits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return isNeg && formatted !== '0' ? `-${formatted}` : formatted;
  }

  // Ở chế độ thập phân: không chèn dấu '.' phân nhóm và giữ nguyên dấu '.' nếu user lỡ gõ để validator báo lỗi
  if (working.includes('.')) {
    return isNeg ? `-${working}` : working;
  }

  const decIdx = working.indexOf(',');
  let intRaw = working;
  let decRaw = '';
  let hasDecimalSep = false;

  if (decIdx !== -1) {
    hasDecimalSep = true;
    intRaw = working.slice(0, decIdx);
    decRaw = working.slice(decIdx + 1).replace(/\D/g, '').slice(0, maxDecimals);
  }

  const intDigits = intRaw.replace(/\D/g, '').replace(/^0+(?=\d)/, '') || (hasDecimalSep ? '0' : '');
  if (!intDigits && !hasDecimalSep) return isNeg ? '-' : '';

  const result = hasDecimalSep ? `${intDigits},${decRaw}` : intDigits;
  return isNeg ? `-${result}` : result;
}

function countMeaningfulTokens(str, { allowDecimal, allowNegative }) {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch >= '0' && ch <= '9') count++;
    else if (allowDecimal && ch === ',') count++;
    else if (allowNegative && ch === '-') count++;
  }
  return count;
}

function findCaretPositionFromTokens(formatted, targetTokens, { allowDecimal, allowNegative }) {
  if (targetTokens <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < formatted.length; i++) {
    const ch = formatted[i];
    const isToken =
      (ch >= '0' && ch <= '9') ||
      (allowDecimal && ch === ',') ||
      (allowNegative && ch === '-');
    if (isToken) {
      seen++;
      if (seen >= targetTokens) {
        return i + 1;
      }
    }
  }
  return formatted.length;
}

/**
 * Component nhập liệu Tiền tệ VNĐ (xxx.xxx.xxx) & Số lượng thập phân chuẩn kế toán Việt Nam.
 * Giá trị đầu ra luôn là Number thuần; tự động giữ vị trí con trỏ khi sửa ở giữa và hỗ trợ dán từ Excel.
 */
export default function CurrencyInput({
  value,
  onChange,
  allowDecimal = false,
  maxDecimals = 2,
  allowNegative = false,
  min,
  max,
  maxCapacity,
  suffix,
  placeholder = '0',
  className = '',
  disabled = false,
  readOnly = false,
  required = false,
  id,
  name,
  emptyWhenZero = false,
  onBlur: externalOnBlur,
  onFocus: externalOnFocus,
  onValidationError,
  ...rest
}) {
  const inputRef = useRef(null);
  const pendingCaretRef = useRef(null);
  const [isFocused, setIsFocused] = useState(false);
  const [validationError, setValidationError] = useState('');

  const computeUnfocusedText = (val) => {
    if (val === '' || val === null || val === undefined) return '';
    const num = typeof val === 'number' ? val : parseCurrencyString(val, { allowDecimal, maxDecimals, allowNegative });
    if (!Number.isFinite(num)) return '';
    if (emptyWhenZero && num === 0) return '';
    return formatCurrencyDisplay(num, { allowDecimal, maxDecimals });
  };

  const [displayText, setDisplayText] = useState(() => computeUnfocusedText(value));

  useEffect(() => {
    if (!isFocused) {
      setDisplayText(computeUnfocusedText(value));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, isFocused, allowDecimal, maxDecimals, emptyWhenZero]);

  useLayoutEffect(() => {
    if (pendingCaretRef.current !== null && inputRef.current && document.activeElement === inputRef.current) {
      const pos = Math.min(pendingCaretRef.current, displayText.length);
      try {
        inputRef.current.setSelectionRange(pos, pos);
      } catch {
        // ignore selection errors on unsupported input types
      }
      pendingCaretRef.current = null;
    }
  }, [displayText]);

  const applyValidationState = (msg) => {
    setValidationError(msg || '');
    if (typeof onValidationError === 'function') {
      onValidationError(msg || null);
    }
  };

  const emitNumericValue = (numVal, { applyBounds = false } = {}) => {
    let finalNum = Number.isFinite(numVal) ? numVal : 0;
    if (!allowNegative && finalNum < 0) finalNum = 0;
    if (applyBounds) {
      if (typeof min === 'number' && finalNum < min) finalNum = min;
      if (typeof max === 'number' && finalNum > max) finalNum = max;
    }
    const tankCheck = validateTankVolumeInput(finalNum, maxCapacity);
    if (!tankCheck.valid) {
      applyValidationState(tankCheck.warning);
    } else {
      applyValidationState('');
    }
    if (typeof onChange === 'function') {
      onChange(finalNum);
    }
    return finalNum;
  };

  const handleFocus = (e) => {
    setIsFocused(true);
    const currentNum = parseCurrencyString(value, { allowDecimal, maxDecimals, allowNegative });
    if (!Number.isFinite(currentNum) || currentNum === 0) {
      setDisplayText('');
    } else {
      setDisplayText(formatCurrencyDisplay(currentNum, { allowDecimal, maxDecimals }));
      requestAnimationFrame(() => {
        if (inputRef.current && document.activeElement === inputRef.current) {
          try {
            inputRef.current.select();
          } catch {
            // ignore
          }
        }
      });
    }
    if (typeof externalOnFocus === 'function') externalOnFocus(e);
  };

  const handleChange = (e) => {
    const rawVal = e.target.value;
    const caretPos = e.target.selectionStart ?? rawVal.length;

    // Xử lý người dùng bấm Backspace ngay sau dấu chấm ngăn cách hàng nghìn: xóa thêm chữ số đứng trước dấu chấm đó
    let effectiveRaw = rawVal;
    let effectiveCaret = caretPos;
    if (rawVal.length === displayText.length - 1 && displayText[caretPos] === '.') {
      effectiveRaw = rawVal.slice(0, Math.max(0, caretPos - 1)) + rawVal.slice(caretPos);
      effectiveCaret = Math.max(0, caretPos - 1);
    }

    // Chế độ số nguyên: từ chối gõ dấu thập phân ',' thay vì ghép thành 15 / 1005
    if (!allowDecimal && effectiveRaw.includes(',')) {
      applyValidationState('Số nguyên không chấp nhận dấu thập phân (,).');
      return;
    }

    const leftTokens = countMeaningfulTokens(effectiveRaw.slice(0, effectiveCaret), {
      allowDecimal,
      allowNegative,
    });

    const formatted = formatLiveTypingText(effectiveRaw, { allowDecimal, maxDecimals, allowNegative });
    pendingCaretRef.current = findCaretPositionFromTokens(formatted, leftTokens, {
      allowDecimal,
      allowNegative,
    });

    setDisplayText(formatted);

    if (!formatted || formatted === '-') {
      emitNumericValue(0);
    } else {
      const cleanedForParse = formatted.endsWith(',') ? formatted.slice(0, -1) : formatted;
      const directNum = parseCurrencyString(cleanedForParse, {
        allowDecimal,
        maxDecimals,
        allowNegative,
      });
      if (!Number.isFinite(directNum)) {
        applyValidationState(
          allowDecimal
            ? 'Định dạng thập phân chỉ nhận dấu phẩy (,).'
            : 'Số nguyên không chấp nhận dấu thập phân (, hoặc .).'
        );
        return;
      }
      emitNumericValue(directNum);
    }
  };

  const handlePaste = (e) => {
    if (disabled || readOnly) return;
    const pasted = e.clipboardData?.getData('text');
    if (pasted === undefined || pasted === null) return;
    e.preventDefault();

    const parsed = parseCurrencyString(pasted, { allowDecimal, maxDecimals, allowNegative });
    if (!Number.isFinite(parsed)) {
      applyValidationState(
        allowDecimal
          ? `Giá trị "${String(pasted).trim()}" sai định dạng thập phân (chỉ nhận dấu ,).`
          : `Giá trị "${String(pasted).trim()}" có dấu thập phân — bị từ chối ở chế độ số nguyên.`
      );
      return;
    }
    const clamped = emitNumericValue(parsed, { applyBounds: true });
    const formatted = clamped === 0 && emptyWhenZero ? '' : formatCurrencyDisplay(clamped, { allowDecimal, maxDecimals });
    pendingCaretRef.current = formatted.length;
    setDisplayText(formatted);
  };

  const handleBlur = (e) => {
    setIsFocused(false);
    if (!displayText) {
      const clamped = emitNumericValue(0, { applyBounds: true });
      setDisplayText(computeUnfocusedText(clamped));
      if (typeof externalOnBlur === 'function') externalOnBlur(e);
      return;
    }
    const parsed = parseCurrencyString(displayText, { allowDecimal, maxDecimals, allowNegative });
    if (!Number.isFinite(parsed)) {
      applyValidationState(
        allowDecimal
          ? 'Định dạng thập phân chỉ nhận dấu phẩy (,).'
          : 'Số nguyên không chấp nhận dấu thập phân (, hoặc .).'
      );
      if (typeof externalOnBlur === 'function') externalOnBlur(e);
      return;
    }
    const clamped = emitNumericValue(parsed, { applyBounds: true });
    setDisplayText(computeUnfocusedText(clamped));
    if (typeof externalOnBlur === 'function') externalOnBlur(e);
  };

  const paddingRightClass = suffix ? '!pr-10' : '';
  const errorBorderClass = validationError ? 'border-[var(--flame)] focus:border-[var(--flame)]' : '';

  const inputElement = (
    <input
      ref={inputRef}
      id={id}
      name={name}
      type="text"
      inputMode={allowDecimal ? 'decimal' : 'numeric'}
      autoComplete="off"
      disabled={disabled}
      readOnly={readOnly}
      required={required}
      aria-invalid={Boolean(validationError)}
      value={displayText}
      onFocus={handleFocus}
      onChange={handleChange}
      onPaste={handlePaste}
      onBlur={handleBlur}
      placeholder={placeholder}
      className={`h-[32px] px-2.5 bg-[var(--surface)] border border-[var(--line)] rounded-[var(--radius-md)] text-[13px] leading-5 text-[var(--ink)] placeholder:text-[var(--mute)] focus:outline-none focus:border-[var(--teal)] text-right tabular-nums ${paddingRightClass} ${errorBorderClass} ${className}`.trim()}
      {...rest}
    />
  );

  if (suffix || validationError) {
    return (
      <div className="w-full">
        <div className="relative flex items-center w-full">
          {inputElement}
          {suffix && (
            <span className="absolute right-3 text-[11px] font-semibold text-[var(--mute)] pointer-events-none select-none">
              {suffix}
            </span>
          )}
        </div>
        {validationError && (
          <p className="mt-1 text-[11px] font-medium leading-4 text-[var(--flame)] text-left">
            {validationError}
          </p>
        )}
      </div>
    );
  }

  return inputElement;
}
