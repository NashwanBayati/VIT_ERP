import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { type DirectSearchResult } from './directSearchModel';

// Explicit user-triggered search only. Never auto-query on every keystroke.
// Query/scope changes invalidate pending responses, keeping the cursor list and draft safe.
export function useDirectSearch(scope: string) {
  const generation = useRef(0);
  const alive = useRef(false);
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  useEffect(() => {
    alive.current = true; generation.current += 1;
    return () => { alive.current = false; generation.current += 1; };
  }, [scope]);
  const reset = () => { generation.current += 1; setFeedback(null); };
  const run = async <T,>(read: () => Promise<DirectSearchResult<T>>, apply: (rows: T[]) => void) => {
    if (locked.current || !alive.current) return;
    const request = ++generation.current;
    locked.current = true; setBusy(true); setFeedback(null);
    try {
      const result = await read();
      if (!alive.current || request !== generation.current) return;
      apply(result.records);
      setFeedback(`نتائج البحث المباشر: ${result.records.length}${result.limited ? ' — وصل البحث إلى حد النتائج (50 وثيقة)، ضيّق البحث.' : '.'} للبحث الجزئي أو الإملاء المختلف، تابع الصفحات.`);
    } catch { if (alive.current && request === generation.current) setFeedback('تعذر البحث المباشر. استخدم صفحات القائمة أو حاول مجدداً.'); }
    finally { locked.current = false; if (alive.current) setBusy(false); }
  };
  return { busy, feedback, reset, run };
}

export function DirectSearchPanel({ fields, query, busy, disabled, feedback, onSearch, scopeLabel = 'سجلات الشركة' }: {
  scopeLabel?: string; fields: string; query: string; busy: boolean; disabled?: boolean; feedback: string | null; onSearch: () => void;
}) {
  const blocked = busy || disabled || !query.trim();
  return <View style={styles.group}>
    <Text style={styles.caption}>بحث مباشر في {scopeLabel} ({fields}، حتى 50 وثيقة من نتائج الاستعلامات). البحث المطابق لبداية الاسم حساس لطريقة الكتابة.</Text>
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!blocked }} disabled={!!blocked}
      onPress={onSearch} style={[styles.button, blocked && styles.disabled]}>
      <Text style={styles.label}>{busy ? 'جارٍ البحث…' : 'بحث مباشر في قاعدة البيانات'}</Text>
    </Pressable>
    {!!feedback && <Text accessibilityLiveRegion="polite" style={styles.caption}>{feedback}</Text>}
  </View>;
}
const styles = StyleSheet.create({ group: { gap: 6, marginVertical: 6 }, caption: { textAlign: 'right', color: '#526579', fontSize: 13 },
  button: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#C9D7E6', borderRadius: 8, backgroundColor: '#FFF' },
  label: { fontWeight: '700', color: '#165BC4', fontSize: 14 }, disabled: { opacity: .5 } });
