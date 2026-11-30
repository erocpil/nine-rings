import { expect, test } from "@playwright/test";
import { createBlankDocument, setRenderedFixture } from "../helpers/document";
import { closeDocumentSidebar } from "../helpers/workspace";
import { captureBlockClipboard, expectCopiedStructure, expectInlineListCopy, structuredCopyMarkdown } from "../helpers/structured-block-copy";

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
  await expectInlineListCopy(surface, "无序列表", "无序一");
  await expectInlineListCopy(surface, "有序列表", "有序一");
  await expectInlineListCopy(surface, "任务列表", "已完成任务");
  await expectCopiedStructure(page, surface, "引用块", /> \*\*引用内容\*\*[\s\S]*> 引用第二段/);
  await expectCopiedStructure(page, surface, "表格", /\| 表头\s*\|[\s\S]*第一格/);
  await expectCopiedStructure(page, surface, "无序列表", /^[-*] 无序一\n[-*] 无序二/);
  await expectCopiedStructure(page, surface, "有序列表", /^3\. 有序一\n4\. 有序二/);
  await expectCopiedStructure(page, surface, "任务列表", /\[x\] 已完成任务\n[-*] \[ \] 待办任务/);
  await expectCopiedStructure(page, surface, "公式块", /\$\$\s*x\^2\+y\^2\s*\$\$/);
  await expectCopiedStructure(page, surface, "折叠区块", /<summary>折叠标题<\/summary>[\s\S]*折叠正文/);
  await expectCopiedStructure(page, surface, "目录块", /(?:`{3}|~{3})toc\s+levels: 1,2/);
  await expectCopiedStructure(page, surface, "代码", "const raw = 7;");
  if (!virtual) await expectCopiedStructure(page, surface, "图片块", /!\[图片说明\]\(image\.png\)/);
  await expectCopiedStructure(page, surface, "HTML 块", /<section><p>原始 HTML<\/p><\/section>/);
  await expectCopiedStructure(page, surface, "脚注块", /\[\^note\]: 脚注正文/);
  await expectCopiedStructure(page, surface, "分隔线", /^[-*_]{3}$/m);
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
  const list = page.getByRole("button", { name: "复制无序列表", exact: true });
  const code = page.getByRole("button", { name: "复制代码", exact: true });
  const presentation = (button: typeof quote) => button.evaluate(element => {
    const css = getComputedStyle(element), bounds = element.getBoundingClientRect();
    return { width: bounds.width, height: bounds.height, border: css.borderColor,
      radius: css.borderRadius, icon: element.querySelector("svg")?.outerHTML };
  });
  for (const style of ["classic", "calm", "calm-compact", "paper", "minimal", "nine-rings", "mono-aware", "yugen", "wabi-sabi"]) {
    await page.evaluate(style => { document.documentElement.dataset.interfaceStyle = style; }, style);
    expect(await presentation(quote)).toEqual(await presentation(code));
    expect(await presentation(list)).toEqual(await presentation(code));
    await expectInlineListCopy(page.locator(".note-editor:visible"), "无序列表", "列表");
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
