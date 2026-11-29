/** Read-only duplicate candidates for the Maintenance review screen. */

import { db } from './db';
import type { Sale, CashFlowEntry } from '../types';
import { DUPLICATE_DETECTION_WINDOW_MS as WINDOW_MS } from './constants';

export interface DuplicateReviewGroup<T> {
  id: string;
  records: T[];
}

export interface DiagnosticReport {
  salesGroups: DuplicateReviewGroup<Sale>[];
  cashFlowGroups: DuplicateReviewGroup<CashFlowEntry>[];
  salesEntries: Sale[];
  cashFlowEntries: CashFlowEntry[];
  checkedSales: number;
  checkedCashFlow: number;
}

function saleFingerprint(sale: Sale): string {
  return JSON.stringify({
    ownerUid: sale.ownerUid,
    date: sale.date,
    productId: sale.productId,
    productName: sale.productName,
    unitPrice: sale.unitPrice,
    quantity: sale.quantity,
    adjustment: sale.adjustment,
    shippingAmount: sale.shippingAmount ?? 0,
    total: sale.total,
    status: sale.status,
    paymentMethod: sale.paymentMethod ?? null,
    client: sale.client ?? '',
    items: sale.items ?? [],
    source: sale.source ?? null,
  });
}

function cashFlowFingerprint(entry: CashFlowEntry): string {
  return JSON.stringify({
    ownerUid: entry.ownerUid,
    date: entry.date,
    type: entry.type,
    source: entry.source,
    description: entry.description,
    category: entry.category,
    amount: entry.amount,
    paymentMethod: entry.paymentMethod,
    status: entry.status,
    saleId: entry.saleId ?? null,
    notes: entry.notes ?? '',
  });
}

function findCloseMatches<T extends { id: string; createdAt?: string }>(
  items: T[],
  fingerprint: (item: T) => string,
): DuplicateReviewGroup<T>[] {
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const key = fingerprint(item);
    const bucket = buckets.get(key) ?? [];
    bucket.push(item);
    buckets.set(key, bucket);
  }

  const groups: DuplicateReviewGroup<T>[] = [];
  for (const bucket of buckets.values()) {
    const dated = bucket
      .map(item => ({ item, timestamp: Date.parse(item.createdAt ?? '') }))
      .filter(row => Number.isFinite(row.timestamp))
      .sort((a, b) => a.timestamp - b.timestamp);
    let current: T[] = [];
    let previousTimestamp: number | null = null;
    const flush = () => {
      if (current.length > 1) {
        groups.push({ id: current.map(item => item.id).sort().join(':'), records: current });
      }
    };

    for (const row of dated) {
      if (previousTimestamp !== null && row.timestamp - previousTimestamp > WINDOW_MS) {
        flush();
        current = [];
      }
      current.push(row.item);
      previousTimestamp = row.timestamp;
    }
    flush();
  }
  return groups;
}

/**
 * Finds records with identical business fields created close together. Shared
 * sale IDs are deliberately not a duplicate rule: one sale can have many valid
 * payments or installments. Results are suggestions for human review only.
 */
export async function diagnoseDuplicates(ownerUid: string): Promise<DiagnosticReport> {
  const [sales, cashFlow] = await Promise.all([
    db.list<Sale>('sales', ownerUid),
    db.list<CashFlowEntry>('cash_flow', ownerUid),
  ]);
  return {
    salesGroups: findCloseMatches(sales, saleFingerprint),
    cashFlowGroups: findCloseMatches(cashFlow, cashFlowFingerprint),
    salesEntries: sales,
    cashFlowEntries: cashFlow,
    checkedSales: sales.length,
    checkedCashFlow: cashFlow.length,
  };
}
