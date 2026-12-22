import type { Timestamp } from 'firebase/firestore';

export type UserRole = 'owner' | 'admin' | 'sales' | 'warehouse' | 'accounting';
export type RecordStatus = 'active' | 'inactive';
export type SaleStatus = 'draft' | 'posted' | 'cancelled';
export type PaymentMethod = 'cash' | 'bank' | 'card' | 'credit';
export type InventoryMovementType =
  | 'purchase'
  | 'sale'
  | 'adjustment'
  | 'transfer_in'
  | 'transfer_out'
  | 'return';

export interface Company {
  name: string;
  logoUrl?: string;
  country: 'IQ';
  currency: 'IQD';
  ownerId: string;
  licenseLimit: number;
  licensesUsed: number;
  status: RecordStatus;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface CompanyLicense {
  licenseLimit: number;
  licensesUsed: number;
  status: 'active' | 'suspended';
  expiresAt?: Timestamp;
}

export type PermissionKey =
  | 'dashboard' | 'sales' | 'products' | 'inventory'
  | 'customers' | 'suppliers' | 'expenses';
export type Permissions = Record<PermissionKey, boolean>;

export interface CompanyInvitation {
  displayName: string;
  workerId: string;
  role: Exclude<UserRole, 'owner'>;
  permissions: Permissions;
  status: 'pending' | 'accepted' | 'expired' | 'cancelled';
  createdBy: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  expiresAt: Timestamp;
  acceptedBy?: string;
  acceptedAt?: Timestamp;
}

/** Private company data; only owner/admin may read it (companies/{id}/private/profile). */
export interface CompanyPrivateProfile {
  phone: string;
  email: string;
  address: string;
  updatedAt: Timestamp;
}

export interface CompanyMember {
  email?: string;
  workerId?: string;
  phoneNumber?: string;
  displayName: string;
  role: UserRole;
  permissions?: Permissions;
  invitationId?: string;
  status: RecordStatus;
  mustChangePassword?: boolean;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface Warehouse {
  name: string;
  code: string;
  status: RecordStatus;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

// A balance belongs to one product in one warehouse; posting is not implemented yet.
export interface WarehouseStock {
  productId: string;
  warehouseId: string;
  quantity: number;
  updatedAt: Timestamp;
}

export interface Category {
  name: string;
  status: RecordStatus;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface Product {
  name: string;
  sku: string;
  barcode?: string;
  categoryId?: string;
  unit: string;
  purchasePrice: number;
  salePrice: number;
  minimumStock: number;
  status: RecordStatus;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface Customer {
  name: string;
  phoneNumber?: string;
  address?: string;
  email?: string;
  businessName?: string;
  customerCategory?: string;
  notes?: string;
  createdBy?: string;
  updatedBy?: string;
  openingBalance?: number;
  creditLimit?: number;
  status: RecordStatus;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface Supplier {
  name: string;
  phoneNumber?: string;
  address?: string;
  openingBalance?: number;
  status: RecordStatus;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface TransactionItem {
  productId: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  total: number;
}

export interface Sale {
  invoiceNumber: string;
  customerId?: string;
  warehouseId: string;
  status: SaleStatus;
  items: TransactionItem[];
  subtotal: number;
  discount: number;
  total: number;
  paidAmount: number;
  remainingAmount: number;
  createdBy: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface Purchase {
  invoiceNumber: string;
  supplierId?: string;
  warehouseId: string;
  status: SaleStatus;
  items: TransactionItem[];
  subtotal: number;
  discount: number;
  total: number;
  paidAmount: number;
  remainingAmount: number;
  createdBy: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface InventoryMovement {
  productId: string;
  warehouseId: string;
  type: InventoryMovementType;
  quantity: number;
  referenceId?: string;
  referenceType?: 'sale' | 'purchase' | 'adjustment' | 'transfer';
  note?: string;
  createdBy: string;
  createdAt: Timestamp;
}

export interface Payment {
  direction: 'customer' | 'supplier';
  partyId: string;
  referenceId?: string;
  amount: number;
  method: PaymentMethod;
  note?: string;
  createdBy: string;
  createdAt: Timestamp;
}
