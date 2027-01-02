import { expect, test } from "@playwright/test";
import { createBlankDocument } from "../helpers/document";

test("短选区仍显示悬停工具，全选移向只读按钮不挂载且不测大 Range 几何", async ({ page }) => {
  // Keep the fixture in-repo; absolute machine paths break CI.
  const markdown = Array.from({ length: 120 }, (_, index) =>
    `## Section ${index + 1}\n\n${"正文段落用于拉长选区几何测量。".repeat(16)}\n`,
  ).join("\n");
  await createBlankDocument(page, "选区悬停预算");
  const editor = page.locator(".note-editor .ProseMirror");
  await expect(editor).toBeVisible();
  await editor.evaluate(async (element, source) => {
    const { mdToDelta } = await import("/src/lib/md-parser.ts");
    const { deltaToProseMirror } = await import("/src/lib/delta-converter.ts");
    const instance = (element as HTMLElement & { editor: { commands: { setContent(doc: unknown, emitUpdate?: boolean): boolean; setTextSelection(range: { from: number; to: number }): boolean }; view: { focus(): void } } }).editor;
    instance.commands.setContent(deltaToProseMirror(mdToDelta(source)), true);
  }, markdown);

  const readonlyButton = page.getByRole("button", { name: /设置只读|设为只读/ }).first();
  await expect(readonlyButton).toBeVisible();

  // Short selection still opens the floating toolbar.
  await editor.evaluate(element => {
    const instance = (element as HTMLElement & { editor: { commands: { setTextSelection(range: { from: number; to: number }): boolean }; view: { focus(): void } } }).editor;
    instance.commands.setTextSelection({ from: 1, to: 12 });
    instance.view.focus();
  });
  const shortBox = await editor.evaluate(element => {
    const selection = document.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const rect = range?.getBoundingClientRect();
    return rect ? { x: rect.left + Math.min(20, Math.max(4, rect.width / 2)), y: rect.top + rect.height / 2 } : null;
  });
  expect(shortBox).toBeTruthy();
  await page.mouse.move(shortBox!.x, shortBox!.y);
  const hover = page.getByRole("toolbar", { name: "选区编辑工具", exact: true });
  await expect(hover).toBeVisible();

  await page.evaluate(() => {
    const state = { rangeRectCount: 0, hoverMounts: 0 };
    (window as unknown as { __hoverBudgetDiag: typeof state }).__hoverBudgetDiag = state;
    const original = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = function patched(this: Range) {
      state.rangeRectCount += 1;
      return original.call(this);
    };
    const observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.classList.contains("selection-hover-toolbar")) {
            state.hoverMounts += 1;
          }
        }
      }
    });
    observer.observe(document.body, { childList: true });
    (window as unknown as { __hoverBudgetDiagCleanup: () => typeof state }).__hoverBudgetDiagCleanup = () => {
      observer.disconnect();
      Range.prototype.getBoundingClientRect = original;
      return { ...state };
    };
  });

  await editor.click();
  await page.keyboard.press("Meta+A");
  await expect(hover).toHaveCount(0);

  const editorBox = (await editor.boundingBox())!;
  const buttonBox = (await readonlyButton.boundingBox())!;
  await page.mouse.move(editorBox.x + editorBox.width * 0.4, editorBox.y + Math.min(240, editorBox.height * 0.35));
  await page.mouse.move(buttonBox.x + buttonBox.width / 2, buttonBox.y + buttonBox.height / 2, { steps: 30 });
  await page.waitForTimeout(200);

  await expect(hover).toHaveCount(0);
  const diag = await page.evaluate(() => (window as unknown as { __hoverBudgetDiagCleanup: () => { rangeRectCount: number; hoverMounts: number } }).__hoverBudgetDiagCleanup());
  expect(diag.hoverMounts).toBe(0);
  // Before the fix, select-all pointer paths called getBoundingClientRect dozens of times.
  expect(diag.rangeRectCount).toBeLessThan(8);
});
