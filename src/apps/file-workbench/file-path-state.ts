import { READER_EXTRAS_BUDGET, READER_EXTRAS_KEY } from "../../lib/local-files/reader-extras";
import { READER_PREVIEW_STATE_BUDGET, READER_PREVIEW_STATE_KEY } from "../../lib/local-files/reader-preview-state";
import { browserFavoriteId, readBrowserFavorites, saveBrowserFavorites } from "../../lib/local-files/browser-preferences";
import { browserSettings } from "../../lib/local-files/browser-settings";

/** Device-local Workbench state follows the disk path. The source entry is
 * removed only after publication at the new key, so interrupted replay is safe. */
export const WORKBENCH_SETTINGS_PREFIX = "file-workbench:";

export function moveWorkbenchFavorites(
  fromRoot: string, fromNode: string, toRoot: string, toNode: string, storage = browserSettings(WORKBENCH_SETTINGS_PREFIX),
) {
  if (fromRoot === toRoot && fromNode === toNode) return;
  for (const kind of ["directory", "file"] as const) {
    const favorites = readBrowserFavorites(storage, kind);
    const byId = new Map(favorites.map(item => [browserFavoriteId(item), item]));
    let changed = false;
    const moved = favorites.map(item => {
      if (item.rootId !== fromRoot || (item.node !== fromNode && !item.node.startsWith(fromNode + "/"))) return item;
      changed = true;
      const target = { ...item, rootId: toRoot, node: toNode + item.node.slice(fromNode.length), rootLabel: toRoot === fromRoot ? item.rootLabel : undefined };
      return byId.get(browserFavoriteId(target)) ?? target;
    });
    if (changed) saveBrowserFavorites([...new Map(moved.map(item => [browserFavoriteId(item), item])).values()], storage, kind);
  }
}

const pathPrefixes = [
  ...["view:", "language:", "bookmarks:"].map(key => WORKBENCH_SETTINGS_PREFIX + key),
  ...["nr:readingState:", "selectionPos:", "scrollPos:"].map(key => key + "local-file:workbench:"),
];

export function moveWorkbenchFilePreferences(from: string, to: string, replay = false, storage: Storage = localStorage) {
  if (from === to) return;
  const remap = (identity: string) => identity === from || identity.startsWith(from + "/") ? to + identity.slice(from.length) : null;
  const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
  for (const key of keys) {
    if (!key) continue;
    const prefix = pathPrefixes.find(value => key.startsWith(value));
    if (!prefix) continue;
    const identity = remap(key.slice(prefix.length));
    const value = storage.getItem(key);
    if (identity === null || value === null) continue;
    const destination = prefix + identity;
    if (!replay || storage.getItem(destination) === null) storage.setItem(destination, value);
    storage.removeItem(key);
  }
  const ruleKey = "nr:local-file-readonly-rules";
  const rules: Record<string, unknown> = JSON.parse(storage.getItem(ruleKey) ?? "{}") ?? {};
  let changed = false;
  for (const [identity, value] of Object.entries(rules)) {
    const destination = remap(identity);
    if (destination === null) continue;
    if (!replay || !Object.prototype.hasOwnProperty.call(rules, destination)) rules[destination] = value;
    delete rules[identity];
    changed = true;
  }
  if (changed) storage.setItem(ruleKey, JSON.stringify(rules));
}

export function moveWorkbenchReaderPreferences(
  fromRoot: string, fromNode: string, toRoot: string, toNode: string, storage: Storage = localStorage,
) {
  if (fromRoot === toRoot && fromNode === toNode) return;
  for (const [name, budget] of [[READER_PREVIEW_STATE_KEY, READER_PREVIEW_STATE_BUDGET], [READER_EXTRAS_KEY, READER_EXTRAS_BUDGET]] as const) {
    const key = WORKBENCH_SETTINGS_PREFIX + name;
    const raw = storage.getItem(key);
    if (!raw || raw.length > budget) continue;
    let records: Record<string, unknown>;
    try {
      records = JSON.parse(raw);
      if (!records || typeof records !== "object" || Array.isArray(records)) continue;
    } catch { continue; }
    let changed = false;
    const entries = Object.entries(records).map(([identity, value]) => {
      let parts: unknown;
      try { parts = JSON.parse(identity); } catch { return [identity, value]; }
      if (!Array.isArray(parts) || parts.length !== 2 || parts[0] !== fromRoot || typeof parts[1] !== "string") return [identity, value];
      const path = parts[1];
      if (path !== fromNode && !path.startsWith(fromNode + "/")) return [identity, value];
      const target = JSON.stringify([toRoot, toNode + path.slice(fromNode.length)]);
      // A different document may have used the destination previously.
      if (Object.prototype.hasOwnProperty.call(records, target)) return [identity, value];
      changed = true;
      return [target, value];
    });
    if (changed) {
      const next = JSON.stringify(Object.fromEntries(entries));
      if (next.length > budget) throw new Error("阅读记录超过存储预算");
      storage.setItem(key, next);
    }
  }
}

export function containingDirectory(path?: string | null) {
  if (!path) return undefined;
  const windows = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path);
  const slash = path.lastIndexOf("/");
  const separator = windows ? Math.max(slash, path.lastIndexOf("\\")) : slash;
  if (separator < 0) return undefined;
  const directory = path.slice(0, separator);
  return !directory || (windows && /(?:^|\\)[A-Za-z]:$/.test(directory))
    ? path.slice(0, separator + 1)
    : directory;
}
