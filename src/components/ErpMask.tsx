import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';

// APplus-style unified data mask: every section shares the same structure,
// the same toolbar (جديد، حفظ، تعديل، حذف، بحث، طباعة), the same tabs for
// related data, and direct record navigation (السابق/التالي + الموضع + ID).

export type ErpAction = {
  key: 'new' | 'save' | 'edit' | 'delete' | 'search' | 'print';
  label?: string;
  onPress?: () => void;
  disabled?: boolean;
};

const ACTION_META: Record<ErpAction['key'], { icon: string; label: string }> = {
  new: { icon: '➕', label: 'جديد' },
  save: { icon: '💾', label: 'حفظ' },
  edit: { icon: '✏️', label: 'تعديل' },
  delete: { icon: '🗑️', label: 'حذف' },
  search: { icon: '🔎', label: 'بحث' },
  print: { icon: '🖨️', label: 'طباعة' },
};

export function ErpToolbar({ actions }: { actions: ErpAction[] }) {
  return (
    <View style={styles.toolbar} accessibilityLabel="شريط أدوات موحد">
      {actions.map((action) => {
        const meta = ACTION_META[action.key];
        const disabled = action.disabled || !action.onPress;
        return (
          <Pressable
            key={action.key}
            accessibilityRole="button"
            accessibilityLabel={action.label ?? meta.label}
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={action.onPress}
            style={[
              styles.toolButton,
              action.key === 'save' && styles.toolSave,
              action.key === 'delete' && styles.toolDelete,
              disabled && styles.disabled,
            ]}
          >
            <Text style={styles.toolIcon}>{meta.icon}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export type ErpTab = { label: string; href?: string; active?: boolean; onPress?: () => void };

export function ErpTabs({ tabs }: { tabs: ErpTab[] }) {
  return (
    <View style={styles.tabs} accessibilityLabel="تبويبات البيانات المرتبطة">
      {tabs.map((tab) => (
        <Pressable
          key={tab.label}
          accessibilityRole="tab"
          accessibilityState={{ selected: !!tab.active }}
          onPress={() => {
            if (tab.onPress) tab.onPress();
            else if (tab.href) router.push(tab.href as never);
          }}
          style={[styles.tab, tab.active && styles.tabActive]}
        >
          <Text style={[styles.tabText, tab.active && styles.tabTextActive]}>{tab.label}</Text>
        </Pressable>
      ))}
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
    { key: 'first', icon: '⏭️', label: 'السجل الأول', enabled: canFirst, onPress: onFirst },
    { key: 'prev', icon: '▶️', label: 'السجل السابق', enabled: canPrev, onPress: onPrev },
    { key: 'next', icon: '◀️', label: 'السجل التالي', enabled: canNext, onPress: onNext },
    { key: 'last', icon: '⏮️', label: 'السجل الأخير', enabled: canLast, onPress: onLast },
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
          <Text style={styles.navIcon}>{button.icon}</Text>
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
          <Text style={styles.navIcon}>{button.icon}</Text>
        </Pressable>
      ))}
    </View>
  );
}

// Whole mask header: title + toolbar + tabs, identical in every section.
export function ErpMaskHeader({
  title, actions, tabs,
}: {
  title: string;
  actions: ErpAction[];
  tabs: ErpTab[];
}) {
  return (
    <View style={styles.mask}>
      <View style={styles.maskTop}>
        <Pressable
          accessibilityRole="button" accessibilityLabel="الرئيسية"
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          style={styles.homeButton}
        >
          <Text style={styles.homeText}>الرئيسية ‹</Text>
        </Pressable>
        <Text style={styles.maskTitle} numberOfLines={1}>{title}</Text>
      </View>
      <ErpToolbar actions={actions} />
      <ErpTabs tabs={tabs} />
    </View>
  );
}

const styles = StyleSheet.create({
  mask: {
    backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#D8E0EB',
    borderRadius: 14, padding: 10, marginTop: 10, gap: 8, width: '100%', maxWidth: '100%', overflow: 'hidden',
  },
  maskTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  homeButton: { paddingVertical: 4, paddingRight: 6 },
  homeText: { color: '#246BFD', fontWeight: '700', fontSize: 11 },
  maskTitle: {
    color: '#14213D', fontSize: 15, fontWeight: '900',
    textAlign: 'right', writingDirection: 'rtl', flexShrink: 1,
  },
  toolbar: { flexDirection: 'row-reverse', flexWrap: 'nowrap', gap: 5, width: '100%' },
  toolButton: {
    flex: 1, flexBasis: 0, minWidth: 0, minHeight: 46,
    flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 3,
    backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#D8E0EB',
    borderRadius: 9, paddingHorizontal: 2, paddingVertical: 6,
  },
  toolSave: { backgroundColor: '#246BFD', borderColor: '#246BFD' },
  toolDelete: { backgroundColor: '#FDECEA', borderColor: '#F3C2BE' },
  toolIcon: { fontSize: 20, lineHeight: 24, textAlign: 'center' },
  disabled: { opacity: 0.45 },
  tabs: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 6, paddingVertical: 2, width: '100%' },
  tab: {
    backgroundColor: '#F6F8FC', borderWidth: 1, borderColor: '#D8E0EB',
    borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5, maxWidth: '100%',
  },
  tabActive: { backgroundColor: '#14213D', borderColor: '#14213D' },
  tabText: { color: '#43516A', fontWeight: '800', fontSize: 11, textAlign: 'center' },
  tabTextActive: { color: '#FFFFFF' },
  recordNav: {
    flexDirection: 'row-reverse', flexWrap: 'nowrap', alignItems: 'center',
    justifyContent: 'space-between', gap: 6, marginVertical: 8, width: '100%',
  },
  navButton: {
    backgroundColor: '#E8F0FF', borderRadius: 10,
    paddingHorizontal: 8, paddingVertical: 7, flexShrink: 0, minWidth: 42, alignItems: 'center',
  },
  navNext: { backgroundColor: '#246BFD' },
  navIcon: { fontSize: 16, lineHeight: 20, textAlign: 'center' },
  navMiddle: { alignItems: 'center', flex: 1, flexShrink: 1, minWidth: 0 },
  navCounter: { color: '#43516A', fontWeight: '800', fontSize: 12 },
  navId: { color: '#718096', fontWeight: '700', fontSize: 10 },
});
