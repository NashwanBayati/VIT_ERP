import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Dimensions, Keyboard, Platform, TextInput, View, useWindowDimensions } from 'react-native';
import { compactKeyboardHeader, keyboardViewportHeight } from './keyboardLayout';

const KeyboardLayout = createContext(false);
export const useCompactKeyboard = () => useContext(KeyboardLayout);

function editableElement(): HTMLElement | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return null;
  if (active instanceof HTMLTextAreaElement) return !active.disabled && !active.readOnly ? active : null;
  if (active instanceof HTMLInputElement) {
    return !active.disabled && !active.readOnly &&
      !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'hidden', 'range', 'color', 'date', 'time'].includes(active.type) ? active : null;
  }
  return active.isContentEditable ? active : null;
}

export function dismissEditingKeyboard() {
  if (Platform.OS === 'web' && typeof document !== 'undefined') editableElement()?.blur();
  else Keyboard.dismiss();
}

export function KeyboardViewport({ children }: { children: ReactNode }) {
  const { width, height } = useWindowDimensions();
  const [nativeKeyboard, setNativeKeyboard] = useState(false);
  const [webHeight, setWebHeight] = useState<number | null>(null);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const show = Keyboard.addListener('keyboardDidShow', () => setNativeKeyboard(true));
    const willShow = Keyboard.addListener('keyboardWillShow', () => setNativeKeyboard(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setNativeKeyboard(false));
    return () => { show.remove(); willShow.remove(); hide.remove(); };
  }, []);
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof document === 'undefined') return;
    const viewport = window.visualViewport;
    let frame = 0, scrollFrame = 0;
    let baseline = { width: window.innerWidth, height: window.innerHeight };
    function sync() {
      const field = editableElement();
      if (Math.abs(baseline.width - window.innerWidth) > 60 || !field)
        baseline = { width: window.innerWidth, height: window.innerHeight };
      else baseline.height = Math.max(baseline.height, window.innerHeight);
      const visible = viewport?.height ?? window.innerHeight;
      const next = keyboardViewportHeight({
        layoutHeight: baseline.height, visibleHeight: visible, scale: viewport?.scale ?? 1,
        width: window.innerWidth, editing: !!field,
      });
      setWebHeight(previous => previous === next ? previous : next);
      cancelAnimationFrame(scrollFrame);
      if (next !== null && field) {
        // Wait for React to compact the header/resize the scroll container.
        // Do not blur, change the text or scroll during each input event.
        scrollFrame = requestAnimationFrame(() => {
          scrollFrame = requestAnimationFrame(() => {
            if (editableElement() === field)
              field.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' });
          });
        });
      }
    }
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(sync); };
    window.addEventListener('resize', schedule);
    viewport?.addEventListener('resize', schedule);
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame); cancelAnimationFrame(scrollFrame);
      window.removeEventListener('resize', schedule);
      viewport?.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
    };
  }, []);
  // Older Android devices can omit keyboard callbacks with adjustResize.
  // Compare the actual display to the resized window only during editing.
  const screen = Dimensions.get('screen');
  const androidResized = Platform.OS === 'android' && Math.abs(screen.width - width) < 60 &&
    screen.height - height >= 140 && !!TextInput.State.currentlyFocusedInput();
  const compact = compactKeyboardHeader(nativeKeyboard || androidResized || webHeight !== null, width, webHeight ?? height);
  return (
    <KeyboardLayout.Provider value={compact}>
      <View style={webHeight === null ? {flex: 1, minHeight: 0} :
        {height: webHeight, minHeight: 0, flexGrow: 0, flexShrink: 0, width: '100%'}}>
        {children}
      </View>
    </KeyboardLayout.Provider>
  );
}

// Android's ScrollView brings focused children into view in the resized
// window; iOS uses native keyboard insets instead of applying double padding.
export const keyboardScrollProps = {
  automaticallyAdjustKeyboardInsets: Platform.OS === 'ios',
  keyboardShouldPersistTaps: 'handled' as const,
  keyboardDismissMode: 'none' as const,
};
