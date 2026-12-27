import { useRef, useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';

const BARCODE_TYPES = ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'qr'] as const;

export function BarcodeScannerModal({
  visible,
  onClose,
  onScanned,
}: {
  visible: boolean;
  onClose: () => void;
  onScanned: (value: string) => void;
}) {
  const [permission, requestPermission] = useCameraPermissions();
  const [manual, setManual] = useState('');
  const handledRef = useRef(false);

  const handleValue = (raw: string) => {
    if (handledRef.current || !visible) return;
    const value = raw?.trim();
    if (!value) return;
    handledRef.current = true;
    onScanned(value);
  };

  const handleScanned = (result: BarcodeScanningResult) => handleValue(result.data);
  const close = () => {
    handledRef.current = true;
    onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close}>
      <View style={styles.container}>
        {!permission ? (
          <Text style={styles.message}>جارٍ التحقق من إذن الكاميرا…</Text>
        ) : !permission.granted ? (
          <View style={styles.center}>
            <Text style={styles.message}>يحتاج VIT إذن الكاميرا لمسح الباركود.</Text>
            <Pressable accessibilityRole="button" onPress={() => void requestPermission()} style={styles.button}>
              <Text style={styles.buttonText}>السماح بالكاميرا</Text>
            </Pressable>
          </View>
        ) : (
          <>
            <CameraView
              style={styles.camera}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: [...BARCODE_TYPES] }}
              onBarcodeScanned={handleScanned}
            />
            <Text style={styles.hint}>وجّه الكاميرا نحو الباركود</Text>
          </>
        )}
        <View style={styles.manualRow}>
          <TextInput accessibilityLabel="إدخال الباركود يدوياً" value={manual} onChangeText={setManual}
            placeholder="أو اكتب الباركود يدوياً" placeholderTextColor="#718096" autoCapitalize="none" autoCorrect={false} keyboardType="default"
            style={styles.manualInput} />
          <Pressable accessibilityRole="button" style={styles.button}
            onPress={() => handleValue(manual)}>
            <Text style={styles.buttonText}>بحث</Text>
          </Pressable>
        </View>
        {Platform.OS === 'web' && <Text style={styles.webHint}>إذا لم تعمل الكاميرا في المتصفح، اكتب الباركود يدوياً.</Text>}
        <Pressable accessibilityRole="button" onPress={close} style={styles.closeButton}>
          <Text style={styles.buttonText}>إغلاق</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  camera: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 16 },
  message: { color: '#fff', fontSize: 17, textAlign: 'center' },
  hint: {
    position: 'absolute', top: 56, alignSelf: 'center', color: '#fff', fontSize: 17,
    backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20,
    overflow: 'hidden',
  },
  button: { backgroundColor: '#0645B8', paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12 },
  closeButton: {
    position: 'absolute', bottom: 40, alignSelf: 'center', backgroundColor: '#0645B8',
    paddingHorizontal: 28, paddingVertical: 12, borderRadius: 12,
  },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  manualRow: { position: 'absolute', bottom: 96, left: 16, right: 16, flexDirection: 'row', gap: 8 },
  manualInput: { flex: 1, backgroundColor: '#fff', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12, fontSize: 16 },
  webHint: { position: 'absolute', bottom: 150, alignSelf: 'center', color: '#fff', fontSize: 14,
    backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, overflow: 'hidden' },
});
