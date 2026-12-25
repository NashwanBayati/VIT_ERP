import type { PermissionKey } from '../company/permissions';
import type { IconName } from './components';

export type MenuChild = {
  id: string;
  label: string;
  href: string;
  icon: IconName;
  actionNew?: boolean;
};

export type MenuSection = {
  id: string;
  label: string;
  icon: IconName;
  href?: string;
  children?: MenuChild[];
  permission?: PermissionKey | PermissionKey[];
  adminOnly?: boolean;
  superOnly?: boolean;
};

/**
 * Unified ERP tree. Every entry routes to a real existing screen:
 * - الدفعات/الأرصدة/الحركات/الأرباح/التقارير لا شاشات مستقلة لها بعد،
 *   فتوجَّه لأقرب شاشة حقيقية تعرض تلك البيانات (الفواتير والدفعات،
 *   إدخال/عرض المخزون داخل المبيعات، لوحة التحكم للتقارير والأرباح).
 * - الصلاحيات داخل شاشة العمال، والإعدادات داخل ملف الشركة.
 */
export const MENU_SECTIONS: MenuSection[] = [
  {
    id: 'home', permission: 'dashboard', label: 'الرئيسية', icon: 'home',
    children: [{ id: 'dashboard', label: 'لوحة التحكم', href: '/', icon: 'view-dashboard' }],
  },
  {
    id: 'master', label: 'البيانات الأساسية', icon: 'database',
    children: [
      { id: 'products', label: 'المنتجات', href: '/master-data/products', icon: 'package-variant-closed' },
      { id: 'customers', label: 'العملاء', href: '/master-data/customers', icon: 'account-group' },
      { id: 'suppliers', label: 'الموردون', href: '/master-data/suppliers', icon: 'truck-delivery' },
      { id: 'warehouses', label: 'المخازن', href: '/master-data/warehouses', icon: 'warehouse' },
    ],
  },
  {
    id: 'sales', permission: 'sales', label: 'المبيعات', icon: 'receipt-text',
    children: [
      { id: 'sale-new', label: 'فاتورة جديدة', href: '/sales?view=new', icon: 'file-plus' },
      { id: 'sale-invoices', label: 'الفواتير', href: '/sales?view=invoices', icon: 'file-document-multiple' },
      { id: 'sale-payments', label: 'الدفعات', href: '/sales?view=invoices', icon: 'cash-multiple' },
    ],
  },
  {
    id: 'inventory', permission: 'inventory', label: 'المخزون', icon: 'warehouse',
    children: [
      { id: 'stock-balances', label: 'أرصدة المخزون', href: '/sales?view=stock', icon: 'clipboard-list' },
      { id: 'stock-entry', label: 'إدخال الكميات', href: '/sales?view=stock', icon: 'package-down' },
      { id: 'stock-movements', label: 'حركات المخزون', href: '/sales?view=invoices', icon: 'swap-horizontal' },
    ],
  },
  {
    id: 'finance', label: 'المالية', icon: 'cash-register',
    children: [
      { id: 'debts', label: 'ديون العملاء', href: '/debts', icon: 'hand-coin' },
      { id: 'expenses', label: 'المصروفات', href: '/expenses', icon: 'cash-minus' },
      { id: 'profits', label: 'الأرباح', href: '/', icon: 'chart-line' },
    ],
  },
  {
    id: 'reports', permission: 'dashboard', label: 'التقارير', icon: 'chart-bar',
    children: [
      { id: 'report-sales', label: 'تقارير المبيعات', href: '/sales?view=invoices', icon: 'chart-bar' },
      { id: 'report-stock', label: 'تقارير المخزون', href: '/sales?view=stock', icon: 'clipboard-list' },
      { id: 'report-finance', label: 'تقارير المالية', href: '/', icon: 'chart-line' },
    ],
  },
  {
    id: 'admin', label: 'الإدارة', icon: 'cog',
    children: [
      { id: 'workers', label: 'العمال', href: '/workers', icon: 'account-hard-hat' },
      { id: 'permissions', label: 'الصلاحيات', href: '/workers', icon: 'shield-account' },
      { id: 'company', label: 'بيانات الشركة', href: '/profile', icon: 'office-building' },
      { id: 'settings', label: 'الإعدادات', href: '/profile', icon: 'cog' },
    ],
  },
  {
    id: 'superAdmin', label: 'Super Admin — التراخيص', icon: 'crown', superOnly: true,
    children: [
      { id: 'super-admin', label: 'الشركات والتراخيص والأسعار', href: '/super-admin', icon: 'crown' },
    ],
  },
  {
    id: 'support', label: 'الدعم الفني', icon: 'lifebuoy',
    children: [{ id: 'support', label: 'رسائل الدعم', href: '/support', icon: 'message-question' }],
  },
];

/** Permission needed per master-data child; other children inherit section permission. */
export const CHILD_PERMISSIONS: Record<string, PermissionKey | PermissionKey[]> = {
  products: 'products',
  customers: 'customers',
  suppliers: 'suppliers',
  warehouses: 'inventory',
  debts: ['sales', 'customers'],
  expenses: 'expenses',
};
export const ADMIN_CHILDREN = new Set(['workers', 'permissions', 'company', 'settings']);

export function sectionForPath(pathname: string): string {
  if (pathname === '/' || pathname === '') return 'home';
  if (pathname.startsWith('/master-data')) return 'master';
  if (pathname.startsWith('/sales')) return 'sales';
  if (pathname.startsWith('/debts') || pathname.startsWith('/expenses')) return 'finance';
  if (pathname.startsWith('/workers') || pathname.startsWith('/profile')) return 'admin';
  if (pathname.startsWith('/super-admin')) return 'superAdmin';
  if (pathname.startsWith('/support')) return 'support';
  return 'home';
}

export function breadcrumbForPath(pathname: string): string[] {
  const section = MENU_SECTIONS.find((s) => s.id === sectionForPath(pathname));
  if (!section) return ['الرئيسية'];
  const child = section.children?.find((c) => c.href.split('?')[0] === pathname)
    ?? MENU_SECTIONS.flatMap((s) => s.children ?? [])
      .find((c) => c.href.split('?')[0] === pathname);
  const parts = [section.label];
  if (child && child.label !== section.label) parts.push(child.label);
  return parts;
}
