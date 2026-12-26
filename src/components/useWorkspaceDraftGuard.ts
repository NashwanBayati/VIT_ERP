import { useCallback } from 'react';
import { Alert, Platform } from 'react-native';
import { useFocusEffect, usePreventRemove } from 'expo-router';
import { confirmRecordAction } from './confirmRecordAction';
import { draftNavigationDecision } from './recordWorkspaceModel';

// Only the focused route can register a draft. Side-menu navigation and
// toolbar navigation must not silently discard a form (push may not remove
// the previous route, so the stack's before-remove hook alone is insufficient).
let focusedGuard: ((next: () => void) => void) | null = null;

export function requestWorkspaceNavigation(next: () => void) {
  if (focusedGuard) focusedGuard(next);
  else next();
}

function warnBusy() {
  const title = 'عملية جارية';
  const message = 'انتظر حتى تنتهي العملية قبل تغيير الصفحة.';
  if (Platform.OS === 'web' && typeof globalThis.alert === 'function') globalThis.alert(message);
  else Alert.alert(title, message);
}

export function useWorkspaceDraftGuard(dirty: boolean, busy: boolean, discard: () => void) {
  // Expo Router SDK 58's prevention hook also covers browser unload.
  const disablePrevention = usePreventRemove(dirty || busy, ({ repeat }) => {
    if (busy) { warnBusy(); return; }
    confirmRecordAction('مغادرة النموذج', 'لديك بيانات غير محفوظة. هل تريد تجاهلها؟', () => {
      discard();
      repeat();
    });
  });
  const guard = useCallback((next: () => void) => {
    const decision = draftNavigationDecision(dirty, busy);
    if (decision === 'block') { warnBusy(); return; }
    if (decision === 'allow') { next(); return; }
    confirmRecordAction('مغادرة النموذج', 'لديك بيانات غير محفوظة. هل تريد تجاهلها؟', () => {
      discard();
      disablePrevention();
      next();
    });
  }, [busy, dirty, discard, disablePrevention]);
  useFocusEffect(useCallback(() => {
    focusedGuard = guard;
    return () => { if (focusedGuard === guard) focusedGuard = null; };
  }, [guard]));
}
