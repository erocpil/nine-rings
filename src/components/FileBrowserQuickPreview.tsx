import type { SourceSearchPresentation } from "../lib/source-search";
import { textInfoRows } from "../lib/local-files/file-info-format";
import { FileBrowserPreviewInfoDialog, FileBrowserPreviewInfoPanel, usePreviewInfoPin } from "./FileBrowserPreviewInfo";
import { browserSettings } from "../lib/local-files/browser-settings";
import type { BrowserSettingsStore } from "../lib/local-files/browser-workspace-contract";
import type { TextReaderHandle } from "./FileBrowserTextReader";
import { captureRenderedPreview, captureTextPreview } from "../lib/preview-scroll-position";
import { previewDiskVersion, QUICK_TEXT_PREVIEW_LENGTH, releaseBrowserPreview, type PreviewScrollPosition } from "../lib/local-files/browser-preview";
import { FileBrowserFileDetails, type MediaMetadataSection } from "./FileBrowserFileDetails";
import { localImageBlob } from "../lib/local-files/image-object-url";
import { imageMetadataRows, type MediaMetadataReader } from "../lib/local-files/media-metadata";
import { FileBrowserDirectorySize } from "./FileBrowserDirectorySize";
import type { BrowserDirectorySizeCache } from "../lib/local-files/browser-directory-size";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, useMemo, useCallback, type ReactNode } from "react";
import type { BrowserDirectoryProvider } from "../lib/local-files/browser-contract";
import type { DockSide } from "../lib/document-dock-layout";
import { ToolbarIcon } from "./ToolbarIcon";
import { FileBrowserMarkdownMode } from "./FileBrowserMarkdownMode";
import { FileBrowserPreviewText } from "./FileBrowserPreviewText";
import { FileBrowserPreviewImage } from "./FileBrowserPreviewImage";
import { useLocalFileRevisionCheck } from "../hooks/useLocalFileRevisionCheck";
import { useDialogFocus } from "../hooks/useDialogFocus";
const TextReader = lazy(() => import("./FileBrowserTextReader").then(module => ({ default: module.FileBrowserTextReader })));
const EpubPreview = lazy(() => import("./FileBrowserPreviewEpub").then(module => ({ default: module.FileBrowserPreviewEpub })));
const PdfPreview = lazy(() => import("./FileBrowserPreviewPdf").then(module => ({ default: module.FileBrowserPreviewPdf })));
const MarkdownPreview = lazy(() => import("./FileBrowserPreviewMarkdown").then(module => ({ default: module.FileBrowserPreviewMarkdown })));
export function FileBrowserQuickPreview({ rootId, node, provider, active, revision, onClose, onNavigate, headerActions, panelSide, followSide, directorySize, allowReaderDock = false, showMediaMetadata = false, pinnableInfo = false, watchDisk = false, navigationAfterInfo = false, closeLabel = "关闭快速预览", autoFocus = false, navigationAxis = "vertical", previous = true, next = true, settings: suppliedSettings }: { settings?: BrowserSettingsStore; headerActions?: ReactNode; panelSide?: DockSide; followSide?: 0 | 1; directorySize?: { cache: BrowserDirectorySizeCache; invalidation: number }; allowReaderDock?: boolean; showMediaMetadata?: boolean; pinnableInfo?: boolean; watchDisk?: boolean; navigationAfterInfo?: boolean; rootId: string; node?: string; provider: BrowserDirectoryProvider; active: boolean; revision: number; onClose: () => void; closeLabel?: string; autoFocus?: boolean; navigationAxis?: "vertical" | "horizontal"; previous?: boolean; next?: boolean; onNavigate?: (direction: -1 | 1) => boolean }) {
  const defaultSettings = useMemo(() => browserSettings(), []);
  const settings = suppliedSettings ?? defaultSettings;
  const textReader = useRef<TextReaderHandle | null>(null);
  const searchSession = useRef<SourceSearchPresentation | null>(null);
  const bindReader = useCallback((handle: TextReaderHandle | null) => { textReader.current = handle; }, []);
  const [textTools, setTextTools] = useState<HTMLSpanElement | null>(null);
  const [properties, setProperties] = useState(false), [opening, setOpening] = useState(false);
  const [loaded, setPreview] = useState<{
    value: Awaited<ReturnType<typeof provider.preview>>;
    rootId: string; node: string; provider: BrowserDirectoryProvider; revision: string;
  } | null>(null);
  const [error, setError] = useState(""), [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [diskChange, setDiskChange] = useState<{ version: string; status: "changed" | "unavailable" } | null>(null);
  const version = `${revision}:${refresh}`;
  const isDirectory = Boolean(directorySize);
  const sameSelection = !isDirectory && loaded?.rootId === rootId && loaded.node === node && loaded.provider === provider;
  const ready = active && sameSelection && loaded.revision === version;
  // Keep the last text mounted while resolving a new selection. Media uses
  // abort-owned resources, so only text can safely outlive the prior request.
  const retaining = !isDirectory && !ready && active && Boolean(node) && loaded?.value.kind === "text"
    && loaded.rootId === rootId && loaded.provider === provider;
  const preview = ready || retaining ? loaded?.value ?? null : null;
  const shownNode = retaining ? loaded.node : node;
  const filename = shownNode?.split("/").pop();
  const diskIdentity = JSON.stringify([rootId, node, version]);
  const stale = diskChange?.version === diskIdentity ? diskChange.status : undefined;
  const refreshing = retaining && sameSelection;
  const [renderMarkdown, setRenderMarkdown] = useState(true);
  const markdown = /\.(md|markdown)$/i.test(shownNode ?? "");
  const [wrap, setWrap] = useState(true);
  const [findOpen, setFindOpen] = useState(false), [query, setQuery] = useState(""), [matchCase, setMatchCase] = useState(false), [navigationMessage, setNavigationMessage] = useState("");
  const positions = useMemo<{ source: PreviewScrollPosition; rendered: PreviewScrollPosition }>(() => ({
    source: { top: 0, left: 0 }, rendered: { top: 0, left: 0 },
    // A new displayed file starts at its beginning, even if the old view stayed mounted.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [rootId, shownNode]);
  const previewKey = JSON.stringify([rootId, shownNode, loaded?.revision]);
  const host = useRef<HTMLElement>(null);
  const focusButton = useRef<HTMLButtonElement>(null);
  const [focusIdentity, setFocusIdentity] = useState<string | null>(null);
  const [focusTools, setFocusTools] = useState(false);
  const media = preview?.kind === "pdf" || preview?.kind === "epub" ? preview.kind : undefined;
  const mediaIdentity = JSON.stringify([rootId, node, media]);
  const readerFocus = Boolean(media && focusIdentity === mediaIdentity);
  const exitReaderFocus = () => { setFocusIdentity(null); setFocusTools(false); };
  useDialogFocus(host, readerFocus, focusButton, focusButton);
  const [pdfMetadata, setPdfMetadata] = useState<{ blob: Blob; read: MediaMetadataReader | null }>();
  const pdfBlob = showMediaMetadata && preview?.kind === "pdf" ? preview.value : undefined;
  const receivePdfMetadata = useCallback((read: MediaMetadataReader | null) => { if (pdfBlob) setPdfMetadata({ blob: pdfBlob, read }); }, [pdfBlob]);
  const imageUrl = showMediaMetadata && preview?.kind === "image" ? preview.value : undefined;
  // Counts from a truncated preview would understate the file.
  const textSource = pinnableInfo && ready && preview?.kind === "text" ? preview.truncated ? preview.markdownSource : preview.value : undefined;
  const textFormat = textSource !== undefined && preview?.kind === "text" ? preview.format : undefined;
  const metadata = useMemo<MediaMetadataSection | undefined>(() => {
    if (imageUrl) return { title: "图片信息", read: async () => {
      const blob = localImageBlob(imageUrl);
      if (!blob) throw new Error("unavailable");
      const image = host.current?.querySelector<HTMLImageElement>(".file-browser-preview-image img");
      // A pinned panel can ask before the image has decoded.
      if (image && !image.complete) await image.decode().catch(() => {});
      return imageMetadataRows(blob, image ? { width: image.naturalWidth, height: image.naturalHeight } : undefined);
    } };
    if (textSource !== undefined) return { title: "文本信息", read: async () => textInfoRows(textSource, textFormat) };
    if (!pdfBlob) return undefined;
    const loadedPdf = pdfMetadata?.blob === pdfBlob ? pdfMetadata : undefined;
    return { title: "PDF 信息", read: loadedPdf?.read ?? undefined, unavailable: loadedPdf?.read === null };
  }, [imageUrl, pdfBlob, pdfMetadata, textSource, textFormat]);
  const request = useRef<AbortController | null>(null);
  const [cancelled, setCancelled] = useState(false);
  useLayoutEffect(() => { if (active && autoFocus) host.current?.focus({ preventScroll: true }); }, [active, autoFocus]);
  useEffect(() => {
    exitReaderFocus();
    setPreview(current => !isDirectory && active && node && current?.rootId === rootId && current.provider === provider && current.value.kind === "text" ? current : null);
    setError(""); setLoading(false); setNavigationMessage(""); setCancelled(false); setProperties(false); setOpening(false);
    if (!active || !node || isDirectory) return;
    const controller = new AbortController(); request.current = controller;
    let owned: Awaited<ReturnType<typeof provider.preview>> | null = null;
    controller.signal.addEventListener("abort", () => { releaseBrowserPreview(owned); owned = null; }, { once: true });
    const timer = window.setTimeout(() => {
      setLoading(true);
      void provider.preview(rootId, node, controller.signal, watchDisk).then(value => {
        if (controller.signal.aborted) { releaseBrowserPreview(value); return; }
        owned = value;
        setPreview({ value, rootId, node, provider, revision: version });
        setDiskChange(null);
      }).catch(reason => {
        if (controller.signal.aborted) return;
        setPreview(current => current?.value.kind === "text" && current.rootId === rootId && current.node === node && current.provider === provider ? current : null);
        setError(String(reason));
      }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [rootId, node, active, provider, version, watchDisk, isDirectory]);
  useLocalFileRevisionCheck({
    identity: diskIdentity,
    enabled: watchDisk && ready && Boolean(preview?.disk) && (preview?.kind !== "text" || Boolean(provider.textSnapshot)),
    baseline: () => preview?.disk ?? null,
    canCheck: () => Boolean(node && request.current && !request.current.signal.aborted),
    stat: () => provider.properties(rootId, node!, request.current!.signal),
    read: async () => {
      const signal = request.current!.signal;
      if (preview?.kind === "text" && provider.textSnapshot) return provider.textSnapshot(rootId, node!, signal);
      return previewDiskVersion(await provider.properties(rootId, node!, signal));
    },
    onChecked: change => setDiskChange(change ? { version: diskIdentity, status: "changed" } : null),
    onError: () => setDiskChange({ version: diskIdentity, status: "unavailable" }),
  });
  const refreshPreview = () => {
    setError(""); setCancelled(false); setDiskChange(null); setRefresh(value => value + 1);
  };
  const refreshFailed = refreshing && Boolean(error || cancelled);
  const status = refreshFailed ? cancelled ? "已中断刷新" : "刷新失败"
    : refreshing ? "正在刷新" : retaining ? `正在切换到 ${node?.split("/").pop()}`
      : stale === "changed" ? "磁盘已变化" : stale === "unavailable" ? "无法核验磁盘" : "";
  const find = () => {
    if (!ready) return;
    if (!markdown && textReader.current) { textReader.current.find(); return; }
    setFindOpen(true);
    requestAnimationFrame(() => host.current?.querySelector<HTMLInputElement>('[aria-label="查找预览文本"]')?.focus());
  };
  const step = (direction: -1 | 1) => { if (onNavigate && !onNavigate(direction)) setNavigationMessage(`已加载范围中没有${direction === 1 ? "下一" : "上一"}文件；可在来源列表加载更多。`); };
  const changeMarkdownMode = (value: boolean) => {
    const rendered = host.current?.querySelector<HTMLElement>(".markdown-preview-scroll"), raw = host.current?.querySelector<HTMLElement>('pre[aria-label="预览文本"]');
    const current = renderMarkdown ? positions.rendered : positions.source;
    if (rendered) captureRenderedPreview(rendered, current, preview?.kind === "text" ? preview.value.length : 0);
    else if (raw) captureTextPreview(raw, current);
    const target = value ? positions.rendered : positions.source;
    target.offset = current.offset;
    setRenderMarkdown(value); closeFind();
  };
  const closeFind = () => { setFindOpen(false); host.current?.focus({ preventScroll: true }); };
  const findInput = findOpen ? { query, onQuery: setQuery, matchCase, onCase: setMatchCase, onCloseFind: closeFind } : undefined;
  const openMarkdownLink = async (href: string) => {
    const controller = request.current;
    if (!ready || !node || !controller || controller.signal.aborted || opening) return;
    setOpening(true);
    setNavigationMessage("");
    try {
      await provider.openMarkdownLink(rootId, node, href, controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) setNavigationMessage(`无法打开 Markdown 链接：${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      if (!controller.signal.aborted) setOpening(false);
    }
  };
  const horizontalNavigation = navigationAxis === "horizontal";
  const navigation = onNavigate && <>
    <button type="button" className="btn-icon" aria-label={horizontalNavigation ? "上一文件" : "预览上一文件"}
      disabled={!previous} title={`上一文件（${horizontalNavigation ? "←" : "↑"}，当前已加载范围）`} onClick={() => step(-1)}><ToolbarIcon name="chevronLeft" /></button>
    <button type="button" className="btn-icon" aria-label={horizontalNavigation ? "下一文件" : "预览下一文件"}
      disabled={!next} title={`下一文件（${horizontalNavigation ? "→" : "↓"}，当前已加载范围）`} onClick={() => step(1)}><ToolbarIcon name="chevronRight" /></button>
  </>;
  const previewTitle = <strong className="file-browser-preview-title" title={shownNode}><span>{!media && <span className="file-browser-preview-prefix">预览 · </span>}{filename || "未选择文件"}</span>{preview && <small> · 已保存 · 只读</small>}{status && <small className={stale || refreshFailed ? "is-stale" : undefined} role="status" title={status}> · {status}</small>}</strong>;
  const refreshButton = (stale || refreshFailed) && <button type="button" className="btn-icon file-browser-preview-refresh" title="刷新预览，读取当前磁盘版本" aria-label="刷新预览" onClick={refreshPreview}><ToolbarIcon name="refresh" /></button>;
  const [infoPinned, setInfoPinned] = usePreviewInfoPin(settings, pinnableInfo);
  const infoDocked = infoPinned && !readerFocus;
  const closeDockedInfo = (reopen: boolean) => {
    setInfoPinned(false);
    if (reopen && node) setProperties(true);
    else host.current?.focus({ preventScroll: true });
  };
  const propertiesButton = node && <button type="button" className="btn-icon" title="文件信息" aria-label="预览文件信息" aria-expanded={pinnableInfo ? infoDocked || properties : undefined} disabled={Boolean(retaining) && !infoDocked} onClick={() => infoDocked ? setInfoPinned(false) : setProperties(true)}><ToolbarIcon name="info" /></button>;
  const closeButton = <button type="button" className="btn-icon" aria-label={closeLabel} title="关闭预览，返回文件浏览" onClick={onClose}><ToolbarIcon name="close" /></button>;
  const follow = followSide !== undefined && <small className="file-browser-preview-follow">跟随{followSide === 0 ? "左栏" : "右栏"}</small>;
  const readerHeader = {
    filename,
    context: follow,
    title: previewTitle,
    fileActions: <>{refreshButton}{!navigationAfterInfo && navigation}{propertiesButton}{navigationAfterInfo && navigation}{headerActions}</>,
    close: closeButton,
    focusActions: <>{media && readerFocus && <button type="button" className="btn-icon file-reader-focus-control" aria-label={`${media.toUpperCase()} 阅读工具`} title="阅读工具" aria-expanded={focusTools} onClick={() => setFocusTools(value => !value)}><ToolbarIcon name="sliders" /></button>}
    {media && <button ref={focusButton} type="button" className="btn-icon file-reader-focus-control"
      aria-label={media === "pdf" ? readerFocus ? "退出 PDF 全屏阅读" : "进入 PDF 全屏阅读" : readerFocus ? "退出 EPUB 专注模式" : "进入 EPUB 专注模式"}
      title={readerFocus ? "退出专注阅读" : "进入专注阅读"} aria-pressed={readerFocus}
      onKeyDown={event => {
        if (event.key !== "Escape" || !readerFocus) return;
        event.preventDefault(); event.stopPropagation(); exitReaderFocus();
      }}
      onClick={() => { if (readerFocus) exitReaderFocus(); else setFocusIdentity(mediaIdentity); }}>
      <ToolbarIcon name={readerFocus ? "compress" : "expandDiagonal"} />
    </button>}</>,
  };
  const directoryStats = active && node && directorySize ? <FileBrowserDirectorySize key={JSON.stringify([rootId, node, directorySize.invalidation])}
    rootId={rootId} node={node} name={filename ?? node} provider={provider} cache={directorySize.cache} automatic /> : undefined;
  const loadingReader = (format: string) => <><header className="file-browser-preview-bar">{previewTitle}<div className="file-browser-preview-actions">{follow}{readerHeader.fileActions}</div>{closeButton}</header><p role="status">正在加载 {format} 预览…</p></>;
  return <section ref={host} tabIndex={0} className="file-browser-quick-preview" aria-label="快速预览"
    data-preview-panel-side={panelSide} data-reader-focus={readerFocus ? media : undefined} data-reader-tools={focusTools} onKeyDown={event => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && readerFocus) { event.preventDefault(); event.stopPropagation(); exitReaderFocus(); return; }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f" && ready && preview?.kind === "text") { event.preventDefault(); event.stopPropagation(); find(); return; }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "g" && ready && preview?.kind === "text" && !markdown) { event.preventDefault(); event.stopPropagation(); textReader.current?.goto(); return; }
    if (event.key === "Escape" && findOpen && preview?.kind === "text") { event.preventDefault(); event.stopPropagation(); closeFind(); return; }
    if (!(event.target instanceof HTMLElement) || event.target.closest("input,select,textarea") || (event.target !== event.currentTarget && !event.target.closest("header")) || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const keys = navigationAxis === "horizontal" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    if (onNavigate && keys.includes(event.key)) { event.preventDefault(); event.stopPropagation(); step(event.key === keys[0] ? -1 : 1); }
  }}>
    {!media && <header className="file-browser-preview-bar">{previewTitle}<div className="file-browser-preview-actions">{follow}{refreshButton}{!navigationAfterInfo && navigation}{preview?.kind === "text" && markdown && <FileBrowserMarkdownMode rendered={renderMarkdown} disabled={!ready} onChange={changeMarkdownMode} />}{preview?.kind === "text" && markdown && <button type="button" className="btn-icon" aria-label="预览自动换行" title="自动换行" disabled={!ready} aria-pressed={wrap} onClick={() => setWrap(value => !value)}><ToolbarIcon name="wrap" /></button>}{preview?.kind === "text" && markdown && <button type="button" className="btn-icon" aria-label="查找预览" title="查找预览（⌘/Ctrl+F）" aria-pressed={findOpen} disabled={!ready} onClick={() => findOpen ? closeFind() : find()}><ToolbarIcon name="search" /></button>}{preview?.kind === "text" && !markdown && <span className="file-browser-text-tools" ref={setTextTools} />}{((preview?.kind === "text" && (!markdown || preview.truncated)) || (markdown && error)) && <button type="button" className="btn-icon" title="打开完整文件" aria-label={markdown ? "打开完整 Markdown" : "打开完整文本"} disabled={(!ready && !error) || opening} onClick={() => {
      if (!node) return;
      const controller = request.current;
      if (!controller || controller.signal.aborted) return;
      setOpening(true);
      void provider.properties(rootId, node, controller.signal).then(details => provider.open(rootId, "本地文件", { id: node, name: node.split("/").pop()!, directory: false, ...details }, controller.signal)).catch(cause => { if (!controller.signal.aborted) setNavigationMessage(String(cause)); }).finally(() => { if (!controller.signal.aborted && request.current === controller) setOpening(false); });
    }}><ToolbarIcon name="document" /></button>}{propertiesButton}{navigationAfterInfo && navigation}{headerActions}</div>{closeButton}</header>}
    {preview?.truncated && <p>{markdown && renderMarkdown ? "预览部分正文，完整内容请打开文件" : "仅显示前 65536 字符"}</p>}
    {properties && node && <FileBrowserPreviewInfoDialog onClose={() => setProperties(false)} copyable={pinnableInfo} onPin={pinnableInfo && !readerFocus ? () => { setProperties(false); setInfoPinned(true); } : undefined}><FileBrowserFileDetails grouped={pinnableInfo} rootId={rootId} node={node} provider={provider} directory={isDirectory} metadata={metadata} /></FileBrowserPreviewInfoDialog>}
    {active && node && directorySize && (infoDocked ? <div className="file-info-placeholder"><ToolbarIcon name="folder" /><strong>{filename}</strong><span>目录信息显示在固定面板中</span></div>
      : <div className="file-browser-directory-preview"><FileBrowserFileDetails key={JSON.stringify([rootId, node])} grouped rootId={rootId} node={node} provider={provider} directory summary={directoryStats} /></div>)}
    {!isDirectory && loading && !ready && <p className={preview ? "file-browser-preview-pending" : undefined} role={preview ? undefined : "status"}>{!preview && "正在加载预览，大文件可能需要较长时间… "} <button type="button" onClick={() => { request.current?.abort(); setLoading(false); if (!sameSelection) setPreview(null); setCancelled(true); }}>中断加载</button></p>}
    {!isDirectory && (error || cancelled) && !refreshFailed && <><p role="status">{cancelled ? "已中断预览加载。" : `此文件暂时无法内置预览，可使用其它应用打开。${error && error !== "unsupported" ? ` ${error}` : ""}`}</p>{node && !infoDocked && <FileBrowserFileDetails grouped={pinnableInfo} rootId={rootId} node={node} provider={provider} />}</>}
    {navigationMessage && <p role="status">{navigationMessage}</p>}
    {!node && <p>在另一栏选择一个文件。</p>}
    {preview?.kind === "epub" ? <Suspense fallback={loadingReader("EPUB")}><EpubPreview header={readerHeader} onEscape={readerFocus ? exitReaderFocus : closeLabel === "关闭快速预览" ? onClose : undefined} showTools={readerFocus ? () => setFocusTools(true) : undefined} dockSettings={allowReaderDock ? settings : undefined} focusMode={readerFocus} toolsHidden={readerFocus && !focusTools} key={`${rootId}:${node}`} blob={preview.value} identity={JSON.stringify([rootId, node])} settings={settings} fallback={!infoDocked && <FileBrowserFileDetails grouped={pinnableInfo} rootId={rootId} node={node!} provider={provider} />} /></Suspense> : preview?.kind === "pdf" ? <Suspense fallback={loadingReader("PDF")}><PdfPreview onMetadata={showMediaMetadata ? receivePdfMetadata : undefined} header={readerHeader} dockSettings={allowReaderDock ? settings : undefined} focusMode={readerFocus} toolsHidden={readerFocus && !focusTools} showTools={readerFocus ? () => setFocusTools(true) : undefined} key={`${rootId}:${node}`} blob={preview.value} identity={JSON.stringify([rootId, node])} settings={settings} fallback={!infoDocked && <FileBrowserFileDetails grouped={pinnableInfo} rootId={rootId} node={node!} provider={provider} />} /></Suspense> : preview?.kind === "text" && markdown && renderMarkdown ? <Suspense fallback={<p role="status">正在加载 Markdown 预览…</p>}><MarkdownPreview key={previewKey} source={preview.markdownSource ?? preview.value} quickSourceLimit={preview.markdownSource ? QUICK_TEXT_PREVIEW_LENGTH : undefined} rootId={rootId} node={shownNode!} provider={provider} position={positions.rendered} onOpenLink={href => void openMarkdownLink(href)} find={findInput} /></Suspense> : preview?.kind === "image" ? <FileBrowserPreviewImage key={`${rootId}:${node}`} src={preview.value} name={node?.split("/").pop() ?? "预览"} onCancel={() => { request.current?.abort(); setPreview(null); setCancelled(true); }} onUnavailable={() => { request.current?.abort(); setPreview(null); setError("unsupported"); }} /> : preview?.kind === "text" && !markdown ? <Suspense fallback={<p role="status">正在加载只读文本浏览器…</p>}><TextReader key={previewKey} identity={JSON.stringify([rootId, shownNode])} name={shownNode?.split("/").pop() ?? "Text"} source={preview.value} settings={settings} toolsTarget={textTools} panelSide={panelSide} onReady={bindReader} searchSession={searchSession} /></Suspense> : preview && <FileBrowserPreviewText key={previewKey} position={markdown ? positions.source : undefined} wrap={wrap} source={preview.value} find={findInput} />}
    {infoDocked && <FileBrowserPreviewInfoPanel onUnpin={() => closeDockedInfo(true)} onClose={() => closeDockedInfo(false)}>
      {node ? <FileBrowserFileDetails key={diskIdentity} rootId={rootId} node={node} provider={provider} directory={isDirectory} grouped showDirectoryEntrySize={!isDirectory} metadata={metadata} summary={directoryStats} /> : <p className="file-browser-file-details">未选择文件。</p>}
    </FileBrowserPreviewInfoPanel>}
  </section>;
}
