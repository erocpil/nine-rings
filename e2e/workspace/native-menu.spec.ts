import { expect, test, type Page } from "@playwright/test";
import { createBlankDocument, setRenderedFixture, waitForSavedText } from "../helpers/document";
import { replaceSource, sourceInfo } from "../helpers/source-editor";
const run = (page: Page, id: string) => page.evaluate(async id => {
  const menu = await import("/src/lib/native-menu-registry.ts");
  await menu.runNativeMenuAction(id);
}, id);
const state = (page: Page, id: string) => page.evaluate(async id => (await import("/src/lib/native-menu-registry.ts")).nativeMenuSnapshot().find(item => item.id === id), id);

test("原生菜单复用活动文档编辑、源码切换及只读保护", async ({ page }) => {
  await createBlankDocument(page, "菜单命令");
  const editor = page.locator(".note-editor .ProseMirror").first();
  await editor.fill("菜单测试正文");
  await editor.evaluate(element => {
    const editor = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
    editor.commands.setTextSelection({ from: 1, to: 3 });
  });
  await run(page, "format.bold");
  await expect(editor.locator("strong")).toHaveText("菜单");
  await expect.poll(() => state(page, "format.bold")).toMatchObject({ checked: true, enabled: true });
  await waitForSavedText(page, "菜单测试正文");
  await run(page, "document.source");
  await expect(page.locator(".cm-editor")).toBeVisible();
  await expect.poll(() => state(page, "document.source")).toMatchObject({ checked: true });
  await expect.poll(() => state(page, "format.bold")).toMatchObject({ enabled: true });
  await run(page, "document.find");
  const search = page.locator('.cm-search input[name="search"]');
  await expect(search).toBeFocused();
  await page.locator(".cm-content").focus();
  await run(page, "document.find");
  await expect(search).toBeFocused();
  await search.press("Escape");
  await expect(page.locator(".cm-search")).toHaveCount(0);
  await run(page, "document.readonly");
  await expect.poll(() => state(page, "document.replace")).toMatchObject({ enabled: false });
  await run(page, "document.source");
  await expect(editor).toBeVisible();
  await expect.poll(() => state(page, "format.bold")).toMatchObject({ enabled: false });
  await run(page, "format.bold");
  await expect(editor.locator("strong")).toHaveText("菜单");
});

test("菜单与工具栏共享当前视图的撤销、重做和目录状态", async ({ page }) => {
  await createBlankDocument(page, "两套撤销历史");
  await setRenderedFixture(page, "<h1>History</h1><p>Original text</p>");
  const editor = page.locator(".ProseMirror:visible");
  await editor.locator("p").click();
  await page.keyboard.insertText("rendered addition");
  await expect(editor).toContainText("rendered addition");
  await expect.poll(() => state(page, "edit.undo")).toMatchObject({ enabled: true });
  await run(page, "edit.undo");
  await expect(editor).not.toContainText("rendered addition");
  await page.getByRole("button", { name: /^重做 \(/ }).click();
  await expect(editor).toContainText("rendered addition");

  const outline = page.getByRole("button", { name: "文档目录", exact: true });
  await expect.poll(() => state(page, "document.outline")).toMatchObject({ enabled: true });
  // The editor may have restored a pinned outline before this document opened.
  if (await outline.getAttribute("aria-expanded") === "true") await run(page, "document.outline");
  await expect(outline).toHaveAttribute("aria-expanded", "false");
  await run(page, "document.outline");
  await expect(outline).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => state(page, "document.outline")).toMatchObject({ checked: true });
  await outline.click();
  await expect.poll(() => state(page, "document.outline")).toMatchObject({ checked: false });

  await run(page, "document.source");
  const source = page.locator(".cm-content:visible");
  await expect(source).toContainText("rendered addition");
  const before = (await sourceInfo(source)).value;
  const after = before + "\n\nsource addition";
  await replaceSource(source, after);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect.poll(async () => (await sourceInfo(source)).value).toBe(before);
  await expect.poll(() => state(page, "edit.redo")).toMatchObject({ enabled: true });
  await run(page, "edit.redo");
  await expect.poll(async () => (await sourceInfo(source)).value).toBe(after);
  await run(page, "document.readonly");
  await expect.poll(() => state(page, "edit.undo")).toMatchObject({ enabled: false });
  await run(page, "edit.undo");
  await expect.poll(async () => (await sourceInfo(source)).value).toBe(after);
});

test("菜单设置弹层阻止背景命令，风格配色与专注状态同步", async ({ page }) => {
  await createBlankDocument(page, "菜单状态");
  await run(page, "style.paper");
  await expect(page.locator("html")).toHaveAttribute("data-interface-style", "paper");
  await expect.poll(() => state(page, "style.paper")).toMatchObject({ checked: true });
  await run(page, "color.dark");
  await expect(page.locator("html")).toHaveClass(/theme-dark/);
  await run(page, "view.focus");
  await expect.poll(() => state(page, "view.focus")).toMatchObject({ checked: true });
  await run(page, "workspace.settings");
  await expect(page.getByRole("button", { name: "关闭设置", exact: true })).toBeVisible();
  await expect.poll(() => state(page, "view.focus")).toMatchObject({ enabled: false });
  await run(page, "view.focus");
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('.settings-panel')))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "关闭设置", exact: true })).toBeHidden();
  await expect.poll(() => state(page, "view.focus")).toMatchObject({ checked: true, enabled: true });
});


test("隐藏的源码文档不会接收当前文档的菜单命令", async ({ page }) => {
  await createBlankDocument(page, "保留源码实例");
  await page.locator(".ProseMirror:visible").fill("第一份文档");
  await run(page, "document.source");
  await expect(page.locator(".cm-editor:visible")).toBeVisible();
  await run(page, "workspace.new");
  await page.getByPlaceholder("文档标题...").fill("当前渲染文档");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page.locator("input.note-title:visible")).toHaveValue("当前渲染文档");
  await expect(page.locator(".ProseMirror:visible")).toBeEditable();
  await expect.poll(() => state(page, "document.source")).toMatchObject({ checked: false });
  await expect.poll(() => state(page, "document.find")).toMatchObject({ enabled: true });
  await run(page, "document.find");
  await expect(page.getByRole("textbox", { name: "在当前文档中查找", exact: true })).toBeVisible();
  await expect(page.locator(".cm-search")).toHaveCount(0);
  await expect.poll(() => state(page, "document.source")).toMatchObject({ checked: false });
});

test("源码格式勾选跟随光标与混合选区，快捷键修改可撤销", async ({ page }) => {
  await createBlankDocument(page, "源码格式状态");
  await run(page, "document.source");
  const { replaceSource, selectSource, sourceInfo } = await import("../helpers/source-editor");
  const area = page.locator(".cm-content:visible");
  const sourceText = async () => (await sourceInfo(area)).value;
  const selectText = async (text: string) => { const value = await sourceText(); const from = value.indexOf(text); expect(from).toBeGreaterThanOrEqual(0); await selectSource(area, from, from + text.length); };
  await replaceSource(area, "**strong** plain\n\n`literal`\n\n### Heading");
  await selectText("strong");
  await expect.poll(() => state(page, "format.bold")).toMatchObject({ checked: true });
  await page.keyboard.press(process.platform === "darwin" ? "Meta+b" : "Control+b");
  await expect.poll(() => sourceText()).toContain("strong plain");
  await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  await expect.poll(() => sourceText()).toContain("**strong** plain");
  await selectText("strong** plain");
  await expect.poll(() => state(page, "format.bold")).toMatchObject({ checked: false });
  await selectText("literal");
  await expect.poll(() => state(page, "format.code")).toMatchObject({ checked: true });
  await expect.poll(() => state(page, "format.bold")).toMatchObject({ enabled: false });
  await selectText("Heading");
  await expect.poll(() => state(page, "format.h3")).toMatchObject({ checked: true });
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Alt+4" : "Control+Alt+4");
  await expect.poll(() => sourceText()).toContain("#### Heading");
  await expect.poll(() => state(page, "format.h4")).toMatchObject({ checked: true });
});

test("专注模式源码更多工具和渲染模式共享展开状态", async ({ page }) => {
  await createBlankDocument(page, "源码专注工具");
  await run(page, "view.focus");
  await run(page, "document.source");
  const toolbar = page.locator(".markdown-source-toolbar-host");
  const tools = page.getByRole("button", { name: "更多工具", exact: true });
  await expect(tools).toBeVisible();
  if (await tools.getAttribute("aria-expanded") === "true") await tools.click();
  await expect(toolbar).toBeHidden();
  await tools.click();
  await expect(toolbar).toBeVisible();
  await run(page, "document.source");
  await expect(page.locator(".editor-menu:visible")).toBeVisible();
  await run(page, "document.source");
  await expect(toolbar).toBeVisible();
  await tools.click();
  await expect(toolbar).toBeHidden();
  await run(page, "view.tools");
  await expect(toolbar).toBeVisible();
});

test("更多工具按钮在普通渲染、源码和专注模式共享显隐状态", async ({ page }) => {
  await createBlankDocument(page, "普通模式更多工具");
  const tools = page.getByRole("button", { name: "更多工具", exact: true });
  const renderToolbar = page.locator(".editor-menu");
  await expect(page.locator(".editor-status-bar").getByRole("button", { name: "文件格式", exact: true })).toHaveCount(0);
  await expect(page.getByText("历史", { exact: true })).toHaveCount(0);
  await expect(tools).toBeVisible();
  await expect(tools).toHaveAttribute("aria-expanded", "true");
  await tools.click();
  await expect(tools).toHaveAttribute("aria-expanded", "false");
  await expect(renderToolbar).toBeHidden();

  await page.getByRole("button", { name: "源码", exact: true }).click();
  const sourceToolbar = page.locator(".markdown-source-toolbar-host");
  await expect(page.locator(".editor-status-bar").getByRole("button", { name: "文件格式", exact: true })).toBeVisible();
  await expect(tools).toHaveAttribute("aria-expanded", "false");
  await expect(sourceToolbar).toBeHidden();
  await tools.click();
  await expect(sourceToolbar).toBeVisible();

  await page.getByRole("button", { name: "专注模式", exact: true }).click();
  await expect(tools).toHaveAttribute("aria-expanded", "true");
  await expect(sourceToolbar).toBeVisible();
});

test("渲染快捷键只执行一次，源码快捷键保留跳转面板切换与只读保护", async ({ page }) => {
  await createBlankDocument(page, "共享快捷键");
  const primary = process.platform === "darwin" ? "Meta" : "Control";
  const editor = page.locator(".ProseMirror:visible");
  await editor.fill("Shared formatting");
  await editor.evaluate(element => (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor.commands.setTextSelection({ from: 1, to: 7 }));
  await page.keyboard.press(`${primary}+b`);
  await expect(editor.locator("strong")).toHaveText("Shared");
  await page.keyboard.press(`${primary}+e`);
  await expect(editor.locator("code")).toHaveText("Shared");
  await run(page, "document.source");
  await page.locator(".cm-content:visible").click();
  await page.keyboard.press(`${primary}+g`);
  await expect(page.locator(".cm-goto-line")).toBeVisible();
  await page.keyboard.press(`${primary}+g`);
  await expect(page.locator(".cm-goto-line")).toHaveCount(0);
  await run(page, "document.readonly");
  await expect.poll(() => state(page, "format.h2")).toMatchObject({ enabled: false });
});


test("Workspace三组快捷键切换和恢复分栏，可录制自定义并同步菜单状态", async ({ page }) => {
  await createBlankDocument(page, "列表快捷键");
  for (const [kind, key] of [["recent", "1"], ["favorites", "2"], ["today", "3"]]) {
    await expect.poll(() => state(page, `workspace.${kind}`)).toMatchObject({ enabled: true, accelerator: `Alt+${key}`, checked: false });
    await page.keyboard.press(`Alt+${key}`);
    await expect.poll(() => state(page, `workspace.${kind}`)).toMatchObject({ checked: true });
    await expect(page.getByRole("region", { name: "文档列表", exact: true })).toBeVisible();
    await page.keyboard.press(`Alt+${key}`);
    await expect.poll(() => state(page, `workspace.${kind}`)).toMatchObject({ checked: false });
  }
  await run(page, "workspace.settings");
  await page.getByRole("button", { name: /^快捷键/ }).click();
  await page.getByRole("button", { name: "修改最近打开列表快捷键", exact: true }).click();
  await page.getByRole("textbox", { name: "录制最近打开列表快捷键", exact: true }).press("Alt+2");
  await expect(page.getByRole("status").filter({ hasText: "此组合已用于" })).toContainText("收藏文档列表");
  await page.getByRole("button", { name: "修改最近打开列表快捷键", exact: true }).click();
  await page.getByRole("textbox", { name: "录制最近打开列表快捷键", exact: true }).press("Alt+Shift+1");
  await expect.poll(() => state(page, "workspace.recent")).toMatchObject({ accelerator: "Alt+Shift+1" });
  await expect(page.getByRole("button", { name: "修改最近打开列表快捷键", exact: true })).toBeFocused();
  await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
  await expect.poll(() => state(page, "workspace.recent")).toMatchObject({ enabled: true });
  await page.keyboard.press("Alt+1");
  await expect.poll(() => state(page, "workspace.recent")).toMatchObject({ checked: false });
  await page.keyboard.press("Alt+Shift+1");
  await expect.poll(() => state(page, "workspace.recent")).toMatchObject({ checked: true });
  await page.keyboard.press("Alt+Shift+1");
  await expect.poll(() => state(page, "workspace.recent")).toMatchObject({ checked: false });
});
