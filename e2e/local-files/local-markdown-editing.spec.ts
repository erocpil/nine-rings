import { readingSample, verifyReadingEnd, verifySingleStructure, verifySegmentedStructure, verifyStructuredReading } from "../helpers/structured-reading";
import { deletionSource, structureSource, verifyStructureWriteback, projectionSource, updatedProjection, verifySourceProjection, verifyBlockDeletion, verifyMarkdownWriteback, writebackSource } from "../helpers/markdown-writeback";
import { captureBlockClipboard, expectBlockMenuCopy, expectCompactTable, expectCopiedStructure, expectListBlockCopy, expectNoStandaloneCopyButtons, structuredCopyMarkdown } from "../helpers/structured-block-copy";
import { readFile } from "node:fs/promises";
import { test, expect, type Locator } from "@playwright/test";
import { createBlankDocument, documentRailScrollbar, expectCompactCodeActions, measureDocumentRail } from "../helpers/document";
import { openWritableLocalDirectory, readFileRecoveryDrafts } from "../helpers/local-files";
import { expectSourceWhitespaceWrapping, replaceSource, selectSource, sourceInfo, wrappedSourceSample } from "../helpers/source-editor";
import { viewDocumentImage } from "../helpers/document-image";

test("磁盘标题在窄栏收起次要操作，源码和渲染均可打开", async ({ page }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "title.md": "# Section\n\n正文" }, "title.md");
  const show = workspace.getByRole("button", { name: "更多文件操作", exact: true });
  const copy = page.getByRole("button", { name: "另存为副本", exact: true });
  for (const mode of ["源码", "渲染"]) {
    await page.setViewportSize({ width: 1280, height: 820 });
    if (mode === "渲染") await workspace.getByRole("button", { name: "渲染", exact: true }).click();
    for (const [style, editable] of [["classic", false], ["mono-aware", true]] as const) {
      await page.evaluate(style => { document.documentElement.dataset.interfaceStyle = style; }, style);
      const unlock = workspace.getByRole("button", { name: /^(允许编辑|点击设为可编辑)$/ });
      const lock = workspace.getByRole("button", { name: /^(设为只读|点击设为只读)$/ });
      // The rendered title bar mounts after the source title bar is parked.
      await expect(unlock.or(lock)).toBeVisible();
      if (editable && await unlock.isVisible()) await unlock.click();
      if (!editable && await lock.isVisible()) await lock.click();
      await expect(editable ? lock : unlock).toBeVisible();
      await page.setViewportSize({ width: 1280, height: 820 });
      await expect(workspace.getByRole("button", { name: "另存为副本", exact: true })).toBeVisible();
      await expect(show).toBeHidden();
      await page.setViewportSize({ width: 650, height: 820 });
      await expect(show).toBeVisible();
      await expect(copy).toHaveCount(0);
      await show.evaluate(button => { button.closest<HTMLElement>(".document-title-bar")!.style.overflow = "hidden"; });
      const before = await show.boundingBox();
      await show.click();
      await expect(copy).toBeInViewport();
      await copy.click({ trial: true });
      expect(await show.boundingBox()).toEqual(before);
      await expect(page.getByRole("button", { name: "重新读取原文件", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(show).toBeFocused();
      await expect(copy).toHaveCount(0);
    }
  }
});

test("本地文件树可单独重试权限受限目录，其他分支仍可以打开", async ({ page }) => {
  await createBlankDocument(page);
  const { tree } = await openWritableLocalDirectory(page, { "current.md": "当前", "locked/recovered.md": "恢复", "readable/other.md": "正常" }, "current.md");
  await page.evaluate(() => {
    const branch = (window as any).__localWorkspaceFixture.root.children.get("locked");
    const list = branch.values.bind(branch);
    branch.values = async function* () { if (!branch.allowed) throw new Error("Operation not permitted (os error 1)"); yield* list(); };
  });
  await tree.getByRole("button", { name: "locked", exact: true }).click();
  const retry = tree.getByRole("button", { name: "重试读取目录", exact: true });
  await expect(retry).toBeEnabled();
  await expect(tree.getByText("无法读取目录。请检查该目录的访问权限后重试。", { exact: true })).toBeVisible();
  await tree.getByRole("button", { name: "readable", exact: true }).click();
  await expect(tree.getByRole("button", { name: "other.md", exact: true })).toBeVisible();
  await page.evaluate(() => { (window as any).__localWorkspaceFixture.root.children.get("locked").allowed = true; });
  await retry.click();
  await expect(tree.getByRole("button", { name: "recovered.md", exact: true })).toBeVisible();
  await expect(retry).toHaveCount(0);
});

test("九环磁盘 Markdown 在软换行时显示不可见字符，不增加横向滚动", async ({ page }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "wrap.md": wrappedSourceSample }, "wrap.md");
  await expectSourceWhitespaceWrapping(workspace.getByRole("textbox", { name: "Markdown 源码", exact: true }));
});

test("磁盘书签多处源码修改后跳转到原内容并保存新位置", async ({ page }) => {
  const before = "first\n\nbefore\n\ntarget bookmark\n\nafter\n\nlast\n";
  const after = "new first\n\ninserted\n\nbefore\n\ntarget bookmark\n\nafter\n\nnew last\n";
  await createBlankDocument(page);
  const { tree, workspace: viewer } = await openWritableLocalDirectory(page, { "anchors.md": before }, "anchors.md");
  const area = viewer.locator(".cm-content");
  await selectSource(area, before.indexOf("target bookmark"));
  await viewer.getByRole("button", { name: "书签", exact: true }).click();
  await viewer.getByRole("button", { name: "添加或移除当前行书签", exact: true }).click();
  const bookmark = viewer.locator(".document-bookmark-jump").filter({ hasText: "target bookmark" });
  await expect(bookmark).toBeVisible();
  const checkJump = async (source: string) => {
    await bookmark.click();
    await expect.poll(async () => (await sourceInfo(area)).selectionStart).toBe(source.indexOf("target bookmark"));
  };
  await replaceSource(area, after);
  await checkJump(after);
  await area.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await sourceInfo(area)).value).toBe(before);
  await checkJump(before);
  await area.focus();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(async () => (await sourceInfo(area)).value).toBe(after);
  await viewer.getByRole("button", { name: "渲染", exact: true }).click();
  const body = viewer.getByLabel("Markdown 渲染", { exact: true }).locator(".ProseMirror");
  await expect(body.getByText("target bookmark", { exact: true })).toBeVisible();
  await body.evaluate(element => {
    const editor = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
    editor.commands.insertContentAt(0, { type: "paragraph", content: [{ type: "text", text: "rendered insertion" }] });
  });
  await viewer.getByRole("button", { name: "显示源码", exact: true }).click();
  await expect(area).toContainText("rendered insertion");
  const renderedSource = (await sourceInfo(area)).value;
  if (!(await bookmark.isVisible())) await viewer.getByRole("button", { name: "书签", exact: true }).click();
  await checkJump(renderedSource);
  await expect.poll(() => page.evaluate(() => {
    const key = Object.keys(localStorage).find(key => key.startsWith("nr:local-file-bookmarks:") && key.endsWith(":anchors.md"));
    return key && JSON.parse(localStorage.getItem(key)!)[0]?.offset;
  })).toBe(renderedSource.indexOf("target bookmark"));

  await viewer.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__localWorkspaceFixture.nodes.get("anchors.md").read())).toBe(renderedSource);
  await tree.getByRole("button", { name: "关闭文件 anchors.md", exact: true }).click();
  await expect(viewer).toBeHidden();
  // Simulate an existing record from before bookmarks had stable IDs.
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find(key => key.startsWith("nr:local-file-bookmarks:") && key.endsWith(":anchors.md"))!;
    const [{ offset, line, label }] = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify([{ offset, line, label }]));
  });
  await tree.getByRole("button", { name: "anchors.md", exact: true }).click();
  await expect(area).toContainText("rendered insertion");
  if (!(await bookmark.isVisible())) await viewer.getByRole("button", { name: "书签", exact: true }).click();
  await checkJump(renderedSource);
});

test("磁盘书签写入失败时保留编辑区，存储恢复后保存现有书签", async ({ page }) => {
  await createBlankDocument(page);
  const raw = "First bookmark\n\nSecond bookmark\n";
  const { workspace } = await openWritableLocalDirectory(page, { "anchors.md": raw }, "anchors.md");
  const area = workspace.locator(".cm-content");
  await selectSource(area, 0);
  await workspace.getByRole("button", { name: "书签", exact: true }).click();
  const restoreStorage = await page.evaluateHandle(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key.startsWith("nr:local-file-bookmarks:")) throw new DOMException("storage full", "QuotaExceededError");
      return setItem.call(this, key, value);
    };
    return () => { Storage.prototype.setItem = setItem; };
  });
  const add = workspace.getByRole("button", { name: "添加或移除当前行书签", exact: true });
  const warning = workspace.getByText("书签未能保存到本机，请检查存储空间或权限。", { exact: true });
  await add.click();
  await expect(warning).toBeVisible();
  await expect(area).toBeEditable();
  await expect(workspace.locator(".document-bookmark-jump")).toHaveText(/First bookmark/);
  await restoreStorage.evaluate(restore => restore());
  await restoreStorage.dispose();
  await selectSource(area, raw.indexOf("Second bookmark"));
  await add.click();
  await expect(warning).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => {
    const key = Object.keys(localStorage).find(key => key.startsWith("nr:local-file-bookmarks:") && key.endsWith(":anchors.md"));
    return JSON.parse(key ? localStorage.getItem(key) ?? "[]" : "[]").map((item: { label: string }) => item.label);
  })).toEqual(["First bookmark", "Second bookmark"]);
  await expect.poll(async () => (await sourceInfo(area)).value).toBe(raw);
});

const original = "#   原始标题\n\n正文 *斜体* 与 [链接](other.md)\n\n![本地图片](pic.svg)\n";

test("磁盘 Markdown 表格后补反引号并输入空格，只留下行内代码与普通空格", async ({ page }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "code.md": "| Header |\n| --- |\n| sample |\n| x |\n" }, "code.md");
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  const body = workspace.locator(".ProseMirror:visible");
  const cell = body.locator("td p").first();
  const placeCaret = (target: Locator, atEnd: boolean) => target.evaluate((element, end) => {
    const root = element.closest(".ProseMirror") as HTMLElement & { editor: import("@tiptap/core").Editor };
    const { view, commands } = root.editor;
    commands.setTextSelection(view.posAtDOM(element, end ? element.childNodes.length : 0));
    view.focus();
  }, atEnd);
  await placeCaret(cell, true);
  await page.keyboard.insertText("`");
  await placeCaret(cell, false);
  await page.keyboard.insertText("`");
  await expect(cell).toHaveText("`sample`");
  await placeCaret(cell, true);
  await page.keyboard.insertText(" ");
  await expect(cell.locator("code")).toHaveText("sample");
  await page.keyboard.insertText("next");
  await expect(cell).toHaveText("sample next");
  await expect(cell.locator("code")).toHaveText("sample");
  const nextCell = body.locator("td p").last();
  await placeCaret(nextCell, true);
  await page.keyboard.insertText("`x");
  await page.keyboard.insertText("`");
  await expect(nextCell).toHaveText("xx");
  await expect(nextCell.locator("code")).toHaveText("x");
  await workspace.getByRole("button", { name: "显示源码", exact: true }).click();
  await expect.poll(async () => (await sourceInfo(workspace.locator(".cm-content"))).value).toContain("| `sample` next |");
});

for (const style of ["classic", "calm", "paper"]) test(`磁盘 Markdown 状态栏折叠按钮留在工作区右边界内 ${style}`, async ({ page }) => {
  await page.addInitScript(style => localStorage.setItem("nine_rings_config", JSON.stringify({ interface_style: style })), style);
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "status.md": "# Heading\n\nFirst paragraph\n" }, "status.md");
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  const settings = workspace.getByRole("button", { name: "块号/折叠", exact: true });
  for (const width of [1280, 900, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 900) {
      await workspace.getByRole("button", { name: "文档目录", exact: true }).click();
      await expect(workspace.locator(".note-editor.document-panels-pinned .document-panel-dock")).toBeVisible();
    }
    for (const readonly of [false, true]) {
      if (readonly) await workspace.getByRole("button", { name: "点击设为只读", exact: true }).click();
      await expect(settings).toBeVisible();
      const measure = () => settings.evaluate(element => {
        const bar = element.closest<HTMLElement>(".editor-status-bar")!;
        // The typography preset may center a narrower text column inside the chrome.
        const scroll = bar.closest(".note-editor")!.querySelector(".note-editor-scroll")!;
        const edge = Math.min(bar.getBoundingClientRect().right, scroll.getBoundingClientRect().right)
          - parseFloat(getComputedStyle(bar).paddingRight);
        return element.getBoundingClientRect().right - edge;
      });
      await expect.poll(measure, { message: `width=${width} readonly=${readonly}` }).toBeLessThanOrEqual(1);
      if (readonly) await workspace.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
    }
  }
});

for (const kind of ["table", "code"] as const) test(`九环磁盘长 Markdown 单个大型块按行分段和源码 ${kind}`, async ({ page }) => {
  const raw = readingSample(kind, 1, 1200);
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "long.md": raw }, "long.md");
  await workspace.getByRole("button", { name: "设为只读", exact: true }).click();
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  await verifySegmentedStructure(workspace, kind);
  await workspace.getByRole("button", { name: "显示源码", exact: true }).click();
  expect((await sourceInfo(workspace.locator(".cm-content"))).value).toBe(raw);
});

for (const kind of ["table", "code"] as const) test(`九环磁盘长 Markdown 单个结构块保留全部行和源码 ${kind}`, async ({ page }) => {
  const raw = readingSample(kind, 1, 432);
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "long.md": raw }, "long.md");
  await workspace.getByRole("button", { name: "设为只读", exact: true }).click();
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  await verifySingleStructure(workspace, kind);
  await workspace.getByRole("button", { name: "显示源码", exact: true }).click();
  expect((await sourceInfo(workspace.locator(".cm-content"))).value).toBe(raw);
});

for (const kind of ["table", "code"] as const) test(`九环磁盘长 Markdown 多个结构块按需挂载、折叠并复制全文 ${kind}`, async ({ page }) => {
  const raw = readingSample(kind, 12, 36);
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "long.md": raw }, "long.md");
  await workspace.getByRole("button", { name: "设为只读", exact: true }).click();
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  await verifyStructuredReading(workspace, kind);
  await workspace.getByRole("button", { name: "显示源码", exact: true }).click();
  expect((await sourceInfo(workspace.locator(".cm-content"))).value).toBe(raw);
});

test("九环磁盘长 Markdown 局部只读保留图片、章节跳转和完整渲染回退", async ({ page }, testInfo) => {
  const raw = ["# Long document", "![figure](figure.svg)", "[Jump to end](#last-section)",
    ...Array.from({ length: 430 }, (_, index) => `Reading paragraph ${index}`),
    "## Last section", "Last content"].join("\n\n");
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, {
    "long.md": raw,
    "figure.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="20"><rect width="24" height="20"/></svg>',
  }, "long.md");
  await workspace.getByRole("button", { name: "设为只读", exact: true }).click();
  const entered = await page.evaluate(() => performance.now());
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  const virtual = workspace.locator(".vr-body");
  await expect(virtual.getByRole("heading", { name: /Long document/ })).toBeVisible();
  const ready = await page.evaluate(() => performance.now());
  const mounted = await virtual.locator("[data-reading-row]").count();
  expect(mounted).toBeLessThan(45);
  await expect(virtual.getByRole("img", { name: "figure" })).toBeVisible();
  const imageViewer = await viewDocumentImage(page, virtual.getByRole("img", { name: "figure" }), 24);
  await page.keyboard.press("Escape");
  await expect(imageViewer).toHaveCount(0);
  await expect(virtual.getByText("Reading paragraph 200", { exact: true })).toHaveCount(0);
  await verifyReadingEnd(workspace, "Last content");
  const htmlDownload = page.waitForEvent("download");
  await workspace.getByRole("button", { name: "导出 HTML", exact: true }).click();
  const html = await readFile((await (await htmlDownload).path())!, "utf8");
  expect(html.match(/>Reading paragraph \d+</g)).toHaveLength(430);
  expect(html).toContain(">Last content<");
  await expect(virtual).toBeVisible();
  await workspace.locator(".vr-actions").getByRole("button", { name: "搜索", exact: true }).click();
  await workspace.getByLabel("搜索正文").fill("Reading paragraph 200");
  await expect(virtual.locator("mark")).toHaveText("Reading paragraph 200");
  await expect(virtual.locator("mark")).toBeInViewport();
  await workspace.getByLabel("关闭阅读面板").click();
  await workspace.locator(".vr-actions").getByRole("button", { name: "顶端", exact: true }).click();
  await virtual.getByRole("link", { name: "Jump to end" }).click();
  await expect(virtual.getByRole("heading", { name: /Last section/ })).toBeInViewport();
  const completeStart = await page.evaluate(() => performance.now());
  await workspace.getByRole("button", { name: "完整渲染", exact: true }).click();
  const full = workspace.locator(".ProseMirror");
  await expect(full.getByRole("heading", { name: /Last section/ })).toBeInViewport();
  const fullMounted = await full.locator(":scope > *").count();
  expect(fullMounted).toBeGreaterThan(400);
  await testInfo.attach("render-measurements", {
    contentType: "application/json",
    body: JSON.stringify({ mounted, fullMounted, virtualMs: ready - entered, fullFallbackMs: (await page.evaluate(() => performance.now())) - completeStart }),
  });
  await workspace.getByRole("button", { name: "显示源码", exact: true }).click();
  expect((await sourceInfo(workspace.locator(".cm-content"))).value).toBe(raw);
});

test("磁盘 Markdown 检测到外部变化后等待确认，载入反馈自动消失", async ({ page }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "external.md": "# Original\n\nOriginal paragraph\n" }, "external.md");
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  const body = workspace.locator(".ProseMirror:visible");
  await expect(body).toContainText("Original paragraph");
  const outline = workspace.getByRole("button", { name: "文档目录", exact: true });
  if (await outline.getAttribute("data-pinned") !== "true") await outline.click();
  const dock = workspace.getByRole("complementary", { name: "固定阅读面板" });
  await expect(dock).toBeVisible();
  await page.evaluate(() => (window as any).__localWorkspaceFixture.nodes.get("external.md").setText("# External revision\n\nParagraph changed on disk\n"));
  const load = page.getByRole("button", { name: "载入磁盘版本", exact: true });
  await expect(load).toBeVisible();
  const notice = workspace.getByRole("region", { name: "磁盘文件变更", exact: true });
  for (const [style, side] of [["classic", "right"], ["calm", "left"]] as const) {
    await page.evaluate(async value => (await import("/src/lib/workspace-layout.ts")).saveWorkspaceLayout({ panelsSide: value }), side);
    await expect(dock).toHaveClass(new RegExp(`dock-${side}`));
    await page.evaluate(value => { document.documentElement.dataset.interfaceStyle = value; }, style);
    await expect(notice).toHaveCSS("background-color", "rgb(38, 54, 77)");
    await expect.poll(() => notice.evaluate(element => {
      const header = element.closest(".local-file-view")!.querySelector(".document-render-header")!;
      return element.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
    })).toBeGreaterThanOrEqual(0);
    await expect.poll(async () => (await dock.boundingBox())!.y - (await notice.boundingBox())!.y - (await notice.boundingBox())!.height).toBeGreaterThanOrEqual(-1);
    await load.click({ trial: true });
  }
  await page.setViewportSize({ width: 420, height: 820 });
  await expect.poll(() => notice.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await expect(load).toBeVisible();
  await expect(page.getByRole("dialog", { name: "磁盘文件保存冲突" })).toHaveCount(0);
  await expect(body).toContainText("Original paragraph");
  await load.click();
  await expect(body).toContainText("Paragraph changed on disk");
  const feedback = page.getByText("磁盘文件已重新载入。", { exact: true });
  await expect(feedback).toBeVisible();
  await expect(feedback).toBeHidden({ timeout: 5000 });
});

test("磁盘源码恢复焦点时发现同长度外部修改并保留未保存编辑", async ({ page }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "external.md": "# Original\n\nDisk version 1\n" }, "external.md");
  const area = workspace.locator(".cm-content:visible");
  await replaceSource(area, "# Original\n\nUnsaved draft\n");
  await page.evaluate(() => {
    (window as any).__localWorkspaceFixture.nodes.get("external.md").setText("# Original\n\nDisk version 2\n", true);
    window.dispatchEvent(new Event("focus"));
  });
  await page.getByRole("button", { name: "比较磁盘版本", exact: true }).click({ timeout: 2500 });
  const conflict = page.getByRole("dialog", { name: "磁盘版本比较" });
  await expect(conflict).toContainText("Disk version 2", { timeout: 2500 });
  await expect(conflict).toContainText("Unsaved draft");
  await expect(area).toContainText("Unsaved draft");
  expect(await page.evaluate(() => (window as any).__localWorkspaceFixture.nodes.get("external.md").read())).toContain("Disk version 2");
});

test("九环后台磁盘标签合并通知并仅载入选中的干净版本", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await createBlankDocument(page);
  const { tree, workspace } = await openWritableLocalDirectory(page, { "first.txt": "first original", "second.txt": "second original" }, "first.txt");
  const source = workspace.locator(".cm-content:visible");
  await replaceSource(source, "first local draft");
  await tree.getByRole("button", { name: "second.txt", exact: true }).click();
  await expect(source).toContainText("second original");
  await page.getByRole("button", { name: "专注模式", exact: true }).click();
  const first = page.getByRole("tab", { name: "first.txt", exact: true });
  const second = page.getByRole("tab", { name: "second.txt", exact: true });
  await expect(second).toHaveAttribute("aria-selected", "true");
  const unchanged = await second.evaluate(element => getComputedStyle(element).backgroundColor);
  await page.evaluate(() => {
    const files = (window as any).__localWorkspaceFixture.nodes;
    files.get("first.txt").setText("first disk edit");
    files.get("second.txt").setText("second disk edit");
    window.dispatchEvent(new Event("focus"));
  });
  await page.getByRole("button", { name: "查看变更（2）", exact: true }).click({ timeout: 12_000 });
  await expect(first).toHaveCSS("background-color", "rgb(245, 216, 159)");
  await expect(second).toHaveCSS("background-color", "rgb(245, 216, 159)");
  const list = page.getByRole("dialog", { name: "磁盘文件变更" });
  await expect(list.getByRole("checkbox", { name: /first.txt/ })).toBeDisabled();
  await expect(list.getByRole("checkbox", { name: /second.txt/ })).toBeChecked();
  await list.getByRole("button", { name: "载入所选磁盘版本（1）", exact: true }).click();
  await expect(source).toContainText("second disk edit");
  await expect(second).toHaveCSS("background-color", unchanged);
  await expect(list.getByRole("checkbox", { name: /first.txt/ })).toBeVisible();
  await list.getByRole("button", { name: "稍后", exact: true }).click();
  await expect(page.getByRole("button", { name: "磁盘变更（1）" })).toBeVisible();
  await expect(first).toHaveCSS("background-color", "rgb(245, 216, 159)");
  await first.click();
  await expect(source).toContainText("first local draft");
});

test("浏览器磁盘保存遇到空间不足时取消写入流，保留草稿并可重试", async ({ page }) => {
  const original = "# Version\n\nOn disk\n";
  const draft = "# Version\n\nUnsaved draft\n";
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "space.md": original }, "space.md");
  const area = workspace.locator(".cm-content:visible");
  await replaceSource(area, draft);
  await selectSource(area, draft.indexOf("Unsaved"));
  const selection = await sourceInfo(area);
  const drafts = () => readFileRecoveryDrafts(page, "nine-rings-local-file-recovery");
  await expect.poll(drafts).toEqual([expect.objectContaining({ source: draft, baseSource: original })]);
  await page.evaluate(() => {
    const node = (window as any).__localWorkspaceFixture.nodes.get("space.md");
    const create = node.createWritable.bind(node);
    node.aborts = 0;
    node.createWritable = async () => {
      const writer = await create();
      node.createWritable = create;
      return {
        ...writer,
        write: async (text: string) => {
          await writer.write(text.slice(0, 3));
          throw new DOMException("save disk full fixture", "QuotaExceededError");
        },
        abort: async () => { node.aborts++; await writer.abort(); },
      };
    };
  });
  const readFixture = () => page.evaluate(() => {
    const node = (window as any).__localWorkspaceFixture.nodes.get("space.md");
    return { content: node.read(), writes: node.writes, aborts: node.aborts };
  });
  const save = workspace.getByRole("button", { name: "保存文件", exact: true });
  await save.click();
  await expect(workspace.getByText(/save disk full fixture/)).toBeVisible();
  expect(await readFixture()).toEqual({ content: original, writes: 0, aborts: 1 });
  await expect.poll(drafts).toEqual([expect.objectContaining({ source: draft, baseSource: original })]);
  expect(await sourceInfo(area)).toMatchObject({
    value: draft, selectionStart: selection.selectionStart, selectionEnd: selection.selectionEnd,
  });
  await save.click();
  await expect.poll(readFixture).toEqual({ content: draft, writes: 1, aborts: 1 });
  await expect.poll(drafts).toEqual([]);
});

test("浏览器磁盘保存暂存期间的外部写入会取消已打开的写入流", async ({ page }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "race.md": "# Version\n\nOriginal\n" }, "race.md");
  const area = workspace.locator(".cm-content:visible");
  await replaceSource(area, "# Version\n\nIn editor\n");
  await page.evaluate(() => {
    const node = (window as any).__localWorkspaceFixture.nodes.get("race.md");
    const create = node.createWritable.bind(node);
    node.aborts = 0;
    node.createWritable = async () => {
      const writer = await create();
      return {
        ...writer,
        write: async (text: string) => { await writer.write(text); node.setText("# Version\n\nFrom disk\n"); },
        abort: async () => { node.aborts++; await writer.abort(); },
      };
    };
  });
  await workspace.getByRole("button", { name: "保存文件", exact: true }).click();
  const saveConflict = page.getByRole("dialog", { name: "磁盘文件保存冲突" });
  await expect(saveConflict.getByRole("alert")).toContainText("这次保存已暂停");
  await saveConflict.getByRole("button", { name: "查看差异", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "磁盘版本比较" })).toContainText("From disk");
  await expect(area).toContainText("In editor");
  expect(await page.evaluate(() => {
    const node = (window as any).__localWorkspaceFixture.nodes.get("race.md");
    return { content: node.read(), writes: node.writes, aborts: node.aborts };
  })).toEqual({ content: "# Version\n\nFrom disk\n", writes: 0, aborts: 1 });
});

test("桌面磁盘 Markdown 正文和三条横线共用阅读宽度", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.addInitScript(() => localStorage.setItem("nine_rings_config", JSON.stringify({ interface_style: "nine-rings", workspace_layout: "exhibition", interface_content_width: 740 })));
  await createBlankDocument(page);
  const scrollbars = await documentRailScrollbar(page);
  await scrollbars.set(true);
  const { workspace } = await openWritableLocalDirectory(page, { "rail.md": "# Heading\n\nParagraph\n" }, "rail.md");
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  const editor = workspace.locator(".note-editor");
  const alignment = async (source: boolean, label: string) => {
    await expect.poll(async () => {
      const { maxDifference, title, toolbar, status, scrollbar } = await measureDocumentRail(workspace, source);
      return title && toolbar && status && (!scrollbars.customWidth || scrollbar === 12) ? maxDifference : Infinity;
    }, { message: label }).toBeLessThan(1);
  };
  await expect(page.locator(".app")).toHaveClass(/app-desktop-workspace/);
  await expect.poll(async () => {
    const applied = await editor.evaluate(element => getComputedStyle(element).getPropertyValue("--editor-scrollbar-width"));
    return applied === `${(await measureDocumentRail(workspace, false)).scrollbar}px`;
  }).toBe(true);
  for (const style of ["nine-rings", "classic", "calm", "calm-compact", "paper", "minimal", "mono-aware", "yugen", "wabi-sabi"]) {
    await page.evaluate(value => { document.documentElement.dataset.interfaceStyle = value; }, style);
    await alignment(false, style);
  }
  const rendered = await measureDocumentRail(workspace, false);
  expect(rendered.width).toBeLessThan(900);
  await workspace.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await alignment(false, "readonly rendered");
  await workspace.getByRole("button", { name: "显示源码", exact: true }).click();
  await alignment(true, "readonly source");
  expect((await measureDocumentRail(workspace, true)).width).toBeCloseTo(rendered.width, 0);
  await workspace.getByRole("button", { name: "允许编辑", exact: true }).click();
  await alignment(true, "editable source");
});

test("固定右侧目录时 Markdown 格式提示关闭按钮仍可见可点", async ({ page }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, {
    "notice.md": "#   原始标题\n\n正文 *斜体*\n",
  }, "notice.md");
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  const outline = workspace.getByRole("button", { name: "文档目录", exact: true });
  if (await outline.getAttribute("data-pinned") !== "true") await outline.click();
  await page.evaluate(async () => {
    const { saveWorkspaceLayout } = await import("/src/lib/workspace-layout.ts");
    saveWorkspaceLayout({ panelsSide: "right", panelWidth: 320 });
  });
  const notice = workspace.locator(".local-files-message[data-document-dock-chrome]");
  const dismiss = workspace.getByRole("button", { name: "关闭 Markdown 格式提示", exact: true });
  const dock = workspace.getByRole("complementary", { name: "固定阅读面板" });
  await expect(notice).toContainText("渲染编辑可能调整 Markdown 格式。");
  await expect(dismiss).toBeVisible();
  await expect(dock).toHaveClass(/dock-right/);
  await expect.poll(async () => {
    const noticeBox = (await notice.boundingBox())!;
    const dismissBox = (await dismiss.boundingBox())!;
    const dockBox = (await dock.boundingBox())!;
    // Full-width chrome sits above the dock, so the close control stays clear of it.
    return noticeBox.y + noticeBox.height <= dockBox.y + 1
      && dismissBox.y + dismissBox.height <= dockBox.y + 1;
  }).toBe(true);
  await dismiss.click();
  await expect(notice).toHaveCount(0);
});

test("磁盘 Markdown 共用渲染编辑器，原文往返、撤销、立即保存、相对资源与只读门禁", async ({ page }) => {
  await createBlankDocument(page);
  const source = original + "\n```js\nconst answer = 42;\n```\n";
  const { workspace } = await openWritableLocalDirectory(page, { "note.md": source, "pic.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="20" height="10" fill="red"/></svg>' }, "note.md");
  const disk = () => page.evaluate(() => (window as any).__localWorkspaceFixture.nodes.get("note.md").read() as string);
  const writes = () => page.evaluate(() => (window as any).__localWorkspaceFixture.nodes.get("note.md").writes as number);
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  const editor = workspace.locator(".ProseMirror:visible");
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(workspace.getByText("渲染编辑可能调整 Markdown 格式。", { exact: false })).toBeVisible();
  await workspace.getByRole("button", { name: "关闭 Markdown 格式提示" }).click();
  await expect(workspace.getByText("渲染编辑可能调整 Markdown 格式。", { exact: false })).toHaveCount(0);
  await expectCompactCodeActions(editor.locator(".code-block-wrap"));
  await expect(editor.locator("img")).toHaveJSProperty("naturalWidth", 20);
  expect(await disk()).toBe(source); expect(await writes()).toBe(0);
  await workspace.getByRole("button", { name: "显示源码", exact: true }).click();
  await expect.poll(async () => (await sourceInfo(workspace.locator(".cm-content"))).value).toBe(source);
  await expect(workspace.getByRole("button", { name: "放大阅读代码块", exact: true })).toHaveCount(0);
  await workspace.getByRole("button", { name: "并排预览", exact: true }).click();
  await expect(workspace.locator(".markdown-preview-pane")).toBeVisible();
  await workspace.getByRole("button", { name: "并排预览", exact: true }).click();
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  const paragraph = editor.locator("p").filter({ hasText: "正文" }).first();
  await paragraph.click();
  await page.keyboard.press("End"); await page.keyboard.insertText(" 可撤销");
  await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  await workspace.getByRole("button", { name: "显示源码", exact: true }).click();
  await expect.poll(async () => (await sourceInfo(workspace.locator(".cm-content"))).value).toBe(source);
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  await paragraph.click(); await page.keyboard.press("End"); await page.keyboard.insertText(" 已编辑");
  await workspace.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(disk).toContain("已编辑");
  expect(await disk()).toMatch(/^#   原始标题\n\n/);
  expect((await disk()).endsWith("\n\n![本地图片](pic.svg)\n\n```js\nconst answer = 42;\n```\n")).toBe(true);
  expect(await disk()).toContain("(pic.svg)"); expect(await disk()).not.toContain("data:image");
  expect(await writes()).toBe(1);
  await workspace.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await expect(editor).toHaveAttribute("contenteditable", "false");
  const saved = await disk();
  await editor.evaluate(element => (element as any).editor.commands.insertContent("禁止写入"));
  await expect(editor).not.toContainText("禁止写入");
  expect(await disk()).toBe(saved); expect(await writes()).toBe(1);
  await expect(workspace.getByRole("button", { name: "复制块引用", exact: true })).toHaveCount(0);
});

test("九环磁盘 Markdown 新增段落和多选删除保留无关原文", async ({ page }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "edit.md": structureSource }, "edit.md");
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  await verifyStructureWriteback(workspace, () => page.evaluate(() => (window as any).__localWorkspaceFixture.nodes.get("edit.md").read() as string));
});

test("九环磁盘 Markdown 源码重新投影后撤销保留原文并可保存", async ({ page }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "draft.md": projectionSource }, "draft.md");
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  await verifySourceProjection(workspace, "显示源码", "渲染");
  await workspace.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__localWorkspaceFixture.nodes.get("draft.md").read())).toBe(updatedProjection);
});

test("九环磁盘 Markdown 块模式删除与撤销均需手动保存", async ({ page }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "quote.md": deletionSource }, "quote.md");
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  const disk = () => page.evaluate(() => (window as any).__localWorkspaceFixture.nodes.get("quote.md").read() as string);
  await verifyBlockDeletion(workspace, disk);
  await workspace.getByRole("button", { name: "显示源码", exact: true }).click();
  await expect.poll(async () => (await sourceInfo(workspace.locator(".cm-content:visible"))).value).toBe(deletionSource);
});

test("九环磁盘 Markdown 多块写回保留交错定义、链接和首尾空白，撤销可还原原文", async ({ page }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "multi.md": writebackSource }, "multi.md");
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  await verifyMarkdownWriteback(workspace, () => page.evaluate(() => (window as any).__localWorkspaceFixture.nodes.get("multi.md").read() as string));
});

test("磁盘 Markdown 局部列表编辑保留标题、链接引用和定义原文", async ({ page }) => {
  const source = "#   Heading\n\nSee [related][ref].\n\n+ Before\n+ Another item\n\n[ref]: ./other.md\n";
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "list.md": source }, "list.md");
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  await expect(workspace.getByText("渲染编辑可能改写链接引用", { exact: false })).toBeVisible();
  const item = workspace.locator(".ProseMirror:visible li").filter({ hasText: "Before" });
  await item.click(); await page.keyboard.press("End"); await page.keyboard.insertText(" edited");
  await expect(item).toHaveText("Before edited");
  await workspace.getByRole("button", { name: "保存文件", exact: true }).click();
  const disk = () => page.evaluate(() => (window as any).__localWorkspaceFixture.nodes.get("list.md").read() as string);
  await expect.poll(disk).toContain("Before edited");
  expect(await disk()).toBe("#   Heading\n\nSee [related][ref].\n\n- Before edited\n- Another item\n\n[ref]: ./other.md\n");
});

test("源码与渲染共用标题重命名、信息卡和未保存保护", async ({ page }) => {
  await createBlankDocument(page);
  const { tree, workspace } = await openWritableLocalDirectory(page, { "start.md": "# 标题\n\n正文\n" }, "start.md");
  const title = workspace.getByRole("textbox", { name: "文档标题", exact: true });
  await title.fill("cancel-source.md");
  await title.press("Escape");
  await page.waitForTimeout(250); // Observe an unintended asynchronous blur rename.
  await expect(title).toHaveValue("start.md");
  await expect(
    tree.getByRole("button", { name: "start.md", exact: true }),
  ).toBeVisible();
  await expect(
    tree.getByRole("button", { name: "cancel-source.md", exact: true }),
  ).toHaveCount(0);
  await title.fill("source.md"); await title.press("Enter");
  await expect(title).toHaveValue("source.md");
  await expect(tree.getByRole("button", { name: "source.md", exact: true })).toBeVisible();
  await title.hover({ position: { x: 20, y: 12 } });
  const info = workspace.getByRole("tooltip", { name: "source.md 的文档信息", exact: true });
  await expect(info).toContainText("Markdown"); await expect(info).toContainText("source.md");
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  await title.fill("cancel-rendered.md");
  await title.press("Escape");
  await page.waitForTimeout(250);
  await expect(title).toHaveValue("source.md");
  await expect(
    tree.getByRole("button", { name: "source.md", exact: true }),
  ).toBeVisible();
  await expect(
    tree.getByRole("button", { name: "cancel-rendered.md", exact: true }),
  ).toHaveCount(0);
  await title.fill("rendered.md"); await title.press("Enter");
  await expect(title).toHaveValue("rendered.md");
  await expect(workspace.locator(".ProseMirror:visible")).toContainText("正文");
  await expect(tree.getByRole("button", { name: "rendered.md", exact: true })).toBeVisible();
  await workspace.getByRole("button", { name: "显示源码", exact: true }).click();
  await workspace.locator(".cm-content").fill("# 未保存的正文\n");
  await title.fill("blocked.md"); await title.press("Enter");
  await expect(workspace.getByRole("alert")).toContainText("未保存");
  await expect(tree.getByRole("button", { name: "rendered.md", exact: true })).toBeVisible();
  await expect(tree.getByRole("button", { name: "blocked.md", exact: true })).toHaveCount(0);
  await title.press("Escape");
  await expect(title).toHaveValue("rendered.md");
  await expect.poll(async () => (await sourceInfo(workspace.locator(".cm-content"))).value).toBe("# 未保存的正文\n");
});


test("渲染编辑在写入期间继续输入和外部冲突时不丢失，重载采用磁盘新版本", async ({ page }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "note.md": "# 标题\n\n正文\n" }, "note.md");
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  const editor = workspace.locator(".ProseMirror:visible");
  const append = async (text: string) => {
    await editor.locator("p").first().click();
    await page.keyboard.press("End");
    await page.keyboard.insertText(text);
  };
  const disk = () => page.evaluate(() => (window as any).__localWorkspaceFixture.nodes.get("note.md").read() as string);
  await page.evaluate(() => {
    const node = (window as any).__localWorkspaceFixture.nodes.get("note.md");
    node.beforeClose = () => new Promise<void>(resolve => { node.finishWrite = () => { node.beforeClose = null; resolve(); }; });
  });
  await append(" 第一笔");
  await workspace.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__localWorkspaceFixture.nodes.get("note.md").finishWrite))).toBe(true);
  await append(" 第二笔");
  await page.evaluate(() => (window as any).__localWorkspaceFixture.nodes.get("note.md").finishWrite());
  await expect.poll(disk).toContain("第一笔");
  expect(await disk()).not.toContain("第二笔");
  await expect(workspace.getByRole("button", { name: "保存文件", exact: true })).toBeEnabled();
  await workspace.getByRole("button", { name: "保存文件", exact: true }).click();
  await expect.poll(disk).toContain("第二笔");
  await append(" 未保存");
  await page.evaluate(() => (window as any).__localWorkspaceFixture.nodes.get("note.md").setText("# 外部标题\n\n外部正文\n"));
  await workspace.getByRole("button", { name: "保存文件", exact: true }).click();
  await page.getByRole("dialog", { name: "磁盘文件保存冲突" }).getByRole("button", { name: "查看差异" }).click();
  const diff = page.getByRole("dialog", { name: "磁盘版本比较" });
  await diff.getByRole("button", { name: "放弃编辑并载入…", exact: true }).click();
  await diff.getByRole("button", { name: "取消", exact: true }).click();
  await expect(editor).toContainText("未保存");
  await diff.getByRole("button", { name: "放弃编辑并载入…", exact: true }).click();
  const discard = diff.getByRole("button", { name: "确认放弃编辑并载入", exact: true });
  await expect(discard).toBeVisible();
  await expect(editor).toContainText("未保存");
  expect(await disk()).toContain("外部正文");
  await editor.evaluate(element => {
    (element as any).editor.commands.insertContent("重载前的待转换编辑");
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent === "确认放弃编辑并载入")!.click();
  });
  await expect(editor).toContainText("外部正文");
  await expect(editor).not.toContainText("未保存");
});


test("渲染后立即下载副本包含待转换正文，只读标题仍有信息卡并交接当前块", async ({ page }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "note.md": "# 标题\n\n第一段\n\n第二段\n" }, "note.md");
  await page.evaluate(() => Object.defineProperty(window, "showSaveFilePicker", {value: undefined, configurable: true}));
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  const editor = workspace.locator(".ProseMirror:visible");
  const download = page.waitForEvent("download");
  await editor.evaluate(element => {
    (element as any).editor.commands.insertContent("立即复制");
    element.closest(".local-file-view")!.querySelector<HTMLButtonElement>('button[aria-label="另存为副本"]')!.click();
  });
  const file = await download;
  expect(await readFile((await file.path())!, "utf8")).toContain("立即复制");
  await workspace.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await workspace.locator(".note-title").hover({position: {x: 12, y: 12}});
  await expect(workspace.getByRole("tooltip", {name: "note.md 的文档信息", exact:true})).toBeVisible();
  await page.mouse.move(1200, 700);
  await expect(workspace.getByRole("tooltip", {name: "note.md 的文档信息", exact:true})).toHaveCount(0);
  await editor.locator("p").filter({hasText: "第二段"}).click({position:{x:10,y:10}});
  await workspace.getByRole("button", {name: "显示源码",exact:true}).click();
  await expect.poll(async () => {
    const info = await sourceInfo(workspace.locator(".cm-content"));
    return info.value.slice(0, info.selectionStart).split("\n").length;
  }).toBe(5);
});

test("Nine Rings 磁盘 Markdown 块结构复制支持只读和渲染编辑", async ({ page }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "structures.md": structuredCopyMarkdown }, "structures.md");
  await workspace.getByRole("button", { name: "设为只读", exact: true }).click();
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  await captureBlockClipboard(page);
  await expectListBlockCopy(page, workspace, "有序一", /^3\. 有序一\n4\. 有序二/);
  await expectCopiedStructure(page, workspace, "引用块", /> \*\*引用内容\*\*[\s\S]*> 引用第二段/);
  await expectNoStandaloneCopyButtons(workspace);
  await expectBlockMenuCopy(page, workspace, await expectCompactTable(workspace), /第一格/);
  await workspace.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expectNoStandaloneCopyButtons(workspace);
  await expectBlockMenuCopy(page, workspace, await expectCompactTable(workspace), /第一格/);
  await expectListBlockCopy(page, workspace, "有序一", /^3\. 有序一\n4\. 有序二/);
});
