import { doc, serverTimestamp, writeBatch, type Firestore } from '@react-native-firebase/firestore';

const demoData = {
  warehouses: [
    { id: 'warehouse-main', name: 'Hauptlager', code: 'MAIN' },
    { id: 'warehouse-shop', name: 'Filiallager', code: 'SHOP' },
  ],
  categories: [
    { id: 'cat-beverages', name: 'Getränke' },
    { id: 'cat-food', name: 'Lebensmittel' },
    { id: 'cat-household', name: 'Haushalt' },
  ],
  products: [
    { id: 'prod-water', name: 'Wasser 500ml', sku: 'BEV-001', categoryId: 'cat-beverages', salePrice: 500 },
    { id: 'prod-juice', name: 'Orangensaft 1L', sku: 'BEV-002', categoryId: 'cat-beverages', salePrice: 1500 },
    { id: 'prod-rice', name: 'Reis 5kg', sku: 'FOOD-001', categoryId: 'cat-food', salePrice: 9000 },
    { id: 'prod-sugar', name: 'Zucker 1kg', sku: 'FOOD-002', categoryId: 'cat-food', salePrice: 2000 },
    { id: 'prod-soap', name: 'Handseife', sku: 'HOME-001', categoryId: 'cat-household', salePrice: 2500 },
  ],
  customers: [
    { id: 'customer-noor', name: 'متجر النور', phoneNumber: '07700000001' },
    { id: 'customer-rafidain', name: 'شركة الرافدين', phoneNumber: '07700000002' },
    { id: 'customer-madina', name: 'سوق المدينة', phoneNumber: '07700000003' },
  ],
  suppliers: [
    { id: 'supplier-baghdad', name: 'مجهز بغداد', phoneNumber: '07800000001' },
    { id: 'supplier-basra', name: 'مجهز البصرة', phoneNumber: '07800000002' },
  ],
  sales: [{ id: 'sale-1048', invoiceNumber: '1048', customerId: 'customer-noor', warehouseId: 'warehouse-main', total: 125000 }],
  purchases: [{ id: 'purchase-2048', invoiceNumber: '2048', supplierId: 'supplier-baghdad', warehouseId: 'warehouse-main', total: 95000 }],
  inventoryMovements: [
    { id: 'movement-opening-water', productId: 'prod-water', warehouseId: 'warehouse-main', quantity: 240, type: 'adjustment' },
    { id: 'movement-opening-rice', productId: 'prod-rice', warehouseId: 'warehouse-main', quantity: 40, type: 'adjustment' },
  ],
  payments: [{ id: 'payment-1048', direction: 'customer', partyId: 'customer-noor', amount: 125000, method: 'cash' }],
} as const;

export async function seedDemoData(
  _db: Firestore,
  companyId: string,
  createdBy: string,
): Promise<number> {
  const batch = writeBatch(_db);
  let count = 0;
  const timestamp = serverTimestamp();

  const addCollection = <T extends { id: string }>(
    collectionName: string,
    records: readonly T[],
  ) => {
    records.forEach(({ id, ...record }) => {
      batch.set(doc(_db, `companies/${companyId}/${collectionName}/${id}`), {
        ...record,
        status: 'active',
        createdBy,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      count += 1;
    });
  };

  addCollection('warehouses', demoData.warehouses);
  addCollection('categories', demoData.categories);
  addCollection('products', demoData.products);
  addCollection('customers', demoData.customers);
  addCollection('suppliers', demoData.suppliers);
  addCollection('sales', demoData.sales);
  addCollection('purchases', demoData.purchases);
  addCollection('inventoryMovements', demoData.inventoryMovements);
  addCollection('payments', demoData.payments);

  await batch.commit();
  return count;
}
