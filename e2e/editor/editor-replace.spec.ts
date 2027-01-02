import { expect, test, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { expectFindAvoidance, findAvoidanceLines } from "../helpers/find-avoidance";

async function seed(page: Page) {
  await page.goto("/");
  await expect(page.locator(".ProseMirror")).toBeVisible();
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { api }: typeof import("../../src/lib/api") = await load("/src/lib/api.ts");
    const { useNotesStore }: typeof import("../../src/stores/useNotesStore") = await load("/src/stores/useNotesStore.ts");
    const note = await api.notes.create({ title: "替换验证", date: "2026-09-09", storagePath: "projects/replace", content: { ops: [
      { insert: "foo", attributes: { bold: true } }, { insert: "bar" }, { insert: "\n", attributes: { header: 2 } },
      { insert: "FOOBAR  tail\n" },
    ] } });
    useNotesStore.getState().selectNote(note);
  });
  await expect(page.locator(".note-title")).toHaveValue("替换验证");
}

test("正文全部替换保留结构格式并可一次撤销，实时刷新匹配", async ({ page }) => {
  await seed(page);
  await page.keyboard.press("Alt+f");
  const findPanel = page.locator(".editor-find-bar");
  const findHeader = findPanel.locator(".editor-find-header");
  await expect(findHeader.locator("span")).toHaveText("查找与替换");
  await expect(findHeader.getByRole("button", { name: "关闭查找" })).toHaveText("×");
  await expect(findPanel.locator(":scope > .editor-find-header > .editor-find-close")).toHaveCount(1);
  await expect(findPanel.locator(":scope > .editor-find-row > .editor-find-close")).toHaveCount(0);
  await page.getByRole("button", { name: "显示替换", exact: true }).click();
  await page.getByLabel("在当前文档中查找").fill("foobar");
  await expect(page.locator(".editor-find-count")).toHaveText("0/2");
  await page.getByLabel("替换为", { exact: true }).fill("$&");
  await page.getByRole("button", { name: "全部替换", exact: true }).click();
  const editor = page.locator(".ProseMirror");
  await expect(editor.locator("h2 strong")).toHaveText("$&");
  await expect(editor.locator("p")).toContainText("$&");
  await expect(page.locator(".editor-replace-status")).toContainText("已替换 2 处");
  await page.getByRole("button", { name: "撤销替换", exact: true }).click();
  await expect(editor.locator("h2")).toHaveText("foobar");
  await expect(editor.locator("h2 strong")).toHaveText("foo");
  await expect(page.locator(".editor-find-count")).toHaveText("0/2");
  await page.getByLabel("在当前文档中查找").fill("  ");
  await page.getByLabel("替换为", { exact: true }).fill("");
  await page.getByRole("button", { name: "替换当前", exact: true }).click();
  await expect(editor.locator("p")).toHaveText("FOOBARtail");
  await page.getByRole("button", { name: "关闭查找", exact: true }).click();
  await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await page.keyboard.press("Alt+f");
  await expect(page.getByRole("button", { name: "显示替换", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "全部替换", exact: true })).toHaveCount(0);
});

test("查找弹层在点击标题空白或未按下的导航按钮后仍可用 Escape 关闭", async ({ page }) => {
  await seed(page);
  await page.keyboard.press("Alt+f");
  const panel = page.locator(".editor-find-bar");
  const header = panel.locator(".editor-find-header");
  const headerBox = (await header.boundingBox())!;
  // 点击标题行中标题与关闭按钮之间的空白，避免输入框继续持有焦点。
  await header.click({ position: { x: Math.max(12, headerBox.width - 56), y: headerBox.height / 2 } });
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  await page.keyboard.press("Alt+f");
  await page.getByLabel("在当前文档中查找").fill("foobar");
  await expect(panel.locator(".editor-find-count")).toHaveText("0/2");
  await panel.getByRole("button", { name: "下一处匹配" }).click();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
});

test("渲染查找可拖离正文关键字，匹配跳转保持新位置", async ({ page }) => {
  await seed(page);
  await page.keyboard.press("Alt+f");
  const panel = page.getByRole("search", { name: "文档查找", exact: true });
  const grip = panel.locator("[data-document-tool-grip]");
  await expect(grip).toBeVisible();
  const before = (await panel.boundingBox())!;
  const title = (await grip.boundingBox())!;
  await page.mouse.move(title.x + 16, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(title.x + 66, title.y + title.height / 2 + 120, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await panel.boundingBox())!.y).toBeCloseTo(before.y + 120, 0);
  await panel.getByRole("textbox", { name: "在当前文档中查找" }).fill("foobar");
  await page.keyboard.press("Enter");
  await expect(panel.locator(".editor-find-count")).toHaveText("1/2");
  await expect.poll(async () => (await panel.boundingBox())!.y).toBeCloseTo(before.y + 120, 0);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
});

test("手机从更多打开替换，横竖屏均不溢出", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await seed(page);
  // Expanded tools expose “查找”; collapsed title chrome uses “查找与替换”.
  const findTrigger = page.getByRole("button", { name: /查找与替换|^查找(?:\s|\(|$)|文档查找/ }).first();
  await findTrigger.click();
  await expect(page.getByLabel("在当前文档中查找")).toBeVisible();
  const showReplace = page.getByRole("button", { name: "显示替换", exact: true });
  await expect(showReplace).toBeVisible();
  if ((await showReplace.getAttribute("aria-expanded")) !== "true") await showReplace.click();
  await expect(page.getByLabel("替换为", { exact: true })).toBeVisible();
  await expect(page.getByLabel("在当前文档中查找")).toBeFocused();
  await page.getByLabel("在当前文档中查找").fill("foobar");
  await page.getByLabel("替换为", { exact: true }).fill("new");
  await page.getByRole("button", { name: "替换当前", exact: true }).click();
  await expect(page.getByLabel("替换为", { exact: true })).toBeFocused();
  await expect(page.locator(".search-match")).toHaveCount(1);
  for (const viewport of [{ width: 390, height: 760 }, { width: 760, height: 390 }]) {
    await page.setViewportSize(viewport);
    const bar = page.locator(".editor-find-bar");
    const box = (await bar.boundingBox())!;
    await expect.poll(async () => {
      const current = (await bar.boundingBox())!;
      const anchor = (await findTrigger.boundingBox())!;
      return Math.abs(current.x - Math.max(8, Math.min(anchor.x, viewport.width - current.width - 8)));
    }).toBeLessThanOrEqual(1);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(await bar.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await page.screenshot({ path: testInfo.outputPath("replace-landscape.png") });
});

test("区分大小写与中文候选确认不会误替换或跳转", async ({ page }) => {
  await seed(page);
  await page.keyboard.press("Alt+f");
  await page.getByRole("button", { name: "显示替换", exact: true }).click();
  const find = page.getByLabel("在当前文档中查找");
  await find.fill("foobar");
  await expect(page.locator(".editor-find-count")).toHaveText("0/2");
  await find.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
  await expect(page.locator(".editor-find-count")).toHaveText("0/2");
  await page.getByRole("checkbox", { name: "区分大小写", exact: true }).check();
  await expect(page.locator(".editor-find-count")).toHaveText("0/1");
  const replacement = page.getByLabel("替换为", { exact: true });
  await replacement.fill("新的内容");
  await replacement.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
  await expect(page.locator(".ProseMirror h2")).toHaveText("foobar");
  await replacement.press("Enter");
  await expect(page.locator(".ProseMirror h2")).toHaveText("新的内容");
  await expect(page.locator(".ProseMirror p")).toContainText("FOOBAR");
  await expect(replacement).toBeFocused();
});

for (const replace of [false, true]) test(`当前命中避开查找面板 replace=${replace}`, async ({ page }) => {
  await seed(page);
  await page.locator("html").evaluate((element, style) => element.setAttribute("data-interface-style", style), replace ? "calm" : "classic");
  await page.locator(".ProseMirror").evaluate((element, lines) => {
    const editor = (element as HTMLElement & { editor: Editor }).editor;
    editor.commands.setContent({ type: "doc", content: lines.map(text => ({ type: "paragraph", content: [{ type: "text", text }] })) });
    editor.commands.setTextSelection(1);
  }, findAvoidanceLines);
  if (!replace) await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await expectFindAvoidance(page, replace);
});
