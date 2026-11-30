import { expect, type Locator, type Page } from "@playwright/test";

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

export async function expectInlineListCopy(surface: Locator, subject: string, itemText: string, wrapped = false) {
  const button = surface.getByRole("button", { name: `复制${subject}`, exact: true });
  const item = surface.getByRole("listitem").filter({ hasText: itemText });
  await expect.poll(() => item.evaluate(element => {
    const block = element.closest(".structured-block-copy-space");
    return block && getComputedStyle(block).paddingBlockStart;
  })).toBe("0px");
  await expect.poll(async () => {
    const [control, content] = await Promise.all([button.boundingBox(), item.boundingBox()]);
    return !!control && !!content && control.x >= content.x + content.width
      && control.y + control.height > content.y && control.y < content.y + content.height;
  }).toBe(true);
  if (wrapped) {
    await expect.poll(() => item.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element.querySelector("p") ?? element);
      const contentRight = element.getBoundingClientRect().right;
      const lines = Array.from(range.getClientRects());
      return new Set(lines.map(rect => rect.top)).size > 1 && lines.every(rect => rect.right <= contentRight + 1);
    })).toBe(true);
  }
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
