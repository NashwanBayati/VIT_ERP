// Web: progress is preference-only (no company profile or balances).
export async function readSetupProgress(key: string): Promise<string | null> {
  const storage = (globalThis as { localStorage?: Storage }).localStorage;
  if (!storage) throw new Error('Local setup storage unavailable');
  return storage.getItem(key);
}
export async function writeSetupProgress(key: string, value: string): Promise<void> {
  const storage = (globalThis as { localStorage?: Storage }).localStorage;
  if (!storage) throw new Error('Local setup storage unavailable');
  storage.setItem(key, value);
}
