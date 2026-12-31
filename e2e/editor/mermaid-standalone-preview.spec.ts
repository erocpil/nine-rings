import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createBlankDocument } from "../helpers/document";
import { closeDocumentSidebar } from "../helpers/workspace";
import { replaceSource, selectDocumentLanguage } from "../helpers/source-editor";

const tallMermaid = [
  "flowchart TB",
  ...Array.from({ length: 18 }, (_, index) => `  N${index}[Node ${index}] --> N${index + 1}[Node ${index + 1}]`),
  "  N18[Last Bottom Node]",
].join("\n");

async function lastNodeBox(preview: Locator) {
  return preview.evaluate(root => {
    const viewport = root.querySelector(".mermaid-diagram-viewport");
    const svg = viewport?.querySelector("svg");
    const last = [...(svg?.querySelectorAll("text, .nodeLabel, span") ?? [])]
      .find(element => /Last Bottom Node/.test(element.textContent || ""));
    if (!viewport || !last) return null;
    const frame = viewport.getBoundingClientRect();
    const box = last.getBoundingClientRect();
    const visibleTop = Math.max(frame.top, 0);
    const visibleBottom = Math.min(frame.bottom, window.innerHeight);
    return {
      top: box.top,
      bottom: box.bottom,
      frameTop: visibleTop,
      frameBottom: visibleBottom,
      visible: box.bottom <= visibleBottom + 2 && box.top >= visibleTop - 2 && box.bottom > visibleTop && box.top < visibleBottom,
    };
  });
}

async function revealTallDiagramBottom(page: Page, preview: Locator) {
  const viewport = preview.locator(".mermaid-diagram-viewport");
  await expect(viewport.locator("svg")).toBeVisible();
  await expect.poll(async () => (await lastNodeBox(preview))?.visible ?? false).toBe(false);
  const canvas = viewport.locator(".mermaid-diagram-canvas");
  const before = await canvas.getAttribute("style");
  for (let step = 0; step < 80; step++) {
    if ((await lastNodeBox(preview))?.visible) break;
    await viewport.evaluate(element => {
      const box = element.getBoundingClientRect();
      element.dispatchEvent(new WheelEvent("wheel", {
        deltaY: 120,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
        bubbles: true,
        cancelable: true,
      }));
    });
  }
  await expect.poll(async () => (await lastNodeBox(preview))?.visible ?? false).toBe(true);
  await expect(canvas).not.toHaveAttribute("style", before ?? "");
  await preview.getByRole("button", { name: "放大图表" }).click();
  await expect(preview.locator(".mermaid-diagram-controls [role=status]")).not.toHaveText("100%");
}

async function openDatabaseMermaid(page: Page, style?: "classic" | "calm") {
  if (style) {
    await page.addInitScript(interface_style => {
      localStorage.setItem("nine_rings_config", JSON.stringify({ interface_style }));
    }, style);
  }
  await createBlankDocument(page, "独立高图");
  if (style) await expect(page.locator("html")).toHaveAttribute("data-interface-style", style);
  await selectDocumentLanguage(page, "mermaid");
  if (await page.getByRole("button", { name: "源码", exact: true }).isVisible()) {
    await page.getByRole("button", { name: "源码", exact: true }).click();
  }
  const area = page.locator(".cm-content");
  await expect(area).toBeEditable();
  await replaceSource(area, tallMermaid);
  await page.getByRole("button", { name: "渲染", exact: true }).click();
  const preview = page.getByLabel("Mermaid 渲染", { exact: true });
  await expect(preview.locator("svg")).toBeVisible();
  return preview;
}

for (const style of ["classic", "calm"] as const) {
  test(`数据库 Mermaid 整页预览可看到高图底部，风格=${style}`, async ({ page }) => {
    const preview = await openDatabaseMermaid(page, style);
    await revealTallDiagramBottom(page, preview);
  });
}

test("磁盘 Mermaid 文件整页预览可看到高图底部", async ({ page }, testInfo) => {
  await createBlankDocument(page);
  await closeDocumentSidebar(page);
  await page.evaluate(async () => {
    const { setPluginsEnabled } = await import("/src/lib/plugin-system/runtime.ts");
    const { saveLocalFilesEnabled } = await import("/src/lib/plugin-system/builtin-local-files.ts");
    setPluginsEnabled(true);
    saveLocalFilesEnabled(true);
    Object.defineProperty(window, "showDirectoryPicker", { value: undefined, configurable: true });
  });
  await page.getByRole("button", { name: "本地文件", exact: true }).click();
  const panel = page.getByRole("region", { name: "本地文件树" });
  const root = testInfo.outputPath("tall-standalone-mermaid");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "tall.mmd"), tallMermaid);
  await panel.locator("input[type=file]").setInputFiles(root);
  await panel.getByRole("button", { name: "tall.mmd", exact: true }).click();
  const viewer = page.getByRole("region", { name: "本地文件工作区" });
  await expect(viewer.locator(".cm-content")).toBeVisible();
  await viewer.getByRole("button", { name: "渲染", exact: true }).click();
  const preview = viewer.getByLabel("Mermaid 渲染", { exact: true });
  await revealTallDiagramBottom(page, preview);
});
