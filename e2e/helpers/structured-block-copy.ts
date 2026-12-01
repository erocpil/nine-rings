import { expect, type Locator, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";

export const structuredCopyMarkdown = [
  "# 复制测试",
  "## 引用前的标题",
  "> **引用内容**\n>\n> 引用第二段",
  "## 表格前的标题",
  "| 表头 | 值 |\n| --- | --- |\n| 第一格 | 第二格 |\n| 数据 | 107 |",
  "- 无序一\n- 无序二",
  "3. 有序一\n4. 有序二",
  "- [x] 已完成任务\n- [ ] 待办任务",
  "$$\nx^2+y^2\n$$",
  "<details>\n<summary>折叠标题</summary>\n\n折叠正文\n\n</details>",
  "~~~toc\nlevels: 1,2\n~~~",
  "~~~js\nconst raw = 7;\n~~~",
  "~~~flow\n开始\n完成\n~~~",
  "~~~mermaid\nflowchart TD\n  A --> B\n~~~",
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

export async function expectCompactTable(surface: Locator) {
  const table = surface.getByRole("table");
  await expect(table).toBeVisible();
  await expect.poll(() => table.evaluate(element => {
    const wrapper = element.closest(".tableWrapper")!;
    const block = wrapper.closest(".vr-block, .markdown-preview-block") ?? wrapper;
    return element.getBoundingClientRect().top - block.getBoundingClientRect().top;
  })).toBeLessThanOrEqual(10);
  return table;
}

export async function expectStripedTable(table: Locator) {
  await expect(table).toHaveCSS("font-variant-numeric", "tabular-nums");
  await expect.poll(() => table.evaluate(element => {
    const rows = [...element.querySelectorAll("tr:has(td)")];
    const firstCells = rows.map(row => row.querySelector("td")!);
    return firstCells.length >= 2 &&
      getComputedStyle(firstCells[0]).backgroundColor !== getComputedStyle(firstCells[1]).backgroundColor;
  })).toBe(true);
}

export async function expectNoStandaloneCopyButtons(surface: Locator) {
  await expect(surface.getByRole("button", {
    name: /^复制(?:表格|(?:有序|无序|任务)列表|公式块|图片块|脚注块|HTML 块|分隔线)$/,
  })).toHaveCount(0);
}

export async function openStructureMenu(surface: Locator, block: Locator, previewMenu?: { label: string; input: "pointer" | "keyboard" }) {
  await block.scrollIntoViewIfNeeded();
  let label: string;
  if (previewMenu) {
    label = previewMenu.label;
    if (previewMenu.input === "pointer") await block.click({ button: "right" });
    else await block.locator("xpath=ancestor::*[@data-source-offset][1]").press("Shift+F10");
  } else {
    const number = await block.evaluate(element => {
      const row = element.closest<HTMLElement>("[data-reading-row]");
      if (row) return Number(row.dataset.blockNumber);
      const root = element.closest(".tiptap.ProseMirror") as HTMLElement & { editor: Editor };
      const node = element.closest(".tiptap.ProseMirror > *")!;
      const editor = root.editor;
      const pos = editor.view.posAtDOM(root, Array.from(root.childNodes).indexOf(node), -1);
      return editor.state.doc.resolve(pos).index(0) + 1;
    });
    await surface.getByRole("button", { name: `第 ${number} 块操作`, exact: true }).click();
    label = `第 ${number} 块`;
  }
  return surface.page().getByRole("menu", { name: label, exact: true });
}

export async function expectBlockMenuCopy(page: Page, surface: Locator, block: Locator, value: RegExp, previewMenu?: { label: string; input: "pointer" | "keyboard" }) {
  await page.evaluate(() => { (window as any).__structuredClipboard.text = ""; });
  const menu = await openStructureMenu(surface, block, previewMenu);
  await menu.getByRole("menuitem", { name: "复制 Markdown", exact: true }).click();
  await expect.poll(() => copiedBlock(page)).toMatch(value);
}

export async function fullWidthList(surface: Locator, itemText: string) {
  const list = surface.getByRole("listitem").filter({ hasText: itemText }).first().locator("..");
  await expect(list).toHaveCSS("padding-block-start", "0px");
  await expect(list).toHaveCSS("padding-inline-end", "0px");
  await expect(surface.getByRole("button", { name: /^复制(?:有序|无序|任务)列表$/ })).toHaveCount(0);
  return list;
}

export async function expectListBlockCopy(page: Page, surface: Locator, itemText: string, value: RegExp, mode: "block" | "pointer" | "keyboard" = "block") {
  const list = await fullWidthList(surface, itemText);
  if (mode === "block") await expectBlockMenuCopy(page, surface, list, value);
  else await expectBlockMenuCopy(page, surface, list.getByRole("listitem").first(), value, { label: "列表块菜单", input: mode });
}

export async function expectCopiedStructure(page: Page, surface: Locator, subject: string, value: RegExp | string, label = `复制${subject}`) {
  const button = surface.getByRole("button", { name: label, exact: true }).first();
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
