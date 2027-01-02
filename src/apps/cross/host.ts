import { canOpenTextInEditor } from "../../lib/local-files/browser-preview";
import { verifiedTransfers } from "./transfer";
import { canonicalChildPath } from "../../lib/local-files/workbench-path-protection";
import { createBrowserViewMenu } from "../../lib/local-files/browser-view-menu";
import { BrowserFileClipboard } from "../../lib/local-files/browser-file-clipboard";
import { isTauriRuntime } from "../../lib/runtime";
import { pluginRuntime } from "../../lib/plugin-system/runtime";
import { workspacePanels } from "../../lib/plugin-system/panel-registry";
import { localFileService } from "../../lib/local-files/service";
import { isRemoteRoot, removeRemote, supportsRemoteEncoding, workbenchFiles } from "./remote-files";
import { createBrowserDirectoryProvider } from "../../lib/local-files/browser-provider-core";
import { createWorkbenchOperations } from "./operations";
import { BrowserQueueHistory } from "../../lib/local-files/browser-queue-history";
import { browserSettings } from "../../lib/local-files/browser-settings";
import { searchLocalFiles } from "../../lib/local-files/search";
import type { BrowserFileOpen } from "../../lib/local-files/browser-contract";
import type { BrowserWorkspaceHost } from "../../lib/local-files/browser-workspace-contract";

import { createLocalDraftStore } from "../../lib/local-files/recovery";
import type { LocalSourceHost } from "../../lib/local-files/source-host";
import { invoke } from "@tauri-apps/api/core";
import { isLocalFileReadOnly } from "../../lib/local-files/access";
import { moveWorkbenchFavorites, moveWorkbenchFilePreferences, moveWorkbenchReaderPreferences } from "./file-path-state";
import { CROSS_DRAFTS_DATABASE, CROSS_SETTINGS_PREFIX } from "./storage";
import type { ReplacementPaths, ReplacementReview } from "../../lib/local-files/browser-operation-contract";

export const WORKBENCH_ID = "cross.shell";
/** Independent file host. Uses the real service authorization engine, without
 * starting Nine Rings App, builtin plugins, document database or sync services. */
export function createWorkbenchHost(open: (request: BrowserFileOpen) => void | Promise<void>, afterSave?: (rootId: string, node: string) => Promise<void>, directoryOperationsAllowed: () => boolean = () => true) {
  pluginRuntime.setEnabled(true);
  const owner = pluginRuntime.activate(WORKBENCH_ID, ["panels.present", "filesystem.files.read", "filesystem.files.write"]);
  workspacePanels.register(owner, { id: "browser", label: "文件工作台", icon: "compare", renderer: "file-browser" });
  const assertActive = () => pluginRuntime.assert(owner, "filesystem.files.read");
  const fileClipboard = isTauriRuntime() ? new BrowserFileClipboard(request => invoke("workbench_file_clipboard", { request })) : undefined;
  const mutations = new Set<(change: import("../../lib/local-files/browser-operation-contract").BrowserMutation) => void>();
  const notify = (change: import("../../lib/local-files/browser-operation-contract").BrowserMutation) => {
    fileClipboard?.reconcile(change);
    for (const listener of mutations) { try { listener(change); } catch { /* Observers cannot change a confirmed filesystem result. */ } }
  };
  const drafts = createLocalDraftStore(CROSS_DRAFTS_DATABASE, () => {
    window.dispatchEvent(new Event("cross:drafts"));
    try { localStorage.setItem("cross:drafts-revision", crypto.randomUUID()); } catch { /* The confirmed IndexedDB transaction remains authoritative. */ }
  }, { retainUntilResolved: true });
  const replacementsSupported = isTauriRuntime() && /^(Mac|Linux|Win)/.test(navigator.platform);
  const assertReplacementTarget = (paths: ReplacementPaths) => {
    pluginRuntime.assert(owner, "filesystem.files.write");
    if (isLocalFileReadOnly(paths.targetRootId, paths.targetNode)) throw new Error("REPLACEMENT_NOT_WRITTEN: 目标文件或目录为只读");
  };
  const transfers = isTauriRuntime() ? verifiedTransfers(() => pluginRuntime.assert(owner, "filesystem.files.write")) : undefined;
  const operations = createWorkbenchOperations({ transfers, assertActive: () => { pluginRuntime.assert(owner, "filesystem.files.write"); if (!isTauriRuntime()) throw new Error("目录操作仅适用于桌面版授权目录。"); }, files: {
    ...localFileService,
    transferReviewed: transfers?.copy,
    replace: replacementsSupported ? (paths, expected) => {
      assertReplacementTarget(paths);
      return invoke<{ backupPath: string }>("workbench_replace_file", { paths, expected });
    } : undefined,
    relocateAcrossRoots: isTauriRuntime(),
    relocateOpen: isTauriRuntime() ? (rootId, node, parent, name, signal, inlineRename, targetRootId = rootId) => {
      if (isRemoteRoot(rootId) || isRemoteRoot(targetRootId)) throw new Error("MOVE_RELOCATION_NOT_WRITTEN: 请先处理远程编辑标签。");
      if (signal.aborted) throw new Error("MOVE_RELOCATION_NOT_WRITTEN: 已停止移动");
      if (isLocalFileReadOnly(rootId, node)) throw new Error("MOVE_RELOCATION_NOT_WRITTEN: 来源为只读");
      if (isLocalFileReadOnly(targetRootId, [parent, name].filter(Boolean).join("/"))) throw new Error("MOVE_RELOCATION_NOT_WRITTEN: 目标为只读");
      return invoke<string>("workbench_move_open_file", { rootId, node, parent, name, inlineRename, targetRootId });
    } : undefined,
  }, notify, resolvePath: async (rootId, node) => isRemoteRoot(rootId) ? `ssh:${rootId}/${node}` : canonicalChildPath(await localFileService.displayPath(rootId, ""), node),
  async reconcileMove(rootId, node, targetRootId, targetNode) {
    moveWorkbenchFavorites(rootId, node, targetRootId, targetNode);
    moveWorkbenchFilePreferences(`${rootId}:${node}`, `${targetRootId}:${targetNode}`);
    moveWorkbenchReaderPreferences(rootId, node, targetRootId, targetNode);
  } }, drafts, isTauriRuntime() ? new BrowserQueueHistory(`${CROSS_SETTINGS_PREFIX}file-browser-results:`) : undefined);
  const { queue } = operations;
  const provider = createBrowserDirectoryProvider({
    assertActive, files: workbenchFiles,
    async open(request, signal) { signal.throwIfAborted(); operations.assertIdle(); await open(request); },
  });
  const source: LocalSourceHost = {
    assertActive,
    canChooseEncoding: rootId => isTauriRuntime() && (!isRemoteRoot(rootId) || supportsRemoteEncoding(rootId)),
    async read(rootId, node, encoding) { operations.assertIdle(); const result = await workbenchFiles.readSnapshot(rootId, node, encoding); assertActive(); return result; },
    watch: (rootId, node, signal, notify) => workbenchFiles.watch(rootId, node, true, signal, notify),
    async stat(rootId, node) {
      if (!workbenchFiles.supportsDirectoryChanges(rootId)) return null;
      const result = await workbenchFiles.stat(rootId, node); assertActive(); return result;
    },
    async write(rootId, node, text, base) {
      operations.assertIdle();
      const result = await workbenchFiles.write(rootId, node, text, base);
      for (const notify of mutations) { try { notify({ kind: "refresh", rootId, node }); } catch { /* A viewer observer cannot fail a confirmed write. */ } }
      if (afterSave) await afterSave(rootId, node).catch(cause => console.error("Saved file notification failed", cause));
      return result;
    },
    async saveCopy(name, text, base) { assertActive(); if (!isTauriRuntime()) return "unsupported"; const result = await localFileService.saveAs(name, text, base); assertActive(); return result; },
    canSaveOriginal: rootId => workbenchFiles.canSaveOriginal(rootId),
    drafts,
  };
  const viewMenu = createBrowserViewMenu();
  const workspace: BrowserWorkspaceHost = {
    viewMenu,
    fileClipboard,
    verifiedTransfers: transfers,
    shortcutReservations: () => [
      { shortcut: "Mod+Shift+P", label: "命令面板" },
      { shortcut: "Mod+,", label: "工作台设置" },
      ...(isTauriRuntime() ? [
        { shortcut: "Shift+1", label: "目录命令 (!)" },
        { shortcut: "Mod+N", label: "新建文件" },
        { shortcut: "Mod+Shift+J", label: "切换工作台和编辑器窗口" },
      ] : []),
    ],
    openInNewEditor: isTauriRuntime() ? async (rootId, node) => {
      assertActive(); operations.assertIdle();
      const target = node.link === "file" ? await workbenchFiles.resolveLink(rootId, node.id) : node;
      assertActive(); operations.assertIdle();
      if (!canOpenTextInEditor(target) || target.link) throw new Error("请在文件浏览窗口预览此类型的文件。");
      await invoke("workbench_open_in_new_editor", { rootId, node: target.id });
    } : undefined,
    openEditors: isTauriRuntime() ? async files => {
      const signal = new AbortController().signal;
      let opened = 0;
      for (const file of files) {
        try {
          assertActive(); operations.assertIdle();
          await provider.open(file.rootId, file.rootName, file.node, signal);
          opened++;
        } catch (cause) {
          throw new Error(`已打开 ${opened}/${files.length} 个文件；打开“${file.node.name}”失败：${String(cause)}`);
        }
      }
    } : undefined,
    provider, queue, settings: browserSettings(CROSS_SETTINGS_PREFIX), showQueueHistory: Boolean(queue.historyKey()), presentation: "compact",
    assertActive, roots: () => workbenchFiles.roots(), choose: () => localFileService.choose(),
    addFiles: files => localFileService.addFiles(files),
    async revokeRoot(rootId) {
      operations.assertIdle();
      if (!directoryOperationsAllowed()) throw new Error("请先关闭独立编辑器，再撤销目录授权。");
      if (isRemoteRoot(rootId)) await removeRemote(rootId);
      else await localFileService.remove(rootId);
      fileClipboard?.reconcile({ kind: "trash", rootId, node: "" });
      assertActive();
    },
    externalOpen: isTauriRuntime() ? { open: (rootId, node, chooseApplication) => isRemoteRoot(rootId) ? Promise.resolve(false) : localFileService.openExternal(rootId, node, chooseApplication) } : undefined,
    zipArchive: {
      async read(rootId, node, signal) { assertActive(); const blob = await workbenchFiles.readZipPreview(rootId, node, signal); assertActive(); return blob; },
      async save(name, bytes) {
        assertActive();
        if (isTauriRuntime()) return invoke<boolean>("local_files_save_extracted", { name, bytes: Array.from(bytes) });
        const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
        const link = document.createElement("a");
        link.href = url; link.download = name;
        try { link.click(); } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
        return true;
      },
    },
    systemProperties: isTauriRuntime() ? async (rootId, node) => !isRemoteRoot(rootId) && ((await localFileService.fileProperties(rootId, node, true)).systemShown ?? false) : undefined,
    displayPath: (rootId, node) => workbenchFiles.displayPath(rootId, node), absolutePaths: isTauriRuntime(), sessionRoots: !isTauriRuntime(),
    homeDirectory: isTauriRuntime() ? () => invoke<string>("workbench_home_directory") : undefined,
    supportsDirectoryPicker: () => localFileService.supportsDirectoryPicker(),
    supportsDirectoryChanges: rootId => workbenchFiles.supportsDirectoryChanges(rootId),
    canWrite: rootId => isTauriRuntime() && !isRemoteRoot(rootId) && localFileService.canRename(rootId), canTransfer: () => isTauriRuntime() && localFileService.canTransfer(), canTrash: () => isTauriRuntime() && localFileService.canTrash(),
    previewReplacement: replacementsSupported ? async paths => {
      assertReplacementTarget(paths);
      await operations.assertPathClean(paths.rootId, paths.node);
      await operations.assertPathClean(paths.targetRootId, paths.targetNode);
      assertReplacementTarget(paths);
      return invoke<ReplacementReview>("workbench_preview_replacement", { paths });
    } : undefined,
    search: (roots, query, options, showHidden, signal, onProgress, scope) => searchLocalFiles(roots, query, options, showHidden, signal, onProgress, scope, workbenchFiles),
    subscribeMutations(listener) { mutations.add(listener); return () => { mutations.delete(listener); }; },
  };
  let disposed = false;
  return { workspace, source, finishRenameDraft: drafts.finishRename, removeReviewedDraft: drafts.removeReviewed, viewMenu, operations, receiveMutation: notify, dispose() {
    if (disposed) return;
    disposed = true; mutations.clear(); operations.dispose(); pluginRuntime.deactivate(WORKBENCH_ID); localFileService.release();
  } };
}
