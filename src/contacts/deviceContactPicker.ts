import { selectBrowserContact, supportedWebPicker, type BrowserContactPicker } from './contactModel';
import type { ContactPickResult } from './contactModel';

function picker(): BrowserContactPicker | null {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null;
  const candidate = (navigator as Navigator & { contacts?: unknown }).contacts;
  return supportedWebPicker(window.isSecureContext, window.top === window.self, candidate) ? candidate : null;
}
export function canPickDeviceContact() { return picker() !== null; }
export function pickDeviceContact(): Promise<ContactPickResult> {
  const available = picker();
  return available ? selectBrowserContact(available) : Promise.resolve({ kind: 'unsupported' });
}
export function requestContactReadPermissionAndPick(): Promise<ContactPickResult> {
  // Browser permissions are handled by each one-contact system picker only.
  return pickDeviceContact();
}
