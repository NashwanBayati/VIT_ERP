import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Stack, type ErrorBoundaryProps } from 'expo-router';
import App from '../../App';
import { BottomNav } from '../components/BottomNav';

export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  return (
    <View style={styles.errorWrap}>
      <Text style={styles.errorTitle}>حدث خطأ في تشغيل VIT</Text>
      <Text style={styles.errorText}>{error.message}</Text>
      <Text style={styles.errorStack}>{error.stack ?? ''}</Text>
      <Pressable accessibilityRole="button" onPress={retry} style={styles.retry}>
        <Text style={styles.retryText}>إعادة المحاولة</Text>
      </Pressable>
    </View>
  );
}

export default function RootLayout() {
  return (
    <App>
      <View style={{ flex: 1, height: '100%' }}>
        <View style={{ flex: 1, minHeight: 0 }}>
          <Stack screenOptions={{ headerShown: false }} />
        </View>
        <BottomNav />
      </View>
    </App>
  );
}

const styles = StyleSheet.create({
  errorWrap: {
    flex: 1, backgroundColor: '#EEF2F8', alignItems: 'center',
    justifyContent: 'center', padding: 24, gap: 14,
  },
  errorTitle: { color: '#B3261E', fontSize: 22, fontWeight: '900', textAlign: 'center' },
  errorText: { color: '#43516A', fontSize: 14, textAlign: 'center' },
  errorStack: { color: '#718096', fontSize: 10, textAlign: 'left' },
  retry: { backgroundColor: '#246BFD', borderRadius: 12, paddingHorizontal: 22, paddingVertical: 13 },
  retryText: { color: '#FFFFFF', fontWeight: '900' },
});
