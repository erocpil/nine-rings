export const CAPTURE_BAR_HEIGHT = 84;
export const CAPTURE_OPTIONS_FALLBACK_HEIGHT = 326;

export function capturePanelHeight(
  body: number,
  bar: number,
  padding: number,
  gap: number,
) {
  return Math.max(CAPTURE_BAR_HEIGHT, Math.ceil(padding + gap + body + bar));
}

// Options used to open at a reserved 326px. Measure the unconstrained body so
// the native window can follow the current rows, wrapping and permission panel.
export function measureCaptureOptionsHeight(root: ParentNode = document) {
  const main = root.querySelector("main.studio");
  const bar = main?.querySelector(":scope > .bar");
  const body = main?.querySelector(
    ":scope > .options, :scope > .cross-screen-access",
  );
  if (
    !main ||
    !bar ||
    !body ||
    typeof HTMLElement === "undefined" ||
    !(main instanceof HTMLElement) ||
    !(bar instanceof HTMLElement) ||
    !(body instanceof HTMLElement)
  )
    return CAPTURE_OPTIONS_FALLBACK_HEIGHT;
  const style = getComputedStyle(main);
  const previous = body.style.cssText;
  body.style.flex = "0 0 auto";
  body.style.height = "max-content";
  body.style.maxHeight = "none";
  body.style.overflow = "visible";
  const height = capturePanelHeight(
    body.getBoundingClientRect().height,
    bar.getBoundingClientRect().height,
    parseFloat(style.paddingTop) +
      parseFloat(style.paddingBottom) +
      parseFloat(style.borderTopWidth) +
      parseFloat(style.borderBottomWidth),
    parseFloat(style.rowGap) || parseFloat(style.gap) || 0,
  );
  body.style.cssText = previous;
  return height;
}
