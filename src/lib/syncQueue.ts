import {
  doc,
  writeBatch,
  increment,
  arrayUnion,
  serverTimestamp,
  deleteField,
  Timestamp,
  collection,
  runTransaction,
  getDoc,
  setDoc,
} from 'firebase/firestore';
import { db } from './firebase';
import { toast } from 'sonner';

export type SyncQueueTxType =
  | 'pos_sale'
  | 'expense'
  | 'finance_transaction'
  | 'fund_transfer'
  | 'transfer_action'
  | 'return_transaction'
  | 'reverse_return'
  | 'mark_sale_paid'
  | 'approve_sale'
  | 'void_sale'
  | 'purchase_order'
  | 'po_receive'
  | 'po_void'
  | 'stock_adjustment'
  | 'stock_transfer'
  | 'attendance_in'
  | 'attendance_out'
  | 'attendance_request'
  | 'audit_log';

export type SyncOperationStep =
  | {
      kind: 'set';
      collection: string;
      docId: string;
      data: Record<string, any>;
      merge?: boolean;
    }
  | {
      kind: 'update';
      collection: string;
      docId: string;
      data: Record<string, any>;
    }
  | {
      kind: 'delete';
      collection: string;
      docId: string;
    };

export type QueuedItemStatus = 'pending' | 'syncing' | 'error';

export interface QueuedTransaction {
  id: string;
  txType: SyncQueueTxType;
  mode: 'batch' | 'live_action';
  title: string;
  summary: string;
  amount?: number;
  locationId?: string | null;
  locationName?: string | null;
  createdBy?: string | null;
  createdByName?: string | null;
  createdAt: string; // ISO
  status: QueuedItemStatus;
  attempts: number;
  lastError?: string | null;
  lastAttemptAt?: string | null;
  // For mode === 'batch' (0 Firestore reads on replay!)
  steps?: SyncOperationStep[];
  // For mode === 'live_action' (requires live server reads before writing)
  actionPayload?: Record<string, any>;
}

// Serializable FieldValue markers so batch steps survive IndexedDB round-trips
export const fsIncrement = (value: number) => ({ __fsOp: 'increment' as const, value });
export const fsArrayUnion = (...items: any[]) => ({ __fsOp: 'arrayUnion' as const, items });
export const fsServerTimestamp = () => ({ __fsOp: 'serverTimestamp' as const });
export const fsDeleteField = () => ({ __fsOp: 'deleteField' as const });

const DB_NAME = 'agos_sync_queue_v1';
const DB_VERSION = 1;
const STORE_QUEUE = 'queue';
const DB_STATUS_STORAGE_KEY = 'agos_db_upload_status_v1';

export type DbUploadStatusState = 'ok' | 'quota' | 'offline';

export interface DbUploadStatus {
  state: DbUploadStatusState;
  updatedAt: string | null;
  message: string | null;
  readQuotaHitAt?: string | null;
}

const memoryQueue = new Map<string, QueuedTransaction>();
let dbPromise: Promise<IDBDatabase | null> | null = null;
let isSyncingQueue = false;
let monitorStarted = false;
const listeners = new Set<(items: QueuedTransaction[], syncing: boolean) => void>();
const statusListeners = new Set<(status: DbUploadStatus) => void>();

function getPacificDateKey(isoOrDate?: string | Date | null): string {
  const d = isoOrDate ? new Date(isoOrDate) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

function loadPersistedDbStatus(): DbUploadStatus {
  if (typeof window === 'undefined') {
    return { state: 'ok', updatedAt: null, message: null, readQuotaHitAt: null };
  }
  try {
    const raw = window.localStorage.getItem(DB_STATUS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as DbUploadStatus;
      if (parsed && (parsed.state === 'ok' || parsed.state === 'quota' || parsed.state === 'offline')) {
        // Automatically clear previous Pacific day's read-quota bypass after daily quota reset
        if (parsed.readQuotaHitAt && getPacificDateKey(parsed.readQuotaHitAt) !== getPacificDateKey()) {
          return {
            state: 'ok',
            updatedAt: new Date().toISOString(),
            message: null,
            readQuotaHitAt: null,
          };
        }
        return parsed;
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return { state: 'ok', updatedAt: null, message: null, readQuotaHitAt: null };
}

let currentDbStatus: DbUploadStatus = loadPersistedDbStatus();

function persistAndEmitDbStatus(next: DbUploadStatus): void {
  currentDbStatus = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(DB_STATUS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage write errors
    }
  }
  for (const fn of statusListeners) {
    try {
      fn(getDbUploadStatus());
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function getDbUploadStatus(): DbUploadStatus {
  // Auto-reset read quota bypass when a new Pacific day begins
  if (
    currentDbStatus.readQuotaHitAt &&
    getPacificDateKey(currentDbStatus.readQuotaHitAt) !== getPacificDateKey()
  ) {
    currentDbStatus = {
      state: 'ok',
      updatedAt: new Date().toISOString(),
      message: null,
      readQuotaHitAt: null,
    };
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(DB_STATUS_STORAGE_KEY, JSON.stringify(currentDbStatus));
      } catch {
        // Ignore storage write errors
      }
    }
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      state: 'offline',
      updatedAt: currentDbStatus.updatedAt,
      message: 'Device is offline. New entries will be saved locally.',
      readQuotaHitAt: currentDbStatus.readQuotaHitAt || null,
    };
  }
  return currentDbStatus;
}

export function isReadQuotaLimitActive(): boolean {
  const status = getDbUploadStatus();
  if (!status.readQuotaHitAt) return false;
  return getPacificDateKey(status.readQuotaHitAt) === getPacificDateKey();
}

export function markReadQuotaHit(message?: string): void {
  const nowIso = new Date().toISOString();
  persistAndEmitDbStatus({
    state: 'quota',
    updatedAt: nowIso,
    readQuotaHitAt: nowIso,
    message:
      message ||
      'Daily read threshold reached. Live reads are paused — checkouts save using write-only mode.',
  });
}

export function clearReadQuotaLimit(): void {
  persistAndEmitDbStatus({
    state: 'ok',
    updatedAt: new Date().toISOString(),
    readQuotaHitAt: null,
    message: null,
  });
}

export function markDbQuotaHit(message?: string): void {
  const nowIso = new Date().toISOString();
  persistAndEmitDbStatus({
    state: 'quota',
    updatedAt: nowIso,
    readQuotaHitAt: currentDbStatus.readQuotaHitAt || null,
    message:
      message ||
      'Database daily limit reached. New entries are saved locally until you upload them.',
  });
}

export function markDbHealthy(): void {
  persistAndEmitDbStatus({
    state: 'ok',
    updatedAt: new Date().toISOString(),
    readQuotaHitAt: null,
    message: null,
  });
}

export function subscribeDbUploadStatus(
  listener: (status: DbUploadStatus) => void
): () => void {
  statusListeners.add(listener);
  listener(getDbUploadStatus());
  return () => {
    statusListeners.delete(listener);
  };
}

// Optional live-action handlers registered by pages/lib modules
type LiveActionHandler = (payload: Record<string, any>) => Promise<void>;
const liveActionHandlers = new Map<string, LiveActionHandler>();

export function registerLiveActionHandler(txType: SyncQueueTxType, handler: LiveActionHandler): void {
  liveActionHandlers.set(txType, handler);
}

// Shared error classifier for quota exhaustion & offline/network failures
export function isQuotaOrNetworkError(err: any): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  if (!err) return false;
  const code = String(err?.code || '').toLowerCase();
  const message = String(err?.message || err || '').toLowerCase();

  if (
    code === 'resource-exhausted' ||
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'failed-precondition' ||
    code === 'network-request-failed'
  ) {
    // Distinguish genuine Firestore missing-index errors from offline/quota errors
    if (code === 'failed-precondition' && message.includes('requires an index')) {
      return false;
    }
    return true;
  }

  return (
    message.includes('resource-exhausted') ||
    message.includes('quota exceeded') ||
    message.includes('free daily read') ||
    message.includes('free daily write') ||
    message.includes('client is offline') ||
    message.includes('failed to get document because the client is offline') ||
    message.includes('network error') ||
    message.includes('unavailable') ||
    message.includes('could not reach cloud firestore')
  );
}

export function isQuotaError(err: any): boolean {
  if (!err) return false;
  const code = String(err?.code || '').toLowerCase();
  const message = String(err?.message || err || '').toLowerCase();
  return (
    code === 'resource-exhausted' ||
    message.includes('resource-exhausted') ||
    message.includes('quota exceeded') ||
    message.includes('free daily read') ||
    message.includes('free daily write')
  );
}

export function isReadQuotaError(err: any): boolean {
  if (!err) return false;
  const code = String(err?.code || '').toLowerCase();
  const message = String(err?.message || err || '').toLowerCase();
  // Do not trip read bypass if the error explicitly names write-only quota
  if (message.includes('free daily write') && !message.includes('free daily read')) {
    return false;
  }
  return (
    code === 'resource-exhausted' ||
    message.includes('resource-exhausted') ||
    message.includes('quota exceeded') ||
    message.includes('free daily read')
  );
}

export function formatTxTypeLabel(txType: SyncQueueTxType): string {
  switch (txType) {
    case 'pos_sale':
      return 'POS Checkout';
    case 'expense':
      return 'Expense';
    case 'finance_transaction':
      return 'Finance Entry';
    case 'fund_transfer':
      return 'Fund Transfer';
    case 'transfer_action':
      return 'Transfer Update';
    case 'return_transaction':
      return 'Return / Refund';
    case 'reverse_return':
      return 'Reverse Return';
    case 'mark_sale_paid':
      return 'Mark Sale Paid';
    case 'approve_sale':
      return 'Sale Approval';
    case 'void_sale':
      return 'Void Sale';
    case 'purchase_order':
      return 'Purchase Order';
    case 'po_receive':
      return 'Receive PO';
    case 'po_void':
      return 'Void / Cancel PO';
    case 'stock_adjustment':
      return 'Stock Adjustment';
    case 'stock_transfer':
      return 'Stock Transfer';
    case 'attendance_in':
      return 'Clock In';
    case 'attendance_out':
      return 'Clock Out';
    case 'attendance_request':
      return 'Attendance Request';
    case 'audit_log':
      return 'Audit Log';
    default:
      return 'Transaction';
  }
}

export function generateFirestoreDocId(collectionName: string): string {
  return doc(collection(db, collectionName)).id;
}

function openQueueDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const idb = request.result;
        if (!idb.objectStoreNames.contains(STORE_QUEUE)) {
          const store = idb.createObjectStore(STORE_QUEUE, { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        console.warn('syncQueue: IndexedDB open failed, using memory fallback.');
        resolve(null);
      };
      request.onblocked = () => {
        console.warn('syncQueue: IndexedDB open blocked, using memory fallback.');
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

// Lossless encoding for IndexedDB (preserves Timestamp, Date, and __fsOp markers)
function encodeValue(val: any): any {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (val instanceof Timestamp) {
    return { __fsTs: true, seconds: val.seconds, nanoseconds: val.nanoseconds };
  }
  if (typeof val === 'object') {
    if (val.__fsOp) {
      if (val.__fsOp === 'arrayUnion' && Array.isArray(val.items)) {
        return { __fsOp: 'arrayUnion', items: val.items.map(encodeValue) };
      }
      return { ...val };
    }
    if (typeof val.toMillis === 'function' && typeof val.seconds === 'number') {
      return { __fsTs: true, seconds: val.seconds, nanoseconds: val.nanoseconds || 0 };
    }
    if (val instanceof Date) {
      return { __jsDate: true, ms: val.getTime() };
    }
    if (Array.isArray(val)) {
      return val.map(encodeValue).filter((v) => v !== undefined);
    }
    if (
      typeof val.seconds === 'number' &&
      typeof val.nanoseconds === 'number' &&
      Object.keys(val).length === 2
    ) {
      return { __fsTs: true, seconds: val.seconds, nanoseconds: val.nanoseconds };
    }
    const out: Record<string, any> = {};
    for (const k of Object.keys(val)) {
      const encoded = encodeValue(val[k]);
      if (encoded !== undefined) {
        out[k] = encoded;
      }
    }
    return out;
  }
  return val;
}

// Decode back to live Firestore values / FieldValues for writeBatch execution
function decodeForFirestore(val: any): any {
  if (val === null || val === undefined) return val;
  if (val instanceof Timestamp) return val;
  if (val instanceof Date) return val;
  if (Array.isArray(val)) {
    return val.map(decodeForFirestore);
  }
  if (typeof val === 'object') {
    if (val.__fsOp === 'increment') {
      return increment(Number(val.value || 0));
    }
    if (val.__fsOp === 'arrayUnion') {
      return arrayUnion(...(Array.isArray(val.items) ? val.items.map(decodeForFirestore) : []));
    }
    if (val.__fsOp === 'serverTimestamp') {
      return serverTimestamp();
    }
    if (val.__fsOp === 'deleteField') {
      return deleteField();
    }
    if (val.__fsTs === true && typeof val.seconds === 'number') {
      return new Timestamp(val.seconds, typeof val.nanoseconds === 'number' ? val.nanoseconds : 0);
    }
    if (val.__jsDate === true && typeof val.ms === 'number') {
      return new Date(val.ms);
    }
    // Preserve live Timestamp-like instances (e.g., when called directly by zero-read batch)
    if (typeof val.toMillis === 'function' && typeof val.seconds === 'number') {
      return new Timestamp(val.seconds, typeof val.nanoseconds === 'number' ? val.nanoseconds : 0);
    }
    if (
      typeof val.seconds === 'number' &&
      typeof val.nanoseconds === 'number' &&
      Object.keys(val).length === 2
    ) {
      return new Timestamp(val.seconds, val.nanoseconds);
    }
    const out: Record<string, any> = {};
    for (const k of Object.keys(val)) {
      out[k] = decodeForFirestore(val[k]);
    }
    return out;
  }
  return val;
}

// Decode keeping plain JS types & Timestamps (for passing to live_action handlers)
function decodePlain(val: any): any {
  if (val === null || val === undefined) return val;
  if (val instanceof Timestamp) return val;
  if (val instanceof Date) return val;
  if (Array.isArray(val)) {
    return val.map(decodePlain);
  }
  if (typeof val === 'object') {
    if (val.__fsTs === true && typeof val.seconds === 'number') {
      return new Timestamp(val.seconds, typeof val.nanoseconds === 'number' ? val.nanoseconds : 0);
    }
    if (val.__jsDate === true && typeof val.ms === 'number') {
      return new Date(val.ms);
    }
    if (typeof val.toMillis === 'function' && typeof val.seconds === 'number') {
      return new Timestamp(val.seconds, typeof val.nanoseconds === 'number' ? val.nanoseconds : 0);
    }
    if (
      typeof val.seconds === 'number' &&
      typeof val.nanoseconds === 'number' &&
      Object.keys(val).length === 2
    ) {
      return new Timestamp(val.seconds, val.nanoseconds);
    }
    const out: Record<string, any> = {};
    for (const k of Object.keys(val)) {
      out[k] = decodePlain(val[k]);
    }
    return out;
  }
  return val;
}

export async function getQueuedTransactions(): Promise<QueuedTransaction[]> {
  const idb = await openQueueDb();
  if (!idb) {
    return Array.from(memoryQueue.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(STORE_QUEUE, 'readonly');
      const req = tx.objectStore(STORE_QUEUE).getAll();
      req.onsuccess = () => {
        const rows = (req.result || []) as QueuedTransaction[];
        rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        resolve(rows);
      };
      req.onerror = () => resolve(Array.from(memoryQueue.values()));
    } catch {
      resolve(Array.from(memoryQueue.values()));
    }
  });
}

async function putQueueItem(item: QueuedTransaction): Promise<void> {
  const encoded: QueuedTransaction = {
    ...item,
    steps: item.steps ? (encodeValue(item.steps) as SyncOperationStep[]) : undefined,
    actionPayload: item.actionPayload ? (encodeValue(item.actionPayload) as Record<string, any>) : undefined,
  };
  memoryQueue.set(encoded.id, encoded);

  const idb = await openQueueDb();
  if (idb) {
    await new Promise<void>((resolve) => {
      try {
        const tx = idb.transaction(STORE_QUEUE, 'readwrite');
        tx.objectStore(STORE_QUEUE).put(encoded);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}

export async function removeQueuedTransaction(id: string): Promise<void> {
  memoryQueue.delete(id);
  const idb = await openQueueDb();
  if (idb) {
    await new Promise<void>((resolve) => {
      try {
        const tx = idb.transaction(STORE_QUEUE, 'readwrite');
        tx.objectStore(STORE_QUEUE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }
  await notifyListeners();
}

async function notifyListeners(): Promise<void> {
  const items = await getQueuedTransactions();
  for (const fn of listeners) {
    try {
      fn(items, isSyncingQueue);
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeSyncQueue(
  listener: (items: QueuedTransaction[], syncing: boolean) => void
): () => void {
  listeners.add(listener);
  // Immediately emit current state
  getQueuedTransactions().then((items) => {
    if (listeners.has(listener)) {
      listener(items, isSyncingQueue);
    }
  });
  return () => {
    listeners.delete(listener);
  };
}

export interface EnqueueInput {
  id?: string;
  txType: SyncQueueTxType;
  mode?: 'batch' | 'live_action';
  title: string;
  summary: string;
  amount?: number;
  locationId?: string | null;
  locationName?: string | null;
  createdBy?: string | null;
  createdByName?: string | null;
  steps?: SyncOperationStep[];
  actionPayload?: Record<string, any>;
  lastError?: string | null;
}

export async function enqueueTransaction(input: EnqueueInput): Promise<QueuedTransaction> {
  const id = input.id || `q_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const item: QueuedTransaction = {
    id,
    txType: input.txType,
    mode: input.mode || (input.steps ? 'batch' : 'live_action'),
    title: input.title,
    summary: input.summary,
    amount: input.amount,
    locationId: input.locationId || null,
    locationName: input.locationName || null,
    createdBy: input.createdBy || null,
    createdByName: input.createdByName || null,
    createdAt: new Date().toISOString(),
    status: 'pending',
    attempts: 0,
    lastError: input.lastError || null,
    lastAttemptAt: null,
    steps: input.steps,
    actionPayload: input.actionPayload,
  };

  await putQueueItem(item);
  // Flip the red indicator light on whenever an entry is queued due to quota exhaustion
  if (item.lastError && item.lastError.toLowerCase().includes('limit')) {
    markDbQuotaHit('Database daily limit reached. New entries are saved locally until you upload them.');
  }
  await notifyListeners();
  return item;
}

export async function executeBatchSteps(steps: SyncOperationStep[]): Promise<void> {
  if (!steps || steps.length === 0) return;

  // Firestore writeBatch limit is 500 ops; chunk safely at 450
  const CHUNK_SIZE = 450;
  for (let i = 0; i < steps.length; i += CHUNK_SIZE) {
    const chunk = steps.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const step of chunk) {
      const ref = doc(db, step.collection, step.docId);
      if (step.kind === 'set') {
        const decoded = decodeForFirestore(step.data);
        if (step.merge) {
          batch.set(ref, decoded, { merge: true });
        } else {
          batch.set(ref, decoded);
        }
      } else if (step.kind === 'update') {
        const decoded = decodeForFirestore(step.data);
        batch.update(ref, decoded);
      } else if (step.kind === 'delete') {
        batch.delete(ref);
      }
    }
    await batch.commit();
  }
}

export type UniformWriteOutcome = 'live_reads' | 'zero_read_write' | 'queued';

/**
 * Uniform database write runner across all transaction pages:
 * 1. If the daily read threshold has NOT been hit and `runWithReads` is provided,
 *    attempts the authoritative read-checked write.
 * 2. If `runWithReads` hits the read threshold (or read-free mode is already active),
 *    automatically stops issuing reads and executes `buildZeroReadSteps()` via
 *    writeBatch directly against Firestore (still succeeds while write quota remains).
 * 3. Queues locally in IndexedDB ONLY when the write itself fails (write threshold
 *    reached or device is offline).
 */
export async function executeUniformWrite<T = void>(params: {
  runWithReads?: () => Promise<T>;
  buildZeroReadSteps: () => SyncOperationStep[];
  queueMeta: Omit<EnqueueInput, 'mode' | 'steps' | 'lastError'>;
}): Promise<{
  outcome: UniformWriteOutcome;
  result?: T;
  steps?: SyncOperationStep[];
}> {
  const { runWithReads, buildZeroReadSteps, queueMeta } = params;
  let useZeroRead = !runWithReads || isReadQuotaLimitActive();

  const enqueueWriteOnly = async (err: any, steps: SyncOperationStep[]) => {
    await enqueueTransaction({
      ...queueMeta,
      mode: 'batch',
      steps,
      lastError: isQuotaError(err)
        ? 'Write limit reached. Saved locally for manual upload.'
        : 'Saved while offline. Upload manually when reconnected.',
    });
  };

  if (!useZeroRead && runWithReads) {
    try {
      const result = await runWithReads();
      return { outcome: 'live_reads', result };
    } catch (err: any) {
      if (isReadQuotaError(err)) {
        markReadQuotaHit(
          'Daily read threshold reached. Live reads are paused — saving using write-only mode.'
        );
        useZeroRead = true;
      } else if (isQuotaOrNetworkError(err)) {
        const steps = buildZeroReadSteps();
        await enqueueWriteOnly(err, steps);
        return { outcome: 'queued', steps };
      } else {
        throw err;
      }
    }
  }

  const steps = buildZeroReadSteps();
  try {
    await executeBatchSteps(steps);
    return { outcome: 'zero_read_write', steps };
  } catch (writeErr: any) {
    if (!isQuotaOrNetworkError(writeErr)) {
      throw writeErr;
    }
    await enqueueWriteOnly(writeErr, steps);
    return { outcome: 'queued', steps };
  }
}

// Built-in live action handler for transfer reversal / deletion (reads strictly before writes)
async function executeBuiltInTransferAction(payload: Record<string, any>): Promise<void> {
  const { targetId, mode, profileId, profileName } = payload;
  await runTransaction(db, async (transaction) => {
    const transRef = doc(db, 'financialTransactions', targetId);
    const transSnap = await transaction.get(transRef);
    if (!transSnap.exists()) {
      return; // Already deleted
    }
    const txData = transSnap.data() as any;
    const alreadyReversed = txData.status === 'reversed';
    const amount = Number(txData.amount || 0);
    const srcId = txData.accountId;
    const dstId = txData.toAccountId;

    if (mode === 'reverse' && alreadyReversed) {
      return; // Already reversed (idempotent)
    }

    if (mode === 'delete' && alreadyReversed) {
      transaction.delete(transRef);
      return;
    }

    if (!srcId || !dstId) {
      throw new Error('Transfer record is missing source or destination account.');
    }

    const sourceRef = doc(db, 'accounts', srcId);
    const destRef = doc(db, 'accounts', dstId);
    const sourceSnap = await transaction.get(sourceRef);
    const destSnap = await transaction.get(destRef);

    if (!sourceSnap.exists() || !destSnap.exists()) {
      throw new Error('One or both linked accounts no longer exist.');
    }

    const sourceData = sourceSnap.data() as any;
    const destData = destSnap.data() as any;
    const now = Timestamp.now();

    transaction.update(sourceRef, {
      balance: Number(sourceData.balance || 0) + amount,
      lastUpdated: now,
    });
    transaction.update(destRef, {
      balance: Number(destData.balance || 0) - amount,
      lastUpdated: now,
    });

    if (mode === 'reverse') {
      transaction.update(transRef, {
        status: 'reversed',
        reversedAt: now,
        reversedBy: profileId || 'anonymous',
        reversedByName: profileName || 'Admin',
      });
    } else {
      transaction.delete(transRef);
    }
  });
}

// Built-in live action handler for PO void/cancel (reads current PO status first so it never double-reverses)
async function executeBuiltInPoVoid(payload: Record<string, any>): Promise<void> {
  const { poId, profileId, profileName, locationName } = payload;
  const poRef = doc(db, 'purchaseOrders', poId);
  const poSnap = await getDoc(poRef);
  if (!poSnap.exists()) return;

  const po = { id: poSnap.id, ...poSnap.data() } as any;
  if (po.status === 'cancelled') return; // Already voided/cancelled

  const batch = writeBatch(db);
  if (po.status === 'received') {
    for (const item of po.items || []) {
      const productRef = doc(db, 'products', item.productId);
      batch.update(productRef, {
        stock: increment(-Number(item.quantity || 0)),
        [`stocks.${po.locationId}`]: increment(-Number(item.quantity || 0)),
      });
    }

    if (po.isSplitPayment && Array.isArray(po.paymentSplits)) {
      for (const split of po.paymentSplits) {
        const accountRef = doc(db, 'accounts', split.methodId);
        batch.update(accountRef, {
          balance: increment(Number(split.amount || 0)),
          lastUpdated: Timestamp.now(),
        });
        const txRef = doc(collection(db, 'financialTransactions'));
        batch.set(txRef, {
          amount: Number(split.amount || 0),
          type: 'income',
          accountId: split.methodId,
          accountName: split.methodName || 'Account',
          locationId: po.locationId || null,
          locationName: locationName || null,
          category: 'Supplies',
          description: `Voided Stock Purchase (Split): PO #${po.poNumber}`,
          timestamp: Timestamp.now(),
          createdBy: profileId || 'anonymous',
          createdByName: profileName || 'Staff',
        });
      }
    } else if (po.paymentAccountId) {
      const accountRef = doc(db, 'accounts', po.paymentAccountId);
      batch.update(accountRef, {
        balance: increment(Number(po.totalAmount || 0)),
        lastUpdated: Timestamp.now(),
      });
      const txRef = doc(collection(db, 'financialTransactions'));
      batch.set(txRef, {
        amount: Number(po.totalAmount || 0),
        type: 'income',
        accountId: po.paymentAccountId,
        accountName: 'Account',
        locationId: po.locationId || null,
        locationName: locationName || null,
        category: 'Supplies',
        description: `Voided Stock Purchase: PO #${po.poNumber}`,
        timestamp: Timestamp.now(),
        createdBy: profileId || 'anonymous',
        createdByName: profileName || 'Staff',
      });
    }
  }

  batch.update(poRef, {
    status: 'cancelled',
    updatedAt: Timestamp.now(),
  });
  await batch.commit();
}

// Built-in live action handler for Return reversal (reads live return & sale docs first)
async function executeBuiltInReverseReturn(payload: Record<string, any>): Promise<void> {
  const { returnId, reverseAccountId, reverseAccountName, locationName, profileId, profileName } = payload;
  const returnRef = doc(db, 'returnTransactions', returnId);
  const returnSnap = await getDoc(returnRef);
  if (!returnSnap.exists()) return;
  const retData = { id: returnSnap.id, ...returnSnap.data() } as any;
  if (retData.status === 'voided') return;

  const batch = writeBatch(db);
  if ((retData.totalRefund || 0) > 0 && reverseAccountId) {
    const accRef = doc(db, 'accounts', reverseAccountId);
    batch.set(
      accRef,
      { balance: increment(Number(retData.totalRefund || 0)), lastUpdated: Timestamp.now() },
      { merge: true }
    );
    const txRef = doc(collection(db, 'financialTransactions'));
    batch.set(txRef, {
      amount: Number(retData.totalRefund || 0),
      type: 'income',
      accountId: reverseAccountId,
      accountName: reverseAccountName || 'Account',
      locationId: retData.locationId || null,
      locationName: locationName || null,
      category: 'Sales',
      description: `Reverse Return: Cancelled refund from Return #${String(retData.id || '').substring(0, 8)}`,
      timestamp: Timestamp.now(),
      createdBy: profileId || 'anonymous',
      createdByName: profileName || 'Staff',
    });
  }

  for (const item of retData.items || []) {
    const prodId = item.productId || item.id;
    if (item.restock && prodId) {
      const prodRef = doc(db, 'products', prodId);
      const stockUpdates: Record<string, any> = {
        stock: increment(-Number(item.quantity || 0)),
        updatedAt: Timestamp.now(),
      };
      if (retData.locationId) {
        stockUpdates[`stocks.${retData.locationId}`] = increment(-Number(item.quantity || 0));
      }
      batch.update(prodRef, stockUpdates);
    }
  }

  const saleRef = doc(db, 'sales', retData.originalSaleId);
  const saleSnap = await getDoc(saleRef);
  if (saleSnap.exists()) {
    const saleData = saleSnap.data() as any;
    const updatedItems = (saleData.items || []).map((item: any) => {
      const returnedItem = (retData.items || []).find(
        (i: any) => (i.productId || i.id) === (item.productId || item.id)
      );
      if (returnedItem) {
        const currentReturned = Number(item.returnedQuantity || 0);
        return {
          ...item,
          returnedQuantity: Math.max(0, currentReturned - Number(returnedItem.quantity || 0)),
        };
      }
      return item;
    });
    const hasAnyReturnsLeft = updatedItems.some((i: any) => (i.returnedQuantity || 0) > 0);
    batch.update(saleRef, {
      items: updatedItems,
      status: hasAnyReturnsLeft ? 'partially_returned' : 'completed',
      updatedAt: Timestamp.now(),
    });
  } else {
    batch.update(saleRef, { status: 'completed', updatedAt: Timestamp.now() });
  }

  batch.update(returnRef, { status: 'voided', updatedAt: Timestamp.now() });
  await batch.commit();
}

// Built-in live action handler for Void Sale (runs authoritativeVoidSale via dynamic import to avoid cycles)
async function executeBuiltInVoidSale(payload: Record<string, any>): Promise<void> {
  const { authoritativeVoidSale } = await import('./inventory');
  await authoritativeVoidSale({
    saleToVoid: payload.saleToVoid,
    voidAccountId: payload.voidAccountId,
    profile: payload.profile || null,
    locations: payload.locations || [],
    accounts: payload.accounts || [],
  });
}

async function executeQueuedItem(item: QueuedTransaction): Promise<void> {
  if (item.mode === 'batch') {
    await executeBatchSteps(item.steps || []);
    return;
  }

  const plainPayload = decodePlain(item.actionPayload || {});
  const customHandler = liveActionHandlers.get(item.txType);
  if (customHandler) {
    await customHandler(plainPayload);
    return;
  }

  if (item.txType === 'transfer_action') {
    await executeBuiltInTransferAction(plainPayload);
    return;
  }
  if (item.txType === 'po_void') {
    await executeBuiltInPoVoid(plainPayload);
    return;
  }
  if (item.txType === 'reverse_return') {
    await executeBuiltInReverseReturn(plainPayload);
    return;
  }
  if (item.txType === 'void_sale') {
    await executeBuiltInVoidSale(plainPayload);
    return;
  }

  throw new Error(`No sync handler available for "${formatTxTypeLabel(item.txType)}".`);
}

export async function syncSingleQueuedItem(
  id: string,
  options: { silent?: boolean } = {}
): Promise<{ success: boolean; error?: string }> {
  const items = await getQueuedTransactions();
  const target = items.find((i) => i.id === id);
  if (!target) return { success: false, error: 'Item not found in queue.' };

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const msg = 'Device is offline. Will sync once reconnected.';
    if (!options.silent) toast.warning(msg);
    return { success: false, error: msg };
  }

  await putQueueItem({
    ...target,
    status: 'syncing',
    attempts: target.attempts + 1,
    lastAttemptAt: new Date().toISOString(),
  });
  await notifyListeners();

  try {
    await executeQueuedItem(target);
    await removeQueuedTransaction(target.id);
    // Only clear read-quota bypass if a live_action succeeded (proving reads work again)
    // or if no read-quota bypass is active for today.
    if (target.mode === 'live_action' || !isReadQuotaLimitActive()) {
      markDbHealthy();
    }
    if (!options.silent) {
      toast.success(`Uploaded & cleared locally: ${target.title}`);
    }
    return { success: true };
  } catch (err: any) {
    const errMsg = err?.message || String(err);
    const quotaHit = isQuotaError(err);
    if (quotaHit) {
      markDbQuotaHit('Database daily limit is still reached. Data remains safely saved on this device.');
    }
    await putQueueItem({
      ...target,
      status: 'error',
      attempts: target.attempts + 1,
      lastAttemptAt: new Date().toISOString(),
      lastError: quotaHit
        ? 'Database daily limit still active. Click Upload once quota resets.'
        : errMsg,
    });
    await notifyListeners();
    if (!options.silent) {
      toast.error(
        quotaHit
          ? 'Database limit still reached — item remains safely saved on this device.'
          : `Upload failed: ${errMsg}`
      );
    }
    return { success: false, error: errMsg };
  }
}

export async function processSyncQueue(
  options: { manual?: boolean } = {}
): Promise<{ synced: number; failed: number; pausedForQuota: boolean }> {
  if (isSyncingQueue) {
    return { synced: 0, failed: 0, pausedForQuota: false };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    if (options.manual) {
      toast.warning('You are currently offline. Please reconnect before uploading.');
    }
    return { synced: 0, failed: 0, pausedForQuota: false };
  }

  const items = await getQueuedTransactions();
  if (items.length === 0) {
    if (options.manual) {
      toast.info('No pending local transactions to upload.');
    }
    return { synced: 0, failed: 0, pausedForQuota: false };
  }

  isSyncingQueue = true;
  await notifyListeners();

  let synced = 0;
  let syncedLiveAction = false;
  let failed = 0;
  let pausedForQuota = false;

  try {
    for (const item of items) {
      await putQueueItem({
        ...item,
        status: 'syncing',
        attempts: item.attempts + 1,
        lastAttemptAt: new Date().toISOString(),
      });
      await notifyListeners();

      try {
        await executeQueuedItem(item);
        // Automatically delete from local storage once successfully uploaded
        await removeQueuedTransaction(item.id);
        synced += 1;
        if (item.mode === 'live_action') {
          syncedLiveAction = true;
        }
      } catch (err: any) {
        failed += 1;
        const quotaHit = isQuotaError(err);
        const offlineHit = isQuotaOrNetworkError(err);
        if (quotaHit) {
          markDbQuotaHit('Database daily limit is still reached. Data remains safely saved on this device.');
        }
        await putQueueItem({
          ...item,
          status: 'error',
          attempts: item.attempts + 1,
          lastAttemptAt: new Date().toISOString(),
          lastError: quotaHit
            ? 'Database daily limit still active. Try uploading again once quota resets.'
            : err?.message || String(err),
        });
        await notifyListeners();

        // Stop immediately if quota is exhausted or connection dropped
        if (quotaHit || offlineHit) {
          pausedForQuota = quotaHit;
          break;
        }
      }
    }
  } finally {
    isSyncingQueue = false;
    await notifyListeners();
  }

  if (synced > 0 && failed === 0) {
    if (syncedLiveAction || !isReadQuotaLimitActive()) {
      markDbHealthy();
    }
    toast.success(
      `Uploaded ${synced} transaction${synced === 1 ? '' : 's'} and cleared from local storage.`
    );
  } else if (synced > 0 && failed > 0) {
    toast.warning(
      `Uploaded ${synced} item${synced === 1 ? '' : 's'} (${failed} still waiting locally).`
    );
  } else if (options.manual && pausedForQuota) {
    toast.warning('Database limit is still reached. Your data remains safely saved on this device.');
  } else if (options.manual && failed > 0) {
    toast.error(`${failed} queued transaction${failed === 1 ? '' : 's'} could not upload yet.`);
  }

  return { synced, failed, pausedForQuota };
}

/**
 * Manual-upload mode: tracks online/offline status changes for the UI indicator light
 * without automatically uploading queued transactions in the background.
 */
export function startSyncQueueMonitor(): () => void {
  if (typeof window === 'undefined' || monitorStarted) {
    return () => {};
  }
  monitorStarted = true;

  const emitStatus = () => {
    for (const fn of statusListeners) {
      try {
        fn(getDbUploadStatus());
      } catch {
        // Ignore subscriber errors
      }
    }
  };

  window.addEventListener('online', emitStatus);
  window.addEventListener('offline', emitStatus);

  return () => {
    window.removeEventListener('online', emitStatus);
    window.removeEventListener('offline', emitStatus);
    monitorStarted = false;
  };
}

const DEVICE_ID_STORAGE_KEY = 'agos_device_id_v1';
const LAST_BEACON_SIG_KEY = 'agos_last_beacon_sig_v1';
let cachedDeviceId: string | null = null;

export function getLocalDeviceId(): string {
  if (cachedDeviceId) return cachedDeviceId;
  if (typeof window === 'undefined') return 'device_ssr';
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing) {
      cachedDeviceId = existing;
      return existing;
    }
    const generated = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, generated);
    cachedDeviceId = generated;
    return generated;
  } catch {
    cachedDeviceId = `dev_mem_${Math.random().toString(36).slice(2, 8)}`;
    return cachedDeviceId;
  }
}

/**
 * Publishes a tiny, zero-read summary of this device's pending local queue onto `users/{uid}`
 * so Admins on other devices can see which user & branch have un-uploaded data.
 *
 * Strictly deduplicated — sends 0 writes when queue is empty and no beacon was previously sent.
 * Fails silently if the device is offline or write quota is also exhausted.
 */
export async function publishPendingSyncBeacon(params: {
  uid?: string | null;
  userName?: string | null;
  fallbackBranchName?: string | null;
  items: QueuedTransaction[];
}): Promise<void> {
  const { uid, userName, fallbackBranchName, items } = params;
  if (!uid) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const deviceId = getLocalDeviceId();
  const count = items.length;
  const totalAmount = items.reduce((sum, i) => sum + (Number(i.amount) || 0), 0);
  const branchSet = new Set<string>();
  items.forEach((i) => {
    if (i.locationName) branchSet.add(i.locationName);
  });
  if (count > 0 && branchSet.size === 0 && fallbackBranchName) {
    branchSet.add(fallbackBranchName);
  }
  const branchNames = Array.from(branchSet).sort();
  const hasQuotaErr = items.some((i) => (i.lastError || '').toLowerCase().includes('limit'));
  const reason = hasQuotaErr
    ? 'Database daily limit reached'
    : 'Saved offline / waiting to upload';

  const nextSig = `${uid}|${count}|${totalAmount.toFixed(2)}|${branchNames.join(',')}|${reason}`;
  let prevSig = '';
  try {
    prevSig = window.localStorage.getItem(LAST_BEACON_SIG_KEY) || '';
  } catch {
    prevSig = '';
  }

  // Skip completely when unchanged, or when queue is empty and no beacon was active
  if (prevSig === nextSig) return;
  if (count === 0 && !prevSig) return;
  if (count === 0 && prevSig.startsWith(`${uid}|0|`)) return;

  try {
    if (count > 0) {
      await setDoc(
        doc(db, 'users', uid),
        {
          hasPendingSync: true,
          pendingSyncDevices: {
            [deviceId]: {
              count,
              totalAmount,
              branchNames,
              userName: userName || 'Staff',
              reason,
              updatedAt: new Date().toISOString(),
            },
          },
        },
        { merge: true }
      );
    } else {
      await setDoc(
        doc(db, 'users', uid),
        {
          hasPendingSync: false,
          pendingSyncDevices: {
            [deviceId]: deleteField(),
          },
        },
        { merge: true }
      );
    }

    try {
      if (count > 0) {
        window.localStorage.setItem(LAST_BEACON_SIG_KEY, nextSig);
      } else {
        window.localStorage.removeItem(LAST_BEACON_SIG_KEY);
      }
    } catch {
      // Ignore storage errors
    }
  } catch {
    // Expected when offline or write quota is also exhausted — will retry on next queue change/reconnect
  }
}

