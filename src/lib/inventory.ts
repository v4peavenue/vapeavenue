import { 
  doc, 
  runTransaction, 
  collection, 
  Timestamp, 
  addDoc,
  writeBatch
} from 'firebase/firestore';
import { db } from './firebase';
import { SaleItem, Sale, UserProfile, Location } from '@/types';
import { logAction } from './audit';
import {
  SyncOperationStep,
  fsIncrement,
  generateFirestoreDocId,
  executeBatchSteps,
} from './syncQueue';

export interface AuthoritativeInventoryResult {
  success: boolean;
  saleId: string;
  finalizedSale?: any;
  createdTransactions?: any[];
  itemDeductions: {
    productId: string;
    productName: string;
    previousStock: number;
    quantitySold: number;
    newStock: number;
    locationId: string;
  }[];
}

/**
 * Authoritative single-source atomic inventory deduction for a sale.
 * 
 * Strict Inventory Rule:
 * "New Stock = Previous Stock - Quantity Sold"
 * 
 * Guarantees:
 * 1. Single authoritative execution per sale (idempotent; checks if already deducted).
 * 2. Atomic read-and-write via Firestore transaction.
 * 3. Never allows stock to become negative.
 * 4. Logs full trace to console and audit logs.
 */
export async function executeSaleWithAuthoritativeInventory(params: {
  saleRef: any;
  saleData: any;
  cart: SaleItem[];
  checkoutLocationId: string;
  resolvedSplits: any[];
  isPending: boolean;
  isPromoPending: boolean;
  isTotalPending: boolean;
  customerDetails: any;
  locations: Location[];
  profile: UserProfile | null;
  accounts: any[];
}): Promise<AuthoritativeInventoryResult> {
  const {
    saleRef,
    saleData,
    cart,
    checkoutLocationId,
    resolvedSplits,
    isPending,
    isPromoPending,
    isTotalPending,
    customerDetails,
    locations,
    profile,
    accounts
  } = params;

  if (!cart || cart.length === 0) {
    throw new Error('Cannot execute sale with empty cart.');
  }

  if (!checkoutLocationId || checkoutLocationId === 'all') {
    throw new Error('A valid specific branch location is required for inventory deduction.');
  }

  // Deduplicate cart items by productId to prevent accidental multiple lines for same product
  const consolidatedItems = new Map<string, SaleItem>();
  for (const item of cart) {
    if (consolidatedItems.has(item.productId)) {
      const existing = consolidatedItems.get(item.productId)!;
      existing.quantity += item.quantity;
      existing.subtotal += item.subtotal;
    } else {
      consolidatedItems.set(item.productId, { ...item });
    }
  }

  const result = await runTransaction(db, async (transaction) => {
    // 1. Idempotency Check: verify this sale has not already been created or deducted
    const existingSaleDoc = await transaction.get(saleRef);
    if (existingSaleDoc.exists()) {
      const data = existingSaleDoc.data() as any;
      if (data?.stockDeducted) {
        console.warn(`[INVENTORY] Sale ${saleRef.id} was already executed and stock was already deducted. Preventing duplicate deduction.`);
        return {
          success: true,
          saleId: saleRef.id,
          itemDeductions: []
        };
      }
    }

    // 2. Read all product documents inside the transaction to get authoritative previous stock
    const productUpdates: {
      ref: any;
      name: string;
      productId: string;
      previousLocStock: number;
      newLocStock: number;
      previousGlobalStock: number;
      newGlobalStock: number;
      updatedStocksMap: Record<string, number>;
      quantitySold: number;
    }[] = [];

    for (const item of consolidatedItems.values()) {
      const prodRef = doc(db, 'products', item.productId);
      const prodDoc = await transaction.get(prodRef);

      if (!prodDoc.exists()) {
        throw new Error(`Product "${item.name}" (ID: ${item.productId}) does not exist in inventory.`);
      }

      const prodData = prodDoc.data();
      const previousLocStock = Number(prodData?.stocks?.[checkoutLocationId] ?? 0);
      const previousGlobalStock = Number(
        prodData?.stock ?? 
        Object.values(prodData?.stocks || {}).reduce((sum: number, v: any) => sum + Number(v), 0)
      );

      // Validate stock availability
      if (previousLocStock < item.quantity) {
        throw new Error(
          `Insufficient stock for "${item.name}" at this branch. Available: ${previousLocStock}, Requested: ${item.quantity}. Sale rejected to prevent negative inventory.`
        );
      }

      // Authoritative calculation: New Stock = Previous Stock - Quantity Sold
      const newLocStock = previousLocStock - item.quantity;
      const newGlobalStock = Math.max(0, previousGlobalStock - item.quantity);
      const updatedStocksMap = { ...(prodData?.stocks || {}) };
      updatedStocksMap[checkoutLocationId] = newLocStock;

      productUpdates.push({
        ref: prodRef,
        name: prodData.name || item.name,
        productId: item.productId,
        previousLocStock,
        newLocStock,
        previousGlobalStock,
        newGlobalStock,
        updatedStocksMap,
        quantitySold: item.quantity
      });
    }

    // 3. Apply product updates inside the transaction
    for (const update of productUpdates) {
      transaction.update(update.ref, {
        stock: update.newGlobalStock,
        stocks: update.updatedStocksMap,
        [`stocks.${checkoutLocationId}`]: update.newLocStock,
        updatedAt: Timestamp.now()
      });

      // Console trace as requested:
      console.log(
        `[INVENTORY] SALE CREATED\nProduct: ${update.name}\nPrevious Stock: ${update.previousLocStock}\nQuantity Sold: ${update.quantitySold}\nNew Stock: ${update.newLocStock}`
      );
    }

    // 4. Save the sale document atomically with stockDeducted: true
    const finalizedSaleData = {
      ...saleData,
      stockDeducted: true,
      updatedAt: Timestamp.now()
    };
    transaction.set(saleRef, finalizedSaleData);

    // 5. Update financial accounts & create transaction records if not pending
    const createdTransactions: any[] = [];
    if (!isPending && !isPromoPending && !isTotalPending) {
      for (const split of resolvedSplits) {
        if (!split.methodId) continue;
        const accountRef = doc(db, 'accounts', split.methodId);
        const account = accounts.find(a => a.id === split.methodId) || { name: split.methodName, balance: 0 };
        const currentBalance = account.balance || 0;
        const newBalance = currentBalance + split.amount;

        transaction.update(accountRef, {
          balance: newBalance,
          lastUpdated: Timestamp.now()
        });

        const finRef = doc(collection(db, 'financialTransactions'));
        const finPayload = {
          amount: split.amount,
          type: 'income' as const,
          accountId: split.methodId,
          accountName: split.methodName,
          locationId: checkoutLocationId || null,
          locationName: locations.find(l => l.id === checkoutLocationId)?.name || null,
          category: 'Sales',
          description: saleData.isTotalEdited 
            ? `Sale Payment (Edited Total) #${saleRef.id.substring(0, 8)}: ${customerDetails.name || 'Walk-In'}`
            : `Sale Payment #${saleRef.id.substring(0, 8)}: ${customerDetails.name || 'Walk-In'}`,
          reference: split.reference || saleRef.id,
          saleId: saleRef.id,
          timestamp: Timestamp.now(),
          createdBy: profile?.id || 'anonymous',
          createdByName: profile?.name || 'Staff',
          accountBalance: newBalance
        };
        transaction.set(finRef, finPayload);
        createdTransactions.push({ id: finRef.id, ...finPayload });
      }
    }

    return {
      success: true,
      saleId: saleRef.id,
      finalizedSale: { id: saleRef.id, ...finalizedSaleData },
      createdTransactions,
      itemDeductions: productUpdates.map(u => ({
        productId: u.productId,
        productName: u.name,
        previousStock: u.previousLocStock,
        quantitySold: u.quantitySold,
        newStock: u.newLocStock,
        locationId: checkoutLocationId
      }))
    };
  });

  return result;
}

/**
 * Authoritative sale editing:
 * 
 * Strict Rule:
 * When editing sale quantity from oldQuantity -> newQuantity:
 * Only apply the DIFFERENCE:
 * "New Stock = Previous Stock - (newQuantity - oldQuantity)"
 * 
 * Example:
 * Stock = 9, edited from 1 -> 2:
 * diff = 2 - 1 = +1
 * New Stock = 9 - 1 = 8.
 * It must NOT do: 9 - 2 = 7.
 */
export async function authoritativeEditSale(params: {
  saleId: string;
  itemQuantityChanges: {
    productId: string;
    oldQuantity: number;
    newQuantity: number;
    price: number;
  }[];
  profile: UserProfile | null;
}): Promise<{ success: boolean; message: string }> {
  const { saleId, itemQuantityChanges, profile } = params;

  return await runTransaction(db, async (transaction) => {
    // PHASE 1: READS ONLY
    const saleRef = doc(db, 'sales', saleId);
    const saleDoc = await transaction.get(saleRef);

    if (!saleDoc.exists()) {
      throw new Error(`Sale #${saleId} not found.`);
    }

    const saleData = saleDoc.data() as Sale;
    if (saleData.status === 'voided') {
      throw new Error('Cannot edit a voided sale.');
    }

    const locationId = saleData.locationId;
    if (!locationId) {
      throw new Error('Sale has no associated location ID.');
    }

    const updatedSaleItems = [...(saleData.items || [])];
    const productUpdates: {
      ref: any;
      name: string;
      currentLocStock: number;
      oldQuantity: number;
      newQuantity: number;
      diff: number;
      newLocStock: number;
      newGlobalStock: number;
      updatedStocksMap: Record<string, number>;
    }[] = [];

    for (const change of itemQuantityChanges) {
      const { productId, oldQuantity, newQuantity } = change;
      const diff = newQuantity - oldQuantity;

      if (diff === 0) continue; // No change in quantity

      const prodRef = doc(db, 'products', productId);
      const prodDoc = await transaction.get(prodRef);

      if (!prodDoc.exists()) {
        throw new Error(`Product ID ${productId} not found.`);
      }

      const prodData = prodDoc.data();
      const currentLocStock = Number(prodData?.stocks?.[locationId] ?? 0);
      const currentGlobalStock = Number(
        prodData?.stock ?? 
        Object.values(prodData?.stocks || {}).reduce((sum: number, v: any) => sum + Number(v), 0)
      );

      // If increasing sold quantity (diff > 0), verify additional stock is available
      if (diff > 0 && currentLocStock < diff) {
        throw new Error(
          `Cannot increase quantity for "${prodData.name}". Available stock is ${currentLocStock}, but ${diff} more unit(s) are required.`
        );
      }

      // Authoritative formula: New Stock = Previous Stock - (newQuantity - oldQuantity)
      const newLocStock = currentLocStock - diff;
      const newGlobalStock = Math.max(0, currentGlobalStock - diff);

      if (newLocStock < 0) {
        throw new Error(`Resulting stock for "${prodData.name}" would be negative (${newLocStock}). Operation aborted.`);
      }

      const updatedStocksMap = { ...(prodData?.stocks || {}) };
      updatedStocksMap[locationId] = newLocStock;

      productUpdates.push({
        ref: prodRef,
        name: prodData.name || 'Product',
        currentLocStock,
        oldQuantity,
        newQuantity,
        diff,
        newLocStock,
        newGlobalStock,
        updatedStocksMap
      });

      // Update the sale item array
      const itemIndex = updatedSaleItems.findIndex(i => (i.productId || (i as any).id) === productId);
      if (itemIndex >= 0) {
        const item = updatedSaleItems[itemIndex];
        const unitPrice = item.price || change.price || 0;
        updatedSaleItems[itemIndex] = {
          ...item,
          quantity: newQuantity,
          subtotal: newQuantity * unitPrice
        };
      }
    }

    // PHASE 2: WRITES ONLY
    for (const update of productUpdates) {
      transaction.update(update.ref, {
        stock: update.newGlobalStock,
        stocks: update.updatedStocksMap,
        [`stocks.${locationId}`]: update.newLocStock,
        updatedAt: Timestamp.now()
      });

      console.log(
        `[INVENTORY] SALE EDITED\nProduct: ${update.name}\nPrevious Stock: ${update.currentLocStock}\nQuantity Sold Change: ${update.oldQuantity} -> ${update.newQuantity} (Delta: ${update.diff})\nNew Stock: ${update.newLocStock}`
      );
    }

    // Recalculate subtotal and total
    const newSubtotal = updatedSaleItems.reduce((sum, item) => sum + item.subtotal, 0);
    const promoDiscount = saleData.discount || 0;
    const deliveryFee = saleData.deliveryFee || 0;
    const newTotal = Math.max(0, newSubtotal - promoDiscount + deliveryFee);
    const newTax = newTotal * (12 / 112);

    transaction.update(saleRef, {
      items: updatedSaleItems,
      subtotal: newSubtotal,
      total: newTotal,
      tax: newTax,
      updatedAt: Timestamp.now()
    });

    return {
      success: true,
      message: `Sale #${(saleId || '').substring(0, 8)} updated successfully. Inventory difference applied.`
    };
  });
}

/**
 * Authoritative sale cancellation / voiding:
 * 
 * Strict Rule:
 * Restores inventory exactly once:
 * "New Stock = Previous Stock + Quantity Sold"
 * 
 * Example:
 * Stock before sale = 10, Sold = 1 -> Stock = 9.
 * Cancel sale:
 * Stock becomes exactly 10 (not 11 or 9).
 */
export async function authoritativeVoidSale(params: {
  saleToVoid: Sale;
  voidAccountId: string;
  profile: UserProfile | null;
  locations: Location[];
  accounts: any[];
}): Promise<{ success: boolean; message: string }> {
  const { saleToVoid, voidAccountId, profile, locations, accounts } = params;

  if (saleToVoid.status === 'voided') {
    throw new Error('This sale is already voided.');
  }

  return await runTransaction(db, async (transaction) => {
    // ----------------------------------------------------
    // PHASE 1: READS ONLY (All transaction.get calls)
    // ----------------------------------------------------
    const targetSaleId = saleToVoid.id || '';
    const saleRef = doc(db, 'sales', targetSaleId);
    const freshSaleDoc = await transaction.get(saleRef);
    if (!freshSaleDoc.exists()) {
      throw new Error(`Sale #${targetSaleId} does not exist.`);
    }

    const freshSaleData = { id: targetSaleId, ...freshSaleDoc.data() } as Sale;
    if (freshSaleData.status === 'voided') {
      throw new Error('This sale has already been voided.');
    }

    // Read the financial account document if provided
    const accountRef = voidAccountId ? doc(db, 'accounts', voidAccountId) : null;
    let freshAccountDoc = null;
    if (accountRef) {
      freshAccountDoc = await transaction.get(accountRef);
    }

    const wasStockDeducted = freshSaleData.stockDeducted !== false;
    const locationId = freshSaleData.locationId;

    // Consolidate net quantities to return per product ID
    const productQuantitiesToReturn = new Map<string, number>();
    if (wasStockDeducted && locationId) {
      for (const item of freshSaleData.items || []) {
        const prodId = item.productId || (item as any).id;
        if (!prodId) continue;

        const returnedQty = item.returnedQuantity || 0;
        const netQtyToReturn = Math.max(0, item.quantity - returnedQty);
        if (netQtyToReturn <= 0) continue;

        const existingQty = productQuantitiesToReturn.get(prodId) || 0;
        productQuantitiesToReturn.set(prodId, existingQty + netQtyToReturn);
      }
    }

    // Read all product documents inside the transaction (READS ONLY)
    const productRestores: {
      ref: any;
      name: string;
      currentLocStock: number;
      netQtyToReturn: number;
      newLocStock: number;
      newGlobalStock: number;
      updatedStocksMap: Record<string, number>;
    }[] = [];

    if (wasStockDeducted && locationId) {
      for (const [prodId, netQtyToReturn] of productQuantitiesToReturn.entries()) {
        const productRef = doc(db, 'products', prodId);
        const prodDoc = await transaction.get(productRef);
        if (!prodDoc.exists()) continue;

        const prodData = prodDoc.data();
        const currentLocStock = Number(prodData?.stocks?.[locationId] ?? 0);
        const currentGlobalStock = Number(prodData?.stock ?? 0);

        // Authoritative restore: New Stock = Previous Stock + Net Quantity to Return
        const newLocStock = currentLocStock + netQtyToReturn;
        const newGlobalStock = currentGlobalStock + netQtyToReturn;
        const updatedStocksMap = { ...(prodData?.stocks || {}) };
        updatedStocksMap[locationId] = newLocStock;

        productRestores.push({
          ref: productRef,
          name: prodData.name || 'Product',
          currentLocStock,
          netQtyToReturn,
          newLocStock,
          newGlobalStock,
          updatedStocksMap
        });
      }
    }

    // ----------------------------------------------------
    // PHASE 2: WRITES ONLY (No more transaction.get calls)
    // ----------------------------------------------------
    // 1. Restore product inventory stocks
    for (const restore of productRestores) {
      transaction.update(restore.ref, {
        stock: restore.newGlobalStock,
        stocks: restore.updatedStocksMap,
        [`stocks.${locationId}`]: restore.newLocStock,
        updatedAt: Timestamp.now()
      });

      console.log(
        `[INVENTORY] SALE CANCELLED / RETURNED\nProduct: ${restore.name}\nPrevious Stock: ${restore.currentLocStock}\nQuantity Restored: ${restore.netQtyToReturn}\nNew Stock: ${restore.newLocStock}`
      );
    }

    // 2. Mark sale as voided and stockDeducted: false so stock cannot be restored again
    transaction.update(saleRef, {
      status: 'voided',
      stockDeducted: false,
      updatedAt: Timestamp.now()
    });

    // 3. Reverse financial account balance and record expense transaction
    const account = accounts.find(a => a.id === voidAccountId);
    if (accountRef && freshAccountDoc?.exists()) {
      const accData = freshAccountDoc.data();
      const currentBalance = Number(accData?.balance ?? account?.balance ?? 0);
      const newBalance = currentBalance - (freshSaleData.total || 0);

      transaction.update(accountRef, {
        balance: newBalance,
        lastUpdated: Timestamp.now()
      });

      const newTransRef = doc(collection(db, 'financialTransactions'));
      const displayId = (freshSaleData.id || targetSaleId || '').substring(0, 8);
      transaction.set(newTransRef, {
        amount: freshSaleData.total || 0,
        type: 'expense',
        accountId: voidAccountId,
        accountName: accData?.name || account?.name || 'Account',
        locationId: freshSaleData.locationId || null,
        locationName: locations.find(l => l.id === freshSaleData.locationId)?.name || null,
        category: 'Sales Refund / Void',
        description: `Voided Sale #${displayId} (${freshSaleData.customerDetails?.name || 'Walk-In'})`,
        reference: freshSaleData.id || targetSaleId,
        saleId: freshSaleData.id || targetSaleId,
        timestamp: Timestamp.now(),
        createdBy: profile?.id || 'anonymous',
        createdByName: profile?.name || 'Staff',
        accountBalance: newBalance
      });
    }

    const displayId = (freshSaleData.id || targetSaleId || '').substring(0, 8);
    return {
      success: true,
      message: `Sale #${displayId} voided. Stock restored exactly once.`
    };
  });
}

/**
 * Builds an idempotent, zero-read writeBatch queue payload for a POS checkout
 * so sales can still be completed when Firestore read quota is exhausted or offline.
 */
export function buildPosSaleQueuePayload(params: {
  saleId: string;
  saleData: any;
  cart: SaleItem[];
  checkoutLocationId: string;
  resolvedSplits: any[];
  isPending: boolean;
  isPromoPending: boolean;
  isTotalPending: boolean;
  customerDetails: any;
  locations: Location[];
  profile: UserProfile | null;
  accounts: any[];
  queuedOffline?: boolean;
}): {
  steps: SyncOperationStep[];
  finalizedSale: any;
  createdTransactions: any[];
} {
  const {
    saleId,
    saleData,
    cart,
    checkoutLocationId,
    resolvedSplits,
    isPending,
    isPromoPending,
    isTotalPending,
    customerDetails,
    locations,
    profile,
    accounts,
    queuedOffline = true,
  } = params;

  const nowTs = Timestamp.now();
  const steps: SyncOperationStep[] = [];

  // Consolidate cart quantities by productId
  const qtyByProduct = new Map<string, number>();
  for (const item of cart) {
    qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) || 0) + Number(item.quantity || 0));
  }

  for (const [productId, qty] of qtyByProduct.entries()) {
    if (qty <= 0) continue;
    steps.push({
      kind: 'update',
      collection: 'products',
      docId: productId,
      data: {
        stock: fsIncrement(-qty),
        [`stocks.${checkoutLocationId}`]: fsIncrement(-qty),
        updatedAt: nowTs,
      },
    });
  }

  const finalizedSaleData = {
    ...saleData,
    stockDeducted: true,
    queuedOffline,
    updatedAt: nowTs,
  };

  steps.push({
    kind: 'set',
    collection: 'sales',
    docId: saleId,
    data: finalizedSaleData,
  });

  const createdTransactions: any[] = [];
  if (!isPending && !isPromoPending && !isTotalPending) {
    for (const split of resolvedSplits) {
      if (!split.methodId) continue;
      const account = accounts.find((a) => a.id === split.methodId) || {
        name: split.methodName,
        balance: 0,
      };
      const newBalance = Number(account.balance || 0) + Number(split.amount || 0);

      steps.push({
        kind: 'update',
        collection: 'accounts',
        docId: split.methodId,
        data: {
          balance: fsIncrement(Number(split.amount || 0)),
          lastUpdated: nowTs,
        },
      });

      const finId = generateFirestoreDocId('financialTransactions');
      const finPayload = {
        amount: split.amount,
        type: 'income' as const,
        accountId: split.methodId,
        accountName: split.methodName,
        locationId: checkoutLocationId || null,
        locationName: locations.find((l) => l.id === checkoutLocationId)?.name || null,
        category: 'Sales',
        description: saleData.isTotalEdited
          ? `Sale Payment (Edited Total) #${saleId.substring(0, 8)}: ${customerDetails.name || 'Walk-In'}`
          : `Sale Payment #${saleId.substring(0, 8)}: ${customerDetails.name || 'Walk-In'}`,
        reference: split.reference || saleId,
        saleId,
        timestamp: nowTs,
        createdBy: profile?.id || 'anonymous',
        createdByName: profile?.name || 'Staff',
        accountBalance: newBalance,
      };

      steps.push({
        kind: 'set',
        collection: 'financialTransactions',
        docId: finId,
        data: finPayload,
      });
      createdTransactions.push({ id: finId, ...finPayload });
    }
  }

  return {
    steps,
    finalizedSale: { id: saleId, ...finalizedSaleData },
    createdTransactions,
  };
}

/**
 * Executes a POS sale using pure writeBatch + increment (0 Firestore reads).
 * Used automatically when the daily read threshold has been reached so checkouts
 * stop consuming read quota while continuing to write directly to Firestore.
 */
export async function executeZeroReadSaleBatch(params: {
  saleId: string;
  saleData: any;
  cart: SaleItem[];
  checkoutLocationId: string;
  resolvedSplits: any[];
  isPending: boolean;
  isPromoPending: boolean;
  isTotalPending: boolean;
  customerDetails: any;
  locations: Location[];
  profile: UserProfile | null;
  accounts: any[];
}): Promise<AuthoritativeInventoryResult> {
  if (!params.cart || params.cart.length === 0) {
    throw new Error('Cannot execute sale with empty cart.');
  }
  if (!params.checkoutLocationId || params.checkoutLocationId === 'all') {
    throw new Error('A valid specific branch location is required for inventory deduction.');
  }

  const payload = buildPosSaleQueuePayload({
    ...params,
    queuedOffline: false,
  });

  await executeBatchSteps(payload.steps);

  return {
    success: true,
    saleId: params.saleId,
    finalizedSale: payload.finalizedSale,
    createdTransactions: payload.createdTransactions,
    itemDeductions: [],
  };
}

/**
 * Builds zero-read writeBatch steps to void a sale (used automatically when the
 * daily read threshold is hit or when queueing after a write-limit/offline failure).
 */
export function buildVoidSaleQueueSteps(params: {
  saleToVoid: Sale;
  voidAccountId: string;
  profile: UserProfile | null;
  locations: Location[];
  accounts: any[];
}): SyncOperationStep[] {
  const { saleToVoid, voidAccountId, profile, locations, accounts } = params;
  const targetSaleId = saleToVoid.id || '';
  const nowTs = Timestamp.now();
  const steps: SyncOperationStep[] = [];

  const wasStockDeducted = saleToVoid.stockDeducted !== false;
  const locationId = saleToVoid.locationId;

  if (wasStockDeducted && locationId) {
    const productQuantitiesToReturn = new Map<string, number>();
    for (const item of saleToVoid.items || []) {
      const prodId = item.productId || (item as any).id;
      if (!prodId) continue;
      const returnedQty = Number(item.returnedQuantity || 0);
      const netQtyToReturn = Math.max(0, Number(item.quantity || 0) - returnedQty);
      if (netQtyToReturn <= 0) continue;
      productQuantitiesToReturn.set(
        prodId,
        (productQuantitiesToReturn.get(prodId) || 0) + netQtyToReturn
      );
    }

    for (const [prodId, netQtyToReturn] of productQuantitiesToReturn.entries()) {
      steps.push({
        kind: 'update',
        collection: 'products',
        docId: prodId,
        data: {
          stock: fsIncrement(netQtyToReturn),
          [`stocks.${locationId}`]: fsIncrement(netQtyToReturn),
          updatedAt: nowTs,
        },
      });
    }
  }

  steps.push({
    kind: 'update',
    collection: 'sales',
    docId: targetSaleId,
    data: {
      status: 'voided',
      stockDeducted: false,
      updatedAt: nowTs,
    },
  });

  if (voidAccountId) {
    const account = accounts.find((a) => a.id === voidAccountId);
    const saleTotal = Number(saleToVoid.total || 0);
    const newBalance = Number(account?.balance || 0) - saleTotal;
    const displayId = targetSaleId.substring(0, 8);
    const finId = generateFirestoreDocId('financialTransactions');

    steps.push({
      kind: 'update',
      collection: 'accounts',
      docId: voidAccountId,
      data: {
        balance: fsIncrement(-saleTotal),
        lastUpdated: nowTs,
      },
    });

    steps.push({
      kind: 'set',
      collection: 'financialTransactions',
      docId: finId,
      data: {
        amount: saleTotal,
        type: 'expense',
        accountId: voidAccountId,
        accountName: account?.name || 'Account',
        locationId: saleToVoid.locationId || null,
        locationName: locations.find((l) => l.id === saleToVoid.locationId)?.name || null,
        category: 'Sales Refund / Void',
        description: `Voided Sale #${displayId} (${saleToVoid.customerDetails?.name || 'Walk-In'})`,
        reference: targetSaleId,
        saleId: targetSaleId,
        timestamp: nowTs,
        createdBy: profile?.id || 'anonymous',
        createdByName: profile?.name || 'Staff',
        accountBalance: newBalance,
      },
    });
  }

  return steps;
}


