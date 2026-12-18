import { isMacPlatform } from "./shortcuts";

export function navigationKey(event: Pick<KeyboardEvent, "key" | "altKey" | "metaKey" | "ctrlKey" | "shiftKey">, mac = isMacPlatform()): -1 | 1 | null {
  if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    if (event.key === "BrowserBack" || event.key === "GoBack") return -1;
    if (event.key === "BrowserForward" || event.key === "GoForward") return 1;
  }
  if (event.ctrlKey || event.shiftKey || !event.altKey || event.metaKey !== mac) return null;
  return event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : null;
}

export const DOCUMENT_NAVIGATION_EVENT = "nr:document-history";

export function documentNavigationBlocked() {
  return Boolean(document.querySelector('dialog[open], [role="dialog"][aria-modal="true"], .block-workspace, .settings-overlay'));
}

/** Only the foreground document acknowledges a navigation request. */
export function requestDocumentNavigation(direction: -1 | 1) {
  return !window.dispatchEvent(new CustomEvent(DOCUMENT_NAVIGATION_EVENT, { detail: direction, cancelable: true }));
}

export function bindDocumentHistory(navigate: (direction: -1 | 1) => void) {
  const request = (event: Event) => {
    const direction = (event as CustomEvent).detail;
    if (event.defaultPrevented || (direction !== -1 && direction !== 1) || documentNavigationBlocked()) return;
    event.preventDefault();
    navigate(direction);
  };
  window.addEventListener(DOCUMENT_NAVIGATION_EVENT, request);
  return () => window.removeEventListener(DOCUMENT_NAVIGATION_EVENT, request);
}

/** Reserve navigation combinations from configurable system-wide actions. */
export function isDocumentNavigationShortcut(shortcut: string, mac = isMacPlatform()): boolean {
  const parts = shortcut.toLowerCase().replace(/\s+/g, "").split("+");
  const key = parts[parts.length - 1]?.replace(/^arrow/, "");
  if (key !== "left" && key !== "right") return false;
  return navigationKey({
    key: key === "left" ? "ArrowLeft" : "ArrowRight",
    altKey: parts.includes("alt") || parts.includes("option"),
    shiftKey: parts.includes("shift"),
    ctrlKey: parts.includes("ctrl") || parts.includes("control") || (!mac && parts.includes("commandorcontrol")),
    metaKey: parts.some(part => ["cmd", "command", "meta", "super"].includes(part)) || (mac && parts.includes("commandorcontrol")),
  }, mac) !== null;
}

/** Ordinary clicks inside a working area do not create a trail of tiny jumps. */
export function isOrdinaryNavigationJump(blockDistance: number, characterDistance: number): boolean {
  return blockDistance >= 5 || characterDistance >= 800;
}
