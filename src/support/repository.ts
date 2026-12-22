import { getFirebaseDb } from '../firebase';
import {
  collection, collectionGroup, doc, getDocsFromServer, limit, orderBy, query,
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

export function supportRepository() {
  const db = getFirebaseDb();
  return {
    async list(companyId: string): Promise<SupportMessage[]> {
      const snapshot = await getDocsFromServer(query(
        collection(db, 'companies', companyId, 'supportMessages'),
        orderBy('createdAt', 'asc'), limit(200),
      ));
      return snapshot.docs.map((entry) => decode(entry.id, entry.data()));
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

    /** Super Admin inbox: latest support messages across all companies. */
    async inbox(): Promise<SupportMessage[]> {
      // No orderBy: a collectionGroup orderBy needs a composite index that
      // may not exist, which silently emptied the inbox. Sort client-side.
      const snapshot = await getDocsFromServer(query(
        collectionGroup(db, 'supportMessages'), limit(500),
      ));
      return snapshot.docs.map((entry) => decode(entry.id, entry.data()))
        .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
    },
  };
}
