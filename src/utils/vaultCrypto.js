/**
 * Module Mã hóa Lõi Két sắt Tài khoản Kế toán & Sao lưu Mã hóa (Accountant Credential Vault & Encrypted Backup)
 * Sử dụng Web Crypto API (globalThis.crypto.subtle — tương thích Browser & Node >= 20):
 * - Chuẩn hóa passphrase NFC trước khi dẫn xuất khóa
 * - PBKDF2 (SHA-256, 600,000 iterations theo chuẩn OWASP) để dẫn xuất khóa AES-GCM 256-bit
 * - AES-GCM 256-bit với IV 12 bytes ngẫu nhiên + AAD (company_id, record_type)
 * - Sinh mật khẩu hoàn toàn bằng crypto.getRandomValues() + rejection sampling (cấm Math.random)
 */

export const VAULT_KDF_ITERATIONS_V1 = 250000;
export const VAULT_KDF_ITERATIONS_V2 = 600000;

const COMMON_WEAK_PASSWORDS = new Set([
  '123456',
  '12345678',
  '123456789',
  '1234567890',
  '123456789012',
  'password',
  'password123',
  'password1234',
  'qwertyuiop12',
  'admin123456',
  'admin12345678',
  'hasonpetro',
  'hasonpetro123',
  'letmein12345',
  'welcome12345',
  'aaaaaaaaaaaa',
  '000000000000',
]);

export const EXCLUDED_BACKUP_KEY_PATTERNS = [
  'hsp_eoffice_session',
  'hsp_telegram_config', // legacy cleanup
  'hsp_demo_auth',
  'supabase.auth',
];

function getCrypto() {
  const c = globalThis.crypto;
  if (!c || !c.subtle || typeof c.getRandomValues !== 'function') {
    throw new Error('Web Crypto API không khả dụng trong môi trường hiện tại');
  }
  return c;
}

export function bufferToBase64(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return globalThis.btoa(binary);
}

export function base64ToBuffer(base64) {
  if (typeof base64 !== 'string' || !base64.trim()) {
    const err = new Error('CORRUPTED_DATA');
    err.code = 'CORRUPTED_DATA';
    throw err;
  }
  try {
    const binary = globalThis.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    const err = new Error('CORRUPTED_DATA');
    err.code = 'CORRUPTED_DATA';
    throw err;
  }
}

function buildCanonicalAad(aad = {}) {
  return {
    company_id: String(aad?.company_id || 'DEFAULT'),
    record_type: String(aad?.record_type || 'VAULT_DATA'),
  };
}

function encodeAadBytes(aadObj) {
  const encoder = new TextEncoder();
  return encoder.encode(JSON.stringify(buildCanonicalAad(aadObj)));
}

/**
 * 3.1: Số nguyên ngẫu nhiên trong khoảng [0, max) dùng CSPRNG + rejection sampling (không lệch modulo)
 */
function secureRandomInt(max) {
  if (!Number.isInteger(max) || max <= 0 || max > 0xffffffff) {
    throw new Error('Giới hạn random không hợp lệ');
  }
  const c = getCrypto();
  const limit = Math.floor(0x100000000 / max) * max;
  const buf = new Uint32Array(1);
  while (true) {
    c.getRandomValues(buf);
    if (buf[0] < limit) {
      return buf[0] % max;
    }
  }
}

export function generateSalt(length = 16) {
  const c = getCrypto();
  const salt = new Uint8Array(length);
  c.getRandomValues(salt);
  return bufferToBase64(salt);
}

/**
 * Dẫn xuất CryptoKey AES-GCM 256-bit từ Master Passphrase (chuẩn hóa NFC, mặc định 600,000 vòng)
 */
export async function deriveKeyFromPassphrase(passphrase, saltBase64, options = {}) {
  if (!passphrase || typeof passphrase !== 'string') {
    throw new Error('Mật khẩu Két không hợp lệ');
  }
  const c = getCrypto();
  const normalizedPassphrase = passphrase.normalize('NFC');
  const encoder = new TextEncoder();
  const passphraseBytes = encoder.encode(normalizedPassphrase);
  const saltBytes = base64ToBuffer(saltBase64);
  const iterations = Number(options?.iterations || VAULT_KDF_ITERATIONS_V2);

  const baseKey = await c.subtle.importKey(
    'raw',
    passphraseBytes,
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return c.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    {
      name: 'AES-GCM',
      length: 256,
    },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Mã hóa JSON theo chuẩn v2: PBKDF2-SHA256 600,000 iterations + AES-GCM 256-bit + AAD
 */
export async function encryptJson(dataObject, cryptoKey, options = {}) {
  if (!cryptoKey) {
    throw new Error('Chưa có khóa mã hóa');
  }
  const c = getCrypto();
  const encoder = new TextEncoder();
  const jsonStr = JSON.stringify(dataObject);
  const plainBytes = encoder.encode(jsonStr);

  const iv = new Uint8Array(12);
  c.getRandomValues(iv);

  const aadMeta = buildCanonicalAad(options?.aad || {});
  const additionalData = encodeAadBytes(aadMeta);

  const cipherBuffer = await c.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData,
    },
    cryptoKey,
    plainBytes
  );

  return {
    v: 2,
    kdf: 'PBKDF2-SHA256',
    iterations: Number(options?.iterations || VAULT_KDF_ITERATIONS_V2),
    salt: options?.salt || null,
    iv: bufferToBase64(iv),
    aadMeta,
    ciphertext: bufferToBase64(cipherBuffer),
  };
}

/**
 * Giải mã JSON: phân biệt rõ INVALID_PAYLOAD / CORRUPTED_DATA vs INVALID_PASSPHRASE (sai MK hoặc sai AAD)
 * Giữ tương thích ngược đọc payload v1 (không có aadMeta).
 */
export async function decryptJson(encryptedObj, cryptoKey, options = {}) {
  if (
    !encryptedObj ||
    typeof encryptedObj !== 'object' ||
    typeof encryptedObj.iv !== 'string' ||
    !encryptedObj.iv ||
    typeof encryptedObj.ciphertext !== 'string' ||
    !encryptedObj.ciphertext
  ) {
    const err = new Error('INVALID_PAYLOAD');
    err.code = 'INVALID_PAYLOAD';
    throw err;
  }
  if (!cryptoKey) {
    const err = new Error('INVALID_PASSPHRASE');
    err.code = 'INVALID_PASSPHRASE';
    throw err;
  }

  let ivBytes;
  let cipherBytes;
  try {
    ivBytes = base64ToBuffer(encryptedObj.iv);
    cipherBytes = base64ToBuffer(encryptedObj.ciphertext);
  } catch {
    const err = new Error('CORRUPTED_DATA');
    err.code = 'CORRUPTED_DATA';
    throw err;
  }

  // AES-GCM 12-byte IV & tối thiểu 16-byte authentication tag
  if (ivBytes.byteLength !== 12 || cipherBytes.byteLength < 16) {
    const err = new Error('CORRUPTED_DATA');
    err.code = 'CORRUPTED_DATA';
    throw err;
  }

  const c = getCrypto();
  const isV2 =
    Number(encryptedObj.v || options?.version || 1) >= 2 ||
    Boolean(encryptedObj.aadMeta) ||
    Boolean(options?.aad);
  const decryptParams = { name: 'AES-GCM', iv: ivBytes };
  if (isV2) {
    const expectedAad = options?.aad ? buildCanonicalAad(options.aad) : buildCanonicalAad(encryptedObj.aadMeta);
    decryptParams.additionalData = encodeAadBytes(expectedAad);
  }

  let decryptedBuffer;
  try {
    decryptedBuffer = await c.subtle.decrypt(decryptParams, cryptoKey, cipherBytes);
  } catch {
    const err = new Error('INVALID_PASSPHRASE');
    err.code = 'INVALID_PASSPHRASE';
    throw err;
  }

  try {
    const decoder = new TextDecoder();
    const jsonStr = decoder.decode(decryptedBuffer);
    return JSON.parse(jsonStr);
  } catch {
    const err = new Error('CORRUPTED_DATA');
    err.code = 'CORRUPTED_DATA';
    throw err;
  }
}

const VAULT_VERIFIER_TOKEN = 'HSP_ACCOUNTANT_VAULT_V2';

export async function createVaultVerifier(cryptoKey, options = {}) {
  return encryptJson(
    { token: VAULT_VERIFIER_TOKEN, timestamp: Date.now() },
    cryptoKey,
    { ...options, aad: options?.aad || { company_id: options?.company_id || 'DEFAULT', record_type: 'VAULT_VERIFIER' } }
  );
}

export async function verifyVaultPassphrase(verifierObj, cryptoKey, options = {}) {
  try {
    const isV2 =
      Number(verifierObj?.v || options?.version || 1) >= 2 ||
      Boolean(verifierObj?.aadMeta) ||
      Boolean(options?.aad);
    const resolvedAad =
      options?.aad ||
      (isV2
        ? {
            company_id: options?.company_id || verifierObj?.aadMeta?.company_id || 'DEFAULT',
            record_type: 'VAULT_VERIFIER',
          }
        : undefined);
    const decrypted = await decryptJson(verifierObj, cryptoKey, {
      version: isV2 ? 2 : 1,
      aad: resolvedAad,
    });
    return (
      decrypted &&
      (decrypted.token === VAULT_VERIFIER_TOKEN || decrypted.token === 'HSP_ACCOUNTANT_VAULT_V1')
    );
  } catch {
    return false;
  }
}

/**
 * 3.1: Sinh mật khẩu ngẫu nhiên chuẩn CSPRNG (tối thiểu 12 ký tự, không Math.random)
 */
export function generateRandomPassword(length = 16) {
  const targetLen = Math.max(12, Number(length) || 16);
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const numbers = '23456789';
  const symbols = '!@#$%^&*()_+~|}{[]:;?><,.-=';
  const allChars = upper + lower + numbers + symbols;

  const result = [
    upper[secureRandomInt(upper.length)],
    lower[secureRandomInt(lower.length)],
    numbers[secureRandomInt(numbers.length)],
    symbols[secureRandomInt(symbols.length)],
  ];

  for (let i = result.length; i < targetLen; i++) {
    result.push(allChars[secureRandomInt(allChars.length)]);
  }

  // Fisher-Yates shuffle chuẩn CSPRNG rejection sampling
  for (let i = result.length - 1; i > 0; i--) {
    const j = secureRandomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }

  return result.join('');
}

/**
 * 3.5: Đánh giá độ mạnh Master Passphrase (>= 12 ký tự, cấm mật khẩu yếu/phổ biến)
 */
export function evaluatePassphraseStrength(passphrase) {
  if (!passphrase || typeof passphrase !== 'string') {
    return { score: 0, label: 'Trống', colorClass: 'bg-slate-200 text-slate-500', isAcceptable: false };
  }
  const normalized = passphrase.normalize('NFC');
  const lowerTrim = normalized.trim().toLowerCase();

  if (COMMON_WEAK_PASSWORDS.has(lowerTrim) || /^(.)\1+$/.test(lowerTrim)) {
    return { score: 1, label: 'Yếu (Mật khẩu phổ biến)', colorClass: 'bg-rose-500 text-white', isAcceptable: false };
  }
  if (normalized.length < 12) {
    return { score: 1, label: 'Yếu (< 12 ký tự)', colorClass: 'bg-rose-500 text-white', isAcceptable: false };
  }

  let classes = 0;
  if (/[A-Z]/.test(normalized)) classes += 1;
  if (/[a-z]/.test(normalized)) classes += 1;
  if (/[0-9]/.test(normalized)) classes += 1;
  if (/[^A-Za-z0-9]/.test(normalized)) classes += 1;

  if (classes < 3) {
    return { score: 2, label: 'Yếu (Thiếu đa dạng ký tự)', colorClass: 'bg-amber-500 text-white', isAcceptable: false };
  }
  if (classes === 3 && normalized.length < 16) {
    return { score: 3, label: 'Khá mạnh', colorClass: 'bg-teal-500 text-white', isAcceptable: true };
  }
  return { score: 4, label: 'Rất mạnh (Khuyên dùng)', colorClass: 'bg-emerald-600 text-white', isAcceptable: true };
}

/**
 * 2.23: Loại bỏ key phiên / token / legacy cleanup khỏi dữ liệu backup
 */
export function sanitizeBackupStorageSnapshot(rawMap = {}) {
  const clean = {};
  Object.entries(rawMap || {}).forEach(([k, v]) => {
    const low = String(k || '').toLowerCase();
    const isSensitiveRuntime =
      EXCLUDED_BACKUP_KEY_PATTERNS.some((p) => low === p || low.includes(p)) ||
      low.startsWith('sb-') ||
      low.includes('token') ||
      low.includes('_session');
    if (isSensitiveRuntime) return;
    clean[k] = v;
  });
  return clean;
}

/**
 * 2.23: Tạo gói sao lưu JSON được mã hóa AES-GCM (v2 + 600,000 vòng + AAD 'JSON_BACKUP') + bắt buộc ghi Audit thành công
 */
export async function createEncryptedBackupPackage({
  rawStorageMap = {},
  passphrase = '',
  companyId = 'DEFAULT',
  auditWriter = null,
  actor = {},
} = {}) {
  const strength = evaluatePassphraseStrength(passphrase);
  if (!strength.isAcceptable) {
    const err = new Error(`PASSPHRASE_TOO_WEAK: Mật khẩu sao lưu không đạt chuẩn (>= 12 ký tự & đa dạng ký tự): ${strength.label}`);
    err.code = 'PASSPHRASE_TOO_WEAK';
    throw err;
  }

  const sanitizedData = sanitizeBackupStorageSnapshot(rawStorageMap);
  const recordCount = Object.keys(sanitizedData).length;

  // Bắt buộc ghi Audit Log thành công trước khi cho xuất file
  if (typeof auditWriter !== 'function') {
    const err = new Error('AUDIT_REQUIRED: Bắt buộc ghi nhận audit log trước khi xuất file sao lưu!');
    err.code = 'AUDIT_REQUIRED';
    throw err;
  }
  const auditRes = await auditWriter({
    action: 'EXPORT_ENCRYPTED_BACKUP',
    actor_id: actor?.id || actor?.user_id || 'UNKNOWN',
    actor_name: actor?.full_name || actor?.name || 'Kế toán / Giám đốc',
    record_count: recordCount,
    company_id: companyId,
    exported_at: new Date().toISOString(),
  });
  if (!auditRes || auditRes.ok !== true) {
    const err = new Error(auditRes?.error || 'AUDIT_FAILED: Ghi nhật ký sao lưu thất bại — chặn tải file backup!');
    err.code = 'AUDIT_FAILED';
    throw err;
  }

  const salt = generateSalt(16);
  const aad = { company_id: companyId, record_type: 'JSON_BACKUP' };
  const key = await deriveKeyFromPassphrase(passphrase, salt, { iterations: VAULT_KDF_ITERATIONS_V2 });
  const encrypted = await encryptJson(
    {
      __metadata: {
        exported_at: new Date().toISOString(),
        exported_by: actor?.full_name || actor?.name || 'System',
        company_id: companyId,
        record_count: recordCount,
      },
      data: sanitizedData,
    },
    key,
    { salt, iterations: VAULT_KDF_ITERATIONS_V2, aad }
  );

  return {
    ...encrypted,
    recordCount,
    exportedAt: new Date().toISOString(),
  };
}

export async function decryptEncryptedBackupPackage({
  backupPackage,
  passphrase = '',
  companyId = 'DEFAULT',
} = {}) {
  if (!backupPackage || !backupPackage.salt || !backupPackage.ciphertext) {
    const err = new Error('INVALID_PAYLOAD');
    err.code = 'INVALID_PAYLOAD';
    throw err;
  }
  const key = await deriveKeyFromPassphrase(passphrase, backupPackage.salt, {
    iterations: Number(backupPackage.iterations || VAULT_KDF_ITERATIONS_V2),
  });
  return decryptJson(backupPackage, key, {
    aad: { company_id: companyId, record_type: 'JSON_BACKUP' },
  });
}
