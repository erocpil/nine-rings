import { browserPreviewMatches } from "./local-files/browser-preview";

export function markFrameSearch(document: Document, query: string, activeOccurrence: number, options?: { matchCase?: boolean; wholeWord?: boolean }): HTMLElement | null {
  document.querySelectorAll("mark.epub-search-hit").forEach((mark) => mark.replaceWith(document.createTextNode(mark.textContent ?? "")));
  if (!query) return null;
  const body = document.body;
  if (!body) return null;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => node.parentElement?.closest("script, style") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const textNodes: Text[] = [];
  while (walker.nextNode()) textNodes.push(walker.currentNode as Text);
  const matches = browserPreviewMatches(textNodes.map(node => node.data).join(""), query, options?.matchCase, options?.wholeWord).matches;
  let offset = 0;
  let activeMark: HTMLElement | null = null;
  textNodes.forEach(textNode => {
    const length = textNode.data.length;
    const ranges = matches.map((match, occurrence) => ({ start: Math.max(0, match.from-offset), end: Math.min(length,match.to-offset), occurrence })).filter(range => range.start < range.end);
    offset += length;
    for (const range of ranges.reverse()) {
      const matched=textNode.splitText(range.start); matched.splitText(range.end-range.start);
      const mark=document.createElement("mark");mark.className=`epub-search-hit${range.occurrence===activeOccurrence?" epub-search-current":""}`;
      matched.replaceWith(mark);mark.append(matched);
      if(range.occurrence===activeOccurrence && !activeMark)activeMark=mark;
    }
  });
  body.normalize();
  return activeMark;
}
