import { expect, type Locator } from "@playwright/test";
import type { Editor } from "@tiptap/core";

export const deletionSource = "#   Keep title\n\n> Remove quote\n>\n> Second paragraph\n\nKeep tail\n";

export async function verifyBlockDeletion(workspace: Locator, disk: () => Promise<string>) {
  const page = workspace.page();
  const body = workspace.locator(".ProseMirror:visible").first();
  await expect(body).toHaveAttribute("contenteditable", "true");
  await workspace.getByRole("button", { name: "放大阅读引用块", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "引用块工作区" });
  await dialog.getByRole("button", { name: "删除此块" }).click();
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(body).toBeFocused();
  await expect(body).not.toContainText(/Remove quote|Second paragraph/);
  await expect(body).toContainText("Keep tail");
  const save = workspace.getByRole("button", { name: "保存文件", exact: true });
  await expect(save).toBeEnabled();
  expect(await disk()).toBe(deletionSource);
  await save.click();
  await expect.poll(disk).toBe("#   Keep title\n\nKeep tail\n");
  await body.click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(body).toContainText("Second paragraph");
  await save.click();
  await expect.poll(disk).toBe(deletionSource);
}

export const writebackSource = [
  "---\ntitle: Local\n---",
  "#   Original heading",
  "Read [this][doc] now. See [^second].",
  "[^first]: first note",
  "+ Unrelated\n+ Keep list markers",
  "Other text.[^first]",
  "[doc]: ./linked.md",
  "[^second]: second note",
  "[^first]: secondary definition",
].join("\n\n") + "\n\n";

/** One user history step affecting non-adjacent blocks, including a
 * paragraph whose rendered inline link has no literal spelling in the source. */
export async function verifyMarkdownWriteback(workspace: Locator, disk: () => Promise<string>) {
  const body = workspace.locator(".ProseMirror:visible").first();
  const save = workspace.getByRole("button", { name: "保存文件", exact: true });
  await expect(body).toHaveAttribute("contenteditable", "true");
  await expect(body).toContainText("Original heading");
  const changed = writebackSource.replace("Original heading", "New title").replace("Read ", "Open ").replace("Other text.", "More text.");
  const count = await body.evaluate(element => {
    const editor = (element as HTMLElement & { editor: Editor }).editor;
    const replacements = new Map([["Original heading", "New title"], ["Read ", "Open "], ["Other text.", "More text."]]);
    const tr = editor.state.tr;
    editor.state.doc.descendants((node, pos) => {
      if (!node.isText || !replacements.has(node.text!)) return;
      tr.insertText(replacements.get(node.text!)!, tr.mapping.map(pos), tr.mapping.map(pos + node.nodeSize));
    });
    editor.view.dispatch(tr);
    return tr.steps.length;
  });
  expect(count).toBe(3);
  await save.click();
  await expect.poll(disk).toBe(changed);
  await body.evaluate(element => (element as HTMLElement & { editor: Editor }).editor.commands.undo());
  await expect(body).toContainText("Original heading");
  await save.click();
  await expect.poll(disk).toBe(writebackSource);
}
