import { useEffect, useRef, useState, type RefObject } from "react";
import { FileBrowserCommandPalette, type FileBrowserCommand } from "../../components/FileBrowserCommandPalette";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { browserFullPath } from "../../lib/local-files/browser-preferences";
import { fileSegments, type FileRoot } from "../../lib/local-files/file-model";
import type { BrowserSettingsStore } from "../../lib/local-files/browser-workspace-contract";
import { editorFavoriteId, readEditorFavorites, updateEditorFavorite, type EditorFavorite } from "./editor-favorites";
import { isRemoteRoot, workbenchFiles } from "./remote-files";

const favoriteName = (item: EditorFavorite) => item.node.split("/").pop() || item.rootLabel || "授权目录";
const readFavoriteDirectory = (item: EditorFavorite, signal: AbortSignal) =>
  workbenchFiles.list(item.rootId, item.node, 0, { sort: "name", showHidden: true, query: "" }, signal);

export function EditorFileSwitcher({ commands, current, favorites, settings, trigger, onClose, onOpenFile, onBrowseDirectory }: {
  commands: FileBrowserCommand[];
  current: string | null;
  favorites: EditorFavorite[];
  settings: BrowserSettingsStore;
  trigger: RefObject<HTMLElement | null>;
  onClose(): void;
  onOpenFile(item: EditorFavorite, signal: AbortSignal): Promise<void>;
  onBrowseDirectory(item: EditorFavorite): void;
}) {
  const [roots, setRoots] = useState<FileRoot[]>();
  const [paths, setPaths] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [relocation, setRelocation] = useState<EditorFavorite>();
  const [returnToFavorites, setReturnToFavorites] = useState(false);
  const operation = useRef<AbortController>();
  useEffect(() => {
    if (!favorites.length && !relocation) return;
    const abort = new AbortController();
    const refresh = async () => {
      const available = await workbenchFiles.roots();
      if (abort.signal.aborted) return;
      setRoots(available);
      const ids = new Set(favorites.map(item => item.rootId));
      const entries = await Promise.allSettled(available.filter(root => ids.has(root.id)).map(async root =>
        [root.id, await workbenchFiles.displayPath(root.id, "")] as const));
      if (!abort.signal.aborted) setPaths(Object.fromEntries(entries.flatMap(entry => entry.status === "fulfilled" ? [entry.value] : [])));
    };
    void refresh().catch(() => { /* Opening a favorite always checks the live file service. */ });
    return () => abort.abort();
  }, [favorites, relocation]);
  useEffect(() => () => operation.current?.abort(), []);

  const open = async (item: EditorFavorite) => {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setMessage("");
    try {
      if (item.directory) {
        await readFavoriteDirectory(item, controller.signal);
        controller.signal.throwIfAborted();
        onBrowseDirectory(item);
      } else {
        await onOpenFile(item, controller.signal);
      }
      if (!controller.signal.aborted) onClose();
    } catch (cause) {
      if (!controller.signal.aborted) setMessage(`无法打开收藏「${favoriteName(item)}」。可重试、重新定位或移除。 ${String(cause)}`);
    } finally {
      operation.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const favoriteCommands: FileBrowserCommand[] = favorites.map(item => {
    const root = roots?.find(root => root.id === item.rootId);
    const rootPath = paths[item.rootId] ?? root?.name ?? item.rootLabel ?? (isRemoteRoot(item.rootId) ? "远程目录" : "授权目录");
    const label = item.node ? favoriteName(item) : root?.name ?? favoriteName(item);
    const detail = item.node ? browserFullPath(rootPath, item.node) : rootPath;
    const kind = item.directory ? "目录" : "文件";
    const state = roots && !root ? (isRemoteRoot(item.rootId) ? "待重新连接" : "需重新授权") : kind;
    return {
      id: editorFavoriteId(item), label, detail, state, keywords: [root?.remoteHost, item.rootLabel, item.node, detail].filter(Boolean).join(" "),
      keepOpen: true, run: () => { void open(item); },
      actions: [
        { label: `重新定位收藏${kind} ${label}`, icon: "edit", run: () => { setMessage(""); setReturnToFavorites(true); setRelocation(item); } },
        { label: `移除收藏${kind} ${label}`, icon: "close", run: () => {
          try { updateEditorFavorite(settings, item); setMessage(""); }
          catch (cause) { setMessage(String(cause)); }
        } },
      ],
    };
  });
  if (relocation) return <RelocateFavorite item={relocation} roots={roots ?? []} settings={settings} onClose={() => setRelocation(undefined)} />;

  return <FileBrowserCommandPalette commands={commands} onClose={onClose} picker={{
    title: "切换编辑文件", placeholder: "按名称、路径或主机查找", emptyMessage: "没有匹配的打开文件。", current, trigger, message, busy,
    initialSection: returnToFavorites || (!commands.length && favorites.length > 0) ? "favorites" : undefined,
    sections: [
      { id: "open", label: "已打开", commands, emptyMessage: "没有匹配的打开文件。" },
      { id: "favorites", label: "收藏", commands: favoriteCommands, emptyMessage: favorites.length ? "没有匹配的收藏。" : "可通过文件标签或文件树的右键菜单添加收藏。" },
    ],
  }} />;
}

function RelocateFavorite({ item, roots, settings, onClose }: {
  item: EditorFavorite; roots: FileRoot[]; settings: BrowserSettingsStore; onClose(): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [rootId, setRootId] = useState(item.rootId);
  const [node, setNode] = useState(item.node);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController>();
  useEffect(() => () => operation.current?.abort(), []);
  const root = roots.find(root => root.id === rootId);
  const submit = async () => {
    if (!root || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setMessage("");
    try {
      fileSegments(node);
      const next = { rootId: root.id, node, directory: item.directory, rootLabel: root.name };
      if (item.directory) await readFavoriteDirectory(next, controller.signal);
      else {
        if (!node) throw new Error("请输入文件路径。");
        if ((await workbenchFiles.fileProperties(root.id, node)).directory) throw new Error("请选择文件。");
      }
      controller.signal.throwIfAborted();
      if (!readEditorFavorites(settings).some(entry => editorFavoriteId(entry) === editorFavoriteId(item))) {
        throw new Error("这条收藏已发生变化，请返回列表重新选择。");
      }
      updateEditorFavorite(settings, item, next);
      onClose();
    } catch (cause) {
      if (!controller.signal.aborted) setMessage(String(cause));
    } finally {
      operation.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  return <WorkspaceDialog title="重新定位收藏" initialFocusRef={input} onClose={onClose} previewBackdrop>
    <form className="file-browser-command-palette workbench-favorite-relocate" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <label>授权目录<select value={root?.id ?? ""} onChange={event => setRootId(event.target.value)} disabled={busy}>
        <option value="" disabled>选择授权目录</option>
        {roots.map(root => <option key={root.id} value={root.id}>{root.name}</option>)}
      </select></label>
      <label>根内相对路径<input className="settings-input" ref={input} value={node} onChange={event => setNode(event.target.value)} readOnly={busy}
        placeholder={item.directory ? "留空表示授权目录本身" : "例如 src/main.c"} /></label>
      {!roots.length && <p role="status">请先在 File Workbench 中授权目录或连接远程主机。</p>}
      {message && <p role="alert">{message}</p>}
      <footer><button type="button" onClick={onClose}>取消</button><button type="submit" disabled={!root || busy}>更新收藏</button></footer>
    </form>
  </WorkspaceDialog>;
}
