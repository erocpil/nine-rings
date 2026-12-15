import { expect, type Locator } from "@playwright/test";

export async function expectRenderedTailSelection(last: Locator) {
  const page = last.page();
  await expect(last).toBeVisible();
  const point = await last.evaluate(p => {
    const range = document.createRange();
    range.selectNodeContents(p);
    const text = range.getBoundingClientRect();
    const x = text.left + 1, y = text.top + text.height / 2;
    const blank = p.getBoundingClientRect().bottom + 120;
    const target = document.elementFromPoint(x, blank)!;
    return { x, y, blank, insideBody: target.closest(".ProseMirror, .vr-body") !== null };
  });
  expect(point.insideBody).toBe(false);

  const drag = async (from: number, to: number) => {
    await page.mouse.move(point.x, from);
    await page.mouse.down();
    await page.mouse.move(point.x, to, { steps: 10 });
    await page.mouse.up();
  };
  const selection = () => page.evaluate(() => window.getSelection()?.toString().trim());
  // Unlocking a disk document may restore the previous read-only selection.
  await page.mouse.click(point.x, point.y);
  await expect.poll(selection).toBe("");
  await drag(point.blank, point.y);
  expect(await selection()).toBe("");
  await drag(point.y, point.blank);
  await expect.poll(selection).toBe("Last selectable line");
  const overflow = () => last.evaluate(p => {
    const text = window.getSelection()!.getRangeAt(0);
    return text.getBoundingClientRect().bottom - p.getBoundingClientRect().bottom;
  });
  expect(await overflow()).toBeLessThanOrEqual(1);
  await page.mouse.click(point.x + 10, point.y, { clickCount: 3 });
  // Native multi-click granularity can be a word or the full paragraph.
  await expect.poll(selection).toMatch(/^Last(?: selectable line)?$/);
  expect(await overflow()).toBeLessThanOrEqual(1);
}
