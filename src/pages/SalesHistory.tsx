import React, { useEffect, useState, useMemo, useRef } from 'react';
import { motion } from 'motion/react';
import { DataTablePagination } from '@/components/DataTablePagination';
import { 
  History, 
  Search, 
  Eye, 
  Download, 
  Calendar as CalendarIcon,
  Filter,
  ArrowUpDown,
  XCircle,
  Undo2,
  Plus,
  X,
  RotateCcw,
  ArrowUpRight,
  ArrowDownLeft,
  ArrowLeftRight,
  TrendingUp,
  TrendingDown,
  Wallet,
  Banknote,
  Users,
  CreditCard,
  Building2,
  DollarSign,
  CheckCircle2,
  ShieldCheck,
  Trash2
} from 'lucide-react';
import { 
  collection, 
  onSnapshot, 
  query, 
  orderBy, 
  limit, 
  writeBatch, 
  doc, 
  addDoc,
  increment, 
  Timestamp, 
  setDoc,
  getDoc,
  getDocs,
  where,
  getCountFromServer
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/contexts/AuthContext';
import { useLocations } from '@/contexts/LocationContext';
import { useSettings } from '@/contexts/SettingsContext';
import { Sale, PriceTier, PaymentOption } from '@/types';
import { authoritativeVoidSale, buildVoidSaleQueueSteps } from '@/lib/inventory';
import {
  enqueueTransaction,
  executeUniformWrite,
  fsIncrement,
  generateFirestoreDocId,
  isQuotaError,
  isQuotaOrNetworkError,
  SyncOperationStep,
} from '@/lib/syncQueue';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { logAction } from '@/lib/audit';
import { OperationType, handleFirestoreError, toSafeDate } from '@/lib/firestore-utils';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { DateRangeQueryGuardrail, GuardrailCacheInfo } from '@/components/DateRangeQueryGuardrail';
import {
  buildReportCacheKey,
  getCachedReport,
  getLastCachedReport,
  setCachedReport,
  clearReportCache,
  updateSaleInSalesHistoryCache,
} from '@/lib/reportCache';
import { 
  Table, 
  TableBody, 
  TableCell, 
  TableHead, 
  TableHeader, 
  TableRow 
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { format } from 'date-fns';
import { Label } from '@/components/ui/label';
import { 
  Dialog, 
  DialogContent, 
  DialogHeader, 
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog';
import { 
  Select, 
  SelectContent, 
  SelectItem, 
  SelectTrigger, 
  SelectValue 
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { ReturnForm } from '@/components/ReturnForm';

import { exportToCSV } from '@/lib/export';

export const SalesHistory: React.FC = () => {
  const { user, profile, isAdmin, isManager } = useAuth();
  const { selectedLocationId, setSelectedLocationId, locations } = useLocations();
  const { settings } = useSettings();
  const [sales, setSales] = useState<Sale[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedSale, setSelectedSale] = useState<Sale | null>(null);
  const [isVoiding, setIsVoiding] = useState(false);
  const isVoidingRef = useRef(false);
  const [isPaying, setIsPaying] = useState(false);
  const isPayingRef = useRef(false);
  const [isPaymentDialogOpen, setIsPaymentDialogOpen] = useState(false);
  const [isSplitPayment, setIsSplitPayment] = useState(false);
  const [paymentSplits, setPaymentSplits] = useState<{ methodId: string; methodName: string; amount: number; reference?: string }[]>([]);
  const [paymentDetails, setPaymentDetails] = useState({
    methodId: 'cash',
    reference: ''
  });
  const [isReturnOpen, setIsReturnOpen] = useState(false);
  const [priceTiers, setPriceTiers] = useState<PriceTier[]>([]);
  const [paymentOptions, setPaymentOptions] = useState<PaymentOption[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [usersList, setUsersList] = useState<any[]>([]);
  const [kpiIncludeAll, setKpiIncludeAll] = useState<boolean>(false);

  const parseTimestampDate = (ts: any): Date => {
    if (!ts) return new Date(0);
    if (typeof ts.toDate === 'function') return ts.toDate();
    if (ts.seconds !== undefined && ts.seconds !== null) return new Date(ts.seconds * 1000);
    if (ts instanceof Date) return ts;
    if (typeof ts === 'string' || typeof ts === 'number') {
      const parsed = new Date(ts);
      if (!isNaN(parsed.getTime())) return parsed;
    }
    return new Date(0);
  };

  const parseLocalDateBound = (dateStr: string, endOfDay = false): Date => {
    const clean = dateStr.trim();
    const d = new Date(`${clean}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}`);
    if (!isNaN(d.getTime())) return d;
    const fallback = new Date(clean);
    if (endOfDay) fallback.setHours(23, 59, 59, 999);
    else fallback.setHours(0, 0, 0, 0);
    return fallback;
  };

  const getTodayDateRange = () => {
    const todayStr = format(new Date(), 'yyyy-MM-dd');
    return { start: todayStr, end: todayStr };
  };

  const SALES_HISTORY_CACHE_KEY = 'v4_sales_history_query_cache';

  const getStoredSalesHistoryCache = () => {
    try {
      const raw = sessionStorage.getItem(SALES_HISTORY_CACHE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (e) {
      console.warn('Failed to parse sales history cache from sessionStorage', e);
      return null;
    }
  };

  const initialSalesCache = useMemo(() => getStoredSalesHistoryCache(), []);

  const [dateRange, setDateRange] = useState<{ start: string; end: string }>(() => initialSalesCache?.dateRange || getTodayDateRange());
  const [queryDateRange, setQueryDateRange] = useState<{ start: string; end: string } | null>(() => initialSalesCache?.queryDateRange || null);
  const [guardrailStartDate, setGuardrailStartDate] = useState<string>(() => initialSalesCache?.guardrailStartDate || format(new Date(), 'yyyy-MM-dd'));
  const [guardrailEndDate, setGuardrailEndDate] = useState<string>(() => initialSalesCache?.guardrailEndDate || format(new Date(), 'yyyy-MM-dd'));
  const [paymentFilter, setPaymentFilter] = useState(() => initialSalesCache?.paymentFilter || 'all');
  const [isFilterDialogOpen, setIsFilterDialogOpen] = useState(false);
  const [isVoidDialogOpen, setIsVoidDialogOpen] = useState(false);
  const [voidAccountId, setVoidAccountId] = useState('');
  const [saleToVoid, setSaleToVoid] = useState<Sale | null>(null);

  const [activeTab, setActiveTab] = useState<'sales' | 'voids' | 'pending' | 'ledger'>(() => initialSalesCache?.activeTab || 'ledger');
  const [ledgerLimit, setLedgerLimit] = useState<number>(300);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(() => initialSalesCache?.pageSize || 20);

  useEffect(() => {
    try {
      const stateToSave = {
        queryDateRange,
        dateRange,
        guardrailStartDate,
        guardrailEndDate,
        paymentFilter,
        activeTab,
        pageSize
      };
      sessionStorage.setItem(SALES_HISTORY_CACHE_KEY, JSON.stringify(stateToSave));
    } catch (e) {
      console.warn('Failed to save sales history cache to sessionStorage', e);
    }
  }, [queryDateRange, dateRange, guardrailStartDate, guardrailEndDate, paymentFilter, activeTab, pageSize]);
  const [rawFinancialTransactions, setRawFinancialTransactions] = useState<any[]>([]);
  const [pendingSales, setPendingSales] = useState<Sale[]>([]);
  const [returnTransactions, setReturnTransactions] = useState<any[]>([]);
  const [selectedReturn, setSelectedReturn] = useState<any | null>(null);
  const [returnToReverse, setReturnToReverse] = useState<any | null>(null);
  const [reverseAccountId, setReverseAccountId] = useState<string>('');
  const [isReverseDialogOpen, setIsReverseDialogOpen] = useState(false);
  const [isReversing, setIsReversing] = useState(false);
  const isReversingRef = useRef(false);
  const [entryToDelete, setEntryToDelete] = useState<any | null>(null);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [adjustAccountBalance, setAdjustAccountBalance] = useState(true);
  const [isDeletingEntry, setIsDeletingEntry] = useState(false);
  const isDeletingEntryRef = useRef(false);

  const effectiveLocationId = (!isAdmin && !isManager)
    ? (profile?.locationId || null)
    : (selectedLocationId !== 'all' ? selectedLocationId : null);

  const activeLocationName = effectiveLocationId
    ? (locations.find(l => l.id === effectiveLocationId)?.name || 'Current Location')
    : undefined;

  const [salesCacheInfo, setSalesCacheInfo] = useState<GuardrailCacheInfo | null>(null);
  const [salesCacheInit, setSalesCacheInit] = useState<boolean>(false);
  const [isLoadingSalesRange, setIsLoadingSalesRange] = useState<boolean>(false);
  const [salesFetchError, setSalesFetchError] = useState<string | null>(null);
  const salesLocKey = effectiveLocationId || 'all';

  interface SalesHistoryCachePayload {
    sales: Sale[];
    returnTransactions: any[];
    rawFinancialTransactions: any[];
  }

  const calculateSalesHistoryDocs = async (startStr: string, endStr: string): Promise<number> => {
    try {
      const startTs = Timestamp.fromDate(new Date(`${startStr}T00:00:00`));
      const endTs = Timestamp.fromDate(new Date(`${endStr}T23:59:59`));

      const safeCount = async (colName: string): Promise<number> => {
        if (effectiveLocationId) {
          try {
            const locQ = query(
              collection(db, colName),
              where('locationId', '==', effectiveLocationId),
              where('timestamp', '>=', startTs),
              where('timestamp', '<=', endTs)
            );
            const snap = await getCountFromServer(locQ);
            return snap.data().count || 0;
          } catch (e: any) {
            console.warn(`Location count for ${colName} failed (missing index), trying fallback:`, e?.message);
          }
        }
        try {
          const dateQ = query(
            collection(db, colName),
            where('timestamp', '>=', startTs),
            where('timestamp', '<=', endTs)
          );
          const snap = await getCountFromServer(dateQ);
          return snap.data().count || 0;
        } catch (e: any) {
          console.warn(`Date range count for ${colName} failed:`, e?.message);
          return 0;
        }
      };

      const needSales = activeTab === 'sales' || activeTab === 'voids' || activeTab === 'ledger';
      const needReturns = activeTab === 'voids';
      const needTrans = activeTab === 'ledger';

      const [countSales, countTrans, countReturns] = await Promise.all([
        needSales ? safeCount('sales') : Promise.resolve(0),
        needTrans ? safeCount('financialTransactions') : Promise.resolve(0),
        needReturns ? safeCount('returnTransactions') : Promise.resolve(0),
      ]);

      return countSales + countTrans + countReturns;
    } catch (err: any) {
      console.warn("calculateSalesHistoryDocs top-level error:", err?.message);
      return 0;
    }
  };

  const fetchSalesHistoryFromCloud = async (sDate: string, eDate: string, targetTab = activeTab) => {
    setIsLoadingSalesRange(true);
    setLoading(true);
    const startTs = Timestamp.fromDate(new Date(`${sDate}T00:00:00.000`));
    const endTs = Timestamp.fromDate(new Date(`${eDate}T23:59:59.999`));

    const needSales = targetTab === 'sales' || targetTab === 'voids' || targetTab === 'ledger';
    const needReturns = targetTab === 'voids';
    const needTrans = targetTab === 'ledger';

    let nextSales: Sale[] = [];
    let nextReturns: any[] = [];
    let nextTrans: any[] = [];

    try {
      await Promise.all([
        needSales
          ? getDocs(
              query(
                collection(db, 'sales'),
                where('timestamp', '>=', startTs),
                where('timestamp', '<=', endTs),
                orderBy('timestamp', 'desc'),
                limit(2000)
              )
            ).then((snap) => {
              let list = snap.docs.map(d => ({ id: d.id, ...d.data() } as Sale));
              if (effectiveLocationId) list = list.filter(s => s.locationId === effectiveLocationId);
              nextSales = list;
            })
          : Promise.resolve(),
        needReturns
          ? getDocs(
              query(
                collection(db, 'returnTransactions'),
                where('timestamp', '>=', startTs),
                where('timestamp', '<=', endTs),
                orderBy('timestamp', 'desc'),
                limit(500)
              )
            ).then((snap) => {
              let list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
              if (effectiveLocationId) list = list.filter((r: any) => r.locationId === effectiveLocationId);
              nextReturns = list;
            })
          : Promise.resolve(),
        needTrans
          ? getDocs(
              query(
                collection(db, 'financialTransactions'),
                where('timestamp', '>=', startTs),
                where('timestamp', '<=', endTs),
                orderBy('timestamp', 'desc'),
                limit(2000)
              )
            ).then((snap) => {
              let list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
              if (effectiveLocationId) list = list.filter((t: any) => t.locationId === effectiveLocationId);
              nextTrans = list;
            })
          : Promise.resolve(),
      ]);

      setSales(nextSales);
      setReturnTransactions(nextReturns);
      setRawFinancialTransactions(nextTrans);
      setQueryDateRange({ start: sDate, end: eDate });
      setDateRange({ start: sDate, end: eDate });
      setGuardrailStartDate(sDate);
      setGuardrailEndDate(eDate);

      const cacheKey = buildReportCacheKey('sales-history', {
        subKey: targetTab,
        locationId: salesLocKey,
        startDate: sDate,
        endDate: eDate,
      });
      const saved = await setCachedReport<SalesHistoryCachePayload>(
        'sales-history',
        cacheKey,
        { sales: nextSales, returnTransactions: nextReturns, rawFinancialTransactions: nextTrans },
        {
          subKey: targetTab,
          locationId: salesLocKey,
          startDate: sDate,
          endDate: eDate,
          recordCount: nextSales.length + nextReturns.length + nextTrans.length,
        }
      );
      setSalesCacheInfo({ savedAt: saved.savedAt, recordCount: saved.recordCount });
    } catch (err) {
      console.warn('SalesHistory: Error fetching scoped range:', err);
    } finally {
      setIsLoadingSalesRange(false);
      setLoading(false);
    }
  };

  // Restore last cached sales history snapshot on mount ONLY when tab and branch match
  useEffect(() => {
    if (!profile || salesCacheInit) return;
    let active = true;

    (async () => {
      const exactKey = buildReportCacheKey('sales-history', {
        subKey: activeTab,
        locationId: salesLocKey,
        startDate: queryDateRange?.start || dateRange.start,
        endDate: queryDateRange?.end || dateRange.end,
      });
      const exactCached = await getCachedReport<SalesHistoryCachePayload>(exactKey);
      const lastCached = exactCached || await getLastCachedReport<SalesHistoryCachePayload>('sales-history');
      if (!active) return;

      if (lastCached && lastCached.locationId === salesLocKey && lastCached.subKey === activeTab) {
        setSales(lastCached.payload?.sales || []);
        setReturnTransactions(lastCached.payload?.returnTransactions || []);
        setRawFinancialTransactions(lastCached.payload?.rawFinancialTransactions || []);
        setQueryDateRange({ start: lastCached.startDate, end: lastCached.endDate });
        setDateRange({ start: lastCached.startDate, end: lastCached.endDate });
        setGuardrailStartDate(lastCached.startDate);
        setGuardrailEndDate(lastCached.endDate);
        setSalesCacheInfo({ savedAt: lastCached.savedAt, recordCount: lastCached.recordCount });
        setLoading(false);
      } else if (queryDateRange) {
        // Clear stale sessionStorage queryDateRange so bounded live listener can load this tab cleanly
        setQueryDateRange(null);
      }
      setSalesCacheInit(true);
    })();

    return () => {
      active = false;
    };
  }, [profile?.id, salesLocKey, salesCacheInit]);

  const handleCheckSalesHistoryCache = async (sDate: string, eDate: string, targetTab = activeTab): Promise<boolean> => {
    const cacheKey = buildReportCacheKey('sales-history', {
      subKey: targetTab,
      locationId: salesLocKey,
      startDate: sDate,
      endDate: eDate,
    });
    const cached = await getCachedReport<SalesHistoryCachePayload>(cacheKey);
    if (!cached) return false;
    setSales(cached.payload?.sales || []);
    setReturnTransactions(cached.payload?.returnTransactions || []);
    setRawFinancialTransactions(cached.payload?.rawFinancialTransactions || []);
    setQueryDateRange({ start: sDate, end: eDate });
    setDateRange({ start: sDate, end: eDate });
    setGuardrailStartDate(sDate);
    setGuardrailEndDate(eDate);
    setSalesCacheInfo({ savedAt: cached.savedAt, recordCount: cached.recordCount });
    return true;
  };

  const handleClearSalesHistoryCache = async () => {
    await clearReportCache('sales-history');
    setSalesCacheInfo(null);
    setQueryDateRange(null);
    setSales([]);
    setReturnTransactions([]);
    setRawFinancialTransactions([]);
  };

  const handleApplyGuardedDateRange = (sDate: string, eDate: string) => fetchSalesHistoryFromCloud(sDate, eDate, activeTab);

  const handleResetGuardedDateRange = () => {
    setQueryDateRange(null);
    setSalesCacheInfo(null);
    const today = getTodayDateRange();
    setDateRange(today);
    setGuardrailStartDate(today.start);
    setGuardrailEndDate(today.end);
    try {
      sessionStorage.removeItem(SALES_HISTORY_CACHE_KEY);
    } catch (e) {}
  };

  useEffect(() => {
    if (!profile) return;

    const unsubscribeTiers = onSnapshot(collection(db, 'priceTiers'), (snapshot) => {
      setPriceTiers(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as PriceTier)));
    }, (error) => {
      console.warn("SalesHistory: Error listening to priceTiers:", error);
    });

    const unsubscribePayments = onSnapshot(collection(db, 'paymentOptions'), (snapshot) => {
      setPaymentOptions(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as PaymentOption)));
    }, (error) => {
      console.warn("SalesHistory: Error listening to paymentOptions:", error);
    });

    const unsubscribeAccounts = onSnapshot(collection(db, 'accounts'), (snapshot) => {
      setAccounts(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    }, (error) => {
      console.warn("SalesHistory: Error listening to accounts:", error);
    });

    const unsubscribeUsers = onSnapshot(collection(db, 'users'), (snapshot) => {
      setUsersList(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    }, (error) => {
      console.warn("SalesHistory: Error listening to users:", error);
    });

    return () => {
      unsubscribeTiers();
      unsubscribePayments();
      unsubscribeAccounts();
      unsubscribeUsers();
    };
  }, [profile?.id, user?.uid]);

  useEffect(() => {
    if (!profile || !salesCacheInit || queryDateRange) return;
    if (activeTab !== 'sales' && activeTab !== 'voids' && activeTab !== 'ledger') return;

    let active = true;
    let unsub = () => {};
    setSalesFetchError(null);

    const isFatalAccessOrQuota = (err: any) => {
      const msg = String(err?.message || '').toLowerCase();
      return err?.code === 'resource-exhausted' || err?.code === 'permission-denied' || msg.includes('quota');
    };

    const attachFallback = () => {
      if (!active) return;
      const fallbackQ = query(collection(db, 'sales'), orderBy('timestamp', 'desc'), limit(300));
      unsub = onSnapshot(fallbackQ, (snapshot) => {
        let salesList = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Sale));
        if (effectiveLocationId) {
          salesList = salesList.filter(s => s.locationId === effectiveLocationId);
        }
        setSales(salesList);
        setLoading(false);
      }, (err: any) => {
        console.warn("SalesHistory: Fallback error listening to sales:", err);
        const msg = String(err?.message || '').toLowerCase();
        setSalesFetchError(
          err?.code === 'resource-exhausted' || msg.includes('quota')
            ? 'Firestore daily quota limit reached. Quota resets at midnight Pacific.'
            : 'Unable to load sales transactions right now.'
        );
        setLoading(false);
      });
    };

    const primaryQ = effectiveLocationId
      ? query(
          collection(db, 'sales'),
          where('locationId', '==', effectiveLocationId),
          orderBy('timestamp', 'desc'),
          limit(300)
        )
      : query(collection(db, 'sales'), orderBy('timestamp', 'desc'), limit(300));

    unsub = onSnapshot(primaryQ, (snapshot) => {
      let salesList = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Sale));
      if (effectiveLocationId) {
        salesList = salesList.filter(s => s.locationId === effectiveLocationId);
      }
      setSales(salesList);
      setLoading(false);
    }, (error: any) => {
      console.warn("SalesHistory: Error listening to sales:", error);
      if (effectiveLocationId && !isFatalAccessOrQuota(error)) {
        // Missing composite index on (locationId, timestamp) — fall back to recency query filtered by branch
        unsub();
        attachFallback();
      } else {
        const msg = String(error?.message || '').toLowerCase();
        setSalesFetchError(
          error?.code === 'resource-exhausted' || msg.includes('quota')
            ? 'Firestore daily quota limit reached. Quota resets at midnight Pacific.'
            : 'Unable to load sales transactions right now.'
        );
        setLoading(false);
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, [effectiveLocationId, profile?.id, queryDateRange, salesCacheInit, activeTab]);

  useEffect(() => {
    if (!profile) return;

    const pendingStatuses = ['pending', 'pending_total_approval', 'pending_promo_approval'];
    let active = true;
    let unsub = () => {};

    const sortAndSet = (docs: any[]) => {
      let list = docs.map(doc => ({ id: doc.id, ...doc.data() } as Sale));
      if (effectiveLocationId) {
        list = list.filter(s => s.locationId === effectiveLocationId);
      }
      list.sort((a, b) => {
        const timeA = parseTimestampDate(a.timestamp).getTime();
        const timeB = parseTimestampDate(b.timestamp).getTime();
        return timeB - timeA;
      });
      setPendingSales(list);
    };

    const attachFallback = () => {
      if (!active) return;
      const fallbackQ = query(collection(db, 'sales'), where('status', 'in', pendingStatuses));
      unsub = onSnapshot(fallbackQ, (snapshot) => sortAndSet(snapshot.docs), (err) => {
        console.warn("SalesHistory: Fallback pending sales query failed:", err);
      });
    };

    const primaryQ = effectiveLocationId
      ? query(
          collection(db, 'sales'),
          where('locationId', '==', effectiveLocationId),
          where('status', 'in', pendingStatuses)
        )
      : query(
          collection(db, 'sales'),
          where('status', 'in', pendingStatuses)
        );

    unsub = onSnapshot(primaryQ, (snapshot) => sortAndSet(snapshot.docs), (err: any) => {
      console.warn("Failed to query pending sales directly:", err);
      if (effectiveLocationId && err?.code !== 'resource-exhausted' && err?.code !== 'permission-denied') {
        unsub();
        attachFallback();
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, [effectiveLocationId, profile?.id]);

  useEffect(() => {
    if (!profile || !salesCacheInit || queryDateRange || activeTab !== 'voids') return;

    let active = true;
    let unsub = () => {};

    const attachFallback = () => {
      if (!active) return;
      const fallbackQ = query(collection(db, 'returnTransactions'), orderBy('timestamp', 'desc'), limit(200));
      unsub = onSnapshot(fallbackQ, (snapshot) => {
        let returnsList = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        if (effectiveLocationId) {
          returnsList = returnsList.filter((r: any) => r.locationId === effectiveLocationId);
        }
        setReturnTransactions(returnsList);
      }, (err) => {
        console.warn("SalesHistory: Fallback error listening to returnTransactions:", err);
      });
    };

    const primaryQ = effectiveLocationId
      ? query(
          collection(db, 'returnTransactions'),
          where('locationId', '==', effectiveLocationId),
          orderBy('timestamp', 'desc'),
          limit(200)
        )
      : query(collection(db, 'returnTransactions'), orderBy('timestamp', 'desc'), limit(200));

    unsub = onSnapshot(primaryQ, (snapshot) => {
      let returnsList = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      if (effectiveLocationId) {
        returnsList = returnsList.filter((r: any) => r.locationId === effectiveLocationId);
      }
      setReturnTransactions(returnsList);
    }, (error: any) => {
      console.warn("SalesHistory: Error listening to returnTransactions:", error);
      if (effectiveLocationId && error?.code !== 'resource-exhausted' && error?.code !== 'permission-denied') {
        unsub();
        attachFallback();
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, [effectiveLocationId, profile?.id, queryDateRange, salesCacheInit, activeTab]);

  useEffect(() => {
    if (!profile || !salesCacheInit || queryDateRange || activeTab !== 'ledger') return;
    const q = query(collection(db, 'financialTransactions'), orderBy('timestamp', 'desc'), limit(ledgerLimit));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      let list = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      if (effectiveLocationId) {
        list = list.filter((t: any) => t.locationId === effectiveLocationId);
      }
      setRawFinancialTransactions(list);
    }, (error: any) => {
      console.warn("Ledger error loading financial transactions:", error);
      const msg = String(error?.message || '').toLowerCase();
      if (error?.code === 'resource-exhausted' || msg.includes('quota')) {
        setSalesFetchError('Firestore daily quota limit reached. Quota resets at midnight Pacific.');
      }
    });
    return () => unsubscribe();
  }, [effectiveLocationId, profile?.id, ledgerLimit, queryDateRange, salesCacheInit, activeTab]);

  const getPaymentMethodName = React.useCallback((id: string, splits?: any[]) => {
    if (!id) return '';
    const idTrimmed = id.trim();
    const idLower = idTrimmed.toLowerCase();
    if (idLower === 'cash') return 'Cash';
    if (idLower === 'card') return 'Card';
    if (idLower === 'digital' || idLower === 'ewallet') return 'Digital / E-Wallet';
    if (idLower === 'bank') return 'Bank Transfer';
    if (idLower === 'pending') return 'Pending/Unpaid';
    if (idLower === 'split') return 'Split Payment';

    // 1. Match from paymentOptions
    const opt = paymentOptions.find(o => o.id === idTrimmed || o.name?.toLowerCase().trim() === idLower);
    if (opt && opt.name) return opt.name;

    // 2. Match from accounts
    const acc = accounts.find(a => a.id === idTrimmed || a.name?.toLowerCase().trim() === idLower);
    if (acc && acc.name) return acc.name;

    // 3. Match from supplied splits
    if (splits && splits.length > 0) {
      const matchingSplit = splits.find(split => 
        (split.methodId && split.methodId.trim() === idTrimmed) || 
        (split.methodName && split.methodName.toLowerCase().trim() === idLower)
      );
      if (matchingSplit && matchingSplit.methodName && matchingSplit.methodName !== matchingSplit.methodId) {
        return matchingSplit.methodName;
      }
    }

    // 4. Match from loaded sales splits
    for (const s of sales) {
      if (s.paymentSplits && s.paymentSplits.length > 0) {
        const matchingSplit = s.paymentSplits.find(split => split.methodId === idTrimmed);
        if (matchingSplit && matchingSplit.methodName && matchingSplit.methodName !== matchingSplit.methodId) {
          return matchingSplit.methodName;
        }
      }
    }

    // 5. Match from loaded rawFinancialTransactions
    for (const t of rawFinancialTransactions) {
      if (t.accountId === idTrimmed && t.accountName) {
        return t.accountName;
      }
      if (t.toAccountId === idTrimmed && t.toAccountName) {
        return t.toAccountName;
      }
    }

    if (idTrimmed.length < 15 && !idTrimmed.startsWith('acc_') && !idTrimmed.startsWith('opt_')) {
      return idTrimmed.charAt(0).toUpperCase() + idTrimmed.slice(1);
    }
    return idTrimmed;
  }, [accounts, paymentOptions, sales, rawFinancialTransactions]);

  const financeCashAccount = React.useMemo(() => {
    return accounts.find(a => a.name?.trim().toLowerCase() === 'cash') ||
           paymentOptions.find(o => o.name?.trim().toLowerCase() === 'cash') ||
           accounts.find(a => a.type === 'cash' && !a.name?.toLowerCase().includes('gcash')) ||
           paymentOptions.find(o => o.type === 'cash' && !o.name?.toLowerCase().includes('gcash'));
  }, [accounts, paymentOptions]);

  const financeCashId = financeCashAccount ? financeCashAccount.id : 'cash';

  const getUnifiedMethodId = React.useCallback((id: string) => {
    if (!id) return '';
    const idLower = id.toLowerCase().trim();
    if (id === financeCashId || idLower === 'cash') return financeCashId;
    
    // Find in paymentOptions
    const opt = paymentOptions.find(o => o.id === id || o.name?.toLowerCase().trim() === idLower);
    if (opt) {
      if (opt.id === financeCashId || opt.name?.toLowerCase().trim() === 'cash') {
        return financeCashId;
      }
      return opt.id;
    }

    // Find in accounts
    const acc = accounts.find(a => a.id === id || a.name?.toLowerCase().trim() === idLower);
    if (acc) {
      if (acc.id === financeCashId || acc.name?.toLowerCase().trim() === 'cash') {
        return financeCashId;
      }
      return acc.id;
    }

    return id;
  }, [paymentOptions, accounts, financeCashId]);

  const ledgerTransactions = useMemo(() => {
    // Set of all sale IDs to identify sale-related financial transactions
    const saleIdSet = new Set(sales.map(s => s.id));

    // 1. Transform active completed/returned/voided sales into Sale Record entries (representing the original income sale)
    const saleRecordEntries: any[] = [];
    sales
      .filter(s => s.status !== 'pending' && s.status !== 'pending_promo_approval' && s.status !== 'pending_total_approval' && !s.hideFromLedger)
      .forEach(sale => {
        const sellerName = usersList.find(u => u.id === sale.staffId)?.name || sale.staffName || 'Staff';
        const customerName = sale.customerDetails?.name || 'Walk-In';

        if (sale.paymentSplits && sale.paymentSplits.length > 0) {
          sale.paymentSplits.forEach((split, idx) => {
            const rawId = split.methodId || 'cash';
            const matchedAcc = accounts.find(a => a.id === rawId || a.name.toLowerCase() === rawId.toLowerCase());
            const accName = matchedAcc?.name || split.methodName || getPaymentMethodName(rawId);

            saleRecordEntries.push({
              id: `salerecord_${sale.id}_${idx}`,
              displayId: sale.id || 'N/A',
              saleId: sale.id,
              amount: split.amount || 0,
              type: 'income',
              category: 'Sales',
              description: `Sale Record #${(sale.id || '').substring(0, 8)}: ${customerName} (${split.methodName || 'Split'})`,
              reference: split.reference || sale.id,
              accountId: rawId,
              accountName: accName,
              locationId: sale.locationId || null,
              locationName: locations.find(l => l.id === sale.locationId)?.name || null,
              timestamp: sale.timestamp,
              createdBy: sale.staffId || 'anonymous',
              createdByName: sellerName,
              isSaleRecord: true
            });
          });
        } else {
          let accName = 'Sales Account';
          if (sale.paymentMethod) {
            const matchedAcc = accounts.find(a => a.id === sale.paymentMethod || a.name.toLowerCase() === sale.paymentMethod.toLowerCase());
            accName = matchedAcc?.name || getPaymentMethodName(sale.paymentMethod);
          }

          saleRecordEntries.push({
            id: `salerecord_${sale.id}`,
            displayId: sale.id || 'N/A',
            saleId: sale.id,
            amount: sale.total || 0,
            type: 'income',
            category: 'Sales',
            description: `Sale Record #${(sale.id || '').substring(0, 8)}: ${customerName}`,
            reference: sale.id,
            accountId: sale.paymentMethod || 'cash',
            accountName: accName,
            locationId: sale.locationId || null,
            locationName: locations.find(l => l.id === sale.locationId)?.name || null,
            timestamp: sale.timestamp,
            createdBy: sale.staffId || 'anonymous',
            createdByName: sellerName,
            isSaleRecord: true
          });
        }
      });

    // 2. Filter raw financial transactions to EXCLUDE regular sale income logs, but KEEP void transactions
    const nonSaleFinancials = rawFinancialTransactions.filter(t => {
      const descLower = (t.description || '').toLowerCase();
      const catLower = (t.category || '').toLowerCase();

      // Always include void transactions in the ledger
      const isVoidTx = descLower.includes('void') || catLower === 'returns' || catLower === 'voided sale' || t.isVoidTransaction;
      if (isVoidTx) return true;

      const hasSaleId = !!t.saleId || (!!t.reference && saleIdSet.has(t.reference));
      const isSalesCategory = catLower === 'sales' || catLower === 'sale' || catLower === 'pos sales' || catLower === 'pos' || catLower === 'pos sale';
      const isSaleDesc = descLower.includes('sale payment') || 
                         descLower.includes('approved sale') || 
                         descLower.includes('sale record') || 
                         descLower.includes('payment for sale') ||
                         descLower.includes('sale #');

      const isSaleRelated = hasSaleId || (isSalesCategory && t.type === 'income') || isSaleDesc;
      return !isSaleRelated;
    });

    // 3. For any sale marked as voided, ensure there is a void transaction in the ledger
    const fallbackVoidEntries: any[] = [];
    sales.filter(s => s.status === 'voided' && !s.voidExcludedFromLedger).forEach(sale => {
      const saleIdFull = (sale.id || '').toLowerCase();
      const saleIdPrefix = saleIdFull.substring(0, 8);

      const existingVoid = rawFinancialTransactions.some(t => {
        const isVoid = t.isVoidTransaction || 
          (t.description || '').toLowerCase().includes('void') || 
          (t.category || '').toLowerCase() === 'voided sale' ||
          (t.category || '').toLowerCase() === 'returns';
        if (!isVoid) return false;

        const tSaleId = (t.saleId || '').toLowerCase();
        const tRef = (t.reference || '').toLowerCase();
        const tDesc = (t.description || '').toLowerCase();

        return (
          tSaleId === saleIdFull ||
          tRef === saleIdFull ||
          (tSaleId && tSaleId.startsWith(saleIdPrefix)) ||
          (tRef && tRef.startsWith(saleIdPrefix)) ||
          tDesc.includes(saleIdFull) ||
          tDesc.includes(saleIdPrefix)
        );
      });

      if (!existingVoid) {
        let accName = 'Sales Account';
        if (sale.paymentMethod) {
          const matchedAcc = accounts.find(a => a.id === sale.paymentMethod || a.name.toLowerCase() === sale.paymentMethod.toLowerCase());
          accName = matchedAcc?.name || getPaymentMethodName(sale.paymentMethod);
        }

        fallbackVoidEntries.push({
          id: `void_${sale.id}`,
          displayId: `VOID-${(sale.id || '').substring(0, 8)}`,
          saleId: sale.id,
          amount: sale.total || 0,
          type: 'expense',
          category: 'Voided Sale',
          description: `Voided Sale: #${(sale.id || '').substring(0, 8)}`,
          reference: sale.id,
          accountId: sale.paymentMethod || 'cash',
          accountName: accName,
          locationId: sale.locationId || null,
          locationName: locations.find(l => l.id === sale.locationId)?.name || null,
          timestamp: sale.updatedAt || sale.timestamp,
          createdBy: sale.staffId || 'anonymous',
          createdByName: sale.staffName || 'Staff',
          isVoidTransaction: true
        });
      }
    });

    // 4. Combine and sort descending by timestamp
    return [...saleRecordEntries, ...nonSaleFinancials, ...fallbackVoidEntries].sort((a, b) => {
      const timeA = parseTimestampDate(a.timestamp).getTime();
      const timeB = parseTimestampDate(b.timestamp).getTime();
      return timeB - timeA;
    });
  }, [sales, rawFinancialTransactions, usersList, accounts, locations, getPaymentMethodName]);

  const handleOpenVoidDialog = (sale: Sale) => {
    if (!isAdmin && !isManager) {
      toast.error('Only administrators or managers can void sales');
      return;
    }
    setSaleToVoid(sale);
    
    // Find a good default account
    let defaultId = '';
    if (sale.paymentMethod && sale.paymentMethod !== 'split') {
      const matchingAccount = accounts.find(a => 
        a.id === sale.paymentMethod || 
        a.name.toLowerCase() === sale.paymentMethod.toLowerCase()
      );
      if (matchingAccount) {
        defaultId = matchingAccount.id;
      }
    } else if (sale.paymentSplits && sale.paymentSplits.length > 0) {
      const firstSplitId = sale.paymentSplits[0].methodId;
      const matchingAccount = accounts.find(a => a.id === firstSplitId);
      if (matchingAccount) {
        defaultId = matchingAccount.id;
      }
    }
    
    if (!defaultId && accounts.length > 0) {
      const cashAccount = accounts.find(a => a.name.toLowerCase() === 'cash' || a.id === 'cash');
      defaultId = cashAccount?.id || accounts[0]?.id || '';
    }
    
    setVoidAccountId(defaultId);
    setIsVoidDialogOpen(true);
  };

  const [approvingPromoId, setApprovingPromoId] = useState<string | null>(null);

  const handleApprovePromo = async (sale: Sale) => {
    if (!isAdmin && !isManager) {
      toast.error('Only administrators or managers can approve sales');
      return;
    }
    
    setApprovingPromoId(sale.id);
    
    try {
      const batch = writeBatch(db);
      const saleRef = doc(db, 'sales', sale.id);
      
      const nextStatus = sale.paymentMethod === 'pending' ? 'pending' : 'completed';

      // Process financial splits ONLY if the payment is NOT pending
      if (sale.paymentMethod !== 'pending') {
        let splitsToProcess: any[] = [];
        if (sale.paymentMethod === 'split' && sale.paymentSplits && sale.paymentSplits.length > 0) {
          const currentSplitSum = sale.paymentSplits.reduce((acc: number, s: any) => acc + (Number(s.amount) || 0), 0);
          if (currentSplitSum > 0 && Math.abs(currentSplitSum - sale.total) > 0.01) {
            let runningSum = 0;
            splitsToProcess = sale.paymentSplits.map((s: any, idx: number) => {
              if (idx === sale.paymentSplits.length - 1) {
                return { ...s, amount: Math.max(0, sale.total - runningSum) };
              }
              const scaledAmount = Math.round(((Number(s.amount) || 0) / currentSplitSum) * sale.total * 100) / 100;
              runningSum += scaledAmount;
              return { ...s, amount: scaledAmount };
            });
          } else {
            splitsToProcess = sale.paymentSplits;
          }
        } else if (sale.paymentMethod) {
          const matchedAccount = accounts.find(a => 
            a.id === sale.paymentMethod || 
            a.name.toLowerCase() === (sale.paymentSplits?.[0]?.methodName || '').toLowerCase()
          );
          const methodName = matchedAccount?.name || sale.paymentSplits?.[0]?.methodName || (sale.paymentMethod.charAt(0).toUpperCase() + sale.paymentMethod.slice(1));
          splitsToProcess = [{
            methodId: matchedAccount?.id || sale.paymentMethod,
            methodName: methodName,
            amount: sale.total
          }];
        }

        // Process each payment split
        const createdApprovalTx: any[] = [];
        const approveSteps: SyncOperationStep[] = [];
        const approveNow = Timestamp.now();
        for (const split of splitsToProcess) {
          const account = accounts.find(a => 
            a.id === split.methodId || 
            a.name.toLowerCase() === (split.methodName || '').toLowerCase()
          );
          const targetAccountId = account?.id || split.methodId;
          const accountName = account?.name || split.methodName || 'Sales Account';
          const currentBalance = account?.balance || 0;
          const newBalance = currentBalance + split.amount;

          const accountRef = doc(db, 'accounts', targetAccountId);
          batch.update(accountRef, {
            balance: increment(split.amount),
            lastUpdated: approveNow
          });
          approveSteps.push({
            kind: 'update',
            collection: 'accounts',
            docId: targetAccountId,
            data: { balance: fsIncrement(split.amount), lastUpdated: approveNow },
          });

          // Create financial transaction record
          const transRef = doc(collection(db, 'financialTransactions'));
          const finPayload = {
            amount: split.amount,
            type: 'income',
            accountId: targetAccountId,
            accountName: accountName,
            locationId: sale.locationId || null,
            locationName: locations.find(l => l.id === sale.locationId)?.name || null,
            category: 'Sales',
            description: sale.isTotalEdited 
              ? `Approved Sale (Edited Total) #${(sale.id || '').substring(0, 8)}: ${sale.customerDetails?.name || 'Walk-In'}`
              : `Approved Sale Promo #${(sale.id || '').substring(0, 8)}: ${sale.customerDetails?.name || 'Walk-In'}`,
            reference: split.reference || sale.id,
            saleId: sale.id,
            timestamp: approveNow,
            createdBy: profile?.id || 'anonymous',
            createdByName: profile?.name || 'Staff',
            accountBalance: newBalance
          };
          batch.set(transRef, finPayload);
          approveSteps.push({
            kind: 'set',
            collection: 'financialTransactions',
            docId: transRef.id,
            data: finPayload,
          });
          createdApprovalTx.push({ id: transRef.id, ...finPayload });
        }

        // Update the sale document status and record approval details
        const isPromo = sale.status === 'pending_promo_approval';
        const updateData: any = {
          status: nextStatus,
          updatedAt: approveNow
        };

        if (isPromo) {
          updateData.promoApprovedBy = profile?.name || 'Administrator';
          updateData.promoApprovedById = profile?.id || 'admin';
          updateData.promoApprovedAt = approveNow;
        } else {
          updateData.totalApprovedBy = profile?.name || 'Administrator';
          updateData.totalApprovedById = profile?.id || 'admin';
          updateData.totalApprovedAt = approveNow;
        }

        batch.update(saleRef, updateData);
        approveSteps.push({
          kind: 'update',
          collection: 'sales',
          docId: sale.id,
          data: updateData,
        });

        let queuedOffline = false;
        try {
          await batch.commit();
        } catch (commitErr: any) {
          if (!isQuotaOrNetworkError(commitErr)) throw commitErr;
          await enqueueTransaction({
            id: `approve_sale_${sale.id}`,
            txType: 'approve_sale',
            mode: 'batch',
            title: `${isPromo ? 'Approve Promo' : 'Approve Total'} #${(sale.id || '').substring(0, 8)}`,
            summary: `${sale.customerDetails?.name || 'Walk-In'} (${nextStatus})`,
            amount: Number(sale.total || 0),
            locationId: sale.locationId || null,
            locationName: locations.find(l => l.id === sale.locationId)?.name || null,
            createdBy: profile?.id || 'anonymous',
            createdByName: profile?.name || 'Staff',
            steps: approveSteps,
            lastError: isQuotaError(commitErr)
              ? 'Database daily limit reached. Will auto-sync when refreshed.'
              : 'Saved while offline. Will auto-sync when reconnected.',
          });
          queuedOffline = true;
        }

        updateSaleInSalesHistoryCache(sale.id, updateData, createdApprovalTx, sale.locationId).catch(() => {});
        setSales(prev => prev.map(s => s.id === sale.id ? { ...s, ...updateData } : s));
        if (createdApprovalTx.length > 0) {
          setRawFinancialTransactions(prev => [...createdApprovalTx, ...prev]);
        }

        if (!queuedOffline) {
          await logAction(
            profile, 
            isPromo ? 'APPROVE_PROMO_SALE' : 'APPROVE_TOTAL_SALE', 
            isPromo 
              ? `Approved promo for sale ${sale.id} with code ${sale.promoCode}`
              : `Approved edited total of ${settings.currency}${sale.total.toFixed(2)} for sale ${sale.id}`, 
            sale.id, 
            'sale'
          );
        }

        if (queuedOffline) {
          toast.warning('Approval saved locally — will auto-sync when database refreshes.');
        } else {
          toast.success(isPromo 
            ? `Promo code approved successfully for sale #${(sale.id || '').substring(0, 8)}`
            : `Edited total approved successfully for sale #${(sale.id || '').substring(0, 8)}`
          );
        }
        return;
      }

      // Update the sale document status and record approval details (pending payment case)
      const isPromo = sale.status === 'pending_promo_approval';
      const approvePendingNow = Timestamp.now();
      const updateData: any = {
        status: nextStatus,
        updatedAt: approvePendingNow
      };

      if (isPromo) {
        updateData.promoApprovedBy = profile?.name || 'Administrator';
        updateData.promoApprovedById = profile?.id || 'admin';
        updateData.promoApprovedAt = approvePendingNow;
      } else {
        updateData.totalApprovedBy = profile?.name || 'Administrator';
        updateData.totalApprovedById = profile?.id || 'admin';
        updateData.totalApprovedAt = approvePendingNow;
      }

      batch.update(saleRef, updateData);

      let queuedPendingOffline = false;
      try {
        await batch.commit();
      } catch (commitErr: any) {
        if (!isQuotaOrNetworkError(commitErr)) throw commitErr;
        await enqueueTransaction({
          id: `approve_sale_${sale.id}`,
          txType: 'approve_sale',
          mode: 'batch',
          title: `${isPromo ? 'Approve Promo' : 'Approve Total'} #${(sale.id || '').substring(0, 8)}`,
          summary: `${sale.customerDetails?.name || 'Walk-In'} (pending payment)`,
          amount: Number(sale.total || 0),
          locationId: sale.locationId || null,
          locationName: locations.find(l => l.id === sale.locationId)?.name || null,
          createdBy: profile?.id || 'anonymous',
          createdByName: profile?.name || 'Staff',
          steps: [{ kind: 'update', collection: 'sales', docId: sale.id, data: updateData }],
          lastError: isQuotaError(commitErr)
            ? 'Database daily limit reached. Will auto-sync when refreshed.'
            : 'Saved while offline. Will auto-sync when reconnected.',
        });
        queuedPendingOffline = true;
      }

      updateSaleInSalesHistoryCache(sale.id, updateData, [], sale.locationId).catch(() => {});
      setSales(prev => prev.map(s => s.id === sale.id ? { ...s, ...updateData } : s));

      if (!queuedPendingOffline) {
        await logAction(
          profile, 
          isPromo ? 'APPROVE_PROMO_SALE' : 'APPROVE_TOTAL_SALE', 
          isPromo 
            ? `Approved promo for sale ${sale.id} with code ${sale.promoCode}`
            : `Approved edited total of ${settings.currency}${sale.total.toFixed(2)} for sale ${sale.id}`, 
          sale.id, 
          'sale'
        );
      }

      if (queuedPendingOffline) {
        toast.warning('Approval saved locally — will auto-sync when database refreshes.');
      } else {
        toast.success(isPromo 
          ? `Promo code approved successfully for sale #${(sale.id || '').substring(0, 8)}`
          : `Edited total approved successfully for sale #${(sale.id || '').substring(0, 8)}`
        );
      }
    } catch (error) {
      console.error("Error approving promo sale:", error);
      toast.error('Failed to approve promo sale. Please inspect your database connection.');
      handleFirestoreError(error, OperationType.UPDATE, 'sales');
    } finally {
      setApprovingPromoId(null);
    }
  };

  const handleConfirmVoid = async () => {
    if (isVoidingRef.current || isVoiding) return;
    if (!saleToVoid || !voidAccountId) return;
    
    if (saleToVoid.status === 'voided') {
      toast.error('This sale has already been voided.');
      setIsVoidDialogOpen(false);
      setSaleToVoid(null);
      return;
    }

    const account = accounts.find(a => a.id === voidAccountId);
    if (!account) {
      toast.error('Selected account not found');
      return;
    }

    isVoidingRef.current = true;
    setIsVoiding(true);
    try {
      const writeRes = await executeUniformWrite({
        runWithReads: () =>
          authoritativeVoidSale({
            saleToVoid,
            voidAccountId,
            profile,
            locations,
            accounts,
          }),
        buildZeroReadSteps: () =>
          buildVoidSaleQueueSteps({
            saleToVoid,
            voidAccountId,
            profile,
            locations,
            accounts,
          }),
        queueMeta: {
          id: `void_sale_${saleToVoid.id}`,
          txType: 'void_sale',
          title: `Void Sale #${(saleToVoid.id || '').substring(0, 8)}`,
          summary: `Refund from ${account.name} (${saleToVoid.customerDetails?.name || 'Walk-In'})`,
          amount: Number(saleToVoid.total || 0),
          locationId: saleToVoid.locationId || null,
          locationName: locations.find(l => l.id === saleToVoid.locationId)?.name || null,
          createdBy: profile?.id || 'anonymous',
          createdByName: profile?.name || 'Staff',
        },
      });

      updateSaleInSalesHistoryCache(saleToVoid.id, { status: 'voided', updatedAt: Timestamp.now() }, [], saleToVoid.locationId).catch(() => {});
      setSales(prev => prev.map(s => s.id === saleToVoid.id ? { ...s, status: 'voided' } : s));

      if (writeRes.outcome !== 'queued') {
        await logAction(profile, 'VOID_SALE', `Voided sale: ${saleToVoid.id} (Deducted from ${account.name})`, saleToVoid.id, 'sale');
      }

      if (writeRes.outcome === 'queued') {
        toast.warning('Void saved locally — click Upload on Home once write limit resets.');
      } else if (writeRes.outcome === 'zero_read_write') {
        toast.success('Sale voided successfully (read-free mode). Stock restored and payment reversed.');
      } else {
        toast.success(writeRes.result?.message || 'Sale voided successfully. Stock has been returned and payments reversed.');
      }

      setIsVoidDialogOpen(false);
      setSaleToVoid(null);
      setSelectedSale(null);
    } catch (error: any) {
      console.error("Error voiding sale:", error);
      toast.error(error?.message || 'Failed to void sale. Please inspect your database connection.');
      handleFirestoreError(error, OperationType.UPDATE, 'sales');
    } finally {
      setIsVoiding(false);
      isVoidingRef.current = false;
    }
  };

  const handleConfirmReverseReturn = async () => {
    if (isReversingRef.current || isReversing) return;
    if (!returnToReverse) return;

    if (returnToReverse.totalRefund > 0 && !reverseAccountId) {
      toast.error('Please select an account to adjust');
      return;
    }

    const account = accounts.find(a => a.id === reverseAccountId);
    if (returnToReverse.totalRefund > 0 && !account) {
      toast.error('Selected account not found');
      return;
    }

    isReversingRef.current = true;
    setIsReversing(true);
    try {
      const buildReverseReturnSteps = (saleOverride?: Sale | null): SyncOperationStep[] => {
        const nowTs = Timestamp.now();
        const steps: SyncOperationStep[] = [];

        if (returnToReverse.totalRefund > 0 && account) {
          steps.push({
            kind: 'set',
            collection: 'accounts',
            docId: reverseAccountId,
            merge: true,
            data: {
              balance: fsIncrement(returnToReverse.totalRefund),
              lastUpdated: nowTs,
            },
          });

          const newTransId = generateFirestoreDocId('financialTransactions');
          steps.push({
            kind: 'set',
            collection: 'financialTransactions',
            docId: newTransId,
            data: {
              amount: returnToReverse.totalRefund,
              type: 'income',
              accountId: reverseAccountId,
              accountName: account.name,
              locationId: returnToReverse.locationId || null,
              locationName: locations.find(l => l.id === returnToReverse.locationId)?.name || null,
              category: 'Sales',
              description: `Reverse Return: Cancelled refund from Return #${(returnToReverse.id || '').substring(0, 8)}`,
              timestamp: nowTs,
              createdBy: profile?.id || 'anonymous',
              createdByName: profile?.name || 'Staff',
              accountBalance: (account.balance || 0) + returnToReverse.totalRefund,
            },
          });
        }

        for (const item of returnToReverse.items) {
          const prodId = item.productId || (item as any).id;
          if (item.restock && prodId) {
            const stockUpdates: Record<string, any> = {
              stock: fsIncrement(-item.quantity),
              updatedAt: nowTs,
            };
            if (returnToReverse.locationId) {
              stockUpdates[`stocks.${returnToReverse.locationId}`] = fsIncrement(-item.quantity);
            }
            steps.push({
              kind: 'update',
              collection: 'products',
              docId: prodId,
              data: stockUpdates,
            });
          }
        }

        const cachedSale = saleOverride ?? sales.find(s => s.id === returnToReverse.originalSaleId) ?? null;
        if (cachedSale && Array.isArray(cachedSale.items)) {
          const updatedItems = cachedSale.items.map(item => {
            const returnedItem = returnToReverse.items?.find(
              (i: any) => (i.productId || i.id) === (item.productId || (item as any).id)
            );
            if (returnedItem) {
              const currentReturned = item.returnedQuantity || 0;
              return {
                ...item,
                returnedQuantity: Math.max(0, currentReturned - returnedItem.quantity),
              };
            }
            return item;
          });
          const hasAnyReturnsLeft = updatedItems.some(i => (i.returnedQuantity || 0) > 0);
          steps.push({
            kind: 'update',
            collection: 'sales',
            docId: returnToReverse.originalSaleId,
            data: {
              items: updatedItems,
              status: hasAnyReturnsLeft ? 'partially_returned' : 'completed',
              updatedAt: nowTs,
            },
          });
        } else {
          steps.push({
            kind: 'update',
            collection: 'sales',
            docId: returnToReverse.originalSaleId,
            data: {
              status: 'completed',
              updatedAt: nowTs,
            },
          });
        }

        steps.push({
          kind: 'update',
          collection: 'returnTransactions',
          docId: returnToReverse.id,
          data: {
            status: 'voided',
            updatedAt: nowTs,
          },
        });

        return steps;
      };

      const writeRes = await executeUniformWrite({
        runWithReads: async () => {
          const batch = writeBatch(db);
          const nowTs = Timestamp.now();

          if (returnToReverse.totalRefund > 0 && account) {
            const accountRef = doc(db, 'accounts', reverseAccountId);
            batch.set(accountRef, {
              balance: increment(returnToReverse.totalRefund),
              lastUpdated: nowTs,
            }, { merge: true });

            const newTransRef = doc(collection(db, 'financialTransactions'));
            batch.set(newTransRef, {
              amount: returnToReverse.totalRefund,
              type: 'income',
              accountId: reverseAccountId,
              accountName: account.name,
              locationId: returnToReverse.locationId || null,
              locationName: locations.find(l => l.id === returnToReverse.locationId)?.name || null,
              category: 'Sales',
              description: `Reverse Return: Cancelled refund from Return #${(returnToReverse.id || '').substring(0, 8)}`,
              timestamp: nowTs,
              createdBy: profile?.id || 'anonymous',
              createdByName: profile?.name || 'Staff',
              accountBalance: (account.balance || 0) + returnToReverse.totalRefund,
            });
          }

          for (const item of returnToReverse.items) {
            const prodId = item.productId || (item as any).id;
            if (item.restock && prodId) {
              const productRef = doc(db, 'products', prodId);
              const stockUpdates: Record<string, any> = {
                stock: increment(-item.quantity),
                updatedAt: nowTs,
              };
              if (returnToReverse.locationId) {
                stockUpdates[`stocks.${returnToReverse.locationId}`] = increment(-item.quantity);
              }
              batch.update(productRef, stockUpdates);
            }
          }

          const saleRef = doc(db, 'sales', returnToReverse.originalSaleId);
          const saleSnap = await getDoc(saleRef);
          if (saleSnap.exists()) {
            const saleData = saleSnap.data() as Sale;
            const updatedItems = (saleData.items || []).map(item => {
              const returnedItem = returnToReverse.items?.find(
                (i: any) => (i.productId || i.id) === (item.productId || (item as any).id)
              );
              if (returnedItem) {
                const currentReturned = item.returnedQuantity || 0;
                return {
                  ...item,
                  returnedQuantity: Math.max(0, currentReturned - returnedItem.quantity),
                };
              }
              return item;
            });

            const hasAnyReturnsLeft = updatedItems.some(i => (i.returnedQuantity || 0) > 0);
            batch.update(saleRef, {
              items: updatedItems,
              status: hasAnyReturnsLeft ? 'partially_returned' : 'completed',
              updatedAt: nowTs,
            });
          } else {
            batch.update(saleRef, {
              status: 'completed',
              updatedAt: nowTs,
            });
          }

          const returnRef = doc(db, 'returnTransactions', returnToReverse.id);
          batch.update(returnRef, {
            status: 'voided',
            updatedAt: nowTs,
          });

          await batch.commit();
        },
        buildZeroReadSteps: () => buildReverseReturnSteps(),
        queueMeta: {
          id: `reverse_return_${returnToReverse.id}`,
          txType: 'reverse_return',
          title: `Reverse Return #${(returnToReverse.id || '').substring(0, 8)}`,
          summary: `Sale #${(returnToReverse.originalSaleId || '').substring(0, 8)}`,
          amount: Number(returnToReverse.totalRefund || 0),
          locationId: returnToReverse.locationId || null,
          locationName: locations.find(l => l.id === returnToReverse.locationId)?.name || null,
          createdBy: profile?.id || 'anonymous',
          createdByName: profile?.name || 'Staff',
        },
      });

      if (writeRes.outcome !== 'queued') {
        await logAction(
          profile,
          'VOID_RETURN',
          `Voided Return #${(returnToReverse.id || '').substring(0, 8)} for Sale #${(returnToReverse.originalSaleId || '').substring(0, 8)}: Stock decremented & refunded amount of ${settings.currency}${returnToReverse.totalRefund.toFixed(2)} adjusted`,
          returnToReverse.id,
          'return'
        );
      }

      if (writeRes.outcome === 'queued') {
        toast.warning('Return reversal saved locally — click Upload on Home once write limit resets.');
      } else if (writeRes.outcome === 'zero_read_write') {
        toast.success('Return transaction reversed successfully (read-free mode).');
      } else {
        toast.success('Return transaction reversed successfully.');
      }

      setIsReverseDialogOpen(false);
      setReturnToReverse(null);
      setSelectedReturn(null);
    } catch (error: any) {
      console.error("Error reversing return:", error);
      toast.error('Failed to reverse return transaction.');
    } finally {
      setIsReversing(false);
      isReversingRef.current = false;
    }
  };

  const handleConfirmDeleteLedgerEntry = async () => {
    if (!isAdmin) {
      toast.error('Only administrators have access to delete ledger entries.');
      setIsDeleteDialogOpen(false);
      setEntryToDelete(null);
      return;
    }
    if (isDeletingEntryRef.current || isDeletingEntry) return;
    if (!entryToDelete) return;

    isDeletingEntryRef.current = true;
    setIsDeletingEntry(true);

    try {
      const batch = writeBatch(db);

      // Case 1: Synthetic fallback void entry
      if (entryToDelete.id.startsWith('void_') && entryToDelete.saleId) {
        const saleRef = doc(db, 'sales', entryToDelete.saleId);
        batch.update(saleRef, {
          voidExcludedFromLedger: true,
          updatedAt: Timestamp.now()
        });

        await batch.commit();

        await logAction(
          profile,
          'DELETE_LEDGER_ENTRY',
          `Removed void line #${entryToDelete.displayId || entryToDelete.id} from Unified Ledger for Sale #${(entryToDelete.saleId || '').substring(0, 8)}`,
          entryToDelete.saleId,
          'sale'
        );

        toast.success('Void line removed from Unified Ledger');
      } 
      // Case 2: Synthetic sale record entry
      else if (entryToDelete.isSaleRecord && entryToDelete.saleId) {
        const saleRef = doc(db, 'sales', entryToDelete.saleId);
        batch.update(saleRef, {
          hideFromLedger: true,
          updatedAt: Timestamp.now()
        });

        await batch.commit();

        await logAction(
          profile,
          'DELETE_LEDGER_ENTRY',
          `Removed sale record line #${entryToDelete.displayId || entryToDelete.id} from Unified Ledger for Sale #${(entryToDelete.saleId || '').substring(0, 8)}`,
          entryToDelete.saleId,
          'sale'
        );

        toast.success('Sale record line removed from Unified Ledger');
      } 
      // Case 3: Real document in financialTransactions
      else {
        const transRef = doc(db, 'financialTransactions', entryToDelete.id);
        batch.delete(transRef);

        // Optional account balance adjustment
        if (adjustAccountBalance && entryToDelete.accountId && (entryToDelete.amount || 0) > 0) {
          const matchedAcc = accounts.find(a => a.id === entryToDelete.accountId || a.name.toLowerCase() === entryToDelete.accountId.toLowerCase());
          const targetAccId = matchedAcc ? matchedAcc.id : entryToDelete.accountId;
          
          if (targetAccId && targetAccId !== 'none') {
            const accRef = doc(db, 'accounts', targetAccId);
            const balanceDelta = entryToDelete.type === 'expense' 
              ? entryToDelete.amount 
              : entryToDelete.type === 'income' 
                ? -entryToDelete.amount 
                : 0;
            
            if (balanceDelta !== 0) {
              batch.set(accRef, {
                balance: increment(balanceDelta),
                lastUpdated: Timestamp.now()
              }, { merge: true });
            }
          }
        }

        await batch.commit();

        await logAction(
          profile,
          'DELETE_FINANCIAL_TRANSACTION',
          `Deleted ledger transaction #${entryToDelete.displayId || entryToDelete.id}: "${entryToDelete.description || entryToDelete.category || 'Transaction'}" (${settings.currency}${(entryToDelete.amount || 0).toFixed(2)}). Account balance reversed: ${adjustAccountBalance ? 'Yes' : 'No'}`,
          entryToDelete.id,
          'financialTransaction'
        );

        toast.success('Transaction deleted from Unified Ledger');
      }

      setIsDeleteDialogOpen(false);
      setEntryToDelete(null);
    } catch (error) {
      console.error('Error deleting ledger entry:', error);
      toast.error('Failed to delete ledger entry: ' + (error instanceof Error ? error.message : String(error)));
      handleFirestoreError(error, OperationType.DELETE, 'financialTransactions');
    } finally {
      setIsDeletingEntry(false);
      isDeletingEntryRef.current = false;
    }
  };

  const handleExportCSV = () => {
    let exportData: any[] = [];
    let filename = 'Sales_History';

    if (activeTab === 'sales') {
      exportData = filteredSales.map(s => ({
        ID: s.id,
        Date: format(parseTimestampDate(s.timestamp), 'yyyy-MM-dd HH:mm:ss'),
        Customer: s.customerDetails?.name || 'Walk-In',
        Location: locations.find(l => l.id === s.locationId)?.name || 'Unknown',
        Items: s.items.map(i => `${i.name} (x${i.quantity})`).join('; '),
        Subtotal: (s.subtotal ?? 0).toFixed(2),
        Discount: (s.discount ?? 0).toFixed(2),
        Tax: (s.tax ?? 0).toFixed(2),
        Total: (s.total ?? 0).toFixed(2),
        Status: s.status || 'completed'
      }));
      filename = 'Sales_Transactions';
    } else if (activeTab === 'voids') {
      exportData = filteredVoids.map(s => ({
        ID: s.id,
        Date: format(parseTimestampDate(s.timestamp), 'yyyy-MM-dd HH:mm:ss'),
        Customer: s.customerDetails?.name || 'Walk-In',
        Staff: usersList.find(u => u.id === s.staffId)?.name || s.staffName || 'Staff',
        Location: locations.find(l => l.id === s.locationId)?.name || s.locationName || 'Main',
        Items: s.items.map(i => `${i.name} (x${i.quantity})`).join('; '),
        Total_Voided: (s.total ?? 0).toFixed(2),
        Status: 'Voided'
      }));
      filename = 'Void_History';
    } else if (activeTab === 'pending') {
      exportData = filteredPendingSales.map(s => ({
        ID: s.id,
        Date: format(parseTimestampDate(s.timestamp), 'yyyy-MM-dd HH:mm:ss'),
        Customer: s.customerDetails?.name || 'Walk-In',
        Location: locations.find(l => l.id === s.locationId)?.name || 'Unknown',
        Items: s.items.map(i => `${i.name} (x${i.quantity})`).join('; '),
        Total: (s.total ?? 0).toFixed(2),
        Status: s.status || 'pending'
      }));
      filename = 'Pending_Payments';
    } else if (activeTab === 'ledger') {
      exportData = displayedLedger.map(t => ({
        ID: t.displayId || t.id,
        Date: format(parseTimestampDate(t.timestamp), 'yyyy-MM-dd HH:mm:ss'),
        Category: t.category || '',
        Description: t.description || '',
        Account: t.accountName || '',
        Amount: (t.amount ?? 0).toFixed(2),
        Type: t.type || ''
      }));
      filename = 'Unified_Ledger';
    }

    if (exportData.length === 0) {
      toast.error('No data available to export.');
      return;
    }

    exportToCSV(exportData, filename);
    toast.success(`${filename.replace('_', ' ')} exported`);
  };

  const handlePrintReceipt = (sale: Sale) => {
    // In a real app, this would open a formatted print window or send to a thermal printer
    // For now, we'll just trigger the window print
    window.print();
  };

  const handleMarkAsPaid = async () => {
    if (isPayingRef.current || isPaying) return;
    if (!selectedSale) return;

    if (isSplitPayment) {
      const splitTotal = paymentSplits.reduce((sum, s) => sum + (s.amount ?? 0), 0);
      if (Math.abs(splitTotal - selectedSale.total) > 0.01) {
        toast.error(`Split amounts (${settings.currency}${splitTotal.toFixed(2)}) must match total (${settings.currency}${selectedSale.total.toFixed(2)})`);
        return;
      }
    }
    
    isPayingRef.current = true;
    setIsPaying(true);
    try {
      const batch = writeBatch(db);
      const saleRef = doc(db, 'sales', selectedSale.id);
      
      let finalPaymentMethod = paymentDetails.methodId;
      let finalSplits = [];

      if (isSplitPayment) {
        finalPaymentMethod = 'split';
        finalSplits = paymentSplits.map(s => ({
          methodId: s.methodId,
          methodName: s.methodName,
          amount: s.amount,
          reference: s.reference || ''
        }));
      } else {
        const method = paymentOptions.find(o => o.id === paymentDetails.methodId);
        const methodName = method?.name || (paymentDetails.methodId.charAt(0).toUpperCase() + paymentDetails.methodId.slice(1));
        finalSplits = [{
          methodId: paymentDetails.methodId,
          methodName,
          amount: selectedSale.total,
          reference: paymentDetails.reference
        }];
      }

      const paidNow = Timestamp.now();
      const paidSteps: SyncOperationStep[] = [];
      const paidUpdateFields = {
        status: 'completed' as const,
        paymentMethod: finalPaymentMethod,
        paymentSplits: finalSplits,
        updatedAt: paidNow
      };

      // Update sale
      batch.update(saleRef, paidUpdateFields);
      paidSteps.push({
        kind: 'update',
        collection: 'sales',
        docId: selectedSale.id,
        data: paidUpdateFields,
      });

      // Update financial accounts
      const createdPaidTx: any[] = [];
      for (const split of finalSplits) {
        if (split.methodId) {
          const account = accounts.find(a => 
            a.id === split.methodId || 
            a.name.toLowerCase() === (split.methodName || '').toLowerCase()
          );
          const targetAccountId = account?.id || split.methodId;
          const accountName = account?.name || split.methodName || 'Sales Account';
          const currentBalance = account?.balance || 0;
          const newBalance = currentBalance + split.amount;

          const accountRef = doc(db, 'accounts', targetAccountId);
          batch.update(accountRef, {
            balance: increment(split.amount),
            lastUpdated: paidNow
          });
          paidSteps.push({
            kind: 'update',
            collection: 'accounts',
            docId: targetAccountId,
            data: { balance: fsIncrement(split.amount), lastUpdated: paidNow },
          });

          // Create financial transaction record
          const transRef = doc(collection(db, 'financialTransactions'));
          const finPayload = {
            amount: split.amount,
            type: 'income',
            accountId: targetAccountId,
            accountName: accountName,
            locationId: selectedSale.locationId || null,
            locationName: locations.find(l => l.id === selectedSale.locationId)?.name || null,
            category: 'Sales',
            description: selectedSale.isTotalEdited 
              ? `Sale Payment (Edited Total) #${(selectedSale.id || '').substring(0, 8)}: ${selectedSale.customerDetails?.name || 'Walk-In'}`
              : `Sale Payment #${(selectedSale.id || '').substring(0, 8)}: ${selectedSale.customerDetails?.name || 'Walk-In'}`,
            reference: split.reference || selectedSale.id,
            saleId: selectedSale.id,
            timestamp: paidNow,
            createdBy: profile?.id || 'anonymous',
            createdByName: profile?.name || 'Staff',
            accountBalance: newBalance
          };
          batch.set(transRef, finPayload);
          paidSteps.push({
            kind: 'set',
            collection: 'financialTransactions',
            docId: transRef.id,
            data: finPayload,
          });
          createdPaidTx.push({ id: transRef.id, ...finPayload });
        }
      }

      let queuedPaidOffline = false;
      try {
        await batch.commit();
      } catch (commitErr: any) {
        if (!isQuotaOrNetworkError(commitErr)) throw commitErr;
        await enqueueTransaction({
          id: `mark_paid_${selectedSale.id}`,
          txType: 'mark_sale_paid',
          mode: 'batch',
          title: `Mark Paid #${(selectedSale.id || '').substring(0, 8)}`,
          summary: `${selectedSale.customerDetails?.name || 'Walk-In'} via ${isSplitPayment ? 'Split' : finalSplits[0]?.methodName || 'Payment'}`,
          amount: Number(selectedSale.total || 0),
          locationId: selectedSale.locationId || null,
          locationName: locations.find(l => l.id === selectedSale.locationId)?.name || null,
          createdBy: profile?.id || 'anonymous',
          createdByName: profile?.name || 'Staff',
          steps: paidSteps,
          lastError: isQuotaError(commitErr)
            ? 'Database daily limit reached. Will auto-sync when refreshed.'
            : 'Saved while offline. Will auto-sync when reconnected.',
        });
        queuedPaidOffline = true;
      }

      updateSaleInSalesHistoryCache(selectedSale.id, paidUpdateFields, createdPaidTx, selectedSale.locationId).catch(() => {});
      setSales(prev => prev.map(s => s.id === selectedSale.id ? { ...s, ...paidUpdateFields } : s));
      if (createdPaidTx.length > 0) {
        setRawFinancialTransactions(prev => [...createdPaidTx, ...prev]);
      }
      if (!queuedPaidOffline) {
        await logAction(profile, 'MARK_SALE_PAID', `Marked sale ${selectedSale.id} as paid via ${isSplitPayment ? 'split' : finalSplits[0].methodName}`, selectedSale.id, 'sale');
      }
      
      if (queuedPaidOffline) {
        toast.warning('Payment saved locally — will auto-sync when database refreshes.');
      } else {
        toast.success('Sale marked as paid');
      }
      setIsPaymentDialogOpen(false);
      setSelectedSale(null);
    } catch (error) {
      console.error("Error marking sale as paid:", error);
      handleFirestoreError(error, OperationType.UPDATE, 'sales');
    } finally {
      setIsPaying(false);
      isPayingRef.current = false;
    }
  };

  const dynamicPaymentOptions = React.useMemo(() => {
    const list: { id: string; name: string }[] = [];
    const seenIds = new Set<string>();

    const addOption = (id: string, name?: string) => {
      if (!id || id === 'split' || id === 'pending') return;
      const cleanId = id.trim();
      const unifiedId = getUnifiedMethodId(cleanId) || cleanId;
      if (seenIds.has(unifiedId)) return;

      let resolvedName = name?.trim();
      if (!resolvedName || resolvedName === unifiedId) {
        resolvedName = getPaymentMethodName(unifiedId);
      }
      if ((!resolvedName || resolvedName === unifiedId) && cleanId !== unifiedId) {
        resolvedName = getPaymentMethodName(cleanId);
      }
      if (!resolvedName || resolvedName === unifiedId) {
        if (unifiedId === financeCashId) {
          resolvedName = financeCashAccount?.name || 'Cash';
        } else if (unifiedId.length < 15 && !unifiedId.startsWith('acc_') && !unifiedId.startsWith('opt_')) {
          resolvedName = unifiedId.charAt(0).toUpperCase() + unifiedId.slice(1);
        } else {
          resolvedName = unifiedId;
        }
      }

      seenIds.add(unifiedId);
      list.push({ id: unifiedId, name: resolvedName });
    };

    // 1. Cash option
    if (financeCashId) {
      addOption(financeCashId, financeCashAccount?.name || 'Cash');
    }

    // 2. All paymentOptions
    paymentOptions.forEach(opt => {
      if (opt.id) {
        addOption(opt.id, opt.name);
      }
    });

    // 3. All accounts
    accounts.forEach(acc => {
      if (acc.id) {
        addOption(acc.id, acc.name);
      }
    });

    // 4. Sales
    sales.forEach(sale => {
      if (sale.paymentMethod) {
        addOption(sale.paymentMethod);
      }
      if (sale.paymentSplits && sale.paymentSplits.length > 0) {
        sale.paymentSplits.forEach(split => {
          if (split.methodId) {
            addOption(split.methodId, split.methodName);
          }
        });
      }
    });

    // 5. Raw Financial Transactions
    rawFinancialTransactions.forEach(t => {
      if (t.accountId) {
        addOption(t.accountId, t.accountName);
      }
      if (t.toAccountId) {
        addOption(t.toAccountId, t.toAccountName);
      }
    });

    return list;
  }, [sales, paymentOptions, accounts, rawFinancialTransactions, getPaymentMethodName, getUnifiedMethodId, financeCashId, financeCashAccount]);

  const isMethodMatch = React.useCallback((
    mId?: string | null,
    mName?: string | null,
    filterId?: string,
    filterNameStr?: string
  ) => {
    if (!filterId || filterId === 'all') return true;
    if (!mId && !mName) return false;

    const filterUnified = getUnifiedMethodId(filterId);
    const filterNameLower = (filterNameStr || '').toLowerCase().trim();
    const isCashFilter = filterId === financeCashId || filterId === 'cash' || filterNameLower === 'cash';

    const mUnified = mId ? getUnifiedMethodId(mId) : '';
    const mNameLower = (mName || '').toLowerCase().trim();
    const mIdLower = (mId || '').toLowerCase().trim();

    if (isCashFilter) {
      // Must be a cash method/account, and NOT gcash or e-wallet or card
      if (mNameLower.includes('gcash') || mIdLower.includes('gcash')) return false;
      if (mId === financeCashId || mIdLower === 'cash' || mUnified === financeCashId) return true;
      if (mNameLower === 'cash' || mNameLower === 'petty cash' || mNameLower === 'cash on hand' || mNameLower === 'cash account' || mNameLower === 'cash drawer') return true;
      const words = mNameLower.split(/[\s_-]+/);
      if (words.includes('cash') && !mNameLower.includes('gcash')) return true;
      return false;
    }

    // Non-cash filter matching
    if (mId && (mId === filterId || mUnified === filterUnified)) return true;
    if (mNameLower && filterNameLower && mNameLower === filterNameLower) return true;

    return false;
  }, [financeCashId, getUnifiedMethodId]);

  const filteredSales = sales.filter(s => {
    // Search filter
    const searchLower = searchTerm.toLowerCase();
    const sellerName = (usersList.find(u => u.id === s.staffId)?.name || s.staffName || 'Staff').toLowerCase();
    const customerName = (s.customerDetails?.name || '').toLowerCase();
    const matchesSearch = s.id.toLowerCase().includes(searchLower) ||
      customerName.includes(searchLower) ||
      s.items.some(item => item.name.toLowerCase().includes(searchLower)) ||
      sellerName.includes(searchLower);

    // Date range filter (local-day boundaries so UTC offset never hides same-day checkouts)
    let matchesDate = true;
    if (dateRange.start) {
      const saleDate = parseTimestampDate(s.timestamp);
      matchesDate = matchesDate && saleDate >= parseLocalDateBound(dateRange.start, false);
    }
    if (dateRange.end) {
      const saleDate = parseTimestampDate(s.timestamp);
      matchesDate = matchesDate && saleDate <= parseLocalDateBound(dateRange.end, true);
    }

    // Payment filter
    let matchesPayment = true;
    if (paymentFilter !== 'all') {
      if (paymentFilter === 'split') {
        matchesPayment = s.paymentMethod === 'split';
      } else if (paymentFilter === 'pending') {
        matchesPayment = s.paymentMethod === 'pending' || s.status === 'pending';
      } else {
        const selectedOption = dynamicPaymentOptions.find(opt => opt.id === paymentFilter || opt.id === getUnifiedMethodId(paymentFilter));
        const filterName = (selectedOption ? selectedOption.name : getPaymentMethodName(paymentFilter)).toLowerCase().trim();

        const saleName = getPaymentMethodName(s.paymentMethod || '', s.paymentSplits);
        const matchesMain = isMethodMatch(s.paymentMethod, saleName, paymentFilter, filterName);

        const matchesSplit = s.paymentSplits?.some(split => {
          const splitName = getPaymentMethodName(split.methodId || '', s.paymentSplits);
          return isMethodMatch(split.methodId, splitName || split.methodName, paymentFilter, filterName);
        }) === true;

        matchesPayment = matchesMain || matchesSplit;
      }
    }

    return matchesSearch && matchesDate && matchesPayment;
  });

  const filteredVoids = sales.filter(s => {
    if (s.status !== 'voided') return false;
    const searchLower = searchTerm.toLowerCase();
    const sellerName = (usersList.find(u => u.id === s.staffId)?.name || s.staffName || 'Staff').toLowerCase();
    const customerName = (s.customerDetails?.name || '').toLowerCase();
    const matchesSearch = s.id.toLowerCase().includes(searchLower) ||
      customerName.includes(searchLower) ||
      (s.items && s.items.some(item => item.name.toLowerCase().includes(searchLower))) ||
      sellerName.includes(searchLower);

    let matchesDate = true;
    if (dateRange.start) {
      const saleDate = parseTimestampDate(s.timestamp);
      matchesDate = matchesDate && saleDate >= parseLocalDateBound(dateRange.start, false);
    }
    if (dateRange.end) {
      const saleDate = parseTimestampDate(s.timestamp);
      matchesDate = matchesDate && saleDate <= parseLocalDateBound(dateRange.end, true);
    }

    return matchesSearch && matchesDate;
  });

  const filteredPendingSales = pendingSales.filter(s => {
    const searchLower = searchTerm.toLowerCase();
    const pendingSellerName = (usersList.find(u => u.id === s.staffId)?.name || s.staffName || 'Staff').toLowerCase();
    const customerName = (s.customerDetails?.name || '').toLowerCase();
    const matchesSearch = s.id.toLowerCase().includes(searchLower) ||
      customerName.includes(searchLower) ||
      pendingSellerName.includes(searchLower) ||
      (s.items && s.items.some(item => item.name.toLowerCase().includes(searchLower)));

    let matchesDate = true;
    if (dateRange.start) {
      const saleDate = parseTimestampDate(s.timestamp);
      matchesDate = matchesDate && saleDate >= parseLocalDateBound(dateRange.start, false);
    }
    if (dateRange.end) {
      const saleDate = parseTimestampDate(s.timestamp);
      matchesDate = matchesDate && saleDate <= parseLocalDateBound(dateRange.end, true);
    }

    return matchesSearch && matchesDate;
  });

  const filteredLedger = ledgerTransactions.filter(t => {
    const searchLower = searchTerm.toLowerCase();
    const createdByLower = (t.createdByName || '').toLowerCase();
    const descLower = (t.description || '').toLowerCase();
    const catLower = (t.category || '').toLowerCase();
    const accLower = (t.accountName || '').toLowerCase();
    const toAccLower = (t.toAccountName || '').toLowerCase();
    const saleIdLower = (t.saleId || '').toLowerCase();
    const refLower = (t.reference || '').toLowerCase();
    const idLower = t.id.toLowerCase();
    const displayIdLower = (t.displayId || '').toLowerCase();

    const matchesSearch = idLower.includes(searchLower) ||
      displayIdLower.includes(searchLower) ||
      saleIdLower.includes(searchLower) ||
      refLower.includes(searchLower) ||
      descLower.includes(searchLower) ||
      catLower.includes(searchLower) ||
      accLower.includes(searchLower) ||
      toAccLower.includes(searchLower) ||
      createdByLower.includes(searchLower);

    let matchesDate = true;
    if (dateRange.start) {
      const tDate = parseTimestampDate(t.timestamp);
      matchesDate = matchesDate && tDate >= parseLocalDateBound(dateRange.start, false);
    }
    if (dateRange.end) {
      const tDate = parseTimestampDate(t.timestamp);
      matchesDate = matchesDate && tDate <= parseLocalDateBound(dateRange.end, true);
    }

    let matchesPayment = true;
    if (paymentFilter !== 'all') {
      const selectedOption = dynamicPaymentOptions.find(opt => opt.id === paymentFilter || opt.id === getUnifiedMethodId(paymentFilter));
      const filterName = (selectedOption ? selectedOption.name : getPaymentMethodName(paymentFilter)).toLowerCase().trim();

      const matchesAccount = isMethodMatch(t.accountId, t.accountName, paymentFilter, filterName);
      const matchesToAccount = isMethodMatch(t.toAccountId, t.toAccountName, paymentFilter, filterName);

      let matchesSplit = false;
      if (t.paymentSplits && Array.isArray(t.paymentSplits)) {
        matchesSplit = t.paymentSplits.some((s: any) => isMethodMatch(s.methodId, s.methodName, paymentFilter, filterName));
      }

      matchesPayment = matchesAccount || matchesToAccount || matchesSplit;
    }

    return matchesSearch && matchesDate && matchesPayment;
  });

  const userLedger = useMemo(() => {
    const currentUserId = user?.uid || profile?.id;
    return filteredLedger.filter(t => {
      if (!currentUserId) return false;
      const createdByStr = (t.createdBy || '').toLowerCase();
      const uidStr = currentUserId.toLowerCase();
      const createdByNameStr = (t.createdByName || '').toLowerCase();
      const profileNameStr = (profile?.name || '').toLowerCase();

      return createdByStr === uidStr || (profileNameStr && createdByNameStr === profileNameStr);
    });
  }, [filteredLedger, user?.uid, profile?.id, profile?.name]);

  const displayedLedger = useMemo(() => {
    if (isAdmin || isManager) return filteredLedger;
    return userLedger;
  }, [filteredLedger, userLedger, isAdmin, isManager]);

  const kpiLedger = useMemo(() => {
    return kpiIncludeAll ? filteredLedger : userLedger;
  }, [kpiIncludeAll, filteredLedger, userLedger]);

  const clearFiltersForTab = (targetTab = activeTab) => {
    setDateRange(getTodayDateRange());
    setPaymentFilter('all');
    setSearchTerm('');
    setCurrentPage(1);

    // Swap to cached snapshot for targetTab if present, otherwise re-enable bounded live listener
    if (targetTab === 'sales' || targetTab === 'voids' || targetTab === 'ledger') {
      const today = getTodayDateRange();
      handleCheckSalesHistoryCache(today.start, today.end, targetTab).then((hit) => {
        if (!hit) {
          setQueryDateRange(null);
          setSalesCacheInfo(null);
          setSalesFetchError(null);
        }
      });
    }
  };

  const clearFilters = () => clearFiltersForTab(activeTab);

  useEffect(() => {
    setCurrentPage(1);
  }, [activeTab, searchTerm, paymentFilter, dateRange.start, dateRange.end]);

  const activeList = useMemo(() => {
    if (activeTab === 'sales') return filteredSales;
    if (activeTab === 'voids') return filteredVoids;
    if (activeTab === 'ledger') return displayedLedger;
    return filteredPendingSales;
  }, [activeTab, filteredSales, filteredVoids, displayedLedger, filteredPendingSales]);

  const totalPages = Math.ceil(activeList.length / pageSize) || 1;
  const paginatedList = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return activeList.slice(start, start + pageSize);
  }, [activeList, currentPage, pageSize]);

  useEffect(() => {
    if (paymentFilter === 'cash' && financeCashId !== 'cash') {
      setPaymentFilter(financeCashId);
    }
  }, [financeCashId, paymentFilter]);

  const accountTotals = (() => {
    const totals: { [accountId: string]: { name: string; amount: number; type: string } } = {};
    
    // Initialize with cash account from Finance
    const cashName = financeCashAccount?.name || 'Cash';
    totals[financeCashId] = { name: cashName, amount: 0, type: 'cash' };

    // Initialize configured paymentOptions
    paymentOptions.forEach(opt => {
      const unifiedId = getUnifiedMethodId(opt.id);
      if (unifiedId === financeCashId) {
        return; // Merge/avoid duplicate 'Cash' options in KPI list
      }
      totals[unifiedId] = { name: opt.name, amount: 0, type: opt.type };
    });

    // Initialize configured accounts
    accounts.forEach(acc => {
      const unifiedId = getUnifiedMethodId(acc.id);
      if (unifiedId === financeCashId) {
        return;
      }
      if (!totals[unifiedId]) {
        totals[unifiedId] = { name: acc.name, amount: 0, type: acc.type || 'ewallet' };
      }
    });

    const activeSales = filteredSales.filter(s => s.status !== 'voided');

    activeSales.forEach(sale => {
      if (sale.paymentSplits && sale.paymentSplits.length > 0) {
        sale.paymentSplits.forEach(split => {
          const rawId = split.methodId || '';
          if (!rawId) return;
          const mId = getUnifiedMethodId(rawId) || rawId;
          if (!totals[mId]) {
            const resolvedName = mId === financeCashId ? cashName : (split.methodName || getPaymentMethodName(mId));
            totals[mId] = { 
              name: resolvedName, 
              amount: 0, 
              type: mId === financeCashId ? 'cash' : 'ewallet' 
            };
          }
          totals[mId].amount += split.amount || 0;
        });
      } else {
        const rawId = sale.paymentMethod || '';
        if (!rawId) return;
        const mId = getUnifiedMethodId(rawId) || rawId;
        if (!totals[mId]) {
          const opt = paymentOptions.find(o => o.id === mId);
          const acc = accounts.find(a => a.id === mId);
          const resolvedName = mId === financeCashId ? cashName : (opt?.name || acc?.name || getPaymentMethodName(mId));
          totals[mId] = { 
            name: resolvedName, 
            amount: 0, 
            type: mId === financeCashId ? 'cash' : (opt?.type || acc?.type || 'ewallet') 
          };
        }
        totals[mId].amount += sale.total || 0;
      }
    });

    return Object.values(totals);
  })();

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold text-slate-900 tracking-tight">Sales & Void History</h1>
          <p className="text-slate-500">View and manage past sales, voided transactions, and account ledgers.</p>
        </div>
        <Button variant="outline" className="gap-2 bg-white" onClick={handleExportCSV}>
          <Download className="w-4 h-4" />
          Export CSV
        </Button>
      </div>

      {/* Date Range Query Guardrail & Cost Estimator */}
      <DateRangeQueryGuardrail
        title="SALES HISTORY DATE RANGE GUARDRAIL"
        badgeLabel="Firestore Cost Protection"
        description="Checks browser cache first (0 reads). Fetches only the collections needed for the active tab and keeps them saved across refreshes until you click Refresh or Clear Cache."
        startDate={guardrailStartDate}
        endDate={guardrailEndDate}
        onStartDateChange={setGuardrailStartDate}
        onEndDateChange={setGuardrailEndDate}
        calculateDocCount={calculateSalesHistoryDocs}
        onCheckCache={(sDate, eDate) => handleCheckSalesHistoryCache(sDate, eDate, activeTab)}
        cacheInfo={salesCacheInfo}
        onRefreshFromCloud={(sDate, eDate) => fetchSalesHistoryFromCloud(sDate, eDate, activeTab)}
        onClearCache={handleClearSalesHistoryCache}
        targetEntityLabel={activeTab === 'ledger' ? 'sales & ledger records' : activeTab === 'voids' ? 'sales & return records' : 'sales records'}
        locationName={activeLocationName}
        isQueryApplied={!!queryDateRange}
        activeLoadedRange={queryDateRange}
        onApplyQuery={handleApplyGuardedDateRange}
        onReset={handleResetGuardedDateRange}
        disabled={isLoadingSalesRange}
        presets={[
          { label: 'Today', key: 'today' },
          { label: 'This Month', key: 'this_month' },
          { label: 'Last 30 Days', key: 'last_30_days' }
        ]}
      />

      {salesFetchError && (
        <div className="flex items-center gap-2.5 p-3 rounded-md border border-rose-200 bg-rose-50 text-xs font-medium text-rose-800">
          <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{salesFetchError}</span>
        </div>
      )}

      <div className="flex flex-col sm:flex-row items-center gap-4">
        <div className="relative flex-1 w-full">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <Input 
            className="pl-10 bg-white" 
            placeholder={
              activeTab === 'sales' ? "Search by Sale ID, Customer, or Product..." : 
              activeTab === 'voids' ? "Search by Sale ID, Customer, Staff, or Product..." : 
              activeTab === 'ledger' ? "Search ledger by description, account, category..." :
              "Search pending payments by Customer or ID..."
            } 
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <Button 
            variant="outline" 
            className={cn(
              "gap-2 bg-white flex-1 sm:flex-none",
              (dateRange.start || dateRange.end) && "border-indigo-600 text-indigo-600"
            )}
            onClick={() => setIsFilterDialogOpen(true)}
          >
            <CalendarIcon className="w-4 h-4" />
            Date Range
          </Button>
          {(activeTab === 'sales' || activeTab === 'ledger') && (
            <Button 
              variant="outline" 
              className={cn(
                "gap-2 bg-white flex-1 sm:flex-none",
                paymentFilter !== 'all' && "border-indigo-600 text-indigo-600"
              )}
              onClick={() => setIsFilterDialogOpen(true)}
            >
              <Filter className="w-4 h-4" />
              Payment
            </Button>
          )}
          {(searchTerm || dateRange.start || dateRange.end || paymentFilter !== 'all') && (
            <Button variant="ghost" className="text-xs text-slate-500 hover:text-rose-600 h-10 px-2" onClick={clearFilters}>
              <X className="w-3 h-3 mr-1" />
              Clear
            </Button>
          )}
        </div>
      </div>

      {/* Payment Method KPIs */}
      {activeTab === 'sales' && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-2">
          {/* Cash KPI */}
          <div className="bg-white rounded-2xl border border-slate-200/60 shadow-sm p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                Cash Sales
              </span>
              <span className="text-[10px] bg-slate-100 text-slate-600 font-bold px-2 py-0.5 rounded">Active Range</span>
            </div>
            <div>
              <span className="text-2xl font-black text-slate-900">
                {settings.currency}{accountTotals.filter(a => a.type === 'cash').reduce((sum, a) => sum + a.amount, 0).toFixed(2)}
              </span>
            </div>
            <div className="pt-2 border-t border-slate-100 space-y-1">
              {accountTotals.filter(a => a.type === 'cash').map((acc, i) => (
                <div key={i} className="flex justify-between text-xs text-slate-500">
                  <span>{acc.name}</span>
                  <span className="font-bold text-slate-800">{settings.currency}{acc.amount.toFixed(2)}</span>
                </div>
              ))}
            </div>
          </div>

          {/* E-Wallet KPI */}
          <div className="bg-white rounded-2xl border border-slate-200/60 shadow-sm p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-indigo-500" />
                E-Wallet Sales
              </span>
              <span className="text-[10px] bg-slate-100 text-slate-600 font-bold px-2 py-0.5 rounded">Active Range</span>
            </div>
            <div>
              <span className="text-2xl font-black text-slate-900">
                {settings.currency}{accountTotals.filter(a => a.type === 'ewallet').reduce((sum, a) => sum + a.amount, 0).toFixed(2)}
              </span>
            </div>
            <div className="pt-2 border-t border-slate-100 space-y-1">
              {accountTotals.filter(a => a.type === 'ewallet').length > 0 ? (
                accountTotals.filter(a => a.type === 'ewallet').map((acc, i) => (
                  <div key={i} className="flex justify-between text-xs text-slate-500">
                    <span>{acc.name}</span>
                    <span className="font-bold text-slate-800">{settings.currency}{acc.amount.toFixed(2)}</span>
                  </div>
                ))
              ) : (
                <div className="text-xs text-slate-400 italic">No e-wallet sales in this range</div>
              )}
            </div>
          </div>

          {/* Bank Transfer KPI */}
          <div className="bg-white rounded-2xl border border-slate-200/60 shadow-sm p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-blue-500" />
                Bank Sales
              </span>
              <span className="text-[10px] bg-slate-100 text-slate-600 font-bold px-2 py-0.5 rounded">Active Range</span>
            </div>
            <div>
              <span className="text-2xl font-black text-slate-900">
                {settings.currency}{accountTotals.filter(a => a.type === 'bank' || a.type === 'card').reduce((sum, a) => sum + a.amount, 0).toFixed(2)}
              </span>
            </div>
            <div className="pt-2 border-t border-slate-100 space-y-1">
              {accountTotals.filter(a => a.type === 'bank' || a.type === 'card').length > 0 ? (
                accountTotals.filter(a => a.type === 'bank' || a.type === 'card').map((acc, i) => (
                  <div key={i} className="flex justify-between text-xs text-slate-500">
                    <span>{acc.name}</span>
                    <span className="font-bold text-slate-800">{settings.currency}{acc.amount.toFixed(2)}</span>
                  </div>
                ))
              ) : (
                <div className="text-xs text-slate-400 italic">No bank transfer sales in this range</div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'ledger' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3.5 rounded-2xl border border-slate-200/80 shadow-xs">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
              <ShieldCheck className="w-4 h-4 text-[#1A2B4B]" />
              <span>KPI Summary Mode:</span>
              <span className="text-slate-500 font-normal">
                {kpiIncludeAll 
                  ? 'Showing store-wide totals for all transactions' 
                  : 'Showing totals for my transactions only'}
              </span>
            </div>

            <div className="flex items-center gap-2.5 self-end sm:self-auto">
              <span className="text-xs font-semibold text-slate-600">
                {kpiIncludeAll ? 'All Transactions' : 'My Totals Only'}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={kpiIncludeAll}
                onClick={() => setKpiIncludeAll(!kpiIncludeAll)}
                className={cn(
                  "relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-[#D4AF37]",
                  kpiIncludeAll ? "bg-[#1A2B4B]" : "bg-slate-300"
                )}
                title="Toggle KPI values between All Transactions and My Totals Only"
              >
                <span
                  className={cn(
                    "pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out",
                    kpiIncludeAll ? "translate-x-5" : "translate-x-0"
                  )}
                />
              </button>
            </div>
          </div>

          {!isAdmin && !isManager && (
            <div className="flex items-center gap-2.5 p-3 bg-indigo-50/90 border border-indigo-100 rounded-2xl text-xs text-indigo-900 font-medium">
              <ShieldCheck className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>
                <strong>Staff Access View:</strong> The table below displays transactions created by your account. Use the switch above to toggle the KPI summary between store-wide totals and your personal totals.
              </span>
            </div>
          )}

          <div className="grid grid-cols-3 gap-2 sm:gap-4">
            {/* Total Inflow KPI */}
            <div className="bg-white rounded-xl sm:rounded-2xl border border-slate-200/60 shadow-xs p-2.5 sm:p-5 space-y-1 sm:space-y-3 animate-in fade-in slide-in-from-bottom-2 duration-200 min-w-0">
              <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-1">
                <span className="text-[10px] sm:text-xs font-bold text-slate-500 uppercase tracking-tight sm:tracking-wider flex items-center gap-1 sm:gap-1.5 truncate">
                  <span className="w-4 h-4 sm:w-5 sm:h-5 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-600 shrink-0">
                    <ArrowDownLeft className="w-2.5 h-2.5 sm:w-3 sm:h-3" />
                  </span>
                  <span className="truncate">Cash In</span>
                </span>
                <span className="text-[9px] sm:text-[10px] bg-emerald-50 text-emerald-700 font-bold px-1.5 sm:px-2 py-0.5 rounded w-fit shrink-0">
                  {kpiIncludeAll ? 'All Store' : 'My Cash In'}
                </span>
              </div>
              <div>
                <span className="text-sm sm:text-2xl font-black text-slate-900 truncate block">
                  {settings.currency}{kpiLedger.filter(t => t.type === 'income').reduce((sum, t) => sum + (t.amount || 0), 0).toFixed(2)}
                </span>
              </div>
              <div className="hidden md:block pt-2 border-t border-slate-100 text-[11px] text-slate-400 truncate">
                Aggregate of sales receipts and reverse return adjustments.
              </div>
            </div>

            {/* Total Outflow KPI */}
            <div className="bg-white rounded-xl sm:rounded-2xl border border-slate-200/60 shadow-xs p-2.5 sm:p-5 space-y-1 sm:space-y-3 animate-in fade-in slide-in-from-bottom-2 duration-200 min-w-0">
              <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-1">
                <span className="text-[10px] sm:text-xs font-bold text-slate-500 uppercase tracking-tight sm:tracking-wider flex items-center gap-1 sm:gap-1.5 truncate">
                  <span className="w-4 h-4 sm:w-5 sm:h-5 rounded-full bg-rose-100 flex items-center justify-center text-rose-600 shrink-0">
                    <ArrowUpRight className="w-2.5 h-2.5 sm:w-3 sm:h-3" />
                  </span>
                  <span className="truncate">Cash Out</span>
                </span>
                <span className="text-[9px] sm:text-[10px] bg-rose-50 text-rose-700 font-bold px-1.5 sm:px-2 py-0.5 rounded w-fit shrink-0">
                  {kpiIncludeAll ? 'All Store' : 'My Cash Out'}
                </span>
              </div>
              <div>
                <span className="text-sm sm:text-2xl font-black text-slate-900 truncate block">
                  {settings.currency}{kpiLedger.filter(t => t.type === 'expense').reduce((sum, t) => sum + (t.amount || 0), 0).toFixed(2)}
                </span>
              </div>
              <div className="hidden md:block pt-2 border-t border-slate-100 text-[11px] text-slate-400 truncate">
                Aggregate of sales returns, void deductions, and recorded expenses.
              </div>
            </div>

            {/* Net Balance Change KPI */}
            <div className="bg-white rounded-xl sm:rounded-2xl border border-slate-200/60 shadow-xs p-2.5 sm:p-5 space-y-1 sm:space-y-3 animate-in fade-in slide-in-from-bottom-2 duration-200 min-w-0">
              <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-1">
                <span className="text-[10px] sm:text-xs font-bold text-slate-500 uppercase tracking-tight sm:tracking-wider flex items-center gap-1 sm:gap-1.5 truncate">
                  <span className="w-4 h-4 sm:w-5 sm:h-5 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-600 shrink-0">
                    <TrendingUp className="w-2.5 h-2.5 sm:w-3 sm:h-3" />
                  </span>
                  <span className="truncate">Net Impact</span>
                </span>
                <span className="text-[9px] sm:text-[10px] bg-indigo-50 text-indigo-700 font-bold px-1.5 sm:px-2 py-0.5 rounded w-fit shrink-0">
                  {kpiIncludeAll ? 'Store Tally' : 'My Tally'}
                </span>
              </div>
              <div>
                {(() => {
                  const inflow = kpiLedger.filter(t => t.type === 'income').reduce((sum, t) => sum + (t.amount || 0), 0);
                  const outflow = kpiLedger.filter(t => t.type === 'expense').reduce((sum, t) => sum + (t.amount || 0), 0);
                  const net = inflow - outflow;
                  return (
                    <span className={cn(
                      "text-sm sm:text-2xl font-black truncate block",
                      net >= 0 ? "text-emerald-600" : "text-rose-600"
                    )}>
                      {net >= 0 ? '+' : '-'}{settings.currency}{Math.abs(net).toFixed(2)}
                    </span>
                  );
                })()}
              </div>
              <div className="hidden md:block pt-2 border-t border-slate-100 text-[11px] text-slate-400 truncate">
                Net movement in and out (transfers neutral to overall cash).
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="flex border-b border-slate-200">
        <button
          onClick={() => {
            setActiveTab('sales');
            clearFiltersForTab('sales');
          }}
          className={cn(
            "pb-3 pt-1 px-4 text-sm font-bold border-b-2 transition-all relative",
            activeTab === 'sales'
              ? "border-indigo-600 text-indigo-600 font-extrabold"
              : "border-transparent text-slate-500 hover:text-slate-800"
          )}
        >
          Sales Transactions
        </button>
        <button
          onClick={() => {
            setActiveTab('voids');
            clearFiltersForTab('voids');
          }}
          className={cn(
            "pb-3 pt-1 px-4 text-sm font-bold border-b-2 transition-all relative",
            activeTab === 'voids'
              ? "border-indigo-600 text-indigo-600 font-extrabold"
              : "border-transparent text-slate-500 hover:text-slate-800"
          )}
        >
          Void History
        </button>
        {(isAdmin || isManager) && (
          <button
            onClick={() => {
              setActiveTab('pending');
              clearFiltersForTab('pending');
            }}
            className={cn(
              "pb-3 pt-1 px-4 text-sm font-bold border-b-2 transition-all relative flex items-center gap-1.5",
              activeTab === 'pending'
                ? "border-rose-600 text-rose-600 font-extrabold"
                : "border-transparent text-slate-500 hover:text-rose-600"
            )}
          >
            Pending Payments
            {pendingSales.length > 0 && (
              <span className="flex h-2 w-2 rounded-full bg-rose-500 animate-pulse" />
            )}
          </button>
        )}
        <button
          onClick={() => {
            setActiveTab('ledger');
            clearFiltersForTab('ledger');
          }}
          className={cn(
            "pb-3 pt-1 px-4 text-sm font-bold border-b-2 transition-all relative",
            activeTab === 'ledger'
              ? "border-indigo-600 text-indigo-600 font-extrabold"
              : "border-transparent text-slate-500 hover:text-slate-800"
          )}
        >
          Unified Ledger (New)
        </button>
      </div>

      <div className="bg-white rounded-xl border shadow-sm overflow-hidden w-full max-w-full">
        <div className="w-full overflow-x-auto min-w-0">
          <Table className="w-full text-xs min-w-[700px]">
            {activeTab === 'sales' ? (
            <>
              <TableHeader className="bg-slate-50">
                <TableRow>
                  <TableHead>Date & Time</TableHead>
                  <TableHead>Sale ID</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead>Seller</TableHead>
                  <TableHead>Items</TableHead>
                  <TableHead>Payment</TableHead>
                  <TableHead>Total</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={9} className="h-24 text-center">Loading transactions...</TableCell>
                  </TableRow>
                ) : filteredSales.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={9} className="h-24 text-center text-slate-500">No transactions found.</TableCell>
                  </TableRow>
                ) : (
              (paginatedList as Sale[]).map((sale) => (
                <TableRow key={sale.id} className="hover:bg-slate-50/50">
                  <TableCell className="whitespace-nowrap">
                    <div className="font-medium text-slate-900">
                      {format(toSafeDate(sale.timestamp), 'MMM dd, yyyy')}
                    </div>
                    <div className="text-xs text-slate-500">
                      {format(toSafeDate(sale.timestamp), 'HH:mm:ss')}
                    </div>
                  </TableCell>
                  <TableCell className="font-mono text-xs text-slate-500">{(sale.id || '').substring(0, 8)}...</TableCell>
                  <TableCell>
                    <div className="font-medium text-slate-900">{sale.customerDetails?.name || 'Walk-In'}</div>
                    <div className="text-[10px] text-slate-500 truncate max-w-[120px]">{sale.customerDetails?.city}</div>
                  </TableCell>
                  <TableCell className="text-xs">
                    <Badge variant="secondary" className="bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border-none">
                      {locations.find(l => l.id === sale.locationId)?.name || 'Unknown'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-xs font-semibold text-slate-600">
                    {usersList.find(u => u.id === sale.staffId)?.name || (sale as any).staffName || 'Staff'}
                  </TableCell>
                  <TableCell>
                    <div className="text-sm text-slate-900 max-w-[200px] truncate">
                      {sale.items.map(i => i.name).join(', ')}
                    </div>
                    <div className="text-xs text-slate-500">{sale.items.length} items</div>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col gap-1">
                      <Badge variant="outline" className={cn(
                        "capitalize border-slate-200 font-medium w-fit",
                        sale.status === 'voided' ? "bg-rose-50 text-rose-600 border-rose-200" : 
                        sale.status === 'returned' ? "bg-blue-50 text-blue-600 border-blue-200" :
                        sale.status === 'partially_returned' ? "bg-[#EEF2F6] text-[#475569] border-slate-200" :
                        sale.status === 'pending' ? "bg-amber-50 text-amber-600 border-amber-200" :
                        sale.status === 'pending_promo_approval' ? "bg-amber-100 text-amber-800 border-amber-300 animate-pulse" :
                        sale.status === 'pending_total_approval' ? "bg-indigo-100 text-indigo-800 border-indigo-300 animate-pulse" :
                        "bg-emerald-50 text-emerald-600 border-emerald-200"
                      )}>
                        {sale.status === 'voided' ? 'Voided' :
                         sale.status === 'returned' ? 'Returned' :
                         sale.status === 'partially_returned' ? 'Partially Returned' :
                         sale.status === 'pending' ? 'Pending' :
                         sale.status === 'pending_promo_approval' ? 'Pending Promo' :
                         sale.status === 'pending_total_approval' ? 'Pending Total' : 'Completed'}
                      </Badge>
                      
                      {sale.paymentSplits?.some(s => s.reference) && (
                        <div className="flex flex-col gap-0.5 mt-0.5 max-w-[150px]">
                          {sale.paymentSplits.filter(s => s.reference).map((s, idx) => (
                            <span key={idx} className="text-[9px] font-mono text-indigo-600 bg-indigo-50 px-1 py-0.5 rounded leading-none border border-indigo-100/30 truncate" title={`${s.methodName}: ${s.reference}`}>
                              Ref: {s.reference}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="font-bold text-slate-900">{settings.currency}{(sale.total ?? 0).toFixed(2)}</TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      {(sale.status === 'pending_promo_approval' || sale.status === 'pending_total_approval') && (isAdmin || isManager) && (
                        <Button 
                          className="bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] h-7 px-2 font-bold uppercase tracking-wider rounded-lg shadow-sm"
                          onClick={() => handleApprovePromo(sale)}
                          disabled={approvingPromoId === sale.id}
                        >
                          {approvingPromoId === sale.id ? 'Approving...' : 'Approve'}
                        </Button>
                      )}
                      <Button variant="ghost" size="icon" onClick={() => setSelectedSale(sale)}>
                        <Eye className="w-4 h-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
          </>
          ) : activeTab === 'voids' ? (
            <>
              <TableHeader className="bg-slate-50">
                <TableRow>
                  <TableHead>Date & Time</TableHead>
                  <TableHead>Sale / Void ID</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Staff</TableHead>
                  <TableHead>Voided Items</TableHead>
                  <TableHead>Voided Amount</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={8} className="h-24 text-center">Loading void history...</TableCell>
                  </TableRow>
                ) : filteredVoids.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="h-24 text-center text-slate-500">No voided transactions found.</TableCell>
                  </TableRow>
                ) : (
                  (paginatedList as Sale[]).map((sale) => (
                    <TableRow key={sale.id} className="hover:bg-slate-50/50">
                      <TableCell className="whitespace-nowrap">
                        <div className="font-medium text-slate-900">
                          {format(parseTimestampDate(sale.timestamp), 'MMM dd, yyyy')}
                        </div>
                        <div className="text-xs text-slate-500">
                          {format(parseTimestampDate(sale.timestamp), 'HH:mm:ss')}
                        </div>
                      </TableCell>
                      <TableCell className="font-mono text-xs font-semibold text-[#1A2B4B]">
                        #{(sale.id || '').substring(0, 8)}
                      </TableCell>
                      <TableCell className="text-xs">
                        <Badge variant="secondary" className="bg-indigo-50 text-[#1A2B4B] hover:bg-slate-100 border-none">
                          {locations.find(l => l.id === sale.locationId)?.name || (sale as any).locationName || 'Unknown'}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-medium text-slate-800">
                        {sale.customerDetails?.name || 'Walk-in Customer'}
                      </TableCell>
                      <TableCell className="text-slate-600 text-xs font-medium">
                        {usersList.find(u => u.id === sale.staffId)?.name || (sale as any).staffName || 'Staff'}
                      </TableCell>
                      <TableCell>
                        <div className="text-sm text-slate-900 max-w-[200px] truncate" title={sale.items?.map(i => `${i.name} (x${i.quantity})`).join(', ')}>
                          {sale.items?.map(i => `${i.name} (x${i.quantity})`).join(', ') || 'No items'}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="font-bold text-rose-600 mb-1">{settings.currency}{(sale.total ?? 0).toFixed(2)}</div>
                        <Badge variant="outline" className="bg-rose-50 text-rose-600 border-rose-200 capitalize font-medium text-[10px] py-0 px-1.5">
                          Voided
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <Button variant="ghost" size="icon" title="View Details" onClick={() => setSelectedSale(sale)}>
                          <Eye className="w-4 h-4 text-slate-500 hover:text-indigo-600" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </>
          ) : activeTab === 'ledger' ? (
            <>
              <TableHeader className="bg-slate-50">
                <TableRow>
                  <TableHead className="w-[14%] px-3 py-3 text-xs font-bold text-slate-700">Date & Time</TableHead>
                  <TableHead className="w-[12%] px-3 py-3 text-xs font-bold text-slate-700">Transaction ID</TableHead>
                  <TableHead className="w-[11%] px-3 py-3 text-xs font-bold text-slate-700">Category</TableHead>
                  <TableHead className={cn("px-3 py-3 text-xs font-bold text-slate-700", isAdmin ? "w-[23%]" : "w-[27%]")}>Description</TableHead>
                  <TableHead className={cn("px-3 py-3 text-xs font-bold text-slate-700", isAdmin ? "w-[13%]" : "w-[14%]")}>Account</TableHead>
                  <TableHead className="w-[11%] px-3 py-3 text-right text-xs font-bold text-slate-700">Money In (+)</TableHead>
                  <TableHead className="w-[11%] px-3 py-3 text-right text-xs font-bold text-slate-700">Money Out (-)</TableHead>
                  {isAdmin && (
                    <TableHead className="w-[6%] px-3 py-3 text-right text-xs font-bold text-slate-700">Actions</TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={isAdmin ? 8 : 7} className="h-24 text-center text-slate-500">Loading transactions...</TableCell>
                  </TableRow>
                ) : displayedLedger.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={isAdmin ? 8 : 7} className="h-24 text-center text-slate-500">
                      No transactions found for the selected period and payment mode.
                    </TableCell>
                  </TableRow>
                ) : (
                  (paginatedList as any[]).map((t) => {
                    const isIncome = t.type === 'income';
                    const isExpense = t.type === 'expense';
                    const isTransfer = t.type === 'transfer';
                    const date = parseTimestampDate(t.timestamp);

                    return (
                      <TableRow key={t.id} className="hover:bg-slate-50/50">
                        <TableCell className="px-3 py-2.5 text-xs overflow-hidden whitespace-nowrap">
                          <div className="font-semibold text-slate-900">
                            {format(date, 'MMM dd, yyyy')}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {format(date, 'HH:mm:ss')}
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-xs text-slate-500 px-3 py-2.5 truncate" title={t.displayId || t.id}>
                          <div>{(() => {
                            const raw = t.displayId || (t.id.startsWith('salerecord_') ? t.id.replace(/^salerecord_/, '') : t.id);
                            return raw.length > 12 ? `${raw.substring(0, 10)}...` : raw;
                          })()}</div>
                          {t.reference && t.reference !== (t.displayId || t.id) && (
                            <div className="text-[10px] text-indigo-600 truncate" title={t.reference}>Ref: {t.reference}</div>
                          )}
                        </TableCell>
                        <TableCell className="px-3 py-2.5 overflow-hidden">
                          <Badge variant="outline" className={cn(
                            "capitalize font-bold text-[10px] px-2 py-0.5 truncate max-w-full",
                            isIncome ? "bg-emerald-50 text-emerald-700 border-emerald-200" :
                            isExpense ? "bg-rose-50 text-rose-700 border-rose-200" :
                            "bg-blue-50 text-blue-700 border-blue-200"
                          )}>
                            {t.category || t.type}
                          </Badge>
                        </TableCell>
                        <TableCell className="px-3 py-2.5 text-slate-800 text-xs font-medium overflow-hidden">
                          <div className="line-clamp-2" title={t.description || 'No description'}>
                            {t.description || 'No description'}
                          </div>
                        </TableCell>
                        <TableCell className="px-3 py-2.5 text-xs font-semibold text-slate-700 overflow-hidden">
                          {isTransfer ? (
                            <div className="flex items-center gap-1 text-blue-600">
                              <span className="truncate">{t.accountName || 'Unknown'}</span>
                              <ArrowLeftRight className="w-3 h-3 shrink-0" />
                              <span className="truncate">{t.toAccountName || 'Unknown'}</span>
                            </div>
                          ) : (
                            <span className="truncate block">{t.accountName || 'Cash'}</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-bold text-emerald-600 text-xs px-3 py-2.5 whitespace-nowrap">
                          {isIncome ? `+${settings.currency}${(t.amount || 0).toFixed(2)}` : '—'}
                        </TableCell>
                        <TableCell className="text-right font-bold text-rose-600 text-xs px-3 py-2.5 whitespace-nowrap">
                          {isExpense ? `-${settings.currency}${(t.amount || 0).toFixed(2)}` : '—'}
                        </TableCell>
                        {isAdmin && (
                          <TableCell className="text-right px-3 py-2.5 whitespace-nowrap">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                              title="Delete line from ledger"
                              onClick={() => {
                                setEntryToDelete(t);
                                setAdjustAccountBalance(true);
                                setIsDeleteDialogOpen(true);
                              }}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </>
          ) : (
            <>
              <TableHeader className="bg-slate-50">
                <TableRow>
                  <TableHead>Date & Time</TableHead>
                  <TableHead>Sale ID</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead>Seller</TableHead>
                  <TableHead>Items</TableHead>
                  <TableHead>Payment</TableHead>
                  <TableHead>Total</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {loading ? (
                  <TableRow>
                    <TableCell colSpan={9} className="h-24 text-center">Loading pending payments...</TableCell>
                  </TableRow>
                ) : filteredPendingSales.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={9} className="h-24 text-center text-slate-500">No pending payments found.</TableCell>
                  </TableRow>
                ) : (
                  (paginatedList as Sale[]).map((sale) => (
                    <TableRow key={sale.id} className="hover:bg-slate-50/50">
                      <TableCell className="whitespace-nowrap">
                        <div className="font-medium text-slate-900">
                          {format(toSafeDate(sale.timestamp), 'MMM dd, yyyy')}
                        </div>
                        <div className="text-xs text-slate-500">
                          {format(toSafeDate(sale.timestamp), 'HH:mm:ss')}
                        </div>
                      </TableCell>
                      <TableCell className="font-mono text-xs text-slate-500">{(sale.id || '').substring(0, 8)}...</TableCell>
                      <TableCell>
                        <div className="font-medium text-slate-900">{sale.customerDetails?.name || 'Walk-In'}</div>
                        <div className="text-[10px] text-slate-500 truncate max-w-[120px]">{sale.customerDetails?.city}</div>
                      </TableCell>
                      <TableCell className="text-xs">
                        <Badge variant="secondary" className="bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border-none">
                          {locations.find(l => l.id === sale.locationId)?.name || 'Unknown'}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs font-semibold text-slate-600">
                        {usersList.find(u => u.id === sale.staffId)?.name || (sale as any).staffName || 'Staff'}
                      </TableCell>
                      <TableCell>
                        <div className="text-sm text-slate-900 max-w-[200px] truncate">
                          {sale.items.map(i => i.name).join(', ')}
                        </div>
                        <div className="text-xs text-slate-500">{sale.items.length} items</div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="capitalize border-slate-200 font-medium bg-amber-50 text-amber-600 border-amber-200 animate-pulse">
                          Pending
                        </Badge>
                      </TableCell>
                      <TableCell className="font-bold text-slate-900">{settings.currency}{(sale.total ?? 0).toFixed(2)}</TableCell>
                      <TableCell className="text-right">
                        <Button variant="ghost" size="icon" onClick={() => setSelectedSale(sale)}>
                          <Eye className="w-4 h-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </>
          )}
        </Table>

        <DataTablePagination
          currentPage={currentPage}
          totalPages={totalPages}
          pageSize={pageSize}
          totalItems={activeList.length}
          onPageChange={setCurrentPage}
          onPageSizeChange={size => {
            setPageSize(size);
            setCurrentPage(1);
          }}
        />
      </div>
    </div>

    {/* Filter Dialog */}
      <Dialog open={isFilterDialogOpen} onOpenChange={setIsFilterDialogOpen}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Filter className="w-5 h-5 text-indigo-600" />
              Advanced Filters
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-6 py-4">
            <div className="space-y-4">
              <Label className="text-xs uppercase font-black text-slate-400 tracking-widest">Date Range</Label>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label className="text-[10px] text-slate-500">From</Label>
                  <Input 
                    type="date" 
                    value={dateRange.start} 
                    onChange={(e) => setDateRange(prev => ({ ...prev, start: e.target.value }))}
                    className="h-10 text-xs"
                  />
                </div>
                <div className="space-y-2">
                  <Label className="text-[10px] text-slate-500">To</Label>
                  <Input 
                    type="date" 
                    value={dateRange.end} 
                    onChange={(e) => setDateRange(prev => ({ ...prev, end: e.target.value }))}
                    className="h-10 text-xs"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-3">
              <Label className="text-xs uppercase font-black text-slate-400 tracking-widest">Payment Method</Label>
              <Select value={paymentFilter} onValueChange={setPaymentFilter}>
                <SelectTrigger className="h-12 rounded-xl">
                  <SelectValue placeholder="Select method">
                    {paymentFilter === 'all' 
                      ? 'All Methods' 
                      : (dynamicPaymentOptions.find(opt => opt.id === paymentFilter || opt.id === getUnifiedMethodId(paymentFilter))?.name || 
                         getPaymentMethodName(paymentFilter) || 
                         'Select method')}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Methods</SelectItem>
                  {dynamicPaymentOptions.map(opt => (
                    <SelectItem key={opt.id} value={opt.id}>{opt.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="pt-4 flex flex-col gap-3">
              <Button onClick={() => setIsFilterDialogOpen(false)} className="w-full bg-indigo-600 hover:bg-indigo-700 h-12 rounded-xl font-bold">
                Apply Filters
              </Button>
              <Button variant="ghost" onClick={clearFilters} className="text-slate-500 font-bold">
                Reset All
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Sale Detail Dialog */}
      <Dialog open={!!selectedSale} onOpenChange={() => setSelectedSale(null)}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>Sale Details</DialogTitle>
          </DialogHeader>
          {selectedSale && (
            <div className="space-y-6 py-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-slate-500 uppercase tracking-wider font-bold">Customer</p>
                  <p className="text-sm font-bold text-indigo-600">{selectedSale.customerDetails?.name || 'Walk-In'}</p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-slate-500 uppercase tracking-wider font-bold">Location</p>
                  <p className="text-sm">{locations.find(l => l.id === selectedSale.locationId)?.name || 'Unknown'}</p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-slate-500 uppercase tracking-wider font-bold">Transaction ID</p>
                  <p className="font-mono text-xs text-slate-700">{selectedSale.id}</p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-slate-500 uppercase tracking-wider font-bold">Sold By</p>
                  <p className="text-sm font-medium text-slate-700">
                    {usersList.find(u => u.id === selectedSale.staffId)?.name || selectedSale.staffName || 'Staff'}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-slate-500 uppercase tracking-wider font-bold">Order Type</p>
                  <Badge variant="outline" className={cn(
                    "mt-0.5 font-bold uppercase text-[9px] tracking-wide",
                    selectedSale.saleType === 'online' 
                      ? "text-blue-600 border-blue-200 bg-blue-50 hover:bg-blue-50" 
                      : "text-amber-600 border-amber-200 bg-amber-50 hover:bg-amber-50"
                  )}>
                    {selectedSale.saleType === 'online' ? '🌐 Online' : '🏪 In-Store'}
                  </Badge>
                </div>
                {selectedSale.saleType === 'online' && (
                  <div className="text-right">
                    <p className="text-xs text-slate-500 uppercase tracking-wider font-bold">Delivery Fee</p>
                    <p className="text-sm font-bold text-slate-800">
                      {settings.currency}{(selectedSale.deliveryFee ?? 0).toFixed(2)}
                    </p>
                  </div>
                )}
              </div>

              <div className="flex justify-between items-center bg-slate-50 p-2.5 rounded-lg border">
                <span className="text-xs text-slate-500 font-bold uppercase tracking-wider">Transaction Date</span>
                <span className="text-xs font-semibold text-slate-800">
                  {format(toSafeDate(selectedSale.timestamp), 'MMM dd, yyyy HH:mm:ss')}
                </span>
              </div>

              <div className="border rounded-lg overflow-hidden">
                <Table>
                  <TableHeader className="bg-slate-50">
                    <TableRow>
                      <TableHead>Item</TableHead>
                      <TableHead>Tier</TableHead>
                      <TableHead className="text-center">Qty</TableHead>
                      <TableHead className="text-right">Price</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {selectedSale.items.map((item, idx) => (
                      <TableRow key={idx}>
                        <TableCell className="text-sm">
                          <div>{item.name}</div>
                          {item.originalPrice !== item.price && (
                            <div className="text-[10px] text-muted-foreground line-through">
                              {settings.currency}{(item.originalPrice ?? 0).toFixed(2)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-[10px] text-slate-500 font-medium">
                          {item.tierId ? priceTiers.find(t => t.id === item.tierId)?.name || 'Custom Tier' : 'Retail'}
                        </TableCell>
                        <TableCell className="text-center text-sm">
                          <div>{item.quantity}</div>
                          {item.returnedQuantity && item.returnedQuantity > 0 ? (
                            <div className="text-[10px] text-rose-500 font-bold whitespace-nowrap">
                              (-{item.returnedQuantity} returned)
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-right text-sm font-medium">{settings.currency}{(item.subtotal ?? 0).toFixed(2)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              <div className="space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="text-slate-500 font-medium">Gross Subtotal</span>
                  <span className="font-bold">{settings.currency}{(selectedSale.subtotal ?? 0).toFixed(2)}</span>
                </div>
                {selectedSale.discount > 0 && (
                  <div className="flex justify-between text-sm text-rose-500">
                    <span className="text-slate-500 font-medium">Promo Discount {selectedSale.promoCode ? `(${selectedSale.promoCode})` : ''}</span>
                    <span className="font-bold">-{settings.currency}{(selectedSale.discount ?? 0).toFixed(2)}</span>
                  </div>
                )}
                {selectedSale.saleType === 'online' && (
                  <div className="flex justify-between text-sm text-slate-600">
                    <span className="text-slate-500 font-medium">Delivery Fee</span>
                    <span className="font-bold">+{settings.currency}{(selectedSale.deliveryFee ?? 0).toFixed(2)}</span>
                  </div>
                )}
                <div className="flex justify-between text-[11px] text-slate-400 italic">
                  <span>VAT Component (12% Included)</span>
                  <span>{settings.currency}{(selectedSale.tax ?? 0).toFixed(2)}</span>
                </div>
                <Separator />
                <div className="flex justify-between text-xl font-bold">
                  <span className="text-slate-900">Total Amount Due</span>
                  <span className="text-indigo-600 font-black">{settings.currency}{(selectedSale.total ?? 0).toFixed(2)}</span>
                </div>
              </div>

              <div className="flex flex-col gap-4 pt-4">
                <div className="space-y-3">
                  <Label className="text-[10px] font-bold uppercase text-slate-400 tracking-wider">Payment Breakdown</Label>
                  <div className="flex flex-wrap gap-2">
                    {selectedSale.paymentSplits?.map((split, i) => (
                      <Badge key={i} variant="secondary" className="gap-1 flex-col items-start p-2 h-auto bg-slate-100 border-none">
                        <div className="flex items-center gap-1.5">
                          <div className="w-1.5 h-1.5 rounded-full bg-[#1A2B4B]" />
                          <span className="text-[10px] font-black uppercase text-[#1A2B4B]">{split.methodName}</span>
                        </div>
                        <span className="font-bold text-sm">{settings.currency}{(split.amount ?? 0).toFixed(2)}</span>
                        {split.reference && (
                          <div className="mt-1 px-1.5 py-0.5 bg-white/50 rounded border border-slate-200/50">
                            <span className="text-[9px] font-medium text-slate-500">Ref: {split.reference}</span>
                          </div>
                        )}
                      </Badge>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Badge 
                    variant="outline" 
                    className={cn(
                      "h-8 px-4 font-bold uppercase tracking-wider",
                      selectedSale.status === 'voided' 
                        ? "text-rose-600 border-rose-200 bg-rose-50" 
                        : selectedSale.status === 'returned'
                        ? "text-blue-600 border-blue-200 bg-blue-50"
                        : selectedSale.status === 'partially_returned'
                        ? "text-indigo-600 border-indigo-200 bg-indigo-50"
                        : selectedSale.status === 'pending'
                        ? "text-amber-600 border-amber-200 bg-amber-50"
                        : selectedSale.status === 'pending_promo_approval'
                        ? "text-amber-800 border-amber-300 bg-amber-100 animate-pulse"
                        : selectedSale.status === 'pending_total_approval'
                        ? "text-indigo-800 border-indigo-300 bg-indigo-100 animate-pulse"
                        : "text-emerald-600 border-emerald-200 bg-emerald-50"
                    )}
                  >
                    {selectedSale.status === 'voided' ? 'Voided' : 
                     selectedSale.status === 'returned' ? 'Returned' :
                     selectedSale.status === 'partially_returned' ? 'Partially Returned' :
                     selectedSale.status === 'pending' ? 'Pending' :
                     selectedSale.status === 'pending_promo_approval' ? 'Pending Promo' :
                     selectedSale.status === 'pending_total_approval' ? 'Pending Total' : 'Completed'}
                  </Badge>
                </div>
                <div className="flex justify-end gap-2">
                  {(selectedSale.status === 'pending_promo_approval' || selectedSale.status === 'pending_total_approval') && (isAdmin || isManager) && (
                    <Button 
                      variant="default"
                      size="sm"
                      className="gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                      onClick={() => {
                        handleApprovePromo(selectedSale);
                        setSelectedSale(null);
                      }}
                      disabled={approvingPromoId === selectedSale.id}
                    >
                      {approvingPromoId === selectedSale.id ? 'Approving...' : 'Approve Transaction'}
                    </Button>
                  )}
                  {selectedSale.status === 'pending' && (
                    <Button 
                      variant="default"
                      size="sm"
                      className="gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                      onClick={() => setIsPaymentDialogOpen(true)}
                    >
                      Collect Payment
                    </Button>
                  )}
                  {(isAdmin || isManager) && selectedSale.status !== 'voided' && selectedSale.status !== 'returned' && (
                    <>
                      <Button 
                        variant="outline" 
                        size="sm" 
                        className="gap-2 border-amber-200 hover:bg-amber-50 text-amber-700 font-bold"
                        onClick={() => setIsReturnOpen(true)}
                      >
                        <Undo2 className="w-4 h-4" />
                        Return/Replace
                      </Button>
                      <Button 
                        variant="destructive" 
                        size="sm" 
                        className="gap-2"
                        onClick={() => handleOpenVoidDialog(selectedSale)}
                        disabled={isVoiding}
                      >
                        {isVoiding ? (
                          <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div>
                        ) : (
                          <XCircle className="w-4 h-4" />
                        )}
                        Void Sale
                      </Button>
                    </>
                  )}
                  <Button variant="outline" size="sm" className="gap-2" onClick={() => handlePrintReceipt(selectedSale)}>
                    <Download className="w-4 h-4" />
                    Receipt
                  </Button>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={isPaymentDialogOpen} onOpenChange={(open) => {
        setIsPaymentDialogOpen(open);
        if (open && selectedSale) {
          const hasSplits = selectedSale.paymentSplits && selectedSale.paymentSplits.length > 0;
          const isSplit = hasSplits && (selectedSale.paymentMethod === 'split' || selectedSale.paymentSplits.length > 1);
          
          setIsSplitPayment(isSplit);
          if (hasSplits) {
            setPaymentSplits(selectedSale.paymentSplits.map(s => ({
              methodId: s.methodId,
              methodName: s.methodName,
              amount: s.amount,
              reference: s.reference || ''
            })));
            if (!isSplit) {
              setPaymentDetails({
                methodId: selectedSale.paymentSplits[0].methodId,
                reference: selectedSale.paymentSplits[0].reference || ''
              });
            }
          } else {
            setPaymentSplits([{ methodId: 'cash', methodName: 'Cash', amount: selectedSale.total, reference: '' }]);
            setPaymentDetails({ methodId: 'cash', reference: '' });
          }
        }
      }}>
        <DialogContent className={cn("transition-all duration-300", isSplitPayment ? "sm:max-w-[600px]" : "sm:max-w-[400px]")}>
          <DialogHeader>
            <DialogTitle className="flex justify-between items-center">
              Collect Payment
              <Button 
                variant="ghost" 
                size="sm" 
                className={cn("text-[10px] uppercase font-black tracking-widest", isSplitPayment ? "text-indigo-600 bg-indigo-50" : "text-slate-400")}
                onClick={() => setIsSplitPayment(!isSplitPayment)}
              >
                {isSplitPayment ? 'Single Payment' : 'Split Payment'}
              </Button>
            </DialogTitle>
          </DialogHeader>
          {selectedSale && (
            <div className="space-y-4 py-4">
              <div className="bg-slate-50 p-3 rounded-lg border border-slate-100 mb-2">
                <p className="text-xs font-bold text-slate-500 uppercase tracking-widest mb-1">Total Due</p>
                <p className="text-2xl font-black text-indigo-600 font-heading">{settings.currency}{selectedSale.total.toFixed(2)}</p>
              </div>

              {!isSplitPayment ? (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label className="text-[10px] font-bold uppercase text-slate-400">Payment Method</Label>
                    <Select 
                      value={paymentDetails.methodId} 
                      onValueChange={(v) => {
                        const opt = dynamicPaymentOptions.find(o => o.id === v);
                        setPaymentDetails({ ...paymentDetails, methodId: v });
                      }}
                    >
                      <SelectTrigger className="h-10">
                        <SelectValue placeholder="Select Method">
                          {dynamicPaymentOptions.find(o => o.id === paymentDetails.methodId)?.name || 
                           getPaymentMethodName(paymentDetails.methodId) || 
                           'Select Method'}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {dynamicPaymentOptions.map(opt => (
                          <SelectItem key={opt.id} value={opt.id}>{opt.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label className="text-[10px] font-bold uppercase text-slate-400">Reference (Optional)</Label>
                    <Input 
                      placeholder="Ref # / Details" 
                      value={paymentDetails.reference}
                      onChange={(e) => setPaymentDetails({ ...paymentDetails, reference: e.target.value })}
                      className="h-10"
                    />
                  </div>
                </div>
              ) : (
                <div className="space-y-4 animate-in fade-in slide-in-from-top-2">
                  <div className="space-y-3">
                    {paymentSplits.map((split, index) => (
                      <div key={index} className="grid grid-cols-12 gap-2 items-end bg-slate-50/50 p-2 rounded-lg border border-slate-100">
                        <div className="col-span-4 space-y-1">
                          <Label className="text-[10px]">Method</Label>
                          <Select 
                            value={split.methodId} 
                            onValueChange={(v) => {
                              const opt = dynamicPaymentOptions.find(o => o.id === v);
                              const newSplits = [...paymentSplits];
                              newSplits[index].methodId = v;
                              newSplits[index].methodName = opt?.name || getPaymentMethodName(v);
                              setPaymentSplits(newSplits);
                            }}
                          >
                            <SelectTrigger className="h-9 text-xs bg-white">
                              <SelectValue placeholder="Method">
                                {dynamicPaymentOptions.find(o => o.id === split.methodId)?.name || 
                                 getPaymentMethodName(split.methodId) || 
                                 split.methodName || 
                                 'Method'}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                              {dynamicPaymentOptions.map(o => (
                                <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="col-span-3 space-y-1">
                          <Label className="text-[10px]">Amount</Label>
                          <Input 
                            type="number" 
                            className="h-9 text-xs bg-white" 
                            value={split.amount}
                            onChange={(e) => {
                              const newSplits = [...paymentSplits];
                              newSplits[index].amount = Number(e.target.value);
                              setPaymentSplits(newSplits);
                            }}
                          />
                        </div>
                        <div className="col-span-4 space-y-1">
                          <Label className="text-[10px]">Reference</Label>
                          <Input 
                            className="h-9 text-xs bg-white" 
                            placeholder="Ref #" 
                            value={split.reference || ''}
                            onChange={(e) => {
                              const newSplits = [...paymentSplits];
                              newSplits[index].reference = e.target.value;
                              setPaymentSplits(newSplits);
                            }}
                          />
                        </div>
                        <div className="col-span-1 flex justify-center">
                          <Button 
                            variant="ghost" 
                            size="icon" 
                            className="h-8 w-8 text-rose-500 hover:bg-rose-50"
                            onClick={() => setPaymentSplits(prev => prev.filter((_, i) => i !== index))}
                            disabled={paymentSplits.length <= 1}
                          >
                            <X className="w-3 h-3" />
                          </Button>
                        </div>
                      </div>
                    ))}
                    
                    <Button 
                      variant="outline" 
                      size="sm"
                      className="w-full h-8 text-[10px] uppercase font-black tracking-widest gap-2 bg-white border-dashed"
                      onClick={() => setPaymentSplits([...paymentSplits, { methodId: 'cash', methodName: 'Cash', amount: 0, reference: '' }])}
                    >
                      <Plus className="w-3 h-3" /> Add Method
                    </Button>

                    <div className={cn(
                      "p-3 rounded-lg border text-center transition-colors",
                      Math.abs(paymentSplits.reduce((s, i) => s + (i.amount || 0), 0) - selectedSale.total) < 0.01 
                        ? "bg-emerald-50 border-emerald-100 text-emerald-700" 
                        : "bg-rose-50 border-rose-100 text-rose-700"
                    )}>
                      <p className="text-[10px] font-bold uppercase tracking-wider mb-1">Payment Coverage</p>
                      <p className="text-sm font-black">
                        {settings.currency}{paymentSplits.reduce((s, i) => s + (i.amount || 0), 0).toFixed(2)} / {settings.currency}{selectedSale.total.toFixed(2)}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              <Separator />

              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" onClick={() => setIsPaymentDialogOpen(false)}>Cancel</Button>
                <Button 
                  className="bg-[#1A2B4B] hover:bg-[#2C3E50] text-white px-8" 
                  onClick={handleMarkAsPaid}
                  disabled={isPaying || isPayingRef.current || (isSplitPayment && Math.abs(paymentSplits.reduce((s, i) => s + (i.amount || 0), 0) - selectedSale.total) > 0.01)}
                >
                  {isPaying ? 'Processing...' : 'Confirm Payment'}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <ReturnForm 
        isOpen={isReturnOpen}
        onClose={() => setIsReturnOpen(false)}
        sale={selectedSale}
        paymentOptions={paymentOptions}
        onSuccess={() => {
          setSelectedSale(null);
          setIsReturnOpen(false);
        }}
      />

      <Dialog open={isVoidDialogOpen} onOpenChange={(open) => {
        setIsVoidDialogOpen(open);
        if (!open) {
          setSaleToVoid(null);
          setVoidAccountId('');
        }
      }}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-600">
              <XCircle className="w-5 h-5 text-rose-600" />
              Void Sale & Refund
            </DialogTitle>
          </DialogHeader>
          {saleToVoid && (
            <div className="space-y-4 py-4">
              <div className="bg-rose-50 p-3 rounded-lg border border-rose-100 mb-2">
                <p className="text-xs font-bold text-rose-500 uppercase tracking-widest mb-1">Total Refund Amount</p>
                <p className="text-2xl font-black text-rose-600 font-heading">{settings.currency}{(saleToVoid.total ?? 0).toFixed(2)}</p>
              </div>

              <div className="space-y-2">
                <Label htmlFor="void-account" className="text-[10px] font-black uppercase text-slate-400 tracking-widest">
                  Deduct Refund From Account
                </Label>
                <Select
                  value={voidAccountId}
                  onValueChange={(v) => setVoidAccountId(v)}
                >
                  <SelectTrigger id="void-account" className="h-9 text-xs bg-slate-50 border-slate-200">
                    <SelectValue placeholder="Select financial account">
                      {voidAccountId
                        ? (() => {
                            const acc = accounts.find(a => a.id === voidAccountId);
                            return acc ? `${acc.name}${isAdmin ? ` (Balance: ${settings.currency}${(acc.balance ?? 0).toFixed(2)})` : ''}` : 'Select financial account';
                          })()
                        : 'Select financial account'}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {accounts.filter(acc => acc.active !== false).map(acc => (
                      <SelectItem key={acc.id} value={acc.id}>
                        {acc.name}{isAdmin ? ` (Balance: ${settings.currency}${(acc.balance ?? 0).toFixed(2)})` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="text-xs text-slate-500 bg-slate-50 p-3 rounded-lg border border-slate-200 space-y-2">
                <div className="flex items-center justify-between font-bold text-slate-700 pb-1 border-b border-slate-200/60">
                  <span className="text-[11px] uppercase tracking-wider text-slate-500">Items Returning to Stock:</span>
                  <span className="text-[11px] text-slate-600">
                    {saleToVoid.locationId ? (locations.find(l => l.id === saleToVoid.locationId)?.name || 'Branch') : 'Assigned Location'}
                  </span>
                </div>
                <div className="space-y-1 max-h-28 overflow-y-auto pr-1">
                  {(saleToVoid.items || []).map((item, idx) => {
                    const returned = item.returnedQuantity || 0;
                    const net = Math.max(0, item.quantity - returned);
                    return (
                      <div key={idx} className="flex justify-between items-center text-xs">
                        <span className="text-slate-700 truncate max-w-[200px]">{item.name}</span>
                        <span className="font-bold text-emerald-600 shrink-0">+{net} pcs</span>
                      </div>
                    );
                  })}
                </div>
                <p className="text-[10px] text-slate-400 pt-1 border-t border-slate-200/60">
                  Voiding marks this sale as <strong>Voided</strong>, returns product units back into live inventory, and deducts the refund from the selected account.
                </p>
              </div>
            </div>
          )}
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setIsVoidDialogOpen(false)} disabled={isVoiding}>
              Cancel
            </Button>
            <Button
              className="bg-rose-600 hover:bg-rose-700 text-white font-bold"
              onClick={handleConfirmVoid}
              disabled={isVoiding || isVoidingRef.current || !voidAccountId}
            >
              {isVoiding ? 'Voiding...' : 'Confirm Void'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!selectedReturn} onOpenChange={() => setSelectedReturn(null)}>
        <DialogContent className="sm:max-w-[550px] bg-slate-50">
          <DialogHeader className="bg-white p-6 pb-4 border-b border-slate-100 rounded-t-xl">
            <div>
              <DialogTitle className="text-xl font-extrabold text-slate-900 tracking-tight flex items-center gap-2">
                <RotateCcw className="w-5 h-5 text-indigo-600" />
                Return Transaction Details
              </DialogTitle>
              <p className="text-xs text-slate-500 mt-1 font-mono">ID: {selectedReturn?.id}</p>
            </div>
          </DialogHeader>

          {selectedReturn && (
            <div className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-4 bg-white p-4 rounded-xl border border-slate-100 shadow-sm">
                <div>
                  <Label className="text-[10px] font-black uppercase text-slate-400 tracking-wider">Original Sale ID</Label>
                  <p className="font-mono text-xs text-slate-700 mt-0.5">{selectedReturn.originalSaleId}</p>
                </div>
                <div>
                  <Label className="text-[10px] font-black uppercase text-slate-400 tracking-wider">Return Date</Label>
                  <p className="text-xs font-semibold text-slate-800 mt-0.5">
                    {format(toSafeDate(selectedReturn.timestamp), 'MM/dd/yyyy HH:mm:ss')}
                  </p>
                </div>
                <div>
                  <Label className="text-[10px] font-black uppercase text-slate-400 tracking-wider">Processed By</Label>
                  <p className="text-xs font-semibold text-slate-800 mt-0.5">
                    {usersList.find(u => u.id === selectedReturn.staffId)?.name || selectedReturn.staffName || 'Staff'}
                  </p>
                </div>
                <div>
                  <Label className="text-[10px] font-black uppercase text-slate-400 tracking-wider">Overall Reason</Label>
                  <p className="text-xs font-semibold text-slate-800 mt-0.5">{selectedReturn.reason || 'N/A'}</p>
                </div>
              </div>

              <div className="bg-white p-4 rounded-xl border border-slate-100 shadow-sm space-y-3">
                <Label className="text-[10px] font-black uppercase text-slate-400 tracking-wider block">Returned Items</Label>
                <div className="space-y-2.5 max-h-[160px] overflow-y-auto pr-1">
                  {selectedReturn.items?.map((item: any, idx: number) => (
                    <div key={idx} className="flex items-center justify-between text-xs py-1.5 border-b border-slate-100 last:border-b-0">
                      <div>
                        <p className="font-semibold text-slate-800">{item.name}</p>
                        <p className="text-[10px] text-slate-500 font-mono mt-0.5">
                          Type: <span className="capitalize font-bold text-indigo-600">{item.returnType}</span>
                          {item.restock && <span className="ml-2 text-emerald-600 font-bold">(Restocked)</span>}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-bold text-slate-800">x{item.quantity}</p>
                        <p className="text-[10px] text-slate-500">{settings.currency}{item.price.toFixed(2)}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-[#1A2B4B] text-white p-4 rounded-xl flex items-center justify-between shadow-sm">
                <div>
                  <p className="text-[10px] font-bold text-indigo-200 uppercase tracking-widest">Total Refund Processed</p>
                  <p className="text-3xl font-black mt-0.5">{settings.currency}{(selectedReturn.totalRefund ?? 0).toFixed(2)}</p>
                </div>
                <div className="text-right">
                  <p className="text-[10px] font-semibold text-indigo-200 uppercase tracking-widest">Refund Account</p>
                  <p className="text-xs font-bold mt-1">
                    {accounts.find(a => a.id === selectedReturn.refundAccountId)?.name || selectedReturn.refundMethod || 'N/A'}
                  </p>
                </div>
              </div>

              {selectedReturn.status === 'voided' && (
                <div className="bg-rose-50 border border-rose-100 text-rose-700 p-3 rounded-lg text-xs font-bold flex items-center gap-2">
                  <XCircle className="w-4 h-4 text-rose-500 shrink-0" />
                  This return transaction has been reversed / voided.
                </div>
              )}
            </div>
          )}

          <DialogFooter className="bg-white p-6 border-t border-slate-100 rounded-b-xl gap-2 sm:gap-0">
            {(isAdmin || isManager) && selectedReturn && selectedReturn.status !== 'voided' && (
              <Button 
                variant="destructive"
                className="font-bold gap-2"
                onClick={() => {
                  setReturnToReverse(selectedReturn);
                  let defaultAccId = selectedReturn.refundAccountId || '';
                  if (!defaultAccId && accounts.length > 0) {
                    defaultAccId = accounts[0].id;
                  }
                  setReverseAccountId(defaultAccId);
                  setIsReverseDialogOpen(true);
                }}
              >
                <Undo2 className="w-4 h-4" />
                Reverse Return
              </Button>
            )}
            <Button variant="outline" onClick={() => setSelectedReturn(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={isReverseDialogOpen} onOpenChange={(open) => {
        setIsReverseDialogOpen(open);
        if (!open) {
          setReturnToReverse(null);
          setReverseAccountId('');
        }
      }}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-600">
              <Undo2 className="w-5 h-5 text-rose-600" />
              Reverse Return Transaction
            </DialogTitle>
          </DialogHeader>
          {returnToReverse && (
            <div className="space-y-4 py-4">
              <div className="bg-rose-50 p-3 rounded-lg border border-rose-100">
                <p className="text-xs font-bold text-rose-500 uppercase tracking-widest mb-1">Total Refund to Retrieve</p>
                <p className="text-2xl font-black text-rose-600 font-heading">{settings.currency}{(returnToReverse.totalRefund ?? 0).toFixed(2)}</p>
              </div>

              {returnToReverse.totalRefund > 0 && (
                <div className="space-y-2">
                  <Label htmlFor="reverse-account" className="text-[10px] font-black uppercase text-slate-400 tracking-widest">
                    Adjust Refund Balance From Account
                  </Label>
                  <Select
                    value={reverseAccountId}
                    onValueChange={(v) => setReverseAccountId(v)}
                  >
                    <SelectTrigger id="reverse-account" className="h-9 text-xs bg-slate-50 border-slate-200">
                      <SelectValue placeholder="Select financial account">
                        {reverseAccountId
                          ? (() => {
                              const acc = accounts.find(a => a.id === reverseAccountId);
                              return acc ? `${acc.name}${isAdmin ? ` (Balance: ${settings.currency}${(acc.balance ?? 0).toFixed(2)})` : ''}` : 'Select financial account';
                            })()
                          : 'Select financial account'}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {accounts.filter(acc => acc.active !== false).map(acc => (
                        <SelectItem key={acc.id} value={acc.id}>
                          {acc.name}{isAdmin ? ` (Balance: ${settings.currency}${(acc.balance ?? 0).toFixed(2)})` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              <div className="text-xs text-slate-500 bg-slate-50 p-3 rounded border border-slate-100">
                Reversing this transaction will restore the original sale status to <strong>Completed</strong>, decrement the restored stock (if any item was restocked), and add the refunded amount back to the selected finance account's balance as a cancellation.
              </div>
            </div>
          )}
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setIsReverseDialogOpen(false)} disabled={isReversing}>
              Cancel
            </Button>
            <Button
              className="bg-rose-600 hover:bg-rose-700 text-white font-bold"
              onClick={handleConfirmReverseReturn}
              disabled={isReversing || isReversingRef.current || (returnToReverse?.totalRefund > 0 && !reverseAccountId)}
            >
              {isReversing ? 'Reversing...' : 'Confirm Reversal'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Ledger Entry Dialog */}
      <Dialog open={isDeleteDialogOpen} onOpenChange={(open) => {
        setIsDeleteDialogOpen(open);
        if (!open) setEntryToDelete(null);
      }}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-rose-600">
              <Trash2 className="w-5 h-5" />
              Delete Ledger Entry
            </DialogTitle>
            <DialogDescription>
              Are you sure you want to delete this line from the Unified Ledger? This will adjust your ledger totals to match.
            </DialogDescription>
          </DialogHeader>

          {entryToDelete && (
            <div className="space-y-4 py-2">
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-500">Transaction / Ref:</span>
                  <span className="font-mono font-bold text-slate-900">
                    {entryToDelete.displayId || entryToDelete.id}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Category:</span>
                  <span className="font-semibold text-slate-900">{entryToDelete.category || entryToDelete.type}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Description:</span>
                  <span className="font-medium text-slate-800 truncate max-w-[260px]" title={entryToDelete.description}>
                    {entryToDelete.description || 'No description'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Account:</span>
                  <span className="font-semibold text-slate-900">{entryToDelete.accountName || 'Cash'}</span>
                </div>
                <div className="flex justify-between border-t border-slate-200/80 pt-2 font-bold">
                  <span className="text-slate-700">Amount:</span>
                  <span className={entryToDelete.type === 'expense' ? 'text-rose-600' : 'text-emerald-600'}>
                    {entryToDelete.type === 'expense' ? '-' : '+'}{settings.currency}{(entryToDelete.amount || 0).toFixed(2)}
                  </span>
                </div>
              </div>

              {/* If it's a real financial transaction with an account, show account balance adjustment toggle */}
              {!entryToDelete.id.startsWith('void_') && !entryToDelete.isSaleRecord && (entryToDelete.amount || 0) > 0 && (
                <div className="flex items-start gap-3 p-3 bg-amber-50/80 border border-amber-200/80 rounded-xl text-xs text-amber-900">
                  <input
                    type="checkbox"
                    id="adjust-balance-checkbox"
                    className="mt-0.5 h-4 w-4 rounded border-amber-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                    checked={adjustAccountBalance}
                    onChange={(e) => setAdjustAccountBalance(e.target.checked)}
                  />
                  <label htmlFor="adjust-balance-checkbox" className="cursor-pointer space-y-0.5">
                    <span className="font-bold block">
                      Reverse account balance impact
                    </span>
                    <span className="text-[11px] text-amber-800 block">
                      {entryToDelete.type === 'expense'
                        ? `Refunds ${settings.currency}${(entryToDelete.amount || 0).toFixed(2)} back to ${entryToDelete.accountName || 'the account'}. Uncheck this if you only want to remove a duplicate log without altering the balance.`
                        : `Deducts ${settings.currency}${(entryToDelete.amount || 0).toFixed(2)} from ${entryToDelete.accountName || 'the account'}. Uncheck this if you only want to remove a duplicate log without altering the balance.`
                      }
                    </span>
                  </label>
                </div>
              )}

              {entryToDelete.id.startsWith('void_') && (
                <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-900">
                  This is a void entry generated from Sale #{entryToDelete.saleId?.substring(0, 8)}. Deleting this will permanently exclude the void from the Unified Ledger so the totals match.
                </div>
              )}
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setIsDeleteDialogOpen(false)} disabled={isDeletingEntry}>
              Cancel
            </Button>
            <Button
              className="bg-rose-600 hover:bg-rose-700 text-white font-bold"
              onClick={handleConfirmDeleteLedgerEntry}
              disabled={isDeletingEntry || isDeletingEntryRef.current}
            >
              {isDeletingEntry ? 'Deleting...' : 'Delete Entry'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default SalesHistory;
