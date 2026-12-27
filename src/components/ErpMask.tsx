import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { ErpIcon, type ErpIconName } from './ErpIcon';
import { recordLayout } from './recordWorkspaceModel';
import { requestWorkspaceNavigation } from './useWorkspaceDraftGuard';
import { RouteHelp } from './RouteHelp';
import { SetupResumeLink } from '../onboarding/FirstRunOnboarding';
import { dismissEditingKeyboard, useCompactKeyboard } from './KeyboardViewport';

// APplus-style unified data mask: every section shares the same clean
// structure and a compact labeled toolbar (جديد، حفظ، تعديل، حذف، بحث، طباعة),
// plus direct record navigation (الأول/السابق/التالي/الأخير + الموضع + ID).

export type ErpAction = {
  key: 'new' | 'save' | 'view' | 'edit' | 'delete' | 'return' | 'search' | 'print';
  label?: string;
  onPress?: () => void;
  disabled?: boolean;
};

const ACTION_META: Record<ErpAction['key'], { icon: ErpIconName; label: string }> = {
  new: { icon: 'plus', label: 'جديد' },
  save: { icon: 'save', label: 'حفظ' },
  view: { icon: 'eye', label: 'عرض' },
  edit: { icon: 'edit', label: 'تعديل' },
  delete: { icon: 'delete', label: 'حذف' },
  return: { icon: 'previous', label: 'إرجاع' },
  search: { icon: 'search', label: 'بحث' },
  print: { icon: 'print', label: 'طباعة' },
};

export function ErpToolbar({ actions }: { actions: ErpAction[] }) {
  const { width } = useWindowDimensions();
  const { wide } = recordLayout(width);
  return (
    <View style={styles.toolbar} accessibilityLabel="شريط أدوات موحد">
      {actions.map((action) => {
        const meta = ACTION_META[action.key];
        const disabled = action.disabled || !action.onPress;
        const color = action.key === 'save' || action.key === 'view' ? '#FFFFFF'
          : (action.key === 'delete' || action.key === 'return') ? '#B3261E' : '#283B55';
        return (
          <Pressable
            key={action.key}
            accessibilityRole="button"
            accessibilityLabel={action.label ?? meta.label}
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={action.onPress}
            style={({ pressed }) => [
              styles.toolButton,
              wide && styles.toolButtonWide,
              (action.key === 'save' || action.key === 'view') && styles.toolSave,
              (action.key === 'delete' || action.key === 'return') && styles.toolDelete,
              pressed && styles.pressed,
              disabled && styles.disabled,
            ]}
          >
            <ErpIcon name={meta.icon} color={color} size={18} />
            <Text numberOfLines={2} style={[styles.toolLabel, { color }]}>{action.label ?? meta.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function ErpRecordNav({
  index, total, recordId, onPrev, onNext, onFirst, onLast, hasMore = false,
}: {
  index: number;
  total: number;
  recordId?: string;
  onPrev?: () => void;
  onNext?: () => void;
  onFirst?: () => void;
  onLast?: () => void;
  hasMore?: boolean;
}) {
  const canPrev = index > 0 && !!onPrev;
  const canNext = (index < total - 1 || hasMore) && !!onNext;
  const canFirst = index > 0 && !!onFirst;
  const canLast = index < total - 1 && !!onLast;
  const buttons = [
    { key: 'first', icon: 'first' as const, label: 'السجل الأول', enabled: canFirst, onPress: onFirst },
    { key: 'prev', icon: 'previous' as const, label: 'السجل السابق', enabled: canPrev, onPress: onPrev },
    { key: 'next', icon: 'next' as const, label: 'السجل التالي', enabled: canNext, onPress: onNext },
    { key: 'last', icon: 'last' as const, label: 'السجل الأخير', enabled: canLast, onPress: onLast },
  ];
  return (
    <View style={styles.recordNav} accessibilityLabel="تنقل بين السجلات">
      {buttons.slice(0, 2).map((button) => (
        <Pressable
          key={button.key}
          accessibilityRole="button" accessibilityLabel={button.label}
          accessibilityState={{ disabled: !button.enabled }} disabled={!button.enabled}
          onPress={button.onPress}
          style={[styles.navButton, !button.enabled && styles.disabled]}
        >
          <ErpIcon name={button.icon} size={18} color={button.key === 'next' ? '#FFFFFF' : '#283B55'} />
        </Pressable>
      ))}
      <View style={styles.navMiddle}>
        <Text style={styles.navCounter}>
          {total > 0 ? `${index + 1} من ${total}${hasMore ? '+' : ''}` : 'لا سجلات'}
        </Text>
        {!!recordId && <Text style={styles.navId} numberOfLines={1}>ID: {recordId}</Text>}
      </View>
      {buttons.slice(2).map((button) => (
        <Pressable
          key={button.key}
          accessibilityRole="button" accessibilityLabel={button.label}
          accessibilityState={{ disabled: !button.enabled }} disabled={!button.enabled}
          onPress={button.onPress}
          style={[styles.navButton, button.key === 'next' && styles.navNext, !button.enabled && styles.disabled]}
        >
          <ErpIcon name={button.icon} size={18} color={button.key === 'next' ? '#FFFFFF' : '#283B55'} />
        </Pressable>
      ))}
    </View>
  );
}

// Whole mask header: title + action toolbar, identical in every section.
export function ErpMaskHeader({
  title, actions, selectedLabel,
}: {
  title: string;
  actions: ErpAction[];
  selectedLabel?: string;
}) {
  const compact = useCompactKeyboard();
  const save = actions.find(action => action.key === 'save');
  if (compact) return (
    <View style={styles.keyboardBar}>
      <Text style={styles.keyboardTitle} numberOfLines={1}>{title}</Text>
      {save && <Pressable accessibilityRole="button" accessibilityLabel={save.label ?? 'حفظ'}
        accessibilityState={{ disabled: !!save.disabled || !save.onPress }}
        disabled={!!save.disabled || !save.onPress} onPress={save.onPress}
        style={[styles.keyboardSave, (save.disabled || !save.onPress) && styles.disabled]}>
        <ErpIcon name="save" color="#FFFFFF" size={16} /><Text style={styles.createText}>{save.label ?? 'حفظ'}</Text>
      </Pressable>}
      <Pressable accessibilityRole="button" accessibilityLabel="إخفاء لوحة المفاتيح"
        onPress={dismissEditingKeyboard} style={styles.keyboardDone}><Text style={styles.keyboardDoneText}>تم</Text></Pressable>
    </View>
  );
  const create = actions.find(action => action.key === 'new');
  const commands = actions.filter(action => action.key !== 'new');
  return (
    <View style={styles.mask}>
      <View style={styles.maskTop}>
        <Text style={styles.maskTitle} numberOfLines={2}>{title}</Text>
        {create ? <Pressable accessibilityRole="button" accessibilityLabel={create.label ?? 'جديد'}
          accessibilityState={{ disabled: !!create.disabled || !create.onPress }}
          disabled={!!create.disabled || !create.onPress} onPress={create.onPress}
          style={[styles.createButton, (create.disabled || !create.onPress) && styles.disabled]}>
          <ErpIcon name="plus" color="#FFFFFF" size={18} />
          <Text style={styles.createText}>{create.label ?? 'جديد'}</Text>
        </Pressable> : <Pressable accessibilityRole="button" accessibilityLabel="الرئيسية"
          onPress={() => requestWorkspaceNavigation(() => router.navigate('/'))} style={styles.homeButton}>
          <ErpIcon name="home" size={14} color="#D9E7FF" />
          <Text style={styles.homeText}>الرئيسية</Text>
        </Pressable>}
      </View>
      {!!selectedLabel && <Text accessibilityLiveRegion="polite" numberOfLines={1} style={styles.selectedLabel}>السجل المحدد: {selectedLabel}</Text>}
      {commands.length > 0 && <ErpToolbar actions={commands} />}
      <RouteHelp />
      <SetupResumeLink />
    </View>
  );
}

const styles = StyleSheet.create({
  keyboardBar: { flexDirection: 'row-reverse', alignItems: 'center', gap: 6, paddingVertical: 3 },
  keyboardTitle: { flex: 1, minWidth: 0, color: '#17344F', fontSize: 13, fontWeight: '800', textAlign: 'right' },
  keyboardSave: { flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'center', gap: 5, minHeight: 42, borderRadius: 8, paddingHorizontal: 10, backgroundColor: '#246BFD' },
  keyboardDone: { minHeight: 42, minWidth: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: '#E8F0FF' },
  keyboardDoneText: { color: '#165BC4', fontWeight: '800', fontSize: 14 },

  mask: {
    backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#D8E0EB',
    borderRadius: 14, padding: 10, marginTop: 10, gap: 8, width: '100%', maxWidth: '100%', overflow: 'hidden',
  },
  selectedLabel: { textAlign: 'right', color: '#315578', fontSize: 12, fontWeight: '700', paddingHorizontal: 3 },
  maskTop: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#17344F', padding: 11, borderRadius: 10, gap: 10 },
  createButton: { backgroundColor: '#246BFD', paddingHorizontal: 12, minHeight: 44, borderRadius: 9, flexDirection: 'row-reverse', gap: 6, alignItems: 'center' },
  createText: { color: '#fff', fontSize: 12, fontWeight: '800' },
  homeButton: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 36, paddingHorizontal: 6 },
  homeText: { color: '#D9E7FF', fontWeight: '700', fontSize: 11 },
  maskTitle: {
    color: '#FFFFFF', fontSize: 18, fontWeight: '900',
    textAlign: 'right', writingDirection: 'rtl', flexShrink: 1,
  },
  toolbar: { flexDirection: 'row-reverse', alignItems: 'center', flexWrap: 'wrap', gap: 5, width: '100%' },
  toolButton: {
    flex: 1, flexBasis: '22%', minWidth: 64, minHeight: 48,
    flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 3,
    backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#D8E0EB',
    borderRadius: 8, paddingHorizontal: 2, paddingVertical: 4,
  },
  toolButtonWide: { flex: 0, flexBasis: 'auto', minWidth: 74, minHeight: 40, flexDirection: 'row-reverse', paddingHorizontal: 12, gap: 6 },
  toolSave: { backgroundColor: '#246BFD', borderColor: '#246BFD' },
  toolDelete: { backgroundColor: '#FDECEA', borderColor: '#F3C2BE' },
  toolLabel: { fontSize: 11, lineHeight: 15, fontWeight: '700', textAlign: 'center' },
  pressed: { opacity: 0.78 },
  disabled: { opacity: 0.45 },
  recordNav: {
    flexDirection: 'row-reverse', flexWrap: 'nowrap', alignItems: 'center',
    justifyContent: 'space-between', gap: 6, marginVertical: 8, width: '100%',
  },
  navButton: {
    backgroundColor: '#E8F0FF', borderRadius: 10,
    paddingHorizontal: 8, paddingVertical: 7, flexShrink: 0, minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center',
  },
  navNext: { backgroundColor: '#246BFD' },
  navMiddle: { alignItems: 'center', flex: 1, flexShrink: 1, minWidth: 0 },
  navCounter: { color: '#43516A', fontWeight: '800', fontSize: 12 },
  navId: { color: '#718096', fontWeight: '700', fontSize: 10 },
});
