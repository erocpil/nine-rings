import { expect, type Locator, type Page } from "@playwright/test";
import { captureBlockClipboard, copiedBlock } from "./structured-block-copy";

export function readingSample(kind: "paragraph" | "table" | "code", blocks: number, lines: number) {
  const body = Array.from({ length: blocks }, (_, i) => {
    const rows = Array.from({ length: lines }, (_, j) => kind === "table"
      ? `| Name ${i} | Value ${j} | Entry ${i}-${j} | Ready |`
      : `const name${j} = "Value ${i}-${j}";`);
    if (kind === "paragraph") return `Paragraph ${i}. A short sample for local Markdown.`;
    return [`## Section ${i}`, kind === "table"
      ? ["| Name | Value | Entry | Status |", "| --- | --- | --- | --- |", ...rows].join("\n")
      : ["~~~js", ...rows, "~~~"].join("\n")].join("\n\n");
  });
  return ["# Reading start", ...body, "## Last section", "End of sample"].join("\n\n");
}

export async function measureReadingOpen(page: Page, open: () => Promise<void>) {
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector(".ProseMirror h1")?.textContent?.includes("Reading start")) return;
      observer.disconnect();
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const root = document.querySelector(".workbench-rendered-session")!;
        Object.assign(window, { readingSample: {
          ms: Math.round(performance.now()),
          virtual: Boolean(root.querySelector("[data-virtual-reader]")),
          elements: root.querySelectorAll(".ProseMirror *").length,
          tables: root.querySelectorAll(".ProseMirror table").length,
          code: root.querySelectorAll(".ProseMirror pre").length,
        } });
      }));
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await open();
  await page.waitForFunction(() => Boolean((window as any).readingSample));
  const sample = await page.evaluate(() => (window as any).readingSample);
  const root = page.locator(".note-editor-scroll:visible").first();
  await root.evaluate(element => { element.scrollTop = element.scrollHeight; });
  const last = page.locator(".ProseMirror:visible").getByText("End of sample", { exact: true });
  await expect(last).toBeAttached();
  return { ...sample, ...await last.evaluate(async node => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const scroll = node.closest(".note-editor-scroll")!;
    return {
      remaining: Math.round(scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight),
      lastTop: Math.round(node.getBoundingClientRect().top - scroll.getBoundingClientRect().top),
      height: scroll.clientHeight,
    };
  }) };
}

export async function verifyReadingEnd(workspace: Locator, last: string) {
  const scroll = workspace.locator(".vr-scroll:visible");
  await scroll.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(scroll.getByText(last, { exact: true })).toBeInViewport();
  await expect.poll(() => scroll.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(3);
  await scroll.evaluate(element => { element.scrollTop -= element.clientHeight * 2; });
  await expect(scroll.getByText(last, { exact: true })).not.toBeInViewport();
  await workspace.locator(".vr-actions").getByRole("button", { name: "顶端" }).click();
  await expect(scroll.getByRole("heading").first()).toBeInViewport();
  await expect(scroll.getByText(last, { exact: true })).toHaveCount(0);
}

export async function verifyStructuredReading(workspace: Locator, kind: "table" | "code") {
  const page = workspace.page();
  const body = workspace.locator(".vr-body:visible");
  await expect(body).toHaveAccessibleDescription(/完整渲染.*复制全文/);
  await expect(body.getByRole("heading", { name: "Reading start" })).toBeInViewport();
  const structures = body.locator(kind === "table" ? "table" : "pre");
  await expect(structures.first()).toBeVisible();
  expect(await structures.count()).toBeLessThan(5);
  const fold = body.getByRole("button", { name: "折叠切换 Section 0", exact: true });
  await fold.click();
  await expect(body.getByRole("heading", { name: "Section 1", exact: true })).toBeInViewport();
  await expect(body).not.toContainText(kind === "table" ? "Entry 0-0" : "Value 0-0");
  await captureBlockClipboard(page);
  await workspace.getByRole("button", { name: "复制全文", exact: true }).click();
  const copied = await copiedBlock(page);
  const values = copied.match(kind === "table" ? /Entry \d+-\d+/g : /Value \d+-\d+/g);
  expect(new Set(values).size).toBe(432);
  expect(copied).toContain("End of sample");
  await fold.click();
  await verifyReadingEnd(workspace, "End of sample");
}

export async function verifySingleStructure(workspace: Locator, kind: "table" | "code") {
  const editor = workspace.locator(".ProseMirror:visible").first();
  await expect(editor).toContainText("End of sample");
  await expect(editor).toHaveJSProperty("isContentEditable", false);
  await expect(workspace.locator(".vr-body")).toHaveCount(0);
  const block = editor.locator(kind === "table" ? "table" : "pre");
  await expect(block).toHaveCount(1);
  const rows = (await block.textContent())?.match(kind === "table" ? /Entry 0-\d+/g : /Value 0-\d+/g);
  expect(new Set(rows).size).toBe(432);
}
