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

export async function verifySegmentedStructure(workspace: Locator, kind: "table" | "code") {
  const body = workspace.locator(".vr-body:visible");
  const actions = workspace.locator(".vr-actions");
  const rows = body.locator(kind === "table" ? "tr" : ".vr-code-segment");
  const sample = (i: number) => kind === "table" ? `Entry 0-${i}` : `Value 0-${i}`;
  await expect(body).toContainText(sample(0));
  await expect(body).not.toContainText(sample(1043));
  expect(await rows.count()).toBeLessThan(kind === "table" ? 200 : 6);
  // Select across a segment boundary. Scrolling must keep the native range
  // alive even after the starting segment has moved out of the viewport.
  const scroller = kind === "table" ? workspace.locator(".vr-scroll:visible") : body.locator(".code-block-inner");
  const parts = body.locator(kind === "table" ? "tbody[data-reading-row]" : ".vr-code-segment");
  await expect.poll(async () => {
    await parts.first().evaluate(el => {
      const scroller = el.closest(".code-block-inner, .vr-scroll")!;
      scroller.scrollTop += el.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom + 60;
    });
    return parts.count();
  }).toBeGreaterThan(1);
  const selected = await parts.evaluateAll(elements => {
    const text = (el: Element) => el.querySelectorAll("[data-reading-text-start]");
    const left = text(elements[0]), right = text(elements[1]);
    const range = document.createRange();
    range.setStart(left[left.length - 1].firstChild!, 0);
    range.setEndAfter(right[0]);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  });
  expect(selected.length).toBeGreaterThan(4);
  await scroller.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(body).toContainText(sample(1199));
  expect(await body.evaluate(() => window.getSelection()?.toString())).toBe(selected);
  await body.evaluate(() => window.getSelection()?.removeAllRanges());
  await scroller.evaluate(el => { el.scrollTop = 0; });
  await expect(body).toContainText(sample(0));
  const width = kind === "table" ? (await body.locator("th").first().boundingBox())!.width : 0;
  await captureBlockClipboard(workspace.page());
  if (kind === "code") {
    await body.getByRole("button", { name: "复制代码", exact: true }).click();
    expect(await copiedBlock(workspace.page())).toContain(sample(1199));
    await body.getByRole("button", { name: "折叠代码块", exact: true }).click();
    await expect(body.getByText("End of sample")).toBeInViewport();
    await body.getByRole("button", { name: "展开代码块", exact: true }).click();
    await expect(body).toContainText(sample(0));
    const show = body.getByRole("button", { name: "显示代码行号", exact: true });
    if (await show.isVisible()) await show.click();
    await expect(body.locator(".vr-code-line-number").first()).toHaveText("1");
  }
  await actions.getByRole("button", { name: "复制全文" }).click();
  const copied = await copiedBlock(workspace.page());
  expect(new Set(copied.match(kind === "table" ? /Entry 0-\d+/g : /Value 0-\d+/g)).size).toBe(1200);
  await actions.getByRole("button", { name: "搜索", exact: true }).click();
  await workspace.getByLabel("搜索正文", { exact: true }).fill(sample(1043));
  const mark = body.locator("mark.search-match-active");
  await expect(mark).toBeInViewport();
  await expect(mark).toHaveText(sample(1043));
  if (kind === "code") {
    await expect(body.locator(".vr-code-line").filter({ has: workspace.page().locator("mark") }).locator(".vr-code-line-number")).toHaveText("1044");
  } else {
    const row = body.locator('tr[aria-rowindex="1045"]');
    await expect(row).toContainText(sample(1043));
    expect(Math.abs((await row.locator("td").first().boundingBox())!.width - width)).toBeLessThan(2);
  }
  await workspace.page().keyboard.press("Escape");
  if (kind === "table") await verifyReadingEnd(workspace, "End of sample");
  else {
    const inner = body.locator(".code-block-inner");
    await inner.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await expect(inner.locator(".vr-code-line-number").last()).toHaveText("1200");
    await expect(inner.locator(".vr-code-line-number").last()).toBeInViewport();
  }
}
