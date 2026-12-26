export type WorkspaceTab = 'list' | 'details';
export type RecordIdentity = { id: string };
export type RecordSelection = { scope: string; id: string | null; tab: WorkspaceTab };

export function resolveSelection<T extends RecordIdentity>(
  records: readonly T[], selection: RecordSelection, scope: string,
): T | undefined {
  return selection.scope === scope && selection.id
    ? records.find((row) => row.id === selection.id)
    : undefined;
}

export function selectRecord(scope: string, id: string | null, tab: WorkspaceTab = 'list'): RecordSelection {
  return { scope, id, tab };
}

// Keep the verified saved row selected even when it sorts beyond the
// currently loaded Firestore page. Do not duplicate or replace another ID.
export function upsertVisibleRecord<T extends RecordIdentity>(records: readonly T[], saved: T): T[] {
  return records.some(row => row.id === saved.id)
    ? records.map(row => row.id === saved.id ? saved : row)
    : [saved, ...records];
}

export function draftNavigationDecision(dirty: boolean, busy: boolean): 'allow' | 'confirm' | 'block' {
  return busy ? 'block' : dirty ? 'confirm' : 'allow';
}

export function recordLayout(width: number) {
  return { compact: width < 440, wide: width >= 900 };
}

// The UI may only offer actions the repository already supports. Financial
// posting cannot be edited or physically deleted; the existing return
// transaction is explicitly separate from editing.
export function invoiceCommands(status: string | undefined, canSell: boolean, busy: boolean) {
  return {
    create: canSell && !busy,
    view: !!status && !busy,
    edit: false,
    remove: false,
    return: status === 'posted' && canSell && !busy,
    print: !!status && !busy,
  };
}

export function masterCommands(status: string | undefined, canEdit: boolean, ready: boolean, incomplete: boolean, busy: boolean) {
  const write = canEdit && ready && !busy;
  return { create: write, edit: write && !!status && !incomplete,
    deactivate: write && status === 'active' && !incomplete, view: !!status, print: !!status };
}

export function expenseCommands(selected: boolean, derivedOccurrence: boolean, canWrite: boolean, busy: boolean) {
  return { create: canWrite && !busy, view: selected, edit: selected && !derivedOccurrence && canWrite && !busy,
    remove: false, print: selected };
}

export function escapeRecordHtml(input: unknown): string {
  return String(input ?? '—').replace(/[&<>"']/g, (char) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
}

export type PrintField = { label: string; value: unknown };
export function recordPrintHtml(title: string, fields: readonly PrintField[]) {
  const escape = escapeRecordHtml;
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${escape(title)}</title>
<style>body{font-family:Arial,sans-serif;color:#14213d;padding:25px}h1{font-size:22px;border-bottom:2px solid #264a76;padding-bottom:12px}table{border-collapse:collapse;width:100%;margin-top:20px}th,td{text-align:right;border:1px solid #cdd9e7;padding:12px;overflow-wrap:anywhere;white-space:pre-wrap}th{width:35%;background:#eef3f8}@page{margin:14mm}</style></head>
<body><h1>VIT ERP | ${escape(title)}</h1><table>${fields.map(f => `<tr><th>${escape(f.label)}</th><td>${escape(f.value)}</td></tr>`).join('')}</table></body></html>`;
}
