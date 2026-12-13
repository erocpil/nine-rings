import { useEffect, useState } from "react";
import {
  BROWSER_FAVORITES_EVENT, browserFavoriteId, isBrowserFavoriteStorageKey, readBrowserFavorites, saveBrowserFavorites, type BrowserFavorite,
} from "../../lib/local-files/browser-preferences";
import type { BrowserSettingsStore } from "../../lib/local-files/browser-workspace-contract";

export type EditorFavorite = BrowserFavorite & { directory: boolean };
export const editorFavoriteKind = (item: EditorFavorite) => item.directory ? "directory" : "file";
export const editorFavoriteId = (item: EditorFavorite) => editorFavoriteKind(item) + browserFavoriteId(item);

export function readEditorFavorites(store: BrowserSettingsStore): EditorFavorite[] {
  return [
    ...readBrowserFavorites(store, "file").map(item => ({ ...item, directory: false })),
    ...readBrowserFavorites(store).map(item => ({ ...item, directory: true })),
  ];
}

export function useEditorFavorites(store: BrowserSettingsStore) {
  const [favorites, setFavorites] = useState(() => readEditorFavorites(store));
  useEffect(() => {
    const refresh = () => setFavorites(readEditorFavorites(store));
    const storage = (event: StorageEvent) => { if (isBrowserFavoriteStorageKey(event.key)) refresh(); };
    window.addEventListener(BROWSER_FAVORITES_EVENT, refresh);
    window.addEventListener("storage", storage);
    refresh();
    return () => {
      window.removeEventListener(BROWSER_FAVORITES_EVENT, refresh);
      window.removeEventListener("storage", storage);
    };
  }, [store]);
  return favorites;
}

export function updateEditorFavorite(store: BrowserSettingsStore, favorite: EditorFavorite, next?: BrowserFavorite) {
  const kind = editorFavoriteKind(favorite);
  const id = browserFavoriteId(favorite);
  const entries = readBrowserFavorites(store, kind);
  const existing = entries.findIndex(item => browserFavoriteId(item) === id);
  if (existing < 0 && !next) return;
  const updated = entries.filter((_, index) => index !== existing);
  if (next && !updated.some(item => browserFavoriteId(item) === browserFavoriteId(next))) {
    updated.splice(existing < 0 ? updated.length : existing, 0, next);
  }
  saveBrowserFavorites(updated, store, kind);
}
