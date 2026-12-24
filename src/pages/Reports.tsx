import React, { useEffect, useState, useMemo } from 'react';
import { 
  TrendingUp, 
  DollarSign, 
  ShoppingBag, 
  Package,
  Calendar as CalendarIcon,
  Download,
  Search,
  ChevronDown,
  Filter,
  ArrowUpDown,
  FileText,
  PieChart as PieChartIcon,
  BarChart3,
  ArrowLeftRight,
  TrendingDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ShieldCheck,
  Calculator,
  Printer,
  ArrowUp,
  ArrowDown,
  X,
  Layers,
  Wallet,
  Building2,
  CreditCard,
  Banknote
} from 'lucide-react';
import { collection, onSnapshot, getDocs, query, where, Timestamp, orderBy, getCountFromServer, limit } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/contexts/AuthContext';
import { useLocations } from '@/contexts/LocationContext';
import { useSettings } from '@/contexts/SettingsContext';
import { Sale, Product, StockAdjustment, PurchaseOrder, ReturnTransaction, Customer, PromoCode, LoyaltyCard, Transaction, FinancialAccount } from '@/types';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';
import { handleFirestoreError, OperationType } from '@/lib/firestore-utils';
import { DateRangeQueryGuardrail, GuardrailCacheInfo } from '@/components/DateRangeQueryGuardrail';
import {
  buildReportCacheKey,
  getCachedReport,
  getLastCachedReport,
  setCachedReport,
  clearReportCache,
} from '@/lib/reportCache';
import { SearchableMultiSelect, SearchableMultiOption } from '@/components/SearchableMultiSelect';
import { 
  Select, 
  SelectContent, 
  SelectItem, 
  SelectTrigger, 
  SelectValue 
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { format, startOfMonth, endOfMonth, startOfDay, endOfDay, subDays, subMonths, startOfYear, endOfYear, subYears, addDays } from 'date-fns';
import { cn } from '@/lib/utils';
import { exportToCSV } from '@/lib/export';

type ReportType = 'sales' | 'inventory' | 'profit' | 'stock-adjustments' | 'sales-by-seller' | 'product-movement' | 'expense-liquidity';

export const ADJUSTMENT_CATEGORIES = [
  { value: 'all', label: 'All Adjustment Categories' },
  { value: 'defective', label: 'Damaged / Defective Product' },
  { value: 'audit', label: 'Physical Count / Inventory Audit' },
  { value: 'loss', label: 'Loss / Shrinkage / Missing Stock' },
  { value: 'expiry', label: 'Expired / Deteriorated Product' },
  { value: 'rtv', label: 'Return to Vendor / Supplier (RTV)' },
  { value: 'tester', label: 'Store Tester / Customer Demo' },
  { value: 'restock', label: 'Manual Restock / Inbound Unrecorded' },
  { value: 'other', label: 'Other / Custom Adjustment' }
] as const;

export const matchesAdjustmentCategory = (adj: StockAdjustment, targetCategory: string): boolean => {
  if (!targetCategory || targetCategory === 'all') return true;
  if (adj.reasonCategory) {
    return adj.reasonCategory === targetCategory;
  }
  // Fallback checking adj.reason text for older logs
  const lowerReason = (adj.reason || '').toLowerCase();
  if (targetCategory === 'defective') {
    return lowerReason.includes('defect') || lowerReason.includes('damage') || lowerReason.includes('leak') || lowerReason.includes('broken') || lowerReason.includes('burnt') || lowerReason.includes('dead battery');
  }
  if (targetCategory === 'audit') {
    return lowerReason.includes('audit') || lowerReason.includes('count') || lowerReason.includes('cycle');
  }
  if (targetCategory === 'loss') {
    return lowerReason.includes('loss') || lowerReason.includes('shrinkage') || lowerReason.includes('missing');
  }
  if (targetCategory === 'expiry') {
    return lowerReason.includes('expir') || lowerReason.includes('deteriorat') || lowerReason.includes('past best');
  }
  if (targetCategory === 'rtv') {
    return lowerReason.includes('rtv') || lowerReason.includes('vendor') || lowerReason.includes('supplier') || lowerReason.includes('rma');
  }
  if (targetCategory === 'tester') {
    return lowerReason.includes('tester') || lowerReason.includes('demo') || lowerReason.includes('sample');
  }
  if (targetCategory === 'restock') {
    return lowerReason.includes('restock') || lowerReason.includes('inbound') || lowerReason.includes('surplus');
  }
  if (targetCategory === 'other') {
    return lowerReason.includes('other') || lowerReason.includes('override') || lowerReason.includes('custom');
  }
  return false;
};

export const getAdjustmentCategoryBadge = (adj: StockAdjustment) => {
  let cat = adj.reasonCategory;
  if (!cat) {
    const lower = (adj.reason || '').toLowerCase();
    if (lower.includes('defect') || lower.includes('damage') || lower.includes('leak') || lower.includes('broken')) cat = 'defective';
    else if (lower.includes('audit') || lower.includes('count') || lower.includes('cycle')) cat = 'audit';
    else if (lower.includes('loss') || lower.includes('shrinkage') || lower.includes('missing')) cat = 'loss';
    else if (lower.includes('expir')) cat = 'expiry';
    else if (lower.includes('rtv') || lower.includes('vendor')) cat = 'rtv';
    else if (lower.includes('tester') || lower.includes('demo')) cat = 'tester';
    else if (lower.includes('restock')) cat = 'restock';
    else cat = 'other';
  }

  switch (cat) {
    case 'defective':
      return <Badge variant="outline" className="bg-rose-50 text-rose-700 border-rose-200 text-[10px] font-semibold">Defective / Damaged</Badge>;
    case 'audit':
      return <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200 text-[10px] font-semibold">Physical Audit</Badge>;
    case 'loss':
      return <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200 text-[10px] font-semibold">Loss / Shrinkage</Badge>;
    case 'expiry':
      return <Badge variant="outline" className="bg-orange-50 text-orange-700 border-orange-200 text-[10px] font-semibold">Expired</Badge>;
    case 'rtv':
      return <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-200 text-[10px] font-semibold">Return to Vendor</Badge>;
    case 'tester':
      return <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px] font-semibold">Store Tester</Badge>;
    case 'restock':
      return <Badge variant="outline" className="bg-indigo-50 text-indigo-700 border-indigo-200 text-[10px] font-semibold">Manual Restock</Badge>;
    default:
      return <Badge variant="outline" className="bg-slate-50 text-slate-700 border-slate-200 text-[10px] font-semibold">Adjustment</Badge>;
  }
};

export interface ProductMovementEvent {
  id: string;
  timestamp: Date;
  productId: string;
  productName: string;
  category: string;
  brand: string;
  locationId: string;
  locationName: string;
  type: 'sale' | 'return' | 'adjustment' | 'po_received';
  typeLabel: string;
  quantityChange: number;
  endCount?: number;
  adjNewStock?: number;
  reasonOrNotes: string;
  referenceId: string;
  performedBy: string;
}

export interface SortRule {
  id: string;
  desc: boolean;
}

export const REPORT_COLUMN_LABELS: Record<string, string> = {
  orderId: 'Order ID',
  date: 'Date & Time',
  location: 'Location',
  customer: 'Customer Name',
  loyaltyCard: 'Loyalty Card #',
  promoCode: 'Promo Code #',
  items: 'Items',
  method: 'Payment Method',
  amount: 'Amount',
  sellerName: 'Seller Name',
  role: 'Role',
  ordersCount: 'Orders Count',
  itemsSold: 'Items Sold',
  revenue: 'Total Revenue',
  profit: 'Gross Profit',
  avgOrderValue: 'Avg Order Value',
  name: 'Product Name',
  category: 'Category',
  stock: 'Stock Level',
  cost: 'Unit Cost',
  totalValue: 'Total Value',
  unitsSold: 'Units Sold',
  productName: 'Product Name',
  type: 'Adjustment Type',
  adjustmentQuantity: 'Adjustment Qty',
  newStock: 'New Stock',
  reason: 'Reason / Notes',
  adjustedByName: 'Adjusted By',
  typeLabel: 'Movement Type',
  quantityChange: 'Qty Change',
  endCount: 'End Count',
  performedBy: 'Performed By',
  brand: 'Brand',
  inflow: 'Inflow (+)',
  outflow: 'Outflow (-)',
  netChange: 'Net Shift',
  currentStock: 'End Count (Stock)',
  expenseDescription: 'Expense / Memo',
  sourceOfFunds: 'Source of Funds',
  expenseCategory: 'Category',
  branch: 'Branch / Location',
  expenseAmount: 'Expense Amount',
  accountBalance: 'Balance Remaining',
  recordedBy: 'Recorded By'
};

export const parseTimestampDate = (ts: any): Date => {
  if (!ts) return new Date(0);
  if (typeof ts.toDate === 'function') {
    try {
      return ts.toDate();
    } catch {
      // fallback
    }
  }
  if (ts instanceof Date) return ts;
  if (typeof ts === 'string' || typeof ts === 'number') {
    const d = new Date(ts);
    if (!isNaN(d.getTime())) return d;
  }
  if (ts.seconds !== undefined) {
    return new Date(ts.seconds * 1000);
  }
  return new Date(0);
};

export function applyMultiSort<T>(
  items: T[],
  rules: SortRule[],
  getValue: (item: T, columnId: string) => any
): T[] {
  if (!rules || rules.length === 0) return items;

  return [...items].sort((a, b) => {
    for (const rule of rules) {
      const valA = getValue(a, rule.id);
      const valB = getValue(b, rule.id);

      if (valA === valB) continue;
      if (valA == null || valA === '') return 1;
      if (valB == null || valB === '') return -1;

      let comp = 0;
      if (typeof valA === 'number' && typeof valB === 'number') {
        comp = valA - valB;
      } else if (valA instanceof Date && valB instanceof Date) {
        comp = valA.getTime() - valB.getTime();
      } else {
        comp = String(valA).localeCompare(String(valB), undefined, { numeric: true, sensitivity: 'base' });
      }

      if (comp !== 0) {
        return rule.desc ? -comp : comp;
      }
    }
    return 0;
  });
}

const REPORTS_CACHE_KEY = 'v4_reports_query_cache';

interface ReportsCacheState {
  reportType?: ReportType;
  movementSubView?: 'detailed' | 'summary';
  dateRange?: string;
  customStartDate?: string;
  customEndDate?: string;
  guardrailStartDate?: string;
  guardrailEndDate?: string;
  isGuardrailApplied?: boolean;
  searchTerm?: string;
  selectedSellers?: string[];
  selectedCustomers?: string[];
  selectedPromos?: string[];
  selectedCategories?: string[];
  selectedBrands?: string[];
  selectedProducts?: string[];
  selectedAdjustmentCategories?: string[];
  selectedExpenseSources?: string[];
  selectedExpenseCategories?: string[];
  selectedExpenseBranches?: string[];
  // Backwards compatibility legacy fields
  selectedSeller?: string;
  selectedCustomer?: string;
  selectedPromo?: string;
  selectedCategory?: string;
  selectedBrand?: string;
  selectedProduct?: string;
  selectedAdjustmentCategory?: string;
  selectedExpenseSource?: string;
  selectedExpenseCategory?: string;
  selectedExpenseBranch?: string;
  pageSize?: number;
  sortRulesByReport?: Record<string, SortRule[]>;
  multiSortMode?: boolean;
}

const normalizeFilterArray = (val: any, legacyVal?: any): string[] => {
  if (Array.isArray(val)) return val.filter(v => Boolean(v) && v !== 'all');
  if (Array.isArray(legacyVal)) return legacyVal.filter(v => Boolean(v) && v !== 'all');
  if (typeof val === 'string' && val && val !== 'all') return [val];
  if (typeof legacyVal === 'string' && legacyVal && legacyVal !== 'all') return [legacyVal];
  return [];
};

const getStoredReportsCache = (): ReportsCacheState | null => {
  try {
    const raw = sessionStorage.getItem(REPORTS_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (e) {
    console.warn('Failed to parse reports cache from sessionStorage', e);
    return null;
  }
};

export const Reports: React.FC = () => {
  const { profile, isAdmin, isManager } = useAuth();
  const { selectedLocationId, setSelectedLocationId, locations } = useLocations();
  const { settings } = useSettings();

  const initialCache = useMemo(() => getStoredReportsCache(), []);

  const [sales, setSales] = useState<Sale[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [promos, setPromos] = useState<PromoCode[]>([]);
  const [loyaltyCards, setLoyaltyCards] = useState<LoyaltyCard[]>([]);
  const [adjustments, setAdjustments] = useState<StockAdjustment[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [returnTransactions, setReturnTransactions] = useState<ReturnTransaction[]>([]);
  const [paymentOptions, setPaymentOptions] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [reportType, setReportType] = useState<ReportType>(() => initialCache?.reportType || 'sales');
  const [movementSubView, setMovementSubView] = useState<'detailed' | 'summary'>(() => initialCache?.movementSubView || 'detailed');
  const [dateRange, setDateRange] = useState<string>(() => initialCache?.dateRange || 'month');
  const [customStartDate, setCustomStartDate] = useState<string>(() => initialCache?.customStartDate || format(startOfMonth(new Date()), 'yyyy-MM-dd'));
  const [customEndDate, setCustomEndDate] = useState<string>(() => initialCache?.customEndDate || format(new Date(), 'yyyy-MM-dd'));
  const [guardrailStartDate, setGuardrailStartDate] = useState<string>(() => initialCache?.guardrailStartDate || format(startOfMonth(new Date()), 'yyyy-MM-dd'));
  const [guardrailEndDate, setGuardrailEndDate] = useState<string>(() => initialCache?.guardrailEndDate || format(new Date(), 'yyyy-MM-dd'));
  const [isGuardrailApplied, setIsGuardrailApplied] = useState<boolean>(() => !!initialCache?.isGuardrailApplied);
  const [searchTerm, setSearchTerm] = useState(() => initialCache?.searchTerm || '');

  // Multi-selection filter states (array of selected IDs/strings; empty array means All)
  const [usersList, setUsersList] = useState<any[]>([]);
  const [selectedSellers, setSelectedSellers] = useState<string[]>(() =>
    normalizeFilterArray(initialCache?.selectedSellers, initialCache?.selectedSeller)
  );
  const [selectedCustomers, setSelectedCustomers] = useState<string[]>(() =>
    normalizeFilterArray(initialCache?.selectedCustomers, initialCache?.selectedCustomer)
  );
  const [selectedPromos, setSelectedPromos] = useState<string[]>(() =>
    normalizeFilterArray(initialCache?.selectedPromos, initialCache?.selectedPromo)
  );
  const [selectedCategories, setSelectedCategories] = useState<string[]>(() =>
    normalizeFilterArray(initialCache?.selectedCategories, initialCache?.selectedCategory)
  );
  const [selectedBrands, setSelectedBrands] = useState<string[]>(() =>
    normalizeFilterArray(initialCache?.selectedBrands, initialCache?.selectedBrand)
  );
  const [selectedProducts, setSelectedProducts] = useState<string[]>(() =>
    normalizeFilterArray(initialCache?.selectedProducts, initialCache?.selectedProduct)
  );
  const [selectedAdjustmentCategories, setSelectedAdjustmentCategories] = useState<string[]>(() =>
    normalizeFilterArray(initialCache?.selectedAdjustmentCategories, initialCache?.selectedAdjustmentCategory)
  );
  const [selectedExpenseSources, setSelectedExpenseSources] = useState<string[]>(() =>
    normalizeFilterArray(initialCache?.selectedExpenseSources, initialCache?.selectedExpenseSource)
  );
  const [selectedExpenseCategories, setSelectedExpenseCategories] = useState<string[]>(() =>
    normalizeFilterArray(initialCache?.selectedExpenseCategories, initialCache?.selectedExpenseCategory)
  );
  const [selectedExpenseBranches, setSelectedExpenseBranches] = useState<string[]>(() =>
    normalizeFilterArray(initialCache?.selectedExpenseBranches, initialCache?.selectedExpenseBranch)
  );
  const [expenseTransactions, setExpenseTransactions] = useState<Transaction[]>([]);

  // Pagination states
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(() => initialCache?.pageSize || 20);

  // Multi-column sorting state per report
  const [sortRulesByReport, setSortRulesByReport] = useState<Record<string, SortRule[]>>(() => {
    return initialCache?.sortRulesByReport || {
      sales: [{ id: 'date', desc: true }],
      'sales-by-seller': [{ id: 'revenue', desc: true }],
      inventory: [{ id: 'name', desc: false }],
      profit: [{ id: 'revenue', desc: true }],
      'stock-adjustments': [{ id: 'date', desc: true }],
      'product-movement-detailed': [{ id: 'date', desc: true }],
      'product-movement-summary': [{ id: 'inflow', desc: true }],
      'expense-liquidity': [{ id: 'date', desc: true }]
    };
  });
  const [multiSortMode, setMultiSortMode] = useState<boolean>(() => !!initialCache?.multiSortMode);

  const activeSortKey = reportType === 'product-movement'
    ? (movementSubView === 'detailed' ? 'product-movement-detailed' : 'product-movement-summary')
    : reportType;

  const activeRules = useMemo(() => {
    return sortRulesByReport[activeSortKey] || [];
  }, [sortRulesByReport, activeSortKey]);

  const handleColumnSort = (columnId: string, event?: React.MouseEvent) => {
    const isMulti = !!(event?.shiftKey || multiSortMode);

    setSortRulesByReport(prev => {
      const current = prev[activeSortKey] ? [...prev[activeSortKey]] : [];
      const existingIdx = current.findIndex(r => r.id === columnId);

      if (isMulti) {
        if (existingIdx >= 0) {
          if (!current[existingIdx].desc) {
            current[existingIdx] = { ...current[existingIdx], desc: true };
          } else {
            current.splice(existingIdx, 1);
          }
        } else {
          current.push({ id: columnId, desc: false });
        }
        return { ...prev, [activeSortKey]: current };
      } else {
        if (current.length === 1 && current[0].id === columnId) {
          if (!current[0].desc) {
            return { ...prev, [activeSortKey]: [{ id: columnId, desc: true }] };
          } else {
            return { ...prev, [activeSortKey]: [] };
          }
        } else {
          return { ...prev, [activeSortKey]: [{ id: columnId, desc: false }] };
        }
      }
    });

    setCurrentPage(1);
  };

  const handleToggleRuleDirection = (columnId: string) => {
    setSortRulesByReport(prev => {
      const current = prev[activeSortKey] ? [...prev[activeSortKey]] : [];
      const idx = current.findIndex(r => r.id === columnId);
      if (idx >= 0) {
        current[idx] = { ...current[idx], desc: !current[idx].desc };
        return { ...prev, [activeSortKey]: current };
      }
      return prev;
    });
    setCurrentPage(1);
  };

  const handleRemoveRule = (columnId: string) => {
    setSortRulesByReport(prev => {
      const current = prev[activeSortKey] ? [...prev[activeSortKey]] : [];
      return {
        ...prev,
        [activeSortKey]: current.filter(r => r.id !== columnId)
      };
    });
    setCurrentPage(1);
  };

  const handleClearSorts = () => {
    setSortRulesByReport(prev => ({
      ...prev,
      [activeSortKey]: []
    }));
    setCurrentPage(1);
  };

  // Sync state to sessionStorage whenever query, tab, or filter parameters update
  useEffect(() => {
    try {
      const stateToSave: ReportsCacheState = {
        reportType,
        movementSubView,
        dateRange,
        customStartDate,
        customEndDate,
        guardrailStartDate,
        guardrailEndDate,
        isGuardrailApplied,
        searchTerm,
        selectedSellers,
        selectedCustomers,
        selectedPromos,
        selectedCategories,
        selectedBrands,
        selectedProducts,
        selectedAdjustmentCategories,
        selectedExpenseSources,
        selectedExpenseCategories,
        selectedExpenseBranches,
        pageSize,
        sortRulesByReport,
        multiSortMode
      };
      sessionStorage.setItem(REPORTS_CACHE_KEY, JSON.stringify(stateToSave));
    } catch (e) {
      console.warn('Failed to save reports cache to sessionStorage', e);
    }
  }, [
    reportType,
    movementSubView,
    dateRange,
    customStartDate,
    customEndDate,
    guardrailStartDate,
    guardrailEndDate,
    isGuardrailApplied,
    searchTerm,
    selectedSellers,
    selectedCustomers,
    selectedPromos,
    selectedCategories,
    selectedBrands,
    selectedProducts,
    selectedAdjustmentCategories,
    selectedExpenseSources,
    selectedExpenseCategories,
    selectedExpenseBranches,
    pageSize,
    sortRulesByReport,
    multiSortMode
  ]);

  const effectiveLocationId = (!isAdmin && !isManager)
    ? (profile?.locationId || null)
    : (selectedLocationId !== 'all' ? selectedLocationId : null);

  const activeLocationName = effectiveLocationId
    ? (locations.find(l => l.id === effectiveLocationId)?.name || 'Current Location')
    : undefined;

  const [reportCacheInfo, setReportCacheInfo] = useState<GuardrailCacheInfo | null>(null);
  const [reportCacheInit, setReportCacheInit] = useState<boolean>(false);
  const [isLoadingReport, setIsLoadingReport] = useState<boolean>(false);
  const reportsLocKey = effectiveLocationId || 'all';

  const calculateReportDocs = async (startStr: string, endStr: string): Promise<number> => {
    try {
      const startTs = Timestamp.fromDate(new Date(`${startStr}T00:00:00`));
      const endTs = Timestamp.fromDate(new Date(`${endStr}T23:59:59`));

      const safeCount = async (colName: string, dateField: string = 'timestamp'): Promise<number> => {
        // 1. Try location-scoped query if location filter is active
        if (effectiveLocationId) {
          try {
            const locQ = query(
              collection(db, colName),
              where('locationId', '==', effectiveLocationId),
              where(dateField, '>=', startTs),
              where(dateField, '<=', endTs)
            );
            const snap = await getCountFromServer(locQ);
            return snap.data().count || 0;
          } catch (e: any) {
            console.warn(`Location composite count query for ${colName} (missing index), falling back to date range count:`, e?.message);
          }
        }

        // 2. Single-field date range query
        try {
          const dateQ = query(
            collection(db, colName),
            where(dateField, '>=', startTs),
            where(dateField, '<=', endTs)
          );
          const snap = await getCountFromServer(dateQ);
          return snap.data().count || 0;
        } catch (e: any) {
          console.warn(`Single-field count query for ${colName} failed:`, e?.message);
          return 0;
        }
      };

      const safeExpenseCount = async (): Promise<number> => {
        try {
          const constraints: any[] = [
            where('type', '==', 'expense'),
            where('timestamp', '>=', startTs),
            where('timestamp', '<=', endTs),
          ];
          if (effectiveLocationId) {
            constraints.unshift(where('locationId', '==', effectiveLocationId));
          }
          const snap = await getCountFromServer(query(collection(db, 'financialTransactions'), ...constraints));
          return snap.data().count || 0;
        } catch {
          const fallback = await getCountFromServer(
            query(
              collection(db, 'financialTransactions'),
              where('timestamp', '>=', startTs),
              where('timestamp', '<=', endTs)
            )
          ).catch(() => null);
          return fallback?.data().count || 0;
        }
      };

      // Calculate matching documents tailored strictly to the current report view
      if (reportType === 'expense-liquidity') {
        return await safeExpenseCount();
      } else if (reportType === 'stock-adjustments') {
        return await safeCount('stockAdjustments', 'timestamp');
      } else if (reportType === 'profit') {
        const [salesCount, expCount] = await Promise.all([
          safeCount('sales', 'timestamp'),
          safeExpenseCount()
        ]);
        return salesCount + expCount;
      } else if (reportType === 'product-movement') {
        const [salesCount, adjCount, retCount, poCount] = await Promise.all([
          safeCount('sales', 'timestamp'),
          safeCount('stockAdjustments', 'timestamp'),
          safeCount('returnTransactions', 'timestamp'),
          safeCount('purchaseOrders', 'createdAt')
        ]);
        return salesCount + adjCount + retCount + poCount;
      } else if (reportType === 'inventory') {
        return products.length;
      } else {
        // 'sales', 'sales-by-seller', etc.
        return await safeCount('sales', 'timestamp');
      }
    } catch (err: any) {
      console.warn("calculateReportDocs top-level error, returning fallback 0:", err?.message);
      return 0;
    }
  };

  // Reset to page 1 whenever tab or filter criteria change
  useEffect(() => {
    setCurrentPage(1);
  }, [reportType, movementSubView, dateRange, customStartDate, customEndDate, searchTerm, selectedSellers, selectedCustomers, selectedPromos, selectedCategories, selectedBrands, selectedProducts, selectedAdjustmentCategories, selectedExpenseSources, selectedExpenseCategories, selectedExpenseBranches, selectedLocationId]);

  const getPaymentMethodName = (methodId: string) => {
    if (!methodId) return 'N/A';
    if (methodId === 'split') return 'Split Payment';
    if (methodId === 'cash') return 'Cash';
    if (methodId === 'card') return 'Card';
    
    // Look in paymentOptions
    const opt = paymentOptions.find(o => o.id === methodId);
    if (opt) return opt.name;

    // Look in accounts
    const acc = accounts.find(a => a.id === methodId);
    if (acc) return acc.name;

    // Humanize the string if not found
    return methodId.charAt(0).toUpperCase() + methodId.slice(1);
  };

  const { start, end } = useMemo(() => {
    const now = new Date();
    let s = startOfDay(subDays(now, 7));
    let e = endOfDay(now);

    if (dateRange === 'today') {
      s = startOfDay(now);
      e = endOfDay(now);
    } else if (dateRange === '7days') {
      s = startOfDay(subDays(now, 7));
      e = endOfDay(now);
    } else if (dateRange === '30days') {
      s = startOfDay(subDays(now, 30));
      e = endOfDay(now);
    } else if (dateRange === 'month') {
      s = startOfMonth(now);
      e = endOfMonth(now);
    } else if (dateRange === 'lastMonth') {
      s = startOfMonth(subMonths(now, 1));
      e = endOfMonth(subMonths(now, 1));
    } else if (dateRange === 'year') {
      s = startOfYear(now);
      e = endOfYear(now);
    } else if (dateRange === 'lastYear') {
      s = startOfYear(subYears(now, 1));
      e = endOfYear(subYears(now, 1));
    } else if (dateRange === 'custom') {
      s = startOfDay(new Date(customStartDate));
      e = endOfDay(new Date(customEndDate));
    }
    return { start: s, end: e };
  }, [dateRange, customStartDate, customEndDate]);

  // 1. Static reference collection listeners (does not re-subscribe when changing report dates)
  useEffect(() => {
    if (!isAdmin) return;

    const unsubscribeProducts = onSnapshot(collection(db, 'products'), (snapshot) => {
      setProducts(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Product)));
      setLoading(false);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'products');
      setLoading(false);
    });

    const unsubscribeUsers = onSnapshot(collection(db, 'users'), (snapshot) => {
      setUsersList(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    }, (error) => {
      console.warn("Reports: Error listening to users:", error);
    });

    const unsubscribeCustomers = onSnapshot(collection(db, 'customers'), (snapshot) => {
      setCustomers(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Customer)));
    }, (error) => {
      console.warn("Reports: Error listening to customers:", error);
    });

    const unsubscribePromos = onSnapshot(collection(db, 'promos'), (snapshot) => {
      setPromos(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as PromoCode)));
    }, (error) => {
      console.warn("Reports: Error listening to promos:", error);
    });

    const unsubscribeLoyaltyCards = onSnapshot(collection(db, 'loyaltyCards'), (snapshot) => {
      setLoyaltyCards(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as LoyaltyCard)));
    }, (error) => {
      console.warn("Reports: Error listening to loyalty cards:", error);
    });

    const unsubscribePayments = onSnapshot(collection(db, 'paymentOptions'), (snapshot) => {
      setPaymentOptions(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    }, (error) => {
      console.warn("Reports: Error listening to payment options:", error);
    });

    const unsubscribeAccounts = onSnapshot(collection(db, 'accounts'), (snapshot) => {
      setAccounts(snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() })));
    }, (error) => {
      console.warn("Reports: Error listening to accounts:", error);
    });

    return () => {
      unsubscribeProducts();
      unsubscribeUsers();
      unsubscribeCustomers();
      unsubscribePromos();
      unsubscribeLoyaltyCards();
      unsubscribePayments();
      unsubscribeAccounts();
    };
  }, []);

  interface ReportsCachePayload {
    sales: Sale[];
    adjustments: StockAdjustment[];
    purchaseOrders: PurchaseOrder[];
    returnTransactions: ReturnTransaction[];
    expenseTransactions: Transaction[];
  }

  const getReportMillis = (ts: any): number => {
    if (!ts) return 0;
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.toDate === 'function') return ts.toDate().getTime();
    if (ts.seconds !== undefined && ts.seconds !== null) return ts.seconds * 1000;
    const d = new Date(ts);
    return isNaN(d.getTime()) ? 0 : d.getTime();
  };

  // One-time query fetching ONLY collections required by targetReportType
  const fetchReportFromCloud = async (sDate: string, eDate: string, targetType = reportType) => {
    if (!isAdmin) return;
    setIsLoadingReport(true);
    setLoading(true);

    const startTs = Timestamp.fromDate(new Date(`${sDate}T00:00:00.000`));
    const endTs = Timestamp.fromDate(new Date(`${eDate}T23:59:59.999`));
    const startMs = startTs.toMillis();
    const endMs = endTs.toMillis();

    const needSales = targetType === 'sales' || targetType === 'sales-by-seller' || targetType === 'profit' || targetType === 'product-movement' || !['expense-liquidity', 'stock-adjustments', 'inventory'].includes(targetType);
    const needAdj = targetType === 'stock-adjustments' || targetType === 'product-movement';
    const needPO = targetType === 'product-movement';
    const needRet = targetType === 'product-movement';
    const needExp = targetType === 'expense-liquidity' || targetType === 'profit';

    let nextSales: Sale[] = [];
    let nextAdj: StockAdjustment[] = [];
    let nextPO: PurchaseOrder[] = [];
    let nextRet: ReturnTransaction[] = [];
    let nextExp: Transaction[] = [];

    const loadCollection = async (colName: string, dateField: string) => {
      const snap = await getDocs(
        query(
          collection(db, colName),
          where(dateField, '>=', startTs),
          where(dateField, '<=', endTs),
          orderBy(dateField, 'desc')
        )
      );
      return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    };

    const loadExpensesOnly = async () => {
      try {
        const constraints: any[] = [
          where('type', '==', 'expense'),
          where('timestamp', '>=', startTs),
          where('timestamp', '<=', endTs),
          orderBy('timestamp', 'desc'),
          limit(2000),
        ];
        if (effectiveLocationId) {
          constraints.unshift(where('locationId', '==', effectiveLocationId));
        }
        const snap = await getDocs(query(collection(db, 'financialTransactions'), ...constraints));
        return snap.docs.map(d => ({ id: d.id, ...d.data() } as Transaction));
      } catch {
        const snap = await getDocs(
          query(
            collection(db, 'financialTransactions'),
            where('timestamp', '>=', startTs),
            where('timestamp', '<=', endTs),
            orderBy('timestamp', 'desc'),
            limit(2000)
          )
        );
        return snap.docs
          .map(d => ({ id: d.id, ...d.data() } as Transaction))
          .filter(t => t.type === 'expense');
      }
    };

    try {
      await Promise.all([
        needSales
          ? loadCollection('sales', 'timestamp').then((rows: any[]) => {
              let salesList = (rows as Sale[]).filter(s => s.status !== 'voided');
              if (effectiveLocationId) salesList = salesList.filter(s => s.locationId === effectiveLocationId);
              nextSales = salesList;
            })
          : Promise.resolve(),
        needAdj
          ? loadCollection('stockAdjustments', 'timestamp').then((rows: any[]) => {
              let list = rows as StockAdjustment[];
              if (effectiveLocationId) list = list.filter(a => a.locationId === effectiveLocationId);
              nextAdj = list;
            })
          : Promise.resolve(),
        needPO
          ? loadCollection('purchaseOrders', 'createdAt').then((rows: any[]) => {
              let list = rows as PurchaseOrder[];
              if (effectiveLocationId) list = list.filter(po => po.locationId === effectiveLocationId);
              nextPO = list;
            })
          : Promise.resolve(),
        needRet
          ? loadCollection('returnTransactions', 'timestamp').then((rows: any[]) => {
              let list = rows as ReturnTransaction[];
              if (effectiveLocationId) list = list.filter(r => r.locationId === effectiveLocationId);
              nextRet = list;
            })
          : Promise.resolve(),
        needExp
          ? loadExpensesOnly().then((rows) => {
              nextExp = effectiveLocationId
                ? rows.filter(e => !e.locationId || e.locationId === effectiveLocationId)
                : rows;
            })
          : Promise.resolve(),
      ]);

      setSales(nextSales);
      setAdjustments(nextAdj);
      setPurchaseOrders(nextPO);
      setReturnTransactions(nextRet);
      setExpenseTransactions(nextExp);
      setCustomStartDate(sDate);
      setCustomEndDate(eDate);
      setGuardrailStartDate(sDate);
      setGuardrailEndDate(eDate);
      setDateRange('custom');
      setIsGuardrailApplied(true);

      const cacheKey = buildReportCacheKey('reports', {
        subKey: targetType,
        locationId: reportsLocKey,
        startDate: sDate,
        endDate: eDate,
      });
      const totalCount = nextSales.length + nextAdj.length + nextPO.length + nextRet.length + nextExp.length;
      const saved = await setCachedReport<ReportsCachePayload>(
        'reports',
        cacheKey,
        {
          sales: nextSales,
          adjustments: nextAdj,
          purchaseOrders: nextPO,
          returnTransactions: nextRet,
          expenseTransactions: nextExp,
        },
        {
          subKey: targetType,
          locationId: reportsLocKey,
          startDate: sDate,
          endDate: eDate,
          recordCount: totalCount,
        }
      );
      setReportCacheInfo({ savedAt: saved.savedAt, recordCount: saved.recordCount });
    } catch (err) {
      console.warn('Reports: Error fetching scoped report data:', err);
    } finally {
      setIsLoadingReport(false);
      setLoading(false);
    }
  };

  // Restore last cached report snapshot on mount (0 Firestore reads on refresh)
  useEffect(() => {
    if (!isAdmin || reportCacheInit) return;
    let active = true;

    (async () => {
      const lastCached = await getLastCachedReport<ReportsCachePayload>('reports');
      if (!active) return;

      if (lastCached && lastCached.locationId === reportsLocKey) {
        if (lastCached.subKey) {
          setReportType(lastCached.subKey as any);
        }
        setSales(lastCached.payload?.sales || []);
        setAdjustments(lastCached.payload?.adjustments || []);
        setPurchaseOrders(lastCached.payload?.purchaseOrders || []);
        setReturnTransactions(lastCached.payload?.returnTransactions || []);
        setExpenseTransactions(lastCached.payload?.expenseTransactions || []);
        setCustomStartDate(lastCached.startDate);
        setCustomEndDate(lastCached.endDate);
        setGuardrailStartDate(lastCached.startDate);
        setGuardrailEndDate(lastCached.endDate);
        setDateRange('custom');
        setIsGuardrailApplied(true);
        setReportCacheInfo({ savedAt: lastCached.savedAt, recordCount: lastCached.recordCount });
      }
      setLoading(false);
      setReportCacheInit(true);
    })();

    return () => {
      active = false;
    };
  }, [isAdmin, reportsLocKey, reportCacheInit]);

  const handleCheckReportCache = async (sDate: string, eDate: string, targetType = reportType): Promise<boolean> => {
    const cacheKey = buildReportCacheKey('reports', {
      subKey: targetType,
      locationId: reportsLocKey,
      startDate: sDate,
      endDate: eDate,
    });
    const cached = await getCachedReport<ReportsCachePayload>(cacheKey);
    if (!cached) return false;
    setSales(cached.payload?.sales || []);
    setAdjustments(cached.payload?.adjustments || []);
    setPurchaseOrders(cached.payload?.purchaseOrders || []);
    setReturnTransactions(cached.payload?.returnTransactions || []);
    setExpenseTransactions(cached.payload?.expenseTransactions || []);
    setCustomStartDate(sDate);
    setCustomEndDate(eDate);
    setGuardrailStartDate(sDate);
    setGuardrailEndDate(eDate);
    setDateRange('custom');
    setIsGuardrailApplied(true);
    setReportCacheInfo({ savedAt: cached.savedAt, recordCount: cached.recordCount });
    return true;
  };

  // When switching reportType, swap in cached snapshot for that report if present (0 reads) without auto-querying
  useEffect(() => {
    if (!reportCacheInit) return;
    handleCheckReportCache(guardrailStartDate, guardrailEndDate, reportType).then((hit) => {
      if (!hit && reportType !== 'inventory' && reportCacheInfo) {
        setSales([]);
        setAdjustments([]);
        setPurchaseOrders([]);
        setReturnTransactions([]);
        setExpenseTransactions([]);
        setIsGuardrailApplied(false);
        setReportCacheInfo(null);
      }
    });
  }, [reportType]);

  const handleClearReportCache = async () => {
    await clearReportCache('reports');
    setReportCacheInfo(null);
    setSales([]);
    setAdjustments([]);
    setPurchaseOrders([]);
    setReturnTransactions([]);
    setExpenseTransactions([]);
    setIsGuardrailApplied(false);
  };

  const handleGeneratePDF = () => {
    if (!isGuardrailApplied) {
      setIsGuardrailApplied(true);
      toast.info('Applying date range query and preparing report PDF...');
      setTimeout(() => {
        window.print();
      }, 450);
      return;
    }
    window.print();
  };

  const uniqueCategories = useMemo(() => {
    const cats = products.map(p => p.category).filter(Boolean);
    return Array.from(new Set(cats)).sort();
  }, [products]);

  const uniqueBrands = useMemo(() => {
    const list = selectedCategories.length > 0 
      ? products.filter(p => p.category && selectedCategories.includes(p.category)) 
      : products;
    const brands = list.map(p => p.brand).filter(Boolean) as string[];
    return Array.from(new Set(brands)).sort();
  }, [products, selectedCategories]);

  const selectableProducts = useMemo(() => {
    return products.filter(p => {
      if (selectedCategories.length > 0 && (!p.category || !selectedCategories.includes(p.category))) return false;
      if (selectedBrands.length > 0 && (!p.brand || !selectedBrands.includes(p.brand))) return false;
      return true;
    }).sort((a, b) => a.name.localeCompare(b.name));
  }, [products, selectedCategories, selectedBrands]);

  const productFilterOptions: SearchableMultiOption[] = useMemo(() => {
    return selectableProducts.map(p => ({
      id: p.id,
      label: p.name,
      subLabel: `SKU: ${p.sku}${p.brand ? ` • ${p.brand}` : ''}`,
      badge: p.category
    }));
  }, [selectableProducts]);

  const getSaleCustomerName = (sale: Sale) => {
    if (sale.customerDetails?.name && sale.customerDetails.name.trim()) {
      return sale.customerDetails.name.trim();
    }
    if (sale.customerId && sale.customerId !== 'walk-in') {
      const match = customers.find(c => c.id === sale.customerId);
      if (match?.name) return match.name;
      return `Customer (${sale.customerId.slice(0, 6)})`;
    }
    return 'Walk-in Customer';
  };

  const getSaleLoyaltyCardNumber = (sale: Sale) => {
    if (sale.customerDetails?.loyaltyCardNumber && sale.customerDetails.loyaltyCardNumber.trim()) {
      return sale.customerDetails.loyaltyCardNumber.trim();
    }
    if (sale.customerId && sale.customerId !== 'walk-in') {
      const cust = customers.find(c => c.id === sale.customerId);
      if (cust?.loyaltyCardNumber && cust.loyaltyCardNumber.trim()) {
        return cust.loyaltyCardNumber.trim();
      }
      const card = loyaltyCards.find(l => l.customerId === sale.customerId);
      if (card?.cardNumber && card.cardNumber.trim()) {
        return card.cardNumber.trim();
      }
    }
    return '—';
  };

  const getSalePromoCode = (sale: Sale) => {
    if (sale.promoCode && sale.promoCode.trim()) {
      return sale.promoCode.trim();
    }
    return '—';
  };

  const categoryFilterOptions: SearchableMultiOption[] = useMemo(() => {
    return uniqueCategories.map(cat => ({
      id: cat,
      label: cat,
    }));
  }, [uniqueCategories]);

  const brandFilterOptions: SearchableMultiOption[] = useMemo(() => {
    return uniqueBrands.map(brand => ({
      id: brand,
      label: brand,
    }));
  }, [uniqueBrands]);

  const sellerFilterOptions: SearchableMultiOption[] = useMemo(() => {
    return usersList.map(u => ({
      id: u.id,
      label: u.name || u.email || 'Unknown',
      subLabel: u.email && u.name ? u.email : undefined,
      badge: u.role ? String(u.role).toUpperCase() : undefined,
      badgeClassName: u.role === 'admin' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700'
    }));
  }, [usersList]);

  const adjustmentCategoryFilterOptions: SearchableMultiOption[] = useMemo(() => {
    return ADJUSTMENT_CATEGORIES.map(cat => ({
      id: cat.value,
      label: cat.label,
    }));
  }, []);

  const customerFilterOptions: SearchableMultiOption[] = useMemo(() => {
    const map = new Map<string, { label: string; subLabel?: string; badge?: string }>();
    customers.forEach(c => {
      if (c.name && c.name.trim()) {
        const sub = [c.phone, c.email].filter(Boolean).join(' • ');
        const cardNum = c.loyaltyCardNumber;
        map.set(c.id, {
          label: c.name.trim(),
          subLabel: sub || undefined,
          badge: cardNum ? `Card: ${cardNum}` : 'Member'
        });
      }
    });
    sales.forEach(s => {
      const name = getSaleCustomerName(s);
      if (name && name !== 'Walk-in Customer') {
        const key = s.customerId && s.customerId !== 'walk-in' ? s.customerId : name;
        if (!map.has(key)) {
          map.set(key, { label: name });
        }
      }
    });
    return Array.from(map.entries())
      .map(([id, info]) => ({ 
        id, 
        label: info.label,
        subLabel: info.subLabel,
        badge: info.badge,
        badgeClassName: 'bg-indigo-50 text-indigo-700 border border-indigo-200'
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [customers, sales, loyaltyCards]);

  const promoFilterOptions: SearchableMultiOption[] = useMemo(() => {
    const set = new Set<string>();
    promos.forEach(p => {
      if (p.code && p.code.trim()) set.add(p.code.trim().toUpperCase());
    });
    sales.forEach(s => {
      const code = getSalePromoCode(s);
      if (code && code !== '—') set.add(code.toUpperCase());
    });
    
    const list: SearchableMultiOption[] = [
      {
        id: 'none',
        label: 'No Promo Applied',
        subLabel: 'Transactions without promo codes',
        badge: 'Regular',
        badgeClassName: 'bg-slate-100 text-slate-600'
      }
    ];

    Array.from(set).sort().forEach(code => {
      const promoObj = promos.find(p => p.code?.toUpperCase() === code);
      const discountDesc = promoObj 
        ? `Discount: ₱${promoObj.amount?.toLocaleString() || 0}`
        : undefined;
      list.push({
        id: code,
        label: code,
        subLabel: discountDesc,
        badge: 'Promo',
        badgeClassName: 'bg-emerald-50 text-emerald-700 border border-emerald-200'
      });
    });

    return list;
  }, [promos, sales]);

  const DEFAULT_EXPENSE_CATEGORIES = useMemo(() => [
    'Supplies',
    'Utilities',
    'Rent',
    'Salary',
    'Maintenance',
    'Marketing',
    'Taxes',
    'Delivery/Shipping Fee',
    'General'
  ], []);

  const uniqueExpenseCategories = useMemo(() => {
    const set = new Set<string>(DEFAULT_EXPENSE_CATEGORIES);
    expenseTransactions.forEach(e => {
      if (e.category && e.category.trim()) set.add(e.category.trim());
    });
    return Array.from(set).sort();
  }, [expenseTransactions, DEFAULT_EXPENSE_CATEGORIES]);

  const expenseCategoryFilterOptions: SearchableMultiOption[] = useMemo(() => {
    return uniqueExpenseCategories.map(cat => ({
      id: cat,
      label: cat
    }));
  }, [uniqueExpenseCategories]);

  const sourceOfFundsFilterOptions: SearchableMultiOption[] = useMemo(() => {
    return accounts.map(acc => ({
      id: acc.id,
      label: acc.name,
      subLabel: acc.type ? `${acc.type.toUpperCase()} • Bal: ${settings.currency}${(acc.balance || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : undefined,
      badge: acc.type ? acc.type.toUpperCase() : undefined,
      badgeClassName: 'bg-emerald-50 text-emerald-700 border-emerald-200'
    }));
  }, [accounts, settings.currency]);

  const branchFilterOptions: SearchableMultiOption[] = useMemo(() => {
    const list: SearchableMultiOption[] = [
      {
        id: 'central',
        label: 'Central / Head Office',
        subLabel: 'Unassigned or central expenditures',
        badge: 'HQ',
        badgeClassName: 'bg-slate-100 text-slate-700'
      }
    ];
    locations.forEach(loc => {
      list.push({
        id: loc.id,
        label: loc.name,
        subLabel: [loc.city, loc.municipality].filter(Boolean).join(', ') || undefined,
        badge: loc.isWarehouse ? 'Warehouse' : 'Branch Store',
        badgeClassName: loc.isWarehouse ? 'bg-amber-50 text-amber-700' : 'bg-blue-50 text-blue-700'
      });
    });
    return list;
  }, [locations]);

  const processedSales = useMemo(() => {
    return sales.map(s => {
      // Filter items based on category, brand, product
      const matchingItems = s.items.filter(item => {
        const product = products.find(p => p.id === item.productId);
        
        if (selectedCategories.length > 0 && (!product || !selectedCategories.includes(product.category))) {
          return false;
        }
        if (selectedBrands.length > 0 && (!product || !selectedBrands.includes(product.brand))) {
          return false;
        }
        if (selectedProducts.length > 0 && !selectedProducts.includes(item.productId)) {
          return false;
        }
        return true;
      });

      // Calculate total revenue and profit for matching items in this sale
      const returnedAmount = matchingItems.reduce((sum, item) => sum + ((item.price ?? 0) * (item.returnedQuantity || 0)), 0);
      const originalSubtotal = matchingItems.reduce((sum, item) => sum + (item.subtotal ?? 0), 0);
      const netTotal = Math.max(0, originalSubtotal - returnedAmount);

      const netProfit = matchingItems.reduce((pSum, item) => {
        const product = products.find(p => p.id === item.productId);
        const cost = product?.cost || 0;
        const netQty = Math.max(0, (item.quantity ?? 0) - (item.returnedQuantity || 0));
        const itemSubtotal = item.quantity > 0 ? (item.subtotal / item.quantity) * netQty : 0;
        const itemCost = cost * netQty;
        return pSum + (itemSubtotal - itemCost);
      }, 0);

      return {
        ...s,
        matchingItems,
        netTotal,
        netProfit,
        hasMatchingItems: matchingItems.length > 0
      };
    });
  }, [sales, products, selectedCategories, selectedBrands, selectedProducts]);

  const filteredSales = useMemo(() => {
    return processedSales.filter(s => {
      // Must have matching items if any item filter is applied
      const hasFilterActive = selectedCategories.length > 0 || selectedBrands.length > 0 || selectedProducts.length > 0;
      if (hasFilterActive && !s.hasMatchingItems) return false;

      // Seller filter
      if (selectedSellers.length > 0 && !selectedSellers.includes(s.staffId)) return false;

      // Customer Name filter
      if (selectedCustomers.length > 0) {
        const custName = getSaleCustomerName(s).toLowerCase();
        const matchesCustomer = selectedCustomers.some(target => {
          if (s.customerId === target) return true;
          const matchedCust = customers.find(c => c.id === target);
          const targetName = (matchedCust?.name || target).toLowerCase();
          return custName === targetName;
        });
        if (!matchesCustomer) return false;
      }

      // Promo Code filter
      if (selectedPromos.length > 0) {
        const code = getSalePromoCode(s);
        const matchesPromo = selectedPromos.some(p => {
          if (p === 'none') {
            return code === '—';
          }
          return code.toUpperCase() === p.toUpperCase();
        });
        if (!matchesPromo) return false;
      }

      // Search term
      if (searchTerm) {
        const searchLower = searchTerm.toLowerCase();
        const sellerName = (usersList.find(u => u.id === s.staffId)?.name || s.staffName || 'Staff').toLowerCase();
        const customerName = getSaleCustomerName(s).toLowerCase();
        const loyaltyNum = getSaleLoyaltyCardNumber(s).toLowerCase();
        const promoCode = getSalePromoCode(s).toLowerCase();
        const matchesSearch = s.id.toLowerCase().includes(searchLower) ||
          sellerName.includes(searchLower) ||
          customerName.includes(searchLower) ||
          (loyaltyNum !== '—' && loyaltyNum.includes(searchLower)) ||
          (promoCode !== '—' && promoCode.includes(searchLower)) ||
          s.matchingItems.some(i => i.name.toLowerCase().includes(searchLower));
        if (!matchesSearch) return false;
      }

      return true;
    });
  }, [processedSales, selectedSellers, selectedCustomers, selectedPromos, searchTerm, selectedCategories, selectedBrands, selectedProducts, usersList, customers, loyaltyCards, promos]);

  const filteredProducts = useMemo(() => {
    return products.filter(p => {
      if (selectedCategories.length > 0 && (!p.category || !selectedCategories.includes(p.category))) return false;
      if (selectedBrands.length > 0 && (!p.brand || !selectedBrands.includes(p.brand))) return false;
      if (selectedProducts.length > 0 && !selectedProducts.includes(p.id)) return false;

      if (searchTerm) {
        const q = searchTerm.toLowerCase();
        const nameMatch = p.name.toLowerCase().includes(q);
        const skuMatch = p.sku?.toLowerCase().includes(q);
        const catMatch = p.category?.toLowerCase().includes(q);
        const brandMatch = p.brand?.toLowerCase().includes(q);
        if (!nameMatch && !skuMatch && !catMatch && !brandMatch) return false;
      }

      return true;
    });
  }, [products, selectedCategories, selectedBrands, selectedProducts, searchTerm]);

  const profitabilityData = useMemo(() => {
    const items = filteredProducts.map(product => {
      // Calculate sales from filteredSales (which considers date range, location, seller)
      const productSales = filteredSales.reduce((acc, sale) => {
        const item = sale.matchingItems.find(i => i.productId === product.id);
        if (item) {
          const netQty = Math.max(0, item.quantity - (item.returnedQuantity || 0));
          const netSubtotal = item.quantity > 0 ? (item.subtotal / item.quantity) * netQty : 0;
          acc.quantity += netQty;
          acc.revenue += netSubtotal;
        }
        return acc;
      }, { quantity: 0, revenue: 0 });

      const totalCost = productSales.quantity * (product.cost || 0);
      const profit = productSales.revenue - totalCost;

      return {
        product,
        unitsSold: productSales.quantity,
        revenue: productSales.revenue,
        cost: totalCost,
        profit
      };
    });

    if (selectedSellers.length > 0) {
      return items.filter(item => item.unitsSold > 0 || (selectedProducts.length > 0 && selectedProducts.includes(item.product.id)));
    }

    return items;
  }, [filteredProducts, filteredSales, selectedSellers, selectedProducts]);

  const salesBySellerData = useMemo(() => {
    const groups: { [staffId: string]: {
      sellerId: string;
      sellerName: string;
      sellerRole: string;
      ordersCount: number;
      itemsCount: number;
      revenue: number;
      profit: number;
    }} = {};

    filteredSales.forEach(s => {
      const staffId = s.staffId || 'anonymous';
      const staffName = s.staffName || 'Staff';
      if (!groups[staffId]) {
        const matchedUser = usersList.find(u => u.id === staffId);
        groups[staffId] = {
          sellerId: staffId,
          sellerName: matchedUser?.name || staffName,
          sellerRole: matchedUser?.role || 'Staff',
          ordersCount: 0,
          itemsCount: 0,
          revenue: 0,
          profit: 0
        };
      }

      const group = groups[staffId];
      group.ordersCount += 1;
      const netItemsQty = s.matchingItems.reduce((sum, item) => sum + Math.max(0, item.quantity - (item.returnedQuantity || 0)), 0);
      group.itemsCount += netItemsQty;
      group.revenue += s.netTotal;
      group.profit += s.netProfit;
    });

    let result = Object.values(groups).filter(g => g.ordersCount > 0);
    if (searchTerm) {
      const q = searchTerm.toLowerCase();
      result = result.filter(g => g.sellerName.toLowerCase().includes(q) || g.sellerRole.toLowerCase().includes(q));
    }

    return result.sort((a, b) => b.revenue - a.revenue);
  }, [filteredSales, usersList, searchTerm]);

  const filteredAdjustments = useMemo(() => {
    return adjustments.filter(adj => {
      if (selectedAdjustmentCategories.length > 0) {
        if (!selectedAdjustmentCategories.some(cat => matchesAdjustmentCategory(adj, cat))) return false;
      }

      if (selectedProducts.length > 0 && !selectedProducts.includes(adj.productId)) return false;

      if (selectedCategories.length > 0 || selectedBrands.length > 0) {
        const prod = products.find(p => p.id === adj.productId);
        if (selectedCategories.length > 0 && (!prod || !prod.category || !selectedCategories.includes(prod.category))) return false;
        if (selectedBrands.length > 0 && (!prod || !prod.brand || !selectedBrands.includes(prod.brand))) return false;
      }

      if (selectedSellers.length > 0 && !selectedSellers.includes(adj.adjustedBy)) return false;

      if (searchTerm) {
        const q = searchTerm.toLowerCase();
        const prodNameMatch = adj.productName?.toLowerCase().includes(q);
        const reasonMatch = adj.reason?.toLowerCase().includes(q);
        const byMatch = adj.adjustedByName?.toLowerCase().includes(q);
        const locMatch = adj.locationName?.toLowerCase().includes(q);
        if (!prodNameMatch && !reasonMatch && !byMatch && !locMatch) return false;
      }

      return true;
    });
  }, [adjustments, products, selectedAdjustmentCategories, selectedProducts, selectedCategories, selectedBrands, selectedSellers, searchTerm]);

  const productMovementEvents = useMemo(() => {
    const events: ProductMovementEvent[] = [];

    // Helper map for quick product lookup
    const prodMap = new Map<string, Product>();
    products.forEach(p => prodMap.set(p.id, p));

    // 1. Sales
    sales.forEach(s => {
      if (s.status === 'voided') return;
      const saleDate = s.timestamp?.toDate ? s.timestamp.toDate() : new Date();
      if (saleDate < start || saleDate > end) return;
      if (effectiveLocationId && s.locationId !== effectiveLocationId) return;

      const locName = locations.find(l => l.id === s.locationId)?.name || 'Unknown';
      const staffName = usersList.find(u => u.id === s.staffId)?.name || s.staffName || 'Staff';

      s.items.forEach((item, idx) => {
        const prod = prodMap.get(item.productId);
        const netQty = Math.max(0, item.quantity - (item.returnedQuantity || 0));
        if (netQty <= 0) return;

        events.push({
          id: `sale-${s.id}-${idx}`,
          timestamp: saleDate,
          productId: item.productId,
          productName: item.name,
          category: prod?.category || 'Uncategorized',
          brand: prod?.brand || 'N/A',
          locationId: s.locationId,
          locationName: locName,
          type: 'sale',
          typeLabel: 'POS Sale (Outflow)',
          quantityChange: -netQty,
          reasonOrNotes: `Sale #${s.id.slice(0, 8)} (${getPaymentMethodName(s.paymentMethod)})`,
          referenceId: s.id,
          performedBy: staffName
        });
      });
    });

    // 2. Customer Returns (Restocked)
    returnTransactions.forEach(r => {
      const retDate = r.timestamp?.toDate ? r.timestamp.toDate() : new Date();
      if (retDate < start || retDate > end) return;
      if (effectiveLocationId && r.locationId !== effectiveLocationId) return;

      const locName = locations.find(l => l.id === r.locationId)?.name || 'Unknown';
      const staffName = r.staffName || 'Staff';

      r.items.forEach((item, idx) => {
        if (!item.restock) return;
        const prod = prodMap.get(item.productId);

        events.push({
          id: `return-${r.id}-${idx}`,
          timestamp: retDate,
          productId: item.productId,
          productName: item.name,
          category: prod?.category || 'Uncategorized',
          brand: prod?.brand || 'N/A',
          locationId: r.locationId,
          locationName: locName,
          type: 'return',
          typeLabel: 'Customer Return (Restocked)',
          quantityChange: +item.quantity,
          reasonOrNotes: `Return from Sale #${r.originalSaleId.slice(0, 8)}${item.reason ? ` (${item.reason})` : ''}`,
          referenceId: r.id,
          performedBy: staffName
        });
      });
    });

    // 3. Stock Adjustments
    adjustments.forEach(a => {
      const adjDate = a.timestamp?.toDate ? a.timestamp.toDate() : new Date();
      if (adjDate < start || adjDate > end) return;
      if (effectiveLocationId && a.locationId !== effectiveLocationId) return;

      const prod = prodMap.get(a.productId);
      const locName = locations.find(l => l.id === a.locationId)?.name || a.locationName || 'Unknown';

      let qtyChange = a.adjustmentQuantity;
      if (a.type === 'subtract') {
        qtyChange = -Math.abs(a.adjustmentQuantity);
      } else if (a.type === 'add') {
        qtyChange = Math.abs(a.adjustmentQuantity);
      }

      events.push({
        id: `adj-${a.id}`,
        timestamp: adjDate,
        productId: a.productId,
        productName: a.productName,
        category: prod?.category || 'Uncategorized',
        brand: prod?.brand || 'N/A',
        locationId: a.locationId,
        locationName: locName,
        type: 'adjustment',
        typeLabel: a.type === 'add' ? 'Stock Addition' : a.type === 'subtract' ? 'Stock Deduction / Loss' : 'Stock Set Count',
        quantityChange: qtyChange,
        adjNewStock: a.newStock,
        reasonOrNotes: a.reason || 'Manual Adjustment',
        referenceId: a.id,
        performedBy: a.adjustedByName || 'Staff'
      });
    });

    // 4. Purchase Orders Received
    purchaseOrders.forEach(po => {
      if (po.status !== 'received' && po.status !== 'partially_received') return;
      const poDate = po.receivedAt?.toDate ? po.receivedAt.toDate() : (po.updatedAt?.toDate ? po.updatedAt.toDate() : (po.createdAt?.toDate ? po.createdAt.toDate() : new Date()));
      if (poDate < start || poDate > end) return;
      if (effectiveLocationId && po.locationId !== effectiveLocationId) return;

      const locName = locations.find(l => l.id === po.locationId)?.name || 'Unknown';

      po.items.forEach((item, idx) => {
        const recvQty = item.receivedQuantity ?? item.quantity;
        if (recvQty <= 0) return;
        const prod = prodMap.get(item.productId);

        events.push({
          id: `po-${po.id}-${idx}`,
          timestamp: poDate,
          productId: item.productId,
          productName: item.name,
          category: prod?.category || 'Uncategorized',
          brand: prod?.brand || 'N/A',
          locationId: po.locationId,
          locationName: locName,
          type: 'po_received',
          typeLabel: 'Purchase Order Received',
          quantityChange: +recvQty,
          reasonOrNotes: `Received PO #${po.poNumber} from ${po.supplierName || 'Supplier'}`,
          referenceId: po.poNumber || po.id,
          performedBy: po.createdBy || 'Purchasing'
        });
      });
    });

    // Group events by (productId, locationId) to calculate running End Count for each product at each branch
    const eventsByProdLoc = new Map<string, ProductMovementEvent[]>();
    events.forEach(ev => {
      const key = `${ev.productId}_${ev.locationId}`;
      if (!eventsByProdLoc.has(key)) {
        eventsByProdLoc.set(key, []);
      }
      eventsByProdLoc.get(key)!.push(ev);
    });

    eventsByProdLoc.forEach((groupEvents) => {
      // Sort newest to oldest
      groupEvents.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

      const firstEv = groupEvents[0];
      const prod = prodMap.get(firstEv.productId);
      const locStock = prod?.stocks?.[firstEv.locationId] ?? (firstEv.locationId === selectedLocationId ? (prod?.stock ?? 0) : (prod?.stock ?? 0));

      let runningStock = locStock;
      for (let i = 0; i < groupEvents.length; i++) {
        const ev = groupEvents[i];
        if (ev.adjNewStock !== undefined) {
          ev.endCount = ev.adjNewStock;
          runningStock = ev.adjNewStock - ev.quantityChange;
        } else {
          ev.endCount = runningStock;
          runningStock = runningStock - ev.quantityChange;
        }
      }
    });

    events.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
    return events;
  }, [sales, returnTransactions, adjustments, purchaseOrders, products, locations, usersList, effectiveLocationId, selectedLocationId, start, end]);

  const filteredMovementEvents = useMemo(() => {
    return productMovementEvents.filter(ev => {
      if (selectedCategories.length > 0 && (!ev.category || !selectedCategories.includes(ev.category))) return false;
      if (selectedBrands.length > 0 && (!ev.brand || !selectedBrands.includes(ev.brand))) return false;
      if (selectedProducts.length > 0 && !selectedProducts.includes(ev.productId)) return false;
      if (selectedSellers.length > 0 && !selectedSellers.includes(ev.performedBy)) return false;

      if (searchTerm) {
        const q = searchTerm.toLowerCase();
        const pMatch = ev.productName.toLowerCase().includes(q);
        const refMatch = ev.referenceId.toLowerCase().includes(q);
        const notesMatch = ev.reasonOrNotes.toLowerCase().includes(q);
        const typeMatch = ev.typeLabel.toLowerCase().includes(q);
        const actorMatch = ev.performedBy.toLowerCase().includes(q);
        if (!pMatch && !refMatch && !notesMatch && !typeMatch && !actorMatch) return false;
      }

      return true;
    });
  }, [productMovementEvents, selectedCategories, selectedBrands, selectedProducts, selectedSellers, searchTerm]);

  const productMovementSummary = useMemo(() => {
    const summaryMap: { [productId: string]: {
      productId: string;
      productName: string;
      category: string;
      brand: string;
      inflow: number;
      outflow: number;
      netChange: number;
      currentStock: number;
      eventsCount: number;
    }} = {};

    filteredMovementEvents.forEach(ev => {
      if (!summaryMap[ev.productId]) {
        const prod = products.find(p => p.id === ev.productId);
        const currStock = effectiveLocationId 
          ? (prod?.stocks?.[effectiveLocationId] ?? 0)
          : (prod?.stock ?? 0);

        summaryMap[ev.productId] = {
          productId: ev.productId,
          productName: ev.productName,
          category: ev.category,
          brand: ev.brand,
          inflow: 0,
          outflow: 0,
          netChange: 0,
          currentStock: currStock,
          eventsCount: 0
        };
      }

      const item = summaryMap[ev.productId];
      item.eventsCount += 1;
      if (ev.quantityChange > 0) {
        item.inflow += ev.quantityChange;
      } else {
        item.outflow += Math.abs(ev.quantityChange);
      }
      item.netChange += ev.quantityChange;
    });

    return Object.values(summaryMap).sort((a, b) => b.eventsCount - a.eventsCount);
  }, [filteredMovementEvents, products, effectiveLocationId]);

  const filteredExpenses = useMemo(() => {
    return expenseTransactions.filter(e => {
      // 1. Branch filter
      if (selectedExpenseBranches.length > 0) {
        const matchesBranch = selectedExpenseBranches.some(b => {
          if (b === 'central') return !e.locationId || e.locationId === '';
          return e.locationId === b;
        });
        if (!matchesBranch) return false;
      } else if (effectiveLocationId) {
        if (e.locationId && e.locationId !== effectiveLocationId) return false;
      }

      // 2. Source of funds filter
      if (selectedExpenseSources.length > 0) {
        if (!selectedExpenseSources.includes(e.accountId)) return false;
      }

      // 3. Category filter
      if (selectedExpenseCategories.length > 0) {
        const cat = (e.category || '').toLowerCase();
        if (!selectedExpenseCategories.some(c => c.toLowerCase() === cat)) return false;
      }

      // 4. Staff / Recorded by filter
      if (selectedSellers.length > 0) {
        if (!selectedSellers.includes(e.createdBy)) return false;
      }

      // 5. Search term
      if (searchTerm) {
        const q = searchTerm.toLowerCase();
        const descMatch = (e.description || '').toLowerCase().includes(q);
        const catMatch = (e.category || '').toLowerCase().includes(q);
        const accMatch = (e.accountName || '').toLowerCase().includes(q);
        const branchMatch = (e.locationName || '').toLowerCase().includes(q);
        const actorMatch = (e.createdByName || '').toLowerCase().includes(q);
        const idMatch = (e.id || '').toLowerCase().includes(q);
        if (!descMatch && !catMatch && !accMatch && !branchMatch && !actorMatch && !idMatch) return false;
      }

      return true;
    });
  }, [expenseTransactions, selectedExpenseBranches, effectiveLocationId, selectedExpenseSources, selectedExpenseCategories, selectedSellers, searchTerm]);

  const expenseTotals = useMemo(() => {
    const totalAmount = filteredExpenses.reduce((sum, e) => sum + (e.amount || 0), 0);

    const byAccount: Record<string, { accountId: string; accountName: string; amount: number; count: number; currentBalance: number; accountType: string }> = {};
    filteredExpenses.forEach(e => {
      const accId = e.accountId || 'unspecified';
      if (!byAccount[accId]) {
        const acc = accounts.find(a => a.id === e.accountId);
        byAccount[accId] = {
          accountId: accId,
          accountName: e.accountName || acc?.name || 'Unspecified Account',
          amount: 0,
          count: 0,
          currentBalance: acc?.balance ?? 0,
          accountType: acc?.type || 'cash'
        };
      }
      byAccount[accId].amount += (e.amount || 0);
      byAccount[accId].count += 1;
    });

    const accountList = Object.values(byAccount).sort((a, b) => b.amount - a.amount);
    const topAccount = accountList[0] || null;

    const byCat: Record<string, { category: string; amount: number; count: number }> = {};
    filteredExpenses.forEach(e => {
      const cat = e.category || 'General';
      if (!byCat[cat]) {
        byCat[cat] = { category: cat, amount: 0, count: 0 };
      }
      byCat[cat].amount += (e.amount || 0);
      byCat[cat].count += 1;
    });
    const categoryList = Object.values(byCat).sort((a, b) => b.amount - a.amount);
    const topCategory = categoryList[0] || null;

    const totalCurrentLiquidity = accounts.reduce((sum, a) => sum + (a.balance || 0), 0);

    return {
      totalAmount,
      count: filteredExpenses.length,
      byAccount: accountList,
      topAccount,
      byCategory: categoryList,
      topCategory,
      totalCurrentLiquidity
    };
  }, [filteredExpenses, accounts]);

  const totalRevenue = useMemo(() => {
    return filteredSales.reduce((sum, s) => sum + s.netTotal, 0);
  }, [filteredSales]);

  const totalProfit = useMemo(() => {
    return filteredSales.reduce((sum, s) => sum + s.netProfit, 0);
  }, [filteredSales]);

  // Current active data list based on reportType and view
  const currentTotalRecords = useMemo(() => {
    switch (reportType) {
      case 'sales':
        return filteredSales.length;
      case 'sales-by-seller':
        return salesBySellerData.length;
      case 'inventory':
        return filteredProducts.length;
      case 'profit':
        return profitabilityData.length;
      case 'stock-adjustments':
        return filteredAdjustments.length;
      case 'product-movement':
        return movementSubView === 'detailed' ? filteredMovementEvents.length : productMovementSummary.length;
      case 'expense-liquidity':
        return filteredExpenses.length;
      default:
        return 0;
    }
  }, [reportType, movementSubView, filteredSales.length, salesBySellerData.length, filteredProducts.length, profitabilityData.length, filteredAdjustments.length, filteredMovementEvents.length, productMovementSummary.length, filteredExpenses.length]);

  const totalPages = useMemo(() => {
    return Math.max(1, Math.ceil(currentTotalRecords / pageSize));
  }, [currentTotalRecords, pageSize]);

  // Sorted datasets reflecting active multi-column sort rules
  const sortedSales = useMemo(() => {
    const rules = sortRulesByReport['sales'] || [];
    return applyMultiSort(filteredSales, rules, (sale, colId) => {
      switch (colId) {
        case 'orderId': return sale.id;
        case 'date': return parseTimestampDate(sale.timestamp).getTime();
        case 'location': return locations.find(l => l.id === sale.locationId)?.name || '';
        case 'customer': return getSaleCustomerName(sale);
        case 'loyaltyCard': return getSaleLoyaltyCardNumber(sale);
        case 'promoCode': return getSalePromoCode(sale);
        case 'items': {
          const items = (selectedCategories.length > 0 || selectedBrands.length > 0 || selectedProducts.length > 0) ? sale.matchingItems : sale.items;
          return items.reduce((sum, item) => sum + Math.max(0, item.quantity - (item.returnedQuantity || 0)), 0);
        }
        case 'method': return getPaymentMethodName(sale.paymentMethod);
        case 'amount': return sale.netTotal;
        default: return '';
      }
    });
  }, [filteredSales, sortRulesByReport, locations, selectedCategories, selectedBrands, selectedProducts]);

  const sortedSalesBySeller = useMemo(() => {
    const rules = sortRulesByReport['sales-by-seller'] || [];
    return applyMultiSort(salesBySellerData, rules, (d, colId) => {
      switch (colId) {
        case 'sellerName': return d.sellerName;
        case 'role': return d.sellerRole;
        case 'ordersCount': return d.ordersCount;
        case 'itemsSold': return d.itemsCount;
        case 'revenue': return d.revenue;
        case 'profit': return d.profit;
        case 'avgOrderValue': return d.revenue / (d.ordersCount || 1);
        default: return '';
      }
    });
  }, [salesBySellerData, sortRulesByReport]);

  const sortedProducts = useMemo(() => {
    const rules = sortRulesByReport['inventory'] || [];
    return applyMultiSort(filteredProducts, rules, (p, colId) => {
      const stock = selectedLocationId === 'all' 
        ? Object.values(p.stocks || {}).reduce((s, val) => (s as number) + Number(val), 0) as number
        : Number(p.stocks?.[selectedLocationId] || 0);
      switch (colId) {
        case 'name': return p.name;
        case 'category': return p.category;
        case 'stock': return stock;
        case 'cost': return p.cost ?? 0;
        case 'totalValue': return (p.cost ?? 0) * stock;
        default: return '';
      }
    });
  }, [filteredProducts, sortRulesByReport, selectedLocationId]);

  const sortedProfitability = useMemo(() => {
    const rules = sortRulesByReport['profit'] || [];
    return applyMultiSort(profitabilityData, rules, (item, colId) => {
      switch (colId) {
        case 'name': return item.product.name;
        case 'unitsSold': return item.unitsSold;
        case 'revenue': return item.revenue;
        case 'cost': return item.cost;
        case 'profit': return item.profit;
        default: return '';
      }
    });
  }, [profitabilityData, sortRulesByReport]);

  const sortedAdjustments = useMemo(() => {
    const rules = sortRulesByReport['stock-adjustments'] || [];
    return applyMultiSort(filteredAdjustments, rules, (adj, colId) => {
      switch (colId) {
        case 'date': return parseTimestampDate(adj.timestamp).getTime();
        case 'productName': return adj.productName || '';
        case 'location': return adj.locationName || '';
        case 'category': return adj.reasonCategory || adj.reason || '';
        case 'type': return adj.type || '';
        case 'adjustmentQuantity': return adj.adjustmentQuantity;
        case 'newStock': return adj.newStock;
        case 'reason': return adj.reason || '';
        case 'adjustedByName': return adj.adjustedByName || '';
        default: return '';
      }
    });
  }, [filteredAdjustments, sortRulesByReport]);

  const sortedMovementEvents = useMemo(() => {
    const rules = sortRulesByReport['product-movement-detailed'] || [];
    return applyMultiSort(filteredMovementEvents, rules, (ev, colId) => {
      switch (colId) {
        case 'date': return ev.timestamp.getTime();
        case 'productName': return ev.productName;
        case 'location': return ev.locationName;
        case 'typeLabel': return ev.typeLabel;
        case 'quantityChange': return ev.quantityChange;
        case 'endCount': return ev.endCount ?? 0;
        case 'reason': return ev.reasonOrNotes;
        case 'performedBy': return ev.performedBy;
        default: return '';
      }
    });
  }, [filteredMovementEvents, sortRulesByReport]);

  const sortedMovementSummary = useMemo(() => {
    const rules = sortRulesByReport['product-movement-summary'] || [];
    return applyMultiSort(productMovementSummary, rules, (item, colId) => {
      switch (colId) {
        case 'productName': return item.productName;
        case 'category': return item.category;
        case 'brand': return item.brand;
        case 'inflow': return item.inflow;
        case 'outflow': return item.outflow;
        case 'netChange': return item.netChange;
        case 'currentStock': return item.currentStock;
        default: return '';
      }
    });
  }, [productMovementSummary, sortRulesByReport]);

  const sortedExpenses = useMemo(() => {
    const rules = sortRulesByReport['expense-liquidity'] || [];
    return applyMultiSort(filteredExpenses, rules, (exp, colId) => {
      switch (colId) {
        case 'date': return parseTimestampDate(exp.timestamp).getTime();
        case 'expenseDescription': return exp.description || '';
        case 'expenseCategory': return exp.category || '';
        case 'sourceOfFunds': return exp.accountName || '';
        case 'branch': return exp.locationName || (locations.find(l => l.id === exp.locationId)?.name) || 'Central';
        case 'expenseAmount': return exp.amount || 0;
        case 'accountBalance': return exp.accountBalance ?? 0;
        case 'recordedBy': return exp.createdByName || '';
        default: return '';
      }
    });
  }, [filteredExpenses, sortRulesByReport, locations]);

  // Paginated slices for each dataset
  const paginatedSales = useMemo(() => {
    const startIdx = (currentPage - 1) * pageSize;
    return sortedSales.slice(startIdx, startIdx + pageSize);
  }, [sortedSales, currentPage, pageSize]);

  const paginatedSalesBySeller = useMemo(() => {
    const startIdx = (currentPage - 1) * pageSize;
    return sortedSalesBySeller.slice(startIdx, startIdx + pageSize);
  }, [sortedSalesBySeller, currentPage, pageSize]);

  const paginatedProducts = useMemo(() => {
    const startIdx = (currentPage - 1) * pageSize;
    return sortedProducts.slice(startIdx, startIdx + pageSize);
  }, [sortedProducts, currentPage, pageSize]);

  const paginatedProfitability = useMemo(() => {
    const startIdx = (currentPage - 1) * pageSize;
    return sortedProfitability.slice(startIdx, startIdx + pageSize);
  }, [sortedProfitability, currentPage, pageSize]);

  const paginatedAdjustments = useMemo(() => {
    const startIdx = (currentPage - 1) * pageSize;
    return sortedAdjustments.slice(startIdx, startIdx + pageSize);
  }, [sortedAdjustments, currentPage, pageSize]);

  const paginatedMovementEvents = useMemo(() => {
    const startIdx = (currentPage - 1) * pageSize;
    return sortedMovementEvents.slice(startIdx, startIdx + pageSize);
  }, [sortedMovementEvents, currentPage, pageSize]);

  const paginatedMovementSummary = useMemo(() => {
    const startIdx = (currentPage - 1) * pageSize;
    return sortedMovementSummary.slice(startIdx, startIdx + pageSize);
  }, [sortedMovementSummary, currentPage, pageSize]);

  const paginatedExpenses = useMemo(() => {
    const startIdx = (currentPage - 1) * pageSize;
    return sortedExpenses.slice(startIdx, startIdx + pageSize);
  }, [sortedExpenses, currentPage, pageSize]);

  const inventoryValue = useMemo(() => {
    return filteredProducts.reduce((sum, p) => {
      const stock = selectedLocationId === 'all' ? p.stock : (p.stocks?.[selectedLocationId] || 0);
      return sum + (p.cost * stock);
    }, 0);
  }, [filteredProducts, selectedLocationId]);

  const totalItemsSold = useMemo(() => {
    return filteredSales.reduce((sum, s) => {
      const items = (selectedCategories.length > 0 || selectedBrands.length > 0 || selectedProducts.length > 0) ? s.matchingItems : s.items;
      return sum + items.reduce((iSum, item) => iSum + Math.max(0, item.quantity - (item.returnedQuantity || 0)), 0);
    }, 0);
  }, [filteredSales, selectedCategories, selectedBrands, selectedProducts]);

  const topSellerInfo = useMemo(() => {
    if (salesBySellerData.length === 0) return { name: 'None', revenue: 0, orders: 0 };
    return {
      name: salesBySellerData[0].sellerName,
      revenue: salesBySellerData[0].revenue,
      orders: salesBySellerData[0].ordersCount
    };
  }, [salesBySellerData]);

  const inventoryUnitsTotal = useMemo(() => {
    return filteredProducts.reduce((sum, p) => {
      const stock = selectedLocationId === 'all' 
        ? Object.values(p.stocks || {}).reduce((s, val) => (s as number) + Number(val), 0) as number
        : Number(p.stocks?.[selectedLocationId] || 0);
      return sum + stock;
    }, 0);
  }, [filteredProducts, selectedLocationId]);

  const lowStockCount = useMemo(() => {
    return filteredProducts.filter(p => {
      const stock = selectedLocationId === 'all' 
        ? Object.values(p.stocks || {}).reduce((s, val) => (s as number) + Number(val), 0) as number
        : Number(p.stocks?.[selectedLocationId] || 0);
      return stock <= p.lowStockThreshold;
    }).length;
  }, [filteredProducts, selectedLocationId]);

  const outOfStockCount = useMemo(() => {
    return filteredProducts.filter(p => {
      const stock = selectedLocationId === 'all' 
        ? Object.values(p.stocks || {}).reduce((s, val) => (s as number) + Number(val), 0) as number
        : Number(p.stocks?.[selectedLocationId] || 0);
      return stock <= 0;
    }).length;
  }, [filteredProducts, selectedLocationId]);

  const profitTotals = useMemo(() => {
    const revenue = profitabilityData.reduce((sum, i) => sum + i.revenue, 0);
    const cost = profitabilityData.reduce((sum, i) => sum + i.cost, 0);
    const profit = profitabilityData.reduce((sum, i) => sum + i.profit, 0);
    const margin = revenue > 0 ? (profit / revenue) * 100 : 0;
    const units = profitabilityData.reduce((sum, i) => sum + i.unitsSold, 0);
    return { revenue, cost, profit, margin, units };
  }, [profitabilityData]);

  const adjustmentTotals = useMemo(() => {
    const additions = filteredAdjustments.filter(a => a.adjustmentQuantity > 0).reduce((sum, a) => sum + a.adjustmentQuantity, 0);
    const deductions = filteredAdjustments.filter(a => a.adjustmentQuantity < 0).reduce((sum, a) => sum + Math.abs(a.adjustmentQuantity), 0);
    const net = filteredAdjustments.reduce((sum, a) => sum + a.adjustmentQuantity, 0);
    return { additions, deductions, net, count: filteredAdjustments.length };
  }, [filteredAdjustments]);

  const movementTotals = useMemo(() => {
    const inflow = filteredMovementEvents.filter(e => e.quantityChange > 0).reduce((sum, e) => sum + e.quantityChange, 0);
    const outflow = filteredMovementEvents.filter(e => e.quantityChange < 0).reduce((sum, e) => sum + Math.abs(e.quantityChange), 0);
    const net = filteredMovementEvents.reduce((sum, e) => sum + e.quantityChange, 0);
    return { inflow, outflow, net, count: filteredMovementEvents.length };
  }, [filteredMovementEvents]);

  const reportDisplayTitle = useMemo(() => {
    switch (reportType) {
      case 'sales':
        return 'Sales Performance & Transaction Report';
      case 'sales-by-seller':
        return 'Sales by Staff / Seller Performance Report';
      case 'inventory':
        return 'Inventory Valuation & Stock Status Report';
      case 'profit':
        return 'Product Profitability & Margin Analysis Report';
      case 'stock-adjustments':
        return 'Stock Adjustments & Audit Trail Report';
      case 'product-movement':
        return movementSubView === 'detailed' 
          ? 'Product Movement Detailed History Log' 
          : 'Product Movement Per-Product Summary Report';
      case 'expense-liquidity':
        return 'Liquidity of Expenses & Cash Outflow Report';
      default:
        return 'Business Performance Report';
    }
  }, [reportType, movementSubView]);

  const activeFiltersSummary = useMemo(() => {
    const filters: string[] = [];
    if (reportType === 'expense-liquidity') {
      if (selectedExpenseSources.length > 0) {
        const names = selectedExpenseSources.map(id => accounts.find(a => a.id === id)?.name || id).join(', ');
        filters.push(`Sources: ${names}`);
      }
      if (selectedExpenseCategories.length > 0) {
        filters.push(`Expense Categories: ${selectedExpenseCategories.join(', ')}`);
      }
      if (selectedExpenseBranches.length > 0) {
        const names = selectedExpenseBranches.map(b => b === 'central' ? 'Central / Head Office' : (locations.find(l => l.id === b)?.name || b)).join(', ');
        filters.push(`Branches: ${names}`);
      }
      if (selectedSellers.length > 0) {
        const names = selectedSellers.map(id => usersList.find(u => u.id === id)?.name || id).join(', ');
        filters.push(`Recorded By: ${names}`);
      }
    } else {
      if (selectedCategories.length > 0) filters.push(`Categories: ${selectedCategories.join(', ')}`);
      if (selectedBrands.length > 0) filters.push(`Brands: ${selectedBrands.join(', ')}`);
      if (selectedProducts.length > 0) {
        const names = selectedProducts.map(id => products.find(p => p.id === id)?.name || id).join(', ');
        filters.push(`Products: ${names}`);
      }
      if (selectedSellers.length > 0) {
        const names = selectedSellers.map(id => usersList.find(u => u.id === id)?.name || id).join(', ');
        filters.push(`Staff: ${names}`);
      }
      if (selectedCustomers.length > 0) {
        const names = selectedCustomers.map(id => customers.find(c => c.id === id)?.name || id).join(', ');
        filters.push(`Customers: ${names}`);
      }
      if (selectedPromos.length > 0) {
        const names = selectedPromos.map(p => p === 'none' ? 'No Promo' : p).join(', ');
        filters.push(`Promos: ${names}`);
      }
      if (reportType === 'stock-adjustments' && selectedAdjustmentCategories.length > 0) {
        const names = selectedAdjustmentCategories.map(cat => ADJUSTMENT_CATEGORIES.find(c => c.value === cat)?.label || cat).join(', ');
        filters.push(`Adjustment Types: ${names}`);
      }
    }
    if (searchTerm) filters.push(`Search: "${searchTerm}"`);
    return filters.length > 0 ? filters.join(' • ') : 'All records in date range';
  }, [selectedCategories, selectedBrands, selectedProducts, selectedSellers, selectedCustomers, selectedPromos, reportType, selectedAdjustmentCategories, selectedExpenseSources, selectedExpenseCategories, selectedExpenseBranches, searchTerm, products, usersList, customers, accounts, locations]);

  const renderSaleRow = (sale: typeof processedSales[number]) => (
    <TableRow key={sale.id} className="hover:bg-slate-50/50 transition-colors">
      <TableCell className="font-mono text-[10px] text-slate-500">#{sale.id.slice(0, 8)}</TableCell>
      <TableCell className="text-xs font-medium">
        {format(parseTimestampDate(sale.timestamp), 'MMM dd, yyyy HH:mm')}
      </TableCell>
      {selectedLocationId === 'all' && (
        <TableCell className="text-xs">
          {locations.find(l => l.id === sale.locationId)?.name || 'Unknown'}
        </TableCell>
      )}
      <TableCell className="text-xs font-medium text-slate-900">
        <div className="flex items-center gap-1.5">
          <span className="truncate max-w-[140px]" title={getSaleCustomerName(sale)}>{getSaleCustomerName(sale)}</span>
          {sale.customerId && sale.customerId !== 'walk-in' && (
            <Badge variant="outline" className="text-[9px] px-1 py-0 bg-indigo-50/60 text-indigo-700 border-indigo-200 shrink-0">
              Member
            </Badge>
          )}
        </div>
      </TableCell>
      <TableCell className="text-xs">
        {getSaleLoyaltyCardNumber(sale) !== '—' ? (
          <Badge variant="outline" className="font-mono text-[10px] bg-amber-50 text-amber-800 border-amber-200 font-semibold whitespace-nowrap">
            {getSaleLoyaltyCardNumber(sale)}
          </Badge>
        ) : (
          <span className="text-slate-400 font-mono text-[11px]">—</span>
        )}
      </TableCell>
      <TableCell className="text-xs">
        {getSalePromoCode(sale) !== '—' ? (
          <Badge variant="outline" className="font-mono text-[10px] bg-emerald-50 text-emerald-700 border-emerald-200 font-semibold whitespace-nowrap">
            {getSalePromoCode(sale)}
          </Badge>
        ) : (
          <span className="text-slate-400 font-mono text-[11px]">—</span>
        )}
      </TableCell>
      <TableCell>
        <div className="flex flex-wrap gap-1">
          {(selectedCategories.length > 0 || selectedBrands.length > 0 || selectedProducts.length > 0 ? sale.matchingItems : sale.items).map((item, idx) => {
            const netQty = item.quantity - (item.returnedQuantity || 0);
            return (
              <Badge key={idx} variant="outline" className="text-[10px] font-normal bg-white">
                {item.name} x{netQty}
                {item.returnedQuantity && item.returnedQuantity > 0 ? (
                  <span className="text-rose-500 font-bold ml-1">({item.returnedQuantity} ret)</span>
                ) : null}
              </Badge>
            );
          })}
        </div>
      </TableCell>
      <TableCell>
        <Badge variant="secondary" className="text-[10px] font-medium">
          {getPaymentMethodName(sale.paymentMethod)}
        </Badge>
      </TableCell>
      <TableCell className="text-right font-bold text-slate-900">
        {settings.currency}{sale.netTotal.toFixed(2)}
      </TableCell>
    </TableRow>
  );

  const renderSellerRow = (data: { sellerId: string; sellerName: string; sellerRole: string; ordersCount: number; itemsCount: number; revenue: number; profit: number }) => (
    <TableRow key={data.sellerId} className="hover:bg-slate-50/50 transition-colors">
      <TableCell className="font-semibold text-slate-900">{data.sellerName}</TableCell>
      <TableCell>
        <Badge variant="outline" className="text-[10px] uppercase tracking-wider bg-slate-50 text-slate-600 border-slate-200">
          {data.sellerRole}
        </Badge>
      </TableCell>
      <TableCell className="text-center text-xs font-medium text-slate-700">{data.ordersCount}</TableCell>
      <TableCell className="text-center text-xs font-medium text-slate-700">{data.itemsCount}</TableCell>
      <TableCell className="text-right font-bold text-slate-900">
        {settings.currency}{data.revenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      </TableCell>
      <TableCell className="text-right font-bold text-emerald-600">
        {settings.currency}{data.profit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      </TableCell>
      <TableCell className="text-right font-medium text-indigo-600 text-xs">
        {settings.currency}{(data.revenue / (data.ordersCount || 1)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      </TableCell>
    </TableRow>
  );

  const renderProductRow = (product: Product) => {
    const currentStock = selectedLocationId === 'all' 
      ? Object.values(product.stocks || {}).reduce((sum, val) => (sum as number) + Number(val), 0) as number
      : Number(product.stocks?.[selectedLocationId] || 0);

    return (
      <TableRow key={product.id} className="hover:bg-slate-50/50 transition-colors">
        <TableCell className="font-medium">{product.name}</TableCell>
        <TableCell>
          <Badge variant="outline" className="text-[10px]">{product.category}</Badge>
        </TableCell>
        <TableCell>
          <div className="flex items-center gap-2">
            <span className={`text-xs font-bold ${currentStock <= product.lowStockThreshold ? 'text-rose-600' : 'text-slate-700'}`}>
              {currentStock}
            </span>
            {currentStock <= product.lowStockThreshold && (
              <Badge variant="destructive" className="h-4 px-1 text-[8px]">LOW</Badge>
            )}
          </div>
        </TableCell>
        <TableCell className="text-xs text-slate-500">{settings.currency}{(product.cost ?? 0).toFixed(2)}</TableCell>
        <TableCell className="text-right font-bold text-slate-900">
          {settings.currency}{((product.cost ?? 0) * currentStock).toFixed(2)}
        </TableCell>
      </TableRow>
    );
  };

  const renderProfitRow = ({ product, unitsSold, revenue, cost, profit }: { product: Product; unitsSold: number; revenue: number; cost: number; profit: number }) => (
    <TableRow key={product.id} className="hover:bg-slate-50/50 transition-colors">
      <TableCell className="font-medium">{product.name}</TableCell>
      <TableCell className="text-xs">{unitsSold}</TableCell>
      <TableCell className="text-xs text-slate-600">{settings.currency}{revenue.toFixed(2)}</TableCell>
      <TableCell className="text-xs text-slate-400">{settings.currency}{cost.toFixed(2)}</TableCell>
      <TableCell className="text-right">
        <span className={`font-bold ${profit >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
          {settings.currency}{profit.toFixed(2)}
        </span>
      </TableCell>
    </TableRow>
  );

  const renderAdjustmentRow = (adj: StockAdjustment) => (
    <TableRow key={adj.id} className="hover:bg-slate-50/50 transition-colors">
      <TableCell className="text-xs whitespace-nowrap">
        {format(parseTimestampDate(adj.timestamp), 'MMM dd, yyyy HH:mm')}
      </TableCell>
      <TableCell className="font-medium text-xs">{adj.productName}</TableCell>
      {selectedLocationId === 'all' && (
        <TableCell className="text-xs">{adj.locationName}</TableCell>
      )}
      <TableCell>
        {getAdjustmentCategoryBadge(adj)}
      </TableCell>
      <TableCell>
        <Badge variant="outline" className={cn(
          "capitalize text-[10px]",
          adj.type === 'add' ? "border-emerald-200 bg-emerald-50 text-emerald-700" :
          adj.type === 'subtract' ? "border-rose-200 bg-rose-50 text-rose-700" :
          "border-indigo-200 bg-indigo-50 text-indigo-700"
        )}>
          {adj.type}
        </Badge>
      </TableCell>
      <TableCell className={cn(
        "text-xs font-bold",
        adj.adjustmentQuantity > 0 ? "text-emerald-600" : 
        adj.adjustmentQuantity < 0 ? "text-rose-600" : "text-slate-600"
      )}>
        {adj.adjustmentQuantity > 0 ? '+' : ''}{adj.adjustmentQuantity}
      </TableCell>
      <TableCell className="text-xs font-bold">{adj.newStock}</TableCell>
      <TableCell className="text-xs text-slate-500 max-w-[200px] truncate" title={adj.reason}>
        {adj.reason}
      </TableCell>
      <TableCell className="text-xs">{adj.adjustedByName}</TableCell>
    </TableRow>
  );

  const renderMovementEventRow = (ev: ProductMovementEvent) => (
    <TableRow key={ev.id} className="hover:bg-slate-50/50 transition-colors">
      <TableCell className="text-xs font-medium text-slate-600">
        {format(ev.timestamp, 'MMM dd, yyyy HH:mm')}
      </TableCell>
      <TableCell>
        <div className="flex flex-col">
          <span className="font-semibold text-xs text-slate-900">{ev.productName}</span>
          <span className="text-[10px] text-slate-400">{ev.category} • {ev.brand}</span>
        </div>
      </TableCell>
      {!effectiveLocationId && (
        <TableCell className="text-xs text-slate-600">{ev.locationName}</TableCell>
      )}
      <TableCell>
        <Badge variant="outline" className={cn(
          "text-[10px] font-medium border-slate-200",
          ev.type === 'sale' && "bg-rose-50 text-rose-700 border-rose-200",
          ev.type === 'po_received' && "bg-emerald-50 text-emerald-700 border-emerald-200",
          ev.type === 'return' && "bg-indigo-50 text-indigo-700 border-indigo-200",
          ev.type === 'adjustment' && (ev.quantityChange >= 0 ? "bg-teal-50 text-teal-700 border-teal-200" : "bg-amber-50 text-amber-700 border-amber-200")
        )}>
          {ev.typeLabel}
        </Badge>
      </TableCell>
      <TableCell className="text-center">
        <span className={cn(
          "inline-flex items-center justify-center px-2 py-0.5 rounded-sm text-xs font-bold font-mono",
          ev.quantityChange > 0 ? "bg-emerald-100 text-emerald-800" :
          ev.quantityChange < 0 ? "bg-rose-100 text-rose-800" : "bg-slate-100 text-slate-700"
        )}>
          {ev.quantityChange > 0 ? `+${ev.quantityChange}` : ev.quantityChange}
        </span>
      </TableCell>
      <TableCell className="text-center">
        <span className="font-mono text-xs font-bold text-slate-800 bg-slate-100/80 px-2 py-0.5 rounded-md border border-slate-200/60">
          {ev.endCount !== undefined ? `${ev.endCount}` : '—'}
        </span>
      </TableCell>
      <TableCell className="text-xs text-slate-600 max-w-[220px] truncate" title={ev.reasonOrNotes}>
        {ev.reasonOrNotes}
      </TableCell>
      <TableCell className="text-xs text-slate-700">{ev.performedBy}</TableCell>
    </TableRow>
  );

  const renderMovementSummaryRow = (item: { productId: string; productName: string; category: string; brand: string; inflow: number; outflow: number; netChange: number; currentStock: number; eventsCount: number }) => (
    <TableRow key={item.productId} className="hover:bg-slate-50/50 transition-colors">
      <TableCell className="font-semibold text-xs text-slate-900">{item.productName}</TableCell>
      <TableCell>
        <Badge variant="outline" className="text-[10px]">{item.category}</Badge>
      </TableCell>
      <TableCell className="text-xs text-slate-500">{item.brand}</TableCell>
      <TableCell className="text-center font-mono text-xs font-bold text-emerald-600">
        +{item.inflow}
      </TableCell>
      <TableCell className="text-center font-mono text-xs font-bold text-rose-600">
        -{item.outflow}
      </TableCell>
      <TableCell className="text-center">
        <span className={cn(
          "font-mono text-xs font-bold px-2 py-0.5 rounded-sm",
          item.netChange > 0 ? "bg-emerald-50 text-emerald-700" :
          item.netChange < 0 ? "bg-rose-50 text-rose-700" : "bg-slate-100 text-slate-600"
        )}>
          {item.netChange > 0 ? `+${item.netChange}` : item.netChange}
        </span>
      </TableCell>
      <TableCell className="text-right font-mono font-black text-xs text-slate-900">
        <span className="bg-emerald-50 text-emerald-900 px-2 py-0.5 rounded-md border border-emerald-200">
          {item.currentStock} units
        </span>
      </TableCell>
    </TableRow>
  );

  const renderExpenseRow = (exp: Transaction) => {
    const branchName = exp.locationName || (locations.find(l => l.id === exp.locationId)?.name) || 'Central';
    return (
      <TableRow key={exp.id} className="hover:bg-slate-50/50 transition-colors">
        <TableCell className="text-xs font-medium text-slate-700 whitespace-nowrap">
          {format(parseTimestampDate(exp.timestamp), 'MMM dd, yyyy HH:mm')}
        </TableCell>
        <TableCell className="text-xs font-semibold text-slate-900">
          <div className="flex flex-col">
            <span>{exp.description || 'Operational Expense'}</span>
            <span className="font-mono text-[10px] text-slate-400">ID: #{exp.id.slice(0, 8)}</span>
          </div>
        </TableCell>
        <TableCell className="text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
            <Wallet className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            {exp.accountName || 'Unknown Account'}
          </span>
        </TableCell>
        <TableCell className="text-xs">
          <Badge variant="outline" className="bg-slate-50 text-slate-700 border-slate-200 text-[10px] font-medium">
            {exp.category || 'General'}
          </Badge>
        </TableCell>
        <TableCell className="text-xs text-slate-700">
          <div className="flex items-center gap-1">
            <Building2 className="w-3 h-3 text-slate-400 shrink-0" />
            <span>{branchName}</span>
          </div>
        </TableCell>
        <TableCell className="text-right font-bold text-rose-600 font-mono text-xs whitespace-nowrap">
          -{settings.currency}{(exp.amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        </TableCell>
        <TableCell className="text-right font-mono text-xs text-slate-600 whitespace-nowrap">
          {exp.accountBalance !== undefined ? (
            <span className="bg-slate-50 text-slate-700 px-2 py-0.5 rounded border border-slate-200">
              {settings.currency}{Number(exp.accountBalance).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          ) : (
            <span className="text-slate-400 italic text-[11px]">—</span>
          )}
        </TableCell>
        <TableCell className="text-xs text-slate-600 whitespace-nowrap">
          {exp.createdByName || 'Staff'}
        </TableCell>
      </TableRow>
    );
  };

  const handleExportCSV = () => {
    let data: any[] = [];
    let name = 'Report';
    const hasItemFilter = selectedCategories.length > 0 || selectedBrands.length > 0 || selectedProducts.length > 0;

    if (reportType === 'sales') {
      name = 'Sales_Report';
      data = sortedSales.map(s => {
        const itemsToExport = hasItemFilter ? s.matchingItems : s.items;
        return {
          ID: s.id,
          Date: format(parseTimestampDate(s.timestamp), 'yyyy-MM-dd HH:mm'),
          Location: locations.find(l => l.id === s.locationId)?.name || 'Unknown',
          'Customer Name': getSaleCustomerName(s),
          'Loyalty Card Number': getSaleLoyaltyCardNumber(s),
          'Promo Code': getSalePromoCode(s),
          Items: itemsToExport.map(i => {
            const netQty = i.quantity - (i.returnedQuantity || 0);
            return `${i.name} x${netQty}${i.returnedQuantity ? ` (${i.returnedQuantity} returned)` : ''}`;
          }).join('; '),
          Total: s.netTotal.toFixed(2),
          Payment: getPaymentMethodName(s.paymentMethod)
        };
      });
    } else if (reportType === 'inventory') {
      name = 'Inventory_Report';
      data = sortedProducts.map(p => ({
        Name: p.name,
        Category: p.category,
        Brand: p.brand || 'N/A',
        Stock: selectedLocationId === 'all' ? p.stock : (p.stocks?.[selectedLocationId] || 0),
        Cost: (p.cost ?? 0).toFixed(2),
        Value: ((p.cost ?? 0) * (selectedLocationId === 'all' ? p.stock : (p.stocks?.[selectedLocationId] || 0))).toFixed(2)
      }));
    } else if (reportType === 'profit') {
      name = 'Profitability_Report';
      data = sortedProfitability.map(item => ({
        Name: item.product.name,
        UnitsSold: item.unitsSold,
        Revenue: item.revenue.toFixed(2),
        Cost: item.cost.toFixed(2),
        Profit: item.profit.toFixed(2)
      }));
    } else if (reportType === 'stock-adjustments') {
      name = 'Adjustments_Report';
      data = sortedAdjustments.map(a => ({
        Date: format(parseTimestampDate(a.timestamp), 'yyyy-MM-dd HH:mm'),
        Product: a.productName,
        Location: a.locationName,
        Category: a.reasonCategory || 'defective',
        Type: a.type,
        Quantity: a.adjustmentQuantity,
        Reason: a.reason,
        By: a.adjustedByName
      }));
    } else if (reportType === 'sales-by-seller') {
      name = 'Sales_by_Seller_Report';
      data = sortedSalesBySeller.map(d => ({
        'Seller Name': d.sellerName,
        Role: d.sellerRole,
        'Orders Count': d.ordersCount,
        'Items Sold': d.itemsCount,
        Revenue: d.revenue.toFixed(2),
        'Gross Profit': d.profit.toFixed(2),
        'Avg Order Value': (d.revenue / (d.ordersCount || 1)).toFixed(2)
      }));
    } else if (reportType === 'product-movement') {
      name = 'Product_Movement_Report';
      if (movementSubView === 'summary') {
        data = sortedMovementSummary.map(s => ({
          Product: s.productName,
          Category: s.category,
          Brand: s.brand,
          'Inflow (+)': s.inflow,
          'Outflow (-)': s.outflow,
          'Net Shift': s.netChange,
          'End Count (Current Stock)': s.currentStock,
          'Movement Events': s.eventsCount
        }));
      } else {
        data = sortedMovementEvents.map(e => ({
          Date: format(e.timestamp, 'yyyy-MM-dd HH:mm'),
          Product: e.productName,
          Category: e.category,
          Brand: e.brand,
          Location: e.locationName,
          Type: e.typeLabel,
          'Qty Change': e.quantityChange > 0 ? `+${e.quantityChange}` : `${e.quantityChange}`,
          'End Count': e.endCount !== undefined ? e.endCount : '',
          'Reference / Notes': e.reasonOrNotes,
          'Performed By': e.performedBy
        }));
      }
    } else if (reportType === 'expense-liquidity') {
      name = 'Expense_Liquidity_Report';
      data = sortedExpenses.map(exp => ({
        ID: exp.id,
        Date: format(parseTimestampDate(exp.timestamp), 'yyyy-MM-dd HH:mm'),
        'Expense / Memo': exp.description || 'Operational Expense',
        'Source of Funds': exp.accountName || 'Unknown Account',
        Category: exp.category || 'General',
        Branch: exp.locationName || (locations.find(l => l.id === exp.locationId)?.name) || 'Central',
        'Expense Amount': exp.amount || 0,
        'Account Balance': exp.accountBalance !== undefined ? exp.accountBalance : '',
        'Recorded By': exp.createdByName || ''
      }));
    }

    if (data.length === 0) {
      toast.error('No data available to export for the selected filters.');
      return;
    }

    exportToCSV(data, name);
    toast.success(`${name.replace('_', ' ')} exported`);
  };

  const renderSortableHeader = (
    columnId: string,
    label: string,
    options?: {
      className?: string;
      align?: 'left' | 'center' | 'right';
    }
  ) => {
    const align = options?.align || 'left';
    const ruleIndex = activeRules.findIndex(r => r.id === columnId);
    const isSorted = ruleIndex >= 0;
    const rule = isSorted ? activeRules[ruleIndex] : null;

    return (
      <TableHead
        key={columnId}
        onClick={(e) => handleColumnSort(columnId, e)}
        className={cn(
          "cursor-pointer select-none transition-colors hover:bg-slate-100 hover:text-slate-900 group py-2.5",
          isSorted && "text-indigo-900 bg-indigo-50/70 font-semibold",
          align === 'right' && "text-right",
          align === 'center' && "text-center",
          options?.className
        )}
        title={`Click to sort by ${label}. Hold Shift or enable Multi-Sort to sort across multiple columns.`}
      >
        <div className={cn(
          "inline-flex items-center gap-1.5 w-full",
          align === 'right' && "justify-end",
          align === 'center' && "justify-center",
          align === 'left' && "justify-start"
        )}>
          <span className="truncate">{label}</span>
          <span className="inline-flex items-center shrink-0">
            {isSorted ? (
              rule?.desc ? (
                <ArrowDown className="w-3.5 h-3.5 text-indigo-600 font-bold" />
              ) : (
                <ArrowUp className="w-3.5 h-3.5 text-indigo-600 font-bold" />
              )
            ) : (
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-300 opacity-0 group-hover:opacity-100 transition-opacity" />
            )}
            {activeRules.length > 1 && isSorted && (
              <span className="ml-1 inline-flex items-center justify-center w-3.5 h-3.5 rounded-full bg-indigo-600 text-white text-[9px] font-bold">
                {ruleIndex + 1}
              </span>
            )}
          </span>
        </div>
      </TableHead>
    );
  };

  return (
    <div className="space-y-8 pb-12" id="printable-report-container">
      {/* Embedded Print Styling */}
      <style>{`
        @media print {
          body {
            background: white !important;
            color: #0f172a !important;
            font-size: 11px !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          nav, aside, header, .no-print, [role="navigation"] {
            display: none !important;
          }
          #printable-report-container {
            display: block !important;
            margin: 0 !important;
            padding: 0 !important;
            width: 100% !important;
            max-width: 100% !important;
          }
          .print\\:block {
            display: block !important;
          }
          .print\\:grid {
            display: grid !important;
          }
          .print\\:hidden {
            display: none !important;
          }
          .print\\:table-row-group {
            display: table-row-group !important;
          }
          table {
            width: 100% !important;
            border-collapse: collapse !important;
            page-break-inside: auto !important;
          }
          tr {
            page-break-inside: avoid !important;
            page-break-after: auto !important;
          }
          thead {
            display: table-header-group !important;
          }
          tfoot {
            display: table-footer-group !important;
          }
          th, td {
            padding: 4px 6px !important;
            border-bottom: 1px solid #e2e8f0 !important;
          }
        }
      `}</style>

      {/* Screen Header (Hidden on Print) */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 no-print">
        <div>
          <h1 className="text-4xl font-bold text-slate-900 tracking-tight font-heading">Reports & Insights</h1>
          <p className="text-slate-500 mt-1">Detailed breakdown of your business performance and inventory.</p>
        </div>
        <div className="flex items-center gap-3">
          <Button variant="outline" className="gap-2 border-slate-200 bg-white shadow-sm" onClick={handleExportCSV}>
            <Download className="w-4 h-4" />
            Export CSV
          </Button>
          <Button 
            className="bg-indigo-600 hover:bg-indigo-700 shadow-lg shadow-indigo-200 gap-2"
            onClick={handleGeneratePDF}
          >
            <Printer className="w-4 h-4" />
            Generate PDF
          </Button>
        </div>
      </div>

      {/* Official Print Header (Visible strictly when printing) */}
      <div className="hidden print:block mb-6 border-b-2 border-slate-900 pb-4">
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-2xl font-black tracking-tight text-slate-900 uppercase">{(settings as any).storeName || 'POS & INVENTORY MANAGEMENT'}</h1>
            <h2 className="text-base font-bold text-indigo-700 mt-0.5">{reportDisplayTitle}</h2>
            <div className="text-xs text-slate-600 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span><strong>Branch / Location:</strong> {activeLocationName}</span>
              <span>•</span>
              <span><strong>Period:</strong> {format(start, 'MMM dd, yyyy')} to {format(end, 'MMM dd, yyyy')}</span>
            </div>
          </div>
          <div className="text-right text-[11px] text-slate-500 space-y-0.5">
            <div><strong>Generated:</strong> {format(new Date(), 'MMM dd, yyyy HH:mm')}</div>
            <div><strong>Total Matching Records:</strong> {currentTotalRecords}</div>
          </div>
        </div>
        <div className="mt-2.5 pt-2 border-t border-slate-200 text-[11px] text-slate-600">
          <span className="font-semibold text-slate-800">Applied Filters:</span> {activeFiltersSummary}
        </div>
      </div>

      {/* Date Range Query Guardrail & Estimator (Hidden on Print) */}
      <div className="no-print">
      <DateRangeQueryGuardrail
        title="REPORTS DATE RANGE QUERY GUARDRAIL"
        badgeLabel="Firestore Cost Protection"
        description="Checks browser cache first (0 reads). Fetches only the collections needed for the selected report and keeps them saved across refreshes until you click Refresh or Clear Cache."
        startDate={guardrailStartDate}
        endDate={guardrailEndDate}
        onStartDateChange={setGuardrailStartDate}
        onEndDateChange={setGuardrailEndDate}
        calculateDocCount={calculateReportDocs}
        onCheckCache={(sDate, eDate) => handleCheckReportCache(sDate, eDate, reportType)}
        cacheInfo={reportCacheInfo}
        onRefreshFromCloud={(sDate, eDate) => fetchReportFromCloud(sDate, eDate, reportType)}
        onClearCache={handleClearReportCache}
        targetEntityLabel="report records"
        locationName={activeLocationName}
        isQueryApplied={isGuardrailApplied}
        activeLoadedRange={isGuardrailApplied ? { start: format(start, 'yyyy-MM-dd'), end: format(end, 'yyyy-MM-dd') } : null}
        onApplyQuery={(sDate, eDate) => fetchReportFromCloud(sDate, eDate, reportType)}
        onReset={() => {
          const now = new Date();
          const startStr = format(startOfMonth(now), 'yyyy-MM-dd');
          const endStr = format(now, 'yyyy-MM-dd');
          setGuardrailStartDate(startStr);
          setGuardrailEndDate(endStr);
          setCustomStartDate(startStr);
          setCustomEndDate(endStr);
          setDateRange('month');
          setIsGuardrailApplied(false);
          setReportCacheInfo(null);
          setSales([]);
          setAdjustments([]);
          setPurchaseOrders([]);
          setReturnTransactions([]);
          setExpenseTransactions([]);
          try {
            sessionStorage.removeItem(REPORTS_CACHE_KEY);
          } catch (e) {}
        }}
        disabled={isLoadingReport}
        presets={[
          { label: 'Today', key: 'today' },
          { label: 'Last 7 Days', key: '7days' },
          { label: 'This Month', key: 'this_month' },
          { label: 'Last 30 Days', key: 'last_30_days' }
        ]}
      />
      </div>

      {/* Conditional Rendering: Awaiting Guardrail Query vs Queried Reports */}
      {!isGuardrailApplied ? (
        <Card className="border border-emerald-200/80 bg-white/80 backdrop-blur-md rounded-2xl p-8 sm:p-12 text-center shadow-sm animate-in fade-in duration-300 no-print">
          <div className="max-w-xl mx-auto space-y-4">
            <div className="w-16 h-16 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center mx-auto text-emerald-600 shadow-xs">
              <ShieldCheck className="w-8 h-8 text-emerald-600" />
            </div>
            <div className="space-y-2">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-sm bg-emerald-100/80 text-emerald-800 border border-emerald-300 text-xs font-bold uppercase tracking-wider">
                <Calculator className="w-3.5 h-3.5 text-emerald-700" />
                <span>On-Demand Query Active</span>
              </div>
              <h3 className="text-xl sm:text-2xl font-bold text-slate-900 font-heading">
                Reports Kept Blank Until Requested
              </h3>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                To prevent unnecessary Firestore read charges, detailed reports (Sales, Inventory, Profit, Stock Adjustments, Seller performance, and Product movement) are loaded strictly on-demand.
              </p>
              <p className="text-xs text-slate-500 font-medium pt-1">
                Select your preferred date range in the guardrail above, then click <strong className="text-emerald-700 font-bold">"Estimate Read Cost & Query"</strong> to pull records.
              </p>
            </div>

            <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-center gap-2">
              <span className="text-xs font-semibold text-slate-400 w-full mb-1">Quick Presets in Guardrail:</span>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <span className="text-xs font-medium px-2.5 py-1 rounded-md bg-slate-100 text-slate-700">Today</span>
                <span className="text-xs font-medium px-2.5 py-1 rounded-md bg-slate-100 text-slate-700">Last 7 Days</span>
                <span className="text-xs font-medium px-2.5 py-1 rounded-md bg-slate-100 text-slate-700">This Month</span>
                <span className="text-xs font-medium px-2.5 py-1 rounded-md bg-slate-100 text-slate-700">Last 30 Days</span>
              </div>
            </div>
          </div>
        </Card>
      ) : (
        <>
          {/* Executive KPI Summary Cards (Screen & Print Visible) */}
          <div className="grid gap-4 grid-cols-2 lg:grid-cols-4 print:grid-cols-4 mb-6">
            {reportType === 'sales' && (
              <>
                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-indigo-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Sales Revenue</CardTitle>
                    <DollarSign className="h-4 w-4 text-indigo-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">{settings.currency}{totalRevenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">{filteredSales.length} total completed orders</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-emerald-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Gross Profit</CardTitle>
                    <TrendingUp className="h-4 w-4 text-emerald-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-emerald-600">{settings.currency}{totalProfit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Overall Margin: {((totalProfit / (totalRevenue || 1)) * 100).toFixed(1)}%</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-amber-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Units Sold</CardTitle>
                    <ShoppingBag className="h-4 w-4 text-amber-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">{totalItemsSold.toLocaleString()}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Avg {(totalItemsSold / (filteredSales.length || 1)).toFixed(1)} items / order</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-purple-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Avg Order Value</CardTitle>
                    <BarChart3 className="h-4 w-4 text-purple-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">{settings.currency}{(totalRevenue / (filteredSales.length || 1)).toFixed(2)}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Per receipt / transaction</p>
                  </CardContent>
                </Card>
              </>
            )}

            {reportType === 'sales-by-seller' && (
              <>
                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-indigo-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Active Sellers</CardTitle>
                    <DollarSign className="h-4 w-4 text-indigo-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">{salesBySellerData.length}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Staff with recorded sales</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-emerald-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Staff Revenue</CardTitle>
                    <TrendingUp className="h-4 w-4 text-emerald-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-emerald-600">{settings.currency}{salesBySellerData.reduce((sum, s) => sum + s.revenue, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Across all staff sales</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-amber-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Top Performer</CardTitle>
                    <ShoppingBag className="h-4 w-4 text-amber-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-base sm:text-lg font-bold text-slate-900 truncate" title={topSellerInfo.name}>{topSellerInfo.name}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">{settings.currency}{topSellerInfo.revenue.toFixed(2)} ({topSellerInfo.orders} orders)</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-purple-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Staff Profit</CardTitle>
                    <BarChart3 className="h-4 w-4 text-purple-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">{settings.currency}{salesBySellerData.reduce((sum, s) => sum + s.profit, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Total gross margin from sellers</p>
                  </CardContent>
                </Card>
              </>
            )}

            {reportType === 'inventory' && (
              <>
                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-indigo-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Inventory Value</CardTitle>
                    <Package className="h-4 w-4 text-indigo-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">{settings.currency}{inventoryValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Based on unit cost value</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-emerald-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Stock On Hand</CardTitle>
                    <BarChart3 className="h-4 w-4 text-emerald-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-emerald-600">{inventoryUnitsTotal.toLocaleString()} units</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Across {filteredProducts.length} catalog products</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-amber-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Low Stock Items</CardTitle>
                    <TrendingDown className="h-4 w-4 text-amber-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-amber-600">{lowStockCount}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">At or below reorder threshold</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-rose-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Out of Stock</CardTitle>
                    <ShoppingBag className="h-4 w-4 text-rose-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-rose-600">{outOfStockCount}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Items with 0 inventory</p>
                  </CardContent>
                </Card>
              </>
            )}

            {reportType === 'profit' && (
              <>
                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-indigo-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Sales Revenue</CardTitle>
                    <DollarSign className="h-4 w-4 text-indigo-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">{settings.currency}{profitTotals.revenue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">{profitTotals.units} total items sold</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-rose-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Cost of Goods (COGS)</CardTitle>
                    <TrendingDown className="h-4 w-4 text-rose-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-slate-700">{settings.currency}{profitTotals.cost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Purchase cost of sold goods</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-emerald-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Net Gross Profit</CardTitle>
                    <TrendingUp className="h-4 w-4 text-emerald-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-emerald-600">{settings.currency}{profitTotals.profit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Margin: {profitTotals.margin.toFixed(1)}%</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-purple-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Profitable Products</CardTitle>
                    <BarChart3 className="h-4 w-4 text-purple-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">{profitabilityData.length}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Products analyzed</p>
                  </CardContent>
                </Card>
              </>
            )}

            {reportType === 'stock-adjustments' && (
              <>
                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-indigo-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Adjustment Records</CardTitle>
                    <BarChart3 className="h-4 w-4 text-indigo-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">{adjustmentTotals.count}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Logged audit events</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-emerald-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Units Added (+)</CardTitle>
                    <TrendingUp className="h-4 w-4 text-emerald-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-emerald-600">+{adjustmentTotals.additions}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Restocks / Found goods</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-rose-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Units Deducted (-)</CardTitle>
                    <TrendingDown className="h-4 w-4 text-rose-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-rose-600">-{adjustmentTotals.deductions}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Damaged / Expired / Lost</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-purple-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Net Stock Impact</CardTitle>
                    <ArrowLeftRight className="h-4 w-4 text-purple-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className={cn("text-xl sm:text-2xl font-bold", adjustmentTotals.net >= 0 ? "text-emerald-600" : "text-rose-600")}>
                      {adjustmentTotals.net > 0 ? `+${adjustmentTotals.net}` : adjustmentTotals.net} units
                    </div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Overall net change</p>
                  </CardContent>
                </Card>
              </>
            )}

            {reportType === 'product-movement' && (
              <>
                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-emerald-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Inflow (+)</CardTitle>
                    <TrendingUp className="h-4 w-4 text-emerald-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-emerald-600">+{movementTotals.inflow} units</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">POs, restocks & additions</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-rose-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Outflow (-)</CardTitle>
                    <TrendingDown className="h-4 w-4 text-rose-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-rose-600">-{movementTotals.outflow} units</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Sales & deductions</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-indigo-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Net Movement Shift</CardTitle>
                    <ArrowLeftRight className="h-4 w-4 text-indigo-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className={cn("text-xl sm:text-2xl font-bold", movementTotals.net >= 0 ? "text-indigo-600" : "text-amber-600")}>
                      {movementTotals.net > 0 ? `+${movementTotals.net}` : movementTotals.net} units
                    </div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Inflow minus outflow</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-purple-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Movement Events</CardTitle>
                    <BarChart3 className="h-4 w-4 text-purple-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-slate-900">{movementTotals.count}</div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Logged transactions in period</p>
                  </CardContent>
                </Card>
              </>
            )}

            {reportType === 'expense-liquidity' && (
              <>
                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-rose-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Expense Outflow</CardTitle>
                    <TrendingDown className="h-4 w-4 text-rose-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-rose-600">
                      -{settings.currency}{expenseTotals.totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </div>
                    <p className="text-[10px] text-slate-400 mt-0.5">{expenseTotals.count} recorded expense transactions</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-emerald-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Available Liquidity</CardTitle>
                    <Wallet className="h-4 w-4 text-emerald-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-xl sm:text-2xl font-bold text-emerald-600">
                      {settings.currency}{expenseTotals.totalCurrentLiquidity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </div>
                    <p className="text-[10px] text-slate-400 mt-0.5">Across {accounts.length} active financial accounts</p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-indigo-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Top Expense Category</CardTitle>
                    <Layers className="h-4 w-4 text-indigo-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-base sm:text-lg font-bold text-slate-900 truncate" title={expenseTotals.topCategory?.category || 'None'}>
                      {expenseTotals.topCategory?.category || 'None'}
                    </div>
                    <p className="text-[10px] text-slate-400 mt-0.5">
                      {expenseTotals.topCategory ? `${settings.currency}${expenseTotals.topCategory.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${expenseTotals.topCategory.count} txns)` : 'No records'}
                    </p>
                  </CardContent>
                </Card>

                <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-slate-300 print:shadow-none">
                  <div className="h-1 bg-amber-500" />
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-1.5 pt-3 px-4">
                    <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Primary Funding Source</CardTitle>
                    <CreditCard className="h-4 w-4 text-amber-500 no-print" />
                  </CardHeader>
                  <CardContent className="px-4 pb-3">
                    <div className="text-base sm:text-lg font-bold text-slate-900 truncate" title={expenseTotals.topAccount?.accountName || 'None'}>
                      {expenseTotals.topAccount?.accountName || 'None'}
                    </div>
                    <p className="text-[10px] text-slate-400 mt-0.5">
                      {expenseTotals.topAccount ? `${settings.currency}${expenseTotals.topAccount.amount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} disbursed` : 'No records'}
                    </p>
                  </CardContent>
                </Card>
              </>
            )}
          </div>

      <Card className="shadow-sm border-slate-200/60 overflow-hidden print:border-none print:shadow-none">
        <CardHeader className="border-b border-slate-100 bg-slate-50/30 no-print">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex flex-wrap items-center gap-2 bg-white border border-slate-200 rounded-lg p-1">
                <Button 
                  variant={reportType === 'sales' ? 'secondary' : 'ghost'} 
                  size="sm" 
                  className="text-xs h-8"
                  onClick={() => setReportType('sales')}
                >
                  Sales
                </Button>
                <Button 
                  variant={reportType === 'sales-by-seller' ? 'secondary' : 'ghost'} 
                  size="sm" 
                  className="text-xs h-8"
                  onClick={() => setReportType('sales-by-seller')}
                >
                  Sales by Seller
                </Button>
                <Button 
                  variant={reportType === 'inventory' ? 'secondary' : 'ghost'} 
                  size="sm" 
                  className="text-xs h-8"
                  onClick={() => setReportType('inventory')}
                >
                  Inventory
                </Button>
                <Button 
                  variant={reportType === 'profit' ? 'secondary' : 'ghost'} 
                  size="sm" 
                  className="text-xs h-8"
                  onClick={() => setReportType('profit')}
                >
                  Profitability
                </Button>
                <Button 
                  variant={reportType === 'stock-adjustments' ? 'secondary' : 'ghost'} 
                  size="sm" 
                  className="text-xs h-8"
                  onClick={() => setReportType('stock-adjustments')}
                >
                  Adjustments
                </Button>
                <Button 
                  variant={reportType === 'product-movement' ? 'secondary' : 'ghost'} 
                  size="sm" 
                  className="text-xs h-8 flex items-center gap-1.5"
                  onClick={() => setReportType('product-movement')}
                >
                  <ArrowLeftRight className="w-3.5 h-3.5 text-indigo-500" />
                  Product Movement
                </Button>
                <Button 
                  variant={reportType === 'expense-liquidity' ? 'secondary' : 'ghost'} 
                  size="sm" 
                  className="text-xs h-8 flex items-center gap-1.5"
                  onClick={() => setReportType('expense-liquidity')}
                >
                  <Banknote className="w-3.5 h-3.5 text-rose-500" />
                  Expense Liquidity
                </Button>
              </div>
              <div className="h-6 w-px bg-slate-200 hidden md:block" />
              <div className="flex items-center gap-2">
                <Select value={dateRange} onValueChange={(v: any) => setDateRange(v)}>
                  <SelectTrigger className="w-[140px] h-9 text-xs bg-white">
                    <SelectValue placeholder="Date Range">
                      {dateRange === 'today' ? 'Today' : 
                       dateRange === '7days' ? 'Last 7 Days' : 
                       dateRange === '30days' ? 'Last 30 Days' : 
                       dateRange === 'month' ? 'This Month' : 
                       dateRange === 'lastMonth' ? 'Last Month' :
                       dateRange === 'year' ? 'This Year' :
                       dateRange === 'lastYear' ? 'Last Year' :
                       dateRange === 'custom' ? 'Custom Range' : dateRange}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="today">Today</SelectItem>
                    <SelectItem value="7days">Last 7 Days</SelectItem>
                    <SelectItem value="30days">Last 30 Days</SelectItem>
                    <SelectItem value="month">This Month</SelectItem>
                    <SelectItem value="lastMonth">Last Month</SelectItem>
                    <SelectItem value="year">This Year</SelectItem>
                    <SelectItem value="lastYear">Last Year</SelectItem>
                    <SelectItem value="custom">Custom Range</SelectItem>
                  </SelectContent>
                </Select>

                {dateRange === 'custom' && (
                  <div className="flex items-center gap-2 animate-in fade-in slide-in-from-left-2 duration-300">
                    <Input 
                      type="date" 
                      value={customStartDate} 
                      onChange={(e) => setCustomStartDate(e.target.value)}
                      className="h-9 text-xs w-[130px] bg-white border-slate-200"
                    />
                    <span className="text-slate-400">to</span>
                    <Input 
                      type="date" 
                      value={customEndDate} 
                      onChange={(e) => setCustomEndDate(e.target.value)}
                      className="h-9 text-xs w-[130px] bg-white border-slate-200"
                    />
                  </div>
                )}
              </div>
            </div>
            <div className="relative w-full md:w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
              <Input 
                className="pl-9 h-9 text-xs bg-white" 
                placeholder="Search report data..." 
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
          </div>

          <div className="h-px bg-slate-100 my-4" />
          
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                  <Filter className="w-3.5 h-3.5 text-indigo-500" />
                  Filter Report Data
                </span>
                {(selectedSellers.length + selectedCustomers.length + selectedPromos.length + selectedCategories.length + selectedBrands.length + selectedProducts.length + selectedAdjustmentCategories.length + selectedExpenseSources.length + selectedExpenseCategories.length + selectedExpenseBranches.length > 0) && (
                  <Badge variant="secondary" className="text-[10px] bg-indigo-50 text-indigo-700 border-indigo-200 px-1.5 py-0 h-4 font-semibold">
                    {selectedSellers.length + selectedCustomers.length + selectedPromos.length + selectedCategories.length + selectedBrands.length + selectedProducts.length + selectedAdjustmentCategories.length + selectedExpenseSources.length + selectedExpenseCategories.length + selectedExpenseBranches.length} active
                  </Badge>
                )}
              </div>
              {(selectedSellers.length > 0 || selectedCustomers.length > 0 || selectedPromos.length > 0 || selectedCategories.length > 0 || selectedBrands.length > 0 || selectedProducts.length > 0 || selectedAdjustmentCategories.length > 0 || selectedExpenseSources.length > 0 || selectedExpenseCategories.length > 0 || selectedExpenseBranches.length > 0 || searchTerm !== '') && (
                <Button 
                  variant="ghost" 
                  size="sm" 
                  onClick={() => {
                    setSelectedSellers([]);
                    setSelectedCustomers([]);
                    setSelectedPromos([]);
                    setSelectedCategories([]);
                    setSelectedBrands([]);
                    setSelectedProducts([]);
                    setSelectedAdjustmentCategories([]);
                    setSelectedExpenseSources([]);
                    setSelectedExpenseCategories([]);
                    setSelectedExpenseBranches([]);
                    setSearchTerm('');
                  }}
                  className="text-xs h-7 px-2 text-rose-500 hover:text-rose-600 hover:bg-rose-50"
                >
                  Clear Filters
                </Button>
              )}
            </div>
            
            {reportType === 'expense-liquidity' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 animate-in fade-in duration-200">
                {/* Source of Funds Filter */}
                <div className="space-y-1">
                  <SearchableMultiSelect
                    options={sourceOfFundsFilterOptions}
                    values={selectedExpenseSources}
                    onChange={setSelectedExpenseSources}
                    label="Source of Funds (Account)"
                    placeholder="All accounts or search..."
                    allLabel="All Accounts / Sources"
                    inputClassName="bg-white border-slate-200 min-h-9"
                  />
                </div>

                {/* Expense Category Filter */}
                <div className="space-y-1">
                  <SearchableMultiSelect
                    options={expenseCategoryFilterOptions}
                    values={selectedExpenseCategories}
                    onChange={setSelectedExpenseCategories}
                    label="Expense Category"
                    placeholder="All categories or search..."
                    allLabel="All Expense Categories"
                    inputClassName="bg-white border-slate-200 min-h-9"
                  />
                </div>

                {/* Branch / Location Filter */}
                <div className="space-y-1">
                  <SearchableMultiSelect
                    options={branchFilterOptions}
                    values={selectedExpenseBranches}
                    onChange={setSelectedExpenseBranches}
                    label="Branch / Location"
                    placeholder="All branches or search..."
                    allLabel="All Branches & Central"
                    inputClassName="bg-white border-slate-200 min-h-9"
                  />
                </div>

                {/* Recorded By Staff Filter */}
                <div className="space-y-1">
                  <SearchableMultiSelect
                    options={sellerFilterOptions}
                    values={selectedSellers}
                    onChange={setSelectedSellers}
                    label="Recorded By (Staff)"
                    placeholder="All staff or search..."
                    allLabel="All Staff Members"
                    inputClassName="bg-white border-slate-200 min-h-9"
                  />
                </div>
              </div>
            ) : (
              <div className={cn(
                "grid grid-cols-1 sm:grid-cols-2 gap-3",
                reportType === 'sales' ? "lg:grid-cols-3 xl:grid-cols-6" :
                reportType === 'stock-adjustments' ? "lg:grid-cols-5" : "lg:grid-cols-4"
              )}>
                {/* Adjustment Category Filter (Specific to Stock Adjustments tab) */}
                {reportType === 'stock-adjustments' && (
                  <div className="space-y-1">
                    <SearchableMultiSelect
                      options={adjustmentCategoryFilterOptions}
                      values={selectedAdjustmentCategories}
                      onChange={setSelectedAdjustmentCategories}
                      label="Adjustment Category"
                      placeholder="All adjustment types..."
                      allLabel="All Adjustment Types"
                      inputClassName="bg-rose-50/40 border-rose-200 text-slate-900 font-medium min-h-9"
                    />
                  </div>
                )}

                {/* Category Filter */}
                <div className="space-y-1">
                  <SearchableMultiSelect
                    options={categoryFilterOptions}
                    values={selectedCategories}
                    onChange={setSelectedCategories}
                    label="Product Category"
                    placeholder="All categories or search..."
                    allLabel="All Categories"
                    inputClassName="bg-white border-slate-200 min-h-9"
                  />
                </div>

                {/* Brand / Flavor Filter */}
                <div className="space-y-1">
                  <SearchableMultiSelect
                    options={brandFilterOptions}
                    values={selectedBrands}
                    onChange={setSelectedBrands}
                    label="Flavor / Brand"
                    placeholder="All flavors or search..."
                    allLabel="All Flavors"
                    inputClassName="bg-white border-slate-200 min-h-9"
                  />
                </div>

                {/* Product Filter */}
                <div className="space-y-1">
                  <SearchableMultiSelect
                    options={productFilterOptions}
                    values={selectedProducts}
                    onChange={setSelectedProducts}
                    label="Product"
                    placeholder="All products or search SKU / Name..."
                    allLabel="All Products"
                    inputClassName="bg-white border-slate-200 min-h-9"
                  />
                </div>

                {/* Seller / Staff Filter */}
                <div className="space-y-1">
                  <SearchableMultiSelect
                    options={sellerFilterOptions}
                    values={selectedSellers}
                    onChange={setSelectedSellers}
                    label={reportType === 'stock-adjustments' ? 'Adjusted By' : 'Seller Name'}
                    placeholder={reportType === 'stock-adjustments' ? 'All staff or search...' : 'All sellers or search...'}
                    allLabel={reportType === 'stock-adjustments' ? 'All Staff' : 'All Sellers'}
                    inputClassName="bg-white border-slate-200 min-h-9"
                  />
                </div>

                {/* Customer Name Filter (Sales tab only) */}
                {reportType === 'sales' && (
                  <div className="space-y-1">
                    <SearchableMultiSelect
                      options={customerFilterOptions}
                      values={selectedCustomers}
                      onChange={setSelectedCustomers}
                      label="Customer Name"
                      placeholder="All customers or search..."
                      allLabel="All Customers"
                      inputClassName="bg-white border-slate-200 min-h-9"
                    />
                  </div>
                )}

                {/* Promo Code Filter (Sales tab only) */}
                {reportType === 'sales' && (
                  <div className="space-y-1">
                    <SearchableMultiSelect
                      options={promoFilterOptions}
                      values={selectedPromos}
                      onChange={setSelectedPromos}
                      label="Promo Code Filter"
                      placeholder="All promo codes or search..."
                      allLabel="All Promo Codes"
                      inputClassName="bg-white border-slate-200 min-h-9"
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {/* Multi-Column Sorting Toolbar */}
          <div className="px-4 py-2.5 bg-slate-50/90 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-2.5 text-xs no-print">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 text-slate-700 font-medium shrink-0">
                <ArrowUpDown className="w-3.5 h-3.5 text-indigo-600" />
                <span>Sort by:</span>
              </div>

              {activeRules.length === 0 ? (
                <span className="text-slate-400 italic text-[11px]">
                  Click any column header to sort. Hold Shift or enable Multi-Sort to sort across multiple columns.
                </span>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  {activeRules.map((rule, idx) => (
                    <Badge
                      key={rule.id}
                      variant="outline"
                      className="bg-white border-indigo-200 text-indigo-950 font-medium pl-2 pr-1 py-0.5 text-[11px] flex items-center gap-1 shadow-2xs hover:bg-indigo-50/60 transition-colors"
                    >
                      <span className="w-3.5 h-3.5 rounded-full bg-indigo-100 text-indigo-700 font-bold text-[9px] inline-flex items-center justify-center shrink-0">
                        {idx + 1}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleToggleRuleDirection(rule.id)}
                        className="hover:underline flex items-center gap-1 font-medium text-slate-800"
                        title="Click to toggle ascending/descending"
                      >
                        <span>{REPORT_COLUMN_LABELS[rule.id] || rule.id}</span>
                        {rule.desc ? (
                          <ArrowDown className="w-3 h-3 text-indigo-600 shrink-0" />
                        ) : (
                          <ArrowUp className="w-3 h-3 text-indigo-600 shrink-0" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveRule(rule.id)}
                        className="ml-0.5 p-0.5 rounded-full hover:bg-slate-200/80 text-slate-400 hover:text-slate-700 transition-colors"
                        title="Remove column from sort"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </Badge>
                  ))}

                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleClearSorts}
                    className="h-6 px-2 text-[11px] text-slate-500 hover:text-rose-600 hover:bg-rose-50"
                  >
                    Clear Sort
                  </Button>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Button
                variant={multiSortMode ? "default" : "outline"}
                size="sm"
                onClick={() => setMultiSortMode(!multiSortMode)}
                className={cn(
                  "h-7 text-xs px-2.5 gap-1.5 font-medium transition-all shadow-2xs",
                  multiSortMode 
                    ? "bg-indigo-600 text-white hover:bg-indigo-700 border-indigo-600" 
                    : "bg-white text-slate-700 hover:bg-slate-50 border-slate-200"
                )}
                title={multiSortMode 
                  ? "Multi-Sort is ACTIVE: clicking headers adds or adjusts secondary sort columns" 
                  : "Enable Multi-Sort mode to chain column sorts without pressing Shift"}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Multi-Sort: {multiSortMode ? 'ON' : 'OFF'}</span>
              </Button>
            </div>
          </div>

          {reportType === 'sales' && (
            <Table>
              <TableHeader className="bg-slate-50/50">
                <TableRow>
                  {renderSortableHeader('orderId', 'Order ID', { className: 'w-[100px]' })}
                  {renderSortableHeader('date', 'Date & Time')}
                  {selectedLocationId === 'all' && renderSortableHeader('location', 'Location')}
                  {renderSortableHeader('customer', 'Customer Name')}
                  {renderSortableHeader('loyaltyCard', 'Loyalty Card #')}
                  {renderSortableHeader('promoCode', 'Promo Code #')}
                  {renderSortableHeader('items', 'Items')}
                  {renderSortableHeader('method', 'Method')}
                  {renderSortableHeader('amount', 'Amount', { align: 'right' })}
                </TableRow>
              </TableHeader>
              <TableBody className="print:hidden">
                {filteredSales.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={selectedLocationId === 'all' ? 9 : 8} className="text-center py-12 text-slate-400 italic">
                      No sales records found for this period
                    </TableCell>
                  </TableRow>
                ) : (
                  paginatedSales.map(renderSaleRow)
                )}
              </TableBody>
              <TableBody className="hidden print:table-row-group">
                {filteredSales.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={selectedLocationId === 'all' ? 9 : 8} className="text-center py-8 text-slate-400 italic">
                      No sales records found for this period
                    </TableCell>
                  </TableRow>
                ) : (
                  sortedSales.map(renderSaleRow)
                )}
              </TableBody>
            </Table>
          )}

          {reportType === 'sales-by-seller' && (
            <Table>
              <TableHeader className="bg-slate-50/50">
                <TableRow>
                  {renderSortableHeader('sellerName', 'Seller Name')}
                  {renderSortableHeader('role', 'Role')}
                  {renderSortableHeader('ordersCount', 'Orders Count', { align: 'center' })}
                  {renderSortableHeader('itemsSold', 'Items Sold', { align: 'center' })}
                  {renderSortableHeader('revenue', 'Total Revenue', { align: 'right' })}
                  {renderSortableHeader('profit', 'Gross Profit', { align: 'right' })}
                  {renderSortableHeader('avgOrderValue', 'Avg Order Value', { align: 'right' })}
                </TableRow>
              </TableHeader>
              <TableBody className="print:hidden">
                {salesBySellerData.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center py-12 text-slate-400 italic">
                      No sales records found for this period
                    </TableCell>
                  </TableRow>
                ) : (
                  paginatedSalesBySeller.map(renderSellerRow)
                )}
              </TableBody>
              <TableBody className="hidden print:table-row-group">
                {salesBySellerData.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center py-8 text-slate-400 italic">
                      No sales records found for this period
                    </TableCell>
                  </TableRow>
                ) : (
                  sortedSalesBySeller.map(renderSellerRow)
                )}
              </TableBody>
              {salesBySellerData.length > 0 && (
                <tfoot className="bg-slate-50 font-bold">
                  <TableRow>
                    <TableCell colSpan={2}>TOTAL</TableCell>
                    <TableCell className="text-center text-xs">
                      {salesBySellerData.reduce((sum, d) => sum + d.ordersCount, 0)}
                    </TableCell>
                    <TableCell className="text-center text-xs">
                      {salesBySellerData.reduce((sum, d) => sum + d.itemsCount, 0)}
                    </TableCell>
                    <TableCell className="text-right text-slate-900">
                      {settings.currency}{salesBySellerData.reduce((sum, d) => sum + d.revenue, 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </TableCell>
                    <TableCell className="text-right text-emerald-600">
                      {settings.currency}{salesBySellerData.reduce((sum, d) => sum + d.profit, 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </TableCell>
                    <TableCell className="text-right text-indigo-600">
                      {settings.currency}{(salesBySellerData.reduce((sum, d) => sum + d.revenue, 0) / (salesBySellerData.reduce((sum, d) => sum + d.ordersCount, 0) || 1)).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                    </TableCell>
                  </TableRow>
                </tfoot>
              )}
            </Table>
          )}

          {reportType === 'inventory' && (
            <Table>
              <TableHeader className="bg-slate-50/50">
                <TableRow>
                  {renderSortableHeader('name', 'Product Name')}
                  {renderSortableHeader('category', 'Category')}
                  {renderSortableHeader('stock', 'Stock Level')}
                  {renderSortableHeader('cost', 'Unit Cost')}
                  {renderSortableHeader('totalValue', 'Total Value', { align: 'right' })}
                </TableRow>
              </TableHeader>
              <TableBody className="print:hidden">
                {filteredProducts.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-12 text-slate-400 italic">
                      No inventory records match the selected filters
                    </TableCell>
                  </TableRow>
                ) : (
                  paginatedProducts.map(renderProductRow)
                )}
              </TableBody>
              <TableBody className="hidden print:table-row-group">
                {filteredProducts.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-8 text-slate-400 italic">
                      No inventory records match the selected filters
                    </TableCell>
                  </TableRow>
                ) : (
                  sortedProducts.map(renderProductRow)
                )}
              </TableBody>
              {filteredProducts.length > 0 && (
                <tfoot className="bg-slate-50 font-bold">
                  <TableRow>
                    <TableCell colSpan={2}>TOTAL ({filteredProducts.length} items)</TableCell>
                    <TableCell className="text-xs">
                      {filteredProducts.reduce((sum, p) => {
                        const stock = selectedLocationId === 'all' 
                          ? Object.values(p.stocks || {}).reduce((s, val) => (s as number) + Number(val), 0) as number
                          : Number(p.stocks?.[selectedLocationId] || 0);
                        return sum + stock;
                      }, 0)}
                    </TableCell>
                    <TableCell className="text-xs text-slate-500">-</TableCell>
                    <TableCell className="text-right text-slate-900">
                      {settings.currency}{filteredProducts.reduce((sum, p) => {
                        const stock = selectedLocationId === 'all' 
                          ? Object.values(p.stocks || {}).reduce((s, val) => (s as number) + Number(val), 0) as number
                          : Number(p.stocks?.[selectedLocationId] || 0);
                        return sum + ((p.cost ?? 0) * stock);
                      }, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </TableCell>
                  </TableRow>
                </tfoot>
              )}
            </Table>
          )}

          {reportType === 'profit' && (
            <Table>
              <TableHeader className="bg-slate-50/50">
                <TableRow>
                  {renderSortableHeader('name', 'Product Name')}
                  {renderSortableHeader('unitsSold', 'Units Sold')}
                  {renderSortableHeader('revenue', 'Revenue')}
                  {renderSortableHeader('cost', 'Cost of Goods')}
                  {renderSortableHeader('profit', 'Gross Profit', { align: 'right' })}
                </TableRow>
              </TableHeader>
              <TableBody className="print:hidden">
                {profitabilityData.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-12 text-slate-400 italic">
                      No sales records match the selected filters
                    </TableCell>
                  </TableRow>
                ) : (
                  paginatedProfitability.map(renderProfitRow)
                )}
              </TableBody>
              <TableBody className="hidden print:table-row-group">
                {profitabilityData.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-8 text-slate-400 italic">
                      No sales records match the selected filters
                    </TableCell>
                  </TableRow>
                ) : (
                  sortedProfitability.map(renderProfitRow)
                )}
              </TableBody>
              {profitabilityData.length > 0 && (
                <tfoot className="bg-slate-50 font-bold">
                  <TableRow>
                    <TableCell>TOTAL</TableCell>
                    <TableCell className="text-xs">
                      {profitabilityData.reduce((sum, item) => sum + item.unitsSold, 0)}
                    </TableCell>
                    <TableCell className="text-xs text-indigo-600">
                      {settings.currency}{profitabilityData.reduce((sum, item) => sum + item.revenue, 0).toFixed(2)}
                    </TableCell>
                    <TableCell className="text-xs text-slate-500">
                      {settings.currency}{profitabilityData.reduce((sum, item) => sum + item.cost, 0).toFixed(2)}
                    </TableCell>
                    <TableCell className="text-right text-emerald-600">
                      {settings.currency}{profitabilityData.reduce((sum, item) => sum + item.profit, 0).toFixed(2)}
                    </TableCell>
                  </TableRow>
                </tfoot>
              )}
            </Table>
          )}

          {reportType === 'stock-adjustments' && (
            <Table>
              <TableHeader className="bg-slate-50/50">
                <TableRow>
                  {renderSortableHeader('date', 'Date & Time')}
                  {renderSortableHeader('productName', 'Product')}
                  {selectedLocationId === 'all' && renderSortableHeader('location', 'Location')}
                  {renderSortableHeader('category', 'Category')}
                  {renderSortableHeader('type', 'Type')}
                  {renderSortableHeader('adjustmentQuantity', 'Adjustment')}
                  {renderSortableHeader('newStock', 'New Stock')}
                  {renderSortableHeader('reason', 'Reason / Notes')}
                  {renderSortableHeader('adjustedByName', 'Adjusted By')}
                </TableRow>
              </TableHeader>
              <TableBody className="print:hidden">
                {filteredAdjustments.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={selectedLocationId === 'all' ? 9 : 8} className="text-center py-12 text-slate-400 italic">
                      No stock adjustments match the selected category and filters
                    </TableCell>
                  </TableRow>
                ) : (
                  paginatedAdjustments.map(renderAdjustmentRow)
                )}
              </TableBody>
              <TableBody className="hidden print:table-row-group">
                {filteredAdjustments.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={selectedLocationId === 'all' ? 9 : 8} className="text-center py-8 text-slate-400 italic">
                      No stock adjustments match the selected category and filters
                    </TableCell>
                  </TableRow>
                ) : (
                  sortedAdjustments.map(renderAdjustmentRow)
                )}
              </TableBody>
            </Table>
          )}

          {reportType === 'product-movement' && (
            <div className="space-y-4">
              {/* Summary Header Cards for Movement */}
              <div className="p-4 bg-slate-50/70 border-b border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-3 no-print">
                <div className="p-3 bg-white rounded-lg border border-slate-200 shadow-2xs flex flex-col">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1">
                    <TrendingUp className="w-3.5 h-3.5 text-emerald-500" />
                    Total Inflow (+)
                  </span>
                  <span className="text-xl font-bold text-emerald-600 mt-1">
                    +{filteredMovementEvents.filter(e => e.quantityChange > 0).reduce((sum, e) => sum + e.quantityChange, 0)} units
                  </span>
                  <span className="text-[10px] text-slate-400 mt-0.5">POs, Restocks & Additions</span>
                </div>

                <div className="p-3 bg-white rounded-lg border border-slate-200 shadow-2xs flex flex-col">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1">
                    <TrendingDown className="w-3.5 h-3.5 text-rose-500" />
                    Total Outflow (-)
                  </span>
                  <span className="text-xl font-bold text-rose-600 mt-1">
                    -{filteredMovementEvents.filter(e => e.quantityChange < 0).reduce((sum, e) => sum + Math.abs(e.quantityChange), 0)} units
                  </span>
                  <span className="text-[10px] text-slate-400 mt-0.5">Sales & Deductions</span>
                </div>

                <div className="p-3 bg-white rounded-lg border border-slate-200 shadow-2xs flex flex-col">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1">
                    <ArrowLeftRight className="w-3.5 h-3.5 text-indigo-500" />
                    Net Movement
                  </span>
                  {(() => {
                    const net = filteredMovementEvents.reduce((sum, e) => sum + e.quantityChange, 0);
                    return (
                      <span className={cn("text-xl font-bold mt-1", net >= 0 ? "text-indigo-600" : "text-amber-600")}>
                        {net > 0 ? `+${net}` : net} units
                      </span>
                    );
                  })()}
                  <span className="text-[10px] text-slate-400 mt-0.5">Inflow minus Outflow</span>
                </div>

                <div className="p-3 bg-white rounded-lg border border-slate-200 shadow-2xs flex flex-col">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider flex items-center gap-1">
                    <BarChart3 className="w-3.5 h-3.5 text-slate-500" />
                    Movement Records
                  </span>
                  <span className="text-xl font-bold text-slate-800 mt-1">
                    {filteredMovementEvents.length} events
                  </span>
                  <span className="text-[10px] text-slate-400 mt-0.5">In selected period</span>
                </div>
              </div>

              {/* View Selector Sub-Toggle */}
              <div className="px-4 flex items-center justify-between gap-2 no-print">
                <span className="text-xs font-semibold text-slate-700">
                  {movementSubView === 'detailed' ? 'Individual Movement History Log' : 'Product-Level Aggregated Movements'}
                </span>
                <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg border border-slate-200">
                  <Button
                    variant={movementSubView === 'detailed' ? 'outline' : 'ghost'}
                    size="sm"
                    className={cn("h-7 text-xs px-2.5", movementSubView === 'detailed' && "bg-white shadow-xs font-semibold text-slate-900 border-slate-200")}
                    onClick={() => setMovementSubView('detailed')}
                  >
                    Detailed History Log
                  </Button>
                  <Button
                    variant={movementSubView === 'summary' ? 'outline' : 'ghost'}
                    size="sm"
                    className={cn("h-7 text-xs px-2.5", movementSubView === 'summary' && "bg-white shadow-xs font-semibold text-slate-900 border-slate-200")}
                    onClick={() => setMovementSubView('summary')}
                  >
                    Per-Product Summary
                  </Button>
                </div>
              </div>

              {movementSubView === 'detailed' ? (
                <Table>
                  <TableHeader className="bg-slate-50/50">
                    <TableRow>
                      {renderSortableHeader('date', 'Date & Time')}
                      {renderSortableHeader('productName', 'Product Name')}
                      {!effectiveLocationId && renderSortableHeader('location', 'Location')}
                      {renderSortableHeader('typeLabel', 'Movement Type')}
                      {renderSortableHeader('quantityChange', 'Qty Change', { align: 'center' })}
                      {renderSortableHeader('endCount', 'End Count', { align: 'center' })}
                      {renderSortableHeader('reason', 'Reference / Reason')}
                      {renderSortableHeader('performedBy', 'Performed By')}
                    </TableRow>
                  </TableHeader>
                  <TableBody className="print:hidden">
                    {filteredMovementEvents.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={!effectiveLocationId ? 8 : 7} className="text-center py-12 text-slate-400 italic">
                          No product movement records found for this period
                        </TableCell>
                      </TableRow>
                    ) : (
                      paginatedMovementEvents.map(renderMovementEventRow)
                    )}
                  </TableBody>
                  <TableBody className="hidden print:table-row-group">
                    {filteredMovementEvents.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={!effectiveLocationId ? 8 : 7} className="text-center py-8 text-slate-400 italic">
                          No product movement records found for this period
                        </TableCell>
                      </TableRow>
                    ) : (
                      sortedMovementEvents.map(renderMovementEventRow)
                    )}
                  </TableBody>
                </Table>
              ) : (
                <Table>
                  <TableHeader className="bg-slate-50/50">
                    <TableRow>
                      {renderSortableHeader('productName', 'Product Name')}
                      {renderSortableHeader('category', 'Category')}
                      {renderSortableHeader('brand', 'Brand')}
                      {renderSortableHeader('inflow', 'Inflow (+)', { align: 'center', className: 'text-emerald-700' })}
                      {renderSortableHeader('outflow', 'Outflow (-)', { align: 'center', className: 'text-rose-700' })}
                      {renderSortableHeader('netChange', 'Net Shift', { align: 'center' })}
                      {renderSortableHeader('currentStock', 'End Count (Stock)', { align: 'right' })}
                    </TableRow>
                  </TableHeader>
                  <TableBody className="print:hidden">
                    {productMovementSummary.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={7} className="text-center py-12 text-slate-400 italic">
                          No product movement summary records match the selected filters
                        </TableCell>
                      </TableRow>
                    ) : (
                      paginatedMovementSummary.map(renderMovementSummaryRow)
                    )}
                  </TableBody>
                  <TableBody className="hidden print:table-row-group">
                    {productMovementSummary.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={7} className="text-center py-8 text-slate-400 italic">
                          No product movement summary records match the selected filters
                        </TableCell>
                      </TableRow>
                    ) : (
                      sortedMovementSummary.map(renderMovementSummaryRow)
                    )}
                  </TableBody>
                  {productMovementSummary.length > 0 && (
                    <tfoot className="bg-slate-50 font-bold">
                      <TableRow>
                        <TableCell colSpan={3}>TOTAL ({productMovementSummary.length} products moved)</TableCell>
                        <TableCell className="text-center font-mono text-xs text-emerald-600">
                          +{productMovementSummary.reduce((sum, i) => sum + i.inflow, 0)}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs text-rose-600">
                          -{productMovementSummary.reduce((sum, i) => sum + i.outflow, 0)}
                        </TableCell>
                        <TableCell className="text-center font-mono text-xs text-indigo-600">
                          {(() => {
                            const totalNet = productMovementSummary.reduce((sum, i) => sum + i.netChange, 0);
                            return totalNet > 0 ? `+${totalNet}` : totalNet;
                          })()}
                        </TableCell>
                        <TableCell className="text-right text-xs text-slate-900">
                          {productMovementSummary.reduce((sum, i) => sum + i.currentStock, 0)} total units
                        </TableCell>
                      </TableRow>
                    </tfoot>
                  )}
                </Table>
              )}
            </div>
          )}

          {reportType === 'expense-liquidity' && (
            <Table>
              <TableHeader className="bg-slate-50/50">
                <TableRow>
                  {renderSortableHeader('date', 'Date & Time')}
                  {renderSortableHeader('expenseDescription', 'Expense / Memo')}
                  {renderSortableHeader('sourceOfFunds', 'Source of Funds')}
                  {renderSortableHeader('expenseCategory', 'Category')}
                  {renderSortableHeader('branch', 'Branch / Location')}
                  {renderSortableHeader('expenseAmount', 'Expense Amount', { align: 'right' })}
                  {renderSortableHeader('accountBalance', 'Balance Remaining', { align: 'right' })}
                  {renderSortableHeader('recordedBy', 'Recorded By')}
                </TableRow>
              </TableHeader>
              <TableBody className="print:hidden">
                {filteredExpenses.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="text-center py-12 text-slate-400 italic">
                      No expense records found matching the selected filters in this date range
                    </TableCell>
                  </TableRow>
                ) : (
                  paginatedExpenses.map(renderExpenseRow)
                )}
              </TableBody>
              <TableBody className="hidden print:table-row-group">
                {filteredExpenses.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={8} className="text-center py-8 text-slate-400 italic">
                      No expense records found matching the selected filters in this date range
                    </TableCell>
                  </TableRow>
                ) : (
                  sortedExpenses.map(renderExpenseRow)
                )}
              </TableBody>
              {filteredExpenses.length > 0 && (
                <tfoot className="bg-slate-50 font-bold border-t-2 border-slate-200">
                  <TableRow>
                    <TableCell colSpan={5} className="text-xs">
                      TOTAL EXPENSES ({filteredExpenses.length} transaction{filteredExpenses.length === 1 ? '' : 's'})
                    </TableCell>
                    <TableCell className="text-right text-xs font-mono font-bold text-rose-600">
                      -{settings.currency}{expenseTotals.totalAmount.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </TableCell>
                    <TableCell colSpan={2} className="text-xs text-slate-500">
                      <span className="text-[11px] font-normal">Active Liquidity: </span>
                      <span className="font-semibold text-slate-700">{settings.currency}{expenseTotals.totalCurrentLiquidity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </TableCell>
                  </TableRow>
                </tfoot>
              )}
            </Table>
          )}

          {/* Pagination Controls Footer */}
          {currentTotalRecords > 0 && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t border-slate-100 bg-slate-50/50 no-print">
              <div className="flex items-center gap-3 text-xs text-slate-600">
                <span>
                  Showing <strong className="text-slate-900">{Math.min((currentPage - 1) * pageSize + 1, currentTotalRecords)}</strong> to{' '}
                  <strong className="text-slate-900">{Math.min(currentPage * pageSize, currentTotalRecords)}</strong> of{' '}
                  <strong className="text-slate-900">{currentTotalRecords}</strong> records
                </span>

                <div className="flex items-center gap-1.5 pl-3 border-l border-slate-200">
                  <span className="text-slate-500">Per page:</span>
                  <Select value={String(pageSize)} onValueChange={(val) => {
                    setPageSize(Number(val));
                    setCurrentPage(1);
                  }}>
                    <SelectTrigger className="h-7 w-[68px] text-xs bg-white border-slate-200">
                      <SelectValue>{pageSize}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="10">10</SelectItem>
                      <SelectItem value="20">20</SelectItem>
                      <SelectItem value="50">50</SelectItem>
                      <SelectItem value="100">100</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="icon"
                  className="h-8 w-8 bg-white border-slate-200 text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                  onClick={() => setCurrentPage(1)}
                  disabled={currentPage <= 1}
                  title="First Page"
                >
                  <ChevronsLeft className="h-4 w-4" />
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  className="h-8 w-8 bg-white border-slate-200 text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                  onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                  disabled={currentPage <= 1}
                  title="Previous Page"
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>

                <div className="flex items-center gap-1 px-2 text-xs font-semibold text-slate-700">
                  <span>Page {currentPage} of {totalPages}</span>
                </div>

                <Button
                  variant="outline"
                  size="icon"
                  className="h-8 w-8 bg-white border-slate-200 text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                  onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                  disabled={currentPage >= totalPages}
                  title="Next Page"
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  className="h-8 w-8 bg-white border-slate-200 text-slate-700 hover:bg-slate-100 disabled:opacity-40"
                  onClick={() => setCurrentPage(totalPages)}
                  disabled={currentPage >= totalPages}
                  title="Last Page"
                >
                  <ChevronsRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      </>
    )}
    </div>
  );
};

export default Reports;
