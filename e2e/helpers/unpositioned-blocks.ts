import { expect, type Locator } from "@playwright/test";
import type { Editor } from "@tiptap/core";

/** WebKit splits an emptied, positioned block when IME composition commits. */
export async function expectUnpositionedTextBlocks(body: Locator) {
  await body.evaluate(element => {
    (element as HTMLElement & { editor: Editor }).editor.commands.setContent(
      "<h2>标题</h2><p>正文</p><ul><li><p>条目</p></li></ul><ol><li><p>编号</p></li></ol><p>结尾</p>", true);
  });
  const wash = body.page().locator(".active-block-wash");
  for (const tag of ["h2", "p", "ul", "ol"]) {
    const block = body.locator(`:scope > ${tag}`).first();
    await block.click();
    await expect(block).toHaveClass(/\bProseMirror-activeline\b/);
    await expect(block).toHaveCSS("position", "static");
    expect(await block.evaluate(element => getComputedStyle(element, "::before").content)).toBe("none");
    await expect.poll(() => block.evaluate(element => {
      const layer = element.closest(".editor-content-shell")!.querySelector<HTMLElement>(".active-block-wash");
      if (!layer || layer.hidden) return Infinity;
      const a = element.getBoundingClientRect(), b = layer.getBoundingClientRect();
      return Math.max(Math.abs(a.top - b.top), Math.abs(a.left - b.left), Math.abs(a.width - b.width), Math.abs(a.height - b.height));
    })).toBeLessThan(1);
    await expect(wash).toHaveCSS("pointer-events", "none");
  }
  expect(await wash.evaluate(layer => Boolean(layer.compareDocumentPosition(layer.parentElement!.querySelector(".ProseMirror")!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await expect(body).toHaveCSS("position", "relative");
  const heading = body.locator(":scope > h2");
  await expect(heading).toHaveCSS("position", "static");
  const offset = await heading.evaluate(element => {
    const host = element.querySelector(".editor-fold-host")!.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const gutter = parseFloat(style.getPropertyValue("--editor-gutter-width")) + parseFloat(style.getPropertyValue("--editor-gutter-text-gap"));
    return { top: Math.abs(host.top - box.top), left: Math.abs(box.left - host.left - gutter) };
  });
  expect(offset.top).toBeLessThan(1);
  expect(offset.left).toBeLessThan(1);
}
