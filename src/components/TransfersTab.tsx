import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useSettings } from '../contexts/SettingsContext';
import { useAuth } from '../contexts/AuthContext';
import { format } from 'date-fns';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { DateRangeQueryGuardrail } from '@/components/DateRangeQueryGuardrail';
import { DataTablePagination } from '@/components/DataTablePagination';
import {
  ArrowLeftRight,
  Search,
  RotateCcw,
  Trash2,
  AlertTriangle,
  Loader2,
  X,
} from 'lucide-react';
import { db } from '@/lib/firebase';
import {
  collection,
  doc,
  Timestamp,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  getCountFromServer,
  runTransaction,
} from 'firebase/firestore';
import { logAction } from '@/lib/audit';
import { toast } from 'sonner';
import { FinancialAccount, Transaction } from '@/types';
import { cn } from '@/lib/utils';
import {
  buildReportCacheKey,
  getCachedReport,
  getLastCachedReport,
  setCachedReport,
  patchCachedReport,
  clearReportCache,
} from '@/lib/reportCache';
import { GuardrailCacheInfo } from '@/components/DateRangeQueryGuardrail';
import {
  enqueueTransaction,
  executeBatchSteps,
  fsIncrement,
  generateFirestoreDocId,
  isQuotaError,
  isQuotaOrNetworkError,
  isReadQuotaError,
  isReadQuotaLimitActive,
  markReadQuotaHit,
  SyncOperationStep,
} from '@/lib/syncQueue';

interface TransfersTabProps {
  accounts: FinancialAccount[];
  /** Kept optional for backwards compatibility; tab manages its own guarded query */
  transactions?: Transaction[];
}

const TRANSFERS_DATE_CACHE_KEY = 'v4_transfers_date_range';
const SAFETY_CAP = 2000;

const getTodayStr = () => format(new Date(), 'yyyy-MM-dd');

const getStoredRange = (): { startDate: string; endDate: string } => {
  try {
    const raw = sessionStorage.getItem(TRANSFERS_DATE_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.startDate && parsed?.endDate) {
        return { startDate: parsed.startDate, endDate: parsed.endDate };
      }
    }
  } catch (e) {
    console.warn('Failed to parse transfers date cache:', e);
  }
  const today = getTodayStr();
  return { startDate: today, endDate: today };
};

const toSafeDate = (ts: any): Date | null => {
  if (!ts) return null;
  if (typeof ts.toDate === 'function') return ts.toDate();
  if (ts.seconds !== undefined && ts.seconds !== null) return new Date(ts.seconds * 1000);
  const d = new Date(ts);
  return isNaN(d.getTime()) ? null : d;
};

const getMillis = (ts: any): number => {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  const d = toSafeDate(ts);
  return d ? d.getTime() : 0;
};

export const TransfersTab: React.FC<TransfersTabProps> = ({ accounts }) => {
  const { settings } = useSettings();
  const { user, profile, isAdmin } = useAuth();

  // Independent date range state (defaults to Today only)
  const initialRange = useMemo(() => getStoredRange(), []);
  const [activeRange, setActiveRange] = useState<{ startDate: string; endDate: string }>(initialRange);
  const [draftStartDate, setDraftStartDate] = useState<string>(initialRange.startDate);
  const [draftEndDate, setDraftEndDate] = useState<string>(initialRange.endDate);

  // Loaded data state
  const [transfers, setTransfers] = useState<Transaction[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [hitSafetyCap, setHitSafetyCap] = useState<boolean>(false);
  const [cacheInfo, setCacheInfo] = useState<GuardrailCacheInfo | null>(null);
  const [initializedFromCache, setInitializedFromCache] = useState<boolean>(false);

  // Client-side filter & pagination state
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [accountFilter, setAccountFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'completed' | 'reversed'>('all');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(20);

  // New transfer form state
  const [transferAmount, setTransferAmount] = useState<number>(0);
  const [sourceAccountId, setSourceAccountId] = useState<string>('');
  const [destAccountId, setDestAccountId] = useState<string>('');
  const [transferDescription, setTransferDescription] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const isSubmittingRef = useRef<boolean>(false);

  // Reverse / Delete modal state
  const [selectedTransfer, setSelectedTransfer] = useState<Transaction | null>(null);
  const [actionMode, setActionMode] = useState<'reverse' | 'delete'>('reverse');
  const [isProcessingAction, setIsProcessingAction] = useState<boolean>(false);
  const isProcessingActionRef = useRef<boolean>(false);

  // Persist independent date range per tab
  useEffect(() => {
    try {
      sessionStorage.setItem(TRANSFERS_DATE_CACHE_KEY, JSON.stringify(activeRange));
    } catch (e) {
      console.warn('Failed to save transfers date cache:', e);
    }
  }, [activeRange]);

  // One-time scoped fetch for transfers (zero live listener overhead)
  const fetchTransfersFromCloud = async (startDate: string, endDate: string, saveToCache = true) => {
    setLoading(true);
    setFetchError(null);

    const startTs = Timestamp.fromDate(new Date(`${startDate}T00:00:00.000`));
    const endTs = Timestamp.fromDate(new Date(`${endDate}T23:59:59.999`));
    const startMs = startTs.toMillis();
    const endMs = endTs.toMillis();

    try {
      let list: Transaction[] = [];
      let capHit = false;

      try {
        const primaryQuery = query(
          collection(db, 'financialTransactions'),
          where('type', '==', 'transfer'),
          where('timestamp', '>=', startTs),
          where('timestamp', '<=', endTs),
          orderBy('timestamp', 'desc'),
          limit(SAFETY_CAP)
        );
        const snapshot = await getDocs(primaryQuery);
        capHit = snapshot.docs.length >= SAFETY_CAP;
        list = snapshot.docs.map((d) => ({ id: d.id, ...d.data() } as Transaction));
      } catch (err: any) {
        console.warn('TransfersTab: Composite query failed, falling back to date-range filter:', err?.message);
        const fallbackQuery = query(
          collection(db, 'financialTransactions'),
          where('timestamp', '>=', startTs),
          where('timestamp', '<=', endTs),
          orderBy('timestamp', 'desc'),
          limit(SAFETY_CAP)
        );
        const snapshot = await getDocs(fallbackQuery);
        capHit = snapshot.docs.length >= SAFETY_CAP;
        list = snapshot.docs
          .map((d) => ({ id: d.id, ...d.data() } as Transaction))
          .filter((t) => t.type === 'transfer');
      }

      setTransfers(list);
      setHitSafetyCap(capHit);
      setActiveRange({ startDate, endDate });
      setDraftStartDate(startDate);
      setDraftEndDate(endDate);
      setFetchError(null);

      if (saveToCache) {
        const cacheKey = buildReportCacheKey('transfers', { startDate, endDate });
        const saved = await setCachedReport<Transaction[]>('transfers', cacheKey, list, {
          startDate,
          endDate,
          recordCount: list.length,
          hitSafetyCap: capHit,
        });
        setCacheInfo({
          savedAt: saved.savedAt,
          recordCount: saved.recordCount,
          hitSafetyCap: saved.hitSafetyCap,
        });
      }
    } catch (err) {
      console.error('TransfersTab: Error loading transfers:', err);
      setFetchError('Failed to load fund transfers. Please check your connection and try again.');
    } finally {
      setLoading(false);
    }
  };

  // Restore last cached snapshot on mount (0 Firestore reads on refresh/tab switch)
  useEffect(() => {
    if (!profile || initializedFromCache) return;
    let active = true;

    (async () => {
      const lastCached = await getLastCachedReport<Transaction[]>('transfers');
      if (!active) return;

      if (lastCached) {
        setActiveRange({ startDate: lastCached.startDate, endDate: lastCached.endDate });
        setDraftStartDate(lastCached.startDate);
        setDraftEndDate(lastCached.endDate);
        setTransfers(lastCached.payload || []);
        setHitSafetyCap(Boolean(lastCached.hitSafetyCap));
        setCacheInfo({
          savedAt: lastCached.savedAt,
          recordCount: lastCached.recordCount,
          hitSafetyCap: lastCached.hitSafetyCap,
        });
        setLoading(false);
        setInitializedFromCache(true);
        return;
      }

      const exactKey = buildReportCacheKey('transfers', {
        startDate: activeRange.startDate,
        endDate: activeRange.endDate,
      });
      const exactCached = await getCachedReport<Transaction[]>(exactKey);
      if (!active) return;

      if (exactCached) {
        setTransfers(exactCached.payload || []);
        setHitSafetyCap(Boolean(exactCached.hitSafetyCap));
        setCacheInfo({
          savedAt: exactCached.savedAt,
          recordCount: exactCached.recordCount,
          hitSafetyCap: exactCached.hitSafetyCap,
        });
        setLoading(false);
      } else {
        setLoading(false);
      }
      setInitializedFromCache(true);
    })();

    return () => {
      active = false;
    };
  }, [profile?.id, initializedFromCache]);

  const handleCheckTransferCache = async (startDate: string, endDate: string): Promise<boolean> => {
    const cacheKey = buildReportCacheKey('transfers', { startDate, endDate });
    const cached = await getCachedReport<Transaction[]>(cacheKey);
    if (!cached) return false;
    setActiveRange({ startDate, endDate });
    setDraftStartDate(startDate);
    setDraftEndDate(endDate);
    setTransfers(cached.payload || []);
    setHitSafetyCap(Boolean(cached.hitSafetyCap));
    setCacheInfo({
      savedAt: cached.savedAt,
      recordCount: cached.recordCount,
      hitSafetyCap: cached.hitSafetyCap,
    });
    setFetchError(null);
    return true;
  };

  const handleClearTransferCache = async () => {
    await clearReportCache('transfers');
    setCacheInfo(null);
    setTransfers([]);
    setHitSafetyCap(false);
  };

  // Reset pagination whenever filters or range change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, accountFilter, statusFilter, activeRange.startDate, activeRange.endDate]);

  // Exact read-cost estimator for DateRangeQueryGuardrail
  const calculateTransferDocs = async (startStr: string, endStr: string): Promise<number> => {
    try {
      const startTs = Timestamp.fromDate(new Date(`${startStr}T00:00:00.000`));
      const endTs = Timestamp.fromDate(new Date(`${endStr}T23:59:59.999`));

      try {
        const countQuery = query(
          collection(db, 'financialTransactions'),
          where('type', '==', 'transfer'),
          where('timestamp', '>=', startTs),
          where('timestamp', '<=', endTs)
        );
        const snap = await getCountFromServer(countQuery);
        return snap.data().count || 0;
      } catch (e: any) {
        console.warn('TransfersTab: Composite count failed, falling back to timestamp count:', e?.message);
      }

      const fallbackCountQuery = query(
        collection(db, 'financialTransactions'),
        where('timestamp', '>=', startTs),
        where('timestamp', '<=', endTs)
      );
      const snap = await getCountFromServer(fallbackCountQuery);
      return snap.data().count || 0;
    } catch (err: any) {
      console.warn('TransfersTab: calculateTransferDocs failed:', err?.message);
      return 0;
    }
  };

  const handleResetToToday = async () => {
    const today = getTodayStr();
    setDraftStartDate(today);
    setDraftEndDate(today);
    setActiveRange({ startDate: today, endDate: today });
    const hit = await handleCheckTransferCache(today, today);
    if (!hit) {
      setCacheInfo(null);
      setTransfers([]);
      setHitSafetyCap(false);
    }
  };

  // Atomic transfer creation using runTransaction (reads strictly before writes)
  const handleFundTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current || isSubmitting) return;

    const amount = Number(transferAmount);
    if (!amount || amount <= 0 || !sourceAccountId || !destAccountId) {
      toast.error('Please enter a valid amount and select both accounts');
      return;
    }
    if (sourceAccountId === destAccountId) {
      toast.error('Source and destination accounts must be different');
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);

    const buildZeroReadTransferPayload = () => {
      const sourceAcc = accounts.find((a) => a.id === sourceAccountId);
      const destAcc = accounts.find((a) => a.id === destAccountId);
      if (!sourceAcc || !destAcc) return null;
      const currentSourceBalance = Number(sourceAcc.balance || 0);
      if (currentSourceBalance < amount) {
        toast.error(
          `Insufficient funds in ${sourceAcc.name}. Available: ${settings.currency}${currentSourceBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
        );
        return 'insufficient' as const;
      }
      const newSourceBalance = currentSourceBalance - amount;
      const newDestBalance = Number(destAcc.balance || 0) + amount;
      const now = Timestamp.now();
      const transId = generateFirestoreDocId('financialTransactions');
      const description =
        transferDescription.trim() || `Fund transfer from ${sourceAcc.name} to ${destAcc.name}`;
      const newTransfer: Transaction = {
        id: transId,
        amount,
        type: 'transfer',
        status: 'completed',
        accountId: sourceAccountId,
        accountName: sourceAcc.name,
        toAccountId: destAccountId,
        toAccountName: destAcc.name,
        category: 'Fund Transfer',
        description,
        timestamp: now,
        createdBy: profile?.id || 'anonymous',
        createdByName: profile?.name || user?.email || 'Staff',
        accountBalance: newSourceBalance,
        destAccountBalance: newDestBalance,
      };
      const steps: SyncOperationStep[] = [
        {
          kind: 'update',
          collection: 'accounts',
          docId: sourceAccountId,
          data: { balance: fsIncrement(-amount), lastUpdated: now },
        },
        {
          kind: 'update',
          collection: 'accounts',
          docId: destAccountId,
          data: { balance: fsIncrement(amount), lastUpdated: now },
        },
        {
          kind: 'set',
          collection: 'financialTransactions',
          docId: transId,
          data: newTransfer,
        },
      ];
      return { transId, sourceAcc, destAcc, description, newTransfer, steps };
    };

    const recordLocalTransferUi = async (newTransfer: Transaction) => {
      const todayStr = getTodayStr();
      if (activeRange.startDate <= todayStr && activeRange.endDate >= todayStr) {
        setTransfers((prev) => [newTransfer, ...prev]);
        const key = buildReportCacheKey('transfers', activeRange);
        await patchCachedReport<Transaction[]>(key, (prev) => [newTransfer, ...prev]).then((updated) => {
          if (updated) {
            setCacheInfo({ savedAt: updated.savedAt, recordCount: updated.recordCount, hitSafetyCap: updated.hitSafetyCap });
          }
        });
      }
      setTransferAmount(0);
      setSourceAccountId('');
      setDestAccountId('');
      setTransferDescription('');
    };

    try {
      let useZeroRead = isReadQuotaLimitActive();
      let txResult: { transId: string; sourceName: string; destName: string; newTransfer: Transaction } | null = null;

      if (!useZeroRead) {
        try {
          txResult = await runTransaction(db, async (transaction) => {
            const sourceRef = doc(db, 'accounts', sourceAccountId);
            const destRef = doc(db, 'accounts', destAccountId);

            // 1. ALL READS FIRST
            const sourceSnap = await transaction.get(sourceRef);
            const destSnap = await transaction.get(destRef);

            if (!sourceSnap.exists() || !destSnap.exists()) {
              throw new Error('One or both selected accounts could not be found.');
            }

            const sourceData = sourceSnap.data() as FinancialAccount;
            const destData = destSnap.data() as FinancialAccount;
            const currentSourceBalance = Number(sourceData.balance || 0);
            const currentDestBalance = Number(destData.balance || 0);

            if (currentSourceBalance < amount) {
              throw new Error(
                `Insufficient funds in ${sourceData.name}. Available: ${settings.currency}${currentSourceBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
              );
            }

            const newSourceBalance = currentSourceBalance - amount;
            const newDestBalance = currentDestBalance + amount;
            const now = Timestamp.now();
            const transRef = doc(collection(db, 'financialTransactions'));
            const description =
              transferDescription.trim() || `Fund transfer from ${sourceData.name} to ${destData.name}`;

            // 2. ALL WRITES AFTER READS
            transaction.update(sourceRef, {
              balance: newSourceBalance,
              lastUpdated: now,
            });

            transaction.update(destRef, {
              balance: newDestBalance,
              lastUpdated: now,
            });

            transaction.set(transRef, {
              amount,
              type: 'transfer',
              status: 'completed',
              accountId: sourceAccountId,
              accountName: sourceData.name,
              toAccountId: destAccountId,
              toAccountName: destData.name,
              category: 'Fund Transfer',
              description,
              timestamp: now,
              createdBy: profile?.id || 'anonymous',
              createdByName: profile?.name || user?.email || 'Staff',
              accountBalance: newSourceBalance,
              destAccountBalance: newDestBalance,
            });

            return {
              transId: transRef.id,
              sourceName: sourceData.name,
              destName: destData.name,
              newTransfer: {
                id: transRef.id,
                amount,
                type: 'transfer',
                status: 'completed',
                accountId: sourceAccountId,
                accountName: sourceData.name,
                toAccountId: destAccountId,
                toAccountName: destData.name,
                category: 'Fund Transfer',
                description,
                timestamp: now,
                createdBy: profile?.id || 'anonymous',
                createdByName: profile?.name || user?.email || 'Staff',
                accountBalance: newSourceBalance,
                destAccountBalance: newDestBalance,
              } as Transaction,
            };
          });
        } catch (txErr: any) {
          if (isReadQuotaError(txErr)) {
            markReadQuotaHit(
              'Daily read threshold reached. Live reads are paused — transfers save using write-only mode.'
            );
            useZeroRead = true;
          } else {
            throw txErr;
          }
        }
      }

      if (useZeroRead) {
        const built = buildZeroReadTransferPayload();
        if (built === 'insufficient' || !built) return;
        await executeBatchSteps(built.steps);
        txResult = {
          transId: built.transId,
          sourceName: built.sourceAcc.name,
          destName: built.destAcc.name,
          newTransfer: built.newTransfer,
        };
      }

      if (txResult) {
        await recordLocalTransferUi(txResult.newTransfer);
        await logAction(
          profile,
          'FUND_TRANSFER',
          `Transferred ${settings.currency}${amount.toLocaleString(undefined, { minimumFractionDigits: 2 })} from ${txResult.sourceName} to ${txResult.destName}`,
          txResult.transId,
          'transaction'
        );
        toast.success(
          useZeroRead
            ? 'Funds transferred successfully (read-free mode)!'
            : 'Funds transferred successfully!'
        );
      }
    } catch (error: any) {
      if (isQuotaOrNetworkError(error)) {
        const built = buildZeroReadTransferPayload();
        if (built === 'insufficient') return;
        if (built) {
          await enqueueTransaction({
            id: `transfer_${built.transId}`,
            txType: 'fund_transfer',
            mode: 'batch',
            title: `Transfer • ${built.sourceAcc.name} → ${built.destAcc.name}`,
            summary: built.description,
            amount,
            createdBy: profile?.id || 'anonymous',
            createdByName: profile?.name || user?.email || 'Staff',
            steps: built.steps,
            lastError: isQuotaError(error)
              ? 'Database daily limit reached. Saved locally for manual upload.'
              : 'Saved while offline. Upload manually when reconnected.',
          });

          await recordLocalTransferUi(built.newTransfer);
          toast.warning('Transfer saved locally — click Upload on Home once database limit resets.');
          return;
        }
      }
      console.error('Failed to complete transfer:', error);
      toast.error(error?.message || 'Failed to complete transfer');
    } finally {
      setIsSubmitting(false);
      isSubmittingRef.current = false;
    }
  };

  const openReverseOrDeleteDialog = (tx: Transaction, mode: 'reverse' | 'delete') => {
    setSelectedTransfer(tx);
    setActionMode(tx.status === 'reversed' ? 'delete' : mode);
  };

  // Atomic transfer reversal / permanent deletion using runTransaction (reads strictly before writes)
  const handleConfirmTransferAction = async () => {
    if (!selectedTransfer || isProcessingActionRef.current || isProcessingAction) return;
    if (!isAdmin) {
      toast.error('Only administrators can reverse or delete fund transfers');
      return;
    }

    isProcessingActionRef.current = true;
    setIsProcessingAction(true);

    try {
      const targetId = selectedTransfer.id;
      const mode = selectedTransfer.status === 'reversed' ? 'delete' : actionMode;

      const outcome = await runTransaction(db, async (transaction) => {
        const transRef = doc(db, 'financialTransactions', targetId);

        // 1. READ TRANSFER DOC FIRST
        const transSnap = await transaction.get(transRef);
        if (!transSnap.exists()) {
          throw new Error('Transfer record no longer exists.');
        }

        const txData = transSnap.data() as Transaction;
        const alreadyReversed = txData.status === 'reversed';
        const amount = Number(txData.amount || 0);
        const srcId = txData.accountId;
        const dstId = txData.toAccountId;

        if (mode === 'reverse' && alreadyReversed) {
          throw new Error('This transfer has already been reversed.');
        }

        // If deleting an already-reversed transfer, just remove the record without touching balances again
        if (mode === 'delete' && alreadyReversed) {
          transaction.delete(transRef);
          return {
            mode: 'delete_reversed' as const,
            amount,
            sourceName: txData.accountName || 'Source',
            destName: txData.toAccountName || 'Destination',
          };
        }

        if (!srcId || !dstId) {
          throw new Error('Transfer record is missing source or destination account information.');
        }

        const sourceRef = doc(db, 'accounts', srcId);
        const destRef = doc(db, 'accounts', dstId);

        // 2. READ BOTH ACCOUNT DOCS BEFORE ANY WRITES
        const sourceSnap = await transaction.get(sourceRef);
        const destSnap = await transaction.get(destRef);

        if (!sourceSnap.exists() || !destSnap.exists()) {
          throw new Error('One or both linked financial accounts no longer exist.');
        }

        const sourceData = sourceSnap.data() as FinancialAccount;
        const destData = destSnap.data() as FinancialAccount;
        const now = Timestamp.now();

        const restoredSourceBalance = Number(sourceData.balance || 0) + amount;
        const adjustedDestBalance = Number(destData.balance || 0) - amount;

        // 3. ALL WRITES AFTER READS
        transaction.update(sourceRef, {
          balance: restoredSourceBalance,
          lastUpdated: now,
        });

        transaction.update(destRef, {
          balance: adjustedDestBalance,
          lastUpdated: now,
        });

        if (mode === 'reverse') {
          transaction.update(transRef, {
            status: 'reversed',
            reversedAt: now,
            reversedBy: profile?.id || 'anonymous',
            reversedByName: profile?.name || user?.email || 'Admin',
          });
        } else {
          transaction.delete(transRef);
        }

        return {
          mode,
          amount,
          sourceName: sourceData.name || txData.accountName || 'Source',
          destName: destData.name || txData.toAccountName || 'Destination',
        };
      });

      const activeKey = buildReportCacheKey('transfers', activeRange);
      if (outcome.mode === 'reverse') {
        const revFields = {
          status: 'reversed' as const,
          reversedAt: Timestamp.now(),
          reversedBy: profile?.id || 'anonymous',
          reversedByName: profile?.name || user?.email || 'Admin',
        };
        setTransfers((prev) => prev.map((t) => (t.id === targetId ? { ...t, ...revFields } : t)));
        await patchCachedReport<Transaction[]>(activeKey, (prev) =>
          prev.map((t) => (t.id === targetId ? { ...t, ...revFields } : t))
        ).then((updated) => {
          if (updated) {
            setCacheInfo({ savedAt: updated.savedAt, recordCount: updated.recordCount, hitSafetyCap: updated.hitSafetyCap });
          }
        });
        await logAction(
          profile,
          'REVERSE_TRANSFER',
          `Reversed transfer of ${settings.currency}${outcome.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })} (${outcome.sourceName} ← ${outcome.destName})`,
          targetId,
          'transaction'
        );
        toast.success('Transfer reversed and account balances restored.');
      } else if (outcome.mode === 'delete_reversed') {
        setTransfers((prev) => prev.filter((t) => t.id !== targetId));
        await patchCachedReport<Transaction[]>(activeKey, (prev) => prev.filter((t) => t.id !== targetId)).then((updated) => {
          if (updated) {
            setCacheInfo({ savedAt: updated.savedAt, recordCount: updated.recordCount, hitSafetyCap: updated.hitSafetyCap });
          }
        });
        await logAction(
          profile,
          'DELETE_TRANSFER',
          `Deleted already-reversed transfer record (${settings.currency}${outcome.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}: ${outcome.sourceName} → ${outcome.destName})`,
          targetId,
          'transaction'
        );
        toast.success('Reversed transfer record deleted.');
      } else {
        setTransfers((prev) => prev.filter((t) => t.id !== targetId));
        await patchCachedReport<Transaction[]>(activeKey, (prev) => prev.filter((t) => t.id !== targetId)).then((updated) => {
          if (updated) {
            setCacheInfo({ savedAt: updated.savedAt, recordCount: updated.recordCount, hitSafetyCap: updated.hitSafetyCap });
          }
        });
        await logAction(
          profile,
          'DELETE_TRANSFER',
          `Deleted transfer and restored balances: ${settings.currency}${outcome.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })} (${outcome.sourceName} ← ${outcome.destName})`,
          targetId,
          'transaction'
        );
        toast.success('Transfer deleted and account balances restored.');
      }

      setSelectedTransfer(null);
    } catch (error: any) {
      if (isQuotaOrNetworkError(error) && selectedTransfer) {
        const mode = selectedTransfer.status === 'reversed' ? 'delete' : actionMode;
        await enqueueTransaction({
          id: `transfer_action_${selectedTransfer.id}_${mode}`,
          txType: 'transfer_action',
          mode: 'live_action',
          title: `${mode === 'reverse' ? 'Reverse' : 'Delete'} Transfer • ${selectedTransfer.accountName || 'Source'} → ${selectedTransfer.toAccountName || 'Dest'}`,
          summary: `${selectedTransfer.description || 'Fund transfer'} • Will verify live balances first`,
          amount: Number(selectedTransfer.amount || 0),
          createdBy: profile?.id || 'anonymous',
          createdByName: profile?.name || user?.email || 'Admin',
          actionPayload: {
            targetId: selectedTransfer.id,
            mode,
            profileId: profile?.id || 'anonymous',
            profileName: profile?.name || user?.email || 'Admin',
          },
          lastError: isQuotaError(error)
            ? 'Queued safely — requires live balance check before reversing.'
            : 'Saved while offline — will verify balances once reconnected.',
        });
        toast.warning(
          `Transfer ${mode === 'reverse' ? 'reversal' : 'deletion'} queued locally — will run once database refreshes.`
        );
        setSelectedTransfer(null);
        return;
      }
      console.error('Failed to reverse/delete transfer:', error);
      toast.error(error?.message || 'Failed to update transfer');
    } finally {
      setIsProcessingAction(false);
      isProcessingActionRef.current = false;
    }
  };

  // Client-side filtering
  const filteredTransfers = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return transfers.filter((tx) => {
      const txStatus = tx.status === 'reversed' ? 'reversed' : 'completed';
      if (statusFilter !== 'all' && txStatus !== statusFilter) return false;
      if (accountFilter !== 'all' && tx.accountId !== accountFilter && tx.toAccountId !== accountFilter) {
        return false;
      }
      if (!q) return true;
      return (
        (tx.description || '').toLowerCase().includes(q) ||
        (tx.accountName || '').toLowerCase().includes(q) ||
        (tx.toAccountName || '').toLowerCase().includes(q) ||
        (tx.createdByName || '').toLowerCase().includes(q)
      );
    });
  }, [transfers, searchTerm, accountFilter, statusFilter]);

  const totalVolumeCompleted = useMemo(() => {
    return filteredTransfers
      .filter((tx) => tx.status !== 'reversed')
      .reduce((sum, tx) => sum + Number(tx.amount || 0), 0);
  }, [filteredTransfers]);

  const hasActiveFilters = searchTerm.trim() !== '' || accountFilter !== 'all' || statusFilter !== 'all';
  const totalPages = Math.ceil(filteredTransfers.length / pageSize) || 1;
  const paginatedTransfers = filteredTransfers.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const selectedDestAccount = selectedTransfer
    ? accounts.find((a) => a.id === selectedTransfer.toAccountId)
    : undefined;
  const selectedSourceAccount = selectedTransfer
    ? accounts.find((a) => a.id === selectedTransfer.accountId)
    : undefined;
  const destWouldGoNegative =
    selectedTransfer &&
    selectedTransfer.status !== 'reversed' &&
    selectedDestAccount &&
    Number(selectedDestAccount.balance || 0) < Number(selectedTransfer.amount || 0);

  const isTodayRange =
    activeRange.startDate === getTodayStr() && activeRange.endDate === getTodayStr();

  return (
    <div className="space-y-6">
      {/* Independent Date Range Query Guardrail */}
      <DateRangeQueryGuardrail
        title="FUND TRANSFERS DATE RANGE GUARDRAIL"
        badgeLabel="Firestore Cost Protection"
        description="Checks browser cache first (0 reads). Loaded transfer history stays saved across refreshes until you click Refresh from Cloud or Clear Cache."
        startDate={draftStartDate}
        endDate={draftEndDate}
        onStartDateChange={setDraftStartDate}
        onEndDateChange={setDraftEndDate}
        calculateDocCount={calculateTransferDocs}
        onCheckCache={handleCheckTransferCache}
        cacheInfo={cacheInfo}
        onRefreshFromCloud={(start, end) => fetchTransfersFromCloud(start, end, true)}
        onClearCache={handleClearTransferCache}
        targetEntityLabel="transfer records"
        isQueryApplied={Boolean(cacheInfo || transfers.length > 0)}
        activeLoadedRange={cacheInfo ? { start: activeRange.startDate, end: activeRange.endDate } : null}
        onApplyQuery={(start, end) => fetchTransfersFromCloud(start, end, true)}
        onReset={handleResetToToday}
        presets={[
          { label: 'Today', key: 'today' },
          { label: 'Yesterday', key: 'yesterday' },
          { label: 'Last 7 Days', key: 'last_7_days' },
          { label: 'This Month', key: 'this_month' },
          { label: 'Last 30 Days', key: 'last_30_days' },
        ]}
      />

      {hitSafetyCap && (
        <div className="flex items-center gap-2.5 p-3 rounded-xl border border-amber-200 bg-amber-50 text-xs text-amber-900">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>
            Showing the most recent <strong>{SAFETY_CAP.toLocaleString()}</strong> transfer records in this range. Narrow the date window to inspect older transfers.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* New Fund Transfer Form */}
        <Card className="lg:col-span-4 border border-slate-200/80 shadow-xs bg-white rounded-xl overflow-hidden h-fit">
          <CardHeader className="bg-slate-50/60 pb-4 border-b border-slate-100 rounded-t-xl">
            <CardTitle className="text-lg font-bold text-slate-800 flex items-center gap-2">
              <ArrowLeftRight className="w-5 h-5 text-indigo-500" />
              Transfer Funds
            </CardTitle>
            <CardDescription className="text-xs">
              Move cash reserves or balances between banks, cash-on-hand, or GCash.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-5">
            <form onSubmit={handleFundTransfer} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="transfer-amount" className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Amount to Transfer ({settings.currency})
                </Label>
                <Input
                  id="transfer-amount"
                  type="number"
                  step="0.01"
                  min="0.01"
                  className="h-10 text-lg font-black font-mono tabular-nums bg-slate-50 border-slate-200 text-[#1A2B4B]"
                  placeholder="0.00"
                  value={transferAmount || ''}
                  onChange={(e) => setTransferAmount(Number(e.target.value))}
                  required
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="source-account" className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                    From Account
                  </Label>
                  <Select required value={sourceAccountId} onValueChange={setSourceAccountId}>
                    <SelectTrigger id="source-account" className="h-10 bg-slate-50 border-slate-200 text-xs">
                      <SelectValue placeholder="Source">
                        {sourceAccountId
                          ? accounts.find((a) => a.id === sourceAccountId)?.name || 'Source'
                          : 'Source'}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {accounts
                        .filter((acc) => acc.active !== false)
                        .map((acc) => (
                          <SelectItem key={acc.id} value={acc.id}>
                            {acc.name} ({settings.currency}
                            {(acc.balance || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })})
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="dest-account" className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                    To Account
                  </Label>
                  <Select required value={destAccountId} onValueChange={setDestAccountId}>
                    <SelectTrigger id="dest-account" className="h-10 bg-slate-50 border-slate-200 text-xs">
                      <SelectValue placeholder="Destination">
                        {destAccountId
                          ? accounts.find((a) => a.id === destAccountId)?.name || 'Destination'
                          : 'Destination'}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {accounts
                        .filter((acc) => acc.active !== false)
                        .map((acc) => (
                          <SelectItem key={acc.id} value={acc.id}>
                            {acc.name} ({settings.currency}
                            {(acc.balance || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })})
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="transfer-description" className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Transfer Description / Memo
                </Label>
                <Input
                  id="transfer-description"
                  className="h-10 bg-slate-50 border-slate-200"
                  placeholder="e.g. Deposit GCash to Bank, Replenish cash drawer"
                  value={transferDescription}
                  onChange={(e) => setTransferDescription(e.target.value)}
                />
              </div>

              <Button
                type="submit"
                disabled={isSubmitting}
                className="w-full h-11 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl shadow-lg shadow-indigo-600/10 transition-all mt-2 flex items-center justify-center gap-1.5"
              >
                {isSubmitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ArrowLeftRight className="w-4 h-4" />
                )}
                {isSubmitting ? 'Transferring...' : 'Transfer Funds Now'}
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* Transfer History Table */}
        <Card className="lg:col-span-8 border border-slate-200/80 shadow-xs bg-white rounded-xl overflow-hidden">
          <CardHeader className="bg-slate-50/60 pb-4 border-b border-slate-100 rounded-t-xl space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <CardTitle className="text-lg font-bold text-slate-800">Transfer History Ledger</CardTitle>
                <CardDescription className="text-xs">
                  {filteredTransfers.length} {filteredTransfers.length === 1 ? 'record' : 'records'}
                  <span aria-hidden="true"> · </span>
                  <span className="font-mono tabular-nums font-semibold text-slate-600">
                    {settings.currency}
                    {totalVolumeCompleted.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </span>{' '}
                  moved
                  <span aria-hidden="true"> · </span>
                  {isTodayRange ? 'Today' : `${activeRange.startDate} to ${activeRange.endDate}`}
                </CardDescription>
              </div>
              {!isTodayRange && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleResetToToday}
                  className="h-8 text-xs font-semibold gap-1.5 whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset to Today
                </Button>
              )}
            </div>

            {/* Filter Toolbar */}
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <Input
                  className="h-9 pl-8 text-xs bg-white border-slate-200 rounded-lg"
                  placeholder="Search memo, account, or staff..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
              </div>

              <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
                <Select value={accountFilter} onValueChange={setAccountFilter}>
                  <SelectTrigger className="h-9 w-full sm:w-[150px] text-xs bg-white border-slate-200 rounded-lg">
                    <SelectValue placeholder="All Accounts">
                      {accountFilter === 'all'
                        ? 'All Accounts'
                        : accounts.find((a) => a.id === accountFilter)?.name || 'All Accounts'}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Accounts</SelectItem>
                    {accounts.map((acc) => (
                      <SelectItem key={acc.id} value={acc.id}>
                        {acc.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-lg border border-slate-200/70 shrink-0">
                  {(['all', 'completed', 'reversed'] as const).map((status) => (
                    <button
                      key={status}
                      type="button"
                      onClick={() => setStatusFilter(status)}
                      className={cn(
                        'px-2.5 h-7 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap capitalize',
                        statusFilter === status
                          ? 'bg-white text-[#1A2B4B] shadow-xs'
                          : 'text-slate-500 hover:text-slate-800'
                      )}
                    >
                      {status}
                    </button>
                  ))}
                </div>

                {hasActiveFilters && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setSearchTerm('');
                      setAccountFilter('all');
                      setStatusFilter('all');
                    }}
                    className="h-9 px-2 text-xs text-slate-500 hover:text-rose-600 shrink-0"
                  >
                    <X className="w-3.5 h-3.5 mr-1" />
                    Clear
                  </Button>
                )}
              </div>
            </div>
          </CardHeader>

          <CardContent className="p-0">
            {fetchError ? (
              <div className="p-8 text-center text-sm text-rose-600 space-y-2">
                <AlertTriangle className="w-6 h-6 mx-auto text-rose-500" />
                <p>{fetchError}</p>
              </div>
            ) : loading ? (
              <div className="p-10 text-center text-slate-400 text-xs flex flex-col items-center gap-2">
                <Loader2 className="w-5 h-5 animate-spin text-indigo-500" />
                <span>Loading transfers...</span>
              </div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <Table className="min-w-[680px]">
                    <TableHeader>
                      <TableRow className="hover:bg-transparent border-slate-100 bg-slate-50/30">
                        <TableHead className="text-[10px] uppercase font-black tracking-widest text-slate-400">
                          Transfer Description
                        </TableHead>
                        <TableHead className="text-[10px] uppercase font-black tracking-widest text-slate-400">
                          Routing (From → To)
                        </TableHead>
                        <TableHead className="text-[10px] uppercase font-black tracking-widest text-slate-400 text-right">
                          Amount
                        </TableHead>
                        <TableHead className="text-[10px] uppercase font-black tracking-widest text-slate-400">
                          Recorded By
                        </TableHead>
                        <TableHead className="text-[10px] uppercase font-black tracking-widest text-slate-400">
                          Date
                        </TableHead>
                        {isAdmin && (
                          <TableHead className="text-[10px] uppercase font-black tracking-widest text-slate-400 text-right">
                            Actions
                          </TableHead>
                        )}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {paginatedTransfers.length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={isAdmin ? 6 : 5} className="h-32 text-center text-slate-400 text-xs">
                            <div className="flex flex-col items-center justify-center gap-2">
                              <p>
                                {hasActiveFilters
                                  ? 'No transfers match the active filters.'
                                  : isTodayRange
                                  ? 'No internal fund transfers recorded today.'
                                  : `No internal fund transfers found from ${activeRange.startDate} to ${activeRange.endDate}.`}
                              </p>
                              {hasActiveFilters && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="h-8 text-xs"
                                  onClick={() => {
                                    setSearchTerm('');
                                    setAccountFilter('all');
                                    setStatusFilter('all');
                                  }}
                                >
                                  Clear Filters
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      ) : (
                        paginatedTransfers.map((tx) => {
                          const isReversed = tx.status === 'reversed';
                          const dateObj = toSafeDate(tx.timestamp);
                          return (
                            <TableRow
                              key={tx.id}
                              className={cn(
                                'hover:bg-slate-50/50 border-slate-50',
                                isReversed && 'opacity-65'
                              )}
                            >
                              <TableCell className="text-xs">
                                <div className={cn('font-bold text-slate-700', isReversed && 'line-through')}>
                                  {tx.description || 'Internal Fund Transfer'}
                                </div>
                                {isReversed && (
                                  <div className="text-[10px] text-amber-700 font-medium mt-0.5">
                                    Reversed{tx.reversedByName ? ` · ${tx.reversedByName}` : ''}
                                  </div>
                                )}
                              </TableCell>
                              <TableCell className="text-xs font-semibold text-slate-600">
                                <span className="text-rose-600 font-bold">{tx.accountName}</span>
                                <span className="mx-1.5 text-slate-400">→</span>
                                <span className="text-emerald-600 font-bold">
                                  {tx.toAccountName || 'Destination'}
                                </span>
                              </TableCell>
                              <TableCell className="font-mono tabular-nums text-xs font-black text-right text-[#1A2B4B] whitespace-nowrap">
                                <span className={cn(isReversed && 'line-through text-slate-400')}>
                                  {settings.currency}
                                  {(tx.amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                                </span>
                              </TableCell>
                              <TableCell className="text-xs font-medium text-slate-500">
                                {tx.createdByName || 'System'}
                              </TableCell>
                              <TableCell className="text-[11px] font-mono tabular-nums text-slate-400 whitespace-nowrap">
                                {dateObj ? format(dateObj, 'MMM dd, yyyy p') : '--'}
                              </TableCell>
                              {isAdmin && (
                                <TableCell className="text-right whitespace-nowrap">
                                  <div className="inline-flex items-center gap-1">
                                    {!isReversed && (
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className="h-8 w-8 text-amber-600 hover:text-amber-700 hover:bg-amber-50 rounded-lg"
                                        title="Reverse transfer"
                                        onClick={() => openReverseOrDeleteDialog(tx, 'reverse')}
                                      >
                                        <RotateCcw className="w-3.5 h-3.5" />
                                      </Button>
                                    )}
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      className="h-8 w-8 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg"
                                      title="Delete transfer"
                                      onClick={() => openReverseOrDeleteDialog(tx, 'delete')}
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </Button>
                                  </div>
                                </TableCell>
                              )}
                            </TableRow>
                          );
                        })
                      )}
                    </TableBody>
                  </Table>
                </div>

                {filteredTransfers.length > 0 && (
                  <div className="p-3 pt-0">
                    <DataTablePagination
                      currentPage={currentPage}
                      totalPages={totalPages}
                      pageSize={pageSize}
                      totalItems={filteredTransfers.length}
                      onPageChange={setCurrentPage}
                      onPageSizeChange={(size) => {
                        setPageSize(size);
                        setCurrentPage(1);
                      }}
                    />
                  </div>
                )}
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Reverse / Delete Confirmation Dialog */}
      <Dialog open={!!selectedTransfer} onOpenChange={(open) => !open && !isProcessingAction && setSelectedTransfer(null)}>
        <DialogContent className="w-[95vw] sm:max-w-[460px] bg-white">
          <DialogHeader>
            <DialogTitle className="text-[#1A2B4B]">
              {selectedTransfer?.status === 'reversed'
                ? 'Delete Reversed Transfer Record'
                : 'Reverse or Delete Fund Transfer'}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {selectedTransfer?.status === 'reversed'
                ? 'This transfer was already reversed and balances were previously restored. Deleting will only remove the history entry.'
                : 'Choose how to undo this transfer. Account balances will be updated atomically.'}
            </DialogDescription>
          </DialogHeader>

          {selectedTransfer && (
            <div className="space-y-4 py-2 text-xs">
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1.5">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Description</span>
                  <span className="font-bold text-slate-800 text-right">
                    {selectedTransfer.description || 'Internal Fund Transfer'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Routing</span>
                  <span className="font-semibold text-slate-700 text-right">
                    {selectedTransfer.accountName} → {selectedTransfer.toAccountName || 'Destination'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Amount</span>
                  <span className="font-mono tabular-nums font-black text-[#1A2B4B]">
                    {settings.currency}
                    {(selectedTransfer.amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </span>
                </div>
              </div>

              {selectedTransfer.status !== 'reversed' && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setActionMode('reverse')}
                      className={cn(
                        'p-3 rounded-lg border text-left transition-colors',
                        actionMode === 'reverse'
                          ? 'border-amber-400 bg-amber-50 text-amber-900'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      )}
                    >
                      <div className="font-bold text-xs flex items-center gap-1.5">
                        <RotateCcw className="w-3.5 h-3.5" />
                        Reverse (Keep Log)
                      </div>
                      <p className="text-[11px] opacity-80 mt-1">
                        Restores balances and marks entry as reversed.
                      </p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActionMode('delete')}
                      className={cn(
                        'p-3 rounded-lg border text-left transition-colors',
                        actionMode === 'delete'
                          ? 'border-rose-400 bg-rose-50 text-rose-900'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      )}
                    >
                      <div className="font-bold text-xs flex items-center gap-1.5">
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete Record
                      </div>
                      <p className="text-[11px] opacity-80 mt-1">
                        Restores balances and removes the entry permanently.
                      </p>
                    </button>
                  </div>

                  <div className="p-3 rounded-lg border border-slate-200/80 space-y-1">
                    <p className="text-[11px] font-bold text-slate-700">Balance Impact Preview</p>
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-600">{selectedTransfer.accountName} (restored)</span>
                      <span className="font-mono tabular-nums font-bold text-emerald-600">
                        +{settings.currency}
                        {(selectedTransfer.amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        {selectedSourceAccount
                          ? ` → ${settings.currency}${(
                              Number(selectedSourceAccount.balance || 0) + Number(selectedTransfer.amount || 0)
                            ).toLocaleString(undefined, { minimumFractionDigits: 2 })}`
                          : ''}
                      </span>
                    </div>
                    <div className="flex justify-between text-[11px]">
                      <span className="text-slate-600">
                        {selectedTransfer.toAccountName || 'Destination'} (deducted)
                      </span>
                      <span className="font-mono tabular-nums font-bold text-rose-600">
                        -{settings.currency}
                        {(selectedTransfer.amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                        {selectedDestAccount
                          ? ` → ${settings.currency}${(
                              Number(selectedDestAccount.balance || 0) - Number(selectedTransfer.amount || 0)
                            ).toLocaleString(undefined, { minimumFractionDigits: 2 })}`
                          : ''}
                      </span>
                    </div>
                  </div>

                  {destWouldGoNegative && (
                    <div className="flex items-start gap-2 p-2.5 rounded-lg border border-amber-200 bg-amber-50 text-[11px] text-amber-900">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <span>
                        <strong>Warning:</strong> {selectedDestAccount?.name} currently has{' '}
                        <span className="font-mono tabular-nums">
                          {settings.currency}
                          {Number(selectedDestAccount?.balance || 0).toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                          })}
                        </span>
                        . Reversing this transfer will result in a negative balance.
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={isProcessingAction}
              onClick={() => setSelectedTransfer(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isProcessingAction}
              onClick={handleConfirmTransferAction}
              className={cn(
                'text-white font-bold gap-1.5',
                selectedTransfer?.status === 'reversed' || actionMode === 'delete'
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : 'bg-amber-600 hover:bg-amber-700'
              )}
            >
              {isProcessingAction && <Loader2 className="w-4 h-4 animate-spin" />}
              {selectedTransfer?.status === 'reversed'
                ? 'Delete Record'
                : actionMode === 'reverse'
                ? 'Confirm Reversal'
                : 'Delete & Restore Balances'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
