import { expect, test } from "@playwright/test";
import { replaceSource, sourceInfo } from "../helpers/source-editor";

test("独立编辑宿主生产包加载 Worker、公式字体、图表和阅读面板", async ({ page }) => {
  const requests: string[] = [];
  const failures: string[] = [];
  page.on("response", response => {
    const path = new URL(response.url()).pathname;
    if (response.ok() || response.status() === 304) requests.push(path);
    else if (path.includes("/assets/")) failures.push(`${response.status()} ${path}`);
  });
  await page.goto("/e2e/fixtures/editor-host/index.html");
  const input = page.locator(".cm-content:visible");
  await replaceSource(input, "# Production host\n\nFormula $\\frac{1}{2}$.\n\n```mermaid\nflowchart LR\nA[Start] --> B[Finish]\n```");
  await page.getByRole("button", { name: "Split preview" }).click();
  await expect(page.locator(".markdown-preview-pane")).toContainText("Production host");
  await expect.poll(() => requests.some(path => /\/assets\/.*worker.*\.js$/i.test(path))).toBe(true);
  await page.getByRole("button", { name: "Show Markdown" }).click();
  const body = page.locator(".ProseMirror:visible");
  await expect(body.locator(".katex")).toBeVisible();
  await expect(body.locator("svg[aria-roledescription]")).toBeVisible();
  await expect.poll(() => requests.some(path => /KaTeX_.*\.woff2/.test(path))).toBe(true);
  await page.getByRole("button", { name: "文档目录", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "固定阅读面板" })).toContainText("Production host");
  await page.keyboard.press("ControlOrMeta+f");
  await expect(page.getByRole("search", { name: "文档查找", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Show source" }).click();
  await expect.poll(async () => (await sourceInfo(input)).value).toContain("flowchart LR");
  expect(failures).toEqual([]);
});
