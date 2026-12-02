import { expect, type Locator, type Page } from "@playwright/test";

export async function captureImageClipboard(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "write", { configurable: true, value: async (items: ClipboardItem[]) => {
      const image = await items[0].getType("image/png");
      const header = new DataView(await image.slice(0, 24).arrayBuffer());
      Object.assign(window, { copiedImage: {
        type: image.type, signature: header.getUint32(0), width: header.getUint32(16), height: header.getUint32(20),
      } });
    } });
  });
  return () => page.evaluate(() => (window as Window & { copiedImage?: unknown }).copiedImage);
}

export async function viewDocumentImage(page: Page, image: Locator, width: number) {
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(width);
  await image.hover();
  await image.locator("..").getByRole("button", { name: "查看图片", exact: true }).click();
  const viewer = page.getByRole("dialog", { name: "图片查看器" });
  await expect(viewer).toBeVisible();
  await expect.poll(() => viewer.locator(".image-viewer-viewport img").evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(width);
  return viewer;
}
