import { useSyncExternalStore, type ClipboardEvent, type KeyboardEvent } from "react";
import { isMacPlatform, shortcutLetter } from "../lib/shortcuts";
import { displayBrowserShortcut } from "../lib/local-files/browser-shortcuts";
import { isLocalFileTreeReadOnly } from "../lib/local-files/access";
import { EMPTY_FILE_CLIPBOARD, type FileClipboardMode, type FileClipboardTarget } from "../lib/local-files/browser-file-clipboard";
import type { BrowserDragSource } from "../lib/local-files/browser-drag";
import type { BrowserWorkspaceHost } from "../lib/local-files/browser-workspace-contract";

const emptySnapshot = () => EMPTY_FILE_CLIPBOARD;
const noSubscription = () => () => {};

export function useBrowserFileClipboard(workspace: BrowserWorkspaceHost, onQueued: () => void, message: (text: string, kind?: "error") => void = () => {}) {
  const clipboard = workspace.fileClipboard;
  const snapshot = useSyncExternalStore(clipboard?.subscribe ?? noSubscription, clipboard?.getSnapshot ?? emptySnapshot);
  const report = (error: unknown) => message(String(error), "error");
  const enabled = Boolean(clipboard && workspace.canTransfer());
  const canStage = (source: BrowserDragSource | null, mode: FileClipboardMode) => enabled && !snapshot.busy && Boolean(source?.nodes.length &&
    (mode === "copy" || (workspace.canWrite(source.rootId) && source.nodes.every(node => !isLocalFileTreeReadOnly(source.rootId, node)))));
  const stage = (source: BrowserDragSource | null, mode: FileClipboardMode) => {
    if (!clipboard || !source || !canStage(source, mode)) return;
    void clipboard.stage(workspace, source, mode).then(() => {
      message(mode === "cut" ? `已剪切 ${source.nodes.length} 项，粘贴时移动` : `已复制 ${source.nodes.length} 项`);
    }).catch(report);
  };
  const paste = (target: FileClipboardTarget | null) => {
    if (!clipboard || !target) return;
    void clipboard.paste(workspace, target, report).then(onQueued).catch(report);
  };
  const keys = (event: KeyboardEvent | ClipboardEvent, source: BrowserDragSource | null, target: FileClipboardTarget | null) => {
    if (!enabled || event.defaultPrevented) return false;
    let action: string | null = event.type;
    if ("key" in event) {
      if (event.nativeEvent.isComposing || event.keyCode === 229 || event.shiftKey || event.altKey || event.getModifierState("AltGraph")) return false;
      if (isMacPlatform() ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return false;
      const key = shortcutLetter(event);
      action = key === "c" ? "copy" : key === "x" ? "cut" : key === "v" ? "paste" : null;
    }
    if (action !== "copy" && action !== "cut" && action !== "paste") return false;
    event.preventDefault();
    event.stopPropagation();
    if (!("key" in event) || !event.repeat) {
      if (action === "paste") paste(target);
      else stage(source, action);
    }
    return true;
  };
  const restore = (trigger?: HTMLElement) => trigger?.focus({ preventScroll: true });
  const pasteAction = (target: FileClipboardTarget | null, label = "粘贴", trigger?: HTMLElement) => enabled ? [{
    label, hint: displayBrowserShortcut("Mod+V", isMacPlatform()),
    disabled: !target || !clipboard?.canPaste(workspace, target), run: () => { restore(trigger); paste(target); },
  }] : [];
  const actions = (source: BrowserDragSource | null, target: FileClipboardTarget | null, pasteLabel: string, trigger?: HTMLElement) => enabled ? [
    { label: "复制", separator: true, hint: displayBrowserShortcut("Mod+C", isMacPlatform()), disabled: !canStage(source, "copy"), run: () => { restore(trigger); stage(source, "copy"); } },
    { label: "剪切", hint: displayBrowserShortcut("Mod+X", isMacPlatform()), disabled: !canStage(source, "cut"), run: () => { restore(trigger); stage(source, "cut"); } },
    ...pasteAction(target, pasteLabel, trigger),
  ] : [];
  const isCut = (rootId: string, node: string) =>
    snapshot.contents?.mode === "cut" && snapshot.contents.rootId === rootId && cutNodes.has(node);
  const cutNodes = new Set(snapshot.contents?.mode === "cut" ? snapshot.contents.nodes : []);
  return { enabled, actions, pasteAction, isCut, keys };
}
