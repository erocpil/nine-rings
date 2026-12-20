import { expect, type Locator } from "@playwright/test";

/** Verify both projections without depending on their internal parsed nodes. Leave the source selected. */
export async function expectAppearancePreview(dialog: Locator) {
  const switcher = dialog.getByRole("group", { name: "预览模式", exact: true });
  const toggle = switcher.getByRole("button");
  await expect(toggle).toHaveCount(1);
  await expect(toggle).toHaveAccessibleName("源码");
  const preview = dialog.getByLabel("编辑器渲染排版预览");
  await expect(preview.locator("h6")).toBeVisible();
  const blocks = await preview.evaluate(el => ({
    text: [...el.querySelectorAll(":scope > p, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > h5, :scope > h6, :scope > .list-followup-preview, :scope > blockquote, :scope > table :is(th,td), :scope > pre code, :scope > p mark")]
      .map(node => node.textContent!),
    list: [...el.querySelectorAll(":scope > :is(ul, ol) li")].map(node => node.firstChild!.textContent!),
    diagrams: el.querySelectorAll(":scope > :is(.deferred-mermaid-diagram, .flow-block-preview)").length,
  }));
  expect(blocks.list).toHaveLength(5);
  expect(blocks.diagrams).toBe(2);
  expect(blocks.text.length).toBeGreaterThan(20);
  const box = await toggle.boundingBox();
  await toggle.click();
  await expect(toggle).toHaveAccessibleName("渲染");
  const source = dialog.getByLabel("源码模式排版预览");
  const lines = await source.locator("code > span").allTextContents();
  const markdown = lines.join("\n");
  for (const value of [...blocks.text, ...blocks.list]) expect(markdown).toContain(value);
  expect(markdown).toContain("\n  - 二级列表");
  expect(markdown).toContain("\n   1. 再补充");
  expect(markdown).toContain("\n> 引用块");
  expect(markdown).toContain("```mermaid\nflowchart LR");
  expect(markdown).toContain("```flow\n## 开始");
  expect(markdown).toContain("| --- | --- |");
  await expect(source.locator(".editor-appearance-source-gutter > span")).toHaveCount(lines.length);
  expect(await toggle.boundingBox()).toEqual(box);
  await toggle.press("Enter");
  await expect(preview.locator("h1")).toHaveText(blocks.text[0]);
  await toggle.press("Space");
  await expect(source.locator("code > span")).toHaveCount(lines.length);
}
