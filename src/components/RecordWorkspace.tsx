import { useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { ErpRecordNav } from './ErpMask';
import { recordLayout, resolveSelection, selectRecord, type RecordIdentity, type RecordSelection, type WorkspaceTab } from './recordWorkspaceModel';

export function useRecordWorkspace<T extends RecordIdentity>(records: readonly T[], scope: string) {
  const [selection, setSelection] = useState<RecordSelection>(() => selectRecord(scope, null));
  const selected = resolveSelection(records, selection, scope);
  const tab = selection.scope === scope ? selection.tab : 'list';
  const select = (id: string) => setSelection(selectRecord(scope, id));
  const open = (id?: string) => setSelection(selectRecord(scope, id ?? selected?.id ?? null, 'details'));
  const list = () => setSelection(selectRecord(scope, selected?.id ?? null));
  const clear = () => setSelection(selectRecord(scope, null));
  const move = (index: number) => {
    const row = records[index];
    if (row) setSelection(selectRecord(scope, row.id, 'details'));
  };
  return { selected, tab, index: selected ? records.findIndex(r => r.id === selected.id) : -1,
    select, open, list, clear, move };
}

export function RecordTabs({ tab, count, detailsEnabled, onList, onDetails, detailsLabel = 'تفاصيل السجل', listEnabled = true, busy = false }: {
  tab: WorkspaceTab; count: number; detailsEnabled: boolean; onList: () => void; onDetails: () => void; detailsLabel?: string; listEnabled?: boolean; busy?: boolean;
}) {
  return <View style={styles.tabs} accessibilityRole="tablist">
    <Pressable accessibilityRole="tab" accessibilityState={{ selected: tab === 'list', disabled: !listEnabled || busy }} disabled={!listEnabled || busy} onPress={onList}
      testID="record-list-tab" style={[styles.tab, tab === 'list' && styles.tabActive, (!listEnabled || busy) && styles.disabled]}>
      <Text style={[styles.tabText, tab === 'list' && styles.tabActiveText]}>قائمة السجلات ({count})</Text>
    </Pressable>
    <Pressable accessibilityRole="tab" accessibilityState={{ selected: tab === 'details', disabled: !detailsEnabled || busy }}
      disabled={!detailsEnabled || busy} onPress={onDetails} testID="record-detail-tab"
      style={[styles.tab, tab === 'details' && styles.tabActive, (!detailsEnabled || busy) && styles.disabled]}>
      <Text style={[styles.tabText, tab === 'details' && styles.tabActiveText]}>{detailsLabel}</Text>
    </Pressable>
  </View>;
}

export type RecordCell = { value: string; secondary?: string; tone?: 'good' | 'warning' | 'neutral' | 'danger' };
export type RecordColumn = { label: string; flex?: number };
export type WorkspaceRow = RecordIdentity & { label: string; cells: RecordCell[] };
const TONES = {
  good: { backgroundColor: '#dcf7e9', color: '#23714c' },
  warning: { backgroundColor: '#fff0d9', color: '#925500' },
  neutral: { backgroundColor: '#e9edf3', color: '#526579' },
  danger: { backgroundColor: '#fde7e8', color: '#ab2635' },
};

export function RecordTable({ rows, columns, selectedId, onSelect, emptyLabel = 'لا توجد سجلات مطابقة.', disabled = false }: {
  rows: WorkspaceRow[]; columns: RecordColumn[]; selectedId?: string; onSelect: (id: string) => void; emptyLabel?: string; disabled?: boolean;
}) {
  const { width } = useWindowDimensions();
  const { compact } = recordLayout(width);
  return <View style={styles.table} testID="record-table" accessibilityLabel="قائمة السجلات">
    <View style={styles.tableHeader}>
      <View style={styles.radioSpace} />
      {columns.map((col, i) => <Text key={i} style={[styles.colHead, { flex: col.flex ?? 1 }, compact && styles.compactText]}>{col.label}</Text>)}
    </View>
    {!rows.length && <Text style={styles.empty}>{emptyLabel}</Text>}
    {rows.map((row) => {
      const active = selectedId === row.id;
      return <Pressable key={row.id} testID={'record-row-' + row.id} accessibilityRole="radio"
        accessibilityLabel={row.label} accessibilityState={{ checked: active, selected: active, disabled }} disabled={disabled}
        onPress={() => onSelect(row.id)} style={({ pressed }) => [styles.row, active && styles.rowSelected, pressed && styles.pressed, disabled && styles.disabled]}>
        <View style={[styles.radio, active && styles.radioSelected]}>{active && <View style={styles.radioDot} />}</View>
        {row.cells.map((cell, i) => <View key={i} style={{ flex: columns[i]?.flex ?? 1, minWidth: 0 }}>
          {cell.tone ? <Text style={[styles.badge, TONES[cell.tone], compact && styles.compactText]} numberOfLines={2}>{cell.value}</Text>
            : <Text style={[styles.cell, (i === 0 || active) && styles.cellStrong, compact && styles.compactText]} numberOfLines={2}>{cell.value}</Text>}
          {!!cell.secondary && <Text style={[styles.secondary, compact && styles.compactText]} numberOfLines={2}>{cell.secondary}</Text>}
        </View>)}
      </Pressable>;
    })}
  </View>;
}

export function SelectedRecord({ title, subtitle, index, total, onMove, busy = false }: {
  title?: string; subtitle?: string; index: number; total: number; onMove: (index: number) => void; busy?: boolean;
}) {
  return <View style={styles.selection}>
    <Text style={styles.selectionCaption}>{title ? 'السجل المحدد' : 'لم يتم تحديد سجل'}</Text>
    {!!title && <>
      <Text style={styles.selectionTitle}>{title}</Text>
      {!!subtitle && <Text style={styles.selectionSubtitle}>{subtitle}</Text>}
      <ErpRecordNav index={index} total={total}
        onFirst={busy ? undefined : () => onMove(0)}
        onPrev={busy ? undefined : () => onMove(index - 1)}
        onNext={busy ? undefined : () => onMove(index + 1)}
        onLast={busy ? undefined : () => onMove(total - 1)} />
    </>}
    {!title && <Text style={styles.selectionSubtitle}>اختر صفاً ثم استخدم عرض أو تعديل أو طباعة.</Text>}
  </View>;
}

export function DetailFields({ title = 'البيانات الأساسية', fields }: { title?: string; fields: { label: string; value: string }[] }) {
  return <View style={styles.detailCard}>
    <Text style={styles.detailTitle}>{title}</Text>
    <View style={styles.fieldGrid}>{fields.map((field, index) => <View key={index} style={styles.field}>
      <Text style={styles.fieldLabel}>{field.label}</Text>
      <Text selectable style={styles.fieldValue}>{field.value || '—'}</Text>
    </View>)}</View>
  </View>;
}

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row-reverse', gap: 5, padding: 4, backgroundColor: '#E1E8F0', borderRadius: 10, marginTop: 14 },
  tab: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 8, paddingHorizontal: 5 },
  tabActive: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#C9D7E6' },
  tabText: { color: '#536D87', fontWeight: '700', fontSize: 13, textAlign: 'center' },
  tabActiveText: { color: '#165BC4', fontWeight: '900' }, disabled: { opacity: 0.45 },
  table: { marginTop: 12, borderWidth: 1, borderColor: '#D5E0EB', borderRadius: 12, backgroundColor: '#fff', overflow: 'hidden' },
  tableHeader: { flexDirection: 'row-reverse', alignItems: 'center', gap: 6, paddingVertical: 11, paddingHorizontal: 8, backgroundColor: '#EEF3F8' },
  colHead: { fontSize: 12, color: '#64788B', textAlign: 'right', fontWeight: '800', minWidth: 0 },
  radioSpace: { width: 18 },
  row: { flexDirection: 'row-reverse', alignItems: 'center', gap: 6, paddingHorizontal: 8, minHeight: 62, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: '#E2E9F0', borderRightWidth: 3, borderRightColor: 'transparent' },
  rowSelected: { backgroundColor: '#E7F0FF', borderRightColor: '#246BFD' },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: '#899BAF', alignItems: 'center', justifyContent: 'center' },
  radioSelected: { borderWidth: 2, borderColor: '#165BC4' },
  radioDot: { backgroundColor: '#165BC4', width: 8, height: 8, borderRadius: 4 },
  cell: { color: '#23384E', fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  cellStrong: { fontWeight: '800' }, secondary: { color: '#657C91', fontSize: 11, textAlign: 'right', marginTop: 3 },
  compactText: { fontSize: 10.5 },
  badge: { borderRadius: 8, paddingHorizontal: 4, paddingVertical: 5, textAlign: 'center', fontSize: 11, fontWeight: '700', overflow: 'hidden' },
  pressed: { opacity: 0.75 }, empty: { padding: 16, color: '#64788B', textAlign: 'right' },
  selection: { marginTop: 12, borderWidth: 1, borderColor: '#D6E0EB', borderRadius: 12, padding: 13, backgroundColor: '#fff' },
  selectionCaption: { textAlign: 'right', color: '#59738D', fontWeight: '700', fontSize: 12 },
  selectionTitle: { textAlign: 'right', color: '#152F4A', fontSize: 19, fontWeight: '900', marginTop: 5 },
  selectionSubtitle: { textAlign: 'right', color: '#657A90', fontSize: 12, marginTop: 4 },
  detailCard: { marginTop: 12, borderWidth: 1, borderColor: '#D6E0EB', borderRadius: 12, padding: 14, backgroundColor: '#fff' },
  detailTitle: { color: '#203E5E', fontSize: 16, fontWeight: '900', textAlign: 'right', marginBottom: 8 },
  fieldGrid: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 10 },
  field: { minWidth: 125, flexBasis: '45%', flexGrow: 1 },
  fieldLabel: { textAlign: 'right', fontSize: 12, color: '#657C91', marginBottom: 4 },
  fieldValue: { textAlign: 'right', borderWidth: 1, borderColor: '#D5E0EB', borderRadius: 8, padding: 12, minHeight: 44, color: '#20384E', fontSize: 14, fontWeight: '700' },
});
