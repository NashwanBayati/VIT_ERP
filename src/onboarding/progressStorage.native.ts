import { documentDirectory, getInfoAsync, makeDirectoryAsync, readAsStringAsync, writeAsStringAsync } from 'expo-file-system/legacy';
// Native: use the app's private documents directory, with a different
// preference-only file for each company + authenticated UID.
function filePath(key: string): { directory: string; path: string } {
  if (!documentDirectory) throw new Error('Local setup storage unavailable');
  // key is ASCII-encoded. Hex path segments cannot split URI escapes.
  const encoded = Array.from(key, ch => ch.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  const segments = encoded.match(/.{1,80}/g) ?? [];
  const directory = documentDirectory + 'vit-setup-guide/' + segments.join('/') + '/';
  return { directory, path: directory + 'preferences.json' };
}
export async function readSetupProgress(key: string): Promise<string | null> {
  const { path } = filePath(key);
  const info = await getInfoAsync(path);
  return info.exists ? readAsStringAsync(path) : null;
}
export async function writeSetupProgress(key: string, value: string): Promise<void> {
  const { directory, path } = filePath(key);
  const info = await getInfoAsync(directory);
  if (!info.exists) await makeDirectoryAsync(directory, { intermediates: true });
  await writeAsStringAsync(path, value);
}
