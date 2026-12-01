import { toolbarAction } from "../helpers/editor-toolbar";
import { pressLineBoundary } from "../helpers/keyboard";
import { test, expect, type Page } from "@playwright/test";
import { createBlankNote } from "../helpers/editor-fixtures";
import { setRenderedFixture } from "../helpers/document";
import type { Editor } from "@tiptap/core";

function seedParagraphs(page: Page, lines: string[]) {
  return setRenderedFixture(page, {
    type: "doc",
    content: lines.map(text => ({ type: "paragraph", content: [{ type: "text", text }] })),
  });
}

async function createListFixture(page: Page) {
  await page.goto("/");
  const editor = page.locator(".note-editor .ProseMirror");
  await expect(editor).toBeVisible({ timeout: 15000 });
  await editor.evaluate(el => (el as HTMLElement & { editor: Editor }).editor.commands.clearContent());
  await editor.click();
  return editor;
}

async function openEditorSettings(page: Page) {
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("button", { name: /^编辑器.*字体排版/ }).click();
}

test.describe("编辑器块级 gutter", () => {
  test("桌面渲染的块号与正文保持间距，编辑和只读局部渲染一致", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.addInitScript(() => {
      localStorage.setItem("nine_rings_config", JSON.stringify({ editor_show_line_numbers: true }));
      localStorage.setItem("nr:experimentalReadonlyRendering", "true");
    });
    const editor = await createBlankNote(page);
    await editor.fill("带块号的正文");
    await expect(page.locator(".editor-block-number")).toHaveText("1");
    await expect(page.locator(".editor-content-shell")).toHaveCSS("--editor-gutter-text-gap", "8px");

    const editGap = await page.evaluate(() => {
      const number = document.querySelector(".editor-block-number")!.getBoundingClientRect();
      const text = document.querySelector(".ProseMirror > p")!.getBoundingClientRect();
      return text.left - number.right;
    });
    expect(editGap).toBeGreaterThanOrEqual(3);

    const noteId = await page.evaluate(() => localStorage.getItem("nr:lastNote"));
    await page.evaluate(async id => {
      const load = (path: string) => import(/* @vite-ignore */ path);
      const { api } = await load("/src/lib/api.ts") as typeof import("../../src/lib/api");
      await api.notes.update(id!, { readonly: true });
    }, noteId);
    await page.reload();
    await expect(page.locator(".vr-note .vr-row")).toHaveCount(1);
    await expect(page.locator(".vr-note .vr-body")).toHaveCSS("--editor-gutter-text-gap", "8px");
    const virtualGap = await page.evaluate(() => {
      const number = document.querySelector(".vr-gutter .editor-block-number")!.getBoundingClientRect();
      const text = document.querySelector(".vr-row .vr-block")!.getBoundingClientRect();
      return text.left - number.right;
    });
    expect(virtualGap).toBeGreaterThanOrEqual(6);
  });

  test("Alt-G 可按稳定块编号跳转且不挤压正文", async ({ page }) => {
    const editor = await createBlankNote(page);
    await seedParagraphs(page, Array.from({ length: 36 }, (_, index) => `第 ${index + 1} 块`));
    const dialog = page.getByRole("dialog", { name: "跳转块" });
    const readonlyToggle = page.getByRole("button", { name: "点击设为只读", exact: true });
    await readonlyToggle.press("Meta+g");
    await expect(dialog).toHaveCount(0);
    await editor.locator(":scope > p").first().click();
    const editorTopBefore = await editor.evaluate((element) => element.getBoundingClientRect().top);
    await editor.press("Meta+g");
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("跳转到块号").press("Meta+g");
    await expect(dialog).toHaveCount(0);
    await editor.press("Alt+g");

    const jumpInput = page.getByRole("dialog", { name: "跳转块" }).getByLabel("跳转到块号");
    await expect(jumpInput).toBeVisible();
    await expect(page.locator(".editor-line-jump")).toHaveCSS("position", "fixed");
    const editorTopAfter = await editor.evaluate((element) => element.getBoundingClientRect().top);
    expect(Math.abs(editorTopAfter - editorTopBefore)).toBeLessThan(1);

    await jumpInput.fill("30");
    await jumpInput.press("Enter");
    await expect(jumpInput).toHaveCount(0);
    await expect.poll(() => editor.evaluate(() => {
      const anchor = window.getSelection()?.anchorNode;
      const block = anchor instanceof Element ? anchor.closest(":scope > p") : anchor?.parentElement?.closest("p");
      return block?.textContent ?? "";
    })).toBe("第 30 块");
    await expect.poll(() => page.locator(".note-editor-scroll").evaluate(
      (element) => (element as HTMLElement).scrollTop,
    )).toBeGreaterThan(100);

    await editor.press("Alt+g");
    await jumpInput.fill("99");
    await jumpInput.press("Enter");
    await expect(page.getByRole("dialog", { name: "跳转块" }).getByRole("status")).toHaveText("请输入 1–36 的块号");
    await jumpInput.press("Escape");
    await expect(jumpInput).toHaveCount(0);
  });

  for (const readonly of [false, true]) {
    test(`块号输入后立即确认会同步 DOM 光标和模型选区（${readonly ? "只读" : "编辑"}）`, async ({ page }) => {
      const editor = await createBlankNote(page);
      await seedParagraphs(page, Array.from({ length: 36 }, (_, index) => `第 ${index + 1} 块`));
      if (readonly) {
        await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
        await expect(editor).toHaveAttribute("contenteditable", "false");
      }
      await editor.press("Meta+g");
      const jumpInput = page.getByRole("dialog", { name: "跳转块" }).getByLabel("跳转到块号");
      // Confirm within the same event turn, while native selection updates
      // from the input may still be pending.
      await jumpInput.evaluate((input: HTMLInputElement) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "30");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      });
      await expect(jumpInput).toHaveCount(0);
      await expect(editor).toBeFocused();
      if (!readonly) {
        await expect.poll(() => editor.evaluate(() => {
          const anchor = window.getSelection()?.anchorNode;
          return anchor?.parentElement?.closest("p")?.textContent ?? "";
        })).toBe("第 30 块");
      }
      await expect(page.locator(".editor-status-block")).toHaveText("Block 30/36");
      await expect.poll(() => page.locator(".note-editor-scroll").evaluate(el => el.scrollTop)).toBeGreaterThan(100);
    });
  }

  test("只读文档仍显示块编号，但不显示插入按钮", async ({ page }) => {
    const editor = await createBlankNote(page);
    await editor.fill("第一行");
    await pressLineBoundary(editor, "end");
    await editor.press("Enter");
    await editor.type("第二行");
    await expect(editor.locator(":scope > p")).toHaveCount(2);

    await openEditorSettings(page);
    const lineNumberToggle = page.getByRole("checkbox", { name: "显示块编号", exact: true });
    await lineNumberToggle.evaluate((input: HTMLInputElement) => input.click());
    await expect(lineNumberToggle).toBeChecked();
    await page.locator(".settings-close").click();
    await expect(page.locator(".note-editor")).toHaveClass(/show-line-numbers/);
    await expect(page.locator(".editor-content-shell")).toHaveCSS("--editor-gutter-width", "30px");

    const readonlyButton = page.getByTitle("点击设为只读");
    await readonlyButton.evaluate((button: HTMLButtonElement) => button.click());
    await expect(editor).toHaveAttribute("contenteditable", "false");

    await expect(page.locator(".editor-block-number")).toHaveText(["1", "2"]);
    await expect(page.locator(".editor-block-insert")).toHaveCount(0);

    const unlockButton = page.getByRole("button", { name: "点击设为可编辑" });
    await expect(unlockButton).toHaveAttribute("aria-pressed", "true");
    await expect(unlockButton.locator("svg")).toHaveCount(1);
    await unlockButton.click();
    await expect(editor).toHaveAttribute("contenteditable", "true");
    await expect(page.getByRole("status").filter({ hasText: "已设置为可编辑" })).toBeVisible();
    await expect(page.getByRole("button", { name: "点击设为只读" })).toHaveAttribute("aria-pressed", "false");
  });

  test("悬停块编号会在原位置显示块格式", async ({ page }) => {
    const editor = await createBlankNote(page);
    await editor.fill("三级标题");
    await editor.press("ControlOrMeta+Alt+3");
    await pressLineBoundary(editor, "end");
    await editor.press("Enter");
    await editor.type("正文");

    await openEditorSettings(page);
    const lineNumberToggle = page.getByRole("checkbox", { name: "显示块编号", exact: true });
    if (!(await lineNumberToggle.isChecked())) {
      await lineNumberToggle.evaluate((input: HTMLInputElement) => input.click());
    }
    await page.locator(".settings-close").click();

    const blockNumbers = page.locator(".editor-block-number");
    await expect(blockNumbers).toHaveText(["1", "2"]);
    await expect(blockNumbers.nth(0)).toHaveAttribute("data-block-format", "H3");
    await expect(blockNumbers.nth(1)).toHaveAttribute("data-block-format", "Text");

    const centerOffsets = await editor.evaluate((element) => {
      const blocks = [...element.querySelectorAll<HTMLElement>(":scope > h3, :scope > p")];
      const numbers = [...document.querySelectorAll<HTMLElement>(".editor-block-number")];
      const firstLineCenter = (block: HTMLElement) => {
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
        let textNode = walker.nextNode();
        while (textNode && !(textNode.textContent ?? "").trim()) textNode = walker.nextNode();
        if (!(textNode instanceof Text)) return 0;
        const text = textNode.textContent ?? "";
        const start = Math.max(0, text.search(/\S/));
        const range = document.createRange();
        range.setStart(textNode, start);
        range.setEnd(textNode, start + 1);
        const rect = range.getClientRects()[0];
        return rect.top + rect.height / 2;
      };
      return blocks.map((block, index) => {
        const number = numbers[index].getBoundingClientRect();
        return Math.abs(number.top + number.height / 2 - firstLineCenter(block));
      });
    });
    expect(centerOffsets).toHaveLength(2);
    expect(Math.max(...centerOffsets)).toBeLessThanOrEqual(1);

    const tooltipOpacity = (element: Element) => getComputedStyle(element, "::after").opacity;
    const inlineStyle = (element: Element) => ({
      numberColor: getComputedStyle(element).color,
      formatBackground: getComputedStyle(element, "::after").backgroundColor,
      formatBorderWidth: getComputedStyle(element, "::after").borderWidth,
    });
    const hoverNumber = async (index: number) => {
      const number = blockNumbers.nth(index);
      const box = await number.boundingBox();
      if (!box) throw new Error("block number geometry not found");
      await number.hover({
        position: { x: Math.max(1, box.width - 2), y: box.height / 2 },
      });
    };
    await expect.poll(() => blockNumbers.nth(0).evaluate(tooltipOpacity)).toBe("0");
    await hoverNumber(0);
    await expect.poll(() => blockNumbers.nth(0).evaluate(tooltipOpacity)).toBe("1");
    await expect.poll(() => blockNumbers.nth(0).evaluate(inlineStyle)).toEqual({
      numberColor: "rgba(0, 0, 0, 0)",
      formatBackground: "rgba(0, 0, 0, 0)",
      formatBorderWidth: "0px",
    });
    await expect.poll(() => blockNumbers.nth(1).evaluate(tooltipOpacity)).toBe("0");
    await hoverNumber(1);
    await expect.poll(() => blockNumbers.nth(1).evaluate(tooltipOpacity)).toBe("1");
    await expect.poll(() => blockNumbers.nth(0).evaluate(tooltipOpacity)).toBe("0");
    await expect.poll(() => blockNumbers.nth(0).evaluate(
      (element) => getComputedStyle(element).color,
    )).not.toBe("rgba(0, 0, 0, 0)");
  });

  test("长代码块的主块号固定对齐标题行而不是块中部", async ({ page }) => {
    const editor = await createBlankNote(page);
    await editor.fill("first line");
    await (await toolbarAction(page, "code")).click();
    for (let index = 2; index <= 12; index += 1) {
      await pressLineBoundary(editor, "end");
      await editor.press("Enter");
      await editor.type(`line ${index}`);
    }

    await openEditorSettings(page);
    const lineNumberToggle = page.getByRole("checkbox", { name: "显示块编号", exact: true });
    if (!(await lineNumberToggle.isChecked())) {
      await lineNumberToggle.evaluate((input: HTMLInputElement) => input.click());
    }
    await page.locator(".settings-close").click();

    const codeNumber = page.locator('.editor-block-number[data-block-format="Code"]');
    await expect(codeNumber).toHaveText("1");
    const readAlignment = () => editor.locator(".code-block-wrap").evaluate((block) => {
      const number = document.querySelector<HTMLElement>('.editor-block-number[data-block-format="Code"]');
      const title = block.querySelector<HTMLElement>(".code-block-title");
      if (!number || !title) return { aligned: false, nearTop: false };
      const textRect = title.getBoundingClientRect();
      const numberRect = number.getBoundingClientRect();
      const blockRect = block.getBoundingClientRect();
      const numberCenter = numberRect.top + numberRect.height / 2;
      const textCenter = textRect.top + textRect.height / 2;
      return {
        aligned: Math.abs(numberCenter - textCenter) < 1.5,
        nearTop: numberCenter < blockRect.top + blockRect.height * 0.25,
      };
    });
    for (const viewport of [
      { width: 390, height: 760 },
      { width: 760, height: 390 },
      { width: 390, height: 760 },
    ]) {
      await page.setViewportSize(viewport);
      await expect.poll(readAlignment).toEqual({ aligned: true, nearTop: true });
    }
  });

  test("只有明确的加号按钮会插入段落", async ({ page }) => {
    const editor = await createBlankNote(page);
    await editor.fill("第一块\n第二块");
    await expect(editor.locator(":scope > p")).toHaveCount(2);

    await openEditorSettings(page);
    const lineNumberToggle = page.getByRole("checkbox", { name: "显示块编号", exact: true });
    if (!(await lineNumberToggle.isChecked())) {
      await lineNumberToggle.evaluate((input: HTMLInputElement) => input.click());
    }
    await page.locator(".settings-close").click();
    await expect(page.locator(".editor-block-number")).toHaveText(["1", "2"]);
    await expect(page.locator(".editor-block-insert")).toHaveCount(3);

    const gutterLanes = await page.locator(".editor-content-shell").evaluate((shell) => {
      const number = shell.querySelector(".editor-block-number")!.getBoundingClientRect();
      const insert = shell.querySelector(".editor-block-insert")!.getBoundingClientRect();
      return { insertRight: insert.right, numberLeft: number.left };
    });
    expect(gutterLanes.insertRight).toBeLessThanOrEqual(gutterLanes.numberLeft);

    // 编号仅用于显示，强制触发点击也不能产生编辑事务。
    await page.locator(".editor-block-number").first().dispatchEvent("click");
    await expect(editor.locator(":scope > p")).toHaveCount(2);

    await page.getByRole("button", { name: "在第 1 块后插入段落" }).click();
    // Tiptap restores DOM focus on the next animation frame on desktop.
    await expect(editor).toBeFocused();
    await page.keyboard.type("插入块");
    await expect(editor.locator(":scope > p")).toHaveCount(3);
    await expect(editor.locator(":scope > p").nth(1)).toHaveText("插入块");
  });

  test("分割线后的插入按钮位于分割线与下一块之间", async ({ page }) => {
    const editor = await createBlankNote(page);
    await editor.fill("第一块");
    await pressLineBoundary(editor, "end");
    await editor.press("Enter");
    await editor.type("---");
    await expect(editor.locator(":scope > hr")).toHaveCount(1);
    await editor.type("下一块");

    await openEditorSettings(page);
    const lineNumberToggle = page.getByRole("checkbox", { name: "显示块编号", exact: true });
    if (!(await lineNumberToggle.isChecked())) {
      await lineNumberToggle.evaluate((input: HTMLInputElement) => input.click());
    }
    await page.locator(".settings-close").click();
    await expect(page.locator(".editor-block-number")).toHaveText(["1", "2", "3"]);

    const dividerBox = await editor.locator(":scope > hr").boundingBox();
    const nextBlockBox = await editor.locator(":scope > p").last().boundingBox();
    const insertBox = await page.getByRole("button", { name: "在第 2 块后插入段落" }).boundingBox();
    if (!dividerBox || !nextBlockBox || !insertBox) throw new Error("gutter geometry not found");
    const insertCenter = insertBox.y + insertBox.height / 2;
    expect(insertCenter).toBeGreaterThan(dividerBox.y + dividerBox.height + 2);
    expect(insertCenter).toBeLessThan(nextBlockBox.y);
  });

  test("有序与无序列表缩进在块号开关前后保持稳定", async ({ page }) => {
    const editor = await createListFixture(page);
    const markdown = "正文\n\n- 无序项目\n\n1. 有序项目";
    await editor.evaluate((element, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      element.dispatchEvent(new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }));
    }, markdown);
    await expect(editor.locator(":scope > ul")).toHaveCount(1);
    await expect(editor.locator(":scope > ol")).toHaveCount(1);

    const readGeometry = () => editor.evaluate((element) => {
      const paragraph = element.querySelector(":scope > p")!;
      const unordered = element.querySelector(":scope > ul")!;
      const ordered = element.querySelector(":scope > ol")!;
      const unorderedItem = unordered.querySelector(":scope > li")!;
      const orderedItem = ordered.querySelector(":scope > li")!;
      const unorderedBlockNumber = document.querySelector<HTMLElement>('.editor-block-number[data-block-format="UL"]');
      const orderedBlockNumber = document.querySelector<HTMLElement>('.editor-block-number[data-block-format="OL"]');
      const rect = (target: Element) => target.getBoundingClientRect();
      const center = (target: Element | null) => {
        if (!target) return null;
        const box = rect(target);
        return box.top + box.height / 2;
      };
      const firstTextCenter = (target: Element) => {
        const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
        let textNode = walker.nextNode();
        while (textNode && !(textNode.textContent ?? "").trim()) textNode = walker.nextNode();
        if (!(textNode instanceof Text)) return null;
        const text = textNode.textContent ?? "";
        const start = Math.max(0, text.search(/\S/));
        const range = document.createRange();
        range.setStart(textNode, start);
        range.setEnd(textNode, start + 1);
        const box = range.getClientRects()[0];
        return box.top + box.height / 2;
      };
      return {
        paragraphLeft: rect(paragraph).left,
        unorderedLeft: rect(unordered).left,
        orderedLeft: rect(ordered).left,
        unorderedItemLeft: rect(unorderedItem).left,
        orderedItemLeft: rect(orderedItem).left,
        unorderedPadding: Number.parseFloat(getComputedStyle(unordered).paddingInlineStart),
        orderedPadding: Number.parseFloat(getComputedStyle(ordered).paddingInlineStart),
        fontSize: Number.parseFloat(getComputedStyle(ordered).fontSize),
        orderedOffset: Number.parseFloat(
          getComputedStyle(ordered).getPropertyValue("--editor-ordered-list-offset"),
        ),
        orderedMarker: getComputedStyle(orderedItem, "::before").content,
        orderedNativeMarker: getComputedStyle(orderedItem, "::marker").content,
        unorderedBlockNumberCenter: center(unorderedBlockNumber),
        orderedBlockNumberRight: orderedBlockNumber ? rect(orderedBlockNumber).right : null,
        orderedBlockNumberCenter: center(orderedBlockNumber),
        unorderedFirstLineCenter: firstTextCenter(unordered),
        orderedFirstLineCenter: firstTextCenter(ordered),
      };
    });

    const withoutNumbers = await readGeometry();
    expect(withoutNumbers.unorderedItemLeft - withoutNumbers.unorderedLeft)
      .toBeCloseTo(withoutNumbers.unorderedPadding, 1);
    expect(withoutNumbers.orderedItemLeft - withoutNumbers.orderedLeft)
      .toBeCloseTo(withoutNumbers.orderedPadding, 1);
    // Ordered markers now sit at the content edge; unordered markers retain
    // their hanging indent. Toggling the gutter must not alter either layout.
    expect(withoutNumbers.orderedOffset).toBe(0);
    const expectedOrderedOffset = withoutNumbers.orderedPadding - withoutNumbers.unorderedPadding;
    expect(withoutNumbers.orderedPadding).toBe(0);
    expect(withoutNumbers.orderedItemLeft - withoutNumbers.unorderedItemLeft)
      .toBeCloseTo(expectedOrderedOffset, 1);
    expect(withoutNumbers.orderedMarker).toContain("counter(editor-list-item)");
    expect(withoutNumbers.orderedMarker).not.toContain("•");
    expect(withoutNumbers.orderedNativeMarker).toBe('""');

    await openEditorSettings(page);
    const lineNumberToggle = page.getByRole("checkbox", { name: "显示块编号", exact: true });
    if (!(await lineNumberToggle.isChecked())) {
      await lineNumberToggle.evaluate((input: HTMLInputElement) => input.click());
    }
    await page.locator(".settings-close").click();
    await expect(page.locator('.editor-block-number[data-block-format="OL"]')).toHaveCount(1);

    const withNumbers = await readGeometry();
    expect(withNumbers.unorderedPadding).toBeCloseTo(withoutNumbers.unorderedPadding, 1);
    expect(withNumbers.orderedPadding).toBeCloseTo(withoutNumbers.orderedPadding, 1);
    expect(withNumbers.unorderedItemLeft - withNumbers.unorderedLeft)
      .toBeCloseTo(withoutNumbers.unorderedItemLeft - withoutNumbers.unorderedLeft, 1);
    expect(withNumbers.orderedItemLeft - withNumbers.orderedLeft)
      .toBeCloseTo(withoutNumbers.orderedItemLeft - withoutNumbers.orderedLeft, 1);
    expect(withNumbers.orderedItemLeft - withNumbers.unorderedItemLeft)
      .toBeCloseTo(expectedOrderedOffset, 1);
    expect(withNumbers.unorderedLeft - withNumbers.paragraphLeft).toBeCloseTo(0, 1);
    expect(withNumbers.orderedLeft - withNumbers.paragraphLeft).toBeCloseTo(0, 1);
    expect(withNumbers.orderedBlockNumberRight).not.toBeNull();
    expect(withNumbers.orderedBlockNumberRight!).toBeLessThanOrEqual(withNumbers.orderedLeft);
    expect(Math.abs(withNumbers.unorderedBlockNumberCenter! - withNumbers.unorderedFirstLineCenter!))
      .toBeLessThanOrEqual(1);
    expect(Math.abs(withNumbers.orderedBlockNumberCenter! - withNumbers.orderedFirstLineCenter!))
      .toBeLessThanOrEqual(2); // CJK glyph boxes and the 13px gutter have slightly different optical centers.
  });

  test("多位有序编号按左沿对齐且不侵入块号沟槽", async ({ page }) => {
    const editor = await createListFixture(page);
    const markdown = Array.from({ length: 105 }, (_, index) => `${index + 1}. 项目 ${index + 1}`)
      .join("\n");
    await editor.evaluate((element, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      element.dispatchEvent(new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }));
    }, markdown);
    const ordered = editor.locator(":scope > ol");
    await expect(ordered.locator(":scope > li")).toHaveCount(105);

    await openEditorSettings(page);
    const lineNumberToggle = page.getByRole("checkbox", { name: "显示块编号", exact: true });
    if (!(await lineNumberToggle.isChecked())) {
      await lineNumberToggle.evaluate((input: HTMLInputElement) => input.click());
    }
    await page.locator(".settings-close").click();
    await expect(page.locator('.editor-block-number[data-block-format="OL"]')).toHaveCount(1);

    const geometry = await ordered.evaluate((list) => {
      const items = Array.from(list.querySelectorAll(":scope > li"));
      const marker = (index: number) => {
        const item = items[index];
        const itemBox = item.getBoundingClientRect();
        const style = getComputedStyle(item, "::before");
        const width = Number.parseFloat(getComputedStyle(item).gridTemplateColumns);
        const left = itemBox.left;
        const text = item.querySelector("p")!;
        const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        range.selectNodeContents(walker.nextNode()!);
        const textLeft = range.getBoundingClientRect().left;
        return {
          left,
          right: left + width,
          textAlign: style.textAlign,
          width,
          gap: textLeft - left - width,
          configuredGap: Number.parseFloat(getComputedStyle(item).fontSize)
            * Number.parseFloat(getComputedStyle(item).getPropertyValue("--editor-list-marker-gap")),
        };
      };
      const blockNumber = document.querySelector<HTMLElement>(
        '.editor-block-number[data-block-format="OL"]',
      );
      return {
        listLeft: list.getBoundingClientRect().left,
        blockNumberRight: blockNumber?.getBoundingClientRect().right ?? null,
        marker1: marker(0),
        marker10: marker(9),
        marker100: marker(99),
      };
    });

    expect(geometry.marker1.textAlign).toBe("left");
    expect(geometry.marker1.left).toBeCloseTo(geometry.marker10.left, 1);
    expect(geometry.marker1.left).toBeCloseTo(geometry.marker100.left, 1);
    expect(geometry.marker1.width).toBeGreaterThan(0);
    expect(geometry.marker100.gap).toBeCloseTo(geometry.marker100.configuredGap, 1);
    expect(geometry.marker100.left).toBeGreaterThanOrEqual(geometry.listLeft - 1);
    expect(geometry.blockNumberRight).not.toBeNull();
    expect(geometry.blockNumberRight!).toBeLessThanOrEqual(geometry.marker100.left);
  });

  test("状态栏块号跟随光标并可独立关闭", async ({ page }) => {
    const editor = await createBlankNote(page);
    await seedParagraphs(page, ["第一块", "第二块", "第三块"]);
    await editor.locator(":scope > p").nth(1).click();
    await expect(page.locator(".editor-status-block")).toHaveText("Block 2/3");
    await expect(page.locator(".editor-status-position")).toBeVisible();

    await openEditorSettings(page);
    const statusToggle = page.locator(".settings-field").filter({ hasText: "状态栏块号" })
      .locator('input[type="checkbox"]');
    await expect(statusToggle).toBeChecked();
    await statusToggle.evaluate((input: HTMLInputElement) => input.click());
    await page.locator(".settings-close").click();

    await expect(page.locator(".editor-status-block")).toHaveCount(0);
    await expect(page.locator(".editor-status-position")).toBeVisible();
    await page.reload();
    await expect(page.locator(".editor-status-block")).toHaveCount(0);
  });
});

test("局部只读块号跳转保留虚拟渲染，快捷键可收回浮层", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("nr:experimentalReadonlyRendering", "true"));
  const editor = await createBlankNote(page);
  await seedParagraphs(page, Array.from({ length: 100 }, (_, i) => `跳转测试 ${i + 1}`));
  await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  const body = page.locator(".vr-body");
  await expect(body).toBeVisible();
  const root = page.locator(".note-editor-scroll");
  const before = await root.boundingBox();
  await page.evaluate(async () => (await import("/src/lib/native-menu-registry.ts")).runNativeMenuAction("document.jump"));
  const dialog = page.getByRole("dialog", { name: "跳转块" });
  const input = dialog.getByLabel("跳转到块号");
  await expect(input).toBeFocused();
  expect((await root.boundingBox())!.height).toBeCloseTo(before!.height, 0);
  await input.press("Meta+g");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("Meta+g");
  await input.fill("90");
  await input.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".vr-note")).toBeVisible();
  await expect.poll(() => root.evaluate(el => el.scrollTop)).toBeGreaterThan(500);
  await expect(page.getByText("跳转测试 90", { exact: true })).toBeVisible();
});
