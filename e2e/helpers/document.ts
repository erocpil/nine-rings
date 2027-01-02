import { expect, type Locator, type Page } from "@playwright/test";
import type { Editor, JSONContent } from "@tiptap/core";

/** Seed the mounted editor without importing application modules into the page. */
export async function setRenderedFixture(page: Page, content: JSONContent | string) {
  const body = page.locator(".note-editor:visible .tiptap.ProseMirror");
  await expect.poll(async () => {
    try {
      return await body.evaluate((element, content) => {
        const editor = (element as HTMLElement & { editor?: Editor }).editor;
        return editor?.isEditable ? editor.commands.setContent(content, true) : false;
      }, content);
    } catch (error) {
      if (!String(error).includes("Execution context was destroyed")) throw error;
      return false;
    }
  }).toBe(true);
}

export function measureDocumentRail(scope: Locator, source: boolean) {
  return scope.evaluate((root, source) => {
    const visible = (selector: string) => [...root.querySelectorAll<HTMLElement>(selector)]
      .find(element => element.getClientRects().length && getComputedStyle(element).visibility !== "hidden");
    const body = visible(source ? ".cm-scroller" : ".editor-content-shell, .vr-body");
    const scroll = source ? body : visible(".note-editor-scroll");
    if (!body || !scroll) return { left: 0, width: 0, title: false, toolbar: false, status: false, maxDifference: Infinity, scrollbar: 0, docked: false, titleWidth: 0 };
    const bounds = body.getBoundingClientRect();
    const preview = source ? visible(".markdown-preview-scroll") : null;
    const split = preview?.closest(".markdown-split-preview");
    const inset = parseFloat(getComputedStyle(body).getPropertyValue("--document-edge-inset"));
    const left = split ? split.getBoundingClientRect().left + inset : bounds.left + (source ? body.clientLeft : 0);
    const width = preview ? preview.getBoundingClientRect().left + preview.clientLeft + preview.clientWidth - inset - left : source ? body.clientWidth : bounds.width;
    const line = (element?: HTMLElement) => {
      if (!element) return null;
      const style = getComputedStyle(element);
      const background = style.backgroundSize.split(",").at(-1)!.trim();
      const position = style.backgroundPositionX.split(",").at(-1)!;
      const offset = position.match(/(-?[\d.]+)px/)?.[1];
      const inset = background.match(/^calc\(100% - ([\d.]+)px\) 1px$/)?.[1];
      const width = inset === undefined ? parseFloat(background) : element.clientWidth - Number(inset);
      if (!style.backgroundImage.includes("linear-gradient") || offset === undefined || (inset === undefined && !background.endsWith("px 1px")) || !Number.isFinite(width)) return null;
      return { left: element.getBoundingClientRect().left + Number(offset), width };
    };
    const toolbar = visible(".document-toolbar, .vr-actions");
    const titleElement = visible(".document-title-bar, .vr-title");
    const title = line(titleElement);
    const dock = visible(".document-panel-dock");
    const dockWorkspace = dock?.closest(".note-editor")?.getBoundingClientRect();
    const titleBounds = titleElement?.getBoundingClientRect();
    const status = line(visible(".editor-status-bar"));
    const toolbarLine = toolbar?.matches(".vr-actions") ? line(toolbar) : toolbar?.getBoundingClientRect();
    const differences = [toolbarLine, status].flatMap(item => item ? [Math.abs(item.left - left), Math.abs(item.width - width)] : []);
    if (title && dock && dockWorkspace && titleBounds) {
      differences.push(
        Math.abs(title.left - dockWorkspace.left - inset),
        Math.abs(title.left + title.width - dockWorkspace.right + inset),
        Math.abs(titleBounds.bottom - dock.getBoundingClientRect().top),
      );
    } else if (title) {
      differences.push(Math.abs(title.left - left), Math.abs(title.width - width));
    }
    return { left, width, title: !!title, toolbar: !!toolbar, status: !!status, maxDifference: Math.max(0, ...differences), scrollbar: scroll.offsetWidth - scroll.clientWidth, docked: Boolean(dock), titleWidth: title?.width ?? 0 };
  }, source);
}

export async function documentRailScrollbar(page: Page) {
  const customWidth = await page.evaluate(() => CSS.supports("selector(::-webkit-scrollbar)"));
  const style = await page.addStyleTag({ content: "/* document rail scrollbar fixture */" });
  return {
    customWidth,
    set: (occupied: boolean) => style.evaluate((element, { customWidth, occupied }) => {
      const scroll = ":is(.note-editor-scroll, .cm-scroller)";
      // Gecko uses native metrics, which can be zero on an overlay-scrollbar platform.
      element.textContent = customWidth
        ? `${scroll}::-webkit-scrollbar { width: ${occupied ? 12 : 0}px !important; }`
        : `${scroll} { overflow-y: scroll !important; scrollbar-width: ${occupied ? "auto" : "none"} !important; }`;
    }, { customWidth, occupied }),
  };
}

export async function createBlankDocument(page: Page, title = "折叠回归") {
  await page.goto("/");
  await createDocumentInWorkspace(page, title);
}

/** Create without navigation so installed failure hooks and current sessions survive. */
export async function createDocumentInWorkspace(
  page: Page,
  title = "折叠回归",
) {
  // Read-only virtual documents contain many ProseMirror blocks.
  await expect(page.locator(".note-editor")).toBeVisible();
  const previousNoteId = await page.evaluate(() =>
    localStorage.getItem("nr:lastNote"),
  );
  await page.getByRole("button", { name: "新建文档", exact: true }).click();
  await page.getByPlaceholder("文档标题...").fill(title);
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "文档标题" })).toHaveValue(title);
  await expect(page.locator(".ProseMirror")).toBeEditable();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("nr:lastNote")))
    .not.toBe(previousNoteId);
  await expect(page.locator(".ProseMirror")).toHaveText("");
  // Production chrome defaults to collapsed tools; expand for regressions that
  // exercise the full toolbar. Specs that assert the collapsed default still
  // click “更多工具” themselves.
  const more = page.getByRole("button", { name: "更多工具", exact: true });
  if ((await more.count()) > 0) {
    const pressed = await more.getAttribute("aria-pressed");
    const expanded = await more.getAttribute("aria-expanded");
    if (pressed !== "true" && expanded !== "true") {
      await more.click();
      await expect(more).toHaveAttribute("aria-expanded", "true");
    }
  }
}

/** Check persisted content, not a saved badge left over from the previous edit. */
export async function waitForSavedText(page: Page, text: string) {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const path = "/src/lib/api.ts";
        const { api } = await import(/* @vite-ignore */ path);
        const id = localStorage.getItem("nr:lastNote");
        if (!id) return null;
        const note = await api.notes.get(id);
        return note?.content?.ops
          ?.map((op: { insert?: unknown }) =>
            typeof op.insert === "string" ? op.insert : "",
          )
          .join("");
      }),
    )
    .toContain(text);
}

export async function expectCodeCopyBeforeLineNumbers(block: Locator) {
  const copy = block.getByRole("button", { name: "复制代码", exact: true });
  const number = block.getByRole("button", { name: /^(显示|隐藏)代码行号$/ });
  await expect(copy).toBeVisible();
  await expect(number).toBeVisible();
  const [left, right] = await Promise.all([copy.boundingBox(), number.boundingBox()]);
  expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x + 0.5);
  expect(Math.abs(left!.y + left!.height / 2 - right!.y - right!.height / 2)).toBeLessThan(2);
}

export async function expectCompactCodeActions(block: Locator) {
  const copy = block.getByRole("button", { name: "复制代码", exact: true });
  const expand = block.getByRole("button", { name: "放大阅读代码块", exact: true });
  await expect(expand.locator("svg > path")).toHaveCount(2);
  const style = (button: Locator) => button.evaluate(element => {
    const { width, height } = element.getBoundingClientRect();
    const icon = element.querySelector("svg")!.getBoundingClientRect();
    const css = getComputedStyle(element);
    return {
      width, height, iconWidth: icon.width, iconHeight: icon.height,
      border: css.borderTop, radius: css.borderTopLeftRadius,
      background: css.backgroundColor, color: css.color,
    };
  });
  const neutral = block.locator("pre code");
  await neutral.hover();
  const resting = await style(copy);
  expect(resting).toMatchObject({ width: 22, height: 22, iconWidth: 14, iconHeight: 14 });
  await expect.poll(() => style(expand)).toEqual(resting);
  await copy.hover();
  const hovered = await style(copy);
  expect(hovered).not.toEqual(resting);
  await expand.hover();
  await expect.poll(() => style(expand)).toEqual(hovered);
  await neutral.hover();
}
