import { revealInColumns, pageState, visibleTextOffset } from "./epub-frame-pagination";
import { MAX_SPEECH_LENGTH } from "./epub-frame-protocol";

// Offsets remain UTF-16 offsets into the DOM even when the spoken text is
// trimmed. Bound long, unpunctuated paragraphs without splitting surrogates.
export function* speechSlices(text: string) {
  let start = 0;
  while (start < text.length) {
    const sample = text.slice(start, start + MAX_SPEECH_LENGTH);
    const boundary = /(?:[。！？!?\n]+|[.](?=\s|$))[”’」』"']*/u.exec(sample);
    let end = boundary ? boundary.index + boundary[0].length : sample.length;
    if (!boundary && start + end < text.length) {
      const word = sample.lastIndexOf(" ");
      if (word > MAX_SPEECH_LENGTH / 2) end = word + 1;
      if (/[\ud800-\udbff]/.test(sample[end - 1])) end--;
    }
    const part = sample.slice(0, end);
    const value = part.trim();
    if (value) {
      const offset = start + part.indexOf(value);
      yield { text: value, start: offset, end: offset + value.length };
    }
    start += end;
  }
}

function* paragraphSentences(nodes: Text[], offset: number, from: number) {
  const value = nodes.map(node => node.data).join("");
  let index = 0;
  let base = 0;
  for (const part of speechSlices(value)) {
    if (offset + part.end <= from) continue;
    while (base + nodes[index].length <= part.start) base += nodes[index++].length;
    const range = document.createRange();
    range.setStart(nodes[index], part.start - base);
    while (base + nodes[index].length < part.end) base += nodes[index++].length;
    range.setEnd(nodes[index], part.end - base);
    if (range.getClientRects().length) yield { text: part.text, range, end: offset + part.end };
  }
}

function* sentences(from: number) {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let nodes: Text[] = [];
  let previous: Element | null = null;
  let offset = 0, start = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;
    const block = parent?.closest("p,h1,h2,h3,h4,h5,h6,li,div,section,blockquote,th,td,pre,figcaption,dt,dd") ?? document.body;
    const style = parent && getComputedStyle(parent);
    const skip = !parent || parent.closest("style,script,noscript,svg,audio,video,[hidden],[aria-hidden=true]") ||
      style?.visibility !== "visible" || (style.display !== "contents" && !parent.getClientRects().length);
    if (block !== previous || skip) {
      if (nodes.length && offset > from) yield* paragraphSentences(nodes, start, from);
      nodes = [];
    }
    previous = block;
    if (!skip) {
      if (!nodes.length) start = offset;
      nodes.push(node);
    }
    offset += node.length;
  }
  if (nodes.length) yield* paragraphSentences(nodes, start, from);
}

let sequence: ReturnType<typeof sentences> | undefined;
let length = 0;
let fallback: Element | undefined;
const name = "epub-spoken";
function unmark() {
  CSS.highlights?.delete(name);
  fallback?.removeAttribute("data-epub-spoken");
  fallback = undefined;
}

export function stopFrameSpeech() {
  unmark();
  sequence = undefined;
}

export function readFrameSentence(first: boolean, paged: boolean) {
  unmark();
  if (first) {
    const atStart = paged ? pageState().page === 1 : scrollY < 1;
    sequence = sentences(atStart ? 0 : (visibleTextOffset() ?? 0));
    length = Math.max(1, document.body.textContent?.length ?? 0);
  }
  const next = sequence?.next();
  if (!next || next.done) {
    sequence = undefined;
    return null;
  }
  const { text, range, end } = next.value;
  if (CSS.highlights && typeof Highlight !== "undefined") {
    CSS.highlights.set(name, new Highlight(range));
  } else {
    fallback = range.startContainer.parentElement ?? undefined;
    fallback?.setAttribute("data-epub-spoken", "");
  }
  if (paged) revealInColumns(range);
  else {
    const rect = range.getBoundingClientRect();
    if (rect.top < 0 || rect.bottom > innerHeight)
      scrollBy(0, rect.top - innerHeight * 0.25);
  }
  return { text, percent: Math.min(100, Math.round(100 * end / length)) };
}
