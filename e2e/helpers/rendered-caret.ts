import { expect, type Locator } from "@playwright/test";

export const wrappedItem = "连续输入中文时同一段文字自动换行".repeat(12);

export async function expectWrappedCaret(root: Locator, browser: string, selector = "li p") {
  const paragraph = root.locator(selector).first();
  const caret = root.page().locator(".rendered-text-caret:visible");
  await expect(root).toBeEditable();
  const place = (line: number) => paragraph.evaluate(async (p, line) => {
    await document.fonts.ready;
    const node = p.firstChild as Text;
    const range = document.createRange();
    const lines = new Map<number, number[]>();
    for (let i = 0; i < node.length; ++i) {
      range.setStart(node, i);
      range.collapse(true);
      const y = range.getBoundingClientRect().top;
      if (!lines.has(y)) lines.set(y, []);
      lines.get(y)!.push(i);
    }
    const offsets = [...lines.values()][line];
    (p.closest(".ProseMirror") as HTMLElement).focus();
    getSelection()!.collapse(node, offsets[Math.floor(offsets.length / 2)]);
    return getSelection()!.getRangeAt(0).getBoundingClientRect().height;
  }, line);

  const transparent = "rgba(0, 0, 0, 0)";
  const native = async () => {
    await expect(caret).toHaveCount(0);
    await expect(root).not.toHaveCSS("caret-color", transparent);
  };
  const aligned = async () => {
    await expect(root).toHaveCSS("caret-color", transparent);
    await expect.poll(() => caret.evaluate(element => {
      const box = element.getBoundingClientRect();
      const rect = getSelection()!.getRangeAt(0).getBoundingClientRect();
      return Math.max(Math.abs(box.left + box.width / 2 - rect.x), Math.abs(box.y - rect.y), Math.abs(box.height - rect.height));
    })).toBeLessThan(1);
  };
  const first = await place(0);
  if (browser !== "webkit") {
    await place(1);
    return native();
  }
  await aligned();
  await root.evaluate(() => getSelection()!.modify("move", "right", "lineboundary"));
  await native();
  expect(await place(1)).toBe(first);
  await aligned();
  await root.page().keyboard.press("ArrowLeft");
  await aligned();
  const offset = await root.evaluate(() => getSelection()!.anchorOffset);
  await root.page().keyboard.insertText("测");
  await expect(paragraph).toHaveText(wrappedItem.slice(0, offset) + "测" + wrappedItem.slice(offset));
  await aligned();
  await root.page().keyboard.press("Backspace");
  await expect(paragraph).toHaveText(wrappedItem);
  await aligned();
  await root.dispatchEvent("compositionstart");
  await native();
  await root.dispatchEvent("compositionend");
  await aligned();
  await root.page().keyboard.press("Shift+ArrowLeft");
  await native();
  await place(0);
  await aligned();
  await root.blur();
  await native();
}
