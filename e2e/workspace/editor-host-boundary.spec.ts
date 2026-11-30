import type { Locator } from "@playwright/test";
import { createBlankDocument } from "../helpers/document";
import { expect, test } from "../helpers/reader-test";
import { replaceSource, sourceInfo } from "../helpers/source-editor";

function pasteTestImage(body: Locator) {
  return body.evaluate(element => {
    const clipboard = new DataTransfer();
    const image = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/ot8AAAAASUVORK5CYII="), byte => byte.charCodeAt(0));
    clipboard.items.add(new File([image], "pixel.png", { type: "image/png" }));
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
    // Firefox strips file items from the constructor's synthetic clipboard.
    Object.defineProperty(event, "clipboardData", { value: clipboard });
    element.dispatchEvent(event);
  });
}

test("编辑器可在独立宿主中运行源码、渲染和命令，无需应用文件服务", async ({ page }) => {
  await page.addInitScript(() => {
    const deny = () => {
      document.documentElement.setAttribute("data-unexpected-database", "true");
      throw new Error("This editor host has no database");
    };
    Object.defineProperty(IDBFactory.prototype, "open", { value: deny });
  });
  await page.goto("/e2e/fixtures/editor-host/index.html");
  const source = page.locator(".cm-content:visible");
  await expect(source).toBeEditable();
  await expect(page.getByRole("group", { name: "源码状态栏" })).toBeVisible();
  await replaceSource(source, "# Portable editor\n\nEditable **Markdown**.");
  await page.getByRole("button", { name: "Show Markdown", exact: true }).click();
  const body = page.locator(".ProseMirror:visible");
  await expect(body.locator("strong")).toHaveText("Markdown");
  await expect(page.getByRole("group", { name: "文档状态栏" })).toBeVisible();
  await expect(page.getByRole("group", { name: "位置历史" })).toHaveCount(0);
  await page.getByRole("button", { name: "文档目录", exact: true }).click();
  const dock = page.getByRole("complementary", { name: "固定阅读面板", exact: true });
  await expect(dock).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("nr:documentWorkspaceLayout"))).toBeNull();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(page.getByRole("search", { name: "文档查找", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await body.focus();
  await page.keyboard.insertText(" Rendered edit.");
  await expect(body).toContainText("Rendered edit.");
  await pasteTestImage(body);
  await expect(body.locator("img")).toHaveAttribute("src", /^data:image\/png;base64,/);

  await page.getByRole("checkbox", { name: "Read only" }).check();
  await expect(body).toHaveAttribute("contenteditable", "false");
  await page.getByRole("button", { name: "Show source", exact: true }).click();
  await expect(source).toHaveAttribute("contenteditable", "false");
  await expect.poll(async () => (await sourceInfo(source)).value).toContain("Rendered edit.");
  await page.getByRole("button", { name: "Show Markdown", exact: true }).click();
  await expect(dock).toBeVisible();
  await expect(page.locator("[data-unexpected-database]")).toHaveCount(0);
});

test("数据库宿主粘贴图片继续保存数据库附件引用", async ({ page }) => {
  const revoked: string[] = [];
  await page.exposeFunction("recordRevokedImage", (url: string) => { revoked.push(url); });
  await page.addInitScript(() => {
    const revoke = URL.revokeObjectURL;
    URL.revokeObjectURL = url => {
      void (window as Window & { recordRevokedImage: (value: string) => Promise<void> }).recordRevokedImage(url);
      revoke.call(URL, url);
    };
  });
  await createBlankDocument(page, "数据库图片能力");
  const body = page.locator(".ProseMirror:visible");
  await body.fill("Image attachment");
  await pasteTestImage(body);
  const image = body.locator("img");
  await expect(image).toHaveAttribute("src", /^blob:/);
  const url = (await image.getAttribute("src"))!;
  await expect.poll(() => page.evaluate(async () => {
    const { api } = await import("/src/lib/api.ts");
    const note = await api.notes.get(localStorage.getItem("nr:lastNote")!);
    return JSON.stringify(note?.content ?? "");
  })).toContain("nr-image://");
  await page.getByRole("button", { name: "源码", exact: true }).click();
  await expect.poll(() => revoked).toContain(url);
});
