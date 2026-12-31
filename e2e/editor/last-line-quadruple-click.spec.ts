import { expect, test, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { createBlankDocument, setRenderedFixture } from "../helpers/document";
import { closeDocumentSidebar } from "../helpers/workspace";

const CODE =
  "line one of code\nline two of code\ncodex --no-daemon --sandbox danger-full-access --ask-for-approval on-request resume";

async function clickText(
  page: Page,
  selector: string,
  text: string,
  clickCount: number,
) {
  const target = page.locator(selector).filter({ hasText: text }).first();
  await target.scrollIntoViewIfNeeded();
  const point = await target.evaluate((root, text) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const index = (node.textContent ?? "").indexOf(text);
      if (index < 0) continue;
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + Math.min(4, text.length));
      const rect = range.getBoundingClientRect();
      const box = (root as HTMLElement).getBoundingClientRect();
      return {
        x: rect.left + 8 - box.left,
        y: rect.top + rect.height / 2 - box.top,
      };
    }
    throw new Error(`missing text ${text}`);
  }, text);
  await target.click({ clickCount, delay: 35, position: point });
}

async function selectionState(page: Page) {
  return page.evaluate(() => {
    const root = [
      ...document.querySelectorAll<HTMLElement>(
        ".note-editor .tiptap.ProseMirror",
      ),
    ].find((element) => element.getClientRects().length);
    if (!root) throw new Error("editor missing");
    const editor = (root as HTMLElement & { editor: Editor }).editor;
    const native = window.getSelection();
    const range = native?.rangeCount ? native.getRangeAt(0) : null;
    const trailingSelected = [...root.children].some(
      (element) =>
        element.matches("p") &&
        element.textContent === "" &&
        Boolean(range?.intersectsNode(element)),
    );
    return {
      native: native?.toString() ?? "",
      from: editor.state.selection.from,
      to: editor.state.selection.to,
      trailingSelected,
      toParent: editor.state.doc.resolve(editor.state.selection.to).parent.type
        .name,
    };
  });
}

for (const [mode, style] of [
  ["edit", "classic"],
  ["readonly", "paper"],
] as const) {
  test(`四击代码块末行不选中后方空行 ${mode} ${style}`, async ({ page }) => {
    await page.addInitScript((style) => {
      localStorage.setItem(
        "nine_rings_config",
        JSON.stringify({ interface_style: style }),
      );
    }, style);
    await createBlankDocument(page, "四击末行回归");
    await closeDocumentSidebar(page);
    await setRenderedFixture(page, {
      type: "doc",
      content: [
        {
          type: "codeBlock",
          attrs: { language: "shell", wrap: true },
          content: [{ type: "text", text: CODE }],
        },
        { type: "paragraph" },
        {
          type: "heading",
          attrs: { level: 2 },
          content: [{ type: "text", text: "写入审批" }],
        },
      ],
    });
    if (mode === "readonly") {
      await page
        .getByRole("button", { name: "点击设为只读", exact: true })
        .click();
      await expect(
        page.locator(".note-editor-readonly .tiptap:visible"),
      ).toBeVisible();
    }

    await clickText(
      page,
      ".note-editor:visible .code-block-wrap code",
      "line one",
      4,
    );
    await expect
      .poll(() => selectionState(page))
      .toMatchObject({
        native: "line one of code\n",
        trailingSelected: false,
        toParent: "codeBlock",
      });

    await clickText(
      page,
      ".note-editor:visible .code-block-wrap code",
      "codex",
      4,
    );
    await expect
      .poll(async () => {
        const state = await selectionState(page);
        return {
          native: state.native.replace(/\n$/, ""),
          trailingSelected: state.trailingSelected,
          toParent: state.toParent,
        };
      })
      .toEqual({
        native:
          "codex --no-daemon --sandbox danger-full-access --ask-for-approval on-request resume",
        trailingSelected: false,
        toParent: "codeBlock",
      });
  });
}

test("四击其它块末行同样不带上后方空行", async ({ page }) => {
  await createBlankDocument(page, "四击末行结构块");
  await closeDocumentSidebar(page);
  await setRenderedFixture(page, {
    type: "doc",
    content: [
      {
        type: "blockquote",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Quote first line" }],
          },
          {
            type: "paragraph",
            content: [{ type: "text", text: "Quote last line" }],
          },
        ],
      },
      { type: "paragraph" },
      {
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "Heading last line" }],
      },
      { type: "paragraph" },
      {
        type: "paragraph",
        content: [{ type: "text", text: "Paragraph last line" }],
      },
      { type: "paragraph" },
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "List last item" }],
              },
            ],
          },
        ],
      },
      { type: "paragraph" },
      {
        type: "heading",
        attrs: { level: 3 },
        content: [{ type: "text", text: "After list" }],
      },
    ],
  });

  const cases = [
    [".note-editor:visible .blockquote-wrap", "Quote last", "Quote last line"],
    [
      ".note-editor:visible .tiptap.ProseMirror > h2",
      "Heading last",
      "Heading last line",
    ],
    [
      ".note-editor:visible .tiptap.ProseMirror > p",
      "Paragraph last",
      "Paragraph last line",
    ],
    [".note-editor:visible li", "List last", "List last item"],
  ] as const;

  for (const [selector, click, expected] of cases) {
    await clickText(page, selector, click, 4);
    await expect
      .poll(async () => {
        const state = await selectionState(page);
        return {
          native: state.native.replace(/\n+$/, ""),
          trailingSelected: state.trailingSelected,
        };
      })
      .toEqual({ native: expected, trailingSelected: false });
  }

  await clickText(
    page,
    ".note-editor:visible .blockquote-wrap",
    "Quote first",
    4,
  );
  await expect
    .poll(async () => (await selectionState(page)).native.replace(/\n+$/, ""))
    .toBe("Quote first line");
});
