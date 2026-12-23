export type PermissionKey =
  | 'dashboard' | 'sales' | 'products' | 'inventory'
  | 'customers' | 'suppliers' | 'expenses';

export type Permissions = Record<PermissionKey, boolean>;

export const PERMISSION_LABELS: { key: PermissionKey; label: string; caption: string }[] = [
  { key: 'dashboard', label: 'الـDashboard', caption: 'ملخص اليوم والشهر والسنة' },
  { key: 'sales', label: 'المبيعات', caption: 'فواتير البيع والدفعات' },
  { key: 'products', label: 'المنتجات', caption: 'عرض المنتجات وإضافتها وتعديلها' },
  { key: 'inventory', label: 'المخزون والمستودعات', caption: 'المخازن وإدخال الكميات' },
  { key: 'customers', label: 'العملاء', caption: 'عرض العملاء وإضافتهم وتعديلهم' },
  { key: 'suppliers', label: 'الموردون', caption: 'عرض الموردين وإضافتهم وتعديلهم' },
  { key: 'expenses', label: 'المصروفات', caption: 'تسجيل الإيجار والكهرباء والماء وغيرها' },
];

export const ALL_PERMISSIONS: Permissions = {
  dashboard: true, sales: true, products: true, inventory: true,
  customers: true, suppliers: true, expenses: true,
};

export const NO_PERMISSIONS: Permissions = {
  dashboard: false, sales: false, products: false, inventory: false,
  customers: false, suppliers: false, expenses: false,
};

export type MemberRole = 'owner' | 'admin' | 'sales' | 'warehouse' | 'accounting';

// Legacy members (created before checkbox permissions) keep working by role.
const LEGACY: Record<string, PermissionKey[]> = {
  sales: ['dashboard', 'sales', 'products', 'inventory', 'customers'],
  warehouse: ['inventory', 'products'],
  accounting: ['dashboard', 'sales', 'expenses'],
};

export function normalizePermissions(
  role: string | undefined,
  raw: unknown,
): Permissions {
  if (role === 'owner' || role === 'admin') return { ...ALL_PERMISSIONS };
  const result = { ...NO_PERMISSIONS };
  if (raw && typeof raw === 'object') {
    for (const { key } of PERMISSION_LABELS) {
      result[key] = (raw as Record<string, unknown>)[key] === true;
    }
    if ((raw as Record<string, unknown>).warehouses === true) result.inventory = true;
    return result;
  }
  for (const key of LEGACY[role ?? ''] ?? []) result[key] = true;
  return result;
}

export function isAdminRole(role: string | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

// Stored role for a worker, derived from the granted permissions so the
// existing role-based screens keep a sensible label.
export function roleForPermissions(permissions: Permissions): Exclude<MemberRole, 'owner' | 'admin'> {
  if (permissions.sales) return 'sales';
  if (permissions.inventory) return 'warehouse';
  if (permissions.expenses) return 'accounting';
  return 'sales';
}

export const ROLE_LABELS: Record<string, string> = {
  owner: 'صاحب المحل',
  admin: 'مدير',
  sales: 'عامل مبيعات',
  warehouse: 'عامل مخزن',
  accounting: 'محاسبة',
};
