import { expect, type Locator, type Page } from "@playwright/test";
import { measureDocumentRail } from "./document";

export async function clickOutlineRowWithoutCentering(list: Locator) {
  await list.evaluate(element => { element.scrollTop = 480; });
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(400);
  const index = await list.evaluate(element => {
    const viewport = element.getBoundingClientRect();
    return Array.from(element.querySelectorAll<HTMLElement>("[data-outline-index]")).find(row => {
      const rect = row.getBoundingClientRect();
      return row.getAttribute("aria-current") !== "location" &&
        rect.top > viewport.top + 20 && rect.bottom < viewport.top + viewport.height / 3;
    })?.dataset.outlineIndex;
  });
  expect(index).toBeDefined();
  const row = list.locator(`[data-outline-index="${index}"]`);
  const heading = await row.locator(".document-outline-text").innerText();
  const before = await list.evaluate(element => element.scrollTop);
  await row.getByRole("button", { name: `H1 ${heading}`, exact: true }).click();
  await expect(row).toHaveAttribute("aria-current", "location");
  const after = await list.evaluate(element => new Promise<number>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(element.scrollTop)));
  }));
  expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
  return heading;
}

export async function expectNarrowDocumentDock(
  workspace: Locator,
  dock: Locator,
  { source, groups, description }: { source: boolean; groups: number; description: string },
) {
  await expect.poll(async () => {
    const [rail, geometry] = await Promise.all([
      measureDocumentRail(workspace, source),
      dock.evaluate(element => {
        const bounds = element.getBoundingClientRect();
        const owner = element.closest(".note-editor")!.getBoundingClientRect();
        const customGroups = element.querySelectorAll(".document-dock-group");
        const sections = [...(customGroups.length ? customGroups : element.querySelectorAll(".document-panel-slot"))]
          .map(section => section.getBoundingClientRect());
        const overlap = sections.flatMap((section, index) => sections.slice(index + 1).map(other => Math.min(
          Math.min(section.right, other.right) - Math.max(section.left, other.left),
          Math.min(section.bottom, other.bottom) - Math.max(section.top, other.top),
        )));
        return {
          left: bounds.left, right: bounds.right, dockOnRight: element.classList.contains("dock-right"),
          sections: sections.filter(section => section.width > 0 && section.height > 0).length,
          overflow: Math.max(
            0, -owner.left, owner.right - document.documentElement.clientWidth,
            owner.left - bounds.left, bounds.right - owner.right, bounds.bottom - owner.bottom,
            ...sections.flatMap(section => [
              bounds.left - section.left, section.right - bounds.right,
              bounds.top - section.top, section.bottom - bounds.bottom,
            ]),
            ...overlap,
          ),
        };
      }),
    ]);
    if (!rail.docked || !rail.title || !rail.toolbar || !rail.status ||
        rail.titleWidth <= rail.width || rail.width <= 0 || geometry.sections !== groups) return Infinity;
    const dockOverlap = geometry.dockOnRight ? rail.left + rail.width - geometry.left : geometry.right - rail.left;
    return Math.max(rail.maxDifference, geometry.overflow, dockOverlap);
  }, { message: description }).toBeLessThan(2);
}

export async function dragDockPanel(
  page: Page,
  source: Locator,
  target: Locator,
  drop: "before" | "tab" | "after",
  cancel = false,
) {
  await expect(source).toBeVisible();
  await expect(target).toBeVisible();
  const from = (await source.boundingBox())!;
  const to = (await target.boundingBox())!;
  const header =
    drop === "tab"
      ? (await target
          .locator(
            ".document-dock-tabs:visible, .document-outline-header:visible, .document-bookmark-header:visible, .vr-panel > h3:visible, .workbench-tree-heading:visible, [data-dock-header]:visible",
          )
          .first()
          .boundingBox())!
      : null;
  const y = header
    ? header.y + Math.max(12, header.height / 2)
    : drop === "before"
      ? to.y + 3
      : to.y + to.height - 3;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, y, { steps: 12 });
  await expect(target).toHaveAttribute("data-dock-drop", drop);
  const preview = page.locator(".document-dock-drop-preview");
  await expect(preview).toHaveAttribute("data-placement", drop);
  if (cancel) await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(preview).toHaveCount(0);
}

export async function dragDockPanelToSide(page: Page, source: Locator, side: "left" | "right", cancel = false) {
  await expect(source).toBeVisible();
  const from = (await source.boundingBox())!;
  const x = from.x + from.width / 2;
  const y = from.y + from.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 15);
  const edge = page.locator(`[data-dock-side-target="${side}"]:visible`);
  await expect(edge).toBeVisible();
  const bounds = (await edge.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { steps: 12 });
  const preview = page.locator(".document-dock-drop-preview");
  await expect(preview).toHaveAttribute("data-placement", side);
  await expect(preview.locator("[data-selected]")).toHaveText(side === "left" ? "停靠到左侧" : "停靠到右侧");
  if (cancel) await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(preview).toHaveCount(0);
}
