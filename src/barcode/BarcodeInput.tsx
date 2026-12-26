import { useRef, useState, type ComponentRef } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { BarcodeCamera } from './BarcodeCamera';
import { cleanBarcode } from './barcodeModel';
type Props = { value?: string; onChange?: (value: string) => void; onResolve: (value: string) => void | Promise<void>; disabled?: boolean; label?: string };
/** Camera and a keyboard/HID reader share the same explicit submit path. */
export function BarcodeInput({ value, onChange, onResolve, disabled, label = 'الباركود' }: Props) {
  const [draft, setDraft] = useState('');
  const [camera, setCamera] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const guard = useRef(false);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const text = value ?? draft;
  const change = (code: string) => { setError(''); setDraft(code); onChange?.(code); };
  const submit = async (raw: string) => {
    if (guard.current || disabled) return;
    let code: string;
    try { code = cleanBarcode(raw); } catch (e) { setError((e as Error).message); return; }
    if (!code) return;
    guard.current = true; setBusy(true); setCamera(false); change(code);
    try { await onResolve(code); if (value === undefined) setDraft(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'تعذر التحقق من الباركود.'); }
    finally { guard.current = false; setBusy(false); inputRef.current?.focus(); }
  };
  return <View style={styles.block}>
    <View style={styles.row}>
      <TextInput ref={inputRef} accessibilityLabel={label} value={text}
        editable={!disabled && !busy} onChangeText={change} maxLength={80}
        autoCapitalize="none" autoCorrect={false} returnKeyType="search"
        onSubmitEditing={() => void submit(text)} placeholder="اكتب أو امسح الباركود" style={styles.input} />
      <Pressable accessibilityRole="button" disabled={disabled || busy} onPress={() => void submit(text)} style={styles.button}>
        <Text style={styles.buttonText}>{busy ? 'تحقق...' : 'تحقق'}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" disabled={disabled || busy} onPress={() => setCamera(true)} style={styles.button}>
        <Text style={styles.buttonText}>مسح بالكاميرا</Text>
      </Pressable>
    </View>
    {error ? <Text style={styles.error} accessibilityRole="alert">{error}</Text> : null}
    {camera ? <BarcodeCamera onClose={() => setCamera(false)} onCode={code => void submit(code)} /> : null}
  </View>;
}
const styles = StyleSheet.create({
  block: { gap: 7 }, row: { flexDirection: 'row-reverse', gap: 6, flexWrap: 'wrap', alignItems: 'center' },
  input: { flexGrow: 1, flexBasis: 130, borderWidth: 1, borderColor: '#9CA3AF', borderRadius: 7, padding: 10, color: '#111827', backgroundColor: '#fff', textAlign: 'right' },
  button: { backgroundColor: '#E8F0FF', padding: 10, borderRadius: 6 }, buttonText: { color: '#0844B8', fontWeight: '700' },
  error: { color: '#B91C1C', textAlign: 'right' },
});
