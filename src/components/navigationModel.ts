import type { Permissions } from '../company/permissions';

// Must match firestore.rules canReadSales: customer permission alone does not grant invoice/debt reads.
export function canReadSalesWorkspace(permissions: Permissions): boolean {
  return permissions.sales || permissions.dashboard;
}

export function sectionForPath(path: string, view?: string): string {
  const pathname = path.replace(/\/+$/, '') || '/';
  if (pathname === '/') return 'home';
  if (pathname === '/sales') return view === 'stock' ? 'inventory' : 'sales';
  if (pathname === '/master-data/products') return 'products';
  if (['/master-data/warehouses','/stock-operations','/inventory-movements'].includes(pathname)) return 'inventory';
  if (pathname === '/tender-report') return 'tender-report';
  if (pathname === '/master-data/customers') return 'customers';
  if (pathname === '/master-data/suppliers') return 'suppliers';
  if (pathname === '/super-admin') return 'superAdmin';
  if (['/procurement', '/expenses', '/debts', '/workers', '/profile', '/support'].includes(pathname)) return pathname.slice(1);
  return '';
}

export function activeMenuChild(href: string, actionNew: boolean | undefined, pathname: string, view?: string, action?: string): boolean {
  const [target, search = ''] = href.split('?');
  const params = new URLSearchParams(search);
  if (pathname.replace(/\/+$/, '') !== target.replace(/\/+$/, '')) return false;
  if (target === '/sales') return (params.get('view') ?? 'invoices') === (view ?? 'invoices');
  return actionNew ? action === 'new' : action !== 'new';
}

export function firstPermittedRoute(p: Permissions): string {
  return p.dashboard ? '/' : p.sales ? '/sales?view=invoices'
    : p.inventory ? '/sales?view=stock' : p.products ? '/master-data/products'
    : p.customers ? '/master-data/customers' : p.suppliers ? '/master-data/suppliers'
    : p.expenses ? '/expenses' : '/support';
}

export function connectionPresentation(online: boolean | null, canCheckQueue: boolean, pendingSample: number | null) {
  if (online === false) return { warning: true, text: 'لا يوجد اتصال بالإنترنت — قد تكون البيانات غير محدثة. تحقق من حالة كل عملية قبل الاعتماد عليها.' };
  if (canCheckQueue && pendingSample !== null && pendingSample > 0) return { warning: true, text: 'توجد فواتير معلقة أو متعارضة في القائمة المحمّلة. راجع حالة الترحيل قبل الاعتماد عليها.' };
  if (online === null && pendingSample === null) return { warning: true, text: 'لم تُتحقق حالة الاتصال بالبيانات.' };
  return { warning: canCheckQueue && pendingSample === null, text: canCheckQueue && pendingSample === null
    ? 'الشبكة متاحة — لم تُتحقق حالة الفواتير المعلقة.' : 'الشبكة متاحة — تحقق من حالة حفظ كل عملية.' };
}
