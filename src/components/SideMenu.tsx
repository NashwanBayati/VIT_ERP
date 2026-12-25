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
import { router, usePathname } from 'expo-router';
import { isCompanyAdmin, useCompanySession } from '../session/CompanySession';
import { salesRepository } from '../sales/repository';
import { superAdminRepository } from '../superAdmin/repository';
import { companyRepository } from '../company/repository';
import { signOut } from '../auth';
import { Breadcrumb, Icon } from '../ui/components';
import {
  ADMIN_CHILDREN, CHILD_PERMISSIONS, MENU_SECTIONS, breadcrumbForPath, sectionForPath,
  type MenuChild,
} from '../ui/navigation';
import { theme } from '../ui/theme';

const FAVOURITES_KEY = 'vit.menu.favourites';

function loadFavourites(): string[] {
  try {
    if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(FAVOURITES_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    }
  } catch { /* favourites are optional */ }
  return [];
}

function saveFavourites(ids: string[]) {
  try {
    if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
      localStorage.setItem(FAVOURITES_KEY, JSON.stringify(ids));
    }
  } catch { /* favourites are optional */ }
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
          : 'بدون إنترنت — البيانات تنحفظ بالجهاز وتتزامن من يرجع النت'}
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
  const childAllowed = (child: MenuChild) => {
    if (ADMIN_CHILDREN.has(child.id) && !admin) return false;
    const permission = CHILD_PERMISSIONS[child.id];
    if (!permission) return true;
    return Array.isArray(permission)
      ? permission.some((key) => session.permissions[key])
      : session.permissions[permission];
  };
  const allowedSections = MENU_SECTIONS
    .filter((section) => (!section.superOnly || superAdmin)
      && (!section.permission
        || (Array.isArray(section.permission)
          ? section.permission.some((key) => session.permissions[key])
          : session.permissions[section.permission])))
    .map((section) => ({
      ...section,
      children: (section.children ?? []).filter(childAllowed),
    }))
    .filter((section) => section.children.length > 0);
  const { width } = useWindowDimensions();
  const wide = width >= 900;
  const pathname = usePathname() ?? '/';
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string>(() => sectionForPath(pathname));
  const [favourites, setFavourites] = useState<string[]>(loadFavourites);
  const [openTabs, setOpenTabs] = useState<{ href: string; label: string }[]>([]);
  const slide = useRef(new Animated.Value(320)).current;

  useEffect(() => {
    setExpanded(sectionForPath(pathname));
    setDrawerOpen(false);
    const label = breadcrumbForPath(pathname).at(-1) ?? 'الرئيسية';
    setOpenTabs((tabs) => (tabs.some((tab) => tab.href === pathname)
      ? tabs
      : [...tabs.slice(-7), { href: pathname, label }]));
  }, [pathname]);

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
    setDrawerOpen(false);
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
    setDrawerOpen(false);
    const href = child.actionNew
      ? `${child.href}?action=new&t=${Date.now()}`
      : child.href;
    router.push(href as never);
  };

  const toggleFavourite = (id: string) => {
    setFavourites((current) => {
      const next = current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id];
      saveFavourites(next);
      return next;
    });
  };

  const visible = useMemo(() => {
    const q = query.trim();
    if (!q) return allowedSections;
    return allowedSections
      .map((section) => {
        if (section.label.includes(q)) return section;
        const kids = (section.children ?? []).filter((c) => c.label.includes(q));
        return kids.length ? { ...section, children: kids } : null;
      })
      .filter((s): s is typeof allowedSections[number] => s !== null);
  }, [query, allowedSections]);

  const menu = (
    <View style={styles.menu}>
      <View style={styles.brand}>
        {branding?.logoUrl?.startsWith('https://')
          ? <Image source={{ uri: branding.logoUrl }} style={styles.brandLogo}
              accessibilityLabel="لوجو الشركة" />
          : <View style={styles.brandMark}><Text style={styles.brandMarkText}>V</Text></View>}
        <View>
          <Text style={styles.brandTitle}>{branding?.name?.trim() || 'VIT'}</Text>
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
        {query.trim() === '' && favourites.length > 0 && (
          <View>
            <View style={styles.item}>
              <Text style={styles.chevron} />
              <Text style={styles.itemLabel}>المفضلة</Text>
              <View style={styles.iconCard}><Icon name="star" color="#E8A100" /></View>
            </View>
            {allowedSections.flatMap((section) => section.children)
              .filter((child) => favourites.includes(child.id))
              .map((child) => (
                <Pressable key={`fav-${child.id}`} accessibilityRole="button"
                  onPress={() => go(child)} style={styles.child}>
                  <Text style={styles.childLabel}>{child.label}</Text>
                  <Icon name={child.icon} size={17} />
                </Pressable>
              ))}
          </View>
        )}
        {visible.map((section) => {
          const active = sectionForPath(pathname) === section.id;
          const open = query.trim() !== '' || expanded === section.id;
          return (
            <View key={section.id}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: active, expanded: open }}
                onPress={() => setExpanded(open && query.trim() === '' ? '' : section.id)}
                style={[styles.item, active && styles.itemActive]}
              >
                <Icon name={open ? 'chevron-down' : 'chevron-left'} size={16}
                  color={active ? theme.colors.primary : theme.colors.textMuted} />
                <Text style={[styles.itemLabel, active && styles.textActive]}>{section.label}</Text>
                <View style={styles.iconCard}><Icon name={section.icon} /></View>
              </Pressable>
              {open && section.children.map((child) => {
                const childActive = child.href.split('?')[0] === pathname;
                const favourite = favourites.includes(child.id);
                return (
                  <View key={child.id}
                    style={[styles.child, childActive && styles.childActive]}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={favourite ? `إزالة ${child.label} من المفضلة` : `إضافة ${child.label} للمفضلة`}
                      accessibilityState={{ selected: favourite }}
                      onPress={() => toggleFavourite(child.id)}
                      hitSlop={8}
                    >
                      <Icon name={favourite ? 'star' : 'star-outline'} size={17}
                        color={favourite ? '#E8A100' : theme.colors.textMuted} />
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ selected: childActive }}
                      onPress={() => go(child)}
                      style={styles.childMain}
                    >
                      <Text style={[styles.childLabel, childActive && styles.textActive]}>
                        {child.label}
                      </Text>
                      <Icon name={child.icon} size={17}
                        color={childActive ? theme.colors.primary : theme.colors.textSecondary} />
                    </Pressable>
                  </View>
                );
              })}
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
          onPress={handleSignOut}
          style={[styles.signOutButton, signingOut && styles.signOutButtonDisabled]}
        >
          <Text style={styles.signOutText}>
            {signingOut ? 'جارٍ تسجيل الخروج…' : 'تسجيل الخروج'}
          </Text>
        </Pressable>
      </View>
    </View>
  );

  if (wide) {
    return (
      <View style={styles.rootRow}>
        <View style={styles.content}><ConnectionBanner />{wide && openTabs.length > 1 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}
            style={styles.tabsBar} contentContainerStyle={styles.tabsContent}>
            {openTabs.map((tab) => (
              <View key={tab.href}
                style={[styles.openTab, tab.href === pathname && styles.openTabActive]}>
                <Pressable accessibilityRole="button" accessibilityLabel={`إغلاق تبويب ${tab.label}`}
                  onPress={() => setOpenTabs((tabs) => tabs.filter((t) => t.href !== tab.href))}
                  hitSlop={6}>
                  <Icon name="close" size={14} color={theme.colors.textMuted} />
                </Pressable>
                <Pressable accessibilityRole="tab"
                  accessibilityState={{ selected: tab.href === pathname }}
                  onPress={() => router.push(tab.href as never)}>
                  <Text style={[styles.openTabLabel,
                    tab.href === pathname && styles.textActive]}>{tab.label}</Text>
                </Pressable>
              </View>
            ))}
          </ScrollView>
        )}
        <Breadcrumb parts={breadcrumbForPath(pathname)} />{children}</View>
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
          onPress={() => setDrawerOpen(true)}
          style={styles.burger}
        >
          <Icon name="menu" size={22} color="#FFFFFF" />
        </Pressable>
      </View>
      <View style={styles.content}><ConnectionBanner />{wide && openTabs.length > 1 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}
            style={styles.tabsBar} contentContainerStyle={styles.tabsContent}>
            {openTabs.map((tab) => (
              <View key={tab.href}
                style={[styles.openTab, tab.href === pathname && styles.openTabActive]}>
                <Pressable accessibilityRole="button" accessibilityLabel={`إغلاق تبويب ${tab.label}`}
                  onPress={() => setOpenTabs((tabs) => tabs.filter((t) => t.href !== tab.href))}
                  hitSlop={6}>
                  <Icon name="close" size={14} color={theme.colors.textMuted} />
                </Pressable>
                <Pressable accessibilityRole="tab"
                  accessibilityState={{ selected: tab.href === pathname }}
                  onPress={() => router.push(tab.href as never)}>
                  <Text style={[styles.openTabLabel,
                    tab.href === pathname && styles.textActive]}>{tab.label}</Text>
                </Pressable>
              </View>
            ))}
          </ScrollView>
        )}
        <Breadcrumb parts={breadcrumbForPath(pathname)} />{children}</View>
      {drawerOpen && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إغلاق القائمة"
          onPress={() => setDrawerOpen(false)}
          onPressIn={() => setDrawerOpen(false)}
          style={styles.backdrop}
        />
      )}
      <Animated.View
        pointerEvents={drawerOpen ? 'auto' : 'none'}
        style={[styles.drawer, { transform: [{ translateX: slide }] }]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="إغلاق القائمة"
          onPress={() => setDrawerOpen(false)}
          onPressIn={() => setDrawerOpen(false)} hitSlop={16}
          style={styles.close}
        >
          <Icon name="close" size={20} color={theme.colors.textSecondary} />
        </Pressable>
        {menu}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  bannerOnline: { backgroundColor: '#E4F8F1', paddingVertical: 5, paddingHorizontal: 12 },
  bannerOnlineText: { color: '#12805C', fontSize: 12, fontWeight: '800', textAlign: 'center', writingDirection: 'rtl' },
  bannerOffline: { backgroundColor: '#FFF4E0', paddingVertical: 7, paddingHorizontal: 12 },
  bannerOfflineText: { color: '#A85B16', fontSize: 12, fontWeight: '800', textAlign: 'center', writingDirection: 'rtl' },
  rootRow: { flex: 1, flexDirection: 'row', height: '100%' },
  rootCol: { flex: 1, height: '100%' },
  content: { flex: 1, minHeight: 0, minWidth: 0 },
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
  topTitle: { color: '#FFFFFF', fontSize: 18, fontWeight: '900' },
  burger: {
    backgroundColor: 'rgba(255,255,255,0.16)',
    borderRadius: 10,
    paddingHorizontal: 13,
    paddingVertical: 6,
  },
  burgerText: { color: '#FFFFFF', fontSize: 20, fontWeight: '900' },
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
  closeText: { color: '#43516A', fontSize: 18, fontWeight: '900' },
  menu: { flex: 1, backgroundColor: '#FFFFFF', paddingHorizontal: 14, paddingTop: 72 },
  brand: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: 10,
    paddingBottom: 14, borderBottomColor: '#E8ECF3', borderBottomWidth: 1,
  },
  brandMark: {
    width: 42, height: 42, borderRadius: 12, backgroundColor: '#0B3FA0',
    alignItems: 'center', justifyContent: 'center',
  },
  brandMarkText: { color: '#FFFFFF', fontSize: 20, fontWeight: '900' },
  brandLogo: { width: 44, height: 44, borderRadius: 12, backgroundColor: '#EEF2F8' },
  brandTitle: { color: '#14213D', fontSize: 19, fontWeight: '900', textAlign: 'right' },
  brandSub: { color: '#718096', fontSize: 12, textAlign: 'right', marginTop: 1 },
  search: {
    borderWidth: 1, borderColor: '#DDE4EF', borderRadius: 10,
    paddingHorizontal: 12, paddingVertical: 9, marginTop: 12,
    color: '#14213D', textAlign: 'right', fontSize: 14, backgroundColor: '#F8FAFD',
  },
  scroll: { flex: 1 },
  scrollContent: { paddingVertical: 10, paddingBottom: 28 },
  item: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    borderRadius: 10, paddingHorizontal: 10, paddingVertical: 11, marginTop: 2,
  },
  itemActive: { backgroundColor: '#E3EDFF' },
  iconCard: {
    width: 38, height: 38, borderRadius: 12, backgroundColor: '#FFFFFF',
    alignItems: 'center', justifyContent: 'center',
    borderColor: '#E8ECF3', borderWidth: 1,
    shadowColor: '#14213D', shadowOpacity: 0.12, shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 }, elevation: 2,
  },
  itemIcon: { fontSize: 20, textAlign: 'center' },
  itemLabel: {
    flex: 1, color: '#26324A', fontSize: 15, fontWeight: '700',
    textAlign: 'right', writingDirection: 'rtl',
  },
  chevron: { color: '#8A94A6', fontSize: 15, width: 16, textAlign: 'center' },
  textActive: { color: '#0B3FA0' },
  child: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    borderRadius: 8, paddingHorizontal: 12, paddingVertical: 9,
    marginRight: 26, marginTop: 1,
  },
  childLabel: {
    flex: 1, color: '#4A5568', fontSize: 14,
    textAlign: 'right', writingDirection: 'rtl',
  },
  childActive: { backgroundColor: '#E3EDFF' },
  childMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  tabsBar: { backgroundColor: '#FFFFFF', borderBottomColor: '#E3E9F2', borderBottomWidth: 1 },
  tabsContent: { flexDirection: 'row-reverse', gap: 6, paddingHorizontal: 12, paddingVertical: 6 },
  openTab: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: 6,
    backgroundColor: '#F6F8FC', borderColor: '#E3E9F2', borderWidth: 1,
    borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6,
  },
  openTabActive: { backgroundColor: '#E3EDFF', borderColor: '#246BFD' },
  openTabLabel: { color: '#43516A', fontSize: 13, fontWeight: '700' },
  empty: { color: '#718096', textAlign: 'right', marginTop: 14 },
  footer: {
    borderTopColor: '#E8ECF3', borderTopWidth: 1,
    paddingTop: 12, paddingBottom: 16,
  },
  footerUser: {
    color: '#718096', fontSize: 12, textAlign: 'right',
    writingDirection: 'rtl', marginBottom: 8,
  },
  signOutError: {
    color: '#C0394B', fontSize: 13, textAlign: 'right',
    writingDirection: 'rtl', marginBottom: 8,
  },
  signOutButton: {
    backgroundColor: '#FDECEC', borderColor: '#F5C6C6', borderWidth: 1,
    borderRadius: 12, paddingVertical: 13, alignItems: 'center',
  },
  signOutButtonDisabled: { opacity: 0.6 },
  signOutText: { color: '#B3261E', fontSize: 16, fontWeight: '900' },
});
