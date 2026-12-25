import type { ContactPickResult } from './contactModel';
export function ContactFileImportButton(_props: { disabled?: boolean; onResult: (result: ContactPickResult) => void }) {
  // Native platforms have their system contact picker instead.
  return null;
}
