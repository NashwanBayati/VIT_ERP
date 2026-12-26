import type { SalesCsvRange, SalesCsvResult } from './salesCsv';
// Native CSV sharing needs a separately validated server-only read and file
// exporter. Until then, the mobile website supports date-range CSV download.
export async function exportCompanySalesCsv(_companyId: string, _range: SalesCsvRange, _isActive = () => true): Promise<SalesCsvResult> {
  void _companyId; void _range; void _isActive;
  throw new Error('تنزيل ملف CSV متاح في نسخة الويب.');
}

export function downloadPreparedSalesCsv(_result: SalesCsvResult): void {
  void _result;
  throw new Error('تنزيل ملف CSV متاح في نسخة الويب.');
}
