import { expectDistinctTools, toolbarAction } from "../helpers/editor-toolbar";
import { expectCompactCodeActions } from "../helpers/document";
import { pressLineBoundary } from "../helpers/keyboard";
import { expect, test, type Page } from "@playwright/test";

type FixtureWindow = Window & { blockFixture?: {
  task?: Promise<void>;
  result?: { id: string } | { error: string };
} };

async function replaceCode(page: Page, text: string) {
  const code = page.getByRole("dialog", { name: "代码块工作区" }).locator(".cm-content");
  await expect(code).toHaveAttribute("contenteditable", "true");
  await code.click();
  await page.keyboard.type("ggVGc");
  // Vim's change command has already emptied the block. Firefox cannot
  // commit a zero-length synthetic composition.
  if (text) await page.keyboard.insertText(text);
}

async function displayPreferences(page: Page, values: { whitespace?: "all"; tabSize?: number; fontSize?: number; height?: number }) {
  await page.evaluate(async values => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const settings = await load("/src/lib/block-display-settings.ts") as typeof import("../../src/lib/block-display-settings");
    const { height, ...preferences } = values;
    settings.saveBlockWorkspacePreferences(preferences);
    if (height) settings.setCodeBlockHeightPercent(height);
  }, values);
}

async function fixture(page: Page, readonly = false, secondCode = false) {
  await page.addInitScript(() => {
    const config = JSON.parse(localStorage.getItem("nine_rings_config") ?? "{}");
    localStorage.setItem("nine_rings_config", JSON.stringify({ ...config, editor_vim_mode: true }));
  });
  await page.goto("/");
  await expect(page.locator(".ProseMirror")).toBeVisible({ timeout: 15000 });
  await page.evaluate(({ readonly, secondCode }) => {
    // Keep the job in the page and poll a plain result. Awaiting the long task
    // through CDP can report "Promise was collected" even with a rooted task.
    const state: NonNullable<FixtureWindow["blockFixture"]> = {};
    (window as FixtureWindow).blockFixture = state;
    state.task = (async () => {
      const load = (path: string) => import(/* @vite-ignore */ path);
      const { api } = await load("/src/lib/api.ts") as typeof import("../../src/lib/api");
      const { mdToDelta } = await load("/src/lib/md-parser.ts") as typeof import("../../src/lib/md-parser");
      const { useNotesStore } = await load("/src/stores/useNotesStore.ts") as typeof import("../../src/stores/useNotesStore");
      const note = await api.notes.create({ title: "块工作区测试", date: useNotesStore.getState().currentDate, content: mdToDelta("前文\n\n```js\nconst answer = 42;\nconsole.log(answer);\n```\n\n> 引用第一段\n>\n> 引用第二段\n\n后文" + (secondCode ? "\n\n```js\nconst second = 2;\n```" : "")) });
      if (readonly) await api.notes.update(note.id, { readonly: true });
      useNotesStore.getState().selectNote((await api.notes.get(note.id))!);
      state.result = { id: note.id };
    })().catch(error => { state.result = { error: String(error) }; });
  }, { readonly, secondCode });
  await expect.poll(() => page.evaluate(() => Boolean((window as FixtureWindow).blockFixture?.result))).toBe(true);
  const result = await page.evaluate(() => {
    const value = (window as FixtureWindow).blockFixture?.result;
    delete (window as FixtureWindow).blockFixture;
    return value;
  });
  if (!result || "error" in result) throw new Error(result?.error ?? "fixture did not complete");
  await expect(page.locator(".note-title")).toHaveValue("块工作区测试");
  return result.id;
}

test("折叠代码块的弹层显示正文且保留原块折叠状态", async ({ page }) => {
  await fixture(page);
  const block = page.locator(".note-editor .code-block-wrap");
  await block.getByRole("button", { name: "折叠代码块", exact: true }).click();
  await block.getByRole("button", { name: "放大阅读代码块" }).click();
  const dialog = page.getByRole("dialog", { name: "代码块工作区" });
  const inner = dialog.locator(".code-block-inner");
  await expect(inner).toHaveCSS("opacity", "1");
  expect((await inner.boundingBox())!.height).toBeGreaterThan(20);
  await expect(dialog.locator("pre code")).toContainText("const answer = 42;");
  await dialog.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
  await replaceCode(page, "const updated = 100;");
  await dialog.getByRole("button", { name: "关闭块工作区" }).click();
  await expect(block).toHaveClass(/collapsed/);
  await block.getByRole("button", { name: "展开代码块", exact: true }).click();
  await expect(block.locator("pre code")).toHaveText("const updated = 100;");
});

test("清空代码块可撤销，键盘与工具栏共享原文历史", async ({ page }) => {
  await fixture(page);
  await page.getByRole("button", { name: "放大阅读代码块" }).click();
  const dialog = page.getByRole("dialog", { name: "代码块工作区" });
  await dialog.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
  await replaceCode(page, "");
  const source = page.locator(".note-editor pre code");
  await expect(source).toHaveText("");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(source).toContainText("const answer = 42;");
  await expect(dialog.locator(".cm-content")).toContainText("const answer = 42;");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(source).toHaveText("");
  await expect(dialog.locator(".cm-content")).toHaveText("");
  await dialog.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(dialog.locator(".cm-content")).toContainText("const answer = 42;");
});

test("块内换行现状：代码按钮禁用但快捷键可用，引用按钮可用", async ({ page }) => {
  await fixture(page);
  const source = page.locator(".note-editor .ProseMirror");
  const code = source.locator("pre code");
  await code.click();
  await pressLineBoundary(page, "end");
  const lineBreak = await toolbarAction(page, "lineBreak");
  await expect(lineBreak).toBeDisabled();
  await code.click();
  await pressLineBoundary(page, "end");
  const before = await code.textContent();
  await page.keyboard.press("Shift+Enter");
  expect((await code.textContent())!.split("\n").length).toBe(before!.split("\n").length + 1);
  await expect(source.locator(".code-block-wrap")).toHaveCount(1);
  const quote = source.locator("blockquote");
  await quote.locator("p").first().click();
  await pressLineBoundary(page, "start");
  const breaksBefore = await quote.locator("br:not(.ProseMirror-trailingBreak)").count();
  const paragraphsBefore = await quote.locator("p").count();
  await toolbarAction(page, "lineBreak");
  await expect(lineBreak).toBeEnabled();
  await lineBreak.click();
  await expect(quote.locator("br:not(.ProseMirror-trailingBreak)")).toHaveCount(breaksBefore + 1);
  await expect(quote.locator("p")).toHaveCount(paragraphsBefore);
  await expect(source.locator("blockquote")).toHaveCount(1);
});

test("块工作区编辑只同步原块并共享撤销，模式不修改文档只读属性", async ({ page }) => {
  const id = await fixture(page);
  const source = page.locator(".note-editor .ProseMirror");
  await page.getByRole("button", { name: "放大阅读代码块" }).click();
  const dialog = page.getByRole("dialog", { name: "代码块工作区" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".ProseMirror")).toHaveAttribute("contenteditable", "false");
  await dialog.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
  const code = dialog.locator(".cm-content");
  await replaceCode(page, "const updated = 100;");
  await expect(source.locator("pre code")).toHaveText("const updated = 100;");
  await expect(source).toContainText("前文");
  await expect(source).toContainText("后文");
  await dialog.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(code).toContainText("const answer = 42;");
  await dialog.getByRole("button", { name: "重做", exact: true }).click();
  await expect(code).toHaveText("const updated = 100;");
  await dialog.getByRole("button", { name: "切换到阅读模式", exact: true }).click();
  await expect(source).toHaveAttribute("contenteditable", "true");
  await expect(dialog.locator(".ProseMirror")).toHaveAttribute("contenteditable", "false");
  await dialog.getByRole("button", { name: "关闭块工作区" }).click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  const saved = await page.evaluate(async id => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { api } = await load("/src/lib/api.ts") as typeof import("../../src/lib/api");
    return (await api.notes.get(id))?.content;
  }, id);
  expect(JSON.stringify(saved)).toContain("const updated = 100;");
});

test("块模式删除可取消，编辑与删除分别撤销，删除结果写回原文", async ({ page }) => {
  const id = await fixture(page);
  const source = page.locator(".note-editor .ProseMirror");
  const original = source.locator("pre code");
  await page.getByRole("button", { name: "放大阅读代码块" }).click();
  const dialog = page.getByRole("dialog", { name: "代码块工作区" });
  const remove = dialog.getByRole("button", { name: "删除此块", exact: true });
  const prompt = dialog.getByRole("group", { name: "确认删除此块？" });
  const cancel = prompt.getByRole("button", { name: "取消" });
  await remove.click();
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(prompt).toHaveCount(0);
  await expect(remove).toBeFocused();
  await remove.click();
  await cancel.click();
  await expect(original).toContainText("const answer = 42;");
  await remove.press("Enter");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(dialog.getByRole("textbox", { name: "在当前块查找" })).toBeFocused();
  await expect(prompt).toHaveCount(0);
  await dialog.getByRole("button", { name: "块内查找", exact: true }).click();
  await dialog.getByRole("button", { name: "切换到编辑模式" }).click();
  await replaceCode(page, "change before deletion");
  await expect(original).toHaveText("change before deletion");
  await remove.click();
  await prompt.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(original).toHaveCount(0);
  await expect(source).toBeFocused();
  await expect.poll(() => source.evaluate(element =>
    (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor.state.selection.$from.parent.textContent,
  )).toBe("引用第一段");
  await expect.poll(() => page.evaluate(async noteId => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { api } = await load("/src/lib/api.ts") as typeof import("../../src/lib/api");
    const saved = JSON.stringify((await api.notes.get(noteId))!.content);
    return /前文.*引用第一段.*后文/.test(saved) && !/change before deletion|const answer/.test(saved);
  }, id)).toBe(true);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(original).toHaveText("change before deletion");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(original).toContainText("const answer = 42;");
});

test("删除唯一的嵌套代码块保留引用，再删除唯一的引用可继续编辑和逐步撤销", async ({ page }) => {
  await fixture(page);
  const source = page.locator(".note-editor .ProseMirror");
  await source.evaluate(element => {
    const editor = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
    editor.commands.setContent({ type: "doc", content: [
      { type: "blockquote", content: [{ type: "codeBlock", content: [{ type: "text", text: "nested code" }] }] },
    ] }, true);
  });
  for (const type of ["代码块", "引用块"]) {
    await page.getByRole("button", { name: `放大阅读${type}`, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: `${type}工作区` });
    await dialog.getByRole("button", { name: "删除此块" }).click();
    await dialog.getByRole("button", { name: "确认删除" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(source).toBeFocused();
    await expect(source.locator("pre")).toHaveCount(0);
    await expect(source.locator("blockquote")).toHaveCount(type === "代码块" ? 1 : 0);
    await expect(source.locator("p")).toHaveText("");
  }
  await page.keyboard.insertText("new text");
  await expect(source.locator("p")).toHaveText("new text");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(source.locator("p")).toHaveText("");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(source.locator("blockquote p")).toHaveText("");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(source.locator("blockquote pre code")).toHaveText("nested code");
});

test("从长文中间删除块后保留正文滚动位置和相邻插入点", async ({ page }) => {
  await fixture(page);
  const source = page.locator(".note-editor .ProseMirror");
  await source.evaluate(element => {
    const editor = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
    const paragraphs = (prefix: string) => Array.from({ length: 70 }, (_, i) => ({
      type: "paragraph", content: [{ type: "text", text: prefix + i }],
    }));
    editor.commands.setContent({ type: "doc", content: [
      ...paragraphs("before"), { type: "codeBlock", content: [{ type: "text", text: "delete me" }] }, ...paragraphs("after"),
    ] }, true);
  });
  const scroller = page.locator(".note-editor-scroll:visible");
  // Establish a real reading position beside the target after replacing the fixture.
  await source.getByText("before69", { exact: true }).click();
  await source.getByRole("button", { name: "放大阅读代码块" }).click();
  const dialog = page.getByRole("dialog", { name: "代码块工作区" });
  await dialog.getByRole("button", { name: "删除此块" }).click();
  const top = await scroller.evaluate(element => element.scrollTop);
  expect(top).toBeGreaterThan(800);
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(source).toBeFocused();
  await expect(source.getByText("after0", { exact: true })).toBeInViewport();
  expect(Math.abs(await scroller.evaluate(element => element.scrollTop) - top)).toBeLessThanOrEqual(2);
  await page.keyboard.insertText("here-");
  await expect(source.getByText("here-after0", { exact: true })).toBeInViewport();
});

test("删除提交后保存失败在正文中提示，仍可撤销并恢复原块", async ({ page }) => {
  await fixture(page);
  const source = page.locator(".note-editor .ProseMirror");
  await page.getByRole("button", { name: "放大阅读引用块" }).click();
  const dialog = page.getByRole("dialog", { name: "引用块工作区" });
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { api } = await load("/src/lib/api.ts") as typeof import("../../src/lib/api");
    const update = api.notes.update;
    api.notes.update = (id, changes) => {
      if (changes.content && !JSON.stringify(changes.content).includes("引用第一段")) return Promise.reject(new Error("test: storage unavailable"));
      return update(id, changes);
    };
  });
  await dialog.getByRole("button", { name: "删除此块" }).click();
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog).toHaveCount(0);
  const failure = page.getByRole("dialog", { name: "错误详情" });
  await expect(failure.getByRole("alert")).toContainText("storage unavailable");
  await expect(source.locator("blockquote")).toHaveCount(0);
  await failure.getByRole("button", { name: "关闭错误详情" }).click();
  await expect(failure).toHaveCount(0);
  await source.locator("p").last().click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(source.locator("blockquote p")).toHaveText(["引用第一段", "引用第二段"]);
});

test("块模式删除等待保存期间若正文改变则停止，保留新的修改", async ({ page }) => {
  await fixture(page);
  const source = page.locator(".note-editor .ProseMirror");
  await page.getByRole("button", { name: "放大阅读代码块" }).click();
  const dialog = page.getByRole("dialog", { name: "代码块工作区" });
  await dialog.getByRole("button", { name: "切换到编辑模式" }).click();
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { api } = await load("/src/lib/api.ts") as typeof import("../../src/lib/api");
    const update = api.notes.update;
    api.notes.update = async (id, changes) => {
      if (changes.content) {
        api.notes.update = update;
        await new Promise<void>(resolve => { Object.assign(window, { releaseBlockSave: resolve }); });
      }
      return update(id, changes);
    };
  });
  await replaceCode(page, "saving");
  await dialog.getByRole("button", { name: "删除此块" }).click();
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog.getByRole("button", { name: "确认删除" })).toBeDisabled();
  await expect.poll(() => page.evaluate(() => "releaseBlockSave" in window)).toBe(true);
  await source.evaluate(element => {
    const editor = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
    editor.view.dispatch(editor.state.tr.insertText("new ", editor.state.doc.child(0).nodeSize + 1));
    (window as Window & { releaseBlockSave?: () => void }).releaseBlockSave!();
  });
  await expect(dialog).toContainText("未删除此块");
  await expect(dialog.locator(".cm-content")).toHaveText("new saving");
  await expect(source.locator("pre code")).toHaveText("new saving");
});

test("块模式删除在来源变更时作废，不能误删前后相同类型的块", async ({ page }) => {
  await fixture(page, false, true);
  await page.getByRole("button", { name: "放大阅读代码块" }).first().click();
  const dialog = page.getByRole("dialog", { name: "代码块工作区" });
  const remove = dialog.getByRole("button", { name: "删除此块" });
  await remove.click();
  await expect(dialog.getByRole("button", { name: "确认删除" })).toBeVisible();
  const source = page.locator(".note-editor .ProseMirror");
  await source.evaluate(element => {
    const editor = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
    editor.view.dispatch(editor.state.tr.insertText("longer prefix ", 1));
  });
  await expect(dialog.getByRole("button", { name: "确认删除" })).toHaveCount(0);
  await remove.click();
  await dialog.getByRole("button", { name: "下一个代码块" }).click();
  await expect(dialog.locator("pre code")).toHaveText("const second = 2;");
  await expect(dialog.getByRole("button", { name: "确认删除" })).toHaveCount(0);
  await remove.click();
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(source.locator("pre code")).toHaveCount(1);
  await expect(source.locator("pre code")).toContainText("const answer = 42;");
  await expect(source).toContainText("longer prefix 前文");
});

// Control+A is text movement on macOS, covered separately in mac-text-shortcuts.
for (const readonly of [false, true]) {
  test(`编辑时先选块，只读时直接选正文，只读=${readonly}，本机主快捷键`, async ({ page }) => {
    await fixture(page, readonly);
    for (const [selector, expected] of [["pre code", "const answer = 42;"], [".blockquote-content p", "引用第一段"]]) {
      const content = page.locator(`.note-editor ${selector}`).first();
      await content.evaluate(element => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        const text = walker.nextNode()!;
        const range = document.createRange();
        range.setStart(text, 1); range.collapse(true);
        const selection = window.getSelection()!;
        selection.removeAllRanges(); selection.addRange(range);
        if ((element.closest(".ProseMirror") as HTMLElement).isContentEditable)
          (element.closest(".ProseMirror") as HTMLElement).focus();
      });
      await page.keyboard.press("ControlOrMeta+a");
      const selected = await page.evaluate(() => window.getSelection()?.toString());
      expect(selected).toContain(expected);
      if (readonly) {
        expect(selected).toContain("前文");
        expect(selected).toContain("后文");
      } else {
        expect(selected).not.toContain("前文");
        expect(selected).not.toContain("后文");
      }
      if (selector.includes("blockquote")) expect(selected).toContain("引用第二段");
      await page.keyboard.press("ControlOrMeta+a");
      const all = await page.evaluate(() => window.getSelection()?.toString());
      expect(all).toContain("前文");
      expect(all).toContain("后文");
      expect(all).toContain("const answer = 42;");
    }
    await expect(page.locator(".note-editor .ProseMirror")).toHaveAttribute("contenteditable", String(!readonly));
  });
}

test("局部只读渲染全选直接切换完整正文", async ({ page }) => {
  await fixture(page, true);
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { setReadonlyRenderingEnabled } = await load("/src/lib/readonly-rendering.ts") as typeof import("../../src/lib/readonly-rendering");
    setReadonlyRenderingEnabled(true);
  });
  const code = page.locator(".vr-note pre code");
  await expect(code).toBeVisible();
  await code.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element); range.collapse(true);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  });
  await page.keyboard.press("ControlOrMeta+a");
  await expect(page.locator(".vr-note")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toContain("const answer = 42;");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toContain("前文");
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toContain("后文");
});

test("代码块工作区阅读与编辑字号一致，并跟随偏好", async ({ page }) => {
  await fixture(page);
  const dialog = page.getByRole("dialog", { name: "代码块工作区" });
  const readSize = async () => dialog.locator(".code-block-inner").evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  const editSize = async () => dialog.locator(".cm-content").evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  for (const fontSize of [16, 20] as const) {
    await displayPreferences(page, { fontSize });
    await page.getByRole("button", { name: "放大阅读代码块", exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect.poll(async () => {
      const body = await dialog.locator(".block-workspace-body").evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      return Math.abs(body - fontSize) < 0.5;
    }).toBe(true);
    const reading = await readSize();
    expect(Math.abs(reading - fontSize * 0.95)).toBeLessThan(0.75);
    await dialog.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
    await expect(dialog.locator(".cm-content")).toBeVisible();
    expect(Math.abs(await editSize() - reading)).toBeLessThan(0.5);
    await dialog.getByRole("button", { name: "关闭块工作区" }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test("代码块放大阅读与复制按钮的尺寸和视觉状态一致", async ({ page }) => {
  await fixture(page);
  const checkStyles = async (selector: string) => {
    for (const style of ["classic", "calm", "calm-compact", "paper", "minimal", "nine-rings", "mono-aware", "yugen", "wabi-sabi"]) {
      await test.step(style, async () => {
        await page.locator("html").evaluate((element, style) => element.setAttribute("data-interface-style", style), style);
        await expectCompactCodeActions(page.locator(selector));
      });
    }
  };
  await checkStyles(".note-editor .code-block-wrap");
  await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await expectCompactCodeActions(page.locator(".note-editor .code-block-wrap"));
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { setReadonlyRenderingEnabled } = await load("/src/lib/readonly-rendering.ts") as typeof import("../../src/lib/readonly-rendering");
    setReadonlyRenderingEnabled(true);
  });
  await checkStyles(".vr-note .code-block-wrap");
  await page.getByRole("button", { name: "放大阅读代码块", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "代码块工作区" })).toBeVisible();
});

test("只读引用弹层没有编辑入口且粘贴无效", async ({ page }) => {
  await fixture(page, true);
  await page.getByRole("button", { name: "放大阅读引用块" }).click();
  const dialog = page.getByRole("dialog", { name: "引用块工作区" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "切换到编辑模式", exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "删除此块" })).toHaveCount(0);
  await dialog.locator(".ProseMirror").evaluate(el => {
    const data = new DataTransfer(); data.setData("text/plain", "不允许写入");
    el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data }));
  });
  await expect(dialog).not.toContainText("不允许写入");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("代码和引用折叠三角位于最右侧，所有工具间距一致", async ({ page }) => {
  for (const readonly of [false, true]) {
    await fixture(page, readonly);
    for (const width of [390, 760, 1280]) {
      await page.setViewportSize({ width, height: 760 });
      if (await page.locator(".sidebar-overlay.active").isVisible()) {
        await page.getByRole("button", { name: "隐藏侧栏", exact: true }).click();
      }
      for (const [selector, kind] of [[".blockquote-toolbar", "引用"], [".code-block-actions", "代码"]]) {
        const toolbar = page.locator(`.note-editor ${selector}`);
        const fold = toolbar.getByRole("button", { name: `折叠${kind}块`, exact: true });
        // Read all rectangles in one frame; responsive chrome can still be
        // settling after rotation. Never combine bounds from different frames.
        await expect.poll(() => toolbar.evaluate((element, kind) => {
          const bounds = element.getBoundingClientRect();
          const fold = element.querySelector(`button[aria-label="折叠${kind}块"]`)!.getBoundingClientRect();
          const expand = element.querySelector(".block-workspace-open")!.getBoundingClientRect();
          const rightInset = parseFloat(getComputedStyle(element).paddingRight);
          const controls = Array.from(element.querySelectorAll("button, select"))
            .map(control => control.getBoundingClientRect()).filter(rect => rect.width > 0);
          const gapErrors = controls.slice(1).map((rect, index) =>
            Math.abs(rect.left - controls[index].right - 2));
          return Math.max(
            Math.abs(fold.right - (bounds.right - rightInset)),
            Math.abs(fold.left - expand.right - 2),
            ...gapErrors,
          );
        }, kind)).toBeLessThan(0.05);
        await fold.click();
        await expect(toolbar.getByRole("button", { name: `展开${kind}块`, exact: true })).toBeVisible();
        await toolbar.getByRole("button", { name: `展开${kind}块`, exact: true }).click();
        await expect(fold).toBeVisible();
      }
    }
  }
});

test("手机横竖屏块弹层不超出可视范围", async ({ page }) => {
  await fixture(page);
  for (const kind of ["引用块", "代码块"]) {
    if (await page.locator(".sidebar-overlay.active").isVisible()) {
      await page.getByRole("button", { name: "隐藏侧栏", exact: true }).click();
      await expect(page.locator(".sidebar-overlay.active")).toHaveCount(0);
    }
    await page.getByRole("button", { name: `放大阅读${kind}` }).click();
    const dialog = page.getByRole("dialog", { name: `${kind}工作区` });
    for (const viewport of [{ width: 390, height: 760 }, { width: 760, height: 390 }]) {
      await page.setViewportSize(viewport);
      await expect.poll(async () => {
        const box = await dialog.boundingBox();
        return !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height;
      }).toBe(true);
      await expect.poll(() => dialog.evaluate(element => {
        const viewport = window.visualViewport;
        const top = viewport?.offsetTop ?? 0;
        const height = viewport?.height ?? window.innerHeight;
        const safeTop = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--safe-top")) || 0;
        const rect = element.getBoundingClientRect();
        const compact = (viewport?.width ?? window.innerWidth) <= 700
          || window.matchMedia("(pointer: coarse)").matches;
        // Compact workspaces reserve 28px above and 24px below; desktop centres.
        const centreOffset = compact ? 2 : 0;
        return Math.abs(rect.top + rect.height / 2 - (top + (height + safeTop) / 2 + centreOffset));
      })).toBeLessThan(1);
      await page.screenshot({ path: test.info().outputPath(`nr-block-workspace-${kind}-${viewport.width}.png`) });
    }
    await dialog.getByRole("button", { name: "关闭块工作区" }).click();
    await expect(dialog).toHaveCount(0);
  }
});

test("阅读空白标记不进入复制，查找替换仅影响当前块", async ({ page }) => {
  await fixture(page);
  await displayPreferences(page, { whitespace: "all", tabSize: 8 });
  await page.getByRole("button", { name: "放大阅读代码块" }).click();
  const dialog = page.getByRole("dialog", { name: "代码块工作区" });
  await expect(dialog.locator(".workspace-ws-space").first()).toBeVisible();
  await expect(dialog.locator(".workspace-ws-newline")).toHaveCount(1);
  await expect(dialog.locator(".ProseMirror")).toHaveCSS("tab-size", "8");
  await page.evaluate(() => Object.defineProperty(navigator.clipboard, "write", { configurable: true, value: async (items: ClipboardItem[]) => {
    document.documentElement.dataset.blockCopy = await (await items[0].getType("text/plain")).text();
  } }));
  const contentBeforeCopy = await dialog.locator(".block-workspace-body").boundingBox();
  await dialog.getByRole("button", { name: "复制块", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-block-copy", "const answer = 42;\nconsole.log(answer);");
  await expect(dialog.getByText("已复制块（保留格式）")).toBeVisible();
  expect(await dialog.locator(".block-workspace-body").boundingBox()).toEqual(contentBeforeCopy);
  await expect(dialog.locator(".copy-block-feedback")).toHaveCSS("position", "absolute");
  await expect(dialog.getByText("已复制块（保留格式）")).toHaveCount(0, { timeout: 4000 });
  await dialog.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
  await expect(dialog.getByLabel("显示空白字符")).toHaveCount(0);
  await expect(dialog.locator(".workspace-ws-space")).toHaveCount(0);
  await dialog.getByRole("button", { name: "块内查找", exact: true }).click();
  await dialog.getByLabel("在当前块查找").fill("answer");
  await dialog.getByLabel("当前块替换为").fill("result");
  await dialog.getByRole("button", { name: "替换本块全部", exact: true }).click();
  await expect(page.locator(".note-editor .ProseMirror pre code")).toHaveText("const result = 42;\nconsole.log(result);");
  await expect(page.locator(".note-editor .ProseMirror")).toContainText("引用第一段");
  await dialog.getByRole("button", { name: "切换到阅读模式", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "块显示设置" })).toHaveCount(0);
  await expect(dialog.locator(".workspace-ws-space").first()).toBeVisible();
});

test("长代码正文限高而弹层保持单一纵向滚动区", async ({ page }) => {
  await fixture(page);
  await displayPreferences(page, { height: 40 });
  await page.getByRole("button", { name: "放大阅读代码块" }).click();
  const dialog = page.getByRole("dialog", { name: "代码块工作区" });
  await dialog.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
  await replaceCode(page, Array.from({ length: 150 }, (_, i) => `line${i}`).join("\n"));
  await dialog.getByRole("button", { name: "切换到阅读模式", exact: true }).click();
  await dialog.getByRole("button", { name: "块内查找" }).click();
  const sourceInner = page.locator(".note-editor .code-block-inner");
  await expect.poll(async () => (await sourceInner.boundingBox())!.height).toBeLessThanOrEqual(321);
  await expect(dialog.locator(".code-block-inner")).toHaveCSS("max-height", "none");
  expect(await dialog.locator(".block-workspace-body").evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(await dialog.locator("pre").evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await dialog.getByLabel("跳转代码行").fill("140");
  await dialog.getByRole("button", { name: "跳转", exact: true }).click();
  expect(await dialog.locator(".block-workspace-body").evaluate(el => el.scrollTop)).toBeGreaterThan(1000);
});

test("同类块切换保留编辑且保存失败不关闭弹层", async ({ page }) => {
  await fixture(page, false, true);
  await page.getByRole("button", { name: "放大阅读代码块" }).first().click();
  const dialog = page.getByRole("dialog", { name: "代码块工作区" });
  await dialog.getByRole("button", { name: "下一个代码块", exact: true }).click();
  await expect(dialog.locator("pre code")).toHaveText("const second = 2;");
  await expect(dialog.getByRole("button", { name: "下一个代码块", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { api } = await load("/src/lib/api.ts") as typeof import("../../src/lib/api");
    const update = api.notes.update;
    document.documentElement.dataset.failBlockSave = "true";
    api.notes.update = (id, changes) => document.documentElement.dataset.failBlockSave === "true" && changes.content ? Promise.reject(new Error("test: storage unavailable")) : update(id, changes);
  });
  await replaceCode(page, "const second = 200;");
  await dialog.getByRole("button", { name: "删除此块" }).click();
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog).toContainText("未删除此块");
  await expect(dialog.locator(".cm-content")).toHaveText("const second = 200;");
  await dialog.getByRole("button", { name: "关闭块工作区" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("保存失败");
  await page.evaluate(() => delete document.documentElement.dataset.failBlockSave);
  await dialog.getByRole("button", { name: "上一个代码块", exact: true }).click();
  await expect(dialog.locator(".cm-content")).toContainText("const answer = 42;");
  await expect(page.locator(".note-editor .ProseMirror pre code").last()).toHaveText("const second = 200;");
});

test("实验只读渲染可进入块工作区", async ({ page }) => {
  await fixture(page, true);
  await page.evaluate(() => {
    localStorage.setItem("nr:experimentalReadonlyRendering", "true");
    window.dispatchEvent(new Event("nine-rings:readonly-rendering-change"));
  });
  await expect(page.locator("[data-virtual-reader]")).toBeVisible();
  await page.getByRole("button", { name: "放大阅读引用块" }).click();
  const dialog = page.getByRole("dialog", { name: "引用块工作区" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("引用第一段");
  await expect(dialog.getByRole("button", { name: "切换到编辑模式", exact: true })).toHaveCount(0);
});

test("外部替换目标块后旧弹层失效，不覆盖新正文", async ({ page }) => {
  await fixture(page);
  await page.getByRole("button", { name: "放大阅读代码块" }).click();
  await page.locator(".note-editor .ProseMirror").evaluate(element => {
    // Exercise a source transaction (e.g. restoring an external revision),
    // not a props-only autosave acknowledgement which intentionally keeps DOM.
    const editor = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
    editor.commands.setContent({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "外部替换的新正文" }] }] }, true);
  });
  await expect(page.getByRole("dialog", { name: "代码块工作区" })).toHaveCount(0);
  await expect(page.locator(".note-editor .ProseMirror")).toContainText("外部替换的新正文");
});

test("桌面标题栏块级操作复用菜单并遵循只读状态", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("nine_rings_config", JSON.stringify({ editor_show_line_numbers: false })));
  await fixture(page);
  const entry = page.getByRole("button", { name: "块级操作", exact: true });
  await expect(entry).toBeVisible();
  await entry.click();
  await expect(page.locator(".block-action-menu").getByRole("menuitem", { name: "粗体", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "点击设为只读" }).click();
  await entry.click();
  await expect(page.locator(".block-action-menu")).toBeVisible();
  await expect(page.locator(".block-action-menu").getByRole("menuitem", { name: "粗体", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "专注模式", exact: true }).click();
  await expect(entry).toBeVisible();
});

for (const width of [1280, 390]) {
  test(`块编辑下拉框与工具按钮样式一致并保留格式操作（${width}px）`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await fixture(page);
    await page.getByRole("button", { name: "放大阅读引用块" }).click();
    const dialog = page.getByRole("dialog", { name: "引用块工作区" });
    await dialog.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
    const button = dialog.getByRole("button", { name: "撤销", exact: true });
    for (const theme of ["light", "dark"]) {
      await page.evaluate(theme => {
        document.documentElement.classList.remove("theme-light", "theme-dark");
        document.documentElement.classList.add(`theme-${theme}`);
      }, theme);
      for (const label of ["段落样式", "文字字号"]) {
        const select = dialog.getByRole("combobox", { name: label });
        await expect(select).toHaveCSS("appearance", "none");
        for (const property of ["height", "font-size", "font-family", "color", "border-radius", "background-color"]) {
          const expected = await button.evaluate((element, property) => getComputedStyle(element).getPropertyValue(property), property);
          await expect(select).toHaveCSS(property, expected);
        }
      }
    }
    await dialog.locator(".ProseMirror").evaluate(element => {
      const editor = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
      editor.commands.setTextSelection({ from: 2, to: 2 + editor.state.doc.firstChild!.firstChild!.textContent.length });
    });
    await dialog.getByRole("combobox", { name: "文字字号" }).selectOption("18");
    await expect(dialog.locator('p').first().locator('span[style*="18px"]')).toHaveText("引用第一段");
    await expect(page.locator('.note-editor blockquote p').first().locator('span[style*="18px"]')).toHaveText("引用第一段");
    await dialog.getByRole("combobox", { name: "段落样式" }).selectOption("2");
    await expect(dialog.locator("h2")).toHaveText("引用第一段");
    await expect(dialog.locator("p").last()).toHaveText("引用第二段");
  });
}

test("引用编辑复用格式工具，显示偏好在重新打开后保留", async ({ page }) => {
  await fixture(page);
  await page.getByRole("button", { name: "放大阅读引用块" }).click();
  const dialog = page.getByRole("dialog", { name: "引用块工作区" });
  const tools = dialog.getByRole("toolbar", { name: "块编辑工具" });
  await expect(tools).toHaveCount(0);
  await dialog.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
  await expect(tools).toBeVisible();
  await expectDistinctTools(tools);
  expect(await tools.getByRole("group").evaluateAll(groups => groups.map(group => group.getAttribute("aria-label"))))
    .toEqual(["编辑历史", "行内格式", "字号与颜色", "块与列表", "缩进与换行", "插入内容"]);
  expect(await tools.getByRole("group", { name: "插入内容" }).getByRole("button").evaluateAll(buttons =>
    buttons.map(button => button.getAttribute("aria-label")),
  )).toEqual(["插入图片地址", "上传图片", "插入表格"]);
  await dialog.locator(".ProseMirror p").first().click();
  await dialog.getByLabel("段落样式").selectOption("2");
  await expect(dialog.locator("h2")).toHaveText("引用第一段");
  await expect(page.locator(".note-editor blockquote h2")).toHaveText("引用第一段");
  await dialog.getByRole("button", { name: "增加缩进", exact: true }).click();
  await expect(page.locator(".note-editor blockquote")).toHaveAttribute("data-indent", "1");
  await dialog.getByRole("button", { name: "切换到阅读模式", exact: true }).click();
  await dialog.getByRole("button", { name: "关闭块工作区" }).click();
  await displayPreferences(page, { tabSize: 8, fontSize: 20 });
  await page.getByRole("button", { name: "放大阅读引用块" }).click();
  await expect(dialog.locator(".ProseMirror")).toHaveCSS("tab-size", "8");
  await expect(dialog.locator(".ProseMirror")).toHaveCSS("font-size", "20px");
});

test("弹层剪贴板降级在模态内部选择纯文本", async ({ page }) => {
  await fixture(page, true);
  await displayPreferences(page, { whitespace: "all" });
  await page.getByRole("button", { name: "放大阅读代码块" }).click();
  const dialog = page.getByRole("dialog", { name: "代码块工作区" });
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "write", { configurable: true, value: async () => { throw new Error("denied"); } });
    Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: async () => { throw new Error("denied"); } });
    document.execCommand = command => {
      const input = document.activeElement;
      if (command !== "copy" || !(input instanceof HTMLTextAreaElement) || !input.closest("dialog[open]")) return false;
      document.documentElement.dataset.fallbackCopy = input.value;
      return true;
    };
  });
  await dialog.getByRole("button", { name: "复制块", exact: true }).click();
  await expect(dialog).toContainText("已复制块（纯文本）");
  await expect(page.locator("html")).toHaveAttribute("data-fallback-copy", "const answer = 42;\nconsole.log(answer);");
  await dialog.getByRole("button", { name: "复制代码", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-fallback-copy", "const answer = 42;\nconsole.log(answer);");
});

test("代码块编辑模式保持语法高亮且不显示空闲保存提示", async ({ page }) => {
  await fixture(page);
  const sourceCopy = page.locator(".note-editor .code-block-wrap").getByRole("button", { name: "复制代码", exact: true });
  const copyBounds = (await sourceCopy.boundingBox())!;
  expect(copyBounds.width).toBeCloseTo(copyBounds.height, 0);
  await page.getByRole("button", { name: "放大阅读代码块" }).click();
  const dialog = page.getByRole("dialog", { name: "代码块工作区" });
  await dialog.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
  await expect(dialog.locator(".cm-content .hljs-keyword").filter({ hasText: "const" }).first()).toBeVisible();
  await expect(dialog.getByText("已存本机", { exact: true })).toHaveCount(0);
});

test.describe("触屏块工作区", () => {
  test.use({ viewport: { width: 390, height: 760 }, hasTouch: true });
  test("代码块标题工具换行后删除与关闭仍靠右，取消后继续编辑", async ({ page }) => {
    await fixture(page);
    await page.getByRole("button", { name: "放大阅读代码块" }).tap();
    const dialog = page.getByRole("dialog", { name: "代码块工作区" });
    await dialog.getByRole("button", { name: "切换到编辑模式" }).tap();
    await expect(dialog.locator(".cm-content")).toBeVisible();
    await page.evaluate(() => {
      document.documentElement.classList.remove("theme-light");
      document.documentElement.classList.add("theme-dark");
    });
    await dialog.getByRole("button", { name: "删除此块" }).tap();
    const confirmation = dialog.getByRole("button", { name: "确认删除" });
    await expect(confirmation).toBeInViewport({ ratio: 1 });
    const box = (await dialog.boundingBox())!;
    const close = (await dialog.getByRole("button", { name: "关闭块工作区" }).boundingBox())!;
    expect(box.x + box.width - close.x - close.width).toBeLessThan(16);
    await dialog.screenshot({ path: test.info().outputPath("delete-dark.png") });
    await dialog.getByRole("button", { name: "取消" }).tap();
    await expect(dialog.locator(".cm-content")).toHaveAttribute("contenteditable", "true");
    await expect(dialog.locator(".cm-content")).toContainText("const answer = 42;");
  });

  test("块模式删除在窄屏各界面风格下就地确认，不挤压正文或误触关闭", async ({ page }) => {
    await fixture(page);
    await page.getByRole("button", { name: "放大阅读引用块" }).tap();
    const dialog = page.getByRole("dialog", { name: "引用块工作区" });
    const remove = dialog.getByRole("button", { name: "删除此块", exact: true });
    const prompt = dialog.getByRole("group", { name: "确认删除此块？" });
    for (const style of ["classic", "calm", "calm-compact", "paper", "minimal", "nine-rings", "mono-aware", "yugen", "wabi-sabi"]) {
      await page.locator("html").evaluate((html, style) => html.setAttribute("data-interface-style", style), style);
      const before = await dialog.locator(".block-workspace-body").boundingBox();
      await remove.tap();
      await expect(prompt).toBeVisible();
      expect(await dialog.locator(".block-workspace-body").boundingBox()).toEqual(before);
      expect(await dialog.evaluate(element => {
        const box = element.getBoundingClientRect();
        const [find, remove, close] = ["块内查找", "删除此块", "关闭块工作区"].map(label =>
          element.querySelector(`button[aria-label="${label}"]`)!.getBoundingClientRect());
        const prompt = element.querySelector(".block-workspace-delete-confirm")!.getBoundingClientRect();
        return find.right <= remove.left && remove.right < close.left && close.right < box.right
          && remove.width === find.width && remove.height === close.height && close.y === remove.y
          && prompt.left >= box.left && prompt.right <= box.right && prompt.top > close.bottom && prompt.bottom < box.bottom;
      }), style).toBe(true);
      if (style === "classic" || style === "mono-aware") await dialog.screenshot({ path: test.info().outputPath(`delete-${style}.png`) });
      await prompt.getByRole("button", { name: "取消" }).tap();
      await expect(prompt).toHaveCount(0);
    }
    await remove.tap();
    await prompt.getByRole("button", { name: "确认删除" }).tap();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".note-editor .ProseMirror")).not.toContainText("引用第一段");
  });
  test("背景和块空白不关闭，行号开关可用且入口不残留焦点", async ({ page }) => {
    await fixture(page);
    for (const name of ["代码块", "引用块"]) {
      const opener = page.getByRole("button", { name: `放大阅读${name}` });
      await opener.tap();
      const dialog = page.getByRole("dialog", { name: `${name}工作区` });
      await expect(dialog).toBeVisible();
      await expect(opener).not.toBeFocused();
      const spacing = await dialog.evaluate(element => {
        const box = element.getBoundingClientRect();
        const viewport = window.visualViewport!;
        const safeTop = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--safe-top")) || 0;
        return {
          top: box.top - viewport.offsetTop - safeTop,
          bottom: viewport.offsetTop + viewport.height - box.bottom,
          blur: getComputedStyle(element, "::backdrop").getPropertyValue("backdrop-filter")
            || getComputedStyle(element, "::backdrop").getPropertyValue("-webkit-backdrop-filter"),
        };
      });
      expect(spacing.top).toBeCloseTo(28, 0);
      expect(spacing.bottom).toBeCloseTo(24, 0);
      expect(spacing.blur).toBe("blur(2px)");
      expect((await dialog.locator(".block-workspace-header").boundingBox())!.height).toBeLessThanOrEqual(40);
      await page.mouse.click(1, 300);
      await expect(dialog).toBeVisible();
      const body = (await dialog.locator(".block-workspace-body").boundingBox())!;
      await page.mouse.click(body.x + body.width / 2, body.y + body.height - 10);
      await expect(dialog).toBeVisible();
      if (name === "代码块") {
        await dialog.getByRole("button", { name: "显示代码行号", exact: true }).click();
        await expect(dialog.locator(".code-block-gutter")).toBeVisible();
        await dialog.getByRole("button", { name: "隐藏代码行号", exact: true }).click();
        await expect(dialog.locator(".code-block-gutter")).toBeHidden();
      }
      await dialog.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
      await page.mouse.click(1, 300);
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(opener).not.toBeFocused();
    }
  });
  test("键盘压缩可视区域后关闭按钮仍可点击", async ({ page }) => {
    await fixture(page);
    await page.getByRole("button", { name: "放大阅读代码块" }).click();
    const dialog = page.getByRole("dialog", { name: "代码块工作区" });
    await dialog.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
    await dialog.locator(".cm-content").click();
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport!, "height", { configurable: true, value: 260 });
      window.visualViewport!.dispatchEvent(new Event("resize"));
    });
    const close = dialog.getByRole("button", { name: "关闭块工作区" });
    await expect.poll(async () => {
      const bounds = (await close.boundingBox())!;
      return bounds.y >= 0 && bounds.y + bounds.height <= 260;
    }).toBe(true);
    expect(await dialog.locator(".block-workspace-body").evaluate(element => element.clientHeight)).toBeGreaterThan(0);
    const bounds = (await dialog.boundingBox())!;
    expect(260 - bounds.y - bounds.height).toBeCloseTo(24, 0);
    await expect(dialog).toHaveCSS("padding-bottom", "8px");
    await page.screenshot({ path: test.info().outputPath("nr-block-workspace-keyboard.png") });
    await close.click();
    await expect(dialog).toHaveCount(0);
  });
});

test("过期代码草稿保留并阻止覆盖外部更新，重新载入后可继续编辑", async ({ page }) => {
  await fixture(page);
  await page.getByRole("button", { name: "放大阅读代码块" }).click();
  const dialog = page.getByRole("dialog", { name: "代码块工作区" });
  await dialog.getByRole("button", { name: "切换到编辑模式", exact: true }).click();
  await expect(dialog.locator(".cm-content")).toBeVisible();
  await page.evaluate(async () => {
    const source = (document.querySelector(".note-editor .ProseMirror") as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { EditorView } = await load("/node_modules/@codemirror/view/dist/index.js") as typeof import("@codemirror/view");
    const cm = EditorView.findFromDOM(document.querySelector(".block-workspace .cm-editor")!)!;
    let position = -1;
    source.state.doc.descendants((node, pos) => { if (position < 0 && node.type.name === "codeBlock") position = pos; });
    const node = source.state.doc.nodeAt(position)!;
    source.view.dispatch(source.state.tr.replaceWith(position + 1, position + node.nodeSize - 1, source.schema.text("external content")));
    // Input arriving before React delivers the new source value.
    cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: "local draft" } });
  });
  await expect(dialog.getByRole("alert")).toContainText("复制草稿");
  await expect(dialog.getByRole("button", { name: "删除此块" })).toBeDisabled();
  await expect(dialog.locator(".cm-content")).toHaveText("local draft");
  await expect(page.locator(".note-editor pre code")).toHaveText("external content");
  await dialog.getByRole("button", { name: "关闭块工作区" }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "放弃草稿并重新载入原块" }).click();
  await expect(dialog.locator(".cm-content")).toHaveText("external content");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "删除此块" })).toBeEnabled();
});
