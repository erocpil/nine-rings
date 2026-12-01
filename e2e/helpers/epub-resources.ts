import { expect, type FrameLocator } from "@playwright/test";

export async function expectOfflineEpubResources(frame: FrameLocator) {
  await expect(frame.owner()).toHaveAttribute("sandbox", "allow-scripts");
  await expect(frame.locator("#resource-fixture")).toBeAttached();
  const artwork = frame.getByRole("img", { name: "书内插图", exact: true });
  await expect.poll(() => artwork.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBe(16);
  await expect(artwork).not.toHaveAttribute("onload");
  await expect(frame.locator("#resource-fixture svg rect")).toHaveCount(1);
  await expect(frame.locator("script, base, meta[http-equiv='refresh'], object")).toHaveCount(0);
  await expect(frame.locator("#fixture-external-link")).not.toHaveAttribute("href");
  await expect(frame.locator("#fixture-font")).toHaveCSS("font-family", /FixtureTypewriter/);
  await expect.poll(() => frame.locator("html").evaluate(async html => {
    const [font] = await html.ownerDocument.fonts.load('16px "FixtureTypewriter"');
    return font?.status;
  })).toBe("loaded");
  const audio = frame.locator("#fixture-audio");
  await expect(audio).toHaveAttribute("src", /^blob:/);
  await expect.poll(() => audio.evaluate(element => (element as HTMLAudioElement).duration)).toBeCloseTo(0.5, 2);
}
