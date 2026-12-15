import { test, expect } from "@playwright/test";
import { createBlankDocument, setRenderedFixture } from "../helpers/document";
import { openWritableLocalDirectory } from "../helpers/local-files";
import { expectWrappedCaret, wrappedItem } from "../helpers/rendered-caret";

test("数据库文档列表与普通段落换行后的光标高度", async ({ page, browserName }) => {
  await createBlankDocument(page);
  await setRenderedFixture(page, `<ol><li><p>${wrappedItem}</p></li></ol><p>${wrappedItem}</p>`);
  const body = page.locator(".note-editor:visible .tiptap.ProseMirror");
  await expectWrappedCaret(body, browserName);
  await expectWrappedCaret(body, browserName, ":scope > p");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".rendered-text-caret")).toHaveCount(0);
});

test("磁盘 Markdown 列表换行后的光标高度", async ({ page, browserName }) => {
  await createBlankDocument(page);
  const { workspace } = await openWritableLocalDirectory(page, { "caret.md": `- ${wrappedItem}\n` }, "caret.md");
  await workspace.getByRole("button", { name: "渲染", exact: true }).click();
  const unlock = workspace.getByRole("button", { name: "点击设为可编辑" });
  if (await unlock.isVisible()) await unlock.click();
  await expectWrappedCaret(workspace.locator(".ProseMirror:visible"), browserName);
});
