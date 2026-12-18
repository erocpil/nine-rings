import type { Locator, Page } from "@playwright/test";

type Target = Page | Locator;
type Edge = "start" | "end";

// Like Playwright's ControlOrMeta, these keys follow the browser host OS.
// Spoofing navigator.platform tests app dispatch, not native text navigation.
const mac = process.platform === "darwin";

// macOS WebKit uses Option+Tab to include buttons in native focus traversal.
export async function pressTab(target: Target, browserName: string, backwards = false) {
  await press(target, `${mac && browserName === "webkit" ? "Alt+" : ""}${backwards ? "Shift+" : ""}Tab`);
}

async function press(target: Target, key: string) {
  if ("keyboard" in target) await target.keyboard.press(key);
  else await target.press(key);
  // Native selectionchange is asynchronous. Let the editor observe it before
  // the next locator focuses the surface and restores its previous selection.
  const page = "keyboard" in target ? target : target.page();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );
}

export async function pressLineBoundary(
  target: Target,
  edge: Edge,
  select = false,
) {
  const key = mac
    ? `Meta+Arrow${edge === "start" ? "Left" : "Right"}`
    : edge === "start"
      ? "Home"
      : "End";
  await press(target, `${select ? "Shift+" : ""}${key}`);
}

export async function pressDocumentBoundary(
  target: Target,
  edge: Edge,
  select = false,
) {
  const key = mac
    ? `Meta+Arrow${edge === "start" ? "Up" : "Down"}`
    : `Control+${edge === "start" ? "Home" : "End"}`;
  await press(target, `${select ? "Shift+" : ""}${key}`);
}

// WebKit ignores keyCode in KeyboardEventInit. Set the legacy IME signal explicitly.
export async function dispatchProtectedBackKeys(target: Locator) {
  return target.evaluate(element => {
    const dispatch = (flags: KeyboardEventInit, legacyIME = false) => {
      const event = new KeyboardEvent("keydown", { key: "BrowserBack", cancelable: true, bubbles: true, ...flags });
      if (legacyIME) Object.defineProperty(event, "keyCode", { value: 229 });
      return element.dispatchEvent(event);
    };
    return {
      composing: dispatch({ isComposing: true }),
      legacy: dispatch({}, true),
      repeat: dispatch({ repeat: true }),
    };
  });
}
