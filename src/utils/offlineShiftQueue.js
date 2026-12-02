/**
 * Hàng đợi chốt ca M16 Offline sử dụng IndexedDB (browser) hoặc Memory Store Adapter (Node test).
 * Đảm bảo sinh idempotency_key gắn cố định với (station_id + shift_date + shift_no) và
 * TUYỆT ĐỐI giữ nguyên key này xuyên suốt mọi lần retry tự động khi có mạng trở lại.
 */

const IDB_NAME = 'hsp_offline_shift_queue_db';
const IDB_VERSION = 1;
const STORE_NAME = 'pending_shifts';

const createRandomUuid = () => {
  if (typeof globalThis !== 'undefined' && globalThis.crypto) {
    if (typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    if (typeof globalThis.crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  }
  throw new Error('CSPRNG không khả dụng để sinh UUID');
};

/**
 * Tạo chuỗi khóa nghiệp vụ duy nhất cho 1 ca làm việc tại 1 trạm.
 */
export const buildShiftCompositeKey = ({ station_id, shift_date, shift_type, shift_no }) => {
  const sId = String(station_id ?? '0').trim();
  const sDate = String(shift_date || '').trim();
  const sNo = String(shift_no || shift_type || 'FULL_DAY').trim().toUpperCase();
  return `${sId}::${sDate}::${sNo}`;
};

/**
 * Sinh hoặc lấy lại idempotency_key (UUID) cố định cho payload chốt ca M16.
 * Nếu payload đã có idempotency_key hợp lệ -> giữ nguyên 100%.
 */
export const ensureShiftIdempotencyKey = (payload = {}, existingQueue = []) => {
  if (payload?.idempotency_key && typeof payload.idempotency_key === 'string') {
    return payload.idempotency_key;
  }
  const compositeKey = buildShiftCompositeKey(payload);
  const existing = (existingQueue || []).find((item) => item.composite_key === compositeKey);
  if (existing?.idempotency_key) {
    return existing.idempotency_key;
  }
  return createRandomUuid();
};

/**
 * Memory Adapter cho môi trường Node test hoặc trình duyệt bị tắt IndexedDB.
 */
export const createMemoryShiftStoreAdapter = (initialItems = []) => {
  const map = new Map();
  initialItems.forEach((item) => {
    if (item?.idempotency_key) map.set(item.idempotency_key, { ...item });
  });
  return {
    async getAll() {
      return Array.from(map.values()).sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
    },
    async put(record) {
      map.set(record.idempotency_key, { ...record });
      return record;
    },
    async delete(idempotencyKey) {
      map.delete(idempotencyKey);
    },
    async clear() {
      map.clear();
    },
  };
};

const openIndexedDb = () =>
  new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'idempotency_key' });
        store.createIndex('composite_key', 'composite_key', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
  });

const defaultBrowserAdapter = {
  async getAll() {
    const db = await openIndexedDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  },
  async put(record) {
    const db = await openIndexedDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(record);
      req.onsuccess = () => resolve(record);
      req.onerror = () => reject(req.error);
    });
  },
  async delete(idempotencyKey) {
    const db = await openIndexedDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(idempotencyKey);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  },
  async clear() {
    const db = await openIndexedDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.clear();
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  },
};

const fallbackMemoryAdapter = createMemoryShiftStoreAdapter();

const getAdapter = (options) => {
  if (options?.adapter) return options.adapter;
  if (typeof window !== 'undefined' && window.indexedDB) return defaultBrowserAdapter;
  return fallbackMemoryAdapter;
};

/**
 * Đưa 1 ca M16 vào hàng đợi Offline IndexedDB khi rớt mạng hoặc mất kết nối Supabase.
 */
export const enqueueOfflineShift = async (payload, options = {}) => {
  const adapter = getAdapter(options);
  const currentItems = await adapter.getAll();
  const compositeKey = buildShiftCompositeKey(payload);
  const existing = currentItems.find((i) => i.composite_key === compositeKey);
  const idempotencyKey = existing?.idempotency_key || ensureShiftIdempotencyKey(payload, currentItems);

  const enrichedPayload = {
    ...payload,
    idempotency_key: idempotencyKey,
  };

  const record = {
    idempotency_key: idempotencyKey,
    composite_key: compositeKey,
    station_id: payload.station_id,
    shift_date: payload.shift_date,
    shift_no: payload.shift_no || payload.shift_type || 'FULL_DAY',
    payload: enrichedPayload,
    status: 'PENDING_SYNC',
    retry_count: existing?.retry_count || 0,
    last_error: existing?.last_error || null,
    created_at: existing?.created_at || new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  await adapter.put(record);
  const all = await adapter.getAll();
  return { record, pendingCount: all.length };
};

export const listPendingOfflineShifts = async (options = {}) => {
  const adapter = getAdapter(options);
  return adapter.getAll();
};

export const getPendingShiftCount = async (options = {}) => {
  const items = await listPendingOfflineShifts(options);
  return items.length;
};

export const removeOfflineShift = async (idempotencyKey, options = {}) => {
  const adapter = getAdapter(options);
  await adapter.delete(idempotencyKey);
  return getPendingShiftCount(options);
};

/**
 * 6.16: Dọn sạch hoàn toàn hàng đợi chốt ca M16 Offline & xóa DB hsp_offline_shift_queue_db khi đăng xuất
 */
export const clearOfflineShiftQueue = async (options = {}) => {
  try {
    await fallbackMemoryAdapter.clear();
  } catch {
    // ignore memory clear error
  }
  if (options?.adapter && typeof options.adapter.clear === 'function') {
    await options.adapter.clear();
  }
  if (typeof globalThis !== 'undefined' && globalThis.indexedDB) {
    try {
      const adapter = getAdapter(options);
      if (adapter !== fallbackMemoryAdapter && typeof adapter.clear === 'function') {
        await adapter.clear();
      }
    } catch {
      // fallback to deleting whole database
    }
    try {
      await new Promise((resolve) => {
        const req = globalThis.indexedDB.deleteDatabase(IDB_NAME);
        req.onsuccess = () => resolve(true);
        req.onerror = () => resolve(false);
        req.onblocked = () => resolve(false);
      });
    } catch {
      // ignore IndexedDB delete error
    }
  }
  return { cleared: true, dbName: IDB_NAME };
};

/**
 * Đồng bộ lần lượt toàn bộ ca đang chờ lên Server/RPC.
 * GIỮ NGUYÊN idempotency_key cũ trong mọi lần thử lại để chống tạo trùng ca trên Supabase.
 */
export const syncPendingShifts = async (submitFn, options = {}) => {
  const adapter = getAdapter(options);
  const pending = await adapter.getAll();
  const synced = [];
  const failed = [];

  for (const item of pending) {
    try {
      const payloadToSend = {
        ...item.payload,
        idempotency_key: item.idempotency_key,
      };
      const result = await submitFn(payloadToSend);
      if (result && (result.error || result.blocked)) {
        throw new Error(
          typeof result.error === 'string'
            ? result.error
            : result.message || result.error?.message || 'RPC Error'
        );
      }
      await adapter.delete(item.idempotency_key);
      synced.push({ idempotency_key: item.idempotency_key, result });
    } catch (err) {
      const errMsg = err?.message || 'Lỗi kết nối khi đồng bộ';
      await adapter.put({
        ...item,
        status: 'RETRY_WAIT',
        retry_count: Number(item.retry_count || 0) + 1,
        last_error: errMsg,
        updated_at: new Date().toISOString(),
      });
      failed.push({ idempotency_key: item.idempotency_key, error: errMsg });
    }
  }

  const remaining = await adapter.getAll();
  return {
    syncedCount: synced.length,
    failedCount: failed.length,
    remainingCount: remaining.length,
    synced,
    failed,
  };
};

/**
 * Đăng ký tự động đồng bộ khi trình duyệt có mạng trở lại (`online` event).
 */
export const registerOfflineShiftAutoSync = (submitFn, onSynced) => {
  if (typeof window === 'undefined') return () => {};
  const handleOnline = async () => {
    const count = await getPendingShiftCount();
    if (count === 0) return;
    const summary = await syncPendingShifts(submitFn);
    if (typeof onSynced === 'function') {
      onSynced(summary);
    }
  };
  window.addEventListener('online', handleOnline);
  return () => window.removeEventListener('online', handleOnline);
};
