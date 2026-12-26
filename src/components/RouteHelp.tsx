import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, usePathname } from 'expo-router';
import { getRouteHelp, type RouteGuide } from './routeHelpModel';

/** Place under the shared section header. Details are read-only and optional. */
export function RouteHelp() {
  const pathname = usePathname() ?? '/';
  const { view } = useLocalSearchParams<{ view?: string }>();
  const guide = getRouteHelp(pathname, view);
  return guide ? <RouteHelpCard key={guide.id} guide={guide} /> : null;
}

// Export separately for deterministic previews with synthetic data.
export function RouteHelpCard({ guide }: { guide: RouteGuide }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        testID="route-help"
        accessibilityRole="button"
        accessibilityLabel={`طريقة الاستخدام: ${guide.title}. ${guide.summary}`}
        accessibilityHint="افتح خطوات الاستخدام مع مثال"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(true)}
        style={({ pressed }) => [styles.card, pressed && styles.pressed]}
      >
        <View style={styles.infoBadge}><Text style={styles.infoMark}>i</Text></View>
        <View style={styles.summaryWrap}>
          <Text style={styles.caption}>طريقة الاستخدام</Text>
          <Text style={styles.summary}>{guide.summary}</Text>
        </View>
        <Text style={styles.details}>شرح ›</Text>
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={styles.backdrop}>
          <View style={styles.panel} accessibilityViewIsModal>
            <View style={styles.panelHeader}>
              <Text style={styles.title} accessibilityRole="header">{guide.title}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="إغلاق شرح الاستخدام"
                style={styles.close} onPress={() => setOpen(false)}>
                <Text style={styles.closeText}>✕</Text>
              </Pressable>
            </View>
            <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator>
              <Text style={styles.intro}>{guide.summary}</Text>
              <Text style={styles.heading}>اتبع هذه الخطوات</Text>
              {guide.steps.map((step, index) => (
                <View style={styles.step} key={step}>
                  <View style={styles.stepBadge}>
                    <Text style={styles.stepNumber}>{index + 1}</Text>
                  </View>
                  <Text style={styles.stepText}>{step}</Text>
                </View>
              ))}
              <View style={styles.example}>
                <Text style={styles.exampleLabel}>مثال بسيط</Text>
                <Text style={styles.body}>{guide.example}</Text>
              </View>
              {guide.note && (
                <View style={styles.note}>
                  <Text style={styles.noteLabel}>انتبه</Text>
                  <Text style={styles.body}>{guide.note}</Text>
                </View>
              )}
              <Text style={styles.permission}>إذا كان زر الإجراء غير متاح، تحقق من صلاحيتك أو اطلب مساعدة مدير الشركة.</Text>
            </ScrollView>
            <Pressable accessibilityRole="button" style={styles.done} onPress={() => setOpen(false)}>
              <Text style={styles.doneText}>فهمت، رجّعني للعمل</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: 7,
    borderRadius: 9, borderWidth: 1, borderColor: '#C9DAF4',
    backgroundColor: '#F0F6FF', paddingVertical: 6, paddingHorizontal: 8, minHeight: 52,
  },
  pressed: { opacity: 0.8 },
  infoBadge: {
    flexShrink: 0, width: 23, height: 23, borderRadius: 12, backgroundColor: '#D9E7FF',
    justifyContent: 'center', alignItems: 'center',
  },
  infoMark: { color: '#164A9D', fontWeight: '900', fontSize: 14 },
  summaryWrap: { flex: 1, minWidth: 0 },
  caption: { color: '#214E90', fontWeight: '900', fontSize: 11, textAlign: 'right', writingDirection: 'rtl' },
  summary: { color: '#314A65', fontSize: 12, lineHeight: 18, textAlign: 'right', writingDirection: 'rtl' },
  details: { flexShrink: 0, color: '#0B3FA0', fontWeight: '900', fontSize: 12, textAlign: 'center' },
  backdrop: {
    flex: 1, backgroundColor: 'rgba(20,33,61,0.54)', justifyContent: 'center',
    alignItems: 'center', paddingHorizontal: 14, paddingVertical: 22,
  },
  panel: {
    width: '100%', maxWidth: 540, maxHeight: '94%', minHeight: 0,
    backgroundColor: '#FFFFFF', borderRadius: 18, padding: 14, gap: 10,
  },
  panelHeader: { flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  title: { flex: 1, minWidth: 0, fontSize: 19, color: '#17344F', fontWeight: '900', textAlign: 'right', writingDirection: 'rtl' },
  close: {
    width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#EEF2F8',
  },
  closeText: { color: '#43516A', fontSize: 16, fontWeight: '800' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { gap: 11, paddingBottom: 8 },
  intro: { color: '#43516A', fontSize: 14, lineHeight: 22, textAlign: 'right', writingDirection: 'rtl' },
  heading: { color: '#17344F', fontWeight: '900', textAlign: 'right', fontSize: 15, writingDirection: 'rtl' },
  step: { flexDirection: 'row-reverse', gap: 10, alignItems: 'flex-start' },
  stepBadge: {
    width: 27, height: 27, borderRadius: 14, backgroundColor: '#E8F0FF',
    flexShrink: 0, alignItems: 'center', justifyContent: 'center',
  },
  stepNumber: { color: '#164A9D', fontWeight: '900' },
  stepText: { flex: 1, color: '#263853', fontSize: 14, lineHeight: 22, textAlign: 'right', writingDirection: 'rtl' },
  example: { backgroundColor: '#E5F8F0', borderRadius: 12, padding: 10, gap: 4 },
  exampleLabel: { color: '#116947', fontWeight: '900', fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  note: { backgroundColor: '#FFF6E5', borderRadius: 12, padding: 10, gap: 4 },
  noteLabel: { color: '#95611C', fontWeight: '900', fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  body: { color: '#314A54', fontSize: 13, lineHeight: 21, textAlign: 'right', writingDirection: 'rtl' },
  permission: { color: '#43516A', fontSize: 11, lineHeight: 19, textAlign: 'right', writingDirection: 'rtl' },
  done: {
    minHeight: 46, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12,
    backgroundColor: '#246BFD', alignItems: 'center', justifyContent: 'center',
  },
  doneText: { color: '#FFFFFF', fontWeight: '900', fontSize: 15, textAlign: 'center', writingDirection: 'rtl' },
});
