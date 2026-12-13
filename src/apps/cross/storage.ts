export const CROSS_SETTINGS_PREFIX = "cross:";
// The IndexedDB name is part of the recovery format used by existing installs.
export const CROSS_DRAFTS_DATABASE = "file-workbench-local-recovery";

const legacyPrefix = "file-workbench:";
const editorScope = "standalone-editor:";
const migratedKey = CROSS_SETTINGS_PREFIX + "settings-migrated";

/** Keep the original keys available for older builds. The marker prevents a
 * later launch from restoring preferences that the user removed in Cross. */
export function migrateCrossSettings(storage: Pick<Storage, "length" | "key" | "getItem" | "setItem"> = localStorage) {
  if (storage.getItem(migratedKey) === "1") return;
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  for (const key of keys) {
    if (!key?.startsWith(legacyPrefix)) continue;
    const suffix = key.slice(legacyPrefix.length);
    const updated = suffix.startsWith(editorScope + legacyPrefix)
      ? editorScope + CROSS_SETTINGS_PREFIX + suffix.slice(editorScope.length + legacyPrefix.length)
      : suffix;
    const destination = CROSS_SETTINGS_PREFIX + updated;
    if (storage.getItem(destination) !== null) continue;
    const value = storage.getItem(key);
    if (value !== null) storage.setItem(destination, value);
  }
  storage.setItem(migratedKey, "1");
}
