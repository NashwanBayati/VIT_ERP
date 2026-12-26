import { Pressable, StyleSheet, Text, View } from 'react-native';
import { pageCaption } from './listPagination';
export function PageContinuation({ shown, loaded, hasMore, searching = false, busy = false, onMore }: {
  shown: number; loaded: number; hasMore: boolean; searching?: boolean; busy?: boolean; onMore: () => void;
}) {
  return <View style={styles.group}>
    <Text accessibilityLiveRegion="polite" style={styles.caption}>{pageCaption(shown, loaded, hasMore, searching)}</Text>
    {hasMore && <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy }} disabled={busy}
      onPress={onMore} style={[styles.button, busy && styles.disabled]}>
      <Text style={styles.label}>{busy ? 'جارٍ التحميل…' : searching ? 'تابع البحث في الصفحة التالية' : 'تحميل المزيد'}</Text>
    </Pressable>}
  </View>;
}
const styles = StyleSheet.create({ group: { gap: 8, marginVertical: 10 }, caption: { textAlign: 'right', color: '#526579', fontSize: 13 },
  button: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#C9D7E6', borderRadius: 8, backgroundColor: '#FFF' },
  label: { fontWeight: '700', color: '#165BC4', fontSize: 14 }, disabled: { opacity: .5 } });
