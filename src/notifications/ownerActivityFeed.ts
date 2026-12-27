import { getFirebaseDb } from '../firebase';
import { collection, limit, onSnapshot, orderBy, query, where } from './firestoreApi';
import { ACTIVITY_SOURCES, ACTIVITY_LIMIT, activityFromRecord, sourceDate, type ActivitySource, type OwnerActivity, debtReminderFromSale, type DebtReminder, type MarginAdvice, negativeInvoiceMargin } from './activityModel';

export type FeedState = { source: ActivitySource; status: 'loading' | 'live' | 'unavailable'; events: OwnerActivity[]; margins?: MarginAdvice[] };
export function subscribeOwnerActivity(companyId: string, uid: string, onState: (feed: FeedState) => void): () => void {
  let active = true;
  const unsubscribers: (() => void)[] = [];
  for (const source of ACTIVITY_SOURCES) {
    onState({source, status: 'loading', events: []});
    try {
      const db = getFirebaseDb();
      // A separate indexed timestamp keeps shortage alerts visible even if
      // dozens of ordinary invoices are issued afterwards (no composite index).
      const records = query(collection(db, 'companies', companyId, source === 'stockDeficits' ? 'sales' : source),
        orderBy(sourceDate(source), 'desc'), limit(source === 'stockDeficits' ? 50 : ACTIVITY_LIMIT));
      const stop = onSnapshot(records, {includeMetadataChanges: true}, snapshot => {
        if (!active) return;
        // Never display cached / locally pending worker activity as confirmed.
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
          onState({source, status: 'unavailable', events: []});
          return;
        }
        try {
          const now = Date.now();
          const events = snapshot.docs.flatMap(doc => {
            const event = activityFromRecord(source, doc.id, companyId, uid, doc.data(), now);
            return event ? [event] : [];
          });
          const margins = source === 'sales' ? snapshot.docs.flatMap(doc => {
            const item = negativeInvoiceMargin(doc.id, companyId, doc.data(), now);
            return item ? [item] : [];
          }) : undefined;
          onState({source, status: 'live', events, margins});
        } catch { onState({source, status: 'unavailable', events: []}); }
      }, () => { if (active) onState({source, status: 'unavailable', events: []}); });
      unsubscribers.push(stop);
    } catch { onState({source, status: 'unavailable', events: []}); }
  }
  return () => { active = false; unsubscribers.forEach(stop => stop()); };
}

export type DebtFeed = { status: 'loading' | 'live' | 'unavailable'; events: DebtReminder[]; bounded: boolean };
const DEBT_LIMIT = 40;
export function subscribeDebtReminders(companyId: string, onState: (feed: DebtFeed) => void): () => void {
  let active = true;
  onState({status:'loading', events:[], bounded:false});
  try {
    const db = getFirebaseDb();
    // Single-field range query avoids a new composite index. The latest
    // displayed reminders are a bounded sample, not the company's full balance.
    const records = query(collection(db, 'companies', companyId, 'sales'), where('remainingAmount','>',0), limit(DEBT_LIMIT));
    const stop = onSnapshot(records, {includeMetadataChanges:true}, snapshot => {
      if (!active) return;
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
        onState({status:'unavailable',events:[],bounded:false}); return;
      }
      try {
        const events = snapshot.docs.flatMap(doc => {
          const event = debtReminderFromSale(doc.id, companyId, doc.data());
          return event ? [event] : [];
        }).sort((a,b) => a.due.getTime() - b.due.getTime());
        onState({status:'live',events,bounded:snapshot.size >= DEBT_LIMIT});
      } catch { onState({status:'unavailable',events:[],bounded:false}); }
    }, () => { if (active) onState({status:'unavailable',events:[],bounded:false}); });
    return () => { active=false; stop(); };
  } catch {
    onState({status:'unavailable',events:[],bounded:false}); return () => {};
  }
}
