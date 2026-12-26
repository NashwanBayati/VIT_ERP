import { cursorPage, type Page } from '../components/listPagination';
import { getFirebaseDb } from '../firebase';
import {
  collection, collectionGroup, doc, documentId, startAfter, getDocsFromServer, limit, orderBy, query,
  serverTimestamp, setDoc,
} from '../company/firestoreApi';

export type SupportMessage = {
  id: string;
  companyId: string;
  companyName: string;
  authorUid: string;
  authorName: string;
  fromSupport: boolean;
  text: string;
  createdAt?: Date;
};

function decode(id: string, data: Record<string, unknown>): SupportMessage {
  const createdAt = data.createdAt as { toDate?: () => Date } | undefined;
  return {
    id,
    companyId: String(data.companyId ?? ''),
    companyName: String(data.companyName ?? ''),
    authorUid: String(data.authorUid ?? ''),
    authorName: String(data.authorName ?? ''),
    fromSupport: data.fromSupport === true,
    text: String(data.text ?? ''),
    createdAt: typeof createdAt?.toDate === 'function' ? createdAt.toDate() : undefined,
  };
}

export type SupportCursor = { timestamp: unknown; id: string };

export function supportRepository() {
  const db = getFirebaseDb();
  return {
    async list(companyId: string, after?: SupportCursor): Promise<Page<SupportMessage, SupportCursor>> {
      const snapshot = await getDocsFromServer(query(
        collection(db, 'companies', companyId, 'supportMessages'),
        orderBy('createdAt', 'desc'), orderBy(documentId(), 'desc'),
        ...(after ? [startAfter(after.timestamp, after.id)] : []), limit(51),
      ));
      const page = cursorPage(snapshot.docs, 50, entry => decode(entry.id, entry.data()),
        entry => ({ timestamp: entry.data().createdAt, id: entry.id }));
      return { records: page.records.reverse(), next: page.next };
    },

    async send(
      companyId: string,
      input: { companyName: string; authorUid: string; authorName: string; text: string },
      fromSupport = false,
    ): Promise<void> {
      const text = input.text.trim();
      if (!text) throw new Error('اكتب رسالة أولاً.');
      if (text.length > 4000) throw new Error('الرسالة طويلة جداً.');
      await setDoc(doc(collection(db, 'companies', companyId, 'supportMessages')), {
        companyId,
        companyName: input.companyName,
        authorUid: input.authorUid,
        authorName: input.authorName,
        fromSupport,
        text,
        createdAt: serverTimestamp(),
      });
    },

    /** Super Admin inbox, ordered by document path for portable group pagination.
     * Loaded records can be sorted locally by time; never claim global latest. */
    async inbox(after?: string): Promise<Page<SupportMessage>> {
      const snapshot = await getDocsFromServer(query(
        collectionGroup(db, 'supportMessages'), orderBy(documentId()),
        ...(after ? [startAfter(after)] : []), limit(51),
      ));
      const page = cursorPage(snapshot.docs, 50, entry => decode(entry.id, entry.data()), entry => entry.ref.path);
      return { ...page, records: page.records.sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0)) };
    },
  };
}
