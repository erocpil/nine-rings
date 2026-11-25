import { expect, type Locator } from "@playwright/test";

export const headingOutlineMarkdown = Array.from({ length: 6 }, (_, index) =>
  `${"#".repeat(index + 1)} Level ${index + 1}\n\nBody ${index + 1}\n`).join("\n");

export async function expectHeadingOutlineContrast(list: Locator, theme: string) {
  await expect(list.locator(".document-outline-item[data-hierarchy-level]")).toHaveCount(6);
  const colors = await list.evaluate(element => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const paint = canvas.getContext("2d")!;
    const draw = (color: string) => {
      if (!color) return;
      paint.fillStyle = color;
      paint.fillRect(0, 0, 1, 1);
    };
    const luminance = () => {
      const [r, g, b] = Array.from(paint.getImageData(0, 0, 1, 1).data, value => {
        const s = value / 255;
        return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
      });
      return .2126 * r + .7152 * g + .0722 * b;
    };
    const surfaces: string[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      surfaces.unshift(getComputedStyle(node).backgroundColor);
    }
    return Array.from(element.querySelectorAll<HTMLElement>(".document-outline-item[data-hierarchy-level]")).map(row => {
      const link = row.querySelector(".document-outline-link")!;
      const originallyCurrent = row.classList.contains("current");
      try {
        row.classList.remove("current");
        const color = getComputedStyle(link).color;
        const normal = getComputedStyle(row).backgroundColor;
        const hover = getComputedStyle(row).getPropertyValue("--hover-bg").trim();
        row.classList.add("current");
        const current = getComputedStyle(row).backgroundColor;
        const scores = [normal, hover, current].map(background => {
          paint.clearRect(0, 0, 1, 1);
          draw(getComputedStyle(document.documentElement).getPropertyValue("--bg").trim());
          surfaces.forEach(draw);
          draw(background);
          const bg = luminance();
          draw(color);
          const fg = luminance();
          return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
        });
        return { level: row.dataset.hierarchyLevel, color, minimum: Math.min(...scores) };
      } finally {
        row.classList.toggle("current", originallyCurrent);
      }
    });
  });
  expect(new Set(colors.map(row => row.color)).size).toBe(6);
  for (const row of colors) expect(row.minimum, `${theme} H${row.level} ${row.color}`).toBeGreaterThanOrEqual(4.5);
  return colors.map(row => row.color);
}
