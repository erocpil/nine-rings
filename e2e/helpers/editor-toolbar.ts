import { expect, type Locator, type Page } from "@playwright/test";
import { setRenderedFixture } from "./document";

type Action = "code" | "copy" | "paste" | "lineBreak" | "exportMarkdown" | "image" | "table";

function toolsExpanded(more: Locator) {
  return Promise.all([more.getAttribute("aria-pressed"), more.getAttribute("aria-expanded")])
    .then(([pressed, expanded]) => pressed === "true" || expanded === "true");
}

/** Expand the shared “更多工具” chrome used by Cross and Nine Rings hosts. */
export async function ensureEditorToolsExpanded(page: Page, scope?: Locator) {
  const root = scope ?? page;
  const more = root.getByRole("button", { name: "更多工具", exact: true }).first();
  if ((await more.count()) === 0) return;
  if (await toolsExpanded(more)) return;
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
}

/** Collapse tools when geometry was calibrated against production chrome. */
export async function ensureEditorToolsCollapsed(page: Page, scope?: Locator) {
  const root = scope ?? page;
  const more = root.getByRole("button", { name: "更多工具", exact: true }).first();
  if ((await more.count()) === 0) return;
  if (!(await toolsExpanded(more))) return;
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "false");
}

/** Use the visible toolbar layout; pane width, not screen width, selects it. */
export async function toolbarAction(page: Page, action: Action) {
  await ensureEditorToolsExpanded(page);
  const labels = {
    code: ["代码块 (Ctrl+Alt+C)", "块", "⏹ 代码块"],
    copy: ["复制 (Ctrl+C)", "剪贴", "📋 复制"],
    paste: ["粘贴 (Ctrl+V)", "剪贴", "📝 粘贴"],
    lineBreak: ["块内换行", "", "块内换行"],
    exportMarkdown: ["导出 Markdown", "剪贴", "M↑ 导出 Markdown"],
    table: ["插入 3×3 表格", "块", "▦ 插入表格"],
    image: ["插入图片", "", "插入图片"],
  }[action];
  const toolbar = page.locator(".editor-menu");
  const name = labels[0].split(" (")[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const direct = toolbar.getByRole("button", { name: new RegExp(`^${name}(?: \\(|$)`) });
  await expect(toolbar).toBeVisible();
  await expect(direct).toBeVisible();
  await direct.scrollIntoViewIfNeeded();
  return direct;
}

/** Compare the actual graphics, including inline SVGs, and ignore the
 * conventional disclosure carets belonging to split controls. */
export async function expectDistinctTools(toolbar: Locator, includeTitle = false) {
  const snapshot = await toolbar.evaluateAll((rows, includeTitle) => {
    const collisions: string[] = [];
    const graphics = new Map<string, string>();
    const controls = rows.flatMap(row => row instanceof HTMLButtonElement
      ? [row] : [...row.querySelectorAll<HTMLButtonElement>("button")]);
    if (includeTitle) {
      const title = [...document.querySelectorAll(".document-title-bar")].find(item => item.getClientRects().length);
      if (title) controls.push(...title.querySelectorAll<HTMLButtonElement>("button"));
    }
    for (const control of controls) {
      if (!control.offsetWidth || control.closest(".menu-dropdown-list")
        || control.matches(".toolbar-split-caret, .source-fold-level-trigger")) continue;
      const label = control.getAttribute("aria-label") || control.title || control.innerText;
      const icon = control.querySelector("svg");
      if (!icon) continue;
      const graphic = [...icon.querySelectorAll("path,rect,circle,line,polyline,polygon")]
        .map(item => item.outerHTML).join("");
      if (!graphic) continue;
      const prior = graphics.get(graphic);
      if (prior) collisions.push(prior + " / " + label);
      graphics.set(graphic, label);
    }
    return { collisions, count: graphics.size };
  }, includeTitle);
  expect(snapshot.collisions).toEqual([]);
  expect(snapshot.count).toBeGreaterThan(4);
}

export async function expectToolGroups(toolbar: Locator, expected: string[]) {
  // Block-workspace toolbars are already open inside a modal; expanding the
  // host “更多工具” would click through that dialog and hang on intercepts.
  if (!(await toolbar.isVisible())) await ensureEditorToolsExpanded(toolbar.page());
  await expect(toolbar).toBeVisible();
  const groups = await toolbar.locator("[data-editor-tools]:visible").evaluateAll(sections =>
    sections.map(section => ({
      id: (section as HTMLElement).dataset.editorTools,
      name: section.getAttribute("aria-label"),
      divider: getComputedStyle(section, "::before").content !== "none",
      buttons: section.querySelectorAll("button").length,
    })),
  );
  expect(groups.map(group => group.id)).toEqual(expected);
  expect(groups.every((group, index) => group.name && group.buttons && group.divider === (index > 0))).toBe(true);
  await expectDistinctTools(toolbar, true);
}

export async function expectStableOutlineTrigger(page: Page, source: Locator) {
  const outline = page.getByRole("button", { name: "文档目录", exact: true });
  const preview = page.locator("[data-document-preview]");
  await expect(source).toBeVisible();
  await expect(outline).toBeDisabled();
  const x = (await source.boundingBox())!.x;
  // Arrive before the heading index is available and leave the pointer still.
  await outline.hover();
  await setRenderedFixture(page, "<h1>首个标题</h1><p>正文</p>");
  await expect(outline).toBeEnabled();
  await expect(preview).toBeVisible();
  await expect(preview).toContainText("首个标题");
  await source.hover();
  await expect(preview).toHaveCount(0);
  expect(Math.abs((await source.boundingBox())!.x - x)).toBeLessThanOrEqual(1);
  const outlineX = (await outline.boundingBox())!.x;
  await setRenderedFixture(page, "<p>移除最后一个标题</p>");
  await expect(outline).toBeDisabled();
  expect(Math.abs((await source.boundingBox())!.x - x)).toBeLessThanOrEqual(1);
  expect(Math.abs((await outline.boundingBox())!.x - outlineX)).toBeLessThanOrEqual(1);
  await outline.hover();
  await source.hover();
  await setRenderedFixture(page, "<h1>移出后添加</h1><p>正文</p>");
  await expect(outline).toBeEnabled();
  // Check absence after the 140 ms hover delay, while the button stays enabled.
  await page.waitForTimeout(280);
  await expect(page.locator("[data-document-preview], .document-outline-panel")).toHaveCount(0);
}
