import { useRef } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
export type CameraProps = { onCode: (code: string) => void; onClose: () => void };
export function BarcodeCamera({ onCode, onClose }: CameraProps) {
  const [permission, request] = useCameraPermissions();
  const locked = useRef(false);
  return <Modal visible animationType="slide" onRequestClose={onClose}>
    <View style={styles.page}>
      <Text style={styles.title}>امسح باركود المنتج</Text>
      {permission?.granted ? <CameraView style={styles.camera} facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'itf14', 'datamatrix', 'qr'] }}
        onBarcodeScanned={({ data }) => { if (!locked.current) { locked.current = true; onCode(data); } }} />
        : <View style={styles.permission}>
          <Text style={styles.text}>اسمح بالكاميرا لقراءة الباركود فقط. يمكنك دائماً إدخال الرمز يدوياً.</Text>
          {permission?.canAskAgain !== false && <Pressable onPress={() => void request()}><Text style={styles.title}>السماح بالكاميرا</Text></Pressable>}
          {permission?.canAskAgain === false && <Text style={styles.text}>يمكنك تفعيل إذن الكاميرا من إعدادات الجهاز.</Text>}
        </View>}
      <Pressable accessibilityRole="button" onPress={onClose}><Text style={styles.title}>إلغاء المسح</Text></Pressable>
    </View>
  </Modal>;
}
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#111827', padding: 18, justifyContent: 'center', gap: 20 },
  title: { color: '#fff', fontSize: 20, fontWeight: '700', textAlign: 'center', padding: 12 },
  camera: { height: '65%', width: '100%', borderRadius: 12, overflow: 'hidden' },
  permission: { gap: 12, padding: 12 }, text: { color: '#fff', textAlign: 'center' },
});
