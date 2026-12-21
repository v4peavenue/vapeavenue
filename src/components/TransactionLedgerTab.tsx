import React, { useState, useEffect, useMemo } from 'react';
import { motion } from 'motion/react';
import {
  collection,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  Timestamp,
  getCountFromServer,
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { FinancialAccount, AuditLog, Transaction } from '@/types';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DateRangeQueryGuardrail, GuardrailCacheInfo } from '@/components/DateRangeQueryGuardrail';
import { DataTablePagination } from '@/components/DataTablePagination';
import {
  buildReportCacheKey,
  getCachedReport,
  getLastCachedReport,
  setCachedReport,
  clearReportCache,
} from '@/lib/reportCache';
import {
  History,
  TrendingUp,
  TrendingDown,
  ArrowLeftRight,
  DollarSign,
  AlertCircle,
  AlertTriangle,
  Wallet,
  Building2,
  CreditCard,
  Banknote,
  Search,
  RotateCcw,
  Loader2,
  X,
} from 'lucide-react';
import { useSettings } from '@/contexts/SettingsContext';
import { useAuth } from '@/contexts/AuthContext';
import { format } from 'date-fns';
import { cn } from '@/lib/utils';

interface TransactionLedgerTabProps {
  accounts: FinancialAccount[];
}

type LedgerTypeFilter = 'all' | 'income' | 'expense' | 'transfer' | 'audit';

interface UnifiedLedgerItem {
  id: string;
  itemKind: 'TRANSACTION' | 'LOG';
  transType?: 'income' | 'expense' | 'transfer';
  action?: string;
  details: string;
  category?: string;
  accountId?: string;
  accountName?: string;
  toAccountId?: string;
  toAccountName?: string;
  locationName?: string;
  amount: number;
  timestamp: any;
  accountBalance?: number;
  status?: 'completed' | 'reversed';
  actorName?: string;
}

const LEDGER_DATE_CACHE_KEY = 'v4_ledger_date_range';
const SAFETY_CAP = 2000;

const FINANCE_AUDIT_KEYWORDS = [
  'CREATE_SALE',
  'RECEIVE_STOCK',
  'ITEM_RETURN',
  'UPDATE_ACCOUNT',
  'CREATE_PAYMENT',
  'CREATE_ACCOUNT',
  'DELETE_ACCOUNT',
  'MANUAL_TRANSACTION',
  'DELETE_TRANSACTION',
  'FUND_TRANSFER',
  'REVERSE_TRANSFER',
  'DELETE_TRANSFER',
];

const getTodayStr = () => format(new Date(), 'yyyy-MM-dd');

const getStoredRange = (): { startDate: string; endDate: string } => {
  try {
    const raw = sessionStorage.getItem(LEDGER_DATE_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.startDate && parsed?.endDate) {
        return { startDate: parsed.startDate, endDate: parsed.endDate };
      }
    }
  } catch (e) {
    console.warn('Failed to parse ledger date cache:', e);
  }
  const today = getTodayStr();
  return { startDate: today, endDate: today };
};

const getMillis = (ts: any): number => {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts.toDate === 'function') return ts.toDate().getTime();
  if (ts.seconds !== undefined && ts.seconds !== null) return ts.seconds * 1000;
  if (ts instanceof Date) return ts.getTime();
  if (typeof ts === 'number') return ts;
  if (typeof ts === 'string') {
    const ms = new Date(ts).getTime();
    return isNaN(ms) ? 0 : ms;
  }
  return 0;
};

const toSafeDate = (ts: any): Date | null => {
  const ms = getMillis(ts);
  return ms > 0 ? new Date(ms) : null;
};

const getAccountIcon = (type: string) => {
  switch (type) {
    case 'bank':
      return <Building2 className="w-5 h-5 text-blue-500" />;
    case 'ewallet':
      return <Wallet className="w-5 h-5 text-purple-500" />;
    case 'cash':
      return <Banknote className="w-5 h-5 text-emerald-500" />;
    case 'card':
      return <CreditCard className="w-5 h-5 text-orange-500" />;
    default:
      return <Wallet className="w-5 h-5 text-slate-500" />;
  }
};

export const TransactionLedgerTab: React.FC<TransactionLedgerTabProps> = ({ accounts }) => {
  const { settings } = useSettings();
  const { profile } = useAuth();

  // Independent date range state (defaults to Today only)
  const initialRange = useMemo(() => getStoredRange(), []);
  const [activeRange, setActiveRange] = useState<{ startDate: string; endDate: string }>(initialRange);
  const [draftStartDate, setDraftStartDate] = useState<string>(initialRange.startDate);
  const [draftEndDate, setDraftEndDate] = useState<string>(initialRange.endDate);

  // Loaded data state
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loadingTx, setLoadingTx] = useState<boolean>(false);
  const [loadingLogs, setLoadingLogs] = useState<boolean>(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [hitSafetyCap, setHitSafetyCap] = useState<boolean>(false);
  const [cacheInfo, setCacheInfo] = useState<GuardrailCacheInfo | null>(null);
  const [initializedFromCache, setInitializedFromCache] = useState<boolean>(false);

  // Client-side filter & pagination state
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [typeFilter, setTypeFilter] = useState<LedgerTypeFilter>('all');
  const [accountFilter, setAccountFilter] = useState<string>('all');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(20);

  // Persist independent date range per tab
  useEffect(() => {
    try {
      sessionStorage.setItem(LEDGER_DATE_CACHE_KEY, JSON.stringify(activeRange));
    } catch (e) {
      console.warn('Failed to save ledger date cache:', e);
    }
  }, [activeRange]);

  interface LedgerCachePayload {
    transactions: Transaction[];
    logs: AuditLog[];
  }

  // One-time scoped fetch for the active date range and typeFilter (zero live listeners)
  const fetchLedgerFromCloud = async (
    startDate: string,
    endDate: string,
    targetFilter: LedgerTypeFilter = typeFilter
  ) => {
    setFetchError(null);
    const needTx = targetFilter !== 'audit';
    const needLogs = targetFilter === 'all' || targetFilter === 'audit';

    if (needTx) setLoadingTx(true);
    if (needLogs) setLoadingLogs(true);

    const startTs = Timestamp.fromDate(new Date(`${startDate}T00:00:00.000`));
    const endTs = Timestamp.fromDate(new Date(`${endDate}T23:59:59.999`));
    const startMs = startTs.toMillis();
    const endMs = endTs.toMillis();

    let fetchedTx: Transaction[] = [];
    let fetchedLogs: AuditLog[] = [];
    let txCapHit = false;
    let logsCapHit = false;

    const loadTransactions = async () => {
      if (!needTx) return;
      if (targetFilter === 'all') {
        const snap = await getDocs(
          query(
            collection(db, 'financialTransactions'),
            where('timestamp', '>=', startTs),
            where('timestamp', '<=', endTs),
            orderBy('timestamp', 'desc'),
            limit(SAFETY_CAP)
          )
        );
        txCapHit = snap.docs.length >= SAFETY_CAP;
        fetchedTx = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Transaction));
        return;
      }

      try {
        const snap = await getDocs(
          query(
            collection(db, 'financialTransactions'),
            where('type', '==', targetFilter),
            where('timestamp', '>=', startTs),
            where('timestamp', '<=', endTs),
            orderBy('timestamp', 'desc'),
            limit(SAFETY_CAP)
          )
        );
        txCapHit = snap.docs.length >= SAFETY_CAP;
        fetchedTx = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Transaction));
      } catch (err: any) {
        console.warn(`TransactionLedgerTab: Composite ${targetFilter} query failed, falling back to date-range filter:`, err?.message);
        const snap = await getDocs(
          query(
            collection(db, 'financialTransactions'),
            where('timestamp', '>=', startTs),
            where('timestamp', '<=', endTs),
            orderBy('timestamp', 'desc'),
            limit(SAFETY_CAP)
          )
        );
        txCapHit = snap.docs.length >= SAFETY_CAP;
        fetchedTx = snap.docs
          .map((d) => ({ id: d.id, ...d.data() } as Transaction))
          .filter((t) => t.type === targetFilter);
      }
    };

    const loadFinanceLogs = async () => {
      if (!needLogs) return;
      try {
        const snap = await getDocs(
          query(
            collection(db, 'audit_logs'),
            where('action', 'in', FINANCE_AUDIT_KEYWORDS),
            where('timestamp', '>=', startTs),
            where('timestamp', '<=', endTs),
            orderBy('timestamp', 'desc'),
            limit(SAFETY_CAP)
          )
        );
        logsCapHit = snap.docs.length >= SAFETY_CAP;
        fetchedLogs = snap.docs.map((d) => ({ id: d.id, ...d.data() } as AuditLog));
      } catch (err: any) {
        console.warn('TransactionLedgerTab: Composite audit_logs query failed, falling back to date-range filter:', err?.message);
        try {
          const snap = await getDocs(
            query(
              collection(db, 'audit_logs'),
              where('timestamp', '>=', startTs),
              where('timestamp', '<=', endTs),
              orderBy('timestamp', 'desc'),
              limit(SAFETY_CAP)
            )
          );
          logsCapHit = snap.docs.length >= SAFETY_CAP;
          fetchedLogs = snap.docs
            .map((d) => ({ id: d.id, ...d.data() } as AuditLog))
            .filter((log) => FINANCE_AUDIT_KEYWORDS.includes(log.action));
        } catch (fallbackErr: any) {
          console.warn('TransactionLedgerTab: Error loading finance audit_logs (fallback):', fallbackErr);
          const msg = String(fallbackErr?.message || '').toLowerCase();
          if (fallbackErr?.code === 'resource-exhausted' || msg.includes('quota')) {
            throw fallbackErr;
          }
          fetchedLogs = [];
        }
      }
    };

    try {
      await Promise.all([loadTransactions(), loadFinanceLogs()]);
      const capHit = (needTx && txCapHit) || (needLogs && logsCapHit);

      setTransactions(fetchedTx);
      setLogs(fetchedLogs);
      setHitSafetyCap(capHit);
      setActiveRange({ startDate, endDate });
      setDraftStartDate(startDate);
      setDraftEndDate(endDate);

      const cacheKey = buildReportCacheKey('ledger', {
        subKey: targetFilter,
        startDate,
        endDate,
      });
      const saved = await setCachedReport<LedgerCachePayload>(
        'ledger',
        cacheKey,
        { transactions: fetchedTx, logs: fetchedLogs },
        {
          subKey: targetFilter,
          startDate,
          endDate,
          recordCount: fetchedTx.length + fetchedLogs.length,
          hitSafetyCap: capHit,
        }
      );
      setCacheInfo({
        savedAt: saved.savedAt,
        recordCount: saved.recordCount,
        hitSafetyCap: saved.hitSafetyCap,
      });
    } catch (err: any) {
      console.error('TransactionLedgerTab: Error loading ledger:', err);
      const msg = String(err?.message || '').toLowerCase();
      if (err?.code === 'resource-exhausted' || msg.includes('quota')) {
        setFetchError('Firestore daily quota limit has been reached. Quota resets at midnight Pacific.');
      } else {
        setFetchError('Failed to load ledger data. Please check your connection and try again.');
      }
    } finally {
      setLoadingTx(false);
      setLoadingLogs(false);
    }
  };

  // Restore last cached snapshot on mount (0 Firestore reads on refresh/tab switch)
  useEffect(() => {
    if (!profile || initializedFromCache) return;
    let active = true;

    (async () => {
      const lastCached = await getLastCachedReport<LedgerCachePayload>('ledger');
      if (!active) return;

      if (lastCached) {
        const subFilter = (['all', 'income', 'expense', 'transfer', 'audit'].includes(lastCached.subKey)
          ? lastCached.subKey
          : 'all') as LedgerTypeFilter;
        setTypeFilter(subFilter);
        setActiveRange({ startDate: lastCached.startDate, endDate: lastCached.endDate });
        setDraftStartDate(lastCached.startDate);
        setDraftEndDate(lastCached.endDate);
        setTransactions(lastCached.payload?.transactions || []);
        setLogs(lastCached.payload?.logs || []);
        setHitSafetyCap(Boolean(lastCached.hitSafetyCap));
        setCacheInfo({
          savedAt: lastCached.savedAt,
          recordCount: lastCached.recordCount,
          hitSafetyCap: lastCached.hitSafetyCap,
        });
      }
      setInitializedFromCache(true);
    })();

    return () => {
      active = false;
    };
  }, [profile?.id, initializedFromCache]);

  const handleCheckLedgerCache = async (
    startDate: string,
    endDate: string,
    targetFilter: LedgerTypeFilter = typeFilter
  ): Promise<boolean> => {
    const exactKey = buildReportCacheKey('ledger', {
      subKey: targetFilter,
      startDate,
      endDate,
    });
    const exact = await getCachedReport<LedgerCachePayload>(exactKey);
    if (exact) {
      setActiveRange({ startDate, endDate });
      setDraftStartDate(startDate);
      setDraftEndDate(endDate);
      setTransactions(exact.payload?.transactions || []);
      setLogs(exact.payload?.logs || []);
      setHitSafetyCap(Boolean(exact.hitSafetyCap));
      setCacheInfo({
        savedAt: exact.savedAt,
        recordCount: exact.recordCount,
        hitSafetyCap: exact.hitSafetyCap,
      });
      setFetchError(null);
      return true;
    }

    // Reuse cached 'all' snapshot if available for the exact same date range (0 extra reads!)
    if (targetFilter !== 'all') {
      const allKey = buildReportCacheKey('ledger', { subKey: 'all', startDate, endDate });
      const allCached = await getCachedReport<LedgerCachePayload>(allKey);
      if (allCached) {
        const subsetTx =
          targetFilter === 'audit'
            ? []
            : (allCached.payload?.transactions || []).filter((t) => t.type === targetFilter);
        const subsetLogs = targetFilter === 'audit' ? allCached.payload?.logs || [] : [];
        setActiveRange({ startDate, endDate });
        setDraftStartDate(startDate);
        setDraftEndDate(endDate);
        setTransactions(subsetTx);
        setLogs(subsetLogs);
        setHitSafetyCap(Boolean(allCached.hitSafetyCap));
        setCacheInfo({
          savedAt: allCached.savedAt,
          recordCount: subsetTx.length + subsetLogs.length,
          hitSafetyCap: allCached.hitSafetyCap,
        });
        setFetchError(null);
        return true;
      }
    }

    return false;
  };

  // When switching typeFilter after mount, swap from cache if available (0 reads) without auto-querying
  useEffect(() => {
    if (!initializedFromCache) return;
    handleCheckLedgerCache(activeRange.startDate, activeRange.endDate, typeFilter).then((hit) => {
      if (!hit && cacheInfo) {
        setTransactions([]);
        setLogs([]);
        setHitSafetyCap(false);
        setCacheInfo(null);
      }
    });
  }, [typeFilter]);

  const handleClearLedgerCache = async () => {
    await clearReportCache('ledger');
    setCacheInfo(null);
    setTransactions([]);
    setLogs([]);
    setHitSafetyCap(false);
  };

  // Reset to page 1 when filters or date range change
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, typeFilter, accountFilter, activeRange.startDate, activeRange.endDate]);

  // Scoped exact read-cost estimator for DateRangeQueryGuardrail
  const calculateLedgerDocs = async (startStr: string, endStr: string): Promise<number> => {
    const startTs = Timestamp.fromDate(new Date(`${startStr}T00:00:00.000`));
    const endTs = Timestamp.fromDate(new Date(`${endStr}T23:59:59.999`));

    const isQuotaOrAuthError = (err: any) => {
      const msg = String(err?.message || '').toLowerCase();
      return (
        err?.code === 'resource-exhausted' ||
        err?.code === 'permission-denied' ||
        msg.includes('quota')
      );
    };

    const countTransactions = async (): Promise<number> => {
      if (typeFilter === 'audit') return 0;
      if (typeFilter === 'all') {
        const snap = await getCountFromServer(
          query(
            collection(db, 'financialTransactions'),
            where('timestamp', '>=', startTs),
            where('timestamp', '<=', endTs)
          )
        );
        return snap.data().count || 0;
      }
      try {
        const snap = await getCountFromServer(
          query(
            collection(db, 'financialTransactions'),
            where('type', '==', typeFilter),
            where('timestamp', '>=', startTs),
            where('timestamp', '<=', endTs)
          )
        );
        return snap.data().count || 0;
      } catch (err: any) {
        if (isQuotaOrAuthError(err)) throw err;
        const fallbackSnap = await getCountFromServer(
          query(
            collection(db, 'financialTransactions'),
            where('timestamp', '>=', startTs),
            where('timestamp', '<=', endTs)
          )
        );
        return fallbackSnap.data().count || 0;
      }
    };

    const countFinanceLogs = async (): Promise<number> => {
      if (typeFilter !== 'all' && typeFilter !== 'audit') return 0;
      try {
        const snap = await getCountFromServer(
          query(
            collection(db, 'audit_logs'),
            where('action', 'in', FINANCE_AUDIT_KEYWORDS),
            where('timestamp', '>=', startTs),
            where('timestamp', '<=', endTs)
          )
        );
        return snap.data().count || 0;
      } catch (err: any) {
        if (isQuotaOrAuthError(err)) throw err;
        const fallbackSnap = await getCountFromServer(
          query(
            collection(db, 'audit_logs'),
            where('timestamp', '>=', startTs),
            where('timestamp', '<=', endTs)
          )
        );
        return fallbackSnap.data().count || 0;
      }
    };

    const [txCount, logsCount] = await Promise.all([countTransactions(), countFinanceLogs()]);
    return txCount + logsCount;
  };

  const handleResetToToday = async () => {
    const today = getTodayStr();
    setDraftStartDate(today);
    setDraftEndDate(today);
    setActiveRange({ startDate: today, endDate: today });
    const hit = await handleCheckLedgerCache(today, today, typeFilter);
    if (!hit) {
      setCacheInfo(null);
      setTransactions([]);
      setLogs([]);
      setHitSafetyCap(false);
    }
  };

  // Merge transactions + audit logs chronologically (NO 50-row cap)
  const combinedItems = useMemo<UnifiedLedgerItem[]>(() => {
    const mappedTx: UnifiedLedgerItem[] = transactions.map((t) => ({
      id: `tx_${t.id}`,
      itemKind: 'TRANSACTION',
      transType: t.type,
      details: t.description || (t.type === 'transfer' ? 'Internal Fund Transfer' : t.category || 'Transaction'),
      category: t.category,
      accountId: t.accountId,
      accountName: t.accountName,
      toAccountId: t.toAccountId,
      toAccountName: t.toAccountName,
      locationName: t.locationName,
      amount: Number(t.amount || 0),
      timestamp: t.timestamp,
      accountBalance: t.accountBalance,
      status: t.status,
      actorName: t.createdByName,
    }));

    const mappedLogs: UnifiedLedgerItem[] = logs.map((l) => ({
      id: `log_${l.id}`,
      itemKind: 'LOG',
      action: l.action,
      details: l.details || l.action,
      locationName: l.locationName,
      amount: 0,
      timestamp: l.timestamp,
      actorName: l.userName,
    }));

    return [...mappedTx, ...mappedLogs].sort(
      (a, b) => getMillis(b.timestamp) - getMillis(a.timestamp)
    );
  }, [transactions, logs]);

  // Apply client-side type, account, and search filters
  const filteredItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();

    return combinedItems.filter((item) => {
      if (typeFilter === 'audit' && item.itemKind !== 'LOG') return false;
      if (typeFilter === 'income' && !(item.itemKind === 'TRANSACTION' && item.transType === 'income')) {
        return false;
      }
      if (typeFilter === 'expense' && !(item.itemKind === 'TRANSACTION' && item.transType === 'expense')) {
        return false;
      }
      if (typeFilter === 'transfer' && !(item.itemKind === 'TRANSACTION' && item.transType === 'transfer')) {
        return false;
      }

      if (accountFilter !== 'all') {
        if (item.itemKind !== 'TRANSACTION') return false;
        const matchesSource = item.accountId === accountFilter;
        const matchesDest = item.toAccountId === accountFilter;
        if (!matchesSource && !matchesDest) return false;
      }

      if (!q) return true;
      return (
        (item.details || '').toLowerCase().includes(q) ||
        (item.category || '').toLowerCase().includes(q) ||
        (item.accountName || '').toLowerCase().includes(q) ||
        (item.toAccountName || '').toLowerCase().includes(q) ||
        (item.actorName || '').toLowerCase().includes(q) ||
        (item.action || '').toLowerCase().includes(q) ||
        (item.locationName || '').toLowerCase().includes(q)
      );
    });
  }, [combinedItems, typeFilter, accountFilter, searchTerm]);

  // Period summary totals (scoped to active loaded range)
  const periodSummary = useMemo(() => {
    let income = 0;
    let expense = 0;
    let transfer = 0;
    let auditCount = 0;

    for (const item of filteredItems) {
      if (item.itemKind === 'LOG') {
        auditCount += 1;
      } else if (item.transType === 'income') {
        income += item.amount;
      } else if (item.transType === 'expense') {
        expense += item.amount;
      } else if (item.transType === 'transfer' && item.status !== 'reversed') {
        transfer += item.amount;
      }
    }

    return { income, expense, transfer, auditCount };
  }, [filteredItems]);

  const loading = loadingTx || loadingLogs;
  const hasActiveFilters = searchTerm.trim() !== '' || typeFilter !== 'all' || accountFilter !== 'all';
  const totalPages = Math.ceil(filteredItems.length / pageSize) || 1;
  const paginatedItems = filteredItems.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const isTodayRange =
    activeRange.startDate === getTodayStr() && activeRange.endDate === getTodayStr();

  const typeOptions: { key: LedgerTypeFilter; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'income', label: 'Income' },
    { key: 'expense', label: 'Expense' },
    { key: 'transfer', label: 'Transfer' },
    { key: 'audit', label: 'Audit Logs' },
  ];

  const clearFilters = () => {
    setSearchTerm('');
    setTypeFilter('all');
    setAccountFilter('all');
  };

  return (
    <div className="space-y-6">
      {/* Independent Date Range Query Guardrail */}
      <DateRangeQueryGuardrail
        title="TRANSACTION LEDGER DATE RANGE GUARDRAIL"
        badgeLabel="Firestore Cost Protection"
        description="Checks browser cache first (0 reads). Loaded ledger and finance audit records stay saved across refreshes until you click Refresh from Cloud or Clear Cache."
        startDate={draftStartDate}
        endDate={draftEndDate}
        onStartDateChange={setDraftStartDate}
        onEndDateChange={setDraftEndDate}
        calculateDocCount={calculateLedgerDocs}
        onCheckCache={(s, e) => handleCheckLedgerCache(s, e, typeFilter)}
        cacheInfo={cacheInfo}
        onRefreshFromCloud={(start, end) => fetchLedgerFromCloud(start, end, typeFilter)}
        onClearCache={handleClearLedgerCache}
        targetEntityLabel="ledger & audit records"
        isQueryApplied={Boolean(cacheInfo || transactions.length > 0 || logs.length > 0)}
        activeLoadedRange={cacheInfo ? { start: activeRange.startDate, end: activeRange.endDate } : null}
        onApplyQuery={(start, end) => fetchLedgerFromCloud(start, end, typeFilter)}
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
            Reached the safety limit of <strong>{SAFETY_CAP.toLocaleString()}</strong>{' '}
            {typeFilter === 'all' ? 'records per source' : `${typeFilter === 'audit' ? 'finance audit log' : typeFilter} records`}{' '}
            for this date range. Narrow the date window to see earlier entries.
          </span>
        </div>
      )}

      <div className="grid lg:grid-cols-3 gap-8">
        <Card className="lg:col-span-2 border-none shadow-sm">
          <CardHeader className="space-y-4 pb-5">
            <div className="flex flex-row items-start justify-between gap-3">
              <div>
                <CardTitle className="text-xl font-black font-heading text-slate-900">
                  Transaction History
                </CardTitle>
                <CardDescription className="text-xs mt-0.5">
                  {filteredItems.length} {filteredItems.length === 1 ? 'entry' : 'entries'}
                  <span aria-hidden="true"> · </span>
                  {isTodayRange ? 'Today' : `${activeRange.startDate} to ${activeRange.endDate}`}
                </CardDescription>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!isTodayRange && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleResetToToday}
                    className="h-8 text-xs font-semibold gap-1.5 whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset to Today
                  </Button>
                )}
                <History className="w-5 h-5 text-slate-400" />
              </div>
            </div>

            {/* Interactive Type Toggle, Search, & Account Filter */}
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200/70 overflow-x-auto max-w-full">
                  {typeOptions.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setTypeFilter(opt.key)}
                      className={cn(
                        'px-3 h-7 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0',
                        typeFilter === opt.key
                          ? 'bg-white text-[#1A2B4B] shadow-xs'
                          : 'text-slate-500 hover:text-slate-800'
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {hasActiveFilters && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={clearFilters}
                    className="h-8 px-2 text-xs text-slate-500 hover:text-rose-600 shrink-0"
                  >
                    <X className="w-3.5 h-3.5 mr-1" />
                    Clear
                  </Button>
                )}
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                  <Input
                    className="h-9 pl-8 text-xs bg-white border-slate-200 rounded-lg"
                    placeholder="Search description, category, account, staff, or action..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                  />
                </div>
                <Select value={accountFilter} onValueChange={setAccountFilter}>
                  <SelectTrigger className="h-9 w-full sm:w-[175px] text-xs bg-white border-slate-200 rounded-lg shrink-0">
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
              </div>
            </div>
          </CardHeader>

          <CardContent>
            {fetchError ? (
              <div className="p-8 text-center text-sm text-rose-600 space-y-2">
                <AlertTriangle className="w-6 h-6 mx-auto text-rose-500" />
                <p>{fetchError}</p>
              </div>
            ) : loading ? (
              <div className="p-12 text-center text-slate-400 text-xs flex flex-col items-center gap-2">
                <Loader2 className="w-5 h-5 animate-spin text-[#1A2B4B]" />
                <span>Loading ledger entries...</span>
              </div>
            ) : paginatedItems.length === 0 ? (
              <div className="p-12 text-center text-slate-400 text-xs space-y-2">
                <p>
                  {hasActiveFilters
                    ? 'No ledger entries match your current filters.'
                    : isTodayRange
                    ? 'No transactions or audit logs recorded today.'
                    : `No transactions or audit logs found from ${activeRange.startDate} to ${activeRange.endDate}.`}
                </p>
                {hasActiveFilters && (
                  <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={clearFilters}>
                    Clear Filters
                  </Button>
                )}
              </div>
            ) : (
              <>
                <div className="hidden md:block w-full overflow-x-auto min-w-0">
                  <Table className="w-full table-fixed text-xs min-w-[680px]">
                    <TableHeader>
                      <TableRow className="hover:bg-transparent border-slate-100 bg-slate-50/50">
                        <TableHead className="w-[36%] text-[10px] uppercase font-black tracking-widest text-slate-400 px-3 py-2.5">
                          Transaction
                        </TableHead>
                        <TableHead className="w-[24%] text-[10px] uppercase font-black tracking-widest text-slate-400 px-3 py-2.5">
                          Account / Type
                        </TableHead>
                        <TableHead className="w-[14%] text-[10px] uppercase font-black tracking-widest text-slate-400 px-3 py-2.5 text-right">
                          Amount
                        </TableHead>
                        <TableHead className="w-[13%] text-[10px] uppercase font-black tracking-widest text-slate-400 px-3 py-2.5 text-right">
                          Ending Balance
                        </TableHead>
                        <TableHead className="w-[13%] text-[10px] uppercase font-black tracking-widest text-slate-400 px-3 py-2.5">
                          Timestamp
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {paginatedItems.map((item) => {
                        const isIncome =
                          item.itemKind === 'TRANSACTION'
                            ? item.transType === 'income'
                            : item.action === 'CREATE_SALE' || item.action === 'ITEM_RETURN';
                        const isExpense =
                          item.itemKind === 'TRANSACTION'
                            ? item.transType === 'expense'
                            : item.action === 'RECEIVE_STOCK';
                        const isTransfer =
                          item.itemKind === 'TRANSACTION' && item.transType === 'transfer';
                        const isReversed = isTransfer && item.status === 'reversed';
                        const dateObj = toSafeDate(item.timestamp);

                        return (
                          <TableRow
                            key={item.id}
                            className={cn(
                              'hover:bg-slate-50/50 border-slate-50',
                              isReversed && 'opacity-65'
                            )}
                          >
                            <TableCell className="px-3 py-2.5 overflow-hidden">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <div
                                  className={cn(
                                    'p-1.5 rounded-lg shrink-0',
                                    isTransfer
                                      ? 'bg-indigo-50 text-indigo-600'
                                      : isIncome
                                      ? 'bg-emerald-50 text-emerald-600'
                                      : isExpense
                                      ? 'bg-rose-50 text-rose-600'
                                      : 'bg-slate-50 text-slate-600'
                                  )}
                                >
                                  {isTransfer ? (
                                    <ArrowLeftRight className="w-3.5 h-3.5" />
                                  ) : isIncome ? (
                                    <TrendingUp className="w-3.5 h-3.5" />
                                  ) : isExpense ? (
                                    <TrendingDown className="w-3.5 h-3.5" />
                                  ) : (
                                    <DollarSign className="w-3.5 h-3.5" />
                                  )}
                                </div>
                                <div className="flex flex-col min-w-0 overflow-hidden">
                                  <span
                                    className={cn(
                                      'text-xs font-bold text-slate-700 truncate',
                                      isReversed && 'line-through'
                                    )}
                                    title={item.details}
                                  >
                                    {item.details}
                                  </span>
                                  <span className="text-[9px] text-slate-400 font-medium uppercase tracking-tighter truncate">
                                    {item.itemKind === 'TRANSACTION'
                                      ? `${item.category || item.transType}${isReversed ? ' · Reversed' : ''}${item.actorName ? ` · ${item.actorName}` : ''}`
                                      : `Audit${item.actorName ? ` · ${item.actorName}` : ''}`}
                                  </span>
                                </div>
                              </div>
                            </TableCell>
                            <TableCell className="px-3 py-2.5 overflow-hidden">
                              <div className="flex flex-col min-w-0">
                                <span className="text-xs font-bold text-[#1A2B4B] truncate">
                                  {item.itemKind === 'TRANSACTION' ? (
                                    isTransfer ? (
                                      <>
                                        {item.accountName}
                                        <span className="mx-1 text-slate-400 font-normal">→</span>
                                        {item.toAccountName || 'Destination'}
                                      </>
                                    ) : (
                                      <>
                                        {item.accountName}
                                        {item.locationName && (
                                          <span className="ml-1 text-slate-400 font-normal">
                                            · {item.locationName}
                                          </span>
                                        )}
                                      </>
                                    )
                                  ) : (
                                    'System Event'
                                  )}
                                </span>
                                <span className="text-[9px] text-slate-400 uppercase font-bold tracking-tighter truncate">
                                  {item.itemKind === 'TRANSACTION'
                                    ? item.transType
                                    : item.action?.replace(/_/g, ' ')}
                                </span>
                              </div>
                            </TableCell>
                            <TableCell className="px-3 py-2.5 whitespace-nowrap text-right">
                              {item.itemKind === 'TRANSACTION' ? (
                                <span
                                  className={cn(
                                    'font-mono tabular-nums text-xs font-bold',
                                    isReversed
                                      ? 'line-through text-slate-400'
                                      : isTransfer
                                      ? 'text-indigo-600'
                                      : isIncome
                                      ? 'text-emerald-600'
                                      : 'text-rose-600'
                                  )}
                                >
                                  {isTransfer ? '⇄ ' : isIncome ? '+' : '-'}
                                  {settings.currency}
                                  {item.amount.toLocaleString(undefined, {
                                    minimumFractionDigits: 2,
                                  })}
                                </span>
                              ) : (
                                <span className="text-xs text-slate-400 italic">Audit Log</span>
                              )}
                            </TableCell>
                            <TableCell className="px-3 py-2.5 whitespace-nowrap text-right">
                              {item.itemKind === 'TRANSACTION' && item.accountBalance !== undefined ? (
                                <span className="font-mono tabular-nums text-xs font-bold text-slate-500">
                                  {settings.currency}
                                  {item.accountBalance.toLocaleString(undefined, {
                                    minimumFractionDigits: 2,
                                  })}
                                </span>
                              ) : (
                                <span className="text-[10px] text-slate-300">--</span>
                              )}
                            </TableCell>
                            <TableCell className="px-3 py-2.5 text-[11px] text-slate-500 font-mono tabular-nums whitespace-nowrap">
                              {dateObj ? format(dateObj, 'MMM dd, p') : '--:--'}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>

                {/* Mobile-optimized dense stacked transaction/event bento items */}
                <div className="block md:hidden space-y-3">
                  {paginatedItems.map((item, index) => {
                    const isIncome =
                      item.itemKind === 'TRANSACTION'
                        ? item.transType === 'income'
                        : item.action === 'CREATE_SALE' || item.action === 'ITEM_RETURN';
                    const isExpense =
                      item.itemKind === 'TRANSACTION'
                        ? item.transType === 'expense'
                        : item.action === 'RECEIVE_STOCK';
                    const isTransfer =
                      item.itemKind === 'TRANSACTION' && item.transType === 'transfer';
                    const isReversed = isTransfer && item.status === 'reversed';
                    const dateObj = toSafeDate(item.timestamp);

                    return (
                      <motion.div
                        key={item.id}
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: Math.min(index * 0.012, 0.2) }}
                        className={cn(
                          'bg-white p-3.5 rounded-2xl border border-slate-100 shadow-sm space-y-2.5',
                          isReversed && 'opacity-70'
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div
                              className={cn(
                                'p-1.5 rounded-lg shrink-0',
                                isTransfer
                                  ? 'bg-indigo-50 text-indigo-600'
                                  : isIncome
                                  ? 'bg-emerald-50 text-emerald-600'
                                  : isExpense
                                  ? 'bg-rose-50 text-rose-600'
                                  : 'bg-slate-50 text-slate-600'
                              )}
                            >
                              {isTransfer ? (
                                <ArrowLeftRight className="w-3.5 h-3.5" />
                              ) : isIncome ? (
                                <TrendingUp className="w-3.5 h-3.5" />
                              ) : isExpense ? (
                                <TrendingDown className="w-3.5 h-3.5" />
                              ) : (
                                <DollarSign className="w-3.5 h-3.5" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <p
                                className={cn(
                                  'text-xs font-bold text-slate-700 truncate',
                                  isReversed && 'line-through'
                                )}
                              >
                                {item.details}
                              </p>
                              <p className="text-[10px] text-slate-400 font-semibold uppercase tracking-wider mt-0.5">
                                {item.itemKind === 'TRANSACTION'
                                  ? `${item.category || item.transType}${isReversed ? ' · Reversed' : ''}`
                                  : 'Audit Log'}
                              </p>
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            {item.itemKind === 'TRANSACTION' ? (
                              <span
                                className={cn(
                                  'font-mono tabular-nums text-sm font-black',
                                  isReversed
                                    ? 'line-through text-slate-400'
                                    : isTransfer
                                    ? 'text-indigo-600'
                                    : isIncome
                                    ? 'text-emerald-600'
                                    : 'text-rose-600'
                                )}
                              >
                                {isTransfer ? '⇄ ' : isIncome ? '+' : '-'}
                                {settings.currency}
                                {item.amount.toFixed(2)}
                              </span>
                            ) : (
                              <span className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">
                                Audit
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2 bg-slate-50/50 p-2 rounded-xl text-[11px] border border-slate-100 font-medium text-slate-600">
                          <div>
                            <span className="block text-[9px] text-slate-400 font-bold uppercase mb-0.5">
                              Origin / Account
                            </span>
                            <span className="font-bold text-slate-700 truncate block">
                              {item.itemKind === 'TRANSACTION'
                                ? isTransfer
                                  ? `${item.accountName} → ${item.toAccountName || 'Dest'}`
                                  : `${item.accountName}${item.locationName ? ` (${item.locationName})` : ''}`
                                : 'System Event'}
                            </span>
                          </div>
                          <div className="border-l border-slate-200 pl-2">
                            <span className="block text-[9px] text-slate-400 font-bold uppercase mb-0.5">
                              Balance / Action
                            </span>
                            <span className="font-bold text-slate-700 font-mono tabular-nums truncate block">
                              {item.itemKind === 'TRANSACTION' && item.accountBalance !== undefined
                                ? `${settings.currency}${item.accountBalance.toFixed(2)}`
                                : item.action?.replace(/_/g, ' ') || '--'}
                            </span>
                          </div>
                        </div>

                        <div className="text-[10px] text-slate-400 font-semibold text-right font-mono tabular-nums">
                          {dateObj ? format(dateObj, 'MMM dd, yyyy - p') : '--:--'}
                        </div>
                      </motion.div>
                    );
                  })}
                </div>

                <DataTablePagination
                  currentPage={currentPage}
                  totalPages={totalPages}
                  pageSize={pageSize}
                  totalItems={filteredItems.length}
                  onPageChange={setCurrentPage}
                  onPageSizeChange={(size) => {
                    setPageSize(size);
                    setCurrentPage(1);
                  }}
                />
              </>
            )}
          </CardContent>
        </Card>

        {/* Summary Sidebar (preserves existing card structure + loaded period totals) */}
        <Card className="border-none shadow-sm h-fit">
          <CardHeader>
            <CardTitle className="text-xl font-black font-heading text-slate-900">Summary</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="space-y-2">
              <div className="flex justify-between text-xs font-bold text-slate-400 uppercase tracking-widest">
                <span>Loaded Period</span>
                <span>{isTodayRange ? 'Today' : 'Range'}</span>
              </div>
              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between p-2.5 bg-slate-50 rounded-xl">
                  <span className="font-semibold text-slate-600">Income</span>
                  <span className="font-mono tabular-nums font-bold text-emerald-600">
                    +{settings.currency}
                    {periodSummary.income.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="flex items-center justify-between p-2.5 bg-slate-50 rounded-xl">
                  <span className="font-semibold text-slate-600">Expenses</span>
                  <span className="font-mono tabular-nums font-bold text-rose-600">
                    -{settings.currency}
                    {periodSummary.expense.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="flex items-center justify-between p-2.5 bg-slate-50 rounded-xl">
                  <span className="font-semibold text-slate-600">Transfers</span>
                  <span className="font-mono tabular-nums font-bold text-indigo-600">
                    {settings.currency}
                    {periodSummary.transfer.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </span>
                </div>
                <div className="flex items-center justify-between p-2.5 bg-slate-50 rounded-xl">
                  <span className="font-semibold text-slate-600">Audit Events</span>
                  <span className="font-mono tabular-nums font-bold text-slate-700">
                    {periodSummary.auditCount.toLocaleString()}
                  </span>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex justify-between text-xs font-bold text-slate-400 uppercase tracking-widest">
                <span>By Type</span>
                <span>Balance</span>
              </div>
              {['bank', 'ewallet', 'cash', 'card'].map((type) => {
                const balance = accounts
                  .filter((a) => a.type === type)
                  .reduce((s, a) => s + (a.balance ?? 0), 0);
                if (balance === 0 && !accounts.some((a) => a.type === type)) return null;
                return (
                  <div key={type} className="flex items-center justify-between p-3 bg-slate-50 rounded-xl">
                    <div className="flex items-center gap-2">
                      {getAccountIcon(type)}
                      <span className="text-sm font-bold capitalize">{type}</span>
                    </div>
                    <span className="font-bold font-mono tabular-nums text-slate-900">
                      {settings.currency}
                      {balance.toLocaleString()}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="p-4 bg-[#1A2B4B]/5 rounded-2xl border border-[#1A2B4B]/10">
              <div className="flex items-center gap-2 mb-2">
                <AlertCircle className="w-4 h-4 text-[#1A2B4B]" />
                <h4 className="text-sm font-black text-[#1A2B4B] uppercase tracking-tight">System Note</h4>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Accounts are automatically managed based on your payment configuration. Visit System Settings to add or move accounts.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
};
