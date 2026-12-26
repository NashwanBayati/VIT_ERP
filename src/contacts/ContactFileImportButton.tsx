import { useRef, type ChangeEvent } from 'react';
import { CONTACT_FILE_MAX_BYTES, parseSingleVCard, type ContactPickResult } from './contactModel';

// Web-only fallback: the user selects one .vcf file from Files. Its bytes
// stay in the browser; this component never uploads or persists them.
export function ContactFileImportButton({ disabled, onResult }: {
  disabled?: boolean;
  onResult: (result: ContactPickResult) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const onFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || disabled) return;
    if (file.size > CONTACT_FILE_MAX_BYTES || !/\.vcf$/i.test(file.name)) {
      onResult({ kind: 'invalid' });
      return;
    }
    try {
      const contact = parseSingleVCard(await file.text());
      onResult(contact ? { kind: 'selected', contact } : { kind: 'invalid' });
    } catch { onResult({ kind: 'error' }); }
  };
  return <>
    <input ref={inputRef} type="file" accept=".vcf,text/vcard,text/x-vcard" aria-label="ملف جهة اتصال واحدة"
      onChange={event => void onFile(event)} style={{ display: 'none' }} />
    <button type="button" disabled={disabled} onClick={() => inputRef.current?.click()}
      style={{ minHeight: 44, border: '1px solid #D4E1F2', borderRadius: 9, background: '#F1F6FE',
        color: '#165BC4', fontWeight: 700, padding: '9px 14px', fontFamily: 'inherit',
        cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1 }}>
      استيراد جهة اتصال (.vcf)
    </button>
  </>;
}
