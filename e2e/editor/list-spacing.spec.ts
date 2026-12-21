import { pressLineBoundary } from "../helpers/keyboard";
import { createBlankDocument, setRenderedFixture } from "../helpers/document";
import { expect, test } from "@playwright/test";
import type { Editor } from "@tiptap/core";

test("有序列表首行对齐块号，单段不增高，多段保留段间距", async ({ page }) => {
  await createBlankDocument(page);
  await setRenderedFixture(page, '<ul><li><p>单段</p></li></ul><ol data-list-spread="true"><li><p>单段</p></li><li><p>第一段</p><p>第二段</p></li></ol>');
  const editor = page.locator(".note-editor:visible .ProseMirror");
  const unordered = editor.locator(":scope > ul > li");
  const items = editor.locator(":scope > ol > li");
  await expect(items).toHaveCount(2);
  const bullet = (await unordered.boundingBox())!;
  const single = (await items.first().boundingBox())!;
  expect(Math.abs(single.height - bullet.height)).toBeLessThanOrEqual(1);
  const multi = (await items.last().boundingBox())!;
  const paragraphs = items.last().locator(":scope > p");
  const first = (await paragraphs.first().boundingBox())!;
  const last = (await paragraphs.last().boundingBox())!;
  expect(Math.abs(first.y - multi.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(last.y + last.height - multi.y - multi.height)).toBeLessThanOrEqual(1);
  expect(last.y - first.y - first.height).toBeGreaterThan(0);
});

for (const readonly of [false, true]) {
  test(`紧凑列表保留编号列、嵌套及自定义间距 ${readonly ? "只读" : "编辑"}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const editor = page.locator(".note-editor .ProseMirror");
    await expect(editor).toBeVisible({ timeout: 15000 });
    await editor.evaluate((element, readonly) => {
      const instance = (element as HTMLElement & { editor: Editor }).editor;
      const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
      const item = (text: string) => ({ type: "listItem", content: [paragraph(text)] });
      instance.commands.setContent({ type: "doc", content: [
        paragraph("列表前的正文"),
        { type: "bulletList", content: [item("第一项很长的正文需要在窄屏幕换行，以确认续行保持与第一行相同的文字起点。"),
          { type: "listItem", content: [paragraph("第二项"), { type: "orderedList", attrs: { start: 26 }, content: [item("嵌套编号"), item("嵌套编号二")] }] }] },
        { type: "orderedList", content: [item("有序第一项"), item("有序第二项")] },
        { type: "orderedList", attrs: { start: 99 }, content: [item("九十九"), item("一百")] },
      ] });
      instance.setEditable(!readonly);
    }, readonly);
    const original = await editor.evaluate(el => (el as HTMLElement & { editor: Editor }).editor.getJSON());
    for (const indent of [1, 1.25, 2.5]) {
      for (const gap of [0.1, 0.35, 0.8]) {
        const geometry = await editor.evaluate((element, { indent, gap }) => {
          const root = element as HTMLElement;
          root.style.setProperty("--editor-list-indent", `${indent}em`);
          root.style.setProperty("--editor-list-marker-gap", `${gap}em`);
          const paragraphLeft = root.querySelector("p")!.getBoundingClientRect().left;
          return Array.from(root.querySelectorAll("ul, ol")).map(list => {
            const item = list.querySelector(":scope > li")!;
            const style = getComputedStyle(list);
            const marker = getComputedStyle(item, "::before");
            const itemStyle = getComputedStyle(item);
            const padding = parseFloat(style.paddingInlineStart);
            const font = parseFloat(style.fontSize);
            return {
              topLevel: list.parentElement === root,
              left: list.getBoundingClientRect().left - paragraphLeft,
              textInset: item.getBoundingClientRect().left - list.getBoundingClientRect().left,
              padding, font, gap: parseFloat(itemStyle.columnGap),
              markerColumn: parseFloat(itemStyle.gridTemplateColumns.split(" ")[0]),
              markerLeft: list.tagName === "OL"
                ? item.getBoundingClientRect().left - list.getBoundingClientRect().left
                : item.getBoundingClientRect().right - parseFloat(marker.right) - parseFloat(marker.width) - list.getBoundingClientRect().left,
              bullet: list.tagName === "UL",
              counter: style.counterReset,
              decimal: style.getPropertyValue("--editor-ordered-decimal-column").trim(),
              native: getComputedStyle(item, "::marker").content,
            };
          });
        }, { indent, gap });
        for (const list of geometry) {
          if (list.topLevel) expect(list.left).toBeCloseTo(0, 1);
          expect(list.textInset).toBeCloseTo(list.padding, 1);
          expect(list.markerLeft).toBeGreaterThanOrEqual(-1);
          if (list.bullet) {
            expect(list.padding).toBeGreaterThanOrEqual(indent * list.font - 0.1);
            expect(list.markerLeft).toBeCloseTo(list.padding - (gap + 0.5) * list.font, 1);
          } else {
            expect(list.markerLeft).toBeCloseTo(list.padding, 1);
          }
          expect(list.native).toBe('""');
        }
        expect(geometry.at(-1)!.decimal).toBe("4ch");
        expect(geometry.at(-1)!.counter).toContain("98");
      }
    }
    expect(await editor.evaluate(el => (el as HTMLElement & { editor: Editor }).editor.getJSON())).toEqual(original);
    await editor.evaluate(el => {
      (el as HTMLElement).style.removeProperty("--editor-list-indent");
      (el as HTMLElement).style.removeProperty("--editor-list-marker-gap");
    });
    await page.screenshot({ path: test.info().outputPath(`nr-list-spacing-${readonly ? "read" : "edit"}.png`) });
    if (!readonly) {
      for (const tag of ["ul", "ol"]) {
        await editor.locator(`:scope > ${tag} > li > p`).nth(1).click();
        await pressLineBoundary(page, "end");
        const before = await editor.evaluate(el => (el as HTMLElement & { editor: Editor }).editor.getJSON());
        await page.keyboard.press("Tab");
        await expect(editor.locator(`:scope > ${tag} > li > ${tag}`)).toHaveCount(1);
        await page.keyboard.press("Shift+Tab");
        expect(await editor.evaluate(el => (el as HTMLElement & { editor: Editor }).editor.getJSON())).toEqual(before);
        const count = await editor.locator(`:scope > ${tag} > li`).count();
        await page.keyboard.press("Enter");
        await expect(editor.locator(`:scope > ${tag} > li`)).toHaveCount(count + 1);
        await page.keyboard.press("Backspace");
        await expect(editor.locator(`:scope > ${tag} > li`)).toHaveCount(count);
      }
    }
  });
}
