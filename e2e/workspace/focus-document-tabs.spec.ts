import { expect, test } from "@playwright/test";
import { createBlankDocument, waitForSavedText } from "../helpers/document";
import { openWritableLocalDirectory } from "../helpers/local-files";

test("专注标签按路径区分同名文档并查找资料库和磁盘标签", async ({ page }) => {
  await createBlankDocument(page, "标签搜索入口");
  await page.evaluate(async () => {
    const { api } = await import("/src/lib/api.ts");
    const { rememberRecentNote } = await import("/src/lib/quick-switcher.ts");
    for (const directory of ["examples", "guides"]) {
      const note = await api.notes.create({ title: "README.md", storagePath: `${directory}/project`, date: "2026-12-03", docType: "note", content: { ops: [{ insert: `${directory} 的正文\n` }] } });
      rememberRecentNote(note.id);
    }
  });
  const { workspace } = await openWritableLocalDirectory(page, { "README.md": "磁盘正文" }, "README.md");
  await page.getByRole("button", { name: "专注模式", exact: true }).click();
  const tabs = page.getByRole("tablist", { name: "最近文档", exact: true });
  const sameNames = tabs.getByRole("tab", { name: "README.md", exact: true });
  await expect(sameNames).toHaveCount(3);
  await expect(sameNames.filter({ hasText: "examples/project" })).toHaveAccessibleDescription("examples/project");
  await expect(sameNames.filter({ hasText: "guides/project" })).toHaveAccessibleDescription("guides/project");
  await expect(sameNames.filter({ hasText: "canonical-fixture" })).toHaveAttribute("aria-selected", "true");
  const trigger = page.getByRole("button", { name: "查找已打开文档" });
  const picker = page.getByRole("dialog", { name: "切换文档" });
  const search = picker.getByRole("textbox", { name: "按名称或路径查找" });
  await trigger.click();
  await expect(search).toBeFocused();
  await search.fill("examples/project/readme");
  await expect(picker.getByRole("group", { name: "匹配结果" }).getByRole("button")).toHaveCount(1);
  await search.press("Enter");
  await expect(page.locator(".ProseMirror:visible")).toContainText("examples 的正文");
  await trigger.click();
  await search.fill("canonical-fixture/readme");
  await search.press("Enter");
  await expect(workspace.locator(".cm-content")).toContainText("磁盘正文");
  await trigger.click();
  await search.press("Escape");
  await expect(trigger).toBeFocused();
});

test("专注标签切换先保存、独立重排关闭、双击标题显隐和无痕横向滚动", async ({ page }) => {
  await createBlankDocument(page, "标签当前文档较长名称");
  const editor = page.locator(".ProseMirror");
  await editor.fill("未保存的标签切换编辑");
  await waitForSavedText(page, "未保存的标签切换编辑");
  const current = await page.evaluate(() => localStorage.getItem("nr:lastNote"));
  const ids = await page.evaluate(async () => {
    const path = "/src/lib/api.ts", recentPath = "/src/lib/quick-switcher.ts";
    const { api } = await import(/* @vite-ignore */ path);
    const { rememberRecentNote } = await import(/* @vite-ignore */ recentPath);
    const ids: string[] = [];
    for (let index = 0; index < 34; index++) {
      const note = await api.notes.create({ title: `标签文档${index}很长的名称`, date: "2026-10-13", storagePath: "ideas", docType: "note", content: { ops: [{ insert: `正文 ${index}\n` }] } });
      rememberRecentNote(note.id); ids.push(note.id);
    }
    return ids;
  });
  await page.getByRole("button", { name: "专注模式", exact: true }).click();
  const tabs = page.getByRole("tablist", { name: "最近文档", exact: true });
  await expect(tabs.getByRole("tab")).toHaveCount(32);
  expect(await tabs.getByRole("tab").first().evaluate(element => {
    const divider = getComputedStyle(element, "::after");
    return [divider.width, divider.height, divider.borderRadius, divider.pointerEvents];
  })).toEqual(["1px", "14px", "0px", "none"]);
  await expect(tabs.getByRole("tab").first()).toHaveCSS("border-right-width", "0px");
  await expect(tabs.getByRole("tab", { selected: true })).toHaveAttribute("aria-label", "标签当前文档较长名称");
  await expect(tabs.getByRole("tab").first()).toContainText("...");
  await expect(page.locator(".focus-tabs-window-space")).toHaveCount(0);
  await page.locator(".titlebar-title").dblclick();
  await expect(tabs).toHaveCount(0);
  await page.locator(".titlebar-title").dblclick();
  await expect(tabs.getByRole("tab")).toHaveCount(32);
  await tabs.getByRole("tab").first().hover();
  await page.mouse.wheel(0, 350);
  await expect.poll(() => tabs.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  const dismissed = tabs.getByRole("tab", { name: "标签文档14很长的名称", exact: true });
  // Closing a background tab must never load it, even transiently between clicks.
  await page.evaluate(async () => {
    const { api } = await import("/src/lib/api.ts");
    const get = api.notes.get.bind(api.notes);
    const reads: string[] = [];
    (window as unknown as { tabReads: string[] }).tabReads = reads;
    api.notes.get = async id => { reads.push(id); return get(id); };
  });
  await dismissed.dblclick({ delay: 120 });
  await expect(tabs.getByRole("tab")).toHaveCount(31);
  await expect(page.locator(".note-title")).toHaveValue("标签当前文档较长名称");
  expect(await page.evaluate(() => (window as unknown as { tabReads: string[] }).tabReads)).not.toContain(ids[14]);
  const a = tabs.getByRole("tab", { name: "标签文档33很长的名称", exact: true });
  const b = tabs.getByRole("tab", { name: "标签文档32很长的名称", exact: true });
  await a.dragTo(b);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("nr:focusTabs") || "{}").order?.[0])).toBe(ids[32]);
  const orderBeforeOpen = await tabs.getByRole("tab").evaluateAll(elements => elements.map(element => element.getAttribute("aria-label")));
  await editor.fill("切换前即时编辑");
  await b.click();
  await expect(page.locator(".note-title")).toHaveValue("标签文档32很长的名称");
  expect(await tabs.getByRole("tab").evaluateAll(elements => elements.map(element => element.getAttribute("aria-label")))).toEqual(orderBeforeOpen);
  await expect(page.locator(".retained-document-host > .retained-document-session")).toHaveCount(1);
  await expect.poll(() => page.evaluate(async id => {
    const path = "/src/lib/api.ts";
    const { api } = await import(/* @vite-ignore */ path);
    return JSON.stringify((await api.notes.get(id!))?.content);
  }, current)).toContain("切换前即时编辑");
  await b.click({ button: "right" });
  await page.getByRole("menuitem", { name: "关闭其它文件", exact: true }).click();
  await expect(tabs.getByRole("tab", { selected: true })).toHaveCount(1);
  expect(await page.evaluate(id => JSON.parse(localStorage.getItem("nr:recentNotes") || "[]").includes(id), current)).toBe(true);
  await b.dblclick();
  await expect(page.locator(".note-title:visible")).toHaveCount(0);
});

test("状态栏新建文档后重命名会立即同步专注标签", async ({ page }) => {
  await createBlankDocument(page, "标签重命名来源文档");
  await page.getByRole("button", { name: "专注模式", exact: true }).click();
  await page.getByRole("button", { name: "在当前路径新建文档", exact: true }).click();

  await page.getByRole("button", { name: "退出专注模式", exact: true }).click();
  const title = page.locator(".note-title:visible");
  await expect(title).toHaveValue("未命名");
  const renamed = "状态栏新建后重命名";
  await title.fill(renamed);

  await page.getByRole("button", { name: "专注模式", exact: true }).click();
  const activeTab = page.getByRole("tab", { selected: true });
  await expect(activeTab).toHaveAttribute("aria-label", renamed);
  await expect(activeTab).toHaveAttribute("title", new RegExp(`${renamed}\\n`));
});

test("已有文档从文档树重命名后专注标签显示新名称", async ({ page }) => {
  await createBlankDocument(page, "文档树改名前");
  await page.getByTitle("重命名当前文档", { exact: true }).click();
  const rename = page.locator(".doc-tree-rename-input");
  await rename.fill("文档树改名后");
  await rename.press("Enter");
  await expect(page.locator(".note-title")).toHaveValue("文档树改名后");

  await page.getByRole("button", { name: "专注模式", exact: true }).click();
  const tab = page.getByRole("tab", { selected: true });
  await expect(tab).toHaveAttribute("aria-label", "文档树改名后");
  await expect(tab).toHaveAttribute("title", /文档树改名后\n/);
});

test("专注标签数量可在外观设置调整并在重新打开后保留", async ({ page }) => {
  await createBlankDocument(page);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: /^外观与布局/ }).click();
  const limit = page.getByRole("spinbutton", { name: "专注模式最多标签数", exact: true });
  await expect(limit).toHaveValue("32");
  await limit.fill("4");
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("nr:focusTabs") || "{}").limit)).toBe(4);
  await page.reload();
  await expect(page.locator(".note-title")).toBeVisible();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: /^外观与布局/ }).click();
  await expect(limit).toHaveValue("4");
});


test("标签菜单复制完整逻辑路径，定位非当前文档且不切换正文", async ({ page }) => {
  await createBlankDocument(page, "保持活动正文");
  await page.evaluate(async () => {
    const path = "/src/lib/api.ts", recentPath = "/src/lib/quick-switcher.ts";
    const { api } = await import(/* @vite-ignore */ path);
    const { rememberRecentNote } = await import(/* @vite-ignore */ recentPath);
    const note = await api.notes.create({ title: "要定位的文档", date: "2026-10-14", storagePath: "ideas/嵌套路径", docType: "note", content: { ops: [{ insert: "定位正文\n" }] } });
    rememberRecentNote(note.id);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { document.body.dataset.copiedPath = text; } } });
  });
  await page.getByRole("button", { name: "专注模式", exact: true }).click();
  const tab = page.getByRole("tab", { name: "要定位的文档", exact: true });
  await tab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "复制文档路径", exact: true }).click();
  await expect(page.locator("body")).toHaveAttribute("data-copied-path", "ideas/嵌套路径/要定位的文档");
  await tab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "在文档树中显示文档", exact: true }).click();
  const revealed = page.locator(".doc-tree-revealed");
  await expect(revealed).toContainText("要定位的文档");
  await expect(revealed).toBeVisible();
  await expect(page.locator(".note-title")).toHaveValue("保持活动正文");
});
