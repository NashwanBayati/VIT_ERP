import { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import type { CameraProps } from './BarcodeCamera';
import type { IScannerControls } from '@zxing/browser';
export function BarcodeCamera({ onCode, onClose }: CameraProps) {
  const video = useRef<HTMLVideoElement>(null);
  const callback = useRef(onCode);
  useEffect(() => { callback.current = onCode; }, [onCode]);
  const [message, setMessage] = useState('وجّه الكاميرا الخلفية نحو الباركود.');
  useEffect(() => {
    let active = true;
    let locked = false;
    let stream: MediaStream | undefined;
    let controls: IScannerControls | undefined;
    const finish = (code: string) => {
      if (!active || locked) return;
      locked = true;
      controls?.stop();
      stream?.getTracks().forEach(track => track.stop());
      callback.current(code);
    };
    void (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia || !video.current) throw new Error('unavailable');
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (!active) { stream.getTracks().forEach(track => track.stop()); return; }
        // ZXing's software decoder supports retail 1D codes without relying
        // on the experimental BarcodeDetector API (not reliable in Safari).
        const { BrowserMultiFormatReader } = await import('@zxing/browser');
        if (!active) { stream.getTracks().forEach(track => track.stop()); return; }
        const reader = new BrowserMultiFormatReader();
        controls = await reader.decodeFromStream(stream, video.current!, (result) => {
          if (result) finish(result.getText());
        });
        if (!active || locked) controls.stop();
      } catch {
        stream?.getTracks().forEach(track => track.stop());
        if (active) setMessage('تعذر فتح الكاميرا. تحقق من إذنها وأعد المحاولة أو اكتب الباركود يدوياً.');
      }
    })();
    return () => { active = false; controls?.stop(); stream?.getTracks().forEach(track => track.stop()); };
  }, []);
  return <Modal visible animationType="fade" onRequestClose={onClose}>
    <View style={styles.page}>
      <Text style={styles.title}>{message}</Text>
      <video ref={video} playsInline muted autoPlay style={{ width: '100%', maxHeight: '65vh', objectFit: 'contain' }} />
      <Pressable accessibilityRole="button" onPress={onClose}><Text style={styles.title}>إلغاء المسح</Text></Pressable>
    </View>
  </Modal>;
}
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#111827', padding: 18, justifyContent: 'center', gap: 20 },
  title: { color: '#fff', fontSize: 18, fontWeight: '700', textAlign: 'center', padding: 12 },
});
