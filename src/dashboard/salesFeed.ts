import { getFirebaseDb } from '../firebase';
import type { Firestore } from 'firebase/firestore';
import { collection, doc, limit, onSnapshot, query, where } from './firestoreApi';
import { calculateDailySales, type DailySalesSummary, type SaleForSummary } from './salesSummary';
import { salesWindow } from './salesWindow';

export type SalesFeedState =
  | { status: 'loading' | 'unavailable' | 'offline' | 'denied' | 'error' | 'too-many' }
  | { status: 'ready'; summary: DailySalesSummary; updatedAt: Date };

function readSale(id: string, companyId: string, data: Record<string, unknown>): SaleForSummary {
  const { status, soldAt, total, cashAmount, creditAmount } = data;
  if (
    data.companyId !== companyId ||
    (status !== 'draft' && status !== 'posted' && status !== 'cancelled') ||
    typeof soldAt !== 'object' || soldAt === null || !('toDate' in soldAt) ||
    typeof soldAt.toDate !== 'function' ||
    typeof total !== 'number' || typeof cashAmount !== 'number' || typeof creditAmount !== 'number'
  ) {
    throw new Error('Invalid sale record');
  }
  const date: unknown = soldAt.toDate();
  if (!(date instanceof Date)) throw new Error('Invalid sale timestamp');
  return { id, companyId, status, soldAt: date, total, cashAmount, creditAmount };
}

function errorState(error: { code?: string }): SalesFeedState {
  if (error.code === 'permission-denied' || error.code === 'firestore/permission-denied') {
    return { status: 'denied' };
  }
  if (error.code === 'unavailable' || error.code === 'firestore/unavailable') {
    return { status: 'offline' };
  }
  return { status: 'error' };
}

export function subscribeSalesFeed(
  companyId: string,
  onState: (state: SalesFeedState) => void,
): () => void {
  // Enable only after the trusted writer, complete migration and reviewed rules are deployed.
  const liveSalesEnabled = false;
  if (!liveSalesEnabled) {
    onState({ status: 'unavailable' });
    return () => {};
  }
  try {
    return subscribeValidatedSalesFeed(getFirebaseDb(), companyId, onState);
  } catch {
    console.error('Unable to initialize the sales feed.');
    onState({ status: 'error' });
    return () => {};
  }
}

export function subscribeValidatedSalesFeed(
  db: Firestore,
  companyId: string,
  onState: (state: SalesFeedState) => void,
): () => void {
  onState({ status: 'loading' });
  let stopSales: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const stopCurrentSales = () => {
    stopSales?.();
    stopSales = undefined;
    if (timer) clearTimeout(timer);
    timer = undefined;
  };

  const startSales = () => {
    stopCurrentSales();
    onState({ status: 'loading' });
    const now = new Date();
    let window: ReturnType<typeof salesWindow>;
    try {
      window = salesWindow(now);
    } catch {
      console.error('Unable to calculate sales reporting window.');
      onState({ status: 'error' });
      return;
    }

    const sales = query(
      collection(db, 'companies', companyId, 'sales'),
      where('soldAt', '>=', window.start),
      where('soldAt', '<', window.end),
      limit(1001),
    );
    stopSales = onSnapshot(sales, { includeMetadataChanges: true }, (snapshot) => {
      if (disposed) return;
      if (snapshot.metadata.fromCache) {
        onState({ status: 'offline' });
        return;
      }
      if (snapshot.metadata.hasPendingWrites) {
        onState({ status: 'error' });
        return;
      }
      if (snapshot.size > 1000) {
        onState({ status: 'too-many' });
        return;
      }
      try {
        const currentTime = new Date();
        const currentWindow = salesWindow(currentTime);
        if (
          currentWindow.start.getTime() !== window.start.getTime() ||
          currentWindow.end.getTime() !== window.end.getTime()
        ) {
          startSales();
          return;
        }
        const records = snapshot.docs.map((item) => readSale(item.id, companyId, item.data()));
        onState({
          status: 'ready',
          summary: calculateDailySales(companyId, records, currentTime),
          updatedAt: currentTime,
        });
      } catch {
        console.error('Invalid sales data or reporting window.');
        onState({ status: 'error' });
      }
    }, (error) => {
      if (!disposed) onState(errorState(error));
    });
    timer = setTimeout(() => {
      if (!disposed) startSales();
    }, Math.max(1000, window.end.getTime() - now.getTime() + 100));
  };

  const stopCompany = onSnapshot(
    doc(db, 'companies', companyId),
    { includeMetadataChanges: true },
    (snapshot) => {
      if (disposed) return;
      if (snapshot.metadata.fromCache) {
        stopCurrentSales();
        onState({ status: 'offline' });
        return;
      }
      if (snapshot.metadata.hasPendingWrites) {
        stopCurrentSales();
        onState({ status: 'unavailable' });
        return;
      }
      const company = snapshot.data();
      // Only a trusted migration may mark all historical sales as compatible.
      if (!snapshot.exists() || company?.status !== 'active' || company.dashboardSalesV1Ready !== true) {
        stopCurrentSales();
        onState({ status: 'unavailable' });
        return;
      }
      if (!stopSales) startSales();
    },
    (error) => {
      stopCurrentSales();
      if (!disposed) onState(errorState(error));
    },
  );

  return () => {
    disposed = true;
    stopCurrentSales();
    stopCompany();
  };
}
