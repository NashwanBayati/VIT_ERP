import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Animated,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import { router, useGlobalSearchParams, usePathname } from 'expo-router';
import { isCompanyAdmin, useCompanySession } from '../session/CompanySession';
import type { PermissionKey } from '../company/permissions';
import { salesRepository } from '../sales/repository';
import { superAdminRepository } from '../superAdmin/repository';
import { companyRepository } from '../company/repository';
import { signOut } from '../auth';
import { matchesSearch } from '../searchText';
import { ErpIcon, type ErpIconName } from './ErpIcon';
import { requestWorkspaceNavigation } from './useWorkspaceDraftGuard';
import { FinancePendingRecovery } from './FinancePendingRecovery';

type MenuChild = { label: string; href: string; actionNew?: boolean };
type MenuSection = {
  id: string;
  label: string;
  icon: ErpIconName;
  href?: string;
  children?: MenuChild[];
  permission?: PermissionKey | PermissionKey[];
  adminOnly?: boolean;
  superOnly?: boolean;
};

// Only modules that actually exist in VIT today.
const SECTIONS: MenuSection[] = [
  { id: 'home', permission: 'dashboard', label: 'الصفحة الرئيسية', icon: 'home', href: '/' },
  {
    id: 'sales', permission: 'sales', label: 'المبيعات', icon: 'invoice',
    children: [
      { label: 'فاتورة بيع جديدة', href: '/sales?view=new' },
      { label: 'الفواتير الأخيرة والدفعات', href: '/sales?view=invoices' },
    ],
  },
  {
    id: 'products', permission: 'products', label: 'المنتجات', icon: 'box',
    children: [
      { label: 'كل المنتجات / البحث', href: '/master-data/products' },
      { label: 'إضافة منتج', href: '/master-data/products', actionNew: true },
    ],
  },
  {
    id: 'inventory', permission: 'inventory', label: 'المخزون والمستودعات', icon: 'warehouse',
    children: [
      { label: 'كل المخازن', href: '/master-data/warehouses' },
      { label: 'إنشاء مخزن جديد', href: '/master-data/warehouses', actionNew: true },
      { label: 'إدخال كمية مخزون', href: '/sales?view=stock' },
      { label: 'سجل حركات المخزون', href: '/inventory-movements' },
    ],
  },
  {
    id: 'customers', permission: 'customers', label: 'العملاء', icon: 'users',
    children: [
      { label: 'كل العملاء / البحث', href: '/master-data/customers' },
      { label: 'إنشاء عميل جديد', href: '/master-data/customers', actionNew: true },
    ],
  },
  {
    id: 'debts', permission: ['sales', 'customers'], label: 'ديون الزبائن', icon: 'wallet',
    children: [{ label: 'الديون والتنبيهات', href: '/debts' }],
  },
  {
    id: 'suppliers', permission: 'suppliers', label: 'الموردون', icon: 'truck',
    children: [
      { label: 'كل الموردين / البحث', href: '/master-data/suppliers' },
      { label: 'إنشاء مورد جديد', href: '/master-data/suppliers', actionNew: true },
    ],
  },
  {
    id: 'tender-report', permission: 'dashboard', label: 'القبض وردّ المبالغ', icon: 'wallet',
    children: [{ label: 'سجل النقد والتحويل الموثق', href: '/tender-report' }],
  },
  {
    id: 'expenses', permission: 'expenses', label: 'المصروفات', icon: 'expenses',
    children: [{ label: 'عرض وإضافة المصروفات', href: '/expenses' }],
  },
  {
    id: 'workers', label: 'العمال والصلاحيات', icon: 'users', adminOnly: true,
    children: [{ label: 'العمال ودعوات العمل', href: '/workers' }],
  },
  {
    id: 'superAdmin', label: 'Super Admin — التراخيص', icon: 'shield', superOnly: true,
    children: [{ label: 'الشركات والتراخيص والأسعار', href: '/super-admin' }],
  },
  {
    id: 'support', label: 'تواصل مع الدعم', icon: 'support',
    children: [
      { label: 'رسائل الدعم', href: '/support' },
    ],
  },
  {
    id: 'profile', label: 'ملف الشركة', icon: 'company', adminOnly: true,
    children: [
      { label: 'بيانات الشركة واللوغو', href: '/profile' },
    ],
  },
];

function sectionForPath(pathname: string, view?: string): string {
  if (pathname === '/' || pathname === '') return 'home';
  if (pathname.startsWith('/sales')) return view === 'stock' ? 'inventory' : 'sales';
  if (pathname.startsWith('/expenses')) return 'expenses';
  if (pathname.startsWith('/inventory-movements')) return 'inventory';
  if (pathname.startsWith('/tender-report')) return 'tender-report';
  if (pathname.includes('/products')) return 'products';
  if (pathname.includes('/warehouses')) return 'inventory';
  if (pathname.includes('/customers')) return 'customers';
  if (pathname.includes('/suppliers')) return 'suppliers';
  if (pathname.startsWith('/debts')) return 'debts';
  if (pathname.startsWith('/workers')) return 'workers';
  if (pathname.startsWith('/super-admin')) return 'superAdmin';
  if (pathname.startsWith('/profile')) return 'profile';
  if (pathname.startsWith('/support')) return 'support';
  return 'home';
}

function ConnectionBanner() {
  const session = useCompanySession();
  const [online, setOnline] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  useEffect(() => {
    // Web only: on Android/iPhone `window` exists as the global object but
    // has no addEventListener, so calling it crashes the shell after login
    // ("undefined is not a function"). Native relies on pending-sync count.
    if (Platform.OS === 'web' && typeof window !== 'undefined'
      && typeof window.addEventListener === 'function'
      && typeof navigator !== 'undefined') {
      const update = () => setOnline(navigator.onLine);
      update();
      window.addEventListener('online', update);
      window.addEventListener('offline', update);
      return () => {
        window.removeEventListener('online', update);
        window.removeEventListener('offline', update);
      };
    }
    return undefined;
  }, []);
  useEffect(() => {
    let active = true;
    const load = () => salesRepository().loadPending(session.companyId)
      .then((rows) => { if (active) setPendingCount(rows.length); })
      .catch(() => undefined);
    load();
    const timer = setInterval(load, 30000);
    return () => { active = false; clearInterval(timer); };
  }, [session.companyId, online]);
  if (online && pendingCount === 0) {
    return (
      <View style={styles.bannerOnline}>
        <Text style={styles.bannerOnlineText}>متصل ✓</Text>
      </View>
    );
  }
  return (
    <View style={styles.bannerOffline}>
      <Text style={styles.bannerOfflineText}>
        {online
          ? `متصل — ${pendingCount} فاتورة معلقة/تعارض بانتظار المعالجة`
          : 'بدون إنترنت — المعاملات المالية لا تُرحَّل؛ انتظر الاتصال وتحقق من الحفظ'}
        {!online && pendingCount > 0 ? ` (${pendingCount} معلقة)` : ''}
      </Text>
    </View>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const session = useCompanySession();
  const admin = isCompanyAdmin(session);
  const [superAdmin, setSuperAdmin] = useState(false);
  const [branding, setBranding] = useState<{ name: string; logoUrl: string } | null>(null);
  useEffect(() => {
    let active = true;
    companyRepository().branding(session.companyId)
      .then((loaded) => { if (active) setBranding(loaded); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [session.companyId]);
  useEffect(() => {
    let active = true;
    superAdminRepository().isSuperAdmin(session.user.uid)
      .then((ok) => { if (active) setSuperAdmin(ok); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [session.user.uid]);
  const allowedSections = SECTIONS.filter((section) =>
    (admin || !section.adminOnly) && (!section.superOnly || superAdmin)
    && (!section.permission
      || (Array.isArray(section.permission)
        ? section.permission.some((key) => session.permissions[key])
        : session.permissions[section.permission])));
  const { width } = useWindowDimensions();
  const wide = width >= 900;
  const pathname = usePathname() ?? '/';
  const { view } = useGlobalSearchParams<{ view?: string }>();
  const activeSection = sectionForPath(pathname, view);
  const routeKey = pathname + '?' + (view ?? '');
  const [drawerRoute, setDrawerRoute] = useState<string | null>(null);
  const drawerOpen = drawerRoute === routeKey;
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [expansion, setExpansion] = useState<{ route: string; id: string } | null>(null);
  const expanded = expansion?.route === routeKey ? expansion.id : activeSection;
  const [slide] = useState(() => new Animated.Value(320));
  const newActionCounter = useRef(0);

  useEffect(() => {
    Animated.timing(slide, {
      toValue: drawerOpen ? 0 : 320,
      duration: 220,
      useNativeDriver: true,
    }).start();
  }, [drawerOpen, slide]);

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(null);
    setDrawerRoute(null);
    try {
      // Return to the home route first so the login screen (shown by App
      // once auth clears) is not left on e.g. /workers, then end the
      // Firebase session. This gives a clean session for invite links.
      router.replace('/' as never);
      await signOut();
    } catch (error) {
      console.error('Sign out failed:', error);
      setSignOutError('تعذر تسجيل الخروج. حاول مرة أخرى.');
      setSigningOut(false);
    }
  };

  const go = (child: MenuChild) => {
    requestWorkspaceNavigation(() => {
      setDrawerRoute(null);
      const href = child.actionNew ? `${child.href}?action=new&t=${++newActionCounter.current}` : child.href;
      router.push(href as never);
    });
  };

  const visible = useMemo(() => {
    const q = query.trim();
    if (!q) return allowedSections;
    return allowedSections
      .map((section) => {
        if (matchesSearch(section.label, q)) return section;
        const kids = (section.children ?? []).filter((c) => matchesSearch(c.label, q));
        return kids.length ? { ...section, children: kids } : null;
      })
      .filter((s): s is MenuSection => s !== null);
  }, [query, allowedSections]);

  const menu = (
    <View style={[styles.menu, wide && styles.menuWide]}>
      <View style={styles.brand}>
        {branding?.logoUrl?.startsWith('https://')
          ? <Image source={{ uri: branding.logoUrl }} style={styles.brandLogo}
              accessibilityLabel="لوجو الشركة" />
          : <View style={styles.brandMark}><Text style={styles.brandMarkText}>V</Text></View>}
        <View style={styles.brandText}>
          <Text style={styles.brandTitle} numberOfLines={2}>{branding?.name?.trim() || 'VIT'}</Text>
          <Text style={styles.brandSub}>نظام إدارة الأعمال ERP</Text>
        </View>
      </View>
      <TextInput
        accessibilityLabel="بحث في القائمة"
        value={query}
        onChangeText={setQuery}
        placeholder="ابحث في القائمة..."
        placeholderTextColor="#8A94A6"
        style={styles.search}
      />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        {visible.map((section) => {
          const active = activeSection === section.id;
          const open = query.trim() !== '' || expanded === section.id;
          return (
            <View key={section.id}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={section.label}
                accessibilityState={{ selected: active, expanded: section.children ? open : undefined }}
                onPress={() => {
                  if (section.href) {
                    requestWorkspaceNavigation(() => { setDrawerRoute(null); router.push(section.href as never); });
                  } else {
                    setExpansion({ route: routeKey, id: open && query.trim() === '' ? '' : section.id });
                  }
                }}
                style={[styles.item, wide && styles.itemWide, active && styles.itemActive]}
              >
                <Text style={[styles.chevron, active && styles.textActive]}>
                  {section.children ? (open ? '⌄' : '‹') : ''}
                </Text>
                <Text style={[styles.itemLabel, active && styles.textActive]}>{section.label}</Text>
                <View style={[styles.iconCard, active && styles.iconCardActive]}>
                  <ErpIcon name={section.icon} size={19} color={active ? '#0B3FA0' : '#43516A'} />
                </View>
              </Pressable>
              {section.children && open && section.children.map((child) => (
                <Pressable
                  key={child.label}
                  accessibilityRole="button"
                  accessibilityLabel={child.label}
                  onPress={() => go(child)}
                  style={[styles.child, wide && styles.childWide]}
                >
                  <Text style={styles.childLabel}>{child.label}</Text>
                  <Text style={styles.childDot}>•</Text>
                </Pressable>
              ))}
            </View>
          );
        })}
        {visible.length === 0 && <Text style={styles.empty}>لا توجد نتائج في القائمة.</Text>}
      </ScrollView>
      <View style={styles.footer}>
        <Text style={styles.footerUser} numberOfLines={1}>
          {session.displayName?.trim() || session.user.email || ''}
        </Text>
        {signOutError && <Text style={styles.signOutError}>{signOutError}</Text>}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="تسجيل الخروج"
          accessibilityState={{ disabled: signingOut }}
          disabled={signingOut}
          onPress={() => requestWorkspaceNavigation(() => { void handleSignOut(); })}
          style={[styles.signOutButton, signingOut && styles.signOutButtonDisabled]}
        >
          <ErpIcon name="logout" size={17} color="#B3261E" />
          <Text style={styles.signOutText}>
            {signingOut ? 'جارٍ تسجيل الخروج…' : 'تسجيل الخروج'}
          </Text>
        </Pressable>
      </View>
    </View>
  );

  // The chosen mobile concepts keep frequent tasks at thumb level. Other
  // modules remain in the existing APplus-style menu; permissions are shared
  // with the sidebar and every navigation uses the draft guard.
  const shortcuts: { id: string; label: string; icon: ErpIconName; href: string }[] = [
    { id: 'home', label: 'الرئيسية', icon: 'home', href: '/' },
    { id: 'sales', label: 'المبيعات', icon: 'invoice', href: '/sales?view=invoices' },
    { id: 'inventory', label: 'المخزون', icon: 'warehouse', href: '/master-data/warehouses' },
  ];
  const visibleShortcuts = shortcuts.filter(shortcut => allowedSections.some(section => section.id === shortcut.id));

  if (wide) {
    return (
      <View style={styles.rootRow}>
        <View style={styles.content}><ConnectionBanner /><FinancePendingRecovery key={session.companyId+':'+session.user.uid} companyId={session.companyId} userId={session.user.uid} />{children}</View>
        <View style={styles.sidebar}>{menu}</View>
      </View>
    );
  }

  return (
    <View style={styles.rootCol}>
      <View style={styles.topBar}>
        <Text style={styles.topTitle}>VIT ERP</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="فتح القائمة"
          onPress={() => setDrawerRoute(routeKey)}
          style={styles.burger}
        >
          <ErpIcon name="menu" size={23} color="#FFFFFF" />
        </Pressable>
      </View>
      <View style={styles.content}><ConnectionBanner /><FinancePendingRecovery key={session.companyId+':'+session.user.uid} companyId={session.companyId} userId={session.user.uid} />{children}</View>
      <View style={styles.quickNav} accessibilityLabel="التنقل السريع">
        {visibleShortcuts.map(shortcut => {
          const active = activeSection === shortcut.id;
          return <Pressable key={shortcut.id} accessibilityRole="button"
            accessibilityLabel={shortcut.label} accessibilityState={{ selected: active }}
            onPress={() => go({ label: shortcut.label, href: shortcut.href })}
            style={[styles.quickItem, active && styles.quickItemActive]}>
            <ErpIcon name={shortcut.icon} size={20} color={active ? '#165BC4' : '#657C91'} />
            <Text style={[styles.quickLabel, active && styles.quickLabelActive]}>{shortcut.label}</Text>
          </Pressable>;
        })}
        <Pressable accessibilityRole="button" accessibilityLabel="المزيد"
          accessibilityState={{ selected: !visibleShortcuts.some(shortcut => shortcut.id === activeSection) }}
          onPress={() => setDrawerRoute(routeKey)}
          style={[styles.quickItem, !visibleShortcuts.some(shortcut => shortcut.id === activeSection) && styles.quickItemActive]}>
          <ErpIcon name="menu" size={20} color="#657C91" />
          <Text style={styles.quickLabel}>المزيد</Text>
        </Pressable>
      </View>
      {drawerOpen && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إغلاق القائمة"
          onPress={() => setDrawerRoute(null)}
          style={styles.backdrop}
        />
      )}
      {drawerOpen && (
      <Animated.View
        pointerEvents="auto"
        style={[styles.drawer, { transform: [{ translateX: slide }] }]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إغلاق القائمة"
          onPress={() => setDrawerRoute(null)} hitSlop={16}
          style={styles.close}
        >
          <ErpIcon name="close" size={20} />
        </Pressable>
        {menu}
      </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bannerOnline: { backgroundColor: '#E4F8F1', paddingVertical: 5, paddingHorizontal: 12 },
  bannerOnlineText: { color: '#12805C', fontSize: 11, fontWeight: '800', textAlign: 'center', writingDirection: 'rtl' },
  bannerOffline: { backgroundColor: '#FFF4E0', paddingVertical: 7, paddingHorizontal: 12 },
  bannerOfflineText: { color: '#A85B16', fontSize: 11, fontWeight: '800', textAlign: 'center', writingDirection: 'rtl' },
  rootRow: { flex: 1, flexDirection: 'row', height: '100%', width: '100%', maxWidth: '100%', overflow: 'hidden' },
  rootCol: { flex: 1, height: '100%', width: '100%', maxWidth: '100%', overflow: 'hidden' },
  content: { flex: 1, minHeight: 0, minWidth: 0, maxWidth: '100%', overflow: 'hidden' },
  quickNav: { backgroundColor: '#FFFFFF', borderTopWidth: 1, borderTopColor: '#D5E0EB',
    flexDirection: 'row-reverse', gap: 5, paddingHorizontal: 8, paddingTop: 6, paddingBottom: 8 },
  quickItem: { flex: 1, minHeight: 48, borderRadius: 9, alignItems: 'center', justifyContent: 'center', gap: 4 },
  quickItemActive: { backgroundColor: '#E8F0FF' },
  quickLabel: { fontSize: 11, color: '#657C91', fontWeight: '700', textAlign: 'center' },
  quickLabelActive: { color: '#165BC4', fontWeight: '900' },
  sidebar: {
    width: 284,
    backgroundColor: '#FFFFFF',
    borderLeftColor: '#E3E9F2',
    borderLeftWidth: 1,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#0B3FA0',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 12,
  },
  topTitle: { flex: 1, minWidth: 0, color: '#FFFFFF', fontSize: 15, fontWeight: '900' },
  burger: {
    backgroundColor: 'rgba(255,255,255,0.16)',
    borderRadius: 10,
    paddingHorizontal: 13,
    paddingVertical: 10, minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center',
  },
  backdrop: {
    position: 'absolute', top: 0, bottom: 0, left: 0, right: 0,
    backgroundColor: 'rgba(10,20,40,0.45)', zIndex: 9998, elevation: 15,
  },
  drawer: {
    position: 'absolute', top: 0, bottom: 0, right: 0,
    width: 300, maxWidth: '86%',
    backgroundColor: '#FFFFFF', zIndex: 9999,
    shadowColor: '#0A1428', shadowOpacity: 0.25, shadowRadius: 18,
    shadowOffset: { width: -4, height: 0 }, elevation: 16,
  },
  close: {
    position: 'absolute', top: 8, left: 8, width: 56, height: 56,
    alignItems: 'center', justifyContent: 'center', zIndex: 10000, elevation: 30,
    backgroundColor: '#EEF2F8', borderRadius: 28,
  },
  menu: { flex: 1, backgroundColor: '#FFFFFF', paddingHorizontal: 14, paddingTop: 72 },
  menuWide: { paddingTop: 20 },
  brand: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: 10,
    paddingBottom: 14, borderBottomColor: '#E8ECF3', borderBottomWidth: 1,
  },
  brandMark: {
    width: 42, height: 42, borderRadius: 12, backgroundColor: '#0B3FA0',
    alignItems: 'center', justifyContent: 'center',
  },
  brandMarkText: { color: '#FFFFFF', fontSize: 18, fontWeight: '900' },
  brandLogo: { width: 44, height: 44, borderRadius: 12, backgroundColor: '#EEF2F8' },
  brandText: { flex: 1, minWidth: 0 },
  brandTitle: { color: '#14213D', fontSize: 15, fontWeight: '900', textAlign: 'right', flexShrink: 1 },
  brandSub: { color: '#718096', fontSize: 11, textAlign: 'right', marginTop: 1 },
  search: {
    borderWidth: 1, borderColor: '#DDE4EF', borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 9, marginTop: 12,
    color: '#14213D', textAlign: 'right', fontSize: 13, backgroundColor: '#F8FAFD',
  },
  scroll: { flex: 1 },
  scrollContent: { paddingVertical: 10, paddingBottom: 28 },
  item: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    borderRadius: 8, paddingHorizontal: 9, paddingVertical: 8, minHeight: 48, marginTop: 2,
  },
  itemWide: { minHeight: 42, paddingVertical: 5 },
  itemActive: { backgroundColor: '#E3EDFF' },
  iconCard: {
    width: 32, height: 32, borderRadius: 8, backgroundColor: '#F3F6FB',
    alignItems: 'center', justifyContent: 'center',
  },
  iconCardActive: { backgroundColor: '#D5E4FD' },
  itemLabel: {
    flex: 1, minWidth: 0, color: '#26324A', fontSize: 12, fontWeight: '700',
    textAlign: 'right', writingDirection: 'rtl',
  },
  chevron: { color: '#8A94A6', fontSize: 13, width: 16, textAlign: 'center' },
  textActive: { color: '#0B3FA0' },
  child: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    borderRadius: 8, paddingHorizontal: 12, paddingVertical: 9,
    marginRight: 26, marginTop: 1, minHeight: 44,
  },
  childWide: { minHeight: 34, paddingVertical: 6 },
  childLabel: {
    flex: 1, minWidth: 0, color: '#4A5568', fontSize: 12,
    textAlign: 'right', writingDirection: 'rtl',
  },
  childDot: { color: '#B6C2D6', fontSize: 11 },
  empty: { color: '#718096', textAlign: 'right', marginTop: 14 },
  footer: {
    borderTopColor: '#E8ECF3', borderTopWidth: 1,
    paddingTop: 12, paddingBottom: 16,
  },
  footerUser: {
    color: '#718096', fontSize: 11, textAlign: 'right',
    writingDirection: 'rtl', marginBottom: 8,
  },
  signOutError: {
    color: '#C0394B', fontSize: 12, textAlign: 'right',
    writingDirection: 'rtl', marginBottom: 8,
  },
  signOutButton: {
    backgroundColor: '#FDECEC', borderColor: '#F5C6C6', borderWidth: 1,
    borderRadius: 10, minHeight: 44, paddingVertical: 10, flexDirection: 'row-reverse', gap: 7, justifyContent: 'center', alignItems: 'center',
  },
  signOutButtonDisabled: { opacity: 0.6 },
  signOutText: { color: '#B3261E', fontSize: 14, fontWeight: '900' },
});
