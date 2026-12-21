import { StatusBar } from 'expo-status-bar';
import { Link } from 'expo-router';
import { Alert, AppState, Linking, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { subscribeSalesFeed, type SalesFeedState } from './salesFeed';
import { definitions, type MasterKind } from '../masterData/definitions';

const whatsappNumber = process.env.EXPO_PUBLIC_WHATSAPP_NUMBER ?? '96412345678';
const whatsappMessage =
  process.env.EXPO_PUBLIC_WHATSAPP_MESSAGE ??
  'Hallo, ich möchte eine zusätzliche VIT-Lizenz für meine Firma kaufen.';

type DashboardBannerProps = {
  title: string;
  description: string;
  icon: string;
  children?: ReactNode;
};

function DashboardBanner({ title, description, icon, children }: DashboardBannerProps) {
  return (
    <View style={styles.banner}>
      <View style={styles.bannerHeading}>
        <Text style={styles.icon}>{icon}</Text>
        <View style={styles.bannerContent}>
          <Text style={styles.bannerTitle}>{title}</Text>
          <Text style={styles.bannerDescription}>{description}</Text>
        </View>
      </View>
      {children}
    </View>
  );
}

const numberFormat = new Intl.NumberFormat('ar-IQ');

function SalesSummaryBanner({ companyId }: { companyId: string }) {
  const [state, setState] = useState<SalesFeedState>({ status: 'loading' });

  useEffect(() => {
    let unsubscribe = subscribeSalesFeed(companyId, setState);
    const appState = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        unsubscribe();
        unsubscribe = subscribeSalesFeed(companyId, setState);
      }
    });
    return () => {
      appState.remove();
      unsubscribe();
    };
  }, [companyId]);

  const messages: Record<Exclude<SalesFeedState['status'], 'ready'>, string> = {
    loading: 'جارٍ تحميل بيانات المبيعات...',
    unavailable: 'يلزم إعداد بيانات المبيعات وصلاحيات عرضها قبل حساب الإجمالي.',
    offline: 'تعذر التحقق من البيانات. تحقق من اتصال الإنترنت.',
    denied: 'لا تملك صلاحية عرض المبيعات.',
    error: 'تعذر تحميل بيانات المبيعات بصورة صحيحة. حاول لاحقاً.',
    'too-many': 'حجم المبيعات كبير للعرض المباشر. يلزم تفعيل الملخصات المجمّعة.',
  };

  return (
    <View style={styles.salesBanner}>
      <Text style={styles.salesTitle}>إجمالي مبيعات اليوم</Text>
      {state.status === 'ready' ? (
        <>
          <Text style={styles.salesUnavailable}>{numberFormat.format(state.summary.total)} د.ع</Text>
          <Text style={styles.salesDescription}>
            {state.summary.count === 0
              ? 'لا توجد مبيعات مسجلة اليوم.'
              : `عدد المبيعات: ${numberFormat.format(state.summary.count)}`}
          </Text>
          <Text style={styles.salesDescription}>
            نقدي: {numberFormat.format(state.summary.cashAmount)} د.ع · آجل: {numberFormat.format(state.summary.creditAmount)} د.ع
          </Text>
          <Text style={styles.salesDescription}>
            {state.summary.percentageChange === null
              ? 'المقارنة بالأمس غير متاحة.'
              : `مقارنة بالأمس: ${state.summary.percentageChange > 0 ? '↑' : state.summary.percentageChange < 0 ? '↓' : '–'} ${numberFormat.format(Math.abs(Number(state.summary.percentageChange.toFixed(1))))}٪`}
          </Text>
          <Text style={styles.salesDescription}>
            آخر تحديث: {state.updatedAt.toLocaleTimeString('ar-IQ', { timeZone: 'Asia/Baghdad', hour: '2-digit', minute: '2-digit' })}
          </Text>
        </>
      ) : (
        <>
          <Text style={styles.salesUnavailable}>البيانات غير متاحة حالياً</Text>
          <Text style={styles.salesDescription}>{messages[state.status]}</Text>
        </>
      )}
    </View>
  );
}

function SubscriptionBanner({ trialEndsAt }: { trialEndsAt?: Date }) {
  return (
    <DashboardBanner
      icon="📋"
      title="الاشتراك"
      description={trialEndsAt
        ? `فترة الاختبار العامة حتى ${trialEndsAt.toLocaleString('ar-IQ', { timeZone: 'Asia/Baghdad', dateStyle: 'medium', timeStyle: 'short' })}. ستُحدد إجراءات ما بعد الاختبار لاحقاً.`
        : 'بيانات الاشتراك غير متاحة حالياً. لم يتم تأكيد حالة التجربة أو التجديد.'}
    />
  );
}

function SmartAlertBanner() {
  return (
    <DashboardBanner
      icon="🔔"
      title="التنبيهات الذكية"
      description="ستظهر التنبيهات هنا عند توفر بيانات مؤكدة."
    />
  );
}

function BusinessInsightsBanner() {
  return (
    <DashboardBanner
      icon="💡"
      title="نصائح لنشاطك"
      description="ستظهر النصائح عند توفر بيانات كافية للتحليل."
    />
  );
}

function QuickActionsSection() {
  return (
    <View style={styles.banner}>
      <Text style={styles.bannerTitle}>⚡ الإجراءات السريعة</Text>
      <Text style={styles.bannerDescription}>أنشئ فاتورة بيع واخصم المخزون، أو أدخل كمية مخزون جديدة.</Text>
      <Link href="/sales" asChild>
        <Pressable accessibilityRole="button" style={styles.salesLink}>
          <Text style={styles.salesLinkText}>🧾 المبيعات والمخزون</Text>
        </Pressable>
      </Link>
    </View>
  );
}

function MasterDataSection() {
  const kinds: MasterKind[] = ['customers', 'products', 'warehouses', 'suppliers'];
  return (
    <View style={styles.banner}>
      <Text style={styles.bannerTitle}>إدارة النشاط</Text>
      <Text style={styles.bannerDescription}>العملاء والمنتجات والمخازن والموردون</Text>
      <View style={styles.masterGrid}>
        {kinds.map((kind) => (
          <Link key={kind} href={{ pathname: '/master-data/[kind]', params: { kind } }} asChild>
            <Pressable accessibilityRole="button" style={styles.masterLink}>
              <Text style={styles.masterIcon}>{definitions[kind].icon}</Text>
              <Text style={styles.masterText}>{definitions[kind].title}</Text>
            </Pressable>
          </Link>
        ))}
      </View>
    </View>
  );
}

function LicenseContact() {
  const openWhatsApp = async () => {
    try {
      await Linking.openURL(
        `https://wa.me/${whatsappNumber}?text=${encodeURIComponent(whatsappMessage)}`,
      );
    } catch (error: unknown) {
      console.error('Unable to open WhatsApp:', error);
      Alert.alert('WhatsApp', 'تعذر فتح واتساب. حاول مرة أخرى.');
    }
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="التواصل عبر واتساب لشراء ترخيص"
      onPress={openWhatsApp}
      style={styles.contact}
    >
      <Text style={styles.icon}>💬</Text>
      <View style={styles.bannerContent}>
        <Text style={styles.bannerTitle}>شراء ترخيص جديد</Text>
        <Text style={styles.bannerDescription}>تواصل معنا عبر واتساب</Text>
      </View>
      <Text style={styles.contactArrow}>‹</Text>
    </Pressable>
  );
}

export function Dashboard({ email, companyId, trialEndsAt }: { email: string | null; companyId: string; trialEndsAt?: Date }) {
  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <Text style={styles.logo}>VIT</Text>
          <View style={styles.headerText}>
            <Text style={styles.greeting}>مرحباً بك</Text>
            {email && <Text style={styles.userName}>{email}</Text>}
          </View>
        </View>
        <SalesSummaryBanner key={companyId} companyId={companyId} />
        <MasterDataSection />
        <LicenseContact />
        <QuickActionsSection />
        <SmartAlertBanner />
        <SubscriptionBanner trialEndsAt={trialEndsAt} />
        <BusinessInsightsBanner />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    backgroundColor: '#F6F8FC',
    flex: 1,
  },
  content: {
    alignSelf: 'center',
    maxWidth: 720,
    paddingBottom: 32,
    paddingHorizontal: 20,
    paddingTop: 24,
    width: '100%',
  },
  header: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 24,
  },
  headerText: {
    flex: 1,
    marginLeft: 16,
  },
  logo: {
    color: '#246BFD',
    fontSize: 26,
    fontWeight: '800',
  },
  greeting: {
    color: '#718096',
    fontSize: 14,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  userName: {
    color: '#14213D',
    fontSize: 16,
    fontWeight: '700',
    marginTop: 4,
    textAlign: 'right',
  },
  salesBanner: {
    backgroundColor: '#246BFD',
    borderRadius: 22,
    padding: 20,
  },
  salesTitle: {
    color: '#D9E5FF',
    fontSize: 14,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  salesUnavailable: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '700',
    marginTop: 12,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  salesDescription: {
    color: '#D9E5FF',
    fontSize: 13,
    lineHeight: 21,
    marginTop: 8,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  banner: {
    backgroundColor: '#FFFFFF',
    borderColor: '#E8ECF3',
    borderRadius: 17,
    borderWidth: 1,
    marginTop: 14,
    padding: 16,
  },
  bannerHeading: {
    alignItems: 'flex-start',
    flexDirection: 'row-reverse',
  },
  masterGrid: { flexDirection: 'row-reverse', flexWrap: 'wrap', marginHorizontal: -4, marginTop: 8 },
  masterLink: { alignItems: 'center', backgroundColor: '#F2F6FF', borderRadius: 12, flexGrow: 1, margin: 4, minWidth: '43%', padding: 14 },
  masterIcon: { fontSize: 22 },
  masterText: { color: '#246BFD', fontWeight: '700', marginTop: 6, textAlign: 'center' },
  bannerContent: {
    flex: 1,
    marginHorizontal: 12,
  },
  bannerTitle: {
    color: '#14213D',
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  bannerDescription: {
    color: '#718096',
    fontSize: 13,
    lineHeight: 21,
    marginTop: 5,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  icon: {
    fontSize: 21,
  },
  contact: {
    alignItems: 'center',
    backgroundColor: '#E8F8F1',
    borderRadius: 17,
    flexDirection: 'row-reverse',
    marginTop: 14,
    padding: 16,
  },
  contactArrow: {
    color: '#138A4A',
    fontSize: 26,
  },

  salesLink: {
    alignItems: 'center',
    backgroundColor: '#246BFD',
    borderRadius: 12,
    marginTop: 14,
    padding: 14,
  },
  salesLinkText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
});
