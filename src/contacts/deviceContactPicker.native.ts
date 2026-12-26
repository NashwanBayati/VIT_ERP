import { Contact, ContactField, getPermissionsAsync, requestPermissionsAsync } from 'expo-contacts';
import { selectNativeContact, type ContactPickResult } from './contactModel';

export function canPickDeviceContact() { return true; }

export function pickDeviceContact(): Promise<ContactPickResult> {
  return selectNativeContact({
    // OS picker first; only the chosen contact fields are retrieved.
    pick: () => Contact.presentPicker(),
    readSelected: async chosen => {
      const details = await chosen.getDetails([ContactField.FULL_NAME, ContactField.PHONES] as const);
      return { name: details.fullName, phones: (details.phones ?? []).map(phone => ({
        number: phone.number ?? '', label: phone.label,
      })) };
    },
    permissions: () => getPermissionsAsync(),
  });
}

export async function requestContactReadPermissionAndPick(): Promise<ContactPickResult> {
  // Only called by a separate explicit permission button after the picker
  // could not read the selected ID. Android WRITE_CONTACTS is blocked.
  try {
    const permission = await requestPermissionsAsync();
    return permission.granted ? pickDeviceContact() : { kind: 'denied' };
  } catch {
    return { kind: 'error' };
  }
}
