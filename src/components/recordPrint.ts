import { Alert, Platform } from 'react-native';
import * as Print from 'expo-print';
import { recordPrintHtml, type PrintField } from './recordWorkspaceModel';

// Print only the selected company's selected record, never the surrounding
// app, search results, or editable form. All values are escaped.
export async function printRecord(title: string, fields: readonly PrintField[]): Promise<void> {
  const html = recordPrintHtml(title, fields);
  try {
    if (Platform.OS !== 'web') {
      await Print.printAsync({ html });
      return;
    }
    const popup = globalThis.open('', '_blank');
    if (!popup) throw new Error('Popup unavailable');
    popup.document.open();
    popup.document.write(html.replace('</body>', '<script>window.onload=function(){window.focus();window.print();};</script></body>'));
    popup.document.close();
  } catch {
    Alert.alert('الطباعة', 'تعذر فتح طباعة السجل. تحقق من الطابعة أو السماح بالنوافذ المنبثقة.');
  }
}
