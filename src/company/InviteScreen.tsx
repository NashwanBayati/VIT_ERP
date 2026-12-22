import { Pressable, SafeAreaView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useCompanySession } from '../session/CompanySession';

export function InviteScreen() {
  const session = useCompanySession();
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.card}>
        <Text style={styles.logo}>VIT</Text>
        <Text style={styles.title}>تم ربط حسابك بالمحل ✓</Text>
        <Text style={styles.caption}>
          {session.displayName ? `مرحباً ${session.displayName}. ` : ''}
          من الآن تدخل بـID العامل وكلمة مرورك فقط، وترى الأقسام التي سمح بها صاحب المحل.
        </Text>
        <Pressable accessibilityRole="button" style={styles.primary}
          onPress={() => router.replace('/')}>
          <Text style={styles.primaryText}>الذهاب إلى الرئيسية</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F6F8FC', alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 24, padding: 24, width: '100%', maxWidth: 520 },
  logo: { color: '#246BFD', fontSize: 36, fontWeight: '900', textAlign: 'center' },
  title: { color: '#14213D', fontSize: 22, fontWeight: '900', textAlign: 'center', marginTop: 14 },
  caption: { color: '#4A5568', textAlign: 'center', lineHeight: 23, marginTop: 10 },
  primary: { backgroundColor: '#246BFD', borderRadius: 13, padding: 15, alignItems: 'center', marginTop: 20 },
  primaryText: { color: '#FFFFFF', fontWeight: '900', fontSize: 16 },
});
