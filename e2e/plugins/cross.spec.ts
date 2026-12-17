import { measureReadingOpen, readingSample, verifyReadingEnd, verifyStructuredReading } from "../helpers/structured-reading";
import { expectThinScrollbars } from "../helpers/thin-scrollbars";
import { stallFirstPdfWorker } from "../helpers/pdf-worker";
import { deletionSource, structureSource, verifyStructureWriteback, projectionSource, updatedProjection, verifySourceProjection, verifyBlockDeletion, verifyMarkdownWriteback, writebackSource } from "../helpers/markdown-writeback";
import { expectWrappedCaret, wrappedItem } from "../helpers/rendered-caret";
import { expectRenderedTailSelection } from "../helpers/rendered-tail";
import { expectOfflineEpubResources } from "../helpers/epub-resources";
import { captureImageClipboard, viewDocumentImage } from "../helpers/document-image";
import { captureBlockClipboard, copiedBlock, expectBlockMenuCopy, expectCompactTable, expectCopiedStructure, expectListBlockCopy, expectNoStandaloneCopyButtons, expectStripedTable, openStructureMenu, structuredCopyMarkdown } from "../helpers/structured-block-copy";
import { expectHeadingOutlineContrast, headingOutlineMarkdown } from "../helpers/outline-colors";
import { expectLongTableCodeWraps, expectShortTableCodeOnOneLine, vocabularyTable } from "../helpers/table-code-width";
import { clickOutlineRowWithoutCentering, dragDockPanel, dragDockPanelToSide, expectNarrowDocumentDock } from "../helpers/document-dock";
import { documentRailScrollbar, expectCodeCopyBeforeLineNumbers, expectCompactCodeActions, measureDocumentRail } from "../helpers/document";
import { readFileRecoveryDrafts } from "../helpers/local-files";
import { expectFoldContextSubmenu } from "../helpers/context-submenu";
import { settingsBackdropFilter } from "../helpers/settings";
import { clickSourceLineNumber, expectSourceWhitespaceWrapping, pasteEditorText, replaceSource, sourceInfo, selectDocumentLanguage, selectSource, wrappedSourceSample } from "../helpers/source-editor";
import { expect, test, type BrowserContext, type Locator, type Page, type TestInfo } from "@playwright/test";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, open, writeFile, readFile, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";

// Exercise real native scrollbar hit testing, including edge-only reveal.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

async function directoryTool(pane: Locator, name: string, checked = false) {
  await pane.getByRole("button", { name: "目录工具", exact: true }).click();
  await pane.page().getByRole("menu", { name: "目录工具", exact: true })
    .getByRole(checked ? "menuitemcheckbox" : "menuitem", { name, exact: true }).click();
}

async function showBrowserToolbarTools(page: Page) {
  const more = page.getByRole("button", { name: "更多工具", exact: true });
  await expect(more).toBeVisible();
  if (await more.getAttribute("aria-expanded") !== "true") await more.click();
}

async function chooseGrantedRoot(pane: Locator, name?: string) {
  if (await pane.getByRole("combobox", { name: "选择授权目录", exact: true }).count()) {
    const select = pane.getByRole("combobox", { name: "选择授权目录", exact: true });
    await select.selectOption(name ? { label: name } : { index: 1 });
    return;
  }
  await directoryTool(pane, "选择已授权目录");
  const menu = pane.page().getByRole("menu", { name: "选择已授权目录", exact: true });
  await expect(menu.getByRole("menuitem").first()).toHaveText("添加授权目录");
  const roots = menu.getByRole("menuitemcheckbox", name ? { name, exact: true } : {});
  await (name ? roots : roots.first()).click();
}

async function addGrantedRoot(pane: Locator) {
  await directoryTool(pane, "选择已授权目录");
  await pane.page().getByRole("menuitem", { name: "添加授权目录", exact: true }).click();
}

let directory: string;
test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "nr-workbench-e2e-"));
  await mkdir(join(directory, "sub"));
  await writeFile(join(directory, "large.txt"), "Text source line.\n".repeat(70000) + "END-LARGE-SOURCE\n");
  await writeFile(join(directory, ".secret"), "hidden\n");
  await writeFile(join(directory, "alpha.c"), "int alpha(void) { return 42; }\n");
  await writeFile(join(directory, "sub", "guide.md"), "# Guide\n\nShared browser search target.\n");
});
test.afterAll(async () => { if (directory) await rm(directory, { recursive: true, force: true }); });

test("原生退出先提示再确认，菜单监听在 ready 前完成且托盘退出仍走离开门禁", async ({ page }) => {
  await page.addInitScript(() => {
    let next = 1;
    const callbacks = new Map<number, (event: unknown) => void>();
    const handlers: Record<string, number> = {};
    Object.assign(window, { workbenchQuitCalls: [] });
    (window as any).workbenchEmit = (event: string) => callbacks.get(handlers[event])?.({ event, id: 1, payload: null });
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback(callback: (event: unknown) => void) { const id = next++; callbacks.set(id, callback); return id; },
      unregisterCallback(id: number) { callbacks.delete(id); },
      async invoke(command: string, args: any) {
        if (command === "plugin:event|listen") { handlers[args.event] = args.handler; return next++; }
        if (command === "workbench_ready") {
          if (!handlers["workbench:request-close"] || !handlers["workbench:confirm-quit"]) throw new Error("quit listeners not ready");
          return;
        }
        if (command === "workbench_confirm_close") { (window as any).workbenchQuitCalls.push("quit"); return; }
        if (["plugin:event|unlisten", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [];
        throw new Error(command);
      },
    };
  });
  await page.goto("/cross.html");
  await expect(page.getByRole("button", { name: "添加工具", exact: true })).toBeVisible();
  const press = (event = "workbench:confirm-quit") => page.evaluate(event => (window as any).workbenchEmit(event), event);
  const tool = page.getByRole("button", { name: "添加工具", exact: true });
  await tool.focus();
  const before = await tool.boundingBox();
  await press();
  const hint = page.locator(".workbench-quit-card");
  await expect(hint).toContainText("再次按下 ⌘Q 退出（2 秒内）");
  const bounds = (await hint.boundingBox())!, viewport = page.viewportSize()!;
  expect(Math.abs(bounds.x + bounds.width / 2 - viewport.width / 2)).toBeLessThan(2);
  expect(Math.abs(bounds.y + bounds.height / 2 - viewport.height / 2)).toBeLessThan(2);
  await expect(tool).toBeFocused();
  expect(await tool.boundingBox()).toEqual(before);
  expect(await page.evaluate(() => (window as any).workbenchQuitCalls)).toEqual([]);
  await press();
  await expect.poll(() => page.evaluate(() => (window as any).workbenchQuitCalls)).toEqual(["quit"]);
  await expect(hint).toHaveCount(0);
  await press();
  await expect(hint).toBeVisible();
  await expect(hint).toHaveCount(0, { timeout: 3000 });
  await press("workbench:request-close");
  await expect.poll(() => page.evaluate(() => (window as any).workbenchQuitCalls)).toEqual(["quit", "quit"]);
});

test("不依赖文件参数的桌面工具无需先选择目录", async ({ page }) => {
  await page.addInitScript(() => {
    let id = 1;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return id++; }, unregisterCallback() {},
      async invoke(command: string, args: any) {
        if (command === "plugin:event|listen") return id++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [];
        if (command === "workbench_run_tool") { if (args.operation === "prepare") return { program: args.command, arguments: args.arguments, directory: null }; (window as any).__genericToolArgs = args; return 4321; }
        throw new Error(command);
      },
    };
  });
  await page.goto("/cross.html");
  await page.getByRole("button", { name: "添加工具", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "工具栏工具", exact: true });
  await dialog.getByRole("textbox", { name: "工具名称", exact: true }).fill("通用工具");
  await dialog.getByRole("textbox", { name: "工具命令", exact: true }).fill("utility");
  await dialog.getByRole("textbox", { name: "工具参数", exact: true }).fill("--version");
  await dialog.getByRole("button", { name: "保存工具", exact: true }).click();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "通用工具", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "使用配置参数运行", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "工具执行", exact: true })).toContainText('"utility" "--version"');
  await expect.poll(() => page.evaluate(() => (window as any).__genericToolArgs)).toBeUndefined();
  await page.getByRole("button", { name: "执行", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__genericToolArgs)).toEqual({ command: "utility", arguments: ["--version"], rootId: null, node: "", selected: [], targetRootId: null, targetNode: null, expectedPlan: { program: "utility", arguments: ["--version"], directory: null } });
  await expect(page.getByRole("dialog", { name: "工具执行", exact: true }).getByRole("status")).toContainText("PID 4321");
});

test("工具栏配置分组图标与 Unicode 持久化，目录区可叠放并保留独立路径，标签可拖动", async ({ page }, testInfo) => {
  await page.goto("/cross.html");
  await page.getByRole("button", { name: "添加工具", exact: true }).click();
  const tools = page.getByRole("dialog", { name: "工具栏工具", exact: true });
  await tools.getByRole("textbox", { name: "工具名称", exact: true }).fill("自定义编辑器");
  await tools.getByRole("textbox", { name: "工具命令", exact: true }).fill("editor");
  await tools.getByRole("textbox", { name: "工具参数", exact: true }).fill("--file\n{file}");
  await tools.getByRole("textbox", { name: "工具提示", exact: true }).fill("编辑当前选中文件");
  await tools.getByRole("combobox", { name: "图标分组", exact: true }).selectOption("编辑与操作");
  await tools.getByRole("button", { name: "使用图标 edit", exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath("custom-tool-config.png") });
  await tools.getByRole("button", { name: "保存工具", exact: true }).click();
  const checkNotice = async () => {
    const notice = page.locator(".workbench-tool-notice");
    await expect(notice).toContainText("工具已保存");
    const bounds = await notice.boundingBox(), viewport = page.viewportSize()!;
    expect(bounds!.y).toBeGreaterThan(viewport.height / 2);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height - 12);
    expect(bounds!.x).toBeGreaterThanOrEqual(12);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width - 12);
    await notice.getByRole("button", { name: "关闭工具结果", exact: true }).click();
    await expect(notice).toHaveCount(0);
    await expect(tools).toBeVisible();
    expect(await tools.evaluate(element => element.contains(document.activeElement))).toBe(true);
  };
  await checkNotice();
  await tools.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("button", { name: "自定义编辑器", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "添加工具", exact: true }).click();
  await tools.getByRole("button", { name: "自定义编辑器", exact: true }).click();
  await tools.getByRole("combobox", { name: "图标来源", exact: true }).selectOption("unicode");
  await tools.getByRole("textbox", { name: "Unicode 图标", exact: true }).fill("🛠");
  await page.setViewportSize({ width: 375, height: 812 });
  await tools.getByRole("button", { name: "保存工具", exact: true }).click();
  await checkNotice();
  await tools.getByRole("button", { name: "关闭", exact: true }).click();
  await page.reload();
  await showBrowserToolbarTools(page);
  await expect(page.getByRole("button", { name: "自定义编辑器", exact: true })).toContainText("🛠");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "添加工具", exact: true }).click();
  await expect.poll(() => settingsBackdropFilter(page.locator(".settings-preview-backdrop"))).toBe("blur(2px)");
  await tools.getByRole("button", { name: "自定义编辑器", exact: true }).click();
  await tools.getByRole("combobox", { name: "图标来源", exact: true }).selectOption("image");
  const upload = tools.getByLabel("导入工具图标", { exact: true });
  const save = tools.getByRole("button", { name: "保存工具", exact: true });
  await expect.poll(() => upload.evaluate(element => getComputedStyle(element, "::file-selector-button").backgroundColor)).toBe(await save.evaluate(element => getComputedStyle(element).backgroundColor));
  await upload.setInputFiles({ name: "icon.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5ioAAAAASUVORK5CYII=", "base64") });
  await expect(tools.locator(".workbench-tool-icon-preview img")).toHaveCount(1);
  await tools.getByRole("button", { name: "保存工具", exact: true }).click();
  await tools.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("button", { name: "自定义编辑器", exact: true }).locator("img")).toHaveAttribute("src", /^data:image\/png/);
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const first = browser.getByRole("region", { name: "左侧目录", exact: true });
  await directoryTool(first, "纵向目录数");
  await page.getByRole("menu", { name: "纵向目录数" }).getByRole("menuitemcheckbox", { name: "2 个目录", exact: true }).click();
  const second = browser.getByRole("region", { name: "左侧目录 2", exact: true });
  await second.getByRole("option", { name: /^sub/ }).dblclick();
  await expect(second.getByRole("option", { name: /guide.md/ })).toBeVisible();
  await expect(first.getByRole("option", { name: /alpha.c/ })).toBeVisible();
  await directoryTool(second, "纵向目录数");
  await page.getByRole("menu", { name: "纵向目录数" }).getByRole("menuitemcheckbox", { name: "1 个目录", exact: true }).click();
  await expect(second).toHaveCount(0);
  await directoryTool(first, "纵向目录数");
  await page.getByRole("menu", { name: "纵向目录数" }).getByRole("menuitemcheckbox", { name: "2 个目录", exact: true }).click();
  await expect(second.getByRole("option", { name: /guide.md/ })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("stacked-directories.png") });
  await first.getByRole("button", { name: "新建目录标签", exact: true }).click();
  await first.getByRole("option", { name: /^sub/ }).dblclick();
  const tabs = first.getByRole("tab"), source = await tabs.nth(1).boundingBox(), target = await tabs.nth(0).boundingBox();
  await page.mouse.move(source!.x + source!.width / 2, source!.y + source!.height / 2); await page.mouse.down();
  await page.mouse.move(target!.x + target!.width / 2, target!.y + target!.height / 2, { steps: 10 }); await page.mouse.up();
  await expect(tabs.nth(0)).toHaveText("sub");
  await expect(first.getByRole("option", { name: /guide.md/ })).toBeVisible();
});

test("双击预览左右键跨文本与图片，只读可切换，编辑方向键不抢占且未保存须确认", async ({ page }) => {
  await page.addInitScript(() => {
    const revoke = URL.revokeObjectURL.bind(URL);
    (window as any).__releasedPreviewUrls = [];
    URL.revokeObjectURL = url => { (window as any).__releasedPreviewUrls.push(url); revoke(url); };
  });
  const fixture = await mkdtemp(join(tmpdir(), "nr-workbench-continuous-"));
  try {
    await writeFile(join(fixture, "a.txt"), "first\n");
    await writeFile(join(fixture, "b.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5ioAAAAASUVORK5CYII=", "base64"));
    await writeFile(join(fixture, "c.md"), "# Last\n"); await writeFile(join(fixture, "d.zip"), "not previewable");
    await page.goto("/cross.html");
    const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
    await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(fixture);
    await browser.getByRole("option", { name: /^a.txt/ }).dblclick();
    const text = page.getByRole("region", { name: "文件源码工作区", exact: true });
    await expect(text.locator(".cm-content")).toContainText("first");
    await text.locator(".cm-content").click(); await page.keyboard.press("ArrowRight");
    const image = page.getByRole("region", { name: "快速预览", exact: true });
    const picture = image.getByRole("img", { name: "b.png", exact: true });
    await expect(picture).toBeVisible();
    const fileInfo = image.getByRole("button", { name: "预览文件信息", exact: true });
    const previous = image.getByRole("button", { name: "上一文件", exact: true });
    const next = image.getByRole("button", { name: "下一文件", exact: true });
    expect((await fileInfo.boundingBox())!.x).toBeLessThan((await previous.boundingBox())!.x);
    expect((await previous.boundingBox())!.x).toBeLessThan((await next.boundingBox())!.x);
    const imageUrl = await picture.getAttribute("src");
    expect(imageUrl).toMatch(/^blob:/);
    await page.keyboard.press("ArrowRight"); await expect(text.getByRole("heading", { name: "Last", exact: true })).toBeVisible();
    await page.keyboard.press("ArrowLeft"); await expect(picture).toBeVisible();
    await page.keyboard.press("ArrowRight"); await expect(text.getByRole("heading", { name: "Last", exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as any).__releasedPreviewUrls)).toContain(imageUrl);
    const nextFile = text.getByRole("button", { name: "下一文件", exact: true });
    const linkForward = text.getByRole("button", { name: "链接前进", exact: true });
    await expect(nextFile).toBeDisabled();
    const expectDistinctNavigationIcons = async () => {
      await expect(nextFile.locator("svg")).toHaveCount(1);
      await expect(linkForward.locator("svg")).toHaveCount(1);
      expect(await linkForward.locator("svg").innerHTML()).not.toBe(await nextFile.locator("svg").innerHTML());
    };
    await expectDistinctNavigationIcons();
    await text.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
    await text.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
    await expectDistinctNavigationIcons();
    await text.locator(".cm-content").click(); await page.keyboard.press("ControlOrMeta+End"); await page.keyboard.insertText("unsaved");
    await page.keyboard.press("ArrowLeft"); await expect(text.locator(".cm-content")).toContainText("unsaved");
    await text.getByRole("button", { name: "上一文件", exact: true }).click();
    const leave = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
    await expect(leave).toBeVisible(); await leave.getByRole("button", { name: "取消", exact: true }).click();
    await expect(text.locator(".cm-content")).toContainText("unsaved");
  } finally { await rm(fixture, { recursive: true, force: true }); }
});

test("文本和图片预览使用关闭图标与快速提示，关闭恢复文件焦点和双轴滚动", async ({ page }) => {
  const fixture = await mkdtemp(join(tmpdir(), "nr-workbench-preview-"));
  try {
    for (let index = 0; index < 44; index++) await writeFile(join(fixture, `${String(index).padStart(2, "0")}.txt`), `text ${index}\n`);
    await writeFile(join(fixture, "44.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5ioAAAAASUVORK5CYII=", "base64"));
    await page.setViewportSize({ width: 1120, height: 600 });
    await page.goto("/cross.html");
    const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
    await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(fixture);
    const left = browser.getByRole("region", { name: "左侧目录", exact: true });
    const list = left.getByRole("listbox", { name: "文件列表", exact: true });
    await expect(left.getByRole("option", { name: /^00.txt/ })).toBeVisible();
    const nameWidth = left.getByRole("separator", { name: "调整名称列宽", exact: true });
    for (let index = 0; index < 12; index++) await nameWidth.press("ArrowRight");
    await expect.poll(() => list.evaluate(element => element.scrollWidth - element.clientWidth)).toBeGreaterThan(50);
    await list.focus(); await list.press("End");
    await expect(left.getByRole("option", { name: /^44.png/ })).toHaveAttribute("aria-selected", "true");
    await list.evaluate(element => { element.scrollLeft = 50; });
    const scroll = await list.evaluate(element => ({ top: element.scrollTop, left: element.scrollLeft }));
    expect(scroll.top).toBeGreaterThan(0); expect(scroll.left).toBeGreaterThan(0);
    if (await list.evaluate(() => CSS.supports("selector(::-webkit-scrollbar)"))) {
      const bars = await list.evaluate(element => { const style = getComputedStyle(element, "::-webkit-scrollbar"); return { width: style.width, height: style.height }; });
      expect(bars).toEqual({ width: "6px", height: "6px" });
    }
    await list.press("Enter");
    const image = page.getByRole("region", { name: "快速预览", exact: true });
    await expect(image.getByRole("img", { name: "44.png", exact: true })).toBeVisible();
    await expect(image.getByRole("button", { name: "预览下一文件", exact: true })).toHaveCount(0);
    const imageClose = image.getByRole("button", { name: "返回文件浏览", exact: true });
    const closeIcon = await imageClose.locator("svg").innerHTML();
    await imageClose.hover();
    await expect(page.getByRole("tooltip")).toHaveText("关闭预览，返回文件浏览");
    await imageClose.click(); await expect(list).toBeFocused();
    await expect.poll(() => list.evaluate(element => ({ top: element.scrollTop, left: element.scrollLeft }))).toEqual(scroll);
    await list.press("ArrowUp");
    await expect(left.getByRole("option", { name: /^43.txt/ })).toHaveAttribute("aria-selected", "true");
    await list.press("Enter");
    const text = page.getByRole("region", { name: "文件源码工作区", exact: true });
    await expect(text.locator(".cm-content")).toContainText("text 43");
    const edit = text.getByRole("button", { name: "允许编辑", exact: true });
    await edit.hover(); await expect(page.getByRole("tooltip")).toHaveText("允许编辑");
    const textClose = text.getByRole("button", { name: "返回文件浏览", exact: true });
    expect(await textClose.locator("svg").innerHTML()).toBe(closeIcon);
    await textClose.hover(); await expect(page.getByRole("tooltip")).toHaveText("关闭预览，返回文件浏览");
    await textClose.click(); await expect(list).toBeFocused();
    await list.press("ArrowUp");
    await expect(left.getByRole("option", { name: /^42.txt/ })).toHaveAttribute("aria-selected", "true");
    await list.press("End"); await list.press("Enter");
    await expect(image).toBeFocused(); await page.keyboard.press("Escape");
    await expect(image).toBeVisible(); await page.keyboard.press("ControlOrMeta+w");
    await expect(list).toBeFocused();
    const right = browser.getByRole("region", { name: "右侧目录", exact: true });
    await chooseGrantedRoot(right);
    const rightList = right.getByRole("listbox", { name: "文件列表", exact: true });
    await right.getByRole("option", { name: /^00.txt/ }).dblclick();
    await textClose.click(); await expect(rightList).toBeFocused();
    await rightList.press("ArrowDown");
    await expect(right.getByRole("option", { name: /^01.txt/ })).toHaveAttribute("aria-selected", "true");
  } finally { await rm(fixture, { recursive: true, force: true }); }
});

test("媒体预览响应原生关闭文件，弹层期间保留预览和文件列表焦点", async ({ page }) => {
  await page.addInitScript(() => {
    let next = 1;
    let newFiles = 0;
    const callbacks = new Map<number, (event: unknown) => void>();
    const handlers = new Map<string, number>();
    const bytes = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5ioAAAAASUVORK5CYII="), letter => letter.charCodeAt(0));
    const picture = { id: "picture.png", name: "picture.png", directory: false, size: bytes.length };
    Object.assign(window, {
      mediaPreviewEmit: (event: string) => callbacks.get(handlers.get(event)!)?.({ event, id: 1, payload: null }),
      mediaPreviewNewFiles: () => newFiles,
      __TAURI_INTERNALS__: {
        transformCallback(callback: (event: unknown) => void) { const id = next++; callbacks.set(id, callback); return id; },
        unregisterCallback(id: number) { callbacks.delete(id); },
        async invoke(command: string, args: any) {
          if (command === "plugin:event|listen") { handlers.set(args.event, args.handler); return next++; }
          if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
          if (command === "workbench_window_role") return "browser";
          if (command === "workbench_new_document") { newFiles++; return; }
          if (command === "local_files_roots") return [{ id: "root", name: "Root" }];
          if (command === "local_files_display_path") return "/root";
          if (command === "local_files_list") return { nodes: [picture], next: null };
          if (["local_files_stat", "local_files_properties"].includes(command)) return { ...picture, modifiedMs: 1 };
          if (command === "local_files_read_asset") return bytes.slice(args.offset, args.offset + args.length).buffer;
          throw new Error(command);
        },
      },
    });
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const row = left.getByRole("option", { name: /^picture.png/ });
  const list = left.getByRole("listbox", { name: "文件列表", exact: true });
  await row.dblclick({ modifiers: ["ControlOrMeta"] });
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  await expect(preview.getByRole("img", { name: "picture.png" })).toBeVisible();
  await preview.getByRole("button", { name: "预览文件信息", exact: true }).click();
  const info = page.getByRole("dialog", { name: "预览文件信息", exact: true });
  const emit = (event: string) => page.evaluate(event => (window as any).mediaPreviewEmit(event), event);
  await emit("workbench:close-file");
  await emit("workbench:new-file");
  await expect(info).toBeVisible();
  expect(await page.evaluate(() => (window as any).mediaPreviewNewFiles())).toBe(0);
  await info.getByRole("button", { name: "关闭预览文件信息", exact: true }).click();
  await emit("workbench:close-file");
  await expect(preview).toHaveCount(0);
  await expect(list).toBeFocused();
  await expect(row).toHaveAttribute("aria-selected", "true");
  await emit("workbench:new-file");
  expect(await page.evaluate(() => (window as any).mediaPreviewNewFiles())).toBe(1);
});

async function selectWorkbenchPalette(settings: Locator, palette: string) {
  const styles: Record<string, string> = { "清雅": "calm", "物哀": "mono-aware" };
  await settings.getByRole("combobox", { name: "界面风格", exact: true }).selectOption(styles[palette] ?? "classic");
  await settings.getByRole("combobox", { name: "配色", exact: true }).selectOption(palette === "柔和深色" ? "dark" : "light");
}

async function openBrowserAppearance(page: Page) {
  await page.getByRole("button", { name: "外观设置", exact: true }).click();
  return page.getByRole("dialog", { name: "外观设置", exact: true });
}

async function selectBrowserPalette(page: Page, palette: string) {
  const settings = await openBrowserAppearance(page);
  await selectWorkbenchPalette(settings, palette);
  await settings.getByRole("button", { name: "关闭外观设置", exact: true }).click();
}

async function displayWorkbenchPalette(page: Page, palette: string) {
  await page.evaluate(palette => {
    const root = document.documentElement;
    root.dataset.workbenchPalette = palette;
    root.dataset.interfaceStyle = palette === "light" || palette === "dark" ? "classic" : palette;
    root.classList.toggle("theme-dark", palette === "dark");
    root.classList.toggle("theme-light", palette !== "dark");
  }, palette);
}

test("七种非经典风格独立支持深浅配色，并在浏览、编辑与重启后保持一致", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("nr:theme", "original-theme"));
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const settings = await openBrowserAppearance(page);
  const style = settings.getByRole("combobox", { name: "界面风格", exact: true });
  const color = settings.getByRole("combobox", { name: "配色", exact: true });
  const root = page.locator("html");
  const backgrounds = new Set<string>();
  for (const value of ["classic", "calm", "paper", "minimal", "nine-rings", "mono-aware", "yugen", "wabi-sabi"]) {
    await style.selectOption(value);
    await expect(root).toHaveAttribute("data-interface-style", value);
    for (const mode of ["light", "dark"]) {
      await color.selectOption(mode);
      await expect(root).toHaveCSS("color-scheme", mode);
      backgrounds.add(await page.locator("main").evaluate(element => getComputedStyle(element).backgroundColor));
    }
  }
  expect(backgrounds.size).toBe(16);
  await style.selectOption("calm");
  await expect(color).toHaveValue("dark");
  await settings.getByRole("button", { name: "关闭外观设置", exact: true }).click();
  await browser.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /alpha.c/ }).dblclick();
  await expect(root).toHaveAttribute("data-interface-style", "calm");
  await expect(root).toHaveCSS("color-scheme", "dark");
  await expect(page.getByRole("button", { name: "外观设置", exact: true })).not.toBeVisible();
  await page.getByRole("button", { name: "返回文件浏览", exact: true }).click();
  await page.reload();
  await expect(root).toHaveAttribute("data-interface-style", "calm");
  await expect(root).toHaveCSS("color-scheme", "dark");
  expect(await page.evaluate(() => localStorage.getItem("nr:theme"))).toBe("original-theme");
});

test("符号链接显示目标状态，内置编辑只打开当前授权根内的实际文件", async ({ page }) => {
  await page.addInitScript(() => {
    const opened: string[] = [];
    const target = { id: "actual.md", name: "actual.md", directory: false, size: 10 };
    Object.assign(window, { __openedLinkNodes: opened, __TAURI_INTERNALS__: {
      transformCallback: () => 1,
      async invoke(command: string, args: { node: string; options?: { includeLinks?: boolean } }) {
        if (command === "plugin:event|listen") return 1;
        if (command === "workbench_window_role") return "browser";
        if (command === "local_files_roots") return [{ id: "links-root", name: "Links" }];
        if (command === "local_files_display_path") return "/fixture";
        if (command === "local_files_list") return { next: null, nodes: [target, { id: "folder", name: "folder", directory: true, size: 0 }, ...(args.options?.includeLinks ? [
          { ...target, id: "alias.md", name: "alias.md", link: "file" },
          { ...target, id: "missing.md", name: "missing.md", link: "missing" },
          { ...target, id: "outside.md", name: "outside.md", link: "outside-root" },
          { ...target, id: "sub-link", name: "sub-link", link: "directory" },
        ] : [])] };
        if (command === "local_files_resolve_link") {
          if (args.node === "alias.md") return target;
          throw new Error("符号链接的目标超出当前授权目录");
        }
        if (command === "workbench_open_editor") opened.push(args.node);
      },
    } });
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const missing = left.getByRole("option", { name: /^missing\.md/ });
  await expect(missing).toHaveAccessibleDescription("符号链接 · 目标不存在");
  await expect(missing.locator('[data-emblem="warning"]')).toBeVisible();
  const directoryLink = left.getByRole("option", { name: /^sub-link/ });
  await expect(directoryLink).toHaveAccessibleDescription("符号链接 · 目录目标");
  await expect(directoryLink.locator('[data-file-link="directory"] [data-emblem="arrow"]')).toBeVisible();
  const alias = left.getByRole("option", { name: /^alias\.md/ });
  await expect(alias.locator(".file-browser-name")).toHaveText("alias.md");
  await expect(alias.locator('[data-file-link="file"]')).toHaveAttribute("title", "符号链接");
  await expect(alias.locator('[data-emblem="arrow"]')).toHaveCSS("position", "absolute");
  const actual = left.getByRole("option", { name: /^actual\.md/ });
  await expect(actual.locator("[data-emblem]")).toHaveCount(0);
  const folder = left.getByRole("option", { name: /^folder/ });
  const expectIconColors = async () => {
    const colors = await Promise.all([folder, actual, alias, missing].map(row => row.locator(".file-entry-icon > svg").evaluate(icon => getComputedStyle(icon).color)));
    expect(new Set(colors).size).toBe(4);
  };
  await expectIconColors();
  const aliasName = await alias.locator(".file-browser-name-text").boundingBox();
  const actualName = await actual.locator(".file-browser-name-text").boundingBox();
  expect(aliasName!.x).toBeCloseTo(actualName!.x, 1);
  await selectBrowserPalette(page, "柔和深色");
  await expect(page.locator("html")).toHaveAttribute("data-workbench-palette", "dark");
  await expectIconColors();
  await expect(alias.locator('[data-emblem="arrow"]')).toBeVisible();
  await left.getByRole("option", { name: /^actual\.md/ }).click();
  await alias.click({ modifiers: ["ControlOrMeta"] });
  await expect(page.getByRole("button", { name: "批量重命名", exact: true })).toBeDisabled();
  await alias.dblclick();
  await expect.poll(() => page.evaluate(() => (window as any).__openedLinkNodes)).toEqual(["actual.md"]);
  await left.getByRole("option", { name: /^actual\.md/ }).click();
  await left.getByRole("listbox").press("Enter");
  await expect.poll(() => page.evaluate(() => (window as any).__openedLinkNodes)).toEqual(["actual.md", "actual.md"]);
  await left.getByRole("option", { name: /^outside\.md/ }).dblclick();
  await expect(page.getByRole("alert")).toContainText("目标超出当前授权目录");
  expect(await page.evaluate(() => (window as any).__openedLinkNodes.length)).toBe(2);
});

test("双栏浏览通过工具栏返回上一级，列表省略上级目录行", async ({ page }) => {
  await page.goto("/cross.html");
  await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const up = left.getByRole("button", { name: "上级目录", exact: true });
  const parentRow = left.getByRole("button", { name: ".. 返回上一级", exact: true });
  const sub = left.getByRole("option", { name: /^sub/ });
  await expect(up).toBeDisabled();
  await sub.dblclick();
  await expect(left.getByRole("option", { name: /^guide\.md/ })).toBeVisible();
  await expect(parentRow).toHaveCount(0);
  await up.click();
  await expect(sub).toBeVisible();
  await expect(up).toBeDisabled();
  await sub.dblclick();
  await up.press("Enter");
  await expect(sub).toBeVisible();
});

test("批量重命名预览规则和隐藏项冲突，重开预设后按原队列执行", async ({ page }) => {
  await page.addInitScript(() => {
    const names = new Set(["Alpha.md", "Beta.md", ".reserved.md"]);
    const writes: string[] = [];
    Object.assign(window, { __renameWrites: writes, __TAURI_INTERNALS__: {
      transformCallback: () => 1,
      async invoke(command: string, args: { node: string; name: string; options?: { showHidden: boolean } }) {
        if (command === "plugin:event|listen") return 1;
        if (command === "workbench_window_role") return "browser";
        if (command === "local_files_roots") return [{ id: "rename-root", name: "Rename" }];
        if (command === "local_files_display_path") return "/fixture";
        if (command === "local_files_list") return { nodes: [...names].filter(name => args.options?.showHidden || !name.startsWith(".")).map(name => ({ id: name, name, directory: false, size: 3 })), next: null };
        if (command === "local_files_move") {
          if (names.has(args.name)) throw new Error("TARGET_EXISTS");
          names.delete(args.node); names.add(args.name); writes.push(args.name);
          return args.name;
        }
      },
    } });
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const reopen = async () => {
    await left.getByRole("option", { name: /^Alpha\.md/ }).click();
    await left.getByRole("option", { name: /^Beta\.md/ }).click({ modifiers: ["ControlOrMeta"] });
    await page.getByRole("button", { name: "批量重命名", exact: true }).click();
  };
  await left.getByRole("option", { name: /^Alpha\.md/ }).click();
  await page.getByRole("button", { name: "批量重命名", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "批量重命名", exact: true });
  const template = dialog.getByRole("textbox", { name: "命名模板" });
  const confirm = dialog.getByRole("button", { name: "确认", exact: true });
  await template.fill(".reserved.md");
  await expect(dialog.getByLabel("重命名预览")).toContainText("目标名称已被同目录项目占用");
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();

  await reopen();
  await dialog.getByRole("combobox", { name: "查找方式" }).selectOption("regex");
  await dialog.getByRole("textbox", { name: "查找", exact: true }).fill("(");
  await expect(dialog.getByRole("alert")).toContainText("正则表达式无效");
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("textbox", { name: "查找", exact: true }).fill("^([A-Z])");
  await dialog.getByRole("textbox", { name: "替换为" }).fill("$1-");
  await dialog.getByRole("combobox", { name: "大小写" }).selectOption("lower");
  await template.fill("{n}-{name}{ext}");
  await dialog.getByRole("spinbutton", { name: "起始编号" }).fill("7");
  await dialog.getByRole("spinbutton", { name: "编号位数" }).fill("3");
  await expect(dialog.getByLabel("重命名预览")).toContainText("007-a-lpha.md");
  await dialog.getByRole("textbox", { name: "预设名称" }).fill("文档编号");
  await dialog.getByRole("button", { name: "保存预设" }).click();
  await expect(dialog.getByRole("status")).toContainText("已保存重命名预设");
  expect(await page.evaluate(() => (window as any).__renameWrites)).toEqual([]);

  await page.reload();
  await selectBrowserPalette(page, "柔和深色");
  await expect(page.locator("html")).toHaveAttribute("data-workbench-palette", "dark");
  await reopen();
  await dialog.getByRole("combobox", { name: "重命名预设" }).selectOption("文档编号");
  await expect(dialog.getByLabel("重命名预览")).toContainText("008-b-eta.md");
  await dialog.getByRole("spinbutton", { name: "编号位数" }).fill("4");
  await dialog.getByRole("button", { name: "更新预设" }).click();
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await reopen();
  await dialog.getByRole("combobox", { name: "重命名预设" }).selectOption("文档编号");
  await expect(dialog.getByLabel("重命名预览")).toContainText("0008-b-eta.md");
  await dialog.getByRole("button", { name: "删除预设" }).click();
  await expect(dialog.getByRole("option", { name: "文档编号" })).toHaveCount(0);
  await confirm.click();
  await expect.poll(() => page.evaluate(() => (window as any).__renameWrites)).toEqual(["0007-a-lpha.md", "0008-b-eta.md"]);
});

async function expectCreateDialogLayout(dialog: Locator, opensInEditor: boolean) {
  const name = dialog.getByRole("textbox", { name: "名称", exact: true });
  await expect(name).toBeFocused();
  const bounds = await name.evaluate((element: HTMLInputElement) => {
    const label = element.labels![0];
    const fields = label.parentElement!;
    const sourceLabel = fields.firstElementChild!;
    const sourcePath = sourceLabel.nextElementSibling!;
    const rect = (item: Element) => {
      const { x, y, right, bottom } = item.getBoundingClientRect();
      return { x, y, right, bottom };
    };
    const font = (item: Element) => {
      const { fontFamily, fontSize, fontWeight } = getComputedStyle(item);
      return { fontFamily, fontSize, fontWeight };
    };
    const { outlineWidth, outlineOffset } = getComputedStyle(element);
    return {
      input: rect(element),
      label: rect(label),
      source: rect(sourceLabel),
      path: rect(sourcePath),
      fields: rect(fields),
      fonts: [font(element), font(label), font(sourceLabel)],
      focusRing: parseFloat(outlineWidth) + parseFloat(outlineOffset),
    };
  });
  expect(bounds.label.x).toBeCloseTo(bounds.source.x, 0);
  expect(bounds.input.x).toBeCloseTo(bounds.path.x, 0);
  expect(bounds.input.x - bounds.label.right).toBeGreaterThan(bounds.focusRing);
  expect(bounds.input.y - bounds.path.bottom).toBeGreaterThanOrEqual(4);
  expect(bounds.input.right).toBeLessThanOrEqual(bounds.fields.right);
  expect(bounds.fonts[0]).toEqual(bounds.fonts[1]);
  expect(bounds.fonts[0]).toEqual(bounds.fonts[2]);
  const checkbox = dialog.getByRole("checkbox", { name: "创建后在内置编辑器中打开" });
  if (opensInEditor) {
    const box = (await checkbox.boundingBox())!;
    expect(box.x).toBeCloseTo(bounds.input.x, 0);
    expect(box.y - bounds.input.bottom).toBeGreaterThanOrEqual(4);
  } else await expect(checkbox).toHaveCount(0);
  expect(await dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
}

test("双栏新建文件弹层对齐名称和打开选项，按队列实际写入的路径启动 Editor", async ({ page }) => {
  await page.addInitScript(() => {
    const files = new Set(["existing.c"]);
    const opened: string[] = [];
    (window as any).__createFixture = { opened, files };
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      unregisterCallback: () => {},
      async invoke(command: string, args: { parent: string; node: string; name: string }) {
        if (command === "workbench_window_role") return "browser";
        if (command === "workbench_editor_presence") return { present: false, revision: 1 };
        if (command === "local_files_roots") return [{ id: "root", name: "Root-with-a-long-folder-name-that-must-wrap-inside-the-dialog" }];
        if (command === "local_files_display_path") return `/fixture/${args.node ?? ""}`;
        if (command === "local_files_list") return { nodes: [...files].map(id => ({ id, name: id, directory: false, size: 0, modifiedMs: 1 })), next: null };
        if (command === "local_files_create") {
          const node = [args.parent, args.name].filter(Boolean).join("/");
          if (files.has(node)) throw new Error("TARGET_EXISTS");
          files.add(node);
          return node;
        }
        if (command === "workbench_open_editor") {
          if (!files.has(args.node)) throw new Error("文件尚未创建");
          if (args.node === "open-fails.c") throw new Error("Editor unavailable");
          opened.push(args.node);
        }
      },
    };
  });
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览" });
  const dialog = page.getByRole("dialog", { name: "新建文件", exact: true });
  const openCreation = async (label: string) => {
    if (page.viewportSize()!.width < 600) await showBrowserToolbarTools(page);
    await browser.getByRole("button", { name: label, exact: true }).click();
  };
  const openFile = () => openCreation("新建文件");
  const queue = page.getByRole("dialog", { name: "文件操作队列" });
  const opened = () => page.evaluate(() => (window as any).__createFixture.opened);
  const create = async (name: string, open: boolean) => {
    await openFile();
    const checkbox = dialog.getByRole("checkbox", { name: "创建后在内置编辑器中打开" });
    await expect(checkbox).not.toBeChecked();
    if (open) await checkbox.check();
    await dialog.getByRole("textbox", { name: "名称" }).fill(name);
    await dialog.getByRole("button", { name: "确认" }).click();
  };
  const inspectFolder = async () => {
    const folder = page.getByRole("dialog", { name: "新建文件夹", exact: true });
    await openCreation("新建文件夹");
    await expectCreateDialogLayout(folder, false);
    await folder.getByRole("button", { name: "取消", exact: true }).click();
  };
  await openFile();
  await expectCreateDialogLayout(dialog, true);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await inspectFolder();
  const closeQueue = () => queue.getByRole("button", { name: "收起操作队列" }).click();
  await create("plain.c", false);
  await expect(queue).toContainText("成功 1 项");
  expect(await opened()).toEqual([]);
  await closeQueue();
  await create("existing.c", true);
  await queue.getByRole("button", { name: "跳过此项" }).click();
  await expect(queue).toContainText("跳过 1 项");
  expect(await opened()).toEqual([]);
  await closeQueue();
  await create("existing.c", true);
  await queue.getByRole("textbox", { name: "冲突后的名称" }).fill("renamed.c");
  await queue.getByRole("button", { name: "按新名称重试" }).click();
  await expect.poll(opened).toEqual(["renamed.c"]);
  await expect(queue).toBeHidden();
  await create("open-fails.c", true);
  await expect(queue).toContainText("成功 1 项");
  await closeQueue();
  await expect(browser.getByRole("alert")).toContainText("文件已创建，无法在 Editor 中打开");
  expect(await page.evaluate(() => (window as any).__createFixture.files.has("open-fails.c"))).toBe(true);
  const appearance = await openBrowserAppearance(page);
  await appearance.getByRole("combobox", { name: "界面风格", exact: true }).selectOption("yugen");
  await appearance.getByRole("combobox", { name: "配色", exact: true }).selectOption("dark");
  await appearance.getByRole("button", { name: "关闭外观设置", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await openFile();
  await expectCreateDialogLayout(dialog, true);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await inspectFolder();
});

test("桌面目录复制、重命名和移动走确认队列，运行中不退出，恢复草稿阻止路径变更", async ({ page }) => {
  await page.addInitScript(() => {
    const callbacks = new Map<number, (event: unknown) => void>(); let sequence = 1, close = 0;
    const tree: Record<string, { directory: boolean; content?: string }> = { folder: { directory: true }, "folder/a.c": { directory: false, content: "int original;\n" }, "folder/.hidden": { directory: false, content: "hidden" }, target: { directory: true },
      "folder/guide.md": { directory: false, content: "# Part\n" },
      "folder/figure.svg": { directory: false, content: "<svg/>" },
      "refs.md": { directory: false, content: '[![题图](folder/figure.svg "图题")](folder/guide.md#part "标题")\n\n![引用图][figure]\n\n[figure]: folder/figure.svg\n\n`[示例](folder/guide.md)`' },
      "stale.md": { directory: false, content: "![旧图片](folder/figure.svg)" },
    };
    const state = { tree, stopId: "", calls: [] as Array<{ command: string; args: any }>, confirmed: 0, hold: true, report: null as null | ((value: unknown) => void) };
    (window as any).__workbenchOps = state;
    (window as any).__workbenchOpsClose = () => callbacks.get(close)?.({ event: "workbench:request-close", payload: null });
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback(callback: (value: unknown) => void) { const id = sequence++; callbacks.set(id, callback); return id; },
      unregisterCallback(id: number) { callbacks.delete(id); },
      async invoke(command: string, args: any = {}) {
        if (command === "plugin:event|listen") { if (args.event === "workbench:request-close") close = args.handler; return sequence++; }
        if (command === "plugin:event|unlisten" || command === "workbench_ready" || command === "workbench_set_view_menu") return;
        if (command === "workbench_confirm_close") { state.confirmed++; return; }
        if (command === "local_files_roots") return [{ id: "native-root", name: "Native" }];
        if (command === "local_files_display_path") return `/fixture/${args.node ?? ""}`;
        if (command === "local_files_stat") return { size: tree[args.node]?.content?.length ?? 0, modifiedMs: 10 };
        if (command === "local_files_read") return { source: tree[args.node]?.content ?? "", revision: args.node === "stale.md" ? tree[args.node]?.content : "r1", bom: false, lineEnding: "lf", size: tree[args.node]?.content?.length ?? 0, modifiedMs: 10 };
        if (command === "local_files_write") {
          if (args.node === "stale.md" && args.expectedRevision !== tree[args.node]?.content) throw new Error("STALE_REVISION");
          tree[args.node].content = args.source;
          return { source: args.source, revision: "r2", bom: false, lineEnding: "lf", size: args.source.length, modifiedMs: 20 };
        }
        if (command === "local_files_list") {
          const prefix = args.node ? args.node + "/" : "";
          return { nodes: Object.entries(tree).filter(([path]) => path.startsWith(prefix) && path !== args.node && !path.slice(prefix.length).includes("/") && (args.options?.showHidden || !path.split("/").pop()!.startsWith("."))).map(([id, value]) => ({ id, name: id.split("/").pop(), directory: value.directory, size: value.content?.length ?? 0, modifiedMs: 10 })), next: null };
        }
        if (command === "local_files_cancel_transfer") {
          state.stopId = args.transferId;
          return true;
        }
        if (command === "local_files_transfer" || command === "local_files_move") {
          state.calls.push({ command, args });
          if (args.onProgress) {
            state.report = value => args.onProgress.onmessage(value);
            state.report!({ current: args.node, processedBytes: 0, processedFiles: 0, elapsedMs: 0, phase: "copying" });
          }
          if (state.hold && command === "local_files_transfer") { state.hold = false; await new Promise<void>(resolve => { (window as any).__workbenchOpsRelease = resolve; }); }
          const target = [args.parent, args.name].filter(Boolean).join("/");
          if (tree[target]) throw new Error("TARGET_EXISTS");
          for (const [path, value] of Object.entries(tree)) if (path === args.node || path.startsWith(args.node + "/")) { tree[target + path.slice(args.node.length)] = { ...value }; if (command === "local_files_move" || args.moving) delete tree[path]; }
          if (args.onProgress) return { node: target, progress: { current: args.node, processedBytes: 2097152, processedFiles: 2, elapsedMs: 2000, phase: "confirming" } };
          return target;
        }
        throw new Error("Unexpected command: " + command);
      },
    };
  });
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  const left = browser.getByRole("region", { name: "左侧目录", exact: true }), rightFirst = browser.getByRole("region", { name: "右侧目录", exact: true });
  // Rename is local to one pane and must work before the other pane is chosen.
  const menu = page.getByRole("menu", { name: "文件菜单", exact: true });
  const folderName = left.getByText("folder", { exact: true });
  await folderName.click();
  await page.waitForTimeout(650); // Cross the double-click interval to exercise a second single click.
  await folderName.click();
  const rename = browser.getByRole("textbox", { name: "重命名", exact: true });
  await expect(rename).toBeFocused();
  await rename.fill("invalid:name");
  await rename.press("Enter");
  await expect(left.getByRole("alert")).toContainText("请输入有效的文件或目录名称");
  expect(await page.evaluate(() => (window as any).__workbenchOps.calls.length)).toBe(0);
  await rename.fill("target");
  await rename.press("Enter");
  await expect(left.getByRole("alert")).toContainText("同名项目已存在");
  await expect(rename).toHaveValue("target");
  await rename.fill("package");
  await rename.press("Enter");
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__workbenchOps.tree["package/a.c"]))).toBe(true);
  await expect(rename).toHaveCount(0);
  await left.getByRole("option", { name: /^package/ }).click();
  await left.getByRole("listbox", { name: "文件列表" }).press("F2");
  await expect(rename).toHaveValue("package");
  await rename.press("Escape");
  await page.getByRole("button", { name: "更新 Markdown 引用", exact: true }).click();
  const links = page.getByRole("dialog", { name: "预览 Markdown 引用更新", exact: true });
  await expect(links).toContainText("发现 2 份文档可更新");
  await expect(links).toContainText("package/guide.md#part");
  await expect(links.getByText("package/figure.svg", { exact: true })).toHaveCount(3);
  expect(await page.evaluate(() => (window as any).__workbenchOps.tree["refs.md"].content)).toContain("folder/guide.md");
  expect(await page.evaluate(() => (window as any).__workbenchOps.tree["refs.md"].content)).toContain("folder/figure.svg");
  await page.evaluate(() => { (window as any).__workbenchOps.tree["stale.md"].content += "\n外部编辑"; });
  await links.getByRole("button", { name: "确认更新所选文档", exact: true }).click();
  await expect(links.getByRole("alert")).toContainText("STALE_REVISION");
  expect(await page.evaluate(() => (window as any).__workbenchOps.tree["refs.md"].content)).toBe('[![题图](package/figure.svg "图题")](package/guide.md#part "标题")\n\n![引用图][figure]\n\n[figure]: package/figure.svg\n\n`[示例](folder/guide.md)`');
  expect(await page.evaluate(() => (window as any).__workbenchOps.tree["stale.md"].content)).toBe("![旧图片](folder/figure.svg)\n外部编辑");
  await links.getByRole("button", { name: "关闭预览 Markdown 引用更新", exact: true }).click();
  await directoryTool(left, "纵向目录数");
  await page.getByRole("menu", { name: "纵向目录数" }).getByRole("menuitemcheckbox", { name: "2 个目录", exact: true }).click();
  const leftSecond = browser.getByRole("region", { name: "左侧目录 2", exact: true });
  await left.getByRole("option", { name: /^package/ }).dblclick({ modifiers: ["ControlOrMeta"] });
  await expect(left.getByRole("option", { name: /^a.c/ })).toBeVisible();
  await chooseGrantedRoot(rightFirst, "Native");
  await directoryTool(rightFirst, "纵向目录数");
  await page.getByRole("menu", { name: "纵向目录数" }).getByRole("menuitemcheckbox", { name: "2 个目录", exact: true }).click();
  const right = browser.getByRole("region", { name: "右侧目录 2", exact: true });
  await right.getByRole("option", { name: /^target/ }).dblclick({ modifiers: ["ControlOrMeta"] });
  await leftSecond.getByRole("option", { name: /^package/ }).click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "打开方式", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "快速预览", exact: true })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "复制到另一栏", exact: true }).click();
  await page.getByRole("dialog", { name: "复制到另一栏", exact: true }).getByRole("button", { name: "确认", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__workbenchOps.calls.length)).toBe(3);
  await page.evaluate(() => (window as any).__workbenchOpsClose());
  expect(await page.evaluate(() => (window as any).__workbenchOps.confirmed)).toBe(0);
  const queue = page.getByRole("dialog", { name: "文件操作队列", exact: true });
  await expect(queue).toContainText("已用时");
  await page.evaluate(() => (window as any).__workbenchOps.report({ current: "package/a.c", currentBytes: 524288, currentSize: 2097152, processedBytes: 1048576, processedFiles: 1, elapsedMs: 1000, phase: "copying" }));
  const transfer = queue.getByLabel("传输进度", { exact: true });
  await expect(transfer).toContainText("package/a.c");
  await expect(transfer).toContainText("1 个文件 · 1.00 MiB");
  await expect(transfer).toContainText("平均 1.00 MiB/s");
  await expect(transfer.getByRole("progressbar", { name: "当前文件复制进度" })).toHaveAttribute("value", "524288");
  await expect(transfer).toContainText("25% · 0.50 / 2.00 MiB");
  await queue.getByRole("button", { name: "停止传输", exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const state = (window as any).__workbenchOps;
    return Boolean(state.stopId && state.stopId === state.calls.at(-1).args.transferId);
  })).toBe(true);
  await expect(queue).toContainText("已请求停止，正在等待当前项目确认结果");
  await expect(queue.getByRole("button", { name: "等待当前项结束…", exact: true })).toBeDisabled();
  expect(await page.evaluate(() => Boolean((window as any).__workbenchOps.tree["target/package"]))).toBe(false);
  await page.evaluate(() => (window as any).__workbenchOpsRelease());
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__workbenchOps.tree["target/package/.hidden"]))).toBe(true);
  await expect(transfer).toContainText("2 个文件 · 2.00 MiB");
  await expect(transfer.getByRole("progressbar")).toHaveCount(0);
  await page.getByRole("button", { name: "收起操作队列", exact: true }).click();
  await expect(right.getByRole("option", { name: /^package/ })).toBeVisible();
  await expect(left.getByRole("option", { name: /^a.c/ })).toBeVisible();
  await left.getByRole("button", { name: "上级目录", exact: true }).click();
  await left.getByRole("option", { name: /^package/ }).click({ button: "right" });
  await menu.getByRole("menuitem", { name: "重命名", exact: true }).click();
  await rename.fill("renamed");
  await rename.press("Enter");
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__workbenchOps.tree["renamed/a.c"]))).toBe(true);
  await left.getByRole("option", { name: /^renamed/ }).click({ button: "right" });
  await menu.getByRole("menuitem", { name: "移动到另一栏", exact: true }).click();
  await page.getByRole("dialog", { name: "移动到另一栏", exact: true }).getByRole("button", { name: "确认", exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__workbenchOps.tree["target/renamed/a.c"]) && !(window as any).__workbenchOps.tree["renamed"])).toBe(true);
  await page.getByRole("button", { name: "收起操作队列", exact: true }).click();
  await expect(left.getByRole("option", { name: /^renamed/ })).toHaveCount(0);
  await right.getByRole("option", { name: /^renamed/ }).dblclick({ modifiers: ["ControlOrMeta"] });
  await right.getByRole("option", { name: /^a.c/ }).dblclick({ modifiers: ["ControlOrMeta"] });
  const view = page.getByRole("region", { name: "文件源码工作区", exact: true });
  await view.getByRole("button", { name: "允许编辑", exact: true }).click();
  await view.locator(".cm-content").click(); await page.keyboard.press("ControlOrMeta+A"); await page.keyboard.insertText("int unsaved;\n");
  await view.getByRole("button", { name: "返回文件浏览", exact: true }).click();
  await page.getByRole("dialog", { name: "未保存的文件编辑", exact: true }).getByRole("button", { name: "保留草稿后继续", exact: true }).click();
  await right.getByRole("button", { name: "上级目录", exact: true }).click();
  await right.getByRole("option", { name: /^renamed/ }).click({ button: "right" });
  await menu.getByRole("menuitem", { name: "重命名", exact: true }).click();
  await rename.fill("protected");
  await rename.press("Enter");
  await expect(right.getByRole("alert")).toContainText("关联恢复草稿");
  await expect(rename).toHaveValue("protected");
  expect(await page.evaluate(() => (window as any).__workbenchOps.calls.length)).toBe(5);
  await expect(page.getByRole("status").filter({ hasText: "恢复草稿阻止文件操作" })).toContainText("/fixture/target/renamed/a.c");
  await page.getByRole("button", { name: "处理受阻草稿", exact: true }).click();
  const recovery = page.getByRole("dialog", { name: "恢复草稿", exact: true });
  await expect(recovery.locator("article")).toHaveCount(1);
  await expect(recovery.locator("article")).toContainText("/fixture/target/renamed/a.c");
  await expect(recovery.locator("article")).toContainText("int unsaved;");
  await expect(recovery.getByRole("button", { name: "下载草稿", exact: true })).toBeEnabled();
  await expect(recovery.getByRole("button", { name: "查看全部草稿", exact: true })).toBeEnabled();
});

test("工作台全选只作用于焦点所在的文件栏或文本框", async ({ page }) => {
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = browser.getByRole("region", { name: "左侧目录", exact: true });
  const right = browser.getByRole("region", { name: "右侧目录", exact: true });
  const list = left.getByRole("listbox", { name: "文件列表" });
  await expect(list.getByRole("option", { name: /alpha.c/ })).toBeVisible();
  await chooseGrantedRoot(right);
  const rightList = right.getByRole("listbox", { name: "文件列表" });
  const rightSelection = rightList.getByRole("option", { selected: true });
  await rightList.getByRole("option", { name: /alpha.c/ }).click();
  await list.press("ControlOrMeta+a");
  await expect(list.getByRole("option", { selected: true })).toHaveCount(await list.getByRole("option").count());
  await expect(rightSelection).toHaveCount(1);
  await expect(rightSelection).toHaveAccessibleName(/alpha.c/);
  await list.press("ControlOrMeta+l");
  const address = left.getByRole("textbox", { name: "根内相对路径" });
  await address.fill("directory text");
  await address.press("ControlOrMeta+a");
  await expect.poll(() => address.evaluate((element: HTMLInputElement) => [element.selectionStart, element.selectionEnd])).toEqual([0, 14]);
  await address.press("Escape");
  const toolbarButton = left.getByRole("button", { name: "目录工具", exact: true });
  await toolbarButton.focus();
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await page.keyboard.press("ControlOrMeta+a");
  expect(await page.evaluate(() => document.getSelection()?.toString())).toBe("");
});

test("工作台地址和过滤快捷键只作用于当前栏，保留可见过滤条件并正确显示空文件", async ({ page }) => {
  const fixture = await mkdtemp(join(tmpdir(), "nr-workbench-filter-"));
  try {
    await writeFile(join(fixture, "empty.txt"), "");
    await writeFile(join(fixture, "alpha.c"), "int alpha;\n");
    await page.goto("/cross.html");
    const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
    await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(fixture);
    const left = browser.getByRole("region", { name: "左侧目录", exact: true });
    const right = browser.getByRole("region", { name: "右侧目录", exact: true });
    const list = left.getByRole("listbox", { name: "文件列表", exact: true });
    await expect(left.getByRole("option", { name: /empty.txt/ })).toContainText("0 B");
    await chooseGrantedRoot(right);
    await list.focus(); await list.press("ControlOrMeta+l");
    const address = left.getByRole("textbox", { name: "根内相对路径", exact: true });
    await expect(address).toBeFocused(); await address.fill("does-not-exist"); await address.press("Escape");
    await expect(address).toHaveCount(0);
    await list.focus(); await list.press("ControlOrMeta+f");
    const filter = left.getByRole("searchbox", { name: "过滤文件名称", exact: true });
    await expect(filter).toBeFocused(); await filter.fill("alpha");
    await expect(list.getByRole("option")).toHaveCount(1);
    await filter.press("Enter"); await expect(list).toBeFocused();
    await expect(filter).toHaveCount(0);
    await expect(left.locator(".file-browser-active-filter")).toContainText("alpha");
    await expect(right.getByRole("listbox", { name: "文件列表", exact: true }).getByRole("option")).toHaveCount(2);
    await list.press("Escape");
    await expect(list.getByRole("option")).toHaveCount(2);
    await expect(left.locator(".file-browser-active-filter")).toHaveCount(0);
    await list.press("ControlOrMeta+f"); await filter.fill("no-such-file");
    await expect(left.getByText("没有匹配的文件或目录", { exact: true })).toBeVisible();
    await left.locator(".file-browser-pane-badge").click();
    await expect(filter).toHaveCount(0);
    await expect(left.locator(".file-browser-active-filter")).toContainText("no-such-file");
    await left.getByRole("button", { name: "清除名称过滤", exact: true }).click();
    await expect(list.getByRole("option")).toHaveCount(2);
    await expect(list).toBeFocused();
  } finally { await rm(fixture, { recursive: true, force: true }); }
});

test("独立入口用真实目录快照浏览、预览和返回，不启动数据库应用或覆盖原设置", async ({ page }) => {
  const scripts: string[] = [];
  page.on("request", request => { if (request.resourceType() === "script") scripts.push(request.url()); });
  await page.addInitScript(() => localStorage.setItem("nr:local-file-browser", "original-nine-rings-state"));
  await page.goto("/cross.html");
  await expect(page).toHaveTitle("Cross");
  await expect(page.getByText("Cross", { exact: true })).toHaveCount(0);
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = browser.getByRole("region", { name: "左侧目录", exact: true });
  await expect(left.getByRole("option", { name: /alpha.c/ })).toBeVisible();
  for (const label of ["复制到另一栏", "移动到另一栏", "新建文件", "新建文件夹", "移入系统回收站"])
    await expect(browser.getByRole("button", { name: label, exact: true })).toBeDisabled();
  await directoryTool(left, "收藏当前目录", true);
  await left.getByRole("option", { name: /alpha.c/ }).dblclick();
  const preview = page.getByRole("region", { name: "文件源码工作区", exact: true });
  await expect(preview).toContainText("int alpha(void)");
  await expect(browser).toBeHidden();
  await preview.getByRole("button", { name: "返回文件浏览", exact: true }).click();
  await expect(browser).toBeVisible();
  await expect(left.getByRole("option", { name: /alpha.c/ })).toHaveAttribute("aria-selected", "true");
  await selectBrowserPalette(page, "柔和深色");
  await expect(page.locator("html")).toHaveClass(/theme-dark/);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("cross:nr:local-file-browser"))).not.toBeNull();
  expect(await page.evaluate(() => localStorage.getItem("nr:local-file-browser"))).toBe("original-nine-rings-state");
  expect(await page.evaluate(() => localStorage.getItem("nr:file-browser-favorites"))).toBeNull();
  expect(scripts.some(url => /\/src\/(App|main)\.tsx(?:\?|$)/.test(url))).toBe(false);
  expect((await page.evaluate(() => indexedDB.databases())).map(db => db.name)).not.toContain("nine_rings");
});

test("独立入口复用目录正文搜索与比较，搜索结果可打开并返回", async ({ page }) => {
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = browser.getByRole("region", { name: "左侧目录", exact: true });
  await expect(left.getByRole("option", { name: /alpha.c/ })).toBeVisible();
  const right = browser.getByRole("region", { name: "右侧目录", exact: true });
  await chooseGrantedRoot(right);
  await browser.getByRole("button", { name: "比较目录", exact: true }).click();
  const compare = page.getByRole("dialog", { name: "目录比较", exact: true });
  await expect(compare).toContainText("alpha.c");
  await compare.getByRole("button", { name: "关闭目录比较", exact: true }).click();
  await browser.getByRole("button", { name: "搜索正文", exact: true }).click();
  const search = page.getByRole("dialog", { name: "目录搜索", exact: true });
  await search.getByRole("textbox", { name: "搜索本地文件正文", exact: true }).fill("search target");
  await search.getByRole("button", { name: "开始全文搜索", exact: true }).click();
  const hit = search.getByRole("button", { name: /guide.md/ });
  await expect(hit).toBeVisible(); await hit.click();
  const preview = page.getByRole("region", { name: "文件源码工作区", exact: true });
  await expect(preview).toContainText("Shared browser search target.");
  await preview.getByRole("button", { name: "返回文件浏览", exact: true }).click();
  await expect(left.getByRole("option", { name: /alpha.c/ })).toBeVisible();
});


async function expectDraftNoticeTypography(view: Page | Locator) {
  const notice = view.getByRole("status").filter({ hasText: "发现此会话未保存草稿" });
  const message = notice.getByText("发现此会话未保存草稿。", { exact: true });
  await expect(message).toBeVisible();
  const fontSize = await message.evaluate(element => getComputedStyle(element).fontSize);
  for (const name of ["恢复草稿", "下载草稿", "删除草稿"]) {
    const action = notice.getByRole("button", { name, exact: true });
    await expect(action).toHaveCSS("font-size", fontSize);
    await expect(action).toHaveCSS("appearance", "none");
  }
  expect(await notice.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
}

test("共享源码编辑器保留原文、撤销和持久草稿，快照只能导出副本", async ({ page }) => {
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = browser.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("option", { name: /alpha.c/ }).dblclick();
  const view = page.getByRole("region", { name: "文件源码工作区", exact: true });
  await expect(view.locator(".cm-content")).toContainText("int alpha(void)");
  await view.getByRole("button", { name: "允许编辑", exact: true }).click();
  const content = view.locator(".cm-content");
  await content.click(); await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText("int edited(void) { return 7; }\n");
  await page.keyboard.press("ControlOrMeta+Z"); await expect(content).toContainText("alpha");
  await page.keyboard.press("ControlOrMeta+Shift+Z"); await expect(content).toContainText("edited");
  await expect(view.getByRole("button", { name: "保存文件", exact: true })).toBeDisabled();
  const downloadEvent = page.waitForEvent("download");
  await view.getByRole("button", { name: "导出副本", exact: true }).click();
  const download = await downloadEvent;
  expect(await readFile((await download.path())!, "utf8")).toBe("int edited(void) { return 7; }\n");
  await view.getByRole("button", { name: "返回文件浏览", exact: true }).click();
  const leave = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
  await leave.getByRole("button", { name: "取消", exact: true }).click();
  await expect(content).toContainText("edited");
  await view.getByRole("button", { name: "返回文件浏览", exact: true }).click();
  await leave.getByRole("button", { name: "保留草稿后继续", exact: true }).click();
  await expect(browser).toBeVisible();
  await left.getByRole("option", { name: /alpha.c/ }).dblclick();
  await expectDraftNoticeTypography(view);
  await view.getByRole("button", { name: "恢复草稿", exact: true }).click();
  await expect(view.locator(".cm-content")).toContainText("edited");
  await view.getByRole("button", { name: "返回文件浏览", exact: true }).click();
  await leave.getByRole("button", { name: "保留草稿后继续", exact: true }).click();
  await page.reload();
  await page.getByRole("button", { name: "恢复草稿（1）", exact: true }).click();
  const recovery = page.getByRole("dialog", { name: "恢复草稿", exact: true });
  await expect(recovery).toContainText("int edited(void)");
  await recovery.getByRole("button", { name: "删除草稿", exact: true }).click();
  await recovery.getByRole("button", { name: "取消", exact: true }).click();
  await expect(recovery).toContainText("int edited(void)");
  await recovery.getByRole("button", { name: "删除草稿", exact: true }).click();
  await recovery.getByRole("button", { name: "确认删除草稿", exact: true }).click();
  await expect(recovery).toContainText("没有未保存草稿");
  const databases = await page.evaluate(() => indexedDB.databases());
  expect(databases.map(db => db.name)).toContain("file-workbench-local-recovery");
  expect(databases.map(db => db.name)).not.toContain("nine-rings-local-file-recovery");
  expect(databases.map(db => db.name)).not.toContain("nine_rings");
});

test("授权文件用共享修订协议保存；外部变化拒绝覆盖并保留当前编辑", async ({ page }) => {
  await page.addInitScript(() => {
    const state = { source: "int original;\n", modified: 1, writes: 0 };
    (window as any).__workbenchFile = state;
    const file = { kind: "file", name: "sample.c", getFile: async () => new File([state.source], "sample.c", { lastModified: state.modified }),
      createWritable: async () => {
        let pending = state.source;
        return { write: async (text: string) => { pending = text; }, close: async () => { state.source = pending; state.modified++; state.writes++; }, abort: async () => {} };
      },
    };
    (window as any).showDirectoryPicker = async () => ({ kind: "directory", name: "Granted", values: async function* () { yield file; }, getFileHandle: async () => file, queryPermission: async () => "granted" });
  });
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await addGrantedRoot(browser.getByRole("region", { name: "左侧目录", exact: true }));
  await browser.getByRole("option", { name: /sample.c/ }).dblclick();
  const view = page.getByRole("region", { name: "文件源码工作区", exact: true });
  await view.getByRole("button", { name: "允许编辑", exact: true }).click();
  const content = view.locator(".cm-content");
  await content.click(); await page.keyboard.press("ControlOrMeta+A"); await page.keyboard.insertText("int saved;\n");
  await page.keyboard.press("ControlOrMeta+S");
  await expect.poll(() => page.evaluate(() => (window as any).__workbenchFile.source)).toBe("int saved;\n");
  await expect(view.getByRole("button", { name: "保存文件", exact: true })).toBeDisabled();
  await content.click(); await page.keyboard.press("ControlOrMeta+A"); await page.keyboard.insertText("int unsaved;\n");
  await page.evaluate(() => { (window as any).__workbenchFile.source = "int external;\n"; (window as any).__workbenchFile.modified++; });
  await page.keyboard.press("ControlOrMeta+S");
  const saveConflict = page.getByRole("dialog", { name: "磁盘文件保存冲突", exact: true });
  await expect(saveConflict.getByRole("alert")).toContainText("这次保存已暂停");
  await expect(saveConflict.getByRole("button", { name: "另存为副本", exact: true })).toBeEnabled();
  await saveConflict.getByRole("button", { name: "返回编辑", exact: true }).click();
  await expect(content).toContainText("unsaved");
  await view.getByRole("button", { name: "保存文件", exact: true }).click();
  await saveConflict.getByRole("button", { name: "查看差异", exact: true }).click();
  const conflict = page.getByRole("dialog", { name: "磁盘版本比较", exact: true });
  await expect(conflict).toContainText("unsaved"); await expect(conflict).toContainText("external");
  await conflict.getByRole("button", { name: "关闭磁盘版本比较", exact: true }).click();
  await view.getByRole("button", { name: "保存文件", exact: true }).click();
  const downloaded = page.waitForEvent("download");
  await saveConflict.getByRole("button", { name: "另存为副本", exact: true }).click();
  expect(await readFile((await (await downloaded).path())!, "utf8")).toContain("int unsaved;");
  await expect(content).toContainText("int unsaved;");
  expect(await page.evaluate(() => (window as any).__workbenchFile.writes)).toBe(1);
  expect(await page.evaluate(() => (window as any).__workbenchFile.source)).toBe("int external;\n");
});


test("草稿事务失败时不能离开编辑器，保留选区、文本和撤销历史", async ({ page }) => {
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  await browser.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /alpha.c/ }).dblclick();
  const view = page.getByRole("region", { name: "文件源码工作区", exact: true });
  await view.getByRole("button", { name: "允许编辑", exact: true }).click();
  const content = view.locator(".cm-content");
  await expect(content).toBeEditable();
  await page.evaluate(() => {
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args: any[]) {
      const transaction = original.apply(this, args as any);
      if (this.name === "file-workbench-local-recovery" && args[1] === "readwrite") queueMicrotask(() => transaction.abort());
      return transaction;
    } as any;
  });
  await content.click(); await page.keyboard.press("ControlOrMeta+A"); await page.keyboard.insertText("int precious;\n");
  await view.getByRole("button", { name: "返回文件浏览", exact: true }).click();
  const leave = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
  await leave.getByRole("button", { name: "保留草稿后继续", exact: true }).click();
  await expect(leave.getByRole("alert")).toContainText(/取消|Abort|事务/);
  await expect(leave).toBeVisible();
  await leave.getByRole("button", { name: "取消", exact: true }).click();
  await expect(content).toContainText("precious");
  await content.click(); await page.keyboard.press("ControlOrMeta+Z");
  await expect(content).toContainText("alpha");
});


test("全文源码查看不再截断快速预览范围，只读也能定位到末尾", async ({ page }) => {
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  await browser.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /large.txt/ }).dblclick();
  const view = page.getByRole("region", { name: "文件源码工作区", exact: true });
  const content = view.locator(".cm-content");
  await expect(content).toContainText("Text source line.");
  await expect(content).toHaveAttribute("contenteditable", "false");
  await content.click();
  await page.keyboard.press("ControlOrMeta+End");
  await expect(content).toContainText("END-LARGE-SOURCE");
});

// Exercises the real Tauri JS bridge and source leave UI; OS window delivery
// and native dialogs still require the separate packaged-app acceptance check.
test("桌面关闭桥接等待保存决定，取消或草稿失败不退出，保存后才确认原生退出", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    const callbacks = new Map<number, (event: unknown) => void>();
    const menuHandlers = new Map<string, number>();
    let next = 1, closeHandler = 0, viewHandler = 0;
    const state = { source: "int original;\n", revision: "r1", confirmed: 0, ready: false, copies: 0, tools: [] as any[], external: [] as Array<{ rootId: string; node: string; chooseApplication: boolean }>, menu: [] };
    const w = window as any;
    w.__workbenchNative = state;
    w.__workbenchNativeToggleHidden = () => callbacks.get(viewHandler)?.({ event: "workbench:toggle-hidden", id: viewHandler, payload: null });
    w.__workbenchNativeClose = () => callbacks.get(closeHandler)?.({ event: "workbench:request-close", id: closeHandler, payload: null });
    w.__workbenchNativeMenu = (event: string, payload?: string) => {
      const id = menuHandlers.get(event);
      if (id) callbacks.get(id)?.({ event, id, payload });
    };
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    w.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback(callback: (event: unknown) => void) { const id = next++; callbacks.set(id, callback); return id; },
      async invoke(command: string, args: any = {}) {
        if (command === "plugin:event|listen") { menuHandlers.set(args.event, args.handler); if (args.event === "workbench:request-close") closeHandler = args.handler; if (args.event === "workbench:toggle-hidden") viewHandler = args.handler; return args.handler; }
        if (command === "plugin:event|unlisten") return;
        if (command === "plugin:window|is_focused") return true;
        if (command === "workbench_set_browser_menu") { state.menu = args.states; return; }
        if (command === "workbench_set_view_menu") { (state as any).viewMenu = args; return; }
        if (command === "workbench_ready") { state.ready = true; return; }
        if (command === "workbench_confirm_close") { state.confirmed++; return; }
        if (command === "local_files_roots") return [{ id: "native-root", name: "Native" }];
        if (command === "local_files_display_path") return "/test/" + args.node;
        if (command === "local_files_list") return { nodes: [{ id: "sample.c", name: "sample.c", directory: false, size: 14, modifiedMs: 1 }], next: null };
        const snapshot = () => ({ source: state.source, revision: state.revision, bom: false, lineEnding: "lf", size: state.source.length, modifiedMs: 1 });
        if (command === "local_files_read") return snapshot();
        if (command === "local_files_write") { if (args.expectedRevision !== state.revision) throw new Error("STALE_REVISION"); state.source = args.source; state.revision = "r2"; return snapshot(); }
        if (command === "local_files_open_external") { state.external.push(args); return !args.chooseApplication; }
        if (command === "local_files_save_as") { state.copies++; return false; }
        if (command === "workbench_run_tool") { if (args.operation === "prepare") return { program: args.command, arguments: args.arguments, directory: "/test" }; state.tools.push(args); return 1234; }
        throw new Error("Unexpected native command: " + command);
      },
    };
  });
  await page.goto("/cross.html");
  await expect.poll(() => page.evaluate(() => (window as any).__workbenchNative.ready)).toBe(true);
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await expect.poll(() => page.evaluate(() => (window as any).__workbenchNative.viewMenu?.enabled)).toBe(true);
  await page.evaluate(() => (window as any).__workbenchNativeToggleHidden());
  await expect.poll(() => page.evaluate(() => (window as any).__workbenchNative.viewMenu?.showHidden)).toBe(true);
  await page.evaluate(() => (window as any).__workbenchNativeToggleHidden());
  await expect.poll(() => page.evaluate(() => (window as any).__workbenchNative.viewMenu?.showHidden)).toBe(false);
  const menuState = (id: string) => page.evaluate(id => (window as any).__workbenchNative.menu.find((state: { id: string }) => state.id === id), id);
  await expect.poll(() => menuState("browser.preview")).toMatchObject({ enabled: true, checked: false });
  await page.evaluate(() => (window as any).__workbenchNativeMenu("tauri://blur"));
  await expect.poll(() => menuState("browser.preview")).toMatchObject({ enabled: false });
  await page.evaluate(() => (window as any).__workbenchNativeMenu("workbench:browser-menu", "browser.preview"));
  await expect(browser.getByRole("button", { name: "快速预览", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.evaluate(() => (window as any).__workbenchNativeMenu("tauri://focus"));
  await expect.poll(() => menuState("browser.preview")).toMatchObject({ enabled: true });
  await page.evaluate(() => (window as any).__workbenchNativeMenu("workbench:browser-menu", "browser.preview"));
  await expect.poll(() => menuState("browser.preview")).toMatchObject({ enabled: true, checked: true });
  await page.evaluate(() => (window as any).__workbenchNativeMenu("workbench:browser-menu", "browser.preview"));
  await expect.poll(() => menuState("browser.preview")).toMatchObject({ enabled: true, checked: false });
  const item = browser.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /sample.c/ });
  await item.click();
  await page.getByRole("button", { name: "添加工具", exact: true }).click();
  const toolDialog = page.getByRole("dialog", { name: "工具栏工具", exact: true });
  await toolDialog.getByRole("textbox", { name: "工具名称", exact: true }).fill("Test launcher");
  await toolDialog.getByRole("textbox", { name: "工具命令", exact: true }).fill("/Applications/My Tool.app");
  await toolDialog.getByRole("textbox", { name: "工具参数", exact: true }).fill("{file}");
  await toolDialog.getByRole("button", { name: "保存工具", exact: true }).click();
  await toolDialog.getByRole("button", { name: "关闭", exact: true }).click();
  await page.getByRole("button", { name: "Test launcher", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "使用配置参数运行", exact: true }).click();
  await page.getByRole("button", { name: "执行", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__workbenchNative.tools)).toEqual([{ command: "/Applications/My Tool.app", arguments: ["{file}"], rootId: "native-root", node: "", selected: ["sample.c"], targetRootId: "native-root", targetNode: "", expectedPlan: { program: "/Applications/My Tool.app", arguments: ["{file}"], directory: "/test" } }]);
  await expect(page.getByRole("dialog", { name: "工具执行", exact: true }).getByRole("status")).toContainText("PID 1234");
  await page.getByRole("button", { name: "关闭工具执行", exact: true }).click();
  await item.click({ button: "right" });
  await page.getByRole("menuitem", { name: "打开方式", exact: true }).hover();
  const openWith = page.getByRole("menu", { name: "打开方式", exact: true });
  await page.keyboard.press("ArrowRight");
  await expect(openWith.getByRole("menuitem", { name: "内置编辑器", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(openWith).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "打开方式", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("menuitem", { name: "系统默认应用", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__workbenchNative.external)).toEqual([{ rootId: "native-root", node: "sample.c", chooseApplication: false }]);
  await item.click({ button: "right" });
  await page.getByRole("menuitem", { name: "打开方式", exact: true }).hover();
  await page.getByRole("menuitem", { name: "其它应用程序…", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__workbenchNative.external.length)).toBe(2);
  await expect(browser).toBeVisible();
  // The fixture emulates macOS independently of the Playwright runner OS.
  await item.dblclick({ modifiers: ["Meta"] });
  await expect.poll(() => page.evaluate(() => (window as any).__workbenchNative.viewMenu?.enabled)).toBe(false);
  const view = page.getByRole("region", { name: "文件源码工作区", exact: true });
  await view.getByRole("button", { name: "允许编辑", exact: true }).click();
  const content = view.locator(".cm-content");
  await content.fill("int native_edit;\n");
  await view.getByRole("button", { name: "导出副本", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__workbenchNative.copies)).toBe(1);
  await expect(view.getByRole("button", { name: "保存文件", exact: true })).toBeEnabled();
  await page.evaluate(() => (window as any).__workbenchNativeClose());
  const leave = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
  await expect(leave).toBeVisible();
  await leave.getByRole("button", { name: "取消", exact: true }).click();
  expect(await page.evaluate(() => (window as any).__workbenchNative.confirmed)).toBe(0);
  await expect(content).toContainText("native_edit");
  await page.evaluate(() => {
    const original = IDBDatabase.prototype.transaction;
    (window as any).__restoreDraftWrites = () => { IDBDatabase.prototype.transaction = original; };
    IDBDatabase.prototype.transaction = function (...args: any[]) {
      const transaction = original.apply(this, args as any);
      if (this.name === "file-workbench-local-recovery" && args[1] === "readwrite") queueMicrotask(() => transaction.abort());
      return transaction;
    } as any;
  });
  await page.evaluate(() => (window as any).__workbenchNativeClose());
  await leave.getByRole("button", { name: "保留草稿后继续", exact: true }).click();
  await expect(leave.getByRole("alert")).toBeVisible();
  expect(await page.evaluate(() => (window as any).__workbenchNative.confirmed)).toBe(0);
  await leave.getByRole("button", { name: "取消", exact: true }).click();
  await page.evaluate(() => (window as any).__restoreDraftWrites());
  await page.evaluate(() => (window as any).__workbenchNativeClose());
  await leave.getByRole("button", { name: "保存后继续", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__workbenchNative.confirmed)).toBe(1);
  expect(await page.evaluate(() => (window as any).__workbenchNative.source)).toBe("int native_edit;\n");
});

test("文件与目录只显示适用的右键操作，Web 快照不显示系统打开和写入命令", async ({ page }) => {
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = browser.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("option", { name: /alpha.c/ }).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "文件菜单", exact: true });
  await expect(menu.getByRole("separator")).toHaveCount(2);
  await expect(menu.getByRole("menuitem", { name: "打开方式", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "复制到另一栏", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "快速预览", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await left.getByRole("option", { name: /^sub/ }).click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "快速预览", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "打开方式", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "复制名称", exact: true })).toBeEnabled();
  await menu.getByRole("menuitem", { name: "属性", exact: true }).click();
  const properties = page.getByRole("dialog", { name: "属性", exact: true });
  await expect(properties.locator("dd").filter({ hasText: /^目录$/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await left.getByRole("option", { name: /alpha.c/ }).click({ button: "right" });
  await menu.getByRole("menuitem", { name: "打开", exact: true }).click();
  await expect(page.getByRole("region", { name: "文件源码工作区", exact: true })).toContainText("int alpha(void)");
  await expect(menu).toHaveCount(0);
});


test("独立工作台使用图标工具栏、统一地址栏与列表前的标签，过滤向左展开且 Esc 清除", async ({ page }, testInfo) => {
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const toolbar = browser.getByRole("toolbar", { name: "双栏文件操作", exact: true });
  await expect(browser.locator(".file-browser-heading")).toHaveCount(0);
  const tools = toolbar.getByRole("button");
  for (const button of await tools.all()) {
    expect((await button.textContent())?.trim()).toBe("");
    expect(await button.getAttribute("title")).toBeTruthy();
    await expect(button.locator("svg")).toHaveCount(1);
  }
  const glyphs = await tools.locator("svg").evaluateAll(icons => icons.map(icon => icon.innerHTML));
  expect(new Set(glyphs).size).toBe(glyphs.length);
  await expect(toolbar.getByRole("button", { name: "恢复草稿（0）", exact: true })).toBeVisible();
  await toolbar.getByRole("button", { name: "恢复草稿（0）", exact: true }).click();
  const recovery = page.getByRole("dialog", { name: "恢复草稿", exact: true });
  await expect(recovery).toContainText("没有未保存草稿"); await page.keyboard.press("Escape");
  await expect(recovery).toHaveCount(0);
  const left = browser.getByRole("region", { name: "左侧目录", exact: true });
  await expect(left.locator(".file-browser-breadcrumb")).toHaveCount(1);
  await expect(left.getByRole("textbox", { name: "根内相对路径", exact: true })).toHaveCount(0);
  const filter = left.getByRole("button", { name: "过滤名称", exact: true });
  const input = left.getByRole("searchbox", { name: "过滤文件名称", exact: true });
  await expect(input).toHaveCount(0);
  const alpha = left.getByRole("option", { name: /alpha.c/ });
  await alpha.click();
  await filter.click(); await expect(input).toBeFocused();
  await input.press("Escape"); await expect(alpha).toHaveAttribute("aria-selected", "true");
  await filter.click(); await expect(input).toBeFocused();
  const fieldBox = await input.boundingBox(), filterBox = await filter.boundingBox(), historyBox = await left.getByRole("button", { name: "目录工具", exact: true }).boundingBox();
  expect(fieldBox!.x + fieldBox!.width).toBeLessThanOrEqual(filterBox!.x);
  expect(filterBox!.x + filterBox!.width).toBeLessThanOrEqual(historyBox!.x);
  await input.fill("alpha");
  await expect(left.getByRole("option", { name: /alpha.c/ })).toBeVisible();
  await expect(left.getByRole("option", { name: /large.txt/ })).toHaveCount(0);
  await input.press("Escape"); await expect(input).toHaveCount(0); await expect(filter).toBeFocused();
  await expect(left.getByRole("option", { name: /large.txt/ })).toBeVisible();
  await left.getByRole("option", { name: /sub/ }).dblclick();
  await expect(left.getByRole("option", { name: /guide.md/ })).toBeVisible();
  await left.getByRole("listbox").press("ControlOrMeta+l");
  const path = left.getByRole("textbox", { name: "根内相对路径", exact: true });
  await expect(path).toBeFocused(); await expect(path).toHaveValue("sub");
  await path.fill("not-a-folder"); await path.press("Escape"); await expect(path).toHaveCount(0);
  await expect(left.getByRole("option", { name: /guide.md/ })).toBeVisible();
  await left.getByRole("listbox").press("ControlOrMeta+l");
  await path.fill(""); await path.press("Enter");
  await expect(left.getByRole("option", { name: /alpha.c/ })).toBeVisible();
  await expect(path).toHaveCount(0);
  const pathBox = await left.locator(".file-browser-path").boundingBox(), tabsBox = await left.getByRole("tablist").boundingBox(), columnsBox = await left.locator(".file-browser-column-viewport").boundingBox(), listBox = await left.getByRole("listbox").boundingBox();
  expect(tabsBox!.y).toBeGreaterThanOrEqual(pathBox!.y + pathBox!.height);
  expect(tabsBox!.y + tabsBox!.height).toBeLessThanOrEqual(columnsBox!.y);
  expect(columnsBox!.y + columnsBox!.height).toBeLessThanOrEqual(listBox!.y);
  await page.screenshot({ path: testInfo.outputPath("compact-workbench.png") });
});


test("窄窗口的统一地址栏和向左过滤输入框保持在可视区", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = browser.getByRole("region", { name: "左侧目录", exact: true });
  await expect(left.getByRole("option", { name: /alpha.c/ })).toBeVisible();
  await left.getByRole("button", { name: "过滤名称", exact: true }).click();
  const input = left.getByRole("searchbox", { name: "过滤文件名称", exact: true });
  await expect(input).toBeFocused();
  const bounds = await input.boundingBox(), pane = await left.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(pane!.x);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(pane!.x + pane!.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.setViewportSize({ width: 320, height: 812 });
  await expect.poll(async () => (await input.boundingBox())!.x).toBeGreaterThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await input.fill("alpha"); await expect(left.getByRole("option", { name: /large.txt/ })).toHaveCount(0);
  await input.press("Escape"); await expect(left.getByRole("option", { name: /large.txt/ })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("compact-workbench-narrow.png") });
});


test("View 切换当前栏隐藏项，类型表头双向排序，工具栏首次悬停使用快速提示", async ({ page }) => {
  await page.goto("/cross.html");
  // WebKit's directory upload omits dotfiles. Supply the missing fixture through
  // the same FileList input; the real snapshot provider and filtering still run.
  await page.getByLabel("选择目录快照", { exact: true }).evaluate(input => {
    input.addEventListener("change", () => {
      const element = input as HTMLInputElement, files = Array.from(element.files ?? []);
      if (!files.length || files.some(file => file.name === ".secret")) return;
      const hidden = new File(["hidden\n"], ".secret", { type: "text/plain" });
      Object.defineProperty(hidden, "webkitRelativePath", { value: `${files[0].webkitRelativePath.split("/")[0]}/.secret` });
      const transfer = new DataTransfer();
      for (const file of [...files, hidden]) transfer.items.add(file);
      element.files = transfer.files;
    }, { capture: true, once: true });
  });
  const viewMenu = page.getByRole("button", { name: "View", exact: true });
  await viewMenu.click();
  await expect(page.getByRole("menuitemcheckbox", { name: "显示隐藏项（当前栏）", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "View", exact: true })).toHaveCount(0);
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = browser.getByRole("region", { name: "左侧目录", exact: true });
  await expect(left.getByRole("option", { name: /alpha.c/ })).toContainText("C 源码");
  await expect(left.getByRole("option", { name: /^sub/ })).toContainText("文件夹");
  await expect(browser.getByRole("combobox", { name: "文件排序", exact: true })).toHaveCount(0);
  await expect(browser.getByRole("checkbox", { name: "隐藏项", exact: true })).toHaveCount(0);
  const compare = browser.getByRole("button", { name: "比较目录", exact: true });
  await compare.hover();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toHaveText("比较两栏当前目录", { timeout: 1500 });
  expect(await compare.getAttribute("title")).toBeNull();
  await viewMenu.click(); await expect(tooltip).toHaveCount(0);
  const hidden = page.getByRole("menuitemcheckbox", { name: "显示隐藏项（当前栏）", exact: true });
  await expect(hidden).toHaveAttribute("aria-checked", "false"); await hidden.click();
  await expect(left.getByRole("option", { name: /\.secret/ })).toBeVisible();
  await viewMenu.click(); await expect(hidden).toHaveAttribute("aria-checked", "true"); await hidden.click();
  await expect(left.getByRole("option", { name: /\.secret/ })).toHaveCount(0);
  const type = left.getByRole("button", { name: "按类型排序", exact: true });
  await type.click(); await expect(type).toHaveText("类型 ↑");
  await expect.poll(() => left.getByRole("listbox", { name: "文件列表", exact: true }).getByRole("option").allTextContents()).toEqual([expect.stringContaining("sub"), expect.stringContaining("alpha.c"), expect.stringContaining("large.txt")]);
  await type.click(); await expect(type).toHaveText("类型 ↓");
  await expect.poll(() => left.getByRole("listbox", { name: "文件列表", exact: true }).getByRole("option").allTextContents()).toEqual([expect.stringContaining("sub"), expect.stringContaining("large.txt"), expect.stringContaining("alpha.c")]);
  const right = browser.getByRole("region", { name: "右侧目录", exact: true });
  await chooseGrantedRoot(right);
  await right.getByRole("option", { name: /alpha.c/ }).click();
  await expect(browser).toHaveAttribute("data-active-pane", "1");
  await viewMenu.click(); await hidden.click();
  await expect(right.getByRole("option", { name: /\.secret/ })).toBeVisible();
  await expect(left.getByRole("option", { name: /\.secret/ })).toHaveCount(0);
  await left.getByRole("option", { name: /alpha.c/ }).dblclick();
  const editor = page.getByRole("region", { name: "文件源码工作区", exact: true });
  await expect(editor).toBeVisible();
  await viewMenu.click(); await expect(hidden).toHaveCount(0); await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "View", exact: true })).toHaveCount(0);
  await expect(editor).toBeVisible();
});

test("Cross 应用菜单按任务提供浏览命令，键盘和菜单都作用于当前栏", async ({ page }) => {
  await page.goto("/cross.html");
  const bar = page.getByRole("navigation", { name: "应用菜单" });
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  const menu = async (group: string) => {
    await bar.getByRole("button", { name: group, exact: true }).click();
    return page.getByRole("menu", { name: group, exact: true });
  };
  const item = (popup: Locator, name: string) => popup.getByRole("menuitem", { name, exact: true });
  await expect(item(await menu("Go"), "Parent Folder")).toBeDisabled();
  await page.keyboard.press("Escape");
  await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = browser.getByRole("region", { name: "左侧目录", exact: true });
  const right = browser.getByRole("region", { name: "右侧目录", exact: true });
  await expect(left.getByRole("option", { name: /^alpha.c/ })).toBeVisible();
  await chooseGrantedRoot(right);
  await right.getByRole("option", { name: /^sub/ }).dblclick();
  await expect(browser).toHaveAttribute("data-active-pane", "1");
  await item(await menu("Go"), "Parent Folder").click();
  await expect(right.getByRole("option", { name: /^alpha.c/ })).toBeVisible();
  await item(await menu("Go"), "Back").click();
  await expect(right.getByRole("option", { name: /^sub/ })).toHaveCount(0);
  await expect(left.getByRole("option", { name: /^alpha.c/ })).toBeVisible();
  await item(await menu("Go"), "Enter Folder Path…").click();
  await expect(right.getByRole("textbox", { name: "根内相对路径" })).toBeFocused();
  await page.keyboard.press("Escape");
  await item(await menu("Edit"), "Filter File Names…").click();
  await expect(right.getByRole("searchbox", { name: "过滤文件名称" })).toBeFocused();
  await page.keyboard.press("Escape");

  await item(await menu("Tools"), "Configure Toolbar Tools…").click();
  const tools = page.getByRole("dialog", { name: "工具栏工具", exact: true });
  await expect(tools).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+P");
  await expect(page.getByRole("dialog", { name: "命令面板", exact: true })).toHaveCount(0);
  await tools.getByRole("button", { name: "关闭", exact: true }).click();
  await page.keyboard.press("ControlOrMeta+Shift+P");
  await expect(page.getByRole("dialog", { name: "命令面板", exact: true })).toBeVisible();
});

test("命令执行先预览，实时输出和结果可重新打开；竖线可编辑并排序", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    let callback = 1;
    (window as any).__toolFinished = false;
    (window as any).__toolExecutions = 0;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return callback++; }, unregisterCallback() {},
      async invoke(command: string, args: any) {
        if (command === "plugin:event|listen") return callback++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [];
        if (command === "workbench_run_tool") {
          if (args.operation === "prepare") return { program: args.command, arguments: args.arguments, directory: null };
          (window as any).__toolExecutions++;
          return { id: 1, pid: 12 };
        }
        if (command === "workbench_stop_tool") { (window as any).__toolFinished = true; return; }
        if (command === "workbench_tool_status") return { done: (window as any).__toolFinished, code: (window as any).__toolFinished ? 2 : null, stdout: "first line\nworking…", stderr: (window as any).__toolFinished ? "test diagnostic" : "", bytes: 32, truncated: false, error: null };
        throw new Error(command);
      },
    };
  });
  await page.goto("/cross.html");
  await page.getByRole("button", { name: "添加工具", exact: true }).click();
  const config = page.getByRole("dialog", { name: "工具栏工具", exact: true });
  await config.getByLabel("工具名称", { exact: true }).fill("测试命令");
  await config.getByLabel("工具命令", { exact: true }).fill("utility");
  await config.getByLabel("工具参数", { exact: true }).fill("a b\n$(literal)");
  await config.getByLabel("工具执行方式", { exact: true }).selectOption("capture");
  await config.getByRole("button", { name: "保存工具", exact: true }).click();
  await config.getByRole("button", { name: "新建工具", exact: true }).click();
  await config.getByLabel("工具类型", { exact: true }).selectOption("separator");
  await expect(config.getByLabel("工具命令", { exact: true })).toHaveCount(0);
  await config.getByRole("button", { name: "保存工具", exact: true }).click();
  await config.getByRole("button", { name: "工具向左移动", exact: true }).click();
  await config.getByRole("button", { name: "关闭", exact: true }).click();
  const separator = page.getByRole("separator", { name: "分隔符", exact: true });
  await expect(separator).toBeVisible();
  await separator.click({ button: "right" });
  await page.getByRole("menuitem", { name: "编辑分隔符", exact: true }).click();
  await config.getByLabel("工具名称", { exact: true }).fill("工具分组");
  await config.getByRole("button", { name: "保存工具", exact: true }).click();
  await config.getByRole("button", { name: "关闭", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("separator", { name: "工具分组", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "测试命令", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "使用配置参数运行", exact: true }).click();
  const execution = page.getByRole("dialog", { name: "工具执行", exact: true });
  await expect(execution).toContainText('"utility" "a b" "$(literal)"');
  expect(await page.evaluate(() => (window as any).__toolExecutions)).toBe(0);
  await execution.getByRole("button", { name: "执行", exact: true }).click();
  await execution.getByRole("button", { name: "查看详细输出", exact: true }).click();
  await expect(execution).toContainText("working…");
  await page.screenshot({ path: testInfo.outputPath("tool-execution.png") });
  await expect(execution.getByRole("status")).toContainText("正在执行");
  await page.keyboard.press("Escape");
  await expect(execution).toHaveCount(0);
  await page.getByRole("button", { name: "查看上次工具执行", exact: true }).click();
  await expect(execution).toContainText("working…");
  expect(await page.evaluate(() => (window as any).__toolExecutions)).toBe(1);
  await page.evaluate(() => { (window as any).__toolFinished = true; });
  await expect(execution.getByRole("status")).toContainText("退出码 2");
  await expect(execution).toContainText("test diagnostic");
  await expect(execution.getByRole("button", { name: "执行", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.evaluate(() => { (window as any).__toolFinished = false; });
  await page.getByRole("button", { name: "测试命令", exact: true }).click();
  await expect(execution.getByRole("status")).toContainText("正在执行");
  await expect(execution.locator("pre").first()).toHaveText('"utility"');
  await execution.getByRole("button", { name: "终止当前进程", exact: true }).click();
  await expect(execution.getByRole("status")).toContainText("退出码 2");
  expect(await page.evaluate(() => (window as any).__toolExecutions)).toBe(2);
  await execution.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(execution).toHaveCount(0);
  await page.getByRole("button", { name: "添加工具", exact: true }).click();
  await config.getByRole("button", { name: "工具分组（分隔符）", exact: true }).click();
  await config.getByRole("button", { name: "删除工具", exact: true }).click();
  await config.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("separator", { name: "工具分组", exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("separator", { name: "工具分组", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "测试命令", exact: true })).toBeVisible();
});

test("独立父子授权按身份撤销，失败可重试，父目录仍可访问子目录", async ({ page }) => {
  await page.addInitScript(() => {
    let callback = 1;
    const roots = [{ id: "parent", name: "Parent" }, { id: "child", name: "Sub" }];
    let fail = true;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return callback++; }, unregisterCallback() {},
      async invoke(command: string, args: any) {
        if (command === "plugin:event|listen") return callback++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [...roots];
        if (command === "local_files_display_path") return args.rootId === "parent" ? "/Parent" : "/Parent/Sub";
        if (command === "local_files_list") return { nodes: args.rootId === "parent" && !args.node ? [{ id: "Sub", name: "Sub", directory: true, size: 0, modifiedMs: 1 }] : [{ id: args.node ? "Sub/leaf.c" : "leaf.c", name: "leaf.c", directory: false, size: 20, modifiedMs: 1 }], next: null };
        if (command === "local_files_remove") {
          if (fail) { fail = false; throw new Error("persistence unavailable"); }
          const at = roots.findIndex(root => root.id === args.rootId); if (at >= 0) roots.splice(at, 1);
          (window as any).__removedRoot = args.rootId; return;
        }
        throw new Error(command);
      },
    };
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true }), right = page.getByRole("region", { name: "右侧目录", exact: true });
  await left.getByRole("listbox", { name: "文件列表", exact: true }).getByRole("option", { name: /^Sub/ }).dblclick({ modifiers: ["ControlOrMeta"] });
  await expect(left.getByRole("option", { name: /^leaf.c/ })).toBeVisible();
  await chooseGrantedRoot(right, "Sub");
  await page.getByRole("button", { name: "管理授权目录", exact: true }).click();
  const manager = page.getByRole("dialog", { name: "管理授权目录", exact: true });
  await expect(manager).toContainText("/Parent/Sub");
  const child = manager.locator("article").filter({ has: page.getByText("/Parent/Sub", { exact: true }) });
  await child.getByRole("button", { name: "撤销授权", exact: true }).click();
  await child.getByRole("button", { name: "取消", exact: true }).click();
  expect(await page.evaluate(() => (window as any).__removedRoot)).toBeUndefined();
  await child.getByRole("button", { name: "撤销授权", exact: true }).click();
  await child.getByRole("button", { name: "确认撤销授权", exact: true }).click();
  await expect(manager.getByRole("alert")).toContainText("persistence unavailable");
  await expect(child).toBeVisible();
  await child.getByRole("button", { name: "确认撤销授权", exact: true }).click();
  await expect(child).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__removedRoot)).toBe("child");
  await page.keyboard.press("Escape");
  await expect(left.getByRole("option", { name: /^leaf.c/ })).toBeVisible();
  await expect(right.getByRole("navigation", { name: "目录路径" }).getByRole("button", { name: "Parent", exact: true })).toBeVisible();
  await right.getByRole("listbox", { name: "文件列表", exact: true }).getByRole("option", { name: /^Sub/ }).dblclick({ modifiers: ["ControlOrMeta"] });
  await expect(right.getByRole("option", { name: /^leaf.c/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("cross:nr:local-file-browser"))).not.toContain('"rootId":"child"');
});

async function openTabFixture(page: Page, testInfo: TestInfo) {
  const root = testInfo.outputPath("directory-tabs");
  await mkdir(join(root, "sub"), { recursive: true });
  await writeFile(join(root, "alpha.c"), "int alpha;\n");
  await writeFile(join(root, "sub", "guide.md"), "# Guide\n");
  await page.goto("/cross.html");
  await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(root);
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await expect(left.getByRole("option", { name: /^alpha.c/ })).toBeVisible();
  return left;
}

test("固定目录标签经提醒后可关闭最后一个，右键不选中文本", async ({ page }, testInfo) => {
  const left = await openTabFixture(page, testInfo);
  const tab = left.getByRole("tab").first();
  await tab.evaluate(element => { const range = document.createRange(); range.selectNodeContents(element); const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range); });
  await tab.click({ button: "right" });
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
  await page.getByRole("menuitem", { name: "固定标签", exact: true }).click();
  await tab.dblclick();
  const confirmation = page.getByRole("dialog", { name: "关闭固定目录标签", exact: true });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("button", { name: "取消", exact: true }).click();
  await expect(tab).toHaveAttribute("aria-description", "固定标签");
  await expect(tab).not.toContainText("◆");
  await tab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "关闭标签", exact: true }).click();
  await confirmation.getByRole("button", { name: "确认关闭", exact: true }).click();
  await expect(left.getByRole("tab")).toHaveCount(1);
  await expect(left.getByRole("tab")).toHaveText("目录");
  await expect(left.getByRole("navigation", { name: "目录路径" }).getByRole("button", { name: "未选择目录", exact: true })).toBeDisabled();
  await left.getByRole("button", { name: "恢复关闭的目录标签", exact: true }).click();
  await expect(left.getByRole("option", { name: /alpha.c/ })).toBeVisible();
});

test("目录标签可从右栏移动到左栏，并沿用原浏览历史", async ({ page }, testInfo) => {
  const left = await openTabFixture(page, testInfo);
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  await chooseGrantedRoot(right);
  await right.getByRole("option", { name: /^sub/ }).dblclick();
  await right.getByRole("tab", { name: "sub", exact: true }).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "目录标签菜单" });
  await expect(menu.getByRole("menuitem", { name: "向左移动标签", exact: true })).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "移动到另一侧", exact: true }).click();
  await expect(right.getByRole("tab", { name: "目录", exact: true })).toBeVisible();
  await expect(left.getByRole("tab", { name: "sub", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(left.getByRole("option", { name: /^guide.md/ })).toBeVisible();
  await left.getByRole("button", { name: "后退目录", exact: true }).click();
  await expect(left.getByRole("option", { name: /^alpha.c/ })).toBeVisible();
});

async function setupRoadmapFileBrowser(page: Page, entries: Record<string, string | null>, platform?: string) {
  await page.addInitScript(({ entries, platform }) => {
    if (platform) Object.defineProperty(navigator, "platform", { value: platform });
    const key = "cross:nr:local-file-browser";
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      version: 2, active: 0, ratio: .5,
      groups: ["from", "to"].map(node => ({ active: 0, tabs: [{ tabId: node, index: 0, history: [{ rootId: "root", node, selected: [], scrollTop: 0 }] }] })),
    }));
    const tree = { from: null, to: null, ...entries } as Record<string, string | null>;
    const transferred: string[] = [], listings: string[] = [];
    Object.assign(window, { __roadmapFiles: tree, __roadmapTransfers: transferred, __roadmapListings: listings });
    let sequence = 1;
    const callbacks = new Map<number, (event: unknown) => void>();
    const handlers = new Map<string, number>();
    Object.assign(window, { __roadmapEmit: (event: string, payload: unknown) => callbacks.get(handlers.get(event) ?? 0)?.({ event, payload }) });
    (window as any).__TAURI_INTERNALS__ = { metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback(callback: (event: unknown) => void) { callbacks.set(sequence, callback); return sequence++; }, unregisterCallback() {}, async invoke(command: string, args: any = {}) {
      if (command.startsWith("workbench_library_") && (window as any).__libraryCall) return (window as any).__libraryCall(command, args);
      if (command.startsWith("workbench_git_") && (window as any).__workbenchGitFixture) return (window as any).__workbenchGitFixture(command, args);
      if ((command.startsWith("workbench_remote_") || command.startsWith("workbench_transfer_")) && (window as any).__workbenchRemoteFixture) return (window as any).__workbenchRemoteFixture(command, args);
      if (command === "local_files_unwatch") return (window as any).__workbenchGitFixture?.(command, args);
      if (command === "plugin:event|listen") { handlers.set(args.event, args.handler); return sequence++; }
      if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
      if (command === "workbench_window_role") return "browser";
      if (command === "workbench_editor_presence") return { present: false, revision: 0 };
      if (command === "workbench_file_clipboard") return (window as any).__workbenchTestFileClipboard?.(args.request) ?? { revision: 0, contents: null, busy: false };
      if (command === "workbench_open_editor") { (window as any).__roadmapEditor = args; return; }
      if (command === "local_files_roots") return (window as any).__libraryBrowser?.empty ? [] : [{ id: "root", name: "Root" }];
      if (command === "local_files_display_path") return ["/fixture", args.node].filter(Boolean).join("/");
      if (command === "local_files_list") {
        listings.push(args.node);
        const nodes = Object.entries(tree).filter(([id]) => id.split("/").slice(0, -1).join("/") === args.node)
          .map(([id, source]) => ({ id, name: id.split("/").pop(), directory: source === null, size: source?.length ?? 0 }));
        return { nodes, next: null };
      }
      if (command === "local_files_stat" || command === "local_files_read") {
        if (!(args.node in tree)) throw new Error("NOT_FOUND");
        const source = tree[args.node] ?? "";
        return { source, revision: source, size: source.length, modifiedMs: 10, lineEnding: "lf", bom: false };
      }
      if (command === "local_files_transfer") {
        const result = [args.parent, args.name].filter(Boolean).join("/");
        if (result in tree) throw new Error("TARGET_EXISTS");
        if (!(args.node in tree)) throw new Error("NOT_FOUND");
        tree[result] = tree[args.node]; transferred.push(result);
        if (args.moving) delete tree[args.node];
        return { node: result };
      }
      throw new Error("Unexpected command: " + command);
    } };
  }, { entries, platform });
  await page.goto("/cross.html");
}

async function setupLibraryBrowser(page: Page, options: { empty?: boolean; count?: number; theme?: string } = {}) {
  await page.addInitScript(({ empty, count, theme }) => {
    if (theme) localStorage.setItem("cross:palette", theme);
    if (empty) localStorage.setItem("cross:nr:local-file-browser", "{}");
    const entry = (title: string, id: string, parentId: string | null = null) => ({
      title, id, parentId, size: 128, createdMs: 1, modifiedMs: 2, hasDraft: false,
    });
    const base = empty ? [] : [entry("工程", "p"), entry("会议记录", "a", "p"), entry("日程", "b", "p"), entry("笔记", "c")];
    const rows: typeof base = JSON.parse(sessionStorage.getItem("library") || "null") ??
      base.concat(Array.from({ length: count ?? 0 }, (_, i) => entry("文档 " + i, "n" + i)));
    const state = { rows, commands: [] as string[], opens: [] as string[], queries: [] as string[], rejectOpen: false, empty, oldReturned: false, imports: [] as unknown[], rejectImport: false };
    Object.assign(window, { __libraryBrowser: state, __libraryCall: async (name: string, args: any) => {
      state.commands.push(name);
      if (name === "workbench_library_list") return structuredClone(rows);
      if (name === "workbench_library_import") {
        if (state.rejectImport) throw new Error("卷空间不足");
        const ids: string[] = [];
        for (const item of args.documents) {
          const parent = item.parentIndex === null ? args.parentId : ids[item.parentIndex];
          const value = entry(item.title, String(rows.length), parent);
          ids.push(value.id);
          rows.push(value);
        }
        state.imports.push(args);
        return ids;
      }
      if (name === "workbench_library_search") {
        state.queries.push(args.query);
        if (args.query === "旧") { await new Promise(resolve => setTimeout(resolve, 700)); state.oldReturned = true; return ["c"]; }
        if (args.query === "正文匹配") return ["a"];
        return rows.filter(entry => entry.title.includes(args.query)).map(entry => entry.id);
      }
      if (name === "workbench_library_create") {
        const value = entry(args.title, String(rows.length), args.parentId);
        rows.push(value);
        sessionStorage.setItem("library", JSON.stringify(rows));
        return value;
      }
      if (name === "workbench_library_open") {
        state.opens.push(args.id);
        if (state.rejectOpen) throw new Error("编辑器标签已满");
        return;
      }
      throw new Error("Unexpected library operation " + name);
    } });
  }, options);
  await setupRoadmapFileBrowser(page, { "from/sub": null, "from/sub/text.md": "# disk", "to/keep.txt": "kept" });
}

test("Cross 文档库标签隔离目录命令、保留原历史并恢复固定和跨栏布局", async ({ page }, testInfo) => {
  await setupLibraryBrowser(page);
  const left = page.locator('[data-browser-side="0"]'), right = page.locator('[data-browser-side="1"]');
  await left.locator('[data-node-id="from/sub"]').dblclick();
  await left.locator('[data-node-id="from/sub/text.md"]').click();
  const show = left.getByRole("button", { name: "打开文档库" });
  expect(await page.evaluate(() => (window as any).__libraryBrowser.commands)).toEqual([]);
  await show.click();
  const tab = left.getByRole("tab", { name: "文档库" });
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(left.getByRole("treeitem")).toHaveCount(4);
  await expect(left.locator(".file-browser-list")).toHaveCount(0);
  await expect(right.locator('[data-node-id="to/keep.txt"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "复制到另一栏", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "快速预览", exact: true })).toBeDisabled();
  await show.click();
  await expect(tab).toHaveCount(1);
  await tab.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "粘贴到此目录" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "固定标签", exact: true }).click();
  await expect(tab).toHaveAccessibleDescription("固定标签");
  const geometry = async () => Promise.all([left, right].map(pane => pane.evaluate(element => [
    element.querySelector(".file-browser-tabs")!.getBoundingClientRect().top,
    element.querySelector(".file-browser-pane-status")!.getBoundingClientRect().top,
  ])));
  await expect.poll(async () => {
    const [a, b] = await geometry();
    return Math.max(...a.map((item, index) => Math.abs(item - b[index])));
  }).toBeLessThanOrEqual(1);
  await page.screenshot({ path: testInfo.outputPath("library.png") });
  await left.getByRole("tab", { name: "sub" }).click();
  await expect(left.locator('[data-node-id="from/sub/text.md"]')).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => page.evaluate(() => {
    const group = JSON.parse(localStorage.getItem("cross:nr:local-file-browser")!).groups[0];
    return group.tabs[1]?.pinned && group.tabs[0].history.map((value: any) => value.node);
  })).toEqual(["from", "from/sub"]);
  await tab.click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("cross:nr:local-file-browser")!).groups[0].active)).toBe(1);
  await page.reload();
  await expect(tab).toHaveAccessibleDescription("固定标签");
  await expect(left.getByRole("treeitem")).toHaveCount(4);
  await tab.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /固定目录/ })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "移动到另一侧" }).click();
  await expect(right.getByRole("tab", { name: "文档库" })).toHaveAttribute("aria-selected", "true");
  await expect(left.locator('[data-node-id="from/sub/text.md"]')).toBeVisible();
  await expect(right.getByRole("treeitem")).toHaveCount(4);
  await right.getByRole("tab", { name: "文档库" }).dblclick();
  await page.getByRole("button", { name: "确认关闭" }).click();
  await expect(right.locator('[data-node-id="to/keep.txt"]')).toBeVisible();
  await right.getByRole("button", { name: "恢复关闭的目录标签" }).click();
  await expect(right.getByRole("treeitem")).toHaveCount(4);
  await expect.poll(() => page.evaluate(() => (window as any).__libraryBrowser.commands)).toEqual(expect.arrayContaining(["workbench_library_list"]));
});

test("Cross 文档库搜索保留父级、丢弃迟到结果、键盘定位长树且更新草稿状态", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 860, height: 670 });
  await setupLibraryBrowser(page, { count: 1500, theme: "calm" });
  const left = page.locator('[data-browser-side="0"]');
  await left.getByRole("button", { name: "打开文档库" }).click();
  const tree = left.getByRole("tree", { name: "文档树" });
  const query = left.getByRole("searchbox", { name: "搜索文档库" });
  await tree.getByRole("button", { name: "折叠 工程" }).click();
  await expect(tree.getByRole("treeitem", { name: "会议记录" })).toHaveCount(0);
  await tree.press("End");
  await expect(tree.getByRole("treeitem", { name: "文档 1499" })).toBeInViewport();
  expect(await tree.getByRole("treeitem").count()).toBeLessThan(60);
  await tree.press("Enter");
  await expect.poll(() => page.evaluate(() => (window as any).__libraryBrowser.opens)).toEqual(["n1499"]);
  await query.fill("旧");
  await expect.poll(() => page.evaluate(() => (window as any).__libraryBrowser.queries)).toContain("旧");
  await query.fill("正文匹配");
  await expect(tree.getByRole("treeitem")).toHaveCount(2);
  await expect(tree.getByRole("treeitem", { name: "工程" })).toHaveAttribute("aria-expanded", "true");
  const child = tree.getByRole("treeitem", { name: "会议记录" });
  await expect(child).toHaveAttribute("aria-level", "2");
  await expect.poll(() => page.evaluate(() => (window as any).__libraryBrowser.oldReturned)).toBe(true);
  await expect(child).toHaveAttribute("aria-selected", "true");
  await child.dblclick();
  await expect.poll(() => page.evaluate(() => (window as any).__libraryBrowser.opens)).toEqual(["n1499","a"]);
  await page.evaluate(() => {
    (window as any).__libraryBrowser.rows[1].hasDraft = true;
    (window as any).__roadmapEmit("workbench:library-changed", null);
  });
  await expect(child).toHaveAccessibleDescription("有恢复草稿");
  await page.screenshot({ path: testInfo.outputPath("library-calm.png") });
  await query.clear();
  await tree.press("Home");
  await expect(tree.getByRole("button", { name: "展开 工程" })).toBeVisible();
  await expect(tree.getByRole("treeitem", { name: "会议记录" })).toHaveCount(0);
  await tree.press("ArrowRight");
  await tree.press("ArrowRight");
  await expect(child).toHaveAttribute("aria-selected", "true");
  await tree.press("Tab");
  await expect(page.locator('[data-browser-side="1"] .file-browser-list')).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(tree).toBeFocused();
  await expect(left.locator(".cross-library-tools")).toBeVisible();
  expect(await left.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

test("Cross 文档库无磁盘授权也能建档和创建子文档，打开失败不重复创建", async ({ page }, testInfo) => {
  await setupLibraryBrowser(page, { empty: true, theme: "dark" });
  const left = page.locator('[data-browser-side="0"]');
  await left.getByRole("button", { name: "打开文档库" }).click();
  await left.getByRole("button", { name: "创建第一篇文档" }).click();
  const title = page.getByRole("textbox", { name: "标题", exact: true });
  await expect(title).toBeFocused();
  await title.fill("  读书笔记  ");
  await title.press("Enter");
  const parent = left.getByRole("treeitem", { name: "读书笔记" });
  await expect(parent).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => { (window as any).__libraryBrowser.rejectOpen = true; });
  await left.getByRole("button", { name: "新建子文档" }).click();
  await title.fill("第一章");
  await page.screenshot({ path: testInfo.outputPath("library-create-dark.png") });
  await page.getByRole("button", { name: "创建并打开" }).click();
  await expect(left.getByRole("alert")).toContainText("编辑器标签已满");
  const child = left.getByRole("treeitem", { name: "第一章" });
  await expect(child).toHaveAttribute("aria-level", "2");
  await expect(child).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => { (window as any).__libraryBrowser.rejectOpen = false; });
  await child.dblclick();
  await expect(left.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__libraryBrowser.opens)).toEqual(["0", "1", "1"]);
  expect(await page.evaluate(() => (window as any).__libraryBrowser.rows)).toHaveLength(2);
  expect(await page.evaluate(() => (window as any).__roadmapListings)).toEqual([]);
});

const libraryImportBackup = {
  version: 1, config: { secret: "not copied" }, notes: [
    { id: "old-A", title: "原稿", storagePath: "中文/参考", content: { ops: [], metadata: { markdownSource: "# 标题\n\n*  原样保留\n\n![图](https://example.invalid/preview.jpg)\n" } } },
    { id: "old-B", title: "富文本", storage_path: "中文/参考", content: JSON.stringify({ ops: [{ insert: "粗体", attributes: { bold: true } }, { insert: "\n" }] }) },
    { id: "old-C", title: "不要导入", storagePath: "其它", content: { ops: [{ insert: "跳过这一篇" }] } },
    { id: "old-D", title: "已删", deleted_at: "2026-01-01", content: { ops: [{ insert: "已删" }] } },
  ],
};
function backupFile(json = JSON.stringify(libraryImportBackup)) {
  return { name: "nine-rings-backup.json", mimeType: "application/json", buffer: Buffer.from(json) };
}

test("Cross 文档库导入前核对正文和目录，仅写勾选项及上级，支持同名副本", async ({ page }, testInfo) => {
  let resources = 0;
  page.on("request", request => { if (request.url().includes("example.invalid")) resources++; });
  await setupLibraryBrowser(page, { theme: "calm" });
  const left = page.locator('[data-browser-side="0"]');
  await left.getByRole("button", { name: "打开文档库" }).click();
  await left.getByRole("treeitem", { name: "日程" }).click();
  const open = left.getByRole("button", { name: "导入 Nine Rings 文档" });
  const dialog = page.getByRole("dialog", { name: "导入 Nine Rings 文档" });
  const preview = dialog.locator("pre");
  const write = dialog.getByRole("button", { name: "导入所选文档" });
  const input = dialog.getByLabel("选择 Nine Rings JSON 备份");
  const imported = () => page.evaluate(() => (window as any).__libraryBrowser.imports);
  await open.click();
  await input.setInputFiles(backupFile());
  const parent = dialog.getByRole("checkbox", { name: "选择 中文", exact: true });
  await expect(parent).toBeVisible();
  await expect(write).toBeDisabled();
  await expect(dialog).toContainText("回收站 1 篇");
  await expect(dialog.getByText("已删")).toHaveCount(0);
  expect(await preview.textContent()).toEqual("# 标题\n\n*  原样保留\n\n![图](https://example.invalid/preview.jpg)\n");
  expect(await imported()).toEqual([]);
  await parent.check();
  await expect(dialog).toContainText("已选 2 / 3 篇，另建 2 个上级文档");
  await dialog.getByRole("treeitem", { name: "富文本", exact: true }).click();
  await expect(preview).toHaveText("**粗体**");
  await dialog.getByRole("tree").press("Space");
  expect(await parent.evaluate(el => (el as HTMLInputElement).indeterminate)).toBe(true);
  await dialog.getByRole("tree").press("Space");
  await dialog.getByRole("combobox", { name: "导入位置" }).selectOption("child");
  await page.screenshot({ path: testInfo.outputPath("library-import.png") });
  await write.click();
  await expect(dialog).toHaveCount(0);
  await expect(left.getByRole("treeitem", { name: "原稿" })).toHaveAttribute("aria-level", "5");
  await expect(left.getByRole("treeitem", { name: "原稿" })).toHaveAttribute("aria-selected", "true");
  expect(await imported()).toEqual([{ parentId: "b", documents: [
    { title: "中文", parentIndex: null, source: "" }, { title: "参考", parentIndex: 0, source: "" },
    { title: "原稿", parentIndex: 1, source: "# 标题\n\n*  原样保留\n\n![图](https://example.invalid/preview.jpg)\n" },
    { title: "富文本", parentIndex: 1, source: "**粗体**" },
  ] }]);
  expect(await page.evaluate(() => (window as any).__libraryBrowser.opens)).toEqual([]);
  await open.click();
  await input.setInputFiles(backupFile());
  await dialog.getByRole("checkbox", { name: "选择 原稿" }).check();
  await write.click();
  await expect(left.getByRole("treeitem", { name: "原稿" })).toHaveCount(2);
  expect(resources).toBe(0);
});

test("Cross 文档库拒绝残缺备份、可取消导入，写入失败时保留选择并重试", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 650, height: 620 });
  await setupLibraryBrowser(page, { theme: "dark", empty: true });
  const left = page.locator('[data-browser-side="0"]');
  await left.getByRole("button", { name: "打开文档库" }).click();
  const open = left.getByRole("button", { name: "导入 Nine Rings 文档" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "导入 Nine Rings 文档" });
  const input = dialog.getByLabel("选择 Nine Rings JSON 备份");
  const write = dialog.getByRole("button", { name: "导入所选文档" });
  await input.setInputFiles(backupFile("{private"));
  await expect(dialog.getByRole("alert")).toContainText("无法解析 JSON");
  await expect(dialog).not.toContainText("private");
  await expect(write).toBeDisabled();
  await input.setInputFiles(backupFile());
  await dialog.getByRole("button", { name: "全选", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__libraryBrowser.imports)).toEqual([]);
  await open.click();
  await input.setInputFiles(backupFile());
  await dialog.getByRole("button", { name: "全选", exact: true }).click();
  await page.evaluate(() => { (window as any).__libraryBrowser.rejectImport = true; });
  await write.click();
  await expect(dialog.getByRole("alert")).toContainText("卷空间不足");
  await expect(dialog).toContainText("已选 3 / 3 篇");
  expect(await page.evaluate(() => (window as any).__libraryBrowser.rows)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("library-import-retry.png") });
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.evaluate(() => { (window as any).__libraryBrowser.rejectImport = false; });
  await write.click();
  await expect(dialog).toHaveCount(0);
  await expect(left.getByRole("treeitem")).toHaveCount(6);
  expect(await page.evaluate(() => (window as any).__libraryBrowser.imports)).toHaveLength(1);
});

test("Cross 文档库长正文分段核对，工作线程不可用时也能写入完整源码", async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.Worker;
    window.Worker = class extends original {
      constructor(url: string | URL, options?: WorkerOptions) {
        if (String(url).includes("backup-preview")) throw new Error("No worker");
        super(url, options);
      }
    };
  });
  await setupLibraryBrowser(page, { empty: true });
  const left = page.locator('[data-browser-side="0"]');
  await left.getByRole("button", { name: "打开文档库" }).click();
  await left.getByRole("button", { name: "导入 Nine Rings 文档" }).click();
  const dialog = page.getByRole("dialog", { name: "导入 Nine Rings 文档" });
  const source = "x".repeat(32767) + "😀结尾";
  const backup = { notes: [{ title: "长文", id: "long", content: { ops: [], metadata: { markdownSource: source } } }] };
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), dialog.getByRole("button", { name: "选择备份" }).click()]);
  await picker.setFiles(backupFile(JSON.stringify(backup)));
  await dialog.getByRole("checkbox", { name: "选择 长文" }).check();
  const pre = dialog.locator("pre");
  expect(await pre.textContent()).toBe("x".repeat(32767));
  await dialog.getByRole("button", { name: "下一段" }).click();
  await expect(pre).toHaveText("😀结尾");
  await dialog.getByRole("button", { name: "上一段" }).click();
  await dialog.getByRole("button", { name: "导入所选文档" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__libraryBrowser.imports[0].documents[0].source)).toBe(source);
});

test("Cross 窄栏保留常用工具、当前路径与文件名，复制确认显示实际目标", async ({ page }) => {
  await page.setViewportSize({ width: 860, height: 690 });
  const folder = "from/documents/long-release-archive/2026-12-03";
  const file = `${folder}/release-notes.md`;
  await setupRoadmapFileBrowser(page, {
    "from/documents": null, "from/documents/long-release-archive": null, [folder]: null, [file]: "# Release notes\n\nText",
  });
  const toolbar = page.getByRole("toolbar", { name: "双栏文件操作" });
  const moreTools = toolbar.getByRole("button", { name: "更多工具", exact: true });
  const copy = toolbar.getByRole("button", { name: "复制到另一栏", exact: true });
  await expect(copy).toHaveAccessibleDescription("请先选择文件或目录");
  await expect(toolbar.getByRole("button", { name: "用户手册", exact: true })).toHaveCount(0);
  await moreTools.click();
  await expect(toolbar.getByRole("button", { name: "用户手册", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(moreTools).toHaveAttribute("aria-expanded", "false");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  for (const node of ["from/documents", "from/documents/long-release-archive", folder]) {
    await left.locator(`[data-node-id="${node}"]`).dblclick();
  }
  const path = left.getByRole("navigation", { name: "目录路径" });
  const current = path.getByRole("button", { name: "2026-12-03" });
  await expect(current).toHaveAttribute("aria-current", "location");
  await expect.poll(async () => (await current.boundingBox())!.x + (await current.boundingBox())!.width).toBeLessThanOrEqual((await path.boundingBox())!.x + (await path.boundingBox())!.width);
  await path.getByRole("button", { name: "中间路径" }).click();
  await expect(page.getByRole("menuitem", { name: "documents", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await left.locator(`[data-node-id="${file}"]`).click();
  const header = left.locator('[data-browser-header="name"]');
  expect((await header.boundingBox())!.width).toBeGreaterThan(180);
  await toolbar.getByRole("button", { name: "快速预览", exact: true }).click();
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  await expect(preview).toContainText("跟随左栏");
  const filename = preview.locator(".file-browser-preview-title > span");
  await expect(filename).toContainText("release-notes.md");
  expect(await filename.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await copy.click();
  const transfer = page.getByRole("dialog", { name: /复制/ });
  await expect(transfer).toContainText("/fixture/to");
  await expect(transfer).toContainText(`/fixture/${folder}`);
  await transfer.getByRole("button", { name: "取消", exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(moreTools).toHaveCount(0);
  await expect(toolbar.getByRole("button", { name: "用户手册", exact: true })).toBeInViewport();
});

test("Cross 底栏按选中内容精简计数，悬停保留完整统计", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/folder": null, "from/empty.txt": "", "from/size.txt": "x".repeat(2048) });
  const pane = page.getByRole("region", { name: "左侧目录", exact: true });
  const count = pane.locator(".file-browser-status-count");
  await expect(count).toHaveText("3 项");
  await count.hover();
  await expect(page.getByRole("tooltip")).toContainText("3 项 · 1 目录 / 2 文件");
  const folder = pane.getByRole("option", { name: /^folder/ });
  const empty = pane.getByRole("option", { name: /^empty\.txt/ });
  const sized = pane.getByRole("option", { name: /^size\.txt/ });
  await empty.click();
  await expect(count).toHaveText("选中 1 项 · 0 B");
  await folder.click();
  await expect(count).toHaveText("选中 1 项");
  await sized.click({ modifiers: ["ControlOrMeta"] });
  await expect(count).toHaveText("选中 2 项 · 已统计 2.0 KB");
  await count.hover();
  await expect(page.getByRole("tooltip")).toContainText("2048 B");
  await expect(page.getByRole("tooltip")).toContainText("1 个目录的大小单独显示");
  await pane.getByRole("button", { name: "过滤名称", exact: true }).click();
  await pane.getByRole("searchbox", { name: "过滤文件名称" }).fill("size");
  await expect(pane.getByText("过滤：size", { exact: true })).toBeVisible();
  await expect(pane.getByRole("button", { name: "清除名称过滤", exact: true })).toBeVisible();
});

test("Cross 目录同步先核验再更新，复查保留目标独有文件并跳过同内容", async ({ page }) => {
  const revision = (text: string) => ({ size: text.length, stamp: text, digest: createHash("sha256").update(text).digest("hex") });
  const file = (text: string) => ({ kind: "file", revision: revision(text) });
  const input = { common: file("same"), change: file("NEW"), sub: { kind: "directory", identity: "child" }, "sub/new": file("new") };
  const output: Record<string, any> = { common: file("same"), change: file("OLD"), extra: file("extra") };
  const writes: string[] = [];
  await page.exposeFunction("__workbenchRemoteFixture", (command, args) => {
    if (command === "workbench_remote_roots") return [];
    if (command === "workbench_transfer_scan") return {
      identity: args.directory.node, entries: args.directory.node === "from" ? input : output,
    };
    expect(args.target.node).toMatch(/^to\//);
    const key = args.target.node.slice(3);
    if (command === "workbench_transfer_mkdir") {
      expect(args.parent).toBe("to");
      output[key] = { kind: "directory", identity: "created" };
      writes.push(key);
      return "created";
    }
    if (command === "workbench_transfer_copy") {
      const entry = input[key as "change" | "sub/new"];
      expect(args.plan.target.file).toEqual(output[key]?.revision ?? null);
      expect(args.plan.target.parent).toBe(key === "change" ? "to" : "created");
      writes.push(key);
      output[key] = entry;
      return { parent: args.plan.target.parent, file: entry.revision };
    }
    throw new Error("Unexpected transfer IPC " + command);
  });
  await setupRoadmapFileBrowser(page, { "from/change": "NEW", "to/change": "OLD" });
  await page.getByRole("button", { name: "比较目录", exact: true }).click();
  const compare = page.getByRole("dialog", { name: "目录比较" });
  await compare.getByRole("button", { name: "目录同步…" }).click();
  const scan = compare.getByRole("button", { name: "扫描差异" });
  await scan.click();
  await expect(compare.getByRole("status")).toContainText("待更新 3 项 · 相同 1 项 · 保留 1 项");
  await compare.getByRole("checkbox", { name: /^sub 新建目录/ }).uncheck();
  await expect(compare.getByRole("checkbox", { name: /^sub\/new/ })).not.toBeChecked();
  await compare.getByRole("checkbox", { name: /^sub\/new/ }).check();
  await expect(compare.getByRole("checkbox", { name: /^sub 新建目录/ })).toBeChecked();
  expect(writes).toEqual([]);
  await compare.getByRole("button", { name: "确认更新并入队" }).click();
  const queue = page.getByRole("dialog", { name: "文件操作队列" });
  await expect(queue).toContainText("复查完成 · 待更新 0 项");
  expect(writes).toEqual(["change", "sub", "sub/new"]);
  expect(output.extra).toEqual(file("extra"));
  expect(output.change).toEqual(file("NEW"));
});

test("Cross 目录同步镜像单独确认目标独有项，按子项顺序移走并显示恢复路径", async ({ page }) => {
  const entries: Record<string, unknown> = {
    archive: { kind: "directory", identity: "older" },
    "archive/old": { kind: "file", revision: { size: 1, stamp: "old", digest: "e".repeat(64) } },
    link: { kind: "excluded" },
  };
  const moved: string[] = [];
  await page.exposeFunction("__workbenchRemoteFixture", (command, args) => {
    if (command === "workbench_remote_roots") return [];
    if (command === "workbench_transfer_scan") return {
      identity: args.directory.node, entries: args.directory.node === "from" ? {} : entries,
    };
    expect(command).toBe("workbench_transfer_retire");
    expect(args.identity).toBe("from");
    const key = args.request.relative;
    expect(args.request.expected).toEqual(entries[key]);
    expect(args.request.parent).toBe(key === "archive" ? "to" : "older");
    expect(args.source.node).toBe("from");
    expect(args.target.node).toBe("to/" + key);
    moved.push(key);
    delete entries[key];
    return "to/.cross-recovery-1b2066d1-6505-4e7c-9d6b-76845c22cfe4/" + key;
  });
  await setupRoadmapFileBrowser(page, { "to/archive": null, "to/archive/old": "x" });
  await page.getByRole("button", { name: "比较目录", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "目录比较" });
  await dialog.getByRole("button", { name: "目录同步…" }).click();
  await dialog.getByRole("combobox", { name: "同步方式" }).selectOption("mirror");
  await dialog.getByRole("button", { name: "扫描差异" }).click();
  const files = dialog.getByRole("region", { name: "移除清单" });
  const folder = files.getByRole("checkbox", { name: /^archive 移除/ });
  const child = files.getByRole("checkbox", { name: /^archive\/old / });
  const submit = dialog.getByRole("button", { name: "确认镜像并入队" });
  await expect(folder).not.toBeChecked();
  await expect(submit).toBeDisabled();
  await folder.check();
  await expect(child).toBeChecked();
  const confirm = dialog.getByRole("checkbox", { name: "确认从右侧移除上述 2 项" });
  await confirm.check();
  await child.uncheck();
  await expect(folder).not.toBeChecked();
  await folder.check();
  await expect(confirm).not.toBeChecked();
  await expect(submit).toBeDisabled();
  for (const [width, palette] of [[1200,"light"],[390,"calm"]] as const) {
    await page.setViewportSize({ width, height: 690 });
    await displayWorkbenchPalette(page, palette);
    expect(await files.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  }
  await confirm.check();
  expect(moved).toEqual([]);
  await submit.click();
  const queue = page.getByRole("dialog", { name: "文件操作队列" });
  await expect(queue).toContainText("复查完成 · 待更新 0 项");
  await expect(queue).toContainText("to/.cross-recovery-");
  expect(moved).toEqual(["archive/old", "archive"]);
  expect(entries.link).toBeDefined();
});

test("Cross 目录同步跨重启使用共同基线，按路径选择冲突版本并复查双向结果", async ({ page }) => {
  const file = (stamp: string) => ({ kind: "file", revision: { stamp, size: 1, digest: stamp.repeat(64) } });
  const tree: Record<string, Record<string, ReturnType<typeof file>>> = {
    from: { base: file("a"), gone: file("b"), edit: file("a") },
    to: { base: file("a"), gone: file("b"), edit: file("a") },
  };
  const writes: string[] = [];
  await page.exposeFunction("__workbenchRemoteFixture", (command, args) => {
    if (command === "workbench_remote_roots") return [];
    if (command === "workbench_transfer_scan") return { identity: args.directory.node, entries: tree[args.directory.node] };
    if (command === "workbench_transfer_copy") {
      const [from,key] = args.source.node.split("/");
      const [to] = args.target.node.split("/");
      expect(args.plan.source.file).toEqual(tree[from][key].revision);
      expect(args.plan.target.file).toEqual(tree[to][key]?.revision ?? null);
      tree[to][key] = tree[from][key];
      writes.push(to + "/" + key);
      return { parent: to, file: tree[to][key].revision };
    }
    throw new Error("Unexpected IPC " + command);
  });
  await setupRoadmapFileBrowser(page, { "from/base": "a", "to/base": "a" });
  const dialog = page.getByRole("dialog", { name: "目录比较" });
  const review = async () => {
    await page.getByRole("button", { name: "比较目录", exact: true }).click();
    await dialog.getByRole("button", { name: "目录同步…" }).click();
    await dialog.getByRole("combobox", { name: "同步方式" }).selectOption("both");
    await dialog.getByRole("button", { name: "扫描差异" }).click();
  };
  await review();
  await expect(dialog).toContainText("首次配对");
  await dialog.getByRole("button", { name: "只记录一致项" }).click();
  await expect(dialog).toContainText("已记录两侧一致的路径");
  tree.from.base = file("f");
  tree.from.edit = file("b");
  tree.to.edit = file("c");
  delete tree.from.gone;
  tree.to.gone = file("d");
  await page.reload();
  await review();
  await expect(dialog).toContainText("已记录 3 条共同路径");
  await expect(dialog).toContainText("一侧删除，另一侧有修改");
  const edit = dialog.getByRole("combobox", { name: "处理冲突 edit" });
  await expect(edit).toHaveValue("");
  await edit.selectOption("1");
  await dialog.getByRole("combobox", { name: "处理冲突 gone" }).selectOption("0");
  await expect(dialog.getByRole("checkbox", { name: /^gone 移除/ })).not.toBeChecked();
  await dialog.getByRole("combobox", { name: "处理冲突 gone" }).selectOption("1");
  await expect(dialog.getByRole("region", { name: "移除清单" })).toHaveCount(0);
  await expect(dialog).toContainText("已选 3 项");
  expect(writes).toEqual([]);
  await dialog.getByRole("button", { name: "确认双向同步并入队" }).click();
  const queue = page.getByRole("dialog", { name: "文件操作队列" });
  await expect(queue).toContainText("复查完成 · 待更新 0 项");
  await expect(queue).toContainText("右 → 左");
  await expect(queue).toContainText("左 → 右");
  expect(writes).toEqual(["to/base","from/edit","from/gone"]);
  expect(tree.from).toEqual(tree.to);
  expect(tree.to.edit).toEqual(file("c"));
});

test("Cross SSH 比较计划双向传输普通文件，跳过同名冲突，确认前不写入", async ({ page }) => {
  const profile = { id: `workbench-remote-${"b".repeat(64)}`, host: "fixture", directory: "/export", readOnly: false };
  const writes: string[] = [];
  let connected = false;
  const remote = new Set(["both", "remote.bin"]);
  await page.exposeFunction("__workbenchRemoteFixture", (command, args) => {
    if (command === "workbench_remote_roots") return connected ? [profile] : [];
    if (command === "workbench_remote_connect") { connected = true; return profile; }
    if (command === "workbench_remote_request") {
      if (args.request.action === "list") return { nodes: [...remote].map(name => ({ id: name, name, size: 3, directory: false })), next: null };
      if (args.request.action === "stat") return { size: 3, modifiedMs: 1 };
    }
    const file = { digest: "a".repeat(64), stamp: "1", size: 3 };
    if (command === "workbench_transfer_review") return { source: { parent: "s", file }, target: { parent: "t", file: null } };
    if (command === "workbench_transfer_copy") {
      expect(args.plan.target.file).toBeNull();
      expect(args.plan.source.file).toEqual(file);
      writes.push(`${args.source.node} → ${args.target.node}`);
      if (args.target.rootId === profile.id) remote.add(args.target.node);
      return { parent: "t", file };
    }
    throw new Error("Unexpected transfer IPC " + command);
  });
  await setupRoadmapFileBrowser(page, { "from/local.bin": "abc", "from/both": "abc" });
  await page.getByRole("button", { name: "远程连接", exact: true }).click();
  const connect = page.getByRole("dialog", { name: "远程连接" });
  await connect.getByRole("textbox", { name: "SSH 主机名" }).fill(profile.host);
  await connect.getByRole("button", { name: "连接", exact: true }).click();
  await expect(connect).toHaveCount(0);
  for (const [side, file] of ["local.bin", "remote.bin"].entries()) {
    if (side) await displayWorkbenchPalette(page, "yugen");
    await page.getByRole("button", { name: "比较目录", exact: true }).click();
    const compare = page.getByRole("dialog", { name: "目录比较" });
    await expect(compare.getByRole("status")).toContainText("完成");
    await compare.getByLabel("复制方向").selectOption(String(side));
    for (const name of [file, "both"]) await compare.getByRole("checkbox", { name: "选中差异 " + name }).check();
    await compare.getByRole("button", { name: "预览复制计划" }).click();
    await expect(compare.getByRole("status")).toContainText("计划复制 1 项");
    await expect(compare.getByText(/冲突 · 目标已有同名项/)).toBeVisible();
    expect(writes).toHaveLength(side);
    await compare.getByRole("button", { name: "确认加入队列" }).click();
    const queue = page.getByRole("dialog", { name: "文件操作队列" });
    await expect(queue.getByRole("article").last()).toContainText("成功 1 项");
    await queue.getByRole("button", { name: "收起操作队列" }).click();
  }
  expect(writes).toEqual(["from/local.bin → local.bin", "remote.bin → from/remote.bin"]);
  expect(await page.evaluate(() => (window as any).__roadmapTransfers)).toEqual([]);
});

test("Cross SSH 目录和同名本地文件共存，Editor 同窗显示并保存远程文件", async ({ page, context }) => {
  const profile = { id: `workbench-remote-${"a".repeat(64)}`, host: "loopback", directory: "/export/project", readOnly: false };
  const localContents = "local notes";
  let remoteContents = "remote notes";
  let connected = false;
  let remoteOffline = false;
  let loseSaveReceipt = false;
  const digest = (source: string) => createHash("sha256").update(source, "utf8").digest("hex");
  const writes: Array<{ node: string; revision: string }> = [];
  const node = { id: "notes.txt", name: "notes.txt", size: remoteContents.length, directory: false };
  const remoteHead = "c".repeat(40);
  let indexWrites = false;
  let staged = false;
  let indexWriteAttempts = 0;
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (command === "workbench_git_request") return null;
    if (args?.location?.rootId !== profile.id) return null;
    if (command === "workbench_git_repository") return {
      key: profile.directory, name: "project", repoNode: "", scopePath: args.location.node, directory: !args.location.node, indexWrites,
    };
    if (command === "workbench_git_watch") return false;
    if (args.query?.kind === "status") return { kind: "status", value: { branch: "remote-main", head: remoteHead, ahead: 0, behind: 0,
      changes: [{ path: node.id, oldPath: null, index: staged ? "M" : ".", working: staged ? "." : "M", addressable: true, conflict: false }] } };
    if (args.query?.kind === "diff") return { kind: "diff", value: { patch: "@@ -1 +1 @@\n-local base\n+remote Git patch\n", text: null } };
    if (command === "workbench_git_prepare") return { revision: staged ? "staged" : "working", head: remoteHead, changes: [] };
    if (command === "workbench_git_write") {
      indexWriteAttempts++;
      expect(args.action).toEqual({ kind: staged ? "unstage" : "stage", path: node.id, oldPath: null });
      expect(args.expected).toBe(staged ? "staged" : "working");
      staged = !staged;
      if (staged) throw new Error("SSH_INDEX_WRITE_UNKNOWN: The SSH connection closed before confirming the index update.");
      return {};
    }
    throw new Error(`Unexpected remote Git operation ${command}`);
  });
  await context.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await context.exposeFunction("__workbenchRemoteFixture", (command, args) => {
    if (command === "workbench_remote_roots") return connected ? [profile] : [];
    if (command === "workbench_remote_connect") {
      if (args.host !== profile.host) throw new Error("Host key verification failed");
      connected = true;
      return profile;
    }
    expect(args.rootId).toBe(profile.id);
    const { action, source, revision } = args.request;
    if (remoteOffline) throw new Error("远程主机暂不可用");
    if (action === "list") return { nodes: [{ ...node, size: remoteContents.length }], next: null };
    if (action === "details") return { ...node, path: `${profile.directory}/${node.id}`, readonly: false };
    if (action === "write") {
      expect(revision).toBe(digest(remoteContents));
      writes.push({ node: args.request.node, revision });
      remoteContents = source;
      if (loseSaveReceipt) throw new Error("REMOTE_WRITE_UNKNOWN: The connection closed");
    } else if (!["stat", "read"].includes(action)) throw new Error(`Unexpected remote action ${action}`);
    return { source: remoteContents, revision: digest(remoteContents), size: remoteContents.length, modifiedMs: 5, bom: false, lineEnding: "lf" };
  });
  await setupRoadmapFileBrowser(page, { "from/notes.txt": localContents });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  const connect = page.getByRole("button", { name: "远程连接", exact: true });
  await connect.click();
  const dialog = page.getByRole("dialog", { name: "远程连接", exact: true });
  await dialog.getByRole("textbox", { name: "SSH 主机名" }).fill("invalid");
  await dialog.getByRole("button", { name: "连接", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Host key verification failed");
  await dialog.getByRole("textbox", { name: "SSH 主机名" }).fill(profile.host);
  await dialog.getByRole("button", { name: "连接", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const remoteTab = right.getByRole("tab", { name: "loopback · project" });
  await expect(remoteTab).toHaveAttribute("aria-description", "SSH · loopback");
  await expect(left.getByRole("option", { name: /^notes\.txt/ })).toBeVisible();
  await expect(right).toHaveAttribute("data-remote", "loopback");
  await right.getByRole("button", { name: "Git Review", exact: true }).click();
  const gitReview = page.getByRole("region", { name: "Git Review", exact: true });
  await gitReview.getByRole("button", { name: "Modified: notes.txt", exact: true }).click();
  await expect(gitReview.getByRole("region", { name: "Git Patch" })).toContainText("remote Git patch");
  await expect(gitReview.getByRole("button", { name: "Stage File", exact: true })).toHaveCount(0);
  await gitReview.getByRole("button", { name: "Close Git Review", exact: true }).click();
  await displayWorkbenchPalette(page, "yugen");
  await expect(remoteTab.locator("svg")).toBeVisible();
  await right.getByRole("option", { name: /^notes\.txt/ }).dblclick();
  await expect.poll(() => page.evaluate(() => (window as any).__roadmapEditor)).toMatchObject({ rootId: profile.id, node: node.id });
  await page.reload();
  await expect(remoteTab).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "比较目录", exact: true }).click();
  const comparison = page.getByRole("dialog", { name: "目录比较", exact: true });
  await expect(comparison.getByRole("status")).toContainText("完成");
  await comparison.getByRole("button", { name: "查看差异 notes.txt", exact: true }).click();
  await expect(comparison.getByRole("region", { name: "双文件差异" })).toContainText(localContents);
  await expect(comparison.getByRole("region", { name: "双文件差异" })).toContainText(remoteContents);
  await comparison.getByRole("button", { name: "关闭目录比较", exact: true }).click();

  const editor = await context.newPage();
  await setupIndependentEditor(editor, { "notes.txt": localContents }, "notes.txt", {}, false, 50);
  await editor.evaluate(({ profile, node }) => {
    const fixture = (window as any).__editorFixture;
    const id = `${profile.id}:${node.id}`;
    fixture.state.files.push({ id, file: { rootId: profile.id, rootName: profile.host, node, remoteHost: profile.host,
      remotePath: `${profile.host}:${profile.directory}/${node.id}` } });
    fixture.state.current = id;
    fixture.state.revision++;
    (window as any).__editorEmit("workbench:editor-changed");
  }, { profile, node });
  const editorTabs = editor.getByRole("tablist", { name: "编辑文件标签" });
  const remoteEditorTab = editorTabs.locator("[data-remote]").getByRole("tab");
  await expect(remoteEditorTab).toHaveAttribute("aria-selected", "true");
  const editorSource = editor.locator(".cm-content:visible");
  await expect(editorSource).toHaveText(remoteContents);
  await editor.getByRole("button", { name: "Git Review", exact: true }).click();
  const remoteReview = editor.getByRole("region", { name: "Git Review", exact: true });
  await expect(remoteReview.getByRole("region", { name: "Git Patch" })).toContainText("remote Git patch");
  await expect(remoteReview.getByRole("button", { name: "Branches", exact: true })).toHaveCount(0);
  await expect(remoteReview.getByRole("button", { name: "Stage File", exact: true })).toHaveCount(0);
  indexWrites = true;
  await remoteReview.getByRole("button", { name: "Refresh Git", exact: true }).click();
  await remoteReview.getByRole("button", { name: "Stage File", exact: true }).click();
  const stageDialog = editor.getByRole("dialog", { name: "Stage File", exact: true });
  await stageDialog.getByRole("button", { name: "Stage File", exact: true }).click();
  await expect(stageDialog.getByRole("alert")).toContainText("The SSH connection closed before confirming the index update.");
  await stageDialog.getByRole("button", { name: "Refresh Index", exact: true }).click();
  expect(indexWriteAttempts).toBe(1);
  await remoteReview.getByRole("button", { name: "Unstage File", exact: true }).click();
  const unstageDialog = editor.getByRole("dialog", { name: "Unstage File", exact: true });
  await unstageDialog.getByRole("button", { name: "Unstage File", exact: true }).click();
  await expect(unstageDialog).toHaveCount(0);
  await expect(remoteReview.getByRole("button", { name: "Stage File", exact: true })).toBeVisible();
  expect(indexWriteAttempts).toBe(2);
  await remoteReview.getByRole("button", { name: "Close Git Review", exact: true }).click();
  await editor.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = editor.getByRole("complementary", { name: "文件树" });
  await expect(tree.locator("[data-remote]").filter({ hasText: "notes.txt" })).toBeVisible();
  await editor.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(editorSource, "updated via Editor");
  const save = editor.getByRole("button", { name: "保存文件", exact: true });
  await save.click();
  await expect.poll(() => writes).toEqual([{ node: node.id, revision: digest("remote notes") }]);
  await expect(save).toBeDisabled();
  expect(remoteContents).toBe("updated via Editor");
  loseSaveReceipt = true;
  await replaceSource(editorSource, "saved before connection dropped");
  await save.click();
  await expect(save).toBeDisabled();
  await expect(remoteEditorTab).toHaveAccessibleName("notes.txt");
  expect(remoteContents).toBe("saved before connection dropped");
  expect(writes).toEqual([
    { node: node.id, revision: digest("remote notes") },
    { node: node.id, revision: digest("updated via Editor") },
  ]);
  await editorTabs.locator(".workbench-editor-tab:not([data-remote])").getByRole("tab", { name: "notes.txt" }).click();
  await expect(editorSource).toHaveText(localContents);
  await remoteEditorTab.click({ button: "right" });
  await editor.getByRole("menuitem", { name: "添加到收藏", exact: true }).click();
  await remoteEditorTab.hover();
  await editorTabs.locator(".workbench-editor-tab[data-remote]").getByRole("button", { name: "关闭 notes.txt" }).click();
  await expect(remoteEditorTab).toHaveCount(0);
  remoteOffline = true;
  await editor.getByRole("button", { name: "切换编辑文件", exact: true }).click();
  const picker = editor.getByRole("dialog", { name: "切换编辑文件" });
  await picker.getByRole("tab", { name: "收藏", exact: true }).click();
  await picker.getByRole("textbox", { name: "按名称、路径或主机查找" }).fill("loopback");
  const favorite = picker.getByRole("button", { name: "notes.txt", exact: true });
  await favorite.click();
  await expect(picker.getByRole("alert")).toContainText("远程主机暂不可用");
  remoteOffline = false;
  await favorite.click();
  await expect(remoteEditorTab).toHaveAttribute("aria-selected", "true");
  await expect(editorSource).toHaveText(remoteContents);
  await tree.getByRole("button", { name: "loopback · project", exact: true }).click({ button: "right" });
  await editor.getByRole("menuitem", { name: "添加到收藏", exact: true }).click();
  await editor.getByRole("button", { name: "Git Review", exact: true }).click();
  await expect(remoteReview).toBeVisible();
  await editor.getByRole("button", { name: "切换编辑文件", exact: true }).click();
  await picker.getByRole("tab", { name: "收藏", exact: true }).click();
  await picker.getByRole("button", { name: "loopback · project", exact: true }).click();
  await expect(tree.getByRole("list", { name: "此目录内容" })).toBeVisible();
  await expect(remoteReview).toHaveCount(0);
});

async function mockFileClipboard(context: BrowserContext) {
  let revision = 0, busy = false;
  let contents: { mode: "copy" | "cut"; rootId: string; parent: string; nodes: string[] } | null = null;
  const writes: string[] = [];
  await context.exposeFunction("__workbenchTestFileClipboard", request => {
    if (request.action === "write") {
      if (busy) throw new Error("文件剪贴板正在粘贴");
      contents = request.contents;
      writes.push(request.contents.mode);
      revision++;
    } else if (request.action === "reserve") {
      if (busy || request.revision !== revision || contents?.mode !== "cut") throw new Error("剪切已变化");
      busy = true;
      revision++;
    } else if (request.action === "finish") {
      if (!busy || request.revision !== revision || !contents) throw new Error("剪切已变化");
      const nodes = contents.nodes.filter(node => !request.consumed.includes(node));
      contents = nodes.length ? { ...contents, nodes } : null;
      busy = false;
      revision++;
    } else if (request.action === "forgetSource" && !busy && contents?.rootId === request.rootId) {
      const nodes = contents.nodes.filter(node => node !== request.node && !node.startsWith(`${request.node}/`));
      contents = nodes.length ? { ...contents, nodes } : null;
      revision++;
    }
    return { revision, busy, contents };
  });
  return { nodes: () => contents?.nodes ?? [], writes };
}

test("文件剪贴板可粘贴到未选中的目录标签，剪切保留跳过项", async ({ context, page }) => {
  const clipboard = await mockFileClipboard(context);
  await setupRoadmapFileBrowser(page, { "from/a.txt": "a", "from/b.txt": "b", "to/other": null }, "Linux x86_64");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  const file = (name: string) => left.getByRole("option").filter({ hasText: name });
  const pathContents = () => page.evaluate(() => (window as any).__roadmapFiles);
  const queue = page.getByRole("dialog", { name: "文件操作队列" });
  const closeQueue = () => queue.getByRole("button", { name: "收起操作队列" }).click();
  await right.getByRole("button", { name: "新建目录标签", exact: true }).click();
  await right.getByRole("option").filter({ hasText: "other" }).dblclick();
  const inactive = right.getByRole("tab", { name: "to", exact: true });
  const rowMenu = page.getByRole("menu", { name: "文件菜单" });
  const tabPaste = async () => {
    await expect(inactive).toHaveAttribute("aria-selected", "false");
    await inactive.click({ button: "right" });
    await page.getByRole("menu", { name: "目录标签菜单" }).getByRole("menuitem", { name: "粘贴到此目录", exact: true }).click();
  };
  await file("a.txt").click({ button: "right" });
  await rowMenu.getByRole("menuitem", { name: /^复制(?:\s|$)/ }).click();
  await expect.poll(clipboard.nodes).toEqual(["from/a.txt"]);
  await tabPaste();
  await expect.poll(async () => (await pathContents())["to/a.txt"]).toBe("a");
  await closeQueue();
  await expect(right.getByRole("tab", { name: "other" })).toHaveAttribute("aria-selected", "true");
  await file("a.txt").click();
  const list = left.getByRole("listbox");
  await list.press("Control+a");
  await list.press("Control+x");
  await expect(file("a.txt")).toHaveAttribute("data-file-cut", "true");
  await expect(file("b.txt")).toHaveAttribute("data-file-cut", "true");
  expect((await pathContents())["from/b.txt"]).toBe("b");
  await tabPaste();
  await queue.getByRole("button", { name: "跳过此项", exact: true }).click();
  await expect.poll(clipboard.nodes).toEqual(["from/a.txt"]);
  expect(await pathContents()).toMatchObject({ "to/a.txt": "a", "to/b.txt": "b", "from/a.txt": "a" });
  expect((await pathContents())["from/b.txt"]).toBeUndefined();
  await closeQueue();
  await expect(file("a.txt")).toHaveAttribute("data-file-cut", "true");
  const active = right.getByRole("tab", { name: "other", exact: true });
  await active.press("Control+v");
  await expect.poll(clipboard.nodes).toEqual([]);
  expect(await pathContents()).toMatchObject({ "to/other/a.txt": "a" });
  expect((await pathContents())["from/a.txt"]).toBeUndefined();
});

test("Cross 占用提示只定位受阻的编辑标签，过期请求不会打开新文件", async ({ context, page }) => {
  await mockFileClipboard(context);
  await setupRoadmapFileBrowser(page, { "from/locked.txt": "current" }, "Linux x86_64");
  await page.evaluate(() => {
    const bridge = (window as any).__TAURI_INTERNALS__;
    const invoke = bridge.invoke.bind(bridge);
    bridge.invoke = async (command: string, args: any) => {
      if (command === "local_files_transfer") throw new Error("PATH_IN_USE: 文件正在打开");
      if (command === "workbench_move_open_file") throw new Error("MOVE_RELOCATION_NOT_WRITTEN: 文件正在打开");
      if (command === "workbench_editor_occupants") {
        if (args.node !== "from/locked.txt") throw new Error("目标不存在");
        if (args.focus === "stale") throw new Error("占用标签已变化");
        if (args.focus === "valid") { (window as any).__located = args.node; return []; }
        return [{ name: "locked.txt", window: "Editor 1", token: "stale" }, { name: "alias.txt", window: "Editor 2", token: "valid" }];
      }
      return invoke(command, args);
    };
  });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("option").filter({ hasText: "locked.txt" }).click({ button: "right" });
  await page.getByRole("menu", { name: "文件菜单" }).getByRole("menuitem", { name: /^剪切/ }).click();
  await page.getByRole("region", { name: "右侧目录", exact: true }).getByRole("listbox").press("Control+v");
  const queue = page.getByRole("dialog", { name: "文件操作队列" });
  await expect(queue).toContainText("文件正在打开");
  await queue.getByRole("button", { name: "收起操作队列" }).click();
  const hint = page.getByRole("group", { name: "占用文件的编辑标签" });
  await hint.getByRole("button", { name: "定位 Editor 1 · locked.txt" }).click();
  await expect(hint).toContainText("占用标签已变化");
  await hint.getByRole("button", { name: "定位 Editor 2 · alias.txt" }).click();
  await expect(hint).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__located)).toBe("from/locked.txt");
  expect(await page.evaluate(() => (window as any).__roadmapFiles["from/locked.txt"])).toBe("current");
});

test("文件剪贴板的剪切在保护拒绝后保留，队列重试成功后清除", async ({ context, page }) => {
  const clipboard = await mockFileClipboard(context);
  await setupRoadmapFileBrowser(page, { "from/locked.txt": "current" }, "Linux x86_64");
  await page.evaluate(() => {
    const bridge = (window as any).__TAURI_INTERNALS__;
    const invoke = bridge.invoke.bind(bridge);
    let protectedOnce = true;
    bridge.invoke = async (command: string, args: any) => {
      if (command === "local_files_transfer" && args.moving && protectedOnce) {
        protectedOnce = false;
        throw new Error("PATH_IN_USE: 文件正在打开");
      }
      if (command === "workbench_move_open_file") throw new Error("MOVE_RELOCATION_NOT_WRITTEN: 文件正在打开");
      return invoke(command, args);
    };
  });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  await left.getByRole("option").filter({ hasText: "locked.txt" }).click({ button: "right" });
  await page.getByRole("menu", { name: "文件菜单" }).getByRole("menuitem", { name: /^剪切/ }).click();
  await expect(left.getByRole("listbox")).toBeFocused();
  await expect.poll(clipboard.nodes).toEqual(["from/locked.txt"]);
  await right.getByRole("listbox").press("Control+v");
  const queue = page.getByRole("dialog", { name: "文件操作队列" });
  await expect(queue.getByText("MOVE_RELOCATION_NOT_WRITTEN: 文件正在打开", { exact: false }).first()).toBeVisible();
  expect(await page.evaluate(() => (window as any).__roadmapFiles["from/locked.txt"])).toBe("current");
  expect(clipboard.nodes()).toEqual(["from/locked.txt"]);
  await queue.getByRole("button", { name: /^重试未完成项/ }).click();
  await queue.getByRole("button", { name: "继续排队任务", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__roadmapFiles["to/locked.txt"])).toBe("current");
  await expect.poll(clipboard.nodes).toEqual([]);
});

test("队列可只显示需处理项，需核对的文件仍不可重试", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/a.txt": "a", "from/b.txt": "b", "from/c.txt": "c" });
  await page.evaluate(() => {
    const bridge = (window as any).__TAURI_INTERNALS__;
    const invoke = bridge.invoke.bind(bridge);
    bridge.invoke = async (command: string, args: any) => {
      if (command === "local_files_transfer" && args.node === "from/b.txt") throw new Error("EIO: 检查目标");
      return invoke(command, args);
    };
  });
  const pane = page.getByRole("region", { name: "左侧目录", exact: true });
  await pane.getByRole("option", { name: /^a\.txt/ }).click();
  await pane.getByRole("listbox", { name: "文件列表", exact: true }).press("ControlOrMeta+A");
  await page.getByRole("button", { name: "复制到另一栏", exact: true }).click();
  await page.getByRole("dialog", { name: "复制到另一栏", exact: true }).getByRole("button", { name: "确认", exact: true }).click();
  const queue = page.getByRole("dialog", { name: "文件操作队列", exact: true });
  const job = queue.getByRole("article");
  const filter = job.getByRole("button", { name: "只看需处理项（2）", exact: true });
  await expect(filter).toBeVisible();
  await expect(job.locator("ol li")).toHaveCount(3);
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  await expect(job.locator("ol li")).toHaveCount(2);
  await expect(job.locator("ol")).toContainText("from/b.txt");
  await expect(job.locator("ol")).toContainText("from/c.txt");
  await expect(job.locator("ol")).not.toContainText("from/a.txt");
  await expect(job.getByRole("button", { name: "重试未完成项（1）", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => (window as any).__roadmapTransfers)).toEqual(["to/a.txt"]);
});

test("快速预览切换保留上一个正文，收起任一侧列表后仍可浏览并固定源码符号", async ({ page }) => {
  await setupRoadmapFileBrowser(page, {
    "from/alpha.c": "int alpha(void) { return 1; }",
    "from/archive.zip": "not a quick-preview candidate",
    "from/beta.c": "int beta(void) { return 2; }",
    "to/gamma.c": "int gamma(void) { return 3; }",
  });
  await page.evaluate(() => {
    const bridge = (window as any).__TAURI_INTERNALS__;
    const invoke = bridge.invoke.bind(bridge);
    const gate = new Promise<void>(resolve => { (window as any).releasePreviewRead = resolve; });
    bridge.invoke = async (command: string, args: any) => {
      if (command === "local_files_read" && args.node === "from/beta.c") await gate;
      return invoke(command, args);
    };
  });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  const content = preview.locator(".cm-content");
  const symbols = preview.getByRole("button", { name: "源码符号", exact: true });
  const separator = page.getByRole("separator", { name: "双栏宽度", exact: true });
  const togglePreview = () => page.getByRole("button", { name: "快速预览", exact: true }).click();
  await left.getByRole("option", { name: /^alpha\.c/ }).click();
  await togglePreview();
  await expect(content).toContainText("int alpha");
  const fileInfo = preview.getByRole("button", { name: "预览文件信息", exact: true });
  const previous = preview.getByRole("button", { name: "预览上一文件", exact: true });
  const next = preview.getByRole("button", { name: "预览下一文件", exact: true });
  expect((await fileInfo.boundingBox())!.x).toBeLessThan((await previous.boundingBox())!.x);
  expect((await previous.boundingBox())!.x).toBeLessThan((await next.boundingBox())!.x);
  const codeTop = (await content.boundingBox())!.y;
  await preview.getByRole("button", { name: "预览下一文件" }).click();
  await expect(preview.getByRole("button", { name: "中断加载" })).toBeVisible();
  await expect(preview).toContainText("正在切换到 beta.c");
  await expect(preview.locator(":scope > header strong > span")).toHaveText("预览 · alpha.c");
  await expect(content).toContainText("int alpha");
  expect((await content.boundingBox())!.y).toBe(codeTop);
  const collapse = preview.getByRole("button", { name: "收起左侧文件列表" });
  const close = preview.getByRole("button", { name: "关闭快速预览" });
  expect((await collapse.boundingBox())!.x).toBeLessThan((await close.boundingBox())!.x);
  await collapse.click();
  await expect(left).toBeHidden();
  await expect(separator).toBeHidden();
  await expect(preview.getByRole("button", { name: "恢复左侧文件列表" })).toHaveAttribute("aria-expanded", "false");
  expect(Math.abs((await preview.boundingBox())!.width - (await page.locator(".file-browser-panes").boundingBox())!.width)).toBeLessThan(1);
  await preview.getByRole("button", { name: "预览上一文件" }).click();
  await expect(preview.getByText("正在切换到 beta.c")).toHaveCount(0);
  await page.evaluate(() => (window as any).releasePreviewRead());
  await expect(content).toContainText("int alpha");
  await preview.getByRole("button", { name: "预览下一文件" }).click();
  await expect(content).toContainText("int beta");
  await preview.getByRole("button", { name: "恢复左侧文件列表" }).click();
  await expect(left.getByRole("option", { name: /^beta\.c/ })).toHaveAttribute("aria-selected", "true");
  await expect(separator).toBeVisible();
  await symbols.click();
  await expect(preview.locator('[data-dock-side="right"] [data-panel="outline"]')).toBeVisible();
  await close.click();

  await right.getByRole("option", { name: /^gamma\.c/ }).click();
  await togglePreview();
  await expect(content).toContainText("int gamma");
  await expect(preview.locator('[data-dock-side="left"] [data-panel="outline"]')).toBeVisible();
  await preview.getByRole("button", { name: "收起右侧文件列表" }).click();
  await expect(right).toBeHidden();
  await expect(preview.locator('[data-dock-side="left"] [data-panel="outline"]')).toBeVisible();
  await close.click();
  await expect(right).toBeVisible();
  await expect(right.getByRole("listbox")).toBeFocused();
  await togglePreview();
  await expect(preview.getByRole("button", { name: "收起右侧文件列表" })).toBeVisible();
});

test("快速预览和目录栏边缘拖动不产生跨栏文本选区，正文仍可拖选", async ({ page }) => {
  await setupRoadmapFileBrowser(page, {
    "from/alpha.txt": "Selectable source text for the preview.",
    "from/beta.md": "# Guide\n\nSelectable rendered text for the preview.",
    "to/gamma.txt": "Other list",
  });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("option", { name: /^alpha\.txt/ }).click();
  await page.getByRole("button", { name: "快速预览", exact: true }).click();
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  const content = preview.locator(".cm-content");
  await expect(content).toContainText("Selectable source text");
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await page.mouse.up();
  };
  const splitter = page.getByRole("separator", { name: "双栏宽度", exact: true });
  const bounds = (await splitter.boundingBox())!;
  const title = (await preview.locator(":scope > header strong").boundingBox())!;
  const label = (await left.locator(".file-browser-pane-badge").boundingBox())!;
  const selection = () => page.evaluate(() => document.getSelection()?.toString());
  await drag({ x: title.x + 3, y: title.y + title.height / 2 }, { x: label.x + 3, y: label.y + label.height / 2 });
  expect(await selection()).toBe("");
  await drag({ x: bounds.x + bounds.width / 2, y: bounds.y + 150 }, { x: bounds.x - 100, y: bounds.y + 230 });
  expect(await selection()).toBe("");
  await expect(splitter).toHaveAttribute("aria-valuenow", /^4\d$/);
  await sourceInfo(content);
  const points = await content.evaluate(element => {
    const view = (window as any).sourceCM.EditorView.findFromDOM(element);
    return [0, 10].map(offset => {
      const rect = view.coordsAtPos(offset);
      return { x: rect.left + 1, y: (rect.top + rect.bottom) / 2 };
    });
  });
  await drag(points[0], points[1]);
  expect((await sourceInfo(content)).selectionEnd).toBeGreaterThan((await sourceInfo(content)).selectionStart);
  await left.getByRole("option", { name: /^beta\.md/ }).click();
  const rendered = preview.locator(".markdown-preview-scroll .ProseMirror p");
  await expect(rendered).toHaveText("Selectable rendered text for the preview.");
  const firstWord = await rendered.evaluate(element => {
    const range = document.createRange();
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()!;
    range.setStart(text, 0);
    range.setEnd(text, 10);
    const rect = range.getBoundingClientRect();
    return { left: rect.left, right: rect.right, y: rect.y + rect.height / 2 };
  });
  await drag({ x: firstWord.left + 1, y: firstWord.y }, { x: firstWord.right, y: firstWord.y });
  expect(await selection()).toContain("Selectable");
});

test("快速预览标题显示只读和外部变化，刷新前保留旧内容", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/alpha.c": "int alpha = 1;", "from/other.txt": "other" });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("option", { name: /^alpha\.c/ }).click();
  await page.getByRole("button", { name: "快速预览", exact: true }).click();
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  const title = preview.locator(".file-browser-preview-title");
  const content = preview.locator(".cm-content");
  const refresh = preview.getByRole("button", { name: "刷新预览", exact: true });
  await expect(title).toHaveText("预览 · alpha.c · 已保存 · 只读");
  await expect(content).toHaveText("int alpha = 1;");
  await expect(preview.locator(":scope > p")).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).__roadmapFiles["from/other.txt"] = "unrelated change";
    window.dispatchEvent(new Event("focus"));
  });
  await expect(refresh).toHaveCount(0);
  await preview.getByRole("button", { name: "收起左侧文件列表" }).click();
  await page.evaluate(() => {
    // The fixture leaves both the size and timestamp the same.
    (window as any).__roadmapFiles["from/alpha.c"] = "int alpha = 2;";
    window.dispatchEvent(new Event("focus"));
  });
  await expect(title).toContainText("磁盘已变化");
  await expect(content).toHaveText("int alpha = 1;");
  await refresh.click();
  await expect(content).toHaveText("int alpha = 2;");
  await expect(title).toHaveText("预览 · alpha.c · 已保存 · 只读");
  await expect(refresh).toHaveCount(0);
  await page.evaluate(() => {
    delete (window as any).__roadmapFiles["from/alpha.c"];
    window.dispatchEvent(new Event("focus"));
  });
  await expect(title).toContainText("无法核验磁盘");
  await refresh.click();
  await expect(title).toContainText("刷新失败");
  await expect(content).toHaveText("int alpha = 2;");
  await expect(refresh).toBeEnabled();
});

test("纯文本快速预览书签随唯一上下文重新定位，歧义时保留书签", async ({ page }) => {
  const markText = "Unique bookmark text\n";
  const original = "First line\n" + markText;
  await setupRoadmapFileBrowser(page, { "from/anchors.txt": original });
  await page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^anchors\.txt/ }).click();
  await page.getByRole("button", { name: "快速预览", exact: true }).click();
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  const content = preview.locator(".cm-content");
  await expect(content).toContainText("Unique bookmark text");
  await selectSource(content, original.indexOf(markText));
  const bookmarks = preview.getByRole("complementary", { name: "本地文件书签", exact: true });
  const showBookmarks = async () => {
    if (!(await bookmarks.isVisible())) await preview.getByRole("button", { name: "书签", exact: true }).click();
    await expect(bookmarks).toBeVisible();
  };
  await showBookmarks();
  await bookmarks.getByRole("button", { name: "添加或移除当前行书签", exact: true }).click();
  await expect(bookmarks.locator(".document-bookmark-jump")).toHaveCount(1);

  const refresh = async (source: string) => {
    await page.evaluate(value => {
      (window as any).__roadmapFiles["from/anchors.txt"] = value;
      window.dispatchEvent(new Event("focus"));
    }, source);
    await preview.getByRole("button", { name: "刷新预览", exact: true }).click();
    await expect.poll(async () => (await sourceInfo(content)).value).toBe(source);
    await showBookmarks();
  };
  const shifted = "New first line\n" + original;
  await refresh(shifted);
  const bookmark = bookmarks.locator(".document-bookmark-jump");
  await bookmark.click();
  await expect.poll(async () => (await sourceInfo(content)).selectionStart).toBe(shifted.indexOf(markText));

  await refresh(shifted + markText);
  await expect(bookmark).toContainText("位置待确认");
  await expect(bookmark).toHaveAttribute("aria-disabled", "true");
  await expect(bookmarks.getByRole("button", { name: /删除书签.*Unique bookmark text/ })).toHaveCount(1);
});

test("两栏目录工具并入单个下拉菜单，给长路径留出宽度", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/Very long directory name in the left column": null, "to/Very long directory name in the right column": null });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  for (const pane of [left, right]) {
    await pane.getByRole("option", { name: /^Very long directory/ }).dblclick();
    const address = pane.locator(".file-browser-address");
    const trigger = pane.getByRole("button", { name: "目录工具", exact: true });
    await expect(trigger).toBeVisible();
    expect((await address.boundingBox())!.width).toBeGreaterThan(380);
    await expect(pane.getByRole("button", { name: "刷新目录", exact: true })).toHaveCount(0);
    await trigger.press("Enter");
    const menu = page.getByRole("menu", { name: "目录工具", exact: true });
    await expect(menu.getByRole("menuitem", { name: "选择已授权目录", exact: true })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("menu", { name: "选择已授权目录", exact: true }).getByRole("menuitem", { name: "添加授权目录", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  }
});

test("文件列表筛选可组合名称、文件类型、扩展名和元数据，并保持另一侧列表", async ({ page }) => {
  const fixture = await mkdtemp(join(tmpdir(), "nr-workbench-advanced-filter-"));
  try {
    await mkdir(join(fixture, "docs"));
    await writeFile(join(fixture, "docs", "inside.md"), "Directory must be included in the snapshot");
    const modified = new Date(2026, 10, 20, 18);
    for (const [name, bytes] of [["Report.md", 2048], ["report.MARKDOWN", 1024], ["Report.txt", 10], ["Report.c", 4096]] as const) {
      await writeFile(join(fixture, name), "x".repeat(bytes));
      await utimes(join(fixture, name), modified, modified);
    }
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(fixture);
    const left = page.getByRole("region", { name: "左侧目录", exact: true });
    const right = page.getByRole("region", { name: "右侧目录", exact: true });
    const list = left.getByRole("listbox");
    await expect(list.getByRole("option")).toHaveCount(5);
    await chooseGrantedRoot(right);
    const input = left.getByRole("searchbox", { name: "过滤文件名称" });
    const dialog = page.getByRole("dialog", { name: "筛选选项" });
    await list.press("ControlOrMeta+f");
    await input.fill("R?port.*");
    await left.getByRole("button", { name: "筛选选项" }).click();
    await dialog.getByLabel("名称匹配").selectOption("glob");
    await dialog.getByLabel("区分大小写").check();
    await dialog.getByLabel("项目类型").selectOption("file");
    await dialog.getByLabel("扩展名").fill(".MD, TXT, Markdown");
    await dialog.getByText("大小和修改时间", { exact: true }).click();
    await dialog.getByLabel("最小大小（KiB）").fill("3");
    await dialog.getByLabel("最大大小（KiB）").fill("2");
    await dialog.getByRole("button", { name: "应用筛选" }).click();
    await expect(dialog.getByRole("alert")).toContainText("最小大小不能大于最大大小");
    await dialog.getByLabel("最小大小（KiB）").fill("1");
    await dialog.getByLabel("修改起始日期").fill("2026-11-20");
    await dialog.getByLabel("修改结束日期").fill("2026-11-20");
    await dialog.getByRole("button", { name: "应用筛选" }).click();
    await expect(dialog).toBeHidden();
    await expect(list.getByRole("option")).toHaveCount(1);
    await expect(list.getByRole("option")).toContainText("Report.md");
    await expect(right.getByRole("listbox").getByRole("option")).toHaveCount(5);
    await left.getByRole("button", { name: "清除名称过滤" }).click();
    await expect(list.getByRole("option")).toHaveCount(5);
    await expect(list).toBeFocused();
  } finally { await rm(fixture, { recursive: true, force: true }); }
});

test("目录比较复制计划经确认后只入队已选的可复制差异", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/one.txt": "copy me", "to/unknown.txt": "other side", "from/both.txt": "one", "to/both.txt": "two" });
  await page.getByRole("button", { name: "比较目录", exact: true }).click();
  const comparison = page.getByRole("dialog", { name: "目录比较", exact: true });
  await expect(comparison.getByRole("status")).toContainText("完成");
  for (const name of ["one.txt", "unknown.txt", "both.txt"]) await comparison.getByRole("checkbox", { name: `选中差异 ${name}` }).check();
  await comparison.getByRole("button", { name: "预览复制计划" }).click();
  const review = comparison.getByRole("region", { name: "复制计划" });
  await expect(review).toContainText("计划复制 1 项");
  await expect(review).toContainText("未知");
  expect(await page.evaluate(() => (window as any).__roadmapTransfers)).toEqual([]);
  await review.getByRole("button", { name: "确认加入队列" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__roadmapTransfers)).toEqual(["to/one.txt"]);
});

test("目录比较的双文件差异可核对逐行内容并打开对应编辑行", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/a.txt": "same\nbefore\n", "to/a.txt": "same\nafter\n" });
  await page.getByRole("button", { name: "比较目录", exact: true }).click();
  const comparison = page.getByRole("dialog", { name: "目录比较", exact: true });
  await comparison.getByRole("button", { name: "查看差异 a.txt", exact: true }).click();
  const diff = comparison.getByRole("region", { name: "双文件差异" });
  await expect(diff).toContainText("1 行移除 / 1 行新增");
  await expect(diff.locator(".document-diff-line.removed")).toContainText("before");
  await expect(diff.locator(".document-diff-line.added")).toContainText("after");
  await diff.getByRole("combobox", { name: "打开哪一侧" }).selectOption("1");
  await diff.getByRole("spinbutton", { name: "行号" }).fill("2");
  await diff.getByRole("button", { name: "在编辑器打开该行" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__roadmapEditor)).toEqual({
    rootId: "root", node: "to/a.txt", location: { from: 5, to: 10, revision: "same\nafter\n" },
  });
});

test("文件暂存架收集多个目录的引用，核验失效项后批量入队", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/one.txt": "one", "from/missing.txt": "old", "from/sub": null, "from/sub/two.txt": "two" });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const stage = async (name: string) => {
    await left.getByRole("option", { name: new RegExp(`^${name}`) }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "加入文件暂存架", exact: true }).click();
  };
  await stage("one.txt");
  await stage("missing.txt");
  await left.getByRole("option", { name: /^sub/ }).dblclick();
  await stage("two.txt");
  await page.evaluate(() => { delete (window as any).__roadmapFiles["from/missing.txt"]; });
  await page.getByRole("button", { name: "文件暂存架", exact: true }).click();
  const shelf = page.getByRole("dialog", { name: "文件暂存架", exact: true });
  await shelf.getByRole("button", { name: "核验并预览" }).click();
  await expect(shelf.getByRole("status")).toContainText("可入队 2 项 · 失效 1 项");
  await expect(shelf).toContainText("文件已失效");
  expect(await page.evaluate(() => (window as any).__roadmapTransfers)).toEqual([]);
  await shelf.getByRole("button", { name: "确认加入队列" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__roadmapTransfers)).toEqual(["to/one.txt", "to/two.txt"]);
});

test("命名工作区重开后恢复多行目录、固定标签和分栏比例", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/one.txt": "one", "to/two.txt": "two" });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const leftTab = left.getByRole("tab", { name: "from", exact: true });
  await leftTab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "固定标签", exact: true }).click();
  const changeRows = async (count: number) => {
    await directoryTool(left, "纵向目录数");
    await page.getByRole("menu", { name: "纵向目录数" }).getByRole("menuitemcheckbox", { name: `${count} 个目录`, exact: true }).click();
  };
  const separator = page.getByRole("separator", { name: "双栏宽度" });
  await separator.press("ArrowRight");
  await changeRows(2);
  const dialog = page.getByRole("dialog", { name: "命名工作区", exact: true });
  const show = () => page.getByRole("button", { name: "命名工作区", exact: true }).click();
  await show();
  await dialog.getByRole("textbox", { name: "工作区名称", exact: true }).fill("项目浏览");
  await dialog.getByRole("button", { name: "保存当前布局", exact: true }).click();
  await dialog.getByRole("button", { name: "关闭命名工作区", exact: true }).click();
  await changeRows(1);
  await separator.press("Home");
  await expect(separator).toHaveAttribute("aria-valuenow", "50");
  await page.reload();
  await show();
  await dialog.getByRole("button", { name: "载入 项目浏览", exact: true }).click();
  await expect(page.getByRole("region", { name: "左侧目录 2", exact: true })).toBeVisible();
  await expect(separator).toHaveAttribute("aria-valuenow", "55");
  await expect(leftTab).toHaveAttribute("aria-description", "固定标签");
  await show();
  await dialog.getByRole("button", { name: "删除 项目浏览", exact: true }).click();
  await expect(dialog).toContainText("暂无已保存的工作区");
});

test("ZIP 只读浏览支持目录进入、UTF-8 预览和单项原字节解压", async ({ page }) => {
  const folder = await mkdtemp(join(tmpdir(), "nr-workbench-zip-"));
  try {
    await writeFile(join(folder, "archive.zip"), zipSync({ "docs/guide.txt": strToU8("解压测试\n"), "binary.dat": Uint8Array.of(0, 255) }));
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
    const left = page.getByRole("region", { name: "左侧目录", exact: true });
    await left.getByRole("option", { name: /^archive.zip/ }).dblclick();
    const zip = page.getByRole("dialog", { name: "浏览 ZIP", exact: true });
    await zip.getByRole("button", { name: "目录 · docs", exact: true }).click();
    await zip.getByRole("button", { name: "文件 · guide.txt", exact: true }).click();
    await expect(zip.getByRole("region", { name: "条目预览" })).toContainText("解压测试");
    const pending = page.waitForEvent("download");
    await zip.getByRole("button", { name: "解压所选文件", exact: true }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toBe("guide.txt");
    expect(await readFile((await download.path())!, "utf8")).toBe("解压测试\n");
    await zip.getByRole("button", { name: "返回上级", exact: true }).click();
    await zip.getByRole("button", { name: "文件 · binary.dat", exact: true }).click();
    await expect(zip).toContainText("无 UTF-8 文本预览");
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("内置用户手册独立打开，窄窗口可跳目录，浏览窗口可继续操作", async ({ page }) => {
  await page.goto("/cross.html");
  await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const opened = page.waitForEvent("popup");
  await page.getByRole("button", { name: "用户手册", exact: true }).click();
  const manualPage = await opened;
  const manual = manualPage.getByRole("main", { name: "Cross 用户手册", exact: true });
  const heading = manual.getByRole("heading", { name: "7. 磁盘文件发生外部变化", exact: true });
  const toc = manual.getByRole("navigation", { name: "文档内目录", exact: true });
  await expect(toc).toBeVisible();
  await expect(manual.locator("[contenteditable=true]")).toHaveCount(0);
  await expect(manual.getByRole("button", { name: /保存|允许编辑/ })).toHaveCount(0);
  await manualPage.setViewportSize({ width: 390, height: 780 });
  await toc.getByRole("link", { name: "7. 磁盘文件发生外部变化", exact: true }).click();
  await expect(heading).toBeInViewport();
  await expect.poll(() => manual.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("option", { name: /^sub/ }).dblclick();
  await expect(left.getByRole("option", { name: /^guide.md/ })).toBeVisible();
  await expect(heading).toBeInViewport();
  await manualPage.close();
  await page.getByRole("button", { name: "命令面板", exact: true }).click();
  const query = page.getByRole("textbox", { name: "查找命令或目录" });
  await query.fill("用户手册");
  const fromPalette = page.waitForEvent("popup");
  await query.press("Enter");
  await expect((await fromPalette).getByRole("navigation", { name: "文档内目录", exact: true })).toBeVisible();
});

test("桌面手册入口调用独立窗口，浏览工具仍可操作", async ({ page }) => {
  await page.addInitScript(() => {
    let id = 0;
    const calls: string[] = [];
    Object.assign(window, { manualWindowCalls: calls, __TAURI_INTERNALS__: {
      transformCallback() { return ++id; }, unregisterCallback() {},
      async invoke(command: string) {
        if (command === "workbench_window_role") return "browser";
        if (command === "workbench_editor_presence") return { revision: 0, present: false };
        if (command === "plugin:event|listen") return ++id;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [];
        if (command === "workbench_show_manual") { calls.push(command); return; }
        throw new Error(command);
      },
    } });
  });
  await page.goto("/cross.html");
  await page.getByRole("button", { name: "用户手册", exact: true }).click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window, "manualWindowCalls"))).toEqual(["workbench_show_manual"]);
  await page.getByRole("button", { name: "文件暂存架", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "文件暂存架", exact: true })).toBeVisible();
});

test("命令面板查找操作和固定、最近目录，并复用写入门禁", async ({ page }) => {
  await page.goto("/cross.html");
  await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("option", { name: /^sub/ }).dblclick();
  const tab = left.getByRole("tab", { name: "sub", exact: true });
  await tab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "固定标签", exact: true }).click();
  await left.getByRole("button", { name: "后退目录", exact: true }).click();
  await page.getByRole("button", { name: "命令面板", exact: true }).click();
  const palette = page.getByRole("dialog", { name: "命令面板" });
  const query = palette.getByRole("textbox", { name: "查找命令或目录" });
  await expect(query).toBeFocused();
  await query.fill("复制到另一栏");
  const copy = palette.getByRole("button", { name: /复制到另一栏/ });
  await expect(copy).toHaveAttribute("aria-disabled", "true");
  await expect(copy).toContainText("F5");
  await expect(copy).toContainText("来源目录只读");
  await query.press("Enter");
  await expect(palette).toBeVisible();
  await query.fill("固定目录 sub");
  await query.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(left.getByRole("option", { name: /^guide.md/ })).toBeVisible();
  await left.getByRole("listbox").focus();
  await page.keyboard.press("ControlOrMeta+Shift+P");
  await query.fill("最近目录 sub");
  await expect(palette.getByRole("button", { name: /最近目录.*sub/ })).toBeVisible();
  await query.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(left.getByRole("listbox")).toBeFocused();
});

test("大量文件删除后刷新夹紧滚动，剩余条目完整显示并可继续键盘导航", async ({ page }) => {
  await page.addInitScript(() => {
    let callback = 1;
    const state = { names: Array.from({ length: 205 }, (_, n) => `${String(n).padStart(3, "0")}.txt`) };
    (window as any).__largeDeletion = state;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return callback++; }, unregisterCallback() {},
      async invoke(command: string, args: any = {}) {
        if (command === "plugin:event|listen") return callback++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [{ id: "large", name: "Large" }];
        if (command === "local_files_display_path") return "/large";
        if (command === "local_files_stat") return { size: 1, modifiedMs: 1 };
        if (command === "local_files_list") { const offset = args.offset ?? 0; return { nodes: state.names.slice(offset, offset + 200).map(name => ({ id: name, name, directory: false, size: 1, modifiedMs: 1 })), next: offset + 200 < state.names.length ? offset + 200 : null }; }
        if (command === "local_files_trash") { state.names = state.names.filter(name => name !== args.node); return; }
        throw new Error(command);
      },
    };
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const list = left.getByRole("listbox", { name: "文件列表", exact: true });
  const count = left.locator(".file-browser-status-count");
  await expect(left.locator(".file-browser-pane-status")).toContainText("200 项");
  await expect(left.getByRole("button", { name: "加载更多", exact: true })).toBeVisible();
  await list.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(left.locator(".file-browser-pane-status")).toContainText("205 项");
  await list.focus(); await list.press("Home");
  for (let n = 0; n < 5; n++) await list.press("ArrowDown");
  await list.press("Shift+End");
  await expect(left.locator(".file-browser-pane-status")).toContainText("选中 200 项");
  await page.getByRole("button", { name: "移入系统回收站", exact: true }).click();
  await page.getByRole("dialog", { name: "移入系统回收站", exact: true }).getByRole("button", { name: "确认", exact: true }).click();
  const queue = page.getByRole("dialog", { name: "文件操作队列", exact: true });
  // Each of 200 confirmed items persists queue progress; wait for the durable batch, not a single UI update.
  await expect.poll(() => page.evaluate(() => (window as any).__largeDeletion.names.length), { timeout: 20000 }).toBe(5);
  await queue.getByRole("button", { name: "收起操作队列", exact: true }).click();
  await expect(left.locator(".file-browser-pane-status")).toContainText("5 项");
  await expect(list.getByRole("option")).toHaveCount(5);
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBe(0);
  await list.focus(); await list.press("End");
  await expect(list.getByRole("option", { name: /^004.txt/ })).toHaveAttribute("aria-selected", "true");
  // A manual refresh takes the same full-reload path after external deletion.
  await page.evaluate(() => { (window as any).__largeDeletion.names = Array.from({ length: 205 }, (_, n) => `${String(n).padStart(3, "0")}.txt`); });
  await directoryTool(left, "刷新目录");
  await expect(count).toHaveAttribute("data-tooltip-detail", /^200 项/);
  await list.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(count).toHaveAttribute("data-tooltip-detail", /^205 项/);
  await list.focus(); await list.press("End");
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(1000);
  await left.getByRole("button", { name: "目录工具", exact: true }).click();
  const tools = page.getByRole("menu", { name: "目录工具", exact: true });
  await expect(tools).toBeVisible();
  // A deferred list scroll must leave the menu attached to its stationary toolbar button.
  const beforeMenuScroll = await list.evaluate(element => element.scrollTop);
  const menuScroll = beforeMenuScroll >= 30 ? beforeMenuScroll - 30 : beforeMenuScroll + 30;
  await list.evaluate((element, top) => { element.scrollTop = top; }, menuScroll);
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBe(menuScroll);
  await expect(tools).toBeVisible();
  await page.evaluate(() => { (window as any).__largeDeletion.names = (window as any).__largeDeletion.names.slice(0, 5); });
  await tools.getByRole("menuitem", { name: "刷新目录", exact: true }).click();
  await expect(count).toHaveAttribute("data-tooltip-detail", /^5 项/);
  await expect(list.getByRole("option")).toHaveCount(5);
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBe(0);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("cross:nr:local-file-browser")!).groups[0].tabs[0].history.at(-1).scrollTop)).toBe(0);
  await page.evaluate(() => { (window as any).__largeDeletion.names = []; });
  await directoryTool(left, "刷新目录");
  await expect(list.getByText("空目录", { exact: true })).toBeVisible();
  await expect(list.getByRole("option")).toHaveCount(0);
});

test("固定目录标签保持名称，显式返回、子树限制和切换自动返回可独立配置", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("anchor-fixture");
  await mkdir(join(root, "base", "deep"), { recursive: true });
  await writeFile(join(root, "root.txt"), "root");
  await writeFile(join(root, "base", "base.txt"), "base");
  await writeFile(join(root, "base", "deep", "deep.txt"), "deep");
  await page.goto("/cross.html");
  await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(root);
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const list = left.getByRole("listbox", { name: "文件列表", exact: true });
  await list.getByRole("option", { name: /^base/ }).dblclick();
  const tab = left.getByRole("tab", { name: "base", exact: true });
  await tab.click({ button: "right" }); await page.getByRole("menuitem", { name: "固定标签", exact: true }).click();
  await left.getByRole("button", { name: "上级目录", exact: true }).click();
  await expect(list.getByRole("option", { name: /^root.txt/ })).toBeVisible();
  await expect(tab).toBeVisible();
  await expect(tab).toHaveAttribute("title", /固定目录：.*\/base\n当前位置：/);
  await left.getByRole("button", { name: "返回固定目录", exact: true }).click();
  await list.getByRole("option", { name: /^deep/ }).dblclick();
  await expect(list.getByRole("option", { name: /^deep.txt/ })).toBeVisible();
  await expect(tab).toBeVisible();
  await list.focus(); await list.press("Alt+Home");
  await expect(list.getByRole("option", { name: /^base.txt/ })).toBeVisible();
  await tab.click({ button: "right" }); await page.getByRole("menuitemcheckbox", { name: "限制在固定目录内", exact: true }).click();
  await expect(left.getByRole("button", { name: "上级目录", exact: true })).toBeDisabled();
  await expect(list.getByRole("option", { name: /^base.txt/ })).toBeVisible();
  await tab.click({ button: "right" });
  await expect(page.getByRole("menuitemcheckbox", { name: "限制在固定目录内", exact: true })).toBeChecked();
  await page.getByRole("menuitemcheckbox", { name: "限制在固定目录内", exact: true }).click();
  await tab.click({ button: "right" }); await page.getByRole("menuitemcheckbox", { name: "切换到此标签时返回固定目录", exact: true }).click();
  await list.getByRole("option", { name: /^deep/ }).dblclick();
  await left.getByRole("button", { name: "新建目录标签", exact: true }).click();
  await tab.click();
  await expect(list.getByRole("option", { name: /^base.txt/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("cross:nr:local-file-browser") || "null")?.groups[0]?.tabs[0]?.anchor?.node)).toBe("base");
});

test("不支持预览时显示文件详情而非错误，右键属性可查看快照元数据", async ({ page }) => {
  const fixture = await mkdtemp(join(tmpdir(), "nr-unsupported-preview-"));
  try {
    await writeFile(join(fixture, "archive.bin"), Buffer.from([0, 255, 0, 17]));
    await page.goto("/cross.html");
    const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
    await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(fixture);
    const file = browser.getByRole("option", { name: /^archive.bin/ });
    await file.click({ button: "right" });
    await page.getByRole("menuitem", { name: "属性", exact: true }).click();
    const properties = page.getByRole("dialog", { name: "属性", exact: true });
    await expect(properties).toContainText("archive.bin");
    await expect(properties).toContainText("4 bytes");
    await page.keyboard.press("Escape");
    await file.click(); await page.keyboard.press("Space");
    const quick = page.getByRole("region", { name: "快速预览", exact: true });
    await expect(quick).toContainText("此文件暂时无法内置预览");
    await expect(quick.locator(".file-browser-file-details")).toContainText("4 bytes");
    await expect(quick.getByRole("alert")).toHaveCount(0);
    await quick.getByRole("button", { name: "关闭快速预览", exact: true }).click();
    await file.dblclick();
    const full = page.getByRole("region", { name: "文件源码工作区", exact: true });
    await expect(full).toContainText("此文件暂时无法内置预览");
    await expect(full.locator(".file-browser-file-details")).toContainText("archive.bin");
    await expect(full.getByRole("alert")).toHaveCount(0);
  } finally { await rm(fixture, { recursive: true, force: true }); }
});

test("大图片开始分段读取后可中断，迟到结果不显示；系统属性优先，拒绝后回退", async ({ page }) => {
  await page.addInitScript(() => {
    let id = 1;
    const state = { reads: 0, propertyRequests: [] as boolean[], system: true };
    (window as any).__imageTest = state;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return id++; }, unregisterCallback() {},
      async invoke(command: string, args: any = {}) {
        if (command === "plugin:event|listen") return id++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [{ id: "images", name: "Images" }];
        if (command === "local_files_display_path") return "/images";
        if (command === "local_files_list") return { nodes: [{ id: "huge.png", name: "huge.png", size: 100 * 1024 * 1024, directory: false, modifiedMs: 10 }], next: null };
        if (command === "local_files_stat") return { size: 100 * 1024 * 1024, modifiedMs: 10 };
        if (command === "local_files_properties") { state.propertyRequests.push(args.system); return { path: "/images/huge.png", size: 100 * 1024 * 1024, modifiedMs: 10, createdMs: 5, accessedMs: 20, permissions: "644", systemShown: args.system && state.system }; }
        if (command === "local_files_read_asset") { state.reads++; return new Promise(resolve => { (window as any).__releaseImage = () => resolve(new Uint8Array(args.length).buffer); }); }
        throw new Error(command);
      },
    };
  });
  await page.goto("/cross.html");
  const file = page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^huge.png/ });
  await file.click({ button: "right" });
  await page.getByRole("menuitem", { name: "属性", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__imageTest.propertyRequests)).toEqual([true]);
  await expect(page.getByRole("dialog", { name: "属性", exact: true })).toHaveCount(0);
  await page.evaluate(() => { (window as any).__imageTest.system = false; });
  await file.click({ button: "right" });
  await page.getByRole("menuitem", { name: "属性", exact: true }).click();
  const properties = page.getByRole("dialog", { name: "属性", exact: true });
  await expect(properties).toContainText("/images/huge.png");
  await expect(properties).toContainText("644");
  await page.keyboard.press("Escape");
  await file.dblclick({ modifiers: ["ControlOrMeta"] });
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  await expect.poll(() => page.evaluate(() => (window as any).__imageTest.reads)).toBe(1);
  await preview.getByRole("button", { name: "中断加载", exact: true }).click();
  await expect(preview).toContainText("已中断预览加载");
  await expect(preview.locator(".file-browser-file-details")).toContainText("100.00 MiB");
  await page.evaluate(() => (window as any).__releaseImage());
  await expect(preview.getByRole("img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__imageTest.reads)).toBe(1);
});

test("独立桌面入口跨栏拖放先确认再复制，多选及Shift移动目录保留目标身份", async ({ page }) => {
  await page.addInitScript(() => {
    let id = 1;
    const files: Record<string, Record<string, boolean>> = { source: { "a.txt": false, "b.txt": false, folder: true, "folder/child.txt": false }, target: { nested: true } };
    const state = { files, writes: [] as any[] };
    (window as any).__dragFiles = state;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return id++; }, unregisterCallback() {},
      async invoke(command: string, args: any = {}) {
        if (command === "plugin:event|listen") return id++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [{ id: "source", name: "Source" }, { id: "target", name: "Target" }];
        if (command === "local_files_display_path") return `/${args.rootId}/${args.node ?? ""}`;
        if (command === "local_files_stat") return { size: 9, modifiedMs: 1 };
        if (command === "local_files_list") {
          const prefix = args.node ? args.node + "/" : "";
          return { nodes: Object.entries(files[args.rootId]).filter(([path]) => path.startsWith(prefix) && path !== args.node && !path.slice(prefix.length).includes("/")).map(([path, directory]) => ({ id: path, name: path.split("/").pop(), directory, size: 9, modifiedMs: 1 })), next: null };
        }
        if (command === "local_files_transfer") {
          const destination = [args.parent, args.name].filter(Boolean).join("/");
          if (destination in files[args.targetRootId]) throw new Error("TARGET_EXISTS");
          state.writes.push(args);
          for (const [path, directory] of Object.entries(files[args.rootId])) if (path === args.node || path.startsWith(args.node + "/")) {
            files[args.targetRootId][destination + path.slice(args.node.length)] = directory;
            if (args.moving) delete files[args.rootId][path];
          }
          return destination;
        }
        throw new Error(command);
      },
    };
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  await chooseGrantedRoot(right, "Target");
  const a = left.getByRole("option", { name: /^a.txt/ });
  await a.click();
  await left.getByRole("option", { name: /^b.txt/ }).click({ modifiers: ["ControlOrMeta"] });
  await a.dragTo(right.getByRole("listbox", { name: "文件列表", exact: true }), { targetPosition: { x: 150, y: 160 } });
  let dialog = page.getByRole("dialog", { name: "复制到另一栏", exact: true });
  await expect(dialog).toContainText("/target/");
  await expect(dialog).toContainText("2 项");
  expect(await page.evaluate(() => (window as any).__dragFiles.writes)).toEqual([]);
  await dialog.getByRole("button", { name: "关闭文件操作", exact: true }).click();
  // Cancellation does not write; the same selection can be dragged again.
  await a.dragTo(right.getByRole("listbox", { name: "文件列表", exact: true }), { targetPosition: { x: 150, y: 160 } });
  dialog = page.getByRole("dialog", { name: "复制到另一栏", exact: true });
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__dragFiles.writes.length)).toBe(2);
  await page.getByRole("button", { name: "收起操作队列", exact: true }).click();
  await expect(right.getByRole("option", { name: /^a.txt/ })).toBeVisible();
  await expect(a).toBeVisible();
  // Dropping a folder on a folder row selects that directory, not the active pane.
  const folder = left.getByRole("option", { name: /^folder/ });
  const nested = right.getByRole("option", { name: /^nested/ });
  await folder.click();
  const source = (await folder.boundingBox())!, target = (await nested.boundingBox())!;
  await page.mouse.move(source.x + 40, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(source.x + 70, source.y + source.height / 2, { steps: 3 });
  await page.keyboard.down("Shift");
  await page.mouse.move(target.x + 60, target.y + target.height / 2, { steps: 8 });
  await page.mouse.move(target.x + 62, target.y + target.height / 2);
  await page.mouse.up(); await page.keyboard.up("Shift");
  dialog = page.getByRole("dialog", { name: "移动到另一栏", exact: true });
  await expect(dialog).toContainText("nested");
  expect(await page.evaluate(() => (window as any).__dragFiles.writes.length)).toBe(2);
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__dragFiles.writes.length)).toBe(3);
  await expect.poll(() => page.evaluate(() => "folder" in (window as any).__dragFiles.files.source)).toBe(false);
  expect(await page.evaluate(() => "nested/folder/child.txt" in (window as any).__dragFiles.files.target)).toBe(true);
});

test("Mac 仅收到 Control 点击时仍显示文件和工具菜单，不执行默认操作", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("cross:custom-tools-v1", JSON.stringify([
    { id: "control", name: "右键工具", command: "tool", arguments: "", hint: "", icon: { kind: "preset", value: "code" } },
  ])));
  await setupRoadmapFileBrowser(page, { "from/a.txt": "a", "from/b.txt": "b" }, "MacIntel");
  const pane = page.getByRole("region", { name: "左侧目录", exact: true });
  const first = pane.getByRole("option", { name: /^a\.txt/ });
  await first.click();
  await page.getByRole("button", { name: "快速预览", exact: true }).click();
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  await expect(preview).toContainText("a.txt");
  const ctrlClick = { button: 0, ctrlKey: true, detail: 1, clientX: 200, clientY: 120 };
  // No native contextmenu event. The row's default action must stay suppressed.
  const second = pane.getByRole("option", { name: /^b\.txt/ });
  await second.dispatchEvent("click", ctrlClick);
  await expect(page.getByRole("menu", { name: "文件菜单", exact: true })).toBeVisible();
  await expect(preview).toContainText("a.txt");
  await page.keyboard.press("Escape");
  const tool = page.getByRole("button", { name: "右键工具", exact: true });
  await tool.dispatchEvent("click", ctrlClick);
  await expect(page.getByRole("menuitem", { name: "打开应用", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(preview).toContainText("a.txt");
});

test("桌面文件双击使用系统默认应用，本机主修饰键双击使用内置查看，Mac保留Control右键", async ({ page }) => {
  await page.addInitScript(() => {
    let id = 1;
    (window as any).__systemOpen = [];
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return id++; }, unregisterCallback() {},
      async invoke(command: string, args: any = {}) {
        if (command === "plugin:event|listen") return id++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [{ id: "root", name: "Root" }];
        if (command === "local_files_display_path") return "/fixture/" + (args.node ?? "");
        if (command === "local_files_list") return { nodes: args.node ? [] : [{ id: "a.txt", name: "a.txt", directory: false, size: 4, modifiedMs: 1 }, { id: "sub", name: "sub", directory: true, size: 0 }], next: null };
        if (command === "local_files_stat") return { size: 4, modifiedMs: 1 };
        if (command === "local_files_read") return { source: "text", size: 4, modifiedMs: 1, revision: "r", bom: false, lineEnding: "lf" };
        if (command === "local_files_open_external") { (window as any).__systemOpen.push(args); return true; }
        throw new Error(command);
      },
    };
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const file = left.getByRole("option", { name: /^a.txt/ });
  await file.dblclick();
  await expect.poll(() => page.evaluate(() => (window as any).__systemOpen)).toEqual([{ rootId: "root", node: "a.txt", chooseApplication: false }]);
  const view = page.getByRole("region", { name: "文件源码工作区", exact: true });
  await expect(view).toHaveCount(0);
  for (const modifier of ["ControlOrMeta"] as const) {
    await file.dblclick({ modifiers: [modifier] });
    await expect(view.locator(".cm-content")).toHaveText("text");
    await view.getByRole("button", { name: "返回文件浏览", exact: true }).click();
  }
  expect(await page.evaluate(() => (window as any).__systemOpen.length)).toBe(1);
  if (await page.evaluate(() => /Mac|iPhone|iPad|iPod/.test(navigator.platform))) {
    await file.click({ modifiers: ["Control"] });
    await expect(page.getByRole("menu", { name: "文件菜单", exact: true })).toBeVisible();
    await expect(view).toHaveCount(0);
    await page.keyboard.press("Escape");
  }
  await left.getByRole("option", { name: /^sub/ }).dblclick();
  await expect(left.getByRole("button", { name: "上级目录", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => (window as any).__systemOpen.length)).toBe(1);
});

test("文件拖到工具后冻结来源多选并预览命令，确认前不执行且拒绝伪造拖放", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("cross:custom-tools-v1", JSON.stringify([{ id: "edit", name: "外部编辑", command: "editor", arguments: "--new-window", hint: "打开文件", icon: { kind: "preset", value: "code" } }]));
    let id = 1;
    const state = { plans: [] as any[], runs: [] as any[] };
    (window as any).__toolDrop = state;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return id++; }, unregisterCallback() {},
      async invoke(command: string, args: any = {}) {
        if (command === "plugin:event|listen") return id++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [{ id: "source", name: "Source" }];
        if (command === "local_files_display_path") return "/source";
        if (command === "local_files_stat") return { size: 4, modifiedMs: 1 };
        if (command === "local_files_list") return { nodes: ["a.txt", "b.txt"].map(name => ({ id: name, name, directory: false, size: 4, modifiedMs: 1 })), next: null };
        if (command === "workbench_run_tool") {
          if (args.operation === "prepare") { state.plans.push(args); return { program: args.command, arguments: ["--new-window", ...args.selected.map((node: string) => "/source/" + node)], directory: "/source" }; }
          state.runs.push(args); return 123;
        }
        throw new Error(command);
      },
    };
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const a = left.getByRole("option", { name: /^a.txt/ });
  await a.click(); await left.getByRole("option", { name: /^b.txt/ }).click({ modifiers: ["ControlOrMeta"] });
  const tool = page.getByRole("button", { name: "外部编辑", exact: true });
  await a.dragTo(tool);
  const dialog = page.getByRole("dialog", { name: "工具执行", exact: true });
  await expect(dialog).toContainText('"/source/a.txt" "/source/b.txt"');
  expect(await page.evaluate(() => (window as any).__toolDrop.runs)).toEqual([]);
  expect(await page.evaluate(() => (window as any).__toolDrop.plans[0].arguments)).toEqual(["--new-window", "{files}"]);
  await dialog.getByRole("button", { name: "执行", exact: true }).click();
  await expect(dialog).toContainText("PID 123");
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  const forged = await page.evaluateHandle(() => { const data = new DataTransfer(); data.setData("application/x-nine-rings-browser-files", "forged"); return data; });
  await tool.dispatchEvent("drop", { dataTransfer: forged }); await forged.dispose();
  expect(await page.evaluate(() => (window as any).__toolDrop.plans.length)).toBe(1);
});


test("工具单击无参数直接启动，右键传文件并支持复制排列分隔和删除", async ({ page }) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("cross:custom-tools-v1") === null) {
      localStorage.setItem("cross:custom-tools-v1", JSON.stringify([{ id: "edit", name: "外部编辑", command: "editor", arguments: "--new-window", hint: "打开文件", icon: { kind: "preset", value: "code" } }]));
    }
    let id = 1;
    const state = { plans: [] as any[], runs: [] as any[] };
    (window as any).__toolDrop = state;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return id++; }, unregisterCallback() {},
      async invoke(command: string, args: any = {}) {
        if (command === "plugin:event|listen") return id++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [{ id: "source", name: "Source" }];
        if (command === "local_files_display_path") return "/source";
        if (command === "local_files_stat") return { size: 4, modifiedMs: 1 };
        if (command === "local_files_list") return { nodes: ["a.txt", "b.txt"].map(name => ({ id: name, name, directory: false, size: 4, modifiedMs: 1 })), next: null };
        if (command === "workbench_run_tool") {
          if (args.operation === "prepare") { state.plans.push(args); return { program: args.command, arguments: args.arguments.flatMap((argument: string) => argument === "{files}" ? args.selected.map((node: string) => "/source/" + node) : [argument]), directory: "/source" }; }
          state.runs.push(args); return 123;
        }
        throw new Error(command);
      },
    };
  });
  await page.goto("/cross.html");
  const tool = page.getByRole("button", { name: "外部编辑", exact: true });
  const dialog = page.getByRole("dialog", { name: "工具执行", exact: true });
  await tool.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "打开当前选中文件", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  if (await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform))) {
    await tool.click({ modifiers: ["Control"] });
    await expect(page.getByRole("menuitem", { name: "打开应用", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => (window as any).__toolDrop.runs.length)).toBe(0);
  }
  await tool.click();
  await expect.poll(() => page.evaluate(() => (window as any).__toolDrop.runs.length)).toBe(1);
  expect(await page.evaluate(() => (window as any).__toolDrop.runs[0].arguments)).toEqual([]);
  await expect(dialog).toHaveCount(0);
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("option", { name: /^a.txt/ }).click();
  await left.getByRole("option", { name: /^b.txt/ }).click({ modifiers: ["ControlOrMeta"] });
  await tool.click();
  await expect.poll(() => page.evaluate(() => (window as any).__toolDrop.runs.length)).toBe(2);
  expect(await page.evaluate(() => (window as any).__toolDrop.runs[1].arguments)).toEqual([]);
  await tool.click({ button: "right" });
  await page.getByRole("menuitem", { name: "打开当前选中文件", exact: true }).click();
  await expect(dialog).toContainText('"--new-window" "/source/a.txt" "/source/b.txt"');
  expect(await page.evaluate(() => (window as any).__toolDrop.runs.length)).toBe(2);
  await dialog.getByRole("button", { name: "执行", exact: true }).click();
  await expect(dialog).toContainText("PID 123");
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await tool.click({ button: "right" });
  await page.getByRole("menuitem", { name: "复制工具", exact: true }).click();
  const copy = page.getByRole("button", { name: "外部编辑 副本", exact: true });
  await expect(copy).toBeVisible();
  await copy.click({ button: "right" });
  await page.getByRole("menuitem", { name: "向左移动", exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("cross:custom-tools-v1")!)[0].name)).toBe("外部编辑 副本");
  await tool.click({ button: "right" });
  await page.getByRole("menuitem", { name: "在此前插入分隔符", exact: true }).click();
  const separator = page.getByRole("separator", { name: "分隔符", exact: true });
  const order = () => page.getByRole("group", { name: "工作台工具" }).locator("[data-workbench-tool-id]").evaluateAll(items => items.map(item => item.getAttribute("aria-label")));
  await expect.poll(order).toEqual(["外部编辑 副本", "分隔符", "外部编辑"]);
  const arm = async (item: typeof tool) => {
    await item.click({ button: "right" });
    await page.getByRole("menuitem", { name: "拖动调整位置", exact: true }).click();
    await expect(item).toHaveAttribute("data-tool-moving", "true");
  };
  const dragBefore = async (item: typeof tool, target: typeof tool) => {
    const from = (await item.boundingBox())!, to = (await target.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 3, to.y + to.height / 2, { steps: 10 });
    await expect(target).toHaveAttribute("data-tool-insertion", "before");
    await page.mouse.up();
    await expect(page.getByRole("button", { name: "取消移动工具", exact: true })).toHaveCount(0);
  };
  await arm(tool);
  await dragBefore(tool, copy);
  await expect.poll(order).toEqual(["外部编辑", "外部编辑 副本", "分隔符"]);
  await arm(separator);
  await dragBefore(separator, tool);
  await expect.poll(order).toEqual(["分隔符", "外部编辑", "外部编辑 副本"]);
  await arm(copy);
  await page.keyboard.press("Escape");
  await expect(copy).not.toHaveAttribute("data-tool-moving");
  await expect.poll(order).toEqual(["分隔符", "外部编辑", "外部编辑 副本"]);
  expect(await page.evaluate(() => (window as any).__toolDrop.runs.length)).toBe(3);
  await page.reload();
  await expect.poll(order).toEqual(["分隔符", "外部编辑", "外部编辑 副本"]);
  await separator.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "打开应用", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "删除分隔符", exact: true }).click();
  await expect(separator).toHaveCount(0);
  await copy.click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除此工具", exact: true }).click();
  await expect(copy).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("cross:custom-tools-v1")!)[0].arguments)).toBe("--new-window");
  await page.evaluate(() => { const original = Storage.prototype.setItem; (window as any).__restoreToolStorage = () => { Storage.prototype.setItem = original; }; Storage.prototype.setItem = function(key, value) { if (key === "cross:custom-tools-v1") throw new Error("storage denied"); original.call(this, key, value); }; });
  await tool.click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除此工具", exact: true }).click();
  await expect(tool).toBeVisible();
  await expect(page.locator(".workbench-tool-notice")).toContainText("无法保存工具");
  await page.evaluate(() => (window as any).__restoreToolStorage());
});


for (const { width, height, palette } of [{ width: 1280, height: 800, palette: "light" }, { width: 390, height: 620, palette: "mono-aware" }]) {
  test(`工具栏工具弹层内拖动命令和分隔符，切换表单时尺寸固定 ${palette}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(() => {
      const key = "cross:custom-tools-v1";
      if (localStorage.getItem(key)) return;
      const icon = { kind: "preset", value: "document" };
      localStorage.setItem(key, JSON.stringify([
        { id: "first", name: "命令甲", command: "utility", arguments: "", hint: "", icon },
        { id: "separator", name: "分组线", kind: "separator", command: "", arguments: "", hint: "", icon },
        { id: "last", name: "命令乙", command: "utility", arguments: "", hint: "", icon },
      ]));
    });
    await page.goto("/cross.html");
    await displayWorkbenchPalette(page, palette);
    if (width < 600) await page.getByRole("button", { name: "更多工具", exact: true }).click();
    const open = page.getByRole("button", { name: "添加工具", exact: true });
    await open.click();
    const dialog = page.getByRole("dialog", { name: "工具栏工具", exact: true });
    const aside = dialog.getByRole("complementary", { name: "已配置工具", exact: true });
    const first = aside.getByRole("button", { name: "命令甲", exact: true });
    const separator = aside.getByRole("button", { name: "分组线（分隔符）", exact: true });
    const last = aside.getByRole("button", { name: "命令乙", exact: true });
    const field = dialog.getByRole("textbox", { name: "工具名称", exact: true });
    const command = dialog.getByRole("textbox", { name: "工具命令", exact: true });
    const save = dialog.getByRole("button", { name: "保存工具", exact: true });
    const order = () => aside.locator("[data-workbench-tool-id]").evaluateAll(rows => rows.map(row => row.getAttribute("data-workbench-tool-id")));
    const shape = await dialog.boundingBox();
    const stable = async () => {
      await expect.poll(() => dialog.boundingBox()).toEqual(shape);
      await expect(save).toBeInViewport({ ratio: 1 });
    };
    await separator.click();
    await expect(command).toHaveCount(0);
    await stable();
    await first.click();
    await expect(command).toBeVisible();
    await stable();
    await field.fill("未保存的名称");

    const drag = async (from: Locator, to: Locator, end: "before" | "after") => {
      const origin = (await from.boundingBox())!, target = (await to.boundingBox())!;
      await page.mouse.move(origin.x + origin.width / 2, origin.y + origin.height / 2);
      await page.mouse.down();
      await page.mouse.move(target.x + target.width / 2, target.y + target.height * (end === "before" ? .35 : .65), { steps: 8 });
      await expect(to).toHaveAttribute("data-tool-insertion", end);
    };
    await drag(separator, first, "before");
    await page.mouse.up();
    await expect.poll(order).toEqual(["separator", "first", "last"]);
    await expect(field).toHaveValue("未保存的名称");
    await drag(first, last, "after");
    const lastBounds = (await last.boundingBox())!;
    const blank = lastBounds.y + lastBounds.height + 1;
    await page.mouse.move(lastBounds.x + lastBounds.width / 2, blank);
    await expect(last).toHaveAttribute("data-tool-insertion", "after");
    await page.mouse.up();
    await expect.poll(order).toEqual(["separator", "last", "first"]);
    await drag(last, separator, "before");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect.poll(order).toEqual(["separator", "last", "first"]);
    await expect(field).toHaveValue("未保存的名称");
    await stable();
    await page.reload();
    if (width < 600) await page.getByRole("button", { name: "更多工具", exact: true }).click();
    await open.click();
    await expect.poll(order).toEqual(["separator", "last", "first"]);
    await expect(field).toHaveValue("");
  });
}

test("工具栏工具列表拖拽靠近底边时可滚动至后续工具", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 540 });
  await page.addInitScript(() => {
    const icon = { kind: "preset", value: "document" };
    const tools = Array.from({ length: 30 }, (_, i) => ({ id: String(i), name: `工具 ${i}`, command: "utility", arguments: "", hint: "", icon }));
    localStorage.setItem("cross:custom-tools-v1", JSON.stringify(tools));
  });
  await page.goto("/cross.html");
  await page.getByRole("button", { name: "更多工具", exact: true }).click();
  await page.getByRole("button", { name: "添加工具", exact: true }).click();
  const list = page.getByRole("complementary", { name: "已配置工具", exact: true }).locator(".workbench-tool-config-list");
  const first = list.getByRole("button", { name: "工具 0", exact: true });
  const bounds = (await list.boundingBox())!;
  const start = (await first.boundingBox())!;
  const x = bounds.x + bounds.width / 2;
  await page.mouse.move(x, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, bounds.y + bounds.height - 5, { steps: 8 });
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(45);
  await page.mouse.move(x, bounds.y + bounds.height / 2);
  await expect(list.locator("[data-tool-insertion]")).toHaveCount(1);
  await page.mouse.up();
  await expect(list.getByRole("button").first()).toHaveAccessibleName("工具 1");
});

test("点击列头空白可排序，拖动列边界只调整宽度", async ({ page }) => {
  await page.goto("/cross.html");
  await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  const expectSortHighlight = async (pane: Locator, sorted: Locator) => {
    const activeTab = pane.locator('.file-browser-tab [role="tab"][aria-selected="true"]');
    await expect(activeTab).toBeVisible();
    const color = await activeTab.evaluate(tab => getComputedStyle(tab).backgroundColor);
    expect(color).not.toBe("rgba(0, 0, 0, 0)");
    await expect(sorted).toHaveCSS("background-color", color);
    await expect(sorted).toHaveCSS("box-shadow", "none");
  };
  await expect(left.getByRole("option", { name: /^alpha\.c/ })).toBeVisible();
  for (const palette of ["light", "dark", "calm"]) {
    await displayWorkbenchPalette(page, palette);
    await expectSortHighlight(right, right.locator('.file-browser-column > button[aria-pressed="true"]'));
    for (const label of ["类型", "大小", "修改时间", "名称"]) {
      const button = left.getByRole("button", { name: `按${label}排序`, exact: true });
      for (const arrow of ["↑", "↓"]) {
        const spot = await button.evaluate(element => {
          const column = element.parentElement!.getBoundingClientRect();
          const label = document.createRange();
          label.selectNodeContents(element);
          return { x: column.right - 10, y: column.top + column.height / 2, labelEnd: label.getBoundingClientRect().right };
        });
        expect(spot.x).toBeGreaterThan(spot.labelEnd);
        await page.mouse.click(spot.x, spot.y);
        await expect(button).toHaveText(`${label} ${arrow}`);
        await expect(button).toHaveAttribute("aria-pressed", "true");
        await expectSortHighlight(left, button);
        const backgrounds = await left.locator(".file-browser-column > button").evaluateAll(buttons =>
          buttons.map(button => [button.getAttribute("aria-pressed"), getComputedStyle(button).backgroundColor]));
        expect(backgrounds.filter(([pressed, color]) => pressed === "true" && color !== "rgba(0, 0, 0, 0)")).toHaveLength(1);
      }
    }
    const handle = left.getByRole("separator", { name: "调整名称列宽", exact: true });
    const initial = Number(await handle.getAttribute("aria-valuenow"));
    const bounds = (await handle.boundingBox())!;
    const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 24, y, { steps: 4 });
    await page.mouse.up();
    await expect(handle).toHaveAttribute("aria-valuenow", String(initial + 24));
    const name = left.getByRole("button", { name: "按名称排序", exact: true });
    await expect(name).toHaveText("名称 ↓");
    await handle.dblclick();
    await expect(handle).toHaveAttribute("aria-valuenow", String(initial));
    await expect(name).toHaveText("名称 ↓");
  }
});

test("表头显示列即时生效，保留隐藏列排序和滚动时的入口", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/a.txt": "a", "from/long.txt": "longer", "to/b.txt": "b" });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  const button = left.getByRole("button", { name: "显示列", exact: true });
  const menu = page.getByRole("menu", { name: "显示列", exact: true });
  const column = (label: string) => menu.getByRole("menuitemcheckbox", { name: new RegExp(`^${label}`) });
  const sorted = left.getByRole("button", { name: "按大小排序", exact: true });
  await sorted.click();
  await sorted.click();
  await button.click();
  await expect(menu).toContainText("应用于使用统一默认设置的栏");
  await expect(column("名称")).toBeChecked();
  await expect(column("名称")).toBeDisabled();
  for (const label of ["类型", "大小", "修改时间"]) await column(label).click();
  await expect(menu).toBeVisible();
  await expect(menu).toContainText("当前按大小降序");
  await expect(left.locator(".file-browser-column > button")).toHaveText(["名称"]);
  await expect(right.locator(".file-browser-column > button")).toHaveText(["名称 ↑"]);
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await page.reload();
  const name = left.getByRole("button", { name: "按名称排序", exact: true });
  await name.click({ button: "right" });
  await expect(column("大小")).not.toBeChecked();
  for (const label of ["类型", "大小", "修改时间"]) await column(label).click();
  await expect(sorted).toHaveAttribute("aria-pressed", "true");
  await expect(sorted).toHaveText("大小 ↓");
  await page.keyboard.press("Escape");
  const handle = left.getByRole("separator", { name: "调整名称列宽", exact: true });
  for (let index = 0; index < 8; index++) await handle.press("ArrowRight");
  const position = (await button.boundingBox())!.x;
  const list = left.getByRole("listbox");
  await list.evaluate(element => { element.scrollLeft = 300; });
  await expect.poll(() => list.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  expect((await button.boundingBox())!.x).toBeCloseTo(position, 0);
  await button.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await right.getByRole("button", { name: "按修改时间排序", exact: true }).click();
  await right.getByRole("button", { name: "显示列", exact: true }).click();
  await column("修改时间").click();
  await expect(menu).toContainText("当前按修改时间升序");
  await expect.poll(() => menu.evaluate(element => element.getBoundingClientRect().right)).toBeLessThanOrEqual(page.viewportSize()!.width - 7);
});

test("双击分隔条后窄栏优先显示名称，等宽后恢复手动列宽", async ({ page }) => {
  const long = "这是一个特别长的文件名称".repeat(6) + ".txt";
  await setupRoadmapFileBrowser(page, { "from/a.txt": "left", ["to/" + long]: "long", "to/build-results.md": "medium" });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  const name = right.getByRole("separator", { name: "调整名称列宽", exact: true });
  const size = right.getByRole("separator", { name: "调整大小列宽", exact: true });
  const width = async () => Number(await name.getAttribute("aria-valuenow"));
  await expect(right.getByRole("option", { name: /^build-results/ })).toBeVisible();
  await size.press("ArrowRight");
  const originalSize = Number(await size.getAttribute("aria-valuenow"));
  const originalName = await width();
  const splitter = page.getByRole("separator", { name: "双栏宽度", exact: true });
  await splitter.dblclick();
  await expect(splitter).toHaveAttribute("aria-valuenow", "75");
  await expect.poll(async () => Number(await size.getAttribute("aria-valuenow"))).toBeLessThan(originalSize);
  const list = right.getByRole("listbox");
  const nameText = (prefix: string) => right.getByRole("option", { name: new RegExp(`^${prefix}`) }).locator(".file-browser-name-text");
  await expect.poll(() => nameText("build-results").evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  expect(await nameText("这是一个").evaluate(element => element.scrollWidth - element.clientWidth)).toBeGreaterThan(0);
  expect(await list.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await splitter.dblclick();
  await expect(splitter).toHaveAttribute("aria-valuenow", "50");
  await expect(size).toHaveAttribute("aria-valuenow", String(originalSize));
  await expect(name).toHaveAttribute("aria-valuenow", String(originalName));
  await name.dblclick();
  await expect.poll(width).toBeGreaterThan(originalName);
  await right.getByRole("button", { name: "按名称排序", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(name).toBeFocused();
  await expect.poll(() => list.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  await name.press("Home");
  await expect(name).toHaveAttribute("aria-valuenow", String(originalName));
});

for (const locale of ["en-US", "de-DE"]) test.describe(`日期列测量 ${locale}`, () => {
  test.use({ locale });
  test("修改时间按实际文本收紧，表头行对齐且手动宽度优先", async ({ page }) => {
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
    const left = page.getByRole("region", { name: "左侧目录", exact: true });
    const row = left.getByRole("option", { name: /alpha.c/ });
    await expect(row).toBeVisible();
    const geometry = () => row.evaluate(element => {
      const cell = element.lastElementChild!, header = element.closest(".file-browser-pane")!.querySelector(".file-browser-column:last-child")!;
      const range = document.createRange(); range.selectNodeContents(cell);
      return { gap: cell.getBoundingClientRect().width - range.getBoundingClientRect().width, header: header.getBoundingClientRect().left, body: cell.getBoundingClientRect().left };
    });
    await expect.poll(async () => (await geometry()).gap).toBeLessThan(11);
    expect((await geometry()).gap).toBeGreaterThanOrEqual(7);
    expect(Math.abs((await geometry()).header - (await geometry()).body)).toBeLessThan(1);
    await left.getByRole("button", { name: "按修改时间排序", exact: true }).click();
    await expect.poll(async () => (await geometry()).gap).toBeLessThan(11);
    const resize = left.getByRole("separator", { name: "调整修改时间列宽", exact: true });
    await resize.focus(); await resize.press("ArrowRight");
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("cross:nr:file-browser-columns:0")!).autoModified)).toBe(false);
    const manual = Number(await resize.getAttribute("aria-valuenow"));
    await left.getByRole("button", { name: "按名称排序", exact: true }).click();
    await expect(resize).toHaveAttribute("aria-valuenow", String(manual));
    await resize.dblclick();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("cross:nr:file-browser-columns:0")!).autoModified)).toBe(true);
    await expect.poll(async () => (await geometry()).gap).toBeLessThan(11);
  });
});

test("文件与目录路径延迟显示，滚动停止后按光标下的新条目恢复", async ({ page }) => {
  await page.addInitScript(() => {
    let id = 1;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return id++; }, unregisterCallback() {},
      async invoke(command: string) {
        if (command === "plugin:event|listen") return id++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [{ id: "source", name: "Source" }];
        if (command === "local_files_display_path") return "/authorized/Directory with spaces/Quite a long directory name";
        if (command === "local_files_stat") return { size: 4, modifiedMs: 1 };
        if (command === "local_files_list") return { nodes: Array.from({ length: 80 }, (_, n) => ({ id: `item_${String(n).padStart(3, "0")}_long_name.txt`, name: `item_${String(n).padStart(3, "0")}_long_name.txt`, directory: n === 0, size: 4, modifiedMs: 1 })), next: null };
        throw new Error(command);
      },
    };
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const first = left.getByRole("option", { name: /^item_000/ });
  await expect(first).toHaveAttribute("data-tooltip-path", /authorized/);
  const box = (await first.boundingBox())!, x = box.x + 80, y = box.y + box.height / 2;
  const hint = page.locator(".quick-tooltip-path");
  const second = left.getByRole("option", { name: /^item_001/ });
  const secondBox = (await second.boundingBox())!;
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 500));
  await page.mouse.move(x, y);
  await page.clock.runFor(250);
  await expect(hint).toHaveCount(0);
  await page.mouse.move(x, secondBox.y + secondBox.height / 2);
  await page.clock.runFor(250);
  await expect(hint).toHaveCount(0);
  await page.clock.runFor(150);
  await expect(hint).toHaveText(/item_001_long_name\.txt$/);
  await page.mouse.move(x, y);
  await page.clock.runFor(250);
  await expect(hint).toHaveCount(0);
  await page.clock.runFor(150);
  await page.clock.resume();
  await expect(hint).toHaveText("/authorized/Directory with spaces/Quite a long directory name/item_000_long_name.txt");
  await expect.poll(async () => {
    const name = (await first.locator(".file-browser-name-text").boundingBox())!;
    const popup = (await hint.boundingBox())!;
    // Long paths clamp at the viewport edge rather than following the pointer.
    return Math.abs(popup.x - Math.max(8, Math.min(name.x, (page.viewportSize()!.width - popup.width - 8))));
  }).toBeLessThan(1);
  expect(await hint.evaluate(element => element.getBoundingClientRect().height <= Number.parseFloat(getComputedStyle(element).lineHeight) + 12)).toBe(true);
  const position = (await hint.boundingBox())!;
  await page.mouse.move(x + 60, y);
  await expect.poll(async () => Math.abs((await hint.boundingBox())!.x - position.x)).toBeLessThan(1);
  await page.mouse.move(x, y);
  const old = await hint.textContent();
  for (let n = 0; n < 3; n++) {
    await page.mouse.wheel(0, 96);
    await expect(hint).toHaveCount(0);
  }
  await expect.poll(() => left.getByRole("listbox").evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  // Wheel momentum can continue after scrollTop first changes; compare against the
  // live hit target when the idle hint appears, not a mid-scroll snapshot.
  await expect.poll(() => page.evaluate(({ x, y, old }) => {
    const current = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-tooltip-path]")?.dataset.tooltipPath;
    return Boolean(current && current !== old && document.querySelector(".quick-tooltip-path")?.textContent === current);
  }, { x, y, old })).toBe(true);
  await page.mouse.move(1, 1);
  await expect(hint).toHaveCount(0);
});

test("大量目录标签使用4px横向滚动条并保留触控板滚动", async ({ page }) => {
  await page.goto("/cross.html");
  await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  for (let n = 0; n < 10; n++) await left.getByRole("button", { name: "新建目录标签", exact: true }).click();
  const tabs = left.getByRole("tablist", { name: "左栏目录标签", exact: true });
  await expect.poll(() => tabs.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  const hasWebKitTrack = await tabs.evaluate(() => CSS.supports("selector(::-webkit-scrollbar)"));
  if (hasWebKitTrack) expect(await tabs.evaluate(element => getComputedStyle(element, "::-webkit-scrollbar").height)).toBe("4px");
  await expect(tabs).toHaveCSS("overflow-x", "auto");
  expect(await tabs.evaluate(element => getComputedStyle(element).overflowY)).toBe("hidden");
  await tabs.evaluate(element => { element.scrollLeft = 0; });
  await tabs.hover(); await page.mouse.wheel(200, 0);
  await expect.poll(() => tabs.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
});

async function loadSnapshot(page: Page, files: { path: string; content: string | number[] }[]) {
  await page.getByLabel("选择目录快照", { exact: true }).evaluate((element, files) => {
    const transfer = new DataTransfer();
    for (const { path, content } of files) {
      const file = new File([typeof content === "string" ? content : Uint8Array.from(content)], path.split("/").pop()!);
      Object.defineProperty(file, "webkitRelativePath", { value: path });
      transfer.items.add(file);
    }
    (element as HTMLInputElement).files = transfer.files;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }, files);
}

function loadTextSnapshot(page: Page, relativePath: string, source: string) {
  return loadSnapshot(page, [{ path: relativePath, content: source }]);
}

test("活动列表选中背景更明显，非活动侧保留淡色选择并随焦点交换", async ({ page }) => {
  await page.goto("/cross.html");
  await loadTextSnapshot(page, "selection-fixture/alpha.c", "int alpha;\n");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  const leftRow = left.getByRole("option", { name: /alpha.c/ });
  const rightRow = right.getByRole("option", { name: /alpha.c/ });
  await expect(leftRow).toBeVisible();
  await chooseGrantedRoot(right, "selection-fixture（本次授权）");
  await leftRow.click();
  await rightRow.click();
  for (const label of ["柔和浅色", "柔和深色", "清雅", "物哀"]) {
    await selectBrowserPalette(page, label);
    const strength = async () => page.locator('.file-browser-row[aria-selected="true"]').evaluateAll(rows => rows.map(row => {
      const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d")!;
      context.fillStyle = getComputedStyle(row).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data[3];
    }));
    await right.getByRole("listbox").focus();
    await expect.poll(async () => { const [a, b] = await strength(); return b > a && a > 0; }).toBe(true);
    await left.getByRole("listbox").focus();
    await expect.poll(async () => { const [a, b] = await strength(); return a > b && b > 0; }).toBe(true);
    await expect(leftRow).toHaveAttribute("aria-selected", "true");
    await expect(rightRow).toHaveAttribute("aria-selected", "true");
  }
});

test.describe("Retina 扩展预览", () => {
  test.use({ deviceScaleFactor: 2 });
test("扩展预览支持 PDF 翻页缩放和 Markdown 渲染原文切换", async ({ page }) => {
  // Reproduce the native WKWebView failure path: PDF must not fetch a Blob URL.
  const blobRequests: string[] = [];
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("blob:")) return Promise.reject(new Error("Blob URL requests unavailable"));
      return fetch(input, init);
    };
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (...args: Parameters<typeof open>) {
      if (String(args[1]).startsWith("blob:")) throw new Error("Blob URL requests unavailable");
      return open.apply(this, args);
    };
  });
  page.on("request", request => { if (request.url().startsWith("blob:")) blobRequests.push(request.url()); });
  const { PDFDocument, StandardFonts, PDFName, PDFString } = await import("pdf-lib");
  const pdf = await PDFDocument.create(); const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const text of ["First PDF page", "Second PDF page"]) pdf.addPage([400, 300]).drawText(text, { x: 30, y: 230, size: 18, font });
  const outline = pdf.context.obj({ Type: "Outlines" }); const outlineRef = pdf.context.register(outline);
  const entry = pdf.context.register(pdf.context.obj({ Title: PDFString.of("Second section"), Parent: outlineRef, Dest: [pdf.getPage(1).ref, "Fit"] }));
  outline.set(PDFName.of("First"), entry); outline.set(PDFName.of("Last"), entry); outline.set(PDFName.of("Count"), pdf.context.obj(1)); pdf.catalog.set(PDFName.of("Outlines"), outlineRef);
  pdf.getPage(0).node.set(PDFName.of("Annots"),pdf.context.obj([pdf.context.register(pdf.context.obj({Type:"Annot",Subtype:"Link",Rect:[25,225,200,255],Dest:[pdf.getPage(1).ref,"Fit"],Border:[0,0,0]}))]));
  const folder = await mkdtemp(join(tmpdir(), "nr-preview-formats-"));
  try {
    await writeFile(join(folder, "sample.pdf"), await pdf.save());
    await writeFile(join(folder, "sample.md"), "# Rendered heading\n\n**bold content**\n\n- first item\n- second item\n\n[Local link](other.md)\n\n![private](nr-image://private)\n\n1. ordered first\n2. ordered second\n\n" + Array.from({ length: 120 }, (_, n) => `paragraph ${n} with enough text for reading position`).join("\n\n"));
    await writeFile(join(folder, "broken.pdf"), "%PDF-invalid");
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
    const left = page.getByRole("region", { name: "左侧目录", exact: true });
    await left.getByRole("option", { name: /^sample.pdf/ }).click();
    await page.getByRole("button", { name: "快速预览", exact: true }).click();
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    await selectPdfMode(preview, false);
    await expect(preview.locator(".textLayer")).toContainText("First PDF page");
    const resolution = await preview.locator("canvas").evaluate(element => ({ pixels: element.width, css: parseFloat(element.style.width), total: element.width * element.height }));
    expect(resolution.pixels / resolution.css).toBeGreaterThan(1.95);
    expect(resolution.total).toBeLessThanOrEqual(12_000_000);

    await preview.getByRole("link",{name:"跳转到 PDF 内部链接",exact:true}).click();
    await expect(preview.locator(".textLayer")).toContainText("Second PDF page");
    await preview.getByRole("button",{name:"返回阅读位置",exact:true}).click();
    await expect(preview.locator(".textLayer")).toContainText("First PDF page");
    const bodyBounds = await preview.getByLabel("PDF 内容", { exact: true }).boundingBox();
    await openPreviewReaderPanel(preview, "PDF", "目录");
    const outlineSearch = preview.getByRole("searchbox", { name: "筛选 PDF 目录" });
    await expect(outlineSearch).toBeFocused();
    expect(await preview.getByLabel("PDF 内容", { exact: true }).boundingBox()).toEqual(bodyBounds);
    await preview.getByRole("button", { name: "PDF 缩略图", exact: true }).click();
    await expect(preview.getByLabel("PDF 页缩略图")).toBeVisible();
    await preview.getByRole("group", { name: "PDF 导航视图" }).getByRole("button", { name: "目录", exact: true }).click();
    await outlineSearch.fill("missing");
    await expect(preview.getByRole("button", { name: "Second section", exact: true })).toBeHidden();
    await outlineSearch.fill("second");
    await outlineSearch.press("Enter");
    await expect(preview.locator(".textLayer")).toContainText("Second PDF page");
    await preview.getByRole("button", { name: "PDF 上一页", exact: true }).click();
    await expect(preview.locator(".textLayer")).toContainText("First PDF page");
    await preview.getByRole("button", { name: "PDF 下一页", exact: true }).click();
    await expect(preview.locator(".textLayer")).toContainText("Second PDF page");
    await expect(preview.getByRole("spinbutton", { name: "PDF 页码" })).toHaveValue("2");
    await openPreviewReaderPanel(preview, "PDF", "阅读设置");
    await preview.getByRole("combobox", { name: "PDF 缩放" }).selectOption("2");
    await expect(preview.locator(".textLayer")).toContainText("Second PDF page");
    await openPreviewReaderPanel(preview, "PDF", "查找");
    await preview.getByRole("textbox", { name: "PDF 查找文本", exact: true }).fill("First PDF");
    await preview.getByRole("button", { name: "查找", exact: true }).click();
    await expect(preview.getByLabel("PDF 查找结果").getByRole("button")).toHaveCount(1);
    await preview.getByLabel("PDF 查找结果").getByRole("button").click();
    await expect(preview.locator(".file-browser-pdf-match")).toHaveText("First PDF");
    await expect(preview.locator(".textLayer")).toContainText("First PDF page");
    await preview.getByRole("button", { name: "PDF 下一页", exact: true }).click();
    await expect(preview.locator(".textLayer")).toContainText("Second PDF page");
    await preview.getByRole("button", { name: "关闭快速预览", exact: true }).click();
    await page.getByRole("button", { name: "快速预览", exact: true }).click();
    await expect(preview.locator(".textLayer")).toContainText("Second PDF page");
    await openPreviewReaderPanel(preview, "PDF", "阅读设置");
    await expect(preview.getByRole("combobox", { name: "PDF 缩放" })).toHaveValue("2");
    await preview.getByRole("button", { name: "关闭快速预览", exact: true }).click();
    await page.setViewportSize({ width: 780, height: 600 });
    await left.getByRole("option", { name: /^sample.md/ }).click();
    await page.getByRole("button", { name: "快速预览", exact: true }).click();
    await expect(preview.getByRole("heading", { name: "Rendered heading" })).toBeVisible();
    await expect(preview.locator("strong").filter({ hasText: "bold content" })).toBeVisible();
    await preview.getByRole("link", { name: "Local link", exact: true }).click();
    await expect(page).toHaveURL(/cross\.html$/);
    await expect(preview.getByRole("status")).toContainText("无法打开 Markdown 链接");
    expect((await page.evaluate(() => indexedDB.databases())).map(db => db.name)).not.toContain("nine_rings");
    const markerFont = await preview.locator("ol > li").first().evaluate(element => ({ marker: getComputedStyle(element, "::before").fontSize, text: getComputedStyle(element.querySelector("p")!).fontSize }));
    expect(markerFont.marker).toBe(markerFont.text);
    const mode = preview.getByRole("button", { name: /^切换到 Markdown/ });
    const bounds = (await preview.boundingBox())!;
    const modeBounds = (await mode.boundingBox())!;
    expect(modeBounds.x).toBeGreaterThanOrEqual(bounds.x);
    expect(modeBounds.x + modeBounds.width).toBeLessThanOrEqual(bounds.x + bounds.width);
    expect(await mode.textContent()).toBe("");
    const renderedScroll = preview.locator(".markdown-preview-scroll");
    await preview.locator("p").filter({ hasText: /^paragraph 20 / }).evaluate(element => {
      const root = element.closest<HTMLElement>(".markdown-preview-scroll")!;
      root.scrollTop += element.getBoundingClientRect().top - root.getBoundingClientRect().top;
    });
    await mode.click();
    const raw = preview.getByLabel("预览文本", { exact: true });
    await expect.poll(() => raw.evaluate(element => {
      const text = element.firstChild!; const from = element.textContent!.indexOf("paragraph 20 ");
      const range = document.createRange(); range.setStart(text, from); range.setEnd(text, from + 1);
      return Math.abs(range.getBoundingClientRect().top - element.getBoundingClientRect().top);
    })).toBeLessThan(45);
    await raw.evaluate(element => {
      const from = element.textContent!.indexOf("paragraph 40 "); const range = document.createRange();
      range.setStart(element.firstChild!, from); range.setEnd(element.firstChild!, from + 1);
      element.scrollTop += range.getBoundingClientRect().top - element.getBoundingClientRect().top;
    });
    await mode.click();
    const targetParagraph = preview.locator("p").filter({ hasText: /^paragraph 40 / });
    await expect.poll(async () => Math.abs((await targetParagraph.boundingBox())!.y - (await renderedScroll.boundingBox())!.y)).toBeLessThan(45);

    await preview.getByRole("button", { name: "关闭快速预览", exact: true }).click();
    await left.getByRole("option", { name: /^sample.md/ }).dblclick();
    await expect(page.getByRole("heading", { name: "Rendered heading" })).toBeVisible();
    const fullRendered = page.locator(".note-editor-scroll");
    await page.locator("p").filter({ hasText: /^paragraph 20 / }).evaluate(element => {
      const root = element.closest<HTMLElement>(".note-editor-scroll")!;
      root.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
      const top = Math.max(root.getBoundingClientRect().top, root.querySelector(":scope > .note-editor-sticky")?.getBoundingClientRect().bottom ?? 0);
      root.scrollTop += element.getBoundingClientRect().top - top;
    });
    await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
    const codeScroll = page.locator(".cm-scroller");
    const codeLine = page.locator(".cm-line").filter({ hasText: /^paragraph 20 / });
    await expect.poll(async () => Math.abs((await codeLine.boundingBox())!.y - (await codeScroll.boundingBox())!.y)).toBeLessThan(45);
    await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
    await expect.poll(async () => Math.abs((await page.locator("p").filter({ hasText: /^paragraph 20 / }).boundingBox())!.y - (await fullRendered.evaluate(root => Math.max(root.getBoundingClientRect().top, root.querySelector(":scope > .note-editor-sticky")?.getBoundingClientRect().bottom ?? 0))))).toBeLessThan(70);

    await page.getByRole("button", { name: "返回文件浏览", exact: true }).click();
    // Full-view PDF follows the same shared renderer, and unsupported PDFs remain closable.
    await left.getByRole("option", { name: /^sample.pdf/ }).dblclick();
    await expect(preview.locator(".textLayer")).toContainText("Second PDF page");
    await preview.getByRole("button", { name: "返回文件浏览", exact: true }).click();
    await left.getByRole("option", { name: /^broken.pdf/ }).dblclick();
    await expect(preview.getByRole("status")).toContainText("无法预览此 PDF");
    await preview.getByRole("button", { name: "返回文件浏览", exact: true }).click();
    await expect(left).toBeVisible();
    expect(blobRequests).toEqual([]);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

});

test("内置编辑器的Markdown按内容锚点切换，编辑后仍提供两种模式", async ({ page }) => {
  const source = process.env.NR_PREVIEW_MARKDOWN_FIXTURE
    ? await readFile(process.env.NR_PREVIEW_MARKDOWN_FIXTURE, "utf8")
    : "# Framework\n\n" + Array.from({ length: 6 }, (_, section) => `## Module ${section}\n\n> **Purpose**: 中英文信息与表达。\n\n1. First idea\n   - nested information with **emphasis**\n   - second detail\n2. Next idea\n\n${"A long paragraph for wrapping and source mapping. ".repeat(12)}\n`).join("\n");
  const headings = [...source.matchAll(/^## (.+)$/gm)];
  const target = headings[Math.floor(headings.length / 2)][1];
  await page.addInitScript(source => {
    let id = 1;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return id++; }, unregisterCallback() {},
      async invoke(command: string, args: unknown) {
        if (command === "plugin:event|listen") return id++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        const size = new TextEncoder().encode(source).length;
        if (command === "workbench_toggle_maximize") { (window as any).__zoomCount = ((window as any).__zoomCount ?? 0) + 1; return; }
        if (command === "local_files_open_external") { (window as any).__externalOpen = args; return true; }
        if (command === "local_files_roots") return [{ id: "framework", name: "Documents" }];
        if (command === "local_files_display_path") return "/fixture/Documents";
        if (command === "local_files_list") return { nodes: [{ id: "Cognitive & Information Encoding Framework.md", name: "Cognitive & Information Encoding Framework.md", directory: false, size, modifiedMs: 1 }], next: null };
        if (command === "local_files_stat") return { size, modifiedMs: 1 };
        if (command === "local_files_read") return { source, size, modifiedMs: 1, revision: "base", bom: false, lineEnding: "lf" };
        throw new Error(command);
      },
    };
  }, source);
  await page.setViewportSize({ width: 780, height: 600 });
  await page.goto("/cross.html");
  const row = page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^Cognitive/ });
  await row.click();
  await page.getByRole("button", { name: "快速预览", exact: true }).click();
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  await preview.getByRole("heading", { name: target, exact: true }).evaluate(element => {
    const root = element.closest<HTMLElement>(".markdown-preview-scroll")!;
    root.scrollTop += element.getBoundingClientRect().top - root.getBoundingClientRect().top;
  });
  await preview.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect.poll(() => preview.getByLabel("预览文本", { exact: true }).evaluate((element, target) => {
    const from = element.textContent!.indexOf("## " + target);
    const range = document.createRange(); range.setStart(element.firstChild!, from); range.setEnd(element.firstChild!, from + 1);
    return Math.abs(range.getBoundingClientRect().top - element.getBoundingClientRect().top);
  }, target)).toBeLessThan(45);
  await preview.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect.poll(async () => Math.abs((await preview.getByRole("heading", { name: target, exact: true }).boundingBox())!.y - (await preview.locator(".markdown-preview-scroll").boundingBox())!.y)).toBeLessThan(70);
  const listParagraph = preview.locator("ul li p").first();
  const token = (await listParagraph.locator("[data-reading-text-start]").first().textContent())!.trim();
  await listParagraph.evaluate(element => {
    const root = element.closest<HTMLElement>(".markdown-preview-scroll")!;
    root.scrollTop += element.getBoundingClientRect().top - root.getBoundingClientRect().top;
  });
  await preview.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect.poll(() => preview.getByLabel("预览文本", { exact: true }).evaluate((element, token) => {
    const from = element.textContent!.indexOf(token);
    const range = document.createRange(); range.setStart(element.firstChild!, from); range.setEnd(element.firstChild!, from + 1);
    return Math.abs(range.getBoundingClientRect().top - element.getBoundingClientRect().top);
  }, token)).toBeLessThan(45);
  await preview.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect.poll(async () => Math.abs((await listParagraph.boundingBox())!.y - (await preview.locator(".markdown-preview-scroll").boundingBox())!.y)).toBeLessThan(70);
  await preview.getByRole("button", { name: "关闭快速预览", exact: true }).click();
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "打开方式", exact: true }).hover();
  await page.getByRole("menuitem", { name: "内置编辑器", exact: true }).click();
  const heading = page.locator(".workbench-rendered-session .editor-content h2").filter({ hasText: target }).first();
  await expect(heading).toBeVisible();
  const external = page.getByRole("button", { name: "使用默认应用打开", exact: true });
  const title = page.locator(".workbench-rendered-session .document-title-preview");
  await title.dblclick();
  await expect.poll(() => page.evaluate(() => (window as any).__zoomCount)).toBe(1);
  await title.dblclick();
  await expect.poll(() => page.evaluate(() => (window as any).__zoomCount)).toBe(2);
  await external.dispatchEvent("dblclick");
  expect(await page.evaluate(() => (window as any).__zoomCount)).toBe(2);
  await external.click();
  await expect.poll(() => page.evaluate(() => (window as any).__externalOpen)).toEqual({ rootId: "framework", node: "Cognitive & Information Encoding Framework.md", chooseApplication: false });
  const closePreview = page.getByRole("button", { name: "返回文件浏览", exact: true });
  await expect(closePreview).toBeVisible();
  expect((await closePreview.boundingBox())!.x).toBeGreaterThan((await external.boundingBox())!.x);
  await heading.evaluate(element => {
    const root = element.closest<HTMLElement>(".note-editor-scroll")!;
    root.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    const top = Math.max(root.getBoundingClientRect().top, root.querySelector(":scope > .note-editor-sticky")?.getBoundingClientRect().bottom ?? 0);
    root.scrollTop += element.getBoundingClientRect().top - top;
  });
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  const line = page.locator(".cm-line").filter({ hasText: target });
  const scroller = page.locator(".cm-scroller");
  await expect.poll(async () => Math.abs((await line.boundingBox())!.y - (await scroller.boundingBox())!.y)).toBeLessThan(45);
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect.poll(async () => Math.abs((await heading.boundingBox())!.y - (await page.locator(".note-editor-scroll").evaluate(root => Math.max(root.getBoundingClientRect().top, root.querySelector(":scope > .note-editor-sticky")?.getBoundingClientRect().bottom ?? 0))))).toBeLessThan(70);
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await page.locator(".cm-content").click(); await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("\n\npreview mapping edit");
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect(page.locator(".note-editor-scroll")).toContainText("preview mapping edit");
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect(page.locator(".cm-content")).toContainText("preview mapping edit");
  await page.getByRole("button", { name: "返回文件浏览", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "未保存的文件编辑", exact: true })).toBeVisible();
});


test("内置 Markdown 和 HTML 预览统一通过关闭按钮返回，Esc 保留内部工具", async ({ page }) => {
  await page.goto("/cross.html");
  await loadSnapshot(page, [
    { path: "preview/sample.md", content: "# Markdown preview\n\nContent" },
    { path: "preview/sample.html", content: "<h1>HTML preview</h1>" },
  ]);
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const view = page.getByRole("region", { name: "文件源码工作区", exact: true });
  for (const name of ["sample.md", "sample.html"]) {
    await left.getByRole("option", { name: new RegExp(`^${name}`) }).dblclick();
    await expect(view).toBeVisible();
    await expect(page.getByRole("button", { name: "添加工具", exact: true })).not.toBeVisible();
    if (name.endsWith("md")) {
      await expect(view.getByRole("heading", { name: "Markdown preview" })).toBeVisible();
      await view.getByRole("heading", { name: "Markdown preview" }).click();
      await page.keyboard.press("Escape"); await expect(view).toBeVisible();
      await view.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
    }
    await view.locator(".cm-content").click();
    await page.keyboard.press("Escape"); await expect(view).toBeVisible();
    await view.getByRole("button", { name: "返回文件浏览", exact: true }).click();
    await expect(view).toHaveCount(0);
    await expect(left.getByRole("listbox", { name: "文件列表", exact: true })).toBeFocused();
  }
});

test("内置源码行号与折叠样式即时生效，重开保留且不影响正文撤销", async ({ page }) => {
  const source = await readFile(join(directory, "alpha.c"), "utf8");
  const loadSnapshot = () => loadTextSnapshot(page, "source-fixture/alpha.c", source);
  await page.goto("/cross.html");
  await loadSnapshot();
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const row = left.getByRole("option", { name: /alpha.c/ });
  await row.dblclick();
  const trigger = page.getByRole("button", { name: "行号/折叠", exact: true });
  const menu = page.getByRole("menu", { name: "行号/折叠", exact: true });
  await trigger.click();
  await menu.getByRole("menuitemcheckbox", { name: "显示行号", exact: true }).click();
  await expect(page.locator(".cm-lineNumbers")).toHaveCount(0);
  await expect(menu.getByRole("menuitemcheckbox", { name: "相对行号", exact: true })).toBeDisabled();
  await menu.getByRole("menuitem", { name: /^折叠图标样式/ }).click();
  await menu.getByRole("menuitemcheckbox", { name: "加减号 + / −", exact: true }).click();
  await trigger.click();
  await page.getByRole("button", { name: "返回文件浏览", exact: true }).click();
  await row.dblclick();
  await expect(page.locator(".cm-lineNumbers")).toHaveCount(0);
  await trigger.click();
  await menu.getByRole("menuitem", { name: /^折叠图标样式/ }).click();
  await expect(menu.getByRole("menuitemcheckbox", { name: "加减号 + / −", exact: true })).toHaveAttribute("aria-checked", "true");
  await trigger.click();
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  const content = page.locator(".cm-content");
  await content.click(); await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("\nvoid second(void) {\n  return;\n}\n");
  await expect(page.locator(".cm-foldGutter")).toContainText("−");
  await trigger.click();
  await menu.getByRole("menuitemcheckbox", { name: "显示行号", exact: true }).click();
  await expect(page.locator(".cm-lineNumbers")).toHaveCount(1);
  await menu.getByRole("menuitemcheckbox", { name: "显示折叠图标", exact: true }).click();
  await expect(page.locator(".cm-foldGutter")).toHaveCount(0);
  await trigger.click();
  await content.click(); await page.keyboard.press("ControlOrMeta+Z");
  await expect(content).not.toContainText("second");
  await expect(content).toContainText("alpha");
  await page.getByRole("button", { name: "返回文件浏览", exact: true }).click();
  await page.reload();
  await loadSnapshot();
  await row.dblclick();
  await expect(page.locator(".cm-lineNumbers")).toHaveCount(1);
  await expect(page.locator(".cm-foldGutter")).toHaveCount(0);
});

test("Markdown 渲染正文可编辑并保存，源码往返保留会话、撤销与外部冲突保护", async ({ page }) => {
  await page.addInitScript(() => {
    const state = { source: "---\ntitle: YAML metadata  \ntags: [demo]\n---\n\n# Demo\n\n\nOriginal paragraph.\n\n[Related](related.md)\n\n* first item\n* second item\n\n```c\nint sentinel;\n```\n", modified: 1, writes: 0 };
    (window as any).__markdownDisk = state;
    const file = { kind: "file", name: "sample.md", getFile: async () => new File([state.source], "sample.md", { lastModified: state.modified }), createWritable: async () => {
      let pending = state.source;
      return { write: async (text: string) => { pending = text; }, close: async () => { state.source = pending; state.modified++; state.writes++; }, abort: async () => {} };
    } };
    const related = { kind: "file", name: "related.md", getFile: async () => new File(["# Related\n\nRelated destination."], "related.md", { lastModified: 1 }) };
    (window as any).showDirectoryPicker = async () => ({
      kind: "directory", name: "Granted", values: async function* () { yield file; yield related; },
      getFileHandle: async (name: string) => {
        if (name === "sample.md") return file;
        if (name === "related.md") return related;
        throw new DOMException("File not found", "NotFoundError");
      },
      queryPermission: async () => "granted",
    });
  });
  await page.goto("/cross.html");
  await addGrantedRoot(page.getByRole("region", { name: "左侧目录", exact: true }));
  await page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^sample.md/ }).dblclick();
  const rendered = page.locator(".workbench-rendered-session");
  const body = rendered.locator(".editor-content .ProseMirror").first();
  await expect(body).toHaveAttribute("contenteditable", "false");
  await body.getByRole("link", { name: "Related", exact: true }).click();
  await expect(page).toHaveURL(/cross\.html$/);
  await expect(body).toContainText("Related destination.");
  await rendered.getByRole("button", { name: "链接后退", exact: true }).click();
  await expect(body).toContainText("Original paragraph.");
  await expect(body).not.toContainText("YAML metadata");
  expect(await page.evaluate(() => (window as any).__markdownDisk.writes)).toBe(0);
  await rendered.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expect(body).toBeEditable();
  const moreTools = rendered.getByRole("button", { name: "更多工具", exact: true });
  if (await moreTools.getAttribute("aria-expanded") === "false") await moreTools.click();
  const editIcons = await Promise.all(["行内代码", "插入流程块", "导出 HTML", "复制块", "全选"].map(name =>
    rendered.getByRole("button", { name, exact: true }).locator("svg").innerHTML()
  ));
  expect(new Set(editIcons).size).toBe(editIcons.length);
  await expect(rendered.getByRole("button", { name: "导出 PDF", exact: true })).toHaveCount(1);
  const htmlDownload = page.waitForEvent("download");
  await rendered.getByRole("button", { name: "导出 HTML", exact: true }).click();
  expect(await readFile((await (await htmlDownload).path())!, "utf8")).toContain("Original paragraph.");
  const exportFromToolbar = page.waitForEvent("download");
  await rendered.getByRole("button", { name: "导出 Markdown", exact: true }).click();
  expect(await readFile((await (await exportFromToolbar).path())!, "utf8")).toBe(await page.evaluate(() => (window as any).__markdownDisk.source));
  await rendered.getByRole("button", { name: "折叠代码块", exact: true }).click();
  await rendered.getByRole("button", { name: "展开代码块", exact: true }).click();
  // Presentation-only changes must retain noncanonical spacing and bullet markers.
  await rendered.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  const untouchedDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出副本", exact: true }).click();
  expect(await readFile((await (await untouchedDownload).path())!, "utf8")).toBe(await page.evaluate(() => (window as any).__markdownDisk.source));
  await expect(page.getByRole("button", { name: "保存文件", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  const paragraph = body.locator("p").filter({ hasText: /^Original paragraph/ });
  const originalSource: string = await page.evaluate(() => (window as any).__markdownDisk.source);
  await expect(rendered.getByText("渲染编辑可能调整 Markdown 格式。", { exact: false })).toBeVisible();
  await paragraph.click(); await page.keyboard.press("End"); await page.keyboard.insertText(" added");
  await expect(paragraph).toContainText("added");
  // Save immediately, including an unflushed rendered serializer.
  await rendered.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__markdownDisk.source)).toContain("added");
  expect(await page.evaluate(() => (window as any).__markdownDisk.source)).toBe(originalSource.replace("Original paragraph.", "Original paragraph. added"));
  await expect.poll(() => page.evaluate(() => (window as any).__markdownDisk.writes)).toBe(1);
  await rendered.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  const source = page.locator(".workbench-source-session .cm-content");
  await expect(source).toContainText("added");
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect(body).toBeEditable();
  await paragraph.click(); await page.keyboard.press("ControlOrMeta+Z");
  await expect(paragraph).not.toContainText("added");
  await page.keyboard.press("ControlOrMeta+Shift+Z"); await expect(paragraph).toContainText("added");
  await rendered.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await source.click(); await page.keyboard.press("ControlOrMeta+End"); await page.keyboard.insertText("\nSource addition\n");
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect(body).toContainText("Source addition");
  await paragraph.click(); await page.keyboard.press("End"); await page.keyboard.insertText(" precious");
  await page.evaluate(() => { (window as any).__markdownDisk.source = "# External revision\n"; (window as any).__markdownDisk.modified++; });
  await rendered.getByRole("button", { name: "保存文件", exact: true }).click();
  await page.getByRole("dialog", { name: "磁盘文件保存冲突" }).getByRole("button", { name: "查看差异" }).click();
  await expect(page.getByRole("dialog", { name: "磁盘版本比较", exact: true })).toContainText("External revision");
  expect(await page.evaluate(() => (window as any).__markdownDisk.writes)).toBe(1);
  expect((await page.evaluate(() => indexedDB.databases())).map(item => item.name)).not.toContain("nine_rings");
});

test("Markdown 块号菜单与代码、引用、Flow、Mermaid 块模式复用正文并保留只读边界", async ({ page }) => {
  const fixture = await mkdtemp(join(tmpdir(), "nr-markdown-blocks-"));
  try {
    await writeFile(join(fixture, "blocks.md"), "# Blocks\n\nIntroduction\n\n```c\nint value = 1;\nreturn value;\n```\n\n> Quote text\n\n```flow\n### First step\n\nFlow body\n```\n\n```mermaid\nflowchart LR\n A --> B\n```\n");
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(fixture);
    await page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^blocks.md/ }).dblclick();
    const rendered = page.locator(".workbench-rendered-session");
    const scrollport = rendered.locator(".note-editor-scroll");
    const scrollGeometry = await scrollport.evaluate(element => ({ overflow: getComputedStyle(element).overflowY, client: element.clientHeight, total: element.scrollHeight }));
    expect(["auto", "scroll"]).toContain(scrollGeometry.overflow);
    expect(scrollGeometry.total).toBeGreaterThan(scrollGeometry.client);
    await scrollport.evaluate(element => { element.dispatchEvent(new WheelEvent("wheel", { bubbles: true })); element.scrollTop = element.scrollHeight; });
    await expect.poll(() => scrollport.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    await scrollport.evaluate(element => { element.scrollTop = 0; });
    const initialToolsToggle = rendered.getByRole("button", { name: "更多工具", exact: true });
    if (await initialToolsToggle.getAttribute("aria-expanded") !== "true") await initialToolsToggle.click();
    await expect.poll(async () => {
      const title = (await rendered.locator(".document-title-bar").boundingBox())!;
      const toolbar = (await rendered.getByRole("toolbar", { name: "文档阅读工具" }).boundingBox())!;
      const inset = await rendered.evaluate(el => parseFloat(getComputedStyle(el).getPropertyValue("--document-edge-inset")));
      return Math.abs(toolbar.x + toolbar.width - title.x - title.width + inset);
    }).toBeLessThan(2);
    const outlineButton = rendered.locator('[data-document-panel-trigger="outline"]');
    await outlineButton.click();
    await rendered.getByRole("button", { name: "返回文件浏览", exact: true }).click();
    await page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^blocks.md/ }).dblclick();
    const dock = rendered.locator(".document-panel-dock");
    await expect(dock).toBeVisible();
    await expect.poll(async () => {
      const panel = (await dock.boundingBox())!, title = (await rendered.locator(".note-title-row").boundingBox())!;
      return Math.abs(panel.y - title.y - title.height);
    }).toBeLessThan(2);
    await expect.poll(async () => {
      const panel = (await dock.boundingBox())!, body = (await rendered.locator(".editor-content-shell").boundingBox())!;
      return body.x + body.width <= panel.x + 2 || body.x >= panel.x + panel.width - 2;
    }).toBe(true);
    const tools = rendered.getByRole("button", { name: "更多工具", exact: true });
    const beforeTools = (await dock.boundingBox())!.y;
    if (await tools.getAttribute("aria-expanded") !== "true") await tools.click();
    await expect.poll(async () => Math.abs((await dock.boundingBox())!.y - beforeTools)).toBeLessThan(2);
    await expect.poll(async () => {
      const panel = (await dock.boundingBox())!, toolbar = (await rendered.getByRole("toolbar", { name: "文档阅读工具" }).boundingBox())!;
      return toolbar.x + toolbar.width <= panel.x + 2 || toolbar.x >= panel.x + panel.width - 2;
    }).toBe(true);
    await expect.poll(async () => {
      const toolsBox = (await rendered.getByRole("toolbar", { name: "文档阅读工具" }).boundingBox())!;
      const headerBox = (await dock.locator(".document-outline-header").boundingBox())!;
      return Math.abs(toolsBox.y + toolsBox.height - headerBox.y - headerBox.height);
    }).toBeLessThan(2);
    await tools.click();
    await outlineButton.click();
    const code = rendered.locator('.code-block-wrap').filter({ hasText: "int value = 1;" });
    const codeNumber = rendered.locator('.editor-block-number[data-block-format="Code"]').first();
    await expect(codeNumber).toBeVisible();
    await codeNumber.click();
    const menu = page.getByRole("menu", { name: /^第 \d+ 块$/ });
    await expect(menu.getByRole("menuitem", { name: "复制 Markdown", exact: true })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /删除|剪切/ })).toHaveCount(0);
    await expect(menu.getByRole("menuitem", { name: "复制块引用", exact: true })).toHaveCount(0);
    await menu.getByRole("menuitem", { name: "打开块模式", exact: true }).click();
    let workspace = page.getByRole("dialog", { name: "代码块工作区", exact: true });
    await expect(workspace).toContainText("int value = 1;");
    await expect(workspace.getByRole("button", { name: "删除此块", exact: true })).toHaveCount(0);
    await expect(workspace.getByRole("button", { name: "切换到编辑模式", exact: true })).toHaveCount(0);
    const findBlock = workspace.getByRole("button", { name: "块内查找", exact: true });
    await findBlock.hover();
    const findHint = workspace.getByRole("tooltip", { name: "块内查找", exact: true });
    await expect(findHint).toBeVisible();
    const [findButtonBox, findHintBox] = await Promise.all([findBlock.boundingBox(), findHint.boundingBox()]);
    expect(Math.abs(findHintBox!.y - (findButtonBox!.y + findButtonBox!.height + 6))).toBeLessThan(2);
    await workspace.getByRole("button", { name: "块内查找", exact: true }).click();
    await expect(workspace.getByRole("textbox", { name: "在当前块查找", exact: true })).toBeVisible();
    await page.keyboard.press("Escape"); await expect(workspace).toHaveCount(0);
    await expect(rendered).toBeVisible();
    const lineToggle = code.getByRole("button", { name: /代码行号/ });
    const before = await lineToggle.getAttribute("aria-pressed");
    await lineToggle.click(); await expect(lineToggle).toHaveAttribute("aria-pressed", before === "true" ? "false" : "true");
    await code.getByRole("button", { name: "折叠代码块", exact: true }).click();
    await expect(code).toHaveAttribute("data-collapsed", "true");
    await code.getByRole("button", { name: "展开代码块", exact: true }).click();
    await rendered.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
    await codeNumber.click(); await menu.getByRole("menuitem", { name: "打开块模式", exact: true }).click();
    workspace = page.getByRole("dialog", { name: "代码块工作区", exact: true });
    await workspace.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
    const blockCode = workspace.locator(".cm-content");
    await blockCode.click(); await page.keyboard.press("ControlOrMeta+End"); await page.keyboard.insertText("\n// block edit");
    await expect(workspace.getByRole("status").filter({ hasText: "未保存" })).toBeVisible();
    await workspace.getByRole("button", { name: "关闭块工作区", exact: true }).click();
    await expect(code).toContainText("// block edit");
    await rendered.getByRole("button", { name: "放大阅读引用块", exact: true }).click();
    const quote = page.getByRole("dialog", { name: "引用块工作区", exact: true });
    await quote.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
    await quote.locator(".ProseMirror[contenteditable=true]").click();
    await page.keyboard.press("ControlOrMeta+End"); await page.keyboard.insertText(" quote edit");
    await quote.getByRole("button", { name: "关闭块工作区", exact: true }).click();
    await rendered.getByRole("button", { name: "放大阅读流程块", exact: true }).click();
    const flow = page.getByRole("dialog", { name: "流程块工作区", exact: true });
    await expect(flow).toContainText("First step");
    await flow.getByRole("button", { name: "关闭块工作区", exact: true }).click();
    await rendered.locator('.editor-block-number[data-block-format="MMD"]').click();
    await menu.getByRole("menuitem", { name: "打开块模式", exact: true }).click();
    const diagram = page.getByRole("dialog", { name: "图像工作区", exact: true });
    await expect(diagram.locator("svg").filter({ hasText: "A" }).first()).toBeVisible();
    await diagram.getByRole("button", { name: "关闭块工作区", exact: true }).click();
    await rendered.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
    const source = page.locator(".workbench-source-session .cm-content");
    await expect(source).toContainText("// block edit"); await expect(source).toContainText("quote edit");
    const sourceTitle = page.locator(".local-file-titlebar");
    // The retained render view is hidden now; compare the shared source chrome
    // against its actual desktop geometry, not text or CSS class spelling.
    await expect(sourceTitle).toHaveCSS("min-height", "40px");
    await expect(page.locator(".workbench-source-session .editor-status-bar")).toHaveCSS("height", "30px");

    const sourceSession = page.locator(".workbench-source-session");
    const more = page.getByRole("button", { name: "更多工具", exact: true });
    if (await more.getAttribute("aria-pressed") !== "true") await more.click();
    await page.locator('.local-file-titlebar [data-document-panel-trigger="outline"]').click();
    const sourceDock = sourceSession.locator(".document-panel-dock");
    await expect(sourceDock).toBeVisible();
    for (const side of ["左侧", "右侧"] as const) {
      await setWorkbenchPanelSide(page, side);
      await expect.poll(async () => {
        const dockBox = (await sourceDock.boundingBox())!;
        for (const selector of [".markdown-source-toolbar-host", ".markdown-source-input", ".markdown-source-status-host"]) {
          const box = (await sourceSession.locator(selector).boundingBox())!;
          if (!(box.x + box.width <= dockBox.x + 2 || box.x >= dockBox.x + dockBox.width - 2)) return false;
        }
        return true;
      }).toBe(true);
    }
    await page.locator('.local-file-titlebar [data-document-panel-trigger="outline"]').click();

    await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
    await expect(code).toContainText("// block edit");
    await rendered.getByRole("button", { name: "返回文件浏览", exact: true }).click();
    const leave = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
    await leave.getByRole("button", { name: "保留草稿后继续", exact: true }).click();
    await page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^blocks.md/ }).dblclick();
    await expect(rendered.locator(".editor-content .ProseMirror").first()).not.toContainText("// block edit");
    await expect(page.getByRole("status").filter({ hasText: "发现此会话未保存草稿" })).toBeVisible();
    await page.getByRole("button", { name: "恢复草稿", exact: true }).click();
    await expect(page.locator(".workbench-source-session .cm-content")).toBeEditable();
    await expect(page.locator(".workbench-source-session .cm-content")).toContainText("// block edit");
    await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
    await expect(rendered.locator(".editor-content .ProseMirror").first()).toContainText("quote edit");
    await rendered.getByRole("button", { name: "返回文件浏览", exact: true }).click();
    await leave.getByRole("button", { name: "保留草稿后继续", exact: true }).click();
    await page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^blocks.md/ }).dblclick();
    await page.getByRole("button", { name: "删除草稿", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "发现此会话未保存草稿" })).toHaveCount(0);
    await expect(rendered.locator(".editor-content .ProseMirror").first()).not.toContainText("quote edit");
    await rendered.getByRole("button", { name: "返回文件浏览", exact: true }).click();
    expect((await page.evaluate(() => indexedDB.databases())).map(item => item.name)).not.toContain("nine_rings");
  } finally { await rm(fixture, { recursive: true, force: true }); }
});

test("磁盘书签跨源码和渲染修改后，保存重开仍定位到原内容", async ({ page }) => {
  const original = "first\n\nbefore\n\ntarget bookmark\n\nafter\n\nlast\n";
  await page.addInitScript(original => {
    let id = 1;
    const state = { source: localStorage.getItem("bookmark-fixture-source") ?? original, modified: 1 };
    if (!localStorage.getItem("cross:view:bookmark-root:anchors.md")) localStorage.setItem("cross:view:bookmark-root:anchors.md", JSON.stringify({ rendered: false }));
    if (!localStorage.getItem("cross:bookmarks:bookmark-root:anchors.md")) localStorage.setItem("cross:bookmarks:bookmark-root:anchors.md", JSON.stringify([{ id: "anchor", position: original.indexOf("bookmark"), label: "保留书签", preview: "target bookmark" }]));
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return id++; }, unregisterCallback() {},
      async invoke(command: string, args: { source?: string; expectedRevision?: string } = {}) {
        if (command === "plugin:event|listen") return id++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [{ id: "bookmark-root", name: "Bookmarks" }];
        if (command === "local_files_display_path") return "/fixture/Bookmarks";
        if (command === "local_files_list") return { nodes: [{ id: "anchors.md", name: "anchors.md", directory: false, size: state.source.length, modifiedMs: state.modified }], next: null };
        if (command === "local_files_stat") return { size: state.source.length, modifiedMs: state.modified };
        if (command === "local_files_write") {
          if (args.expectedRevision !== String(state.modified)) throw new Error("STALE_REVISION");
          state.source = args.source!;
          state.modified++;
          localStorage.setItem("bookmark-fixture-source", state.source);
          return { source: state.source, size: state.source.length, modifiedMs: state.modified, revision: String(state.modified), bom: false, lineEnding: "lf" };
        }
        if (command === "local_files_read") return { source: state.source, size: state.source.length, modifiedMs: state.modified, revision: String(state.modified), bom: false, lineEnding: "lf" };
        throw new Error(command);
      },
    };
  }, original);
  await page.goto("/cross.html");
  const row = page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^anchors.md/ });
  const open = async () => {
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "打开方式", exact: true }).hover();
    await page.getByRole("menuitem", { name: "内置编辑器", exact: true }).click();
    await expect(page.locator(".cm-content:visible")).toContainText("target bookmark");
  };
  await open();
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  const { replaceSource, selectSource } = await import("../helpers/source-editor");
  const area = page.locator(".cm-content:visible");
  const body = page.locator(".workbench-rendered-session .ProseMirror:visible");
  const toRendered = page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true });
  const toSource = page.getByRole("button", { name: "切换到 Markdown 源码", exact: true });
  await toRendered.click();
  await expect(body).toContainText("target bookmark");
  await toSource.click();
  const changed = "new first\n\ninserted\n\nbefore\n\ntarget bookmark\n\nafter\n\nnew last\n";
  await replaceSource(area, changed);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("cross:bookmarks:bookmark-root:anchors.md")!)[0].position)).toBe(changed.indexOf("bookmark"));
  await toRendered.click();
  await expect(body).toContainText("new first");
  await page.getByRole("button", { name: "文档书签", exact: true }).click();
  const jumpRendered = page.getByRole("navigation", { name: "文档书签", exact: true }).locator(".document-bookmark-jump").filter({ hasText: "保留书签" });
  const renderedSelection = () => body.evaluate(element => {
    const editor = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
    return editor.state.selection.$from.parent.textContent;
  });
  await jumpRendered.click();
  await expect.poll(renderedSelection).toBe("target bookmark");
  await body.evaluate(element => {
    const editor = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
    editor.commands.insertContentAt(0, { type: "paragraph", content: [{ type: "text", text: "rendered insertion" }] });
  });
  await expect.poll(renderedSelection).toBe("rendered insertion");
  await jumpRendered.click();
  await expect.poll(renderedSelection).toBe("target bookmark");
  await toSource.click();
  await expect(area).toContainText("rendered insertion");
  const savedSource = (await sourceInfo(area)).value;
  await page.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("bookmark-fixture-source"))).toBe(savedSource);
  await page.reload();
  await open();
  // Reload the page with persistent storage intact, without replaying initialization.
  const bookmark = page.locator(".document-bookmark-jump:visible").filter({ hasText: "保留书签" });
  if (!(await bookmark.isVisible())) await page.getByRole("button", { name: "书签", exact: true }).click();
  await selectSource(area, 0);
  await bookmark.click();
  await expect.poll(async () => (await sourceInfo(area)).selectionStart).toBe(savedSource.indexOf("bookmark"));
});

async function setWorkbenchPanelSide(page: Page, side: "左侧" | "右侧") {
  await page.getByRole("button", { name: "编辑器设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "编辑器设置", exact: true });
  const option = settings.getByRole("group", { name: "默认停靠位置", exact: true }).getByRole("button", { name: side, exact: true });
  await option.click();
  await expect(option).toHaveAttribute("aria-pressed", "true");
  await settings.getByRole("button", { name: "关闭编辑器设置" }).click();
}

test("编辑器设置切换固定面板布局，源码与渲染共享多面板设置", async ({ page }) => {
  const excerpt = "长书签".repeat(30);
  await setupIndependentEditor(page, {
    "alpha.c": `// ${excerpt}\nint value;\nint read_value(void) { return value; }\n`,
    "guide.md": `# Guide\n\n## Chapter\n\nBody ${excerpt}\n`,
  });
  const dock = page.getByRole("complementary", { name: "固定阅读面板" });
  const settings = page.getByRole("dialog", { name: "编辑器设置", exact: true });
  const mode = (name: string) => settings.getByRole("group", { name: "固定面板布局模式" }).getByRole("button", { name, exact: true });
  const openSettings = () => page.getByRole("button", { name: "编辑器设置", exact: true }).click();
  const closeSettings = () => settings.getByRole("button", { name: "关闭编辑器设置" }).click();
  const outline = dock.locator('[data-panel="outline"]');
  const bookmark = dock.locator('[data-panel="bookmark"]');
  const toolbarToggle = page.getByRole("button", { name: "切换固定面板位置", exact: true });
  await expect(toolbarToggle).toHaveCount(0);
  await expect(page.getByRole("button", { name: "文件树", exact: true })).toBeVisible();
  await openSettings();
  await expect(mode("紧凑布局")).toHaveAttribute("aria-pressed", "true");
  await expect(settings.getByRole("group", { name: "默认停靠位置", exact: true }).getByRole("button", { name: "左侧", exact: true })).toHaveAttribute("aria-pressed", "true");
  await mode("文档布局").click();
  await closeSettings();
  await setWorkbenchPanelSide(page, "右侧");
  await page.getByRole("button", { name: "源码符号", exact: true }).click();
  await page.getByRole("button", { name: "书签", exact: true }).click();
  await page.getByRole("button", { name: "同词匹配", exact: true }).click();
  await expect(outline).toBeVisible();
  await expect(bookmark).toBeVisible();
  await expect(dock).toHaveAttribute("data-dock-side", "right");
  await expect(dock.getByRole("complementary", { name: "本地文件同词匹配" })).toBeVisible();
  await expect.poll(async () => (await bookmark.boundingBox())!.y - (await outline.boundingBox())!.y).toBeGreaterThan(0);
  const sourceWidth = (await dock.boundingBox())!.width;
  await selectSource(page.locator(".cm-content:visible"), 0);
  await bookmark.getByRole("button", { name: "添加或移除当前行书签" }).click();
  await expect(bookmark.locator(".document-bookmark-jump")).toContainText("长书签");
  expect((await dock.boundingBox())!.width).toBe(sourceWidth);

  await page.getByRole("tab", { name: "guide.md", exact: true }).click();
  const rendered = page.locator(".ProseMirror:visible");
  await expect(rendered).toContainText("Body");
  await expect(rendered).toHaveAttribute("contenteditable", "false");
  await expect(toolbarToggle).toHaveCount(0);
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expect(rendered).toHaveAttribute("contenteditable", "true");
  await expect(toolbarToggle).toHaveCount(0);
  await expect(dock).toHaveAttribute("data-dock-side", "right");
  await expect(outline).toBeVisible();
  await expect(bookmark).toBeVisible();
  const renderedWidth = (await dock.boundingBox())!.width;
  await rendered.evaluate(element => {
    const { editor } = element as HTMLElement & { editor: import("@tiptap/core").Editor };
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  });
  await bookmark.getByRole("button", { name: "添加当前位置书签" }).click();
  await expect(bookmark.locator(".document-bookmark-jump")).toContainText("长书签");
  expect((await dock.boundingBox())!.width).toBe(renderedWidth);
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect(page.locator(".cm-content:visible")).toContainText("# Guide");
  await expect(outline).toBeVisible();
  await expect(bookmark).toBeVisible();
  await page.reload();
  await expect(outline).toBeVisible();
  await expect(bookmark).toBeVisible();
  await expect(dock).toHaveAttribute("data-dock-side", "right");
  await openSettings();
  await expect(mode("文档布局")).toHaveAttribute("aria-pressed", "true");
  await mode("紧凑布局").click();
  await closeSettings();
  await page.getByRole("button", { name: "目录", exact: true }).click();
  await expect(outline).toBeVisible();
  await page.getByRole("button", { name: "书签", exact: true }).click();
  await expect(bookmark).toBeVisible();
  await expect(outline).toHaveCount(0);
});

test("固定导航面板拖拽布局随文件切换与重载恢复，同词仅在适用文件展示", async ({ page }) => {
  await page.addInitScript(() => {
    let id = 1;
    const files = { "panel.c": "int value;\nint read(void) { return value; }\n", "panel.md": "# 目录\n\n正文\n" } as const;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return id++; }, unregisterCallback() {},
      async invoke(command: string, args: { node?: keyof typeof files }) {
        if (command === "plugin:event|listen") return id++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [{ id: "dock-root", name: "Navigation" }];
        if (command === "local_files_display_path") return "/fixture/Navigation";
        if (command === "local_files_list") return { nodes: Object.entries(files).map(([name, text]) => ({ id: name, name, directory: false, size: text.length, modifiedMs: 1 })), next: null };
        const source = args?.node ? files[args.node] : "";
        if (command === "local_files_stat") return { size: source.length, modifiedMs: 1 };
        if (command === "local_files_read") return { source, size: source.length, modifiedMs: 1, revision: "1", bom: false, lineEnding: "lf" };
        throw new Error(command);
      },
    };
  });
  await page.goto("/cross.html");
  const open = async (name: string) => {
    await page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: new RegExp(name) }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "打开方式", exact: true }).hover();
    await page.getByRole("menuitem", { name: "内置编辑器", exact: true }).click();
  };
  const dock = page.getByRole("complementary", { name: "固定阅读面板" });
  const groups = dock.locator(".document-dock-group");
  const workspace = page.getByRole("region", { name: "文件源码工作区" });
  const checkDockTitle = async (source: boolean, groupCount: number) => {
    for (const [side, label] of [["left", "左侧"], ["right", "右侧"]] as const) {
      await setWorkbenchPanelSide(page, label);
      await expect(dock).toHaveClass(new RegExp(`dock-${side}`));
      for (const palette of ["light", "dark", "calm", "mono-aware"]) {
        await displayWorkbenchPalette(page, palette);
        await expect.poll(async () => {
          const rail = await measureDocumentRail(workspace, source);
          return rail.docked && rail.title && rail.toolbar && rail.status && rail.titleWidth > rail.width ? rail.maxDifference : Infinity;
        }, { message: `${side}/${palette}: 标题贯穿停靠面板，工具栏和状态栏保持正文宽度` }).toBeLessThan(2);
      }
      await page.setViewportSize({ width: 820, height: 620 });
      for (const palette of ["light", "dark", "calm", "mono-aware"]) {
        await displayWorkbenchPalette(page, palette);
        await expectNarrowDocumentDock(workspace, dock, {
          source, groups: groupCount,
          description: `820px · Cross · ${source ? "源码" : "渲染"} · ${side} · ${palette}`,
        });
      }
      await page.setViewportSize({ width: 1280, height: 800 });
    }
  };
  const activeTab = (name: string) => dock.getByRole("tab", { name, exact: true });
  const fileSource = page.locator(".cm-content:visible");

  await open("panel.c");
  await expect(fileSource).toContainText("return value");
  await page.getByRole("button", { name: "源码符号", exact: true }).click();
  await dragDockPanel(page, page.getByRole("button", { name: "书签", exact: true }), dock.locator('[data-dock-target="outline"]'), "tab");
  await expect(activeTab("书签")).toHaveAttribute("aria-selected", "true");
  await dragDockPanel(page, page.getByRole("button", { name: "同词匹配", exact: true }), groups.first(), "after");
  await expect(groups.nth(1)).toHaveAttribute("data-dock-target", "matches");
  await expect(dock.getByRole("complementary", { name: "本地文件同词匹配" })).toBeVisible();
  await checkDockTitle(true, 2);
  await activeTab("源码符号").click();
  await page.getByRole("button", { name: "返回文件浏览", exact: true }).click();

  await open("panel.md");
  await expect(page.locator(".ProseMirror:visible")).toContainText("正文");
  await expect(groups).toHaveCount(1);
  await expect(activeTab("目录")).toHaveAttribute("aria-selected", "true");
  await checkDockTitle(false, 1);
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect(groups).toHaveCount(1);
  await expect(activeTab("目录")).toHaveAttribute("aria-selected", "true");
  await checkDockTitle(true, 1);
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await checkDockTitle(true, 1);
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect(page.locator(".ProseMirror:visible")).toBeEditable();
  await checkDockTitle(false, 1);
  await page.getByRole("button", { name: "返回文件浏览", exact: true }).click();

  await page.reload();
  await open("panel.c");
  await expect(fileSource).toContainText("return value");
  await expect(activeTab("源码符号")).toHaveAttribute("aria-selected", "true");
  await expect(groups.nth(1)).toHaveAttribute("data-dock-target", "matches");
});

test("集中快捷键可录制、冲突提示、取消与持久化，操作仍受目录能力约束", async ({ page }) => {
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await browser.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = browser.getByRole("region", { name: "左侧目录", exact: true });
  const list = left.getByRole("listbox");
  await expect(left.getByRole("option", { name: /alpha.c/ })).toBeVisible();
  await browser.getByRole("button", { name: "文件浏览快捷键", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "文件浏览快捷键" });
  const disableCopy = dialog.getByRole("button", { name: "禁用复制到另一栏快捷键", exact: true });
  await disableCopy.hover();
  const shortcutHint = page.locator(".workspace-dialog-backdrop").filter({ has: dialog }).getByRole("tooltip");
  await expect(shortcutHint).toHaveText("禁用复制到另一栏快捷键");
  const [shortcutButtonBox, shortcutHintBox] = await Promise.all([disableCopy.boundingBox(), shortcutHint.boundingBox()]);
  expect(Math.abs(shortcutHintBox!.y - (shortcutButtonBox!.y + shortcutButtonBox!.height + 6))).toBeLessThan(2);
  await dialog.getByRole("button", { name: "修改复制到另一栏快捷键", exact: true }).click();
  await dialog.getByRole("textbox", { name: "录制复制到另一栏快捷键" }).press("F2");
  await expect(dialog.getByRole("alert")).toContainText("重复");
  const paletteKey = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta+Shift+p" : "Control+Shift+p");
  await dialog.getByRole("textbox", { name: "录制复制到另一栏快捷键" }).press(paletteKey);
  await expect(dialog.getByRole("alert")).toContainText("命令面板");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "修改快速预览快捷键", exact: true }).click();
  await dialog.getByRole("textbox", { name: "录制快速预览快捷键" }).press("F9");
  await dialog.getByRole("button", { name: "保存快捷键", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await left.getByRole("option", { name: /alpha.c/ }).click();
  await list.press("F3");
  await expect(browser.locator(".file-browser-quick-preview")).toHaveCount(0);
  await list.press("F9");
  await expect(browser.locator(".file-browser-quick-preview")).toBeVisible();
  await list.press("Escape");
  await list.press("F5");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.reload();
  await expect(browser.getByRole("button", { name: "快速预览", exact: true })).toHaveAttribute("title", /F9/);
  await browser.getByRole("button", { name: "文件浏览快捷键", exact: true }).click();
  const primary = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta" : "Control");
  for (const [label, key] of [["编辑当前路径", "k"], ["过滤文件名称", "j"]]) {
    await dialog.getByRole("button", { name: `修改${label}快捷键`, exact: true }).click();
    await dialog.getByRole("textbox", { name: `录制${label}快捷键` }).press(`${primary}+${key}`);
  }
  await dialog.getByRole("button", { name: "保存快捷键", exact: true }).click();
  await list.focus();
  await list.press(`${primary}+k`);
  await expect(left.getByRole("textbox", { name: "根内相对路径", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await list.focus();
  await list.press(`${primary}+j`);
  await expect(left.getByRole("searchbox", { name: "过滤文件名称", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await browser.getByRole("button", { name: "文件浏览快捷键", exact: true }).click();
  await dialog.getByRole("button", { name: "恢复全部默认", exact: true }).click();
  await dialog.getByRole("button", { name: "保存快捷键", exact: true }).click();
  await expect(browser.getByRole("button", { name: "快速预览", exact: true })).toHaveAttribute("title", /F3/);
  await list.press(paletteKey);
  await expect(page.getByRole("dialog", { name: "命令面板", exact: true })).toBeVisible();
});

test("工具栏手动统计目录大小，包含隐藏项和子目录，复用缓存并在刷新后失效", async ({ page }) => {
  await page.addInitScript(() => {
    const state = { pages: 0, hold: false, finish: undefined as (() => void) | undefined };
    (window as any).__sizeFixture = state;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      async invoke(command: string, args: { node: string; options?: { showHidden: boolean } }) {
        if (command === "plugin:event|listen") return 1;
        if (command === "local_files_roots") return [{ id: "root", name: "目录大小样本" }];
        if (command === "local_files_display_path") return "/sample";
        if (command !== "local_files_list") return;
        const entries = args.node ? ["guide.md"] : ["alpha.c", "large.txt", "sub", ".secret"];
        if (args.options?.showHidden) {
          state.pages++;
          if (state.hold) await new Promise<void>(resolve => { state.finish = resolve; });
        }
        return { nodes: entries.filter(name => args.options?.showHidden || !name.startsWith(".")).map(name => ({
          id: args.node ? `${args.node}/${name}` : name, name, directory: name === "sub", size: name === "sub" ? 0 : 8, modifiedMs: 1,
        })), next: null };
      },
    };
  });
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  await expect(browser.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /alpha.c/ })).toBeVisible();
  const open = () => browser.getByRole("button", { name: "统计当前目录大小", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "目录大小", exact: true });
  const pages = () => page.evaluate(() => (window as any).__sizeFixture.pages);
  await open();
  expect(await pages()).toBe(0);
  await dialog.getByRole("button", { name: "开始统计", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("统计完成");
  await expect(dialog.locator("dt", { hasText: /^文件$/ }).locator("+ dd")).toHaveText("4");
  await expect(dialog.locator("dt", { hasText: /^子目录$/ }).locator("+ dd")).toHaveText("1");
  expect(await pages()).toBe(2);
  await dialog.getByRole("button", { name: "关闭目录大小", exact: true }).click();
  await open();
  await expect(dialog.getByRole("status")).toContainText("统计完成");
  expect(await pages()).toBe(2);
  await dialog.getByRole("button", { name: "关闭目录大小", exact: true }).click();
  await directoryTool(browser.getByRole("region", { name: "左侧目录", exact: true }), "刷新目录");
  await open();
  await expect(dialog.getByRole("button", { name: "开始统计", exact: true })).toBeVisible();
  await page.evaluate(() => { (window as any).__sizeFixture.hold = true; });
  await dialog.getByRole("button", { name: "开始统计", exact: true }).click();
  await expect.poll(() => page.evaluate(() => typeof (window as any).__sizeFixture.finish)).toBe("function");
  await dialog.getByRole("button", { name: "取消统计", exact: true }).click();
  await page.evaluate(() => (window as any).__sizeFixture.finish());
  await expect(dialog.getByRole("status")).toContainText("统计已取消");
  await dialog.getByRole("button", { name: "关闭目录大小", exact: true }).click();
  await open();
  await expect(dialog.getByRole("button", { name: "开始统计", exact: true })).toBeVisible();
});

test("目录快速预览后台递归并更新列表大小，切换、关闭和刷新正确处理缓存", async ({ page }) => {
  await page.addInitScript(() => {
    const state = { scans: [] as string[], finish: undefined as (() => void) | undefined, fileSize: 8 };
    (window as any).__directoryPreview = state;
    const entry = (node: string, name: string, directory: boolean, size = 0) => ({
      id: [node, name].filter(Boolean).join("/"), name, directory, size, modifiedMs: 1,
    });
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      async invoke(command: string, args: { node: string; options?: { showHidden: boolean } }) {
        if (command === "plugin:event|listen") return 1;
        if (command === "local_files_roots") return [{ id: "root", name: "预览样本" }];
        if (command === "local_files_display_path") return `/fixture/${args.node ?? ""}`;
        if (command === "local_files_stat") return { size: 10, modifiedMs: 1 };
        if (command === "local_files_properties") return { size: 96, modifiedMs: 1, directory: true, path: `/fixture/${args.node}` };
        if (command === "local_files_read") {
          if (args.node !== "sample.txt") throw new Error("目录预览不能读取正文");
          return { source: "Quick text", size: 10, modifiedMs: 1, revision: "r1", lineEnding: "lf", bom: false };
        }
        if (command !== "local_files_list") return;
        if (!args.node) return { nodes: ["alpha", "beta", "denied", "empty"].map(name => entry("", name, true)).concat(entry("", "sample.txt", false, 10)), next: null };
        if (args.options?.showHidden) state.scans.push(args.node);
        if (args.node === "beta") {
          await new Promise<void>(resolve => { state.finish = resolve; });
          return { nodes: [entry("beta", "late.txt", false, 99)], next: null };
        }
        if (args.node === "denied") throw new Error("Permission denied");
        if (args.node === "empty") return { nodes: [], next: null };
        const nodes = args.node === "alpha" ? [entry("alpha", "child", true), entry("alpha", "file.txt", false, state.fileSize), entry("alpha", ".hidden", false, 7)]
          : [entry(args.node, "nested.txt", false, 9)];
        return { nodes, next: null };
      },
    };
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const list = left.getByRole("listbox", { name: "文件列表", exact: true });
  const row = (name: string) => list.locator(`[data-node-id="${name}"]`);
  const size = (name: string) => row(name).locator('[data-browser-column="size"]');
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  const scan = preview.getByRole("region", { name: "目录大小统计", exact: true });
  const scans = () => page.evaluate(() => (window as any).__directoryPreview.scans);
  const start = async (name: string) => { await row(name).click(); await list.press("Space"); };

  await row("alpha").click();
  await expect(size("alpha")).toHaveText("—");
  expect(await scans()).toEqual([]);
  await list.press("Space");
  await expect(scan.getByRole("status")).toHaveText("统计完成");
  await expect(scan.getByText(/24 bytes/)).toBeVisible();
  await expect(scan.locator("dt", { hasText: /^文件$/ }).locator("+ dd")).toHaveText("3");
  await expect(scan.locator("dt", { hasText: /^子目录$/ }).locator("+ dd")).toHaveText("1");
  await expect(preview.getByText("/fixture/alpha", { exact: true })).toBeVisible();
  await expect(size("alpha")).toHaveText("24 B");
  await left.getByRole("button", { name: "按名称排序", exact: true }).hover();
  await size("alpha").hover();
  await expect(page.getByRole("tooltip")).toContainText("统计时间");
  await expect(left.locator(".file-browser-status-count")).toHaveText("选中 1 项 · 24 B");
  expect(await scans()).toEqual(["alpha", "alpha/child"]);

  await list.press("ArrowDown");
  await expect(scan.getByRole("status")).toContainText("正在统计 · beta");
  await expect(size("beta")).toHaveText("—");
  await row("sample.txt").click();
  await expect(preview.getByText("Quick text", { exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).__directoryPreview.finish());
  await expect(size("beta")).toHaveText("—");
  await row("alpha").click();
  await expect(scan.getByRole("status")).toHaveText("统计完成");
  expect(await scans()).toEqual(["alpha", "alpha/child", "beta"]);

  await row("denied").click();
  await expect(scan.getByRole("status")).toContainText("统计未完成");
  await expect(size("denied")).toHaveText("—");
  await row("empty").click();
  await expect(size("empty")).toHaveText("0 B");
  await row("beta").click();
  await expect(scan.getByRole("status")).toContainText("正在统计 · beta");
  await preview.getByRole("button", { name: "关闭快速预览", exact: true }).click();
  await page.evaluate(() => (window as any).__directoryPreview.finish());
  await expect(preview).toHaveCount(0);
  await expect(size("beta")).toHaveText("—");

  await page.evaluate(() => { (window as any).__directoryPreview.fileSize = 18; });
  await directoryTool(left, "刷新目录");
  await expect(size("alpha")).toHaveText("—");
  await displayWorkbenchPalette(page, "yugen");
  await page.setViewportSize({ width: 500, height: 710 });
  await start("alpha");
  await expect(scan.getByText(/34 bytes/)).toBeVisible();
  await preview.getByRole("button", { name: "关闭快速预览", exact: true }).click();
  await expect(size("alpha")).toHaveText("34 B");
});

async function setupIndependentEditor(page: Page, sources: Record<string, string> = { "alpha.c": "int alpha(void) { return 1; }\n", "beta.c": "int beta(void) { return 2; }\n" }, initial = "alpha.c", images: Record<string, string> = {}, macMenu = false, treePageSize = 1, nativeWatches = false) {
  await page.addInitScript(({ sources, initial, images, macMenu, treePageSize, nativeWatches }) => {
    if (macMenu) Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    Object.assign(sources, JSON.parse(localStorage.getItem("fixture-editor-disk-on-reload") ?? "{}"));
    let next = 1;
    const callbacks = new Map<number, (event: unknown) => void>();
    const handlers = new Map<string, number>();
    const state = { files: Object.entries(sources).map(([name, source]) => ({ id: `/root/${name}`, file: { rootId: "root", rootName: "Root", node: { id: name, name, size: source.length, directory: false } } })), current: `/root/${initial}`, revision: 1, closing: null as null | { token: number; quit: boolean; phase?: string }, relocation: null as null | { id: string; token: number; targetNode: string; targetRootId?: string } };
    if (initial !== "alpha.c") state.files = state.files.filter(file => file.id === state.current);
    const records: Record<string, any> = JSON.parse(localStorage.getItem("fixture-editor-buffers") ?? "{}");
    const session = (record: any) => ({ id: `workbench-buffer:${record.id}`, file: { rootId: "workbench-buffer", rootName: "编辑文档", node: { id: record.id, name: record.name, directory: false, size: record.source.length }, bufferId: record.id, bufferPath: record.path, untitled: !record.path } });
    for (const record of Object.values(records)) { const item = session(record); state.files.push(item as any); state.current = item.id; }
    const savedSession = localStorage.getItem("fixture-editor-session");
    const recent: { item: typeof state.files[number]; position: number }[] = [];
    if (savedSession) { const saved = JSON.parse(savedSession); state.files = saved.files; state.current = saved.current; recent.push(...(saved.recent ?? [])); }
    let restoredFiles = savedSession ? state.files.map(file => file.id) : [];
    let activationOrder = state.files.map(file => file.id).filter(id => id !== state.current);
    const activate = (id: string) => {
      activationOrder = [...activationOrder.filter(previous => previous !== id), id];
      state.current = id;
    };
    activate(state.current);
    const closeFiles = (ids: string[]) => {
      restoredFiles = restoredFiles.filter(id => !ids.includes(id));
      activationOrder = activationOrder.filter(id => !ids.includes(id));
      state.files = state.files.filter(file => !ids.includes(file.id));
      if (ids.includes(state.current)) state.current = activationOrder.at(-1) ?? "";
    };
    const rememberClosed = (id: string) => {
      const position = state.files.findIndex(item => item.id === id);
      if (position < 0) return;
      const existing = recent.findIndex(entry => entry.item.id === id);
      if (existing >= 0) recent.splice(existing, 1);
      recent.push({ item: state.files[position], position });
      if (recent.length > 20) recent.shift();
    };
    const persistSession = () => localStorage.setItem("fixture-editor-session", JSON.stringify({ files: state.files, current: state.current, recent }));
    const persist = () => { localStorage.setItem("fixture-editor-buffers", JSON.stringify(records)); persistSession(); };
    const discardUntitled = (ids: string[]) => {
      const entries = ids.map(id => state.files.find(file => file.id === id));
      const bufferIds = entries.map(entry => (entry?.file as { bufferId?: string } | undefined)?.bufferId);
      if (bufferIds.some(id => !id || !records[id] || records[id].path)) throw new Error("只能丢弃未命名文档");
      for (const id of bufferIds) delete records[id!];
      closeFiles(ids);
    };

    const fixture = { state, sources, writes: [] as string[], relocations: [] as { revision?: string; reason?: string }[], finished: [] as unknown[], revealed: [] as string[], quit: 0, records, cancelSave: true, rejectSelection: false, rejectBufferRead: false, rejectCheckpoint: "", staleWrite: "", rejectTreeTarget: "", failedDirectory: "", additionalGrant: false, targetFiles: {} as Record<string, string>, directories: new Set<string>(), treeWrites: [] as string[], saves: [] as string[], assetReads: [] as string[], stats: [] as string[], directoryReads: [] as Array<{ node: string; offset: number }>, bufferFiles: {} as Record<string, string> };
    const watches = new Map<string, { node: string; file: boolean }>();
    const fileVersions: Record<string, { fileIdentity: string; changeStamp?: string }> = {};
    const fileReads: string[] = [];
    const directoryDenials = new Map<string, number>();
    Object.assign(fixture, { watches });
    Object.assign(fixture, { fileVersions, fileReads, directoryDenials });
    const emit = (event: string, payload: unknown = null) => callbacks.get(handlers.get(event)!)?.({ event, id: 1, payload });
    let completeMove: ((failure?: string) => void) | undefined;
    const requestRelocation = (targetNode: string, targetRootId = "root") => { state.relocation = { id: state.current, token: ++state.revision, targetNode, targetRootId }; emit("workbench:editor-changed"); };
    Object.assign(window, { __editorFixture: fixture, __editorEmit: emit, __editorRequestRelocation: requestRelocation, __editorClose: (quit = false) => { state.revision++; state.closing = { token: state.revision, quit }; emit("workbench:editor-changed"); } });
    const textSnapshot = (text: string) => ({ source: text, revision: text, size: text.length, modifiedMs: 1, lineEnding: "lf", bom: false });
    const snapshot = (node: string) => {
      if (sources[node] === undefined) throw new Error("文件不存在");
      fileReads.push(node);
      return { ...textSnapshot(sources[node]), ...fileVersions[node] };
    };
    (window as any).__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "workbench-editor-test" }, currentWebview: { label: "workbench-editor-test" } },
      transformCallback(callback: (event: unknown) => void) { const id = next++; callbacks.set(id, callback); return id; },
      unregisterCallback(id: number) { callbacks.delete(id); },
      async invoke(command: string, args: any) {
        if (command.startsWith("workbench_library_")) return (window as any).__libraryInvoke(command, args);
        if (args?.rootId === "cross-library" && (window as any).__library) (window as any).__library.diskCalls.push(command);
        if (command === "workbench_open_in_new_editor") { (window as any).__newEditorFile = args; return; }
        if (command === "workbench_git_park_tabs") {
          if (args.revision !== state.revision) throw new Error("The Editor tabs changed.");
          Object.assign(fixture, { parkedGitTabs: args.ids });
          closeFiles(args.ids); persistSession(); state.revision++; emit("workbench:editor-changed"); return;
        }
        if (command.startsWith("workbench_git_") && (window as any).__workbenchGitFixture) return (window as any).__workbenchGitFixture(command, args);
        if ((command.startsWith("workbench_remote_") || command === "workbench_encoded_text_digest") && (window as any).__workbenchRemoteFixture) return (window as any).__workbenchRemoteFixture(command, args);
        if (command === "open_pdf_print_preview") {
          (window as any).__editorFixture.printedHtml = args.html;
          return;
        }
        if (command === "local_files_watch" || command === "workbench_buffer_watch") {
          if (!nativeWatches) throw new Error("原生通知不可用");
          if (command === "workbench_buffer_watch") {
            if (!records[args.id]?.path) throw new Error("本机文档还未保存");
            watches.set(args.watchId, { node: records[args.id].path, file: true });
          } else {
            watches.set(args.watchId, { node: args.node, file: args.file });
          }
          return;
        }
        if (command === "local_files_unwatch") { watches.delete(args.watchId); return; }
        if (command === "workbench_new_document") {
          const number = Object.keys(records).length + 1, id = `buffer-${number}`;
          records[id] = { id, name: number === 1 ? "未命名" : `未命名 ${number}`, source: "", version: 1, path: null, baseSource: "", baseRevision: "", createdAt: number, bom: false, lineEnding: "lf" };
          const item = session(records[id]); state.files.push(item as any); activate(item.id); persist(); state.revision++; emit("workbench:editor-changed"); return;
        }
        if (command === "workbench_buffer_read") {
          if (fixture.rejectBufferRead) throw new Error("本机记录暂时无法读取");
          return structuredClone(records[args.id]);
        }
        if (command === "workbench_buffer_checkpoint") {
          if (fixture.rejectCheckpoint === args.id) throw new Error("本机草稿无法写入");
          const record = records[args.id]; if (record.version !== args.version) throw new Error("stale buffer"); record.source = args.source; record.position = args.position; if (args.base) Object.assign(record, { baseSource: args.base.source, baseRevision: args.base.revision, bom: args.base.bom, lineEnding: args.base.lineEnding }); record.version++; persist(); return structuredClone(record); }
        if (command === "workbench_buffer_snapshot") {
          const record = records[args.id];
          const disk = fixture.bufferFiles[record.path];
          if (args.metadataOnly) {
            fixture.stats.push(record.path);
            return { size: disk?.length ?? record.baseSource.length, modifiedMs: 1, ...fileVersions[record.path] };
          }
          if (record.path) fileReads.push(record.path);
          return disk !== undefined ? textSnapshot(disk) : { ...textSnapshot(record.path ? record.baseSource : record.source), revision: record.path ? record.baseRevision : `buffer:${record.version}`, modifiedMs: 0 };
        }
        if (command === "workbench_buffer_choose_destination") {
          (window as any).__batchIds = args.ids;
          return { key: "chosen", path: "/chosen" };
        }
        if (command === "workbench_buffer_release_destination") { (window as any).__batchReleased = args.key; return; }
        if (command === "workbench_buffer_check_destinations") {
          return args.items.map(({name}: {name:string}) => name === "existing.txt" ? "同名文件或目录已存在，请更换名称。" : null);
        }
        if (command === "workbench_buffer_save") {
          if (args.target) {
            if (args.target.key !== "chosen" || !(window as any).__batchIds.includes(args.id)) throw new Error("保存位置已失效");
            if (args.target.name === "race.txt") throw new Error("同名文件或目录已存在，请更换名称。");
            records[args.id].path = "/chosen/" + args.target.name;
          } else if (fixture.cancelSave) return null;
          const record = records[args.id]; record.path ??= "/chosen/saved.txt"; record.name = args.target?.name ?? "saved.txt"; record.source = record.baseSource = args.source; record.baseRevision = `saved:${++record.version}`; fixture.saves.push(record.path);
          const index = state.files.findIndex(item => item.id === `workbench-buffer:${record.id}`); state.files[index] = session(record) as any; persist(); state.revision++; emit("workbench:editor-changed");
          return { record: structuredClone(record), snapshot: { source: record.source, revision: record.baseRevision, size: record.source.length, modifiedMs: 1, bom: false, lineEnding: "lf" } };
        }
        if (command === "workbench_window_role") return "editor";
        if (command === "workbench_file_clipboard") return (window as any).__workbenchTestFileClipboard?.(args.request) ?? { revision: 0, contents: null, busy: false };
        if (command === "plugin:window|is_focused") return true;
        if (command === "workbench_set_editor_menu") { (window as any).__editorMenuStates = args.states; return; }
        if (command === "plugin:event|listen") { handlers.set(args.event, args.handler); return next++; }
        if (command === "workbench_editor_state") return structuredClone({ ...state, restoredFiles });
        if (command === "workbench_move_open_file" && args.node && args.targetRootId === "destination") {
          if (args.rootId !== "root" || state.current !== `/root/${args.node}`) throw new Error("MOVE_RELOCATION_NOT_WRITTEN: wrong source identity");
          const target = [args.parent, args.name].filter(Boolean).join("/");
          return new Promise((resolve, reject) => {
            completeMove = error => { completeMove = undefined; if (error) reject(new Error("MOVE_RELOCATION_NOT_WRITTEN: " + error)); else resolve(target); };
            requestRelocation(target, args.targetRootId);
          });
        }
        if (command === "workbench_editor_relocation_reply") {
          const pending = state.relocation;
          if (!pending || args.token !== pending.token) return;
          fixture.relocations.push(args);
          const item = state.files.find(file => file.id === pending.id)!;
          const oldNode = item.file.node.id;
          if (args.revision && args.revision === sources[oldNode]) {
            Object.assign(item.file, { sessionKey: (item.file as { sessionKey?: string }).sessionKey ?? item.id, relocatedFrom: `root:${oldNode}` });
            const destination = pending.targetRootId === "destination";
            (destination ? fixture.targetFiles : sources)[pending.targetNode] = sources[oldNode]!;
            delete sources[oldNode];
            item.file.rootId = destination ? "destination" : "root";
            item.id = `/${item.file.rootId}/${pending.targetNode}`;
            Object.assign(item.file.node, { id: pending.targetNode, name: pending.targetNode.split("/").pop() });
            activationOrder = activationOrder.map(id => id === pending.id ? item.id : id);
            state.current = item.id;
            persistSession();
          }
          state.relocation = null; state.revision++; emit("workbench:editor-changed");
          completeMove?.(args.reason || (item.id === pending.id ? "stale" : undefined));
          return;
        }
        if (command === "workbench_editor_relocation_preferences_done") {
          const item = state.files.find(file => file.id === args.id);
          if (item) delete (item.file as { relocatedFrom?: string }).relocatedFrom;
          persistSession(); state.revision++; emit("workbench:editor-changed"); return;
        }
        if (command === "workbench_follow_editor_link") {
          if (state.current !== args.sourceId) throw new Error("来源文件已切换");
          const id = `/root/${args.node}`, source = sources[args.node];
          if (source === undefined) throw new Error("目标文件不存在");
          if (!state.files.some(item => item.id === id)) state.files.push({ id, file: { rootId: "root", rootName: "Root", node: { id: args.node, name: args.node.split("/").pop(), size: source.length, directory: false } } });
          activate(id); persistSession(); state.revision++; emit("workbench:editor-changed"); return id;
        }
        if (command === "workbench_editor_select") {
          if (fixture.rejectSelection) throw new Error("标签清单写入失败");
          activate(args.id); persistSession(); state.revision++; emit("workbench:editor-changed"); return;
        }
        if (command === "workbench_editor_open_tree_file") {
          if (args.rootId.startsWith("workbench-remote-") && (window as any).__workbenchRemoteFixture) {
            const remote = (window as any).__workbenchRemoteFixture;
            const profile = (await remote("workbench_remote_roots")).find((item: any) => item.id === args.rootId);
            if (!profile) throw new Error("远程目录不可用");
            const node = await remote("workbench_remote_request", { rootId: args.rootId, request: { action: "details", node: args.node } });
            const id = `${args.rootId}:${args.node}`;
            const file = { rootId: args.rootId, rootName: profile.host, remoteHost: profile.host, remotePath: `${profile.host}:${node.path}`, node };
            if (!state.files.some(item => item.id === id)) state.files.push({ id, file });
            activate(id); persistSession(); state.revision++; emit("workbench:editor-changed"); return id;
          }
          const id = `/root/${args.node}`;
          const existing = state.files.find(item => item.id === id);
          const replacement = args.replace;
          if (replacement) {
            if (state.current !== replacement.id) throw new Error("当前标签已变化");
            if (existing?.id === replacement.id) return id;
            if (sources[args.node] === undefined || fixture.rejectTreeTarget === args.node) throw new Error("目标文件不存在");
            const index = state.files.findIndex(item => item.id === replacement.id);
            const targetIndex = state.files.findIndex(item => item.id === existing?.id);
            closeFiles([replacement.id]);
            if (replacement.discardUntitled) delete records[replacement.id.replace("workbench-buffer:", "")];
            if (existing) state.files.splice(state.files.indexOf(existing), 1);
            const next = existing ?? { id: `/root/${args.node}`, file: { rootId: "root", rootName: "Root", node: { id: args.node, name: args.node.split("/").pop(), size: sources[args.node].length, directory: false } } };
            state.files.splice(index - Number(targetIndex >= 0 && targetIndex < index), 0, next);
            activate(next.id); persist(); state.revision++; emit("workbench:editor-changed"); return next.id;
          }
          if (!existing) {
            if (args.rootId !== "root" || sources[args.node] === undefined) throw new Error("文件未授权");
            const parent = id.slice(0, id.lastIndexOf("/"));
            const name = id.slice(parent.length + 1);
            let position = state.files.length;
            for (const [index, item] of state.files.entries()) {
              const path = (item.file as { bufferPath?: string }).bufferPath ?? item.id;
              const separator = path.lastIndexOf("/");
              if (path.slice(0, separator) !== parent) continue;
              if (name < path.slice(separator + 1)) {
                position = index;
                break;
              }
              position = index + 1;
            }
            state.files.splice(position, 0, { id, file: { rootId: "root", rootName: "Root", node: { id: args.node, name, size: sources[args.node].length, directory: false } } });
          }
          activate(id); persistSession(); state.revision++; emit("workbench:editor-changed"); return id;
        }
        if (command === "workbench_editor_reorder") {
          const source = state.files.findIndex(file => file.id === args.id), anchor = state.files.findIndex(file => file.id === args.anchor);
          if (source < 0 || anchor < 0) throw new Error("文件标签已变化");
          const [file] = state.files.splice(source, 1);
          state.files.splice(anchor + Number(args.after) - Number(source < anchor), 0, file);
          persistSession(); state.revision++; emit("workbench:editor-changed"); return;
        }
        if (command === "workbench_show_browser") {
          if (args.id) fixture.revealed.push(args.id);
          if (localStorage.getItem("fixture-editor-no-roots")) localStorage.setItem("fixture-editor-shown-browser", "true");
          return;
        }
        if (command === "workbench_editor_reopen_closed_tab") {
          if (fixture.rejectSelection) throw new Error("标签清单写入失败");
          const entry = recent.pop();
          if (!entry) return;
          if (!state.files.some(file => file.id === entry.item.id)) state.files.splice(entry.position, 0, entry.item);
          activate(entry.item.id); persistSession(); state.revision++; emit("workbench:editor-changed"); return;
        }
        if (command === "workbench_editor_remove") {
          if (args.discardUntitled) { discardUntitled([args.id]); persist(); }
          else { rememberClosed(args.id); closeFiles([args.id]); persistSession(); }
          state.revision++; emit("workbench:editor-changed"); return;
        }
        if (command === "workbench_editor_confirm_file") {
          await (window as any).__beforeEditorConfirm?.(args.id);
          persistSession(); return;
        }
        if (command === "workbench_editor_finish_close") {
          fixture.finished.push(args);
          if (!args.cancelled && state.closing?.phase === "review") {
            state.closing.phase = "prepared";
            state.revision++; emit("workbench:editor-changed"); return;
          }
          if (!args.cancelled) {
            discardUntitled(args.discardUntitled ?? []);
            persist();
            state.files = []; state.current = "";
          }
          state.closing = null; state.revision++; emit("workbench:editor-changed"); return;
        }
        if (command === "workbench_editor_request_quit") { fixture.quit++; return; }
        if (command === "local_files_properties") {
          const files = args.rootId === "destination" ? fixture.targetFiles : sources;
          const directory = !args.node || fixture.directories.has(args.node) || Object.keys(files).some(node => node.startsWith(args.node + "/"));
          if (!directory && files[args.node] === undefined) throw new Error("文件不存在");
          return { path: `/root/${args.node}`, size: files[args.node]?.length ?? 0, directory, modifiedMs: 1, createdMs: 1600000000000, accessedMs: 1600000300000 };
        }
        const codec = localStorage.getItem("fixture-text-encoding");
        if (codec && ["local_files_read", "local_files_write", "local_files_save_as"].includes(command)) {
          const format = { encoding: codec, bom: codec.startsWith("utf-16"), lineEnding: "crlf" };
          if (command === "local_files_read") {
            if (args.encoding !== codec && !(format.bom && args.encoding === "auto")) throw new Error("TEXT_ENCODING: 请选择文件编码");
            return { ...snapshot(args.node), ...format };
          }
          if (command === "local_files_save_as") {
            (window as any).__encodedCopy = args;
            return true;
          }
          if (args.encoding !== codec || args.bom !== format.bom || args.lineEnding !== "crlf") throw new Error("错误的磁盘格式");
          if (args.expectedRevision !== sources[args.node]) throw new Error("STALE_REVISION: 旧版本");
          if (codec === "gb18030" && args.source.includes("\uE5E5")) throw new Error("GB18030 无法表示部分字符，请另存为 UTF-8 副本");
          fixture.writes.push(args.node);
          sources[args.node] = args.source;
          return { ...snapshot(args.node), ...format };
        }
        if (command === "local_files_read") return args.rootId === "destination" ? textSnapshot(fixture.targetFiles[args.node]!) : snapshot(args.node);
        if (command === "local_files_stat") {
          fixture.stats.push(args.node);
          if (args.rootId === "destination") return { size: fixture.targetFiles[args.node]?.length, modifiedMs: 1 };
          const image = images[args.node];
          if (args.node.endsWith(".svg") && image === undefined) throw new Error("image unavailable");
          if (image === undefined && sources[args.node] === undefined) throw new Error("文件不存在");
          return { size: image === undefined ? sources[args.node]?.length ?? 0 : new TextEncoder().encode(image).length, modifiedMs: 1, ...fileVersions[args.node] };
        }
        if (command === "local_files_read_asset") {
          fixture.assetReads.push(args.node);
          if (args.rootId !== "root" || images[args.node] === undefined) throw new Error("image unavailable");
          return Array.from(new TextEncoder().encode(images[args.node]).slice(args.offset, args.offset + args.length));
        }
        if (command === "local_files_write") {
          if (fixture.staleWrite === args.node) {
            const external = localStorage.getItem("fixture-change-during-write");
            if (external) sources[args.node] = external;
            throw new Error("STALE_REVISION: 文件已变化");
          }
          fixture.writes.push(args.node);
          if (args.rootId === "destination") {
            if (args.expectedRevision !== fixture.targetFiles[args.node]) throw new Error("STALE_REVISION: wrong destination");
            fixture.targetFiles[args.node] = args.source; return textSnapshot(args.source);
          }
          sources[args.node] = args.source; return snapshot(args.node);
        }
        if (command === "local_files_choose") {
          fixture.additionalGrant = true;
          fixture.targetFiles["deep/nested/remote.txt"] = "remote";
          return { id: "destination", name: "Destination" };
        }
        if (command === "local_files_roots") return localStorage.getItem("fixture-editor-no-roots") ? [] : [{ id: "root", name: "Root" }, ...(fixture.additionalGrant ? [{ id: "destination", name: "Destination" }] : [])];
        if (command === "workbench_editor_occupants") {
          const matching = state.files.flatMap((file, index) => file.file.node.id === args.node || file.file.node.id.startsWith(`${args.node}/`)
            ? [{ name: file.file.node.id, token: `${state.revision}:${index}`, window: "Editor 1", id: file.id }] : []);
          if (!args.focus) return matching;
          const focused = matching.find(item => item.token === args.focus);
          if (!focused) throw new Error("占用标签已变化");
          activate(focused.id); state.revision++; emit("workbench:editor-changed"); return [];
        }
        if (["local_files_create", "local_files_move", "local_files_transfer", "local_files_trash"].includes(command)) {
          if (args.node && state.files.some(file => file.file.node.id === args.node || file.file.node.id.startsWith(`${args.node}/`))) {
            throw new Error("PATH_IN_USE: 此文件或目录仍在编辑器中打开；请先保存并关闭相关文件");
          }
          const target = [args.parent, args.name].filter(Boolean).join("/");
          const targetFiles = args.targetRootId === "destination" ? fixture.targetFiles : sources;
          if (command === "local_files_create") {
            if (args.directory) fixture.directories.add(target);
            else sources[target] = "";
          } else if (command === "local_files_trash") {
            for (const path of Object.keys(sources)) if (path === args.node || path.startsWith(`${args.node}/`)) delete sources[path];
            fixture.directories.delete(args.node);
          } else {
            if (target in targetFiles) throw new Error("TARGET_EXISTS");
            for (const path of Object.keys(sources)) {
              if (path !== args.node && !path.startsWith(`${args.node}/`)) continue;
              targetFiles[target + path.slice(args.node.length)] = sources[path];
              if (command !== "local_files_transfer" || args.moving) delete sources[path];
            }
          }
          fixture.treeWrites.push(command);
          return target;
        }
        if (command === "local_files_list") {
          fixture.directoryReads.push({ node: args.node, offset: args.offset ?? 0 });
          const denials = directoryDenials.get(args.node) ?? 0;
          if (denials > 0) {
            directoryDenials.set(args.node, denials - 1);
            throw new Error("Operation not permitted (os error 1)");
          }
          if (fixture.failedDirectory && args.node === fixture.failedDirectory) throw new Error("目录暂时不可读");
          const prefix = args.node ? `${args.node}/` : "";
          const files = args.rootId === "destination" ? fixture.targetFiles : sources;
          const known = [...Object.keys(files), ...[...fixture.directories].map(path => `${path}/`)];
          if (args.node && !known.some(path => path.startsWith(prefix))) throw new Error("找不到目录");
          const children = new Map<string, { id: string; name: string; directory: boolean; size: number }>();
          for (const path of known.filter(path => path.startsWith(prefix) && path !== prefix)) {
            const [name, rest] = path.slice(prefix.length).split("/");
            if ((rest === undefined || args.options?.filterDirectories) && args.options?.query && !name.toLowerCase().includes(args.options.query.toLowerCase())) continue;
            children.set(name, { id: prefix + name, name, directory: rest !== undefined, size: 0 });
          }
          const page = [...children.values()];
          const offset = args.offset ?? 0;
          const end = offset + treePageSize;
          return { nodes: page.slice(offset, end), next: end < page.length ? end : null };
        }
        if (command === "local_files_display_path") return `${args.rootId === "destination" ? "/destination" : "/root"}/${args.node}`;
        return;
      },
    };
  }, { sources, initial, images, macMenu, treePageSize, nativeWatches });
  await page.goto("/cross.html");
}

async function setupLibraryEditor(page: Page, draft: string | null = null) {
  await setupIndependentEditor(page, { "same.md": "# Disk\n\noriginal disk" }, "same.md");
  await expect(page.getByRole("tab", { name: "same.md" })).toBeVisible();
  await page.evaluate(draft => {
    const item = (window as any).__editorFixture.state.files[0];
    const doc = "a".repeat(32);
    const library = { id: `cross-library:${doc}`, openRevision: 1, file: {
      libraryDocumentId: doc, rootId: "cross-library", rootName: "文档库", node: { id: doc, name: "same.md", size: 23, directory: false },
    } };
    localStorage.setItem("fixture-editor-session", JSON.stringify({ files: [item, library], current: library.id }));
    localStorage.setItem("fixture-library-document", JSON.stringify({ version: 1, revision: 1, modifiedMs: 1, source: "# Library\n\noriginal library", draft }));
  }, draft);
  await page.addInitScript(() => {
    const record = JSON.parse(localStorage.getItem("fixture-library-document")!);
    const data = { record, writes: [] as string[], fail: false, pause: false, resume: undefined as (() => void) | undefined, diskCalls: [] as string[] };
    (window as any).__library = data;
    (window as any).__libraryInvoke = async (command: string, args: any) => {
      if (command === "workbench_library_read") return structuredClone(record);
      if (command !== "workbench_library_write" || args.id !== "a".repeat(32)) throw new Error("unexpected library request");
      if (args.expectedVersion !== record.version) throw new Error("unexpected version");
      const change = args.change;
      if (change.kind === "save") {
        if (data.fail) throw new Error("文档库测试写入失败");
        if (data.pause) await new Promise<void>(resolve => { data.resume = resolve; });
        record.revision++; record.modifiedMs++; record.source = change.source;
      }
      data.writes.push(change.kind);
      record.draft = change.kind === "checkpoint" && change.source !== record.source ? change.source : null;
      record.version++;
      localStorage.setItem("fixture-library-document", JSON.stringify(record));
      return { version: record.version, revision: record.revision, modifiedMs: record.modifiedMs };
    };
  });
  await page.reload();
  await expect(page.locator(".workbench-editor-tab[data-library] [role=tab]")).toHaveAttribute("aria-selected", "true");
}

test("Editor 文档库块模式删除标题不影响章节，撤销后自动保存", async ({ page }) => {
  await setupLibraryEditor(page);
  const body = page.locator(".workbench-rendered-session:visible .ProseMirror");
  await expect(body).toBeEditable();
  await page.getByRole("button", { name: "第 1 块操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "打开块模式", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "标题块工作区" });
  await dialog.getByRole("button", { name: "删除此块" }).click();
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(body).toBeFocused();
  await expect(body.locator("h1")).toHaveCount(0);
  const saved = () => page.evaluate(() => (window as any).__library.record.source as string);
  await expect.poll(saved).toMatch(/^original library\n?$/);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(body.locator("h1")).toHaveText("Library");
  await expect.poll(saved).toBe("# Library\n\noriginal library");
  expect(await page.evaluate(() => (window as any).__library.diskCalls)).toEqual([]);
});

test("Editor 文档库与同名磁盘文件分开保存、切换、恢复并隔离文件菜单", async ({ page }) => {
  await setupLibraryEditor(page);
  const library = page.locator(".workbench-editor-tab[data-library] [role=tab]");
  const disk = page.locator(".workbench-editor-tab:not([data-library]) [role=tab]");
  const body = page.locator(".ProseMirror:visible");
  await expect(body).toBeEditable();
  await expect(body).toContainText("original library");
  await expect(library).toContainText("文档库");
  await expect(page.getByRole("button", { name: "文件编码", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "重新读取原文件", exact: true })).toHaveCount(0);
  await library.click({button:"right"});
  const menu = page.getByRole("menu", { name:"编辑文件标签菜单" });
  await expect(menu).toContainText("复制标题");
  await expect(menu).not.toContainText(/复制路径|在文件浏览中显示|收藏|复制完整路径|删除本机编辑草稿/);
  await page.keyboard.press("Escape");
  await body.getByText("original library", { exact:true }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 追加");
  await expect(body).toContainText("追加");
  await disk.click();
  await expect(body).toContainText("original disk");
  await expect.poll(() => page.evaluate(() => (window as any).__library.record.source)).toContain("追加");
  await page.getByRole("button", { name:"点击设为可编辑", exact:true }).click();
  await body.getByText("original disk", { exact:true }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" 磁盘");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.sources["same.md"])).toContain("磁盘");
  await library.click();
  await expect(body).not.toContainText("磁盘");
  await page.getByRole("button", {name:"切换到 Markdown 源码"}).click();
  const source=page.locator(".cm-content:visible");
  await expect(source).toContainText("追加");
  await source.click(); await page.keyboard.press("End"); await page.keyboard.insertText(" 源码");
  await expect.poll(() => page.evaluate(() => (window as any).__library.record.source)).toContain("源码");
  expect(await page.evaluate(() => (window as any).__library.diskCalls)).toEqual([]);
  expect(await page.evaluate(() => (window as any).__library.record.draft)).toBeNull();
  await page.reload();
  await expect(source).toContainText("源码");
  await expect(library).toHaveAttribute("aria-selected","true");
  await expect(page.getByRole("tab",{name:"same.md",exact:true})).toHaveCount(2);
});

test("Editor 文档库保留草稿先恢复到编辑器，继续编辑后才自动保存，失败可重试", async ({ page }) => {
  await setupLibraryEditor(page,"# Draft\n\nrecovered text");
  const body=page.locator(".ProseMirror:visible");
  await expect(body).toContainText("recovered text");
  await expect(body).toBeEditable();
  await expect(page.getByRole("button", { name: "保存到文档库",exact:true })).toBeEnabled();
  await page.waitForTimeout(850);
  expect(await page.evaluate(() => (window as any).__library.writes)).toEqual([]);
  await page.evaluate(() => { (window as any).__library.fail=true; });
  await body.getByText("recovered text",{exact:true}).click();
  await page.keyboard.press("End"); await page.keyboard.insertText(" now");
  const error=page.getByRole("dialog",{name:"文档库操作异常"});
  await expect(error).toContainText("文档库测试写入失败");
  expect(await page.evaluate(() => (window as any).__library.record.draft)).toContain("now");
  expect(await page.evaluate(() => (window as any).__library.record.source)).toContain("original library");
  await page.evaluate(() => { (window as any).__library.fail=false; });
  await page.keyboard.press("Escape");
  await page.getByRole("button", {name:"保存到文档库",exact:true}).click();
  await expect.poll(() => page.evaluate(() => (window as any).__library.record.source)).toContain("now");
  expect(await page.evaluate(() => (window as any).__library.record.draft)).toBeNull();
});

test("Editor 文档库自动保存时继续输入和关闭只提交最新内容", async ({ page }) => {
  await setupLibraryEditor(page);
  await page.evaluate(() => { (window as any).__library.pause=true; });
  const body=page.locator(".ProseMirror:visible");
  await body.getByText("original library",{exact:true}).click();
  await page.keyboard.press("End"); await page.keyboard.insertText(" first");
  await expect.poll(() => page.evaluate(() => !!(window as any).__library.resume)).toBe(true);
  await page.keyboard.insertText(" second");
  await expect(body).toContainText("second");
  await page.locator(".workbench-editor-tab[data-library]").hover();
  await page.locator(".workbench-editor-tab[data-library] .btn-icon").click();
  await page.evaluate(() => { const data=(window as any).__library; data.pause=false;data.resume(); });
  await expect(page.locator(".workbench-editor-tab[data-library]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__library.record.source)).toContain("second");
  expect(await page.evaluate(() => (window as any).__library.record.draft)).toBeNull();
  await expect(body).toContainText("original disk");
});

test("Editor SSH 保留 UTF-16LE 并在回执丢失后按原编码核验，不重复写入", async ({ page }) => {
  const profile = { id: `workbench-remote-${"c".repeat(64)}`, host: "office", directory: "/project", readOnly: false, textEncodings: true };
  const bytes = (text: string) => Buffer.from("\ufeff" + text.replaceAll("\n", "\r\n"), "utf16le");
  const revision = (text: string) => createHash("sha256").update(bytes(text)).digest("hex");
  let contents = "文档\n中文";
  const node = { id: "doc.txt", name: "doc.txt", directory: false, size: bytes(contents).length };
  const reads: string[] = [], writes: string[] = [], digests: string[] = [];
  await page.exposeFunction("__workbenchRemoteFixture", (command, args) => {
    if (command === "workbench_remote_roots") return [profile];
    if (command === "workbench_encoded_text_digest") {
      expect(args).toMatchObject({ encoding: "utf-16le", bom: true, lineEnding: "crlf" });
      digests.push(args.source);
      return revision(args.source);
    }
    expect(args.rootId).toBe(profile.id);
    const { action, encoding, source } = args.request;
    if (action === "list") return { nodes: [node], next: null };
    if (action === "details") return { ...node, path: `${profile.directory}/${node.id}`, readonly: false };
    if (action === "writeEncoded") {
      expect(args.request).toMatchObject({ node: node.id, encoding: "utf-16le", bom: true, lineEnding: "crlf", revision: revision(contents) });
      writes.push(source);
      contents = source;
      throw new Error("REMOTE_WRITE_UNKNOWN: Lost receipt");
    }
    if (action === "readEncoded") reads.push(encoding);
    else if (action !== "stat") throw new Error(`Unexpected remote action ${action}`);
    return { source: contents, revision: revision(contents), size: bytes(contents).length, modifiedMs: 3, bom: true, lineEnding: "crlf", encoding: "utf-16le" };
  });
  await setupIndependentEditor(page, { "local.txt": "local" }, "local.txt");
  await page.evaluate(({ profile, node }) => {
    const { state } = (window as any).__editorFixture;
    state.current = `${profile.id}:${node.id}`;
    state.files.push({ id: state.current, file: { rootId: profile.id, rootName: profile.host, node, remoteHost: profile.host,
      remotePath: `${profile.host}:${profile.directory}/${node.id}` } });
    state.revision++;
    (window as any).__editorEmit("workbench:editor-changed");
  }, { profile, node });
  const editor = page.locator(".cm-content:visible");
  await expect(editor).toContainText("文档");
  await expect(page.getByRole("button", { name: "文件编码", exact: true })).toHaveText("UTF-16LE");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  const changed = "文档\n更新后";
  await replaceSource(editor, changed);
  const save = page.getByRole("button", { name: "保存文件", exact: true });
  await save.click();
  await expect.poll(() => digests).toEqual([changed]);
  await expect(save).toBeDisabled();
  expect(reads).toEqual(expect.arrayContaining(["auto", "utf-16le"]));
  expect(writes).toEqual([changed]);
  await expect(page.getByRole("tab", { name: "doc.txt", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("Editor 在解码失败后显式重读 GB18030，阻止有损写入并保留原文和恢复草稿", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("fixture-text-encoding", "gb18030"));
  await setupIndependentEditor(page, { "notes.txt": "汉字" }, "notes.txt");
  const dialog = page.getByRole("dialog", { name: "文件编码" });
  await page.getByRole("button", { name: "选择文件编码" }).click();
  const select = dialog.getByRole("combobox", { name: "读取编码" });
  await expect(select).toBeFocused();
  await select.selectOption("utf-16le");
  const read = dialog.getByRole("button", { name: "按此编码重新读取" });
  await read.click();
  await expect(dialog.getByRole("alert")).toContainText("请选择文件编码");
  await select.selectOption("gb18030");
  await read.click();
  const view = page.locator(".cm-content:visible");
  await expect(view).toHaveText("汉字");
  const encoding = page.getByRole("button", { name: "文件编码", exact: true });
  await expect(encoding).toHaveText("GB18030");
  await encoding.click();
  await select.selectOption("utf-8");
  await read.click();
  await expect(dialog.getByRole("alert")).toContainText("请选择文件编码");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(view).toHaveText("汉字");
  await page.reload();
  await expect(view).toHaveText("汉字");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await view.click();
  await page.keyboard.press("ControlOrMeta+a");
  const changed = "未保存\uE5E5";
  await page.keyboard.insertText(changed);
  const drafts = () => readFileRecoveryDrafts(page, "file-workbench-local-recovery");
  await expect.poll(drafts).toEqual([expect.objectContaining({ source: changed, encoding: "gb18030", lineEnding: "crlf" })]);
  await page.getByRole("button", { name: "保存文件", exact: true }).click();
  const rejected = page.getByRole("dialog", { name: "文件操作异常" });
  await expect(rejected).toContainText("无法表示部分字符");
  await rejected.getByRole("button", { name: "关闭文件操作异常", exact: true }).click();
  await encoding.click();
  await expect(read).toBeDisabled();
  await dialog.getByRole("button", { name: "另存为 UTF-8 副本" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__encodedCopy)).toMatchObject({ source: changed, encoding: "utf-8", bom: false, lineEnding: "crlf" });
  await expect(view).toHaveText(changed);
  expect(await page.evaluate(() => (window as any).__editorFixture.sources["notes.txt"])).toBe("汉字");
  await view.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("新内容");
  await page.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.sources["notes.txt"])).toBe("新内容");
  await expect.poll(drafts).toEqual([]);
});

for (const codec of ["utf-16le", "utf-16be"]) test(`Editor 自动读取 ${codec} BOM 并在保存时保留原字节序和换行`, async ({ page }) => {
  await page.addInitScript(value => localStorage.setItem("fixture-text-encoding", value), codec);
  await setupIndependentEditor(page, { "doc.md": "# Heading\n\n内容" }, "doc.md");
  const encoding = page.getByRole("button", { name: "文件编码", exact: true });
  await expect(encoding).toHaveText(codec.toUpperCase());
  await encoding.click();
  const dialog = page.getByRole("dialog", { name: "文件编码" });
  await expect(dialog).toContainText(codec.toUpperCase() + " BOM · CRLF");
  await dialog.getByRole("button", { name: "取消" }).click();
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  const body = page.locator('.ProseMirror[contenteditable="true"]:visible');
  await body.getByText("内容", { exact: true }).click();
  await page.keyboard.insertText("编辑");
  await expect(body).toContainText("编辑");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.sources["doc.md"])).toContain("编辑");
  await expect(encoding).toHaveText(codec.toUpperCase());
});

test("文件剪贴板在浏览窗口和 Editor 文件树间共享，正文快捷键保持文本操作", async ({ context, page }) => {
  const clipboard = await mockFileClipboard(context);
  const editorPage = await context.newPage();
  await setupRoadmapFileBrowser(page, { "from/a.txt": "a", "from/b.txt": "b" }, "Linux x86_64");
  await setupIndependentEditor(editorPage, { "start.txt": "current text", "from/a.txt": "a", "from/b.txt": "b", "to/existing.txt": "existing" }, "start.txt", {}, true, 50);
  await displayWorkbenchPalette(editorPage, "calm");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  await left.getByRole("option").filter({ hasText: "a.txt" }).click();
  await left.getByRole("listbox").press("Control+c");
  await expect.poll(clipboard.nodes).toEqual(["from/a.txt"]);

  await editorPage.evaluate(() => (window as any).__editorEmit("workbench:file-clipboard-changed"));
  await editorPage.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = editorPage.getByRole("complementary", { name: "文件树", exact: true });
  const to = tree.getByRole("button", { name: "to", exact: true });
  await to.click({ button: "right" });
  await editorPage.getByRole("menu", { name: "文件树菜单" }).getByRole("menuitem", { name: "粘贴到此目录", exact: true }).click();
  const editorFiles = () => editorPage.evaluate(() => (window as any).__editorFixture.sources);
  await expect.poll(async () => (await editorFiles())["to/a.txt"]).toBe("a");
  expect((await editorFiles())["from/a.txt"]).toBe("a");
  await editorPage.getByRole("dialog", { name: "文件操作队列" }).getByRole("button", { name: "收起操作队列" }).click();

  await editorPage.getByRole("button", { name: "允许编辑", exact: true }).click();
  const text = editorPage.locator(".cm-content:visible");
  await selectSource(text, 0, 7);
  await text.press("Meta+c");
  expect(clipboard.writes).toEqual(["copy"]);
  await pasteEditorText(text, "pasted");
  await expect(text).toHaveText("pasted text");
  expect((await editorFiles())["to/a.txt"]).toBe("a");

  const from = tree.getByRole("button", { name: "from", exact: true });
  if (await from.getAttribute("aria-expanded") !== "true") await from.click();
  const b = tree.getByRole("button", { name: "b.txt", exact: true });
  await b.press("Meta+x");
  await expect(b).toHaveAttribute("data-file-cut", "true");
  expect((await editorFiles())["from/b.txt"]).toBe("b");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const destinationList = right.getByRole("listbox");
  await destinationList.click({ button: "right", position: { x: 36, y: 70 } });
  await page.getByRole("menu", { name: "当前目录菜单" }).getByRole("menuitem", { name: /^粘贴/ }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__roadmapFiles["to/b.txt"])).toBe("b");
  await expect.poll(clipboard.nodes).toEqual([]);
  await editorPage.evaluate(() => (window as any).__editorEmit("workbench:file-clipboard-changed"));
  await expect(b).not.toHaveAttribute("data-file-cut");
});

for (const { width, palette, dark } of [{ width: 1280, palette: "light", dark: false }, { width: 390, palette: "mono-aware", dark: true }]) {
  test(`Editor 文件树空状态按钮继承主题，保持文本尺寸和键盘焦点 ${palette}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 760 });
    await page.addInitScript(() => localStorage.setItem("fixture-editor-no-roots", "true"));
    await setupIndependentEditor(page, {});
    const create = page.locator(".workbench-editor-empty").getByRole("button", { name: "新建文件", exact: true });
    await expect(create).toBeVisible();
    await displayWorkbenchPalette(page, palette);
    if (dark) await page.evaluate(() => document.documentElement.classList.replace("theme-light", "theme-dark"));
    await page.getByRole("button", { name: "文件树", exact: true }).click();
    const tree = page.getByRole("complementary", { name: "文件树", exact: true });
    const open = tree.getByRole("button", { name: "打开文件浏览", exact: true });
    const note = tree.getByText("在文件浏览中授权目录后即可查看。", { exact: true });
    await expect(open).toBeVisible();
    const styles = (button: Locator) => button.evaluate(element => {
      const value = getComputedStyle(element);
      return {
        appearance: value.appearance, color: value.color, background: value.backgroundColor,
        border: value.border, radius: value.borderRadius, font: value.fontFamily, size: value.fontSize,
      };
    });
    const openingStyle = await styles(open);
    expect(openingStyle.appearance).toBe("none");
    expect(openingStyle).toEqual(await styles(create));
    const fonts = await note.evaluate(element => ({ font: getComputedStyle(element).fontFamily, size: getComputedStyle(element).fontSize }));
    expect(openingStyle).toMatchObject(fonts);
    expect(openingStyle.radius).toBe(await open.evaluate(element => getComputedStyle(element).getPropertyValue("--ui-radius-medium").trim()));
    const noteBox = (await note.boundingBox())!, actionBox = (await open.boundingBox())!, treeBox = (await tree.boundingBox())!;
    expect(actionBox.y).toBeGreaterThanOrEqual(noteBox.y + noteBox.height + 4);
    expect(actionBox.x + actionBox.width).toBeLessThanOrEqual(treeBox.x + treeBox.width);
    await page.keyboard.press("Tab");
    await open.focus();
    await expect(open).toHaveCSS("outline-style", "solid");
    await tree.screenshot({ path: testInfo.outputPath("file-tree-empty.png"), animations: "disabled" });
    await open.press("Enter");
    await expect.poll(() => page.evaluate(() => localStorage.getItem("fixture-editor-shown-browser"))).toBe("true");
    await create.click();
    await expect(page.getByRole("tab", { name: "未保存 未命名", exact: true })).toBeVisible();
  });
}

test("Editor 文件树打开符号链接时复用目标标签，目标失效时保留当前文件", async ({ page }) => {
  await setupIndependentEditor(page, { "start.txt": "start", "target.txt": "actual content" }, "start.txt", {}, false, 50);
  await page.evaluate(() => {
    const bridge = (window as any).__TAURI_INTERNALS__;
    const invoke = bridge.invoke.bind(bridge);
    const target = { name: "target.txt", id: "target.txt", directory: false, size: 14 };
    bridge.invoke = async (command: string, args: any) => {
      if (command === "local_files_resolve_link") {
        if (args.rootId === "root" && args.node === "alias.txt") return target;
        throw new Error("符号链接的目标超出当前授权目录");
      }
      const value = await invoke(command, args);
      if (command === "local_files_list" && args.rootId === "root" && !args.node && args.options?.includeLinks) {
        value.nodes.push(
          { ...target, name: "alias.txt", id: "alias.txt", link: "file" },
          { ...target, name: "changed.txt", id: "changed.txt", link: "file" },
          { ...target, name: "outside.txt", id: "outside.txt", link: "outside-root" },
        );
      }
      return value;
    };
  });
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  const target = page.getByRole("tab", { name: "target.txt", exact: true });
  await tree.getByRole("button", { name: "alias.txt", exact: true }).click({button:"right"});
  await page.getByRole("menuitem",{name:"在新编辑器窗口打开",exact:true}).click();
  await expect.poll(() => page.evaluate(() => (window as any).__newEditorFile)).toEqual({rootId:"root",node:"target.txt"});
  await tree.getByRole("button", { name: "alias.txt", exact: true }).click();
  await expect(target).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".cm-content:visible")).toContainText("actual content");
  await expect(page.getByRole("tab", { name: "alias.txt", exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: "start.txt", exact: true }).click();
  await tree.getByRole("button", { name: "alias.txt", exact: true }).click();
  await expect(target).toHaveAttribute("aria-selected", "true");
  await expect(tree.getByRole("button", { name: "outside.txt", exact: true })).toBeDisabled();
  await tree.getByRole("button", { name: "changed.txt", exact: true }).click();
  await expect(tree.getByRole("status").filter({ hasText: "符号链接的目标超出当前授权目录" })).toBeVisible();
  await expect(target).toHaveAttribute("aria-selected", "true");
});

test("Editor 手动刷新文件树时一个目录不可读也会更新其它目录", async ({ page }) => {
  await setupIndependentEditor(page, { "docs/current.txt": "current", "other/old.txt": "old" }, "docs/current.txt", {}, false, 50);
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  await expect(tree.getByRole("button", { name: "current.txt", exact: true })).toBeVisible();
  await tree.getByRole("button", { name: "other", exact: true }).click();
  await expect(tree.getByRole("button", { name: "old.txt", exact: true })).toBeVisible();
  await page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    fixture.failedDirectory = "docs";
    fixture.sources["other/new.txt"] = "new";
  });
  await tree.getByRole("button", { name: "刷新文件树", exact: true }).click();
  await expect(tree.getByRole("status")).toContainText("部分目录刷新失败：docs");
  await expect(tree.getByRole("button", { name: "current.txt", exact: true })).toBeVisible();
  await expect(tree.getByRole("button", { name: "new.txt", exact: true })).toBeVisible();
});

test("Editor 文件树展开、定位和切换标签保留草稿，宽度及展开目录可恢复", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int alpha;", "docs/one.md": "# One", "docs/two.md": "# Two" }, "docs/one.md");
  const tree = page.getByRole("complementary", { name: "文件树" });
  const toggle = page.getByRole("button", { name: "文件树", exact: true });
  const alpha = tree.getByRole("button", { name: "alpha.c", exact: true });
  const content = page.locator(".cm-content:visible");
  await expect(tree).toBeHidden();
  await toggle.click();
  await expect(tree.getByRole("button", { name: "Root", exact: true })).toHaveAttribute("aria-expanded", "true");
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" }).getByRole("tab");
  await expect(tabs).toHaveCount(1);
  await alpha.click();
  await expect(content).toContainText("int alpha;");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(content, "int unsaved_alpha;");
  await expect(alpha).toHaveAttribute("aria-current", "true");
  await expect(tree.getByRole("button", { name: "docs", exact: true })).toHaveAttribute("aria-expanded", "true");
  const filter = tree.getByRole("searchbox", { name: "过滤文件树名称", exact: true });
  await filter.fill("two.md");
  const two = tree.getByRole("button", { name: "two.md", exact: true });
  await expect(two).toBeVisible();
  await expect(tree.getByRole("button", { name: "one.md", exact: true })).toHaveCount(0);
  await two.click();
  await expect(page.getByRole("heading", { name: "Two", exact: true })).toBeVisible();
  await expect(two).toHaveAttribute("aria-current", "true");
  await tree.getByRole("button", { name: "在文件树中显示当前文件", exact: true }).click();
  await expect(filter).toHaveValue("");
  await expect(two).toBeFocused();
  await alpha.click();
  await expect(content).toContainText("int unsaved_alpha;");
  await expect(tabs).toHaveCount(3);
  const divider = page.getByRole("separator", { name: "文件树宽度" });
  await divider.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "256");
  await page.reload();
  await expect(divider).toHaveAttribute("aria-valuenow", "256");
  await expect(tree.getByRole("button", { name: "docs", exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect(content).toBeFocused();
  await tree.getByRole("button", { name: "收起文件树", exact: true }).click();
  await expect(tree).toBeHidden();
  await expect(toggle).toBeFocused();
  await toggle.click();
  await page.setViewportSize({ width: 640, height: 780 });
  await expect(divider).toBeHidden();
  await tree.getByRole("button", { name: "one.md", exact: true }).click();
  await expect(tree).toBeHidden();
  await expect(page.getByRole("heading", { name: "One", exact: true })).toBeVisible();
});

test("Editor 文件树按名称插入同目录标签，并保留手动排序与重开位置", async ({ page }) => {
  await setupIndependentEditor(page, {
    "docs/file10.txt": "ten",
    "docs/file2.txt": "two",
    "docs/file3.txt": "three",
    "extra/other.txt": "other",
  }, "docs/file2.txt", {}, false, 50);
  const tree = page.getByRole("complementary", { name: "文件树" });
  const treeItem = (name: string) => tree.getByRole("button", { name, exact: true });
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" }).getByRole("tab");
  const tabPaths = () => tabs.evaluateAll(items => items.map(item => item.closest("[data-editor-tab-id]")?.getAttribute("data-editor-tab-id")));
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  await treeItem("extra").click();
  await treeItem("other.txt").click();
  await treeItem("file3.txt").click();
  await treeItem("file10.txt").click();
  const sorted = ["/root/docs/file10.txt", "/root/docs/file2.txt", "/root/docs/file3.txt", "/root/extra/other.txt"];
  await expect.poll(tabPaths).toEqual(sorted);
  const ten = tabs.filter({ hasText: "file10.txt" });
  await expect(ten).toHaveAttribute("aria-selected", "true");
  await ten.press("Alt+ArrowRight");
  const manual = [sorted[1], sorted[0], sorted[2], sorted[3]];
  await expect.poll(tabPaths).toEqual(manual);
  await treeItem("other.txt").click();
  await treeItem("file10.txt").click();
  await expect(ten).toHaveAttribute("aria-selected", "true");
  await expect.poll(tabPaths).toEqual(manual);
  await page.reload();
  await expect.poll(tabPaths).toEqual(manual);
  await expect(ten).toHaveAttribute("aria-selected", "true");
});

test("Editor 跨窗口打开已占用的文件不会丢弃当前修改或替换当前标签", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "start", "beta.c": "second" }, "alpha.c", {}, false, 50);
  await page.evaluate(() => {
    const w = window as any;
    const original = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (command: string,args: any) => {
      if (command === "workbench_editor_occupants" && args.node === "beta.c") {
        if (args.focus) { w.__focusedEditor = args.focus; return []; }
        return [{ otherWindow:true, token:"another:5:1" }];
      }
      return original(command,args);
    };
  });
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(page.locator(".cm-content:visible"), "unsaved");
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  await page.getByRole("complementary", { name: "文件树", exact: true }).getByRole("button", { name: "beta.c", exact: true }).click({ modifiers: ["Meta"] });
  await expect.poll(() => page.evaluate(() => (window as any).__focusedEditor)).toBe("another:5:1");
  await expect(page.getByRole("dialog", { name: "未保存的文件编辑", exact: true })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /alpha\.c$/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".cm-content:visible")).toHaveText("unsaved");
});

test("Editor Command 单击文件树替换标签，保留取消、缺失目标和外部变化的原标签", async ({ page }) => {
  await setupIndependentEditor(page, { "a-start.c": "int start;", "beta.c": "int beta;", "other.c": "int other;", "next.c": "int next;", "missing.c": "int missing;" }, "a-start.c", {}, true, 50);
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" }).getByRole("tab");
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  const replace = (name: string) => tree.getByRole("button", { name, exact: true }).click({ modifiers: ["Meta"] });
  const source = page.locator(".cm-content:visible");
  await expect(source).toContainText("int start;");
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  await tree.getByRole("button", { name: "beta.c", exact: true }).click();
  await tree.getByRole("button", { name: "other.c", exact: true }).click();
  await tabs.first().click();
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(source, "int edited;");
  await replace("a-start.c");
  await expect(source).toContainText("int edited;");
  await replace("next.c");
  const leave = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
  await leave.getByRole("button", { name: "取消", exact: true }).click();
  await expect(tabs.first()).toHaveText(/a-start.c/);
  await expect(source).toContainText("int edited;");
  await replace("next.c");
  await leave.getByRole("button", { name: "保存后继续", exact: true }).click();
  await expect(tabs.first()).toHaveText("next.c");
  await expect(tabs).toHaveCount(3);
  await expect(source).toContainText("int next;");
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.sources["a-start.c"])).toBe("int edited;");
  await page.evaluate(() => { (window as any).__editorFixture.rejectTreeTarget = "missing.c"; });
  await replace("missing.c");
  await expect(tree.getByRole("status").filter({ hasText: "目标文件不存在" })).toBeVisible();
  await expect(tabs.first()).toHaveText("next.c");

  await page.evaluate(() => { (window as any).__editorFixture.sources["next.c"] = "int disk;"; });
  await replace("beta.c");
  const disk = page.getByRole("dialog", { name: "磁盘文件变更", exact: true });
  await expect(disk).toBeVisible();
  await expect(tabs.first()).toHaveAccessibleName("next.c");
  await disk.getByRole("button", { name: "稍后处理", exact: true }).click();
  await expect(source).toContainText("int next;");
  await replace("beta.c");
  await disk.getByRole("button", { name: "载入磁盘版本", exact: true }).click();
  await expect(source).toContainText("int disk;");
  await replace("beta.c");
  await expect(tabs.first()).toHaveText("beta.c");
  await expect(tabs).toHaveCount(2);
  await expect(source).toContainText("int beta;");
  await page.reload();
  await expect(tabs.first()).toHaveText("beta.c");
  await expect(source).toContainText("int beta;");
});

test("Editor Command 单击替换渲染文档时可以保留并恢复未保存草稿", async ({ page }) => {
  await setupIndependentEditor(page, { "start.md": "# Start\n\nOriginal paragraph.\n", "next.md": "# Target\n" }, "start.md", {}, true, 50);
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  const rendered = page.locator(".ProseMirror:visible");
  await rendered.getByText("Original paragraph.", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" Recovered draft.");
  await expect(rendered).toContainText("Recovered draft.");
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  await tree.getByRole("button", { name: "next.md", exact: true }).click({ modifiers: ["Meta"] });
  const leave = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
  await leave.getByRole("button", { name: "保留草稿后继续", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Target", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: /start\.md$/ })).toHaveCount(0);
  await tree.getByRole("button", { name: "start.md", exact: true }).click();
  await page.getByRole("button", { name: "恢复草稿", exact: true }).click();
  await expect(page.locator(".cm-content:visible")).toContainText("Recovered draft.");
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect(rendered).toContainText("Recovered draft.");
});

test("Editor 文件树自动定位随标签更新，目录浏览复用同目录分页", async ({ page }) => {
  const parent = "src/a/b/c";
  await setupIndependentEditor(page, {
    "alpha.c": "int alpha;",
    "src/a/b/c/one.txt": "one",
    "src/a/b/c/two.txt": "two",
    "src/a/b/d/three.txt": "three",
  });
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  const tab = (name: string) => tabs.getByRole("tab", { name: new RegExp(name + "$") });
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  const directory = tree.getByRole("button", { name: "浏览此目录", exact: true });
  const fullTree = tree.getByRole("list", { name: "已授权目录", exact: true });
  const file = (name: string) => fullTree.getByRole("button", { name, exact: true });
  const directoryReads = () => page.evaluate(() => (window as any).__editorFixture.directoryReads as { node: string; offset: number }[]);
  await tab("one.txt").click();
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  await expect(directory).toBeEnabled();
  await expect(directory).toHaveAttribute("title", /\/root\/src\/a\/b\/c$/);
  await expect(tree.getByRole("region", { name: "当前目录", exact: true })).toHaveCount(0);
  const refresh = (await tree.getByRole("button", { name: "刷新文件树" }).boundingBox())!;
  expect((await directory.boundingBox())!.x).toBeGreaterThanOrEqual(refresh.x + refresh.width);
  await expect(file("one.txt")).toHaveAttribute("aria-current", "true");
  await expect(file("two.txt")).toHaveCount(0);
  await tab("three.txt").click();
  await expect(directory).toHaveAttribute("title", /\/root\/src\/a\/b\/d$/);
  await expect(file("three.txt")).toHaveAttribute("aria-current", "true");
  await tab("two.txt").click();
  await expect(file("two.txt")).toHaveAttribute("aria-current", "true");
  const beforeSwitch = await directoryReads();
  await tab("one.txt").click();
  await expect(directory).toHaveAttribute("title", /\/root\/src\/a\/b\/c$/);
  await expect(file("one.txt")).toHaveAttribute("aria-current", "true");
  await expect(file("one.txt")).not.toBeFocused();

  await directory.click();
  const siblings = tree.getByRole("list", { name: "此目录内容", exact: true });
  const returnToTree = tree.getByRole("button", { name: "返回完整文件树", exact: true });
  await expect(siblings.getByRole("button", { name: "one.txt", exact: true })).toBeVisible();
  await expect(siblings.getByRole("button", { name: "two.txt", exact: true })).toBeVisible();
  await tab("two.txt").click();
  await expect(siblings.getByRole("button", { name: "two.txt", exact: true })).toHaveAttribute("aria-current", "true");
  await tab("three.txt").click();
  await expect(returnToTree).toHaveAttribute("title", /\/root\/src\/a\/b\/d$/);
  await expect(siblings.getByRole("button", { name: "three.txt", exact: true })).toHaveAttribute("aria-current", "true");
  await expect(fullTree).toHaveCount(0);
  await tab("one.txt").click();
  await expect(siblings.getByRole("button", { name: "one.txt", exact: true })).toHaveAttribute("aria-current", "true");
  expect(await directoryReads()).toEqual(beforeSwitch);

  await page.evaluate(parent => {
    (window as any).__editorFixture.sources[`${parent}/added.txt`] = "added";
    window.dispatchEvent(new Event("focus"));
  }, parent);
  await siblings.getByRole("button", { name: "加载更多", exact: true }).click();
  await expect(siblings.getByRole("button", { name: "added.txt", exact: true })).toBeVisible();
  const beforeReveal = (await directoryReads()).filter(read => read.node === parent);
  await tree.getByRole("button", { name: "在文件树中显示当前文件", exact: true }).click();
  await expect(siblings.getByRole("button", { name: "one.txt", exact: true })).toBeFocused();
  expect((await directoryReads()).filter(read => read.node === parent)).toEqual(beforeReveal);
});

test("Editor 窗口级目录模式跟随新打开的标签，手动浏览有独立历史", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "root", "docs/sub/one.txt": "one", "other/two.txt": "two" }, "docs/sub/one.txt", {}, false, 50);
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  const scoped = tree.getByRole("list", { name: "此目录内容", exact: true });
  const full = tree.getByRole("list", { name: "已授权目录", exact: true });
  const previous = tree.getByRole("button", { name: "后退目录", exact: true });
  await tree.getByRole("button", { name: "浏览此目录", exact: true }).click();
  await scoped.getByRole("button", { name: ".. 返回上一级", exact: true }).dblclick();
  await expect(scoped.getByRole("button", { name: "sub", exact: true })).toBeVisible();
  await expect(previous).toBeEnabled();

  // A file opened from the Cross browser is published to Editor as a new
  // active session, without going through the Editor tree's own click handler.
  await page.evaluate(() => {
    const { state } = (window as any).__editorFixture;
    const node = "other/two.txt";
    const id = `/root/${node}`;
    state.files.push({ id, file: { rootId: "root", rootName: "Root", node: { id: node, name: "two.txt", size: 3, directory: false } } });
    state.current = id;
    state.revision++;
    (window as any).__editorEmit("workbench:editor-changed");
  });
  await expect(scoped.getByRole("button", { name: "two.txt", exact: true })).toHaveAttribute("aria-current", "true");
  await expect(previous).toBeDisabled();
  await expect(full).toHaveCount(0);
  await page.evaluate(() => (window as any).__editorEmit("workbench:new-file"));
  await expect(page.getByRole("tab", { name: /未命名$/ })).toHaveAttribute("aria-selected", "true");
  await expect(scoped.getByRole("button", { name: "two.txt", exact: true })).toBeVisible();

  await page.getByRole("tab", { name: /one\.txt$/ }).click();
  await expect(scoped.getByRole("button", { name: "one.txt", exact: true })).toHaveAttribute("aria-current", "true");
  await expect(previous).toBeDisabled();
  await tree.getByRole("button", { name: "返回完整文件树", exact: true }).click();
  await expect(full.getByRole("button", { name: "one.txt", exact: true })).toHaveAttribute("aria-current", "true");
  await expect(scoped).toHaveCount(0);
});

test("Editor 单目录 Git 摘要跟随浏览位置并复用目录审阅标签", async ({ page, context }) => {
  const head = "a".repeat(40);
  const discovery: string[] = [];
  const changes = [
    { path: "sub/one.txt", oldPath: null, index: "M", working: ".", conflict: false, addressable: true },
    { path: "sub/new.txt", oldPath: null, index: ".", working: "?", conflict: false, addressable: true },
    { path: "guide.txt", oldPath: null, index: ".", working: "M", conflict: false, addressable: true },
  ];
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (command === "workbench_git_request") return null;
    const node = args.location.node as string;
    if (command === "workbench_git_repository") {
      discovery.push(node);
      if (node !== "docs" && !node.startsWith("docs/")) return null;
      return { key: "/root/docs", name: "docs", repoNode: "docs",
        scopePath: node === "docs" ? "" : node.slice(5), directory: node === "docs" || node === "docs/sub" };
    }
    if (args.repositoryKey !== "/root/docs") throw new Error("Unexpected repository");
    const { query } = args;
    if (query.kind === "status") return { kind: "status", value: {
      branch: "main", head, upstream: "origin/main", ahead: 0, behind: 0, changes,
    } };
    if (query.kind === "diff") return { kind: "diff", value: { patch: "@@ -1 +1 @@\n-old\n+new\n", text: null } };
    throw new Error(`Unexpected Git query: ${query.kind}`);
  });
  await setupIndependentEditor(page, {
    "docs/sub/one.txt": "original", "docs/sub/new.txt": "new", "docs/guide.txt": "guide", "plain/notes.txt": "plain",
  }, "docs/sub/one.txt", {}, false, 50);
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  const folder = tree.getByRole("button", { name: "Open Directory Git Review", exact: true });
  const scoped = tree.getByRole("list", { name: "此目录内容", exact: true });
  const docTab = page.getByRole("tab", { name: /one\.txt$/ });
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  await expect(folder).toHaveCount(0);
  await tree.getByRole("button", { name: "浏览此目录", exact: true }).click();
  await expect(scoped.getByRole("button", { name: "one.txt", exact: true })).toBeVisible();
  await expect(folder).toHaveCount(0);
  expect(discovery).toEqual([]);
  const settings = await openWorkbenchEditorSettings(page);
  await settings.getByRole("checkbox", { name: "Enable Git Review" }).check();
  await settings.getByRole("button", { name: "关闭编辑器设置" }).click();
  for (const palette of ["light", "calm"]) {
    await displayWorkbenchPalette(page, palette);
    await expect(folder).toHaveAttribute("aria-description", "main · 2 changed · 1 staged · 1 untracked");
    await expect(folder.locator(".git-status-mark")).toHaveText(["S1", "?1"]);
    await expect(folder.getByText("main", { exact: true })).toBeVisible();
    const [listBox, statusBox] = await Promise.all([scoped.boundingBox(), folder.boundingBox()]);
    expect(listBox!.y + listBox!.height).toBeLessThanOrEqual(statusBox!.y);
  }
  await folder.hover();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toContainText(`HEAD: ${head}`);
  await expect(tooltip).toContainText("Directory: sub · 2 changed");
  await expect(tooltip).toContainText("1 staged");
  await expect(tooltip).toContainText("1 untracked");
  await scoped.getByRole("button", { name: ".. 返回上一级", exact: true }).dblclick();
  await expect(folder).toHaveAttribute("aria-description", /^main · 3 changed/);
  await expect(docTab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".cm-content:visible")).toContainText("original");
  const repoTab = page.getByRole("tab", { name: "Git: docs", exact: true });
  const review = page.getByRole("region", { name: "Git Review", exact: true });
  await folder.click();
  await expect(repoTab).toHaveAttribute("aria-selected", "true");
  await expect(review.getByRole("button", { name: "Modified: guide.txt" })).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await docTab.click();
  await expect(folder).toHaveAttribute("aria-description", /^main · 3 changed/);
  await folder.click();
  await expect(repoTab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab")).toHaveCount(2);
  await docTab.click();
  await scoped.getByRole("button", { name: ".. 返回上一级", exact: true }).dblclick();
  await expect.poll(() => discovery.includes("")).toBe(true);
  await expect(folder).toHaveCount(0);
  await expect(tree.getByRole("button", { name: "Initialize Git Repository" })).toBeVisible();
  await tree.getByRole("button", { name: "后退目录", exact: true }).click();
  await expect(folder).toHaveAttribute("aria-description", /^main · 3 changed/);
  await tree.getByRole("button", { name: "返回完整文件树", exact: true }).click();
  await expect(tree.getByRole("list", { name: "已授权目录", exact: true })).toBeVisible();
  await expect(folder).toHaveCount(0);
});

test("Editor 文件树右键菜单按文件、目录和空白处提供操作", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int value;", "notes/guide.md": "# Guide" }, "alpha.c", {}, false, 50);
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async (value: string) => {
      document.documentElement.dataset.copiedTreeValue = value;
    } });
  });
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const menu = page.getByRole("menu", { name: "文件树菜单", exact: true });
  const text = page.locator("html");
  const notes = tree.getByRole("button", { name: "notes", exact: true });
  await notes.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "展开目录", exact: true }).click();
  const file = tree.getByRole("button", { name: "guide.md", exact: true });
  await expect(file).toBeVisible();

  const newWindow = menu.getByRole("menuitem", { name: "在新编辑器窗口打开", exact: true });
  await file.click({ button: "right" });
  await newWindow.click();
  await expect.poll(() => page.evaluate(() => (window as any).__newEditorFile)).toEqual({ rootId:"root",node:"notes/guide.md" });
  await expect(page.getByRole("tab", {name:"alpha.c",exact:true})).toHaveAttribute("aria-selected","true");
  await notes.click({button:"right"});
  await expect(newWindow).toHaveCount(0);
  await page.keyboard.press("Escape");
  await file.press("Shift+F10");
  await expect(menu.getByRole("menuitem", { name: "在编辑器中打开", exact: true })).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "复制文件名", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(file).toBeFocused();
  await file.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection()?.addRange(range);
  });
  await file.click({ button: "right" });
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
  await menu.getByRole("menuitem", { name: "复制文件名", exact: true }).click();
  await expect(text).toHaveAttribute("data-copied-tree-value", "guide.md");
  await file.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "复制完整路径", exact: true }).click();
  await expect(text).toHaveAttribute("data-copied-tree-value", "/root/notes/guide.md");

  await notes.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "浏览此目录", exact: true }).click();
  const scoped = tree.getByRole("list", { name: "此目录内容", exact: true });
  await expect(scoped.getByRole("button", { name: "guide.md" })).toBeVisible();
  await expect(tree.getByRole("button", { name: "返回完整文件树", exact: true })).toHaveAttribute("title", /\/root\/notes$/);
  await scoped.click({ position: { x: 40, y: 220 }, button: "right" });
  await menu.getByRole("menuitemcheckbox", { name: "显示隐藏项", exact: true }).click();
  await expect(scoped.getByRole("button", { name: "guide.md" })).toBeVisible();
  await scoped.click({ position: { x: 40, y: 220 }, button: "right" });
  await expect(menu.getByRole("menuitemcheckbox", { name: /显示隐藏项/ })).toBeChecked();
  await page.keyboard.press("Escape");
  await scoped.getByRole("button", { name: "guide.md" }).click();
  await expect(page.getByRole("heading", { name: "Guide" })).toBeVisible();
});

test("Editor 只在单目录视图显示上一级，并可编辑路径进入已授权目录", async ({ page }) => {
  await setupIndependentEditor(page, { "docs/sub/leaf.txt": "leaf", "docs/peer.txt": "peer" }, "docs/sub/leaf.txt", {}, false, 50);
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树" });
  const sub = tree.getByRole("button", { name: "sub", exact: true });
  await expect(sub).toHaveAttribute("aria-expanded", "true");
  await tree.getByRole("button", { name: "折叠所有目录" }).click();
  await tree.getByRole("button", { name: "展开所有目录" }).click();
  await expect(tree.getByRole("button", { name: "leaf.txt", exact: true })).toBeVisible();
  await expect(tree.getByRole("button", { name: ".. 返回上一级", exact: true })).toHaveCount(0);

  const previousDirectory = tree.getByRole("button", { name: "后退目录", exact: true });
  const nextDirectory = tree.getByRole("button", { name: "前进目录", exact: true });
  await expect(previousDirectory).toHaveCount(0);
  await expect(nextDirectory).toHaveCount(0);
  await tree.getByRole("button", { name: "浏览此目录", exact: true }).click();
  await expect(previousDirectory).toBeDisabled();
  await expect(nextDirectory).toBeDisabled();
  const width = page.getByRole("separator", { name: "文件树宽度" });
  for (let index = 0; index < 5; index++) await width.press("ArrowLeft");
  await expect(width).toHaveAttribute("aria-valuenow", "168");
  const filterToggle = tree.getByRole("button", { name: "过滤此目录", exact: true });
  await filterToggle.click();
  const filterBounds = await tree.getByRole("searchbox", { name: "过滤此目录" }).boundingBox();
  expect(filterBounds!.width).toBeGreaterThan(130);
  const bounds = await Promise.all([previousDirectory, nextDirectory, tree.getByRole("button", { name: "返回完整文件树", exact: true })].map(button => button.boundingBox()));
  expect(bounds[0]!.x).toBeLessThan(bounds[1]!.x);
  expect(bounds[1]!.x).toBeLessThan(bounds[2]!.x);
  expect(Math.max(...bounds.map(box => box!.y)) - Math.min(...bounds.map(box => box!.y))).toBeLessThan(1);
  await filterToggle.click();
  const scoped = tree.getByRole("list", { name: "此目录内容" });
  const up = scoped.locator(":scope > li").first().getByRole("button", { name: ".. 返回上一级", exact: true });
  await expect(up).toBeVisible();
  await up.dblclick();
  await expect(scoped.getByRole("button", { name: "peer.txt", exact: true })).toBeVisible();
  await up.dblclick();
  await expect(scoped.getByRole("button", { name: "docs", exact: true })).toBeVisible();
  await expect(scoped.getByRole("button", { name: ".. 返回上一级", exact: true })).toHaveCount(0);

  const path = tree.getByRole("textbox", { name: "文件树目录路径", exact: true });
  await tree.getByRole("button", { name: "目录路径：Root，点击编辑", exact: true }).click();
  await expect(path).toBeFocused();
  await path.fill("docs/peer.txt");
  await path.press("Enter");
  await expect(tree.getByRole("alert")).toContainText("找不到目录");
  await expect(scoped.getByRole("button", { name: "docs", exact: true })).toBeVisible();
  await path.fill("/outside");
  await path.press("Enter");
  await expect(tree.getByRole("alert")).toContainText("不在已授权目录内");
  await path.press("Escape");
  await expect(tree.getByRole("button", { name: "目录路径：Root，点击编辑", exact: true })).toBeFocused();
  await tree.getByRole("button", { name: "目录路径：Root，点击编辑", exact: true }).click();
  await path.fill("docs");
  await path.press("Enter");
  const docs = tree.getByRole("button", { name: "目录路径：docs，点击编辑", exact: true });
  await expect(docs).toBeFocused();
  // QuickTooltips transfers the full path from title to aria-describedby on focus.
  await expect(docs).toHaveAccessibleDescription("/root/docs");
  await page.mouse.move(1000, 5);
  await docs.hover();
  await expect(page.getByRole("tooltip", { name: "/root/docs", exact: true })).toBeVisible();
  await expect(scoped.getByRole("button", { name: "peer.txt", exact: true })).toBeVisible();
  await docs.click();
  await path.fill("/root/docs/sub");
  await path.press("Enter");
  await expect(scoped.getByRole("button", { name: "leaf.txt", exact: true })).toBeVisible();
  await expect(path).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "docs/sub/leaf.txt", exact: true })).toHaveAttribute("aria-selected", "true");
  await previousDirectory.click();
  await expect(scoped.getByRole("button", { name: "peer.txt", exact: true })).toBeVisible();
  await nextDirectory.click();
  await expect(scoped.getByRole("button", { name: "leaf.txt", exact: true })).toBeVisible();
  await previousDirectory.click();
  await up.dblclick();
  await expect(scoped.getByRole("button", { name: "docs", exact: true })).toBeVisible();
  await expect(nextDirectory).toBeDisabled();
  await tree.getByRole("button", { name: "返回完整文件树", exact: true }).click();
  await expect(previousDirectory).toHaveCount(0);
  await expect(nextDirectory).toHaveCount(0);
});

test("Editor 渲染代码块的复制按钮在行号开关左边并复制原文", async ({ page }) => {
  const source = "const total = 3;\nconsole.log(total);";
  await setupIndependentEditor(page, { "guide.md": "\x60\x60\x60js\n" + source + "\n\x60\x60\x60\n" }, "guide.md");
  const block = page.locator(".code-block-wrap:visible");
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async (value: string) => {
      document.documentElement.dataset.copiedCode = value;
    } });
  });
  await expectCodeCopyBeforeLineNumbers(block);
  await expectCompactCodeActions(block);
  await block.getByRole("button", { name: "复制代码", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied-code", source);
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expect(block.getByRole("button", { name: "复制代码", exact: true })).toBeVisible();
  await expectCodeCopyBeforeLineNumbers(block);
  await expectCompactCodeActions(block);
});

test("Editor 文件树横纵向细滚动条和定位只滚动文件列表", async ({ page }) => {
  const filename = `这是用于验证文件树滚动的文件名-${"long-name-".repeat(12)}end.txt`;
  const paths = Array.from({ length: 45 }, (_, index) => [`docs/${index}.txt`, `file ${index}`]);
  paths.push([`docs/${filename}`, "long file name"]);
  await setupIndependentEditor(page, Object.fromEntries(paths), `docs/${filename}`, {}, false, 50);
  const tree = page.getByRole("complementary", { name: "文件树" });
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const list = tree.getByRole("list", { name: "已授权目录", exact: true });
  const active = list.getByRole("button", { name: filename, exact: true });
  const reveal = tree.getByRole("button", { name: "在文件树中显示当前文件", exact: true });
  const filter = tree.getByRole("searchbox", { name: "过滤文件树名称", exact: true });
  const positions = async () => ({
    title: (await tree.getByRole("button", { name: "收起文件树" }).boundingBox())!.y,
    filter: (await filter.boundingBox())!.y,
    editor: (await page.locator(".cm-scroller:visible").boundingBox())!.y,
  });
  await expect(active).toBeInViewport();
  await expect.poll(() => list.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollTop > 0)).toBe(true);
  await expectThinScrollbars(list, 4, 4);
  const fixed = await positions();
  await list.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  const horizontal = await list.evaluate(element => element.scrollLeft);
  expect(horizontal).toBeGreaterThan(0);
  const visibleRight = await list.evaluate(element => element.getBoundingClientRect().left + element.clientWidth);
  const label = (await active.getByText(filename, { exact: true }).boundingBox())!;
  expect(label.x + label.width).toBeLessThanOrEqual(visibleRight + 1);
  await list.evaluate(el => { el.scrollTop = 0; });
  await expect(active).not.toBeInViewport();
  await reveal.click();
  await expect(active).toBeInViewport();
  await expect(active).toBeFocused();
  expect(await positions()).toEqual(fixed);
  const offset = await list.evaluate(el => el.scrollTop);
  await reveal.click();
  await expect(active).toBeFocused();
  expect(await list.evaluate(el => el.scrollTop)).toBe(offset);
  expect(await list.evaluate(el => el.scrollLeft)).toBe(horizontal);
  const browse = tree.getByRole("button", { name: "浏览此目录" });
  await browse.click();
  const siblings = tree.getByRole("list", { name: "此目录内容" });
  await expect.poll(() => siblings.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(await siblings.evaluate(element => element.scrollLeft)).toBe(0);
  await tree.getByRole("button", { name: "返回完整文件树", exact: true }).click();
  await expect.poll(() => list.evaluate(element => element.scrollLeft)).toBe(horizontal);
});

test("Editor 文件树按视图过滤名称并保留各自的条件", async ({ page }) => {
  await setupIndependentEditor(page, {
    "docs/index.md": "# Guide",
    "docs/report.txt": "direct match",
    "docs/report-folder/child.txt": "directory match",
    "docs/misc/deep-report.txt": "nested match",
    "other/global.txt": "other match",
  }, "docs/index.md", {}, false, 50);
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const full = tree.getByRole("list", { name: "已授权目录", exact: true });
  await expect(full.getByRole("button", { name: "index.md", exact: true })).toBeVisible();
  await full.getByRole("button", { name: "other", exact: true }).click();
  const treeFilter = tree.getByRole("searchbox", { name: "过滤文件树名称" });
  await treeFilter.fill("global");
  await expect(full.getByRole("button", { name: "global.txt", exact: true })).toBeVisible();
  await expect(full.getByRole("button", { name: "report.txt", exact: true })).toHaveCount(0);
  await expect(full.getByRole("button", { name: "misc", exact: true })).toBeVisible();
  await tree.getByRole("button", { name: "浏览此目录", exact: true }).click();
  const scoped = tree.getByRole("list", { name: "此目录内容", exact: true });
  const directoryFilter = tree.getByRole("searchbox", { name: "过滤此目录", exact: true });
  const filterButton = tree.getByRole("button", { name: "过滤此目录", exact: true });
  await expect(directoryFilter).toHaveCount(0);
  await filterButton.click();
  await expect(directoryFilter).toBeFocused();
  await expect(directoryFilter).toHaveValue("");
  await expect(scoped.getByRole("button", { name: "misc", exact: true })).toBeVisible();
  await page.evaluate(() => { (window as any).__editorFixture.directoryReads.length = 0; });
  await directoryFilter.fill("REPORT");
  await expect(scoped.getByRole("button", { name: "misc", exact: true })).toHaveCount(0);
  await expect(scoped.getByRole("button", { name: "report.txt", exact: true })).toBeVisible();
  await expect(scoped.getByRole("button", { name: "report-folder", exact: true })).toBeVisible();
  await expect(scoped.getByRole("button", { name: "deep-report.txt", exact: true })).toHaveCount(0);
  await expect(scoped.getByRole("button", { name: ".. 返回上一级", exact: true })).toBeVisible();
  await filterButton.click();
  await expect(directoryFilter).toHaveCount(0);
  await expect(filterButton).toHaveAttribute("aria-pressed", "true");
  await expect(scoped.getByRole("button", { name: "misc", exact: true })).toHaveCount(0);
  await filterButton.click();
  expect(await page.evaluate(() => (window as any).__editorFixture.directoryReads.map((read: { node: string }) => read.node))).toEqual(["docs"]);
  const back = tree.getByRole("button", { name: "返回完整文件树", exact: true });
  await page.mouse.move(1000, 5);
  await back.hover();
  await expect(page.locator(".quick-tooltip")).toContainText("/root/docs");
  await back.click();
  await expect(treeFilter).toHaveValue("global");
  await expect(full.getByRole("button", { name: "global.txt", exact: true })).toBeVisible();
  await tree.getByRole("button", { name: "浏览此目录", exact: true }).click();
  await expect(directoryFilter).toHaveValue("REPORT");
  await directoryFilter.press("Escape");
  await expect(directoryFilter).toHaveCount(0);
  await expect(filterButton).toBeFocused();
  await expect(scoped.getByRole("button", { name: "misc", exact: true })).toBeVisible();
});

test("Editor 关闭当前标签回到上一个查看的文件，关闭后台标签保留当前文件", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int alpha;", "beta.c": "int beta;", "gamma.c": "int gamma;", "delta.c": "int delta;" });
  const tab = (name: string) => page.getByRole("tablist", { name: "编辑文件标签" }).getByRole("tab", { name });
  await tab("beta.c").click();
  await tab("delta.c").click();
  await tab("delta.c").click({ button: "right" });
  await page.getByRole("menuitem", { name: "关闭此文件", exact: true }).click();
  await expect(tab("beta.c")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".cm-content:visible")).toContainText("int beta;");
  await tab("alpha.c").click({ button: "right" });
  await page.getByRole("menuitem", { name: "关闭此文件", exact: true }).click();
  await expect(tab("alpha.c")).toHaveCount(0);
  await expect(tab("beta.c")).toHaveAttribute("aria-selected", "true");
});

test("Editor 点击目录标题只跳转正文，保留目录滚动位置", async ({ page }) => {
  const document = Array.from({ length: 60 }, (_, index) => `# Chapter ${index}\n\nBody ${index}\n`).join("\n");
  await setupIndependentEditor(page, { "chapters.md": document }, "chapters.md");
  const dock = page.getByRole("complementary", { name: "固定阅读面板" });
  const list = dock.locator(".document-outline-list");
  const outline = page.getByRole("button", { name: "文档目录", exact: true });
  if (await outline.getAttribute("data-pinned") !== "true") await outline.click();
  await expect(list).toBeVisible();
  const clickedHeading = await clickOutlineRowWithoutCentering(list);
  await expect(page.getByRole("heading", { name: new RegExp(`${clickedHeading}$`) })).toBeInViewport();
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await clickOutlineRowWithoutCentering(list);
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect(list).toBeVisible();
  await clickOutlineRowWithoutCentering(list);
});

for (const style of ["classic", "yugen"]) test(`Editor 固定面板快捷提示不受目录滚动影响 ${style}`, async ({ page }) => {
  await page.addInitScript(style => localStorage.setItem("cross:interface-style", style), style);
  const text = Array.from({ length: 70 }, (_, index) => `${index === 1 ? "##" : "#"} Chapter ${index}\n\nBody ${index}\n`).join("\n");
  await setupIndependentEditor(page, { "chapters.md": text }, "chapters.md");
  const tooltip = page.locator(".quick-tooltip");
  const settings = page.getByRole("button", { name: "编辑器设置", exact: true });
  const renderedOutline = page.getByRole("button", { name: "文档目录", exact: true });
  await expect(page.locator(".ProseMirror:visible")).toHaveAttribute("contenteditable", "false");
  await renderedOutline.hover();
  await expect(page.locator("[data-document-preview] .document-outline-list")).toBeVisible();
  await expect(tooltip).toHaveCount(0);
  await renderedOutline.click();
  const list = page.locator(".document-panel-dock .document-outline-list:visible");
  await expect(list).toBeVisible();
  const outlineRow = list.locator(".document-outline-item").filter({ hasText: "Chapter 0" });
  const disclosure = outlineRow.locator(".document-outline-fold");
  await expect(disclosure).toHaveCSS("width", "18px");
  expect(await outlineRow.evaluate(row => {
    const fold = row.querySelector(".document-outline-fold")!.getBoundingClientRect();
    const level = row.querySelector(".document-outline-level")!.getBoundingClientRect();
    return level.left - fold.right;
  })).toBeCloseTo(1, 1);

  const checkPinnedHint = async (name: string) => {
    const outline = page.getByRole("button", { name, exact: true });
    await expect(outline).toHaveAttribute("aria-expanded", "true");
    await page.mouse.move(1000, 5);
    await outline.hover();
    await expect(tooltip).toHaveText("文档目录");
  };
  await checkPinnedHint("文档目录");
  const scroller = await list.elementHandle();
  try {
    await settings.evaluate((button, viewport) => {
      const list = viewport!;
      list.addEventListener("scroll", () => {
        list.dataset.scrollDuringHover = document.querySelector(".quick-tooltip") ? "visible" : "pending";
      }, { once: true });
      button.addEventListener("pointerenter", () => requestAnimationFrame(() => { list.scrollTop += 72; }), { once: true });
    }, scroller);
    await settings.hover();
    await expect(list).toHaveAttribute("data-scroll-during-hover", "pending");
    await expect(tooltip).toHaveText("编辑器设置");
    await list.evaluate(element => { element.scrollTop += 72; });
    await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThanOrEqual(144);
    await expect(tooltip).toHaveText("编辑器设置");
  } finally { await scroller?.dispose(); }

  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expect(page.locator(".ProseMirror:visible")).toHaveAttribute("contenteditable", "true");
  await checkPinnedHint("文档目录");
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect(page.locator(".cm-content:visible")).toHaveAttribute("contenteditable", "true");
  await checkPinnedHint("目录");
  await page.getByRole("button", { name: "设为只读", exact: true }).click();
  await expect(page.locator(".cm-content:visible")).toHaveAttribute("contenteditable", "false");
  await checkPinnedHint("目录");
  const tree = page.getByRole("button", { name: "文件树", exact: true });
  await tree.click();
  await expect(tree).toHaveAttribute("aria-expanded", "true");
  await page.mouse.move(1000, 5);
  await tree.hover();
  await expect(tooltip).toHaveText("显示或隐藏文件树");
});

test("Editor 表格自动列宽容纳短行内代码，源码并排预览可折行", async ({ page }) => {
  await page.setViewportSize({ width: 1120, height: 800 });
  await setupIndependentEditor(page, { "vocabulary.md": vocabularyTable }, "vocabulary.md");
  await displayWorkbenchPalette(page, "calm");
  const table = page.locator(".ProseMirror:visible table");
  await expectShortTableCodeOnOneLine(table);
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expectShortTableCodeOnOneLine(table);
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await page.getByRole("button", { name: "并排预览", exact: true }).click();
  await expectLongTableCodeWraps(page.locator(".markdown-preview-pane table"));
});

test("Editor Markdown 解锁后可拖动表格列宽并保存，重新打开时保留列宽", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int alpha;", "table.md": "| ID | Description |\n| --- | --- |\n| 1 | Example content |\n" }, "alpha.c", {}, false, 50);
  const fileTabs = page.getByRole("tablist", { name: "编辑文件标签" });
  const tab = fileTabs.getByRole("tab", { name: "table.md" });
  await tab.click();
  const unlock = page.getByRole("button", { name: "点击设为可编辑", exact: true });
  const table = page.locator(".ProseMirror:visible table");
  const column = table.locator("col").first();
  const dragColumn = async () => {
    const cell = (await table.locator("th").first().boundingBox())!;
    const x = cell.x + cell.width - 2, y = cell.y + cell.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 80, y, { steps: 12 });
    await page.mouse.up();
  };
  await expect(table).toHaveAttribute("data-column-layout", "auto");
  await dragColumn();
  await expect(table).toHaveAttribute("data-column-layout", "auto");
  await unlock.click();
  await dragColumn();
  await expect(table).toHaveAttribute("data-column-layout", "manual");
  const width = await column.evaluate(col => (col as HTMLElement).style.width);
  expect(parseFloat(width)).toBeGreaterThan(80);
  await page.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.sources["table.md"])).toContain(`<!-- nine-rings:table-widths ${parseFloat(width)},0 -->`);
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect(page.locator(".cm-content:visible")).toContainText("nine-rings:table-widths");
  await page.getByRole("button", { name: "关闭当前文件", exact: true }).click();
  await expect(tab).toHaveCount(0);
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  await page.getByRole("complementary", { name: "文件树" }).getByRole("button", { name: "table.md", exact: true }).click();
  const render = page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true });
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".note-editor-scroll:visible, .cm-scroller:visible").first()).toBeVisible();
  if (await render.isVisible()) await render.click();
  await expect(table).toHaveAttribute("data-column-layout", "manual");
  expect(await column.evaluate(col => (col as HTMLElement).style.width)).toBe(width);
});

test("Editor 文件树可与固定面板分组和拆分，切换模式和重启后恢复布局", async ({ page }, testInfo) => {
  await setupIndependentEditor(page, { "alpha.c": "int value;\nint read(void) { return value; }\n", "guide.md": "# Guide\n\nChapter.\n" });
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  const dock = page.getByRole("complementary", { name: "固定阅读面板", exact: true });
  const groups = dock.locator(".document-dock-group");
  const treeButton = page.getByRole("button", { name: "文件树", exact: true });
  await expect(page.locator(".cm-content:visible")).toContainText("return value");
  await treeButton.click();
  await expect(tree.getByRole("button", { name: "Root" })).toHaveAttribute("aria-expanded", "true");
  await tree.getByRole("button", { name: "加载更多" }).click();
  const guide = tree.getByRole("button", { name: "guide.md", exact: true });
  await expect(guide).toBeVisible();
  await page.getByRole("button", { name: "源码符号", exact: true }).click();
  const outline = dock.locator('[data-dock-target="outline"]');
  const treeHeader = tree.locator(".workbench-tree-heading strong");
  const from = (await treeHeader.boundingBox())!;
  const target = (await outline.boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
  const preview = page.locator(".document-dock-drop-preview");
  await expect(preview).toHaveAttribute("data-placement", "tab");
  await expect(preview.locator("[data-selected]")).toHaveText("合并为标签");
  await expect(preview.locator(".document-dock-drop-label")).toHaveCount(3);
  for (const palette of ["light", "dark"]) {
    await displayWorkbenchPalette(page, palette);
    await page.screenshot({ path: testInfo.outputPath(`dock-placement-${palette}.png`) });
  }
  const editorBounds = (await page.locator(".cm-content:visible").boundingBox())!;
  await page.mouse.move(editorBounds.x + editorBounds.width / 2, target.y + target.height / 2, { steps: 8 });
  await expect(preview).toHaveCount(0);
  await page.mouse.up();
  await expect(dock.getByRole("tab", { name: "文件树" })).toHaveCount(0);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
  await expect(preview).toHaveAttribute("data-placement", "tab");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(preview).toHaveCount(0);
  await expect(dock.getByRole("tab", { name: "文件树" })).toHaveCount(0);
  await dragDockPanel(page, page.getByRole("button", { name: "源码符号", exact: true }), page.locator(".workbench-editor-tree"), "tab");
  const treeTab = dock.getByRole("tab", { name: "文件树", exact: true });
  await treeTab.click();
  await expect(treeTab).toHaveAttribute("aria-selected", "true");
  await expect(dock.getByRole("complementary", { name: "文件树", exact: true })).toBeVisible();
  await expect(guide).toBeVisible();
  const groupTabs = groups.first().getByRole("tab");
  await expect(groupTabs).toHaveText(["文件树", "源码符号"]);
  const fileTabBounds = (await treeTab.boundingBox())!;
  const outlineTabBounds = (await dock.getByRole("tab", { name: "源码符号", exact: true }).boundingBox())!;
  await page.mouse.move(fileTabBounds.x + fileTabBounds.width / 2, fileTabBounds.y + fileTabBounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(outlineTabBounds.x + outlineTabBounds.width * 0.8, outlineTabBounds.y + outlineTabBounds.height / 2, { steps: 12 });
  await expect(preview.locator("[data-selected]")).toHaveText("插入到标签后");
  await expect(preview.locator(".document-dock-tab-insertion")).toBeVisible();
  await page.mouse.up();
  await expect(groupTabs).toHaveText(["源码符号", "文件树"]);
  await expect(treeTab).toHaveAttribute("aria-selected", "true");
  await treeTab.press("Alt+Shift+ArrowLeft");
  await expect(groupTabs).toHaveText(["文件树", "源码符号"]);
  await treeTab.press("Alt+Shift+ArrowRight");
  await expect(groupTabs).toHaveText(["源码符号", "文件树"]);
  await expect(guide).toBeVisible();
  await expect(page.getByRole("separator", { name: "文件树宽度" })).toHaveCount(0);
  await dragDockPanel(page, page.getByRole("button", { name: "书签", exact: true }), groups.first(), "after");
  await expect(groups.nth(1)).toHaveAttribute("data-dock-target", "bookmark");
  const gapSource = (await treeTab.boundingBox())!;
  const gap = (await dock.getByRole("separator", { name: "调整固定面板高度", exact: true }).boundingBox())!;
  await page.mouse.move(gapSource.x + gapSource.width / 2, gapSource.y + gapSource.height / 2);
  await page.mouse.down();
  await page.mouse.move(gap.x + gap.width / 2, gap.y + gap.height / 2, { steps: 12 });
  await expect(preview).toHaveAttribute("data-placement", "after");
  await page.mouse.up();
  await expect(groups.nth(1)).toHaveAttribute("data-dock-target", "files");
  await dragDockPanel(page, treeHeader, groups.first(), "tab");
  await expect(treeTab).toHaveAttribute("aria-selected", "true");
  await dragDockPanel(page, page.getByRole("button", { name: "同词匹配", exact: true }), groups.nth(1), "tab");
  await expect(dock.getByRole("tab", { name: "同词匹配", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(dock.getByRole("complementary", { name: "本地文件同词匹配" })).toBeVisible();
  await dragDockPanel(page, treeTab, groups.nth(1), "after");
  await expect(groups.nth(2)).toHaveAttribute("data-dock-target", "files");
  await dragDockPanel(page, tree.locator(".workbench-tree-heading strong"), groups.first(), "tab");
  await expect(treeTab).toHaveAttribute("aria-selected", "true");
  await guide.click();
  await expect(page.getByRole("heading", { name: /Guide$/ })).toBeVisible();
  await expect(treeTab).toHaveAttribute("aria-selected", "true");
  await expect(dock.getByRole("tab", { name: "同词匹配" })).toHaveCount(0);
  await expect(guide).toHaveAttribute("aria-current", "true");
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect(treeTab).toHaveAttribute("aria-selected", "true");
  await expect(guide).toHaveAttribute("aria-current", "true");
  const side = "left";
  await setWorkbenchPanelSide(page, "左侧");
  await expect(dock).toHaveClass(new RegExp(`dock-${side}`));
  await page.reload();
  await expect(treeTab).toHaveAttribute("aria-selected", "true");
  await expect(dock).toHaveClass(new RegExp(`dock-${side}`));
  await expect(guide).toHaveAttribute("aria-current", "true");
  await dragDockPanelToSide(page, treeTab, "right");
  await expect(dock.getByRole("tab", { name: "文件树", exact: true })).toHaveCount(0);
  const standalone = page.locator(".workbench-editor-tree").getByRole("complementary", { name: "文件树", exact: true });
  await expect(standalone).toBeVisible();
  await expect(dock).toHaveClass(new RegExp(`dock-${side}`));
  const rightTree = (await standalone.boundingBox())!;
  expect(rightTree.x + rightTree.width).toBeCloseTo((await page.locator(".workbench-editor-body").boundingBox())!.width, 0);
  await page.reload();
  await expect(page.locator(".workbench-editor-body")).toHaveAttribute("data-file-tree-side", "right");
  await expect(guide).toHaveAttribute("aria-current", "true");
  await page.setViewportSize({ width: 640, height: 780 });
  await expect(dock).toBeHidden();
  await expect(tree).toBeVisible();
});

test("Editor 文件树只点击文字收起，各面板可独立停靠正文两侧", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int value;\nint read(void) { return value; }\n" });
  const treeToggle = page.getByRole("button", { name: "文件树", exact: true });
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  await treeToggle.click();
  await expect(tree.getByRole("button", { name: "alpha.c", exact: true })).toBeVisible();
  const heading = tree.locator(".workbench-tree-heading");
  await heading.click({ position: { x: 105, y: 12 } });
  await expect(treeToggle).toHaveAttribute("aria-expanded", "true");
  await tree.getByText("文件树", { exact: true }).click();
  await expect(tree).toBeHidden();
  await treeToggle.click();
  const body = page.locator(".workbench-editor-body");
  const left = page.locator('[data-dock-side="left"]:visible');
  const right = page.locator('[data-dock-side="right"]:visible');
  const source = page.locator(".cm-scroller:visible");
  await dragDockPanelToSide(page, heading, "right");
  await expect(body).toHaveAttribute("data-file-tree-side", "right");
  await dragDockPanelToSide(page, page.getByRole("button", { name: "源码符号", exact: true }), "left");
  await dragDockPanelToSide(page, page.getByRole("button", { name: "书签", exact: true }), "right");
  await dragDockPanelToSide(page, page.getByRole("button", { name: "同词匹配", exact: true }), "left");
  await expect(left.getByRole("complementary", { name: "本地源码符号" })).toBeVisible();
  await expect(left.getByRole("complementary", { name: "本地文件同词匹配" })).toBeVisible();
  await expect(right.getByRole("complementary", { name: "本地文件书签" })).toBeVisible();
  await setWorkbenchPanelSide(page, "右侧");
  await expect(left.getByRole("complementary", { name: "本地源码符号" })).toBeVisible();
  await expect(right.getByRole("complementary", { name: "本地文件书签" })).toBeVisible();
  await expect(body).toHaveAttribute("data-file-tree-side", "right");
  const center = (await source.boundingBox())!;
  const leftBox = (await left.boundingBox())!;
  const rightBox = (await right.boundingBox())!;
  expect(center.x).toBeGreaterThanOrEqual(leftBox.x + leftBox.width - 1);
  expect(center.x + center.width).toBeLessThanOrEqual(rightBox.x + 1);
  expect(center.width).toBeGreaterThan(320);
  await dragDockPanelToSide(page, heading, "left");
  await expect(body).toHaveAttribute("data-file-tree-side", "left");
  await page.reload();
  await expect(right.getByRole("complementary", { name: "本地文件书签" })).toBeVisible();
  await expect(left.getByRole("complementary", { name: "本地文件同词匹配" })).toBeVisible();
  await expect(body).toHaveAttribute("data-file-tree-side", "left");
});

test("保留 Markdown 标签不会累积全局按键监听", async ({ page }) => {
  await page.addInitScript(() => {
    const listeners = new Set<EventListenerOrEventListenerObject>();
    const add = document.addEventListener.bind(document);
    const remove = document.removeEventListener.bind(document);
    document.addEventListener = (type, listener, options) => {
      if (type === "keydown" && listener) listeners.add(listener);
      add(type, listener, options);
    };
    document.removeEventListener = (type, listener, options) => {
      if (type === "keydown" && listener) listeners.delete(listener);
      remove(type, listener, options);
    };
    (window as any).__keyCount = () => listeners.size;
  });
  await setupIndependentEditor(page, { "a.md": "One", "b.md": "Two", "c.md": "Three" }, "a.md");
  const body = page.locator(".ProseMirror:visible");
  const count = () => page.evaluate(() => (window as any).__keyCount() as number);
  await expect(body).toHaveText("One");
  const first = await count();
  await page.evaluate(() => {
    const { state, sources } = (window as any).__editorFixture;
    for (const name of ["b.md", "c.md"]) {
      state.files.push({ id: "/root/" + name, file: { rootId: "root", rootName: "Root", node: { id: name, name, size: sources[name].length, directory: false } } });
    }
    state.revision++;
    (window as any).__editorEmit("workbench:editor-changed");
  });
  for (const [name, text] of [["b.md", "Two"], ["c.md", "Three"], ["a.md", "One"]]) {
    await page.getByRole("tab", { name, exact: true }).click();
    await expect(body).toHaveText(text);
    await expect.poll(count).toBe(first);
    await body.focus();
    await page.keyboard.press("ControlOrMeta+a");
    await expect.poll(() => page.evaluate(() => getSelection()?.toString().trim())).toBe(text);
  }
  await expect(page.getByRole("tablist", { name: "编辑文件标签" }).getByRole("tab")).toHaveCount(3);
});

test("Cross 全选遵循输入法和键盘布局，文件栏不接管 Mac Control+A", async ({ page, context }) => {
  const clipboard = await mockFileClipboard(context);
  await setupRoadmapFileBrowser(page, { "from/a.txt": "a", "from/b.txt": "b" }, "MacIntel");
  const list = page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("listbox");
  await list.getByRole("option", { name: /a.txt/ }).click();
  await list.focus();
  const selected = list.getByRole("option", { selected: true });
  await expect(selected).toHaveCount(1);
  const press = (key: string, ime = false, ctrl = false) => list.evaluate((node, { key, ime, ctrl }) => {
    const event = new KeyboardEvent("keydown", { key, code: "KeyA", ctrlKey: ctrl, metaKey: !ctrl, bubbles: true, cancelable: true });
    if (ime) Object.defineProperty(event, "keyCode", { value: 229 });
    return node.dispatchEvent(event);
  }, { key, ime, ctrl });
  expect(await press("a", true)).toBe(true);
  expect(await press("a", false, true)).toBe(true);
  expect(await press("q")).toBe(true);
  await expect(selected).toHaveCount(1);
  expect(await press("ф")).toBe(false);
  await expect(selected).toHaveCount(2);
  await list.dispatchEvent("keydown", { key: "с", code: "KeyC", metaKey: true });
  await expect.poll(clipboard.nodes).toEqual(["from/a.txt", "from/b.txt"]);
  expect(clipboard.writes).toEqual(["copy"]);
});

test("编辑器全选快捷键和原生菜单遵循正文及工具栏焦点", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int alpha;\nint beta;" });
  const source = page.locator(".cm-content:visible");
  await expect(source).toContainText("int alpha;");
  const length = (await sourceInfo(source)).value.length;
  await selectSource(source, 3);
  await page.keyboard.press("ControlOrMeta+a");
  await expect.poll(() => sourceInfo(source)).toMatchObject({ selectionStart: 0, selectionEnd: length });
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await selectSource(source, 6);
  await page.evaluate(() => (window as any).__editorEmit("workbench:select-all"));
  await expect.poll(() => sourceInfo(source)).toMatchObject({ selectionStart: 0, selectionEnd: length });

  await selectSource(source, 5);
  await page.getByRole("button", { name: "新建文件", exact: true }).first().focus();
  await page.evaluate(() => { document.getSelection()?.removeAllRanges(); (window as any).__editorEmit("workbench:select-all"); });
  await expect.poll(() => sourceInfo(source)).toMatchObject({ selectionStart: 5, selectionEnd: 5 });
  expect(await page.evaluate(() => document.getSelection()?.toString())).toBe("");
});

for (const mode of ["只读", "可编辑"]) {
  test(`${mode} Markdown 的全选范围是当前渲染正文`, async ({ page }) => {
    await setupIndependentEditor(page, { "guide.md": "# Example title\n\nReadable paragraph" }, "guide.md");
    const body = page.locator(".ProseMirror:visible");
    await expect(body).toHaveAttribute("contenteditable", "false");
    if (mode === "可编辑") {
      await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
      await expect(body).toHaveAttribute("contenteditable", "true");
    }
    await body.focus();
    await page.keyboard.press("ControlOrMeta+a");
    await expect.poll(() => body.evaluate(body => {
      const range = document.getSelection();
      return { inside: body.contains(range?.anchorNode ?? null) && body.contains(range?.focusNode ?? null), selected: range?.toString() };
    })).toMatchObject({ inside: true, selected: expect.stringMatching(/Example title[\s\S]*Readable paragraph/) });
  });
}

test("macOS Cross 编辑器菜单跟随前台视图和焦点，并执行现有源码命令", async ({ page }) => {
  await setupIndependentEditor(page, { "guide.md": "# Menu sample\n\nInitial." }, "guide.md", {}, true);
  const menuState = (id: string) => page.evaluate(id => (window as any).__editorMenuStates?.find((entry: { id: string }) => entry.id === id), id);
  await expect.poll(() => menuState("document.source")).toMatchObject({ enabled: true, checked: false });
  await expect.poll(() => menuState("document.export-pdf")).toMatchObject({ enabled: true });
  await expect.poll(() => menuState("document.save")).toMatchObject({ enabled: false });
  await expect.poll(() => menuState("format.insert-table")).toMatchObject({ enabled: false });
  await page.evaluate(() => (window as any).__editorEmit("workbench:editor-menu", "format.insert-table"));
  await expect(page.locator(".ProseMirror table")).toHaveCount(0);
  await page.evaluate(() => (window as any).__editorEmit("workbench:editor-menu", "workbench.file-tree"));
  await expect(page.getByRole("button", { name: "文件树", exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => menuState("workbench.file-tree")).toMatchObject({ enabled: true, checked: true });
  await page.evaluate(() => (window as any).__editorEmit("workbench:editor-menu", "document.source"));
  const source = page.getByRole("textbox", { name: "Markdown 源码", exact: true });
  await expect(source).toBeVisible();
  await expect.poll(() => menuState("document.source")).toMatchObject({ enabled: true, checked: true });
  await expect.poll(async () => (await menuState("document.export-pdf"))?.enabled ?? false).toBe(false);
  await expect(source).toHaveAttribute("contenteditable", "false");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await expect(source).toHaveAttribute("contenteditable", "true");
  await source.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(" Saved from the menu.");
  await page.getByRole("button", { name: "设为只读", exact: true }).click();
  await expect(source).toHaveAttribute("contenteditable", "false");
  await expect(page.getByRole("button", { name: "保存文件", exact: true })).toBeEnabled();
  await expect.poll(() => menuState("document.save")).toMatchObject({ enabled: true });
  await page.evaluate(() => (window as any).__editorEmit("workbench:editor-menu", "document.save"));
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.sources["guide.md"])).toContain("Saved from the menu.");
  await expect.poll(() => menuState("document.save")).toMatchObject({ enabled: false });
  await page.evaluate(() => (window as any).__editorEmit("tauri://blur"));
  await expect.poll(() => menuState("document.source")).toMatchObject({ enabled: false });
  await page.evaluate(() => (window as any).__editorEmit("workbench:editor-menu", "document.source"));
  await expect(source).toBeVisible();
  await page.evaluate(() => (window as any).__editorEmit("tauri://focus"));
  await expect.poll(() => menuState("document.source")).toMatchObject({ enabled: true });
  await page.evaluate(() => (window as any).__editorEmit("workbench:editor-menu", "document.source"));
  await expect(page.getByRole("heading", { name: "Menu sample" })).toBeVisible();
  const settings = await openWorkbenchEditorSettings(page);
  await page.evaluate(() => (window as any).__editorEmit("workbench:new-file"));
  await expect(settings).toBeVisible();
  expect(await page.evaluate(() => Object.keys((window as any).__editorFixture.records))).toEqual([]);
  await settings.getByRole("button", { name: "关闭编辑器设置", exact: true }).click();
  await page.evaluate(() => (window as any).__editorEmit("workbench:new-file"));
  await expect(page.getByRole("tab", { name: "未保存 未命名", exact: true })).toBeVisible();
});

test("Editor 应用菜单随活动标签和模式更新，格式命令沿用撤销与只读门禁", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "platform", { configurable: true, value: "Linux x86_64" }));
  await setupIndependentEditor(page, { "alpha.c": "int alpha;\n", "guide.md": "# Guide\n\nEditable paragraph.\n" });
  const bar = page.getByRole("navigation", { name: "应用菜单" });
  const group = async (name: string) => {
    await bar.getByRole("button", { name, exact: true }).click();
    return page.getByRole("menu", { name, exact: true });
  };
  const table = (menu: Locator) => menu.getByRole("group", { name: "Insert", exact: true }).getByRole("menuitem", { name: "Table", exact: true });
  const source = page.locator(".cm-content:visible");
  await expect(source).toHaveText("int alpha;");
  await expect(table(await group("Format"))).toBeDisabled();
  await page.keyboard.press("Escape");

  await page.getByRole("tab", { name: "guide.md", exact: true }).click();
  const body = page.locator(".ProseMirror:visible");
  await expect(body).toHaveAttribute("contenteditable", "false");
  await expect(table(await group("Format"))).toBeDisabled();
  await page.keyboard.press("Escape");
  const readonly = (await group("File")).getByRole("menuitemcheckbox", { name: "Read Only", exact: true });
  await expect(readonly).toBeChecked();
  await readonly.click();
  await expect(body).toHaveAttribute("contenteditable", "true");
  await body.locator("p").first().click();
  await table(await group("Format")).click();
  const rows = body.locator("table tr");
  await expect(rows).toHaveCount(3);
  await rows.nth(1).locator("td").first().click();
  await (await group("Format")).getByRole("menuitem", { name: "Insert Row Below", exact: true }).click();
  await expect(rows).toHaveCount(4);
  await (await group("Edit")).getByRole("menuitem", { name: "Undo Document Edit", exact: true }).click();
  await expect.poll(() => rows.count()).toBeLessThan(4);
  await (await group("Edit")).getByRole("menuitem", { name: "Redo Document Edit", exact: true }).click();
  await expect(rows).toHaveCount(4);

  await expect(page.getByRole("menu", { name: "Edit", exact: true })).toHaveCount(0);
  await body.press("Control+Alt+s");
  await expect(source).toContainText("Guide");
  await (await group("View")).getByRole("menuitemcheckbox", { name: "Side-by-Side Preview", exact: true }).click();
  await expect(page.locator(".markdown-preview-scroll")).toBeVisible();
  await (await group("View")).getByRole("menuitemcheckbox", { name: "Source Mode", exact: true }).click();
  await expect(body.locator("table")).toBeVisible();
  await page.getByRole("tab", { name: "alpha.c", exact: true }).click();
  await expect(source).toContainText("int alpha;");
  await expect((await group("View")).getByRole("menuitemcheckbox", { name: "Side-by-Side Preview", exact: true })).toBeDisabled();
});

test("编辑标签只在会话清单保存成功后切换", async ({ page }) => {
  await setupIndependentEditor(page);
  const alpha = page.getByRole("tab", { name: "alpha.c", exact: true });
  const beta = page.getByRole("tab", { name: "beta.c", exact: true });
  await expect(alpha).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => { (window as any).__editorFixture.rejectSelection = true; });
  await beta.click();
  const error = page.getByRole("dialog", { name: "编辑器操作异常" });
  await expect(error.getByRole("alert")).toContainText("标签清单写入失败");
  await expect(alpha).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".cm-content:visible")).toContainText("return 1");
  await page.keyboard.press("Escape");
  await expect(error).toHaveCount(0);
  await page.evaluate(() => { (window as any).__editorFixture.rejectSelection = false; });
  await beta.click();
  await expect(beta).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".cm-content:visible")).toContainText("return 2");
});

test("Editor 文件树改名保留未保存的源码、撤销历史和草稿，切换 Markdown 后格式提示自动消失", async ({ page }) => {
  const original = "#   Title\n\nOriginal paragraph.";
  await setupIndependentEditor(page, { "docs/active.txt": original }, "docs/active.txt", {}, false, 50);
  await enableTreeRename(page);
  const content = page.locator(".cm-content:visible");
  const drafts = () => readFileRecoveryDrafts(page, "file-workbench-local-recovery");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await content.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(" edited");
  await expect.poll(drafts).toEqual([expect.objectContaining({ identity: "root:docs/active.txt", source: original + " edited" })]);
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  await tree.getByRole("button", { name: "active.txt", exact: true }).press("F2");
  const input = tree.getByRole("textbox", { name: "重命名", exact: true });
  await input.fill("renamed.md");
  await input.press("Enter");
  await expect(page.getByRole("tab", { name: "未保存 renamed.md", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect.poll(drafts).toEqual([expect.objectContaining({ identity: "root:docs/renamed.md", source: original + " edited", baseSource: original })]);
  expect(await page.evaluate(() => (window as any).__editorFixture.sources)).toEqual({ "docs/renamed.md": original });
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
  await content.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await sourceInfo(content)).value).toBe(original);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(async () => (await sourceInfo(content)).value).toBe(original + " edited");
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  const notice = page.getByText("渲染编辑可能调整 Markdown 格式。", { exact: false });
  await expect(notice).toBeVisible();
  await expect(notice).toBeHidden({ timeout: 8500 });
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect(notice).toHaveCount(0);
  await page.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.writes)).toEqual(["docs/renamed.md"]);
  await expect.poll(drafts).toEqual([]);
});

test("未保存的渲染编辑立即改名后可从新路径恢复，磁盘内容保持原样", async ({ page }) => {
  const original = "#   Title\n\nBefore\n";
  await setupIndependentEditor(page, { "old.md": original }, "old.md");
  const body = page.locator(".workbench-rendered-session .ProseMirror:visible");
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await page.getByRole("button", { name: "关闭 Markdown 格式提示" }).click();
  await body.getByText("Before", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" edited");
  await page.evaluate(() => (window as any).__editorRequestRelocation("new.md"));
  const tab = page.getByRole("tab", { name: "未保存 new.md", exact: true });
  await expect(tab).toBeVisible();
  await expect(body).toContainText("Before edited");
  await expect(page.getByRole("button", { name: "关闭 Markdown 格式提示" })).toHaveCount(0);
  await expect.poll(() => readFileRecoveryDrafts(page, "file-workbench-local-recovery")).toEqual([
    expect.objectContaining({ identity: "root:new.md", source: expect.stringContaining("Before edited"), baseSource: original }),
  ]);
  expect(await page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    localStorage.setItem("fixture-editor-disk-on-reload", JSON.stringify(fixture.sources));
    return fixture.sources;
  })).toEqual({ "new.md": original });
  await page.reload();
  await expect(tab).toBeVisible();
  await expect(body).toContainText("Before edited");
  await expect(page.getByRole("button", { name: "恢复草稿", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.writes)).toEqual(["new.md"]);
});

test("Cross 双栏给 Editor 已修改的文件改名，两个窗口共享草稿且只保存新路径", async ({ page, context }) => {
  const editor = await context.newPage();
  const original = "# Note\n\nBefore\n";
  await setupIndependentEditor(editor, { "note.md": original }, "note.md");
  await editor.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  const body = editor.locator('.ProseMirror[contenteditable="true"]:visible').getByText("Before", { exact: true });
  await expect(editor.locator('.ProseMirror[contenteditable="true"]:visible')).toBeFocused();
  // A DOM-only collapse can be reverted by a view update before Firefox
  // delivers selectionchange. Set the insertion point in the editor too.
  const target = await body.evaluate(element => {
    const { editor } = element.closest(".ProseMirror") as HTMLElement & { editor: import("@tiptap/core").Editor };
    const end = editor.view.posAtDOM(element.firstChild!, element.textContent!.length);
    editor.commands.setTextSelection(end);
    return end;
  });
  await expect.poll(() => body.evaluate((element, end) => {
    const { editor } = element.closest(".ProseMirror") as HTMLElement & { editor: import("@tiptap/core").Editor };
    const selection = element.ownerDocument.getSelection();
    return editor.state.selection.empty && editor.state.selection.head === end &&
      Boolean(selection?.isCollapsed && element.contains(selection.focusNode) && selection.focusOffset === "Before".length);
  }, target)).toBe(true);
  await editor.keyboard.insertText(" edited");
  const drafts = () => readFileRecoveryDrafts(editor, "file-workbench-local-recovery");
  await expect.poll(drafts).toEqual([expect.objectContaining({ identity: "root:note.md", source: expect.stringContaining("Before edited") })]);
  await page.exposeFunction("moveOpenFile", async (name: string) => {
    await editor.evaluate(target => (window as any).__editorRequestRelocation(target), name);
    await expect(editor.getByRole("tab", { name: "未保存 " + name, exact: true })).toBeVisible();
    return name;
  });
  await page.addInitScript(() => {
    let name = "note.md";
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      async invoke(command: string, args: any) {
        if (command === "plugin:event|listen") return 1;
        if (command === "workbench_window_role") return "browser";
        if (command === "local_files_roots") return [{ id: "root", name: "Root" }];
        if (command === "local_files_display_path") return "/root";
        if (command === "local_files_list") return { nodes: [{ id: name, name, directory: false, size: 15 }], next: null };
        if (command === "local_files_move") throw new Error("普通改名不能绕过编辑器");
        if (command === "workbench_move_open_file" && args.node === name && args.rootId === "root" && !args.parent) {
          name = await (window as any).moveOpenFile(args.name);
          return name;
        }
      },
    };
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("option", { name: /^note\.md/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名", exact: true }).click();
  const input = left.getByRole("textbox", { name: "重命名", exact: true });
  await input.fill("new.txt");
  await input.press("Enter");
  await expect(left.getByRole("option", { name: /^new\.txt/ })).toBeVisible();
  await editor.bringToFront();
  await expect(editor.locator(".cm-content:visible")).toContainText("Before edited");
  await expect.poll(drafts).toEqual([expect.objectContaining({ identity: "root:new.txt", baseSource: original })]);
  expect(await editor.evaluate(() => (window as any).__editorFixture.sources)).toEqual({ "new.txt": original });
  await editor.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(() => editor.evaluate(() => (window as any).__editorFixture.writes)).toEqual(["new.txt"]);
  await expect.poll(drafts).toEqual([]);
});

test("改名后草稿事务中断保留旧键，重启时按回执补齐新路径", async ({ page }) => {
  await setupIndependentEditor(page, { "old.txt": "disk text" }, "old.txt");
  const editor = page.locator(".cm-content:visible");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(editor, "local changes");
  const drafts = () => readFileRecoveryDrafts(page, "file-workbench-local-recovery");
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, ...rest) {
      const request = add.call(this, value, ...rest);
      if (this.name === "drafts" && value.identity === "root:new.txt") {
        const transaction = this.transaction;
        queueMicrotask(() => transaction.abort());
      }
      return request;
    };
    (window as any).__editorRequestRelocation("new.txt");
  });
  await expect(page.getByRole("dialog", { name: "草稿迁移待重试" })).toBeVisible();
  await expect.poll(drafts).toEqual([expect.objectContaining({ identity: "root:old.txt", source: "local changes" })]);
  await page.evaluate(() => localStorage.setItem("fixture-editor-disk-on-reload", JSON.stringify((window as any).__editorFixture.sources)));
  await page.reload();
  await expect(page.getByRole("tab", { name: "未保存 new.txt" })).toBeVisible();
  await expect(editor).toHaveText("local changes");
  await expect.poll(drafts).toEqual([expect.objectContaining({ identity: "root:new.txt", source: "local changes" })]);
  expect(await page.evaluate(() => (window as any).__editorFixture.sources["new.txt"])).toBe("disk text");
});

test("磁盘变更稍后处理时拒绝改名，原标签和未保存正文仍在", async ({ page }) => {
  await setupIndependentEditor(page, { "old.txt": "disk text" }, "old.txt");
  const editor = page.locator(".cm-content:visible");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(editor, "local changes");
  await page.evaluate(() => {
    (window as any).__editorFixture.sources["old.txt"] = "external changes";
    window.dispatchEvent(new Event("focus"));
  });
  await page.getByRole("dialog", { name: "磁盘文件变更", exact: true }).getByRole("button", { name: "稍后处理" }).click();
  await page.evaluate(() => (window as any).__editorRequestRelocation("new.txt"));
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.relocations)).toMatchObject([
    { reason: expect.stringContaining("磁盘版本已变化") },
  ]);
  await expect(page.getByRole("tab", { name: "未保存 old.txt" })).toBeVisible();
  await expect(editor).toHaveText("local changes");
  expect(await page.evaluate(() => (window as any).__editorFixture.sources)).toEqual({ "old.txt": "external changes" });
});

test("Editor 文件树跨授权目录移动未保存文件，队列不阻断回执且只写入新路径", async ({ page }) => {
  await setupIndependentEditor(page, { "example.txt": "saved bytes" }, "example.txt", {}, false, 50);
  const view = page.locator(".cm-content:visible");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await view.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("not yet saved");
  const drafts = () => readFileRecoveryDrafts(page, "file-workbench-local-recovery");
  await expect.poll(drafts).toEqual([expect.objectContaining({ identity: "root:example.txt", source: "not yet saved" })]);
  await view.evaluate(element => element.setAttribute("data-retained-check", "before-move"));
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  await tree.getByRole("button", { name: "example.txt", exact: true }).click({ button: "right" });
  await page.getByRole("menu", { name: "文件树菜单" }).getByRole("menuitem", { name: "移动到…" }).click();
  const destination = page.getByRole("dialog", { name: "移动到目录" });
  await destination.getByRole("button", { name: "添加授权目录" }).click();
  await destination.getByRole("button", { name: "deep", exact: true }).click();
  await destination.getByRole("button", { name: "移动到此目录" }).click();
  const queue = page.getByRole("dialog", { name: "文件操作队列" });
  await expect(queue.getByRole("article").last()).toContainText("成功 1 项");
  await queue.getByRole("button", { name: "收起操作队列" }).click();
  await expect(view).toHaveAttribute("data-retained-check", "before-move");
  await expect(view).toHaveText("not yet saved");
  await expect.poll(drafts).toEqual([expect.objectContaining({ identity: "destination:deep/example.txt", source: "not yet saved", baseSource: "saved bytes" })]);
  const disk = () => page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    return [fixture.sources["example.txt"] ?? null, fixture.targetFiles["deep/example.txt"], fixture.writes];
  });
  expect(await disk()).toEqual([null, "saved bytes", []]);
  await view.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(view).toHaveText("saved bytes");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(view).toHaveText("not yet saved");
  await page.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(disk).toEqual([null, "not yet saved", ["deep/example.txt"]]);
  await expect.poll(drafts).toEqual([]);
});

test("已打开文件跨目录迁移拒绝冲突草稿，源码实例、选区、撤销和偏好跟随新路径", async ({ page }) => {
  await setupIndependentEditor(page);
  const editor = page.locator(".cm-content:visible");
  const relocate = () => page.evaluate(() => (window as any).__editorRequestRelocation("sub/moved.c"));
  const replies = () => page.evaluate(() => (window as any).__editorFixture.relocations);
  await expect(editor).toContainText("return 1");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("// stored edit");
  const targetDraft = (remove: boolean) => page.evaluate(remove => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open("file-workbench-local-recovery", 1);
    open.onsuccess = () => {
      const tx = open.result.transaction("drafts", "readwrite"), store = tx.objectStore("drafts");
      const identity = "root:sub/moved.c";
      if (remove) store.delete(identity);
      else store.put({ identity, source: "other draft", savedAt: Date.now() });
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }), remove);
  await targetDraft(false);
  await relocate();
  await expect.poll(replies).toMatchObject([{ reason: expect.stringContaining("新路径已有恢复草稿") }]);
  await targetDraft(true);
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await page.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect(page.getByRole("button", { name: "保存文件", exact: true })).toBeDisabled();
  await editor.evaluate(element => element.setAttribute("data-retained-check", "before-move"));
  await selectSource(editor, 4, 9);
  await page.evaluate(() => localStorage.setItem("cross:language:root:alpha.c", "c"));
  await relocate();
  await expect.poll(replies).toHaveLength(2);
  await expect(page.getByText("moved.c", { exact: true }).first()).toBeVisible();
  await expect(editor).toHaveAttribute("data-retained-check", "before-move");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect.poll(() => sourceInfo(editor)).toMatchObject({ selectionStart: 4, selectionEnd: 9 });
  expect(await page.evaluate(() => ({
    before: localStorage.getItem("cross:language:root:alpha.c"),
    after: localStorage.getItem("cross:language:root:sub/moved.c"),
    view: JSON.parse(localStorage.getItem("cross:view:root:sub/moved.c") ?? "{}"),
  }))).toEqual({ before: null, after: "c", view: { readonly: false } });
  await editor.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).not.toContainText("// stored edit");
  await page.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.writes)).toEqual(["alpha.c", "sub/moved.c"]);
});

test("已打开 Markdown 迁移后保留只读渲染实例并迁移书签", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("cross:bookmarks:root:alpha.md", JSON.stringify([
      { id: "move-test", position: 0, label: "保存的标题", preview: "Move" },
    ]));
  });
  await setupIndependentEditor(page, { "alpha.md": "# Move\n\nKeep this paragraph.\n" }, "alpha.md");
  const rendered = page.locator(".workbench-rendered-session .ProseMirror:visible");
  await expect(rendered).toContainText("Keep this paragraph.");
  await expect(rendered).toHaveAttribute("contenteditable", "false");
  await rendered.evaluate(element => {
    (window as Window & { __renderedBeforeMove?: unknown }).__renderedBeforeMove = (element as HTMLElement & { editor?: unknown }).editor;
  });
  await page.evaluate(() => (window as any).__editorRequestRelocation("sub/moved.md"));
  await expect(page.getByText("moved.md", { exact: true }).first()).toBeVisible();
  await expect.poll(() => rendered.evaluate(element => {
    const editor = (element as HTMLElement & { editor?: unknown }).editor;
    return Boolean(editor) && editor === (window as Window & { __renderedBeforeMove?: unknown }).__renderedBeforeMove;
  })).toBe(true);
  await expect(rendered).toHaveAttribute("contenteditable", "false");
  const migrated = await page.evaluate(() => ({
    old: localStorage.getItem("cross:bookmarks:root:alpha.md"),
    current: JSON.parse(localStorage.getItem("cross:bookmarks:root:sub/moved.md") ?? "[]"),
  }));
  expect(migrated.old).toBeNull();
  expect(migrated.current).toMatchObject([{ id: "move-test", label: "保存的标题" }]);
});

test("独立编辑器 Markdown 新增段落和多选删除保留无关原文", async ({ page }) => {
  await setupIndependentEditor(page, { "edit.md": structureSource }, "edit.md");
  const workspace = page.locator(".workbench-rendered-session");
  await workspace.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await verifyStructureWriteback(workspace, () => page.evaluate(() => (window as any).__editorFixture.sources["edit.md"] as string));
});

test("独立编辑器 Markdown 源码重新投影后撤销保留原文并可恢复草稿", async ({ page }) => {
  await setupIndependentEditor(page, { "draft.md": projectionSource }, "draft.md");
  const workspace = page.locator(".workbench-rendered-session");
  await workspace.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await verifySourceProjection(workspace, "切换到 Markdown 源码", "切换到 Markdown 渲染");
  await page.evaluate(() => (window as any).__editorClose(true));
  await page.getByRole("button", { name: "保留草稿后继续", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.finished.length)).toBe(1);
  await page.reload();
  await expect(workspace.locator(".ProseMirror:visible").first()).toContainText("Body");
  await workspace.getByRole("button", { name: "切换到 Markdown 源码" }).click();
  await expect.poll(async () => (await sourceInfo(page.locator(".cm-content:visible"))).value).toBe(updatedProjection);
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

test("独立编辑器 Markdown 块模式删除与撤销均需手动保存", async ({ page }) => {
  await setupIndependentEditor(page, { "quote.md": deletionSource }, "quote.md");
  const workspace = page.locator(".workbench-rendered-session");
  await displayWorkbenchPalette(page, "mono-aware");
  await workspace.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await verifyBlockDeletion(workspace, () => page.evaluate(() => (window as any).__editorFixture.sources["quote.md"] as string));
  await workspace.getByRole("button", { name: "切换到 Markdown 源码" }).click();
  await expect.poll(async () => (await sourceInfo(page.locator(".cm-content:visible"))).value).toBe(deletionSource);
});

test("独立编辑器 Markdown 多块写回保留交错定义、链接和首尾空白，撤销可还原原文", async ({ page }) => {
  await setupIndependentEditor(page, { "multi.md": writebackSource }, "multi.md");
  const workspace = page.locator(".workbench-rendered-session");
  await expect(workspace.locator(".ProseMirror:visible").first()).toHaveAttribute("contenteditable", "false");
  await displayWorkbenchPalette(page, "calm");
  await workspace.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await verifyMarkdownWriteback(workspace, () => page.evaluate(() => (window as any).__editorFixture.sources["multi.md"] as string));
});

test("独立编辑器 Markdown 局部表格编辑保留周围原文和链接定义", async ({ page }) => {
  const prefix = "#   Heading\n\nSee [related][ref].\n\n";
  const suffix = "\n\n[ref]: ./other.md\n";
  const source = prefix + "| Column |\n|-------|\n| Before |" + suffix;
  await setupIndependentEditor(page, { "table.md": source }, "table.md");
  const rendered = page.locator(".workbench-rendered-session");
  const body = rendered.locator(".ProseMirror:visible");
  await expect(body).toHaveAttribute("contenteditable", "false");
  await rendered.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expect(rendered.getByText("渲染编辑可能改写链接引用", { exact: false })).toBeVisible();
  const cell = body.getByRole("cell", { name: "Before", exact: true });
  await cell.click(); await page.keyboard.press("End"); await page.keyboard.insertText(" edited");
  await expect(body.getByRole("cell", { name: "Before edited", exact: true })).toBeVisible();
  await rendered.getByRole("button", { name: "保存文件", exact: true }).click();
  const disk = () => page.evaluate(() => (window as any).__editorFixture.sources["table.md"] as string);
  await expect.poll(disk).toContain("Before edited");
  const saved = await disk();
  expect(saved.startsWith(prefix)).toBe(true);
  expect(saved.endsWith(suffix)).toBe(true);
  expect(saved.slice(prefix.length, -suffix.length)).toMatch(/^\| Column\s+\|\n\| -+ \|\n\| Before edited \|$/);
});

test("独立编辑器发现同长度的外部修改，确认后保留源码光标和只读状态", async ({ page }) => {
  await setupIndependentEditor(page);
  const content = page.locator(".cm-content:visible");
  await expect(content).toContainText("return 1");
  await expect(page.getByRole("button", { name: "允许编辑", exact: true })).toBeEnabled();
  await selectSource(content, 4, 9);
  await page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    fixture.sources["alpha.c"] = fixture.sources["alpha.c"].replace("return 1", "return 8");
    window.dispatchEvent(new Event("focus"));
  });
  const dialog = page.getByRole("dialog", { name: "磁盘文件变更", exact: true });
  const load = dialog.getByRole("button", { name: "载入磁盘版本", exact: true });
  await expect(load).toBeVisible();
  await expect(dialog).toContainText("/root/alpha.c");
  await expect.poll(async () => Math.round((await load.boundingBox())!.height)).toBeGreaterThanOrEqual(36);
  await expect(content).toContainText("return 1");
  await load.click();
  await expect(content).toContainText("return 8");
  const feedback = page.getByText("磁盘文件已重新载入。", { exact: true });
  await expect(feedback).toBeVisible();
  await page.getByRole("button", { name: "关闭重新载入提示", exact: true }).click();
  await expect(feedback).toBeHidden();
  await expect(page.getByRole("button", { name: "允许编辑", exact: true })).toBeEnabled();
  await expect.poll(() => sourceInfo(content)).toMatchObject({ selectionStart: 4, selectionEnd: 9 });
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

test("同尺寸同修改时间的原子替换通过文件身份触发轮询复核", async ({ page }) => {
  await page.clock.install();
  await setupIndependentEditor(page, { "alpha.c": "int value = 1;" });
  const content = page.locator(".cm-content:visible");
  await expect(content).toHaveText("int value = 1;");
  const reads = () => page.evaluate(() => (window as any).__editorFixture.fileReads.length as number);
  const initial = await reads();
  await page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    fixture.fileVersions["alpha.c"] = { fileIdentity: "volume:original", changeStamp: "1:0" };
    window.dispatchEvent(new Event("focus"));
  });
  await expect.poll(reads).toBeGreaterThan(initial);
  await page.clock.runFor(3300);
  const seeded = await reads();
  await page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    fixture.sources["alpha.c"] = "int value = 2;";
    fixture.fileVersions["alpha.c"] = { fileIdentity: "volume:replacement", changeStamp: "1:0" };
  });
  await page.clock.runFor(3300);
  const prompt = page.getByRole("dialog", { name: "磁盘文件变更", exact: true });
  await expect(prompt).toBeVisible();
  await expect.poll(reads).toBeGreaterThan(seeded);
  await expect(content).toHaveText("int value = 1;");
  await prompt.getByRole("button", { name: "载入磁盘版本", exact: true }).click();
  await expect(content).toHaveText("int value = 2;");

  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(content, "int value = 3;");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.writes)).toEqual(["alpha.c"]);
  await expect(page.locator(".editor-save-state-clean:visible")).toBeVisible();
  const afterSave = await reads();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(reads).toBeGreaterThan(afterSave);
  await expect(prompt).toHaveCount(0);
  await expect(content).toHaveText("int value = 3;");
});

test("独立编辑器磁盘变更仅提示当前标签，稍后处理时锁定旧版并保留编辑", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int alpha;", "beta.c": "int beta;", "gamma.c": "int gamma;" }, "alpha.c", {}, true);
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  const alpha = tabs.getByRole("tab", { name: "alpha.c", exact: true });
  const beta = tabs.getByRole("tab", { name: /beta.c/ });
  const gamma = tabs.getByRole("tab", { name: "gamma.c", exact: true });
  const content = page.locator(".cm-content:visible");
  const prompt = page.getByRole("dialog", { name: "磁盘文件变更", exact: true });
  await beta.click();
  await expect(content).toContainText("int beta;");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(content, "int local_beta;");
  await alpha.click();
  await expect(content).toContainText("int alpha;");
  await page.evaluate(() => {
    const { sources } = (window as any).__editorFixture;
    sources["beta.c"] = "int disk_beta;";
    sources["gamma.c"] = "int disk_gamma;";
    window.dispatchEvent(new Event("focus"));
  });
  for (const tab of [beta, gamma]) {
    await expect(tab).toHaveAccessibleDescription("磁盘版本有变更", { timeout: 12_000 });
    await expect(tab.locator("..")).toHaveCSS("background-color", "rgb(245, 216, 159)");
    expect(Math.abs((await tab.boundingBox())!.width - (await alpha.boundingBox())!.width)).toBeLessThan(0.25);
  }
  await expect(prompt).toHaveCount(0);
  await expect(page.getByRole("region", { name: "磁盘文件变更", exact: true })).toHaveCount(0);
  await alpha.click();
  await expect(prompt).toHaveCount(0);
  await gamma.click();
  await expect(prompt).toContainText("/root/gamma.c");
  await expect(prompt).not.toContainText("beta.c");
  await prompt.getByRole("button", { name: "稍后处理" }).click();
  await expect(prompt).toHaveCount(0);
  await alpha.click();
  await expect(prompt).toHaveCount(0);
  await gamma.click();
  await expect(prompt).toContainText("/root/gamma.c");
  await prompt.getByRole("button", { name: "载入磁盘版本" }).evaluate(button => {
    (window as any).__editorFixture.sources["gamma.c"] = "int latest_gamma;";
    (button as HTMLButtonElement).click();
  });
  await expect(prompt.getByRole("status")).toContainText("1 个文件未载入");
  await expect(content).toContainText("int gamma;");
  await prompt.getByRole("button", { name: "载入磁盘版本" }).click();
  await expect(content).toContainText("int latest_gamma;");
  await expect(gamma).not.toHaveAccessibleDescription("磁盘版本有变更");

  await beta.click();
  await expect(prompt).toContainText("/root/beta.c");
  await expect(prompt.getByRole("button", { name: "载入磁盘版本", exact: true })).toHaveCount(0);
  await page.mouse.click(3, page.viewportSize()!.height / 2);
  await expect(prompt).toBeVisible();
  await prompt.getByRole("button", { name: "稍后处理" }).click();
  const reopen = page.getByRole("group", { name: "源码状态栏", exact: true })
    .getByRole("button", { name: "磁盘版本已变化", exact: true });
  await expect(reopen).toBeFocused();
  await expect(content).toHaveAttribute("contenteditable", "false");
  await expect(page.getByRole("button", { name: "允许编辑", exact: true })).toBeDisabled();
  await selectSource(content, "int local_beta;".length);
  await page.keyboard.insertText(" must not edit");
  await page.keyboard.press("Meta+s");
  const saveConflict = page.getByRole("dialog", { name: "磁盘文件保存冲突", exact: true });
  await expect(saveConflict).toContainText("/root/beta.c");
  await expect(saveConflict.getByRole("alert")).toContainText("尚未保存到原文件");
  await expect(saveConflict.getByRole("button", { name: "另存为副本" })).toBeEnabled();
  await expect(content).toHaveText("int local_beta;");
  await saveConflict.getByRole("button", { name: "稍后处理" }).click();
  await reopen.click();
  await prompt.getByRole("button", { name: "比较磁盘版本" }).click();
  const difference = page.getByRole("dialog", { name: "磁盘版本比较", exact: true });
  await expect(difference.getByLabel("当前内容", { exact: true })).toContainText("int local_beta;");
  await expect(difference.getByLabel("磁盘版本", { exact: true })).toContainText("int disk_beta;");
  await page.mouse.click(3, page.viewportSize()!.height / 2);
  await expect(difference).toBeVisible();
  await page.keyboard.press("Escape");
  await prompt.getByRole("button", { name: "稍后处理" }).click();
  await expect(reopen).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__editorMenuStates?.find((entry: { id: string }) => entry.id === "document.save")?.enabled)).toBe(true);
  await page.evaluate(() => (window as any).__editorEmit("workbench:editor-menu", "document.save"));
  await expect(saveConflict).toBeVisible();
  await saveConflict.getByRole("button", { name: "查看差异" }).click();
  await expect(difference.getByLabel("磁盘版本", { exact: true })).toContainText("int disk_beta;");
  await difference.getByRole("button", { name: "放弃编辑并载入…" }).click();
  await difference.getByRole("button", { name: "确认放弃编辑并载入" }).click();
  await expect(content).toHaveText("int disk_beta;");
  await expect(content).toHaveAttribute("contenteditable", "true");
  await expect(beta).not.toHaveAccessibleDescription("磁盘版本有变更");
  await expect(reopen).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

test("Editor 批量磁盘变更只载入未编辑文件，延后后仍可比较并报告更新过的版本", async ({ page }) => {
  await setupIndependentEditor(page, {
    "alpha.c": "int alpha;", "beta.c": "int beta;", "gamma.c": "int gamma;", "delta.c": "int delta;",
  });
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  const tab = (name: string) => tabs.getByRole("tab", { name: new RegExp(name) });
  const body = page.locator(".cm-content:visible");
  const filePrompt = page.getByRole("dialog", { name: "磁盘文件变更", exact: true });
  const batch = page.getByRole("dialog", { name: "待处理的磁盘变更", exact: true });
  const summary = (count: number) => page.getByRole("group", { name: "源码状态栏", exact: true })
    .getByRole("button", { name: `磁盘版本已变化（${count}）`, exact: true });
  for (const name of ["gamma", "delta", "beta"]) {
    await tab(name).click();
    await expect(body).toHaveText(`int ${name};`);
  }
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(body, "int draft_beta;");
  await tab("alpha").click();
  await page.evaluate(() => {
    const { sources } = (window as any).__editorFixture;
    for (const name of ["beta", "gamma", "delta"]) sources[`${name}.c`] = `int disk_${name};`;
    window.dispatchEvent(new Event("focus"));
  });
  await expect(summary(3)).toBeVisible({ timeout: 12_000 });
  await expect(filePrompt).toHaveCount(0);
  await summary(3).click();
  const item = (name: string) => batch.getByRole("listitem").filter({ hasText: `${name}.c` });
  const selection = (name: string) => item(name).getByRole("checkbox");
  await expect(selection("gamma")).toBeChecked();
  await expect(selection("delta")).toBeChecked();
  await expect(selection("beta")).toBeDisabled();
  await expect(selection("beta")).not.toBeChecked();
  await batch.getByRole("button", { name: "全部稍后处理", exact: true }).click();
  await expect(batch).toHaveCount(0);
  await expect(summary(3)).toBeFocused();
  await tab("gamma").click();
  await expect(body).toHaveText("int gamma;");
  await expect(filePrompt).toHaveCount(0);
  await expect(tab("gamma")).toHaveAccessibleDescription("磁盘版本有变更");
  await summary(3).click();
  await selection("gamma").uncheck();
  await expect(batch.getByRole("button", { name: "载入所选磁盘版本（1）" })).toBeEnabled();
  await selection("gamma").check();

  const load = batch.getByRole("button", { name: "载入所选磁盘版本（2）", exact: true });
  await load.evaluate(button => {
    (window as any).__editorFixture.sources["delta.c"] = "int fresher_delta;";
    (button as HTMLButtonElement).click();
  });
  await expect(batch).toContainText("1 个文件未载入");
  await expect(item("gamma")).toHaveCount(0);
  await expect(summary(2)).toHaveCount(1);
  await expect(item("delta")).toContainText("本次未载入");
  await expect(tab("gamma")).not.toHaveAccessibleDescription("磁盘版本有变更");
  await expect(body).toHaveText("int disk_gamma;");
  await expect(item("beta")).toContainText("有未保存编辑");
  await item("beta").getByRole("button", { name: "比较磁盘版本" }).click();
  const diff = page.getByRole("dialog", { name: "磁盘版本比较", exact: true });
  await expect(diff.getByLabel("当前内容", { exact: true })).toContainText("int draft_beta;");
  await expect(diff.getByLabel("磁盘版本", { exact: true })).toContainText("int disk_beta;");
  await expect(diff.getByRole("button", { name: "另存为副本", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(batch).toBeVisible();
  await page.keyboard.press("Escape");
  await tab("delta").click();
  await expect(filePrompt).toContainText("/root/delta.c");
  await expect(body).toHaveText("int delta;");
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

test("Editor 状态栏可以处理单个后台磁盘变更，保留所在标签和正文", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int alpha;", "beta.c": "int beta;" });
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  const alpha = tabs.getByRole("tab", { name: "alpha.c", exact: true });
  const beta = tabs.getByRole("tab", { name: /beta.c/ });
  const content = page.locator(".cm-content:visible");
  await beta.click();
  await expect(content).toHaveText("int beta;");
  await alpha.click();
  await expect(content).toHaveText("int alpha;");
  await page.evaluate(() => {
    (window as any).__editorFixture.sources["beta.c"] = "int disk_beta;";
    window.dispatchEvent(new Event("focus"));
  });
  const notice = page.getByRole("group", { name: "源码状态栏", exact: true })
    .getByRole("button", { name: "磁盘版本已变化", exact: true });
  await expect(notice).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await notice.focus();
  await page.keyboard.press("Enter");
  const batch = page.getByRole("dialog", { name: "待处理的磁盘变更", exact: true });
  await expect(batch.getByRole("listitem")).toHaveCount(1);
  await expect(batch).toContainText("beta.c");
  await page.keyboard.press("Escape");
  await expect(notice).toBeFocused();
  await notice.click();
  await batch.getByRole("button", { name: "载入所选磁盘版本（1）", exact: true }).click();
  await expect(notice).toHaveCount(0);
  await expect(alpha).toHaveAttribute("aria-selected", "true");
  await expect(content).toHaveText("int alpha;");
  await beta.click();
  await expect(content).toHaveText("int disk_beta;");
});

for (const style of ["classic", "yugen"]) test(`Editor 磁盘版本状态栏跨渲染和源码并尊重减少动态效果 ${style}`, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: style === "classic" ? "no-preference" : "reduce" });
  await page.addInitScript(value => localStorage.setItem("cross:interface-style", value), style);
  await setupIndependentEditor(page, { "alpha.md": "# Old heading\n\nOld body\n" }, "alpha.md");
  const body = page.locator(".workbench-rendered-session .ProseMirror:visible");
  await expect(body).toContainText("Old body");
  const renderedBar = page.getByRole("group", { name: "文档状态栏", exact: true });
  const sourceBar = page.getByRole("group", { name: "源码状态栏", exact: true });
  const outline = page.getByRole("button", { name: "文档目录", exact: true });
  if (await outline.getAttribute("data-pinned") !== "true") await outline.click();
  await expect(page.locator(".document-panel-dock .document-outline-list:visible")).toBeVisible();
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expect(body).toHaveAttribute("contenteditable", "true");
  await page.getByRole("button", { name: "编辑器设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "编辑器设置", exact: true });
  await settings.getByRole("checkbox", { name: "编辑器状态栏", exact: true }).uncheck();
  await settings.getByRole("button", { name: "关闭编辑器设置", exact: true }).click();
  await expect(renderedBar).toHaveCount(0);
  await page.evaluate(() => {
    (window as any).__editorFixture.sources["alpha.md"] = "# New heading\n\nNew body\n";
    window.dispatchEvent(new Event("focus"));
  });
  const prompt = page.getByRole("dialog", { name: "磁盘文件变更", exact: true });
  await prompt.getByRole("button", { name: "关闭磁盘文件变更", exact: true }).click();
  const notice = (bar: Locator) => bar.getByRole("button", { name: "磁盘版本已变化", exact: true });
  const renderedNotice = notice(renderedBar);
  await expect(renderedNotice).toBeFocused();
  await expect(body).toHaveAttribute("contenteditable", "false");
  await expect(renderedNotice).toHaveCSS("background-color", "rgb(245, 216, 159)");
  const icon = renderedNotice.locator(".disk-change-status-icon");
  await expect(icon).toHaveCSS("animation-name", style === "classic" ? "disk-change-status-pulse" : "none");
  if (style === "classic") {
    await expect(icon).toHaveCSS("animation-iteration-count", "3");
    await expect.poll(() => icon.evaluate(element => element.getAnimations().length)).toBe(0);
    await expect(renderedNotice).toBeVisible();
  }
  const [button, bar, content] = await Promise.all([renderedNotice.boundingBox(), renderedBar.boundingBox(), body.boundingBox()]);
  expect(button!.x).toBeGreaterThanOrEqual(bar!.x);
  expect(button!.y).toBeGreaterThan(content!.y);
  expect(button!.y + button!.height).toBeLessThanOrEqual(bar!.y + bar!.height);
  await expect(renderedBar.getByRole("button", { name: "块号/折叠", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect(renderedNotice).toHaveCount(0);
  const sourceNotice = notice(sourceBar);
  await expect(sourceNotice).toBeVisible();
  await sourceNotice.click();
  await prompt.getByRole("button", { name: "载入磁盘版本", exact: true }).click();
  await expect(sourceBar).toHaveCount(0);
  await expect(page.locator(".cm-content:visible")).toContainText("New body");
  await expect(page.locator(".cm-content:visible")).toHaveAttribute("contenteditable", "true");
});

test("独立编辑器分别载入两个磁盘版本并保留后台标签的源码选区和滚动", async ({ page }) => {
  const longSource = Array.from({ length: 220 }, (_, index) => `// beta line ${index + 1}`).join("\n");
  await setupIndependentEditor(page, { "alpha.c": "int old_alpha;", "beta.c": longSource });
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  const alpha = tabs.getByRole("tab", { name: "alpha.c", exact: true });
  const beta = tabs.getByRole("tab", { name: "beta.c", exact: true });
  const area = page.locator(".cm-content:visible");
  const scroll = page.locator(".cm-scroller:visible");
  await beta.click();
  await expect(area).toContainText("beta line");
  await selectSource(area, 1500, 1505);
  await expect.poll(async () => (await sourceInfo(area)).selectionStart).toBe(1500);
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(500);
  const previousScroll = await scroll.evaluate(async element => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return element.scrollTop;
  });
  await alpha.click();
  await expect(area).toContainText("old_alpha");
  await page.evaluate(() => {
    const { sources } = (window as any).__editorFixture;
    sources["alpha.c"] = "int new_alpha;";
    sources["beta.c"] = sources["beta.c"].replace("beta line 1", "beta EDIT 1");
    window.dispatchEvent(new Event("focus"));
  });
  const load = page.getByRole("dialog", { name: "磁盘文件变更", exact: true }).getByRole("button", { name: "载入磁盘版本" });
  await load.click({ timeout: 12_000 });
  await expect(area).toContainText("new_alpha");
  await beta.click();
  await expect(load).toBeVisible();
  await load.click({ timeout: 12_000 });
  await expect.poll(async () => (await sourceInfo(area)).value.slice(0, 14)).toContain("beta EDIT 1");
  await expect.poll(() => sourceInfo(area)).toMatchObject({ selectionStart: 1500, selectionEnd: 1505 });
  await expect.poll(() => scroll.evaluate((element, previous) => Math.abs(element.scrollTop - previous), previousScroll)).toBeLessThanOrEqual(4);
});

test("独立编辑器各风格列表换行后的光标高度", async ({ page, browserName }) => {
  await setupIndependentEditor(page, { "caret.md": `1. ${wrappedItem}\n` }, "caret.md");
  const body = page.locator(".note-editor:visible .tiptap.ProseMirror");
  await expect(body).toHaveAttribute("contenteditable", "false");
  await expect(page.locator(".rendered-text-caret")).toHaveCount(0);
  await page.getByRole("button", { name: "点击设为可编辑" }).click();
  for (const palette of ["light", "paper", "mono-aware", "nine-rings", "dark"]) {
    await displayWorkbenchPalette(page, palette);
    await expectWrappedCaret(body, browserName);
  }
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect(page.locator(".cm-content:visible")).toBeVisible();
  await expect(page.locator(".rendered-text-caret:visible")).toHaveCount(0);
});

test("磁盘 Markdown 只读和编辑时末行下方的留白不参与选择", async ({ page }) => {
  await setupIndependentEditor(page, { "tail.md": "First line\n\nLast selectable line\n" }, "tail.md");
  const body = page.locator(".note-editor:visible .tiptap.ProseMirror");
  const last = body.locator("p").filter({ hasText: "Last selectable line" });
  await expect(body).toHaveAttribute("contenteditable", "false");
  await expectRenderedTailSelection(last);
  await page.getByRole("button", { name: "点击设为可编辑" }).click();
  await expect(body).toBeEditable();
  await expectRenderedTailSelection(last);
});

test("独立编辑器只读 Markdown 跨单元格拖动后保留整格高亮", async ({ page }) => {
  await setupIndependentEditor(page, { "tables.md": [
    "# Tables", "", "| First table start | Right |", "| --- | --- |", "| Bottom | End |",
  ].join("\n") }, "tables.md");
  const body = page.locator(".ProseMirror:visible");
  await expect(body).toHaveAttribute("contenteditable", "false");
  const point = (text: string, offset: number) => body.getByText(text, { exact: true }).evaluate((element, offset) => {
    const range = new Range();
    range.setStart(element.firstChild!, offset);
    range.setEnd(element.firstChild!, offset + 1);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + 1, y: rect.y + rect.height / 2 };
  }, offset);
  const start = await point("First table start", 3);
  const end = await point("Right", 2);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 24 });
  const selected = body.locator("th.selectedCell");
  await expect(selected).toHaveText(["First table start", "Right"]);
  await page.mouse.up();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(selected).toHaveText(["First table start", "Right"]);
});

test("独立编辑器轮询发现渲染正文冲突，保留编辑和磁盘副本", async ({ page }, testInfo) => {
  await setupIndependentEditor(page, { "guide.md": "# Guide\n\nOriginal paragraph\n" }, "guide.md");
  const body = page.locator(".ProseMirror:visible");
  await expect(body).toContainText("Original paragraph");
  const outline = page.getByRole("button", { name: "文档目录", exact: true });
  if (await outline.getAttribute("data-pinned") !== "true") await outline.click();
  const dock = page.getByRole("complementary", { name: "固定阅读面板" });
  await expect(dock).toBeVisible();
  await page.evaluate(() => { (window as any).__editorFixture.sources["guide.md"] = "# Guide\n\nUpdated on disk before editing\n"; });
  const prompt = page.getByRole("dialog", { name: "磁盘文件变更", exact: true });
  const load = prompt.getByRole("button", { name: "载入磁盘版本" });
  await expect(load).toBeVisible({ timeout: 10_000 });
  for (const palette of ["light", "dark", "calm", "mono-aware"]) {
    await displayWorkbenchPalette(page, palette);
    const box = (await prompt.boundingBox())!;
    const viewportHeight = page.viewportSize()!.height;
    expect(box.y).toBeGreaterThan(0);
    expect(box.y + box.height / 2).toBeLessThan(viewportHeight / 2 - 8);
    expect(box.y + box.height).toBeLessThan(viewportHeight);
    await prompt.screenshot({ path: testInfo.outputPath(`disk-change-${palette}.png`) });
  }
  await page.mouse.click(3, page.viewportSize()!.height / 2);
  await expect(prompt).toBeVisible();
  await prompt.getByRole("button", { name: "稍后处理" }).click();
  const statusBar = page.getByRole("group", { name: "文档状态栏", exact: true });
  const notice = statusBar.getByRole("button", { name: "磁盘版本已变化", exact: true });
  await expect(notice).toBeVisible();
  await expect.poll(async () => {
    const [button, panel, footer] = await Promise.all([notice.boundingBox(), dock.boundingBox(), statusBar.boundingBox()]);
    if (!button || !panel || !footer) return false;
    const overlap = Math.min(button.x + button.width, panel.x + panel.width) - Math.max(button.x, panel.x);
    return button.y >= footer.y && button.y + button.height <= footer.y + footer.height + 1 && overlap <= 1;
  }).toBe(true);
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect(page.locator(".cm-content:visible")).toContainText("Original paragraph");
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect(body).toContainText("Original paragraph");
  await page.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect(prompt).toBeVisible();
  await expect(page.getByRole("dialog", { name: "磁盘文件保存冲突", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
  await load.click();
  await expect(body).toContainText("Updated on disk before editing");
  // Rendered and source sessions must both consume the new baseline.
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect(page.locator(".cm-content:visible")).toContainText("Updated on disk before editing");
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await body.locator("p").click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" local edit");
  await page.evaluate(() => { (window as any).__editorFixture.sources["guide.md"] = "# Guide\n\nAnother external revision\n"; });
  const compare = page.getByRole("button", { name: "比较磁盘版本", exact: true });
  await expect(compare).toBeVisible({ timeout: 10_000 });
  await expect(body).toContainText("local edit");
  await compare.click();
  const difference = page.getByRole("dialog", { name: "磁盘版本比较", exact: true });
  await expect(difference).toContainText("local edit");
  await expect(difference).toContainText("Another external revision");
  const localPane = (await difference.getByLabel("当前内容", { exact: true }).boundingBox())!;
  const diskPane = (await difference.getByLabel("磁盘版本", { exact: true }).boundingBox())!;
  expect(Math.abs(localPane.y - diskPane.y)).toBeLessThan(1);
  expect(diskPane.x).toBeGreaterThan(localPane.x + localPane.width - 1);
  await difference.screenshot({ path: testInfo.outputPath("disk-change-comparison.png") });
  await page.keyboard.press("Escape");
  await expect(difference).toHaveCount(0);
  await prompt.getByRole("button", { name: "稍后处理" }).click();
  await expect(body).toHaveAttribute("contenteditable", "false");
  await body.locator("p").click();
  await page.keyboard.insertText(" must not edit");
  await expect(body).not.toContainText("must not edit");
  await page.evaluate(() => { delete (window as any).__editorFixture.sources["guide.md"]; window.dispatchEvent(new Event("focus")); });
  await expect(page.getByText(/暂时无法重新读取磁盘文件/)).toBeVisible();
  await expect(body).toContainText("local edit");
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

const markdownTestImage = (width: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20"><rect width="${width}" height="20" fill="teal"/></svg>`;

test("Cross 桌面渲染将包含授权图片的正文交给原生 PDF 和 HTML 导出", async ({ page }) => {
  await setupIndependentEditor(page, {
    "guide.md": "## Heading\n\nPortable content.\n\n![Local](figure.svg)",
  }, "guide.md", { "figure.svg": markdownTestImage(37) });
  await page.evaluate(() => {
    const host = window as typeof window & {
      __TAURI_INTERNALS__: { invoke: (command: string, args: unknown) => Promise<unknown> };
      exportInvokes: Array<{ command: string; args: unknown }>;
    };
    const invoke = host.__TAURI_INTERNALS__.invoke;
    host.exportInvokes = [];
    host.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === "open_pdf_print_preview" || command === "save_rendered_html") {
        host.exportInvokes.push({ command, args });
        return true;
      }
      return invoke(command, args);
    };
  });
  const rendered = page.locator(".workbench-rendered-session:visible");
  await expect(rendered.locator(".ProseMirror")).toHaveAttribute("contenteditable", "false");
  await rendered.getByRole("button", { name: "导出 PDF", exact: true }).click();
  await rendered.getByRole("button", { name: "导出 HTML", exact: true }).click();
  const calls = () => page.evaluate(() => (window as unknown as { exportInvokes: Array<{ command: string; args: { name?: string; html: string } }> }).exportInvokes);
  await expect.poll(async () => (await calls()).map(call => call.command).sort()).toEqual(["open_pdf_print_preview", "save_rendered_html"]);
  for (const { args } of await calls()) {
    expect(args.html).toContain("data:image/svg+xml;base64,");
    expect(args.html).toContain("Portable content.");
  }
  expect((await calls()).find(call => call.command === "save_rendered_html")?.args.name).toBe("guide.html");
});

test("Markdown 相对图片在独立编辑器的只读和可编辑视图中共用授权读取", async ({ page }) => {
  const note = "practice/lesson.md";
  const source = [
    "[![题图](../images/diagram%20one.svg)](target.md)",
    '内联图片：<img src="../images/./diagram%20one.svg" alt="同一图片" width="83" height="40">',
    "![图片缺失](missing.svg)",
    "![越界图片](../../outside.svg)",
    "![绝对图片](/blocked-absolute.svg)",
    "![编码分隔符](..%2Fimages%2Fdiagram%20one.svg)",
    "![数据库图片](nr-image://private.svg)",
    "![正文文件](lesson.md)",
  ].join("\n\n");
  const unexpectedRequests: string[] = [];
  page.on("request", request => { if (/\/(?:blocked-absolute|outside|missing|private|diagram%20one)\.svg/.test(request.url())) unexpectedRequests.push(request.url()); });
  await setupIndependentEditor(page, { [note]: source }, note, { "images/diagram one.svg": markdownTestImage(37) });
  const rendered = page.locator(".ProseMirror:visible");
  const figure = rendered.getByRole("img", { name: "题图", exact: true });
  const imageWidth = () => figure.evaluate((image: HTMLImageElement) => image.naturalWidth);
  await expect.poll(imageWidth).toBe(37);
  const copied = await captureImageClipboard(page);
  let viewer = await viewDocumentImage(page, figure, 37);
  await viewer.getByRole("button", { name: "复制图片", exact: true }).click();
  await expect.poll(copied).toMatchObject({ type: "image/png", signature: 0x89504e47, width: 37 });
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  const sized = rendered.getByRole("img", { name: "同一图片" });
  await expect.poll(() => sized.evaluate(image => [image.clientWidth, image.clientHeight])).toEqual([83, 40]);
  for (const alt of ["图片缺失", "越界图片", "绝对图片", "编码分隔符", "数据库图片", "正文文件"]) {
    await expect(rendered.getByText(alt, { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expect(rendered).toHaveAttribute("contenteditable", "true");
  await expect.poll(imageWidth).toBe(37);
  await displayWorkbenchPalette(page, "calm");
  viewer = await viewDocumentImage(page, figure, 37);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect.poll(() => sized.evaluate(image => [image.clientWidth, image.clientHeight])).toEqual([83, 40]);
  const { reads, stats } = await page.evaluate(() => {
    const { assetReads, stats } = (window as any).__editorFixture;
    return { reads: assetReads, stats };
  });
  expect(reads).toEqual(["images/diagram one.svg"]);
  expect(stats).toContain("practice/missing.svg");
  expect(stats.filter((node: string) => node !== note).every((node: string) => ["images/diagram one.svg", "practice/missing.svg"].includes(node))).toBe(true);
  expect(unexpectedRequests).toEqual([]);
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  expect((await sourceInfo(page.locator(".cm-content:visible"))).value).toBe(source);
  await page.getByRole("button", { name: "并排预览", exact: true }).click();
  const splitFigure = page.locator(".markdown-preview-scroll:visible").getByRole("img", { name: "题图", exact: true });
  viewer = await viewDocumentImage(page, splitFigure, 37);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
});

if (process.env.NR_CROSS_READING_BENCHMARK === "1") {
  for (const [kind, blocks, lines] of [
    ["paragraph", 430, 1], ["table", 1, 432], ["code", 1, 432], ["table", 12, 36], ["code", 12, 36],
  ] as const) test(`Cross reading benchmark ${kind} ${blocks}`, async ({ page, browserName }) => {
    const source = readingSample(kind, blocks, lines);
    const result = await measureReadingOpen(page, () => setupIndependentEditor(page, { "bench.md": source }, "bench.md"));
    console.log("READING_SAMPLE", JSON.stringify({ browserName, kind, blocks, lines, ...result }));
  });
}

for (const kind of ["table", "code"] as const) {
  test(`Cross 长 Markdown 多个结构块按需挂载、折叠并复制全文 ${kind}`, async ({ page }) => {
    await setupIndependentEditor(page, { "long.md": readingSample(kind, 12, 36) }, "long.md");
    const workspace = page.locator(".workbench-rendered-session");
    await verifyStructuredReading(workspace, kind);
    await workspace.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
    const editor = workspace.locator(".ProseMirror:visible");
    await expect(editor).toBeEditable();
    await expect(editor.locator(kind === "table" ? "table" : "pre")).toHaveCount(12);
    expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
  });
}

test("Cross 磁盘长 Markdown 局部只读保留链接历史和磁盘变更处理", async ({ page }) => {
  const raw = ["# Long document", "![figure](figure.svg)", "[Jump to end](#last-section)",
    ...Array.from({ length: 430 }, (_, index) => `Reading paragraph ${index}`),
    "## Last section", "Old last content"].join("\n\n");
  await setupIndependentEditor(page, { "long.md": raw }, "long.md", { "figure.svg": markdownTestImage(37) }, false, 100, true);
  const virtual = page.locator(".vr-body:visible");
  await expect(virtual.getByRole("heading", { name: /Long document/ })).toBeVisible();
  expect(await virtual.locator("[data-reading-row]").count()).toBeLessThan(45);
  await expect(virtual.getByRole("img", { name: "figure" })).toBeVisible();
  const viewer = await viewDocumentImage(page, virtual.getByRole("img", { name: "figure" }), 37);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(virtual.getByText("Reading paragraph 200", { exact: true })).toHaveCount(0);
  await verifyReadingEnd(page.locator(".workbench-rendered-session"), "Old last content");
  await page.getByRole("button", { name: "导出 PDF", exact: true }).click();
  const printed = () => page.evaluate(() => (window as any).__editorFixture.printedHtml as string | undefined);
  await expect.poll(printed).toContain(">Old last content<");
  expect((await printed())?.match(/>Reading paragraph \d+</g)).toHaveLength(430);
  await expect(virtual).toBeVisible();
  await virtual.getByRole("link", { name: "Jump to end" }).click();
  await expect(virtual.getByRole("heading", { name: /Last section/ })).toBeInViewport();
  await page.getByRole("button", { name: "链接后退", exact: true }).click();
  await expect(virtual.getByRole("heading", { name: /Long document/ })).toBeInViewport();
  await page.getByRole("button", { name: "链接前进", exact: true }).click();
  await expect(virtual.getByRole("heading", { name: /Last section/ })).toBeInViewport();
  await expect.poll(() => page.evaluate(() => [...(window as any).__editorFixture.watches.values()])).toContainEqual({ node: "long.md", file: true });
  await page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    fixture.sources["long.md"] = fixture.sources["long.md"].replace("Old last content", "New last content");
    const notices = [...fixture.watches].filter(([, watch]: [string, { node: string }]) => watch.node === "long.md").map(([id]) => ({ id, reset: false }));
    (window as any).__editorEmit("nr:local-files-changed", notices);
  });
  const prompt = page.getByRole("dialog", { name: "磁盘文件变更", exact: true });
  await expect(prompt).toBeVisible();
  await expect(virtual.getByText("Old last content", { exact: true })).toBeVisible();
  await prompt.getByRole("button", { name: "载入磁盘版本", exact: true }).click();
  await expect(virtual.getByText("New last content", { exact: true })).toBeInViewport();
  await virtual.focus();
  await page.keyboard.press("ControlOrMeta+a");
  await expect(virtual).toHaveCount(0);
  const selectedText = () => page.evaluate(() => window.getSelection()?.toString() ?? "");
  await expect.poll(async () => (await selectedText()).match(/Reading paragraph \d+/g)?.length).toBe(430);
  expect(await selectedText()).toContain("New last content");
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expect(page.locator(".ProseMirror:visible")).toBeEditable();
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  expect((await sourceInfo(page.locator(".cm-content:visible"))).value).toBe(raw.replace("Old last content", "New last content"));
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

test("Markdown 相对图片在快速预览中随来源目录切换", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("relative-images");
  for (const [folder, width] of [["alpha", 31], ["beta", 52]] as const) {
    await mkdir(join(root, folder), { recursive: true });
    await writeFile(join(root, folder, "guide.md"), '[![目录题图](figure.svg)](other.md)\n\n<img src="figure.svg" alt="固定尺寸图" width="96" height="35">\n\n![缺失题图](missing.svg)\n');
    await writeFile(join(root, folder, "figure.svg"), markdownTestImage(width));
  }
  await page.goto("/cross.html");
  await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(root);
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  let previousUrl: string | null = null;
  for (const [folder, width] of [["alpha", 31], ["beta", 52]] as const) {
    await left.getByRole("option", { name: new RegExp(`^${folder}`) }).dblclick();
    await left.getByRole("option", { name: /^guide.md/ }).click();
    await page.getByRole("button", { name: "快速预览", exact: true }).click();
    const image = preview.getByRole("img", { name: "目录题图" });
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(width);
    const viewer = await viewDocumentImage(page, image, width);
    await page.keyboard.press("Escape");
    await expect(viewer).toHaveCount(0);
    await expect.poll(() => preview.getByRole("img", { name: "固定尺寸图" }).evaluate(element => [element.clientWidth, element.clientHeight])).toEqual([96, 35]);
    await expect(preview.getByText("缺失题图")).toBeVisible();
    const url = await image.getAttribute("src");
    expect(url).toMatch(/^blob:/);
    expect(url).not.toBe(previousUrl);
    previousUrl = url;
    await preview.getByRole("button", { name: "关闭快速预览", exact: true }).click();
    await expect.poll(() => page.evaluate(async url => {
      try { await fetch(url!); return false; } catch { return true; }
    }, url)).toBe(true);
    if (folder === "alpha") await left.getByRole("button", { name: "上级目录", exact: true }).click();
  }
});

test("Editor 并排预览和同步滚动按钮使用相同的标题栏样式", async ({ page }) => {
  await setupIndependentEditor(page, { "guide.md": "# Guide\n\nPreview body." }, "guide.md");
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  const title = page.locator(".workbench-source-view:visible > .document-title-bar");
  const preview = title.getByRole("button", { name: "并排预览", exact: true });
  const sync = title.getByRole("button", { name: "同步滚动", exact: true });
  const render = title.getByRole("button", { name: "切换到 Markdown 渲染", exact: true });
  const more = title.getByRole("button", { name: "更多工具", exact: true });
  const source = page.locator(".cm-content:visible");
  const style = (button: Locator) => button.evaluate(element => {
    const buttonStyle = getComputedStyle(element);
    const iconStyle = getComputedStyle(element.querySelector("svg")!);
    return { width: buttonStyle.width, height: buttonStyle.height, border: buttonStyle.border,
      radius: buttonStyle.borderRadius, color: buttonStyle.color, background: buttonStyle.backgroundColor, icon: iconStyle.width };
  });
  await expect(source).not.toBeEditable();
  await expect(sync).toHaveCount(0);
  await page.mouse.move(0, 0);
  const inactive = await style(render);
  await expect.poll(() => style(preview)).toEqual(inactive);
  await preview.click();
  await page.mouse.move(0, 0);
  await expect(preview).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => style(preview)).toEqual(await style(more));
  expect((await style(preview)).background).not.toBe(inactive.background);
  await expect(sync).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => style(sync)).toEqual(await style(preview));
  await sync.press("Space");
  await expect(sync).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => style(sync)).toEqual(inactive);
  await preview.click();
  await expect(sync).toHaveCount(0);

  const settings = await openWorkbenchEditorSettings(page);
  await settings.getByRole("combobox", { name: "界面风格", exact: true }).selectOption("paper");
  await settings.getByRole("combobox", { name: "配色", exact: true }).selectOption("dark");
  await settings.getByRole("combobox", { name: "工具栏图标大小", exact: true }).selectOption("22");
  await settings.getByRole("button", { name: "关闭编辑器设置", exact: true }).click();
  await title.getByRole("button", { name: "允许编辑", exact: true }).click();
  await expect(source).toBeEditable();
  await page.mouse.move(0, 0);
  expect(await style(preview)).toEqual(await style(render));
  await expect(preview.locator("svg")).toHaveCSS("width", "22px");
  await preview.click();
  await page.mouse.move(0, 0);
  await expect.poll(() => style(preview)).toEqual(await style(more));
  await expect(sync).toHaveAttribute("aria-pressed", "false");
  await expect(sync.locator("svg")).toHaveCSS("width", "22px");
  await sync.press("Enter");
  await expect(sync).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => style(sync)).toEqual(await style(preview));
  await expect(page.locator(".markdown-preview-scroll:visible")).toContainText("Preview body.");
  await sync.press("Enter");
  await page.reload();
  await expect(sync).toHaveAttribute("aria-pressed", "false");
});

test("Cross Markdown 源码复用并排预览，实时更新且双向同步滚动", async ({ page }) => {
  const doc = ["# Split preview", "![Diagram](figure.svg)", ...Array.from({ length: 66 }, (_, index) =>
    `## Section ${index}\n\n${"Paragraph content for scroll synchronization. ".repeat(10)}`)].join("\n\n");
  await setupIndependentEditor(page, { "guide.md": doc }, "guide.md", { "figure.svg": markdownTestImage(31) });
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  const source = page.locator(".cm-content:visible");
  await expect(source).toHaveAttribute("contenteditable", "false");
  const toggle = page.getByRole("button", { name: "并排预览", exact: true });
  await toggle.click();
  const preview = page.locator(".markdown-preview-scroll:visible");
  await expect(preview.locator("h2")).toHaveCount(66);
  await expect(preview.getByRole("img", { name: "Diagram" })).toBeVisible();
  const left = (await page.locator(".markdown-split-source:visible").boundingBox())!;
  const right = (await preview.boundingBox())!;
  expect(left.x + left.width).toBeLessThanOrEqual(right.x + 1);
  await page.locator(".cm-scroller:visible").hover();
  await page.mouse.wheel(0, 900);
  await expect.poll(() => preview.evaluate(element => element.scrollTop)).toBeGreaterThan(100);
  const before = (await sourceInfo(source)).scrollTop;
  await preview.hover();
  await page.mouse.wheel(0, 1200);
  await expect.poll(async () => (await sourceInfo(source)).scrollTop).toBeGreaterThan(before + 150);
  const sync = page.getByRole("button", { name: "同步滚动", exact: true });
  await sync.click();
  await expect(sync).toHaveAttribute("aria-pressed", "false");
  const frozen = (await sourceInfo(source)).scrollTop;
  const previewTop = await preview.evaluate(element => element.scrollTop);
  await preview.hover();
  await page.mouse.wheel(0, 700);
  await expect.poll(() => preview.evaluate(element => element.scrollTop)).toBeGreaterThan(previewTop + 100);
  expect(Math.abs((await sourceInfo(source)).scrollTop - frozen)).toBeLessThan(2);

  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  const edited = `${doc}\n\n## Live update`;
  await replaceSource(source, edited);
  await expect(preview.getByRole("heading", { name: "Live update" })).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
  await page.setViewportSize({ width: 660, height: 760 });
  await expect(toggle).toHaveCount(0);
  await expect(sync).toHaveCount(0);
  await expect(preview).toHaveCount(0);
  expect((await sourceInfo(source)).value).toBe(edited);
});

test("长 Markdown 快速预览解析截断边界后的定义，并可打开完整文件", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("markdown-long-preview");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "guide.md"), [
    "# Preview start",
    "[Reference link][destination] and a note[^note].",
    ...Array.from({ length: 430 }, (_, index) => `Paragraph ${index}. ${"Content here. ".repeat(15)}`),
    "## Full document destination",
    "[destination]: guide.md#full-document-destination",
    "[^note]: Footnote definition beyond the quick preview boundary.",
  ].join("\n\n"));
  await page.goto("/cross.html");
  await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(root);
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("option", { name: /^guide.md/ }).click();
  await page.getByRole("button", { name: "快速预览", exact: true }).click();
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  await expect(preview.getByRole("link", { name: "Reference link" })).toHaveAttribute("href", "guide.md#full-document-destination");
  await expect(preview.getByText("Footnote definition beyond the quick preview boundary.")).toHaveCount(1);
  await expect(preview.getByRole("heading", { name: "Full document destination" })).toHaveCount(0);
  await preview.getByRole("button", { name: "打开完整 Markdown" }).click();
  const full = page.locator(".workbench-rendered-session:visible");
  await full.getByRole("button", { name: "搜索", exact: true }).click();
  await full.getByLabel("搜索正文", { exact: true }).fill("Full document destination");
  await expect(full.getByRole("heading", { name: "Full document destination" })).toBeInViewport();
});

test("Markdown 快速预览直接查找渲染正文并连续定位", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const walk = Document.prototype.createTreeWalker;
    Object.assign(window, { previewSearchWalks: 0 });
    Document.prototype.createTreeWalker = function (root, ...args) {
      if (root instanceof Element && root.matches(".markdown-preview-scroll .ProseMirror") && args[0] === NodeFilter.SHOW_TEXT) {
        (window as Window & { previewSearchWalks: number }).previewSearchWalks++;
      }
      return walk.call(this, root, ...args);
    };
  });
  const root = testInfo.outputPath("markdown-preview-find");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "guide.md"), [
    "# Search sample",
    "First needle **phrase**.",
    "---",
    "3. Ordered item preview",
    ...Array.from({ length: 40 }, () => "A paragraph between the matches. ".repeat(7)),
    "Second needle *phrase*.",
    "[Link label](only-in-url.md)",
  ].join("\n\n"));
  await page.goto("/cross.html");
  await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(root);
  await page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^guide.md/ }).click();
  await page.getByRole("button", { name: "快速预览", exact: true }).click();
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  await expect(preview.getByRole("heading", { name: "Search sample" })).toBeVisible();
  await captureBlockClipboard(page);
  await expectListBlockCopy(page, preview, "Ordered item preview", /^3\. Ordered item preview/, "pointer");
  await preview.getByRole("button", { name: "查找预览", exact: true }).click();
  const query = preview.getByRole("searchbox", { name: "查找预览文本" });
  await query.fill("needle phrase");
  const status = preview.getByRole("search").getByRole("status");
  await expect(status).toHaveText("1/2");
  await expect(preview.getByLabel("预览文本", { exact: true })).toHaveCount(0);
  await query.press("Enter");
  await expect(status).toHaveText("2/2");
  await expect(preview.getByText("Second needle")).toBeInViewport();
  await expect.poll(() => page.evaluate(() => {
    const match = CSS.highlights.get("workbench-preview-current");
    return match && Array.from(match, range => String(range));
  })).toEqual(["needle phrase"]);
  await query.fill("only-in-url");
  await expect(status).toHaveText("0/0");
  await query.fill("needle phrase");
  await expect(status).toHaveText("1/2");
  await query.fill("only-in-url");
  await expect(status).toHaveText("0/0");
  const walks = () => page.evaluate(() => (window as Window & { previewSearchWalks: number }).previewSearchWalks);
  expect(await walks()).toBe(1);
  // Rendered blocks may change after mount, including lazy diagrams.
  await preview.locator(".markdown-preview-scroll .ProseMirror").evaluate(root => {
    const late = root.ownerDocument.createElement("p");
    late.textContent = "only-in-url now appears in the rendered body";
    root.append(late);
  });
  await expect(status).toHaveText("1/1");
  expect(await walks()).toBe(2);
  await query.press("Escape");
  await expect(query).toHaveCount(0);
  await preview.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await preview.getByRole("button", { name: "查找预览", exact: true }).click();
  await expect(status).toHaveText("1/1");
});

test("Markdown 快速预览沿授权目录链接打开完整编辑器并定位章节", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("markdown-preview-links");
  await mkdir(join(root, "notes"), { recursive: true });
  await writeFile(join(root, "notes", "index.md"), "[越界](../../outside.md)\n\n[查看章节](../guide.md#目标章节)");
  await writeFile(join(root, "guide.md"), [
    "# Library",
    ...Array.from({ length: 45 }, (_, index) => `段落 ${index} ` + "用于验证跳转后的滚动位置。".repeat(6)),
    "## 目标章节",
    "Destination",
  ].join("\n\n"));
  await page.goto("/cross.html");
  await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(root);
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("option", { name: /^notes/ }).dblclick();
  await left.getByRole("option", { name: /^index.md/ }).click();
  await page.getByRole("button", { name: "快速预览", exact: true }).click();
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  await preview.getByRole("link", { name: "越界" }).click();
  await expect(preview.getByRole("status")).toContainText("授权");
  await preview.getByRole("link", { name: "查看章节" }).click();
  await expect(page.locator(".workbench-rendered-session:visible").getByRole("heading", { name: "目标章节" })).toBeInViewport();
});

test("Markdown 链接跨标签定位章节，保留未保存正文并支持后退前进", async ({ page }) => {
  const note = "practice/education/lesson.md";
  const intro = Array.from({ length: 70 }, (_, index) => `段落 ${index}。`).join("\n\n");
  await setupIndependentEditor(page, {
    [note]: "# 练习\n\n[核心库](../../IELTS_Core_Library.md#51-教育education)\n\n[越界](../../../other.md)\n\n原文",
    "IELTS_Core_Library.md": `# 核心库\n\n${intro}\n\n### 5.1 教育（Education）\n\n目标章节\n\n${intro}`,
  }, note);
  const rendered = page.locator(".ProseMirror:visible");
  await expect(rendered.getByRole("link", { name: "核心库" })).toBeVisible();
  await page.getByRole("link", { name: "越界", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("超出授权目录");
  await page.getByRole("button", { name: "关闭文档链接", exact: true }).click();
  await page.getByRole("button", { name: "点击设为可编辑" }).click();
  await rendered.getByText("原文", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("未保存");
  await page.getByRole("link", { name: "核心库", exact: true }).click();
  await expect(page.getByRole("tab", { name: "lesson.md" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("link", { name: "核心库", exact: true }).click({ modifiers: ["ControlOrMeta"] });
  await expect(page.getByRole("tab", { name: "IELTS_Core_Library.md" })).toHaveAttribute("aria-selected", "true");
  const heading = rendered.getByRole("heading", { name: /5.1 教育/ });
  await expect(heading).toBeInViewport();
  await page.getByRole("button", { name: "链接后退", exact: true }).click();
  await expect(rendered).toContainText("未保存");
  await page.getByRole("button", { name: "链接前进", exact: true }).click();
  await expect(heading).toBeInViewport();
  await page.getByRole("button", { name: "链接后退", exact: true }).click();
  await page.getByRole("link", { name: "核心库", exact: true }).click({ modifiers: ["ControlOrMeta"] });
  await expect(page.getByRole("tab", { name: "IELTS_Core_Library.md" })).toHaveCount(1);
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

test("Markdown 源码右键打开标题链接并检查断链", async ({ page }) => {
  const text = "# 前言\n\n[去目标](#目标)\n\n[遗失](missing.md)\n\n[错误锚点](#无此节)\n\n## 目标\n\n正文";
  await setupIndependentEditor(page, { "guide.md": text }, "guide.md");
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await page.locator(".cm-line:visible").filter({ hasText: "去目标" }).click({ button: "right", position: { x: 31, y: 8 } });
  await page.getByRole("menuitem", { name: "打开链接", exact: true }).click();
  await expect.poll(() => page.locator(".cm-content:visible").evaluate(element => {
    const selection = window.getSelection();
    return selection?.anchorNode?.parentElement?.closest(".cm-line")?.textContent
      ?? element.querySelector(".cm-activeLine")?.textContent;
  })).toContain("目标");
  await page.getByRole("button", { name: "检查文档链接", exact: true }).click();
  const report = page.getByRole("dialog", { name: "检查文档链接", exact: true });
  await expect(report).toContainText("发现 2 处链接问题");
  await expect(report).toContainText("missing.md");
  await expect(report).toContainText("找不到标题或锚点");
  await report.getByRole("button", { name: "关闭检查文档链接" }).click();
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await page.getByRole("button", { name: "检查文档链接", exact: true }).click();
  await report.getByRole("button", { name: "修复第 5 行链接" }).click();
  await report.getByRole("textbox", { name: "新链接路径" }).fill("#目标");
  await report.getByRole("button", { name: "确认替换链接" }).click();
  await expect(report).toHaveCount(0);
  await expect.poll(async () => (await sourceInfo(page.locator(".cm-content:visible"))).value).toContain("[遗失](#目标)");
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);

});

for (const platform of ["MacIntel", "Linux x86_64"]) test(`Editor 保存和关闭只由活动标签响应且不截获组合输入 ${platform}`, async ({ page }) => {
  await page.addInitScript(value => Object.defineProperty(navigator, "platform", { value }), platform);
  await setupIndependentEditor(page, { "alpha.c": "first", "beta.c": "second" });
  const edit = async (text: string) => {
    await page.getByRole("button", { name: "允许编辑", exact: true }).click();
    await replaceSource(page.locator(".cm-content:visible"), text);
    await expect(page.getByRole("button", { name: "保存文件", exact: true })).toBeEnabled();
  };
  await edit("changed first");
  await page.getByRole("tab", { name: /beta.c/ }).click();
  await edit("changed second");
  const press = (key: string, code: string, flags: { ime?: boolean; composing?: boolean; repeat?: boolean } = {}) =>
    page.evaluate(({ key, code, flags }) => {
      const event = new KeyboardEvent("keydown", {
        key, code, metaKey: navigator.platform === "MacIntel", ctrlKey: navigator.platform !== "MacIntel",
        cancelable: true, bubbles: true,
        isComposing: flags.composing, repeat: flags.repeat,
      });
      if (flags.ime) Object.defineProperty(event, "keyCode", { value: 229 });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }, { key, code, flags });
  const writes = () => page.evaluate(() => (window as any).__editorFixture.writes as string[]);
  expect(await press("s", "KeyS", { composing: true })).toBe(false);
  expect(await press("w", "KeyW", { ime: true })).toBe(false);
  expect(await press("s", "KeyS", { ime: true })).toBe(false);
  expect(await press("s", "KeyS", { repeat: true })).toBe(true);
  expect(await press("w", "KeyW", { repeat: true })).toBe(true);
  expect(await press("q", "KeyS")).toBe(false);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await writes()).toEqual([]);
  expect(await press("ы", "KeyS")).toBe(true);
  await expect.poll(writes).toEqual(["beta.c"]);
  await expect(page.getByRole("button", { name: "保存文件", exact: true })).toBeDisabled();
  expect(await press("s", "KeyS")).toBe(true);
  expect(await press("ц", "KeyW")).toBe(true);
  await expect(page.getByRole("tab", { name: /beta.c/ })).toHaveCount(0);
  await expect(page.locator(".cm-content:visible")).toHaveText("changed first");
  await expect(page.getByRole("button", { name: "保存文件", exact: true })).toBeEnabled();
  expect(await writes()).toEqual(["beta.c"]);
});

test("独立编辑器保留多标签正文与撤销，保存只作用于活动文档，关闭可取消并逐项确认", async ({ page }) => {
  await setupIndependentEditor(page);
  const files = page.getByRole("button", { name: "切换编辑文件", exact: true });
  const fileMenu = page.getByRole("dialog", { name: "切换编辑文件", exact: true });
  const selectFile = async (name: string) => {
    await files.click(); await fileMenu.getByRole("button", { name, exact: true }).click();
  };
  const editor = page.locator(".cm-content[contenteditable=true]");
  await files.click(); await expect(fileMenu.locator("[data-command]")).toHaveCount(2); await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await editor.click(); await page.keyboard.press("ControlOrMeta+End"); await page.keyboard.type("// changed");
  await editor.evaluate(element => { element.setAttribute("data-retained-check", "alpha-instance"); });
  await selectFile("beta.c");
  await expect(page.locator(".cm-content")).toContainText("int beta");
  await selectFile("alpha.c");
  await expect(editor).toContainText("// changed");
  await expect(editor).toHaveAttribute("data-retained-check", "alpha-instance");
  await expect(editor).toBeFocused();
  await editor.click(); await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).not.toContainText("// changed");
  await page.keyboard.press("ControlOrMeta+End"); await page.keyboard.type("// saved");
  await page.keyboard.press("ControlOrMeta+s");
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.writes)).toEqual(["alpha.c"]);
  await page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    fixture.state.files[0].file.location = { from: 4, to: 9, revision: fixture.sources["alpha.c"] };
    fixture.state.files[0].openRevision = 1; fixture.state.revision++;
    (window as any).__editorEmit("workbench:editor-changed");
  });
  await expect.poll(async () => { const value = await sourceInfo(editor); return [value.selectionStart, value.selectionEnd]; }).toEqual([4, 9]);
  await selectFile("beta.c");
  await selectFile("alpha.c");
  await expect.poll(async () => { const value = await sourceInfo(editor); return [value.selectionStart, value.selectionEnd]; }).toEqual([4, 9]);
  await page.evaluate(() => (window as any).__editorEmit("workbench:confirm-quit"));
  await expect(page.locator(".workbench-quit-card")).toContainText("再次按下");
  await page.evaluate(() => (window as any).__editorEmit("workbench:confirm-quit"));
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.quit)).toBe(1);
  await expect(page.locator(".workbench-quit-card")).toHaveCount(0);
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End"); await page.keyboard.type("// pending");
  await page.evaluate(() => (window as any).__editorClose());
  const leave = page.getByRole("dialog", { name: "未保存的文件编辑" });
  await expect(leave).toBeVisible();
  await expect(page.locator(".cm-content:visible")).toHaveAttribute("contenteditable", "false");
  await leave.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.locator(".cm-content:visible")).toHaveAttribute("contenteditable", "true");
  await files.click(); await expect(fileMenu.locator("[data-command]")).toHaveCount(2); await page.keyboard.press("Escape");
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.state.closing)).toBeNull();
  await page.evaluate(() => (window as any).__editorClose());
  await expect(leave).toBeVisible(); await leave.getByRole("button", { name: "保留草稿后继续", exact: true }).click();
  await expect(page.getByRole("region", { name: "文件源码工作区", exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.finished.filter((value: any) => !value.cancelled).length)).toBe(1);
});

test("桌面浏览入口委派独立编辑器，创建失败保留原列表与选择", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    let next = 1;
    const callbacks = new Map<number, (event: unknown) => void>();
    const handlers = new Map<string, number>();
    (window as any).__presence = (value: unknown) => callbacks.get(handlers.get("workbench:editor-presence")!)?.({ event: "workbench:editor-presence", id: 1, payload: value });
    Object.assign(window, { __openEditorCalls: [] as unknown[], __failEditor: false });
    (window as any).__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback(callback: (event: unknown) => void) { const id = next++; callbacks.set(id, callback); return id; }, unregisterCallback() {},
      async invoke(command: string, args: any) {
        if (command === "plugin:event|listen") { handlers.set(args.event, args.handler); return next++; }
        if (command === "plugin:window|is_focused") return true;
        if (command === "workbench_set_browser_menu") {
          (window as any).__switchWindowEnabled = args.states.find((state: { id: string; enabled: boolean }) => state.id === "workbench.switch-window")?.enabled;
          return;
        }
        if (command === "workbench_window_role") return "browser";
        if (command === "workbench_editor_presence") return { present: false, revision: 0 };
        if (command === "local_files_roots") return [{ id: "root", name: "Root" }];
        if (command === "local_files_list") return { nodes: [{ id: "alpha.c", name: "alpha.c", directory: false, size: 5 }, { id: "beta.c", name: "beta.c", directory: false, size: 5 }, { id: "folder", name: "folder", directory: true }, { id: "picture.png", name: "picture.png", directory: false, size: 5 }], next: null };
        if (command === "local_files_stat") return { size: 5, modifiedMs: 1 };
        if (command === "local_files_display_path") return `/root/${args.node}`;
        if (command === "workbench_open_in_new_editor") { (window as any).__newEditorFile = args; if ((window as any).__failEditor) throw new Error("new window failed"); return; }
        if (command === "workbench_open_editor") { (window as any).__openEditorCalls.push(args); if ((window as any).__failEditor) throw new Error("editor creation failed"); }
        return next++;
      },
    };
  });
  await page.goto("/cross.html");
  const browser = page.getByRole("region", { name: "双栏文件浏览", exact: true });
  const left = browser.getByRole("region", { name: "左侧目录", exact: true });
  const item = left.getByRole("option", { name: /alpha.c/ });
  const primary = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta" : "Control");
  const newWindow = page.getByRole("menuitem", {name: "在新编辑器窗口打开", exact: true});
  for (const name of [/folder/, /picture\.png/]) {
    await left.getByRole("option", {name}).click({button:"right"});
    await expect(page.getByRole("menuitem",{name:"打开", exact:true})).toBeVisible();
    await expect(newWindow).toHaveCount(0);
    await page.keyboard.press("Escape");
  }
  await item.click({ button: "right" });
  await newWindow.click();
  await expect.poll(() => page.evaluate(() => (window as any).__newEditorFile)).toEqual({rootId:"root",node:"alpha.c"});
  await expect(item).toHaveAttribute("aria-selected", "true");
  await expect(browser).toBeVisible();
  await item.dblclick({ modifiers: [primary] });
  await expect.poll(() => page.evaluate(() => (window as any).__openEditorCalls.length)).toBe(1);
  await expect(browser).toBeVisible(); await expect(page.locator(".cm-content")).toHaveCount(0);
  const rename = browser.getByRole("button", { name: "重命名", exact: true });
  const switchWindowEnabled = () => page.evaluate(() => (window as any).__switchWindowEnabled);
  await expect(rename).toBeEnabled();
  await expect.poll(switchWindowEnabled).toBe(false);
  await page.evaluate(() => (window as any).__presence({ present: true, revision: 2 }));
  await expect(rename).toBeEnabled();
  await expect.poll(switchWindowEnabled).toBe(true);
  await page.evaluate(() => (window as any).__presence({ present: false, revision: 1 }));
  await expect(rename).toBeEnabled();
  await expect.poll(switchWindowEnabled).toBe(true);
  await page.evaluate(() => (window as any).__presence({ present: false, revision: 3 }));
  await expect(rename).toBeEnabled();
  await expect.poll(switchWindowEnabled).toBe(false);
  await page.evaluate(() => { (window as any).__failEditor = true; });
  await item.dblclick({ modifiers: [primary] });
  await expect(browser.getByRole("alert")).toContainText("editor creation failed");
  await expect(item).toHaveAttribute("aria-selected", "true");
  await expect(browser).toBeVisible();
  await page.evaluate(() => { (window as any).__failEditor = false; (window as any).__openEditorCalls = []; });
  await item.click();
  for (const name of ["beta.c", "folder", "picture.png"]) await left.getByRole("option", { name: new RegExp(name.replace(".", "\\.")) }).click({ modifiers: [primary] });
  const second = left.getByRole("option", { name: /beta.c/ });
  await second.click({ button: "right" });
  await expect(newWindow).toHaveCount(0);
  await page.getByRole("menuitem", { name: "使用内置编辑器打开所选文件（2）", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__openEditorCalls.map((call: any) => call.node))).toEqual(["alpha.c", "beta.c"]);
  await expect(left.locator(".file-browser-row[aria-selected=true]")).toHaveCount(4);
  await page.evaluate(() => { (window as any).__failEditor = true; (window as any).__openEditorCalls = []; });
  await second.click({ button: "right" });
  await page.getByRole("menuitem", { name: "使用内置编辑器打开所选文件（2）", exact: true }).click();
  await expect(page.getByText(/已打开 0\/2 个文件/)).toBeVisible();
  expect(await page.evaluate(() => (window as any).__openEditorCalls.length)).toBe(1);
});

test.describe("独立编辑器单标题与边缘滚动条", () => {
  test("源码和渲染共用一行标题，右侧设置、浏览、关闭对齐且正文靠近边缘显示滚动条、侧栏悬停显示滚动条", async ({ page }) => {
    await setupIndependentEditor(page, {
      "alpha.c": "int common;\n" + Array.from({ length: 220 }, (_, index) => `int variable_${index} = common;`).join("\n"),
      "guide.md": Array.from({ length: 60 }, (_, index) => `## Section ${index}\n\n` + "Paragraph content. ".repeat(25) + "\n\n").join(""),
    });
    await expect(page.locator("html")).toHaveAttribute("data-edge-scrollbars", "");
    await expect(page.getByRole("tablist", { name: "编辑文件标签" })).toBeVisible();
    const row = page.locator(".document-title-bar:visible");
    const checkRow = async () => {
      await expect(row).toHaveCount(1);
      await row.locator(".document-title-preview > .note-title").click();
      await expect(page.locator(".document-title-tooltip")).toHaveCount(0);
      await expect(row.getByRole("button", { name: "查看完整标题", exact: true })).toHaveCount(0);
      const labels = ["编辑器设置", "在文件浏览中显示", "关闭当前文件"];
      const bounds = await Promise.all(labels.map(label => page.getByRole("button", { name: label, exact: true }).boundingBox()));
      expect(bounds.every(Boolean)).toBe(true);
      expect(bounds[0]!.x + bounds[0]!.width).toBeLessThanOrEqual(bounds[1]!.x);
      expect(bounds[1]!.x + bounds[1]!.width).toBeLessThanOrEqual(bounds[2]!.x);
      expect(Math.max(...bounds.map(value => value!.y)) - Math.min(...bounds.map(value => value!.y))).toBeLessThan(1);
      expect(page.viewportSize()!.width - bounds[2]!.x - bounds[2]!.width).toBeCloseTo(8, 0);
      const heading = await row.boundingBox(); const tabs = await page.getByRole("tablist", { name: "编辑文件标签" }).boundingBox(); expect(Math.abs(heading!.y - tabs!.y - tabs!.height)).toBeLessThan(2);
    };
    const checkScrollbar = async (scroller: Locator, onHover = false) => {
      await expect(scroller).toBeVisible();
      await expect.poll(() => scroller.evaluate(element => element.scrollHeight > element.clientHeight + 1)).toBe(true);
      const rect = (await scroller.boundingBox())!;
      const viewport = () => scroller.evaluate(element => ({ width: element.clientWidth, height: element.clientHeight, top: element.scrollTop }));
      const thumb = () => scroller.evaluate(element => getComputedStyle(element).getPropertyValue("--edge-scrollbar-thumb").trim());
      const before = await viewport();
      if (!onHover) {
        await page.mouse.move(rect.x + Math.min(50, rect.width / 2), rect.y + rect.height / 2);
        await expect(scroller).not.toHaveAttribute("data-scrollbar-visible");
        await expect.poll(thumb).toBe("transparent");
        const rtl = await scroller.evaluate(element => getComputedStyle(element).direction === "rtl");
        await page.mouse.move(rtl ? rect.x + 10 : rect.x + rect.width - 10, rect.y + rect.height / 2);
        await expect(scroller).toHaveAttribute("data-scrollbar-visible", "");
      } else {
        await page.mouse.move(rect.x + Math.min(50, rect.width / 2), rect.y + rect.height / 2);
      }
      await expect.poll(thumb).not.toBe("transparent");
      expect(await viewport()).toEqual(before);
    };
    const choosePalette = async (name: string) => {
      const settings = await openWorkbenchEditorSettings(page);
      await selectWorkbenchPalette(settings, name);
      await settings.getByRole("button", { name: "关闭编辑器设置", exact: true }).click();
    };
    await expect(page.locator(".cm-content")).toContainText("int common");
    for (const palette of ["柔和浅色", "柔和深色", "清雅", "物哀"]) { await choosePalette(palette); await checkRow(); await checkScrollbar(page.locator(".cm-scroller")); }
    const checkPanelHeader = async (preview: boolean) => {
      const header = page.locator(preview
        ? '[data-document-preview]:visible > :is(.document-outline-header, .document-bookmark-header)'
        : ':is(.document-panel-slot, .document-panel-matches-slot) :is(.document-outline-header, .document-bookmark-header):visible').first();
      await expect(header).toBeVisible();
      const style = await header.evaluate(element => {
        const css = getComputedStyle(element);
        return { background: css.backgroundColor, size: css.backgroundSize, image: css.backgroundImage, border: css.borderBottomColor };
      });
      if (preview) {
        expect(style.background).not.toBe("rgba(0, 0, 0, 0)");
        const bodyColor = await header.evaluate(element => getComputedStyle(element.parentElement!).backgroundColor);
        expect(style.background).not.toBe(bodyColor);
      } else {
        expect(style.size).toBe("calc(100% - 24px) 1px");
        expect(style.image).toContain("linear-gradient");
        expect(style.border).toBe("rgba(0, 0, 0, 0)");
      }
    };
    await page.getByRole("button", { name: "源码符号", exact: true }).hover();
    for (const palette of ["柔和浅色", "柔和深色", "清雅", "物哀"]) {
      await choosePalette(palette);
      await page.getByRole("button", { name: "源码符号", exact: true }).hover();
      await checkPanelHeader(true);
    }
    await page.getByRole("button", { name: "源码符号", exact: true }).click();
    await checkPanelHeader(false);
    await checkScrollbar(page.locator(".document-outline-list:visible"), true);
    await page.getByRole("button", { name: "书签", exact: true }).hover();
    await checkPanelHeader(true);
    await page.getByRole("button", { name: "书签", exact: true }).click();
    await checkPanelHeader(false);
    const area = page.locator(".cm-content"); await sourceInfo(area);
    const point = await area.evaluate(element => (window as any).sourceCM.EditorView.findFromDOM(element).coordsAtPos(5));
    const primary = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta" : "Control");
    await page.keyboard.down(primary); await page.mouse.click(point.left + 1, (point.top + point.bottom) / 2); await page.keyboard.up(primary);
    await checkPanelHeader(false);
    await checkScrollbar(page.locator(".document-source-matches-list:visible"), true);
    await page.getByRole("button", { name: "切换编辑文件", exact: true }).click();
    await page.getByRole("dialog", { name: "切换编辑文件" }).getByRole("button", { name: "guide.md", exact: true }).click();
    await expect(page.getByRole("heading", { name: /Section 0$/ })).toBeVisible();
    for (const palette of ["柔和浅色", "柔和深色", "清雅", "物哀"]) { await choosePalette(palette); await checkRow(); await checkScrollbar(page.locator(".note-editor-scroll:visible")); }
    const outlineButton = page.getByRole("button", { name: "文档目录", exact: true });
    await outlineButton.hover();
    await checkPanelHeader(true);
    await checkScrollbar(page.locator(".document-outline-list:visible"), true);
    await page.screenshot({ path: ".local-tools/artifacts/workbench-single-heading.png" });
    await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
    await expect(page.locator(".cm-content")).toContainText("Section 0"); await checkRow();
    for (const palette of ["柔和浅色", "柔和深色", "清雅", "物哀"]) {
      await choosePalette(palette);
      for (const name of ["软换行", "语法高亮", "源码微渲染"]) {
        const toggle = page.getByRole("button", { name, exact: true });
        if (await toggle.getAttribute("aria-pressed") === "true") await toggle.click();
        await expect(toggle).toHaveAttribute("aria-pressed", "false");
        await page.mouse.move(400, 300);
        const off = await toggle.evaluate(element => getComputedStyle(element).backgroundColor);
        await toggle.click();
        await expect(toggle).toHaveAttribute("aria-pressed", "true");
        await page.mouse.move(400, 300);
        const on = await toggle.evaluate(element => getComputedStyle(element).backgroundColor);
        expect(on).not.toBe(off);
      }
    }
    const outline = page.getByRole("button", { name: "目录", exact: true });
    const dock = page.getByRole("complementary", { name: "固定阅读面板" });
    if (await outline.getAttribute("aria-pressed") !== "true") await outline.click();
    await dragDockPanel(page, page.getByRole("button", { name: "书签", exact: true }), dock.locator('[data-dock-target="outline"]'), "tab");
    await expect(dock.getByRole("tab", { name: "书签", exact: true })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
    await expect(dock.getByRole("tab", { name: "书签", exact: true })).toHaveAttribute("aria-selected", "true");
    await page.reload();
    await expect(dock.getByRole("tab", { name: "书签", exact: true })).toHaveAttribute("aria-selected", "true");

  });
});

test("空栏可从目录工具和 View 打开列表设置，刷新仍需目录", async ({ page }) => {
  await page.goto("/cross.html");
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  await right.getByRole("button", { name: "目录工具", exact: true }).click();
  const menu = page.getByRole("menu", { name: "目录工具", exact: true });
  await expect(menu.getByRole("menuitem", { name: "刷新目录", exact: true })).toBeDisabled();
  await menu.getByRole("menuitem", { name: "文件列表展示", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "文件列表展示", exact: true });
  await settings.getByLabel("使用统一默认设置").uncheck();
  await settings.getByLabel("列表字号").fill("17");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "View", exact: true }).click();
  await page.getByRole("menuitem", { name: "File List Settings…", exact: true }).click();
  await expect(settings.getByLabel("列表字号")).toHaveValue("17");
});

test("列表展示默认值与左右栏覆盖独立持久化，调整行高不重置排序和列宽", async ({ page }) => {
  await page.goto("/cross.html");
  await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  await expect(left.locator(".file-browser-row").first()).toBeVisible();
  await left.getByRole("button", { name: "按大小排序", exact: true }).click();
  const widths = await page.evaluate(() => localStorage.getItem("cross:nr:file-browser-columns:0"));
  await directoryTool(left, "文件列表展示");
  const settings = page.getByRole("dialog", { name: "文件列表展示", exact: true });
  await settings.getByLabel("列表字体").selectOption("mono");
  await settings.getByLabel("列表字号").fill("16");
  await settings.getByLabel("列表行高").fill("40");
  await settings.getByLabel("列表日期格式").selectOption("date");
  await settings.getByLabel("类型", { exact: true }).uncheck();
  await settings.getByLabel("大小", { exact: true }).uncheck();
  await page.keyboard.press("Escape");
  for (const pane of [left, right]) {
    await expect(pane.getByRole("button", { name: "按类型排序", exact: true })).toHaveCount(0);
    await expect(pane.getByRole("button", { name: "按大小排序", exact: true })).toHaveCount(0);
  }
  const row = left.locator(".file-browser-row").first();
  await expect(row).toHaveCSS("font-family", /monospace/);
  await expect(row).toHaveCSS("height", "40px"); await expect(row).toHaveCSS("font-size", "16px");
  await expect(row.locator('[data-browser-column="modified"]')).toHaveText(/\d{4}-\d{2}-\d{2}|—/);
  await directoryTool(right, "文件列表展示");
  await settings.getByLabel("使用统一默认设置").uncheck();
  await settings.getByLabel("列表字体").selectOption("serif");
  await settings.getByLabel("列表字号").fill("14");
  await settings.getByLabel("大小", { exact: true }).check();
  await page.keyboard.press("Escape");
  await expect(right.getByRole("button", { name: "按大小排序", exact: true })).toBeVisible();
  await expect(left.getByRole("button", { name: "按大小排序", exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("cross:nr:file-browser-columns:0"))).toBe(widths);
  await page.reload();
  await directoryTool(left, "文件列表展示");
  await expect(settings.getByLabel("列表字号")).toHaveValue("16");
  await settings.getByLabel("大小", { exact: true }).check();
  await page.keyboard.press("Escape");
  await expect(left.getByRole("button", { name: "按大小排序", exact: true })).toHaveAttribute("aria-pressed", "true");
  await directoryTool(right, "文件列表展示");
  await expect(settings.getByLabel("列表字体")).toHaveValue("serif");
  await expect(settings.getByLabel("列表字号")).toHaveValue("14");
  await settings.getByLabel("使用统一默认设置").check();
  await expect(settings.getByLabel("列表字体")).toHaveValue("mono");
  await expect(settings.getByLabel("列表字号")).toHaveValue("16");
});

test("重名冲突并排显示来源目标，保留双方适用于本任务后续冲突且不覆盖目标", async ({ page }) => {
  await page.addInitScript(() => {
    let id = 1;
    const writes: string[] = [];
    (window as any).__conflictWrites = writes;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return id++; }, unregisterCallback() {},
      async invoke(command: string, args: any = {}) {
        if (command === "plugin:event|listen") return id++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [{ id: "source", name: "Source" }, { id: "target", name: "Target" }];
        if (command === "local_files_display_path") return `/${args.rootId}/${args.node ?? ""}`;
        if (command === "local_files_stat" || command === "local_files_properties") return { size: args.rootId === "source" ? 10 : 20, modifiedMs: args.rootId === "source" ? 1000 : 2000 };
        if (command === "local_files_list") return { nodes: ["a.c", "b.c"].map(name => ({ id: name, name, directory: false, size: 10, modifiedMs: 1000 })), next: null };
        if (command === "local_files_transfer") {
          if (["a.c", "a (2).c", "b.c"].includes(args.name)) throw new Error("TARGET_EXISTS");
          writes.push(args.name); return args.name;
        }
        return;
      },
    };
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await chooseGrantedRoot(page.getByRole("region", { name: "右侧目录", exact: true }), "Target");
  await left.getByRole("option", { name: /^a.c/ }).click();
  await left.getByRole("option", { name: /^b.c/ }).click({ modifiers: ["ControlOrMeta"] });
  await page.getByRole("button", { name: "复制到另一栏", exact: true }).click();
  await page.getByRole("dialog", { name: "复制到另一栏", exact: true }).getByRole("button", { name: "确认", exact: true }).click();
  const conflict = page.locator(".file-browser-conflict");
  await expect(conflict).toContainText("10 bytes"); await expect(conflict).toContainText("20 bytes");
  await expect(conflict.locator("section")).toHaveCount(2);
  await expect(conflict.getByRole("button", { name: "按新名称重试", exact: true })).toBeDisabled();
  await conflict.getByLabel("应用到本任务的后续同名冲突").check();
  await conflict.getByRole("button", { name: "保留双方", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__conflictWrites)).toEqual(["a (3).c", "b (2).c"]);
  await expect(conflict).toHaveCount(0);
  await expect(page.locator(".file-browser-job")).toContainText("成功 2 项");
});

for (const platform of ["MacIntel", "Win32"]) test(`重名替换逐项确认，取消不写入并在结果中显示旧版备份 ${platform}`, async ({ page }) => {
  const review = {
    source: { identity: "1:2", digest: "a".repeat(64), size: 12, modifiedMs: 1000 },
    target: { identity: "1:3", digest: "b".repeat(64), size: 22, modifiedMs: 2000 },
  };
  await page.addInitScript(({ review, platform }) => {
    Object.defineProperty(navigator, "platform", { value: platform });
    let id = 1;
    const replacements: unknown[] = [];
    Object.assign(window, {
      __replacementCalls: replacements,
      __TAURI_INTERNALS__: {
        transformCallback() { return id++; }, unregisterCallback() {},
        async invoke(command: string, args: Record<string, unknown> = {}) {
          if (command === "plugin:event|listen") return id++;
          if (command === "local_files_roots") return [{ id: "source", name: "Source" }, { id: "target", name: "Target" }];
          if (command === "local_files_list") return { nodes: ["a.c", "b.c"].map(name => ({ id: name, name, directory: false, size: 10, modifiedMs: 1000 })), next: null };
          if (command === "local_files_display_path") return `/${args.rootId}/${args.node ?? ""}`;
          if (command === "local_files_stat" || command === "local_files_properties") return { size: 10, modifiedMs: 1000 };
          if (command === "local_files_transfer") throw new Error("TARGET_EXISTS");
          if (command === "workbench_preview_replacement") return review;
          if (command === "workbench_replace_file") {
            replacements.push(args);
            return { backupPath: "/target/.nine-rings-replaced-example/previous" };
          }
        },
      },
    });
  }, { review, platform });
  const calls = () => page.evaluate(() => (window as Window & { __replacementCalls?: unknown[] }).__replacementCalls);
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await chooseGrantedRoot(page.getByRole("region", { name: "右侧目录", exact: true }), "Target");
  const first = left.getByRole("option", { name: /^a.c/ });
  const second = left.getByRole("option", { name: /^b.c/ });
  await first.click();
  // Meta permits multiselect in Cross on both emulated platforms.
  await second.click({ modifiers: ["Meta"] });
  await expect(first).toHaveAttribute("aria-selected", "true");
  await expect(second).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "复制到另一栏", exact: true }).click();
  await page.getByRole("dialog", { name: "复制到另一栏", exact: true }).getByRole("button", { name: "确认", exact: true }).click();
  const conflict = page.locator(".file-browser-conflict");
  const inspect = conflict.getByRole("button", { name: "检查能否替换" });
  await inspect.click();
  const confirmation = conflict.getByRole("region", { name: "替换确认" });
  await expect(confirmation).toContainText("22 bytes");
  await confirmation.getByRole("button", { name: "取消替换" }).click();
  await expect(confirmation).toHaveCount(0);
  expect(await calls()).toEqual([]);
  await conflict.getByLabel("应用到本任务的后续同名冲突").check();
  await inspect.click();
  await confirmation.getByRole("button", { name: "确认替换并保留备份" }).click();
  await expect(conflict).toContainText("b.c");
  await expect(confirmation).toHaveCount(0);
  expect(await calls()).toEqual([{ paths: { rootId: "source", node: "a.c", targetRootId: "target", targetNode: "a.c" }, expected: review }]);
  await conflict.getByRole("button", { name: "跳过此项" }).click();
  await expect(page.locator(".file-browser-job")).toContainText("成功 1 项");
  await expect(page.locator(".file-browser-job")).toContainText("/target/.nine-rings-replaced-example/previous");
});

test("长列表调整行高保持顶部条目、选择和键盘导航一致", async ({ page }) => {
  await page.addInitScript(() => {
    let id = 1;
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback() { return id++; }, unregisterCallback() {},
      async invoke(command: string, args: any = {}) {
        if (command === "plugin:event|listen") return id++;
        if (["plugin:event|unlisten", "workbench_ready", "workbench_set_view_menu"].includes(command)) return;
        if (command === "local_files_roots") return [{ id: "root", name: "Root" }];
        if (command === "local_files_display_path") return `/root/${args.node ?? ""}`;
        if (command === "local_files_stat") return { size: 1, modifiedMs: 1 };
        if (command === "local_files_list") return { nodes: Array.from({ length: 160 }, (_, index) => ({ id: `item-${String(index).padStart(3, "0")}.c`, name: `item-${String(index).padStart(3, "0")}.c`, directory: false, size: 1, modifiedMs: 1 })), next: null };
        return;
      },
    };
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const list = left.getByRole("listbox", { name: "文件列表", exact: true });
  await expect(left.getByRole("option", { name: /^item-000.c/ })).toBeVisible();
  await list.evaluate(element => { element.scrollTop = 80 * 32; element.dispatchEvent(new Event("scroll")); });
  await left.getByRole("option", { name: /^item-085.c/ }).click();
  await directoryTool(left, "文件列表展示");
  await page.getByRole("dialog", { name: "文件列表展示", exact: true }).getByLabel("列表行高").fill("40");
  await page.keyboard.press("Escape");
  await expect.poll(() => list.evaluate(element => Math.floor(element.scrollTop / 40))).toBe(80);
  await expect(left.getByRole("option", { name: /^item-085.c/ })).toHaveAttribute("aria-selected", "true");
  await list.focus(); await page.keyboard.press("ArrowDown");
  await expect(left.getByRole("option", { name: /^item-086.c/ })).toHaveAttribute("aria-selected", "true");
});

for (const independent of [false, true]) for (const styled of [false, true]) test(`Markdown 粘贴保留中文粗体语义与源码原文，独立窗口=${independent}，样式包装=${styled}`, async ({ page }) => {
  const text = "这句话非常自然，属于英语中常见的**成本—收益（Cost–Benefit）**表达方式。它不仅适用于公共交通，也适用于软件开发、技术研发、基础设施建设等场景。";
  if (independent) {
    await setupIndependentEditor(page, { "alpha.c": "int alpha;", "guide.md": "Start\n" });
    await page.getByRole("button", { name: "切换编辑文件", exact: true }).click();
    await page.getByRole("button", { name: "guide.md", exact: true }).click();
  } else {
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
    const left = page.getByRole("region", { name: "左侧目录", exact: true });
    await left.getByRole("option", { name: /^sub/ }).dblclick();
    await left.getByRole("option", { name: /^guide.md/ }).dblclick();
  }
  const rendered = page.locator(".ProseMirror:visible");
  await expect(rendered).toContainText(independent ? "Start" : "Guide");
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expect(rendered).toBeFocused();
  await expect(rendered).toHaveAttribute("contenteditable", "true");
  expect(await rendered.evaluate(element => getComputedStyle(element).caretColor)).not.toBe("transparent");
  await page.keyboard.press("ControlOrMeta+A");
  await pasteEditorText(rendered, text, styled ? '<p><span style="font-size:16px; white-space:pre-wrap; color:rgb(40,40,40)">' + text + '</span></p>' : undefined);
  await expect(rendered.locator("strong")).toHaveText("成本—收益（Cost–Benefit）");
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  const source = page.locator(".cm-content:visible");
  await expect(source).toContainText("**成本—收益（Cost–Benefit）**");
  expect(await source.innerText()).not.toContain("\\*");
  await source.click(); await page.keyboard.press("ControlOrMeta+A");
  await pasteEditorText(source, text, "<p>" + text + "</p>");
  await expect(source).toHaveText(text);
});

test("源码解锁编辑后恢复焦点与原光标位置，点击正文即时更新行列", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int first;\nint second;\nint third;\n" });
  const source = page.locator(".cm-content:visible");
  await expect(source).toHaveAttribute("aria-readonly", "true");
  await source.locator(".cm-line").nth(2).click();
  const position = (await sourceInfo(source)).selectionStart;
  await expect(page.locator(".markdown-source-status:visible .editor-status-position")).toContainText("Ln 3");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await expect(source).toBeFocused();
  await expect(source).toHaveAttribute("aria-readonly", "false");
  expect((await sourceInfo(source)).selectionStart).toBe(position);
  await expect(page.locator(".cm-editor:visible")).toHaveClass(/cm-focused/);
  await expect(page.locator(".cm-editor:visible .cm-cursor").first()).toBeVisible();
  await source.locator(".cm-line").nth(1).click();
  await expect(page.locator(".markdown-source-status:visible .editor-status-position")).toContainText("Ln 2");
  await page.getByRole("button", { name: "设为只读", exact: true }).click();
  await expect(source).toHaveAttribute("aria-readonly", "true");
});

 test("EPUB 磁盘预览共享章节解析，目录切换、字号和重开恢复且不运行书中脚本", async ({ page }) => {
  const { createEpubResourceFixture } = await import("../helpers/reader-fixtures");
  const folder = await mkdtemp(join(tmpdir(), "nr-preview-epub-"));
  try {
    await writeFile(join(folder, "sample.epub"), createEpubResourceFixture());
    await writeFile(join(folder, "broken.epub"), "not a ZIP");
    const externalRequests: string[] = [];
    await page.route("https://reader-test.invalid/**", route => {
      externalRequests.push(route.request().url());
      return route.abort();
    });
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
    const left = page.getByRole("region", { name: "左侧目录", exact: true });
    await left.getByRole("option", { name: /^sample.epub/ }).click();
    await page.getByRole("button", { name: "快速预览", exact: true }).click();
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    const frame = preview.frameLocator('iframe[title="EPUB 内容"]');
    await expect(frame.getByRole("heading", { name: "第一章", exact: true })).toBeVisible();
    await expect(frame.owner()).toHaveAttribute("sandbox", "allow-scripts");
    expect(await frame.locator("html").evaluate(() => {
      try { void window.parent.document; return false; }
      catch (error) { return self.origin === "null" && (error as DOMException).name === "SecurityError"; }
    })).toBe(true);
    await expectOfflineEpubResources(frame);
    expect(externalRequests).toEqual([]);
    expect(await page.evaluate(() => document.body.dataset.epubUnsafe)).toBeUndefined();
    await preview.getByRole("button", { name: "EPUB 下一章", exact: true }).click();
    await expect(frame.getByRole("heading", { name: "第二章", exact: true })).toBeVisible();
    await openPreviewReaderPanel(preview, "EPUB", "阅读设置");
    await preview.getByRole("combobox", { name: "EPUB 字号", exact: true }).selectOption("150");
    await expect(frame.getByRole("heading", { name: "第二章", exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "关闭快速预览", exact: true }).click();
    await page.getByRole("button", { name: "快速预览", exact: true }).click();
    await expect(frame.getByRole("heading", { name: "第二章", exact: true })).toBeVisible();
    await openPreviewReaderPanel(preview, "EPUB", "阅读设置");
    await expect(preview.getByRole("combobox", { name: "EPUB 字号", exact: true })).toHaveValue("150");
    await left.getByRole("option", { name: /^broken.epub/ }).click();
    await expect(preview.getByRole("status").filter({ hasText: "无法预览此 EPUB" })).toBeVisible();
    expect((await page.evaluate(() => indexedDB.databases())).map(db => db.name)).not.toContain("nine_rings_epub_library");
  } finally { await rm(folder, { recursive: true, force: true }); }
 });

async function openPreviewReaderPanel(preview: Locator, format: "PDF" | "EPUB", panel: string) {
  const button = preview.getByRole("button", { name: `${format} ${panel}`, exact: true });
  if (await button.getAttribute("aria-expanded") !== "true" ||
      await preview.locator("[data-hover-preview]").count()) await button.click();
}

async function copyReadingPosition(page: Page, preview: Locator) {
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (value: string) => document.body.setAttribute("data-reader-citation", value),
    } });
  });
  const button = preview.locator(".reader-copy-position");
  const width = (await button.boundingBox())!.width;
  await preview.getByRole("button", { name: "复制阅读位置", exact: true }).click();
  await expect(button).toHaveAttribute("data-result", "copied");
  expect((await button.boundingBox())!.width).toBe(width);
  return page.locator("body").getAttribute("data-reader-citation");
}

async function selectPdfMode(preview: Locator, continuous: boolean) {
  const toggle = preview.getByRole("button", { name: "PDF 连续滚动", exact: true });
  await expect(toggle).toBeEnabled();
  if (await toggle.getAttribute("aria-pressed") !== String(continuous)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", String(continuous));
}

async function simulateEarlierReaderBookmarkRevision(page: Page) {
  return page.evaluate(() => {
    const key = Object.keys(localStorage).find(name => name.endsWith("nr:file-browser-reader-bookmarks"));
    if (!key) throw new Error("未保存阅读书签");
    const records: Record<string, Array<{ previousRevision: string; chapterPath?: string }>> = JSON.parse(localStorage.getItem(key)!);
    const bookmarks = Object.values(records).flat();
    for (const mark of bookmarks) mark.previousRevision = "previous-document-revision";
    localStorage.setItem(key, JSON.stringify(records));
    return bookmarks;
  });
}

for (const quick of [true, false]) test("PDF 加载中取消或关闭释放线程，再次打开仍能阅读 quick=" + quick, async ({ page }) => {
  const workers = await stallFirstPdfWorker(page);
  const { createPdfFixture } = await import("../helpers/reader-fixtures");
  const folder = await mkdtemp(join(tmpdir(), "cross-pdf-cancel-"));
  try {
    await writeFile(join(folder, "resume.pdf"), createPdfFixture());
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
    const file = page.getByRole("option", { name: /^resume\.pdf/ }).first();
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    const close = preview.getByRole("button", { name: quick ? "关闭快速预览" : "返回文件浏览", exact: true });
    const open = async () => {
      if (quick) {
        await file.click();
        await page.getByRole("button", { name: "快速预览", exact: true }).click();
      } else await file.dblclick();
    };
    await open();
    await expect.poll(workers).toEqual({ active: 1, started: 1, stalled: true });
    if (quick) {
      await preview.getByRole("button", { name: "中断加载", exact: true }).click();
      await expect(preview.getByText(/已中断加载/)).toBeVisible();
      await expect.poll(async () => (await workers()).active).toBe(0);
    }
    await close.click();
    await expect.poll(async () => (await workers()).active).toBe(0);
    await open();
    await expect(preview.locator(".textLayer").first()).toContainText("Nine Rings PDF MVP");
    await expect.poll(workers).toEqual({ active: 1, started: 2, stalled: true });
    await close.click();
    await expect.poll(async () => (await workers()).active).toBe(0);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

for (const quick of [true, false]) test("PDF 连续双页按整组翻页，支持独立封面、不同纸宽和右页恢复 quick=" + quick, async ({ page }) => {
  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  for (const width of [360, 520, 330, 450, 400, 360]) {
    const sheet = pdf.addPage([width, 1050]);
    sheet.drawText("Sheet " + pdf.getPageCount(), { x: 30, y: 960 });
  }
  const folder = await mkdtemp(join(tmpdir(), "nr-pdf-spread-"));
  try {
    await writeFile(join(folder, "pairs.pdf"), await pdf.save());
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
    if (quick) await displayWorkbenchPalette(page, "calm");
    const file = page.getByRole("option", { name: /^pairs\.pdf/ }).first();
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    const open = async () => {
      if (quick) { await file.click(); await page.getByRole("button", { name: "快速预览", exact: true }).click(); }
      else await file.dblclick();
      await expect(preview.getByRole("button", { name:"PDF 连续滚动", exact:true })).toBeEnabled();
      await openPreviewReaderPanel(preview, "PDF", "阅读设置");
    };
    await open();
    const choice = preview.getByRole("combobox", { name: "PDF 页面布局" });
    const number = preview.getByRole("spinbutton", { name: "PDF 页码" });
    const scroller = preview.getByLabel("PDF 连续内容");
    const groups = () => scroller.locator(".spread").evaluateAll(rows => rows.map(row =>
      Array.from(row.querySelectorAll(".page"), page => Number(page.getAttribute("data-page-number")))));
    await expect(choice).toHaveValue("none");
    await choice.selectOption("facing");
    await expect.poll(groups).toEqual([[1,2],[3,4],[5,6]]);
    const next = preview.getByRole("button", { name:"PDF 下一页", exact:true });
    const previous = preview.getByRole("button", { name:"PDF 上一页", exact:true });
    const fits = () => scroller.evaluate(root => {
      const box = root.getBoundingClientRect();
      const pages = Array.from(root.querySelectorAll(".spread:first-child .page .canvasWrapper"), item => item.getBoundingClientRect());
      return pages.length === 2 && pages[0].width < pages[1].width &&
        pages[0].right <= pages[1].left && Math.abs(pages[0].top-pages[1].top)<2 &&
        pages[0].left >= box.left && pages[1].right <= box.right+1;
    });
    await expect.poll(fits).toBe(true);
    await next.click();
    await expect(number).toHaveValue("3");
    await previous.click();
    await expect(number).toHaveValue("1");
    await openPreviewReaderPanel(preview, "PDF", "阅读设置");
    await choice.selectOption("cover");
    await expect.poll(groups).toEqual([[1],[2,3],[4,5],[6]]);
    await next.click();
    await expect(number).toHaveValue("2");
    await number.fill("3");
    const right = scroller.locator('.page[data-page-number="3"]');
    await expect(right.locator("canvas")).toBeInViewport();
    await expect(number).toHaveValue("3");
    await selectPdfMode(preview, false);
    await expect(preview.locator(".file-browser-pdf-page .textLayer")).toContainText("Sheet 3");
    await selectPdfMode(preview, true);
    await expect(right.locator("canvas")).toBeInViewport();
    await expect(number).toHaveValue("3");
    await preview.getByRole("button", { name: quick ? "关闭快速预览" : "返回文件浏览", exact: true }).click();
    await open();
    await expect(choice).toHaveValue("cover");
    await expect(right.locator("canvas")).toBeInViewport();
    await expect(number).toHaveValue("3");
    await next.click();
    await expect(number).toHaveValue("4");
    await next.click();
    await expect(number).toHaveValue("6");
    await expect(next).toBeDisabled();
    await previous.click();
    await expect(number).toHaveValue("4");
  } finally { await rm(folder, { recursive: true, force: true }); }
});

for (const quick of [true, false]) test("PDF 抓手在连续和逐页模式平移正文，空格临时切换并在失焦时复位 quick=" + quick, async ({ page }) => {
  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.addPage([720, 950]).drawText("Drag or select this text", { x: 50, y: 900 });
  pdf.addPage([720, 950]).drawText("Second", { x: 20, y: 900 });
  const folder = await mkdtemp(join(tmpdir(), "cross-pdf-hand-"));
  try {
    await writeFile(join(folder, "wide.pdf"), await pdf.save());
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
    const file = page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^wide.pdf/ });
    if (quick) { await file.click(); await page.getByRole("button", { name:"快速预览", exact:true }).click(); }
    else await file.dblclick();
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    const hand = preview.getByRole("button", { name: "PDF 抓手", exact: true });
    const reader = preview.locator(".file-browser-pdf-preview");
    await expect(hand).toBeEnabled();
    await expect(hand).toHaveAttribute("aria-pressed", "false");
    for (const continuous of [true, false]) {
      await selectPdfMode(preview, continuous);
      await preview.getByRole("combobox", { name: "PDF 缩放" }).selectOption("3");
      const scroll = preview.getByLabel(continuous ? "PDF 连续内容" : "PDF 内容", { exact: true });
      await expect.poll(() => scroll.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(170);
      await expect(scroll.locator(".textLayer").first()).toContainText("Drag or select");
      const position = () => scroll.evaluate(el => [el.scrollLeft, el.scrollTop]);
      const drag = async () => {
        await scroll.evaluate(el => el.scrollTo(0,0));
        await expect.poll(position).toEqual([0,0]);
        const box = (await scroll.boundingBox())!;
        await page.mouse.move(box.x + 175, box.y + 139);
        await page.mouse.down();
        await expect(reader).toHaveAttribute("data-pdf-hand", "dragging");
        await page.mouse.move(box.x + 75, box.y + 59, { steps: 4 });
        await page.mouse.up();
        await expect.poll(position).toEqual([100,80]);
        expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
      };
      await hand.click();
      await expect(hand).toHaveAttribute("aria-pressed", "true");
      await drag();
      await hand.click();
      await expect(hand).toHaveAttribute("aria-pressed", "false");
      await scroll.focus();
      await page.keyboard.down("Space");
      await expect(hand).toHaveAttribute("aria-pressed", "true");
      await drag();
      await page.keyboard.up("Space");
      await expect(hand).toHaveAttribute("aria-pressed", "false");
      await scroll.focus();
      await page.keyboard.down("Space");
      await expect(hand).toHaveAttribute("aria-pressed", "true");
      await preview.getByRole("spinbutton", { name: "PDF 页码" }).focus();
      await expect(hand).toHaveAttribute("aria-pressed", "false");
      await page.keyboard.up("Space");
      await expect.poll(() => scroll.locator(".textLayer").first().evaluate(el => {
        const style = getComputedStyle(el);
        return style.userSelect || style.getPropertyValue("-webkit-user-select");
      })).toBe("text");
    }
  } finally { await rm(folder, { recursive: true, force: true }); }
});

for (const quick of [true, false]) test("PDF 适应内容宽度保留偏心正文、双页边缘和空白回退 quick=" + quick, async ({ page }) => {
  const { PDFDocument, rgb } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  for (const offset of [210, 90, null, 200]) {
    const sheet = pdf.addPage([600, 1200]);
    if (offset !== null) {
      sheet.drawRectangle({ x: offset, y: 300, width: 300, height: 800, color: rgb(.7, .86, .93) });
      sheet.drawText("Content", { x: offset+10, y: 1060 });
    }
  }
  const dir = await mkdtemp(join(tmpdir(), "cross-ink-"));
  try {
    await writeFile(join(dir, "margins.pdf"), await pdf.save());
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact:true }).setInputFiles(dir);
    const file = page.getByRole("option", { name: /^margins\.pdf/ }).first();
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    const open = async () => {
      if (quick) { await file.click(); await page.getByRole("button", { name: "快速预览", exact: true }).click(); }
      else await file.dblclick();
      await expect(preview.getByRole("button", { name:"PDF 连续滚动", exact:true })).toBeEnabled();
    };
    await open();
    const zoom = preview.getByRole("combobox", { name:"PDF 缩放",exact:true });
    const number = preview.getByRole("spinbutton", { name:"PDF 页码" });
    const continuous = preview.getByLabel("PDF 连续内容");
    const single = preview.getByLabel("PDF 内容", {exact:true});
    const visibleInk = (root: Locator, index:number, offset:number) => root.evaluate((el, {index,offset})=>{
      const sheet = el.querySelector(index ? '.page[data-page-number="'+index+'"] .canvasWrapper' : ".file-browser-pdf-page canvas");
      if (!sheet) return false;
      const {left,right,width} = el.getBoundingClientRect(), box = sheet.getBoundingClientRect();
      const start = box.left + box.width * offset / 600;
      const end = start + box.width / 2;
      return start > left && end < right && end - start > width*.77 && Math.abs((start-left)-(right-end)) < 12;
    },{index,offset});
    await zoom.selectOption("fit-content");
    await expect.poll(() => visibleInk(continuous,1,210)).toBe(true);
    await number.fill("2");
    await expect.poll(() => visibleInk(continuous,2,90)).toBe(true);
    await selectPdfMode(preview,false);
    await expect.poll(() => visibleInk(single,0,90)).toBe(true);
    await number.fill("3");
    await expect.poll(() => single.evaluate(el=>!!el.querySelector("canvas") && el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await number.fill("4");
    await number.fill("1");
    await expect.poll(() => visibleInk(single,0,210)).toBe(true);
    await preview.getByRole("button", { name: quick ? "关闭快速预览" : "返回文件浏览", exact: true }).click();
    await open();
    await expect(zoom).toHaveValue("fit-content");
    await expect.poll(() => visibleInk(single,0,210)).toBe(true);
    await openPreviewReaderPanel(preview, "PDF", "阅读设置");
    await preview.getByRole("combobox", { name:"PDF 页面布局" }).selectOption("facing");
    await expect.poll(() => continuous.evaluate(root => {
      const [a,b] = Array.from(root.querySelectorAll(".spread:first-child .canvasWrapper"),item=>item.getBoundingClientRect());
      const box = root.getBoundingClientRect();
      return !!b && a.left < box.left && a.left + a.width*.35 > box.left && b.right > box.right && b.right - b.width*.35 < box.right;
    })).toBe(true);
    await zoom.selectOption("0");
    await expect.poll(() => continuous.evaluate(root=>root.scrollWidth<=root.clientWidth+1)).toBe(true);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test("PDF 默认连续竖向浏览，切换模式后保留页码和已保存选择", async ({ page }) => {
  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 3; i++) pdf.addPage([400, 900]);
  const folder = await mkdtemp(join(tmpdir(), "nr-pdf-default-scroll-"));
  try {
    await writeFile(join(folder, "continuous.pdf"), await pdf.save());
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
    const file = page.getByRole("option", { name: /^continuous\.pdf/ }).first();
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    await file.dblclick();
    const toggle = preview.getByRole("button", { name: "PDF 连续滚动", exact: true });
    const number = preview.getByRole("spinbutton", { name: "PDF 页码" });
    const scroller = preview.getByLabel("PDF 连续内容");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(scroller.locator(".page").first().locator("canvas")).toBeVisible();
    await scroller.evaluate(element => {
      const first = element.querySelector(".page")!;
      const second = first.nextElementSibling!;
      element.scrollTop += second.getBoundingClientRect().top - element.getBoundingClientRect().top + 80;
    });
    await expect(number).toHaveValue("2");
    await selectPdfMode(preview, false);
    const single = preview.getByLabel("PDF 内容", { exact: true });
    await expect(single.locator("canvas")).toBeVisible();
    await expect(number).toHaveValue("2");
    await expect.poll(() => single.evaluate(element => element.scrollTop)).toBeGreaterThan(30);
    await preview.getByRole("button", { name: "返回文件浏览" }).click();
    await file.dblclick();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(number).toHaveValue("2");
    await expect.poll(() => single.evaluate(element => element.scrollTop)).toBeGreaterThan(30);
    await selectPdfMode(preview, true);
    await expect(scroller.locator('.page[data-page-number="2"] canvas')).toBeVisible();
    await expect(number).toHaveValue("2");
    await expect.poll(() => scroller.evaluate(element => {
      const current = element.querySelector<HTMLElement>('.page[data-page-number="2"]')!;
      return element.scrollTop - current.offsetTop;
    })).toBeGreaterThan(30);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("PDF 导航可悬停预览，缩略图只在宽固定侧栏中增加列数", async ({ page }) => {
  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  for (let i = 0; i < 8; i++) pdf.addPage([400, 650]);
  const folder = await mkdtemp(join(tmpdir(), "nr-pdf-thumbnail-grid-"));
  try {
    await writeFile(join(folder, "thumbnails.pdf"), await pdf.save());
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
    const file = page.getByRole("option", { name: /^thumbnails\.pdf/ }).first();
    await file.click();
    await page.getByRole("button", { name: "快速预览", exact: true }).click();
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    const outline = preview.getByRole("button", { name: "PDF 目录", exact: true });
    const bookmark = preview.getByRole("button", { name: "PDF 书签", exact: true });
    const panel = preview.getByRole("region", { name: "PDF 目录面板" });
    const thumbnails = panel.getByLabel("PDF 页缩略图");
    const tiles = thumbnails.getByRole("button");
    const columns = () => thumbnails.evaluate(element =>
      getComputedStyle(element).gridTemplateColumns.split(/\s+/).length);
    const pageInput = preview.getByRole("spinbutton", { name: "PDF 页码" });
    await expect(outline).toBeEnabled();
    await pageInput.focus();
    await outline.hover();
    await expect(panel).toHaveAttribute("data-hover-preview", "true");
    await expect(pageInput).toBeFocused();
    await expect(tiles).toHaveCount(8);
    await tiles.first().hover();
    await expect(tiles.first().locator("canvas")).toBeVisible();
    await expect.poll(columns).toBe(1);
    expect((await tiles.nth(1).boundingBox())!.y).toBeGreaterThan((await tiles.first().boundingBox())!.y);
    const bounds = (await preview.boundingBox())!;
    const panelBounds = (await panel.boundingBox())!;
    expect(panelBounds.x).toBeGreaterThanOrEqual(bounds.x);
    expect(panelBounds.x + panelBounds.width).toBeLessThanOrEqual(bounds.x + bounds.width);
    await page.mouse.move(1, 1);
    await expect(panel).toBeHidden();
    await bookmark.hover();
    const bookmarkPanel = preview.getByRole("region", { name: "PDF 书签面板" });
    await expect(bookmarkPanel).toHaveAttribute("data-hover-preview", "true");
    await page.keyboard.press("Escape");
    await expect(bookmarkPanel).toBeHidden();
    await bookmark.click();
    await page.mouse.move(1, 1);
    await expect(bookmarkPanel.getByRole("button", { name: "添加阅读书签" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(bookmarkPanel).toBeHidden();

    await preview.getByRole("button", { name: "关闭快速预览", exact: true }).click();
    await file.dblclick();
    await outline.click();
    await panel.getByRole("button", { name: "固定 PDF 目录" }).click();
    await expect(panel).toHaveAttribute("data-pinned", "true");
    await expect.poll(columns).toBe(1);
    const separator = preview.getByRole("separator", { name: "阅读侧栏宽度" });
    const divider = (await separator.boundingBox())!;
    const x = divider.x + divider.width / 2;
    const y = divider.y + 30;
    const resize = async (from: number, to: number) => {
      await page.mouse.move(from, y);
      await page.mouse.down();
      await page.mouse.move(to, y, { steps: 8 });
      await page.mouse.up();
    };
    await resize(x, x + 100);
    await expect.poll(columns).toBe(2);
    await resize(x + 100, x + 230);
    await expect.poll(columns).toBe(3);
    const boxes = await Promise.all([tiles.nth(0), tiles.nth(1), tiles.nth(2), tiles.nth(3)].map(tile => tile.boundingBox()));
    expect(boxes.slice(0, 3).map(box => box!.y)).toEqual([boxes[0]!.y, boxes[0]!.y, boxes[0]!.y]);
    expect(boxes[3]!.y).toBeGreaterThan(boxes[0]!.y);
    await tiles.last().click();
    await expect(pageInput).toHaveValue("8");
    await expect(panel).toBeVisible();
    await expect(tiles.last()).toHaveAttribute("aria-current", "page");
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test.describe("触屏阅读导航", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("PDF 和 EPUB 通过点击打开底部抽屉，跳转后恢复正文", async ({ page }) => {
    const { strFromU8, strToU8, unzipSync, zipSync } = await import("fflate");
    const { createPdfFixture, createEpubFixture } = await import("../helpers/reader-fixtures");
    const files = unzipSync(createEpubFixture());
    files["OEBPS/content.opf"] = strToU8(strFromU8(files["OEBPS/content.opf"]).replace(/<item id="nav"[^>]+\/>/, ""));
    delete files["OEBPS/nav.xhtml"];
    const folder = await mkdtemp(join(tmpdir(), "nr-reader-touch-drawer-"));
    try {
      await writeFile(join(folder, "touch.pdf"), createPdfFixture());
      await writeFile(join(folder, "touch.epub"), zipSync(files));
      await page.goto("/cross.html");
      await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
      const preview = page.getByRole("region", { name: "快速预览", exact: true });
      for (const format of ["PDF", "EPUB"]) {
        const file = page.getByRole("option", { name: new RegExp(`^touch\\.${format.toLowerCase()}`) }).first();
        await file.dblclick();
        const button = preview.getByRole("button", { name: `${format} 目录`, exact: true });
        const drawer = preview.getByRole("dialog", { name: `${format} 目录面板` });
        await button.hover();
        await expect(drawer).not.toBeVisible();
        await button.tap();
        await expect(drawer).toBeFocused();
        await expect(drawer).toHaveAttribute("aria-modal", "true");
        await expect(drawer.getByRole("button", { name: `固定 ${format} 目录` })).toHaveCount(0);
        const stage = preview.locator(".file-browser-reader-stage");
        const [drawerBox, stageBox] = await Promise.all([drawer.boundingBox(), stage.boundingBox()]);
        expect(drawerBox!.width).toBe(stageBox!.width);
        expect(drawerBox!.y + drawerBox!.height).toBe(stageBox!.y + stageBox!.height);
        await expect(stage.locator(".file-browser-reader-content")).toHaveAttribute("inert", "");
        const destination = format === "PDF" ? "跳转到 PDF 第 2 页" : "第 2 章";
        await drawer.getByRole("button", { name: destination, exact: true }).tap();
        await expect(drawer).toBeHidden();
        await expect(button).toBeFocused();
        await expect(preview.getByRole("spinbutton", { name: format === "PDF" ? "PDF 页码" : "EPUB 章号" })).toHaveValue("2");
        const bookmark = preview.getByRole("button", { name: `${format} 书签`, exact: true });
        await bookmark.tap();
        const bookmarks = preview.getByRole("dialog", { name: `${format} 书签面板` });
        await bookmarks.getByRole("button", { name: "添加阅读书签" }).tap();
        await bookmarks.getByRole("button", { name: `关闭 ${format} 书签` }).tap();
        await expect(bookmark).toBeFocused();
        await preview.getByRole("button", { name: "返回文件浏览", exact: true }).tap();
      }
    } finally { await rm(folder, { recursive: true, force: true }); }
  });
});

test("PDF 阅读视图支持缩略图、旋转、整页、连续滚动及书签返回", async ({ page }) => {
  const { createPdfFixture } = await import("../helpers/reader-fixtures");
  const folder = await mkdtemp(join(tmpdir(), "nr-pdf-navigation-"));
  try {
    await writeFile(join(folder, "book.pdf"), createPdfFixture());
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
    await page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", {name: /^book.pdf/}).click();
    await page.getByRole("button", {name:"快速预览",exact:true}).click();
    const preview=page.getByRole("region",{name:"快速预览",exact:true});
    await selectPdfMode(preview, false);
    await expect(preview.locator(".textLayer")).toContainText("Nine Rings PDF MVP");
    await openPreviewReaderPanel(preview, "PDF", "书签");
    await preview.getByRole("button",{name:"添加阅读书签",exact:true}).click();
    await openPreviewReaderPanel(preview, "PDF", "目录");
    await preview.getByRole("button",{name:"跳转到 PDF 第 2 页",exact:true}).click();
    await expect(preview.getByRole("spinbutton",{name:"PDF 页码"})).toHaveValue("2");
    await preview.getByRole("button",{name:"返回阅读位置",exact:true}).click();
    await expect(preview.getByRole("spinbutton",{name:"PDF 页码"})).toHaveValue("1");
    const original=await preview.locator(".file-browser-pdf-page").boundingBox();
    await openPreviewReaderPanel(preview, "PDF", "阅读设置");
    await preview.getByRole("button",{name:"PDF 旋转",exact:true}).click();
    await expect.poll(async()=>{const value=await preview.locator(".file-browser-pdf-page").boundingBox();return value!.height>original!.height;}).toBe(true);
    await preview.getByRole("button",{name:"PDF 适应整页",exact:true}).click();
    await expect(preview.getByRole("button",{name:"PDF 适应整页",exact:true})).toHaveAttribute("aria-pressed","true");
    await selectPdfMode(preview, true);
    await expect(preview.locator('.reader-pdf-continuous .page[data-page-number="1"] canvas')).toBeVisible();
    await preview.getByRole("button",{name:"PDF 下一页",exact:true}).click();
    await expect(preview.getByRole("spinbutton",{name:"PDF 页码"})).toHaveValue("2");
    await expect(preview.locator('.reader-pdf-continuous .page[data-page-number="2"] canvas')).toBeVisible();
    await page.screenshot({path:"/tmp/nr-reader-pdf-continuous.png"});
    await preview.getByRole("button",{name:"关闭快速预览",exact:true}).click();
    expect(await simulateEarlierReaderBookmarkRevision(page)).toHaveLength(1);
    await page.getByRole("button",{name:"快速预览",exact:true}).click();
    await openPreviewReaderPanel(preview, "PDF", "书签");
    await expect(preview.getByRole("button", { name: /第 1 页.*位置待确认/ })).toBeDisabled();
    await expect(preview.getByRole("button", { name: "删除阅读书签 1" })).toBeVisible();
    await openPreviewReaderPanel(preview, "PDF", "阅读设置");
    await expect(preview.getByRole("button",{name:"PDF 连续滚动",exact:true})).toHaveAttribute("aria-pressed","true");
    await expect(preview.getByRole("spinbutton",{name:"PDF 页码"})).toHaveValue("2");
    await page.setViewportSize({width:390,height:844});
    expect(await preview.evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);

  } finally { await rm(folder,{recursive:true,force:true}); }
});

test("PDF 粗体文字按页面坐标拖选，复制保留文字和排版换行", async ({ page }) => {
  const { PDFDocument, PDFName, StandardFonts } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  const surface = pdf.addPage([500, 400]);
  const firstLine = "software engineer";
  const secondLine = "userspace data plane";
  const glyphSize = 24, startX = 36;
  surface.drawText(firstLine, { x: startX, y: 330, size: glyphSize, font });
  surface.drawText(secondLine, { x: startX, y: 288, size: glyphSize, font });
  const endX = startX + font.widthOfTextAtSize("software", glyphSize);
  const linkX = startX + font.widthOfTextAtSize(secondLine, glyphSize) + 8;
  const link = pdf.context.register(pdf.context.obj({
    Type: "Annot", Subtype: "Link", Rect: [linkX, 285, linkX + 24, 308],
    Dest: [surface.ref, "Fit"], Border: [0, 0, 0],
  }));
  surface.node.set(PDFName.of("Annots"), pdf.context.obj([link]));
  const folder = await mkdtemp(join(tmpdir(), "nr-pdf-select-"));
  try {
    await writeFile(join(folder, "typeset.pdf"), await pdf.save());
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照").setInputFiles(folder);
    await page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^typeset\.pdf/ }).dblclick();
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    const layer = (continuous: boolean) => preview.locator(continuous
      ? ".reader-pdf-continuous .textLayer" : ".file-browser-pdf-page .textLayer");
    const copiedSelection = () => page.evaluate(() => {
      const clipboard = new DataTransfer();
      const node = window.getSelection()!.anchorNode!;
      const event = new ClipboardEvent("copy", { clipboardData: clipboard, bubbles: true, cancelable: true });
      node.dispatchEvent(event);
      return event.clipboardData?.getData("text/plain");
    });
    const verify = async (continuous: boolean) => {
      const textLayer = layer(continuous);
      const first = textLayer.getByText(firstLine, { exact: true });
      await expect(first).toHaveCSS("font-weight", "700");
      if (continuous) {
        await expect(textLayer.getByText(secondLine, { exact: true })).toHaveAttribute("aria-owns", /.+/);
      }
      const geometry: { drag?: { left: number; width: number; y: number } | null } = {};
      await expect.poll(async () => {
        geometry.drag = await first.evaluate(line => {
          const surface = line.closest(".reader-pdf-continuous .page, .file-browser-pdf-page");
          const canvas = surface?.querySelector("canvas")?.getBoundingClientRect();
          const text = line.getBoundingClientRect();
          if (!canvas?.width || !canvas.height || !text.height) return null;
          return { left: canvas.left, width: canvas.width, y: text.top + text.height / 2 };
        });
        return geometry.drag;
      }).not.toBeNull();
      const { left, width, y } = geometry.drag!;
      const scale = width / 500;
      await page.mouse.move(left + (startX + 1) * scale, y);
      await page.mouse.down();
      await page.mouse.move(left + (endX + 1) * scale, y, { steps: 10 });
      await page.mouse.up();
      await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe("software");
      expect(await copiedSelection()).toBe("software");
      await textLayer.evaluate((element, lines) => {
        const content = [...element.querySelectorAll("span[dir]")];
        const from = content.find(span => span.textContent === lines[0])!.firstChild!;
        const to = content.find(span => span.textContent === lines[1])!.firstChild!;
        const range = document.createRange();
        range.setStart(from, 0);
        range.setEnd(to, to.textContent!.length);
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
      }, [firstLine, secondLine]);
      expect(await copiedSelection()).toBe(`${firstLine}\n${secondLine}`);
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
    };
    await selectPdfMode(preview, false);
    await verify(false);
    await selectPdfMode(preview, true);
    await verify(true);
    await openPreviewReaderPanel(preview, "PDF", "查找");
    await preview.getByRole("textbox", { name: "PDF 查找文本" }).fill("userspace");
    await preview.getByRole("button", { name: "查找", exact: true }).click();
    await preview.getByLabel("PDF 查找结果").getByRole("button").first().click();
    await expect(layer(true).locator("span[aria-owns] mark.reader-pdf-found")).toHaveText("userspace");
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("PDF 目录和内部链接在分页与连续模式定位到页内坐标", async ({ page }) => {
  const { PDFDocument, PDFName, PDFString, StandardFonts } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const first = pdf.addPage([500, 1100]);
  const second = pdf.addPage([480, 1800]);
  first.drawText("Internal link", { x: 30, y: 1020, font });
  second.drawText("Middle heading", { x: 30, y: 1060, font });
  second.drawText("Lower heading", { x: 30, y: 750, font });
  const middle = [second.ref, "XYZ", null, 1100, 2];
  const lower = [second.ref, "FitH", 785];
  pdf.catalog.set(PDFName.of("Dests"), pdf.context.obj({ middle }));
  const outline = pdf.context.obj({ Type: "Outlines" });
  const outlineRef = pdf.context.register(outline);
  const firstEntry = pdf.context.obj({ Title: PDFString.of("Middle heading"), Parent: outlineRef, Dest: PDFName.of("middle") });
  const firstRef = pdf.context.register(firstEntry);
  const lastRef = pdf.context.register(pdf.context.obj({ Title: PDFString.of("Lower heading"), Parent: outlineRef, Prev: firstRef, Dest: lower }));
  firstEntry.set(PDFName.of("Next"), lastRef);
  outline.set(PDFName.of("First"), firstRef);
  outline.set(PDFName.of("Last"), lastRef);
  outline.set(PDFName.of("Count"), pdf.context.obj(2));
  pdf.catalog.set(PDFName.of("Outlines"), outlineRef);
  first.node.set(PDFName.of("Annots"), pdf.context.obj([pdf.context.register(pdf.context.obj({
    Type: "Annot", Subtype: "Link", Rect: [25, 1015, 140, 1040], Dest: PDFName.of("middle"), Border: [0, 0, 0],
  }))]));
  const folder = await mkdtemp(join(tmpdir(), "nr-pdf-destinations-"));
  try {
    await writeFile(join(folder, "positions.pdf"), await pdf.save());
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
    const file = page.getByRole("option", { name: /^positions\.pdf/ }).first();
    await file.click();
    await page.getByRole("button", { name: "快速预览", exact: true }).click();
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    const jump = async (heading: string) => {
      await openPreviewReaderPanel(preview, "PDF", "目录");
      await preview.getByRole("button", { name: heading, exact: true }).click();
    };
    const expectHeading = async (heading: string) => {
      await expect.poll(() => preview.evaluate((root, title) => {
        const element = Array.from(root.querySelectorAll(".textLayer span")).find(item => item.textContent === title && item.getClientRects().length);
        const viewport = element?.closest(".file-browser-pdf-scroll, .reader-pdf-continuous");
        if (!element || !viewport) return false;
        const offset = element.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
        return offset >= -4 && offset < 100;
      }, heading)).toBe(true);
    };
    await selectPdfMode(preview, false);
    await preview.getByRole("link", { name: "跳转到 PDF 内部链接", exact: true }).click();
    await expectHeading("Middle heading");
    await jump("Lower heading");
    await expectHeading("Lower heading");
    await preview.getByRole("button", { name: "返回阅读位置", exact: true }).click();
    await expectHeading("Middle heading");
    await preview.getByRole("button", { name: "关闭快速预览", exact: true }).click();
    await file.dblclick();
    await expect(preview.getByRole("button", { name: "返回文件浏览", exact: true })).toBeVisible();
    await jump("Middle heading");
    await expectHeading("Middle heading");
    await openPreviewReaderPanel(preview, "PDF", "目录");
    const pdfOutline = preview.getByRole("region", { name: "PDF 目录面板" });
    const pdfWidth = () => preview.locator(".file-browser-pdf-page").evaluate(el => el.getBoundingClientRect().width);
    const originalWidth = await pdfWidth();
    await pdfOutline.getByRole("button", { name: "固定 PDF 目录", exact: true }).click();
    await expect(pdfOutline).toHaveAttribute("data-pinned", "true");
    const panelHeading = pdfOutline.locator(".file-browser-reader-panel-heading");
    const views = panelHeading.getByRole("group", { name: "PDF 导航视图" });
    const thumbnailToggle = views.getByRole("button", { name: "PDF 缩略图" });
    const dockPin = panelHeading.getByRole("button", { name: "取消固定 PDF 目录" });
    expect((await thumbnailToggle.boundingBox())!.x).toBeLessThan((await dockPin.boundingBox())!.x);
    await expect(thumbnailToggle).toHaveClass("btn-icon");
    await thumbnailToggle.click();
    await expect(pdfOutline.getByLabel("PDF 页缩略图")).toBeVisible();
    await views.getByRole("button", { name: "目录", exact: true }).click();
    await expect.poll(pdfWidth).toBeLessThan(originalWidth - 200);
    await expectHeading("Middle heading");
    await selectPdfMode(preview, true);
    await expect(preview.locator('.reader-pdf-continuous .page[data-page-number="2"] canvas')).toBeVisible();
    await jump("Lower heading");
    await expectHeading("Lower heading");
    await expect(pdfOutline).toBeVisible();
    const separator = preview.getByRole("separator", { name: "阅读侧栏宽度" });
    await separator.press("ArrowRight");
    await expect(separator).toHaveAttribute("aria-valuenow", "296");
    await expectHeading("Lower heading");
    await jump("Middle heading");
    await expectHeading("Middle heading");
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("整页阅读固定侧栏可同时显示目录和书签，切换格式、重开和窄窗口恢复布局", async ({ page }) => {
  const { createPdfFixture, createEpubFixture } = await import("../helpers/reader-fixtures");
  const folder = await mkdtemp(join(tmpdir(), "nr-reader-dock-"));
  try {
    await writeFile(join(folder, "book.pdf"), createPdfFixture());
    await writeFile(join(folder, "book.epub"), createEpubFixture());
    await page.goto("/cross.html");
    const grant = () => page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
    await grant();
    const left = page.getByRole("region", { name: "左侧目录", exact: true });
    const pdf = left.getByRole("option", { name: /^book\.pdf/ });
    const epub = left.getByRole("option", { name: /^book\.epub/ });
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    const pin = async (name: string) => preview.getByRole("button", { name: `固定 ${name}`, exact: true }).click();
    const sep = preview.getByRole("separator", { name: "阅读侧栏宽度" });
    await pdf.dblclick();
    const pdfBar = preview.locator('header[aria-label="PDF 阅读栏"]');
    await expect(pdfBar.locator(".file-browser-preview-title > span")).toHaveText("book.pdf");
    const outlineButton = pdfBar.getByRole("button", { name: "PDF 目录", exact: true });
    const bookmarkButton = pdfBar.getByRole("button", { name: "PDF 书签", exact: true });
    const pageNumber = pdfBar.getByRole("spinbutton", { name: "PDF 页码" });
    const sizeControl = pdfBar.getByRole("combobox", { name: "PDF 缩放" });
    const fileInfo = pdfBar.getByRole("button", { name: "预览文件信息" });
    await expect(pageNumber).toHaveValue("1");
    const [outlineBox, pageBox, sizeBox, bookmarkBox, infoBox] = await Promise.all([outlineButton, pageNumber, sizeControl, bookmarkButton, fileInfo].map(item => item.boundingBox()));
    expect(pageBox!.x).toBeLessThan(sizeBox!.x);
    expect(sizeBox!.x).toBeLessThan(outlineBox!.x);
    expect(outlineBox!.x).toBeLessThan(bookmarkBox!.x);
    expect(bookmarkBox!.x).toBeLessThan(infoBox!.x);
    expect(Math.abs(outlineBox!.y + outlineBox!.height / 2 - infoBox!.y - infoBox!.height / 2)).toBeLessThan(2);
    await expect(preview.getByLabel("阅读进度", { exact: true })).toHaveCount(0);
    await openPreviewReaderPanel(preview, "PDF", "目录");
    await pin("PDF 目录");
    await openPreviewReaderPanel(preview, "PDF", "书签");
    await pin("PDF 书签");
    const outline = preview.getByRole("region", { name: "PDF 目录面板" });
    const bookmarks = preview.getByRole("region", { name: "PDF 书签面板" });
    await expect(outline).toHaveAttribute("data-pinned", "true");
    await expect(bookmarks).toHaveAttribute("data-pinned", "true");
    await expect(bookmarks).toBeVisible();
    const body = preview.getByLabel("PDF 连续内容", { exact: true });
    expect((await outline.boundingBox())!.x + (await outline.boundingBox())!.width).toBeLessThan((await body.boundingBox())!.x);
    await expect(outline.getByRole("button", { name: "关闭 PDF 目录", exact: true })).toHaveCount(0);
    await outline.getByRole("button", { name: "隐藏 PDF 目录", exact: true }).click();
    await expect(outlineButton).toHaveAttribute("aria-expanded", "false");
    await expect(outlineButton).toBeFocused();
    await expect(outline).toBeHidden();
    await expect(bookmarks).toBeVisible();
    await outlineButton.click();
    await expect(outline).toHaveAttribute("data-pinned", "true");
    await bookmarks.getByRole("button", { name: "隐藏 PDF 书签", exact: true }).click();
    await expect(bookmarks).toBeHidden();
    await bookmarkButton.click();
    await expect(bookmarks).toHaveAttribute("data-pinned", "true");
    await openPreviewReaderPanel(preview, "PDF", "查找");
    await expect(preview.getByRole("region", { name: "PDF 查找面板" })).toBeVisible();
    await expect(outline).toBeVisible();
    await expect(bookmarks).toBeVisible();
    await preview.getByRole("button", { name: "关闭 PDF 查找", exact: true }).click();
    await outline.getByRole("button", { name: "跳转到 PDF 第 2 页" }).click();
    await expect(preview.getByRole("spinbutton", { name: "PDF 页码" })).toHaveValue("2");
    await expect(outline).toBeVisible();
    await bookmarks.getByRole("button", { name: "添加阅读书签" }).click();
    await bookmarks.getByRole("button", { name: "重命名阅读书签 1" }).click();
    const name = bookmarks.getByRole("textbox", { name: "阅读书签名称" });
    await name.fill("第二页书签"); await name.press("Enter");
    await expect(bookmarks.getByRole("button", { name: "第二页书签" })).toBeVisible();
    const bounds = (await sep.boundingBox())!;
    await page.mouse.move(bounds.x + 4, bounds.y + 40);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 44, bounds.y + 40, { steps: 5 });
    await expect(sep).toHaveAttribute("aria-valuenow", "280");
    await page.mouse.up();
    await expect(sep).toHaveAttribute("aria-valuenow", "320");
    await preview.getByRole("button", { name: "进入 PDF 全屏阅读" }).click();
    await expect(sep).toBeHidden();
    await preview.getByRole("button", { name: "退出 PDF 全屏阅读" }).click();
    await expect(sep).toHaveAttribute("aria-valuenow", "320");
    await page.setViewportSize({ width: 580, height: 800 });
    await expect(sep).toBeHidden();
    await expect.poll(async () => (await sizeControl.boundingBox())!.y - (await fileInfo.boundingBox())!.y).toBeGreaterThan(10);
    expect(await pdfBar.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await openPreviewReaderPanel(preview, "PDF", "目录");
    const drawer = preview.getByRole("dialog", { name: "PDF 目录面板" });
    await expect(drawer).toBeVisible();
    await expect(drawer).not.toHaveAttribute("data-pinned");
    await expect(drawer.getByRole("button", { name: "关闭 PDF 目录" })).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(sep).toHaveAttribute("aria-valuenow", "320");
    await preview.getByRole("button", { name: "返回文件浏览" }).click();
    await epub.dblclick();
    const epubBar = preview.locator('header[aria-label="EPUB 阅读栏"]');
    await expect(epubBar.locator(".file-browser-preview-title > span")).toHaveText("book.epub");
    await expect(epubBar.getByRole("spinbutton", { name: "EPUB 章号" })).toBeVisible();
    const font = epubBar.getByRole("combobox", { name: "EPUB 字号" });
    await expect(font).toHaveValue("100");
    await epubBar.getByRole("button", { name: "增大 EPUB 字号" }).click();
    await expect(font).toHaveValue("125");
    await epubBar.getByRole("button", { name: "减小 EPUB 字号" }).click();
    await expect(font).toHaveValue("100");
    await expect(preview.getByRole("region", { name: "EPUB 目录面板" })).toHaveAttribute("data-pinned", "true");
    await expect(preview.getByRole("region", { name: "EPUB 书签面板" })).toContainText("暂无书签");
    await expect(sep).toHaveAttribute("aria-valuenow", "320");
    await preview.getByRole("button", { name: "返回文件浏览" }).click();
    await pdf.dblclick();
    await expect(bookmarks.getByRole("button", { name: "第二页书签" })).toBeVisible();
    await outline.getByRole("button", { name: "隐藏 PDF 目录", exact: true }).click();
    await page.reload();
    await grant();
    await pdf.click();
    await page.getByRole("button", { name: "快速预览", exact: true }).click();
    await openPreviewReaderPanel(preview, "PDF", "目录");
    await expect(outline).toBeVisible();
    await expect(sep).toBeHidden();
    await expect(outline.getByRole("button", { name: "固定 PDF 目录", exact: true })).toHaveCount(0);
    await preview.getByRole("button", { name: "关闭快速预览" }).click();
    await pdf.dblclick();
    await expect(sep).toHaveAttribute("aria-valuenow", "320");
    await expect(bookmarks).toHaveAttribute("data-pinned", "true");
    await expect(outlineButton).toHaveAttribute("aria-expanded", "false");
    await expect(outline).toBeHidden();
    await outlineButton.click();
    await expect(outline).toHaveAttribute("data-pinned", "true");
    await outline.getByRole("button", { name: "取消固定 PDF 目录" }).click();
    await expect(outline).toBeVisible();
    await expect(outline).not.toHaveAttribute("data-pinned");
    await expect(bookmarks).toHaveAttribute("data-pinned", "true");
  } finally { await rm(folder, { recursive: true, force: true }); }
});

for (const palette of ["light", "yugen"]) {
  test(`PDF 和 EPUB 共用 Editor 停靠操作，恢复分组及左右侧宽度 ${palette}`, async ({ page }) => {
    const { createPdfFixture, createEpubFixture } = await import("../helpers/reader-fixtures");
    const files = [
      { path: "reader-dock/book.pdf", content: [...createPdfFixture()] },
      { path: "reader-dock/book.epub", content: [...createEpubFixture()] },
    ];
    await page.goto("/cross.html");
    const grant = () => loadSnapshot(page, files);
    await grant();
    if (palette === "yugen") {
      const appearance = await openBrowserAppearance(page);
      await appearance.getByRole("combobox", { name: "界面风格", exact: true }).selectOption("yugen");
      await appearance.getByRole("combobox", { name: "配色", exact: true }).selectOption("dark");
      await appearance.getByRole("button", { name: "关闭外观设置", exact: true }).click();
    }
    const open = (ext: string) => page.getByRole("region", { name: "左侧目录", exact: true })
      .getByRole("option", { name: new RegExp(`^book\\.${ext}`) }).dblclick();
    const reader = page.getByRole("region", { name: "快速预览", exact: true });
    const back = () => reader.getByRole("button", { name: "返回文件浏览", exact: true }).click();
    const left = reader.locator('[data-dock-side="left"]');
    const right = reader.locator('[data-dock-side="right"]');
    const groups = left.locator(".document-dock-group");
    const outline = left.locator('[data-dock-target="outline"]');
    const bookTab = left.getByRole("tab", { name: "书签", exact: true });
    const outlineTab = left.getByRole("tab", { name: "目录", exact: true });
    const rightWidth = reader.getByRole("separator", { name: "右侧阅读侧栏宽度", exact: true });
    const checkColumns = async () => {
      await expect.poll(() => reader.evaluate(host => {
        const left = host.querySelector('[data-dock-side="left"]')?.getBoundingClientRect();
        const right = host.querySelector('[data-dock-side="right"]')?.getBoundingClientRect();
        const body = host.querySelector(".file-browser-reader-content")?.getBoundingClientRect();
        return Boolean(left && right && body && left.right < body.left && body.right < right.left && body.width >= 420);
      })).toBe(true);
    };
    await open("pdf");
    const pdfOutline = reader.getByRole("button", { name: "PDF 目录", exact: true });
    await expect(pdfOutline).toBeEnabled();
    await dragDockPanelToSide(page, pdfOutline, "left");
    await dragDockPanel(page, reader.getByRole("button", { name: "PDF 书签", exact: true }), outline, "tab", true);
    await expect(bookTab).toHaveCount(0);
    await dragDockPanel(page, reader.getByRole("button", { name: "PDF 书签", exact: true }), outline, "tab");
    await expect(bookTab).toHaveAttribute("aria-selected", "true");
    await bookTab.press("ArrowLeft");
    await expect(outlineTab).toHaveAttribute("aria-selected", "true");
    await dragDockPanelToSide(page, bookTab, "right");
    await checkColumns();
    await rightWidth.press("ArrowLeft");
    await expect(rightWidth).toHaveAttribute("aria-valuenow", "296");
    await expect(reader.getByRole("separator", { name: "左侧阅读侧栏宽度" })).toHaveAttribute("aria-valuenow", "280");
    await page.setViewportSize({ width: 750, height: 800 });
    await expect(left).toHaveCount(0);
    await expect(right).toHaveCount(0);
    await pdfOutline.click();
    const drawer = reader.getByRole("dialog", { name: "PDF 目录面板" });
    await expect(drawer).toBeVisible();
    await expect(drawer).not.toHaveAttribute("data-pinned");
    await page.setViewportSize({ width: 1280, height: 800 });
    await checkColumns();
    await back();
    await open("epub");
    await checkColumns();
    await expect(rightWidth).toHaveAttribute("aria-valuenow", "296");
    await page.setViewportSize({ width: 900, height: 800 });
    await checkColumns();
    const leftWidth = reader.getByRole("separator", { name: "左侧阅读侧栏宽度" });
    await expect.poll(async () => Number(await leftWidth.getAttribute("aria-valuenow"))).toBeLessThan(280);
    const compressedLeft = await leftWidth.getAttribute("aria-valuenow");
    const compressedRight = Number(await rightWidth.getAttribute("aria-valuenow"));
    await rightWidth.press("ArrowRight");
    await expect(rightWidth).toHaveAttribute("aria-valuenow", String(compressedRight - 16));
    await expect(leftWidth).toHaveAttribute("aria-valuenow", compressedLeft!);
    await page.setViewportSize({ width: 1280, height: 800 });
    await checkColumns();
    await right.getByRole("button", { name: "隐藏 EPUB 书签", exact: true }).press("Shift+F10");
    const placement = page.getByRole("menu", { name: "移动面板" });
    await expect(placement).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("resize")));
    await placement.getByRole("menuitem", { name: "停靠到「目录」下方", exact: true }).click();
    await expect(right).toHaveCount(0);
    await expect(groups.nth(0)).toHaveAttribute("data-dock-target", "outline");
    await expect(groups.nth(1)).toHaveAttribute("data-dock-target", "bookmark");
    const groupHeight = left.getByRole("separator", { name: "调整固定面板高度", exact: true });
    await groupHeight.press("End");
    await expect(groupHeight).toHaveAttribute("aria-valuenow", "85");
    const before = (await groups.first().boundingBox())!.height;
    expect(before).toBeGreaterThan((await groups.last().boundingBox())!.height * 2);
    await page.reload();
    await grant();
    await open("pdf");
    await expect(groupHeight).toHaveAttribute("aria-valuenow", "85");
    await expect(groups.last()).toContainText("暂无书签");
    await left.getByRole("button", { name: "恢复默认面板布局", exact: true }).click();
    await expect(groupHeight).toHaveAttribute("aria-valuenow", "50");
    await expect(left.getByRole("button", { name: "恢复默认面板布局", exact: true })).toHaveCount(0);
    await expect(reader.getByRole("spinbutton", { name: "PDF 页码" })).toHaveValue("1");
  });
}

test("PDF 页码标签、25%–400% 缩放、宽度锁和全屏在两种布局中可用", async ({ page }) => {
  const { PDFDocument, PDFName, PDFString, StandardFonts } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage([400, 600]).drawText("Term term terminal", { x: 28, y: 520, font });
  pdf.addPage([270, 600]).drawText("Narrow page", { x: 28, y: 520, font });
  pdf.addPage([480, 600]).drawText("Third page", { x: 28, y: 520, font });
  pdf.catalog.set(PDFName.of("PageLabels"), pdf.context.obj({
    Nums: [0, { S: "r" }, 1, { S: "D", P: PDFString.of("A-") }, 2, { S: "r" }],
  }));
  const folder = await mkdtemp(join(tmpdir(), "nr-pdf-view-options-"));
  try {
    await writeFile(join(folder, "labeled.pdf"), await pdf.save());
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照").setInputFiles(folder);
    const left = page.getByRole("region", { name: "左侧目录", exact: true });
    await left.getByRole("option", { name: /^labeled\.pdf/ }).click();
    await page.getByRole("button", { name: "快速预览", exact: true }).click();
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    const input = preview.getByRole("textbox", { name: "PDF 页码" });
    await selectPdfMode(preview, false);
    await expect(input).toHaveValue("i");
    await input.fill("I"); await input.press("Enter");
    await expect(preview.getByText(/页码标签重复/)).toBeVisible();
    await input.fill("A-1"); await input.press("Enter");
    await expect(preview.locator(".textLayer")).toContainText("Narrow page");
    await expect(preview.getByLabel("PDF 实际页序")).toHaveText("#2 / 3");
    expect(await copyReadingPosition(page, preview)).toBe("labeled.pdf · 第 2 页（A-1）");
    await input.fill("#1"); await input.press("Enter");
    await expect(preview.locator(".textLayer")).toContainText("Term term terminal");
    await openPreviewReaderPanel(preview, "PDF", "阅读设置");
    const zoom = preview.getByRole("combobox", { name: "PDF 缩放" });
    const surface = preview.locator(".file-browser-pdf-page");
    await zoom.selectOption("4");
    await expect.poll(async () => (await surface.boundingBox())!.width).toBe(1600);
    expect(await surface.locator("canvas").evaluate(canvas => canvas.width * canvas.height)).toBeLessThanOrEqual(12_000_000);
    await zoom.selectOption("0.25");
    await expect.poll(async () => (await surface.boundingBox())!.width).toBe(100);
    await zoom.selectOption("1");
    await preview.getByRole("button", { name: "放大 PDF", exact: true }).click();
    await expect(zoom).toHaveValue("1.25");
    await preview.getByRole("button", { name: "缩小 PDF", exact: true }).click();
    await expect(zoom).toHaveValue("1");
    const lock = preview.getByRole("button", { name: "锁定 PDF 阅读宽度" });
    await lock.click();
    const ratio = () => surface.evaluate(el => el.getBoundingClientRect().width / Math.max(160, el.parentElement!.clientWidth - 24));
    const expected = await ratio();
    await preview.getByRole("button", { name: "进入 PDF 全屏阅读", exact: true }).click();
    expect((await preview.boundingBox())!.width).toBe(page.viewportSize()!.width);
    await expect.poll(async () => Math.abs(await ratio() - expected)).toBeLessThan(.02);
    await preview.getByRole("button", { name: "PDF 阅读工具" }).click();
    await input.fill("A-1"); await input.press("Enter");
    await expect(preview.locator(".textLayer")).toContainText("Narrow page");
    await expect.poll(async () => Math.abs(await ratio() - expected)).toBeLessThan(.02);
    await preview.getByRole("button", { name: "退出 PDF 全屏阅读", exact: true }).press("Escape");
    await expect(preview).not.toHaveAttribute("data-reader-focus", "pdf");
    await preview.getByRole("button", { name: "关闭快速预览", exact: true }).click();
    await page.getByRole("button", { name: "快速预览", exact: true }).click();
    await openPreviewReaderPanel(preview, "PDF", "阅读设置");
    await expect(lock).toHaveAttribute("aria-pressed", "true");
    // The continuous viewer must also honor the width lock and the same query options.
    await selectPdfMode(preview, true);
    const continuous = preview.getByLabel("PDF 连续内容");
    await expect(continuous).toBeVisible();
    await expect.poll(() => continuous.locator('.page[data-page-number="2"]').evaluate((el, lockedRatio) =>
      Math.abs(el.getBoundingClientRect().width / Math.max(160, el.closest(".reader-pdf-continuous-scroll")!.clientWidth - 24) - lockedRatio), expected)).toBeLessThan(.04);
    await zoom.selectOption("0");
    await expect(lock).toHaveAttribute("aria-pressed", "false");
    await openPreviewReaderPanel(preview, "PDF", "查找");
    await preview.getByRole("textbox", { name: "PDF 查找文本" }).fill("Term");
    await preview.getByRole("button", { name: "PDF 区分大小写" }).click();
    await preview.getByRole("button", { name: "PDF 全词匹配" }).click();
    await preview.getByRole("button", { name: "查找", exact: true }).click();
    const matches = preview.getByLabel("PDF 查找结果").getByRole("button");
    await expect(matches).toHaveCount(1);
    await matches.click();
    await expect(continuous.locator("mark.reader-pdf-found")).toHaveText("Term");
    await preview.getByRole("button", { name: "PDF 区分大小写" }).click();
    await expect(matches).toHaveCount(0);
    await preview.getByRole("button", { name: "查找", exact: true }).click();
    await expect(matches).toHaveCount(2);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("EPUB 目录筛选保留层级，专注模式和背景色适用于整页阅读", async ({ page }) => {
  const { createEpubFixture } = await import("../helpers/reader-fixtures");
  const { unzipSync, zipSync, strToU8, strFromU8 } = await import("fflate");
  const files = unzipSync(createEpubFixture());
  const path = "OEBPS/chapter-2.xhtml";
  const spacer = `<p>${"Chapter paragraph with several words to test reflow at a narrower reading width. ".repeat(4)}</p>`.repeat(50);
  files[path] = strToU8(strFromU8(files[path]).replace("</body>", `${spacer}<p id="术语"> Term <em>term</em> terminal </p>${spacer}</body>`));
  const nav = "OEBPS/nav.xhtml";
  files[nav] = strToU8(strFromU8(files[nav]).replace("继续阅读</a></li>", `继续阅读</a></li><li><a href="chapter-2.xhtml#${encodeURIComponent("术语")}">术语示例</a></li>`));
  const folder = await mkdtemp(join(tmpdir(), "nr-epub-focus-outline-"));
  try {
    await writeFile(join(folder, "book.epub"), zipSync(files));
    await page.addInitScript(() => localStorage.setItem("cross:palette", "paper"));
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照").setInputFiles(folder);
    await page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^book\.epub/ }).dblclick();
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    const toc = preview.getByRole("button", { name: "EPUB 目录", exact: true });
    const frame = preview.frameLocator('iframe[title="EPUB 内容"]');
    await expect(frame.getByRole("heading", { name: "第一章" })).toBeVisible();
    await toc.click();
    const outline = preview.getByRole("region", { name: "EPUB 目录面板", exact: true });
    await outline.getByRole("button", { name: "折叠 开始阅读", exact: true }).click();
    await expect(outline.getByRole("button", { name: "继续阅读", exact: true })).toHaveCount(0);
    const filter = outline.getByRole("searchbox", { name: "筛选 EPUB 目录" });
    await filter.fill("继续");
    await expect(outline.getByRole("button", { name: "开始阅读", exact: true })).toBeVisible();
    await expect(outline.getByRole("button", { name: "继续阅读", exact: true })).toBeVisible();
    await filter.press("Escape");
    await expect(outline.getByRole("button", { name: "继续阅读", exact: true })).toHaveCount(0);
    await filter.fill("继续");
    await filter.press("Enter");
    await expect(frame.getByRole("heading", { name: "第二章" })).toBeVisible();
    await expect(outline).toBeHidden();
    await expect(toc).toBeFocused();
    await toc.click();
    await filter.fill("术语");
    await filter.press("Enter");
    await expect(frame.locator('[id="术语"]')).toBeInViewport();
    await toc.click();
    await expect(outline.getByRole("button", { name: "术语示例", exact: true })).toHaveAttribute("aria-current", "location");
    const marker = frame.locator('[id="术语"]');
    const height = () => marker.evaluate(el => el.getBoundingClientRect().top);
    const readerWidth = () => marker.evaluate(el => el.ownerDocument.defaultView!.innerWidth);
    const previousTop = await height();
    const beforePin = await readerWidth();
    await outline.getByRole("button", { name: "固定 EPUB 目录", exact: true }).click();
    await expect(outline).toHaveAttribute("data-pinned", "true");
    await expect.poll(readerWidth).toBeLessThan(beforePin - 200);
    await expect.poll(async () => Math.abs((await height()) - previousTop)).toBeLessThan(36);
    const afterPin = await readerWidth();
    await preview.getByRole("separator", { name: "阅读侧栏宽度" }).press("ArrowRight");
    await expect.poll(readerWidth).toBeLessThan(afterPin - 12);
    await expect.poll(async () => Math.abs((await height()) - previousTop)).toBeLessThan(36);
    await outline.getByRole("button", { name: "隐藏 EPUB 目录", exact: true }).click();
    await expect(outline).toBeHidden();
    await openPreviewReaderPanel(preview, "EPUB", "阅读设置");
    const color = preview.getByLabel("自定义 EPUB 背景色");
    await color.fill("#c3d6b4");
    await expect.poll(() => frame.locator("html").evaluate(el => getComputedStyle(el).backgroundColor)).toBe("rgb(195, 214, 180)");
    await preview.getByRole("button", { name: "进入 EPUB 专注模式" }).click();
    await expect(preview).toHaveAttribute("data-reader-focus", "epub");
    await expect(toc).toBeHidden();
    await expect(frame.getByRole("heading", { name: "第二章" })).toBeVisible();
    await frame.getByRole("heading", { name: "第二章" }).click();
    await page.keyboard.press("ControlOrMeta+f");
    const search = preview.getByRole("textbox", { name: "EPUB 全书查找" });
    await expect(search).toBeFocused();
    await search.fill("Term");
    await preview.getByRole("button", { name: "EPUB 区分大小写" }).click();
    await preview.getByRole("button", { name: "EPUB 全词匹配" }).click();
    await preview.getByRole("button", { name: "查找", exact: true }).click();
    const matches = preview.getByLabel("EPUB 查找结果").getByRole("button");
    await expect(matches).toHaveCount(1);
    await matches.click();
    await expect(frame.locator("mark.epub-search-current")).toHaveText("Term");
    await frame.getByRole("heading", { name: "第二章" }).click();
    await page.keyboard.press("Escape");
    await expect(preview).toHaveAttribute("data-reader-focus", "epub");
    await expect(search).toBeHidden();
    await expect(preview.locator('input[aria-label="EPUB 全书查找"]')).toHaveValue("Term");
    await page.keyboard.press("Escape");
    await expect(preview).not.toHaveAttribute("data-reader-focus", "epub");
    await preview.getByRole("button", { name: "返回文件浏览", exact: true }).click();
    await page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^book\.epub/ }).dblclick();
    await openPreviewReaderPanel(preview, "EPUB", "阅读设置");
    await expect(color).toHaveValue("#c3d6b4");
    await expect(frame.getByRole("heading", { name: "第二章" })).toBeVisible();
    await preview.getByRole("button", { name: "恢复默认背景" }).click();
    await expect.poll(() => frame.locator("html").evaluate(el => getComputedStyle(el).backgroundColor)).toBe("rgb(255, 253, 249)");
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("PDF 与 EPUB 可以实际打开超过原先 32 MiB 上限的文件", async ({ page }) => {
  const { createPdfFixture, createEpubFixture } = await import("../helpers/reader-fixtures");
  const { unzipSync, zipSync } = await import("fflate");
  const folder = await mkdtemp(join(tmpdir(), "nr-reader-large-"));
  try {
    const pdf = createPdfFixture();
    const oldXref = /startxref\s+(\d+)/.exec(pdf.toString())![1];
    const target = await open(join(folder, "large.pdf"), "w");
    try {
      await target.write(pdf);
      const trailer = Buffer.from(`\nstartxref\n${oldXref}\n%%EOF\n`);
      await target.write(trailer, 0, trailer.length, 34 * 1024 * 1024);
    } finally { await target.close(); }
    const epub = unzipSync(createEpubFixture());
    await writeFile(join(folder, "large.epub"), zipSync({ ...epub, "large-stored.bin": [new Uint8Array(34 * 1024 * 1024), { level: 0 }],
      "expanded.bin": new Uint8Array(32 * 1024 * 1024) }, { level: 1 }));
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照").setInputFiles(folder);
    const left = page.getByRole("region", { name: "左侧目录", exact: true });
    await left.getByRole("option", { name: /^large\.pdf/ }).click();
    await page.getByRole("button", { name: "快速预览", exact: true }).click();
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    await expect(preview.locator('.page[data-page-number="1"] .textLayer')).toContainText("Nine Rings PDF MVP", { timeout: 12000 });
    await left.getByRole("option", { name: /^large\.epub/ }).click();
    await expect(preview.frameLocator('iframe[title="EPUB 内容"]').getByRole("heading", { name: "第一章" })).toBeVisible({ timeout: 12000 });
  } finally { await rm(folder, { recursive: true, force: true }); }
});

for (const quick of [true, false]) test("EPUB 分页按实际栏宽翻页，跨章、查找与改变排版后保留正文位置 quick=" + quick, async ({ page }) => {
  const { createEpubFixture } = await import("../helpers/reader-fixtures");
  const { unzipSync, strFromU8 } = await import("fflate");
  const files = unzipSync(createEpubFixture());
  const paragraphs = Array.from({ length: 80 }, (_, i) =>
    `<p id="p${i}">段落编号${i}。${"在不同的章节中阅读时，改变窗口和字体大小应保持正文的位置。".repeat(2)}</p>`).join("");
  files["OEBPS/chapter-1.xhtml"] = strToU8(strFromU8(files["OEBPS/chapter-1.xhtml"])
    .replace("<p>这是", '<a href="#p79">跳到章末</a><p>这是').replace("</body>", paragraphs + "</body>"));
  const folder = await mkdtemp(join(tmpdir(), "cross-epub-pages-"));
  try {
    await writeFile(join(folder, "book.epub"), zipSync(files));
    await page.setViewportSize({ width: 1300, height: 880 });
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
    const file = page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^book.epub/ });
    const open = async () => {
      if (quick) {
        await file.click();
        await page.getByRole("button", { name: "快速预览", exact: true }).click();
      } else await file.dblclick();
    };
    await open();
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    const frame = preview.frameLocator('iframe[title="EPUB 内容"]');
    const next = preview.getByRole("button", { name: "EPUB 下一页", exact: true });
    const previous = preview.getByRole("button", { name: "EPUB 上一页", exact: true });
    const position = preview.locator(".reader-epub-page-controls");
    const visibleIds = () => frame.locator("body").evaluate(body =>
      Array.from(body.querySelectorAll("p[id^=p]")).filter(p => [...p.getClientRects()].some(
        rect => rect.left >= 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight,
      )).map(p => p.id));
    await expect(frame.getByRole("heading", { name: "第一章" })).toBeVisible();
    await openPreviewReaderPanel(preview, "EPUB", "阅读设置");
    const mode = preview.getByRole("combobox", { name: "EPUB 阅读方式" });
    await expect(mode).toHaveValue("scroll");
    await mode.selectOption("paged");
    await preview.getByRole("button", { name: "EPUB 阅读设置", exact: true }).click();
    await expect(next).toBeEnabled();
    await expect(previous).toBeDisabled();
    await expect(position).toContainText(/第1\/\d+页/);
    await next.click();
    await expect(position).toContainText("第2/");
    expect(await copyReadingPosition(page, preview)).toMatch(/^book\.epub · 第 1 章 · .+ · 本章第 2 页$/);
    await expect.poll(() => frame.locator("body").evaluate(el => Math.abs(el.scrollLeft - innerWidth))).toBeLessThan(2);
    await frame.locator("body").click({ position: { x: 14, y: 85 } });
    await page.keyboard.press("PageUp");
    await expect(position).toContainText("第1/");
    await frame.getByRole("link", { name: "跳到章末" }).click();
    await expect.poll(visibleIds).toContain("p79");
    await next.click();
    await expect(frame.getByRole("heading", { name: "第二章" })).toBeVisible();
    await expect(position).toContainText("第1/");
    await previous.click();
    await expect.poll(visibleIds).toContain("p79");
    await openPreviewReaderPanel(preview, "EPUB", "查找");
    await preview.getByRole("textbox", { name: "EPUB 全书查找" }).fill("段落编号37。");
    await preview.getByRole("button", { name: "查找", exact: true }).click();
    await preview.getByLabel("EPUB 查找结果").getByRole("button").click();
    await expect.poll(visibleIds).toContain("p37");
    await openPreviewReaderPanel(preview, "EPUB", "书签");
    await preview.getByRole("button", { name: "添加阅读书签", exact: true }).click();
    await preview.getByRole("button", { name: "EPUB 书签", exact: true }).click();
    const savedPage = (await position.innerText()).trim();
    const firstId = (await visibleIds())[0];
    expect(firstId).toBeTruthy();
    await next.click();
    await expect(position).not.toContainText(savedPage);
    await openPreviewReaderPanel(preview, "EPUB", "书签");
    await preview.locator(".file-browser-reader-bookmark-list button").first().click();
    await expect(position).toContainText(savedPage);
    await expect.poll(visibleIds).toContain(firstId);
    await preview.getByRole("combobox", { name: "EPUB 字号", exact: true }).selectOption("150");
    await expect(position).not.toContainText(savedPage);
    await expect.poll(visibleIds).toContain(firstId);
    const beforeResize = (await visibleIds())[0];
    for (const width of [1240, 1190, 1120, 1080]) {
      await page.setViewportSize({ width, height: width - 350 });
      await frame.locator("body").evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    await expect.poll(visibleIds).toContain(beforeResize);
    const beforeClose = (await position.innerText()).trim();
    const close = preview.getByRole("button", { name: quick ? "关闭快速预览" : "返回文件浏览", exact: true });
    await close.click();
    await open();
    await expect(position).toContainText(beforeClose);
    const beforeSwitch = (await visibleIds())[0];
    await openPreviewReaderPanel(preview, "EPUB", "阅读设置");
    await mode.selectOption("scroll");
    await expect(position).toHaveCount(0);
    await expect.poll(() => frame.locator("body").evaluate(() => scrollY)).toBeGreaterThan(400);
    await expect.poll(visibleIds).toContain(beforeSwitch);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("EPUB 排版预设跨书复用并保留本书位置、书签和阅读模式", async ({ page }) => {
  const { createEpubFixture } = await import("../helpers/reader-fixtures");
  const { unzipSync, strFromU8 } = await import("fflate");
  const folder = await mkdtemp(join(tmpdir(), "cross-epub-preset-"));
  try {
    const files = unzipSync(createEpubFixture());
    files["OEBPS/chapter-1.xhtml"] = strToU8(strFromU8(files["OEBPS/chapter-1.xhtml"]).replace("</body>",
      Array.from({ length: 80 }, (_, i) => `<p id="para-${i}">这是第${i}个段落，测试更改排版后正文的位置。</p>`).join("") + "</body>"));
    await writeFile(join(folder, "A.epub"), createEpubFixture());
    await writeFile(join(folder, "B.epub"), zipSync(files));
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
    const left = page.getByRole("region", { name: "左侧目录", exact: true });
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    const frame = preview.frameLocator('iframe[title="EPUB 内容"]');
    const settings = () => openPreviewReaderPanel(preview, "EPUB", "阅读设置");
    const button = (name: string) => preview.getByRole("button", { name, exact: true });
    const select = (name: string) => preview.getByRole("combobox", { name, exact: true });
    await left.getByRole("option", {name:/^A\.epub/}).click();
    await page.getByRole("button", { name: "快速预览", exact: true }).click();
    await expect(frame.getByRole("heading", { name: "第一章" })).toBeVisible();
    await settings();
    await select("EPUB 字号").selectOption("150");
    await select("EPUB 行距").selectOption("2");
    await select("EPUB 页边距").selectOption("8");
    await select("EPUB 配色").selectOption("dark");
    await preview.getByLabel("自定义 EPUB 背景色").fill("#132435");
    await preview.getByLabel("EPUB 排版预设名称").fill("夜读");
    await button("保存当前排版").click();
    await expect(select("选择 EPUB 排版预设")).toHaveValue("夜读");
    await preview.getByLabel("EPUB 排版预设名称").fill("夜读");
    await button("保存当前排版").click();
    await expect(preview.getByRole("alert")).toContainText("同名");
    await button("关闭快速预览").click();
    await left.getByRole("option", {name:/^B\.epub/}).dblclick();
    await expect(frame.locator("#para-5")).toBeVisible();
    await settings();
    await expect(select("EPUB 字号")).toHaveValue("100");
    await select("EPUB 阅读方式").selectOption("paged");
    await button("EPUB 阅读设置").click();
    await button("EPUB 下一页").click();
    await expect(preview.locator(".reader-epub-page-controls")).toContainText("第2/");
    const visible = () => frame.locator("body").evaluate(body => Array.from(body.querySelectorAll("p[id^=para]"))
      .filter(p=>[...p.getClientRects()].some(r=>r.left>=0 && r.left < innerWidth)).map(p=>p.id));
    const before = (await visible())[0];
    expect(before).toBeTruthy();
    await openPreviewReaderPanel(preview, "EPUB", "书签");
    await button("添加阅读书签").click();
    await settings();
    await select("选择 EPUB 排版预设").selectOption("夜读");
    await button("应用预设").click();
    await expect(select("EPUB 字号")).toHaveValue("150");
    await expect(select("EPUB 行距")).toHaveValue("2");
    await expect(select("EPUB 页边距")).toHaveValue("8");
    await expect(select("EPUB 配色")).toHaveValue("dark");
    await expect(select("EPUB 阅读方式")).toHaveValue("paged");
    await expect.poll(() => frame.locator("html").evaluate(el => getComputedStyle(el).backgroundColor)).toBe("rgb(19, 36, 53)");
    await expect.poll(visible).toContain(before);
    await button("应用预设").click();
    await button("删除预设").click();
    await button("取消").click();
    await button("删除预设").click();
    await button("确认删除").click();
    await expect(select("选择 EPUB 排版预设")).toHaveCount(0);
    await openPreviewReaderPanel(preview, "EPUB", "书签");
    await expect(button("删除阅读书签 1")).toBeVisible();
    await button("EPUB 书签").click();
    const position = preview.locator(".reader-epub-page-controls");
    const label = await position.innerText();
    await button("EPUB 下一页").click();
    await expect(position).not.toContainText(label);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

for (const paged of [false, true]) test("EPUB 本地朗读逐句高亮，暂停、换章和关闭会终止过期请求 paged=" + paged, async ({ page }) => {
  const { createEpubFixture } = await import("../helpers/reader-fixtures");
  const { unzipSync } = await import("fflate");
  const files = unzipSync(createEpubFixture());
  files["OEBPS/chapter-1.xhtml"] = strToU8(`<html xmlns="http://www.w3.org/1999/xhtml">
    <head><title>声音</title></head><body><h1>第一章</h1><script>alert("unsafe")</script>
    <p hidden="">隐藏。</p><p aria-hidden="true">跳过。</p><p>跨<em>内联</em>文字。第二句。</p></body></html>`);
  const folder = await mkdtemp(join(tmpdir(), "cross-epub-voice-"));
  try {
    await page.addInitScript(() => {
      const voices = [
        { name: "Remote", voiceURI: "cloud", lang: "en", localService: false, default: true },
        { name: "Local", voiceURI: "device", lang: "zh-CN", localService: true, default: false },
      ];
      const data = (window as any).__voice = { events: [] as string[], local: false, finish: () => {}, old: () => {} };
      const synth = Object.assign(new EventTarget(), {
        paused: false, speaking: false, pending: false,
        getVoices: () => data.local ? voices : voices.slice(0, 1),
        speak(item: SpeechSynthesisUtterance) {
          this.speaking = true;
          data.events.push([item.voice?.voiceURI, item.rate, item.text].join("/"));
          const done = item.onend;
          data.finish = () => { this.speaking = false; done?.call(item, {} as SpeechSynthesisEvent); };
          data.old = () => done?.call(item, {} as SpeechSynthesisEvent);
        },
        pause() { this.paused = true; data.events.push("pause"); },
        resume() { this.paused = false; data.events.push("resume"); },
        cancel() { this.speaking = false; this.paused = false; data.events.push("cancel"); },
      });
      Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
      Object.defineProperty(window, "SpeechSynthesisUtterance", { value: class { constructor(public text: string) {} }, configurable: true });
    });
    await writeFile(join(folder, "voice.epub"), zipSync(files));
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(folder);
    const file = page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^voice.epub/ });
    if (paged) await file.dblclick();
    else { await file.click(); await page.getByRole("button", { name: "快速预览", exact: true }).click(); }
    const preview = page.getByRole("region", { name: "快速预览", exact: true });
    const frame = preview.frameLocator('iframe[title="EPUB 内容"]');
    const events = () => page.evaluate(() => (window as any).__voice.events as string[]);
    const finish = () => page.evaluate(() => (window as any).__voice.finish());
    const read = preview.getByRole("button", { name: "从当前位置朗读" });
    const marked = () => frame.locator("body").evaluate(body => {
      const highlights = CSS.highlights?.get("epub-spoken");
      return highlights ? Array.from(highlights).map(r => r.toString()).join("") : body.querySelector("[data-epub-spoken]")?.textContent ?? "";
    });
    await expect(frame.getByRole("heading", { name: "第一章" })).toBeVisible();
    await openPreviewReaderPanel(preview, "EPUB", "阅读设置");
    await expect(preview.getByText(/没有可用的本地语音/)).toBeVisible();
    await expect(read).toHaveCount(0);
    await page.evaluate(() => {
      (window as any).__voice.local = true;
      speechSynthesis.dispatchEvent(new Event("voiceschanged"));
    });
    if (paged) await preview.getByLabel("EPUB 阅读方式").selectOption("paged");
    await expect(preview.getByLabel("朗读声音").locator("option")).toHaveCount(1);
    await preview.getByLabel("朗读语速").selectOption("1.25");
    expect(await events()).toEqual([]);
    await read.click();
    await expect.poll(events).toEqual(["device/1.25/第一章"]);
    await expect.poll(marked).toBe("第一章");
    await preview.getByRole("button", { name: "暂停朗读" }).click();
    await preview.getByRole("button", { name: "继续朗读" }).click();
    await finish();
    await expect.poll(events).toEqual(["device/1.25/第一章", "pause", "resume", "device/1.25/跨内联文字。"]);
    await expect.poll(marked).toContain("跨内联文字。");
    await finish();
    await expect.poll(events).toContain("device/1.25/第二句。");
    await finish();
    await expect(preview.getByText("本章朗读结束。")).toBeVisible();
    await expect.poll(marked).toBe("");
    await openPreviewReaderPanel(preview, "EPUB", "阅读设置");
    await read.click();
    await expect(preview.getByRole("button", { name: "暂停朗读" })).toBeEnabled();
    await preview.getByRole("button", { name: "EPUB 下一章" }).click();
    await expect(frame.getByRole("heading", { name: "第二章" })).toBeVisible();
    await page.evaluate(() => (window as any).__voice.old());
    await expect(preview.getByRole("group", { name: "EPUB 朗读" })).toHaveCount(0);
    await expect.poll(events).toContain("cancel");
    await openPreviewReaderPanel(preview, "EPUB", "阅读设置");
    await read.click();
    await expect.poll(events).toContain("device/1.25/第二章");
    await preview.getByRole("button", { name: paged ? "返回文件浏览" : "关闭快速预览", exact: true }).click();
    await expect.poll(async () => (await events()).filter(v => v === "cancel")).toHaveLength(2);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test("EPUB 全书查找、脚注弹层、排版和章节位置共用阅读导航", async ({ page }) => {
  const { createEpubFixture } = await import("../helpers/reader-fixtures");
  const { unzipSync, zipSync, strToU8, strFromU8 } = await import("fflate");
  const files=unzipSync(createEpubFixture());
  files["OEBPS/chapter-1.xhtml"]=strToU8(strFromU8(files["OEBPS/chapter-1.xhtml"]).replace("</body>",'<a role="doc-noteref" href="chapter-2.xhtml#note">查看脚注</a><p>跨<span>内联</span><em>节点</em>搜索。</p></body>'));
  files["OEBPS/chapter-2.xhtml"]=strToU8(strFromU8(files["OEBPS/chapter-2.xhtml"]).replace("</body>",'<aside id="note" role="doc-footnote">这是独立的脚注说明。</aside></body>'));
  const folder=await mkdtemp(join(tmpdir(),"nr-epub-tools-"));
  try {
    await writeFile(join(folder,"book.epub"),zipSync(files));
    await page.goto("/cross.html");await page.getByLabel("选择目录快照",{exact:true}).setInputFiles(folder);
    await page.getByRole("region",{name:"左侧目录",exact:true}).getByRole("option",{name:/^book.epub/}).click();
    await page.getByRole("button",{name:"快速预览",exact:true}).click();
    const preview=page.getByRole("region",{name:"快速预览",exact:true}),frame=preview.frameLocator('iframe[title="EPUB 内容"]');
    await expect(frame.getByRole("heading",{name:"第一章",exact:true})).toBeVisible();
    await frame.getByRole("link",{name:"查看脚注",exact:true}).click();
    const note=preview.getByRole("dialog",{name:"EPUB 脚注",exact:true});await expect(note).toContainText("这是独立的脚注说明");
    await note.press("Escape");await expect(note).toHaveCount(0);await expect(preview).toBeVisible();
    await openPreviewReaderPanel(preview, "EPUB", "阅读设置");
    await preview.getByRole("combobox",{name:"EPUB 配色",exact:true}).selectOption("dark");
    await expect.poll(()=>frame.locator("html").evaluate(element=>getComputedStyle(element).backgroundColor)).toBe("rgb(32, 33, 36)");
    await preview.getByRole("combobox",{name:"EPUB 行距",exact:true}).selectOption("2.2");
    await preview.getByRole("combobox",{name:"EPUB 页边距",exact:true}).selectOption("8");
    await openPreviewReaderPanel(preview, "EPUB", "查找");
    await preview.getByRole("textbox",{name:"EPUB 全书查找",exact:true}).fill("章节末尾内容");
    await preview.getByRole("button",{name:"查找",exact:true}).click();
    await preview.getByLabel("EPUB 查找结果").getByRole("button").click();
    await expect(frame.locator("mark.epub-search-current")).toHaveText("章节末尾内容");
    await openPreviewReaderPanel(preview, "EPUB", "书签");
    await preview.getByRole("button",{name:"添加阅读书签",exact:true}).click();
    await preview.getByRole("button",{name:"返回阅读位置",exact:true}).click();
    await expect(frame.getByRole("heading",{name:"第一章",exact:true})).toBeVisible();
    await preview.getByRole("button",{name:"EPUB 下一章",exact:true}).click();
    await expect.poll(()=>frame.locator("body").evaluate(element=>element.ownerDocument.defaultView!.scrollY)).toBeGreaterThan(500);
    await preview.getByRole("button",{name:"关闭快速预览",exact:true}).click();
    expect(await simulateEarlierReaderBookmarkRevision(page)).toEqual([
      expect.objectContaining({ chapterPath: "OEBPS/chapter-2.xhtml" }),
    ]);
    await page.getByRole("button",{name:"快速预览",exact:true}).click();
    await expect(frame.getByRole("heading", { name: "第二章", exact: true })).toBeVisible();
    await preview.getByRole("button", { name: "EPUB 上一章", exact: true }).click();
    await expect(frame.getByRole("heading", { name: "第一章", exact: true })).toBeVisible();
    await openPreviewReaderPanel(preview, "EPUB", "书签");
    await preview.getByRole("button", { name: /已定位到章节/ }).click();
    await expect(frame.getByRole("heading", { name: "第二章", exact: true })).toBeVisible();
    await openPreviewReaderPanel(preview, "EPUB", "阅读设置");
    await expect(preview.getByRole("combobox",{name:"EPUB 配色",exact:true})).toHaveValue("dark");
    await expect(preview.getByRole("combobox",{name:"EPUB 行距",exact:true})).toHaveValue("2.2");
    await openPreviewReaderPanel(preview, "EPUB", "查找");
    await preview.getByRole("textbox",{name:"EPUB 全书查找",exact:true}).fill("跨内联节点");
    await preview.getByRole("button",{name:"查找",exact:true}).click();
    await preview.getByLabel("EPUB 查找结果").getByRole("button").click();
    await expect.poll(async()=>(await frame.locator("mark.epub-search-current").allTextContents()).join("")).toBe("跨内联节点");
    await page.screenshot({path:"/tmp/nr-reader-epub-search.png"});

  } finally {await rm(folder,{recursive:true,force:true});}
});

for (const markdown of [false, true]) test(`内置编辑器标题和标签共用可选择复制的文档属性，Markdown=${markdown}`, async ({ page }) => {
  const name = markdown ? "guide.md" : "alpha.c";
  await setupIndependentEditor(page, { [name]: markdown ? "# Guide\n" : "int alpha;\n" }, name);
  const title = page.getByRole("button", { name: `${name}的文档属性`, exact: true });
  const info = page.getByRole("dialog", { name: `${name} 的文档属性`, exact: true });
  const clickTitleBlank = async () => {
    const blank = await title.evaluate(element => {
      const text = document.createRange();
      text.selectNodeContents(element);
      const name = text.getBoundingClientRect();
      const field = element.closest(".note-title-field")!.getBoundingClientRect();
      return { x: (name.right + field.right) / 2, y: name.top + name.height / 2, available: field.right - name.right };
    });
    expect(blank.available).toBeGreaterThan(16);
    await page.mouse.click(blank.x, blank.y);
    await expect(info).toHaveCount(0);
    await expect(title).toHaveAttribute("aria-expanded", "false");
  };
  await clickTitleBlank();
  await title.click();
  await expect(title).toHaveAttribute("aria-expanded", "true");
  const times = await page.evaluate(() => {
    const format = new Intl.DateTimeFormat(undefined, {
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    return [1600000000000, 1600000300000].map(time => format.format(time));
  });
  for (const time of times) await expect(info).toContainText(time);
  const content = info.locator(".document-info-card");
  await expect(content).toContainText(`/root/${name}`);
  await expect(info.locator(".document-info-card-title").getByRole("button", { name: "复制文档属性" })).toBeVisible();
  await expect(info.getByRole("button")).toHaveCount(1);
  const titleInfo = await content.innerText();
  await title.click();
  await expect(info).toHaveCount(0);
  await title.click();
  await expect(info).toBeVisible();
  await clickTitleBlank();

  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async (text: string) => {
      document.documentElement.dataset.copiedProperties = text;
    } });
  });
  const tab = page.getByRole("tab", { name, exact: true });
  await tab.hover();
  const hover = page.getByRole("region", { name: `${name} 的文档属性`, exact: true });
  await expect(hover.locator(".document-info-card")).toHaveText(titleInfo, { useInnerText: true });
  const path = hover.getByText(`/root/${name}`, { exact: true });
  const bounds = await path.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const { left, right, top, height } = range.getBoundingClientRect();
    return { left, right, y: top + height / 2 };
  });
  await page.mouse.move(bounds.left, bounds.y);
  await page.mouse.down();
  await page.mouse.move(bounds.right + 1, bounds.y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toContain("/root/");
  await expect(hover.getByRole("button")).toHaveCount(1);
  await hover.locator(".document-info-card-title").getByRole("button", { name: "复制文档属性" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-copied-properties", `/root/${name}`);
  await page.keyboard.press("Escape");
  await expect(hover).toHaveCount(0);
  await displayWorkbenchPalette(page, "calm");
  await page.getByRole("button", { name: markdown ? "点击设为可编辑" : "允许编辑", exact: true }).click();
  await clickTitleBlank();
  await title.press("Enter");
  await expect(info).toBeVisible();
  await clickTitleBlank();
  if (markdown) {
    await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
    await clickTitleBlank();
    await title.click();
    await expect(info).toBeVisible();
  }
});

for (const rendered of [false, true]) test(`Editor 只读正文输入与粘贴闪亮标题而不修改文件 rendered=${rendered}`, async ({ page }) => {
  const name = rendered ? "guide.md" : "code.c";
  if (rendered) await page.addInitScript(() => localStorage.setItem("cross:palette", "paper"));
  await setupIndependentEditor(page, { [name]: rendered ? "# Guide\n\noriginal" : "int original;" }, name);
  const workspace = page.getByRole("region", { name: "文件源码工作区" });
  const body = workspace.locator(rendered ? ".ProseMirror:visible" : ".cm-content:visible");
  const title = workspace.locator(rendered ? ".note-title-row:visible" : ".local-file-titlebar:visible");
  await expect(body).toContainText("original");
  await body.click();
  await page.keyboard.press("ArrowRight");
  await expect(workspace).not.toHaveAttribute("data-readonly-edit-attempt");
  await page.keyboard.press("q");
  await expect(title).toHaveCSS("animation-name", "workbench-readonly-title-pulse");
  await expect(workspace.getByText("文件处于只读状态", { exact: true })).toHaveCount(1);
  await expect(body).not.toContainText("q");
  await expect(workspace).not.toHaveAttribute("data-readonly-edit-attempt");
  await pasteEditorText(body, "injected");
  await expect(title).toHaveCSS("animation-name", "workbench-readonly-title-pulse");
  await expect(body).not.toContainText("injected");
  await page.getByRole("button", { name: rendered ? "点击设为可编辑" : "允许编辑", exact: true }).click();
  await body.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" edited");
  await expect(body).toContainText("edited");
  await expect(workspace).not.toHaveAttribute("data-readonly-edit-attempt");
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

for (const style of ["light", "calm"]) test(`独立编辑器右键标题级别子菜单贴近菜单项展开 ${style}`, async ({ page }) => {
  await page.addInitScript(style => localStorage.setItem("cross:palette", style), style);
  await setupIndependentEditor(page, { "alpha.c": "int alpha;", "guide.md": "# 一级\n\n正文\n\n## 二级\n\n正文\n\n### 三级\n\n正文\n" });
  await page.getByRole("button", { name: "切换编辑文件", exact: true }).click();
  await page.getByRole("button", { name: "guide.md", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-workbench-palette", style);
  const content = page.locator(".ProseMirror:visible");
  await expect(content).toContainText("一级");
  for (const x of [20, 1000]) await expectFoldContextSubmenu(page, content, x);
});

async function openWorkbenchEditorSettings(page: Page) {
  await expect(page.getByRole("button", { name: "外观设置", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "编辑器设置", exact: true }).click();
  return page.getByRole("dialog", { name: "编辑器设置", exact: true });
}

async function expectSettingsBackgroundPreview(page: Page, dialog: Locator, checkBlur = false) {
  const overlay = page.locator(".settings-preview-backdrop");
  const panel = overlay.locator(":scope > :is(.workspace-dialog, .editor-appearance-panel)");
  await expect(dialog).toBeVisible();
  const bounds = (await panel.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(bounds.x).toBeGreaterThan(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height + 1);
  expect(await panel.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  const edge = { x: Math.max(1, bounds.x / 2), y: viewport.height / 2 };
  await expect.poll(() => settingsBackdropFilter(overlay)).toBe("blur(2px)");
  await page.mouse.click(edge.x, edge.y);
  await expect(dialog).toBeVisible();
  await page.mouse.move(edge.x, edge.y);
  await page.mouse.down();
  await expect(overlay).toHaveCSS("opacity", "0");
  await expect.poll(() => settingsBackdropFilter(overlay)).toBe("none");
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  await expect(overlay).toHaveCSS("opacity", "0");
  if (checkBlur) {
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(overlay).toHaveCSS("opacity", "1");
  }
  await page.mouse.up();
  await expect(overlay).toHaveCSS("opacity", "1");
  await expect.poll(() => settingsBackdropFilter(overlay)).toBe("blur(2px)");
  await expect(dialog).toBeVisible();
}

for (const { width, palette } of [{ width: 1280, palette: "light" }, { width: 390, palette: "mono-aware" }]) {
  test(`Cross 各设置弹层可按住背景预览，${width}px ${palette}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.addInitScript(palette => localStorage.setItem("cross:palette", palette), palette);
    await page.goto("/cross.html");
    await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
    const left = page.getByRole("region", { name: "左侧目录", exact: true });
    await expect(left.getByRole("option", { name: /^alpha.c/ })).toBeVisible();
    for (const [trigger, title] of [["文件列表展示", "文件列表展示"], ["文件浏览快捷键", "文件浏览快捷键"], ["添加工具", "工具栏工具"]]) {
      if (trigger === "文件列表展示") await directoryTool(left, trigger);
      else {
        if (width < 600) await showBrowserToolbarTools(page);
        await page.getByRole("button", { name: trigger, exact: true }).click();
      }
      const dialog = page.getByRole("dialog", { name: title, exact: true });
      await expectSettingsBackgroundPreview(page, dialog);
      if (title === "工具栏工具") {
        const body = (await dialog.locator(".workbench-tool-config").boundingBox())!;
        const save = dialog.getByRole("button", { name: "保存工具", exact: true });
        await expect(save).toBeInViewport();
        expect((await save.boundingBox())!.y).toBeGreaterThanOrEqual(body.y + body.height);
      }
      await dialog.getByRole("button", { name: `关闭${title}`, exact: true }).click();
    }
    await left.getByRole("button", { name: "过滤名称", exact: true }).click();
    await left.getByRole("button", { name: "筛选选项", exact: true }).click();
    const filter = page.getByRole("dialog", { name: "筛选选项", exact: true });
    await expectSettingsBackgroundPreview(page, filter);
    await expect(filter.getByRole("group", { name: "匹配规则", exact: true })).toBeVisible();
    await expect(filter.getByRole("group", { name: "文件条件", exact: true })).toBeVisible();
    const nameBounds = (await filter.getByLabel("名称匹配").boundingBox())!;
    const typeBounds = (await filter.getByLabel("项目类型").boundingBox())!;
    if (width > 480) {
      expect(nameBounds.y).toBe(typeBounds.y);
      expect(typeBounds.x).toBeGreaterThan(nameBounds.x + nameBounds.width);
    } else {
      expect(typeBounds.y).toBeGreaterThan(nameBounds.y + nameBounds.height);
      expect(typeBounds.x).toBe(nameBounds.x);
    }
    await filter.getByText("大小和修改时间", { exact: true }).click();
    await page.setViewportSize({ width, height: 410 });
    const content = filter.locator(".file-browser-filter-content");
    const apply = filter.getByRole("button", { name: "应用筛选", exact: true });
    await expect(apply).toBeInViewport({ ratio: 1 });
    await expect.poll(() => content.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
    await content.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(filter.getByLabel("修改结束日期")).toBeInViewport({ ratio: 1 });
    await expect(apply).toBeInViewport({ ratio: 1 });
  });

  test(`Editor 各设置弹层可预览背景并保留草稿，${width}px ${palette}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.addInitScript(palette => localStorage.setItem("cross:palette", palette), palette);
    await setupIndependentEditor(page);
    const settings = await openWorkbenchEditorSettings(page);
    await expectSettingsBackgroundPreview(page, settings, true);
    await settings.getByRole("button", { name: /打开排版设置/ }).click();
    const appearance = page.getByRole("dialog", { name: "排版设置", exact: true });
    const size = appearance.getByRole("combobox", { name: "H1 字号", exact: true });
    await size.selectOption("40");
    await expectSettingsBackgroundPreview(page, appearance);
    await expect(size).toHaveValue("40");
    await appearance.getByRole("button", { name: "关闭编辑器排版", exact: true }).click();
    await settings.getByRole("button", { name: "关闭编辑器设置", exact: true }).click();
    await page.getByRole("button", { name: "代码格式风格", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "自定义 .clang-format", exact: true }).click();
    const format = page.getByRole("dialog", { name: "代码格式配置", exact: true });
    const draft = format.getByRole("textbox", { name: ".clang-format 配置", exact: true });
    await draft.fill("BasedOnStyle: LLVM");
    await expectSettingsBackgroundPreview(page, format);
    await expect(draft).toHaveValue("BasedOnStyle: LLVM");
    await format.getByRole("button", { name: "关闭代码格式配置", exact: true }).click();
  });
}

for (const palette of ["light", "calm"]) test(`编辑器排版独立保存并同步源码和渲染正文 ${palette}`, async ({ page }) => {
  await page.addInitScript(palette => localStorage.setItem("cross:palette", palette), palette);
  await setupIndependentEditor(page, { "alpha.c": "int alpha(void) { return 1; }\n", "guide.md": "# Guide\n\nFirst paragraph.\n\nSecond paragraph.\n\n```c\nint sample;\n```\n" });
  const source = page.locator(".cm-content:visible");
  await expect(source).toHaveCSS("font-size", "18px");
  await source.evaluate(element => element.setAttribute("data-typography-retained", "yes"));
  const dialog = page.getByRole("dialog", { name: "排版设置", exact: true });
  const openAppearance = async () => {
    const settings = await openWorkbenchEditorSettings(page);
    await expect(settings.getByRole("button", { name: /Vim 设置/ })).toHaveCount(0);
    await settings.getByRole("button", { name: /打开排版设置/ }).click();
  };
  const applyAppearance = async () => {
    await dialog.getByRole("button", { name: "应用到编辑器", exact: true }).click();
    await page.getByRole("button", { name: "关闭编辑器设置", exact: true }).click();
  };
  const increase = async (label: string, count: number) => {
    const button = dialog.getByRole("button", { name: `增大${label}`, exact: true });
    for (let index = 0; index < count; index++) await button.click();
  };
  await openAppearance();
  await increase("正文与标题字号", 4);
  await dialog.getByRole("combobox", { name: "正文字体", exact: true }).selectOption("serif");
  await dialog.getByRole("combobox", { name: "源码字体", exact: true }).selectOption("sans");
  await increase("行距", 3);
  await increase("正文块间距", 10);
  await expect(source).toHaveCSS("font-size", "18px");
  await dialog.getByRole("button", { name: "源码", exact: true }).click();
  await expect(dialog.getByLabel("源码模式排版预览")).toBeVisible();
  await applyAppearance();
  await expect(dialog).toHaveCount(0);
  await expect(source).toHaveCSS("font-size", "22px");
  await expect(source).toHaveCSS("line-height", "44px");
  await expect(source).toHaveAttribute("data-typography-retained", "yes");
  expect(await source.evaluate(element => getComputedStyle(element).fontFamily)).toContain("Noto Sans SC");
  const selectFile = async (name: string) => {
    await page.getByRole("button", { name: "切换编辑文件", exact: true }).click();
    await page.getByRole("button", { name, exact: true }).click();
  };
  await selectFile("guide.md");
  const paragraph = page.locator(".ProseMirror:visible > p").first();
  await expect(paragraph).toHaveCSS("font-size", "22px");
  await expect(paragraph).toHaveCSS("line-height", "44px");
  await expect(paragraph).toHaveCSS("margin-bottom", "33px");
  expect(await paragraph.evaluate(element => getComputedStyle(element).fontFamily)).toContain("Noto Serif SC");
  expect(await page.locator(".ProseMirror:visible pre").first().evaluate(element => getComputedStyle(element).fontFamily)).toMatch(/mono/i);
  // A retained inactive source session receives later preference changes too.
  await openAppearance();
  await increase("正文与标题字号", 2);
  await applyAppearance();
  await selectFile("alpha.c");
  await expect(source).toHaveCSS("font-size", "24px");
  await expect(source).toHaveAttribute("data-typography-retained", "yes");
  await expect(page.getByRole("button", { name: "保存文件", exact: true })).toBeDisabled();
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem("nine_rings_config"))).toBeNull();
  await page.reload();
  await expect(page.locator(".cm-content:visible")).toHaveCSS("font-size", "24px");
  await openAppearance();
  await dialog.getByRole("button", { name: "恢复默认排版", exact: true }).click();
  await expect(dialog.locator(".editor-appearance-preview-heading small")).toHaveText("18px · 1.7 行距");
  await applyAppearance();
  await expect(page.locator(".cm-content:visible")).toHaveCSS("font-size", "18px");
});

test("Editor 正文宽度在渲染、源码和重启间保持，窄窗口使用可用宽度", async ({ page, context }) => {
  await page.setViewportSize({ width: 1500, height: 850 });
  await page.addInitScript(() => localStorage.setItem("cross:palette", "mono-aware"));
  const markdown = "# Guide\n\n" + "Body line with a link [guide](guide.md).\n\n".repeat(50);
  await setupIndependentEditor(page, { "guide.md": markdown }, "guide.md");
  const root = page.locator("html"), workspace = page.getByRole("region", { name: "文件源码工作区" });
  const browser = await context.newPage();
  await browser.setViewportSize({ width: 1500, height: 850 });
  await browser.goto("/cross.html");
  const setWidth = async (width: string) => {
    const settings = await openWorkbenchEditorSettings(page);
    await settings.getByRole("combobox", { name: "文本宽度", exact: true }).selectOption(width);
    await settings.getByRole("button", { name: "关闭编辑器设置", exact: true }).click();
    await expect(root).toHaveAttribute("data-text-width", width);
    await expect(browser.locator("html")).toHaveAttribute("data-text-width", "wide");
  };
  await expect(root).toHaveAttribute("data-interface-style", "mono-aware");
  await expect(root).toHaveCSS("color-scheme", "light");
  const rail = (source: boolean) => measureDocumentRail(workspace, source);
  const widths = async (source: boolean) => {
    const values = [];
    for (const width of ["wide", "standard", "narrow"]) {
      await setWidth(width);
      await expect.poll(async () => {
        const track = await rail(source);
        return track.title && track.status ? track.maxDifference : Infinity;
      }).toBeLessThan(2);
      values.push((await rail(source)).width);
    }
    const [wide, standard, narrow] = values;
    expect(narrow).toBeCloseTo(690, 0);
    expect(wide).toBeGreaterThan(standard);
    expect(standard).toBeGreaterThan(narrow);
    expect(Math.abs(standard - (wide + narrow) / 2)).toBeLessThan(2);
  };
  const rendered = page.locator(".ProseMirror:visible");
  await expect(rendered).toHaveAttribute("contenteditable", "false");
  await widths(false);
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expect(rendered).toBeEditable();
  await expect.poll(async () => (await rail(false)).width).toBeCloseTo(690, 0);
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect(page.locator(".cm-content:visible")).toBeEditable();
  await widths(true);
  await page.getByRole("button", { name: "设为只读", exact: true }).click();
  await expect.poll(async () => (await rail(true)).width).toBeCloseTo(690, 0);
  await page.reload();
  await expect(root).toHaveAttribute("data-text-width", "narrow");
  await expect.poll(async () => (await rail(true)).width).toBeCloseTo(690, 0);
  const browserSettings = await openBrowserAppearance(browser);
  await browserSettings.getByRole("combobox", { name: "文本宽度", exact: true }).selectOption("narrow");
  await browserSettings.getByRole("button", { name: "关闭外观设置", exact: true }).click();
  await loadTextSnapshot(browser, "width-fixture/guide.md", markdown);
  await browser.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^guide\.md/ }).click();
  await browser.getByRole("button", { name: "快速预览", exact: true }).click();
  const preview = browser.getByRole("region", { name: "快速预览", exact: true }).locator(".markdown-preview-scroll > .ProseMirror");
  await expect(preview.getByRole("heading", { name: "Guide", exact: true })).toBeVisible();
  await expect.poll(async () => (await preview.boundingBox())!.width).toBeCloseTo(690, 0);
  await page.setViewportSize({ width: 390, height: 720 });
  await expect.poll(async () => (await rail(true)).width).toBeLessThan(390);
  await expect.poll(async () => (await rail(true)).width).toBeGreaterThan(340);
});

test("Editor 与浏览窗口各自保存外观和排版，Editor 的源码与渲染共用设置", async ({ page, context }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem("cross:interface-style")) {
      localStorage.setItem("cross:interface-style", "calm");
      localStorage.setItem("cross:interface-color-mode", "dark");
      localStorage.setItem("cross:interface-font", "serif");
    }
  });
  await setupIndependentEditor(page, { "alpha.c": "int alpha;\n", "guide.md": "# Guide\n\n## Chapter\n\nBody text.\n" });
  await page.getByRole("tab", { name: "guide.md", exact: true }).click();
  const rendered = page.locator(".ProseMirror:visible");
  await expect(rendered).toContainText("Body text.");
  const browserWindow = await context.newPage();
  await browserWindow.goto("/cross.html");
  await expect(page.locator("html")).toHaveAttribute("data-workbench-palette", "calm");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  const settings = await openWorkbenchEditorSettings(page);
  await expect(settings.getByRole("combobox", { name: "界面字体", exact: true })).toHaveValue("serif");
  await settings.getByRole("combobox", { name: "界面字体", exact: true }).selectOption("mono");
  await settings.getByRole("combobox", { name: "界面字号", exact: true }).selectOption("17");
  await settings.getByRole("combobox", { name: "工具栏图标大小", exact: true }).selectOption("22");
  await settings.getByRole("combobox", { name: "文本宽度", exact: true }).selectOption("narrow");
  await settings.getByRole("combobox", { name: "界面风格", exact: true }).selectOption("mono-aware");
  await settings.getByRole("combobox", { name: "配色", exact: true }).selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-workbench-palette", "mono-aware");
  await expect(browserWindow.locator("html")).toHaveAttribute("data-workbench-palette", "calm");
  const browserAppearance = await openBrowserAppearance(browserWindow);
  await browserAppearance.getByRole("combobox", { name: "界面风格", exact: true }).selectOption("paper");
  await browserAppearance.getByRole("combobox", { name: "配色", exact: true }).selectOption("light");
  await browserAppearance.getByRole("combobox", { name: "界面字体", exact: true }).selectOption("sans");
  await browserAppearance.getByRole("combobox", { name: "文本宽度", exact: true }).selectOption("standard");
  await expect(page.locator("html")).toHaveAttribute("data-workbench-palette", "mono-aware");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
  await expect(page.locator("html")).toHaveAttribute("data-text-width", "narrow");
  await settings.getByRole("checkbox", { name: "编辑器状态栏", exact: true }).uncheck();
  await settings.getByRole("checkbox", { name: "高亮当前行", exact: true }).uncheck();
  await settings.getByRole("checkbox", { name: "显示块编号", exact: true }).uncheck();
  await settings.getByRole("button", { name: "关闭编辑器设置", exact: true }).click();
  await expect(page.locator(".document-toolbar .toolbar-icon:visible").first()).toHaveCSS("width", "22px");
  await expect(page.locator(".editor-stats:visible")).toHaveCount(0);
  await page.getByRole("button", { name: "点击设为可编辑" }).click();
  await expect(rendered).toBeEditable();
  await expect(page.locator(".editor-stats:visible")).toHaveCount(0);

  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  const source = page.locator(".cm-content:visible");
  await expect(source).toBeEditable();
  await expect(page.locator(".markdown-source-tools .toolbar-icon:visible").first()).toHaveCSS("width", "22px");
  await expect(page.locator(".editor-stats:visible")).toHaveCount(0);
  await expect(page.locator(".cm-lineNumbers:visible")).toHaveCount(0);
  await page.getByRole("button", { name: "设为只读", exact: true }).click();
  await expect(source).not.toBeEditable();
  await page.reload();
  await expect(source).toContainText("Body text.");
  await expect(page.locator("html")).toHaveAttribute("data-workbench-palette", "mono-aware");
  await expect(page.locator(".editor-stats:visible")).toHaveCount(0);
  await expect(page.locator(".cm-lineNumbers:visible")).toHaveCount(0);
  await openWorkbenchEditorSettings(page);
  await expect(settings.getByRole("checkbox", { name: "高亮当前行", exact: true })).not.toBeChecked();
  await expect(settings.getByRole("combobox", { name: "界面风格", exact: true })).toHaveValue("mono-aware");
  await settings.getByRole("button", { name: /打开排版设置/ }).click();
  const appearance = page.getByRole("dialog", { name: "排版设置", exact: true });
  await appearance.getByRole("button", { name: "增大正文与标题字号", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(settings).toBeVisible();
  await expect(source).toHaveCSS("font-size", "18px");

  // Applying a block display draft writes only the Editor profile.
  await settings.getByRole("button", { name: /打开排版设置/ }).click();
  await appearance.getByRole("combobox", { name: "正文代码最大高度", exact: true }).selectOption("80");
  await browserWindow.evaluate(() => {
    localStorage.setItem("nr:blockWorkspaceDisplay", JSON.stringify({ relativeSourceLineNumbers: true }));
  });
  await appearance.getByRole("button", { name: "应用到编辑器", exact: true }).click();
  await expect(settings).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("nr:blockWorkspaceDisplay"))).toContain('"relativeSourceLineNumbers":true');
  expect(await page.evaluate(() => localStorage.getItem("nr:codeBlockHeightPercent"))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem("cross:standalone-editor:nr:codeBlockHeightPercent"))).toBe("80");
  await browserWindow.reload();
  await expect(browserWindow.locator("html")).toHaveAttribute("data-workbench-palette", "paper");
  await expect(browserWindow.locator("html")).toHaveAttribute("data-text-width", "standard");
});

test("双栏中点吸附、双击及键盘恢复等宽并保存比例", async ({ page }) => {
  await page.goto("/cross.html");
  const splitter = page.getByRole("separator", { name: "双栏宽度", exact: true });
  const panes = page.locator(".file-browser-panes");
  const dragTo = async (ratio: number, offset = 0) => {
    const box = (await splitter.boundingBox())!, bounds = (await panes.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 60);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * ratio + offset, box.y + 60, { steps: 8 });
    await page.mouse.up();
  };
  await dragTo(.65);
  await expect(splitter).toHaveAttribute("aria-valuenow", "65");
  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem("cross:nr:local-file-browser") ?? "{}");
    return Math.round(saved.ratio * 100);
  })).toBe(65);
  await page.reload();
  await expect(splitter).toHaveAttribute("aria-valuenow", "65");
  await dragTo(.5, 8);
  await expect(splitter).toHaveAttribute("aria-valuenow", "50");
  await dragTo(.35);
  await splitter.dblclick();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
  await expect(splitter).toHaveAttribute("aria-valuenow", "50");
  await splitter.dblclick();
  await expect(splitter).toHaveAttribute("aria-valuenow", "75");
  await splitter.dblclick();
  await expect(splitter).toHaveAttribute("aria-valuenow", "50");
  await splitter.focus();
  await page.keyboard.press("ArrowRight");
  await expect(splitter).toHaveAttribute("aria-valuenow", "55");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(splitter).toHaveCSS("outline-style", "none");
  await expect(splitter).toHaveCSS("box-shadow", "none");
  await expect(splitter).toHaveAttribute("aria-valuenow", "50");
  const widths = await page.locator(".file-browser-pane-slot").evaluateAll(elements => elements.map(element => element.getBoundingClientRect().width));
  expect(Math.abs(widths[0] - widths[1])).toBeLessThan(1);
});

test("等宽分隔线双击给另一侧的快速预览更多宽度", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/left.txt": "Left", "to/right.txt": "Right" });
  const splitter = page.getByRole("separator", { name: "双栏宽度", exact: true });
  const open = page.getByRole("button", { name: "快速预览", exact: true });
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  for (const [name, file, ratio] of [["左侧目录", /left\.txt/, "25"], ["右侧目录", /right\.txt/, "75"]] as const) {
    const list = page.getByRole("region", { name, exact: true });
    await list.getByRole("option", { name: file }).click();
    await open.click();
    await expect(preview).toBeVisible();
    await splitter.dblclick();
    await expect(splitter).toHaveAttribute("aria-valuenow", ratio);
    expect((await preview.boundingBox())!.width).toBeGreaterThan((await list.boundingBox())!.width);
    await splitter.dblclick();
    await expect(splitter).toHaveAttribute("aria-valuenow", "50");
    await open.click();
    await expect(preview).toHaveCount(0);
  }
});

for (const palette of ["light", "calm"]) test(`查找跳转浮层在源码和渲染工具栏下方 ${palette}`, async ({ page }) => {
  await page.addInitScript(palette => localStorage.setItem("cross:palette", palette), palette);
  await setupIndependentEditor(page, { "alpha.c": "int alpha(void) { return 1; }\n", "guide.md": "# Guide\n\nFirst paragraph.\n\nSecond paragraph.\n" });
  const sourceToolbar = page.getByRole("toolbar", { name: "源码编辑工具", exact: true });
  const find = sourceToolbar.getByRole("button", { name: "查找", exact: true });
  const jump = sourceToolbar.getByRole("button", { name: "跳转行", exact: true });
  await find.click();
  await expect(page.getByRole("search", { name: "源码查找与替换", exact: true })).toBeVisible();
  let box = (await find.boundingBox())!;
  await expect.poll(async () => (await page.locator(".cm-panels-top").boundingBox())!.y - box.y - box.height).toBeCloseTo(6, 0);
  await jump.click();
  await expect(page.getByRole("search", { name: "源码查找与替换", exact: true })).toHaveCount(0);
  box = (await jump.boundingBox())!;
  await expect.poll(async () => (await page.locator(".cm-panels-top").boundingBox())!.y - box.y - box.height).toBeCloseTo(6, 0);
  await jump.click();
  await expect(page.locator(".source-tool-panel")).toHaveCount(0);
  await page.getByRole("button", { name: "切换编辑文件", exact: true }).click();
  await page.getByRole("button", { name: "guide.md", exact: true }).click();
  const blockButton = page.getByRole("button", { name: "跳转块", exact: true });
  await blockButton.click();
  box = (await blockButton.boundingBox())!;
  const panel = page.getByRole("dialog", { name: "跳转块", exact: true });
  await expect.poll(async () => (await panel.boundingBox())!.y - box.y - box.height).toBeCloseTo(6, 0);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: "文档查找", exact: true }).click();
  await expect(page.getByRole("search", { name: "文档查找", exact: true })).toBeVisible();
});


test("Editor 源码查找可拖动并继续定位匹配", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int alpha;\nint beta;\nint alpha_more;" });
  await displayWorkbenchPalette(page, "calm");
  const source = page.locator(".cm-content:visible");
  await source.press("Alt+f");
  const panel = page.locator(".cm-panels-top:visible");
  const grip = panel.locator("[data-document-tool-grip]");
  await expect(grip).toBeVisible();
  const before = (await panel.boundingBox())!, title = (await grip.boundingBox())!;
  await page.mouse.move(title.x + 12, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(title.x + 80, title.y + title.height / 2 + 130, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await panel.boundingBox())!.y).toBeCloseTo(before.y + 130, 0);
  const input = panel.getByRole("textbox", { name: "查找", exact: true });
  await input.fill("beta");
  await input.press("Enter");
  await expect.poll(async () => (await sourceInfo(source)).selectionStart).toBe(15);
  await expect.poll(async () => (await panel.boundingBox())!.y).toBeCloseTo(before.y + 130, 0);
  await input.press("Escape");
  await expect(panel).toHaveCount(0);
});

test("Editor 快捷键区分源码、渲染和设置弹层", async ({ page }) => {
  await setupIndependentEditor(page, { "guide.md": "# Guide\n\nSearch this text." }, "guide.md");
  const primary = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta" : "Control");
  await expect(page.locator(".ProseMirror:visible")).toContainText("Search this text.");
  const modeKey = `${primary}+Alt+s`;
  await page.keyboard.press(modeKey);
  const source = page.locator(".cm-content:visible");
  await expect(source).toContainText("Search this text.");
  await source.press(`${primary}+f`);
  await expect(page.getByRole("search", { name: "源码查找与替换", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await source.press(`${primary}+g`);
  await expect(page.locator(".source-tool-panel:visible")).toBeVisible();
  await page.keyboard.press("Escape");
  const tools = page.getByRole("button", { name: "更多工具", exact: true });
  await expect(tools).toHaveAttribute("aria-pressed", "true");
  await source.press(`${primary}+Alt+t`);
  await expect(tools).toHaveAttribute("aria-pressed", "false");
  await source.press(`${primary}+Alt+t`);
  await expect(tools).toHaveAttribute("aria-pressed", "true");
  const settings = await openWorkbenchEditorSettings(page);
  await page.keyboard.press(modeKey);
  await expect(settings).toBeVisible();
  await expect(source).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press(modeKey);
  const rendered = page.locator(".ProseMirror:visible");
  await expect(rendered).toContainText("Search this text.");
  await rendered.focus();
  const find = page.getByRole("search", { name: "文档查找", exact: true });
  const typeKey = (key: string, isComposing: boolean) => rendered.dispatchEvent("keydown", {
    key, code: "KeyF", metaKey: primary === "Meta", ctrlKey: primary === "Control",
    isComposing, bubbles: true, cancelable: true,
  });
  await typeKey("f", true);
  await expect(find).toHaveCount(0);
  await typeKey("y", false);
  await expect(find).toHaveCount(0);
  await typeKey("а", false);
  await expect(find).toHaveCount(1);
  await page.keyboard.press("Escape");
  await rendered.press("Alt+f");
  await expect(find).toHaveCount(1);
});

test("Editor 菜单和备用快捷键只操作活动标签的可见视图", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int alpha;\nint beta;\n", "guide.md": "# Guide\n\nTarget paragraph.\n\nLast paragraph.\n" }, "alpha.c", {}, true);
  const guide = page.getByRole("tab", { name: "guide.md", exact: true });
  const alpha = page.getByRole("tab", { name: "alpha.c", exact: true });
  const jumpState = () => page.evaluate(() => (window as any).__editorMenuStates?.find((entry: { id: string }) => entry.id === "document.jump"));
  const menuJump = async () => {
    await expect.poll(async () => (await jumpState())?.enabled).toBe(true);
    await page.evaluate(() => (window as any).__editorEmit("workbench:editor-menu", "document.jump"));
  };
  await guide.click();
  const rendered = page.locator(".ProseMirror:visible");
  await expect(rendered).toContainText("Target paragraph.");
  const blockJump = page.getByRole("dialog", { name: "跳转块", exact: true });
  await guide.focus();
  await expect.poll(jumpState).toMatchObject({ enabled: true, shortcut: false });
  await guide.press("Meta+g");
  await expect(blockJump).toHaveCount(0);
  await menuJump();
  await expect(blockJump).toBeVisible();
  await page.keyboard.press("Alt+g");
  await expect(blockJump).toHaveCount(0);
  await rendered.focus();
  await expect(rendered).toBeFocused();
  await expect.poll(async () => (await jumpState())?.shortcut === false).toBe(false);
  await rendered.press("Meta+g");
  const blockNumber = blockJump.getByRole("textbox", { name: "跳转到块号", exact: true });
  await blockNumber.fill("2");
  await blockNumber.press("Enter");
  await expect(blockJump).toHaveCount(0);
  await expect(rendered.getByText("Target paragraph.", { exact: true })).toHaveClass(/ProseMirror-activeline/);

  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  const source = page.locator(".cm-content:visible");
  await expect(source).toContainText("Target paragraph.");
  await expect.poll(async () => (await sourceInfo(source)).selectionStart).toBe("# Guide\n\n".length);
  const lineJump = page.locator(".cm-goto-line:visible");
  await guide.press("Meta+g");
  await expect(lineJump).toHaveCount(0);
  await source.press("Meta+g");
  await expect(lineJump).toBeVisible();
  const lineNumber = lineJump.getByRole("textbox");
  await lineNumber.fill("5");
  await lineNumber.press("Enter");
  await expect(lineJump).toHaveCount(0);
  await expect.poll(async () => (await sourceInfo(source)).selectionStart).toBe("# Guide\n\nTarget paragraph.\n\n".length);
  await source.press("Alt+f");
  const sourceFind = page.getByRole("search", { name: "源码查找与替换", exact: true });
  await expect(sourceFind).toBeVisible();
  await page.keyboard.press("Alt+f");
  await expect(sourceFind).toBeVisible();
  await expect(page.locator(".workbench-rendered-session [role=search]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "跳转行", exact: true }).click();
  await expect(lineJump).toBeVisible();
  await lineJump.getByRole("textbox").fill("3");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await sourceInfo(source)).selectionStart).toBe("# Guide\n\n".length);

  await alpha.click();
  await expect(source).toContainText("int alpha;");
  await menuJump();
  await expect(lineJump).toBeVisible();
  await lineJump.getByRole("textbox").fill("2");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await sourceInfo(source)).selectionStart).toBe("int alpha;\n".length);
  await guide.click();
  await expect.poll(async () => (await sourceInfo(source)).selectionStart).toBe("# Guide\n\n".length);
});

test("编辑器可覆盖文件格式，保留原始文本、文件名及重新打开设置", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "# Heading\n\nA paragraph.\n", "beta.c": "int beta;" });
  const editor = page.getByRole("region", { name: "文件源码工作区", exact: true });
  await expect(editor.getByRole("button", { name: "文件格式", exact: true })).toBeEnabled();
  await selectDocumentLanguage(page, "markdown");
  await expect(editor.getByRole("button", { name: "切换到 Markdown 渲染", exact: true })).toBeVisible();
  await editor.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect(editor.locator(".ProseMirror:visible h1")).toHaveText("Heading");
  await editor.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await selectDocumentLanguage(page, "");
  await expect(editor.getByRole("button", { name: "切换到 Markdown 渲染", exact: true })).toHaveCount(0);
  expect(await editor.locator(".cm-content:visible").evaluate(el => (el as any).cmView?.view?.state?.doc?.toString() ?? el.textContent)).toContain("Heading");
  await expect(editor.getByRole("button", { name: "文件格式", exact: true })).toContainText("Text");
  await page.reload();
  await expect(editor.getByRole("button", { name: "文件格式", exact: true })).toContainText("Text");
  await expect(editor.locator(".note-title")).toHaveText("alpha.c");
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

test("编辑器未保存标记、保存反馈和关闭当前文件不挤压正文", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" }));
  await setupIndependentEditor(page);
  const content = page.locator(".cm-content:visible");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  const before = (await content.boundingBox())!;
  const original: string = await page.evaluate(() => (window as any).__editorFixture.sources["alpha.c"]);
  const storedDrafts = () => readFileRecoveryDrafts(page, "file-workbench-local-recovery");
  await content.click(); await page.keyboard.press("Meta+End"); await page.keyboard.type(" // edited");
  await expect(page.getByLabel("未保存修改", { exact: true })).toBeVisible();
  const edited = (await sourceInfo(content)).value;
  await expect.poll(storedDrafts).toEqual([expect.objectContaining({ source: edited, baseSource: original })]);
  await expect(page.locator(".workbench-source-notice")).toHaveCount(0);
  await page.evaluate(() => (window as any).__editorEmit("workbench:close-file"));
  const leave = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
  await expect(leave).toBeVisible(); await leave.getByRole("button", { name: "取消", exact: true }).click();
  await page.evaluate(() => {
    const internal = (window as any).__TAURI_INTERNALS__, original = internal.invoke;
    (window as any).__restoreWrite = () => { internal.invoke = original; };
    internal.invoke = (command: string, args: any) => command === "local_files_write" ? Promise.reject(new Error("ENOSPC: save disk full fixture")) : original(command, args);
  });
  await page.getByRole("button", { name: "保存文件", exact: true }).click();
  const error = page.getByRole("dialog", { name: "文件操作异常", exact: true });
  await expect(error).toContainText("ENOSPC: save disk full fixture");
  expect(await page.evaluate(() => (window as any).__editorFixture.sources["alpha.c"])).toBe(original);
  expect((await sourceInfo(content)).value).toBe(edited);
  await expect.poll(storedDrafts).toEqual([expect.objectContaining({ source: edited, baseSource: original })]);
  expect(Math.abs((await content.boundingBox())!.y - before.y)).toBeLessThan(1);
  await error.getByRole("button", { name: "关闭文件操作异常", exact: true }).click();
  await page.evaluate(() => (window as any).__restoreWrite());
  await page.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect(page.getByLabel("未保存修改", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__editorFixture.sources["alpha.c"])).toBe(edited);
  await expect.poll(storedDrafts).toEqual([]);
  expect(Math.abs((await content.boundingBox())!.y - before.y)).toBeLessThan(1);
  await expect(page.getByText("文件已保存到磁盘。", { exact: true })).toHaveCount(0);
  // The disk receipt clears dirty first; draft cleanup must also finish.
  await expect(page.getByRole("button", { name: "重新读取原文件", exact: true })).toBeEnabled();
  await expect(page.locator("dialog[open], [role=dialog]")).toHaveCount(0);
  await page.evaluate(() => (window as any).__editorEmit("workbench:close-file"));
  await expect(page.locator(".note-title:visible")).toHaveText("beta.c");
  expect(await page.evaluate(() => (window as any).__editorFixture.state.files.length)).toBe(1);
});


test("Web 编辑器 Command+W 只关闭当前文件预览", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "platform", { get: () => "MacIntel" }));
  await page.goto("/cross.html");
  await page.getByLabel("选择目录快照", { exact: true }).setInputFiles(directory);
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("option", { name: /^alpha.c/ }).dblclick();
  await expect(page.locator(".cm-content:visible")).toBeVisible();
  await page.keyboard.press("Meta+w");
  await expect(page.getByRole("region", { name: "文件源码工作区", exact: true })).toHaveCount(0);
  await expect(left.getByRole("option", { name: /^alpha.c/ })).toBeVisible();
});

for (const readonly of [true, false]) test(`Editor Markdown 在软换行时显示不可见字符，不增加横向滚动 readonly=${readonly}`, async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("cross:interface-style", "nine-rings"));
  await setupIndependentEditor(page, { "wrap.md": wrappedSourceSample }, "wrap.md");
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  if (!readonly) await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  const area = page.getByRole("textbox", { name: "Markdown 源码", exact: true });
  await expect(area).toHaveAttribute("contenteditable", String(!readonly));
  await expect(page.locator("html")).toHaveAttribute("data-interface-style", "nine-rings");
  await expectSourceWhitespaceWrapping(area);
});

for (const readonly of [true, false]) test(`Markdown 渲染状态栏共用块号与折叠设置，保留磁盘原文 readonly=${readonly}`, async ({ page }) => {
  const original = "## Section\n\nFirst paragraph\n\nSecond paragraph\n\n```c\nint a;\nint b;\n```\n\n> Quoted text\n";
  await setupIndependentEditor(page, { "alpha.c": original });
  const language = page.getByRole("button", { name: "文件格式", exact: true });
  await expect(language).toBeEnabled();
  const buttonStyle = (element: HTMLElement) => { const css = getComputedStyle(element); return { height: element.getBoundingClientRect().height, font: css.fontSize, border: css.borderTopWidth, radius: css.borderRadius, padding: css.padding, background: css.backgroundColor, color: css.color }; };
  const sourceStyle = await page.getByRole("button", { name: "行号/折叠", exact: true }).evaluate(buttonStyle);
  await selectDocumentLanguage(page, "markdown");
  if (!readonly) await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  const view = page.locator(".workbench-rendered-session:visible");
  const body = view.locator(".ProseMirror:visible");
  await expect(body).toHaveAttribute("contenteditable", String(!readonly));
  const fontSize = (element: Element) => Number.parseFloat(getComputedStyle(element).fontSize);
  const bodySize = await body.locator(":scope > p").first().evaluate(fontSize);
  expect(await body.locator(".blockquote-content p").evaluate(fontSize)).toBeCloseTo(bodySize, 2);
  expect(await body.locator(".code-block-inner pre code").evaluate(fontSize)).toBeCloseTo(bodySize * 0.95, 2);
  const before = await body.evaluate(element => JSON.stringify((element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor.state.doc.toJSON()));
  const trigger = view.getByRole("button", { name: "块号/折叠", exact: true });
  await expect(trigger).toHaveAttribute("title", "块号/折叠");
  expect(await trigger.evaluate(buttonStyle)).toEqual(sourceStyle);
  const menu = page.getByRole("menu", { name: "块号/折叠", exact: true });
  await trigger.click();
  await menu.getByRole("menuitemcheckbox", { name: "显示块号", exact: true }).click();
  await expect(view.locator(".note-editor")).not.toHaveClass(/show-line-numbers/);
  await expect(menu.getByRole("menuitem", { name: /^当前块号对齐/ })).toBeDisabled();
  await menu.getByRole("menuitemcheckbox", { name: "显示块号", exact: true }).click();
  await menu.getByRole("menuitemcheckbox", { name: "代码块行号", exact: true }).click();
  await expect(view.locator(".note-editor")).toHaveClass(/show-code-line-numbers/);
  await menu.getByRole("menuitem", { name: /^默认折叠图标/ }).click();
  await menu.getByRole("menuitemcheckbox", { name: "加减号 + / −", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(view.locator("h2 .editor-heading-fold")).toContainText("−");
  expect(await body.evaluate(element => JSON.stringify((element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor.state.doc.toJSON()))).toBe(before);
  await expect(page.getByLabel("未保存修改", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
  if (await trigger.getAttribute("aria-expanded") == "true") {
    await trigger.click();
    await expect(menu).toHaveCount(0);
  }
  const textWidth = () => body.locator("h2").evaluate(element => element.getBoundingClientRect().width);
  const widthWithFold = await textWidth();
  await trigger.click();
  await menu.getByRole("menuitemcheckbox", { name: "显示折叠图标", exact: true }).click();
  await expect(view.locator(".editor-heading-fold")).toHaveCount(0);
  await expect.poll(textWidth).toBeGreaterThan(widthWithFold + 12);
  await expect(view.locator(".editor-block-insert")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await page.getByRole("button", { name: "行号/折叠", exact: true }).click();
  await expect(page.getByRole("menu", { name: "行号/折叠", exact: true }).getByRole("menuitemcheckbox", { name: "显示行号", exact: true })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("menu", { name: "行号/折叠", exact: true }).getByRole("menuitemcheckbox", { name: "显示折叠图标", exact: true })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await page.reload();
  // The last explicit source/render choice survives restart as well.
  await expect(page.locator(".workbench-source-session:visible")).toBeVisible();
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect(view).toBeVisible();
  await expect(view.locator(".editor-heading-fold")).toHaveCount(0);
  await trigger.click();
  await expect(menu.getByRole("menuitemcheckbox", { name: "显示折叠图标", exact: true })).toHaveAttribute("aria-checked", "false");
  await menu.getByRole("menuitemcheckbox", { name: "显示折叠图标", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(view.locator("h2 .editor-heading-fold")).toContainText("−");
  expect(await page.evaluate(() => (window as any).__editorFixture.sources["alpha.c"])).toBe(original);
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.endsWith("source-editor")) throw new Error("DISPLAY_QUOTA_FIXTURE");
      return write.call(this, key, value);
    };
  });
  await trigger.click();
  await menu.getByRole("menuitemcheckbox", { name: "显示块号", exact: true }).click();
  const error = page.getByRole("dialog", { name: "显示设置保存失败", exact: true });
  await expect(error).toContainText("DISPLAY_QUOTA_FIXTURE");
  await expect(view.locator(".note-editor")).toHaveClass(/show-line-numbers/);
  await page.keyboard.press("Escape");
  await expect(error).toHaveCount(0);
});

test("块号与行号设置同步保留的文件会话，不清空编辑状态", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "## A\n\nText\n", "beta.c": "int beta;" });
  await expect(page.getByRole("button", { name: "文件格式", exact: true })).toBeEnabled();
  await selectDocumentLanguage(page, "markdown");
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await page.getByRole("button", { name: "块号/折叠", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "显示块号", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "切换编辑文件", exact: true }).click();
  await page.getByRole("button", { name: "beta.c", exact: true }).click();
  await expect(page.locator(".cm-content:visible")).toContainText("int beta;");
  await expect(page.locator(".cm-lineNumbers:visible")).toHaveCount(0);
  await page.getByRole("button", { name: "行号/折叠", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "显示行号", exact: true }).click();
  await expect(page.locator(".cm-lineNumbers:visible")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "切换编辑文件", exact: true }).click();
  await page.getByRole("button", { name: "alpha.c", exact: true }).click();
  await expect(page.locator(".workbench-rendered-session:visible .note-editor")).toHaveClass(/show-line-numbers/);
  await expect(page.getByLabel("未保存修改", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

test("Cross 更多工具跨源码与渲染保持相同状态和高亮背景", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "## Heading\n\nParagraph\n" });
  await expect(page.getByRole("button", { name: "文件格式", exact: true })).toBeEnabled();
  await selectDocumentLanguage(page, "markdown");
  const tools = page.getByRole("button", { name: "更多工具", exact: true });
  await expect(tools).toHaveAttribute("aria-pressed", "true");
  const sourceColor = await tools.evaluate(element => getComputedStyle(element).backgroundColor);
  expect(sourceColor).not.toBe("rgba(0, 0, 0, 0)");
  await tools.click();
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect(tools).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".workbench-rendered-session:visible .note-editor")).not.toHaveClass(/focus-toolbar-expanded/);
  await tools.click();
  await expect(tools).toHaveAttribute("aria-pressed", "true");
  await expect(tools).toHaveCSS("background-color", sourceColor);
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect(tools).toHaveAttribute("aria-pressed", "true");
  await expect(tools).toHaveCSS("background-color", sourceColor);
  await expect(page.getByRole("toolbar", { name: "源码编辑工具", exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

for (const palette of ["light", "dark", "calm", "mono-aware"]) test(`工作台弹层普通操作按钮沿用主题且保持图标按钮尺寸 ${palette}`, async ({ page }) => {
  await page.addInitScript(palette => localStorage.setItem("cross:palette", palette), palette);
  await setupIndependentEditor(page);
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  const content = page.locator(".cm-content:visible");
  await content.click();
  await page.keyboard.insertText("changed");
  await page.getByRole("button", { name: "关闭当前文件", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
  await expect(dialog).toBeVisible();
  const placement = await dialog.evaluate(element => {
    const modal = element.getBoundingClientRect();
    const viewport = element.parentElement!.getBoundingClientRect();
    return { x: (modal.left + modal.width / 2 - viewport.left) / viewport.width, y: (modal.top + modal.height / 2 - viewport.top) / viewport.height };
  });
  expect(placement.x).toBeCloseTo(0.5, 2);
  expect(placement.y).toBeGreaterThan(0.37);
  expect(placement.y).toBeLessThan(0.49);
  const colors = await dialog.evaluate(element => {
    const probe = document.createElement("span");
    probe.style.cssText = "color:var(--text);background:var(--surface,var(--bg-secondary))";
    element.append(probe);
    const value = { foreground: getComputedStyle(probe).color, background: getComputedStyle(probe).backgroundColor };
    probe.remove(); return value;
  });
  await expect(dialog.getByRole("button", { name: "丢弃内容并继续", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "放弃未保存修改", exact: true })).toBeVisible();
  for (const name of ["保存后继续", "保留草稿后继续", "取消"]) {
    const button = dialog.getByRole("button", { name, exact: true });
    await expect(button).toHaveCSS("appearance", "none");
    await expect(button).toHaveCSS("color", colors.foreground);
    await expect(button).toHaveCSS("background-color", colors.background);
    await expect(button).toHaveCSS("border-radius", "6px");
  }
  const close = dialog.getByRole("button", { name: "关闭未保存的文件编辑", exact: true });
  const box = (await close.boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(32);
  expect(box.height).toBeLessThanOrEqual(32);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel("未保存修改", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

test("放弃普通文件的未保存修改并关闭，重开读取磁盘且不恢复草稿", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "disk original\n", "beta.c": "other\n" });
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  const content = page.locator(".cm-content:visible");
  await replaceSource(content, "draft to discard\n");
  const drafts = () => readFileRecoveryDrafts(page, "file-workbench-local-recovery");
  await expect.poll(drafts).toEqual([expect.objectContaining({ identity: "root:alpha.c", source: "draft to discard\n" })]);
  await page.getByRole("button", { name: "关闭当前文件", exact: true }).click();
  const leave = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
  await expect(leave).toBeVisible();
  await page.evaluate(() => { (window as any).__editorFixture.sources["alpha.c"] = "newer external version\n"; });
  await leave.getByRole("button", { name: "放弃未保存修改", exact: true }).click();
  await expect(page.getByRole("tab", { name: /alpha\.c$/ })).toHaveCount(0);
  await expect.poll(drafts).toEqual([]);
  await page.keyboard.press("ControlOrMeta+Shift+t");
  await expect(content).toContainText("newer external version");
  await expect(page.getByLabel("未保存修改", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

test("放弃渲染编辑后重新读取最新的磁盘 Markdown", async ({ page }) => {
  await setupIndependentEditor(page, { "doc.md": "# Document\n\nDisk before\n" }, "doc.md");
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  const rendered = page.locator(".workbench-rendered-session .ProseMirror:visible");
  await rendered.getByText("Disk before", { exact: true }).click();
  await page.keyboard.insertText("DRAFTMARKER");
  const drafts = () => readFileRecoveryDrafts(page, "file-workbench-local-recovery");
  await expect.poll(drafts).toEqual([expect.objectContaining({ identity: "root:doc.md", source: expect.stringContaining("DRAFTMARKER") })]);
  await page.getByRole("button", { name: "重新读取原文件", exact: true }).click();
  const leave = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
  await expect(leave).toBeVisible();
  const discard = leave.getByRole("button", { name: "放弃未保存修改并重新载入", exact: true });
  await page.evaluate(() => { delete (window as any).__editorFixture.sources["doc.md"]; });
  await discard.click();
  await expect(leave.getByRole("alert")).toBeVisible();
  await expect(rendered).toContainText("DRAFTMARKER");
  await expect.poll(drafts).toEqual([expect.objectContaining({ identity: "root:doc.md", source: expect.stringContaining("DRAFTMARKER") })]);
  await page.evaluate(() => { (window as any).__editorFixture.sources["doc.md"] = "# Document\n\nNewer version from disk\n"; });
  await discard.click();
  await expect(leave).toHaveCount(0);
  await expect(rendered).toContainText("Newer version from disk");
  await expect(page.getByLabel("未保存修改", { exact: true })).toHaveCount(0);
  await expect.poll(drafts).toEqual([]);
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

test("Editor 多窗口退出先等待其他窗口，再放弃修改，取消可恢复原编辑会话", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "initial" });
  const drafts = async () => (await readFileRecoveryDrafts(page, "file-workbench-local-recovery")).map(draft => draft.identity);
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(page.locator(".cm-content:visible"), "important changes");
  await expect.poll(drafts).toEqual(["root:alpha.c"]);
  const phase = (value: "review" | "commit" | null) => page.evaluate(phase => {
    const w = window as any;
    const state = w.__editorFixture.state;
    state.revision++;
    state.closing = phase ? { token: state.closing?.token ?? state.revision, quit: true, phase } : null;
    w.__editorEmit("workbench:editor-changed");
  }, value);
  for (const cancel of [true, false]) {
    await phase("review");
    await page.getByRole("button", {name: "放弃未保存修改", exact: true}).click();
    await expect(page.getByText("等待其他编辑器窗口确认退出…", { exact: true })).toBeVisible();
    await expect(page.locator(".workbench-editor-window")).toHaveAttribute("inert", "");
    await expect.poll(drafts).toEqual(["root:alpha.c"]);
    if (cancel) {
      await phase(null);
      await expect(page.locator(".workbench-editor-window")).not.toHaveAttribute("inert", "");
      await expect(page.locator(".cm-content:visible")).toHaveText("important changes");
      await expect.poll(drafts).toEqual(["root:alpha.c"]);
    }
  }
  await phase("commit");
  await expect.poll(drafts).toEqual([]);
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.finished.map((args:any) => Boolean(args.commitPrepared)))).toEqual([false,false,true]);
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

test("逐项退出时取消会保留之前选择放弃的磁盘文件草稿", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "first\n", "beta.c": "second\n" });
  const drafts = async () => (await readFileRecoveryDrafts(page, "file-workbench-local-recovery")).map(draft => draft.identity).sort();
  for (const path of ["alpha.c", "beta.c"]) {
    await page.getByRole("tab", { name: path, exact: true }).click();
    await page.getByRole("button", { name: "允许编辑", exact: true }).click();
    await replaceSource(page.locator(".cm-content:visible"), `unsaved ${path}\n`);
  }
  await expect.poll(drafts).toEqual(["root:alpha.c", "root:beta.c"]);
  const leave = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
  const chooseFirst = async () => {
    await page.evaluate(() => (window as any).__editorClose(true));
    await page.getByRole("button", { name: "逐项处理", exact: true }).click();
    await leave.getByRole("button", { name: "放弃未保存修改", exact: true }).click();
    await expect(page.getByRole("tab", { name: /beta\.c$/ })).toHaveAttribute("aria-selected", "true");
    await expect(leave).toBeVisible();
  };
  await chooseFirst();
  await leave.getByRole("button", { name: "取消", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.state.closing)).toBeNull();
  await expect.poll(drafts).toEqual(["root:alpha.c", "root:beta.c"]);
  await chooseFirst();
  await leave.getByRole("button", { name: "保留草稿后继续", exact: true }).click();
  await expect.poll(drafts).toEqual(["root:beta.c"]);
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});


for (const viaTab of [false, true]) {
  test(`关闭未命名文档时可取消或丢弃草稿 tab=${viaTab}`, async ({ page }) => {
    await setupIndependentEditor(page);
    await page.getByRole("button", { name: "新建文件", exact: true }).click();
    const content = page.locator(".cm-content[contenteditable=true]:visible");
    await replaceSource(content, "draft to discard");
    const stored = () => page.evaluate(() => Object.values((window as any).__editorFixture.records).map((record: any) => record.source));
    await expect.poll(stored).toEqual(["draft to discard"]);
    const requestClose = async () => {
      if (!viaTab) return page.getByRole("button", { name: "关闭当前文件", exact: true }).click();
      const tab = page.getByRole("tab", { name: "未保存 未命名", exact: true });
      await tab.hover();
      await page.getByRole("button", { name: "关闭 未命名", exact: true }).click();
    };
    const leave = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
    await requestClose();
    await leave.getByRole("button", { name: "取消", exact: true }).click();
    await expect(content).toContainText("draft to discard");
    await requestClose();
    await leave.getByRole("button", { name: "丢弃内容并继续", exact: true }).click();
    await expect.poll(stored).toEqual([]);
    await expect(page.getByRole("tab", { name: /未命名/ })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("tab", { name: "alpha.c", exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: /未命名/ })).toHaveCount(0);
  });
}

test("退出流程成功后才丢弃选中的未命名文档，取消退出保留全部草稿", async ({ page }) => {
  await setupIndependentEditor(page);
  const content = page.locator(".cm-content[contenteditable=true]:visible");
  for (const text of ["discard the first", "keep the second"]) {
    await page.getByRole("button", { name: "新建文件", exact: true }).click();
    await replaceSource(content, text);
  }
  const stored = () => page.evaluate(() => Object.values((window as any).__editorFixture.records).map((record: any) => record.source));
  await expect.poll(stored).toEqual(["discard the first", "keep the second"]);
  const leave = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
  const chooseFirst = async () => {
    await page.evaluate(() => (window as any).__editorClose(true));
    await page.getByRole("dialog", { name: "有 2 个文件尚未保存", exact: true })
      .getByRole("button", { name: "逐项处理", exact: true }).click();
    await expect(leave.getByText("未命名", { exact: true })).toBeVisible();
    await leave.getByRole("button", { name: "丢弃内容并继续", exact: true }).click();
    await expect(leave.getByText("未命名 2", { exact: true })).toBeVisible();
  };
  await chooseFirst();
  await expect.poll(stored).toEqual(["discard the first", "keep the second"]);
  await leave.getByRole("button", { name: "取消", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.state.closing)).toBeNull();
  await expect.poll(stored).toEqual(["discard the first", "keep the second"]);
  await chooseFirst();
  await leave.getByRole("button", { name: "保留草稿后继续", exact: true }).click();
  await expect.poll(stored).toEqual(["keep the second"]);
  await page.reload();
  await expect(content).toContainText("keep the second");
  await expect(page.getByRole("tab", { name: "未保存 未命名", exact: true })).toHaveCount(0);
});

test("编辑器未命名文件在取消保存和重启后保留，首次保存绑定路径并保留标签顺序", async ({ page }) => {
  await setupIndependentEditor(page);
  await page.getByRole("button", { name: "新建文件", exact: true }).click();
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  await expect(tabs.getByRole("tab")).toHaveCount(3);
  await expect(tabs.getByRole("tab").last()).toContainText("未命名");
  const editor = page.locator(".cm-content[contenteditable=true]");
  await editor.click(); await page.keyboard.type("draft survives restart");
  await expect.poll(() => page.evaluate(() => Object.values((window as any).__editorFixture.records).map((item: any) => item.source))).toEqual(["draft survives restart"]);
  await page.keyboard.press("ControlOrMeta+s");
  await expect(tabs.getByRole("tab").last()).toContainText("未命名");
  await selectSource(editor, 4, 9);
  // Simulate a normal native close, which checkpoints before closing the WebView.
  await page.evaluate(() => (window as any).__editorClose());
  const leave = page.getByRole("dialog", { name: "未保存的文件编辑" });
  await expect(leave).toBeVisible();
  await leave.getByRole("button", { name: "保留草稿后继续", exact: true }).click();
  await page.reload();
  await expect(editor).toContainText("draft survives restart");
  await expect.poll(async () => (await sourceInfo(editor)).selectionStart).toBe(4);
  await page.evaluate(() => { (window as any).__editorFixture.cancelSave = false; });
  await editor.click(); await page.keyboard.press("ControlOrMeta+s");
  await expect(tabs.getByRole("tab").last()).toHaveAccessibleName("saved.txt");
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.saves)).toEqual(["/chosen/saved.txt"]);
  await page.getByRole("button", { name: "新建文件", exact: true }).click();
  await expect(tabs.getByRole("tab")).toHaveCount(4);
  await page.evaluate(() => { (window as any).__editorFixture.bufferFiles["/chosen/saved.txt"] = "externally updated saved file"; });
  await tabs.getByRole("tab", { name: "saved.txt" }).click();
  await page.getByRole("button", { name: "载入磁盘版本", exact: true }).click();
  await expect(editor).toContainText("externally updated saved file");
  await expect.poll(() => page.evaluate(() => Object.values((window as any).__editorFixture.records).find((record: any) => record.path))).toMatchObject({
    source: "externally updated saved file", baseSource: "externally updated saved file", baseRevision: "externally updated saved file",
  });
});


test("本机文档读取失败局限于对应标签，退出保留会话", async ({ page }) => {
  await setupIndependentEditor(page);
  await page.evaluate(() => { (window as any).__editorFixture.rejectBufferRead = true; });
  await page.getByRole("button", { name: "新建文件", exact: true }).click();
  const failure = page.getByRole("alert").filter({ hasText: "本机记录暂时无法读取" });
  await expect(failure).toBeVisible();
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  await tabs.getByRole("tab", { name: "alpha.c", exact: true }).click();
  await expect(page.locator(".cm-content:visible")).toContainText("return 1");
  await expect(failure).toHaveCount(0);
  await page.evaluate(() => (window as any).__editorClose(true));
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.finished)).toMatchObject([{ cancelled: false }]);
  await page.reload();
  await expect(tabs.getByRole("tab").locator(".workbench-editor-tab-name")).toHaveText(["alpha.c", "beta.c", "未命名"]);
  await tabs.getByRole("tab", { name: /未命名$/ }).click();
  await expect(page.locator(".cm-content[contenteditable=true]:visible")).toBeVisible();
});


test("退出保留磁盘标签及顺序，主动关闭才移除，并恢复状态栏全部持久偏好", async ({ page }) => {
  await setupIndependentEditor(page);
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  const alpha = tabs.getByRole("tab", { name: "alpha.c", exact: true });
  await expect(alpha).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await selectDocumentLanguage(page, "c");
  await page.getByRole("button", { name: "Tab Size", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Tab 8", exact: true }).click();
  await page.getByRole("button", { name: "缩进方式", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Spaces", exact: true }).click();
  await page.getByRole("button", { name: "显示不可见字符", exact: true }).click();
  const gutter = page.getByRole("button", { name: "行号/折叠", exact: true });
  await gutter.click();
  const menu = page.getByRole("menu", { name: "行号/折叠", exact: true });
  await menu.getByRole("menuitemcheckbox", { name: "相对行号", exact: true }).click();
  await menu.getByRole("menuitemcheckbox", { name: "显示折叠图标", exact: true }).click();
  await menu.getByRole("menuitemcheckbox", { name: "显示行号", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "源码 Vim 模式", exact: true }).click();
  await expect(page.getByRole("button", { name: "源码 Vim 模式", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => (window as any).__editorClose(true));
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.finished.length)).toBe(1);
  await page.reload();
  await expect(tabs.getByRole("tab")).toHaveText(["alpha.c", "beta.c"]);
  await expect(alpha).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "设为只读", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Tab Size", exact: true })).toContainText("8");
  await expect(page.getByRole("button", { name: "缩进方式", exact: true })).toContainText("Spaces");
  await expect(page.getByRole("button", { name: "文件格式", exact: true })).toContainText("C/C++");
  await expect(page.getByRole("button", { name: "隐藏不可见字符", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "源码 Vim 模式", exact: true })).toHaveAttribute("aria-pressed", "true");
  await gutter.click();
  await expect(menu.getByRole("menuitemcheckbox", { name: "显示行号", exact: true })).toHaveAttribute("aria-checked", "false");
  await expect(menu.getByRole("menuitemcheckbox", { name: "相对行号", exact: true })).toHaveAttribute("aria-checked", "true");
  await expect(menu.getByRole("menuitemcheckbox", { name: "显示折叠图标", exact: true })).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await tabs.getByRole("tab", { name: "beta.c", exact: true }).hover();
  await tabs.getByRole("button", { name: "关闭 beta.c", exact: true }).click();
  await expect(tabs.getByRole("tab")).toHaveCount(1);
  await page.reload(); await expect(tabs.getByRole("tab")).toHaveText(["alpha.c"]);
});

test("编辑标签等宽，悬停显示完整文档属性，悬停和键盘聚焦显示关闭", async ({ page, browserName }, testInfo) => {
  const long = "甲乙丙丁戊己庚辛壬癸.c";
  const medium = "bless-gen.c";
  await page.setViewportSize({ width: 720, height: 620 });
  await setupIndependentEditor(page, { "alpha.c": "int alpha;", [medium]: "int beta;", [long]: "int gamma;" });
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  const short = tabs.getByRole("tab", { name: "alpha.c", exact: true });
  const mediumTab = tabs.getByRole("tab", { name: medium, exact: true });
  const tab = tabs.getByRole("tab", { name: long, exact: true });
  const close = tabs.getByRole("button", { name: `关闭 ${long}`, exact: true });
  const label = tab.locator(".workbench-editor-tab-name");
  const overflows = (target: typeof tab) => target.locator(".workbench-editor-tab-name").evaluate(element => element.scrollWidth > element.clientWidth);
  await expect(tab).toHaveText(long);
  await expect(mediumTab).toHaveText(medium);
  // Measure idle label space before the close button reserves its space.
  await page.mouse.move(5, 250);
  await expect(tabs.getByRole("button", { name: "关闭 alpha.c", exact: true })).toHaveCSS("opacity", "0");
  expect(await overflows(short)).toBe(false);
  const defaultWidth = (await tab.boundingBox())!.width;
  const dialog = page.getByRole("dialog", { name: "编辑器设置", exact: true });
  const widthSetting = dialog.getByRole("spinbutton", { name: "文件标签宽度", exact: true });
  const decrease = dialog.getByRole("button", { name: "减小文件标签宽度", exact: true });
  const increase = dialog.getByRole("button", { name: "增大文件标签宽度", exact: true });
  const openSettings = () => page.getByRole("button", { name: "编辑器设置", exact: true }).click();
  await openSettings();
  await expect(widthSetting).toHaveValue("8");
  await widthSetting.fill("6");
  await expect(decrease).toBeDisabled();
  await increase.click();
  await expect(widthSetting).toHaveValue("7");
  await widthSetting.fill("32");
  await expect(increase).toBeDisabled();
  await widthSetting.fill("33");
  await widthSetting.press("Enter");
  await expect(widthSetting).toHaveValue("32");
  await widthSetting.fill("");
  await widthSetting.press("Enter");
  await expect(widthSetting).toHaveValue("32");
  await widthSetting.fill("16");
  await increase.click();
  await expect(widthSetting).toHaveValue("17");
  await decrease.click();
  await expect(widthSetting).toHaveValue("16");
  await expect.poll(async () => (await tab.boundingBox())!.width).toBeGreaterThan(defaultWidth + 24);
  const wideWidth = (await tab.boundingBox())!.width;
  await page.reload();
  await expect.poll(async () => (await tab.boundingBox())?.width).toBeCloseTo(wideWidth, 2);
  await openSettings();
  await expect(widthSetting).toHaveValue("16");
  await dialog.getByRole("button", { name: "关闭编辑器设置" }).click();
  expect(await overflows(mediumTab)).toBe(false);
  expect(await overflows(tab)).toBe(true);
  const idleLabelWidth = (await label.boundingBox())!.width;
  await expect(tab).not.toHaveAttribute("title");
  await expect(close).toHaveCSS("opacity", "0");
  const before = (await tab.boundingBox())!.width;
  expect((await short.boundingBox())!.width).toBeCloseTo(before, 2);
  expect((await mediumTab.boundingBox())!.width).toBeCloseTo(before, 2);
  await tab.hover();
  const tooltip = page.getByRole("region", { name: `${long} 的文档属性`, exact: true });
  await expect(tooltip.locator(".document-info-card-title")).toHaveText(long);
  await expect(tooltip.getByText(`/root/${long}`, { exact: true })).toBeVisible();
  const hint = (await tooltip.boundingBox())!;
  const anchor = (await tab.boundingBox())!;
  expect(Math.abs(hint.x - anchor.x)).toBeLessThan(1);
  expect(Math.abs(hint.y - anchor.y - anchor.height - 4)).toBeLessThan(1);
  await expect(tooltip.getByText("修改", { exact: true })).toBeVisible();
  await expect(close).toHaveCSS("opacity", "1");
  expect((await tab.boundingBox())!.width).toBeCloseTo(before, 2);
  const hoverLabel = (await label.boundingBox())!;
  expect(hoverLabel.width).toBeLessThan(idleLabelWidth);
  expect(hoverLabel.x + hoverLabel.width).toBeLessThanOrEqual((await close.boundingBox())!.x);
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await page.mouse.move(5, 250);
  await expect(close).toHaveCSS("opacity", "0");
  expect((await label.boundingBox())!.width).toBeCloseTo(idleLabelWidth, 2);
  for (const palette of ["light", "dark", "calm", "mono-aware"]) {
    await openSettings();
    await dialog.getByRole("combobox", { name: "界面风格", exact: true }).selectOption(palette === "light" || palette === "dark" ? "classic" : palette);
    await dialog.getByRole("combobox", { name: "配色", exact: true }).selectOption(palette === "dark" ? "dark" : "light");
    await dialog.getByRole("button", { name: "关闭编辑器设置" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-workbench-palette", palette);
    await tab.hover();
    await expect(tooltip.getByText(`/root/${long}`, { exact: true })).toBeVisible();
    await tooltip.screenshot({ path: testInfo.outputPath(`tab-tooltip-${palette}.png`) });
    await page.mouse.move(5, 250);
    await expect(tooltip).toHaveCount(0);
  }
  expect((await tab.boundingBox())!.width).toBeCloseTo((await short.boundingBox())!.width, 2);
  await tab.focus();
  // Safari on macOS uses Option-Tab to reach all controls with its default keyboard preferences.
  await page.keyboard.press(browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab");
  await expect(close).toBeFocused();
  await expect(close).toHaveCSS("opacity", "1");
  await close.press("Enter");
  await expect(tab).toHaveCount(0);
});

test("编辑标签可随短名称收缩，长名称沿用宽度上限", async ({ page }) => {
  const long = "甲乙丙丁戊己庚辛壬癸.txt";
  await setupIndependentEditor(page, { "alpha.c": "int alpha;", a: "short", [long]: "long" });
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  const short = tabs.getByRole("tab", { name: "a", exact: true });
  const wide = tabs.getByRole("tab", { name: long, exact: true });
  const close = tabs.getByRole("button", { name: "关闭 a", exact: true });
  const settings = page.getByRole("dialog", { name: "编辑器设置", exact: true });
  const mode = settings.getByRole("combobox", { name: "短文件名标签", exact: true });
  const openSettings = () => page.getByRole("button", { name: "编辑器设置", exact: true }).click();
  const width = async (tab: typeof short) => (await tab.boundingBox())?.width;
  await expect(short).toBeVisible();
  const fixed = (await width(wide))!;
  expect(await width(short)).toBeCloseTo(fixed, 2);
  await openSettings();
  await expect(mode).toHaveValue("fixed");
  await mode.selectOption("shrink");
  await expect.poll(() => width(short)).toBeLessThan(fixed);
  expect(await width(wide)).toBeCloseTo(fixed, 2);
  const reduced = await width(short);
  await settings.getByRole("button", { name: "关闭编辑器设置" }).click();
  const shortBox = (await short.boundingBox())!;
  expect(shortBox.x + shortBox.width / 2).toBeLessThan((await close.boundingBox())!.x);
  await short.hover({ position: { x: 9, y: 12 } });
  await expect(close).toHaveCSS("opacity", "1");
  const label = await short.locator(".workbench-editor-tab-name").boundingBox();
  expect(label!.x + label!.width).toBeLessThanOrEqual((await close.boundingBox())!.x);
  expect(await width(short)).toBeCloseTo(reduced, 2);
  await short.click({ position: { x: 9, y: 12 } });
  await expect(short).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await expect.poll(() => width(short)).toBeCloseTo(reduced, 2);
  await openSettings();
  await expect(mode).toHaveValue("shrink");
  await mode.selectOption("fixed");
  await expect.poll(() => width(short)).toBeCloseTo(fixed, 2);
});

test("Editor 标签可以移到首尾、按 Vim 位置移动并保留活动文件", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "", "beta.c": "", "gamma.c": "", "delta.c": "" });
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" }).getByRole("tab");
  const tab = (name: string) => tabs.filter({ hasText: name });
  const menu = page.getByRole("menu", { name: "编辑文件标签菜单" });
  const item = (name: string) => menu.getByRole("menuitem", { name, exact: true });
  const command = async (file: string, action: string) => {
    await tab(file).click({ button: "right" });
    await item(action).click();
  };
  await command("gamma.c", "移动到最前");
  await expect(tabs).toHaveText(["gamma.c", "alpha.c", "beta.c", "delta.c"]);
  await tab("gamma.c").click({ button: "right" });
  await expect(item("移动到最前")).toBeDisabled();
  await item("移动到最后").click();
  await expect(tabs).toHaveText(["alpha.c", "beta.c", "delta.c", "gamma.c"]);
  await tab("delta.c").click();
  await expect(tab("delta.c")).toHaveAttribute("aria-selected", "true");
  await command("delta.c", "移动到最近访问的标签之后");
  await expect(tabs).toHaveText(["alpha.c", "delta.c", "beta.c", "gamma.c"]);
  const address = page.getByRole("textbox", { name: "移动位置" });
  const move = async (value: string) => {
    await command("delta.c", "指定移动位置…");
    await expect(address).toBeFocused();
    await address.fill(value);
    await address.press("Enter");
  };
  await move("+2");
  await expect(tabs).toHaveText(["alpha.c", "beta.c", "gamma.c", "delta.c"]);
  await move("99");
  await expect(page.getByRole("alert")).toContainText("位置无效");
  await address.fill("2");
  await address.press("Enter");
  await expect(tabs).toHaveText(["alpha.c", "beta.c", "delta.c", "gamma.c"]);
  await tab("delta.c").press("Alt+Home");
  await expect(tabs).toHaveText(["delta.c", "alpha.c", "beta.c", "gamma.c"]);
  await tab("delta.c").press("Alt+End");
  await page.reload();
  await expect(tabs).toHaveText(["alpha.c", "beta.c", "gamma.c", "delta.c"]);
  await expect(tab("delta.c")).toHaveAttribute("aria-selected", "true");
});

test("Editor 同名文件按路径区分，设置支持按名称查找与分组跳转", async ({ page }) => {
  await page.setViewportSize({ width: 860, height: 690 });
  await setupIndependentEditor(page, { "alpha.c": "int alpha;", "docs/README.md": "# Docs", "src/README.md": "# Source" });
  await page.evaluate(() => {
    const { state } = (window as any).__editorFixture;
    for (const item of state.files) item.file.node.name = item.file.node.id.split("/").at(-1);
    state.revision++;
    (window as any).__editorEmit("workbench:editor-changed");
  });
  await displayWorkbenchPalette(page, "calm");
  const strip = page.getByRole("tablist", { name: "编辑文件标签" });
  const sameNames = strip.getByRole("tab", { name: "README.md", exact: true });
  await expect(sameNames).toHaveCount(2);
  await expect(sameNames.nth(0)).toHaveAccessibleDescription("docs");
  await expect(sameNames.nth(1)).toHaveAccessibleDescription("src");
  await page.getByRole("button", { name: "切换编辑文件", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "切换编辑文件" });
  const search = picker.getByRole("textbox", { name: "按名称、路径或主机查找" });
  await search.fill("src/readme");
  await expect(picker.locator("[data-command]")).toHaveCount(1);
  await search.press("Enter");
  await expect(sameNames.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const fileActions = page.getByRole("button", { name: "更多文件操作", exact: true });
  await fileActions.evaluate(button => { button.closest<HTMLElement>(".document-title-bar")!.style.overflow = "hidden"; });
  await fileActions.click();
  const exportCopy = page.getByRole("button", { name: "导出副本", exact: true });
  await expect(exportCopy).toBeInViewport();
  await exportCopy.click({ trial: true });
  expect(await exportCopy.evaluate(button => button.scrollWidth - button.clientWidth)).toBeLessThanOrEqual(1);
  await page.keyboard.press("Escape");
  await expect(fileActions).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "编辑器设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "编辑器设置", exact: true });
  const filter = settings.getByRole("searchbox", { name: "查找编辑器设置" });
  await filter.fill("默认停靠位置");
  await expect(settings.getByRole("group", { name: "默认停靠位置", exact: true })).toBeVisible();
  await expect(settings.getByRole("group", { name: "文件标签宽度", exact: true })).toHaveCount(0);
  await filter.fill("不存在的设置项");
  await expect(settings.getByRole("status")).toHaveText("没有匹配的设置。");
  await filter.clear();
  await settings.getByRole("navigation", { name: "编辑器设置分组" }).getByRole("button", { name: "文件标签", exact: true }).click();
  await expect(settings.getByRole("group", { name: "文件标签宽度", exact: true })).toBeInViewport();
});

test("Editor 文件操作在宽栏仅显示行内按钮，窄栏展开时标题和触发按钮不移动", async ({ page }) => {
  const file = "01_Education_Practical_Life_Skills_And_School_Curriculum.md";
  await page.setViewportSize({ width: 1100, height: 800 });
  await setupIndependentEditor(page, { [file]: "# Education\n\n## School\n\nExample" }, file);
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const outline = page.getByRole("button", { name: "文档目录", exact: true });
  if (await outline.getAttribute("data-pinned") !== "true") await outline.click();
  await expect(page.getByRole("complementary", { name: "固定阅读面板" })).toBeVisible();

  const bar = page.locator(".document-title-bar:visible");
  const trigger = bar.getByRole("button", { name: "更多文件操作", exact: true });
  const copy = page.getByRole("button", { name: "导出副本", exact: true });
  const inlineCopy = bar.getByRole("button", { name: "导出副本", exact: true });
  const menu = page.getByRole("group", { name: "文件操作", exact: true }).filter({ has: copy });
  for (const view of ["渲染", "源码"]) {
    if (view === "源码") await bar.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
    for (const [style, editable] of [["light", false], ["mono-aware", true]] as const) {
      await displayWorkbenchPalette(page, style);
      const unlock = bar.getByRole("button", { name: /允许编辑|点击设为可编辑/ });
      const lock = bar.getByRole("button", { name: /设为只读/ });
      if (editable && await unlock.isVisible()) await unlock.click();
      if (!editable && await lock.isVisible()) await lock.click();
      await expect(editable ? lock : unlock).toBeVisible();
      await expect(inlineCopy).toBeVisible();
      await expect(trigger).toBeHidden();

      await page.setViewportSize({ width: 860, height: 800 });
      await expect(trigger).toBeVisible();
      await expect(copy).toBeHidden();
      const title = bar.getByText(file, { exact: true });
      const bounds = () => Promise.all([title.boundingBox(), trigger.boundingBox()]);
      const before = await bounds();
      await trigger.click();
      await expect(menu.getByRole("button", { name: "导出副本", exact: true })).toBeInViewport();
      await copy.click({ trial: true });
      expect(await bounds()).toEqual(before);

      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
      await expect(copy).toBeHidden();
      expect(await bounds()).toEqual(before);
      await trigger.click();
      await expect(copy).toBeVisible();
      await page.setViewportSize({ width: 1100, height: 800 });
      await expect(trigger).toBeHidden();
      await expect(inlineCopy).toBeVisible();
      await expect(copy).toHaveCount(1);
    }
  }
});

test("编辑标签溢出时通过更多菜单切换，保留活动标签和原有顺序", async ({ page }) => {
  const files = Object.fromEntries(["alpha.c", ...Array.from({ length: 13 }, (_, i) => "file-" + (i + 1) + ".c")].map(name => [name, "/* " + name + " */"]));
  await page.setViewportSize({ width: 600, height: 800 });
  await setupIndependentEditor(page, files);
  const strip = page.getByRole("tablist", { name: "编辑文件标签" });
  const more = page.getByRole("button", { name: "更多文件标签" });
  await expect(more).toBeVisible();
  await expect(strip.getByRole("tab", { name: "file-13.c" })).toHaveCount(0);
  await more.click();
  const picker = page.getByRole("dialog", { name: "切换编辑文件" });
  const query = picker.getByRole("textbox", { name: "按名称、路径或主机查找" });
  await expect(query).toBeFocused();
  await query.fill("file-13");
  await query.press("Enter");
  await expect(page.locator(".cm-content:visible")).toContainText("file-13.c");
  await expect(strip.getByRole("tab", { name: "file-13.c" })).toHaveAttribute("aria-selected", "true");
  const result = await strip.evaluate(element => ({
    overflow: getComputedStyle(element).overflowX,
    order: Array.from(element.children, child => child.getAttribute("data-editor-tab-id")),
  }));
  expect(result.overflow).toBe("clip");
  expect(result.order).toEqual(Object.keys(files).map(name => "/root/" + name));
  await page.setViewportSize({ width: 1800, height: 800 });
  await expect(more).toHaveCount(0);
  await expect(strip.getByRole("tab")).toHaveCount(Object.keys(files).length);
});

test("编辑标签拖拽和菜单排序会持久保存，关闭其它标签保留未保存内容", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int alpha;", "beta.c": "int beta;", "gamma.c": "int gamma;" });
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (value: string) => { (window as any).__tabClipboard = value; } } });
  });
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  const tab = (name: string) => tabs.getByRole("tab", { name: new RegExp(`${name}$`) });
  const menu = page.getByRole("menu", { name: "编辑文件标签菜单" });
  const command = async (name: string, label: string) => {
    await tab(name).click({ button: "right" });
    await menu.getByRole("menuitem", { name: label, exact: true }).click();
  };
  await expect(tab("alpha.c")).toHaveAttribute("aria-selected", "true");
  const source = (await tab("gamma.c").boundingBox())!, target = (await tab("alpha.c").boundingBox())!;
  await page.mouse.move(source.x + 10, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + 12, target.y + target.height / 2, { steps: 12 });
  await expect(tabs.locator('[data-editor-tab-id="/root/alpha.c"]')).toHaveAttribute("data-drop-edge", "before");
  await page.mouse.up();
  await expect(tabs.getByRole("tab")).toHaveText(["gamma.c", "alpha.c", "beta.c"]);
  await expect(tab("alpha.c")).toHaveAttribute("aria-selected", "true");
  await command("beta.c", "复制路径");
  await expect.poll(() => page.evaluate(() => (window as any).__tabClipboard)).toBe("/root");
  await command("beta.c", "复制完整路径");
  await expect.poll(() => page.evaluate(() => (window as any).__tabClipboard)).toBe("/root/beta.c");
  await command("gamma.c", "在文件浏览中显示");
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.revealed)).toEqual(["/root/gamma.c"]);
  await command("gamma.c", "向右移动标签");
  await expect(tabs.getByRole("tab")).toHaveText(["alpha.c", "gamma.c", "beta.c"]);
  await tab("gamma.c").press("Alt+ArrowRight");
  await expect(tabs.getByRole("tab")).toHaveText(["alpha.c", "beta.c", "gamma.c"]);
  await tab("gamma.c").press("Alt+ArrowLeft");
  await expect(tabs.getByRole("tab")).toHaveText(["alpha.c", "gamma.c", "beta.c"]);
  await page.reload();
  await expect(tabs.getByRole("tab")).toHaveText(["alpha.c", "gamma.c", "beta.c"]);
  await expect(tab("alpha.c")).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await page.locator(".cm-content:visible").fill("int changed;");
  await expect(tab("alpha.c")).toHaveAccessibleName("未保存 alpha.c");
  await command("beta.c", "关闭其它标签");
  const leave = page.getByRole("dialog", { name: "未保存的文件编辑" });
  await expect(leave).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(leave).toHaveCount(0);
  await expect(tabs.getByRole("tab")).toHaveCount(3);
  await expect(page.locator(".cm-content:visible")).toContainText("int changed;");
  await command("alpha.c", "关闭右侧标签");
  await expect(tabs.getByRole("tab")).toHaveCount(1);
  await expect(tab("alpha.c")).toHaveAttribute("aria-selected", "true");
});

for (const rendered of [false, true]) for (const readonly of [false, true]) test(`独立Editor选区悬浮工具与右键高亮保留 rendered=${rendered} readonly=${readonly}`, async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "first selected words\n\nsecond paragraph\n" });
  if (!readonly) await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  if (rendered) {
    await expect(page.getByRole("button", { name: "文件格式", exact: true })).toBeVisible();
    await selectDocumentLanguage(page, "markdown");
    await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  }
  const content = page.locator(rendered ? ".ProseMirror:visible" : ".cm-content:visible");
  const line = content.locator(rendered ? "p" : ".cm-line").first();
  await line.selectText();
  const box = (await line.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  const hover = page.getByRole("toolbar", { name: "选区编辑工具", exact: true });
  await expect(hover).toBeVisible();
  if (rendered && readonly) await expect(hover.getByRole("button", { name: "复制", exact: true })).toBeEnabled();
  // Right-click away from the selection must still operate on that selection.
  await content.locator(rendered ? "p" : ".cm-line").last().click({ button: "right", position: { x: 5, y: 8 } });
  const menu = page.getByRole("menu", { name: rendered ? "正文操作" : "源码编辑菜单", exact: true });
  await expect(menu).toBeVisible();
  await expect(hover).toHaveCount(0);
  if (rendered) {
    await expect(content.locator(".toolbar-preserved-selection")).toContainText("first selected words");
  } else {
    await expect.poll(async () => { const value = await sourceInfo(content); return value.value.slice(value.selectionStart, value.selectionEnd); }).toBe("first selected words");
    await expect(page.locator(".cm-selectionBackground").first()).toBeVisible();
  }
  await page.keyboard.press("Escape"); await expect(menu).toHaveCount(0);
});

for (const rendered of [false, true]) for (const readonly of [false, true]) test(`Editor 软件菜单右键空选区只定位光标 rendered=${rendered} readonly=${readonly}`, async ({ page }) => {
  const original = "first paragraph\n\nsecond paragraph\n";
  await setupIndependentEditor(page, { "alpha.c": original });
  if (!readonly) await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  if (rendered) {
    await expect(page.getByRole("button", { name: "文件格式", exact: true })).toBeVisible();
    await selectDocumentLanguage(page, "markdown");
    await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  }
  const content = page.locator(rendered ? ".ProseMirror:visible" : ".cm-content:visible");
  const target = content.getByText("second paragraph", { exact: true });
  const menu = page.getByRole("menu", { name: rendered ? "正文操作" : "源码编辑菜单", exact: true });
  const selection = async () => rendered ? content.evaluate(element => {
    const { state } = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
    return { empty: state.selection.empty, paragraph: state.selection.$head.parent.textContent };
  }) : sourceInfo(content).then(value => ({
    empty: value.selectionStart === value.selectionEnd,
    paragraph: value.value.slice(0, value.selectionEnd).split("\n").at(-1) ?? "",
  }));
  for (const imitateEarlyWordSelection of [false, true]) {
    if (rendered) await content.getByText("first paragraph", { exact: true }).click({ position: { x: 5, y: 8 } });
    else await selectSource(content, 0);
    await expect.poll(async () => (await selection()).empty).toBe(true);
    if (imitateEarlyWordSelection) {
      // Reproduce WebKit's selection between the original pointer gesture
      // and contextmenu, independently of the headless browser defaults.
      await target.evaluate((line, markdown) => {
        const simulate = (event: MouseEvent) => {
          if (!(event.target instanceof Node) || !line.contains(event.target)) return;
          const leaf = line.firstChild!;
          if (markdown) {
            const { editor } = line.closest(".ProseMirror") as HTMLElement & { editor: import("@tiptap/core").Editor };
            const from = editor.view.posAtDOM(leaf, 0);
            editor.commands.setTextSelection({ from, to: from + 6 });
          }
          window.getSelection()?.setBaseAndExtent(leaf, 0, leaf, 6);
        };
        document.addEventListener("contextmenu", simulate, { capture: true, once: true });
      }, rendered);
    }
    await target.click({ button: "right", position: { x: 24, y: 8 } });
    await expect(menu).toBeVisible();
    await expect.poll(selection).toMatchObject({ empty: true, paragraph: /^sec/ });
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
    await expect(content.locator(".toolbar-preserved-selection")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  }
  if (!rendered) expect((await sourceInfo(content)).value).toBe(original);
});

test("Editor选区工具打开下级菜单后保持可见且不透明", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "# Heading\n\nfirst selected words\n" });
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await selectDocumentLanguage(page, "markdown");
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  const line = page.locator(".ProseMirror:visible p").first(); await line.selectText();
  const box = (await line.boundingBox())!; await page.mouse.move(box.x + 12, box.y + box.height / 2);
  const hover = page.getByRole("toolbar", { name: "选区编辑工具", exact: true }); await expect(hover).toBeVisible();
  await hover.getByTitle("字号", { exact: true }).click();
  const menu = page.locator(".menu-dropdown-list:visible"); await expect(menu).toBeVisible();
  await page.mouse.move(page.viewportSize()!.width - 2, page.viewportSize()!.height - 2);
  await expect(hover).toHaveCSS("opacity", "1");
  await page.waitForTimeout(300); // Beyond the explicit 160ms leave deadline.
  await expect(hover).toBeVisible(); await expect(menu).toBeVisible();
});


test("启动恢复与权限窗口返回不凭空添加目录标签，显式新建仍可复制同路径", async ({ page }) => {
  await page.addInitScript(() => {
    const key = "cross:nr:local-file-browser";
    if (!localStorage.getItem(key)) {
      localStorage.setItem("cross:directory-tab-events", JSON.stringify([
        { cause: "restore", counts: [2, 1], active: 1 },
        { cause: "reveal-file", counts: [2, 2], active: 1 },
      ]));
      localStorage.setItem(key, JSON.stringify({ version: 2, active: 1, ratio: .5, groups: [
      { active: 1, tabs: ["Downloads", "Documents"].map((node, index) => ({ tabId: `left-${index}`, pinned: true, history: [{ rootId: "root", node, selected: [], scrollTop: 0 }], index: 0 })) },
      { active: 1, tabs: [
        { tabId: "right", history: [{ rootId: "root", node: "", selected: [], scrollTop: 0 }], index: 0 },
        { tabId: "legacy-reveal", showHidden: true, history: [{ rootId: "root", node: "", selected: [], scrollTop: 0 }, { rootId: "root", node: "Documents", selected: ["Documents/guide.md"], scrollTop: 0 }], index: 1 },
      ] },
    ] }));
    }
    let next = 1;
    const callbacks = new Map<number, (value: unknown) => void>();
    let reveal: number | undefined;
    (window as any).__revealDirectoryFile = () => {
      if (reveal === undefined) throw new Error("missing reveal listener");
      callbacks.get(reveal)?.({ event: "workbench:reveal-file", id: reveal, payload: { rootId: "root", node: "Documents/guide.md" } });
    };
    (window as any).__TAURI_INTERNALS__ = { transformCallback(fn: (value: unknown) => void) { const id = next++; callbacks.set(id, fn); return id; }, unregisterCallback() {}, async invoke(command: string, args: { event?: string; handler?: number }) {
      if (command === "plugin:event|listen") {
        if (args.event === "workbench:reveal-file") reveal = args.handler;
        return next++;
      }
      if (command === "workbench_window_role") return "browser";
      if (command === "workbench_editor_presence") return { present: false, revision: 0 };
      if (command === "local_files_roots") return [{ id: "root", name: "Home" }];
      if (command === "local_files_list") { await new Promise(resolve => setTimeout(resolve, 100)); return { nodes: [], next: null }; }
    } };
  });
  await page.goto("/cross.html");
  const tabs = page.getByRole("tablist", { name: "左栏目录标签" });
  const rightTabs = page.getByRole("tablist", { name: "右栏目录标签" });
  for (let pass = 0; pass < 3; pass++) {
    await expect(rightTabs.getByRole("tab")).toHaveCount(1);
    await expect(tabs.getByRole("tab")).toHaveText([/Downloads$/, /Documents$/]);
    const add = tabs.getByRole("button", { name: "新建目录标签", exact: true });
    await page.evaluate(() => { window.dispatchEvent(new Event("blur")); window.dispatchEvent(new Event("focus")); });
    // An isolated click delivered after a native sheet is not a new user press.
    await add.dispatchEvent("click", { detail: 1 });
    await expect(tabs.getByRole("tab")).toHaveCount(2);
    await rightTabs.getByRole("tab").click();
    await page.evaluate(() => (window as any).__revealDirectoryFile());
    await expect(tabs.getByRole("tab", { name: /Documents$/ })).toHaveAttribute("aria-selected", "true");
    await expect(rightTabs.getByRole("tab")).toHaveCount(1);
    await page.reload();
  }
  await tabs.getByRole("button", { name: "新建目录标签", exact: true }).click();
  await expect(tabs.getByRole("tab")).toHaveCount(3);
  await page.reload(); await expect(tabs.getByRole("tab")).toHaveCount(3);
});

test("Editor工具栏开关与更多工具在源码、渲染、文件切换和重启后恢复", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "# Heading\n\nfirst paragraph\n", "beta.c": "int beta;\n" });
  await expect(page.getByRole("button", { name: "文件格式", exact: true })).toBeVisible();
  await selectDocumentLanguage(page, "markdown");
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  const more = page.getByRole("button", { name: "更多工具", exact: true });
  const toolbar = page.getByRole("toolbar", { name: "源码编辑工具", exact: true });
  await toolbar.getByRole("button", { name: "软换行", exact: true }).click();
  await toolbar.getByRole("button", { name: "语法高亮", exact: true }).click();
  await toolbar.getByRole("button", { name: "源码微渲染", exact: true }).click();
  await more.click(); await expect(more).toHaveAttribute("aria-pressed", "false");
  await page.reload();
  await expect(more).toHaveAttribute("aria-pressed", "false"); await expect(toolbar).toBeHidden();
  await more.click(); await expect(toolbar).toBeVisible();
  await expect(toolbar.getByRole("button", { name: "软换行", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(toolbar.getByRole("button", { name: "语法高亮", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(toolbar.getByRole("button", { name: "源码微渲染", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("tab", { name: "beta.c", exact: true }).click(); await expect(more).toHaveAttribute("aria-pressed", "true");
  await expect(toolbar.getByRole("button", { name: "软换行", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("tab", { name: "alpha.c", exact: true }).click();
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect(more).toHaveAttribute("aria-pressed", "true"); await more.click();
  await page.reload(); await expect(more).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("toolbar", { name: "文档阅读工具", exact: true })).toHaveCount(0);
  await more.click(); await expect(page.getByRole("toolbar", { name: "文档阅读工具", exact: true })).toBeVisible();
  await page.evaluate(() => { const original = Storage.prototype.setItem; Storage.prototype.setItem = function(key, value) { if (key.endsWith(":editor-toolbar")) throw new Error("TOOLBAR_QUOTA"); return original.call(this, key, value); }; });
  await more.click();
  await expect(page.getByRole("dialog", { name: "文件操作异常", exact: true })).toContainText("TOOLBAR_QUOTA");
  await expect(more).toHaveAttribute("aria-pressed", "true");
});

for (const [format, filename, raw] of [
  ["Flow", "diagram.flow", "### First stage\n\nCheck input.\n\n### Second stage\n\nRun task."],
  ["Mermaid", "diagram.mmd", "flowchart LR\n  A[Start] --> B[Finish]"],
] as const) {
  test(`独立 Editor 的 ${format} 支持并排和整页预览，返回源码保留编辑会话`, async ({ page }) => {
    await setupIndependentEditor(page, { [filename]: raw }, filename);
    const workspace = page.getByRole("region", { name: "文件源码工作区" });
    const area = workspace.locator(".cm-content");
    await expect(area).toHaveAttribute("contenteditable", "false");
    await expect.poll(async () => (await sourceInfo(area)).value).toBe(raw);
    await workspace.getByRole("button", { name: "并排预览", exact: true }).click();
    const split = workspace.locator(".markdown-preview-pane");
    const diagram = (scope: Locator) => format === "Flow"
      ? scope.locator(".flow-block-content").getByText("Second stage", { exact: true })
      : scope.locator("svg[aria-roledescription]");
    await expect(diagram(split)).toBeVisible();

    const open = workspace.getByRole("button", { name: `切换到 ${format} 渲染`, exact: true });
    const back = workspace.getByRole("button", { name: `切换到 ${format} 源码`, exact: true });
    const preview = workspace.getByLabel(`${format} 渲染`, { exact: true });
    await open.click();
    await expect(diagram(preview)).toBeVisible();
    await expect(area).toBeHidden();
    await page.reload();
    await expect(diagram(preview)).toBeVisible();
    await back.click();
    await workspace.getByRole("button", { name: "允许编辑", exact: true }).click();
    await expect(area).toBeEditable();
    const changed = raw.replace(/Second stage|Finish/, "Updated");
    await replaceSource(area, changed);
    await open.click();
    await expect(preview).toContainText("Updated");
    await back.click();
    await expect.poll(async () => (await sourceInfo(area)).value).toBe(changed);
    await area.focus();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(async () => (await sourceInfo(area)).value).toBe(raw);
    expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
  });
}

test("Markdown 源码和渲染在只读与编辑下共用分隔线并使用滚动条实际占宽", async ({ page }) => {
  await setupIndependentEditor(page, { "guide.md": "# Heading\n\nFirst paragraph\n" });
  await page.getByRole("tab", { name: "guide.md", exact: true }).click();
  const scope = page.getByRole("region", { name: "文件源码工作区" });
  const scrollbars = await documentRailScrollbar(page);
  const check = async (source: boolean) => {
    const widths: { body: number; scrollbar: number }[] = [];
    for (const occupied of [false, true, false]) {
      await scrollbars.set(occupied);
      await expect.poll(async () => {
        const rail = await measureDocumentRail(scope, source);
        const matchesScrollbar = occupied ? !scrollbars.customWidth || rail.scrollbar === 12 : rail.scrollbar === 0;
        return rail.title && rail.toolbar && rail.status && matchesScrollbar ? rail.maxDifference : Infinity;
      }).toBeLessThan(1);
      const { width, scrollbar } = await measureDocumentRail(scope, source);
      widths.push({ body: width, scrollbar });
    }
    expect(widths[0].body - widths[1].body).toBeCloseTo(widths[1].scrollbar, 0);
    expect(widths[2].body).toBeCloseTo(widths[0].body, 0);
  };
  await check(false);
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await check(true);
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await check(true);
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await check(false);
});

test("Markdown 渲染在只读与编辑间保持正文上边缘", async ({ page }) => {
  await setupIndependentEditor(page, { "guide.md": "# Heading\n\nFirst paragraph\n" });
  await page.getByRole("tab", { name: "guide.md", exact: true }).click();
  const body = page.getByLabel("Markdown 渲染", { exact: true }).locator(".ProseMirror");
  const measure = () => body.evaluate(element => {
    const root = element.closest(".note-editor")!;
    const title = root.querySelector(".document-title-bar")!.getBoundingClientRect();
    const toolbar = root.querySelector(".document-toolbar");
    const bar = toolbar?.getBoundingClientRect();
    return { top: element.getBoundingClientRect().top - title.bottom, barHeight: bar?.height, barTop: bar ? bar.top - title.bottom : null };
  });
  for (const palette of ["柔和浅色", "清雅"]) {
    const settings = await openWorkbenchEditorSettings(page);
    await selectWorkbenchPalette(settings, palette);
    await settings.getByRole("button", { name: "关闭编辑器设置", exact: true }).click();
    const read = await measure();
    await page.getByRole("button", { name: "点击设为可编辑" }).click();
    await expect(body).toBeEditable();
    const edit = await measure();
    expect(edit, palette).toEqual(read);
    await page.getByRole("button", { name: "点击设为只读" }).click();
    await expect.poll(() => body.evaluate(element => (element as HTMLElement).isContentEditable)).toBe(false);
  }
});

test("窄窗口的渲染和源码工具栏支持横向滚动和末端工具", async ({ page, browserName }) => {
  await page.setViewportSize({ width: 620, height: 800 });
  await setupIndependentEditor(page, { "tools.md": "# 工具栏\n\n正文\n" }, "tools.md");
  const rendered = page.locator(".document-editing-tools:visible");
  const source = page.getByRole("toolbar", { name: "源码编辑工具" });
  const checkScroll = async (toolbar: Locator) => {
    await expect(toolbar).toHaveCSS("overflow-x", "auto");
    await expect.poll(() => toolbar.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(50);
    const box = (await toolbar.boundingBox())!;
    await page.mouse.move(box.x + 25, box.y + box.height - 3);
    await expect(toolbar).toHaveCSS("--document-toolbar-thumb", /^(?!transparent).+/);
    if (browserName === "chromium") {
      await page.mouse.down();
      await page.mouse.move(box.x + 85, box.y + box.height - 3, { steps: 5 });
      await page.mouse.up();
    } else {
      await page.mouse.wheel(260, 0);
    }
    await expect.poll(() => toolbar.evaluate(el => el.scrollLeft)).toBeGreaterThan(20);
  };
  for (const palette of ["light", "calm"]) {
    await displayWorkbenchPalette(page, palette);
    await expect(page.locator(".document-reading-tools:visible")).toHaveCSS("overflow-x", "auto");
    await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
    await checkScroll(rendered);
    const size = rendered.getByRole("button", { name: "字号", exact: true });
    await size.scrollIntoViewIfNeeded();
    await size.click();
    await expect(rendered.locator(".menu-dropdown-list:visible")).toBeVisible();
    await rendered.getByRole("button", { name: "20px", exact: true }).click();
    await expect(size).toContainText("20");
    await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
    await source.evaluate(el => { el.scrollLeft = 0; });
    await checkScroll(source);
    const last = source.getByRole("button", { name: "自动缩进全文", exact: true });
    await last.focus();
    await expect(last).toBeInViewport();
    await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
    await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  }
});

test("磁盘 Markdown 的渲染与源码工具按相同顺序呈现代码块、引用和列表", async ({ page }) => {
  await setupIndependentEditor(page, { "guide.md": "# Heading\n\nFirst paragraph\n" });
  await page.getByRole("tab", { name: "guide.md", exact: true }).click();
  await page.getByRole("button", { name: "点击设为可编辑" }).click();
  const order = (element: Element) => Array.from(element.querySelectorAll("button"))
    .map(button => (button.getAttribute("aria-label") ?? button.title).split(/ [（(]/, 1)[0])
    .filter(label => ["代码块", "引用", "无序列表", "有序列表"].includes(label));
  const group = ["代码块", "引用", "无序列表", "有序列表"];
  const view = page.locator(".workbench-rendered-session:visible");
  const render = view.locator(".document-editing-tools");
  await expect.poll(() => render.evaluate(order)).toEqual(group);
  const body = view.locator(".ProseMirror");
  await body.getByText("First paragraph", { exact: true }).click();
  await view.getByRole("button", { name: "块号/折叠", exact: true }).click();
  const gutter = page.getByRole("menu", { name: "块号/折叠", exact: true });
  for (const name of ["显示块号", "显示折叠图标"]) {
    const setting = gutter.getByRole("menuitemcheckbox", { name, exact: true });
    if (await setting.getAttribute("aria-checked") === "true") await setting.click();
  }
  await page.keyboard.press("Escape");
  await expect(body).toHaveCSS("padding-left", "0px");
  await view.getByRole("button", { name: "块级操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "在下方插入段落", exact: true }).click();
  await expect(body).toBeFocused();
  await page.keyboard.insertText("New disk paragraph");
  await expect(body.locator("p").last()).toHaveText("New disk paragraph");
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  const source = page.getByRole("toolbar", { name: "源码编辑工具", exact: true });
  await expect.poll(() => source.evaluate(order)).toEqual(group);
  const editor = page.getByRole("textbox", { name: "Markdown 源码", exact: true });
  await expect(editor).toContainText("New disk paragraph");
  await source.getByRole("button", { name: "代码块", exact: true }).click();
  await expect(editor).toContainText("```");
});

test("磁盘 Markdown 表格右键添加列后可直接在同一行输入", async ({ page }) => {
  await setupIndependentEditor(page, { "guide.md": "| A | B |\n| --- | --- |\n| A1 | B1 |\n" });
  await page.getByRole("tab", { name: "guide.md", exact: true }).click();
  await page.getByRole("button", { name: "点击设为可编辑" }).click();
  const body = page.getByLabel("Markdown 渲染", { exact: true }).locator(".ProseMirror");
  await body.getByText("B1", { exact: true }).click({ button: "right" });
  const context = page.getByRole("menu", { name: "正文操作" });
  await context.getByRole("button", { name: "表格", exact: true }).click();
  await context.getByRole("button", { name: "表格操作", exact: true }).click();
  await page.locator(".table-context-menu").getByRole("button", { name: "在右侧添加列", exact: true }).click();
  await expect(context).toHaveCount(0);
  await expect(body).toBeFocused();
  await page.keyboard.insertText("C1");
  await expect(body.locator("tr").nth(1).locator("td").nth(2)).toHaveText("C1");
  await expect(body.getByText("B1", { exact: true })).toBeVisible();
});

test("磁盘 Markdown 链接右键复制原始地址，覆盖渲染与源码", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async (value: string) => {
      sessionStorage.setItem("fixture-copied-link", value);
    } });
  });
  const href = "./other.md#part";
  await setupIndependentEditor(page, { "guide.md": `# Heading\n\n[目标链接](${href})\n\n普通文字\n` });
  await page.getByRole("tab", { name: "guide.md", exact: true }).click();
  const link = page.getByRole("link", { name: "目标链接", exact: true });
  const copied = () => page.evaluate(() => sessionStorage.getItem("fixture-copied-link"));
  const copy = () => page.getByRole("menuitem", { name: "复制链接", exact: true }).click();
  await link.click({ button: "right" });
  await copy();
  await expect.poll(copied).toBe(href);
  await page.getByRole("button", { name: "点击设为可编辑" }).click();
  await page.getByText("普通文字", { exact: true }).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "复制链接", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await link.click({ button: "right" });
  await copy();
  await expect.poll(copied).toBe(href);
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  const source = page.getByRole("textbox", { name: "Markdown 源码", exact: true });
  await sourceInfo(source);
  const point = await source.evaluate(element => {
    const view = (window as any).sourceCM.EditorView.findFromDOM(element);
    return view.coordsAtPos(view.state.doc.toString().indexOf("目标链接") + 1);
  });
  await page.evaluate(() => sessionStorage.removeItem("fixture-copied-link"));
  await page.mouse.click(point.left + 1, (point.top + point.bottom) / 2, { button: "right" });
  await copy();
  await expect.poll(copied).toBe(href);
});

test("目录命令捕获当前栏工作目录，最小化后完成提示，关闭运行中命令需确认", async ({ page }) => {
  await page.addInitScript(() => {
    let done = false, runs = 0, stops = 0, pollAvailable = false;
    const copied: string[] = [];
    const scripts: string[] = [];
    Object.defineProperty(navigator.clipboard, "writeText", { value: async (text: string) => { copied.push(text); } });
    Object.assign(window, { directoryShellCopied: copied, directoryShellScripts: scripts, resumeShellProgress: () => { pollAvailable = true; }, finishDirectoryShell: () => { done = true; }, directoryShellCalls: () => [runs, stops] });
    (window as any).__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      unregisterCallback() {},
      async invoke(command: string, args: any) {
        if (command === "local_files_roots") return [{ id: "shell-root", name: "Work" }];
        if (command === "local_files_display_path") return "/work";
        if (command === "local_files_list") return { nodes: [{ id: "notes!.txt", name: "notes!.txt", directory: false, size: 4 }], next: null, total: 1 };
        if (command === "workbench_run_shell") {
          if (args.rootId !== "shell-root" || args.node !== "" || !args.script.startsWith("printf")) throw new Error("Unexpected shell request");
          scripts.push(args.script);
          done = false;
          return { id: ++runs, pid: 31 };
        }
        if (command === "workbench_tool_status" && !pollAvailable) throw new Error("PROGRESS_UNAVAILABLE");
        if (command === "workbench_tool_status") return { done, code: done ? 0 : null, stdout: done ? "working\n  complete\n" : "working", stderr: done ? "finished\n  details\n" : "", bytes: 15, truncated: false, error: null };
        if (command === "workbench_stop_tool") { stops++; done = true; }
      },
    };
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("button", { name: "过滤名称" }).click();
  await page.keyboard.press("!");
  await expect(left.getByRole("searchbox", { name: "过滤文件名称" })).toHaveValue("!");
  await expect(page.getByRole("dialog", { name: "! 目录命令" })).toHaveCount(0);
  await left.getByRole("searchbox", { name: "过滤文件名称" }).fill("");
  await page.keyboard.press("Escape");
  await left.getByRole("listbox", { name: "文件列表" }).focus();
  await page.keyboard.press("!");
  const dialog = page.getByRole("dialog", { name: "! 目录命令" });
  const command = dialog.getByRole("textbox", { name: "Shell 命令" });
  await command.fill("printf hello");
  await command.press("Enter");
  await expect(dialog.getByRole("alert")).toContainText("读取进度失败，将重试");
  await page.evaluate(() => (window as any).resumeShellProgress());
  await expect(dialog).toContainText("working");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  const heading = dialog.locator(".workspace-dialog-heading");
  const minimize = heading.getByRole("button", { name: "最小化到状态栏" });
  const close = heading.getByRole("button", { name: "关闭! 目录命令" });
  expect((await minimize.boundingBox())!.x).toBeLessThan((await close.boundingBox())!.x);
  await expect(dialog.getByRole("button", { name: "重新执行命令" })).toBeDisabled();
  await minimize.click();
  await expect(page.getByRole("button", { name: "! 命令运行中" })).toBeVisible();
  await page.evaluate(() => (window as any).finishDirectoryShell());
  const complete = page.getByRole("button", { name: "! 命令已结束" });
  await expect(complete).toHaveAttribute("data-complete", "true");
  await complete.click();
  await expect(dialog).toContainText("退出状态 0");
  await expect(dialog).toContainText("finished");
  await dialog.getByRole("button", { name: "复制标准输出" }).click();
  await dialog.getByRole("button", { name: "复制标准错误" }).click();
  expect(await page.evaluate(() => (window as any).directoryShellCopied)).toEqual(["working\n  complete\n", "finished\n  details\n"]);
  await dialog.getByRole("button", { name: "重新执行命令" }).click();
  await expect(dialog.getByRole("button", { name: "复制标准错误" })).toBeDisabled();
  expect(await page.evaluate(() => (window as any).directoryShellScripts)).toEqual(["printf hello", "printf hello"]);
  await page.evaluate(() => (window as any).finishDirectoryShell());
  await expect(dialog).toContainText("退出状态 0");
  await close.click();
  await directoryTool(left, "在当前目录执行命令");
  await command.fill("printf second");
  await command.press("Enter");
  await expect(dialog).toContainText("working");
  await close.click();
  await dialog.getByRole("button", { name: "继续运行" }).click();
  expect(await page.evaluate(() => (window as any).directoryShellCalls())).toEqual([3, 0]);
  await close.click();
  await dialog.getByRole("button", { name: "终止并关闭" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).directoryShellCalls())).toEqual([3, 1]);
});

test("文件树标题与文档标题等高，折叠其它目录保留当前分支，滚动条随悬停显示", async ({ page }) => {
  const files = Object.fromEntries(Array.from({ length: 75 }, (_, index) => [`docs/${index.toString().padStart(2, "0")}.txt`, "text"]));
  await setupIndependentEditor(page, { ...files, "docs/note.md": "# Heading\n\nText", "other/nested/leaf.txt": "leaf" }, "docs/note.md");
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  const list = tree.getByRole("list", { name: "已授权目录" });
  await tree.getByRole("button", { name: "在文件树中显示当前文件" }).click();
  await expect(list.getByRole("button", { name: "note.md", exact: true })).toBeAttached();
  const height = () => page.evaluate(() => {
    const heading = document.querySelector(".workbench-tree-heading");
    const title = Array.from(document.querySelectorAll(".local-file-titlebar, .note-title-row")).find(element => element.getClientRects().length);
    return Math.abs((heading?.getBoundingClientRect().height ?? 0) - (title?.getBoundingClientRect().height ?? 0));
  });
  await expect.poll(height).toBeLessThan(1);
  await tree.getByRole("button", { name: "折叠所有目录" }).click();
  await expect(list.getByRole("button", { name: "docs", exact: true })).toHaveCount(0);
  await tree.getByRole("button", { name: "展开所有目录" }).click();
  await expect(list.getByRole("button", { name: "leaf.txt", exact: true })).toBeAttached();
  await tree.getByRole("button", { name: "折叠其它目录" }).click();
  await expect(list.getByRole("button", { name: "leaf.txt", exact: true })).toHaveCount(0);
  await expect(list.getByRole("button", { name: "note.md", exact: true })).toBeAttached();
  const thumb = () => list.evaluate(element => getComputedStyle(element).getPropertyValue("--edge-scrollbar-thumb").trim());
  await expect.poll(thumb).toBe("transparent");
  await list.hover({ position: { x: 24, y: 35 } });
  await expect.poll(thumb).not.toBe("transparent");
  await page.locator(".workbench-editor-tabbar").hover();
  await expect.poll(thumb).toBe("transparent");
});

test("Editor 展开所有目录时重试授权读取，保留其它分支并可单独重试被拒绝的目录", async ({ page }) => {
  await setupIndependentEditor(page, {
    "alpha.c": "current", "Documents/note.txt": "readable after consent",
    "Downloads/file.txt": "initially denied", "Other/sub/leaf.txt": "unaffected",
  }, "alpha.c", {}, true, 2);
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  await expect(tree.getByRole("button", { name: "alpha.c", exact: true })).toBeVisible();
  await tree.getByRole("button", { name: "折叠所有目录", exact: true }).click();
  await page.evaluate(() => {
    const { directoryDenials } = (window as any).__editorFixture;
    directoryDenials.set("Documents", 1);
    directoryDenials.set("Downloads", 10);
  });
  await tree.getByRole("button", { name: "展开所有目录", exact: true }).click();
  await expect(tree.getByRole("button", { name: "note.txt", exact: true })).toBeVisible();
  await expect(tree.getByRole("button", { name: "leaf.txt", exact: true })).toBeVisible();
  const downloads = tree.getByRole("button", { name: "Downloads", exact: true }).locator("..");
  await expect(downloads.getByRole("status")).toHaveText("无法读取目录。请检查该目录的访问权限后重试。");
  await expect(tree.getByRole("status")).toHaveCount(1);
  const deniedReads = await page.evaluate(() => [...(window as any).__editorFixture.directoryDenials.entries()]);
  expect(deniedReads).toEqual([["Documents", 0], ["Downloads", 8]]);
  await page.evaluate(() => (window as any).__editorFixture.directoryDenials.delete("Downloads"));
  await downloads.getByRole("button", { name: "重试读取目录", exact: true }).click();
  await expect(downloads.getByRole("button", { name: "file.txt", exact: true })).toBeVisible();
  await expect(downloads.getByRole("status")).toHaveCount(0);
  await expect(tree.getByRole("button", { name: "leaf.txt", exact: true })).toBeVisible();
});

test("外观可独立设置界面字体和字号并在重开后恢复", async ({ page }) => {
  await page.goto("/cross.html");
  await page.getByRole("button", { name: "外观设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "外观设置", exact: true });
  await settings.getByRole("combobox", { name: "界面字体" }).selectOption("serif");
  await settings.getByRole("combobox", { name: "界面字号" }).selectOption("18");
  const app = page.locator(".cross-app");
  await expect(app).toHaveCSS("font-size", "18px");
  const icon = page.getByRole("toolbar", { name: "双栏文件操作" }).getByRole("button", { name: "外观设置", exact: true }).locator("svg");
  await expect(icon).toHaveCSS("width", "20px");
  await settings.getByRole("combobox", { name: "工具栏图标大小" }).selectOption("12");
  await expect(icon).toHaveCSS("width", "12px");
  await expect.poll(() => app.evaluate(element => getComputedStyle(element).fontFamily)).toContain("Georgia");
  await page.reload();
  await expect(icon).toHaveCSS("width", "12px");
  await expect(app).toHaveCSS("font-size", "18px");
  await expect.poll(() => app.evaluate(element => getComputedStyle(element).fontFamily)).toContain("Georgia");
});

test("Editor 键盘在标签间连续移动焦点，确认后才切换文档", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int alpha;", "beta.c": "int beta;", "gamma.c": "int gamma;" });
  const tabs = page.getByRole("tablist", { name: "编辑文件标签", exact: true });
  const alpha = tabs.getByRole("tab", { name: "alpha.c", exact: true });
  const beta = tabs.getByRole("tab", { name: "beta.c", exact: true });
  const gamma = tabs.getByRole("tab", { name: "gamma.c", exact: true });
  await expect(page.locator(".cm-content:visible")).toHaveText("int alpha;");
  await alpha.focus();
  await page.keyboard.press("ArrowRight");
  await expect(beta).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(gamma).toBeFocused();
  await expect(alpha).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect(alpha).toBeFocused();
  await page.keyboard.press("End");
  await expect(gamma).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(gamma).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".cm-content:visible")).toHaveText("int gamma;");
});

test("Editor 标签栏按访问历史前进后退，跳过关闭的文件并保留失败前的位置", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "alpha", "beta.c": "beta", "gamma.c": "gamma" }, "alpha.c");
  const alpha = page.getByRole("tab", { name: "alpha.c", exact: true });
  const beta = page.getByRole("tab", { name: "beta.c", exact: true });
  const gamma = page.getByRole("tab", { name: "gamma.c", exact: true });
  const previous = page.getByRole("button", { name: "上一个访问的文件", exact: true });
  const next = page.getByRole("button", { name: "下一个访问的文件", exact: true });
  await expect(previous).toBeDisabled();
  await beta.click();
  await expect(beta).toHaveAttribute("aria-selected", "true");
  await gamma.click();
  await expect(gamma).toHaveAttribute("aria-selected", "true");
  await previous.click();
  await expect(beta).toHaveAttribute("aria-selected", "true");
  await expect(next).toBeEnabled();
  await previous.click();
  await expect(alpha).toHaveAttribute("aria-selected", "true");
  await expect(previous).toBeDisabled();
  await next.click();
  await expect(beta).toHaveAttribute("aria-selected", "true");
  await gamma.hover();
  await page.getByRole("button", { name: "关闭 gamma.c", exact: true }).click();
  await expect(gamma).toHaveCount(0);
  await expect(next).toBeDisabled();
  await page.evaluate(() => { (window as any).__editorFixture.rejectSelection = true; });
  await previous.click();
  const error = page.getByRole("dialog", { name: "编辑器操作异常" });
  await expect(error.getByRole("alert")).toContainText("标签清单写入失败");
  await expect(beta).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await page.evaluate(() => { (window as any).__editorFixture.rejectSelection = false; });
  await previous.click();
  await expect(alpha).toHaveAttribute("aria-selected", "true");
});

for (const rendered of [false, true]) test(`Cross Editor Markdown 目录层级颜色在深浅主题可读 rendered=${rendered}`, async ({ page }) => {
  await setupIndependentEditor(page, { "colors.md": headingOutlineMarkdown }, "colors.md");
  if (!rendered) await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  const outline = page.getByRole("button", { name: rendered ? "文档目录" : "目录", exact: true });
  if (await outline.getAttribute("data-pinned") !== "true") await outline.click();
  const list = page.locator(".document-outline-list:visible");
  await page.mouse.move(1, 1);
  for (const style of ["classic", "calm", "calm-compact", "paper", "minimal", "nine-rings", "mono-aware", "yugen", "wabi-sabi"]) {
    const palettes: string[][] = [];
    for (const dark of [false, true]) {
      await page.evaluate(({ style, dark }) => {
        const root = document.documentElement;
        root.dataset.interfaceStyle = style;
        root.dataset.workbenchPalette = style === "classic" ? (dark ? "dark" : "light") : style;
        root.classList.toggle("theme-dark", dark);
        root.classList.toggle("theme-light", !dark);
      }, { style, dark });
      palettes.push(await expectHeadingOutlineContrast(list, `${style} ${dark ? "dark" : "light"}`));
    }
    expect(palettes[0]).not.toEqual(palettes[1]);
  }
});

test("Editor 系统菜单恢复最近关闭的标签，重开后可重试并恢复原位置", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "alpha", "beta.c": "beta", "gamma.c": "gamma" });
  const tablist = page.getByRole("tablist", { name: "编辑文件标签" });
  const tab = (name: string) => tablist.getByRole("tab", { name, exact: true });
  const close = async (name: string) => {
    await tab(name).hover();
    await page.getByRole("button", { name: `关闭 ${name}`, exact: true }).click();
    await expect(tab(name)).toHaveCount(0);
  };
  const reopen = () => page.evaluate(() => (window as any).__editorEmit("workbench:reopen-closed-tab"));
  await close("beta.c");
  await close("gamma.c");
  await page.reload();
  await expect(tab("alpha.c")).toHaveAttribute("aria-selected", "true");
  await page.evaluate(() => { (window as any).__editorFixture.rejectSelection = true; });
  await reopen();
  await expect(page.getByRole("dialog", { name: "编辑器操作异常" })).toContainText("标签清单写入失败");
  await page.evaluate(() => { (window as any).__editorFixture.rejectSelection = false; });
  await reopen();
  await expect(tab("gamma.c")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await reopen();
  await expect(tab("gamma.c")).toHaveAttribute("aria-selected", "true");
  await reopen();
  await expect(tab("beta.c")).toHaveAttribute("aria-selected", "true");
  await expect(tablist.getByRole("tab")).toHaveText(["alpha.c", "beta.c", "gamma.c"]);
  await reopen();
  await expect(tab("beta.c")).toHaveAttribute("aria-selected", "true");
});

test("Editor 文件树可核对受阻草稿，删除确认不覆盖另一窗口的新草稿", async ({ page }) => {
  await setupIndependentEditor(page, { "docs/active.txt": "active" }, "docs/active.txt", {}, false, 50);
  const inject = (source: string) => page.evaluate(async content => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("file-workbench-local-recovery", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("drafts", { keyPath: "identity" });
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction("drafts", "readwrite");
        tx.objectStore("drafts").put({ identity: "root:docs/other.txt", source: content, baseSource: "base", baseRevision: "1", savedAt: Date.now(), lineEnding: "lf", bom: false });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
      request.onerror = () => reject(request.error);
    });
  }, source);
  await inject("review me");
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  await tree.getByRole("button", { name: "docs", exact: true }).click({ button: "right" });
  await page.getByRole("menu", { name: "文件树菜单" }).getByRole("menuitem", { name: "删除本目录及所有子文件" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "确认", exact: true }).click();
  const queue = page.getByRole("dialog", { name: "文件操作队列" });
  await expect(queue).toContainText("关联恢复草稿");
  await queue.getByRole("button", { name: "收起操作队列" }).click();
  await page.getByRole("button", { name: "处理受阻草稿" }).click();
  const dialog = page.getByRole("dialog", { name: "恢复草稿" });
  await expect(dialog).toContainText("/root/docs/other.txt");
  await expect(dialog).toContainText("review me");
  await expect(dialog.getByRole("button", { name: "下载草稿" })).toBeEnabled();
  await expect(dialog.getByRole("button", { name: "恢复已关闭的编辑草稿" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "删除草稿", exact: true }).click();
  await inject("preserve me");
  await dialog.getByRole("button", { name: "确认删除草稿" }).click();
  await expect(dialog).toContainText("草稿已变化");
  await expect(dialog).toContainText("preserve me");
  await dialog.getByRole("button", { name: "删除草稿", exact: true }).click();
  await dialog.getByRole("button", { name: "确认删除草稿" }).click();
  await expect(dialog).toContainText("此草稿已处理");
  expect(await page.evaluate(() => (window as any).__editorFixture.sources["docs/active.txt"])).toBe("active");
});

test("Editor 文件树可对关闭文件改名和跨授权目录移动，并保护已打开的目录子项", async ({ page }) => {
  await setupIndependentEditor(page, { "docs/active.txt": "active" }, "docs/active.txt", {}, false, 50);
  await page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    fixture.sources["docs/move.txt"] = "move content";
    fixture.sources["obsolete/deep/old.txt"] = "old";
  });
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  const menu = page.getByRole("menu", { name: "文件树菜单" });
  const action = async (item: string, label: string) => {
    await tree.getByRole("button", { name: item, exact: true }).click({ button: "right" });
    await menu.getByRole("menuitem", { name: label, exact: true }).click();
  };
  const queue = page.getByRole("dialog", { name: "文件操作队列" });
  const closeQueue = () => queue.getByRole("button", { name: "收起操作队列" }).click();
  const confirmName = async (title: string, name: string) => {
    const dialog = page.getByRole("dialog", { name: title });
    await dialog.getByRole("textbox", { name: "名称" }).fill(name);
    await dialog.getByRole("button", { name: "确认", exact: true }).click();
    await expect(queue.getByRole("article").last()).toContainText("成功 1 项");
    await closeQueue();
  };
  await action("docs", "新建目录");
  await confirmName("新建文件夹", "fresh");
  await expect(tree.getByRole("button", { name: "fresh", exact: true })).toBeVisible();
  await action("fresh", "新建文件");
  await confirmName("新建文件", "new.txt");
  await tree.getByRole("button", { name: "fresh", exact: true }).click();
  await expect(tree.getByRole("button", { name: "new.txt", exact: true })).toBeVisible();
  const rename = tree.getByRole("textbox", { name: "重命名", exact: true });
  await tree.getByRole("button", { name: "move.txt", exact: true }).press("F2");
  await expect(rename).toBeFocused();
  expect(await rename.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, 4]);
  await rename.fill("renamed.txt");
  await rename.press("Enter");
  await action("renamed.txt", "移动到…");
  const destination = page.getByRole("dialog", { name: "移动到目录" });
  await expect(destination.getByRole("button", { name: "移动到此目录" })).toBeDisabled();
  await destination.getByRole("button", { name: "添加授权目录" }).click();
  const folders = destination.getByRole("list", { name: "可选目标子目录" });
  await folders.getByRole("button", { name: "deep", exact: true }).click();
  await folders.getByRole("button", { name: "nested", exact: true }).click();
  await expect(destination.getByLabel("完整目标目录")).toContainText("/destination/deep/nested");
  await destination.getByRole("button", { name: "移动到此目录" }).click();
  await expect(queue.getByRole("article").last()).toContainText("成功 1 项");
  await closeQueue();
  expect(await page.evaluate(() => (window as any).__editorFixture.targetFiles["deep/nested/renamed.txt"])).toBe("move content");
  await expect(tree.getByRole("button", { name: "renamed.txt", exact: true })).toHaveCount(0);

  await action("new.txt", "删除");
  const trash = page.getByRole("dialog", { name: "移入系统回收站" });
  await trash.getByRole("button", { name: "确认", exact: true }).click();
  await expect(queue.getByRole("article").last()).toContainText("成功 1 项");
  await closeQueue();
  await expect(tree.getByRole("button", { name: "new.txt", exact: true })).toHaveCount(0);

  await action("obsolete", "重命名");
  await rename.fill("old-folder");
  await rename.press("Enter");
  await action("old-folder", "删除本目录及所有子文件");
  await trash.getByRole("button", { name: "取消", exact: true }).click();
  await expect(tree.getByRole("button", { name: "old-folder", exact: true })).toBeVisible();
  await action("old-folder", "删除本目录及所有子文件");
  await trash.getByRole("button", { name: "确认", exact: true }).click();
  await expect(queue.getByRole("article").last()).toContainText("成功 1 项");
  await closeQueue();
  await expect(tree.getByRole("button", { name: "old-folder", exact: true })).toHaveCount(0);

  await action("docs", "删除本目录及所有子文件");
  await trash.getByRole("button", { name: "确认", exact: true }).click();
  await expect(queue.getByRole("article").last()).toContainText("PATH_IN_USE");
  await closeQueue();
  await page.getByRole("button", { name: "定位 Editor 1 · docs/active.txt", exact: true }).click();
  await expect(page.getByRole("group", { name: "占用文件的编辑标签" })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__editorFixture.sources["docs/active.txt"])).toBe("active");
  await expect(page.getByRole("tab", { name: "docs/active.txt", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("Cross 启动后可从旧设置恢复目录收藏", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("file-workbench:nr:file-browser-favorites", JSON.stringify([{ rootId: "root", node: "docs" }]));
  });
  await setupIndependentEditor(page, { "docs/old.txt": "old" }, "docs/old.txt", {}, false, 50);
  await expect(page).toHaveTitle("Cross");
  await page.getByRole("button", { name: "切换编辑文件", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "切换编辑文件" });
  await picker.getByRole("tab", { name: "收藏", exact: true }).click();
  await picker.getByRole("button", { name: "docs", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  await expect(tree.getByRole("list", { name: "此目录内容" }).getByRole("button", { name: "old.txt", exact: true })).toBeVisible();
});

test("Editor 收藏可在关闭标签和重启后打开，与 Cross 共用目录并可重新定位", async ({ page, context }) => {
  await setupIndependentEditor(page, { "docs/guide.txt": "guide", "src/other.txt": "other" }, "docs/guide.txt", {}, false, 50);
  const browser = await context.newPage();
  await setupRoadmapFileBrowser(browser, { "docs/guide.txt": "guide" });
  await displayWorkbenchPalette(page, "calm");
  const strip = page.getByRole("tablist", { name: "编辑文件标签" });
  const tab = (name: string) => strip.getByRole("tab", { name, exact: true });
  const picker = page.getByRole("dialog", { name: "切换编辑文件" });
  const openPicker = async () => {
    await page.getByRole("button", { name: "切换编辑文件", exact: true }).click();
    await picker.getByRole("tab", { name: "收藏", exact: true }).click();
  };
  const search = picker.getByRole("textbox", { name: "按名称、路径或主机查找" });
  const favorite = (name: string) => picker.getByRole("button", { name, exact: true });
  await tab("docs/guide.txt").click({ button: "right" });
  await page.getByRole("menuitem", { name: "添加到收藏", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  const treeToggle = page.getByRole("button", { name: "文件树", exact: true });
  await treeToggle.click();
  await tree.getByRole("button", { name: "docs", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "添加到收藏", exact: true }).click();
  const left = browser.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("button", { name: "目录工具", exact: true }).click();
  await browser.getByRole("menuitem", { name: "常用目录", exact: true }).hover();
  await browser.getByRole("menuitem", { name: "Root/docs", exact: true }).click();
  await expect(left.getByRole("option", { name: /^guide\.txt/ })).toBeVisible();
  await treeToggle.click();
  await tab("docs/guide.txt").hover();
  await page.getByRole("button", { name: "关闭 docs/guide.txt", exact: true }).click();
  await expect(tab("docs/guide.txt")).toHaveCount(0);
  await page.reload();
  await openPicker();
  await search.fill("docs/guide.txt");
  await expect(picker.locator("[data-command]")).toHaveCount(1);
  await search.press("Enter");
  await expect(tab("guide.txt")).toHaveAttribute("aria-selected", "true");
  await openPicker();
  await favorite("guide.txt").click();
  await expect(tab("guide.txt")).toHaveCount(1);
  await expect(picker).toHaveCount(0);
  await openPicker();
  await favorite("docs").click();
  await expect(tree.getByRole("list", { name: "此目录内容" })).toBeVisible();
  await expect(tree.getByRole("button", { name: "guide.txt", exact: true })).toBeVisible();
  await tab("guide.txt").hover();
  await page.getByRole("button", { name: "关闭 guide.txt", exact: true }).click();
  await expect(tab("guide.txt")).toHaveCount(0);
  await page.evaluate(() => { delete (window as any).__editorFixture.sources["docs/guide.txt"]; });
  await openPicker();
  await favorite("guide.txt").click();
  await expect(picker.getByRole("alert")).toContainText("无法打开收藏");
  await expect(favorite("guide.txt")).toBeVisible();
  await favorite("重新定位收藏文件 guide.txt").click();
  const relocate = page.getByRole("dialog", { name: "重新定位收藏" });
  await relocate.getByRole("textbox", { name: "根内相对路径" }).fill("src/missing.txt");
  await relocate.getByRole("button", { name: "更新收藏" }).click();
  await expect(relocate.getByRole("alert")).toContainText("文件不存在");
  await relocate.getByRole("textbox", { name: "根内相对路径" }).fill("src/other.txt");
  await relocate.getByRole("button", { name: "更新收藏" }).click();
  await expect(favorite("other.txt")).toBeVisible();
  await expect(favorite("guide.txt")).toHaveCount(0);
  await favorite("移除收藏文件 other.txt").click();
  await expect(favorite("other.txt")).toHaveCount(0);
  await expect(favorite("docs")).toBeVisible();
  await expect(search).toBeFocused();
  await left.getByRole("button", { name: "目录工具", exact: true }).click();
  const browserFavorite = browser.getByRole("menuitemcheckbox", { name: "收藏当前目录", exact: true });
  await expect(browserFavorite).toHaveAttribute("aria-checked", "true");
  await browserFavorite.click();
  await expect(favorite("docs")).toHaveCount(0);
  await left.getByRole("button", { name: "目录工具", exact: true }).click();
  await browserFavorite.click();
  await expect(favorite("docs")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 650 });
  await expect(favorite("重新定位收藏目录 docs")).toBeInViewport();
  await expect(favorite("移除收藏目录 docs")).toBeInViewport();
});

async function enableTreeRename(page: Page, hold = false) {
  await page.evaluate(hold => {
    const fixtureWindow = window as any;
    const bridge = fixtureWindow.__TAURI_INTERNALS__;
    const invoke = bridge.invoke.bind(bridge);
    let finish: ((args: any) => void) | undefined;
    bridge.invoke = async (command: string, args: any) => {
      if (command === "workbench_move_open_file") {
        if (!args.inlineRename || args.parent !== "docs") throw new Error("同目录原地改名入口未启用");
        const target = `docs/${args.name}`;
        return new Promise((resolve, reject) => {
          finish = reply => {
            finish = undefined;
            if (reply.reason || !reply.revision) reject(new Error(`MOVE_RELOCATION_NOT_WRITTEN: ${reply.reason}`));
            else resolve(target);
          };
          if (hold) fixtureWindow.__releaseRename = () => fixtureWindow.__editorRequestRelocation(target);
          else fixtureWindow.__editorRequestRelocation(target);
        });
      }
      const result = await invoke(command, args);
      if (command === "workbench_editor_relocation_reply") finish?.(args);
      return result;
    };
  }, hold);
}

test("Editor 慢速二次点击文件名可原地改名并保留打开的标签", async ({ page }) => {
  await setupIndependentEditor(page, { "docs/active.txt": "original", "docs/child/other.txt": "other" }, "docs/active.txt", {}, false, 50);
  await displayWorkbenchPalette(page, "yugen");
  await page.getByRole("tab", { name: "docs/active.txt", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "添加到收藏", exact: true }).click();
  await enableTreeRename(page, true);
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  const name = tree.getByText("active.txt", { exact: true });
  await name.click();
  await page.waitForTimeout(650);
  await name.click();
  const input = tree.getByRole("textbox", { name: "重命名", exact: true });
  await expect(input).toBeFocused();
  await input.fill("renamed.txt");
  await input.press("Enter");
  await expect(input).toHaveAttribute("aria-busy", "true");
  await page.locator(".cm-content:visible").click();
  await expect(input).toHaveValue("renamed.txt");
  await expect.poll(() => page.evaluate(() => typeof (window as any).__releaseRename)).toBe("function");
  await page.evaluate(() => (window as any).__releaseRename());
  await expect(page.getByRole("tab", { name: "renamed.txt", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "切换编辑文件", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "切换编辑文件" });
  await picker.getByRole("tab", { name: "收藏", exact: true }).click();
  await expect(picker.getByRole("button", { name: "renamed.txt", exact: true })).toBeVisible();
  await expect(picker.getByRole("button", { name: "active.txt", exact: true })).toHaveCount(0);
  await picker.getByRole("button", { name: "关闭切换编辑文件" }).click();
  await expect(tree.getByRole("button", { name: "renamed.txt", exact: true })).toBeVisible();
  await expect(page.locator(".cm-content:visible")).toHaveText("original");
  await tree.getByRole("button", { name: "浏览此目录", exact: true }).click();
  await expect(tree.getByRole("list", { name: "此目录内容" })).toBeVisible();
  const child = tree.getByRole("button", { name: "child", exact: true });
  await child.press("F2");
  await expect(input).toHaveValue("child");
  await input.press("Escape");
  await child.click();
  await expect(tree.getByRole("button", { name: "other.txt", exact: true })).toBeVisible();
});

test("Editor 从文件树新建文件后可以打开新标签", async ({ page }) => {
  await setupIndependentEditor(page, { "docs/active.txt": "active" }, "docs/active.txt", {}, false, 50);
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树" });
  await tree.getByRole("button", { name: "docs", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "新建文件", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建文件", exact: true });
  await expectCreateDialogLayout(dialog, true);
  await dialog.getByRole("textbox", { name: "名称" }).fill("created.txt");
  await dialog.getByRole("checkbox", { name: "创建后在内置编辑器中打开" }).check();
  await dialog.getByRole("button", { name: "确认" }).click();
  await expect(page.getByRole("tab", { name: "created.txt", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("dialog", { name: "文件操作队列" })).toBeHidden();
});

test("Editor 文件树的目录只读规则立即锁定已打开文档并保留未保存内容", async ({ page }) => {
  await setupIndependentEditor(page, { "docs/active.txt": "active" }, "docs/active.txt", {}, false, 50);
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  const source = page.locator(".cm-content:visible");
  await replaceSource(source, "unsaved");
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  const menu = page.getByRole("menu", { name: "文件树菜单" });
  const folder = tree.getByRole("button", { name: "docs", exact: true });
  await folder.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "设置为只读", exact: true }).click();
  await expect(page.getByRole("button", { name: "允许编辑", exact: true })).toBeDisabled();
  await expect(source).toHaveAttribute("contenteditable", "false");
  await expect(source).toContainText("unsaved");
  await folder.click({ button: "right" });
  await expect(menu.getByRole("menuitem", { name: "新建文件", exact: true })).toBeDisabled();
  await menu.getByRole("menuitem", { name: "取消只读", exact: true }).click();
  await expect(source).toHaveAttribute("contenteditable", "true");
  await expect(source).toContainText("unsaved");
});

test("Cross 原生通知只重读变化的栏，并在监听失效后重新订阅", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    const callbacks = new Map<number, (event: unknown) => void>();
    let sequence = 0, handler = 0;
    const watches = new Map<string, string>();
    const fixture = {
      watches,
      listed: [] as string[],
      names: ["stable.txt"],
      atLimit: false,
      change(reset = false) {
        const notices = [...watches].filter(([, node]) => node === "sub").map(([id]) => ({ id, reset, rescan: reset }));
        callbacks.get(handler)?.({ payload: notices });
      },
    };
    Object.assign(window, { __nativeWatchBrowser: fixture, __TAURI_INTERNALS__: {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback(callback: (event: unknown) => void) { callbacks.set(++sequence, callback); return sequence; },
      unregisterCallback(id: number) { callbacks.delete(id); },
      async invoke(command: string, args: any) {
        if (command === "plugin:event|listen") {
          if (args.event === "nr:local-files-changed" && args.target.label === "main") handler = args.handler;
          return ++sequence;
        }
        if (command === "local_files_roots") return [{ id: "root", name: "Root" }];
        if (command === "local_files_display_path") return "/root";
        if (command === "local_files_watch") {
          if (fixture.atLimit && args.node === "sub") throw new Error("OS file watch limit reached. /private/sub");
          watches.set(args.watchId, args.node);
          return;
        }
        if (command === "local_files_unwatch") { watches.delete(args.watchId); return; }
        if (command === "local_files_list") {
          fixture.listed.push(args.node);
          const nodes = args.node === "sub"
            ? fixture.names.map(name => ({ id: `sub/${name}`, name, directory: false, size: 4, modifiedMs: 1 }))
            : [{ id: "sub", name: "sub", directory: true, size: 0, modifiedMs: 1 }];
          return { nodes, next: null };
        }
        if (command === "local_files_stat") return { size: 4, modifiedMs: 1 };
        return;
      },
    }});
  });
  await page.goto("/cross.html");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  await right.getByRole("option", { name: /sub/ }).dblclick();
  const selected = right.getByRole("option", { name: /stable.txt/ });
  await selected.click();
  const watchIds = () => page.evaluate(() => [...(window as any).__nativeWatchBrowser.watches].filter(([, node]: [string, string]) => node === "sub").map(([id]: [string, string]) => id));
  await expect.poll(watchIds).toHaveLength(1);
  const [before] = await watchIds();
  await expect.poll(() => page.evaluate(() => (window as any).__nativeWatchBrowser.listed.filter((node: string) => node === "sub").length)).toBeGreaterThanOrEqual(2);
  await page.evaluate(() => {
    const fixture = (window as any).__nativeWatchBrowser;
    fixture.listed.length = 0;
    fixture.names.push("outside.txt");
    // The native host batches these. A second batch arriving while the first
    // awaits disk must still be reflected, without broad re-enumeration.
    fixture.change();
    fixture.change();
  });
  await expect(right.getByRole("option", { name: /outside.txt/ })).toBeVisible({ timeout: 2000 });
  await expect(selected).toHaveAttribute("aria-selected", "true");
  await expect(left.getByRole("option", { name: /outside.txt/ })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__nativeWatchBrowser.listed)).toEqual(["sub"]);

  await page.evaluate(() => {
    const fixture = (window as any).__nativeWatchBrowser;
    fixture.names = fixture.names.filter((name: string) => name !== "outside.txt");
    fixture.change(true);
  });
  await expect(right.getByRole("option", { name: /outside.txt/ })).toHaveCount(0, { timeout: 2000 });
  await expect.poll(watchIds, { timeout: 7000 }).toEqual([expect.not.stringMatching(before)]);
  await page.evaluate(() => {
    const fixture = (window as any).__nativeWatchBrowser;
    fixture.atLimit = true;
    fixture.change(true);
  });
  await expect.poll(watchIds).toHaveLength(0);
  await page.clock.fastForward(5500);
  const events = () => page.evaluate(() => sessionStorage.getItem("nr:file-watch-events"));
  await expect.poll(events).toContain("limit");
  await page.evaluate(() => (window as any).__nativeWatchBrowser.names.push("during-poll.txt"));
  await page.clock.fastForward(5500);
  await expect(right.getByRole("option", { name: /during-poll.txt/ })).toBeVisible();
  expect(await watchIds()).toHaveLength(0);
  await page.evaluate(() => { (window as any).__nativeWatchBrowser.atLimit = false; });
  await page.clock.fastForward(12_000);
  await expect.poll(watchIds).toHaveLength(1);
  await expect.poll(events).toContain("restored");
  expect(await events()).toContain("rescan");
  expect(await events()).not.toContain("private");
  await page.evaluate(() => {
    const fixture = (window as any).__nativeWatchBrowser;
    fixture.names.push("reconnected.txt");
    fixture.change();
  });
  await expect(right.getByRole("option", { name: /reconnected.txt/ })).toBeVisible({ timeout: 2000 });
  await expect(selected).toHaveAttribute("aria-selected", "true");
});

test("Editor 原生通知刷新展开分支并核验同大小文档，保留已有草稿", async ({ page }) => {
  await setupIndependentEditor(page, {
    "alpha.c": "int alpha;",
    "beta.c": "int beta;",
    "docs/stable.txt": "stable",
  }, "alpha.c", {}, false, 100, true);
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  const beta = tabs.getByRole("tab", { name: /beta.c/ });
  const content = page.locator(".cm-content:visible");
  await beta.click();
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(content, "int unpublished;");
  await tabs.getByRole("tab", { name: "alpha.c", exact: true }).click();
  await expect(content).toHaveText("int alpha;");

  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  const docs = tree.getByRole("button", { name: "docs", exact: true });
  await docs.click();
  await expect(tree.getByRole("button", { name: "stable.txt", exact: true })).toBeVisible();
  const watched = () => page.evaluate(() => [...(window as any).__editorFixture.watches.values()]);
  await expect.poll(watched).toEqual(expect.arrayContaining([{ node: "docs", file: false }, { node: "beta.c", file: true }]));
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.directoryReads.filter((read: { node: string }) => read.node === "docs").length)).toBeGreaterThanOrEqual(2);
  await page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    fixture.directoryReads.length = 0;
    fixture.sources["docs/external.txt"] = "out";
    fixture.sources["beta.c"] = "int disk;";
    const notices = [...fixture.watches].filter(([, watch]: [string, { node: string }]) => ["docs", "beta.c"].includes(watch.node)).map(([id]) => ({ id, reset: false }));
    (window as any).__editorEmit("nr:local-files-changed", notices);
  });
  await expect(tree.getByRole("button", { name: "external.txt", exact: true })).toBeVisible({ timeout: 2000 });
  await expect(beta).toHaveAccessibleDescription("磁盘版本有变更", { timeout: 2000 });
  expect(await page.evaluate(() => (window as any).__editorFixture.directoryReads)).toEqual([{ node: "docs", offset: 0 }]);
  const dialog = page.getByRole("dialog", { name: "磁盘文件变更", exact: true });
  await expect(dialog).toHaveCount(0);
  await beta.click();
  await expect(dialog).toContainText("beta.c");
  await expect(content).toHaveText("int unpublished;");
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
  await dialog.getByRole("button", { name: "稍后处理" }).click();
  await docs.click();
  await expect.poll(watched).not.toContainEqual({ node: "docs", file: false });
});

for (const selected of [false, true]) test(`Editor 云占位文件复核不读取正文，恢复后重新核验，单独授权=${selected}`, async ({ page }) => {
  await page.clock.install();
  await setupIndependentEditor(page, { "alpha.c": "int alpha;" }, "alpha.c", {}, false, 100, true);
  const editor = page.locator(".cm-content:visible");
  const path = selected ? "/chosen/saved.txt" : "alpha.c";
  if (selected) {
    await page.getByRole("button", { name: "新建文件", exact: true }).click();
    await replaceSource(editor, "int alpha;");
    await page.evaluate(() => { (window as any).__editorFixture.cancelSave = false; });
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.getByRole("tab", { name: "saved.txt", exact: true })).toHaveAttribute("aria-selected", "true");
  }
  await expect(editor).toHaveText("int alpha;");
  await expect.poll(() => page.evaluate(node => [...(window as any).__editorFixture.watches.values()].some((watch: any) => watch.node === node), path)).toBe(true);
  await page.evaluate(node => {
    const f = (window as any).__editorFixture;
    f.fileVersions[node] = { downloadRequired: true };
    (node === "alpha.c" ? f.sources : f.bufferFiles)[node] = "int omega;";
    f.stats.length = 0;
    f.fileReads.length = 0;
    window.dispatchEvent(new Event("focus"));
  }, path);
  await page.clock.fastForward(31_000);
  const signal = () => page.evaluate(node => {
    const f = (window as any).__editorFixture;
    const notices = [...f.watches].filter(([, w]) => w.node === node).map(([id]) => ({ id, reset: false }));
    (window as any).__editorEmit("nr:local-files-changed", notices);
  }, path);
  await signal();
  await expect.poll(() => page.evaluate(node => (window as any).__editorFixture.stats.filter((s: string) => s === node).length, path)).toBeGreaterThanOrEqual(3);
  expect(await page.evaluate(() => (window as any).__editorFixture.fileReads)).not.toContain(path);
  const dialog = page.getByRole("dialog", { name: "磁盘文件变更", exact: true });
  await expect(dialog).toHaveCount(0);
  await page.evaluate(node => { delete (window as any).__editorFixture.fileVersions[node]; }, path);
  await signal();
  await expect(dialog).toBeVisible();
  await expect(editor).toHaveText("int alpha;");
  await dialog.getByRole("button", { name: "载入磁盘版本", exact: true }).click();
  await expect(editor).toHaveText("int omega;");
});

test("Editor 原生通知可核验首次保存的单独授权文件", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int alpha;" }, "alpha.c", {}, false, 100, true);
  await page.getByRole("button", { name: "新建文件", exact: true }).click();
  const editor = page.locator(".cm-content:visible");
  await replaceSource(editor, "single file");
  await page.evaluate(() => { (window as any).__editorFixture.cancelSave = false; });
  await page.keyboard.press("ControlOrMeta+s");
  const saved = page.getByRole("tab", { name: "saved.txt", exact: true });
  await expect(saved).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => page.evaluate(() => [...(window as any).__editorFixture.watches.values()])).toContainEqual({ node: "/chosen/saved.txt", file: true });
  await page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    fixture.bufferFiles["/chosen/saved.txt"] = "outside edit";
    const notices = [...fixture.watches].filter(([, watch]: [string, { node: string }]) => watch.node === "/chosen/saved.txt").map(([id]) => ({ id, reset: false }));
    (window as any).__editorEmit("nr:local-files-changed", notices);
  });
  const dialog = page.getByRole("dialog", { name: "磁盘文件变更", exact: true });
  await expect(dialog).toBeVisible({ timeout: 2000 });
  await expect(editor).toHaveText("single file");
  await dialog.getByRole("button", { name: "载入磁盘版本", exact: true }).click();
  await expect(editor).toHaveText("outside edit");
});

test("Editor 批量关闭比较冲突文件，返回原行，磁盘再次变化阻止覆盖，其余冲突可一起保留", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c":"old alpha", "b.c":"old b", "c.c":"old c", "active.c":"active" }, "alpha.c", {}, false, 50, true);
  const editor = page.locator(".cm-content:visible");
  const tab = (name: string) => page.getByRole("tab", { name: new RegExp(name.replace(".", "\\.") + "$") });
  for (const name of ["alpha.c","b.c","c.c"]) {
    await tab(name).click();
    await page.getByRole("button", { name:"允许编辑", exact:true }).click();
    await replaceSource(editor, "editor " + name);
  }
  await tab("active.c").click();
  await page.evaluate(() => {
    const f = (window as any).__editorFixture;
    for (const name of ["alpha.c","b.c","c.c"]) f.sources[name]="external " + name;
    (window as any).__editorEmit("nr:local-files-changed", [...f.watches].map(([id]) => ({ id, reset:false })));
  });
  for (const name of ["alpha.c","b.c","c.c"]) await expect(tab(name)).toHaveAccessibleDescription("磁盘版本有变更");
  await page.evaluate(() => (window as any).__editorClose());
  const summary = page.getByRole("dialog", { name: "有 3 个文件尚未保存" });
  const compare = summary.getByRole("button", { name: "比较磁盘版本 alpha.c" });
  const diff = page.getByRole("dialog", { name: "磁盘版本比较", exact:true });
  await compare.click();
  await expect(diff).toContainText("editor alpha.c");
  await expect(diff).toContainText("external alpha.c");
  await expect(tab("active.c")).toHaveAttribute("aria-selected","true");
  await page.keyboard.press("Escape");
  await expect(compare).toBeFocused();
  await compare.click();
  await diff.getByRole("button",{name:"覆盖磁盘…"}).click();
  await page.evaluate(() => { (window as any).__editorFixture.sources["alpha.c"]="changed after comparison"; });
  await diff.getByRole("button",{name:"确认覆盖磁盘"}).click();
  await expect(diff.getByRole("alert")).toContainText("又发生了变化");
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
  await diff.getByRole("button",{name:"重新比较"}).click();
  await expect(diff).toContainText("changed after comparison");
  await diff.getByRole("button",{name:"覆盖磁盘…"}).click();
  await diff.getByRole("button",{name:"确认覆盖磁盘"}).click();
  await expect(summary).toContainText("已保存");
  await expect(summary).toContainText("还有 2 个文件待处理");
  await summary.getByRole("button", { name:"保留全部冲突草稿" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.finished[0]?.cancelled)).toBe(false);
  expect(await page.evaluate(() => (window as any).__editorFixture.sources)).toEqual({
    "alpha.c":"editor alpha.c", "b.c":"external b.c", "c.c":"external c.c", "active.c":"active",
  });
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual(["alpha.c"]);
});

test("Editor 批量关闭集中保存未命名文件，一次选目录，核验重名和路径，竞争后只重试失败行", async ({ page }) => {
  await setupIndependentEditor(page, { "start.c": "test" }, "start.c");
  const editor = page.locator(".cm-content:visible");
  await expect(editor).toHaveText("test");
  for (const text of ["first","second"]) {
    await page.getByRole("button", { name: "新建文件", exact: true }).click();
    await replaceSource(editor, text);
  }
  await page.evaluate(() => (window as any).__editorClose());
  const summary = page.getByRole("dialog", { name: "有 2 个文件尚未保存" });
  await summary.getByRole("button", { name: "集中保存未命名文件…" }).click();
  const submit = summary.getByRole("button", { name: "按所选方式继续" });
  const first = summary.getByRole("textbox", { name:"文件名 1" });
  const second = summary.getByRole("textbox", { name:"文件名 2" });
  await first.fill("Å.txt");
  await second.fill("a\u030a.TXT");
  await expect(summary.getByRole("alert")).toHaveCount(2);
  await expect(submit).toBeDisabled();
  await second.fill("../file");
  await expect(summary.getByRole("alert")).toContainText("不能包含路径");
  await second.fill("existing.txt");
  await expect(summary.getByRole("alert")).toContainText("已存在");
  await expect(submit).toBeDisabled();
  await second.fill("race.txt");
  await submit.click();
  await expect(summary).toContainText("已保存");
  await expect(summary).toContainText("还有 1 个文件待处理");
  await expect(summary.getByRole("alert")).toContainText("已存在");
  await second.fill("other.txt");
  await submit.click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.finished[0]?.cancelled)).toBe(false);
  expect(await page.evaluate(() => (window as any).__editorFixture.saves)).toEqual(["/chosen/Å.txt","/chosen/other.txt"]);
  expect(await page.evaluate(() => Object.values((window as any).__editorFixture.records).map((r:any)=>[r.path,r.source])))
    .toEqual([["/chosen/Å.txt","first"],["/chosen/other.txt","second"]]);
  await expect.poll(() => page.evaluate(() => (window as any).__batchReleased)).toBe("chosen");
});

test("Editor 批量关闭混合处理，保存失败时只重试待处理文件，确认后才放弃所选修改", async ({ page }) => {
  await setupIndependentEditor(page, { "a.c":"A", "b.c":"B", "c.c":"C" }, undefined, {}, false, 50, true);
  const tab = (name: string) => page.getByRole("tab", { name: new RegExp(name.replace(".", "\\.") + "$") });
  const editor = page.locator(".cm-content:visible");
  for (const name of ["a.c","b.c","c.c"]) {
    await tab(name).click();
    await page.getByRole("button", { name: "允许编辑", exact: true }).click();
    await replaceSource(editor, name + " changed");
  }
  await page.getByRole("button", { name: "新建文件", exact: true }).click();
  await replaceSource(editor, "scratch");
  await page.evaluate(() => (window as any).__editorClose());
  const summary = page.getByRole("dialog", { name: "有 4 个文件尚未保存" });
  const choose = (name:string) => summary.getByRole("combobox", { name: "处理方式 " + name, exact:true });
  await choose("a.c").selectOption("save");
  await choose("b.c").selectOption("discard");
  const confirm = summary.getByRole("checkbox", { name: /确认关闭时放弃/ });
  const submit = summary.getByRole("button", { name:"按所选方式继续" });
  await expect(submit).toBeDisabled();
  await confirm.check();
  await choose("未命名").selectOption("discard");
  await expect(confirm).not.toBeChecked();
  await choose("c.c").selectOption("save");
  // Make the watch notification win the race with the batch save.
  await page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    fixture.sources["c.c"] = "disk changed";
    (window as any).__editorEmit("nr:local-files-changed", [...fixture.watches].map(([id]) => ({ id, reset: false })));
  });
  await expect(tab("c.c")).toHaveAccessibleDescription("磁盘版本有变更");
  for (const [width, palette] of [[1200,"light"],[390,"calm"]] as const) {
    await page.setViewportSize({ width, height: 700 });
    await displayWorkbenchPalette(page, palette);
    expect(await summary.evaluate(d => d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().right <= innerWidth)).toBe(true);
  }
  await confirm.check();
  await submit.click();
  await expect(summary.getByRole("alert")).toContainText("磁盘版本已变化");
  await expect(summary).toContainText("还有 3 个文件待处理");
  await expect(confirm).not.toBeChecked();
  // At phone width inactive tabs are in the overflow list.
  await page.setViewportSize({ width: 1200, height: 700 });
  await expect(tab("b.c")).toHaveAccessibleName("未保存 b.c");
  await expect(editor).toHaveText("scratch");
  expect(await page.evaluate(() => (window as any).__editorFixture.finished)).toEqual([]);
  await expect(choose("c.c")).toHaveValue("draft");
  await expect(summary.getByRole("button", { name: "比较磁盘版本 c.c" })).toBeVisible();
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual(["a.c"]);
  await confirm.check();
  await submit.click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.finished[0])).toMatchObject({
    cancelled:false, discardUntitled:["workbench-buffer:buffer-1"]
  });
  expect(await page.evaluate(() => Object.keys((window as any).__editorFixture.records))).toEqual([]);
  expect(await page.evaluate(() => (window as any).__editorFixture.sources)).toEqual({ "a.c":"a.c changed", "b.c":"B", "c.c":"disk changed" });
  expect(await page.evaluate(() => (window as any).__editorFixture.writes.filter((value:string) => value === "a.c"))).toEqual(["a.c"]);
});

test("批量关闭窗口只保存可直接保存的文件，并在取消后保留冲突和未命名正文", async ({ page }) => {
  await setupIndependentEditor(page, {
    "alpha.c": "int alpha;",
    "beta.c": "int beta;",
    "clash.c": "int clash;",
    "guide.md": "# Guide\n\nOriginal paragraph\n",
    "locked.c": "int locked;",
  }, "alpha.c", {}, false, 50, true);
  const tab = (name: string) => page.getByRole("tab", { name: new RegExp(name.replace(".", "\\.") + "$") });
  const text = page.locator(".cm-content:visible");
  await expect(text).toContainText("int alpha;");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(text, "int alpha_changed;");
  await tab("beta.c").click();
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(text, "int beta_changed;");
  await tab("clash.c").click();
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(text, "int retained_conflict;");
  await tab("guide.md").click();
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  const paragraph = page.locator(".ProseMirror:visible p");
  await paragraph.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" changed");
  await tab("locked.c").click();
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(text, "int retained_readonly;");
  await page.getByRole("button", { name: "新建文件", exact: true }).click();
  await replaceSource(text, "unsaved scratch");
  const untitled = page.getByRole("tab", { name: "未保存 未命名", exact: true });

  await page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    fixture.sources["clash.c"] = "int disk;";
    const notices = [...fixture.watches].filter(([, watch]: [string, { node: string }]) => watch.node === "clash.c").map(([id]) => ({ id, reset: false }));
    (window as any).__editorEmit("nr:local-files-changed", notices);
    localStorage.setItem("nr:local-file-readonly-rules", JSON.stringify({ "root:locked.c": true }));
    window.dispatchEvent(new Event("nr:local-file-access-changed"));
  });
  await expect(tab("clash.c")).toHaveAccessibleDescription("磁盘版本有变更");
  await page.evaluate(() => (window as any).__editorClose());
  const summary = page.getByRole("dialog", { name: "有 6 个文件尚未保存", exact: true });
  const row = (name: string) => summary.getByRole("listitem").filter({ hasText: name });
  await expect(row("alpha.c")).toContainText("可直接保存");
  await expect(row("alpha.c")).toContainText("/root");
  await expect(row("clash.c")).toContainText("磁盘版本已变化");
  await expect(row("locked.c")).toContainText("原文件只读或不可写");
  await expect(row("未命名")).toContainText("首次保存需选位置");

  await summary.getByRole("button", { name: "保存可直接保存的文件", exact: true }).click();
  for (const name of ["alpha.c", "beta.c", "guide.md"]) await expect(row(name)).toContainText("已保存");
  await expect(summary.getByRole("status")).toHaveText("还有 3 个文件待处理");
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual(["alpha.c", "beta.c", "guide.md"]);
  await expect(summary.getByRole("button", { name: "保存可直接保存的文件", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(summary).toHaveCount(0);
  await expect(untitled).toHaveAttribute("aria-selected", "true");
  await expect(text).toHaveText("unsaved scratch");
  await expect(tab("alpha.c")).toHaveAccessibleName("alpha.c");
  await expect(tab("clash.c")).toHaveAccessibleName("未保存 clash.c");
});

test("批量关闭右侧标签在草稿写入失败时保留标签，重试通过后只关闭目标标签", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int alpha;" });
  const editor = page.locator(".cm-content:visible");
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  const original = tabs.getByRole("tab", { name: "alpha.c", exact: true });
  await displayWorkbenchPalette(page, "calm");
  for (const [index, source] of ["first buffer", "second buffer"].entries()) {
    await page.getByRole("button", { name: "新建文件", exact: true }).click();
    if (index === 1) await page.evaluate(() => { (window as any).__editorFixture.rejectCheckpoint = "buffer-2"; });
    await replaceSource(editor, source);
  }
  await original.click();
  await original.click({ button: "right" });
  await page.getByRole("menuitem", { name: "关闭右侧标签", exact: true }).click();
  const summary = page.getByRole("dialog", { name: "有 2 个文件尚未保存", exact: true });
  const keep = summary.getByRole("button", { name: "全部保留草稿并继续", exact: true });
  await keep.click();
  await expect(summary.getByRole("alert")).toContainText("本机草稿无法写入");
  await expect(summary.getByText("已保留草稿", { exact: true })).toHaveCount(1);
  await expect(tabs.getByRole("tab")).toHaveCount(3);
  await page.evaluate(() => { (window as any).__editorFixture.rejectCheckpoint = ""; });
  await keep.click();
  await expect(summary).toHaveCount(0);
  await expect(tabs.getByRole("tab")).toHaveCount(1);
  await expect(original).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => Object.values((window as any).__editorFixture.records).map((record: any) => record.source))).toEqual(["first buffer", "second buffer"]);
});

test("批量关闭应用确认所有草稿后才允许退出", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int alpha;" });
  const editor = page.locator(".cm-content:visible");
  for (const source of ["first at quit", "second at quit"]) {
    await page.getByRole("button", { name: "新建文件", exact: true }).click();
    await replaceSource(editor, source);
  }
  await page.evaluate(() => (window as any).__editorClose(true));
  const summary = page.getByRole("dialog", { name: "有 2 个文件尚未保存", exact: true });
  await summary.getByRole("button", { name: "全部保留草稿并继续", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.finished)).toEqual([{ token: expect.any(Number), cancelled: false }]);
  expect(await page.evaluate(() => Object.values((window as any).__editorFixture.records).map((record: any) => record.source))).toEqual(["first at quit", "second at quit"]);
});

test("Editor 后台关闭窗口时高亮正在确认的标签，保持文档和选中状态", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "active source", "beta.c": "background source", "gamma.c": "third source" });
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  const active = tabs.getByRole("tab", { name: "alpha.c", exact: true });
  const processing = tabs.getByRole("tab", { name: "beta.c", exact: true });
  await expect(page.locator(".cm-content:visible")).toHaveText("active source");
  await page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    (window as any).__beforeEditorConfirm = (id: string) => {
      if (id === "/root/beta.c") return new Promise(resolve => { fixture.continueClose = resolve; });
    };
    (window as any).__editorClose();
  });
  await expect(processing).toHaveAccessibleDescription("正在处理关闭");
  await expect(processing).toHaveAttribute("aria-selected", "false");
  await expect(active).toHaveAttribute("aria-selected", "true");
  const background = await processing.locator("..").evaluate(element => getComputedStyle(element).backgroundColor);
  expect(background).not.toBe(await active.locator("..").evaluate(element => getComputedStyle(element).backgroundColor));
  await expect(processing.locator("..")).toHaveCSS("outline-width", "2px");
  await expect(page.locator(".cm-content:visible")).toHaveText("active source");
  await page.evaluate(() => (window as any).__editorFixture.continueClose());
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.finished)).toEqual([{ token: expect.any(Number), cancelled: false }]);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("fixture-editor-session")!).current)).toBe("/root/alpha.c");
});

test("Editor 批量关闭清单可处理单个未保存标签，整体取消时保留待放弃的内容", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "alpha", "beta.c": "beta", "gamma.c": "active gamma" });
  await displayWorkbenchPalette(page, "calm");
  const tab = (name: string) => page.getByRole("tab", { name: new RegExp(`${name}\\.c$`) });
  const source = page.locator(".cm-content:visible");
  for (const name of ["alpha", "beta"]) {
    await tab(name).click();
    await page.getByRole("button", { name: "允许编辑", exact: true }).click();
    await replaceSource(source, `changed ${name}`);
  }
  await tab("gamma").click();
  await page.evaluate(() => (window as any).__editorClose());
  const summary = page.getByRole("dialog", { name: "有 2 个文件尚未保存", exact: true });
  const individual = page.getByRole("dialog", { name: "未保存的文件编辑", exact: true });
  await summary.getByRole("button", { name: "处理 beta.c", exact: true }).click();
  await expect(individual).toContainText("/root/beta.c");
  await expect(tab("beta")).toHaveAccessibleDescription("正在处理关闭");
  await expect(tab("beta").locator("..")).toHaveCSS("outline-width", "2px");
  await expect(tab("gamma")).toHaveAttribute("aria-selected", "true");
  await expect(source).toHaveText("active gamma");
  await individual.getByRole("button", { name: "放弃未保存修改", exact: true }).click();
  await expect(summary.getByRole("listitem").filter({ hasText: "beta.c" })).toContainText("关闭时丢弃");
  await summary.getByRole("button", { name: "处理 alpha.c", exact: true }).click();
  await expect(individual).toContainText("/root/alpha.c");
  await individual.getByRole("button", { name: "取消", exact: true }).click();
  await expect(summary).toBeVisible();
  await expect(summary.getByRole("button", { name: "保存可直接保存的文件", exact: true })).toBeEnabled();
  await summary.getByRole("button", { name: "取消", exact: true }).click();
  await expect(tab("gamma")).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.finished)).toEqual([{ token: expect.any(Number), cancelled: true }]);
  await tab("beta").click();
  await expect(source).toHaveText("changed beta");
});

test("Editor 持续输入时定期落盘，异常中断只恢复已完成的草稿", async ({ page, context }) => {
  const files = { "alpha.c": "disk" };
  await page.clock.install();
  await setupIndependentEditor(page, files);
  const source = page.locator(".cm-content:visible");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 200)));
  const drafts = () => readFileRecoveryDrafts(page, "file-workbench-local-recovery");
  for (let i = 0; i < 10; i++) {
    await replaceSource(source, `working ${i}`);
    await page.clock.runFor(200);
  }
  await expect.poll(drafts).toEqual([expect.objectContaining({ source: "working 9", baseSource: "disk" })]);
  await replaceSource(source, "not yet checkpointed");
  await page.evaluate(() => localStorage.setItem("fixture-editor-session", JSON.stringify((window as any).__editorFixture.state)));
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
  const reopened = await context.newPage();
  await page.close({ runBeforeUnload: false });
  await setupIndependentEditor(reopened, files);
  await expect(reopened.locator(".cm-content:visible")).toHaveText("working 9");
  await expect(reopened.getByRole("tab", { name: "未保存 alpha.c", exact: true })).toBeVisible();
});

test("Editor 隐藏时提前暂存，撤销到磁盘原文后不再恢复旧编辑", async ({ page }) => {
  await page.clock.install();
  await setupIndependentEditor(page, { "alpha.c": "disk" });
  const source = page.locator(".cm-content:visible");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 200)));
  const drafts = () => readFileRecoveryDrafts(page, "file-workbench-local-recovery");
  await replaceSource(source, "pending");
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(drafts).toEqual([expect.objectContaining({ source: "pending" })]);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await source.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(source).toHaveText("disk");
  await expect.poll(drafts).toEqual([]);
  await replaceSource(source, "last checkpoint");
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect.poll(drafts).toEqual([expect.objectContaining({ source: "last checkpoint" })]);
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

test("Editor 隐藏时将待处理的 Markdown 渲染编辑写入草稿", async ({ page }) => {
  await page.clock.install();
  const original = "# Heading\n\nOriginal paragraph.\n";
  await setupIndependentEditor(page, { "note.md": original }, "note.md");
  const rendered = page.locator(".ProseMirror:visible");
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await rendered.getByText("Original paragraph.", { exact: true }).click();
  await page.keyboard.press("End");
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 200)));
  await page.keyboard.insertText(" Rendered draft.");
  await expect(rendered).toContainText("Rendered draft.");
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect.poll(() => readFileRecoveryDrafts(page, "file-workbench-local-recovery")).toEqual([
    expect.objectContaining({ source: expect.stringContaining("Rendered draft."), baseSource: original, position: expect.objectContaining({ rendered: true }) }),
  ]);
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
});

test("重开 Editor 自动恢复仍打开文件的草稿、渲染模式与源码位置", async ({ page }) => {
  const original = Array.from({ length: 160 }, (_, index) => `// line ${index}`).join("\n");
  await setupIndependentEditor(page, { "alpha.c": original, "note.md": "# Note\n\nOriginal paragraph.\n" });
  const tabs = page.getByRole("tablist", { name: "编辑文件标签" });
  const source = page.locator(".cm-content:visible");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  const edited = "// Unsaved session edit\n" + original;
  await replaceSource(source, edited);
  const offset = edited.indexOf("// line 100");
  await selectSource(source, offset, offset + 7);
  const scroller = () => source.locator("xpath=ancestor::*[contains(@class, 'cm-scroller')]");
  await scroller().evaluate(element => { element.scrollTop = 1100; });
  await expect.poll(() => scroller().evaluate(element => element.scrollTop)).toBeGreaterThan(1000);
  // The background source editor must retain its position when the window closes.
  await tabs.getByRole("tab", { name: "note.md", exact: true }).click();
  const rendered = page.locator(".ProseMirror:visible");
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await rendered.getByText("Original paragraph.", { exact: true }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" Recovered in rendered mode.");
  await expect(rendered).toContainText("Recovered in rendered mode.");
  await page.evaluate(() => (window as any).__editorClose(true));
  await page.getByRole("button", { name: "全部保留草稿并继续", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.finished.length)).toBe(1);
  await page.reload();
  await expect(tabs.getByRole("tab", { name: "未保存 note.md", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(rendered).toContainText("Recovered in rendered mode.");
  await expect(page.getByRole("button", { name: "恢复草稿", exact: true })).toHaveCount(0);
  await tabs.getByRole("tab", { name: "未保存 alpha.c", exact: true }).click();
  await expect.poll(async () => (await sourceInfo(source)).value).toBe(edited);
  await expect.poll(async () => (await sourceInfo(source)).selectionStart).toBe(offset);
  await expect.poll(() => scroller().evaluate(element => element.scrollTop)).toBeGreaterThan(1000);
  expect(await page.evaluate(() => (window as any).__editorFixture.sources["alpha.c"])).toBe(original);
  expect(await page.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);
  await page.getByRole("button", { name: "关闭当前文件", exact: true }).click();
  await page.getByRole("button", { name: "保留草稿后继续", exact: true }).click();
  await expect(tabs.getByRole("tab", { name: /alpha\.c$/ })).toHaveCount(0);
  await page.evaluate(() => (window as any).__editorEmit("workbench:reopen-closed-tab"));
  await expect(page.getByRole("button", { name: "恢复草稿", exact: true })).toBeVisible();
  await expect(source).not.toContainText("Unsaved session edit");
});

test("批量关闭保存期间发现磁盘版本竞争时留在清单并允许保留本机草稿", async ({ page }) => {
  await setupIndependentEditor(page, { "alpha.c": "int alpha;", "beta.c": "int beta;" });
  const editor = page.locator(".cm-content:visible");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(editor, "int local_alpha;");
  await page.getByRole("tab", { name: "beta.c", exact: true }).click();
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await replaceSource(editor, "int local_beta;");
  await page.evaluate(() => (window as any).__editorClose());
  const summary = page.getByRole("dialog", { name: "有 2 个文件尚未保存", exact: true });
  const save = summary.getByRole("button", { name: "保存可直接保存的文件", exact: true });
  await expect(summary.getByText("可直接保存", { exact: true })).toHaveCount(2);
  await page.evaluate(() => {
    const fixture = (window as any).__editorFixture;
    fixture.staleWrite = "beta.c";
    // Keep the original revision visible until the write itself is attempted.
    localStorage.setItem("fixture-change-during-write", "int external_beta;");
    localStorage.setItem("fixture-editor-disk-on-reload", JSON.stringify({ "beta.c": "int external_beta;" }));
  });
  await save.click();
  await expect(summary.getByRole("listitem").filter({ hasText: "alpha.c" })).toContainText("已保存");
  await expect(summary.getByRole("alert")).toContainText("磁盘版本已变化");
  await expect(save).toBeDisabled();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await summary.getByRole("button", { name: "全部保留草稿并继续", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.finished)).toEqual([{ token: expect.any(Number), cancelled: false }]);
  expect(await page.evaluate(() => (window as any).__editorFixture.sources)).toEqual({
    "alpha.c": "int local_alpha;", "beta.c": "int external_beta;",
  });
  await page.reload();
  await page.getByRole("tab", { name: "beta.c", exact: true }).click();
  await displayWorkbenchPalette(page, "calm");
  await page.setViewportSize({ width: 390, height: 844 });
  await expectDraftNoticeTypography(page);
  await expect(editor).toHaveText("int external_beta;");
  await page.getByRole("button", { name: "比较草稿与磁盘版本", exact: true }).click();
  const comparison = page.getByRole("dialog", { name: "草稿与磁盘版本比较", exact: true });
  await expect(comparison).toContainText("int local_beta;");
  await expect(comparison).toContainText("int external_beta;");
  await comparison.getByRole("button", { name: "关闭草稿与磁盘版本比较" }).click();
  await page.getByRole("button", { name: "恢复草稿", exact: true }).click();
  await expect(editor).toHaveText("int local_beta;");
});

test("Cross Editor 块结构复制在只读与渲染编辑中保留 Markdown", async ({ page }) => {
  const markdown = structuredCopyMarkdown.replace("有序一", `有序一${"这段正文可使用列表完整宽度自动换行".repeat(4)}`);
  await setupIndependentEditor(page, { "blocks.md": markdown }, "blocks.md");
  const workspace = page.getByRole("region", { name: "文件源码工作区", exact: true });
  await captureBlockClipboard(page);
  await displayWorkbenchPalette(page, "dark");
  await expectStripedTable(workspace.getByRole("table"));
  await expectListBlockCopy(page, workspace, "有序一", /^3\. 有序一[^\n]*\n4\. 有序二/);
  await expectCopiedStructure(page, workspace, "引用块", /> \*\*引用内容\*\*[\s\S]*> 引用第二段/);
  await expectNoStandaloneCopyButtons(workspace);
  await expectBlockMenuCopy(page, workspace, await expectCompactTable(workspace), /\| 表头\s*\|[\s\S]*第一格/);
  await displayWorkbenchPalette(page, "calm");
  await page.setViewportSize({ width: 820, height: 800 });
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expectStripedTable(workspace.getByRole("table"));
  await expectListBlockCopy(page, workspace, "有序一", /^3\. 有序一[^\n]*\n4\. 有序二/);
  await expectListBlockCopy(page, workspace, "已完成任务", /\[x\] 已完成任务\n[-*] \[ \] 待办任务/);
  await expectNoStandaloneCopyButtons(workspace);
  await expectBlockMenuCopy(page, workspace, await expectCompactTable(workspace), /第一格/);
  await expectBlockMenuCopy(page, workspace, workspace.locator(".nr-math.mathBlock"), /x\^2\+y\^2/);
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await expect(workspace.getByRole("button", { name: "复制引用块", exact: true })).toHaveCount(0);
  await expect.poll(async () => (await sourceInfo(workspace.locator(".cm-content:visible"))).value).toBe(markdown);
  await workspace.getByRole("button", { name: "并排预览", exact: true }).click();
  const preview = workspace.locator(".markdown-preview-scroll");
  await expectStripedTable(preview.getByRole("table"));
  await expectListBlockCopy(page, preview, "有序一", /^3\. 有序一[^\n]*\n4\. 有序二/, "keyboard");
  await expectNoStandaloneCopyButtons(preview);
  await expectBlockMenuCopy(page, preview, await expectCompactTable(preview), /第一格/, { label: "表格块菜单", input: "pointer" });
});

test("Cross 预览块菜单忽略迟到的滚动通知，实际滚动后关闭", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/menu.md": "# 预览标题\n\n" + "段落\n\n".repeat(80) });
  await page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^menu\.md/ }).click();
  await page.getByRole("button", { name: "快速预览", exact: true }).click();
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  const scroll = preview.locator(".markdown-preview-scroll");
  const heading = preview.getByRole("heading", { name: "预览标题", exact: true });
  const menu = await openStructureMenu(preview, heading, { label: "标题块菜单", input: "keyboard" });
  await expect(menu).toBeVisible();
  await scroll.evaluate(element => element.dispatchEvent(new Event("scroll")));
  await expect(menu.getByRole("menuitem", { name: "复制标题锚点", exact: true })).toBeFocused();
  await scroll.evaluate(element => { element.scrollTop += 100; });
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(menu).toHaveCount(0);
});

test("Cross 快速预览表格通过块菜单复制且不增加顶部留白", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/blocks.md": structuredCopyMarkdown });
  await page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("option", { name: /^blocks\.md/ }).click();
  await page.getByRole("button", { name: "快速预览", exact: true }).click();
  const preview = page.getByRole("region", { name: "快速预览", exact: true });
  await expectStripedTable(preview.getByRole("table"));
  await captureBlockClipboard(page);
  await expectBlockMenuCopy(page, preview, await expectCompactTable(preview), /第一格/, { label: "表格块菜单", input: "keyboard" });
  const heading = await openStructureMenu(preview, preview.getByRole("heading", { name: "表格前的标题", exact: true }), { label: "标题块菜单", input: "pointer" });
  await heading.getByRole("menuitem", { name: "复制标题锚点", exact: true }).click();
  await expect.poll(() => copiedBlock(page)).toBe("#表格前的标题");
  await expectNoStandaloneCopyButtons(preview);
});

test("Cross 重复 Markdown 标题在渲染、源码和预览中复制同一锚点", async ({ page }) => {
  const markdown = "## 教育\n\n教育\n----\n\n[跳转](#教育-1)\n";
  await setupIndependentEditor(page, { "headings.md": markdown }, "headings.md");
  await captureBlockClipboard(page);
  const workspace = page.getByRole("region", { name: "文件源码工作区", exact: true });
  const copyAnchor = async (menu: Locator) => {
    await page.evaluate(() => { (window as any).__structuredClipboard.text = ""; });
    await menu.getByRole("menuitem", { name: "复制标题锚点", exact: true }).click();
    await expect.poll(() => copiedBlock(page)).toBe("#教育-1");
  };
  await copyAnchor(await openStructureMenu(workspace, workspace.locator(".tiptap h2").last()));
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await copyAnchor(await openStructureMenu(workspace, workspace.locator(".tiptap h2").last()));
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  const source = workspace.locator(".cm-content:visible");
  await expect.poll(() => sourceInfo(source)).toMatchObject({ value: markdown });
  await clickSourceLineNumber(source, 4);
  await copyAnchor(page.getByRole("menu", { name: "源码行菜单", exact: true }));
  await page.getByRole("button", { name: "并排预览", exact: true }).click();
  const preview = workspace.locator(".markdown-preview-scroll");
  await copyAnchor(await openStructureMenu(preview, preview.getByRole("heading", { name: "教育", exact: true }).last(), { label: "标题块菜单", input: "keyboard" }));
  expect((await sourceInfo(source)).value).toBe(markdown);
});

test("Cross Markdown 源码可 Shift 点击行号选择整行范围", async ({ page }) => {
  const markdown = "# Heading\n\nfirst\n**second**\nthird";
  await setupIndependentEditor(page, { "range.md": markdown }, "range.md");
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  const source = page.locator(".cm-content:visible");
  await expect.poll(() => sourceInfo(source)).toMatchObject({ value: markdown, readonly: true });
  await selectSource(source, markdown.indexOf("first") + 1);
  await clickSourceLineNumber(source, 5, true);
  await expect.poll(() => sourceInfo(source)).toMatchObject({
    value: markdown, selectionStart: markdown.indexOf("first"), selectionEnd: markdown.length,
  });
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await clickSourceLineNumber(source, 4);
  const menu = page.getByRole("menu", { name: "源码行菜单", exact: true });
  await expect(menu).toContainText("第 4 行");
  await clickSourceLineNumber(source, 3, true);
  await expect(menu).toHaveCount(0);
  await expect.poll(() => sourceInfo(source)).toMatchObject({
    value: markdown, selectionStart: markdown.indexOf("first"), selectionEnd: markdown.indexOf("\nthird"),
  });
});

test("Cross Editor 可直接输入待办标记并保存为 Markdown", async ({ page }) => {
  await setupIndependentEditor(page, { "tasks.md": "# 待办\n\n" }, "tasks.md");
  const body = page.locator(".ProseMirror:visible");
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  const source = page.locator(".cm-content:visible");
  await selectSource(source, "# 待办\n\n".length);
  await source.pressSequentially("- [ ]");
  await expect.poll(async () => (await sourceInfo(source)).value).toBe("# 待办\n\n- [ ]");
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await expect(body.getByRole("checkbox")).toHaveAttribute("aria-checked", "false");
  await page.getByRole("button", { name: "切换到 Markdown 源码", exact: true }).click();
  await replaceSource(source, "");
  await page.getByRole("button", { name: "切换到 Markdown 渲染", exact: true }).click();
  await body.pressSequentially("- [X]");
  await body.press("Enter");
  await expect(body.getByRole("checkbox")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.insertText("已完成事项");
  await page.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__editorFixture.sources["tasks.md"])).toMatch(/^- \[x\] 已完成事项\s*$/);
});

test("Editor 审阅完整暂存区，发现陈旧索引后重新确认提交", async ({ page, context }) => {
  const head = "d".repeat(40);
  let epoch = 0;
  let touched = false;
  let staged = false;
  const files = () => [
    { path: "alpha.c", index: staged ? "M" : ".", working: staged ? "." : "M", addressable: true, conflict: false },
    { path: "other/notes.md", index: "M", working: ".", addressable: true, conflict: false },
  ];
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (command === "workbench_git_repository") return { key: "/root", name: "Fixture", repoNode: "", scopePath: "alpha.c", directory: false };
    if (command === "workbench_git_prepare") return { revision: String(epoch), head, changes: args.action.kind === "commit" ? files() : files().slice(0, 1) };
    if (command === "workbench_git_write") {
      if (args.expected !== String(epoch)) throw new Error("The reviewed Git state changed.");
      if (args.action.kind === "stage") { staged = true; epoch++; return {}; }
      expect(args.message).toBe("Commit the reviewed files");
      touched = true;
      return { commit: "e".repeat(40) };
    }
    if (args?.query?.kind === "diff") return { kind: "diff", value: { patch: "@@ -1 +1 @@\n-int alpha;\n+int review;\n", text: null } };
    if (args?.query?.kind === "status") return { kind: "status", value: { branch: "main", head, ahead: 0, behind: 0, changes: files() } };
    return null;
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupIndependentEditor(page);
  await page.getByRole("button", { name: "Git Review", exact: true }).click();
  const review = page.getByRole("region", { name: "Git Review", exact: true });
  await review.getByRole("button", { name: "Stage File", exact: true }).click();
  const stage = page.getByRole("dialog", { name: "Stage File", exact: true });
  await stage.getByRole("button", { name: "Stage File", exact: true }).click();
  await expect(review.getByRole("button", { name: "Unstage File", exact: true })).toBeVisible();
  await review.getByRole("button", { name: "Commit Staged Changes", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Commit Staged Changes", exact: true });
  await expect(dialog.getByRole("list", { name: "All Staged Files" })).toContainText("other/notes.md");
  await dialog.getByRole("textbox", { name: "Commit Message", exact: true }).fill("Commit the reviewed files");
  epoch++;
  const commit = dialog.getByRole("button", { name: "Commit Staged Changes", exact: true });
  await commit.click();
  await expect(dialog.getByRole("alert")).toContainText("reviewed Git state changed");
  expect(touched).toBe(false);
  await dialog.getByRole("button", { name: "Review Again" }).click();
  await commit.click();
  await expect(dialog).toHaveCount(0);
  await expect(review.getByText("Committed eeeeeeee", { exact: false })).toBeVisible();
  expect(touched).toBe(true);
});

for (const conflict of [false, true]) test(`Editor 预览 stash 补丁并保留原记录${conflict ? "，冲突时打开 Changes" : ""}`, async ({ page, context }) => {
  const oid = "b".repeat(40);
  let applied = false;
  const file = { path: "alpha.c", index: "M", working: ".", addressable: true, conflict: false };
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (command === "workbench_git_repository") return { key: "/root", name: "Fixture", repoNode: "", scopePath: "alpha.c", directory: false };
    if (command === "workbench_git_stashes") return [{ oid, title: "WIP on main", date: "2026-12-04" }];
    if (command === "workbench_git_prepare") {
      expect(args.action).toEqual({ kind: "applyStash", oid });
      return { revision: "reviewed", head: oid, changes: [file] };
    }
    if (command === "workbench_git_write") {
      expect(args.action).toEqual({ kind: "applyStash", oid });
      expect(args.expected).toBe("reviewed");
      applied = true;
      return conflict ? { conflicts: [file.path] } : {};
    }
    if (args?.query?.kind === "status") return { kind: "status", value: { branch: "main", head: oid, ahead: 0, behind: 0, changes: [applied && conflict ? { ...file, conflict: true } : file] } };
    if (args?.query?.kind === "commit") return { kind: "commit", value: [file] };
    if (args?.query?.kind === "diff") return { kind: "diff", value: { patch: "@@ -1 +1 @@\n-int alpha;\n+int stash_review;\n", text: null } };
    return null;
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupIndependentEditor(page);
  await page.getByRole("button", { name: "Git Review", exact: true }).click();
  const view = page.getByRole("dialog", { name: "Stashes", exact: true });
  const open = page.getByRole("button", { name: "Stashes", exact: true });
  await open.click();
  await view.getByRole("list", { name: "Stash Files" }).getByRole("button", { name: "alpha.c" }).click();
  await expect(view.locator(".git-workspace-preview")).toContainText("stash_review");
  await view.getByRole("button", { name: "Apply Stash", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "Apply Stash", exact: true });
  await confirmation.getByRole("button", { name: "Apply Stash", exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  expect(applied).toBe(true);
  if (conflict) {
    await expect(page.getByRole("alert").filter({ hasText: "Git kept the original stash" })).toContainText("alpha.c");
    await expect(page.getByRole("heading", { name: "Conflicts 1", exact: true })).toBeVisible();
  }
  await open.click();
  await expect(view.getByRole("combobox", { name: "Select Stash" })).toHaveValue(oid);
});

test("Editor 只批量处理显式选中的可见 Git 变更", async ({ page, context }) => {
  const head = "b".repeat(40);
  const staged = new Set<string>();
  const calls: string[][] = [];
  const paths = ["keep-one.c", "keep-two.c", "leave.c"];
  const status = () => paths.map(path => ({
    path, oldPath: null, index: staged.has(path) ? "M" : ".", working: staged.has(path) ? "." : "M", addressable: true, conflict: false,
  }));
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (command === "workbench_git_repository") return { key: "/root", name: "Fixture", repoNode: "", scopePath: "alpha.c", directory: false };
    if (command === "workbench_git_prepare") return { revision: "reviewed", head, changes: args.action.files.map((file: { path: string }) => status().find(change => change.path === file.path)) };
    if (command === "workbench_git_write") {
      expect(args.expected).toBe("reviewed");
      const selected: string[] = args.action.files.map((file: { path: string }) => file.path);
      calls.push(selected);
      for (const path of selected) {
        if (args.action.kind === "stageFiles") staged.add(path);
        else staged.delete(path);
      }
      return {};
    }
    if (args?.query?.kind === "status") return { kind: "status", value: { branch: "main", head, ahead: 0, behind: 0, changes: status() } };
    if (args?.query?.kind === "diff") return { kind: "diff", value: { patch: "@@ -1 +1 @@\n-old\n+new\n", text: null } };
    return null;
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupIndependentEditor(page);
  await page.getByRole("button", { name: "Git Review", exact: true }).click();
  const review = page.getByRole("region", { name: "Git Review", exact: true });
  await expect(review.getByRole("button", { name: "History", exact: true })).toHaveAttribute("aria-pressed", "true");
  await review.getByRole("button", { name: /^Changes/ }).click();
  await review.getByRole("checkbox", { name: "Only this path" }).uncheck();
  await review.getByRole("button", { name: "Select Files", exact: true }).click();
  await review.getByRole("checkbox", { name: "Select leave.c to stage", exact: true }).check();
  await review.getByRole("searchbox", { name: "Filter files" }).fill("keep-");
  await expect(review.getByRole("button", { name: /Stage Selected Files/ })).toHaveCount(0);
  for (const path of paths.slice(0, 2)) await review.getByRole("checkbox", { name: `Select ${path} to stage`, exact: true }).check();
  await review.getByRole("button", { name: "Stage Selected Files (2)", exact: true }).click();
  const confirmStage = page.getByRole("dialog", { name: "Stage Selected Files", exact: true });
  await expect(confirmStage.getByRole("list", { name: "Selected Files", exact: true }).getByRole("listitem")).toHaveText(paths.slice(0, 2));
  await confirmStage.getByRole("button", { name: "Stage Selected Files", exact: true }).click();
  await expect(confirmStage).toHaveCount(0);
  for (const path of paths.slice(0, 2)) await review.getByRole("checkbox", { name: `Select ${path} to unstage`, exact: true }).check();
  await review.getByRole("button", { name: "Unstage Selected Files (2)", exact: true }).click();
  const confirmUnstage = page.getByRole("dialog", { name: "Unstage Selected Files", exact: true });
  await confirmUnstage.getByRole("button", { name: "Unstage Selected Files", exact: true }).click();
  await expect(confirmUnstage).toHaveCount(0);
  expect(calls).toEqual([paths.slice(0, 2), paths.slice(0, 2)]);
  expect(staged.size).toBe(0);
});

test("Editor 删除已审阅的 Stash 并移除指定工作树", async ({ page, context }) => {
  const oid = "a".repeat(40);
  const file = { path: "alpha.c", oldPath: null, index: "M", working: ".", addressable: true, conflict: false };
  const location = { rootId: "root", node: "linked" };
  const actions: unknown[] = [];
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (command === "workbench_git_repository") return { key: "/root/project", name: "Fixture", repoNode: "project", scopePath: "alpha.c", directory: false };
    if (command === "workbench_git_stashes") return [{ oid, title: "Reviewed stash", date: "2026-12-04" }];
    if (command === "workbench_git_branches") return { current: "main", branches: [{ name: "main", oid }],
      worktrees: [{ path: "/root/linked", location, branch: "linked", head: oid, removable: true }] };
    if (command === "workbench_git_prepare") return args.action.kind === "dropStash"
      ? { revision: "retained", head: oid, changes: [file], detail: `Reviewed stash · ${oid}` }
      : { revision: "clean", head: oid, changes: [], detail: `linked · ${oid}\n/root/linked` };
    if (command === "workbench_git_write") { actions.push(args.action); return {}; }
    if (args?.query?.kind === "status") return { kind: "status", value: { branch: "main", head: oid, ahead: 0, behind: 0, changes: [file] } };
    if (args?.query?.kind === "commit") return { kind: "commit", value: [file] };
    if (args?.query?.kind === "diff") return { kind: "diff", value: { patch: "@@ -1 +1 @@\n-old\n+new\n", text: null } };
    return null;
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupIndependentEditor(page);
  await page.getByRole("button", { name: "Git Review", exact: true }).click();
  await page.getByRole("button", { name: "Stashes", exact: true }).click();
  await page.getByRole("dialog", { name: "Stashes", exact: true }).getByRole("button", { name: "Delete Stash", exact: true }).click();
  const removeStash = page.getByRole("dialog", { name: "Delete Stash", exact: true });
  await expect(removeStash).toContainText(oid);
  await removeStash.getByRole("button", { name: "Delete Stash", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Deleted the reviewed stash." })).toBeVisible();
  await page.getByRole("button", { name: "Branches", exact: true }).click();
  await page.getByRole("dialog", { name: "Branches and Worktrees", exact: true }).getByRole("button", { name: "Remove Worktree", exact: true }).click();
  const removeWorktree = page.getByRole("dialog", { name: "Remove Worktree", exact: true });
  await expect(removeWorktree).toContainText("/root/linked");
  await removeWorktree.getByRole("button", { name: "Remove Worktree", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Removed worktree linked." })).toBeVisible();
  expect(actions).toEqual([{ kind: "dropStash", oid }, { kind: "removeWorktree", path: "linked" }]);
});

test("Editor 审阅三方冲突版本并暂存已保存的解决结果", async ({ page, context }) => {
  const head = "d".repeat(40);
  const file = { path: "alpha.c", oldPath: null, index: "U", working: "U", addressable: true, conflict: true };
  let resolved = false;
  let completed = false;
  const version = (text: string) => ({ text, note: null });
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (command === "workbench_git_repository") return { key: "/root", name: "Fixture", repoNode: "", scopePath: "alpha.c", directory: false };
    if (command === "workbench_git_prepare") return args.action.kind === "completeMerge"
      ? { head, revision: "merge-ready", changes: [{ ...file, conflict: false }], detail: "First parent aaaaaaaa\nSecond parent bbbbbbbb" }
      : { head, revision: "saved", changes: [file], resolution: "saved result" };
    if (command === "workbench_git_write") {
      if (args.action.kind === "completeMerge") {
        expect(args.expected).toBe("merge-ready");
        expect(args.message).toBe("Merge reviewed branch");
        completed = true;
        return { commit: "c".repeat(40) };
      }
      expect(args.action).toEqual({ kind: "resolveConflict", path: "alpha.c" });
      expect(args.expected).toBe("saved");
      resolved = true;
      return {};
    }
    if (args?.query?.kind === "status") return { kind: "status", value: { branch: "main", head, ahead: 0, behind: 0,
      merge: completed ? undefined : { remaining: resolved ? 0 : 1, unavailable: null },
      changes: completed ? [] : [resolved ? { ...file, index: "M", working: ".", conflict: false } : file] } };
    if (args?.query?.kind === "diff") return { kind: "diff", value: { patch: "", text: null } };
    if (args?.query?.kind === "conflict") return { kind: "conflict", value: {
      base: version("base version"), ours: version("our version"), theirs: version("their version"), working: version("saved result"),
    } };
    return null;
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupIndependentEditor(page);
  await page.getByRole("button", { name: "Git Review", exact: true }).click();
  const complete = page.getByRole("button", { name: "Complete Merge", exact: true });
  await expect(complete).toBeDisabled();
  await expect(page.getByText("1 unresolved file in the repository")).toBeVisible();
  await page.getByRole("button", { name: "Review Conflict", exact: true }).click();
  const review = page.getByRole("dialog", { name: "Review Conflict", exact: true });
  await expect(review.getByRole("region", { name: "Base", exact: true })).toContainText("base version");
  await expect(review.getByRole("region", { name: "Ours", exact: true })).toContainText("our version");
  await expect(review.getByRole("region", { name: "Theirs", exact: true })).toContainText("their version");
  await review.getByRole("button", { name: "Review Saved Resolution", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "Mark Resolved", exact: true });
  await expect(confirmation.getByLabel("Saved Resolution")).toHaveText("saved result");
  await confirmation.getByRole("button", { name: "Mark Resolved", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Marked alpha.c as resolved" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Conflicts 1" })).toHaveCount(0);
  expect(resolved).toBe(true);
  await expect(complete).toBeEnabled();
  await complete.click();
  const merge = page.getByRole("dialog", { name: "Complete Merge", exact: true });
  await expect(merge).toContainText("Second parent bbbbbbbb");
  await merge.getByLabel("Commit Message").fill("Merge reviewed branch");
  await merge.getByRole("button", { name: "Complete Merge", exact: true }).click();
  await expect(page.getByText("Committed cccccccc")).toBeVisible();
  await expect(page.getByText("Merge in Progress")).toHaveCount(0);
  expect(completed).toBe(true);
});

test("Editor 上游同步在确认前显示目的分支与提交", async ({ page, context }) => {
  const head = "a".repeat(40);
  const executed: string[] = [];
  const remote = "b".repeat(40);
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (command === "workbench_git_repository") return { key: "/root", name: "Fixture", repoNode: "", scopePath: "alpha.c", directory: false };
    if (command === "workbench_git_prepare") return { head, revision: "reviewed", changes: [],
      detail: `origin/main · endpoint.example\nLocal HEAD ${head}\nLast fetched ${"b".repeat(40)}` };
    if (command === "workbench_git_write") {
      expect(args.expected).toBe("reviewed");
      executed.push(args.action.kind);
      const rejected = args.action.kind === "pushUpstream" && executed.filter(kind => kind === "pushUpstream").length === 1;
      return { operation: {
        failure: rejected ? { step: "Push reviewed commit", message: "Remote rejected the update." } : undefined,
        branchBefore: "main", headBefore: head, branchAfter: "main", headAfter: head,
        reference: { name: "refs/remotes/origin/main", before: { oid: remote }, after: { oid: remote } },
        remoteReference: args.action.kind === "pushUpstream" ? { name: "endpoint.example · refs/heads/main", before: { oid: remote }, after: { oid: rejected ? remote : head } } : undefined,
        verificationNotes: [],
      } };
    }
    if (args?.query?.kind === "status") return { kind: "status", value: { branch: "main", head, ahead: 1, behind: 0, upstream: "origin/main", changes: [] } };
    if (args?.query?.kind === "history") return { kind: "history", value: { anchor: head, commits: [], references: [], totalCommits: 0 } };
    return null;
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupIndependentEditor(page);
  await page.getByRole("button", { name: "Git Review", exact: true }).click();
  for (const action of ["Fetch Upstream", "Push to Upstream"]) {
    await page.getByRole("button", { name: "Upstream", exact: true }).click();
    const menu = page.getByRole("dialog", { name: "Upstream", exact: true });
    await expect(menu.getByRole("button", { name: "Fast-Forward to Fetched Upstream", exact: true })).toBeDisabled();
    await menu.getByRole("button", { name: action, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: action, exact: true });
    await expect(dialog).toContainText("origin/main · endpoint.example");
    await expect(dialog).toContainText(head);
    await dialog.getByRole("button", { name: action, exact: true }).click();
    if (action === "Push to Upstream") {
      await expect(dialog.getByRole("alert")).toContainText("Push reviewed commit");
      await expect(dialog.getByText("endpoint.example · refs/heads/main", { exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "Review Again" }).click();
      await dialog.getByRole("button", { name: action, exact: true }).click();
    }
    await expect(dialog.getByRole("status")).toHaveText("Git operation verified.");
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(dialog).toHaveCount(0);
  }
  expect(executed).toEqual(["fetchUpstream", "pushUpstream", "pushUpstream"]);
});

test("Editor 源码跳转已保存的 Git 变更并审阅选中片段", async ({ page, context }) => {
  const head = "d".repeat(40), file = { path: "alpha.c", index: ".", working: "M", addressable: true, conflict: false };
  const patch = "@@ -2 +2 @@\n-old second\n+new second\n@@ -4 +4 @@\n-old fourth\n+new fourth\n";
  let stagedHunk = -1;
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (command === "workbench_git_repository") return { key: "/root", name: "Fixture", repoNode: "", scopePath: "alpha.c", directory: false };
    if (command === "workbench_git_prepare") {
      expect(args.action.kind).toBe("stageHunk");
      return { revision: "reviewed", head, changes: [file], patch: patch.slice(patch.indexOf("@@ -4")) };
    }
    if (command === "workbench_git_write") { stagedHunk = args.action.hunk; return {}; }
    if (args?.query?.kind === "status") return { kind: "status", value: { branch: "main", head, ahead: 0, behind: 0, changes: [file] } };
    if (args?.query?.kind === "lineChanges") return { kind: "lineChanges", value: [{ start: 2, end: 2, kind: "modified" }, { start: 4, end: 4, kind: "modified" }] };
    if (args?.query?.kind === "diff") return { kind: "diff", value: { patch, text: null } };
    return null;
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupIndependentEditor(page, { "alpha.c": "// one\n// new second\n// three\n// new fourth" });
  const area = page.locator(".cm-content:visible");
  await expect(area.locator("[data-source-line-mark=modified]")).toHaveCount(2);
  await selectSource(area, 0);
  await page.getByRole("button", { name: "Next Git Change", exact: true }).click();
  await expect.poll(async () => (await sourceInfo(area)).selectionStart).toBe(7);
  await page.getByRole("button", { name: "Git Review", exact: true }).click();
  const review = page.getByRole("region", { name: "Git Review", exact: true });
  await review.getByRole("button", { name: "Next Hunk", exact: true }).click();
  await review.getByRole("button", { name: "Next Hunk", exact: true }).click();
  await review.getByRole("button", { name: "Stage Selected Hunk" }).click();
  const confirmation = page.getByRole("dialog", { name: "Stage Hunk", exact: true });
  await expect(confirmation.locator(".git-workspace-preview")).toContainText("new fourth");
  await expect(confirmation).not.toContainText("new second");
  await confirmation.getByRole("button", { name: "Stage Hunk", exact: true }).click();
  await expect(confirmation).toHaveCount(0);
  expect(stagedHunk).toBe(1);
});

test("Editor 切换 Git 分支后恢复可用标签，并在浏览窗口对侧打开工作树", async ({ page, context }) => {
  const head = "a".repeat(40), target = "b".repeat(40);
  const editor = await context.newPage();
  let switched = false;
  const location = { rootId: "root", node: "repo" };
  const worktree = { rootId: "root", node: "peer" };
  await context.exposeFunction("__workbenchGitFixture", async (command, args) => {
    const branch = switched ? "next" : "main";
    const oid = switched ? target : head;
    if (command === "workbench_git_request") return { sequence: 1, location, view: "changes", directory: true };
    if (command === "workbench_git_watch") return false;
    if (command === "workbench_git_repository") return args.location.node.startsWith("repo")
      ? { key: "/root/repo", name: "repo", repoNode: "repo", scopePath: "", directory: args.location.node === "repo" } : null;
    if (command === "workbench_git_branches") return { current: branch,
      branches: [{ name: "main", oid: head }, { name: "next", oid: target }, { name: "peer", oid: head }, { name: "protected", oid: head }],
      worktrees: [
        { location, path: "/root/repo", branch, head: oid },
        { location: worktree, path: "/root/peer", branch: "peer", head },
        { location: null, path: null, branch: "protected", head },
      ] };
    if (command === "workbench_git_prepare") {
      expect(args.action).toEqual({ kind: "switchBranch", branch: "next" });
      return { revision: "reviewed", head, changes: [], detail: `next · ${target}` };
    }
    if (command === "workbench_git_write") {
      expect(args.expected).toBe("reviewed");
      await editor.evaluate(() => {
        const fixture = (window as any).__editorFixture;
        if (fixture.state.files.some((item: { id: string }) => item.id.startsWith("/root/repo/"))) throw new Error("Worktree tabs were not parked.");
        fixture.sources["repo/keep.c"] = "checked out source";
        delete fixture.sources["repo/removed.c"];
      });
      switched = true;
      const changedFiles = [
        { path: "keep.c", oldPath: null, index: "M", working: ".", addressable: true, conflict: false },
        { path: "removed.c", oldPath: null, index: "D", working: ".", addressable: true, conflict: false },
      ];
      return { operation: { branchBefore: "main", headBefore: head, branchAfter: "next", headAfter: target,
        changedFiles, pendingFiles: [], verificationNotes: [] } };
    }
    if (command === "workbench_git_reveal_worktree") {
      expect(args.node).toBe(worktree.node);
      await page.evaluate(loc => (window as any).__roadmapEmit("workbench:reveal-directory", loc), worktree);
      return;
    }
    if (args?.query?.kind === "status") return { kind: "status", value: { branch, head: oid, ahead: 0, behind: 0, changes: [] } };
    if (args?.query?.kind === "history") return { kind: "history", value: { commits: [], references: [], anchor: oid, totalCommits: 0 } };
    return null;
  });
  await setupRoadmapFileBrowser(page, { "from/retained.txt": "untouched", peer: null, "peer/worktree.c": "side" });
  await editor.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupIndependentEditor(editor, { "alpha.c": "other repository", "repo/keep.c": "original", "repo/removed.c": "will be gone" });
  const review = editor.getByRole("region", { name: "Git Review", exact: true });
  const open = review.getByRole("button", { name: "Branches", exact: true });
  const branches = editor.getByRole("dialog", { name: "Branches and Worktrees" });
  await open.click();
  await expect(branches.getByText("Current Branch · main")).toBeVisible();
  const branch = branches.getByRole("combobox", { name: "Local Branch" });
  const switchBranch = branches.getByRole("button", { name: "Switch Branch", exact: true });
  await branch.selectOption("peer");
  await expect(switchBranch).toBeDisabled();
  await branch.selectOption("next");
  await switchBranch.click();
  const confirmation = editor.getByRole("dialog", { name: "Switch Branch", exact: true });
  await expect(confirmation).toContainText(target);
  await confirmation.getByRole("button", { name: "Switch Branch", exact: true }).click();
  await expect(confirmation.getByRole("list", { name: "Checkout Changes" })).toContainText("removed.c");
  await expect(confirmation.getByText("Could not reopen repo/removed.c.")).toBeVisible();
  await confirmation.getByRole("button", { name: "Done", exact: true }).click();
  await expect.poll(() => editor.evaluate(() => (window as any).__editorFixture.state.files.map((item: { id: string }) => item.id))).toEqual(["/root/alpha.c", "/root/repo/keep.c"]);
  await expect.poll(() => editor.evaluate(() => JSON.parse(localStorage.getItem("fixture-editor-session")!).recent)).toEqual([]);
  await open.click();
  await expect(branches.getByText("Current Branch · next")).toBeVisible();
  const worktrees = branches.getByRole("list", { name: "Worktrees", exact: true });
  await expect(worktrees.getByRole("button", { name: "Open in Opposite Pane" })).toHaveCount(2);
  await expect(worktrees.getByText("Unavailable within the current directory grant")).toBeVisible();
  await worktrees.getByRole("listitem").filter({ hasText: "/root/peer" }).getByRole("button", { name: "Open in Opposite Pane" }).click();
  await expect(page.getByRole("region", { name: "右侧目录" }).getByRole("option", { name: /^worktree\.c/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "左侧目录" }).getByRole("option", { name: /^retained\.txt/ })).toBeVisible();
  await review.getByRole("button", { name: "Close Git Review", exact: true }).click();
  await editor.locator('.workbench-editor-tabs [role="tab"]').filter({ hasText: "keep.c" }).click();
  await expect(editor.locator(".cm-content:visible")).toHaveText("checked out source");
});

test("Cross Git 底栏在同一工作树切换目录时持续显示，统计跟随目录", async ({ page, context }) => {
  let resumeDiscovery: () => void = () => {};
  let nestedDiscovered = false;
  const nestedGate = new Promise<void>(resolve => { resumeDiscovery = resolve; });
  const change = { oldPath: null, index: "M", working: ".", conflict: false, addressable: true };
  await context.exposeFunction("__workbenchGitFixture", async (command, args) => {
    const scope = args.location?.node ?? "";
    if (scope !== "from" && !scope.startsWith("from/")) return null;
    if (command === "workbench_git_repository") {
      if (scope === "from/nested") { nestedDiscovered = true; await nestedGate; }
      return { key: "worktree", name: "Fixture", repoNode: "from", scopePath: scope.slice(5), directory: true };
    }
    return { kind: "status", value: { branch: "main", head: "a".repeat(40), upstream: null, ahead: 0, behind: 0,
      changes: [{ ...change, path: "root.c", working: "M" }, { ...change, path: "nested/changed.c", conflict: true },
        { ...change, path: "new.txt", index: ".", working: "?" }] } };
  });
  await setupRoadmapFileBrowser(page, { "from/root.c": "root", "from/nested": null, "from/nested/changed.c": "nested" });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  await page.getByRole("button", { name: "外观设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "外观设置", exact: true });
  await settings.getByRole("checkbox", { name: "Enable Git Review" }).check();
  await settings.getByRole("button", { name: "关闭外观设置" }).click();
  const status = left.locator(".file-browser-pane-status").getByRole("button", { name: "Git Review", exact: true });
  await expect(status).toHaveAttribute("aria-description", "main · 3 changed · 1 conflict · 1 staged · 1 unstaged · 1 untracked");
  await status.hover();
  await expect(page.getByRole("tooltip")).toContainText("HEAD: " + "a".repeat(40));
  await expect(right.getByRole("button", { name: "Git Review", exact: true })).toHaveCount(0);
  const marks = status.locator(".git-status-mark");
  await expect(marks).toHaveText(["!1", "S1", "W1", "?1"]);
  for (const palette of ["light", "dark", "yugen"]) {
    await displayWorkbenchPalette(page, palette);
    expect(new Set(await marks.evaluateAll(items => items.map(item => getComputedStyle(item).color))).size).toBe(4);
    const statusBox = (await status.boundingBox())!;
    const lastMark = (await marks.last().boundingBox())!;
    expect(lastMark.x + lastMark.width).toBeLessThanOrEqual(statusBox.x + statusBox.width);
  }
  const before = await left.locator(".file-browser-list").boundingBox();
  try {
    await left.getByRole("option", { name: "nested", exact: false }).dblclick();
    await expect.poll(() => nestedDiscovered).toBe(true);
    await expect(left.getByRole("option", { name: /changed\.c/ })).toBeVisible();
    await expect(status).toHaveAttribute("aria-description", "main · 1 changed · 1 conflict");
    expect(await left.locator(".file-browser-list").boundingBox()).toEqual(before);
  } finally {
    resumeDiscovery();
  }
  await left.getByRole("button", { name: "上级目录", exact: true }).click();
  await expect(status).toHaveAttribute("aria-description", /main · 3 changed · 1 conflict/);
});

test("Cross 树形视图按标签保存，按需展开且从实际父目录发起文件操作", async ({ page, context }) => {
  const clipboard = await mockFileClipboard(context);
  await setupRoadmapFileBrowser(page, {
    "from/nested": null, "from/nested/deep": null, "from/nested/deep/further.txt": "deep",
    "from/nested/child.txt": "child", "from/root.txt": "root",
  }, "Linux x86_64");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  await left.getByRole("button", { name: "目录工具", exact: true }).click();
  await page.getByRole("menuitem", { name: "文件列表展示", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "文件列表展示", exact: true });
  await settings.getByRole("combobox", { name: "当前标签视图" }).selectOption("tree");
  await settings.getByRole("button", { name: "关闭文件列表展示" }).click();
  const tree = left.getByRole("tree", { name: "目录树形视图" });
  const branch = tree.locator('[data-node-id="from/nested"]');
  const child = tree.locator('[data-node-id="from/nested/child.txt"]');
  const subbranch = tree.locator('[data-node-id="from/nested/deep"]');
  await expect(right.getByRole("listbox")).toBeVisible();
  await expect(branch).toHaveAttribute("aria-expanded", "false");
  await expect(child).toHaveCount(0);
  const listings = () => page.evaluate(() => (window as any).__roadmapListings);
  expect(await listings()).not.toContain("from/nested");
  await branch.getByRole("button", { name: "展开 nested", exact: true }).click();
  await expect(child).toBeVisible();
  await expect(child).toHaveAttribute("aria-level", "2");
  await expect(subbranch).toHaveAttribute("aria-expanded", "false");
  expect(await listings()).not.toContain("from/nested/deep");
  await page.evaluate(() => { (window as any).__roadmapFiles["from/nested/late.txt"] = "external"; });
  await left.getByRole("button", { name: "目录工具", exact: true }).click();
  await page.getByRole("menuitem", { name: "刷新目录", exact: true }).click();
  await expect(tree.locator('[data-node-id="from/nested/late.txt"]')).toBeVisible();
  await expect(branch).toHaveAttribute("aria-expanded", "true");
  await subbranch.locator(".file-browser-name-text").click();
  await tree.press("ArrowRight");
  await expect(tree.locator('[data-node-id="from/nested/deep/further.txt"]')).toHaveAttribute("aria-level", "3");
  await tree.press("ArrowLeft");
  await expect(subbranch).toHaveAttribute("aria-expanded", "false");
  await tree.locator('[data-node-id="from/root.txt"] .file-browser-name-text').click();
  await child.locator(".file-browser-name-text").click({ modifiers: ["Shift"] });
  await expect(tree.locator('[data-node-id="from/root.txt"]')).toHaveAttribute("aria-selected", "true");
  await expect(child).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "复制到另一栏", exact: true })).toBeDisabled();
  await child.locator(".file-browser-name-text").click();
  await tree.press("Control+c");
  await expect.poll(clipboard.nodes).toEqual(["from/nested/child.txt"]);
  await child.click({ button: "right" });
  await page.getByRole("menuitem", { name: "复制到另一栏", exact: true }).click();
  const transfer = page.getByRole("dialog", { name: "复制到另一栏", exact: true });
  await expect(transfer.getByText("/fixture/from/nested", { exact: true })).toBeVisible();
  await transfer.getByRole("button", { name: "确认", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__roadmapFiles["to/child.txt"])).toBe("child");
  await page.getByRole("dialog", { name: "文件操作队列" }).getByRole("button", { name: "收起操作队列" }).click();
  await branch.getByRole("button", { name: "折叠 nested", exact: true }).click();
  await expect(child).toHaveCount(0);
  await page.reload();
  await expect(tree).toBeVisible();
  await expect(branch).toHaveAttribute("aria-expanded", "false");
  await expect(right.getByRole("listbox")).toBeVisible();
  await left.getByRole("button", { name: "新建目录标签", exact: true }).click();
  await expect(left.getByRole("listbox")).toBeVisible();
  await left.getByRole("tab", { name: "from", exact: true }).first().click();
  await expect(tree).toBeVisible();
});

test("Cross Git 通知同步目录摘要和已打开的差异", async ({ page, context }) => {
  const watches = new Map<string, string>();
  let version = 1, staged = false;
  let updatingPatch = false, releasePatch = () => {};
  const update = new Promise<void>(resolve => { releasePatch = resolve; });
  await context.exposeFunction("__workbenchGitFixture", async (command, args) => {
    if (command === "local_files_unwatch") { watches.delete(args.watchId); return; }
    const node = args.location.node as string;
    if (command === "workbench_git_watch") {
      if (node !== "from") return false;
      watches.set(args.watchId, node);
      return true;
    }
    if (node !== "from") return null;
    if (command === "workbench_git_repository") return { key: "worktree", name: "Fixture", repoNode: "from", scopePath: "", directory: true };
    if (args.query.kind === "status") return { kind: "status", value: {
      branch: "main", head: "a".repeat(40), upstream: null, ahead: 0, behind: 0,
      changes: [{ path: "a.c", oldPath: null, index: staged ? "M" : ".", working: staged ? "." : "M", conflict: false, addressable: true }],
    } };
    if (version === 2 && !staged) { updatingPatch = true; await update; }
    return { kind: "diff", value: { patch: `@@ -1 +1 @@\n-old\n+version ${version}\n`, text: null } };
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupRoadmapFileBrowser(page, { "from/a.c": "a" });
  const status = page.getByRole("region", { name: "左侧目录" }).getByRole("button", { name: "Git Review", exact: true });
  await status.click();
  const review = page.locator(".file-browser-opposite-pane .git-review");
  const patch = review.getByRole("region", { name: "Git Patch" });
  await review.getByRole("button", { name: "Modified: a.c" }).click();
  await expect(patch).toContainText("+version 1");
  await expect.poll(() => watches.size).toBe(2);
  const notice = (reset = false) => page.evaluate(notices => {
    (window as any).__roadmapEmit("nr:local-files-changed", notices);
  }, Array.from(watches.keys(), id => ({ id, reset })));
  version = 2;
  try {
    await notice();
    await expect.poll(() => updatingPatch).toBe(true);
    await expect(patch).toContainText("+version 1");
    await expect(review.getByRole("button", { name: "Copy Patch" })).toBeDisabled();
  } finally { releasePatch(); }
  await expect(patch).toContainText("+version 2", { timeout: 2500 });
  await expect(review.getByText("Index ↔ Working tree")).toBeVisible();
  staged = true;
  await notice(true);
  await expect(status.locator('[data-git-state="staged"]')).toBeVisible({ timeout: 2500 });
  await expect(review.getByText("HEAD ↔ Index")).toBeVisible({ timeout: 2500 });
  await expect.poll(() => watches.size).toBe(2);
  version = 3;
  await page.evaluate(() => (window as any).__roadmapEmit("workbench:files-changed", { kind: "refresh", rootId: "root", node: "from/a.c" }));
  await expect(patch).toContainText("+version 3", { timeout: 2500 });
  await status.click();
  await expect(review).toHaveCount(0);
  await expect.poll(() => watches.size).toBe(1);
});

test("Cross Git History 提示当前分支和选定引用变化，接受刷新前保留提交差异", async ({ page, context }) => {
  const original = "a".repeat(40), next = "b".repeat(40);
  let branch = "main", head = original, topic = original;
  const watchers = new Set<string>();
  const changes = [{ path: "note.c", oldPath: null, index: ".", working: "M", conflict: false, addressable: true }];
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (command === "local_files_unwatch") { watchers.delete(args.watchId); return; }
    if (args.location?.node !== "from") return null;
    if (command === "workbench_git_watch") { watchers.add(args.watchId); return true; }
    if (command === "workbench_git_repository") return { key: "tree", name: "Fixture", repoNode: "from", scopePath: "", directory: true };
    const { query } = args;
    if (query.kind === "status") return { kind: "status", value: { branch, head, changes, ahead: 0, behind: 0 } };
    if (query.kind === "historyTip") return { kind: "historyTip", value: query.reference ? { oid: topic } : { oid: head, branch } };
    if (query.kind === "history") {
      const anchor = query.reference ?? head;
      const commits = [{ oid: anchor, short: anchor.slice(0, 7), subject: anchor === original ? "Original Tip" : "New Tip", author: "Author", date: "2026-12-02" }];
      return { kind: "history", value: { anchor, commits, totalCommits: 1, nextOffset: null, headBranch: query.reference ? undefined : branch,
        references: [{ oid: topic, name: "topic" }] } };
    }
    if (query.kind === "commit") return { kind: "commit", value: changes };
    if (query.kind === "diff") return { kind: "diff", value: { patch: `@@ -1 +1 @@\n-old\n+patch ${query.oid?.slice(0, 7) ?? "working"}\n`, text: null } };
    throw new Error(String(query.kind));
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await page.setViewportSize({ width: 1780, height: 800 });
  await setupRoadmapFileBrowser(page, { "from/note.c": "before" });
  const status = page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("button", { name: "Git Review", exact: true });
  await status.click();
  const review = page.locator(".file-browser-opposite-pane .git-review");
  await review.getByRole("button", { name: "History", exact: true }).click();
  const history = review.getByRole("region", { name: "Commit History" });
  const filter = review.getByRole("combobox", { name: "Git Branch" });
  const patch = review.getByRole("region", { name: "Git Patch" });
  await expect(filter.getByRole("option", { name: "Current HEAD · main" })).toHaveCount(1);
  await history.getByRole("button", { name: /^Original Tip/ }).click();
  await expect(patch).toContainText("+patch aaaaaaa");
  await expect.poll(() => watchers.size).toBe(2);
  const emit = () => page.evaluate(ids => (window as any).__roadmapEmit("nr:local-files-changed", ids.map(id => ({ id, reset: false }))), [...watchers]);
  branch = "feature";
  await emit();
  const switched = review.getByRole("button", { name: "HEAD changed: main → feature", exact: true });
  await expect(switched).toBeVisible();
  await expect(patch).toContainText("+patch aaaaaaa");
  await switched.click();
  await expect(filter.getByRole("option", { name: "Current HEAD · feature" })).toHaveCount(1);
  await expect(switched).toHaveCount(0);

  head = next;
  await emit();
  const update = review.getByRole("button", { name: "History updated", exact: true });
  await expect(update).toBeVisible();
  await expect(history.getByRole("button", { name: /^Original Tip/ })).toBeVisible();
  await update.click();
  await expect(history.getByRole("button", { name: /^New Tip/ })).toBeVisible();
  await expect(patch).toContainText("+patch aaaaaaa");
  await filter.selectOption("topic");
  await expect(history.getByRole("button", { name: /^Original Tip/ })).toBeVisible();
  branch = "main";
  await emit();
  await expect(status).toContainText("main");
  await expect(update).toHaveCount(0);
  topic = next;
  await emit();
  await expect(update).toBeVisible();
  await update.click();
  await expect(history.getByRole("button", { name: /^New Tip/ })).toBeVisible();
  await expect(filter).toHaveValue("topic");
});

test("Cross Git 无变更先显示历史，长补丁折叠保持位置且复制反馈会恢复", async ({ page, context }) => {
  const oid = "a".repeat(40);
  let dirty = false;
  const file = { path: "long.c", oldPath: null, index: ".", working: "M", conflict: false, addressable: true };
  const patchText = Array.from({ length: 52 }, (_, index) => {
    const line = index * 42 + 1;
    return `@@ -${line},41 +${line},41 @@\n${Array.from({ length: 40 }, (_, n) => ` context ${index}-${n}\n`).join("")}-older ${index}\n+changed ${index}\n`;
  }).join("");
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (command === "workbench_git_watch") return false;
    if (args.location?.node !== "from") return null;
    if (command === "workbench_git_repository") return { key: "tree", name: "Fixture", repoNode: "from", scopePath: "", directory: true };
    const { query } = args;
    if (query.kind === "historyTip") return { kind: "historyTip", value: { oid, branch: "main" } };
    if (query.kind === "status") return { kind: "status", value: { branch: "main", head: oid, changes: dirty ? [file] : [], ahead: 0, behind: 0 } };
    if (query.kind === "history") return { kind: "history", value: { anchor: oid, references: [], nextOffset: null, totalCommits: 1, headBranch: "main",
      commits: [{ oid, short: "aaaaaaa", subject: "Saved version", author: "Author", date: "2026-12-02" }] } };
    if (query.kind === "commit") return { kind: "commit", value: [file] };
    if (query.kind === "diff") return { kind: "diff", value: { patch: patchText, text: null } };
    throw new Error(String(query.kind));
  });
  await page.clock.install();
  await page.addInitScript(() => {
    localStorage.setItem("cross:git-review-enabled", "true");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => {
      (window as any).__gitClipboard = text;
    } } });
  });
  await page.setViewportSize({ width: 1780, height: 800 });
  await setupRoadmapFileBrowser(page, { "from/long.c": "saved" });
  const git = page.getByRole("region", { name: "左侧目录", exact: true }).getByRole("button", { name: "Git Review", exact: true });
  await git.click();
  const review = page.locator(".file-browser-opposite-pane .git-review");
  const history = review.getByRole("button", { name: "History", exact: true });
  const changes = review.getByRole("button", { name: "Changes", exact: true });
  await expect(history).toHaveAttribute("aria-pressed", "true");
  await expect(changes).toHaveAttribute("aria-description", "No changes in this scope");
  await expect(changes).toContainText("0");
  await history.press("Escape");
  await expect(review).toBeVisible();
  await changes.click();
  await expect(review.getByText("The working tree is clean.", { exact: true })).toBeVisible();
  await expect(changes).toHaveAttribute("aria-pressed", "true");

  dirty = true;
  await review.getByRole("button", { name: "Refresh Git", exact: true }).click();
  await expect(changes).not.toHaveAttribute("aria-description");
  await expect(changes).toHaveAttribute("aria-pressed", "true");
  const body = review.getByRole("region", { name: "Diff Content" });
  const patch = review.getByRole("region", { name: "Git Patch" });
  const tools = review.getByRole("toolbar", { name: "Patch Navigation" });
  const fold = tools.getByRole("button", { name: "Fold Context" });
  await tools.getByRole("button", { name: "Next Hunk" }).click();
  const line = patch.getByText("+changed 32", { exact: true });
  const placeAtTop = (row: Locator) => row.evaluate(element => {
    const scroller = element.closest<HTMLElement>(".git-review-diff-body")!;
    const tools = scroller.querySelector(".git-review-patch-tools")!;
    scroller.scrollTop += element.getBoundingClientRect().top - tools.getBoundingClientRect().bottom;
  });
  await placeAtTop(line);
  await line.evaluate(element => {
    const selection = document.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
  });
  const readPosition = (row = line) => row.evaluate(element => {
    const scroller = element.closest<HTMLElement>(".git-review-diff-body")!;
    return { top: element.getBoundingClientRect().top - scroller.getBoundingClientRect().top, scroll: scroller.scrollTop };
  });
  const original = await readPosition();
  expect(original.scroll).toBeGreaterThan(5_000);
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toBe("+changed 32");
  await fold.evaluate(button => (button as HTMLButtonElement).click());
  await expect(fold).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toBe("");
  await expect.poll(async () => Math.abs((await readPosition()).top - original.top)).toBeLessThanOrEqual(3);
  await expect.poll(() => body.evaluate(element => element.scrollTop)).toBeGreaterThan(400);
  await fold.click();
  await expect(fold).toHaveAttribute("aria-pressed", "false");
  await expect.poll(async () => Math.abs((await readPosition()).top - original.top)).toBeLessThanOrEqual(3);
  await expect.poll(() => body.evaluate(element => element.scrollTop)).toBeGreaterThan(5_000);

  const contextRow = patch.getByText("context 31-18", { exact: true });
  await placeAtTop(contextRow);
  const contextPosition = await readPosition(contextRow);
  await fold.click();
  await expect(contextRow).toHaveCount(0);
  await fold.click();
  await expect.poll(async () => Math.abs((await readPosition(contextRow)).top - contextPosition.top)).toBeLessThanOrEqual(3);

  const copy = review.getByRole("button", { name: "Copy Patch", exact: true });
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 100));
  const checkCopyFeedback = async () => {
    await copy.click();
    await expect(copy).toHaveAttribute("data-copy-success", "true");
    await expect.poll(() => copy.locator(".toolbar-icon").evaluate(icon => {
      const style = getComputedStyle(icon);
      const rgb = style.getPropertyValue("--git-moss").trim().slice(1).match(/../g)?.map(channel => parseInt(channel, 16));
      return style.color === `rgb(${rgb?.join(", ")})`;
    })).toBe(true);
    await expect(review.locator(".git-review-copy-feedback")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (window as any).__gitClipboard)).toBe(patchText);
    await page.clock.runFor(2_100);
    await expect(copy).not.toHaveAttribute("data-copy-success");
  };
  await checkCopyFeedback();
  await displayWorkbenchPalette(page, "yugen");
  await checkCopyFeedback();
  await page.clock.resume();
  await tools.getByRole("button", { name: "Find in Diff" }).click();
  await tools.getByRole("searchbox", { name: "Search patch" }).press("Escape");
  await expect(tools.getByRole("searchbox", { name: "Search patch" })).toHaveCount(0);
  await expect(review).toBeVisible();
  await review.getByRole("button", { name: "Close Git Review", exact: true }).click();
  await expect(review).toHaveCount(0);
});

test("Cross Git 审阅跟随来源栏并与文件快速预览互斥", async ({ page, context }) => {
  const head = "a".repeat(40);
  const change = (path: string) => ({ path, oldPath: null, index: ".", working: "M", conflict: false, addressable: true });
  const firstChanges = ["a.c", "b.c", "c.c", "docs/guide.md"].map(change);
  let resolveSlowFile = () => {};
  let readingSlowFile = false;
  const slowFile = new Promise<void>(resolve => { resolveSlowFile = resolve; });
  const historyScopes: { node: string; scopeOnly: boolean }[] = [];
  let opened: { node: string; view: string } | undefined;
  await context.exposeFunction("__workbenchGitFixture", async (command, args) => {
    const node = args.location.node as string;
    const [repo, ...rest] = node.split("/");
    if (repo !== "from" && repo !== "to") return null;
    const scopePath = rest.join("/");
    if (command === "workbench_git_repository") {
      if (node === "from/b.c") { readingSlowFile = true; await slowFile; }
      return { key: `/root/${repo}`, name: repo, repoNode: repo, scopePath,
        directory: !scopePath || scopePath === "docs" };
    }
    if (command === "workbench_git_open") { opened = { node, view: args.view }; return; }
    const { query, repositoryKey } = args;
    if (repositoryKey !== `/root/${repo}`) throw new Error("Wrong repository for this target");
    const changes = repo === "from" ? firstChanges : [change("other.c")];
    if (query.kind === "status") return { kind: "status", value: {
      branch: repo === "from" ? "main" : "other-branch", head, ahead: 0, behind: 0, changes,
    } };
    if (query.kind === "diff") return { kind: "diff", value: {
      patch: `diff --git a/${query.path} b/${query.path}\n@@ -1 +1 @@\n-old\n+Patch for ${repo}/${query.path}\n`, text: null,
    } };
    if (query.kind === "history") {
      historyScopes.push({ node, scopeOnly: query.scopeOnly });
      return { kind: "history", value: {
        commits: [{ oid: head, short: "aaaaaaa", author: "Fixture Author", date: "2026-12-01",
          subject: `History for ${query.scopeOnly ? node : repo}` }],
        references: [{ oid: head, name: repo === "from" ? "main" : "other-branch" }],
        anchor: head, nextOffset: null, totalCommits: 1,
      } };
    }
    if (query.kind === "commit") return { kind: "commit", value: changes };
    throw new Error(`Unexpected Git query: ${query.kind}`);
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupRoadmapFileBrowser(page, {
    "from/a.c": "file a", "from/b.c": "file b", "from/c.c": "file c", "from/clean.c": "clean file",
    "from/docs": null, "from/docs/guide.md": "guide", "to/other.c": "other repo",
    plain: null, "plain/readme.txt": "ordinary preview",
  }, "Linux x86_64");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  const leftList = left.getByRole("listbox");
  const row = (name: string) => left.locator(`[data-node-id="${name}"]`);
  const review = page.locator(".file-browser-opposite-pane .git-review");
  const patch = review.getByRole("region", { name: "Git Patch" });
  const gitButton = left.getByRole("button", { name: "Git Review", exact: true });
  const up = left.getByRole("button", { name: "上级目录", exact: true });
  const history = review.getByRole("button", { name: "History", exact: true });
  const changes = review.getByRole("button", { name: "Changes", exact: true });
  const openInEditor = review.getByRole("button", { name: "Open Git Review in Editor" });
  await displayWorkbenchPalette(page, "calm");
  await row("from/a.c").click();
  await gitButton.click({ modifiers: ["Meta"] });
  await expect.poll(() => opened).toEqual({ node: "from", view: "changes" });
  await expect(gitButton).toHaveAttribute("aria-expanded", "false");
  await expect(review).toHaveCount(0);
  await expect(right).toBeVisible();
  await gitButton.click();
  await expect(review).toHaveAttribute("aria-label", "Git Review");
  await expect(review.getByRole("button", { name: "Modified: b.c" })).toBeVisible();
  await expect(right).toBeHidden();
  opened = undefined;
  await gitButton.click({ modifiers: ["Meta"] });
  await expect.poll(() => opened).toEqual({ node: "from", view: "changes" });
  await expect(gitButton).toHaveAttribute("aria-expanded", "true");
  await expect(review).toBeVisible();
  await row("from/c.c").click();
  await expect(patch).toContainText("+Patch for from/c.c");
  await row("from/b.c").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Open Git Review in Editor", exact: true })).toBeVisible();
  await expect(row("from/b.c")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(leftList).toBeFocused();
  // The old follow timer would have requested b.c after the context-menu selection.
  await page.waitForTimeout(160);
  expect(readingSlowFile).toBe(false);
  await expect(patch).toContainText("+Patch for from/c.c");
  try {
    await row("from/b.c").click();
    await expect.poll(() => readingSlowFile).toBe(true);
    await expect(openInEditor).toBeDisabled();
    await leftList.press("ArrowDown");
    await expect(patch).toContainText("+Patch for from/c.c");
  } finally { resolveSlowFile(); }
  await expect(leftList).toBeFocused();
  await expect(patch).toContainText("+Patch for from/c.c");
  await openInEditor.click();
  await expect.poll(() => opened).toEqual({ node: "from/c.c", view: "diff" });
  await row("from/clean.c").click();
  await expect(review.getByText("There are no changes for this file.", { exact: true }).filter({ visible: true })).toBeVisible();
  await history.click();
  await expect(review.getByRole("button", { name: "History for from/clean.c" })).toBeVisible();
  await row("from/docs").click();
  await expect(history).toHaveAttribute("aria-pressed", "true");
  await expect(review.getByRole("checkbox", { name: "Directory history" })).toBeChecked();
  await expect(review.getByRole("button", { name: "History for from/docs" })).toBeVisible();
  expect(historyScopes).toContainEqual({ node: "from/docs", scopeOnly: true });
  await review.getByRole("button", { name: "History for from/docs" }).click();
  await expect(patch).toContainText("+Patch for from/docs/guide.md");
  await row("from/docs").dblclick();
  await expect(row("from/docs/guide.md")).toBeVisible();
  await changes.click();
  await expect(review.getByRole("checkbox", { name: "Only this path" })).toBeChecked();
  await row("from/docs/guide.md").click();
  await expect(patch).toContainText("+Patch for from/docs/guide.md");
  await up.click();
  await up.click();
  await expect(review.getByText("There is no authorized Git working tree for this path.")).toBeVisible();
  await expect(gitButton).toHaveAttribute("aria-expanded", "true");
  await expect(openInEditor).toBeDisabled();
  await row("to").dblclick();
  await expect(changes).toHaveAttribute("aria-pressed", "true");
  await expect(review.getByText("other-branch", { exact: true })).toBeVisible();
  await row("to/other.c").click();
  await expect(patch).toContainText("+Patch for to/other.c");
  await up.click();
  await row("plain").dblclick();
  await expect(review.getByText("There is no authorized Git working tree for this path.")).toBeVisible();
  await gitButton.click();
  await expect(right.getByRole("listbox")).toBeVisible();
  await up.click();
  await row("from").dblclick();
  await gitButton.click();
  await row("from/a.c").click();
  await expect(patch).toContainText("+Patch for from/a.c");
  const quickPreview = page.getByRole("button", { name: "快速预览", exact: true });
  await quickPreview.click();
  await expect(review).toHaveCount(0);
  const preview = page.locator(".file-browser-quick-preview");
  await expect(preview).toContainText("file a");
  await row("from/c.c").click({ button: "right" });
  await page.keyboard.press("Escape");
  await expect(preview).toContainText("file a");
  await preview.getByRole("button", { name: /^(预览)?下一文件$/ }).click();
  await expect(preview).toContainText("file b");
  await leftList.press("ArrowDown");
  await expect(preview).toContainText("file c");
  await row("from/docs").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open Git Review in Editor", exact: true }).click();
  await expect.poll(() => opened).toEqual({ node: "from/docs", view: "changes" });
  await expect(preview).toContainText("file c");
  await gitButton.click();
  await expect(quickPreview).toHaveAttribute("aria-pressed", "false");
  await expect(review.getByRole("button", { name: "Modified: a.c" })).toBeVisible();
});

test("Cross Git 大差异仅按需加载，切换文件丢弃晚到结果", async ({ page, context }) => {
  const many = "many.txt", long = "long.txt", over = "over.txt", fresh = "untracked.txt";
  const changes = [many, long, over, fresh].map(path => ({
    path, oldPath: null, index: ".", working: path === fresh ? "?" : "M", conflict: false, addressable: true,
  }));
  const manyPatch = `@@ -0,0 +1,18001 @@\n${"+short changed line\n".repeat(18_000)}+end of many lines\n`;
  const longPatch = `@@ -0,0 +1 @@\n+${"x".repeat(650_000)}end of long line\n`;
  const fileContents = "local text\n".repeat(45_000) + "end of file";
  const manual: string[] = [];
  let releaseMany = () => {};
  const delay = new Promise<void>(resolve => { releaseMany = resolve; });
  await context.exposeFunction("__workbenchGitFixture", async (command, args) => {
    if (command === "workbench_git_watch") return false;
    const node = args.location?.node;
    if (node !== "from" && !node?.startsWith("from/")) return null;
    const path = node.slice(5);
    if (command === "workbench_git_repository") return { key: "worktree", name: "Fixture", repoNode: "from", scopePath: path, directory: !path };
    if (args.query.kind === "status") return { kind: "status", value: { branch: "main", head: "a".repeat(40), upstream: null, ahead: 0, behind: 0, changes } };
    const file = args.query.path;
    if (args.query.expanded) {
      manual.push(file);
      if (file === many) await delay;
      if (file !== over) return { kind: "diff", value: file === fresh
        ? { patch: "", text: fileContents }
        : { patch: file === long ? longPatch : manyPatch, text: null } };
    }
    return { kind: "diff", value: { patch: "", text: null, summary: "Large change", limitBytes: args.query.expanded ? 1024 * 1024 : 256 * 1024 } };
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupRoadmapFileBrowser(page, Object.fromEntries(changes.map(({ path }) => [`from/${path}`, path])));
  const left = page.getByRole("region", { name: "左侧目录" });
  const select = (file: string) => left.locator(`[data-node-id="from/${file}"]`).click();
  const review = page.locator(".file-browser-opposite-pane .git-review");
  const body = review.getByRole("region", { name: "Diff Content" });
  const patch = body.getByRole("region", { name: "Git Patch" });
  const load = body.getByRole("button", { name: "Load Full Diff", exact: true });
  const copy = review.getByRole("button", { name: "Copy Patch", exact: true });
  await left.getByRole("button", { name: "Git Review", exact: true }).click();
  await select(many);
  await expect(body.getByText(/256 KiB automatic preview limit/)).toBeVisible();
  await expect(copy).toHaveCount(0);
  expect(manual).toEqual([]);
  try {
    await load.click();
    await expect.poll(() => manual).toEqual([many]);
    await expect(body.getByText("Loading full diff…", { exact: true })).toBeVisible();
    await expect(load).toBeDisabled();
    await select(long);
    await expect(load).toBeEnabled();
  } finally { releaseMany(); }
  await expect(patch).toHaveCount(0);
  await load.click();
  await expect(patch.locator("pre")).toBeVisible();
  const patchLength = () => patch.locator("pre").evaluate(element => element.textContent?.length);
  expect(await patchLength()).toBe(longPatch.length);
  await review.getByRole("button", { name: "Wrap Lines", exact: true }).click();
  await expect(patch).toHaveAttribute("data-wrap", "true");
  await expect(copy).toBeEnabled();
  await review.getByRole("button", { name: "Refresh Git", exact: true }).click();
  await expect(body.getByText("The working tree or index may have changed.", { exact: true })).toBeVisible();
  expect(manual).toEqual([many, long]);
  await select(many);
  await expect(load).toBeEnabled();
  await expect(patch).toHaveCount(0);
  await load.click();
  await expect(patch.locator("pre")).toBeVisible();
  expect(await patchLength()).toBe(manyPatch.length);
  await expect(patch.locator(".git-review-patch-line")).toHaveCount(0);
  await select(over);
  await load.click();
  await expect(body.getByText(/1 MiB display limit/)).toBeVisible();
  await expect(review.getByRole("button", { name: "Git command", exact: true })).toBeVisible();
  await expect(patch).toHaveCount(0);
  await expect(copy).toHaveCount(0);
  await select(fresh);
  await body.getByRole("button", { name: "Load File Contents", exact: true }).click();
  const complete = body.getByRole("region", { name: "Untracked File Contents" }).locator("pre");
  await expect(complete).toBeVisible();
  expect(await complete.evaluate(element => element.textContent?.length)).toBe(fileContents.length);
  await expect(review.getByRole("button", { name: "Copy File Contents", exact: true })).toBeEnabled();
  expect(manual).toEqual([many, long, many, over, fresh]);
});

test("Cross Git 跨窗保留暂存差异、历史提交及选中的文件", async ({ page, context }) => {
  const head = "a".repeat(40), older = "b".repeat(40), picked = "c".repeat(40);
  const files = ["a.c", "b.c"].map(path => ({
    path, oldPath: null, index: "M", working: "M", conflict: false, addressable: true,
  }));
  const commit = (oid: string, subject: string) => ({ oid, subject, short: oid.slice(0, 7), author: "Author", date: "2026-12-02" });
  let request: any;
  const read = (query: any) => {
    switch (query.kind) {
      case "status": return { branch: "main", head, upstream: null, ahead: 0, behind: 0, changes: files };
      case "history": return { commits: query.offset ? [commit(older, "Older"), commit(picked, "Selected commit")] : [commit(head, "Latest")],
        references: [], anchor: head, nextOffset: query.offset ? null : 40, totalCommits: 42 };
      case "historyCount": return 42;
      case "commit": return files;
      case "diff": return query.kindOfDiff === "commit" && !query.expanded
        ? { patch: "", text: null, summary: `Large changes in ${query.path}`, limitBytes: 256 * 1024 }
        : { patch: `@@ -1 +1 @@\n-old\n+${query.kindOfDiff} ${query.path}\n`, text: null };
      default: throw new Error(`Unexpected Git query: ${query.kind}`);
    }
  };
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (command === "workbench_git_request") return request ?? null;
    if (command === "workbench_git_watch") return false;
    if (args.location.node !== "from") return null;
    if (command === "workbench_git_repository") return { key: "worktree", name: "Fixture", repoNode: "from", scopePath: "", directory: true };
    if (command === "workbench_git_open") {
      request = { sequence: (request?.sequence ?? 0) + 1, location: args.location, view: args.view, directory: true, selection: args.selection };
      return;
    }
    return { kind: args.query.kind, value: read(args.query) };
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupRoadmapFileBrowser(page, { "from/a.c": "a", "from/b.c": "b" });
  const editor = await context.newPage();
  await editor.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupIndependentEditor(editor, { "notes.txt": "retained" });
  const status = page.getByRole("region", { name: "左侧目录" }).getByRole("button", { name: "Git Review", exact: true });
  await status.click();
  const review = page.locator(".file-browser-opposite-pane .git-review");
  const editorReview = editor.getByRole("region", { name: "Git Review", exact: true });
  const transfer = async () => {
    const before = request?.sequence ?? 0;
    await review.getByRole("button", { name: "Open Git Review in Editor" }).click();
    await expect.poll(() => request?.sequence).toBe(before + 1);
    await editor.evaluate(() => (window as any).__editorEmit("workbench:git-open"));
  };
  const staged = review.locator("section").filter({ has: page.getByRole("heading", { name: "Staged 2", exact: true }) });
  await staged.getByRole("button", { name: "Modified: b.c" }).click();
  await expect(review.getByRole("region", { name: "Git Patch" })).toContainText("+staged b.c");
  await transfer();
  await expect(editorReview.getByRole("region", { name: "Git Patch" })).toContainText("+staged b.c");
  await review.getByRole("button", { name: "History", exact: true }).click();
  await review.getByRole("button", { name: "Next Page" }).click();
  await review.getByRole("button", { name: "Selected commit" }).click();
  await review.getByText("Changed Files", { exact: false }).click();
  await review.getByRole("group", { name: "Commit Files" }).getByRole("button", { name: "Modified: b.c" }).click();
  await expect(review.getByRole("region", { name: "Diff Content" })).toContainText("Large changes in b.c");
  await transfer();
  expect(request.selection).toMatchObject({ kind: "history", anchor: head, offset: 40, oid: picked, file: { path: "b.c" } });
  await expect(editorReview.getByRole("heading", { name: "Selected commit" })).toBeVisible();
  await expect(editorReview.getByRole("status", { name: "Page 2 of 2" })).toBeVisible();
  await expect(editorReview.getByRole("region", { name: "Diff Content" })).toContainText("Large changes in b.c");
  await expect(editorReview.getByRole("button", { name: "Copy Patch" })).toHaveCount(0);
  await editorReview.getByRole("button", { name: "Load Full Diff", exact: true }).click();
  await expect(editorReview.getByRole("region", { name: "Git Patch" })).toContainText("+commit b.c");
  await expect(editor.getByRole("tab", { name: "Git: from", exact: true })).toHaveCount(1);
});

test("Cross 仓库对比固定两个修订并在 Editor 保留改名差异", async ({ page, context }) => {
  const main = "a".repeat(40), release = "b".repeat(40), advanced = "c".repeat(40);
  const change = { path: "new.txt", oldPath: "old.txt", index: "R", working: ".", conflict: false, addressable: true };
  let openRequest: any;
  let moved = false;
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (command === "workbench_git_request") return openRequest ?? null;
    if (command === "workbench_git_watch") return false;
    if (!args.location?.node?.startsWith("from")) return null;
    if (command === "workbench_git_repository") return { key: "/fixture/from", name: "from", repoNode: "from", scopePath: "", directory: true };
    if (command === "workbench_git_open") {
      openRequest = { sequence: 1, location: args.location, view: args.view, selection: args.selection, directory: true };
      return;
    }
    const query = args.query;
    const kind = query.kind;
    if (kind === "status") return { kind, value: { branch: "main", head: main, upstream: null, ahead: 0, behind: 0, changes: [change] } };
    if (kind === "compareRefs") return { kind, value: { head: main, branch: "main", references: [{ oid: moved ? advanced : release, name: "release", tag: true }] } };
    if (kind === "diff") return { kind, value: { patch: "", text: null } };
    expect([query.left, query.right]).toEqual([main, release]);
    if (kind === "compareTrees") return { kind, value: { leftCount: 1, rightCount: 1, changes: [change] } };
    if (kind === "compareCommits") return { kind, value: [{ oid: query.rightSide ? release : main,
      short: query.rightSide ? "bbbbbbb" : "aaaaaaa", subject: query.rightSide ? "Release only" : "Main only", author: "Fixture", date: "2026-12-13" }] };
    if (kind === "comparePatch") {
      expect([query.oldPath, query.path]).toEqual(["old.txt", "new.txt"]);
      return { kind, value: { patch: "@@ -1 +1 @@\n-before\n+renamed text\n", text: null } };
    }
    throw new Error(kind);
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupRoadmapFileBrowser(page, { "from/new.txt": "working", "from/another.txt": "other" });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("button", { name: "Git Review", exact: true }).click();
  const review = page.locator(".file-browser-opposite-pane .git-review");
  await review.getByRole("button", { name: "Compare", exact: true }).click();
  await review.getByLabel("Left Revision", { exact: true }).selectOption({ label: "HEAD (main) · aaaaaaaa" });
  await review.getByLabel("Right Revision", { exact: true }).selectOption({ label: "Tag: release · bbbbbbbb" });
  await review.getByRole("button", { name: "Compare Revisions" }).click();
  await review.getByRole("button", { name: "Right Only 1" }).click();
  await expect(review.getByText("Release only", { exact: true })).toBeVisible();
  await review.getByRole("button", { name: "Left Only 1" }).click();
  await expect(review.getByText("Main only", { exact: true })).toBeVisible();
  await review.getByRole("button", { name: "Changed Files 1" }).click();
  await review.getByRole("button", { name: "Renamed: old.txt → new.txt" }).click();
  const patch = review.getByRole("region", { name: "Git Patch" });
  await expect(patch).toContainText("+renamed text");
  for (const palette of ["light", "yugen"]) {
    await displayWorkbenchPalette(page, palette);
    const controls = await review.locator(".git-compare-controls").boundingBox();
    const submit = await review.getByRole("button", { name: "Compare Revisions" }).boundingBox();
    expect(controls).not.toBeNull();
    expect(submit).not.toBeNull();
    expect(submit!.x + submit!.width).toBeLessThanOrEqual(controls!.x + controls!.width);
    await expect(patch).toContainText("+renamed text");
  }
  moved = true;
  await review.getByRole("button", { name: "Refresh Git", exact: true }).click();
  await expect(review.getByLabel("Right Revision", { exact: true }).locator("option", { hasText: "Tag: release · cccccccc" })).toHaveCount(1);
  await expect(patch).toContainText("+renamed text");
  await left.getByRole("option", { name: /another\.txt/ }).click();
  await expect(review.getByText("Repository comparison", { exact: true })).toBeVisible();
  await review.getByRole("button", { name: "Open Git Review in Editor" }).click();
  await expect.poll(() => openRequest?.selection).toMatchObject({ kind: "compare", left: { oid: main }, right: { oid: release }, file: { path: "new.txt" } });
  const editor = await context.newPage();
  await editor.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupIndependentEditor(editor, { "notes.txt": "retained" });
  await expect(editor.getByRole("region", { name: "Git Patch" })).toContainText("+renamed text");
});

test("Cross Git 历史跨改名比较任意版本并可选择合并父版本", async ({ page, context }) => {
  const newer = "a".repeat(40), older = "b".repeat(40), secondParent = "c".repeat(40);
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    const node = args.location?.node;
    if (!node?.startsWith("from")) return null;
    if (command === "workbench_git_repository") return { key: "/fixture/from", name: "from", repoNode: "from",
      scopePath: node === "from" ? "" : "new.txt", directory: node === "from" };
    const query = args.query;
    if (query.kind === "status") return { kind: "status", value: { branch: "main", head: newer, upstream: null, ahead: 0, behind: 0, changes: [] } };
    if (query.kind === "history") return { kind: "history", value: { anchor: newer, totalCommits: 2, nextOffset: null, references: [],
      commits: [
        { oid: newer, short: "aaaaaaa", subject: "Merge release", author: "Author", date: "2026-12-02", filePath: "new.txt", parents: [older, secondParent] },
        { oid: older, short: "bbbbbbb", subject: "Earlier version", author: "Author", date: "2026-12-01", filePath: "old.txt", parents: [] },
      ] } };
    if (query.kind === "commit") return { kind: "commit", value: [{ path: query.oid === older ? "old.txt" : "new.txt",
      oldPath: null, index: "M", working: ".", conflict: false, addressable: true }] };
    if (query.kind === "diff") return { kind: "diff", value: { patch: `@@ -1 +1 @@\n-old\n+${query.parent ? "Second parent diff" : "Default diff"}\n`, text: null } };
    if (query.kind === "compare") {
      expect(query.before).toEqual({ oid: older, path: "old.txt" });
      expect(query.after).toEqual({ oid: newer, path: "new.txt" });
      return { kind: "compare", value: { before: "historical old path", after: "historical new path", summary: null } };
    }
    throw new Error(String(query.kind));
  });
  await page.setViewportSize({ width: 1780, height: 800 });
  await setupRoadmapFileBrowser(page, { "from/new.txt": "working copy" });
  const settings = await openBrowserAppearance(page);
  await settings.getByRole("checkbox", { name: "Enable Git Review" }).check();
  await settings.getByRole("button", { name: "关闭外观设置" }).click();
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("button", { name: "Git Review", exact: true }).click();
  await left.getByRole("option", { name: /^new\.txt/ }).click();
  const review = page.getByRole("region", { name: "File Git Review", exact: true });
  await review.getByRole("button", { name: "History", exact: true }).click();
  await review.getByRole("button", { name: /^Earlier version/ }).click();
  await review.getByRole("button", { name: "Set as Compare Base" }).click();
  await review.getByRole("button", { name: /^Merge release/ }).click();
  await review.getByRole("button", { name: "Compare with Base" }).click();
  const comparison = review.getByRole("region", { name: "Compare File Revisions" });
  await expect(comparison.locator(".document-diff-scroll-pane").first()).toContainText("historical old path");
  await expect(comparison.locator(".document-diff-scroll-pane").last()).toContainText("historical new path");
  await review.getByRole("button", { name: "Compare with Base" }).click();
  await review.getByRole("combobox", { name: "Compare Parent" }).selectOption(secondParent);
  await expect(review.getByRole("region", { name: "Git Patch" })).toContainText("Second parent diff");
  await review.getByRole("combobox", { name: "Compare Parent" }).selectOption("");
  await expect(review.getByRole("region", { name: "Git Patch" })).toContainText("Default diff");
});

test("Cross Git 行级归属打开旧路径提交，仓库提交图保留翻页选中的差异并显示标签", async ({ page, context }) => {
  const source = "first line\nsecond line\n";
  const head = "a".repeat(40), earlier = "b".repeat(40), parent = "c".repeat(40);
  const merge = { oid: head, short: head.slice(0, 7), subject: "Merged branch", author: "Current Author", date: "2026-12-02", parents: [parent, earlier] };
  const attributed = { oid: earlier, short: earlier.slice(0, 7), subject: "Introduced line", author: "Original Author", date: "2026-11-21", filePath: "old.c", parents: [] };
  const references = [{ oid: head, name: "main" }, { oid: earlier, name: "v1", tag: true }];
  const requests: { line: number; revision: string }[] = [];
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (args.location?.node !== "new.c") return null;
    if (command === "workbench_git_repository") return { key: "/root", name: "Fixture", repoNode: "", scopePath: "new.c", directory: false };
    const query = args.query;
    if (query.kind === "status") return { kind: "status", value: { branch: "main", head, upstream: null, ahead: 0, behind: 0, changes: [] } };
    if (query.kind === "blame") {
      requests.push({ line: query.line, revision: query.revision });
      return { kind: "blame", value: query.line === 2 ? attributed : null };
    }
    if (query.kind === "history") {
      const commits = query.graph
        ? query.offset > 0 || query.reference === earlier ? [{ ...attributed, graph: ["*"] }] : [{ ...merge, graph: ["*", "|\\"] }]
        : [merge];
      return { kind: "history", value: { anchor: query.reference ?? head, references, commits,
        totalCommits: query.graph && query.reference !== earlier ? 41 : 1,
        nextOffset: query.graph && !query.offset && query.reference !== earlier ? 40 : null } };
    }
    if (query.kind === "commit") return { kind: "commit", value: [{ path: query.oid === earlier ? "old.c" : "new.c",
      oldPath: null, index: "M", working: ".", conflict: false, addressable: true }] };
    if (query.kind === "diff") return { kind: "diff", value: { patch: `@@ -1 +1 @@\n-before\n+${query.path}\n`, text: null } };
    throw new Error(String(query.kind));
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await page.setViewportSize({ width: 1380, height: 800 });
  await setupIndependentEditor(page, { "new.c": source }, "new.c");
  const blame = page.getByRole("button", { name: "Git Blame", exact: true });
  const content = page.locator(".cm-content:visible");
  await expect(page.getByRole("button", { name: "允许编辑", exact: true })).toBeVisible();
  await selectSource(content, source.indexOf("second"), source.indexOf("second"));
  await blame.click();
  const dialog = page.getByRole("dialog", { name: "Git Blame · Line 2" });
  await expect(dialog).toContainText("Original Author");
  expect(requests).toEqual([{ line: 2, revision: source }]);
  await dialog.getByRole("button", { name: "Open Commit in History" }).click();
  const review = page.getByRole("region", { name: "Git Review", exact: true });
  const patch = review.getByRole("region", { name: "Git Patch" });
  await expect(patch).toContainText("+old.c");
  await expect(review.getByRole("checkbox", { name: "Show Commit Graph" })).toHaveCount(0);
  await review.getByRole("checkbox", { name: "File history" }).uncheck();
  await review.getByRole("checkbox", { name: "Show Commit Graph" }).check();
  const history = review.getByRole("region", { name: "Commit History" });
  const merger = history.getByRole("button", { name: /^Merged branch/ });
  await expect(merger.locator(".git-review-graph-lanes")).toContainText("|\\");
  await expect(merger.getByText("main", { exact: true })).toBeVisible();
  await merger.click();
  await expect(patch).toContainText("+new.c");
  await review.getByRole("button", { name: "Next Page" }).click();
  await expect(history.getByText("Tag: v1", { exact: true })).toBeVisible();
  await expect(patch).toContainText("+new.c");
  await review.getByRole("button", { name: "Go to the selected commit on page 1" }).click();
  await expect(merger).toHaveAttribute("aria-pressed", "true");
  await review.getByRole("combobox", { name: "Git Branch" }).selectOption({ label: "Tag: v1" });
  await expect(history.getByRole("button", { name: /^Introduced line/ })).toBeVisible();
  await review.getByRole("button", { name: "Close Git Review" }).click();
  await expect(content).toContainText("second line");
  await selectSource(content, 0, 0);
  await blame.click();
  await expect(page.getByRole("dialog", { name: "Git Blame · Line 1" })).toContainText("No commit contains this line yet.");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "允许编辑", exact: true }).click();
  await content.press("End");
  await page.keyboard.insertText(" unsaved");
  await expect(blame).toBeDisabled();
  expect(requests).toEqual([{ line: 2, revision: source }, { line: 1, revision: source }]);
});

test("Cross Git 开关与双栏仓库隔离，Editor 保留正文并查看磁盘差异和历史", async ({ page, context }, testInfo) => {
  let request: { sequence: number; location: { rootId: string; node: string }; view: string; directory: boolean; directoryPath?: string } | null = null;
  let rejectRequest = false;
  const calls: string[] = [];
  const before = "1".repeat(40), after = "2".repeat(40), topic = "3".repeat(40);
  let topicCountReads = 0;
  let releaseTopicCount = () => {};
  const topicCount = new Promise<void>(resolve => { releaseTopicCount = resolve; });
  const item = { path: "same.c", oldPath: null, index: "M", working: "M", conflict: false, addressable: true };
  const changedDoc = { ...item, path: "docs/chapter-0.md", working: "." };
  const untracked = { ...item, path: "untracked.txt", index: ".", working: "?" };
  const renamed = { ...item, index: "R", oldPath: `src/${"old".repeat(30)}.c`, path: `src/${"new".repeat(35)}.c` };
  const commitFiles = [item, renamed, ...Array.from({ length: 20 }, (_, index) => ({ ...item, path: `docs/chapter-${index}.md` }))];
  const samplePatch = (kind: string) => `diff --git a/same.c b/same.c\nindex aaaa..bbbb 100644\n--- a/same.c\n+++ b/same.c\n@@ -4,122 +9,122 @@\n-old\n+to ${kind}\n ${"long context ".repeat(30)}\n${" context line\n".repeat(120)}`;
  await context.exposeFunction("__workbenchGitFixture", async (command, args) => {
    calls.push(command);
    if (command === "workbench_git_request") {
      if (rejectRequest) throw new Error("Request unavailable");
      return request;
    }
    const { location } = args;
    const [repository, ...pathParts] = location.node.split("/");
    const scopePath = pathParts.join("/"), directory = !scopePath || scopePath === "docs";
    if (!["from", "to"].includes(repository)) return null;
    if (command === "workbench_git_repository") return {
      key: `/root/${repository}`, name: repository, repoNode: repository,
      scopePath, directory,
    };
    if (command === "workbench_git_open") { request = { sequence: (request?.sequence ?? 0) + 1, location, view: args.view, directory, directoryPath: directory ? `/root/${location.node}` : undefined }; return; }
    const { query } = args;
    if (args.repositoryKey !== `/root/${repository}`) throw new Error("Wrong worktree");
    if (query.kind === "status") return { kind: "status", value: {
      branch: repository === "from" ? "main" : "feature", head: after, upstream: null, ahead: 0, behind: 0,
      changes: query.full ? [item, untracked, changedDoc] : [item, untracked],
    } };
    if (query.kind === "diff") return { kind: "diff", value: query.kindOfDiff === "untracked"
      ? { patch: null, text: "new on disk\n" }
      : { patch: samplePatch(query.kindOfDiff), text: null } };
    if (query.kind === "historyCount") {
      if (query.anchor === topic) { topicCountReads++; await topicCount; }
      return { kind: "historyCount", value: 121 };
    }
    if (query.kind === "history" && query.search) {
      expect(query.search).toMatchObject({ field: "message", term: "Older history page" });
      return { kind: "history", value: { commits: [{ oid: before, short: "1111111", author: "Test Author", date: "2026-12-01", subject: "Older history page result" }],
        references: [{ oid: after, name: "feature" }, { oid: topic, name: "topic" }], anchor: query.reference ?? after, totalCommits: 1, nextOffset: null } };
    }
    if (query.kind === "history") return { kind: "history", value: {
      commits: query.offset ? Array.from({ length: Math.min(40, 121 - query.offset) }, (_, index) => {
        const oid = (query.offset + index).toString(16).padStart(40, "a");
        return { oid, short: oid.slice(-7), author: "Test Author", date: "2026-10-30",
          subject: query.offset === 40 && index === 0 ? "Older history page" : `History entry ${query.offset + index}` };
      }) : [
        { oid: before, short: "1111111", author: "Test Author", date: "2026-12-01", subject: `Commit in ${repository} with a long title ${"review".repeat(24)}` },
        { oid: after, short: "2222222", author: "Second Author", date: "2026-11-30", subject: "Previous commit" },
        ...Array.from({ length: 38 }, (_, index) => ({ oid: index.toString(16).padStart(40, "0"), short: String(index), author: "Test Author", date: "2026-11-29", subject: `History entry ${index}` })),
      ],
      references: [{ oid: after, name: "feature" }, { oid: topic, name: "topic" }],
      nextOffset: query.offset < 120 ? query.offset + 40 : null,
      anchor: query.reference ?? after, totalCommits: query.offset === 120 ? 121 : null,
    } };
    if (query.kind === "commit") return { kind: "commit", value: commitFiles };
    throw new Error(`Unexpected Git query: ${query.kind}`);
  });
  await setupRoadmapFileBrowser(page, { "from/same.c": "left", "from/docs": null, "from/docs/chapter-0.md": "chapter", "to/same.c": "right" }, "Linux x86_64");
  const editor = await context.newPage();
  await setupIndependentEditor(editor, { "alpha.c": "int alpha;\n", "to/guide.md": "# Guide\n\n## First section\n\nText\n", "to/same.c": "right" });
  await editor.evaluate(() => { (window as any).__editorFixture.sources["from/same.c"] = "left"; });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  await expect(right.getByRole("option", { name: /same\.c/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Git Review", exact: true })).toHaveCount(0);
  expect(calls).toEqual([]);
  const settings = async () => {
    await page.getByRole("button", { name: "外观设置", exact: true }).click();
    return page.getByRole("dialog", { name: "外观设置", exact: true });
  };
  const appearance = await settings();
  await appearance.getByRole("checkbox", { name: "Enable Git Review" }).check();
  await appearance.getByRole("button", { name: "关闭外观设置" }).click();
  await expect(left.getByRole("button", { name: "Git Review", exact: true })).toHaveText(/main/);
  await expect(right.getByRole("button", { name: "Git Review", exact: true })).toHaveText(/feature/);
  const browserStatus = right.locator(".file-browser-pane-status");
  const browserGit = browserStatus.getByRole("button", { name: "Git Review", exact: true });
  await expect(browserGit).toBeVisible();
  const browserStatusSize = await browserStatus.evaluate(element => getComputedStyle(element).fontSize);
  await expect(browserGit).toHaveCSS("font-size", browserStatusSize);
  const editorGit = editor.getByRole("button", { name: /^(Git Review|Initialize Git Repository)$/ });
  const checkStatusPlacement = async (label: string, withBlock = false) => {
    const editorStatus = editor.locator(".editor-status-bar:visible").filter({ has: editorGit });
    const gutter = editorStatus.getByRole("button", { name: label, exact: true });
    await expect(gutter).toBeVisible();
    await expect(editorGit).toHaveCSS("font-size", await editorStatus.evaluate(element => getComputedStyle(element).fontSize));
    const [statusBox, gitBox, gutterBox] = await Promise.all([editorStatus.boundingBox(), editorGit.boundingBox(), gutter.boundingBox()]);
    expect(gitBox!.x).toBeGreaterThan(statusBox!.x + statusBox!.width / 2);
    expect(gitBox!.x + gitBox!.width).toBeLessThanOrEqual(gutterBox!.x + 1);
    if (withBlock) {
      const block = editorStatus.locator('[data-status-item="block"]');
      await expect(block).toBeVisible();
      const box = (await block.boundingBox())!;
      const secondary = (await editorStatus.locator(".editor-status-secondary").boundingBox())!;
      expect(box.x).toBeLessThan(statusBox!.x + statusBox!.width / 2);
      expect(box.x + box.width).toBeLessThanOrEqual(secondary.x + 1);
    }
  };
  await expect(right.locator(".git-browser-mark")).toHaveText(["M", "M"]);
  await expect(right.locator('.git-browser-mark[data-git-state="staged"]')).toHaveAttribute("aria-label", "Staged changes");
  await expect(right.locator('.git-browser-mark[data-git-state="working"]')).toHaveAttribute("aria-label", "Unstaged changes");
  await expect(editor.getByRole("button", { name: "Initialize Git Repository", exact: true })).toBeVisible();
  await displayWorkbenchPalette(editor, "calm");
  await checkStatusPlacement("行号/折叠");
  const openGitItem = async (item: Locator) => {
    await item.click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: /Git|File History/ })).toHaveCount(1);
    await page.getByRole("menuitem", { name: "Open Git Review in Editor", exact: true }).click();
  };
  const previewGitItem = async (item: Locator, button = browserGit) => {
    await button.click();
    await item.click();
  };
  const rightFile = right.getByRole("option", { name: /same\.c/ });
  await previewGitItem(rightFile);
  const sideReview = page.getByRole("region", { name: "File Git Review", exact: true });
  const checkDiffScrollbars = async (patch: Locator) => {
    await expect.poll(() => patch.evaluate(element => {
      const body = element.closest<HTMLElement>(".git-review-diff-body")!;
      const vertical = body.offsetWidth - body.clientWidth;
      const horizontal = element.offsetHeight - element.clientHeight - 2 * element.clientTop;
      return {
        bothAxesScrollable: body.scrollHeight > body.clientHeight && element.scrollWidth > element.clientWidth,
        equalThickness: Math.abs(vertical - horizontal) <= 1,
      };
    })).toEqual({ bothAxesScrollable: true, equalThickness: true });
  };
  const expectSelectionInPatch = (patch: Locator) => expect.poll(() => patch.evaluate(element => {
    const selection = element.ownerDocument.getSelection();
    return !!selection && !selection.isCollapsed && element.contains(selection.anchorNode) && element.contains(selection.focusNode);
  })).toBe(true);
  const sidePatch = sideReview.getByRole("region", { name: "Git Patch", exact: true });
  await expect(sidePatch).toContainText("+to working");
  for (const palette of ["light", "dark", "yugen"]) {
    await displayWorkbenchPalette(page, palette);
    const colors = await sidePatch.locator(":is([data-patch-kind=added], [data-patch-kind=removed], [data-patch-kind=range], [data-patch-kind=metadata]) code")
      .evaluateAll(rows => rows.map(row => getComputedStyle(row).color));
    expect(new Set(colors).size).toBe(4);
  }
  await displayWorkbenchPalette(page, "light");
  const patchNavigation = sideReview.getByRole("toolbar", { name: "Patch Navigation" });
  await patchNavigation.getByRole("button", { name: "Next Hunk" }).click();
  await expect(sidePatch.locator('[data-git-patch-target]')).toContainText("@@ -4,122 +9,122 @@");
  const foldContext = patchNavigation.getByRole("button", { name: "Fold Context" });
  await foldContext.click();
  await expect(sidePatch.getByRole("button", { name: /Show \d+ unchanged lines/ })).toBeVisible();
  await sidePatch.press("ControlOrMeta+f");
  const patchSearch = patchNavigation.getByRole("searchbox", { name: "Search patch" });
  await patchSearch.fill("context line");
  await expect(sidePatch.locator("mark")).toHaveText("context line");
  await patchSearch.press("Enter");
  await expect(patchNavigation.getByRole("status")).toContainText("2/");
  await patchSearch.press("Escape");
  await expect(patchSearch).toHaveCount(0);
  await foldContext.click();
  await expect(sideReview.getByRole("button", { name: "Changes", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(browserGit).toHaveAttribute("aria-expanded", "true");
  await checkDiffScrollbars(sidePatch);
  expect((await sideReview.boundingBox())!.x).toBeLessThan((await right.boundingBox())!.x);
  const splitter = page.getByRole("separator", { name: "双栏宽度", exact: true });
  await splitter.dblclick();
  await expect(splitter).toHaveAttribute("aria-valuenow", "75");
  expect((await sideReview.boundingBox())!.width).toBeGreaterThan((await right.boundingBox())!.width);
  await splitter.dblclick();
  await expect(splitter).toHaveAttribute("aria-valuenow", "50");
  const checkReviewButtons = async (review: Locator) => {
    const nav = (await review.getByRole("navigation", { name: "Git Views" }).boundingBox())!;
    const refresh = (await review.getByRole("button", { name: "Refresh Git" }).boundingBox())!;
    expect(nav.x + nav.width).toBeLessThanOrEqual(refresh.x + 1);
    expect(Math.abs(nav.y + nav.height / 2 - refresh.y - refresh.height / 2)).toBeLessThan(1);
  };
  await checkReviewButtons(sideReview);
  await expect(sideReview.getByRole("checkbox", { name: "Only this path" })).toHaveCount(0);
  const sideDiff = sideReview.getByRole("region", { name: "Git Diff" });
  const sideCommand = sideDiff.getByRole("button", { name: "Git command", exact: true });
  await sideCommand.click();
  await expect(sideCommand).toHaveAttribute("aria-expanded", "true");
  expect((await sideCommand.boundingBox())!.x).toBeLessThan((await sideDiff.getByRole("button", { name: "Wrap Lines" }).boundingBox())!.x);
  await expect(sideDiff.locator(".git-review-command code")).toHaveText(/git -C \/root\/to --literal-pathspecs diff .* -- same\.c$/);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (text: string) => { (window as any).__gitCommandClipboard = text; },
    } });
  });
  await sideDiff.getByRole("button", { name: "Copy Git Command" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__gitCommandClipboard)).toBe(await sideDiff.locator(".git-review-command code").textContent());
  expect(request).toBeNull();
  await sideReview.getByRole("button", { name: "History", exact: true }).click();
  await sideReview.getByRole("region", { name: "Commit History" }).getByRole("button", { name: /^Commit in to/ }).click();
  await expect(sidePatch).toContainText("+to commit");
  const start = (await sidePatch.locator("code").first().boundingBox())!;
  const end = (await rightFile.boundingBox())!;
  await page.mouse.move(start.x + 24, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + 24, end.y + end.height / 2, { steps: 12 });
  await page.mouse.up();
  await expectSelectionInPatch(sidePatch);
  await sidePatch.evaluate(element => {
    const selection = element.ownerDocument.getSelection()!;
    const otherPane = element.ownerDocument.querySelector(".file-browser-pane-status")!;
    selection.setBaseAndExtent(element.querySelector("code")!.firstChild!, 4, otherPane, 0);
  });
  await expectSelectionInPatch(sidePatch);
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await expect(sideReview.getByText("Changed Files", { exact: true })).toHaveCount(0);
  await browserGit.click();
  await expect(browserGit).toHaveAttribute("aria-expanded", "false");
  await expect(sideReview).toHaveCount(0);
  await expect(left.getByRole("listbox")).toBeVisible();
  await editor.getByRole("button", { name: "允许编辑", exact: true }).click();
  await checkStatusPlacement("行号/折叠");
  await replaceSource(editor.locator(".cm-content:visible"), "int unsaved;\n");
  await openGitItem(rightFile);
  await expect(sideReview).toHaveCount(0);
  await expect.poll(() => request).toMatchObject({ location: { rootId: "root", node: "to/same.c" }, view: "diff" });
  await editor.evaluate(() => (window as any).__editorEmit("workbench:git-open"));
  await previewGitItem(rightFile);
  const git = editor.getByRole("region", { name: "Git Review", exact: true });
  const targetTab = editor.getByRole("tab", { name: "to/same.c", exact: true });
  await expect(targetTab).toHaveAttribute("aria-selected", "true");
  await expect(targetTab).toHaveAttribute("data-tooltip-detail", /HEAD: 2{40}/);
  await targetTab.hover();
  await expect(editor.getByRole("tooltip")).toContainText("Branch: feature");
  await expect(editor.getByRole("tooltip")).toContainText("File path: /root/to/same.c");
  await expect(git.getByText("The editor has unsaved changes. Git diffs use the working tree and index.")).toHaveCount(0);
  const patch = git.getByRole("region", { name: "Git Patch", exact: true });
  await expect(patch).toContainText("+to working");
  await checkDiffScrollbars(patch);
  await checkReviewButtons(git);
  await patch.evaluate(element => {
    const selection = element.ownerDocument.getSelection()!;
    const diffTitle = element.closest(".git-review-diff")!.querySelector(".git-review-diff-title")!;
    selection.setBaseAndExtent(element.querySelector("code")!.firstChild!, 4, diffTitle, 0);
  });
  await expectSelectionInPatch(patch);
  await patch.focus();
  await editor.keyboard.press("ControlOrMeta+a");
  await expect.poll(() => editor.evaluate(() => window.getSelection()?.toString())).toContain("+to working");
  await editor.evaluate(() => window.getSelection()?.removeAllRanges());
  await git.getByRole("region", { name: "Git Diff" }).getByText("Index ↔ Working tree").waitFor();
  await expect(patch.locator('[data-patch-kind="added"] .git-review-line-number').last()).toHaveText("9");
  await expect(patch.locator('[data-patch-kind="removed"] .git-review-line-number').first()).toHaveText("4");
  await expect(patch.locator('[data-patch-kind="file"]')).toHaveCount(3);
  await expect(patch.locator('[data-patch-kind="metadata"]')).toHaveText("index aaaa..bbbb 100644");
  await expect.poll(() => patch.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  const diffContent = git.getByRole("region", { name: "Diff Content" });
  await diffContent.evaluate(region => { region.scrollTop = 900; });
  await expect.poll(() => diffContent.evaluate(region => region.scrollTop)).toBeGreaterThan(700);
  await expect(git.getByRole("heading", { name: /^Staged/ })).toBeInViewport();
  await expect(git.getByText("Index ↔ Working tree", { exact: true })).toBeInViewport();
  const wrap = git.getByRole("button", { name: "Wrap Lines" });
  await expect(wrap).toHaveAttribute("aria-pressed", "false");
  await wrap.click();
  await expect(wrap).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => patch.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await expect(sideReview.getByRole("button", { name: "Wrap Lines" })).toHaveAttribute("aria-pressed", "true");
  await sideReview.getByRole("button", { name: "Close Git Review" }).click();
  await editor.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => {
      (window as any).__gitClipboard = text;
    } } });
  });
  await git.getByRole("button", { name: "Copy Patch" }).click();
  await expect.poll(() => editor.evaluate(() => (window as any).__gitClipboard)).toBe(samplePatch("working"));
  await git.getByRole("heading", { name: /^Staged/ }).locator("..").getByRole("button", { name: /same\.c/ }).click();
  await expect(patch).toContainText("+to staged");
  await expect(wrap).toHaveAttribute("aria-pressed", "true");
  await git.getByRole("checkbox", { name: /Only this path/ }).uncheck();
  const checkSingleLineFile = async (row: Locator, fullPath: string, truncated = false) => {
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("title", fullPath);
    await expect.poll(() => row.evaluate(element => {
      const label = element.querySelector(".git-review-file-label")!;
      const [name, path] = [...label.children];
      const nameBox = name.getBoundingClientRect();
      const pathBox = path.getBoundingClientRect();
      const range = document.createRange();
      const oneLine = (child: Element) => {
        range.selectNodeContents(child);
        const [first, ...fragments] = [...range.getClientRects()];
        return first && fragments.every(fragment => fragment.top === first.top);
      };
      return {
        singleLine: oneLine(name) && oneLine(path) && pathBox.left >= nameBox.right &&
          Math.min(nameBox.bottom, pathBox.bottom) > Math.max(nameBox.top, pathBox.top),
        truncated: path.scrollWidth > path.clientWidth,
      };
    })).toEqual({ singleLine: true, truncated });
  };
  await checkSingleLineFile(git.getByRole("button", { name: `Modified: ${changedDoc.path}`, exact: true }), changedDoc.path);
  const filter = git.getByRole("searchbox", { name: "Filter files" });
  await filter.fill("UNTRACKED");
  await expect(git.getByRole("complementary", { name: "Changes" }).getByRole("button", { name: /same\.c/ })).toHaveCount(0);
  await git.getByRole("button", { name: /untracked\.txt/ }).click();
  await expect(git.getByRole("region", { name: "Untracked File Contents" })).toContainText("new on disk");
  await git.getByRole("button", { name: "Copy File Contents" }).click();
  await expect.poll(() => editor.evaluate(() => (window as any).__gitClipboard)).toBe("new on disk\n");
  await git.getByRole("button", { name: "History", exact: true }).click();
  const scope = git.getByRole("checkbox", { name: "File history" });
  await expect(scope).toBeChecked();
  await scope.hover();
  await expect(editor.getByRole("tooltip")).toContainText("Checked: Show commits that affected this file");
  await expect(editor.getByRole("tooltip")).toContainText("Unchecked: Show all commits");
  const historyCommand = git.getByRole("complementary", { name: "Commits" }).locator(".git-review-command code");
  await expect(historyCommand).toContainText("--follow");
  await scope.uncheck();
  await expect(historyCommand).not.toContainText("--follow");
  await scope.check();
  const details = git.getByRole("region", { name: "Commit Details" });
  await expect(details.getByRole("heading")).toHaveText(/^Commit in to/);
  await expect(patch).toContainText("+to commit");
  await expect(git.getByRole("group", { name: "Commit Files" })).toBeHidden();
  const commitId = details.getByRole("button", { name: "Copy Commit ID" });
  await expect(commitId).toHaveText("1111111");
  await editor.clock.install();
  const idWidth = (await commitId.boundingBox())?.width;
  await commitId.click();
  const copiedId = commitId.getByRole("status");
  await expect(copiedId).toHaveText("Copied");
  await expect(commitId.locator("code")).toBeHidden();
  expect((await commitId.boundingBox())?.width).toBe(idWidth);
  await expect(details.locator(".git-review-copy-feedback")).toHaveCount(0);
  expect(await copiedId.evaluate(element => {
    const style = getComputedStyle(element);
    const rgb = style.getPropertyValue("--git-moss").trim().slice(1).match(/../g)?.map(channel => parseInt(channel, 16));
    return style.color === `rgb(${rgb?.join(", ")})`;
  })).toBe(true);
  await expect.poll(() => editor.evaluate(() => (window as any).__gitClipboard)).toBe(before);
  await editor.clock.fastForward(1_050);
  await expect(copiedId).toHaveCount(0);
  await expect(commitId.locator("code")).toBeVisible();
  expect((await commitId.boundingBox())?.width).toBe(idWidth);
  const dragText = async (target: Locator, text: string) => {
    await target.scrollIntoViewIfNeeded();
    const points = await target.evaluate((element, length) => {
      const node = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode()!;
      const range = element.ownerDocument.createRange();
      range.setStart(node, 0);
      range.setEnd(node, length);
      const rect = range.getBoundingClientRect();
      return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
    }, text.length);
    await editor.mouse.move(points.left + .2, points.y);
    await editor.mouse.down();
    await editor.mouse.move(points.right - .2, points.y, { steps: 8 });
    await editor.mouse.up();
    await expect.poll(() => editor.evaluate(() => window.getSelection()?.toString())).toBe(text);
    await editor.evaluate(() => window.getSelection()?.removeAllRanges());
  };
  await dragText(details.getByRole("heading"), "Commit");
  await dragText(details.locator(".git-review-commit-byline"), "Test Author");
  await dragText(details.locator("time"), "2026-12-01");
  await dragText(commitId.locator("code"), "1111111");
  const previousCommit = git.getByRole("button", { name: /^Previous commit/ });
  await dragText(previousCommit.locator("small"), "2222222");
  await expect(previousCommit).toHaveAttribute("aria-pressed", "false");
  const commitCommand = details.getByRole("button", { name: "Git command", exact: true });
  const commandText = details.locator(".git-review-diff .git-review-command code");
  await commitCommand.click();
  await expect(commandText).toBeVisible();
  await expect(commandText).toContainText(before);
  await dragText(commandText, "git");
  await previousCommit.click();
  await expect(commitCommand).toHaveAttribute("aria-expanded", "true");
  await expect(wrap).toHaveAttribute("aria-pressed", "true");
  await expect(patch).toHaveAttribute("data-wrap", "true");
  await expect(commandText).toBeVisible();
  await expect(commandText).toContainText(after);
  await commitCommand.click();
  const branch = git.getByRole("combobox", { name: "Git Branch" });
  await branch.selectOption("topic");
  await expect(branch).toHaveValue("topic");
  const pages = git.getByRole("group", { name: "History Pages" });
  const pageNumber = pages.getByRole("status");
  const firstPage = pages.getByRole("button", { name: "First Page" });
  const previousPage = pages.getByRole("button", { name: "Previous Page" });
  const nextPage = pages.getByRole("button", { name: "Next Page" });
  const lastPage = pages.getByRole("button", { name: "Last Page" });
  const olderCommit = git.getByRole("button", { name: /^Older history page/ });
  await expect(pageNumber).toHaveText("1/…");
  await expect(firstPage).toBeDisabled();
  await expect(previousPage).toBeDisabled();
  await expect(lastPage).toBeDisabled();
  await nextPage.click();
  await expect(olderCommit).toBeVisible();
  await expect(details).toHaveCount(0);
  await expect(pageNumber).toHaveText("2/…");
  releaseTopicCount();
  await expect(pageNumber).toHaveText("2/4");
  await olderCommit.click();
  await expect(details.getByRole("heading")).toHaveText("Older history page");
  await expect(wrap).toHaveAttribute("aria-pressed", "true");
  await nextPage.click();
  await expect(pageNumber).toHaveText("3/4");
  const diffSource = pages.getByRole("button", { name: "Go to the selected commit on page 2" });
  await expect(diffSource).toHaveText("Diff 2");
  const metadataSize = await git.getByRole("region", { name: "Commit History" }).locator(".git-review-history-row small").first()
    .evaluate(element => getComputedStyle(element).fontSize);
  await expect(pageNumber).toHaveCSS("font-size", metadataSize);
  await expect(diffSource).toHaveCSS("font-size", metadataSize);
  await expect(details.getByRole("heading")).toHaveText("Older history page");
  await lastPage.click();
  await expect(pageNumber).toHaveText("4/4");
  await expect(nextPage).toBeDisabled();
  await expect(lastPage).toBeDisabled();
  await firstPage.click();
  await expect(pageNumber).toHaveText("1/4");
  await diffSource.click();
  await expect(pageNumber).toHaveText("2/4");
  await expect(olderCommit).toHaveAttribute("aria-pressed", "true");
  await expect(diffSource).toHaveCount(0);
  await expect(details.getByRole("heading")).toHaveText("Older history page");
  await previousPage.click();
  await expect(pageNumber).toHaveText("1/4");
  expect(topicCountReads).toBe(1);
  await git.getByText("Search Commits", { exact: true }).click();
  await git.getByRole("searchbox", { name: "Commit search" }).fill("Older history page");
  await git.getByRole("button", { name: "Search", exact: true }).click();
  await expect(git.getByRole("button", { name: /^Older history page result/ })).toBeVisible();
  await expect(details.getByRole("heading")).toHaveText("Older history page");
  await diffSource.click();
  await expect(pageNumber).toHaveText("2/4");
  await expect(olderCommit).toHaveAttribute("aria-pressed", "true");
  await git.getByRole("button", { name: "Refresh Git" }).click();
  await expect(details.getByRole("heading")).toHaveText(/^Commit in to/);
  await expect(branch).toHaveValue("topic");
  await expect(git.getByRole("button", { name: "Previous Page" })).toBeDisabled();
  const guideTab = editor.getByRole("tab", { name: "to/guide.md", exact: true });
  const alphaTab = editor.getByRole("tab", { name: "未保存 alpha.c", exact: true });
  await guideTab.click();
  await expect(git).toHaveCount(0);
  await expect(editor.getByRole("heading", { name: "First section" })).toBeVisible();
  const tabReview = editor.getByRole("button", { name: "Git Review", exact: true });
  await expect(tabReview).toHaveAttribute("aria-expanded", "false");
  await expect(editor.locator(".editor-status-bar:visible").getByRole("button", { name: "Git Review" })).toBeVisible();
  await checkStatusPlacement("块号/折叠", true);
  await displayWorkbenchPalette(editor, "light");
  await checkStatusPlacement("块号/折叠", true);
  await editor.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expect(editor.getByRole("button", { name: "点击设为只读", exact: true })).toBeVisible();
  await checkStatusPlacement("块号/折叠", true);
  await expect(tabReview).toHaveAttribute("data-tooltip-detail", /File: guide\.md/);
  await tabReview.hover();
  await expect(editor.getByRole("tooltip")).toContainText("HEAD: " + after);
  await tabReview.click();
  await expect(git.getByRole("button", { name: "History", exact: true })).toHaveAttribute("aria-pressed", "true");
  await git.getByRole("button", { name: "Changes", exact: true }).click();
  await expect(git.getByText("There are no changes for this path.")).toBeVisible();
  await targetTab.click();
  await expect(git).toBeVisible();
  await expect(branch).toHaveValue("topic");
  await guideTab.click();
  await expect(git.getByText("There are no changes for this path.")).toBeVisible();
  await git.getByRole("button", { name: "Close Git Review" }).click();
  await expect(editor.getByRole("heading", { name: "First section" })).toBeVisible();
  await targetTab.click();
  await expect(branch).toHaveValue("topic");
  await git.getByRole("navigation", { name: "Git Views" }).getByRole("button", { name: "Changes", exact: true }).click();
  await expect(filter).toHaveValue("UNTRACKED");
  await expect(git.getByRole("region", { name: "Untracked File Contents" })).toBeVisible();
  await git.getByRole("button", { name: "Close Git Review" }).click();
  await expect(editor.locator(".cm-content:visible")).toContainText("right");
  await tabReview.click();
  await expect(wrap).toHaveAttribute("aria-pressed", "true");
  await expect(patch).toHaveAttribute("data-wrap", "true");
  await git.getByRole("button", { name: "Close Git Review" }).click();
  await alphaTab.click();
  await expect(editor.locator(".cm-content:visible")).toContainText("int unsaved;");
  expect(await editor.evaluate(() => (window as any).__editorFixture.writes)).toEqual([]);

  await editor.getByRole("tab", { name: "to/guide.md", exact: true }).click();
  await expect(editor.getByRole("heading", { name: "First section" })).toBeVisible();
  await editor.getByRole("button", { name: "文档目录", exact: true }).click();
  const outline = editor.locator(".document-panel-dock .document-outline-list");
  await expect(outline).toBeVisible();
  const tree = editor.getByRole("complementary", { name: "文件树", exact: true });
  const treeButton = editor.getByRole("button", { name: "文件树", exact: true });
  await treeButton.click();
  await expect(tree).toBeVisible();
  const gitButton = editor.getByRole("button", { name: "Git Review", exact: true });
  for (const [palette, width] of [["light", 1280], ["yugen", 650]] as const) {
    await displayWorkbenchPalette(editor, palette);
    await gitButton.click();
    await expect(treeButton).toBeDisabled();
    await expect(editor.locator(".workbench-editor-body")).toHaveAttribute("inert", "");
    await expect(outline).toBeHidden();
    await expect(tree).toBeHidden();
    await expect(editor.getByRole("heading", { name: "First section" })).toBeHidden();
    await editor.setViewportSize({ width, height: 800 });
    await git.getByRole("button", { name: "History", exact: true }).click();
    await git.getByRole("button", { name: /^Commit in to/ }).click();
    if (width <= 700) {
      await expect(git.getByRole("complementary", { name: "Commits" })).toBeHidden();
      await git.getByRole("button", { name: "Back to Commits", exact: true }).click();
      const selected = git.getByRole("button", { name: /^Commit in to/ });
      await expect(selected).toBeFocused();
      await selected.click();
    }
    const picker = details.getByText("Changed Files", { exact: false });
    await picker.click();
    const files = git.getByRole("group", { name: "Commit Files" });
    const file = files.getByRole("button", { name: /oldoldold/ });
    await checkSingleLineFile(file, `${renamed.oldPath} → ${renamed.path}`, true);
    await file.click();
    await expect(patch).toContainText("+to commit");
    await diffContent.evaluate(region => { region.scrollTop = 950; });
    await expect.poll(() => diffContent.evaluate(region => region.scrollTop)).toBeGreaterThan(700);
    await expect(picker).toBeInViewport();
    await expect(git.getByText("Parent ↔ This commit", { exact: true })).toBeInViewport();
    const geometry = await git.evaluate(panel => {
      const viewport = panel.parentElement!;
      const inside = (outer: DOMRect, inner: DOMRect) => inner.left >= outer.left - 1 && inner.right <= outer.right + 1
        && inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
      const rows = (selector: string) => Array.from(panel.querySelectorAll(selector)).map(row => {
        const range = document.createRange();
        range.selectNodeContents(row);
        return { box: row.getBoundingClientRect(), text: Array.from(range.getClientRects()) };
      });
      const allRowsFit = (selector: string) => rows(selector).every(({ box, text }, index, values) =>
        text.every(rect => inside(box, rect)) && (index === 0 || values[index - 1].box.bottom <= box.top));
      const heading = panel.querySelector(".git-review-heading")!;
      const header = heading.getBoundingClientRect();
      const diffHeader = panel.querySelector(".git-review-view:not([hidden]) .git-review-diff > header")!;
      const labels = [...diffHeader.querySelectorAll(".git-review-diff-title > *")].map(element => element.getBoundingClientRect());
      const detailViewport = diffHeader.closest(".git-review-detail")!;
      const commitHeading = panel.querySelector(".git-review-commit-heading h2")!;
      const commitTitle = commitHeading.getBoundingClientRect();
      const commitMeta = panel.querySelector(".git-review-commit-meta")!.getBoundingClientRect();
      const fileRows = [...panel.querySelectorAll(".git-review-commit-files .git-review-row")];
      return {
        historyFits: allRowsFit(".git-review-history-row"),
        pathsFit: fileRows.every((row, index) => {
          const bounds = row.getBoundingClientRect();
          const labels = row.querySelector(".git-review-file-label")!.children;
          return [...labels].every(label => inside(bounds, label.getBoundingClientRect()))
            && (index === 0 || fileRows[index - 1].getBoundingClientRect().bottom <= bounds.top);
        }),
        actionsFit: [...heading.querySelectorAll("button")].every(button => inside(header, button.getBoundingClientRect())),
        diffActionsFit: [...diffHeader.querySelectorAll("button")].every(button => {
          const box = button.getBoundingClientRect(), bounds = diffHeader.getBoundingClientRect();
          return inside(bounds, box) && box.right <= detailViewport.getBoundingClientRect().right;
        }),
        detailFits: detailViewport.scrollWidth <= detailViewport.clientWidth + 1,
        diffLabelsInOneRow: labels.length === 3 && labels.every(label => label.bottom > labels[0].top && label.top < labels[0].bottom),
        compactDetails: diffHeader.getBoundingClientRect().height <= 36
          && parseFloat(getComputedStyle(commitHeading).fontSize) <= parseFloat(getComputedStyle(panel).fontSize),
        alignedCommitMeta: commitMeta.left >= commitTitle.right && Math.abs(commitMeta.top - commitTitle.top) < 6,
        headerOnTop: panel.contains(document.elementFromPoint(header.left + 5, header.top + 5)),
        noHorizontalOverflow: viewport.scrollWidth <= viewport.clientWidth + 1,
      };
    });
    expect(geometry).toEqual({ historyFits: true, pathsFit: true, actionsFit: true, diffActionsFit: true,
      detailFits: true, diffLabelsInOneRow: true, compactDetails: true, alignedCommitMeta: true, headerOnTop: true, noHorizontalOverflow: true });
    await files.getByRole("button", { name: "Modified: same.c", exact: true }).click();
    await expect.poll(() => diffContent.evaluate(region => region.scrollTop)).toBe(0);
    await picker.click();
    await editor.screenshot({ path: testInfo.outputPath(`git-review-${palette}.png`) });
    await editor.keyboard.press("Escape");
    await expect(git).toHaveCount(0);
    await expect(gitButton).toBeFocused();
    await editor.setViewportSize({ width: 1280, height: 800 });
    await expect(tree).toBeVisible();
    await expect(treeButton).toBeEnabled();
    await expect(outline).toBeVisible();
  }
  await previewGitItem(left.getByRole("option", { name: /same\.c/ }), left.getByRole("button", { name: "Git Review", exact: true }));
  await sideReview.getByRole("button", { name: "History", exact: true }).click();
  await splitter.dblclick();
  await expect(splitter).toHaveAttribute("aria-valuenow", "25");
  await splitter.dblclick();
  await expect(splitter).toHaveAttribute("aria-valuenow", "50");
  const newTab = editor.getByRole("tab", { name: /from\/same\.c|^same\.c$/ });
  await expect(newTab).toHaveCount(0);
  await sideReview.getByRole("button", { name: "Open Git Review in Editor" }).click();
  await expect.poll(() => request).toMatchObject({ location: { node: "from/same.c" }, directory: false, view: "history" });
  await editor.evaluate(() => (window as any).__editorEmit("workbench:git-open"));
  await expect(newTab).toHaveAttribute("aria-selected", "true");
  await expect(git.getByRole("heading", { name: /^Commit in from/ })).toBeVisible();
  await git.getByRole("button", { name: "Close Git Review" }).click();
  await expect(editor.locator(".cm-content:visible")).toContainText("left");
  await sideReview.getByRole("button", { name: "Close Git Review" }).click();
  await alphaTab.click();
  await expect(alphaTab).toHaveAttribute("aria-selected", "true");
  const originalTabs = await editor.getByRole("tab").count();
  const documentSessions = () => editor.evaluate(() => {
    const { state } = (window as any).__editorFixture;
    return { current: state.current, files: state.files.map((file: { id: string }) => file.id) };
  });
  const originalDocuments = await documentSessions();
  const oppositeReview = page.getByRole("region", { name: "Git Review", exact: true });
  const priorRequest = request;
  await browserGit.click();
  await expect(oppositeReview.getByText("to", { exact: true })).toBeVisible();
  await expect(browserGit).toHaveAttribute("aria-expanded", "true");
  await expect(left).toBeHidden();
  await expect(right).toBeVisible();
  expect((await oppositeReview.boundingBox())!.x).toBeLessThan((await right.boundingBox())!.x);
  expect(request).toBe(priorRequest);
  await browserGit.press("Enter");
  await expect(browserGit).toHaveAttribute("aria-expanded", "false");
  await expect(oppositeReview).toHaveCount(0);
  await expect(left.getByRole("listbox")).toBeVisible();
  const leftGit = left.getByRole("button", { name: "Git Review", exact: true });
  await leftGit.click();
  await expect(leftGit).toHaveAttribute("aria-expanded", "true");
  await expect(oppositeReview.getByText("from", { exact: true })).toBeVisible();
  await expect(right).toBeHidden();
  await expect(left).toBeVisible();
  expect((await oppositeReview.boundingBox())!.x).toBeGreaterThan((await left.boundingBox())!.x);
  expect(request).toBe(priorRequest);
  await expect(git).toHaveCount(0);
  await expect(oppositeReview.getByRole("button", { name: "Changes", exact: true })).toHaveAttribute("aria-pressed", "true");
  await oppositeReview.getByRole("button", { name: "Open Git Review in Editor" }).click();
  await expect.poll(() => request).toMatchObject({ location: { node: "from" }, directory: true, view: "changes" });
  await editor.evaluate(() => (window as any).__editorEmit("workbench:git-open"));
  const directoryTab = editor.getByRole("tab", { name: "Git: from", exact: true });
  await expect(directoryTab).toHaveAttribute("aria-selected", "true");
  await expect(directoryTab).toHaveAttribute("data-tooltip-detail", /HEAD: 2{40}/);
  await directoryTab.hover();
  await expect(editor.getByRole("tooltip")).toContainText("Directory path: /root/from");
  await expect(git.getByRole("button", { name: "Changes", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(editor.getByRole("tab")).toHaveCount(originalTabs + 1);
  await expect(alphaTab).toHaveAttribute("aria-selected", "false");
  await alphaTab.click();
  await expect(editor.locator(".cm-content:visible")).toContainText("int unsaved;");
  await directoryTab.click();
  await expect(git.getByRole("button", { name: "Changes", exact: true })).toHaveAttribute("aria-pressed", "true");
  await oppositeReview.getByRole("button", { name: "History", exact: true }).click();
  await oppositeReview.getByRole("button", { name: "Open Git Review in Editor" }).click();
  await expect.poll(() => request).toMatchObject({ location: { node: "from" }, directory: true, view: "history" });
  await editor.evaluate(() => (window as any).__editorEmit("workbench:git-open"));
  await expect(git.getByRole("button", { name: "History", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(editor.getByRole("tab")).toHaveCount(originalTabs + 1);
  await leftGit.click();
  await expect(leftGit).toHaveAttribute("aria-expanded", "false");
  await expect(oppositeReview).toHaveCount(0);
  await openGitItem(left.getByRole("option", { name: /^docs 文件夹/ }));
  await expect(right).toBeVisible();
  await expect(oppositeReview).toHaveCount(0);
  await expect.poll(() => request).toMatchObject({ location: { node: "from/docs" }, directory: true, view: "changes" });
  await editor.evaluate(() => (window as any).__editorEmit("workbench:git-open"));
  const nestedDirectoryTab = editor.getByRole("tab", { name: "Git: docs", exact: true });
  await expect(nestedDirectoryTab).toHaveAttribute("aria-selected", "true");
  await expect(git.getByRole("checkbox", { name: "Only this path" })).toBeChecked();
  await expect(editor.getByRole("tab")).toHaveCount(originalTabs + 2);
  expect(await documentSessions()).toEqual(originalDocuments);
  await directoryTab.click();
  await expect(git.getByRole("button", { name: "History", exact: true })).toHaveAttribute("aria-pressed", "true");
  await git.getByRole("button", { name: "Close Git Review" }).click();
  await expect(directoryTab).toHaveCount(0);
  await expect(editor.locator(".cm-content:visible")).toContainText("int unsaved;");
  await nestedDirectoryTab.click({ button: "right" });
  await editor.getByRole("menuitem", { name: "关闭此标签", exact: true }).click();
  await expect(nestedDirectoryTab).toHaveCount(0);
  await expect(alphaTab).toHaveAttribute("aria-selected", "true");
  rejectRequest = true;
  await editor.evaluate(() => (window as any).__editorEmit("workbench:git-open"));
  const alert = editor.getByRole("alert").filter({ hasText: "Could not receive the Git Review request" });
  await expect(alert).toBeVisible();
  await editor.getByRole("button", { name: "Dismiss Git Review error" }).click();
  await expect(alert).toHaveCount(0);
  await page.reload();
  await expect(right.getByRole("button", { name: "Git Review", exact: true })).toBeVisible();
  await previewGitItem(rightFile);
  const browserWrap = sideReview.getByRole("button", { name: "Wrap Lines" });
  await expect(browserWrap).toHaveAttribute("aria-pressed", "true");
  await browserWrap.click();
  await expect(browserWrap).toHaveAttribute("aria-pressed", "false");
  await browserGit.click();
  await previewGitItem(rightFile);
  await expect(browserWrap).toHaveAttribute("aria-pressed", "false");
  await browserGit.click();
  await (await settings()).getByRole("checkbox", { name: "Enable Git Review" }).uncheck();
  await expect(page.getByRole("button", { name: "Git Review", exact: true })).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Git Review", exact: true })).toHaveCount(0);
});

test("目录栏命令只刷新目标行，导航保持另一栏不变", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/sub": null, "to/other": null });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  await right.getByRole("option", { name: /^other/ }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__roadmapListings.filter((id: string) => id === "to").length)).toBeGreaterThan(1);
  await left.getByRole("option", { name: /^sub/ }).dblclick();
  await expect(left.locator(".file-browser-address")).toContainText("sub");
  await left.getByRole("button", { name: "后退目录", exact: true }).click();
  await expect(left.getByRole("option", { name: /^sub/ })).toBeVisible();
  await page.evaluate(() => {
    (window as any).__roadmapListings.length = 0;
    (window as any).__roadmapFiles["from/new"] = null;
  });
  await left.getByRole("button", { name: "目录工具", exact: true }).click();
  await page.getByRole("menuitem", { name: "刷新目录", exact: true }).click();
  await expect(left.getByRole("option", { name: /^new/ })).toBeVisible();
  await expect(right.getByRole("option", { name: /^other/ })).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => (window as any).__roadmapListings)).not.toContain("to");
});

test("目录栏命令随各自宽度收纳且不打断筛选", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/abc": null, "to/one": null });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  const back = (pane: typeof right) => pane.getByRole("button", { name: "后退目录", exact: true });
  await expect(back(right)).toBeVisible();
  await page.locator("[data-file-browser-splitter]").dblclick();
  await expect(back(right)).toHaveCount(0);
  await expect(back(left)).toBeVisible();
  await right.getByRole("button", { name: "目录工具", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "后退目录" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await right.getByRole("button", { name: "过滤名称" }).click();
  const filter = right.getByRole("searchbox", { name: "过滤文件名称" });
  await filter.fill("one");
  await page.setViewportSize({ width: 1420, height: 800 });
  await expect(filter).toBeFocused();
  await expect(filter).toHaveValue("one");
  await filter.press("Escape");
  await expect.poll(async () => right.locator(".file-browser-path").evaluate(row => row.scrollWidth - row.clientWidth)).toBeLessThanOrEqual(1);
  await page.locator("[data-file-browser-splitter]").dblclick();
  await expect(back(right)).toBeVisible();
});

test("目录栏命令在按钮、菜单和快捷键间同步树形状态并保持当前项", async ({ page }) => {
  await setupRoadmapFileBrowser(page, Object.fromEntries(Array.from({ length: 130 }, (_, i) =>
    ["from/Selection-" + String(i).padStart(3, "0") + ".txt", "text"])), "Linux x86_64");
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const list = left.locator(".file-browser-list");
  const tree = left.getByRole("button", { name: "树形视图", exact: true });
  await expect(tree).toBeEnabled();
  await list.evaluate(el => { el.scrollTop = 1000; });
  const item = list.locator('[data-node-id="from/Selection-040.txt"]');
  await item.click();
  const top = await list.evaluate(el => el.scrollTop);
  expect(top).toBeGreaterThan(0);
  // The normal startup sweep runs after the first listing, independently of view changes.
  await expect.poll(() => page.evaluate(() => (window as any).__roadmapListings.filter((id: string) => id === "from").length)).toBeGreaterThan(1);
  await page.evaluate(() => { (window as any).__roadmapListings.length = 0; });
  await tree.click();
  await expect(tree).toHaveAttribute("aria-pressed", "true");
  await expect(item).toHaveAttribute("aria-selected", "true");
  await expect(list).toHaveAttribute("role", "tree");
  expect(await list.evaluate(el => el.scrollTop)).toBe(top);
  await list.press("Control+F8");
  await expect(tree).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "View", exact: true }).click();
  const view = page.getByRole("menuitemcheckbox", { name: "Tree View", exact: true });
  await expect(view).toHaveAttribute("aria-checked", "false");
  await view.click();
  await expect(tree).toHaveAttribute("aria-pressed", "true");
  await expect(item).toHaveAttribute("aria-selected", "true");
  expect(await list.evaluate(el => el.scrollTop)).toBe(top);
  expect(await page.evaluate(() => (window as any).__roadmapListings)).not.toContain("from");
});

test("目录栏命令返回列表清除不可见子项且不选中父目录", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/nested": null, "from/nested/file.txt": "text" });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const tree = left.getByRole("button", { name: "树形视图", exact: true });
  await tree.click();
  await left.getByRole("button", { name: "展开 nested", exact: true }).click();
  await left.locator('[data-node-id="from/nested/file.txt"]').click();
  await tree.click();
  await expect(left.getByRole("listbox")).toBeVisible();
  await expect(left.locator('[data-node-id="from/nested"]')).toHaveAttribute("aria-selected", "false");
  await expect(page.getByRole("button", { name: "复制到另一栏", exact: true })).toBeDisabled();
});

test("目录栏命令隐藏项按标签同步，复制路径取当前目录而非文件", async ({ page }) => {
  await page.setViewportSize({ width: 1540, height: 800 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (value: string) => { (window as any).__folderPath = value; },
    } });
  });
  await setupRoadmapFileBrowser(page, { "from/sub": null, "from/sub/file.txt": "text" });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  const button = (pane: typeof right) => pane.getByRole("button", { name: "显示隐藏项", exact: true });
  await button(left).click();
  await expect(button(left)).toHaveAttribute("aria-pressed", "true");
  await expect(button(right)).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "View", exact: true }).click();
  const hidden = page.getByRole("menuitemcheckbox", { name: "显示隐藏项（当前栏）", exact: true });
  await expect(hidden).toHaveAttribute("aria-checked", "true");
  await hidden.click();
  await expect(button(left)).toHaveAttribute("aria-pressed", "false");
  await left.getByRole("option", { name: /^sub/ }).dblclick();
  await left.getByRole("option", { name: /file.txt/ }).click();
  await left.getByRole("button", { name: "目录工具", exact: true }).click();
  await page.getByRole("menuitem", { name: "复制当前目录路径" }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__folderPath)).toBe("/fixture/from/sub");
});

test("目录栏命令自定义共用排列，拖动、隐藏和重启后可恢复", async ({ page }) => {
  await page.setViewportSize({ width: 1760, height: 840 });
  await setupRoadmapFileBrowser(page, { "from/sub": null, "to/file.txt": "a" });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const right = page.getByRole("region", { name: "右侧目录", exact: true });
  const settings = page.getByRole("dialog", { name: "自定义目录工具栏" });
  const more = left.getByRole("button", { name: "目录工具", exact: true });
  await more.click({ button: "right" });
  await settings.getByRole("button", { name: "添加刷新目录" }).click();
  await settings.getByRole("button", { name: "添加路径历史" }).click();
  await settings.getByRole("button", { name: "隐藏前进目录" }).click();
  await settings.getByRole("button", { name: "刷新目录前的分隔线" }).click();
  await settings.getByRole("checkbox", { name: "始终在右侧显示过滤名称" }).uncheck();
  const grip = settings.getByRole("listitem").filter({ hasText: "树形视图" }).locator(".directory-tool-grip");
  const first = settings.getByRole("listitem").first();
  await grip.hover();
  await page.mouse.down();
  await first.hover({ position: { x: 8, y: 4 } });
  await page.mouse.up();
  await expect(first).toContainText("树形视图");
  await settings.getByRole("button", { name: "应用" }).click();
  for (const pane of [left, right]) {
    await expect(pane.locator("[data-directory-tool]").first()).toHaveAttribute("data-directory-tool", "tree");
    await expect(pane.getByRole("button", { name: "前进目录", exact: true })).toHaveCount(0);
    await expect(pane.getByRole("button", { name: "刷新目录", exact: true })).toHaveAttribute("data-divider", "true");
  }
  await page.reload();
  await expect(right.getByRole("button", { name: "刷新目录", exact: true })).toBeVisible();
  await left.getByRole("button", { name: "路径历史", exact: true }).click();
  await expect(page.getByRole("menu", { name: "路径历史", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await more.click();
  await page.getByRole("menuitem", { name: "过滤名称", exact: true }).click();
  const filter = left.getByRole("searchbox", { name: "过滤文件名称" });
  await expect(filter).toBeFocused();
  await filter.fill("sub");
  await filter.press("Enter");
  await expect(left.getByRole("button", { name: "过滤名称", exact: true })).toHaveAttribute("aria-pressed", "true");
  await more.click();
  await page.getByRole("menuitem", { name: "自定义目录工具栏" }).click();
  await settings.getByRole("button", { name: "恢复默认" }).click();
  await settings.getByRole("button", { name: "应用" }).click();
  await expect(right.getByRole("button", { name: "刷新目录", exact: true })).toHaveCount(0);
  await expect(left.getByRole("button", { name: "前进目录", exact: true })).toBeVisible();
});

for (const palette of ["light", "mono-aware"]) test(`目录栏命令设置在窄窗口可操作且保存失败保留原布局 ${palette}`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 680 });
  await setupRoadmapFileBrowser(page, { "from/sub": null });
  await displayWorkbenchPalette(page, palette);
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === "cross:directory-toolbar-v1") throw new Error("blocked");
      write.call(this, key, value);
    };
  });
  const pane = page.getByRole("region", { name: "左侧目录", exact: true });
  await pane.getByRole("button", { name: "目录工具", exact: true }).click();
  await page.getByRole("menuitem", { name: "自定义目录工具栏" }).click();
  const settings = page.getByRole("dialog", { name: "自定义目录工具栏" });
  await settings.getByRole("button", { name: "隐藏上级目录" }).click();
  await settings.getByRole("button", { name: "应用" }).click();
  await expect(settings.getByRole("alert")).toContainText("原布局已保留");
  expect(await settings.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await settings.getByRole("button", { name: "取消" }).click();
  await expect(pane.getByRole("button", { name: "上级目录", exact: true })).toBeVisible();
});

test("目录栏命令折叠所有目录时保留树形，取消分支读取并清理子项选择", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/a": null, "from/a/file": "a", "from/b": null, "from/b/late": "b" });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  await left.getByRole("button", { name: "树形视图", exact: true }).click();
  await left.getByRole("button", { name: "展开 a", exact: true }).click();
  await left.locator('[data-node-id="from/a/file"]').click();
  await page.evaluate(() => {
    const fixture = window as any, port = fixture.__TAURI_INTERNALS__, invoke = port.invoke;
    port.invoke = async (command: string, args: any) => {
      if (command === "local_files_list" && args.node === "from/b")
        await new Promise(resolve => { fixture.__releaseRead = resolve; });
      return invoke(command, args);
    };
  });
  await left.getByRole("button", { name: "展开 b", exact: true }).click();
  await page.waitForFunction(() => !!(window as any).__releaseRead);
  await left.getByRole("button", { name: "目录工具", exact: true }).click();
  await page.getByRole("menuitem", { name: "折叠所有目录", exact: true }).click();
  await page.evaluate(() => (window as any).__releaseRead());
  await expect.poll(() => page.evaluate(() => (window as any).__roadmapListings)).toContain("from/b");
  await expect(left.getByRole("treeitem")).toHaveCount(2);
  await expect(left.locator('[aria-expanded="true"][role="treeitem"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "复制到另一栏", exact: true })).toBeDisabled();
});

test("目录栏命令批量展开跳过不可读分支，停止后不接收迟到结果", async ({ page }) => {
  await setupRoadmapFileBrowser(page, {
    "from/a": null, "from/a/deep": null, "from/a/deep/file.txt": "a",
    "from/denied": null, "from/z": null, "from/z/ok.txt": "ok",
  });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const more = left.getByRole("button", { name: "目录工具", exact: true });
  const expand = page.getByRole("menuitem", { name: "展开所有目录", exact: true });
  await more.click();
  await expect(expand).toHaveCount(0);
  await page.keyboard.press("Escape");
  await left.getByRole("button", { name: "树形视图", exact: true }).click();
  await page.evaluate(() => {
    const fixture = window as any, port = fixture.__TAURI_INTERNALS__, invoke = port.invoke;
    let wait = true;
    port.invoke = async (command: string, args: any) => {
      if (command === "local_files_list") {
        if (args.node === "from/denied") throw new Error("permission denied");
        if (args.node === "from/a" && wait) {
          wait = false;
          await new Promise(resolve => { fixture.__releaseBatch = resolve; });
        }
      }
      return invoke(command, args);
    };
  });
  await more.click();
  await expand.click();
  await left.getByRole("button", { name: "停止展开", exact: true }).click();
  await page.evaluate(() => (window as any).__releaseBatch());
  await expect.poll(() => page.evaluate(() => (window as any).__roadmapListings)).toContain("from/a");
  await expect(left.getByRole("treeitem")).toHaveCount(3);
  expect(await page.evaluate(() => (window as any).__roadmapListings)).not.toContain("from/z");
  await more.click();
  await expand.click();
  await expect(left.locator('[data-node-id="from/a/deep/file.txt"]')).toBeVisible();
  await expect(left.locator('[data-node-id="from/z/ok.txt"]')).toBeVisible();
  await expect(left.getByText(/1 个目录无法读取/)).toBeVisible();
  await expect(left.locator('[data-node-id="from/denied"]')).toHaveAttribute("aria-expanded", "false");
});

for (const editor of [true, false]) {
  test(`Git 初始化仅确认后创建，空仓库保留 Changes · ${editor ? "Editor" : "Cross"}`, async ({ page, context }) => {
    const source = editor ? "from/src/a.c" : "to";
    const folder = editor ? "from/src" : "to";
    const target = editor ? "from" : "to";
    const option = (node: string) => ({ location: { rootId: "root", node }, path: `/fixture/${node}`, ignoreExists: node === "from/src" });
    const writes: unknown[] = [];
    let created = false;
    await context.exposeFunction("__workbenchGitFixture", (command, args) => {
      const node = args.location?.node;
      if (command === "workbench_git_repository") return created && (node === target || node.startsWith(target + "/"))
        ? { key: option(target).path, name: target, repoNode: target, scopePath: node.slice(target.length + 1), directory: node === target } : null;
      if (command === "workbench_git_init_options") {
        expect(node).toBe(source);
        return { targets: editor ? [option(folder), option(target)] : [option(folder)], existing: null };
      }
      if (command === "workbench_git_initialize") {
        writes.push(args);
        if (args.branch === "bad..ref") throw new Error("Enter a valid initial branch name.");
        created = true;
        return null;
      }
      if (args.query?.kind === "status") return { kind: "status", value: { branch: "test/start", head: null, ahead: 0, behind: 0, changes: [] } };
      if (command === "workbench_git_write") writes.push(command);
      return null;
    });
    await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
    if (editor) await setupIndependentEditor(page, { [source]: "original" }, source);
    else await setupRoadmapFileBrowser(page, { "from/other": "unchanged" });
    const owner = editor ? page : page.getByRole("region", { name: "右侧目录", exact: true });
    const setup = owner.getByRole("button", { name: "Initialize Git Repository" });
    await setup.click();
    const dialog = page.getByRole("dialog", { name: "Initialize Git Repository" });
    const branch = dialog.getByRole("textbox", { name: "Initial branch" });
    await expect(branch).toHaveValue("main");
    await expect(dialog.locator("code")).toContainText(option(folder).path);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(writes).toEqual([]);
    await setup.click();
    if (editor) {
      await expect(dialog.getByRole("checkbox")).toBeDisabled();
      await dialog.getByRole("combobox").selectOption("1");
    }
    await dialog.getByRole("checkbox").check();
    await branch.fill("bad..ref");
    const initialize = dialog.getByRole("button", { name: "Initialize", exact: true });
    await initialize.click();
    await expect(dialog.getByRole("alert")).toContainText("Enter a valid initial branch name.");
    await branch.fill("test/start");
    await expect(dialog.locator("code")).toContainText("init --template= -b test/start");
    await initialize.click();
    const review = page.getByRole("region", { name: "Git Review", exact: true });
    await expect(review).toContainText("No commits yet.");
    await expect(review.getByRole("button", { name: "Changes", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(owner.getByRole("button", { name: "Git Review", exact: true })).toContainText("test/start");
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual({ location: option(source).location, target: option(target).location, expectedPath: option(target).path, branch: "test/start", ignore: true });
    await review.getByRole("button", { name: "Close Git Review" }).click();
    await expect(owner.getByRole("button", { name: "Git Review", exact: true })).toContainText("test/start");
  });
}

test("Git 初始化重新检查上级授权，已有仓库仅提供打开操作", async ({ page, context }) => {
  let checks = 0, writes = 0;
  const existing = { location: { rootId: "destination", node: "" }, path: "/outer", ignoreExists: true };
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    if (command === "workbench_git_repository") return args.location.rootId === "destination"
      ? { key: "/outer", name: "outer", repoNode: "", scopePath: "", directory: true } : null;
    if (command === "workbench_git_init_options") return ++checks === 1
      ? { targets: [{ ...existing, path: "/outer/root", location: { rootId: "root", node: "" } }] }
      : { targets: [], existing };
    if (command === "workbench_git_initialize") writes++;
    if (args.query?.kind === "status") return { kind: "status", value: { branch: "main", head: null, changes: [] } };
    return null;
  });
  await page.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupIndependentEditor(page);
  await page.getByRole("button", { name: "Initialize Git Repository" }).click();
  await page.getByRole("button", { name: "Authorize Parent…" }).click();
  const dialog = page.getByRole("dialog", { name: "Git Repository" });
  await expect(dialog).toContainText("already in a Git working tree");
  await expect(dialog.getByRole("button", { name: "Initialize", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Open Git Review", exact: true }).click();
  await expect(page.getByRole("region", { name: "Git Review", exact: true })).toContainText("outer");
  expect(writes).toBe(0);
});

test("Git 检测错误和只读目录阻止初始化，跨窗口创建后重新查询", async ({ page, context }) => {
  let created = false;
  let attempts = 0;
  const location = { rootId: "root", node: "from" };
  await context.exposeFunction("__workbenchGitFixture", (command, args) => {
    const node = args.location?.node;
    if (command === "workbench_git_repository") {
      if (node === "to") throw new Error("Git is unavailable");
      return created ? { key: "/from", name: "from", repoNode: "from", scopePath: node.slice(5), directory: node === "from" } : null;
    }
    if (command === "workbench_git_init_options") return { targets: [{ location, path: "/from", ignoreExists: false }] };
    if (command === "workbench_git_initialize") { attempts++; created = true; return null; }
    if (args.query?.kind === "status") return { kind: "status", value: { branch: "main", head: null, changes: [] } };
    return null;
  });
  await context.addInitScript(() => localStorage.setItem("cross:git-review-enabled", "true"));
  await setupRoadmapFileBrowser(page, { "from/a.c": "original" });
  await page.getByRole("button", { name: "Git unavailable" }).click();
  const dialog = page.getByRole("dialog", { name: "Initialize Git Repository" });
  await expect(dialog.getByRole("alert")).toContainText("Git is unavailable");
  await expect(dialog.getByRole("button", { name: "Initialize", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  const editor = await context.newPage();
  await setupIndependentEditor(editor, { "from/a.c": "original" }, "from/a.c");
  await expect(editor.getByRole("button", { name: "Initialize Git Repository" })).toBeVisible();
  const setup = page.getByRole("button", { name: "Initialize Git Repository" });
  await page.evaluate(() => localStorage.setItem("nr:local-file-readonly-rules", JSON.stringify({ "root:from": true })));
  await setup.click();
  await expect(dialog.getByRole("alert")).toContainText("read-only");
  await expect(dialog.getByRole("button", { name: "Initialize", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.evaluate(() => localStorage.removeItem("nr:local-file-readonly-rules"));
  await setup.click();
  await dialog.getByRole("button", { name: "Initialize", exact: true }).click();
  await expect(editor.getByRole("button", { name: "Git Review", exact: true })).toContainText("main", { timeout: 3000 });
  expect(attempts).toBe(1);
});

test("Cross 原地改名点击空白、其它行和对侧时取消，保留目标点击", async ({ page }) => {
  await setupRoadmapFileBrowser(page, { "from/one.txt": "one", "from/two.txt": "two", "to/third.txt": "three" });
  const left = page.getByRole("region", { name: "左侧目录", exact: true });
  const list = left.getByRole("listbox", { name: "文件列表" });
  const input = left.getByRole("textbox", { name: "重命名", exact: true });
  const first = left.getByRole("option", { name: /^one\.txt/ });
  const second = left.getByRole("option", { name: /^two\.txt/ });
  await first.click();
  await list.press("F2");
  await expect(input).toBeFocused();
  await left.locator(".file-browser-pane-status").click();
  await expect(input).toHaveCount(0);
  await list.press("F2");
  await input.fill("discard.txt");
  await input.click();
  await expect(input).toHaveValue("discard.txt");
  await second.click();
  await expect(input).toHaveCount(0);
  await expect(second).toHaveAttribute("aria-selected", "true");
  await expect(first).toBeVisible();
  await list.press("F2");
  await input.fill("invalid:name");
  await input.press("Enter");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  const other = page.getByRole("option", { name: /^third\.txt/ });
  await other.click();
  await expect(other).toHaveAttribute("aria-selected", "true");
  await expect(input).toHaveCount(0);
  await expect(left.getByRole("alert")).toHaveCount(0);
  await expect(second).toBeVisible();
  expect(await page.evaluate(() => (window as any).__roadmapTransfers)).toEqual([]);
});

test("Editor 原地改名点击正文、工具按钮和另一文件时取消，不吞掉点击", async ({ page }) => {
  await setupIndependentEditor(page, { "docs/active.txt": "original", "docs/other.txt": "other" }, "docs/active.txt", {}, false, 50);
  await displayWorkbenchPalette(page, "yugen");
  await page.getByRole("button", { name: "文件树", exact: true }).click();
  const tree = page.getByRole("complementary", { name: "文件树", exact: true });
  const file = tree.getByRole("button", { name: "active.txt", exact: true });
  const input = tree.getByRole("textbox", { name: "重命名", exact: true });
  await file.press("F2");
  await expect(input).toHaveValue("active.txt");
  await page.locator(".cm-content:visible").click();
  await expect(input).toHaveCount(0);
  await file.press("F2");
  await input.fill("discard.txt");
  await page.getByRole("button", { name: "切换编辑文件", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "切换编辑文件" })).toBeVisible();
  await expect(input).toHaveCount(0);
  await page.getByRole("button", { name: "关闭切换编辑文件" }).click();
  await file.press("F2");
  await input.fill("discard.txt");
  await tree.getByRole("button", { name: "other.txt", exact: true }).click();
  await expect(input).toHaveCount(0);
  await expect(file).toBeVisible();
  await expect(page.locator(".cm-content:visible")).toHaveText("other");
  expect(await page.evaluate(() => Object.keys((window as any).__editorFixture.sources))).toEqual(["docs/active.txt", "docs/other.txt"]);
});
