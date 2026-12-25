import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { router, useRootNavigationState } from 'expo-router';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  registerWithEmail,
  sendPasswordReset,
  signInWithEmail,
  signOut,
  subscribeAuth,
  type AuthUser,
} from './src/auth';
import { hasDemoCompanyAccess } from './src/data/companyAccess';
import { getTrialCompany, type OwnerSetup } from './src/data/trialCompany';
import { FirstRunOnboarding } from './src/onboarding/FirstRunOnboarding';
import { getFirebaseApp } from './src/firebase';
import { CompanySessionContext } from './src/session/CompanySession';
import { companyRepository, normalizeWhatsApp, parseInvite, workerLoginEmail, type InviteRef } from './src/company/repository';
import { ALL_PERMISSIONS, type MemberRole, type Permissions } from './src/company/permissions';

const colors = {
  background: '#F6F8FC',
  card: '#FFFFFF',
  ink: '#14213D',
  muted: '#718096',
  primary: '#246BFD',
  primarySoft: '#E8F0FF',
  green: '#16A878',
  greenSoft: '#E4F8F1',
  orange: '#EF9847',
  orangeSoft: '#FFF1E3',
  border: '#E8ECF3',
};

const TRIAL_ONBOARDING_ENABLED = true;

export default function App({ children }: { children: ReactNode }) {
  const [authUser, setAuthUser] = useState<AuthUser | null | undefined>(undefined);
  const [companyState, setCompanyState] = useState<{
    uid: string;
    status: 'loading' | 'ready' | 'pending' | 'error';
    companyId?: string;
    trialEndsAt?: Date;
    role?: MemberRole;
    permissions?: Permissions;
    displayName?: string;
    companyName?: string;
    ownerUsername?: string;
    onboardingStatus?: 'pending' | 'completed' | 'skipped';
    onboardingStep?: number;
    message?: string;
  } | null>(null);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [authError, setAuthError] = useState<string | null>(null);
  const pendingInvite = useRef<InviteRef | null>(null);
  const pendingOwnerSetup = useRef<OwnerSetup | null>(null);
  const [inviteFromLink, setInviteFromLink] = useState<InviteRef | null>(null);
  const postOnboardingRoute = useRef<{ uid: string; href: string } | null>(null);
  const rootNavigation = useRootNavigationState();
  useEffect(() => {
    const pending = postOnboardingRoute.current;
    if (!pending || !rootNavigation?.key || companyState?.status !== 'ready'
      || companyState.onboardingStatus === 'pending') return;
    postOnboardingRoute.current = null;
    if (companyState.uid === pending.uid) {
      // The setup screen is outside the authenticated Stack. Wait for the
      // Stack to mount before opening a form selected in first-run setup.
      router.navigate(pending.href as never);
    }
  }, [rootNavigation?.key, companyState?.status, companyState?.uid, companyState?.onboardingStatus]);


  useEffect(() => {
    const capture = (url: string | null | undefined) => {
      if (!url) return;
      const invite = parseInvite(url);
      if (invite) {
        pendingInvite.current = invite;
        setInviteFromLink(invite);
        // Keep the invite for this browser session: signing in from the
        // login tab or reloading must not lose it, otherwise the worker
        // falls through to the owner flow and acceptance never runs.
        try {
          (globalThis as { sessionStorage?: Storage }).sessionStorage
            ?.setItem('vitPendingInvite', url);
        } catch { /* native / storage unavailable */ }
      }
    };
    const location = (globalThis as { location?: { href: string } }).location;
    capture(location?.href ?? null);
    if (!pendingInvite.current) {
      try {
        capture((globalThis as { sessionStorage?: Storage }).sessionStorage
          ?.getItem('vitPendingInvite') ?? null);
      } catch { /* native / storage unavailable */ }
    }
    Linking.getInitialURL().then(capture).catch(() => undefined);
    const subscription = Linking.addEventListener('url', (event) => capture(event.url));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    getFirebaseApp();
    return subscribeAuth((user) => {
      setCompanyState(null);
      setAuthUser(user);
    });
  }, []);

  useEffect(() => {
    if (!authUser) return;
    let active = true;
    const uid = authUser.uid;
    setCompanyState({ uid, status: 'loading' });

    async function resolveCompany() {
      const repo = companyRepository();
      // 1) Worker opening an invitation link: join that shop first.
      if (pendingInvite.current) {
        const invite = pendingInvite.current;
        const member = await repo.acceptInvitation(invite, authUser!);
        pendingInvite.current = null;
        try {
          (globalThis as { sessionStorage?: Storage }).sessionStorage
            ?.removeItem('vitPendingInvite');
        } catch { /* native / storage unavailable */ }
        const trialEndsAt = await repo.companyTrialEndsAt(invite.companyId).catch(() => undefined);
        return {
          companyId: invite.companyId, trialEndsAt,
          role: member.role, permissions: member.permissions, displayName: member.displayName,
        };
      }
      // 2) Worker who already accepted: their account is linked to the shop.
      const linked = await repo.linkedCompanyId(uid).catch(() => null);
      if (linked) {
        const member = await repo.myMember(linked, uid);
        if (!member || member.status !== 'active') return null;
        const trialEndsAt = await repo.companyTrialEndsAt(linked).catch(() => undefined);
        return {
          companyId: linked, trialEndsAt,
          role: member.role, permissions: member.permissions, displayName: member.displayName,
        };
      }
      // A worker account without an invitation/link must never fall
      // through to owner trial-company creation (that path is denied by
      // the rules for worker accounts and masks the real invite state).
      if (authUser!.email?.endsWith('@workers.vit-erp.app')) return null;
      // 3) Shop owner: own trial company, exactly as before.
      if (!TRIAL_ONBOARDING_ENABLED) {
        const hasAccess = await hasDemoCompanyAccess();
        return hasAccess
          ? { companyId: 'nashwan90-demo', trialEndsAt: undefined, role: 'owner' as MemberRole, permissions: ALL_PERMISSIONS }
          : null;
      }
      const usernameFromEmail = authUser!.email?.endsWith('@owners.vit-erp.app')
        ? authUser!.email.slice(0, -'@owners.vit-erp.app'.length) : undefined;
      const trial = await getTrialCompany(uid, {
        ...pendingOwnerSetup.current,
        username: pendingOwnerSetup.current?.username ?? usernameFromEmail,
      });
      pendingOwnerSetup.current = null;
      const member = await repo.myMember(trial.companyId, uid).catch(() => null);
      return {
        ...trial,
        role: member?.role ?? ('owner' as MemberRole),
        permissions: member?.permissions ?? ALL_PERMISSIONS,
        displayName: member?.displayName,
      };
    }

    resolveCompany()
      .then((company) => {
        if (!active) return;
        setCompanyState(company
          ? { uid, status: 'ready', ...company }
          : {
            uid, status: 'pending',
            message: 'حسابك موقوف أو غير مرتبط بمحل. تواصل مع صاحب المحل.',
          });
      })
      .catch((error: unknown) => {
        console.error('Company access check failed:', error);
        if (active) {
          setCompanyState({
            uid, status: 'error',
            message: error instanceof Error && /[\u0600-\u06FF]/.test(error.message)
              ? error.message
              : `تعذر قبول الدعوة/التحقق من الوصول. اطلب دعوة جديدة من صاحب المحل. (${(error as { code?: string })?.code ?? 'unknown'})`,
          });
        }
      });
    return () => {
      active = false;
    };
  }, [authUser, checkAttempt]);

  if (authUser === undefined) return <LoadingScreen />;
  if (!authUser) {
    return (
      <LoginScreen
        error={authError}
        onError={setAuthError}
        inviteFromLink={inviteFromLink}
        onInvite={(invite) => { pendingInvite.current = invite; }}
        onOwnerSetup={(setup) => { pendingOwnerSetup.current = setup; }}
      />
    );
  }
  if (!companyState || companyState.uid !== authUser.uid || companyState.status === 'loading') {
    return <LoadingScreen />;
  }
  if (companyState.status !== 'ready' || !companyState.companyId) {
    return (
      <CompanyAccessScreen
        email={authUser.email}
        message={companyState.message}
        hasError={companyState.status === 'error'}
        onRetry={() => setCheckAttempt((attempt) => attempt + 1)}
      />
    );
  }

  if (companyState.role === 'owner' && companyState.onboardingStatus === 'pending') {
    return (
      <FirstRunOnboarding
        companyId={companyState.companyId}
        companyName={companyState.companyName ?? 'شركتي'}
        username={companyState.ownerUsername}
        initialStep={companyState.onboardingStep ?? 0}
        onDone={(status, href) => {
          if (href) postOnboardingRoute.current = { uid: authUser.uid, href };
          setCompanyState((current) => current && ({
            ...current, onboardingStatus: status, onboardingStep: 3,
          }));
        }}
      />
    );
  }

  return (
    <CompanySessionContext.Provider value={{
      user: authUser,
      companyId: companyState.companyId,
      trialEndsAt: companyState.trialEndsAt,
      role: companyState.role ?? 'owner',
      permissions: companyState.permissions ?? ALL_PERMISSIONS,
      displayName: companyState.displayName,
    }}>
      {children}
    </CompanySessionContext.Provider>
  );
}

function CompanyAccessScreen({
  email,
  message,
  hasError,
  onRetry,
}: {
  email: string | null;
  message?: string;
  hasError: boolean;
  onRetry: () => void;
}) {
  const [error, setError] = useState<string | null>(null);

  const handleSignOut = async () => {
    setError(null);
    try {
      await signOut();
    } catch (signOutError: unknown) {
      console.error('Sign out failed:', signOutError);
      setError('تعذر تسجيل الخروج. حاول مرة أخرى.');
    }
  };

  return (
    <SafeAreaView style={styles.loginSafeArea}>
      <View style={styles.loginCard}>
        <Text style={styles.loginLogo}>VIT</Text>
        <Text style={styles.loginTitle}>
          {hasError ? 'تعذر التحقق من الوصول' : 'بانتظار تفعيل الحساب'}
        </Text>
        <Text style={styles.loginCaption}>{email}</Text>
        <Text style={styles.loginCaption}>
          {message ?? (hasError
            ? TRIAL_ONBOARDING_ENABLED
              ? 'تعذر تجهيز شركة الاختبار. تحقق من اتصال الإنترنت وتواصل مع الدعم إذا استمرت المشكلة.'
              : 'تحقق من اتصال الإنترنت وحاول مرة أخرى.'
            : 'تم تسجيل الدخول، لكن حسابك لا يملك صلاحية الوصول إلى الشركة التجريبية. تواصل مع مسؤول VIT لتفعيل الوصول.')}
        </Text>
        {error && <Text style={styles.loginError}>{error}</Text>}
        <Pressable onPress={onRetry} style={styles.loginButton}>
          <Text style={styles.loginButtonText}>إعادة التحقق</Text>
        </Pressable>
        <Pressable onPress={handleSignOut} style={styles.changePhoneButton}>
          <Text style={styles.changePhoneText}>تسجيل الخروج</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

function LoadingScreen() {
  return (
    <SafeAreaView style={styles.loginSafeArea}>
      <ActivityIndicator color={colors.primary} size="large" />
      <Text style={styles.loadingText}>جارٍ تحميل بيانات VIT...</Text>
    </SafeAreaView>
  );
}

function authErrorMessage(error: unknown): string {
  const code = (error as { code?: string })?.code ?? '';
  const known: Record<string, string> = {
    'auth/email-already-in-use': 'هذا الحساب منشأ سابقاً. جرّب تسجيل الدخول بنفس كلمة المرور، أو اطلب دعوة جديدة من صاحب المحل.',
    'auth/weak-password': 'كلمة المرور ضعيفة. اختر كلمة مرور من 6 أحرف على الأقل.',
    'auth/invalid-email': 'صيغة البريد/ID غير صحيحة. تأكد من رابط الدعوة.',
    'auth/invalid-credential': 'كلمة المرور غير صحيحة لهذا الحساب.',
    'auth/wrong-password': 'كلمة المرور غير صحيحة لهذا الحساب.',
    'auth/user-not-found': 'الحساب غير موجود. افتح رابط الدعوة أول مرة لإنشاء الحساب.',
    'auth/operation-not-allowed': 'إنشاء الحساب بالبريد غير مفعّل في Firebase. تواصل مع صاحب المحل.',
    'auth/network-request-failed': 'تعذر الاتصال بالإنترنت. تحقق من الاتصال وحاول مجدداً.',
    'auth/too-many-requests': 'محاولات كثيرة. انتظر قليلاً ثم حاول مجدداً.',
    'permission-denied': 'رفض Firebase قبول الدعوة (صلاحيات). قد تكون الدعوة مستخدمة/منتهية أو القواعد غير محدثة؛ اطلب دعوة جديدة.',
  };
  const base = known[code] ?? 'تعذر إنشاء الحساب/تسجيل الدخول. حاول مجدداً أو اطلب دعوة جديدة من صاحب المحل.';
  return code ? `${base} (${code})` : base;
}

function LoginScreen({
  error,
  onError,
  inviteFromLink,
  onInvite,
  onOwnerSetup,
}: {
  error: string | null;
  onError: (message: string | null) => void;
  inviteFromLink: InviteRef | null;
  onInvite: (invite: InviteRef) => void;
  onOwnerSetup: (setup: OwnerSetup) => void;
}) {
  const [who, setWho] = useState<'owner' | 'worker'>(inviteFromLink ? 'worker' : 'owner');
  const [mode, setMode] = useState<'login' | 'register'>(inviteFromLink ? 'register' : 'login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [inviteText, setInviteText] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [showRecovery, setShowRecovery] = useState(false);
  const [recoveryPhone, setRecoveryPhone] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [codeRequested, setCodeRequested] = useState(false);

  const forgotPassword = async () => {
    setNotice(null);
    if (who === 'worker') {
      setShowRecovery(true);
      onError(null);
      setNotice(
        'العامل ما عنده إيميل حقيقي بالنظام. عندك طريقتين: كود تحقق على رقم الواتساب ' +
        'المسجل عند صاحب المحل (بالأسفل)، أو تطلب من صاحب المحل/المدير دعوة جديدة ' +
        'ويوقف حسابك القديم.',
      );
      return;
    }
    const target = email.trim();
    if (!target || !target.includes('@')) {
      onError('اكتب إيميلك أولاً في خانة البريد، وبعدها اضغط «نسيت كلمة المرور؟».');
      return;
    }
    setIsBusy(true); onError(null);
    try {
      await sendPasswordReset(target);
      setNotice(
        `أرسلنا رابط إعادة تعيين كلمة المرور إلى ${target}. افتح الإيميل واضغط الرابط ` +
        'وضع كلمة مرور جديدة، وبعدها سجّل الدخول بها. إذا ما وصلك، شيّك مجلد الرسائل غير المرغوبة.',
      );
    } catch (resetError: unknown) {
      onError(authErrorMessage(resetError));
    } finally { setIsBusy(false); }
  };

  // WhatsApp recovery: the registered number receives a verification
  // code from the server function, which checks it against the number
  // saved in the company profile / worker invitation. Sending needs a
  // WhatsApp Business API provider configured on the server; until
  // then the function answers not_configured and we say so honestly
  // instead of pretending a code was sent.
  const callRecovery = async (name: string, data: Record<string, string>) => {
    const projectId = process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID ?? '';
    const response = await fetch(
      `https://us-central1-${projectId}.cloudfunctions.net/${name}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data }),
      },
    );
    const payload = await response.json().catch(() => null) as
      { result?: Record<string, unknown>; error?: { message?: string } } | null;
    if (!response.ok || !payload?.result) {
      throw new Error(payload?.error?.message ?? `recovery-${response.status}`);
    }
    return payload.result;
  };

  const requestWhatsAppCode = async () => {
    setNotice(null); onError(null);
    const phone = normalizeWhatsApp(recoveryPhone);
    if (!phone) {
      onError('اكتب رقم الواتساب المسجل الصحيح، مثل 07701234567.');
      return;
    }
    setIsBusy(true);
    try {
      const result = await callRecovery('requestWhatsAppPasswordRecovery', { phone });
      if (result.status === 'sent') {
        setCodeRequested(true);
        setNotice('إذا كان الرقم مسجلاً ومتاحاً للاستعادة، سيصلك كود تحقق عبر واتساب صالح لمدة 10 دقائق. انتظر دقيقة قبل إعادة الطلب.');
      } else {
        setNotice(
          'خدمة كود الواتساب بعدها غير مفعّلة (تحتاج ربط WhatsApp Business API). ' +
          'حالياً يمكن استرجاع الحساب المرتبط ببريد حقيقي بالإيميل؛ ويمكن للعامل طلب المساعدة من المدير.',
        );
      }
    } catch {
      setNotice(
        'تعذر طلب الكود حالياً. حاول لاحقاً، أو استخدم طريقة الاستعادة المتاحة لحسابك. ' +
        'حالياً يمكن استرجاع الحساب المرتبط ببريد حقيقي بالإيميل؛ ويمكن للعامل طلب المساعدة من المدير.',
      );
    } finally { setIsBusy(false); }
  };

  const verifyWhatsAppCode = async () => {
    setNotice(null); onError(null);
    const phone = normalizeWhatsApp(recoveryPhone);
    if (!phone || !/^[0-9]{6}$/.test(recoveryCode.trim())) {
      onError('اكتب رقم الواتساب المسجل وكود التحقق المكوّن من 6 أرقام.');
      return;
    }
    setIsBusy(true);
    try {
      const result = await callRecovery('verifyWhatsAppPasswordRecovery', {
        phone, code: recoveryCode.trim(),
      });
      if (result.status === 'verified' && typeof result.resetLink === 'string') {
        setNotice('تم التحقق من رقمك ✓ نفتح لك رابط وضع كلمة مرور جديدة.');
        await Linking.openURL(result.resetLink);
      } else {
        onError('الكود غير صحيح أو منتهي أو تجاوزت حد المحاولات. انتظر قبل طلب كود جديد.');
      }
    } catch {
      onError('تعذر التحقق من الكود. تأكد من الرقم والكود وحاول مجدداً.');
    } finally { setIsBusy(false); }
  };

  const submitLogin = async () => {
    let loginEmail = email.trim();
    if (who === 'worker') {
      const invite = inviteFromLink ?? parseInvite(inviteText);
      if (invite) onInvite(invite);
      if (mode === 'register') {
        // First activation: account is created under the worker ID from the
        // invitation; the worker only chooses their own password.
        const workerId = invite?.workerId;
        if (!invite || !workerId) {
          onError('العامل يحتاج رابط دعوة كاملاً من صاحب المحل أول مرة. الصقه في خانة الدعوة.');
          return;
        }
        loginEmail = workerLoginEmail(workerId);
      } else if (loginEmail && !loginEmail.includes('@')) {
        // Returning worker: ID/username + password.
        loginEmail = workerLoginEmail(loginEmail);
      }
      // Worker logging in again needs no invite: the account is already
      // linked to the shop and the system recognises the permissions.
    }
    if (who === 'owner') {
      const cleanUsername = username.trim().toLowerCase().replace(/\s+/g, '-');
      if (mode === 'register') {
        if (!displayName.trim()) {
          onError('أدخل اسم الشركة / المحل.');
          return;
        }
        if (!/^[a-z0-9][a-z0-9._-]{2,23}$/.test(cleanUsername)) {
          onError('اختر ID سهل الحفظ: 3 إلى 24 حرفاً إنجليزياً صغيراً أو رقماً، ويمكن استعمال - أو _ أو نقطة. مثال: ahmed-shop');
          return;
        }
        loginEmail = `${cleanUsername}@owners.vit-erp.app`;
        onOwnerSetup({ companyName: displayName.trim(), username: cleanUsername });
      } else if (loginEmail && !loginEmail.includes('@')) {
        loginEmail = `${loginEmail.toLowerCase()}@owners.vit-erp.app`;
      }
    }
    const needsName = mode === 'register' && who === 'owner';
    if ((who === 'owner' && !loginEmail) || password.length < 6 || (needsName && !displayName.trim())) {
      onError(
        mode === 'register'
          ? 'أدخل اسم الشركة وID الدخول وكلمة المرور (6 أحرف على الأقل).'
          : who === 'worker'
            ? 'أدخل ID العامل وكلمة المرور (6 أحرف على الأقل).'
            : 'أدخل ID الدخول أو البريد الإلكتروني وكلمة المرور (6 أحرف على الأقل).',
      );
      return;
    }

    setIsBusy(true);
    onError(null);
    try {
      if (mode === 'register') {
        try {
          await registerWithEmail(loginEmail, password, displayName.trim() || 'عامل');
        } catch (registerError: unknown) {
          const code = (registerError as { code?: string })?.code ?? '';
          // Account may already exist from a first attempt whose invitation
          // acceptance did not finish: sign in with the same password and
          // let the invitation acceptance continue instead of dead-ending.
          if (who === 'worker' && code.includes('email-already-in-use')) {
            await signInWithEmail(loginEmail, password);
          } else {
            throw registerError;
          }
        }
      } else {
        await signInWithEmail(loginEmail, password);
      }
    } catch (requestError: unknown) {
      const code = (requestError as { code?: string })?.code ?? '';
      onError(who === 'owner' && mode === 'register' && code.includes('email-already-in-use')
        ? 'هذا الـID مستخدم من شركة أخرى. اختر ID آخر سهل الحفظ.'
        : authErrorMessage(requestError));
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.loginSafeArea}>
      <View style={[styles.loginCard, { maxWidth: 520, alignSelf: 'center' }]}>
        <Text style={styles.loginLogo}>VIT</Text>
        <Text style={styles.loginTitle}>مرحباً بك في VIT</Text>
        <Text style={styles.loginCaption}>من أنت؟</Text>
        <View style={styles.authModeRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: who === 'owner' }}
            onPress={() => { setWho('owner'); onError(null); }}
            style={[styles.authModeButton, who === 'owner' && styles.authModeButtonActive]}
          >
            <Text style={[styles.authModeText, who === 'owner' && styles.authModeTextActive]}>
              صاحب محل
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: who === 'worker' }}
            onPress={() => { setWho('worker'); onError(null); }}
            style={[styles.authModeButton, who === 'worker' && styles.authModeButtonActive]}
          >
            <Text style={[styles.authModeText, who === 'worker' && styles.authModeTextActive]}>
              عامل
            </Text>
          </Pressable>
        </View>
        <Text style={styles.loginCaption}>
          {who === 'owner'
            ? 'حساب جديد: اسم الشركة وID سهل الحفظ وكلمة مرور. بعدها تدخل بالـID وكلمة المرور فقط.'
            : inviteFromLink
              ? `وصلتك دعوة من صاحب المحل${inviteFromLink.workerId ? `، وID العامل الخاص بك هو ${inviteFromLink.workerId}` : ''}. ضع كلمة مرورك لتفعيل حسابك.`
              : 'أول مرة تحتاج رابط دعوة صاحب المحل. بعدها تدخل بـID العامل وكلمة مرورك فقط.'}
        </Text>
        {who === 'worker' && !inviteFromLink && (
          <TextInput
            autoCapitalize="none"
            onChangeText={setInviteText}
            placeholder="الصق رابط أو رمز الدعوة (أول مرة فقط)"
            placeholderTextColor={colors.muted}
            style={styles.loginInput}
            textAlign="right"
            value={inviteText}
          />
        )}
        <View style={styles.authModeRow}>
          <Pressable
            onPress={() => {
              setMode('login');
              onError(null);
            }}
            style={[styles.authModeButton, mode === 'login' && styles.authModeButtonActive]}
          >
            <Text style={[styles.authModeText, mode === 'login' && styles.authModeTextActive]}>
              تسجيل الدخول
            </Text>
          </Pressable>
          <Pressable
            onPress={() => {
              setMode('register');
              onError(null);
            }}
            style={[styles.authModeButton, mode === 'register' && styles.authModeButtonActive]}
          >
            <Text style={[styles.authModeText, mode === 'register' && styles.authModeTextActive]}>
              إنشاء حساب
            </Text>
          </Pressable>
        </View>
        {mode === 'register' && who === 'owner' && (
          <>
            <TextInput
              onChangeText={setDisplayName}
              placeholder="اسم الشركة / المحل"
              placeholderTextColor={colors.muted}
              style={styles.loginInput}
              textAlign="right"
              value={displayName}
            />
            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={setUsername}
              placeholder="ID سهل الحفظ (مثال: ahmed-shop)"
              placeholderTextColor={colors.muted}
              style={styles.loginInput}
              textAlign="right"
              value={username}
            />
            <Text style={styles.loginCaption}>
              احفظ هذا الـID: ستدخل به مع كلمة المرور، ولا تحتاج إيميلاً.
            </Text>
          </>
        )}
        {!(who === 'worker' && mode === 'register') && !(who === 'owner' && mode === 'register') && (
          <TextInput
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="default"
            onChangeText={setEmail}
            placeholder={who === 'worker' ? 'ID العامل (مثال: VIT-XXXXXX)' : 'ID الدخول أو البريد الإلكتروني'}
            placeholderTextColor={colors.muted}
            style={styles.loginInput}
            textAlign="right"
            value={email}
          />
        )}
        <TextInput
          autoComplete="password"
          onChangeText={setPassword}
          placeholder="كلمة المرور"
          placeholderTextColor={colors.muted}
          secureTextEntry
          style={styles.loginInput}
          textAlign="right"
          value={password}
        />
        {error && <Text style={styles.loginError}>{error}</Text>}
        <Pressable
          disabled={isBusy}
          onPress={submitLogin}
          style={[styles.loginButton, isBusy && styles.loginButtonDisabled]}
        >
          {isBusy ? (
            <ActivityIndicator color={colors.card} />
          ) : (
            <Text style={styles.loginButtonText}>
              {mode === 'register' ? 'إنشاء الحساب' : 'تسجيل الدخول'}
            </Text>
          )}
        </Pressable>
        {notice && <Text style={styles.loginNotice}>{notice}</Text>}
        <Pressable
          accessibilityRole="button"
          disabled={isBusy}
          onPress={() => void forgotPassword()}
          style={styles.changePhoneButton}
        >
          <Text style={styles.forgotText}>نسيت كلمة المرور؟</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => setShowRecovery(!showRecovery)}
          style={styles.changePhoneButton}
        >
          <Text style={styles.changePhoneText}>الاستعادة برقم الواتساب المسجل</Text>
        </Pressable>
        {showRecovery && (
          <View style={styles.recoveryBox}>
            <Text style={styles.loginCaption}>
              اكتب رقم الواتساب المسجل في حسابك (رقم صاحب المحل بملف الشركة، أو رقم
              العامل عند الدعوة). إذا كان الرقم صحيحاً يصلك كود تحقق عبر واتساب.
            </Text>
            <TextInput
              autoCapitalize="none"
              keyboardType="phone-pad"
              onChangeText={setRecoveryPhone}
              placeholder="رقم الواتساب المسجل 07701234567"
              placeholderTextColor={colors.muted}
              style={styles.loginInput}
              textAlign="right"
              value={recoveryPhone}
            />
            <Pressable
              accessibilityRole="button"
              disabled={isBusy}
              onPress={() => void requestWhatsAppCode()}
              style={[styles.loginButton, isBusy && styles.loginButtonDisabled]}
            >
              <Text style={styles.loginButtonText}>أرسل كود التحقق عبر واتساب</Text>
            </Pressable>
            {codeRequested && (
              <>
                <TextInput
                  autoCapitalize="none"
                  keyboardType="number-pad"
                  onChangeText={setRecoveryCode}
                  placeholder="كود التحقق"
                  placeholderTextColor={colors.muted}
                  style={styles.loginInput}
                  textAlign="center"
                  value={recoveryCode}
                />
                <Pressable
                  accessibilityRole="button"
                  disabled={isBusy}
                  onPress={() => void verifyWhatsAppCode()}
                  style={[styles.loginButton, isBusy && styles.loginButtonDisabled]}
                >
                  <Text style={styles.loginButtonText}>تحقق وضع كلمة مرور جديدة</Text>
                </Pressable>
              </>
            )}
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  loginSafeArea: {
    alignItems: 'center',
    backgroundColor: colors.background,
    flex: 1,
    justifyContent: 'center',
    padding: 24,
  },
  loginCard: {
    backgroundColor: colors.card,
    borderRadius: 24,
    padding: 24,
    width: '100%',
  },
  loginLogo: {
    color: colors.primary,
    fontSize: 30,
    fontWeight: '800',
    textAlign: 'center',
  },
  loginTitle: {
    color: colors.ink,
    fontSize: 19,
    fontWeight: '700',
    marginTop: 16,
    textAlign: 'center',
  },
  loginCaption: {
    color: colors.muted,
    fontSize: 13,
    marginTop: 8,
    textAlign: 'center',
  },
  authModeRow: {
    backgroundColor: colors.background,
    borderRadius: 12,
    flexDirection: 'row-reverse',
    marginTop: 20,
    padding: 4,
  },
  authModeButton: {
    alignItems: 'center',
    borderRadius: 9,
    flex: 1,
    minHeight: 40,
    justifyContent: 'center',
  },
  authModeButtonActive: {
    backgroundColor: colors.card,
    elevation: 1,
  },
  authModeText: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: '600',
  },
  authModeTextActive: {
    color: colors.primary,
  },
  loginInput: {
    backgroundColor: colors.background,
    borderColor: colors.border,
    borderRadius: 12,
    borderWidth: 1,
    color: colors.ink,
    fontSize: 14,
    marginTop: 16,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  loginError: {
    color: '#C0394B',
    fontSize: 12,
    marginTop: 12,
    textAlign: 'right',
  },
  loginNotice: {
    color: colors.green,
    fontSize: 12,
    marginTop: 12,
    textAlign: 'right',
  },
  loginButton: {
    alignItems: 'center',
    backgroundColor: colors.primary,
    borderRadius: 12,
    justifyContent: 'center',
    marginTop: 18,
    minHeight: 50,
  },
  loginButtonDisabled: {
    opacity: 0.7,
  },
  loginButtonText: {
    color: colors.card,
    fontSize: 14,
    fontWeight: '700',
  },
  changePhoneButton: {
    alignItems: 'center',
    marginTop: 14,
  },
  changePhoneText: {
    color: colors.primary,
    fontSize: 12,
  },
  forgotText: {
    color: colors.primary,
    fontSize: 13,
    fontWeight: '800',
  },
  recoveryBox: {
    backgroundColor: colors.greenSoft,
    borderRadius: 14,
    marginTop: 14,
    padding: 14,
  },
  loadingText: {
    color: colors.muted,
    fontSize: 13,
    marginTop: 12,
  },
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  container: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 20,
    paddingBottom: 24,
    writingDirection: 'rtl',
  },
  header: {
    alignItems: 'center',
    flexDirection: 'row-reverse',
    justifyContent: 'space-between',
    paddingTop: 16,
  },
  greeting: {
    color: colors.muted,
    fontSize: 13,
    writingDirection: 'rtl',
  },
  userName: {
    color: colors.ink,
    fontSize: 19,
    fontWeight: '700',
    marginTop: 3,
    writingDirection: 'rtl',
  },
  notification: {
    alignItems: 'center',
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: 14,
    borderWidth: 1,
    height: 46,
    justifyContent: 'center',
    width: 46,
  },
  notificationIcon: {
    fontSize: 18,
  },
  notificationDot: {
    backgroundColor: '#EF5B65',
    borderColor: colors.card,
    borderRadius: 5,
    borderWidth: 2,
    height: 10,
    position: 'absolute',
    right: 9,
    top: 8,
    width: 10,
  },
  dateRow: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 24,
  },
  date: {
    color: colors.muted,
    fontSize: 11,
    writingDirection: 'rtl',
  },
  logo: {
    color: colors.primary,
    fontSize: 21,
    fontWeight: '800',
    letterSpacing: 1,
  },
  summaryCard: {
    backgroundColor: colors.primary,
    borderRadius: 22,
    marginTop: 12,
    padding: 20,
  },
  licenseCard: {
    alignItems: 'center',
    backgroundColor: '#E8F8F1',
    borderRadius: 18,
    flexDirection: 'row-reverse',
    marginTop: 14,
    padding: 14,
  },
  licenseIcon: {
    alignItems: 'center',
    backgroundColor: '#25D366',
    borderRadius: 13,
    height: 42,
    justifyContent: 'center',
    width: 42,
  },
  licenseIconText: {
    fontSize: 18,
  },
  licenseInfo: {
    flex: 1,
    marginHorizontal: 12,
  },
  licenseTitle: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: '700',
    writingDirection: 'rtl',
  },
  licenseCaption: {
    color: colors.muted,
    fontSize: 11,
    marginTop: 3,
    writingDirection: 'rtl',
  },
  licenseArrow: {
    color: '#138A4A',
    fontSize: 22,
  },
  summaryTop: {
    alignItems: 'flex-start',
    flexDirection: 'row-reverse',
    justifyContent: 'space-between',
  },
  summaryLabel: {
    color: '#D9E5FF',
    fontSize: 12,
    writingDirection: 'rtl',
  },
  summaryValue: {
    color: colors.card,
    fontSize: 24,
    fontWeight: '800',
    marginTop: 8,
    writingDirection: 'rtl',
  },
  currency: {
    fontSize: 13,
    fontWeight: '500',
  },
  trend: {
    backgroundColor: '#4C87FF',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  trendText: {
    color: colors.card,
    fontSize: 11,
    fontWeight: '700',
  },
  summaryDivider: {
    backgroundColor: '#4C87FF',
    height: 1,
    marginVertical: 17,
  },
  summaryFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  summaryFootText: {
    color: '#D9E5FF',
    fontSize: 11,
    writingDirection: 'rtl',
  },
  sectionHeader: {
    alignItems: 'center',
    flexDirection: 'row-reverse',
    justifyContent: 'space-between',
    marginBottom: 12,
    marginTop: 25,
  },
  sectionTitle: {
    color: colors.ink,
    fontSize: 15,
    fontWeight: '700',
    writingDirection: 'rtl',
  },
  sectionLink: {
    color: colors.primary,
    fontSize: 11,
    writingDirection: 'rtl',
  },
  moduleGrid: {
    flexDirection: 'row-reverse',
    flexWrap: 'wrap',
    gap: 10,
    justifyContent: 'space-between',
  },
  moduleCard: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: 17,
    borderWidth: 1,
    padding: 13,
    width: '48%',
  },
  moduleIcon: {
    alignItems: 'center',
    borderRadius: 12,
    height: 38,
    justifyContent: 'center',
    width: 38,
  },
  moduleEmoji: {
    fontSize: 16,
  },
  moduleLabel: {
    color: colors.ink,
    fontSize: 13,
    fontWeight: '700',
    marginTop: 12,
    writingDirection: 'rtl',
  },
  moduleCaption: {
    color: colors.muted,
    fontSize: 10,
    marginTop: 4,
    writingDirection: 'rtl',
  },
  salesCard: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: 17,
    borderWidth: 1,
    paddingHorizontal: 14,
  },
  saleRow: {
    alignItems: 'center',
    flexDirection: 'row-reverse',
    paddingVertical: 14,
  },
  saleBorder: {
    borderBottomColor: colors.border,
    borderBottomWidth: 1,
  },
  saleIcon: {
    alignItems: 'center',
    backgroundColor: colors.primarySoft,
    borderRadius: 11,
    height: 38,
    justifyContent: 'center',
    marginLeft: 10,
    width: 38,
  },
  saleInfo: {
    flex: 1,
  },
  saleCustomer: {
    color: colors.ink,
    fontSize: 12,
    fontWeight: '700',
    writingDirection: 'rtl',
  },
  saleMeta: {
    color: colors.muted,
    fontSize: 10,
    marginTop: 4,
    writingDirection: 'rtl',
  },
  saleAmount: {
    color: colors.green,
    fontSize: 11,
    fontWeight: '700',
    writingDirection: 'rtl',
  },
  stockAlert: {
    alignItems: 'center',
    backgroundColor: colors.orangeSoft,
    borderRadius: 16,
    flexDirection: 'row-reverse',
    marginTop: 16,
    padding: 14,
  },
  alertIcon: {
    fontSize: 18,
    marginLeft: 10,
  },
  alertText: {
    flex: 1,
  },
  alertTitle: {
    color: '#A85B16',
    fontSize: 12,
    fontWeight: '700',
    writingDirection: 'rtl',
  },
  alertCaption: {
    color: '#B77942',
    fontSize: 10,
    marginTop: 3,
    writingDirection: 'rtl',
  },
  alertArrow: {
    color: '#B77942',
    fontSize: 22,
  },
  bottomNav: {
    alignItems: 'center',
    backgroundColor: colors.card,
    borderTopColor: colors.border,
    borderTopWidth: 1,
    flexDirection: 'row-reverse',
    justifyContent: 'space-around',
    paddingBottom: 10,
    paddingTop: 9,
  },
  navItem: {
    alignItems: 'center',
    gap: 4,
    minWidth: 55,
  },
  navIcon: {
    color: colors.muted,
    fontSize: 18,
  },
  navLabel: {
    color: colors.muted,
    fontSize: 10,
    writingDirection: 'rtl',
  },
  navActive: {
    color: colors.primary,
  },
});
