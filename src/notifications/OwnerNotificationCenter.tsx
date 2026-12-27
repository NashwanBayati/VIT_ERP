import { useEffect, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { debtTiming } from '../finance/reporting';
import { useCompanySession, type CompanySession } from '../session/CompanySession';
import { companyRepository } from '../company/repository';
import { readSetupProgress, writeSetupProgress } from '../onboarding/progressStorage';
import { requestWorkspaceNavigation } from '../components/useWorkspaceDraftGuard';
import { ACTIVITY_SOURCES, activityStorageKey, markReadIds, parseReadIds, type ActivitySource } from './activityModel';
import { subscribeOwnerActivity, subscribeDebtReminders, type FeedState, type DebtFeed } from './ownerActivityFeed';

const ACTIVITY_ROUTES: Record<ActivitySource, string> = {
  sales: '/sales?view=invoices', stockDeficits: '/sales?view=invoices', products: '/master-data/products', customers: '/master-data/customers',
  payments: '/debts', inventoryMovements: '/sales?view=stock', expenses: '/expenses',
};
const TIPS = [
  { title: 'حد أدنى للمخزون', caption: 'حدد حداً أدنى لكل منتج لتعرف متى تحتاج إلى إعادة الطلب.', href: '/master-data/products' },
  { title: 'سجل مصروفاتك', caption: 'سجل الإيجار والكهرباء والمصروفات حتى يكون حساب الأرباح أدق.', href: '/expenses' },
  { title: 'تحسين الربح', caption: 'قارن تكلفة شراء الصنف بسعر بيعه وهوامش الفواتير المسجلة. لا تخفّض السعر قبل حساب المصروفات؛ استخدم بيانات الأرباح المتاحة في الرئيسية.', href: '/' },
  { title: 'الصلاحيات', caption: 'راجع صلاحيات العاملين وامنح كل عامل ما يحتاجه لعمله فقط.', href: '/workers' },
];

export function OwnerNotificationCenter({ dark = false }: { dark?: boolean }) {
  const session = useCompanySession();
  if (session.role !== 'owner' && session.role !== 'admin') return null;
  return <Center key={activityStorageKey(session.companyId, session.user.uid)} session={session} dark={dark} />;
}
function Center({ session, dark }: { session: CompanySession; dark: boolean }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60000); return () => clearInterval(timer); }, []);
  const [feeds, setFeeds] = useState<Partial<Record<ActivitySource, FeedState>>>({});
  const [debt, setDebt] = useState<DebtFeed>({status:'loading',events:[],bounded:false});
  const [read, setRead] = useState<string[] | null>(null);
  const [readError, setReadError] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const readRef = useRef<string[] | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const key = activityStorageKey(session.companyId, session.user.uid);
  useEffect(() => {
    let active = true;
    const stop = subscribeOwnerActivity(session.companyId, session.user.uid, feed => {
      if (active) setFeeds(old => ({...old, [feed.source]: feed}));
    });
    const stopDebt = subscribeDebtReminders(session.companyId, feed => { if (active) setDebt(feed); });
    readSetupProgress(key).then(raw => {
      if (!active) return;
      const parsed = parseReadIds(raw); readRef.current = parsed; setRead(parsed);
    }).catch(() => { if (active) { readRef.current = []; setRead([]); setReadError(true); } });
    companyRepository().listMembers(session.companyId, {requireLive: true}).then(rows => {
      if (active) setNames(Object.fromEntries(rows.map(row => [row.id, row.displayName])));
    }).catch(() => undefined);
    return () => { active = false; stop(); stopDebt(); };
  }, [session.companyId, session.user.uid, key]);
  const events = [...new Map(ACTIVITY_SOURCES.flatMap(source => feeds[source]?.events ?? []).map(event => [event.id,event])).values()]
    .filter(event => event.date >= now - 7 * 86400000)
    .sort((a,b) => b.date - a.date);
  const loading = ACTIVITY_SOURCES.some(source => !feeds[source] || feeds[source]?.status === 'loading');
  const incomplete = ACTIVITY_SOURCES.some(source => feeds[source]?.status === 'unavailable');
  const unread = read === null ? 0 : events.filter(event => !read.includes(event.id)).length;
  const dueEvents = debt.events.flatMap(event => {
    const timing = debtTiming(event.due, new Date(now));
    return timing ? [{...event, timing}] : [];
  });
  const dueCount = dueEvents.length;
  const attentionCount = unread + dueCount;
  function markAll() {
    if (!readRef.current) return;
    const next = markReadIds(readRef.current, events.map(event => event.id));
    readRef.current = next; setRead(next);
    queue.current = queue.current.catch(() => undefined).then(() => writeSetupProgress(key, JSON.stringify(next)))
      .catch(() => { setReadError(true); });
  }
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={`إشعارات الشركة${attentionCount ? ' ' + attentionCount + ' تنبيه' : ''}`}
      onPress={() => setOpen(true)} style={[styles.bell, dark && styles.bellDark]}>
      <Text style={[styles.bellText, dark && {color:'#fff'}]}>🔔{!dark ? ' الإشعارات' : ''}</Text>
      {!!attentionCount && <Text style={styles.badge}>{attentionCount}</Text>}
    </Pressable>
    <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
      <View style={styles.overlay}>
        <View style={styles.panel}>
          <View style={styles.header}>
            <Text style={styles.title}>🔔 إشعارات الشركة</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="إغلاق الإشعارات" onPress={() => setOpen(false)} style={styles.action}><Text style={styles.actionText}>إغلاق ✕</Text></Pressable>
          </View>
          <ScrollView style={{flex:1,minHeight:0}} contentContainerStyle={{paddingBottom:12}} keyboardShouldPersistTaps="handled">
            <Text style={styles.subtitle}>آخر نشاط العاملين وتنبيهات نقص الجرد — آخر ٧ أيام</Text>
            <Text style={styles.caption}>عرض حديث محدود، وليس سجل تدقيق كامل. الإشعارات تتحدث داخل التطبيق حين يكون متصلاً.</Text>
            <Pressable disabled={!unread} accessibilityRole="button" onPress={markAll} style={[styles.action, !unread && {opacity:.5}]}>
              <Text style={styles.actionText}>تحديد المعروض كمقروء ({unread})</Text>
            </Pressable>
            {loading && <Text style={styles.caption}>جارٍ تحميل النشاط…</Text>}
            {incomplete && <Text style={styles.warning}>بعض بيانات النشاط غير متاحة حالياً. لا يمكن تأكيدها دون اتصال أو صلاحية.</Text>}
            {readError && <Text style={styles.warning}>تعذر حفظ حالة القراءة على هذا الجهاز.</Text>}
            {!loading && !events.length && !incomplete && <Text style={styles.caption}>لا يوجد نشاط حديث ضمن السجلات المعروضة.</Text>}
            {events.map(event => {
              const isRead = read?.includes(event.id);
              return <Pressable key={event.id} accessibilityRole="button" style={[styles.card, !isRead && styles.unread]}
                onPress={() => {setOpen(false); requestWorkspaceNavigation(() => router.navigate(ACTIVITY_ROUTES[event.source] as never));}}>
                <Text style={styles.eventTitle}>{!isRead ? '● ' : ''}{event.title}</Text>
                <Text style={styles.detail}>{event.description}</Text>
                <Text style={styles.caption}>بواسطة: {Object.prototype.hasOwnProperty.call(names,event.actor) ? names[event.actor] : event.actor === session.user.uid ? 'أنت' : 'عضو آخر'}
                  {' · '}{new Date(event.date).toLocaleString('ar-IQ-u-nu-latn',{timeZone:'Asia/Baghdad'})}</Text>
              </Pressable>;
            })}
            <Text style={styles.subtitle}>📦 تنبيهات المخزون</Text>
            <Pressable accessibilityRole="button" style={styles.card} onPress={() => {
              setOpen(false); requestWorkspaceNavigation(() => router.navigate('/'));
            }}><Text style={styles.eventTitle}>راجع المنتجات منخفضة المخزون</Text>
              <Text style={styles.detail}>تظهر الكميات المنخفضة حسب المخزن في الرئيسية، ويظهر التنبيه فور تأكيد فاتورة البيع.</Text>
            </Pressable>
            <Text style={styles.subtitle}>⏰ تذكيرات الديون</Text>
            <Text style={styles.caption}>ديون متأخرة أو تستحق خلال ٣ أيام، ضمن الفواتير غير المسددة التي تم جلبها.</Text>
            {debt.status === 'loading' && <Text style={styles.caption}>جارٍ التحقق من مواعيد الديون…</Text>}
            {debt.status === 'unavailable' && <Text style={styles.warning}>تعذر تأكيد تذكيرات الديون حالياً.</Text>}
            {debt.status === 'live' && !dueEvents.length && <Text style={styles.caption}>لا توجد تذكيرات ضمن الفواتير المعروضة.</Text>}
            {debt.bounded && <Text style={styles.caption}>العرض محدود إلى ٤٠ فاتورة؛ قد توجد ديون أخرى.</Text>}
            {dueEvents.slice(0,8).map(event => <Pressable key={event.id} style={styles.card} accessibilityRole="button"
              onPress={() => {setOpen(false); requestWorkspaceNavigation(() => router.navigate('/debts'));}}>
              <Text style={styles.eventTitle}>{event.timing === 'overdue' ? '⚠️ متأخر' : '⏰ قريب الاستحقاق'} · {event.invoice}</Text>
              <Text style={styles.detail}>{event.customer || 'عميل'} · {event.remaining.toLocaleString('en-US')} د.ع</Text>
              <Text style={styles.caption}>الاستحقاق: {event.due.toLocaleDateString('ar-IQ-u-nu-latn',{timeZone:'Asia/Baghdad'})}</Text>
            </Pressable>)}
            <Pressable accessibilityRole="button" style={styles.action} onPress={() => {setOpen(false); requestWorkspaceNavigation(() => router.navigate('/debts'));}}>
              <Text style={styles.actionText}>فتح شاشة الديون الكاملة</Text>
            </Pressable>
            {!!feeds.sales?.margins?.length && <>
              <Text style={styles.subtitle}>📊 فرصة لتحسين سعر البيع</Text>
              <Text style={styles.caption}>من آخر الفواتير المسجلة المعروضة التي لها تكلفة شراء محفوظة وقت البيع، وليس صافي الربح للشركة.</Text>
              {feeds.sales.margins.slice(0,3).map(warning => <Pressable key={warning.id} accessibilityRole="button" style={styles.card}
                onPress={() => {setOpen(false); requestWorkspaceNavigation(() => router.navigate('/sales?view=invoices'));}}>
                <Text style={styles.eventTitle}>راجع تسعير فاتورة {warning.invoice}</Text>
                <Text style={styles.detail}>تكلفة الشراء المسجلة أعلى من إجمالي البيع بـ {warning.loss.toLocaleString('en-US')} د.ع (قبل المصروفات).</Text>
                <Text style={styles.caption}>راجع السعر والخصومات وتكلفة الشراء، وإذا كانت بيانات التكلفة غير صحيحة صححها.</Text>
              </Pressable>)}
            </>}
            <Text style={styles.subtitle}>💡 نصائح عامة مفيدة</Text>
            {TIPS.map(tip => <Pressable accessibilityRole="button" key={tip.href} style={styles.card} onPress={() => {
              setOpen(false); requestWorkspaceNavigation(() => router.navigate(tip.href as never));
            }}><Text style={styles.eventTitle}>{tip.title} ›</Text><Text style={styles.detail}>{tip.caption}</Text></Pressable>)}
            <Text style={styles.caption}>حالة القراءة خاصة بهذا الحساب والشركة على هذا الجهاز.</Text>
          </ScrollView>
        </View>
      </View>
    </Modal>
  </>;
}
const styles = StyleSheet.create({
  bell: {minHeight:44, paddingHorizontal:10, flexDirection:'row-reverse', gap:5, alignItems:'center', justifyContent:'center', borderRadius:10, backgroundColor:'#E8F0FF'},
  bellDark: {backgroundColor:'rgba(255,255,255,.16)'},
  bellText: {color:'#165BC4', fontWeight:'800', fontSize:14},
  badge: {borderRadius:20, overflow:'hidden', backgroundColor:'#B3261E', color:'#fff', paddingHorizontal:6, paddingVertical:2, fontSize:11, fontWeight:'800'},
  overlay: {flex:1, backgroundColor:'rgba(10,20,40,.5)', alignItems:'center', justifyContent:'center', padding:12},
  panel: {backgroundColor:'#F7F9FD', width:'100%', maxWidth:580, height:'82%', borderRadius:18, padding:14},
  header: {flexDirection:'row-reverse', alignItems:'center', justifyContent:'space-between', gap:8},
  title: {fontSize:18, fontWeight:'900', color:'#17344F', textAlign:'right', flex:1},
  action: {minHeight:44, justifyContent:'center', alignItems:'center', paddingHorizontal:12, borderRadius:9, backgroundColor:'#E8F0FF', marginVertical:6},
  actionText: {color:'#165BC4', fontWeight:'800'},
  subtitle: {fontSize:15, fontWeight:'900', color:'#17344F', textAlign:'right', marginTop:14, marginBottom:4},
  caption: {color:'#596C83', fontSize:12, textAlign:'right', lineHeight:20, marginVertical:3},
  detail: {color:'#233B56', fontSize:14, textAlign:'right', marginVertical:4},
  warning: {color:'#925500', backgroundColor:'#FFF2D8', padding:8, borderRadius:8, marginVertical:6, textAlign:'right'},
  card: {padding:12, marginTop:8, borderRadius:12, borderWidth:1, borderColor:'#D6E0EB', backgroundColor:'#fff'},
  unread: {backgroundColor:'#EBF2FF', borderRightColor:'#246BFD', borderRightWidth:3},
  eventTitle: {fontWeight:'900', fontSize:14, textAlign:'right', color:'#17344F'},
});
