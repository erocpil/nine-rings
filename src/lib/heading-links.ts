import type { Node as PMNode } from "@tiptap/pm/model";
import type { DocumentOutlineItem } from "./document-outline";

/** GitHub-style heading fragments: lower case, remove punctuation, space → -. */
export function headingSlug(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, "").replace(/ /g, "-");
}

const cache = new WeakMap<readonly DocumentOutlineItem[], Map<string, DocumentOutlineItem>>();
export function headingLinkMap(items: readonly DocumentOutlineItem[]): Map<string, DocumentOutlineItem> {
  const cached = cache.get(items);
  if (cached) return cached;
  const map = new Map<string, DocumentOutlineItem>();
  for (const item of items) {
    const base = headingSlug(item.text);
    let id = base;
    let suffix = 0;
    while (map.has(id)) id = `${base}-${++suffix}`;
    map.set(id, item);
  }
  cache.set(items, map);
  return map;
}

type DocumentLinks = {
  headings: Map<string, DocumentOutlineItem>;
  anchors: Map<string, DocumentOutlineItem>;
  headingHrefs: Map<number, string>;
};
const documentLinks = new WeakMap<PMNode, DocumentLinks>();

export function headingFragmentHref(fragment: string): string | undefined {
  if (fragment && !/^nr-(?:footnote-|heading-\d+$)/.test(fragment)) return `#${fragment}`;
}

function linksInDocument(doc: PMNode): DocumentLinks {
  const cached = documentLinks.get(doc);
  if (cached) return cached;
  const headings: DocumentOutlineItem[] = [];
  const anchors = new Map<string, DocumentOutlineItem>();
  doc.descendants((node, pos) => {
    if (node.type.name === "heading") headings.push({ pos, level: node.attrs.level, text: node.textContent.trim() });
    if (node.type.name === "htmlAnchor" && !anchors.has(String(node.attrs.id))) {
      const id = String(node.attrs.id);
      anchors.set(id, { pos, level: 0, text: id });
    }
  });
  const byFragment = headingLinkMap(headings);
  const headingHrefs = new Map<number, string>();
  for (const [fragment, heading] of byFragment) {
    const href = headingFragmentHref(fragment);
    if (href && !anchors.has(fragment)) headingHrefs.set(heading.pos, href);
  }
  const links = { headings: byFragment, anchors, headingHrefs };
  documentLinks.set(doc, links);
  return links;
}

export function headingHrefAt(doc: PMNode, position: number): string | undefined {
  return linksInDocument(doc).headingHrefs.get(position);
}

export function headingLinkTarget(target: EventTarget | null, items: readonly DocumentOutlineItem[], doc?: PMNode): DocumentOutlineItem | null {
  const link = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href^="#"]') : null;
  const href = link?.getAttribute("href");
  if (!href || href.startsWith("#nr-footnote-")) return null;
  const position = /^#nr-heading-(\d+)$/.exec(href)?.[1];
  if (position !== undefined) return items.find(item => item.pos === Number(position)) ?? null;
  try { return resolveHeadingFragment(decodeURIComponent(href.slice(1)), items, doc); }
  catch { return null; }
}

/** The destination can come from either a DOM anchor or a different file. */
export function resolveHeadingFragment(fragment: string, items: readonly DocumentOutlineItem[], doc?: PMNode): DocumentOutlineItem | null {
  if (!doc) return headingLinkMap(items).get(fragment) ?? null;
  const links = linksInDocument(doc);
  return links.anchors.get(fragment) ?? links.headings.get(fragment) ?? null;
}

/** Truncate display only; never use the shortened label as a jump identifier. */
export function outlineLabel(text: string, maximum = 80): string {
  let label = "";
  let count = 0;
  for (const char of text.replace(/\s+/g, " ").trim()) {
    if (++count > maximum) return `${label}…`;
    label += char;
  }
  return label;
}

export function tocLevels(source: string): number[] {
  const configured = /^levels\s*:\s*([1-6](?:\s*,\s*[1-6])*)\s*$/m.exec(source)?.[1];
  return configured ? [...new Set(configured.split(",").map(Number))].sort() : [1, 2, 3];
}
