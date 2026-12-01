import { markFrameSearch } from "./epub-frame-search";
import { epubFrameType, type EpubFrameCommand, type EpubFrameEvent, type EpubFramePosition, type EpubFrameResource } from "./epub-frame-protocol";

const token = location.hash.slice(1);
let port: MessagePort | undefined;
let revision = 0;
let ready = false;
let reflow = false;
let width = 0;
let urls: string[] = [];
let headContent: Element[] = [];
let anchor: { target: Element | Range; top: number } | null = null;

function send(event: EpubFrameEvent) {
  port?.postMessage({ revision, event });
}

const scrollTop = () => Math.max(0, scrollY);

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
  scrollTo(0, position.top);
  if (position.fragment) revealFragment(position.fragment);
  if (position.search) {
    const { query, occurrence, options } = position.search;
    markFrameSearch(document, query, occurrence, options)?.scrollIntoView({ block: "center" });
  }
  captureAnchor();
}

function substituteResources(value: string) {
  return value.replace(/nr-epub-resource:(\d+)/g, (_, index: string) => urls[Number(index)] ?? "");
}

function registerResources(resources: EpubFrameResource[]) {
  urls.forEach(url => { if (url) URL.revokeObjectURL(url); });
  urls = resources.map(resource => typeof resource === "string" ? "" : URL.createObjectURL(resource));
  resources.forEach((resource, index) => {
    if (typeof resource === "string") {
      urls[index] = URL.createObjectURL(new Blob([substituteResources(resource)], { type: "text/css" }));
    }
  });
}

async function render(command: Extract<EpubFrameCommand, { type: "render" }>, epoch: number) {
  ready = false;
  reflow = command.reflow;
  width = innerWidth;
  anchor = null;
  const parsed = new DOMParser().parseFromString(command.chapter.html, "text/html");
  registerResources(command.chapter.resources);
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
  for (const element of parsed.querySelectorAll("*")) {
    for (const attribute of [...element.attributes]) {
      if (attribute.value.includes("nr-epub-resource:")) attribute.value = substituteResources(attribute.value);
    }
    if (element.localName === "style") element.textContent = substituteResources(element.textContent ?? "");
  }
  headContent.forEach(node => node.remove());
  headContent = [...parsed.head.querySelectorAll('style,link[rel~="stylesheet"]')];
  for (const name of ["lang", "dir", "class"]) {
    for (const [live, source] of [[document.documentElement, parsed.documentElement], [document.body, parsed.body]]) {
      const value = source.getAttribute(name);
      if (value === null) live.removeAttribute(name);
      else live.setAttribute(name, value);
    }
  }
  const stylesLoaded = headContent.filter(node => node.localName === "link").map(link => new Promise<void>(resolve => {
    link.addEventListener("load", () => resolve(), { once: true });
    link.addEventListener("error", () => resolve(), { once: true });
  }));
  document.head.append(...headContent);
  const body = document.createDocumentFragment();
  while (parsed.body.firstChild) body.append(parsed.body.firstChild);
  document.body.replaceChildren(body);
  await Promise.all(stylesLoaded);
  if (revision !== epoch) return;
  await document.fonts.ready;
  await Promise.all([...document.images].map(image => image.decode?.().catch(() => {})));
  if (revision !== epoch) return;
  seek(command.position);
  ready = true;
  send({ type: "ready", top: scrollTop() });
}

function connect(event: MessageEvent) {
  if (event.source !== parent || event.data?.type !== epubFrameType || event.data?.token !== token || event.ports.length !== 1) return;
  window.removeEventListener("message", connect);
  const channel = port = event.ports[0];
  channel.onmessage = ({ data }: MessageEvent<{ revision: number; command: EpubFrameCommand }>) => {
    const { command, revision: next } = data;
    if (command.type === "render" && next > revision) {
      revision = next;
      void render(command, next);
    } else if (next === revision && ready) {
      if (command.type === "seek") {
        seek(command.position);
        send({ type: "scroll", top: scrollTop() });
      } else if (command.type === "search") {
        markFrameSearch(document, command.search.query, command.search.occurrence, command.search.options);
      }
    }
  };
}

window.addEventListener("message", connect);
window.addEventListener("load", () => parent.postMessage({ type: epubFrameType, token }, "*"), { once: true });
window.addEventListener("scroll", () => {
  if (!ready) return;
  if (width === innerWidth) captureAnchor();
  send({ type: "scroll", top: scrollTop() });
}, { passive: true });
window.addEventListener("resize", () => {
  if (!ready || !reflow || innerWidth === width) return;
  width = innerWidth;
  if (anchor) scrollBy(0, anchor.target.getBoundingClientRect().top - anchor.top);
  captureAnchor();
  send({ type: "scroll", top: scrollTop() });
});
document.addEventListener("click", event => {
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
