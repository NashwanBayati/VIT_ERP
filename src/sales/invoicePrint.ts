import { Linking, Platform } from 'react-native';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import {
  invoicePaperProfile, invoiceShareText, invoiceWhatsAppNumber, isTemporaryInvoice,
  linkedCreditNote, renderInvoiceHtml, type InvoiceDocumentKind, type InvoiceDocumentRecord,
  type InvoicePaper, type InvoiceSellerIdentity,
} from './invoiceDocument';

// Native Expo print renders HTML using the requested page dimensions in points.
// Real paper selection still depends on the system print service/printer driver.
function printOptions(invoice: InvoiceDocumentRecord, paper: InvoicePaper, seller?: InvoiceSellerIdentity, kind: InvoiceDocumentKind = 'sale') {
  const profile = invoicePaperProfile(paper, invoice);
  return {
    html: renderInvoiceHtml(invoice, paper, seller, kind),
    width: profile.widthPt,
    height: profile.heightPt,
    // CSS @page controls the content margins; avoid adding another set on iOS.
    ...(Platform.OS === 'ios' ? { margins: { top: 0, bottom: 0, left: 0, right: 0 } } : {}),
  };
}

export async function printInvoice(invoice: InvoiceDocumentRecord, paper: InvoicePaper = 'a4', seller?: InvoiceSellerIdentity, kind: InvoiceDocumentKind = 'sale'): Promise<void> {
  if (Platform.OS !== 'web') {
    await Print.printAsync(printOptions(invoice, paper, seller, kind));
    return;
  }
  // Open from a button gesture, no network/await before window.open. The user
  // previews the correct paper and explicitly opens the printer/PDF dialog.
  const html = renderInvoiceHtml(invoice, paper, seller, kind, true);
  const popup = globalThis.open('', '_blank');
  if (!popup) throw new Error('تعذر فتح نافذة المعاينة. اسمح بالنوافذ المنبثقة ثم أعد المحاولة.');
  popup.opener = null;
  popup.document.open();
  popup.document.write(html);
  popup.document.close();
  const button = popup.document.getElementById('vit-print-button');
  if (!button) { popup.close(); throw new Error('تعذر إعداد معاينة الفاتورة.'); }
  button.addEventListener('click', () => { popup.focus(); popup.print(); });
  popup.focus();
}

export async function shareInvoicePdf(invoice: InvoiceDocumentRecord, seller?: InvoiceSellerIdentity, kind: InvoiceDocumentKind = 'sale'): Promise<void> {
  if (isTemporaryInvoice(invoice)) throw new Error('المستند مؤقت، لا يمكن مشاركته كفاتورة نهائية.');
  if (Platform.OS === 'web') {
    // Browsers expose reliable PDF saving via their print dialog, not the native
    // cache-file APIs. The preview gives the user clear Save as PDF guidance.
    return printInvoice(invoice, 'a4', seller, kind);
  }
  if (!(await Sharing.isAvailableAsync())) throw new Error('المشاركة غير متاحة على هذا الجهاز.');
  const { uri } = await Print.printToFileAsync(printOptions(invoice, 'a4', seller, kind));
  await Sharing.shareAsync(uri, {
    mimeType: 'application/pdf', UTI: 'com.adobe.pdf',
    dialogTitle: kind === 'credit' ? `إشعار ${linkedCreditNote(invoice)?.creditNumber ?? ''}` : `فاتورة ${invoice.invoiceNumber}`,
  });
}

export async function sendInvoiceWhatsApp(invoice: InvoiceDocumentRecord, seller?: InvoiceSellerIdentity): Promise<void> {
  const phone = invoiceWhatsAppNumber(invoice.customerPhone);
  const text = encodeURIComponent(invoiceShareText(invoice, seller));
  // Opening WhatsApp only drafts a message. The user must choose/send it.
  // Ambiguous local numbers never get an invented country code/recipient.
  const url = phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`;
  await Linking.openURL(url);
}
