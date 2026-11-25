import { expect, test } from "@playwright/test";
import { createBlankDocument, setRenderedFixture } from "../helpers/document";
import { expectHeadingOutlineContrast } from "../helpers/outline-colors";

const fixture = {
  type: "doc",
  content: Array.from({ length: 6 }, (_, i) => [
    { type: "heading", attrs: { level: i + 1 }, content: [{ type: "text", text: `Level ${i + 1}` }] },
    { type: "paragraph", content: [{ type: "text", text: `Body ${i + 1}` }] },
  ]).flat(),
};

for (const virtual of [false, true]) test(`Nine Rings 目录的默认配色与关闭、自定义模式相容 virtual=${virtual}`, async ({ page }) => {
  if (virtual) await page.addInitScript(() => localStorage.setItem("nr:experimentalReadonlyRendering", "true"));
  await createBlankDocument(page);
  await setRenderedFixture(page, fixture);
  if (virtual) {
    await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
    await expect(page.locator("[data-virtual-reader]")).toBeVisible();
  }
  const outline = page.getByRole("button", { name: "文档目录", exact: true });
  if (await outline.getAttribute("data-pinned") !== "true") await outline.click();
  const row = virtual ? '.vr-outline-row[data-hierarchy-level="1"] .vr-outline-title'
    : '.document-outline-list [data-hierarchy-level="1"] .document-outline-link';
  if (!virtual) await expectHeadingOutlineContrast(page.locator(".document-outline-list:visible"), "Nine Rings default");
  const app = page.locator(".app");
  const firstTitle = page.locator(`${row}:visible`);
  await expect(firstTitle).toHaveCSS("color", "rgb(23, 99, 95)");
  await app.evaluate(element => {
    (element as HTMLElement).dataset.hierarchyOutlineMode = "custom";
    (element as HTMLElement).style.setProperty("--hierarchy-outline-custom-1", "#123456");
  });
  await expect(firstTitle).toHaveCSS("color", "rgb(18, 52, 86)");
  await app.evaluate(element => { (element as HTMLElement).dataset.hierarchyOutlineMode = "off"; });
  await expect(firstTitle).not.toHaveCSS("color", "rgb(18, 52, 86)");
});
