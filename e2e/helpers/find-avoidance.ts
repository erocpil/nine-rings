import { expect, type Page } from "@playwright/test";

export const findAvoidanceLines = Array.from({ length: 120 }, (_, index) =>
  [0, 50, 60].includes(index) ? `needle ${index}` : `filler ${index}`);

async function expectUncovered(page: Page, count: string) {
  await expect(page.locator(".editor-find-count")).toHaveText(count);
  await expect.poll(() => page.evaluate(() => {
    const match = document.querySelector(".search-match-active");
    const panel = document.querySelector(".editor-find-bar");
    const root = match?.closest(".note-editor-scroll");
    if (!match || !panel || !root) return false;
    const a = match.getBoundingClientRect(), b = panel.getBoundingClientRect(), view = root.getBoundingClientRect();
    const apart = a.bottom <= b.top || a.top >= b.bottom || a.right <= b.left || a.left >= b.right;
    return apart && a.top >= view.top && a.bottom <= view.bottom;
  })).toBe(true);
}

export async function expectFindAvoidance(page: Page, replace: boolean) {
  await page.keyboard.press("Alt+f");
  const panel = page.locator(".editor-find-bar");
  await expect(panel).toBeVisible();
  if (replace) await panel.getByRole("button", { name: "显示替换", exact: true }).click();
  const input = panel.getByLabel("在当前文档中查找");
  const initial = (await panel.boundingBox())!;
  await input.fill("needle");
  await expect(panel.locator(".editor-find-count")).toHaveText("0/3");
  await input.press("Enter");
  await expectUncovered(page, "1/3");
  expect((await panel.boundingBox())!.y).toBeGreaterThan(initial.y + 100);
  await input.press("Enter");
  await expectUncovered(page, "2/3");

  // Drop the panel over the centered match; later navigation must avoid it.
  const match = (await page.locator(".search-match-active").boundingBox())!;
  const grip = (await panel.locator("[data-document-tool-grip]").boundingBox())!;
  const box = (await panel.boundingBox())!;
  await page.mouse.move(grip.x + 16, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + 16 + Math.max(8, match.x - 10) - box.x, grip.y + grip.height / 2 + match.y - box.height / 2 - box.y, { steps: 8 });
  await page.mouse.up();
  const dropped = (await panel.boundingBox())!;
  expect(Math.abs(dropped.y - initial.y)).toBeGreaterThan(20);
  for (const [key, count] of [["Enter", "3/3"], ["Shift+Enter", "2/3"], ["Enter", "3/3"]]) {
    await input.press(key);
    await expectUncovered(page, count);
    expect((await panel.boundingBox())!.y).toBeCloseTo(dropped.y, 0);
  }
  if (replace) {
    await panel.getByLabel("替换为", { exact: true }).fill("done");
    await input.press("Shift+Enter");
    await expectUncovered(page, "2/3");
    await panel.getByRole("button", { name: "替换当前", exact: true }).click();
    await expectUncovered(page, "2/2");
  }
  await input.press("Escape");
  await expect(panel).toHaveCount(0);
}
