export function canJumpInDocument(surface: Element | null | undefined): boolean {
  return Boolean(surface?.isConnected && surface.getClientRects().length && !surface.closest("[inert], [hidden]"));
}

/** The shortcut belongs to document text or to its own find/jump controls. */
export function documentJumpOwnsFocus(target: EventTarget | null): boolean {
  if (!target || !(target instanceof Element) || target.closest('[role="menu"], [aria-modal="true"], dialog[open]')) return false;
  return canJumpInDocument(target.closest(".ProseMirror, .cm-content, .vr-body, .editor-find-bar, .editor-line-jump, .source-tool-panel"));
}
