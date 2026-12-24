import React, { useEffect, useState, useMemo } from 'react';
import { motion } from 'motion/react';
import { 
  collection, 
  onSnapshot, 
  query, 
  orderBy, 
  limit,
  where,
  Timestamp,
  doc,
  updateDoc,
  increment,
  addDoc,
  setDoc,
  deleteDoc,
  writeBatch
} from 'firebase/firestore';
import { db } from '@/lib/firebase';
import {
  enqueueTransaction,
  fsIncrement,
  generateFirestoreDocId,
  isQuotaError,
  isQuotaOrNetworkError,
  SyncOperationStep,
} from '@/lib/syncQueue';
import { FinancialAccount, AuditLog, Transaction } from '@/types';
import { toSafeDate } from '@/lib/firestore-utils';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { 
  Wallet, 
  Building2, 
  CreditCard, 
  Banknote,
  ArrowUpRight,
  ArrowDownLeft,
  ArrowLeftRight,
  History,
  TrendingUp,
  TrendingDown,
  DollarSign,
  Plus,
  Trash2,
  Edit,
  AlertCircle
} from 'lucide-react';
import { useSettings } from '@/contexts/SettingsContext';
import { useAuth } from '@/contexts/AuthContext';
import { useLocations } from '@/contexts/LocationContext';
import { format } from 'date-fns';
import { Badge } from '@/components/ui/badge';
import { 
  Table, 
  TableBody, 
  TableCell, 
  TableHead, 
  TableHeader, 
  TableRow 
} from '@/components/ui/table';
import { 
  Dialog, 
  DialogContent, 
  DialogHeader, 
  DialogTitle, 
  DialogFooter,
  DialogDescription,
  DialogTrigger
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { logAction } from '@/lib/audit';
import { reconcileSystemData } from '@/lib/reconciliation';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { ExpensesTab } from '@/components/ExpensesTab';
import { TransfersTab } from '@/components/TransfersTab';
import { TransactionLedgerTab } from '@/components/TransactionLedgerTab';

export const Finance: React.FC = () => {
  const { settings } = useSettings();
  const { user, profile, isAdmin, isManager } = useAuth();
  const { locations, selectedLocationId } = useLocations();
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [isAddAccountOpen, setIsAddAccountOpen] = useState(false);
  const [isAddTransactionOpen, setIsAddTransactionOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<FinancialAccount | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  
  const [newAccount, setNewAccount] = useState({
    name: '',
    type: 'bank' as 'bank' | 'ewallet' | 'cash' | 'card',
    initialBalance: 0
  });

  const [newTransaction, setNewTransaction] = useState({
    amount: 0,
    type: 'expense' as 'income' | 'expense',
    accountId: '',
    locationId: '',
    category: 'General',
    description: ''
  });

  const FINANCE_CACHE_KEY = 'v4_finance_query_cache';

  const getStoredFinanceCache = () => {
    try {
      const raw = sessionStorage.getItem(FINANCE_CACHE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (e) {
      console.warn('Failed to parse finance cache from sessionStorage', e);
      return null;
    }
  };

  const initialFinanceCache = useMemo(() => getStoredFinanceCache(), []);

  // Tab control state
  const isManagerOrAdmin = isAdmin || isManager || ['admin', 'manager'].includes(profile?.role || '');
  const [activeTab, setActiveTab] = useState<'accounts' | 'expenses' | 'transfers' | 'history'>(() => {
    if (initialFinanceCache?.activeTab) return initialFinanceCache.activeTab;
    return isAdmin ? 'accounts' : 'expenses';
  });

  // Expense tab form state
  const [transLimit, setTransLimit] = useState<number>(300);
  const [dateRange, setDateRange] = useState<{ startDate: string; endDate: string } | null>(() => initialFinanceCache?.dateRange || null);

  useEffect(() => {
    try {
      const stateToSave = {
        activeTab,
        dateRange
      };
      sessionStorage.setItem(FINANCE_CACHE_KEY, JSON.stringify(stateToSave));
    } catch (e) {
      console.warn('Failed to save finance cache to sessionStorage', e);
    }
  }, [activeTab, dateRange]);
  const [expenseAmount, setExpenseAmount] = useState<number>(0);
  const [expenseAccountId, setExpenseAccountId] = useState<string>('');
  const [expenseLocationId, setExpenseLocationId] = useState<string>('');
  const [expenseCategory, setExpenseCategory] = useState<string>('Supplies');
  const [expenseDescription, setExpenseDescription] = useState<string>('');
  const [expenseSearch, setExpenseSearch] = useState<string>('');

  // Fund Transfer state
  const [transferAmount, setTransferAmount] = useState<number>(0);
  const [sourceAccountId, setSourceAccountId] = useState<string>('');
  const [destAccountId, setDestAccountId] = useState<string>('');
  const [transferDescription, setTransferDescription] = useState<string>('');

  useEffect(() => {
    if (selectedLocationId && selectedLocationId !== 'all') {
      setNewTransaction(prev => ({ ...prev, locationId: selectedLocationId }));
    }
  }, [selectedLocationId]);

  useEffect(() => {
    if (!profile) return;

    const primaryAdmins = ['vanhuxley24@gmail.com', 'v4peavenue@gmail.com'];
    const userEmail = user?.email?.toLowerCase() || '';

    const isStaffUser = ['admin', 'manager', 'staff'].includes(profile.role) || primaryAdmins.includes(userEmail);
                        
    const isManagerUser = ['admin', 'manager'].includes(profile.role) || primaryAdmins.includes(userEmail) || isAdmin || isManager;

    let unsubAccounts = () => {};
    let unsubTrans = () => {};
    let unsubLogs = () => {};

    if (isStaffUser) {
      unsubAccounts = onSnapshot(collection(db, 'accounts'), (snapshot) => {
        const accountsList = snapshot.docs.map(doc => {
          const data = doc.data();
          return { id: doc.id, ...data, active: data.active !== false } as FinancialAccount;
        });
        setAccounts(accountsList);
        if (accountsList.length > 0) {
          setNewTransaction(prev => prev.accountId ? prev : { ...prev, accountId: accountsList[0].id });
          setExpenseAccountId(prev => prev ? prev : accountsList[0].id);
        }
        setLoading(false);
      }, (error) => {
        console.warn("Finance: Error listening to accounts:", error);
        setLoading(false);
      });
    } else {
      setLoading(false);
    }

    // ExpensesTab, TransfersTab, and TransactionLedgerTab each manage their own
    // strictly scoped, IndexedDB-cached queries so Finance never pre-loads mixed records.
    return () => {
      unsubAccounts();
    };
  }, [profile?.id, user?.uid, isAdmin, isManager]);

  const getAccountIcon = (type: string) => {
    switch (type) {
      case 'bank': return <Building2 className="w-5 h-5 text-blue-500" />;
      case 'ewallet': return <Wallet className="w-5 h-5 text-purple-500" />;
      case 'cash': return <Banknote className="w-5 h-5 text-emerald-500" />;
      case 'card': return <CreditCard className="w-5 h-5 text-orange-500" />;
      default: return <Wallet className="w-5 h-5 text-slate-500" />;
    }
  };

  const totalBalance = accounts.reduce((sum, acc) => sum + (acc.balance ?? 0), 0);

  const handleAddAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAccount.name.trim()) return;

    if (accounts.some(a => a.name.toLowerCase() === newAccount.name.trim().toLowerCase())) {
      toast.error('Account with this name already exists');
      return;
    }

    try {
      const paymentRef = await addDoc(collection(db, 'paymentOptions'), {
        name: newAccount.name,
        type: newAccount.type,
        active: true
      });

      await setDoc(doc(db, 'accounts', paymentRef.id), {
        name: newAccount.name,
        type: newAccount.type,
        balance: Number(newAccount.initialBalance),
        lastUpdated: Timestamp.now(),
        active: true
      });

      await logAction(profile, 'CREATE_ACCOUNT', `Added financial account: ${newAccount.name} with initial balance ${newAccount.initialBalance}`, paymentRef.id, 'account');
      
      toast.success('Account added successfully');
      setIsAddAccountOpen(false);
      setNewAccount({ name: '', type: 'bank', initialBalance: 0 });
    } catch (error) {
      toast.error('Failed to add account');
      console.error(error);
    }
  };

  const handleUpdateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingAccount) return;

    try {
      await updateDoc(doc(db, 'paymentOptions', editingAccount.id), {
        name: editingAccount.name,
        type: editingAccount.type
      });

      await updateDoc(doc(db, 'accounts', editingAccount.id), {
        name: editingAccount.name,
        type: editingAccount.type,
        balance: Number(editingAccount.balance),
        lastUpdated: Timestamp.now()
      });

      await logAction(profile, 'UPDATE_ACCOUNT', `Updated financial account: ${editingAccount.name}`, editingAccount.id, 'account');
      
      toast.success('Account updated successfully');
      setEditingAccount(null);
    } catch (error) {
      toast.error('Failed to update account');
      console.error(error);
    }
  };

  const handleToggleAccountActive = async (account: FinancialAccount) => {
    if (!isAdmin) {
      toast.error('Only admins can toggle account status');
      return;
    }

    const newActiveState = account.active === false ? true : false;

    try {
      await updateDoc(doc(db, 'accounts', account.id), {
        active: newActiveState,
        lastUpdated: Timestamp.now()
      });

      // Also update paymentOptions if it exists
      try {
        await updateDoc(doc(db, 'paymentOptions', account.id), {
          active: newActiveState
        });
      } catch (err) {
        console.warn("Could not update matching payment option:", err);
      }

      await logAction(
        profile, 
        'UPDATE_ACCOUNT', 
        `Toggled account active status for ${account.name} to ${newActiveState ? 'active' : 'inactive'}`, 
        account.id, 
        'account'
      );

      toast.success(`Account ${account.name} is now ${newActiveState ? 'active' : 'inactive'}`);
    } catch (error) {
      toast.error('Failed to toggle account status');
      console.error(error);
    }
  };

  const handleDeleteAccount = async (id: string, name: string) => {
    if (!isAdmin && !isManager) {
      toast.error('You do not have permission to delete this');
      return;
    }

    if (!window.confirm(`Are you sure you want to delete ${name}? This will also remove it as a payment method.`)) {
      return;
    }

    try {
      await deleteDoc(doc(db, 'accounts', id));
      await deleteDoc(doc(db, 'paymentOptions', id));
      await logAction(profile, 'DELETE_ACCOUNT', `Deleted financial account and payment option: ${name}`, id, 'account');
      toast.success('Account deleted successfully');
    } catch (error) {
      toast.error('Failed to delete account');
      console.error(error);
    }
  };

  const handleAddTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newTransaction.amount <= 0 || !newTransaction.accountId) {
      toast.error('Please enter a valid amount and account');
      return;
    }

    const account = accounts.find(a => a.id === newTransaction.accountId);
    if (!account) return;

    const location = locations.find(l => l.id === newTransaction.locationId);

    const balanceAdjustment = newTransaction.type === 'income' ? Number(newTransaction.amount) : -Number(newTransaction.amount);
    
    // Check for insufficient funds if it's an expense
    if (newTransaction.type === 'expense' && (account.balance || 0) < Number(newTransaction.amount)) {
      toast.error(`Insufficient funds in ${account.name}. Available: ${settings.currency}${(account.balance || 0).toLocaleString()}`);
      return;
    }

    const newBalance = (account.balance || 0) + balanceAdjustment;

    try {
      const nowTs = Timestamp.now();
      const transId = generateFirestoreDocId('financialTransactions');
      const txPayload = {
        amount: Number(newTransaction.amount),
        type: newTransaction.type,
        accountId: newTransaction.accountId,
        accountName: account.name,
        locationId: newTransaction.locationId || null,
        locationName: location?.name || null,
        category: newTransaction.category,
        description: newTransaction.description,
        timestamp: nowTs,
        createdBy: profile?.id || 'anonymous',
        createdByName: profile?.name || 'Staff',
        accountBalance: newBalance
      };
      const batch = writeBatch(db);
      batch.set(doc(db, 'financialTransactions', transId), txPayload);
      batch.update(doc(db, 'accounts', newTransaction.accountId), {
        balance: increment(balanceAdjustment),
        lastUpdated: nowTs
      });
      const steps: SyncOperationStep[] = [
        { kind: 'set', collection: 'financialTransactions', docId: transId, data: txPayload },
        {
          kind: 'update',
          collection: 'accounts',
          docId: newTransaction.accountId,
          data: { balance: fsIncrement(balanceAdjustment), lastUpdated: nowTs },
        },
      ];

      let queuedOffline = false;
      try {
        await batch.commit();
      } catch (commitErr: any) {
        if (!isQuotaOrNetworkError(commitErr)) throw commitErr;
        await enqueueTransaction({
          id: `fin_tx_${transId}`,
          txType: 'finance_transaction',
          mode: 'batch',
          title: `${newTransaction.type === 'income' ? 'Income' : 'Expense'} • ${newTransaction.category}`,
          summary: newTransaction.description || account.name,
          amount: Number(newTransaction.amount),
          locationId: newTransaction.locationId || null,
          locationName: location?.name || null,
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
        await logAction(
          profile, 
          'MANUAL_TRANSACTION', 
          `${newTransaction.type === 'income' ? 'Income' : 'Expense'}: ${newTransaction.description} (${settings.currency}${newTransaction.amount}) on ${account.name}`, 
          transId, 
          'transaction'
        );
        toast.success('Transaction recorded successfully');
      } else {
        toast.warning('Transaction saved locally — will auto-sync when database refreshes.');
      }
      setIsAddTransactionOpen(false);
      setNewTransaction({
        amount: 0,
        type: 'expense',
        accountId: accounts[0]?.id || '',
        locationId: selectedLocationId !== 'all' ? selectedLocationId : '',
        category: 'General',
        description: ''
      });
    } catch (error) {
      toast.error('Failed to record transaction');
      console.error(error);
    }
  };

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (expenseAmount <= 0 || !expenseAccountId) {
      toast.error('Please enter a valid amount and select an account');
      return;
    }

    const account = accounts.find(a => a.id === expenseAccountId);
    if (!account) {
      toast.error('Account not found');
      return;
    }

    // Check for insufficient funds
    if ((account.balance || 0) < expenseAmount) {
      toast.error(`Insufficient funds in ${account.name}. Available: ${settings.currency}${(account.balance || 0).toLocaleString()}`);
      return;
    }

    const locationIdResolved = expenseLocationId || profile?.locationId || null;
    const location = locations.find(l => l.id === locationIdResolved);
    const newBalance = (account.balance || 0) - expenseAmount;

    try {
      const nowTs = Timestamp.now();
      const transId = generateFirestoreDocId('financialTransactions');
      const txPayload = {
        amount: expenseAmount,
        type: 'expense',
        accountId: expenseAccountId,
        accountName: account.name,
        locationId: locationIdResolved,
        locationName: location?.name || 'Central',
        category: expenseCategory,
        description: expenseDescription,
        timestamp: nowTs,
        createdBy: profile?.id || 'anonymous',
        createdByName: profile?.name || user?.email || 'Staff',
        accountBalance: newBalance
      };
      const batch = writeBatch(db);
      batch.set(doc(db, 'financialTransactions', transId), txPayload);
      batch.update(doc(db, 'accounts', expenseAccountId), {
        balance: increment(-expenseAmount),
        lastUpdated: nowTs
      });
      const steps: SyncOperationStep[] = [
        { kind: 'set', collection: 'financialTransactions', docId: transId, data: txPayload },
        {
          kind: 'update',
          collection: 'accounts',
          docId: expenseAccountId,
          data: { balance: fsIncrement(-expenseAmount), lastUpdated: nowTs },
        },
      ];

      let queuedOffline = false;
      try {
        await batch.commit();
      } catch (commitErr: any) {
        if (!isQuotaOrNetworkError(commitErr)) throw commitErr;
        await enqueueTransaction({
          id: `expense_${transId}`,
          txType: 'expense',
          mode: 'batch',
          title: `Expense • ${expenseCategory}`,
          summary: expenseDescription || `Paid via ${account.name}`,
          amount: expenseAmount,
          locationId: locationIdResolved,
          locationName: location?.name || 'Central',
          createdBy: profile?.id || 'anonymous',
          createdByName: profile?.name || user?.email || 'Staff',
          steps,
          lastError: isQuotaError(commitErr)
            ? 'Database daily limit reached. Will auto-sync when refreshed.'
            : 'Saved while offline. Will auto-sync when reconnected.',
        });
        queuedOffline = true;
      }

      if (!queuedOffline) {
        await logAction(
          profile, 
          'MANUAL_TRANSACTION', 
          `Expense: ${expenseDescription} (${settings.currency}${expenseAmount}) on ${account.name}`, 
          transId, 
          'transaction'
        );
        toast.success('Expense recorded successfully!');
      } else {
        toast.warning('Expense saved locally — will auto-sync when database refreshes.');
      }
      
      // Reset expense form
      setExpenseAmount(0);
      setExpenseDescription('');
      setExpenseCategory('Supplies');
      setExpenseLocationId('');
    } catch (error) {
      toast.error('Failed to record expense');
      console.error(error);
    }
  };

  const handleFundTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (transferAmount <= 0 || !sourceAccountId || !destAccountId) {
      toast.error('Please enter a valid amount and select both accounts');
      return;
    }
    if (sourceAccountId === destAccountId) {
      toast.error('Source and destination accounts must be different');
      return;
    }

    const sourceAccount = accounts.find(a => a.id === sourceAccountId);
    const destAccount = accounts.find(a => a.id === destAccountId);
    if (!sourceAccount || !destAccount) {
      toast.error('Accounts not found');
      return;
    }

    if ((sourceAccount.balance || 0) < transferAmount) {
      toast.error(`Insufficient funds in ${sourceAccount.name}. Available: ${settings.currency}${(sourceAccount.balance || 0).toLocaleString()}`);
      return;
    }

    try {
      const nowTs = Timestamp.now();
      const transId = generateFirestoreDocId('financialTransactions');
      const description = transferDescription || `Fund transfer from ${sourceAccount.name} to ${destAccount.name}`;
      const txPayload = {
        amount: transferAmount,
        type: 'transfer',
        status: 'completed',
        accountId: sourceAccountId,
        accountName: sourceAccount.name,
        toAccountId: destAccountId,
        toAccountName: destAccount.name,
        category: 'Fund Transfer',
        description,
        timestamp: nowTs,
        createdBy: profile?.id || 'anonymous',
        createdByName: profile?.name || user?.email || 'Staff',
        accountBalance: (sourceAccount.balance || 0) - transferAmount,
        destAccountBalance: (destAccount.balance || 0) + transferAmount
      };
      const batch = writeBatch(db);
      batch.update(doc(db, 'accounts', sourceAccountId), {
        balance: increment(-transferAmount),
        lastUpdated: nowTs
      });
      batch.update(doc(db, 'accounts', destAccountId), {
        balance: increment(transferAmount),
        lastUpdated: nowTs
      });
      batch.set(doc(db, 'financialTransactions', transId), txPayload);

      const steps: SyncOperationStep[] = [
        {
          kind: 'update',
          collection: 'accounts',
          docId: sourceAccountId,
          data: { balance: fsIncrement(-transferAmount), lastUpdated: nowTs },
        },
        {
          kind: 'update',
          collection: 'accounts',
          docId: destAccountId,
          data: { balance: fsIncrement(transferAmount), lastUpdated: nowTs },
        },
        { kind: 'set', collection: 'financialTransactions', docId: transId, data: txPayload },
      ];

      let queuedOffline = false;
      try {
        await batch.commit();
      } catch (commitErr: any) {
        if (!isQuotaOrNetworkError(commitErr)) throw commitErr;
        await enqueueTransaction({
          id: `transfer_${transId}`,
          txType: 'fund_transfer',
          mode: 'batch',
          title: `Transfer • ${sourceAccount.name} → ${destAccount.name}`,
          summary: description,
          amount: transferAmount,
          createdBy: profile?.id || 'anonymous',
          createdByName: profile?.name || user?.email || 'Staff',
          steps,
          lastError: isQuotaError(commitErr)
            ? 'Database daily limit reached. Will auto-sync when refreshed.'
            : 'Saved while offline. Will auto-sync when reconnected.',
        });
        queuedOffline = true;
      }

      if (!queuedOffline) {
        await logAction(
          profile,
          'FUND_TRANSFER',
          `Transferred ${settings.currency}${transferAmount} from ${sourceAccount.name} to ${destAccount.name}`,
          transId,
          'transaction'
        );
        toast.success('Funds transferred successfully!');
      } else {
        toast.warning('Transfer saved locally — will auto-sync when database refreshes.');
      }
      
      // Reset transfer form
      setTransferAmount(0);
      setSourceAccountId('');
      setDestAccountId('');
      setTransferDescription('');
    } catch (error) {
      toast.error('Failed to complete transfer');
      console.error(error);
    }
  };

  const expenseTransactions = transactions.filter(t => t.type === 'expense');
  const filteredExpenses = expenseTransactions.filter(t => {
    const searchLower = expenseSearch.toLowerCase();
    return (t.description || '').toLowerCase().includes(searchLower) ||
           (t.category || '').toLowerCase().includes(searchLower) ||
           (t.accountName || '').toLowerCase().includes(searchLower) ||
           (t.createdByName || '').toLowerCase().includes(searchLower);
  });

  const transferTransactions = (transactions as any[]).filter(t => t.type === 'transfer');

  return (
    <div className="space-y-5 p-1">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#1A2B4B] tracking-tight font-heading flex items-center gap-1.5">
            Financial Overview
            <span className="w-1.5 h-1.5 rounded-full bg-[#D4AF37]" />
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">Track your banks, e-wallets, and cash on hand balances.</p>
        </div>
        
        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2">
            <Dialog open={isAddTransactionOpen} onOpenChange={setIsAddTransactionOpen}>
              <DialogTrigger 
                render={
                  <Button className="bg-gradient-to-r from-emerald-600 to-emerald-700 hover:from-emerald-700 hover:to-emerald-800 text-white gap-1.5 h-8 px-3 rounded-lg shadow-sm text-xs font-bold transition-all">
                    <Plus className="w-3.5 h-3.5" />
                    New Transaction
                  </Button>
                } 
              />
              <DialogContent className="sm:max-w-[425px]">
                <DialogHeader>
                  <DialogTitle>New Manual Transaction</DialogTitle>
                  <DialogDescription>
                    Record expenses or income not tracked automatically.
                  </DialogDescription>
                </DialogHeader>
                <form onSubmit={handleAddTransaction} className="space-y-4 py-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label>Transaction Type</Label>
                      <Select 
                        value={newTransaction.type} 
                        onValueChange={(v: any) => setNewTransaction({ ...newTransaction, type: v })}
                      >
                        <SelectTrigger className="bg-slate-50">
                          <SelectValue>
                            {newTransaction.type === 'income' ? 'Income / Deposit' : 'Expense / Withdrawal'}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="income">Income / Deposit</SelectItem>
                          <SelectItem value="expense">Expense / Withdrawal</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label>Amount ({settings.currency})</Label>
                      <Input 
                        type="number"
                        step="0.01"
                        value={newTransaction.amount || ''}
                        onChange={(e) => setNewTransaction({ ...newTransaction, amount: Number(e.target.value) })}
                        placeholder="0.00"
                        required
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="trans-acc">Source/Destination Account</Label>
                      <Select 
                        required
                        value={newTransaction.accountId} 
                        onValueChange={(v: any) => setNewTransaction({ ...newTransaction, accountId: v })}
                      >
                        <SelectTrigger id="trans-acc" className="bg-slate-50">
                          <SelectValue placeholder="Select account">
                            {accounts.find(a => a.id === newTransaction.accountId)?.name || 'Select account'}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {accounts.filter(acc => acc.active !== false).map(acc => (
                            <SelectItem key={acc.id} value={acc.id}>
                              {acc.name} ({settings.currency}{acc.balance.toLocaleString()})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="trans-loc">Location (Optional)</Label>
                      <Select 
                        value={newTransaction.locationId || "central"} 
                        onValueChange={(v: any) => setNewTransaction({ ...newTransaction, locationId: v === "central" ? "" : v })}
                      >
                        <SelectTrigger id="trans-loc" className="bg-slate-50">
                          <SelectValue placeholder="Select branch">
                            {newTransaction.locationId 
                              ? (locations.find(l => l.id === newTransaction.locationId)?.name || 'Select branch') 
                              : 'None / Central'}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="central">None / Central</SelectItem>
                          {locations.map(loc => (
                            <SelectItem key={loc.id} value={loc.id}>{loc.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="trans-cat">Category</Label>
                    <Select 
                      required
                      value={newTransaction.category} 
                      onValueChange={(v: any) => setNewTransaction({ ...newTransaction, category: v })}
                    >
                      <SelectTrigger id="trans-cat" className="bg-slate-50">
                        <SelectValue>
                          {newTransaction.category}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="General">General</SelectItem>
                        <SelectItem value="Rent">Rent</SelectItem>
                        <SelectItem value="Utilities">Utilities</SelectItem>
                        <SelectItem value="Salary">Salary</SelectItem>
                        <SelectItem value="Supplies">Supplies</SelectItem>
                        <SelectItem value="Maintenance">Maintenance</SelectItem>
                        <SelectItem value="Marketing">Marketing</SelectItem>
                        <SelectItem value="Taxes">Taxes</SelectItem>
                        <SelectItem value="Delivery/Shipping Fee">Delivery/Shipping Fee</SelectItem>
                        <SelectItem value="Personal">Personal / Drawings</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2">
                    <Label>Description</Label>
                    <Input 
                      value={newTransaction.description}
                      onChange={(e) => setNewTransaction({ ...newTransaction, description: e.target.value })}
                      placeholder="Brief details about this transaction"
                      required
                    />
                  </div>

                  <DialogFooter className="pt-4 mt-auto border-t">
                    <Button type="button" variant="outline" onClick={() => setIsAddTransactionOpen(false)}>Cancel</Button>
                    <Button type="submit" className="bg-[#1A2B4B] hover:bg-[#2C3E50] text-white">Record Transaction</Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>

            <Dialog open={isAddAccountOpen} onOpenChange={setIsAddAccountOpen}>
              <DialogTrigger 
                render={
                  <Button variant="outline" className="gap-1.5 h-8 px-3 rounded-lg border-[#D4AF37]/25 hover:bg-[#D4AF37]/5 text-slate-700 text-xs font-semibold">
                    <Plus className="w-3.5 h-3.5" />
                    Add Account
                  </Button>
                } 
              />
              <DialogContent className="sm:max-w-[425px]">
                <DialogHeader>
                  <DialogTitle>Add Financial Account</DialogTitle>
                  <DialogDescription>
                    Add a new bank or e-wallet account to track your money.
                  </DialogDescription>
                </DialogHeader>
                <form onSubmit={handleAddAccount} className="space-y-4 py-4">
                  <div className="space-y-2">
                    <Label htmlFor="acc-name">Account Name</Label>
                    <Input 
                      id="acc-name" 
                      value={newAccount.name}
                      onChange={(e) => setNewAccount({ ...newAccount, name: e.target.value })}
                      placeholder="e.g. BDO Savings, GCash Personal" 
                      required
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="acc-type">Type</Label>
                      <Select 
                        required
                        value={newAccount.type} 
                        onValueChange={(v: any) => setNewAccount({ ...newAccount, type: v })}
                      >
                        <SelectTrigger id="acc-type">
                          <SelectValue placeholder="Select type">
                            {newAccount.type === 'bank' ? 'Bank' :
                             newAccount.type === 'ewallet' ? 'E-Wallet' :
                             newAccount.type === 'cash' ? 'Cash' :
                             newAccount.type === 'card' ? 'Card' : 'Select type'}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="bank">Bank</SelectItem>
                          <SelectItem value="ewallet">E-Wallet</SelectItem>
                          <SelectItem value="cash">Cash</SelectItem>
                          <SelectItem value="card">Card</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="acc-balance">Initial Balance ({settings.currency})</Label>
                      <Input 
                        id="acc-balance"
                        type="number"
                        value={newAccount.initialBalance}
                        onChange={(e) => setNewAccount({ ...newAccount, initialBalance: Number(e.target.value) })}
                        placeholder="0.00"
                        required
                      />
                    </div>
                  </div>
                  <DialogFooter className="pt-4 mt-auto border-t">
                    <Button type="button" variant="outline" onClick={() => setIsAddAccountOpen(false)}>Cancel</Button>
                    <Button type="submit" className="bg-[#1A2B4B] hover:bg-[#2C3E50] text-white">Add Account</Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        )}
      </div>

      {/* Tab Navigation */}
      <div className="flex border-b border-slate-200 gap-1 overflow-x-auto pb-px scrollbar-none mb-1">
        {isAdmin && (
          <button
            type="button"
            onClick={() => setActiveTab('accounts')}
            className={cn(
              "px-5 py-3 text-xs font-black uppercase tracking-wider border-b-2 transition-all whitespace-nowrap",
              activeTab === 'accounts' 
                ? "border-[#1A2B4B] text-[#1A2B4B] font-extrabold" 
                : "border-transparent text-slate-400 hover:text-slate-600 font-medium"
            )}
          >
            Accounts Overview
          </button>
        )}
        <button
          type="button"
          onClick={() => setActiveTab('expenses')}
          className={cn(
            "px-5 py-3 text-xs font-black uppercase tracking-wider border-b-2 transition-all whitespace-nowrap",
            activeTab === 'expenses' 
              ? "border-[#1A2B4B] text-[#1A2B4B] font-extrabold" 
              : "border-transparent text-slate-400 hover:text-slate-600 font-medium"
          )}
        >
          Expenses & Claims
        </button>
        {isAdmin && (
          <button
            type="button"
            onClick={() => setActiveTab('transfers')}
            className={cn(
              "px-5 py-3 text-xs font-black uppercase tracking-wider border-b-2 transition-all whitespace-nowrap",
              activeTab === 'transfers' 
                ? "border-[#1A2B4B] text-[#1A2B4B] font-extrabold" 
                : "border-transparent text-slate-400 hover:text-slate-600 font-medium"
            )}
          >
            Fund Transfers
          </button>
        )}
        {isAdmin && (
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={cn(
              "px-5 py-3 text-xs font-black uppercase tracking-wider border-b-2 transition-all whitespace-nowrap",
              activeTab === 'history' 
                ? "border-[#1A2B4B] text-[#1A2B4B] font-extrabold" 
                : "border-transparent text-slate-400 hover:text-slate-600 font-medium"
            )}
          >
            Transaction Ledger
          </button>
        )}
      </div>

      {activeTab === 'accounts' && isAdmin && (
        <div className="grid md:grid-cols-3 gap-4">
        <Card className="md:col-span-1 border-none shadow-md bg-gradient-to-br from-[#1C2D4E] to-[#0D1627] text-white overflow-hidden relative rounded-xl hover:scale-[1.01] transition-all duration-300">
          <div className="absolute top-0 right-0 p-3 opacity-5">
            <TrendingUp className="w-24 h-24" />
          </div>
          <CardHeader className="pb-1 pt-3.5 px-3.5">
            <CardTitle className="text-[10px] font-black uppercase tracking-widest text-[#D4AF37] opacity-90">Total Liquidity</CardTitle>
          </CardHeader>
          <CardContent className="pb-3.5 px-3.5">
            <p className="text-3xl font-black font-heading mb-1.5 text-white">
              {settings.currency}{totalBalance.toLocaleString(undefined, { minimumFractionDigits: 2 })}
            </p>
            <div className="flex items-center gap-1 text-[9px] font-bold bg-white/10 w-fit px-2 py-0.5 rounded-sm border border-white/5 text-white/80">
              <History className="w-2.5 h-2.5" />
              Real-time synchronization active
            </div>
          </CardContent>
        </Card>

        <div className="md:col-span-2 grid sm:grid-cols-2 gap-3">
          {accounts.map(acc => (
            <Card key={acc.id} className="bg-white border border-slate-200/50 hover:border-[#D4AF37]/50 shadow-sm hover:shadow-md transition-all duration-300 rounded-xl group relative overflow-hidden">
              <CardContent className="p-3.5">
                <div className="flex justify-between items-start mb-2.5">
                  <div className="p-2 bg-slate-50 rounded-lg group-hover:bg-[#1A2B4B]/5 transition-colors">
                    {getAccountIcon(acc.type)}
                  </div>
                  <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                    <Button 
                      variant="ghost" 
                      size="icon" 
                      className="h-7 w-7 text-slate-400 hover:text-[#1A2B4B] rounded-md"
                      onClick={() => setEditingAccount(acc)}
                    >
                      <Edit className="w-3 h-3" />
                    </Button>
                    <Button 
                      variant="ghost" 
                      size="icon" 
                      className="h-7 w-7 text-slate-400 hover:text-rose-600 rounded-md"
                      onClick={() => handleDeleteAccount(acc.id, acc.name)}
                    >
                      <Trash2 className="w-3 h-3" />
                    </Button>
                  </div>
                  <Badge variant="outline" className="text-[8px] uppercase font-black tracking-tighter opacity-60 border-slate-200">
                    {acc.type}
                  </Badge>
                </div>
                <h3 className="font-bold text-xs text-[#1A2B4B] mb-0.5">{acc.name}</h3>
                <p className="text-xl font-black text-[#1A2B4B] font-heading">
                  {settings.currency}{(acc.balance ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                </p>
                <div className="mt-2.5 pt-2.5 border-t border-slate-100 flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className={cn(
                      "text-[9px] font-bold uppercase tracking-wider",
                      acc.active !== false ? "text-emerald-600" : "text-slate-400"
                    )}>
                      {acc.active !== false ? "Active" : "Inactive"}
                    </span>
                    {isAdmin && (
                      <button
                        onClick={() => handleToggleAccountActive(acc)}
                        className={cn(
                          "relative inline-flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full transition-colors focus:outline-none",
                          acc.active !== false ? "bg-emerald-500" : "bg-slate-200"
                        )}
                        title="Toggle active status"
                      >
                        <span
                          className={cn(
                            "pointer-events-none block h-3 w-3 rounded-full bg-white shadow ring-0 transition-transform",
                            acc.active !== false ? "translate-x-3.5" : "translate-x-0.5"
                          )}
                        />
                      </button>
                    )}
                  </div>
                  <div className="text-[9px] text-slate-400 font-bold uppercase tracking-wider flex items-center gap-1">
                    <span>Updated:</span>
                    <span className="font-mono text-slate-500 normal-case font-normal">
                      {acc.lastUpdated ? format(toSafeDate(acc.lastUpdated), 'MMM dd, HH:mm') : 'N/A'}
                    </span>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
          {accounts.length === 0 && !loading && (
            <div className="col-span-2 p-12 text-center bg-slate-50 rounded-3xl border-2 border-dashed border-slate-200">
              <Wallet className="w-12 h-12 text-slate-300 mx-auto mb-4" />
              <p className="text-slate-500 font-medium">No financial accounts found.</p>
              <p className="text-xs text-slate-400 mt-1">Add accounts to track your money.</p>
            </div>
          )}
        </div>
      </div>
      )}

      {activeTab === 'expenses' && (
        <ExpensesTab 
          accounts={accounts} 
          transactions={transactions} 
          transLimit={transLimit}
          dateRange={dateRange}
          onApplyDateRange={(startDate, endDate) => setDateRange({ startDate, endDate })}
          onResetDateRange={() => {
            setDateRange(null);
            setTransLimit(300);
          }}
          onExpandLimit={() => setTransLimit(1500)}
          onResetLimit={() => {
            setDateRange(null);
            setTransLimit(300);
          }}
        />
      )}

      {activeTab === 'transfers' && isAdmin && (
        <TransfersTab accounts={accounts} />
      )}

      {activeTab === 'history' && isAdmin && (
        <TransactionLedgerTab accounts={accounts} />
      )}

      {/* Edit Account Dialog */}
      <Dialog open={!!editingAccount} onOpenChange={(open) => !open && setEditingAccount(null)}>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle>Edit Account</DialogTitle>
            <DialogDescription>Update account details or adjust balance.</DialogDescription>
          </DialogHeader>
          {editingAccount && (
            <form onSubmit={handleUpdateAccount} className="space-y-4 py-4">
              <div className="space-y-2">
                <Label htmlFor="edit-name">Account Name</Label>
                <Input 
                  id="edit-name" 
                  value={editingAccount.name}
                  onChange={(e) => setEditingAccount({ ...editingAccount, name: e.target.value })}
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="edit-type">Type</Label>
                  <Select 
                    value={editingAccount.type} 
                    onValueChange={(v: any) => setEditingAccount({ ...editingAccount, type: v })}
                  >
                    <SelectTrigger>
                      <SelectValue>
                        {editingAccount.type ? editingAccount.type.charAt(0).toUpperCase() + editingAccount.type.slice(1) : ''}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="bank">Bank</SelectItem>
                      <SelectItem value="ewallet">E-Wallet</SelectItem>
                      <SelectItem value="cash">Cash</SelectItem>
                      <SelectItem value="card">Card</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-balance">Balance ({settings.currency})</Label>
                  <Input 
                    id="edit-balance"
                    type="number"
                    step="0.01"
                    value={editingAccount.balance}
                    onChange={(e) => setEditingAccount({ ...editingAccount, balance: Number(e.target.value) })}
                  />
                </div>
              </div>
              <DialogFooter className="pt-4">
                <Button type="button" variant="outline" onClick={() => setEditingAccount(null)}>Cancel</Button>
                <Button type="submit" className="bg-[#1A2B4B] hover:bg-[#2C3E50] text-white">Save Changes</Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Finance;
