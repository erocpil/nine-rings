import { expect, type Locator } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { replaceSource, sourceInfo } from "./source-editor";

export const projectionSource = "---\ntitle: Initial\n---\n\n# Heading\n\nBody\n\n- Item\n";
export const updatedProjection = "---\ntitle: Current\n---\n\n#   Heading\n\nBody\n\n+ Item\n\n";

export async function verifySourceProjection(workspace: Locator, sourceButton: string, renderButton: string) {
  const page = workspace.page();
  const body = workspace.locator(".ProseMirror:visible").first();
  const source = page.locator(".cm-content:visible");
  const switchSource = workspace.getByRole("button", { name: sourceButton, exact: true });
  const switchRender = page.getByRole("button", { name: renderButton, exact: true });
  await expect(body).toBeEditable();
  await switchSource.click();
  await expect(workspace.locator(".ProseMirror[contenteditable=true]")).toHaveCount(0);
  // The source has changed even though the projected body is identical.
  await replaceSource(source, updatedProjection);
  await switchRender.click();
  const paragraph = body.getByText("Body", { exact: true });
  await paragraph.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" edited");
  await expect(body).toContainText("Body edited");
  await switchSource.click();
  await expect.poll(async () => (await sourceInfo(source)).value).toBe(updatedProjection.replace("Body", "Body edited"));
  await switchRender.click();
  await body.getByText("Body edited", { exact: true }).click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(paragraph).toBeVisible();
  await switchSource.click();
  await expect.poll(async () => (await sourceInfo(source)).value).toBe(updatedProjection);
  await switchRender.click();
  await expect(paragraph).toBeVisible();
  // A second projection changes the model as well. The next history step
  // must cover only the immediately following rendered edit.
  await switchSource.click();
  const revised = updatedProjection.replace("Body", "Revised body");
  await replaceSource(source, revised);
  await switchRender.click();
  const revisedBody = body.getByText("Revised body", { exact: true });
  await revisedBody.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText(" temporary");
  await expect(body).toContainText("Revised body temporary");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(revisedBody).toBeVisible();
  // Reprojection itself is not a rendered edit that can undo the source.
  await page.keyboard.press("ControlOrMeta+z");
  await switchSource.click();
  await expect.poll(async () => (await sourceInfo(source)).value).toBe(revised);
  await replaceSource(source, updatedProjection);
  await switchRender.click();
  await expect(paragraph).toBeVisible();
}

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

export const structureSource = "First\n\n#   Heading\n\nInsert here\n\n+ Keep [this][doc]\n\nLast\n\n[doc]: ./path.md\n";

export async function verifyStructureWriteback(workspace: Locator, disk: () => Promise<string>) {
  const page = workspace.page();
  const body = workspace.locator(".ProseMirror:visible").first();
  const save = workspace.getByRole("button", { name: "保存文件", exact: true });
  await expect(body).toBeEditable();
  const placeAtEnd = async (text: string) => {
    const target = body.getByText(text, { exact: true });
    await expect(target).toBeVisible();
    await target.evaluate(element => {
      const { editor } = element.closest(".ProseMirror") as HTMLElement & { editor: Editor };
      editor.commands.setTextSelection(editor.view.posAtDOM(element, element.childNodes.length));
      editor.view.focus();
    });
    await expect.poll(() => body.evaluate(element => {
      const { $from } = (element as HTMLElement & { editor: Editor }).editor.state.selection;
      return $from.parent.textContent.slice(0, $from.parentOffset);
    })).toBe(text);
  };
  await placeAtEnd("Insert here");
  await page.keyboard.press("Enter");
  await save.click();
  await expect.poll(disk).toBe(structureSource.replace("Insert here", "Insert here\n\n"));
  await body.focus();
  await page.keyboard.insertText("Added");
  const added = structureSource.replace("Insert here", "Insert here\n\nAdded");
  await save.click();
  await expect.poll(disk).toBe(added);
  await placeAtEnd("First");
  await workspace.getByRole("button", { name: /^(第 1 块操作|块级操作)$/ }).first().click();
  await page.getByRole("menuitem", { name: "选择多个块", exact: true }).click();
  await body.getByText("Last", { exact: true }).click();
  const selection = page.getByRole("toolbar", { name: "块级操作" });
  await expect(selection).toContainText("2 块");
  await selection.getByRole("button", { name: "删除所选块" }).click();
  await expect(body).not.toContainText(/First|Last/);
  await save.click();
  await expect.poll(disk).toBe(added.replace("First\n\n", "").replace("Last\n\n", ""));
  await placeAtEnd("Added");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(body).toContainText("Last");
  await save.click();
  await expect.poll(disk).toBe(added);

  // One transaction changes text and appends a paragraph. Verify the
  // host's persisted bytes, including the untouched link and definition.
  await body.evaluate(element => {
    const { editor } = element as HTMLElement & { editor: Editor };
    const tr = editor.state.tr.insertText(" revised", 6);
    const { paragraph } = editor.schema.nodes;
    tr.insert(tr.doc.content.size, paragraph.create(null, editor.schema.text("Appendix")));
    editor.view.dispatch(tr);
  });
  await expect(body).toContainText("First revised");
  await save.click();
  const revised = added.replace("First", "First revised").replace("Last", "Last\n\nAppendix");
  await expect.poll(disk).toBe(revised);

  await body.evaluate(element => {
    const { editor } = element as HTMLElement & { editor: Editor };
    const end = editor.state.doc.firstChild!.nodeSize;
    const tr = editor.state.tr.insertText(" again", end - 1);
    tr.insert(tr.doc.firstChild!.nodeSize, editor.schema.nodes.paragraph.create(null, editor.schema.text("Adjacent")));
    editor.view.dispatch(tr);
  });
  await save.click();
  await expect.poll(disk).toBe(revised.replace("First revised", "First revised again\n\nAdjacent"));
}
