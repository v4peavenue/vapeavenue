import { Timestamp } from 'firebase/firestore';

export type ReportCacheId =
  | 'transfers'
  | 'ledger'
  | 'expenses'
  | 'dashboard'
  | 'reports'
  | 'sales-history'
  | 'purchasing'
  | 'attendance'
  | 'settings-audit';

export interface CachedReportMeta {
  cacheKey: string;
  reportId: ReportCacheId;
  startDate: string;
  endDate: string;
  subKey: string;
  locationId: string;
  savedAt: string; // ISO string
  recordCount: number;
  hitSafetyCap: boolean;
}

export interface CachedReportEntry<T = any> extends CachedReportMeta {
  payload: T;
}

export interface LastActiveSelection {
  reportId: ReportCacheId;
  cacheKey: string;
  startDate: string;
  endDate: string;
  subKey: string;
  locationId: string;
  savedAt: string;
}

const DB_NAME = 'agos_report_cache_v1';
const DB_VERSION = 1;
const STORE_ENTRIES = 'entries';
const STORE_META = 'meta';

// In-memory fallback in case IndexedDB is unavailable (e.g., restricted private mode)
const memoryEntries = new Map<string, CachedReportEntry<any>>();
const memoryMeta = new Map<string, LastActiveSelection>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_ENTRIES)) {
          const store = db.createObjectStore(STORE_ENTRIES, { keyPath: 'cacheKey' });
          store.createIndex('reportId', 'reportId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'reportId' });
        }
      };

      request.onsuccess = () => {
        resolve(request.result);
      };

      request.onerror = () => {
        console.warn('reportCache: IndexedDB open failed, using in-memory fallback.');
        resolve(null);
      };

      request.onblocked = () => {
        console.warn('reportCache: IndexedDB open blocked, using in-memory fallback.');
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

// Safely encode Firestore Timestamps & Dates so they round-trip through IndexedDB with working methods
function encodeValue(val: any): any {
  if (val === null || val === undefined) return val;
  if (val instanceof Timestamp) {
    return { __fsTs: true, seconds: val.seconds, nanoseconds: val.nanoseconds };
  }
  if (typeof val === 'object') {
    if (typeof val.toMillis === 'function' && typeof val.seconds === 'number') {
      return { __fsTs: true, seconds: val.seconds, nanoseconds: val.nanoseconds || 0 };
    }
    if (val instanceof Date) {
      return { __jsDate: true, ms: val.getTime() };
    }
    if (Array.isArray(val)) {
      return val.map(encodeValue);
    }
    // Check plain serialized Firestore Timestamp shape
    if (
      typeof val.seconds === 'number' &&
      typeof val.nanoseconds === 'number' &&
      Object.keys(val).length === 2
    ) {
      return { __fsTs: true, seconds: val.seconds, nanoseconds: val.nanoseconds };
    }
    const out: Record<string, any> = {};
    for (const k of Object.keys(val)) {
      out[k] = encodeValue(val[k]);
    }
    return out;
  }
  return val;
}

function decodeValue(val: any): any {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) {
    return val.map(decodeValue);
  }
  if (typeof val === 'object') {
    if (val.__fsTs === true && typeof val.seconds === 'number') {
      return new Timestamp(val.seconds, typeof val.nanoseconds === 'number' ? val.nanoseconds : 0);
    }
    if (val.__jsDate === true && typeof val.ms === 'number') {
      return new Date(val.ms);
    }
    const out: Record<string, any> = {};
    for (const k of Object.keys(val)) {
      out[k] = decodeValue(val[k]);
    }
    return out;
  }
  return val;
}

export function buildReportCacheKey(
  reportId: ReportCacheId,
  opts: {
    subKey?: string;
    locationId?: string | null;
    startDate: string;
    endDate: string;
  }
): string {
  const sub = opts.subKey || 'default';
  const loc = opts.locationId || 'all';
  return `${reportId}|${sub}|${loc}|${opts.startDate}|${opts.endDate}`;
}

export function formatCacheTimestamp(iso?: string | null): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export async function getCachedReport<T = any>(cacheKey: string): Promise<CachedReportEntry<T> | null> {
  const db = await openCacheDb();
  if (!db) {
    const mem = memoryEntries.get(cacheKey);
    return mem ? { ...mem, payload: decodeValue(mem.payload) as T } : null;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_ENTRIES, 'readonly');
      const store = tx.objectStore(STORE_ENTRIES);
      const req = store.get(cacheKey);
      req.onsuccess = () => {
        const result = req.result as CachedReportEntry<any> | undefined;
        if (!result) {
          resolve(null);
          return;
        }
        resolve({
          ...result,
          payload: decodeValue(result.payload) as T,
        });
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function setCachedReport<T = any>(
  reportId: ReportCacheId,
  cacheKey: string,
  payload: T,
  meta: {
    startDate: string;
    endDate: string;
    subKey?: string;
    locationId?: string | null;
    recordCount: number;
    hitSafetyCap?: boolean;
  }
): Promise<CachedReportEntry<T>> {
  const savedAt = new Date().toISOString();
  const subKey = meta.subKey || 'default';
  const locationId = meta.locationId || 'all';
  const encodedEntry: CachedReportEntry<any> = {
    cacheKey,
    reportId,
    startDate: meta.startDate,
    endDate: meta.endDate,
    subKey,
    locationId,
    savedAt,
    recordCount: meta.recordCount,
    hitSafetyCap: Boolean(meta.hitSafetyCap),
    payload: encodeValue(payload),
  };

  const selection: LastActiveSelection = {
    reportId,
    cacheKey,
    startDate: meta.startDate,
    endDate: meta.endDate,
    subKey,
    locationId,
    savedAt,
  };

  memoryEntries.set(cacheKey, encodedEntry);
  memoryMeta.set(reportId, selection);

  const db = await openCacheDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction([STORE_ENTRIES, STORE_META], 'readwrite');
        tx.objectStore(STORE_ENTRIES).put(encodedEntry);
        tx.objectStore(STORE_META).put(selection);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  return {
    cacheKey,
    reportId,
    startDate: meta.startDate,
    endDate: meta.endDate,
    subKey,
    locationId,
    savedAt,
    recordCount: meta.recordCount,
    hitSafetyCap: Boolean(meta.hitSafetyCap),
    payload,
  };
}

export async function getLastActiveSelection(reportId: ReportCacheId): Promise<LastActiveSelection | null> {
  const db = await openCacheDb();
  if (!db) {
    return memoryMeta.get(reportId) || null;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).get(reportId);
      req.onsuccess = () => resolve((req.result as LastActiveSelection) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function getLastCachedReport<T = any>(reportId: ReportCacheId): Promise<CachedReportEntry<T> | null> {
  const sel = await getLastActiveSelection(reportId);
  if (!sel) return null;
  return getCachedReport<T>(sel.cacheKey);
}

export async function hasCachedReport(cacheKey: string): Promise<CachedReportMeta | null> {
  const db = await openCacheDb();
  if (!db) {
    const mem = memoryEntries.get(cacheKey);
    if (!mem) return null;
    const { payload: _p, ...meta } = mem;
    return meta;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_ENTRIES, 'readonly');
      const req = tx.objectStore(STORE_ENTRIES).get(cacheKey);
      req.onsuccess = () => {
        const res = req.result as CachedReportEntry<any> | undefined;
        if (!res) {
          resolve(null);
          return;
        }
        const { payload: _p, ...meta } = res;
        resolve(meta);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function patchCachedReport<T = any>(
  cacheKey: string,
  updater: (prev: T) => T,
  recordCountFn?: (next: T) => number
): Promise<CachedReportEntry<T> | null> {
  const existing = await getCachedReport<T>(cacheKey);
  if (!existing) return null;
  const nextPayload = updater(existing.payload);
  const nextCount = recordCountFn
    ? recordCountFn(nextPayload)
    : Array.isArray(nextPayload)
      ? nextPayload.length
      : existing.recordCount;

  return setCachedReport<T>(existing.reportId, cacheKey, nextPayload, {
    startDate: existing.startDate,
    endDate: existing.endDate,
    subKey: existing.subKey,
    locationId: existing.locationId,
    recordCount: nextCount,
    hitSafetyCap: existing.hitSafetyCap,
  });
}

export async function clearSingleCacheEntry(cacheKey: string): Promise<void> {
  memoryEntries.delete(cacheKey);
  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_ENTRIES, 'readwrite');
      tx.objectStore(STORE_ENTRIES).delete(cacheKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearReportCache(reportId: ReportCacheId): Promise<void> {
  for (const [k, v] of memoryEntries.entries()) {
    if (v.reportId === reportId) {
      memoryEntries.delete(k);
    }
  }
  memoryMeta.delete(reportId);

  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([STORE_ENTRIES, STORE_META], 'readwrite');
      const entryStore = tx.objectStore(STORE_ENTRIES);
      const index = entryStore.index('reportId');
      const keysReq = index.getAllKeys(reportId);
      keysReq.onsuccess = () => {
        const keys = keysReq.result || [];
        for (const key of keys) {
          entryStore.delete(key);
        }
      };
      tx.objectStore(STORE_META).delete(reportId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearAllReportCaches(): Promise<void> {
  memoryEntries.clear();
  memoryMeta.clear();

  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([STORE_ENTRIES, STORE_META], 'readwrite');
      tx.objectStore(STORE_ENTRIES).clear();
      tx.objectStore(STORE_META).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

function toLocalDateStr(ts: any): string {
  let d: Date;
  if (!ts) {
    d = new Date();
  } else if (typeof ts.toDate === 'function') {
    d = ts.toDate();
  } else if (typeof ts.seconds === 'number') {
    d = new Date(ts.seconds * 1000);
  } else if (ts instanceof Date) {
    d = ts;
  } else {
    d = new Date(ts);
  }
  if (isNaN(d.getTime())) d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function getReportEntries<T = any>(reportId: ReportCacheId): Promise<CachedReportEntry<T>[]> {
  const db = await openCacheDb();
  if (!db) {
    const out: CachedReportEntry<T>[] = [];
    for (const entry of memoryEntries.values()) {
      if (entry.reportId === reportId) {
        out.push({ ...entry, payload: decodeValue(entry.payload) as T });
      }
    }
    return out;
  }

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_ENTRIES, 'readonly');
      const index = tx.objectStore(STORE_ENTRIES).index('reportId');
      const req = index.getAll(reportId);
      req.onsuccess = () => {
        const rows = (req.result || []) as CachedReportEntry<any>[];
        resolve(rows.map((r) => ({ ...r, payload: decodeValue(r.payload) as T })));
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function putCacheEntryOnly<T = any>(entry: CachedReportEntry<T>): Promise<void> {
  const encodedEntry: CachedReportEntry<any> = {
    ...entry,
    payload: encodeValue(entry.payload),
  };
  memoryEntries.set(entry.cacheKey, encodedEntry);

  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_ENTRIES, 'readwrite');
      tx.objectStore(STORE_ENTRIES).put(encodedEntry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

interface SalesHistoryCacheShape {
  sales?: any[];
  returnTransactions?: any[];
  rawFinancialTransactions?: any[];
}

/**
 * Prepends a newly created POS sale (and optional financialTransaction docs) into every
 * matching cached `sales-history` entry whose date range and branch scope cover it.
 * Costs 0 Firestore reads and preserves `lastActiveSelection`.
 */
export async function appendSaleToSalesHistoryCache(
  sale: any,
  transactions: any[] = []
): Promise<number> {
  if (!sale?.id) return 0;
  try {
    const entries = await getReportEntries<SalesHistoryCacheShape>('sales-history');
    if (entries.length === 0) return 0;

    const saleDateStr = toLocalDateStr(sale.timestamp);
    const saleLoc = sale.locationId || '';
    const nowIso = new Date().toISOString();
    let patchedCount = 0;

    for (const entry of entries) {
      if (saleDateStr < entry.startDate || saleDateStr > entry.endDate) continue;
      if (entry.locationId !== 'all' && entry.locationId !== saleLoc) continue;

      const prevSales = Array.isArray(entry.payload?.sales) ? entry.payload.sales : [];
      const prevReturns = Array.isArray(entry.payload?.returnTransactions)
        ? entry.payload.returnTransactions
        : [];
      const prevTrans = Array.isArray(entry.payload?.rawFinancialTransactions)
        ? entry.payload.rawFinancialTransactions
        : [];

      const nextSales = [sale, ...prevSales.filter((s: any) => s?.id !== sale.id)];
      let nextTrans = prevTrans;

      if (entry.subKey === 'ledger' && transactions.length > 0) {
        const incomingIds = new Set(transactions.map((t: any) => t?.id).filter(Boolean));
        nextTrans = [...transactions, ...prevTrans.filter((t: any) => !incomingIds.has(t?.id))];
      }

      const nextPayload: SalesHistoryCacheShape = {
        sales: nextSales,
        returnTransactions: prevReturns,
        rawFinancialTransactions: nextTrans,
      };

      await putCacheEntryOnly<SalesHistoryCacheShape>({
        ...entry,
        savedAt: nowIso,
        recordCount: nextSales.length + prevReturns.length + nextTrans.length,
        payload: nextPayload,
      });
      patchedCount += 1;
    }

    return patchedCount;
  } catch (err) {
    console.warn('reportCache: appendSaleToSalesHistoryCache failed:', err);
    return 0;
  }
}

/**
 * Updates an existing sale across cached `sales-history` entries (e.g., Mark Paid, Approve, Void)
 * and optionally prepends new financialTransaction docs into matching `ledger` entries.
 */
export async function updateSaleInSalesHistoryCache(
  saleId: string,
  salePatch: Record<string, any>,
  newTransactions: any[] = [],
  saleLocationId?: string | null
): Promise<void> {
  if (!saleId) return;
  try {
    const entries = await getReportEntries<SalesHistoryCacheShape>('sales-history');
    if (entries.length === 0) return;

    const nowIso = new Date().toISOString();
    for (const entry of entries) {
      const prevSales = Array.isArray(entry.payload?.sales) ? entry.payload.sales : [];
      const prevReturns = Array.isArray(entry.payload?.returnTransactions)
        ? entry.payload.returnTransactions
        : [];
      const prevTrans = Array.isArray(entry.payload?.rawFinancialTransactions)
        ? entry.payload.rawFinancialTransactions
        : [];

      const hasSale = prevSales.some((s: any) => s?.id === saleId);
      const canAddLedgerTx =
        entry.subKey === 'ledger' &&
        newTransactions.length > 0 &&
        (entry.locationId === 'all' || !saleLocationId || entry.locationId === saleLocationId);

      if (!hasSale && !canAddLedgerTx) continue;

      const nextSales = hasSale
        ? prevSales.map((s: any) => (s?.id === saleId ? { ...s, ...salePatch } : s))
        : prevSales;

      let nextTrans = prevTrans;
      if (canAddLedgerTx) {
        const incomingIds = new Set(newTransactions.map((t: any) => t?.id).filter(Boolean));
        nextTrans = [...newTransactions, ...prevTrans.filter((t: any) => !incomingIds.has(t?.id))];
      }

      await putCacheEntryOnly<SalesHistoryCacheShape>({
        ...entry,
        savedAt: nowIso,
        recordCount: nextSales.length + prevReturns.length + nextTrans.length,
        payload: {
          sales: nextSales,
          returnTransactions: prevReturns,
          rawFinancialTransactions: nextTrans,
        },
      });
    }
  } catch (err) {
    console.warn('reportCache: updateSaleInSalesHistoryCache failed:', err);
  }
}
