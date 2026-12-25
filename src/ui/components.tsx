import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { theme } from './theme';

export type IconName = keyof typeof MaterialCommunityIcons.glyphMap;

export function Icon({ name, size = 20, color = theme.colors.primary }: {
  name: IconName; size?: number; color?: string;
}) {
  return <MaterialCommunityIcons name={name} size={size} color={color} />;
}

export type ToolbarAction = {
  id: string;
  label: string;
  icon: IconName;
  onPress: () => void;
  disabled?: boolean;
  danger?: boolean;
  primary?: boolean;
};

/** Unified action bar. Callers pass actions in the standard order:
 * جديد، حفظ، تعديل، حذف، بحث، طباعة (only supported/permitted ones). */
export function Toolbar({ actions }: { actions: ToolbarAction[] }) {
  if (actions.length === 0) return null;
  return (
    <View style={styles.toolbar}>
      {actions.map((action) => (
        <Pressable
          key={action.id}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          accessibilityState={{ disabled: !!action.disabled }}
          disabled={action.disabled}
          onPress={action.onPress}
          style={[
            styles.toolButton,
            action.primary && styles.toolPrimary,
            action.danger && styles.toolDanger,
            action.disabled && styles.disabled,
          ]}
        >
          <Icon
            name={action.icon}
            size={18}
            color={action.primary ? '#FFFFFF' : action.danger ? theme.colors.danger : theme.colors.primary}
          />
          <Text style={[
            styles.toolLabel,
            action.primary && styles.toolLabelPrimary,
            action.danger && styles.toolLabelDanger,
          ]}>{action.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function SearchBar({ value, onChangeText, placeholder, label }: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  label?: string;
}) {
  return (
    <View style={styles.searchWrap}>
      <TextInput
        accessibilityLabel={label ?? placeholder}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.textMuted}
        style={styles.searchInput}
      />
      <View style={styles.searchIcon}><Icon name="magnify" size={20} color={theme.colors.textMuted} /></View>
    </View>
  );
}

export type DataColumn<T> = {
  id: string;
  label: string;
  flex?: number;
  render: (row: T) => string;
};

/** Simple RTL data table; rows are real records supplied by the caller. */
export function DataTable<T extends { id: string }>({ columns, rows, onRowPress, selectedId }: {
  columns: DataColumn<T>[];
  rows: T[];
  onRowPress?: (row: T) => void;
  selectedId?: string;
}) {
  return (
    <View style={styles.table}>
      <View style={[styles.tableRow, styles.tableHeader]}>
        {columns.map((column) => (
          <Text key={column.id} style={[styles.tableHeadCell, { flex: column.flex ?? 1 }]}>
            {column.label}
          </Text>
        ))}
      </View>
      {rows.map((row) => (
        <Pressable
          key={row.id}
          accessibilityRole={onRowPress ? 'button' : undefined}
          onPress={onRowPress ? () => onRowPress(row) : undefined}
          style={[styles.tableRow, selectedId === row.id && styles.tableRowSelected]}
        >
          {columns.map((column) => (
            <Text key={column.id} numberOfLines={1}
              style={[styles.tableCell, { flex: column.flex ?? 1 }]}>
              {column.render(row)}
            </Text>
          ))}
        </Pressable>
      ))}
    </View>
  );
}

export function FormLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>{title}</Text>
      {children}
    </View>
  );
}

export type PageTab = { id: string; label: string; icon?: IconName };

export function PageTabs({ tabs, activeId, onSelect }: {
  tabs: PageTab[];
  activeId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabsScroll}
      contentContainerStyle={styles.tabs}>
      {tabs.map((tab) => {
        const active = tab.id === activeId;
        return (
          <Pressable
            key={tab.id}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => onSelect(tab.id)}
            style={[styles.tab, active && styles.tabActive]}
          >
            {tab.icon && <Icon name={tab.icon} size={16}
              color={active ? '#FFFFFF' : theme.colors.primary} />}
            <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>{tab.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

export function RecordNavigation({ index, total, canNext, onPrevious, onNext }: {
  index: number;
  total: number;
  canNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
}) {
  return (
    <View style={styles.navRow}>
      <Pressable
        accessibilityRole="button" accessibilityLabel="السجل التالي"
        accessibilityState={{ disabled: !canNext }} disabled={!canNext}
        onPress={onNext} style={[styles.nextButton, !canNext && styles.disabled]}
      >
        <Text style={styles.nextText}>التالي</Text>
        <Icon name="chevron-left" size={18} color="#FFFFFF" />
      </Pressable>
      <Text style={styles.counter}>{total > 0 ? `${index + 1} من ${total}` : '0'}</Text>
      <Pressable
        accessibilityRole="button" accessibilityLabel="السجل السابق"
        accessibilityState={{ disabled: index <= 0 }} disabled={index <= 0}
        onPress={onPrevious} style={[styles.prevButton, index <= 0 && styles.disabled]}
      >
        <Icon name="chevron-right" size={18} />
        <Text style={styles.prevText}>السابق</Text>
      </Pressable>
    </View>
  );
}

export function Breadcrumb({ parts }: { parts: string[] }) {
  if (parts.length === 0) return null;
  return (
    <View style={styles.breadcrumb} accessibilityLabel={`مسار التنقل: ${parts.join(' / ')}`}>
      {parts.map((part, i) => (
        <View key={`${part}-${i}`} style={styles.breadcrumbPart}>
          {i > 0 && <Icon name="chevron-left" size={14} color={theme.colors.textMuted} />}
          <Text style={[styles.breadcrumbText, i === parts.length - 1 && styles.breadcrumbCurrent]}>
            {part}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  toolbar: {
    flexDirection: 'row-reverse', flexWrap: 'wrap', gap: theme.spacing.sm,
    marginTop: theme.spacing.md,
  },
  toolButton: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: 6,
    backgroundColor: theme.colors.primarySoft, borderRadius: theme.radius.md,
    paddingHorizontal: 14, paddingVertical: 10,
  },
  toolPrimary: { backgroundColor: theme.colors.primaryBright },
  toolDanger: { backgroundColor: theme.colors.dangerSoft },
  toolLabel: { color: theme.colors.primary, fontWeight: '700', fontSize: theme.fontSize.md },
  toolLabelPrimary: { color: '#FFFFFF' },
  toolLabelDanger: { color: theme.colors.danger },
  disabled: { opacity: 0.5 },
  searchWrap: { marginTop: theme.spacing.md, justifyContent: 'center' },
  searchInput: {
    borderWidth: 1, borderColor: theme.colors.border, borderRadius: theme.radius.md,
    paddingHorizontal: 40, paddingVertical: 11, color: theme.colors.text,
    textAlign: 'right', fontSize: theme.fontSize.lg, backgroundColor: theme.colors.surface,
  },
  searchIcon: { position: 'absolute', right: 12 },
  table: {
    marginTop: theme.spacing.md, borderWidth: 1, borderColor: theme.colors.border,
    borderRadius: theme.radius.lg, overflow: 'hidden', backgroundColor: theme.colors.surface,
  },
  tableRow: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md, paddingVertical: 10,
    borderBottomWidth: 1, borderBottomColor: theme.colors.border,
  },
  tableHeader: { backgroundColor: theme.colors.primarySoft },
  tableRowSelected: { backgroundColor: theme.colors.successSoft },
  tableHeadCell: {
    color: theme.colors.primary, fontWeight: '800', fontSize: theme.fontSize.sm,
    textAlign: 'right', writingDirection: 'rtl',
  },
  tableCell: {
    color: theme.colors.text, fontSize: theme.fontSize.md,
    textAlign: 'right', writingDirection: 'rtl',
  },
  card: {
    backgroundColor: theme.colors.surface, borderRadius: theme.radius.lg,
    borderColor: theme.colors.border, borderWidth: 1,
    padding: theme.spacing.lg, marginTop: theme.spacing.md,
  },
  cardTitle: {
    fontWeight: '700', color: theme.colors.text, fontSize: 17,
    textAlign: 'right', writingDirection: 'rtl',
  },
  tabsScroll: { marginTop: theme.spacing.md },
  tabs: { flexDirection: 'row-reverse', gap: theme.spacing.sm, paddingBottom: 2 },
  tab: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: 6,
    backgroundColor: theme.colors.primarySoft, borderRadius: 999,
    paddingHorizontal: 14, paddingVertical: 8,
  },
  tabActive: { backgroundColor: theme.colors.primaryBright },
  tabLabel: { color: theme.colors.primary, fontWeight: '700', fontSize: theme.fontSize.md },
  tabLabelActive: { color: '#FFFFFF' },
  navRow: {
    flexDirection: 'row-reverse', alignItems: 'center',
    justifyContent: 'space-between', gap: 10, marginBottom: 14,
  },
  nextButton: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: 4,
    backgroundColor: theme.colors.primaryBright, borderRadius: theme.radius.md,
    paddingHorizontal: 18, paddingVertical: 12,
  },
  nextText: { color: '#FFFFFF', fontWeight: '900', fontSize: theme.fontSize.lg },
  prevButton: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: 4,
    backgroundColor: theme.colors.primarySoft, borderRadius: theme.radius.md,
    paddingHorizontal: 16, paddingVertical: 12,
  },
  prevText: { color: theme.colors.primaryBright, fontWeight: '700' },
  counter: { color: theme.colors.textSecondary, fontWeight: '800', fontSize: 15 },
  breadcrumb: {
    flexDirection: 'row-reverse', alignItems: 'center', flexWrap: 'wrap', gap: 2,
    paddingHorizontal: theme.spacing.lg, paddingVertical: theme.spacing.sm,
    backgroundColor: theme.colors.surface,
    borderBottomWidth: 1, borderBottomColor: theme.colors.border,
  },
  breadcrumbPart: { flexDirection: 'row-reverse', alignItems: 'center', gap: 2 },
  breadcrumbText: { color: theme.colors.textMuted, fontSize: theme.fontSize.sm, fontWeight: '600' },
  breadcrumbCurrent: { color: theme.colors.primary, fontWeight: '800' },
});
