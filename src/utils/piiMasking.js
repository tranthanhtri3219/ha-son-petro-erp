/**
 * PII Masking utilities for HR & Tax screens (CCCD, MST cá nhân, Số tài khoản ngân hàng).
 * Pure functions - Node-testable & UI-safe.
 */

export const maskCCCD = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return '—';
  if (raw.length <= 6) return '*'.repeat(raw.length);
  const head = raw.slice(0, 4);
  const tail = raw.slice(-4);
  const midLen = Math.max(4, raw.length - 8);
  return `${head}${'*'.repeat(midLen)}${tail}`;
};

export const maskTaxCode = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return '—';
  if (raw.length <= 5) return '*'.repeat(raw.length);
  return `${raw.slice(0, 2)}${'*'.repeat(Math.max(4, raw.length - 5))}${raw.slice(-3)}`;
};

export const maskBankAccount = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return '—';
  if (raw.length <= 4) return '*'.repeat(raw.length);
  return `${'*'.repeat(Math.max(4, raw.length - 4))}${raw.slice(-4)}`;
};

export const maskPhone = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return '—';
  if (raw.length <= 6) return '*'.repeat(raw.length);
  return `${raw.slice(0, 3)}${'*'.repeat(Math.max(3, raw.length - 6))}${raw.slice(-3)}`;
};

export const formatMaskedField = (type, value, isRevealed = false) => {
  if (value === null || value === undefined || String(value).trim() === '') return '—';
  if (isRevealed) return String(value);
  switch (type) {
    case 'cccd':
      return maskCCCD(value);
    case 'tax_code':
    case 'mst':
      return maskTaxCode(value);
    case 'bank_account':
      return maskBankAccount(value);
    case 'phone':
      return maskPhone(value);
    default:
      return maskBankAccount(value);
  }
};
