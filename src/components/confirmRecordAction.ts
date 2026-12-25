import { Alert, Platform } from 'react-native';

// Web's RN Alert has no action callback. A synchronous browser confirm
// preserves the user gesture; on native use the standard cancel dialog.
export function confirmRecordAction(title: string, message: string, onConfirm: () => void) {
  if (Platform.OS === 'web') {
    if (typeof globalThis.confirm === 'function' && globalThis.confirm(`${title}\n\n${message}`)) onConfirm();
    return;
  }
  Alert.alert(title, message, [
    { text: 'إلغاء', style: 'cancel' },
    { text: 'تأكيد', style: 'destructive', onPress: onConfirm },
  ]);
}
