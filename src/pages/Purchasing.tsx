import React, { useEffect, useState, useMemo } from 'react';
import { motion } from 'motion/react';
import { DataTablePagination } from '@/components/DataTablePagination';
import { 
  collection, 
  onSnapshot, 
  query, 
  orderBy, 
  limit,
  doc, 
  updateDoc, 
  addDoc,
  Timestamp, 
  increment,
  getDoc,
  getDocs,
  writeBatch,
  arrayUnion,
  where,
  getCountFromServer
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import {
  enqueueTransaction,
  executeUniformWrite,
  fsArrayUnion,
  fsIncrement,
  generateFirestoreDocId,
  isQuotaError,
  isQuotaOrNetworkError,
  SyncOperationStep,
} from '@/lib/syncQueue';
import { PurchaseOrder, Product, Location, Supplier, PaymentOption } from '@/types';
import { toSafeDate } from '@/lib/firestore-utils';
import { Button } from '@/components/ui/button';
import { DateRangeQueryGuardrail, GuardrailCacheInfo } from '@/components/DateRangeQueryGuardrail';
import {
  buildReportCacheKey,
  getCachedReport,
  getLastCachedReport,
  setCachedReport,
  clearReportCache,
} from '@/lib/reportCache';
import { 
  Table, 
  TableBody, 
  TableCell, 
  TableHead, 
  TableHeader, 
  TableRow 
} from '@/components/ui/table';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { 
  Plus, 
  Search, 
  PackageCheck, 
  Clock, 
  CheckCircle2, 
  XCircle,
  Eye,
  Truck
} from 'lucide-react';
import { Input } from '@/components/ui/input';
import { format } from 'date-fns';
import { PurchaseOrderForm } from '@/components/PurchaseOrderForm';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import { useSettings } from '@/contexts/SettingsContext';
import { useLocations } from '@/contexts/LocationContext';
import { logAction } from '@/lib/audit';
import { OperationType, handleFirestoreError } from '@/lib/firestore-utils';
import { 
  Dialog, 
  DialogContent, 
  DialogHeader, 
  DialogTitle,
  DialogFooter
} from '@/components/ui/dialog';

export const Purchasing: React.FC = () => {
  const { user, profile, isAdmin, isManager } = useAuth();
  const { settings } = useSettings();
  const { selectedLocationId, setSelectedLocationId, locations: globalLocations } = useLocations();
  const [pos, setPos] = useState<PurchaseOrder[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [paymentOptions, setPaymentOptions] = useState<PaymentOption[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [selectedPO, setSelectedPO] = useState<PurchaseOrder | null>(null);
  const [isViewOpen, setIsViewOpen] = useState(false);
  const [isReceiving, setIsReceiving] = useState(false);
  const [isVoiding, setIsVoiding] = useState(false);

  const effectiveLocationId = (!isAdmin && !isManager)
    ? (profile?.locationId || null)
    : (selectedLocationId !== 'all' ? selectedLocationId : null);

  const activeLocationName = effectiveLocationId
    ? ((globalLocations.length ? globalLocations : locations).find(l => l.id === effectiveLocationId)?.name || 'Current Location')
    : undefined;

  const PURCHASING_CACHE_KEY = 'v4_purchasing_query_cache';

  const getStoredPurchasingCache = () => {
    try {
      const raw = sessionStorage.getItem(PURCHASING_CACHE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (e) {
      console.warn('Failed to parse purchasing cache from sessionStorage', e);
      return null;
    }
  };

  const initialPurchasingCache = useMemo(() => getStoredPurchasingCache(), []);

  // Date Range Guardrail states
  const [guardrailStartDate, setGuardrailStartDate] = useState<string>(() => initialPurchasingCache?.guardrailStartDate || format(new Date(new Date().getFullYear(), new Date().getMonth(), 1), 'yyyy-MM-dd'));
  const [guardrailEndDate, setGuardrailEndDate] = useState<string>(() => initialPurchasingCache?.guardrailEndDate || format(new Date(), 'yyyy-MM-dd'));
  const [appliedDateRange, setAppliedDateRange] = useState<{ start: string; end: string } | null>(() => initialPurchasingCache?.appliedDateRange || null);

  useEffect(() => {
    try {
      const stateToSave = {
        guardrailStartDate,
        guardrailEndDate,
        appliedDateRange
      };
      sessionStorage.setItem(PURCHASING_CACHE_KEY, JSON.stringify(stateToSave));
    } catch (e) {
      console.warn('Failed to save purchasing cache to sessionStorage', e);
    }
  }, [guardrailStartDate, guardrailEndDate, appliedDateRange]);

  const [poCacheInfo, setPoCacheInfo] = useState<GuardrailCacheInfo | null>(null);
  const [poCacheInit, setPoCacheInit] = useState<boolean>(false);
  const [isLoadingPOs, setIsLoadingPOs] = useState<boolean>(false);
  const poLocKey = effectiveLocationId || 'all';

  const getPoMillis = (ts: any): number => {
    if (!ts) return 0;
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.toDate === 'function') return ts.toDate().getTime();
    if (ts.seconds !== undefined && ts.seconds !== null) return ts.seconds * 1000;
    const d = new Date(ts);
    return isNaN(d.getTime()) ? 0 : d.getTime();
  };

  const calculatePurchasingDocs = async (startStr: string, endStr: string): Promise<number> => {
    try {
      const startTs = Timestamp.fromDate(new Date(`${startStr}T00:00:00`));
      const endTs = Timestamp.fromDate(new Date(`${endStr}T23:59:59`));

      if (effectiveLocationId) {
        try {
          const q = query(
            collection(db, 'purchaseOrders'),
            where('locationId', '==', effectiveLocationId),
            where('createdAt', '>=', startTs),
            where('createdAt', '<=', endTs)
          );
          const snapshot = await getCountFromServer(q);
          return snapshot.data().count || 0;
        } catch (e: any) {
          console.warn("Composite count query failed (missing index), falling back to date range count:", e?.message);
        }
      }

      const q = query(
        collection(db, 'purchaseOrders'),
        where('createdAt', '>=', startTs),
        where('createdAt', '<=', endTs)
      );

      const snapshot = await getCountFromServer(q);
      return snapshot.data().count || 0;
    } catch (err: any) {
      console.warn("calculatePurchasingDocs failed, returning 0:", err?.message);
      return 0;
    }
  };

  const fetchPurchasingFromCloud = async (sDate: string, eDate: string) => {
    setIsLoadingPOs(true);
    setLoading(true);
    const startTs = Timestamp.fromDate(new Date(`${sDate}T00:00:00.000`));
    const endTs = Timestamp.fromDate(new Date(`${eDate}T23:59:59.999`));
    const startMs = startTs.toMillis();
    const endMs = endTs.toMillis();

    try {
      let orders: PurchaseOrder[] = [];
      try {
        const constraints: any[] = [
          where('createdAt', '>=', startTs),
          where('createdAt', '<=', endTs),
          orderBy('createdAt', 'desc'),
        ];
        if (effectiveLocationId) {
          constraints.unshift(where('locationId', '==', effectiveLocationId));
        }
        const snap = await getDocs(query(collection(db, 'purchaseOrders'), ...constraints));
        orders = snap.docs.map(d => ({ id: d.id, ...d.data() } as PurchaseOrder));
      } catch {
        const snap = await getDocs(
          query(collection(db, 'purchaseOrders'), where('createdAt', '>=', startTs), where('createdAt', '<=', endTs), orderBy('createdAt', 'desc'))
        ).catch(() =>
          getDocs(query(collection(db, 'purchaseOrders'), limit(2000)))
        );
        orders = snap.docs
          .map(d => ({ id: d.id, ...d.data() } as PurchaseOrder))
          .filter(po => {
            const ms = getPoMillis(po.createdAt);
            return ms >= startMs && ms <= endMs;
          })
          .sort((a, b) => getPoMillis(b.createdAt) - getPoMillis(a.createdAt));
        if (effectiveLocationId) {
          orders = orders.filter(po => po.locationId === effectiveLocationId);
        }
      }

      setPos(orders);
      setAppliedDateRange({ start: sDate, end: eDate });
      setGuardrailStartDate(sDate);
      setGuardrailEndDate(eDate);

      const cacheKey = buildReportCacheKey('purchasing', {
        locationId: poLocKey,
        startDate: sDate,
        endDate: eDate,
      });
      const saved = await setCachedReport<PurchaseOrder[]>('purchasing', cacheKey, orders, {
        locationId: poLocKey,
        startDate: sDate,
        endDate: eDate,
        recordCount: orders.length,
      });
      setPoCacheInfo({ savedAt: saved.savedAt, recordCount: saved.recordCount });
    } catch (err) {
      console.warn('Purchasing: Failed to fetch purchaseOrders:', err);
    } finally {
      setIsLoadingPOs(false);
      setLoading(false);
    }
  };

  // Restore last cached Purchasing snapshot on mount (0 Firestore reads on refresh)
  useEffect(() => {
    if (!profile || poCacheInit) return;
    let active = true;

    (async () => {
      const lastCached = await getLastCachedReport<PurchaseOrder[]>('purchasing');
      if (!active) return;

      if (lastCached && lastCached.locationId === poLocKey) {
        setPos(lastCached.payload || []);
        setAppliedDateRange({ start: lastCached.startDate, end: lastCached.endDate });
        setGuardrailStartDate(lastCached.startDate);
        setGuardrailEndDate(lastCached.endDate);
        setPoCacheInfo({ savedAt: lastCached.savedAt, recordCount: lastCached.recordCount });
        setLoading(false);
      }
      setPoCacheInit(true);
    })();

    return () => {
      active = false;
    };
  }, [profile?.id, poLocKey, poCacheInit]);

  const handleCheckPoCache = async (sDate: string, eDate: string): Promise<boolean> => {
    const cacheKey = buildReportCacheKey('purchasing', {
      locationId: poLocKey,
      startDate: sDate,
      endDate: eDate,
    });
    const cached = await getCachedReport<PurchaseOrder[]>(cacheKey);
    if (!cached) return false;
    setPos(cached.payload || []);
    setAppliedDateRange({ start: sDate, end: eDate });
    setGuardrailStartDate(sDate);
    setGuardrailEndDate(eDate);
    setPoCacheInfo({ savedAt: cached.savedAt, recordCount: cached.recordCount });
    return true;
  };

  const handleClearPoCache = async () => {
    await clearReportCache('purchasing');
    setPoCacheInfo(null);
    setAppliedDateRange(null);
    setPos([]);
  };

  useEffect(() => {
    if (!profile) return;

    const roleLower = (profile.role || '').toLowerCase().trim();
    const isAuthorized = isManager || isAdmin || 
                         ['admin', 'manager'].includes(roleLower) || 
                         ['vanhuxley24@gmail.com', 'v4peavenue@gmail.com'].includes(user?.email?.toLowerCase() || '');

    if (!isAuthorized) {
      setLoading(false);
      return;
    }

    let active = true;
    let unsubscribe = () => {};
    if (poCacheInit && !appliedDateRange) {
      const attachFallback = () => {
        if (!active) return;
        const fallbackQ = query(
          collection(db, 'purchaseOrders'),
          orderBy('createdAt', 'desc'),
          limit(200)
        );
        unsubscribe = onSnapshot(fallbackQ, (snapshot) => {
          let orders = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as PurchaseOrder));
          if (effectiveLocationId) {
            orders = orders.filter(po => po.locationId === effectiveLocationId);
          }
          setPos(orders);
          setLoading(false);
        }, (err) => {
          console.warn("Purchasing: Fallback error listening to purchaseOrders:", err);
          setLoading(false);
        });
      };

      const q = effectiveLocationId
        ? query(
            collection(db, 'purchaseOrders'),
            where('locationId', '==', effectiveLocationId),
            orderBy('createdAt', 'desc'),
            limit(200)
          )
        : query(
            collection(db, 'purchaseOrders'),
            orderBy('createdAt', 'desc'),
            limit(200)
          );

      unsubscribe = onSnapshot(q, (snapshot) => {
        let orders = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as PurchaseOrder));
        if (effectiveLocationId) {
          orders = orders.filter(po => po.locationId === effectiveLocationId);
        }
        setPos(orders);
        setLoading(false);
      }, (error: any) => {
        console.warn("Purchasing: Error listening to purchaseOrders:", error);
        if (effectiveLocationId && error?.code !== 'resource-exhausted' && error?.code !== 'permission-denied') {
          unsubscribe();
          attachFallback();
        } else {
          setLoading(false);
        }
      });
    }

    const unsubProducts = onSnapshot(collection(db, 'products'), (snapshot) => {
      setProducts(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Product)));
    }, (error) => {
      console.warn("Purchasing: Error listening to products:", error);
    });

    const unsubLocations = onSnapshot(collection(db, 'locations'), (snapshot) => {
      setLocations(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Location)));
    }, (error) => {
      console.warn("Purchasing: Error listening to locations:", error);
    });

    const unsubSuppliers = onSnapshot(collection(db, 'suppliers'), (snapshot) => {
      setSuppliers(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Supplier)));
    }, (error) => {
      console.warn("Purchasing: Error listening to suppliers:", error);
    });

    const unsubPayments = onSnapshot(collection(db, 'paymentOptions'), (snapshot) => {
      setPaymentOptions(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as PaymentOption)));
    }, (error) => {
      console.warn("Purchasing: Error listening to paymentOptions:", error);
    });

    const unsubAccounts = onSnapshot(collection(db, 'accounts'), (snapshot) => {
      setAccounts(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    }, (error) => {
      console.warn("Purchasing: Error listening to accounts:", error);
    });

    return () => {
      active = false;
      unsubscribe();
      unsubProducts();
      unsubLocations();
      unsubSuppliers();
      unsubPayments();
      unsubAccounts();
    };
  }, [profile?.id, user?.uid, isAdmin, isManager, effectiveLocationId, poCacheInit, appliedDateRange]);

  const handleReceiveStock = async (po: PurchaseOrder) => {
    setIsReceiving(true);
    try {
      // 1. Check for insufficient funds first
      if (po.isSplitPayment && po.paymentSplits) {
        for (const split of po.paymentSplits) {
          const account = accounts.find(a => a.id === split.methodId);
          if (account && account.balance < split.amount) {
            toast.error(`Insufficient funds in ${account.name}. Current: ${settings.currency}${account.balance.toLocaleString()}, Required: ${settings.currency}${split.amount.toLocaleString()}`);
            setIsReceiving(false);
            return;
          }
        }
      } else if (po.paymentAccountId) {
        const account = accounts.find(a => a.id === po.paymentAccountId);
        if (account && account.balance < (po.totalAmount ?? 0)) {
          toast.error(`Insufficient funds in ${account.name}. Current: ${settings.currency}${account.balance.toLocaleString()}, Required: ${settings.currency}${(po.totalAmount ?? 0).toLocaleString()}`);
          setIsReceiving(false);
          return;
        }
      }

      const batch = writeBatch(db);
      const steps: SyncOperationStep[] = [];
      const nowTs = Timestamp.now();
      const locName = locations.find(l => l.id === po.locationId)?.name || null;
      
      // Update each product's stock
      for (const item of po.items) {
        const productRef = doc(db, 'products', item.productId);
        batch.update(productRef, {
          stock: increment(item.quantity),
          [`stocks.${po.locationId}`]: increment(item.quantity),
          locationIds: arrayUnion(po.locationId)
        });
        steps.push({
          kind: 'update',
          collection: 'products',
          docId: item.productId,
          data: {
            stock: fsIncrement(item.quantity),
            [`stocks.${po.locationId}`]: fsIncrement(item.quantity),
            locationIds: fsArrayUnion(po.locationId)
          }
        });
      }

      // Update PO status
      const poRef = doc(db, 'purchaseOrders', po.id);
      const poUpdate = {
        status: 'received',
        receivedAt: nowTs,
        updatedAt: nowTs
      };
      batch.update(poRef, poUpdate);
      steps.push({ kind: 'update', collection: 'purchaseOrders', docId: po.id, data: poUpdate });

      // Update financial account balance & ledger entries atomically in same batch
      if (po.isSplitPayment && po.paymentSplits) {
        for (const split of po.paymentSplits) {
          const account = accounts.find(a => a.id === split.methodId);
          if (account) {
            const accountRef = doc(db, 'accounts', split.methodId);
            batch.update(accountRef, {
              balance: increment(-split.amount),
              lastUpdated: nowTs
            });
            steps.push({
              kind: 'update',
              collection: 'accounts',
              docId: split.methodId,
              data: { balance: fsIncrement(-split.amount), lastUpdated: nowTs }
            });

            const finId = generateFirestoreDocId('financialTransactions');
            const finPayload = {
              amount: split.amount,
              type: 'expense',
              accountId: split.methodId,
              accountName: split.methodName || account.name || 'Unknown',
              locationId: po.locationId || null,
              locationName: locName,
              category: 'Supplies',
              description: `Stock Purchase (Split): PO #${po.poNumber}`,
              timestamp: nowTs,
              createdBy: profile?.id || 'anonymous',
              createdByName: profile?.name || 'Staff',
              accountBalance: (account?.balance || 0) - split.amount
            };
            batch.set(doc(db, 'financialTransactions', finId), finPayload);
            steps.push({ kind: 'set', collection: 'financialTransactions', docId: finId, data: finPayload });
          }
        }
      } else if (po.paymentAccountId) {
        const account = accounts.find(a => a.id === po.paymentAccountId);
        const amt = Number(po.totalAmount ?? 0);
        const accountRef = doc(db, 'accounts', po.paymentAccountId);
        batch.update(accountRef, {
          balance: increment(-amt),
          lastUpdated: nowTs
        });
        steps.push({
          kind: 'update',
          collection: 'accounts',
          docId: po.paymentAccountId,
          data: { balance: fsIncrement(-amt), lastUpdated: nowTs }
        });

        const finId = generateFirestoreDocId('financialTransactions');
        const finPayload = {
          amount: amt,
          type: 'expense',
          accountId: po.paymentAccountId,
          accountName: account?.name || 'Unknown',
          locationId: po.locationId || null,
          locationName: locName,
          category: 'Supplies',
          description: `Stock Purchase: PO #${po.poNumber}`,
          timestamp: nowTs,
          createdBy: profile?.id || 'anonymous',
          createdByName: profile?.name || 'Staff',
          accountBalance: (account?.balance || 0) - amt
        };
        batch.set(doc(db, 'financialTransactions', finId), finPayload);
        steps.push({ kind: 'set', collection: 'financialTransactions', docId: finId, data: finPayload });
      }

      let queuedOffline = false;
      try {
        await batch.commit();
      } catch (commitErr: any) {
        if (!isQuotaOrNetworkError(commitErr)) throw commitErr;
        await enqueueTransaction({
          id: `po_receive_${po.id}`,
          txType: 'po_receive',
          mode: 'batch',
          title: `Receive PO #${po.poNumber}`,
          summary: `${po.supplierName || 'Supplier'} • ${po.items.length} item(s)`,
          amount: Number(po.totalAmount || 0),
          locationId: po.locationId || null,
          locationName: locName,
          createdBy: profile?.id || 'anonymous',
          createdByName: profile?.name || 'Staff',
          steps,
          lastError: isQuotaError(commitErr)
            ? 'Database daily limit reached. Will auto-sync when refreshed.'
            : 'Saved while offline. Will auto-sync when reconnected.',
        });
        queuedOffline = true;
      }

      if (!queuedOffline) {
        await logAction(profile, 'RECEIVE_STOCK', `Received stock for PO: ${po.poNumber}`, po.id, 'purchaseOrder');
        toast.success('Stock received and inventory updated');
      } else {
        toast.warning('PO receipt saved locally — will auto-sync when database refreshes.');
      }
      setIsViewOpen(false);
    } catch (error) {
      console.error("Error receiving stock:", error);
      handleFirestoreError(error, OperationType.UPDATE, 'purchaseOrders');
    } finally {
      setIsReceiving(false);
    }
  };

  const handleVoidPO = async (po: PurchaseOrder) => {
    if (!isAdmin && !isManager) {
      toast.error('Only administrators or managers can void purchase orders');
      return;
    }

    if (!window.confirm(`Are you sure you want to ${po.status === 'received' ? 'VOID' : 'CANCEL'} this purchase order?${po.status === 'received' ? ' This will reverse the stock addition.' : ''}`)) return;

    setIsVoiding(true);
    try {
      const writeRes = await executeUniformWrite({
        buildZeroReadSteps: () => {
          const nowTs = Timestamp.now();
          const steps: SyncOperationStep[] = [];

          if (po.status === 'received') {
            for (const item of po.items) {
              steps.push({
                kind: 'update',
                collection: 'products',
                docId: item.productId,
                data: {
                  stock: fsIncrement(-item.quantity),
                  [`stocks.${po.locationId}`]: fsIncrement(-item.quantity),
                  updatedAt: nowTs,
                },
              });
            }
          }

          steps.push({
            kind: 'update',
            collection: 'purchaseOrders',
            docId: po.id,
            data: {
              status: 'cancelled',
              updatedAt: nowTs,
            },
          });

          if (po.status === 'received') {
            if (po.isSplitPayment && po.paymentSplits) {
              for (const split of po.paymentSplits) {
                const account = accounts.find(a => a.id === split.methodId);
                if (!account) continue;
                const newBalance = (account.balance || 0) + split.amount;
                steps.push({
                  kind: 'update',
                  collection: 'accounts',
                  docId: split.methodId,
                  data: { balance: fsIncrement(split.amount), lastUpdated: nowTs },
                });
                steps.push({
                  kind: 'set',
                  collection: 'financialTransactions',
                  docId: generateFirestoreDocId('financialTransactions'),
                  data: {
                    amount: split.amount,
                    type: 'income',
                    accountId: split.methodId,
                    accountName: split.methodName || account.name || 'Unknown',
                    locationId: po.locationId || null,
                    category: 'Supplies',
                    description: `Voided Stock Purchase (Split): PO #${po.poNumber}`,
                    timestamp: nowTs,
                    createdBy: profile?.id || 'anonymous',
                    createdByName: profile?.name || 'Staff',
                    accountBalance: newBalance,
                  },
                });
              }
            } else if (po.paymentAccountId) {
              const account = accounts.find(a => a.id === po.paymentAccountId);
              const newBalance = (account?.balance || 0) + (po.totalAmount ?? 0);
              steps.push({
                kind: 'update',
                collection: 'accounts',
                docId: po.paymentAccountId,
                data: { balance: fsIncrement(po.totalAmount ?? 0), lastUpdated: nowTs },
              });
              steps.push({
                kind: 'set',
                collection: 'financialTransactions',
                docId: generateFirestoreDocId('financialTransactions'),
                data: {
                  amount: Number(po.totalAmount),
                  type: 'income',
                  accountId: po.paymentAccountId,
                  accountName: account?.name || 'Unknown',
                  locationId: po.locationId || null,
                  locationName: locations.find(l => l.id === po.locationId)?.name || null,
                  category: 'Supplies',
                  description: `Voided Stock Purchase: PO #${po.poNumber}`,
                  timestamp: nowTs,
                  createdBy: profile?.id || 'anonymous',
                  createdByName: profile?.name || 'Staff',
                  accountBalance: newBalance,
                },
              });
            }
          }

          return steps;
        },
        queueMeta: {
          id: `po_void_${po.id}`,
          txType: 'po_void',
          title: `${po.status === 'received' ? 'Void' : 'Cancel'} PO #${po.poNumber}`,
          summary: `${po.supplierName || 'Supplier'}`,
          amount: Number(po.totalAmount || 0),
          locationId: po.locationId || null,
          locationName: locations.find(l => l.id === po.locationId)?.name || null,
          createdBy: profile?.id || 'anonymous',
          createdByName: profile?.name || 'Staff',
        },
      });

      if (writeRes.outcome === 'queued') {
        toast.warning('PO void saved locally — click Upload on Home once write limit resets.');
      } else {
        await logAction(profile, 'VOID_PO', `Voided/Cancelled PO: ${po.poNumber}`, po.id, 'purchaseOrder');
        toast.success(`Purchase order ${po.status === 'received' ? 'voided' : 'cancelled'} successfully`);
      }
      setIsViewOpen(false);
    } catch (error: any) {
      console.error("Error voiding PO:", error);
      handleFirestoreError(error, OperationType.UPDATE, 'purchaseOrders');
    } finally {
      setIsVoiding(false);
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'draft': return <Badge variant="outline" className="bg-slate-100 text-slate-600 border-slate-200">Draft</Badge>;
      case 'ordered': return <Badge variant="outline" className="bg-blue-50 text-blue-600 border-blue-200">Ordered</Badge>;
      case 'received': return <Badge variant="outline" className="bg-emerald-50 text-emerald-600 border-emerald-200">Received</Badge>;
      case 'cancelled': return <Badge variant="destructive">Cancelled</Badge>;
      default: return <Badge variant="outline">{status}</Badge>;
    }
  };

  const filteredPos = pos.filter(po => 
    po.poNumber.toLowerCase().includes(searchTerm.toLowerCase()) ||
    po.supplierName.toLowerCase().includes(searchTerm.toLowerCase())
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm]);

  const totalPages = Math.ceil(filteredPos.length / pageSize) || 1;
  const paginatedPos = filteredPos.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const visibleProducts = products.filter(p => {
    if (isAdmin || isManager) return true;
    const userLocId = profile?.locationId;
    if (!userLocId) return false;
    return (p.locationIds && p.locationIds.includes(userLocId)) || 
           (p.stocks && p.stocks[userLocId] !== undefined && Number(p.stocks[userLocId]) > 0);
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Purchasing & Receiving</h1>
          <p className="text-slate-500">Manage purchase orders and receive stock into inventory.</p>
        </div>
        <Button onClick={() => setIsFormOpen(true)} className="gap-2">
          <Plus className="w-4 h-4" />
          New Purchase Order
        </Button>
      </div>

      {/* Date Range Query Guardrail */}
      <DateRangeQueryGuardrail
        title="PURCHASE ORDERS DATE RANGE GUARDRAIL"
        badgeLabel="Firestore Cost Protection"
        description="Checks browser cache first (0 reads). Fetches purchase orders only and keeps loaded ranges saved across refreshes until you click Refresh or Clear Cache."
        startDate={guardrailStartDate}
        endDate={guardrailEndDate}
        onStartDateChange={setGuardrailStartDate}
        onEndDateChange={setGuardrailEndDate}
        calculateDocCount={calculatePurchasingDocs}
        onCheckCache={handleCheckPoCache}
        cacheInfo={poCacheInfo}
        onRefreshFromCloud={fetchPurchasingFromCloud}
        onClearCache={handleClearPoCache}
        targetEntityLabel="purchase orders"
        locationName={activeLocationName}
        isQueryApplied={!!appliedDateRange}
        activeLoadedRange={appliedDateRange}
        onApplyQuery={fetchPurchasingFromCloud}
        onReset={() => {
          const now = new Date();
          const startStr = format(new Date(now.getFullYear(), now.getMonth(), 1), 'yyyy-MM-dd');
          const endStr = format(now, 'yyyy-MM-dd');
          setGuardrailStartDate(startStr);
          setGuardrailEndDate(endStr);
          setAppliedDateRange(null);
          setPoCacheInfo(null);
          try {
            sessionStorage.removeItem(PURCHASING_CACHE_KEY);
          } catch (e) {}
        }}
        disabled={isLoadingPOs}
        presets={[
          { label: 'Today', key: 'today' },
          { label: 'This Month', key: 'this_month' },
          { label: 'Last 30 Days', key: 'last_30_days' }
        ]}
      />

      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <CardTitle className="text-lg font-semibold">Purchase Orders</CardTitle>
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Search POs or suppliers..."
                className="pl-9"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="hidden md:block">
            <Table>
            <TableHeader>
              <TableRow>
                <TableHead>PO Number</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Supplier</TableHead>
                <TableHead>Destination</TableHead>
                {isAdmin && <TableHead>Total</TableHead>}
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading ? (
                <TableRow>
                  <TableCell colSpan={isAdmin ? 7 : 6} className="h-24 text-center">Loading purchase orders...</TableCell>
                </TableRow>
              ) : filteredPos.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={isAdmin ? 7 : 6} className="h-24 text-center text-slate-500">
                    No purchase orders found.
                  </TableCell>
                </TableRow>
              ) : (
                paginatedPos.map((po) => (
                  <TableRow key={po.id} className="hover:bg-slate-50/50">
                    <TableCell className="font-mono font-medium">{po.poNumber}</TableCell>
                    <TableCell className="text-xs">
                      {format(toSafeDate(po.createdAt), 'MMM dd, yyyy')}
                    </TableCell>
                    <TableCell className="text-sm">{po.supplierName}</TableCell>
                    <TableCell className="text-xs">
                      {locations.find(l => l.id === po.locationId)?.name || 'Unknown'}
                    </TableCell>
                    {isAdmin && <TableCell className="font-semibold">{settings.currency}{(po.totalAmount ?? 0).toFixed(2)}</TableCell>}
                    <TableCell>{getStatusBadge(po.status)}</TableCell>
                    <TableCell className="text-right">
                      <Button 
                        variant="ghost" 
                        size="sm" 
                        onClick={() => {
                          setSelectedPO(po);
                          setIsViewOpen(true);
                        }}
                      >
                        <Eye className="w-4 h-4 mr-2" />
                        View
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
            </Table>

            <DataTablePagination
              currentPage={currentPage}
              totalPages={totalPages}
              pageSize={pageSize}
              totalItems={filteredPos.length}
              onPageChange={setCurrentPage}
              onPageSizeChange={size => {
                setPageSize(size);
                setCurrentPage(1);
              }}
            />
          </div>

          {/* Mobile-optimized cards for smartphones */}
          <div className="block md:hidden space-y-4">
            {loading ? (
              <div className="p-6 text-center text-slate-500 font-semibold animate-pulse">
                Loading purchase orders...
              </div>
            ) : filteredPos.length === 0 ? (
              <div className="p-6 text-center text-slate-500">
                No purchase orders found.
              </div>
            ) : (
              <>
                {paginatedPos.map((po, index) => (
                <motion.div
                  key={po.id}
                  initial={{ opacity: 0, y: 15 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: Math.min(index * 0.02, 0.2) }}
                  className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs font-bold text-[#1A2B4B] bg-[#1A2B4B]/5 px-2 py-1 rounded-md">
                      {po.poNumber}
                    </span>
                    <span className="text-[11px] text-slate-400 font-medium">
                      {format(toSafeDate(po.createdAt), 'MMM dd, yyyy')}
                    </span>
                  </div>

                  <div className="space-y-1.5 py-1">
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-slate-400 font-medium text-xs uppercase tracking-wider">Supplier</span>
                      <span className="font-bold text-slate-800 truncate max-w-[150px]">{po.supplierName}</span>
                    </div>
                    <div className="flex justify-between items-center text-sm">
                      <span className="text-slate-400 font-medium text-xs uppercase tracking-wider">Destination</span>
                      <span className="text-slate-600 font-semibold text-xs">
                        {locations.find(l => l.id === po.locationId)?.name || 'Unknown'}
                      </span>
                    </div>
                    {isAdmin && (
                      <div className="flex justify-between items-center text-sm border-t border-slate-50 pt-1.5 mt-1.5 align-middle">
                        <span className="text-slate-400 font-bold text-xs uppercase tracking-wider">Total amount</span>
                        <span className="font-black text-rose-600 text-sm">
                          {settings.currency}{(po.totalAmount ?? 0).toFixed(2)}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-100">
                    <div>{getStatusBadge(po.status)}</div>
                    <Button 
                      variant="outline" 
                      size="sm" 
                      className="h-8 text-xs font-bold gap-1.5 border-slate-200"
                      onClick={() => {
                        setSelectedPO(po);
                        setIsViewOpen(true);
                      }}
                    >
                      <Eye className="w-3.5 h-3.5 text-indigo-500" />
                      View Details
                    </Button>
                  </div>
                </motion.div>
              ))}

              <DataTablePagination
                currentPage={currentPage}
                totalPages={totalPages}
                pageSize={pageSize}
                totalItems={filteredPos.length}
                onPageChange={setCurrentPage}
                onPageSizeChange={size => {
                  setPageSize(size);
                  setCurrentPage(1);
                }}
              />
            </>
            )}
          </div>
        </CardContent>
      </Card>

      <PurchaseOrderForm 
        isOpen={isFormOpen}
        onClose={() => setIsFormOpen(false)}
        products={visibleProducts}
        locations={locations}
        suppliers={suppliers}
        paymentOptions={paymentOptions}
      />

      {/* PO Details View */}
      <Dialog open={isViewOpen} onOpenChange={setIsViewOpen}>
        <DialogContent className="sm:max-w-3xl md:max-w-4xl w-full rounded-3xl p-6 sm:p-8 bg-white/95 backdrop-blur-md border-[#D4AF37]/20 shadow-2xl overflow-hidden">
          <DialogHeader className="pb-2 border-b border-slate-100">
            <DialogTitle className="flex items-center gap-2 text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
              <Truck className="w-5 h-5 text-indigo-600" />
              Purchase Order: {selectedPO?.poNumber}
            </DialogTitle>
          </DialogHeader>
          
          {selectedPO && (
            <div className="space-y-6 py-4">
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <p className="text-slate-500">Supplier</p>
                  <p className="font-bold">{selectedPO.supplierName}</p>
                </div>
                <div>
                  <p className="text-slate-500">Destination Location</p>
                  <p className="font-bold">{locations.find(l => l.id === selectedPO.locationId)?.name}</p>
                </div>
                <div>
                  <p className="text-slate-500">Status</p>
                  <div className="mt-1">{getStatusBadge(selectedPO.status)}</div>
                </div>
                <div>
                  <p className="text-slate-500">Payment Info</p>
                  <p className="font-bold text-[11px]">
                    {selectedPO.paymentCategory || 'N/A'} - {selectedPO.paymentMethod || 'N/A'}
                    {selectedPO.paymentReference && <span className="block text-[10px] text-slate-400">Ref: {selectedPO.paymentReference}</span>}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Created At</p>
                  <p className="font-medium">{format(toSafeDate(selectedPO.createdAt), 'PPP')}</p>
                </div>
              </div>

              <div className="border rounded-lg overflow-hidden">
                <Table>
                  <TableHeader className="bg-slate-50">
                    <TableRow>
                      <TableHead className="text-xs">Product</TableHead>
                      <TableHead className="text-xs">SKU</TableHead>
                      <TableHead className="text-xs text-center">Qty</TableHead>
                      {isAdmin && <TableHead className="text-xs text-right">Cost</TableHead>}
                      {isAdmin && <TableHead className="text-xs text-right">Subtotal</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {selectedPO.items.map((item, idx) => (
                      <TableRow key={idx}>
                        <TableCell className="text-xs font-medium">{item.name}</TableCell>
                        <TableCell className="text-xs text-slate-500">{item.sku}</TableCell>
                        <TableCell className="text-xs text-center font-bold">{item.quantity}</TableCell>
                        {isAdmin && <TableCell className="text-xs text-right">{settings.currency}{(item.cost ?? 0).toFixed(2)}</TableCell>}
                        {isAdmin && <TableCell className="text-xs text-right font-bold">{settings.currency}{((item.quantity ?? 0) * (item.cost ?? 0)).toFixed(2)}</TableCell>}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {isAdmin && (
                <div className="flex justify-end">
                  <div className="text-right space-y-1">
                    <p className="text-xs text-slate-500 uppercase tracking-wider font-bold">Total Amount</p>
                    <p className="text-2xl font-black text-slate-900">{settings.currency}{(selectedPO.totalAmount ?? 0).toFixed(2)}</p>
                  </div>
                </div>
              )}

              {selectedPO.notes && (
                <div className="bg-slate-50 p-3 rounded-lg border border-slate-100">
                  <p className="text-xs font-bold text-slate-400 uppercase mb-1">Notes</p>
                  <p className="text-sm text-slate-600 italic">{selectedPO.notes}</p>
                </div>
              )}
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setIsViewOpen(false)}>Close</Button>
            {(isAdmin || isManager) && (selectedPO?.status === 'ordered' || selectedPO?.status === 'received') && (
              <Button 
                variant="destructive" 
                className="gap-2"
                onClick={() => handleVoidPO(selectedPO)}
                disabled={isVoiding}
              >
                {isVoiding ? (
                  <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div>
                ) : (
                  <XCircle className="w-4 h-4" />
                )}
                {selectedPO.status === 'received' ? 'Void PO' : 'Cancel PO'}
              </Button>
            )}
            {selectedPO?.status === 'ordered' && (
              <Button 
                className="bg-emerald-600 hover:bg-emerald-700 gap-2"
                onClick={() => handleReceiveStock(selectedPO)}
                disabled={isReceiving}
              >
                {isReceiving ? (
                  <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white"></div>
                ) : (
                  <PackageCheck className="w-4 h-4" />
                )}
                {isReceiving ? 'Receiving...' : 'Receive Stock'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Purchasing;
