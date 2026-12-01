import { markFrameSearch } from "./epub-frame-search";
import { captureViewportTextAnchor, markFrameHighlights, restoreViewportTextAnchor, selectionLineMergeBoundary } from "./epub-frame-selection";
import { installEpubFrameGestures } from "./epub-frame-gestures";
import { epubFrameType, type EpubFrameCommand, type EpubFrameDecorations, type EpubFrameEvent, type EpubFramePosition, type EpubFrameResource } from "./epub-frame-protocol";

const token = location.hash.slice(1);
let port: MessagePort | undefined;
let revision = 0;
let ready = false;
let reflow = false;
let width = 0;
let urls: string[] = [];
let headContent: Element[] = [];
let anchor: { target: Element | Range; top: number } | null = null;
let decorations: EpubFrameDecorations | undefined;
let selectionFrame: number | undefined;

function send(event: EpubFrameEvent) {
  port?.postMessage({ revision, event });
}

const scrollTop = () => Math.max(0, scrollY);
const scrollRange = () => Math.max(0, Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0) - innerHeight);

function reportPosition(type: "ready" | "scroll") {
  const top = scrollTop(), range = scrollRange();
  send({ type, top, progress: range ? Math.min(1, top / range) : 0 });
}

function captureAnchor() {
  if (!reflow) return;
  anchor = null;
  for (const bias of [0.35, 0.5, 0.65]) {
    const x = innerWidth * bias;
    const range = document.caretRangeFromPoint?.(x, 18);
    const target = range?.startContainer.nodeType === Node.TEXT_NODE ? range :
      document.elementFromPoint(x, 18)?.closest("p, li, pre, h1, h2, h3, h4, h5, h6, figure, img");
    if (target) { anchor = { target, top: target.getBoundingClientRect().top }; break; }
  }
}

function revealFragment(fragment: string) {
  let decoded = fragment;
  try { decoded = decodeURIComponent(fragment); } catch { /* EPUB IDs may contain a literal percent. */ }
  const target = document.getElementById(decoded) ?? document.getElementById(fragment) ??
    [...document.getElementsByName(decoded)].find(element => element.localName === "a");
  target?.scrollIntoView({ block: "start", inline: "nearest" });
}

function seek(position: EpubFramePosition) {
  scrollTo(0, position.top ?? (position.progress ?? 0) * scrollRange());
  if (position.fragment) revealFragment(position.fragment);
  if (position.search) {
    const { query, occurrence, options } = position.search;
    markFrameSearch(document, query, occurrence, options)?.scrollIntoView({ block: "center" });
  }
  captureAnchor();
}

function decorate(value: EpubFrameDecorations) {
  const highlight = markFrameHighlights(document, value.highlights, value.targetId);
  const search = markFrameSearch(document, value.search.query, value.search.occurrence, value.search.options);
  const target = value.reveal === "highlight" ? highlight : value.reveal === "search" ? search : null;
  target?.scrollIntoView({ block: "center" });
  return Boolean(target);
}

function substituteResources(value: string) {
  return value.replace(/nr-epub-resource:(\d+)/g, (_, index: string) => urls[Number(index)] ?? "");
}

async function registerResources(resources: EpubFrameResource[], epoch: number) {
  // Packaged Tauri pages allow data: fonts and inline styles. Keep font
  // conversion local to the isolated page and retain Blob URLs for images.
  const fonts = await Promise.all(resources.map(resource => {
    if (typeof resource === "string" || !resource.type.startsWith("font/")) return "";
    return new Promise<string>(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
      reader.onerror = () => resolve("");
      reader.readAsDataURL(resource);
    });
  }));
  if (revision !== epoch) return false;
  urls.forEach(url => { if (url.startsWith("blob:")) URL.revokeObjectURL(url); });
  urls = resources.map((resource, index) => typeof resource === "string" ? "" :
    fonts[index] || URL.createObjectURL(resource));
  return true;
}

async function render(command: Extract<EpubFrameCommand, { type: "render" }>, epoch: number) {
  const textAnchor = command.preserveTextAnchor && ready ? captureViewportTextAnchor(document, window) : null;
  ready = false;
  decorations = command.decorations;
  reflow = command.reflow;
  width = innerWidth;
  anchor = null;
  const parsed = new DOMParser().parseFromString(command.chapter.html, "text/html");
  if (!await registerResources(command.chapter.resources, epoch)) return;
  // Only book-local links have a navigation action. Even before listeners run,
  // a chapter link cannot navigate the frame away from the packaged page.
  for (const link of parsed.querySelectorAll("a,area")) {
    const href = link.getAttribute("href");
    link.removeAttribute("data-nr-epub-target");
    link.removeAttribute("target");
    link.removeAttribute("download");
    link.removeAttribute("href");
    link.removeAttribute("xlink:href");
    if (link.localName === "a" && href && !/^(?:[a-z][a-z\d+.-]*:|[\\/]{2})/i.test(href.trim())) {
      link.setAttribute("data-nr-epub-target", href);
      link.setAttribute("href", "#");
    }
  }
  for (const link of parsed.querySelectorAll('link[rel~="stylesheet"]')) {
    const reference = /^nr-epub-resource:(\d+)$/.exec(link.getAttribute("href") ?? "");
    const css = reference ? command.chapter.resources[Number(reference[1])] : undefined;
    if (typeof css !== "string") { link.remove(); continue; }
    const style = parsed.createElement("style");
    style.textContent = css;
    const media = link.getAttribute("media");
    if (media) style.media = media;
    link.replaceWith(style);
  }
  for (const element of parsed.querySelectorAll("*")) {
    element.removeAttribute("data-highlight-id");
    for (const attribute of [...element.attributes]) {
      if (attribute.value.includes("nr-epub-resource:")) attribute.value = substituteResources(attribute.value);
    }
    if (element.localName === "style") element.textContent = substituteResources(element.textContent ?? "");
  }
  headContent.forEach(node => node.remove());
  headContent = [...parsed.head.querySelectorAll("style")];
  for (const name of ["lang", "dir", "class"]) {
    for (const [live, source] of [[document.documentElement, parsed.documentElement], [document.body, parsed.body]]) {
      const value = source.getAttribute(name);
      if (value === null) live.removeAttribute(name);
      else live.setAttribute(name, value);
    }
  }
  document.head.append(...headContent);
  const body = document.createDocumentFragment();
  while (parsed.body.firstChild) body.append(parsed.body.firstChild);
  document.body.replaceChildren(body);
  await document.fonts.ready;
  await Promise.all([...document.images].map(image => image.decode?.().catch(() => {})));
  if (revision !== epoch) return;
  const revealed = decorations && decorate(decorations);
  if (textAnchor && restoreViewportTextAnchor(document, window, textAnchor)) captureAnchor();
  else if (!revealed) seek(command.position);
  ready = true;
  reportPosition("ready");
}

function connect(event: MessageEvent) {
  if (event.source !== parent || event.data?.type !== epubFrameType || event.data?.token !== token || event.ports.length !== 1) return;
  window.removeEventListener("message", connect);
  const channel = port = event.ports[0];
  channel.onmessage = ({ data }: MessageEvent<{ revision: number; command: EpubFrameCommand }>) => {
    const { command, revision: next } = data;
    if (command.type === "ping") {
      if (document.body?.isConnected) channel.postMessage({ pong: command.request });
    } else if (command.type === "render" && next > revision) {
      revision = next;
      void render(command, next);
    } else if (next === revision) {
      if (command.type === "decorate") {
        decorations = command.decorations;
        if (ready && decorate(decorations)) reportPosition("scroll");
      } else if (ready && command.type === "seek") {
        seek(command.position);
        reportPosition("scroll");
      } else if (ready && command.type === "search") {
        markFrameSearch(document, command.search.query, command.search.occurrence, command.search.options);
      } else if (command.type === "clear-selection") getSelection()?.removeAllRanges();
    }
  };
}

window.addEventListener("message", connect);
window.addEventListener("load", () => parent.postMessage({ type: epubFrameType, token }, "*"), { once: true });
window.addEventListener("scroll", () => {
  if (!ready) return;
  if (width === innerWidth) captureAnchor();
  reportPosition("scroll");
}, { passive: true });
window.addEventListener("resize", () => {
  if (!ready || !reflow || innerWidth === width) return;
  width = innerWidth;
  if (anchor) scrollBy(0, anchor.target.getBoundingClientRect().top - anchor.top);
  captureAnchor();
  reportPosition("scroll");
});
document.addEventListener("click", event => {
  const mark = (event.target as Element | null)?.closest?.("mark.epub-highlight");
  const id = mark?.getAttribute("data-highlight-id");
  if (ready && id) send({ type: "highlight", id });
  const link = (event.target as Element | null)?.closest?.("a[data-nr-epub-target]");
  if (!link) return;
  event.preventDefault();
  const href = link.getAttribute("data-nr-epub-target");
  if (href && ready) send({ type: "link", href, note: /noteref/.test(link.getAttribute("epub:type") ?? "") || link.getAttribute("role") === "doc-noteref" });
});
document.addEventListener("keydown", event => {
  if (!ready || event.isComposing || event.defaultPrevented) return;
  const primary = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  const action = key === "escape" ? "escape" : key === "f3" ? (event.shiftKey ? "previous-match" : "next-match") :
    primary && key === "f" ? "find" : primary && key === "g" ? "chapter" :
    primary && key === "arrowleft" ? "previous" : primary && key === "arrowright" ? "next" : undefined;
  if (!action) return;
  event.preventDefault();
  send({ type: "key", action });
});

function reportSelection() {
  if (!ready || !decorations) return;
  const selected = getSelection();
  const range = selected?.rangeCount ? selected.getRangeAt(0) : null;
  const body = document.body;
  const text = selected?.toString() ?? "";
  const exact = text.trim();
  if (!body || !range || !exact || !body.contains(range.commonAncestorContainer)) {
    send({ type: "selection", selection: null });
    return;
  }
  const before = document.createRange();
  before.selectNodeContents(body);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length + text.indexOf(exact), end = start + exact.length;
  const bodyText = body.textContent ?? "";
  send({ type: "selection", selection: {
    anchor: { start, end, exact, prefix: bodyText.slice(Math.max(0, start - 32), start), suffix: bodyText.slice(end, end + 32) },
    lineMergeBoundary: selectionLineMergeBoundary(range),
  } });
}

document.addEventListener("mouseup", reportSelection);
document.addEventListener("selectionchange", () => {
  if (selectionFrame !== undefined) cancelAnimationFrame(selectionFrame);
  selectionFrame = requestAnimationFrame(reportSelection);
});
installEpubFrameGestures(action => { if (ready && decorations) send({ type: "gesture", action }); });
