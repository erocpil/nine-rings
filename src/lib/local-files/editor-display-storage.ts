/** Shared editor display preferences can use a separate storage namespace per window role. */
let prefix = "";

export function scopeEditorDisplayStorage(namespace: string, keys: readonly string[]) {
  prefix = namespace;
  try {
    const marker = prefix + "initialized";
    if (localStorage.getItem(marker) !== null) return;
    for (const key of keys) {
      const value = localStorage.getItem(key);
      if (value !== null && localStorage.getItem(prefix + key) === null) localStorage.setItem(prefix + key, value);
    }
    localStorage.setItem(marker, "true");
  } catch { /* The scoped window still uses defaults when storage is unavailable. */ }
}

export function editorDisplayKey(key: string) {
  return prefix + key;
}
