import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useTransientMessage } from "../hooks/useTransientMessage";
import { copyToClipboard } from "../lib/clipboard";
import type { BrowserSettingsStore } from "../lib/local-files/browser-workspace-contract";
import { formatFileInfoText, PREVIEW_INFO_PIN_EVENT, PREVIEW_INFO_PIN_KEY, readPreviewInfoPinned, savePreviewInfoPinned } from "../lib/local-files/preview-info-pin";
import { SELECT_FOCUSED_CONTENT_EVENT } from "../lib/shortcuts";
import { ToolbarIcon } from "./ToolbarIcon";
import { WorkspaceDialog } from "./WorkspaceDialog";

export function usePreviewInfoPin(settings: BrowserSettingsStore, enabled: boolean) {
  const [pinned, setPinned] = useState(() => enabled && readPreviewInfoPinned(settings));
  useEffect(() => {
    if (!enabled) return;
    const sync = () => setPinned(readPreviewInfoPinned(settings));
    const stored = (event: StorageEvent) => { if (event.key === null || event.key.endsWith(PREVIEW_INFO_PIN_KEY)) sync(); };
    sync();
    window.addEventListener(PREVIEW_INFO_PIN_EVENT, sync);
    window.addEventListener("storage", stored);
    return () => { window.removeEventListener(PREVIEW_INFO_PIN_EVENT, sync); window.removeEventListener("storage", stored); };
  }, [settings, enabled]);
  return [enabled && pinned, (next: boolean) => savePreviewInfoPinned(settings, next)] as const;
}

function CopyInfo({ scope }: { scope: RefObject<HTMLElement> }) {
  const { message, showMessage } = useTransientMessage();
  const copy = async () => {
    const root = scope.current;
    if (!root) return;
    const selection = window.getSelection();
    const selected = selection && root.contains(selection.anchorNode) ? selection.toString() : "";
    // Copy exactly what is displayed, including metadata that arrived later.
    const rows = Array.from(root.querySelectorAll<HTMLElement>("dt, [data-info-label]"), term => {
      if (term.dataset.infoLabel) return [term.dataset.infoLabel, term.textContent ?? ""] as const;
      const value = term.nextElementSibling as HTMLElement | null;
      return [term.textContent ?? "", value?.dataset.infoValue ?? value?.textContent ?? ""] as const;
    });
    try {
      await copyToClipboard(selected.trim() ? selected : formatFileInfoText(rows), { reportFailure: true });
      showMessage("已复制", 1600);
    } catch { showMessage("复制失败", 3000); }
  };
  return <>
    <span className="file-browser-info-status" role="status">{message}</span>
    <button type="button" className="btn-icon" aria-label="复制文件信息" title="复制选中文字或全部信息"
      onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()} onClick={() => void copy()}><ToolbarIcon name="copy" /></button>
  </>;
}

export function FileBrowserPreviewInfoDialog({ children, onClose, copyable = false, onPin }: { children: ReactNode; onClose(): void; copyable?: boolean; onPin?(): void }) {
  const body = useRef<HTMLDivElement>(null);
  return <WorkspaceDialog title="预览文件信息" className={copyable ? "file-info-dialog" : undefined} onClose={onClose} headingActions={copyable && <span className="file-browser-info-actions">
    <CopyInfo scope={body} />
    {onPin && <button type="button" className="btn-icon" aria-label="固定文件信息" title="固定文件信息，切换文件时保持显示" onClick={onPin}><ToolbarIcon name="pin" /></button>}
  </span>}>
    {copyable ? <div ref={body} className="file-browser-info-body">{children}</div> : children}
  </WorkspaceDialog>;
}

/** Docked beside the preview. The host reserves the space with margins and
 * padding, so existing direct-child layout rules of every preview kind stay intact. */
export function FileBrowserPreviewInfoPanel({ children, onUnpin, onClose }: {
  children: ReactNode; onUnpin(): void; onClose(): void;
}) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // The parent ref is not attached yet when both mount together.
    const element = body.current?.closest<HTMLElement>(".file-browser-quick-preview");
    if (!element) return;
    let bar: Element | null = null;
    const place = () => {
      const width = element.offsetWidth;
      if (!width) return;
      element.dataset.infoDock = width >= 760 ? "side" : "bottom";
      element.style.setProperty("--preview-info-height", `${Math.round(element.offsetHeight * 0.4)}px`);
      // Readers own their bar, and switching files replaces it.
      const current = element.querySelector(":scope > .file-browser-preview-bar, .file-browser-reader-bar");
      if (current !== bar) {
        if (bar) observer.unobserve(bar);
        bar = current;
        if (bar) observer.observe(bar);
      }
      if (bar) element.style.setProperty("--preview-info-top", `${Math.round(bar.getBoundingClientRect().bottom - element.getBoundingClientRect().top)}px`);
    };
    const observer = new ResizeObserver(place);
    observer.observe(element);
    const swaps = new MutationObserver(place);
    swaps.observe(element, { childList: true });
    place();
    // The native Select All menu command arrives as a custom event.
    const selectAll = () => { if (body.current?.firstElementChild) window.getSelection()?.selectAllChildren(body.current.firstElementChild); };
    const content = body.current;
    content?.addEventListener(SELECT_FOCUSED_CONTENT_EVENT, selectAll);
    return () => {
      content?.removeEventListener(SELECT_FOCUSED_CONTENT_EVENT, selectAll);
      observer.disconnect(); swaps.disconnect(); delete element.dataset.infoDock;
      element.style.removeProperty("--preview-info-height"); element.style.removeProperty("--preview-info-top");
    };
  }, []);
  return <aside className="file-browser-info-panel" aria-label="固定的文件信息">
    <div className="file-browser-reader-panel-heading">
      <strong>文件信息</strong>
      <CopyInfo scope={body} />
      <button type="button" className="btn-icon" aria-label="取消固定文件信息" title="取消固定" aria-pressed="true" onClick={onUnpin}><ToolbarIcon name="pin" /></button>
      <button type="button" className="btn-icon" aria-label="关闭文件信息" title="关闭文件信息" onClick={onClose}><ToolbarIcon name="close" /></button>
    </div>
    <div ref={body} className="file-browser-info-body" tabIndex={0}>{children}</div>
  </aside>;
}
