import { expect, test } from "@playwright/test";
import { createBlankDocument, setRenderedFixture } from "../helpers/document";
import { closeDocumentSidebar } from "../helpers/workspace";
import { captureBlockClipboard, copiedBlock, expectBlockMenuCopy, expectCompactTable, expectCopiedStructure, expectListBlockCopy, expectNoStandaloneCopyButtons, fullWidthList, structuredCopyMarkdown } from "../helpers/structured-block-copy";

for (const virtual of [false, true]) test(`块结构复制保留 Markdown 语义且不改正文 virtual=${virtual}`, async ({ page }) => {
  if (virtual) await page.addInitScript(() => localStorage.setItem("nr:experimentalReadonlyRendering", "true"));
  await createBlankDocument(page, "块结构复制");
  await closeDocumentSidebar(page);
  const fixture = await page.evaluate(async markdown => {
    const { parseGFM } = await import("/src/lib/gfm-parser.ts");
    const { deltaToProseMirror } = await import("/src/lib/delta-converter.ts");
    return deltaToProseMirror(parseGFM(markdown));
  }, virtual ? structuredCopyMarkdown.replace("![图片说明](image.png)\n\n", "") : structuredCopyMarkdown);
  await setRenderedFixture(page, fixture);
  const surface = page.locator(".note-editor:visible");
  const quote = surface.locator(".blockquote-wrap");
  await quote.getByRole("button", { name: "折叠引用块", exact: true }).click();
  if (virtual) {
    await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
    await expect(page.locator("[data-virtual-reader]")).toBeVisible();
  }
  await captureBlockClipboard(page);
  const readModel = () => surface.locator(".tiptap.ProseMirror").evaluate(element => (element as any).editor.getJSON());
  const before = virtual ? null : await readModel();
  // The heading fold control shares the gutter when block numbers are hidden.
  await surface.getByRole("button", { name: "第 4 块操作", exact: true }).press("Enter");
  await page.getByRole("menu", { name: "第 4 块", exact: true }).getByRole("menuitem", { name: "复制标题锚点", exact: true }).click();
  await expect.poll(() => copiedBlock(page)).toBe("#表格前的标题");
  await expectNoStandaloneCopyButtons(surface);
  await expectCopiedStructure(page, surface, "引用块", /> \*\*引用内容\*\*[\s\S]*> 引用第二段/);
  await expectBlockMenuCopy(page, surface, await expectCompactTable(surface), /\| 表头\s*\|[\s\S]*第一格/);
  await expectListBlockCopy(page, surface, "无序一", /^[-*] 无序一\n[-*] 无序二/);
  await expectListBlockCopy(page, surface, "有序一", /^3\. 有序一\n4\. 有序二/);
  await expectListBlockCopy(page, surface, "已完成任务", /\[x\] 已完成任务\n[-*] \[ \] 待办任务/);
  await expectBlockMenuCopy(page, surface, surface.locator(".nr-math.mathBlock"), /\$\$\s*x\^2\+y\^2\s*\$\$/);
  await expectCopiedStructure(page, surface, "折叠区块", /<summary>折叠标题<\/summary>[\s\S]*折叠正文/);
  await expectCopiedStructure(page, surface, "目录块", /(?:`{3}|~{3})toc\s+levels: 1,2/);
  await expectCopiedStructure(page, surface, "代码", "const raw = 7;");
  await expectCopiedStructure(page, surface, "流程", "开始\n完成", "复制流程源码");
  const mermaid = surface.locator(".code-block-wrap").filter({ has: page.getByRole("button", { name: /^显示 Mermaid/ }) });
  await expectCopiedStructure(page, mermaid, "代码", "flowchart TD\n  A --> B");
  if (!virtual) await expectBlockMenuCopy(page, surface, surface.locator('img[alt="图片说明"]'), /!\[图片说明\]\(image\.png\)/);
  await expectBlockMenuCopy(page, surface, surface.locator(".nr-raw-html"), /<section><p>原始 HTML<\/p><\/section>/);
  await expectBlockMenuCopy(page, surface, surface.locator("hr").first(), /^[-*_]{3}$/m);
  await expectBlockMenuCopy(page, surface, surface.locator(".nr-footnotes"), /\[\^note\]: 脚注正文/);
  await expectNoStandaloneCopyButtons(surface);
  if (!virtual) expect(await readModel()).toEqual(before);
});

test("块结构复制沿用代码按钮的图标、位置、主题和提示", async ({ page }) => {
  await createBlankDocument(page, "块复制按钮");
  await closeDocumentSidebar(page);
  await setRenderedFixture(page, {
    type: "doc",
    content: [
      { type: "blockquote", content: [{ type: "paragraph", content: [{ type: "text", text: "引用" }] }] },
      { type: "codeBlock", content: [{ type: "text", text: "code" }] },
      { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "列表" }] }] }] },
    ],
  });
  const quote = page.getByRole("button", { name: "复制引用块", exact: true });
  const code = page.getByRole("button", { name: "复制代码", exact: true });
  const presentation = (button: typeof quote) => button.evaluate(element => {
    const css = getComputedStyle(element), bounds = element.getBoundingClientRect();
    return { width: bounds.width, height: bounds.height, border: css.borderColor,
      radius: css.borderRadius, icon: element.querySelector("svg")?.outerHTML };
  });
  for (const style of ["classic", "calm", "calm-compact", "paper", "minimal", "nine-rings", "mono-aware", "yugen", "wabi-sabi"]) {
    await page.evaluate(style => { document.documentElement.dataset.interfaceStyle = style; }, style);
    expect(await presentation(quote)).toEqual(await presentation(code));
    await fullWidthList(page.locator(".note-editor:visible"), "列表");
  }
  const open = page.getByRole("button", { name: "放大阅读引用块", exact: true });
  expect((await quote.boundingBox())!.x).toBeLessThan((await open.boundingBox())!.x);
  await quote.hover();
  await expect(page.getByRole("tooltip").filter({ hasText: "复制引用块" })).toBeVisible();
  await captureBlockClipboard(page);
  await page.evaluate(() => { (window as any).__structuredClipboard.fail = true; });
  await quote.click();
  await expect(page.getByRole("button", { name: "复制引用块失败", exact: true })).toBeVisible();
});
