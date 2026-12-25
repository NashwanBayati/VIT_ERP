import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useState } from 'react';
import { requestWorkspaceNavigation } from './useWorkspaceDraftGuard';

const items = [
  { label: 'الرئيسية', icon: '⌂', href: '/' },
  { label: 'المبيعات', icon: '▤', href: '/sales' },
  { label: 'المنتجات', icon: '▦', href: '/master-data/products' },
  { label: 'العملاء', icon: '◎', href: '/master-data/customers' },
  { label: 'المخازن', icon: '▥', href: '/master-data/warehouses' },
] as const;

export function BottomNav() {
  const [pathname, setPathname] = useState<string>('/');
  return (
    <View style={styles.bar}>
      {items.map((item) => {
        const active = item.href === '/'
          ? pathname === '/'
          : pathname.startsWith(item.href);
        return (
          <Pressable
            key={item.href}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            onPress={() => requestWorkspaceNavigation(() => { setPathname(item.href); router.replace(item.href); })}
            style={[styles.item, active && styles.itemActive]}
          >
            <Text style={styles.icon}>{item.icon}</Text>
            <Text style={[styles.label, active && styles.labelActive]}>{item.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row-reverse',
    backgroundColor: '#FFFFFF',
    borderTopColor: '#E8ECF3',
    borderTopWidth: 1,
    paddingHorizontal: 8,
    paddingTop: 8,
    paddingBottom: 14,
    shadowColor: '#14213D',
    shadowOpacity: 0.08,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: -3 },
    elevation: 8,
  },
  item: {
    flex: 1,
    alignItems: 'center',
    borderRadius: 14,
    paddingVertical: 7,
    gap: 2,
  },
  itemActive: { backgroundColor: '#E8F0FF' },
  icon: { fontSize: 19 },
  label: { color: '#718096', fontSize: 10, fontWeight: '700' },
  labelActive: { color: '#246BFD' },
});
