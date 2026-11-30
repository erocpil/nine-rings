import type { Editor } from "@tiptap/core";
import { createBlankDocument } from "../helpers/document";
import { sourceInfo, replaceSource } from "../helpers/source-editor";
import { expect, test, type Page, type Locator } from "@playwright/test";

async function appendToParagraph(paragraph: Locator, page: Page) {
  // End moves to the visual line end on Linux; narrow paragraphs can wrap
  // inside a word. This test edits the paragraph end, not native key behavior.
  await paragraph.evaluate(element => {
    const editor = (element.closest(".ProseMirror") as HTMLElement & { editor: Editor }).editor;
    editor.commands.focus(editor.view.posAtDOM(element, element.childNodes.length));
  });
  await expect.poll(() => paragraph.evaluate(element => {
    const editor = (element.closest(".ProseMirror") as HTMLElement & { editor: Editor }).editor;
    const selection = window.getSelection();
    const end = editor.view.posAtDOM(element, element.childNodes.length);
    return editor.view.hasFocus() && editor.state.selection.from === end
      && !!selection?.anchorNode
      && editor.view.posAtDOM(selection.anchorNode, selection.anchorOffset) === end;
  })).toBe(true);
  await page.keyboard.insertText("！");
}

async function seed(page: Page, readonly = false) {
  await page.goto("/");
  await expect(page.locator(".ProseMirror")).toBeVisible();
  await page.evaluate(async readonly => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { api } = await load("/src/lib/api.ts");
    const { buildTextImportInput } = await load("/src/lib/markdown-import.ts");
    const { useNotesStore } = await load("/src/stores/useNotesStore.ts");
    const input = buildTextImportInput({ fileName: "任务列表.md", source: "- [ ] 待处理 **重点**\n  - [x] 已完成\n- 普通列表\n\n转义 \\[文字\\] 与 `\\[代码\\]`\n" }, { mode: "document", storagePath: "references/任务测试", date: useNotesStore.getState().currentDate });
    const note = await api.notes.create(input);
    if (readonly) await api.notes.update(note.id, { readonly: true });
    useNotesStore.getState().selectNote(await api.notes.get(note.id));
    localStorage.setItem("nr:experimentalReadonlyRendering", String(readonly));
  }, readonly);
  await expect(page.locator(".editor-content")).toContainText("待处理");
  await page.reload();
  await expect(page.locator(".editor-content")).toContainText("待处理");
}

test("渲染编辑输入 Markdown 待办标记会建立任务，而转义和链接保留原义", async ({ page }) => {
  await createBlankDocument(page, "输入 Markdown 待办");
  const editor = page.locator(".ProseMirror:visible");
  await editor.pressSequentially("- [ ] ");
  await expect(editor.getByRole("checkbox")).toHaveAttribute("aria-checked", "false");
  await page.keyboard.insertText("待办正文");
  await page.getByRole("button", { name: "源码", exact: true }).click();
  const source = page.getByRole("textbox", { name: "Markdown 源码", exact: true });
  await expect.poll(async () => (await sourceInfo(source)).value).toContain("- [ ] 待办正文");
  const markdown = String.raw`- \[ \] 字面标记
- [x](https://example.com)
- [ ]`;
  await replaceSource(source, markdown);
  await page.getByRole("button", { name: "渲染", exact: true }).click();
  await expect(editor.getByRole("checkbox")).toHaveCount(1);
  await expect(editor.getByText("[ ] 字面标记", { exact: true })).toBeVisible();
  await expect(editor.getByRole("link", { name: "x", exact: true })).toBeVisible();
});

for (const width of [390, 1280]) {
  test(`任务列表渲染、源码编辑与反复切换不累积转义 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await seed(page);
    const editor = page.locator(".ProseMirror");
    const unchecked = editor.locator('li[data-task-checked="false"]');
    const checked = editor.locator('li[data-task-checked="true"]');
    await expect(unchecked).toHaveCount(1);
    await expect(checked).toHaveCount(1);
    expect(await unchecked.evaluate(el => getComputedStyle(el, "::before").content)).toContain("☐");
    expect(await checked.evaluate(el => getComputedStyle(el, "::before").content)).toContain("☑");
    await unchecked.locator(':scope > [role="checkbox"]').click();
    await expect(editor.locator('li[data-task-checked="true"]')).toHaveCount(2);
    await editor.click();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(unchecked).toHaveCount(1);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(editor.locator('li[data-task-checked="true"]')).toHaveCount(2);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(unchecked).toHaveCount(1);
    await appendToParagraph(unchecked.locator(":scope > p"), page);
    const source = page.getByRole("textbox", { name: "Markdown 源码", exact: true });
    for (let i = 0; i < 5; i++) {
      await page.getByRole("button", { name: "源码", exact: true }).click();
      await expect(editor).toHaveCount(0);
      await expect(source).toBeVisible();
      await expect.poll(async () => (await sourceInfo(source)).value).toContain("- [ ] 待处理");
      const value = (await sourceInfo(source)).value;
      expect(value).toContain("- [ ] 待处理");
      expect(value).toContain("  - [x] 已完成");
      expect(value).not.toContain("\\\\[");
      expect(value).not.toContain("- \\[ ");
      await replaceSource(source, value.replace(/已完成[！]*/, "已完成" + "！".repeat(i + 1)));
      await page.getByRole("button", { name: "渲染", exact: true }).click();
      await expect(unchecked).toHaveCount(1);
      await expect(checked).toHaveCount(1);
      await expect(editor).toContainText("转义 [文字]");
      await expect(editor.locator("code")).toHaveText("\\[代码\\]");
      // Force serialization from the rich editor, not the retained source spelling.
      await appendToParagraph(unchecked.locator(":scope > p"), page);
    }
    await expect(page.locator(".save-status-saved")).toBeVisible();
    await page.reload();
    await expect(unchecked).toHaveCount(1);
    await expect(checked).toHaveCount(1);
  });
}

test("只读局部渲染保留任务标记及源码", async ({ page }) => {
  await seed(page, true);
  const content = page.locator(".editor-content");
  await expect(content.locator('li[data-task-checked="false"]')).toHaveCount(1);
  await expect(content.locator('li[data-task-checked="true"]')).toHaveCount(1);
  await page.getByRole("button", { name: "源码", exact: true }).click();
  await expect.poll(async () => (await sourceInfo(page.getByRole("textbox", { name: "Markdown 源码", exact: true }))).value).toMatch(/- \[ \] 待处理/);
  await page.getByRole("button", { name: "渲染", exact: true }).click();
  await expect(content.locator('li[data-task-checked="true"]')).toHaveCount(1);
});

test("历史任务转义必须确认并保存快照，快照失败不改正文", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: "源码", exact: true }).click();
  const source = page.getByRole("textbox", { name: "Markdown 源码", exact: true });
  const polluted = String.raw`- \[ \] 待修复`;
  await replaceSource(source, polluted);
  await page.keyboard.press("Escape");
  await page.mouse.move(1100, 700);
  await page.getByRole("button", { name: "扫描历史任务转义" }).click();
  const preview = page.getByRole("region", { name: "转义修复预览" });
  const apply = page.getByRole("button", { name: "保存快照并修复所选项" });
  await expect(apply).toBeDisabled();
  await preview.getByRole("checkbox").check();
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { api } = await load("/src/lib/api.ts");
    const checkpoint = api.versions.checkpoint;
    const id = localStorage.getItem("nr:lastNote");
    api.versions.checkpoint = async (noteId: string) => {
      if (noteId !== id) return checkpoint(noteId);
      api.versions.checkpoint = checkpoint; throw new Error("快照测试失败");
    };
  });
  await apply.click();
  await expect(preview.getByRole("alert")).toContainText("快照测试失败");
  await expect.poll(async () => (await sourceInfo(source)).value).toEqual(polluted);
  await apply.click();
  await expect(preview).toHaveCount(0);
  await expect.poll(async () => (await sourceInfo(source)).value).toEqual("- [ ] 待修复");
  const snapshots = await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { api } = await load("/src/lib/api.ts");
    const { useNotesStore } = await load("/src/stores/useNotesStore.ts");
    return JSON.stringify(await api.versions.list(useNotesStore.getState().selectedNote.id));
  });
  expect(snapshots).toContain("待修复");
  await page.getByRole("button", { name: "渲染", exact: true }).click();
  await expect(page.locator('li[data-task-checked="false"]')).toHaveCount(1);
});

test("完整只读渲染不能修改任务状态", async ({ page }) => {
  await seed(page);
  await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  const task = page.locator('.ProseMirror [role="checkbox"]').first();
  await expect(task).toBeDisabled();
  await task.dispatchEvent("click");
  await expect(task).toHaveAttribute("aria-checked", "false");
});

test.describe("任务触控", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("轻点和键盘空格各切换一次", async ({ page }) => {
    await seed(page);
    const task = page.locator('.ProseMirror [role="checkbox"]').first();
    await task.tap();
    await expect(task).toHaveAttribute("aria-checked", "true");
    await task.focus();
    await page.keyboard.press("Space");
    await expect(task).toHaveAttribute("aria-checked", "false");
    await expect(task).toBeFocused();
    await page.keyboard.press("Space");
    await expect(task).toHaveAttribute("aria-checked", "true");
  });
});
