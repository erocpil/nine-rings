import { expect, type Locator, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";

export const structuredCopyMarkdown = [
  "# 复制测试",
  "> **引用内容**\n>\n> 引用第二段",
  "| 表头 | 值 |\n| --- | --- |\n| 第一格 | 第二格 |",
  "- 无序一\n- 无序二",
  "3. 有序一\n4. 有序二",
  "- [x] 已完成任务\n- [ ] 待办任务",
  "$$\nx^2+y^2\n$$",
  "<details>\n<summary>折叠标题</summary>\n\n折叠正文\n\n</details>",
  "~~~toc\nlevels: 1,2\n~~~",
  "~~~js\nconst raw = 7;\n~~~",
  "![图片说明](image.png)",
  "<section><p>原始 HTML</p></section>",
  "---",
  "正文脚注[^note]。",
  "[^note]: 脚注正文。",
].join("\n\n") + "\n";

export async function captureBlockClipboard(page: Page) {
  await page.evaluate(() => {
    const fixture = { text: "", fail: false };
    Object.assign(window, { __structuredClipboard: fixture });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          if (fixture.fail) throw new Error("clipboard denied");
          fixture.text = text;
        },
      },
    });
    const exec = document.execCommand.bind(document);
    document.execCommand = (command, ...args) => (command === "copy" && fixture.fail) ? false : exec(command, ...args);
  });
}

export const copiedBlock = (page: Page) => page.evaluate(() => (window as any).__structuredClipboard.text as string);

export async function fullWidthList(surface: Locator, itemText: string) {
  const list = surface.getByRole("listitem").filter({ hasText: itemText }).first().locator("..");
  await expect(list).toHaveCSS("padding-block-start", "0px");
  await expect(list).toHaveCSS("padding-inline-end", "0px");
  await expect(surface.getByRole("button", { name: /^复制(?:有序|无序|任务)列表$/ })).toHaveCount(0);
  return list;
}

export async function expectListBlockCopy(page: Page, surface: Locator, itemText: string, value: RegExp, mode: "block" | "pointer" | "keyboard" = "block") {
  const list = await fullWidthList(surface, itemText);
  await page.evaluate(() => { (window as any).__structuredClipboard.text = ""; });
  await list.scrollIntoViewIfNeeded();
  let label = "列表块菜单";
  if (mode === "block") {
    const number = await list.evaluate(element => {
      const row = element.closest<HTMLElement>("[data-reading-row]");
      if (row) return Number(row.dataset.blockNumber);
      const editor = (element.closest(".tiptap.ProseMirror") as HTMLElement & { editor: Editor }).editor;
      const pos = editor.state.doc.resolve(editor.view.posAtDOM(element, 0, -1));
      return pos.index(0) + 1;
    });
    await surface.getByRole("button", { name: `第 ${number} 块操作`, exact: true }).click();
    label = `第 ${number} 块`;
  } else if (mode === "keyboard") await list.locator("..").press("Shift+F10");
  else await list.getByRole("listitem").first().click({ button: "right" });
  await page.getByRole("menu", { name: label, exact: true }).getByRole("menuitem", { name: "复制 Markdown", exact: true }).click();
  await expect.poll(() => copiedBlock(page)).toMatch(value);
}

export async function expectCopiedStructure(page: Page, surface: Locator, subject: string, value: RegExp | string) {
  const button = surface.getByRole("button", { name: `复制${subject}`, exact: true }).first();
  await expect(button).toBeVisible();
  await expect(button).toHaveCSS("width", "22px");
  await expect(button).toHaveCSS("height", "22px");
  await expect(button.locator("svg")).toHaveCSS("width", "14px");
  await button.click();
  await expect(surface.getByRole("button", { name: `${subject}已复制`, exact: true }).first()).toBeVisible();
  const result = expect.poll(() => copiedBlock(page));
  if (typeof value === "string") await result.toBe(value);
  else await result.toMatch(value);
}
