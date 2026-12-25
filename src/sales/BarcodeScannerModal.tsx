import { useRef } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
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
  const handledRef = useRef(false);

  const handleScanned = (result: BarcodeScanningResult) => {
    if (handledRef.current) return;
    const value = result.data?.trim();
    if (!value) return;
    handledRef.current = true;
    onScanned(value);
  };

  const close = () => {
    handledRef.current = false;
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
});
