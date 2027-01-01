import { expect, type Locator, type Page } from "@playwright/test";
import { DOCUMENT_LANGUAGE_OPTIONS } from "../../src/lib/document-language";
import { ensureEditorToolsExpanded } from "./editor-toolbar";

/** Expand more-tools when needed, then return the shared source toolbar. */
export async function visibleSourceToolbar(page: Page) {
  await ensureEditorToolsExpanded(page);
  const toolbar = page.getByRole("toolbar", { name: "源码编辑工具", exact: true });
  await expect(toolbar).toBeVisible();
  return toolbar;
}

export const wrappedSourceSample = [
  "更多信息请参考[课程说明](course-overview.md)。",
  "  \t阅读[讨论课程安排的对话](Education_Practical_Life_Skills_Dialogue.mp3)，" +
    "听一遍作答。再听一遍，找出两位说话人达成一致的地方。".repeat(4),
].join("\n");

export async function expectSourceWhitespaceWrapping(area: Locator) {
  const page = area.page();
  await ensureEditorToolsExpanded(page);
  const source = await sourceInfo(area);
  const wrap = page.getByRole("button", { name: "软换行", exact: true });
  await expect(wrap).toHaveAttribute("aria-pressed", "true");
  await selectSource(area, source.value.indexOf("\n"));

  // Fit the first row against the right inset to exercise the wrap boundary
  // with each platform's actual source font, gutter and scrollbar widths.
  await area.evaluate(element => {
    const scroller = element.closest<HTMLElement>(".cm-scroller")!;
    const line = element.querySelector(".cm-activeLine")!;
    const text = document.createRange();
    text.selectNodeContents(line);
    const right = text.getBoundingClientRect().right;
    const inset = parseFloat(getComputedStyle(line).paddingInlineEnd);
    const gutter = scroller.offsetWidth - scroller.clientWidth;
    scroller.style.width = `${Math.ceil(right - scroller.getBoundingClientRect().left + inset + gutter)}px`;
  });
  const measure = () => area.evaluate(element => {
    const scroller = element.closest<HTMLElement>(".cm-scroller")!;
    const lines = [...element.querySelectorAll(".cm-line")];
    return {
      heights: lines.map(line => line.getBoundingClientRect().height),
      overflow: scroller.scrollWidth - scroller.clientWidth,
      left: scroller.scrollLeft,
      outsideHighlight: lines.some(line => {
        const text = document.createRange();
        text.selectNodeContents(line);
        return text.getBoundingClientRect().right > line.getBoundingClientRect().right + 1;
      }),
    };
  });

  const baseline = await measure();
  expect(baseline.heights[1]).toBeGreaterThan(baseline.heights[0]);
  expect(baseline.overflow).toBeLessThanOrEqual(1);
  expect(baseline.left).toBe(0);
  expect(baseline.outsideHighlight).toBe(false);
  await page.getByRole("button", { name: "显示不可见字符", exact: true }).click();
  await expect(area.locator(".cm-activeLine .cm-source-whitespace-eol")).toHaveCount(1);
  await expect(area.locator(".cm-source-whitespace-tab")).toHaveCount(1);
  await expect.poll(measure).toEqual(baseline);

  await selectSource(area, source.value.length);
  await expect(area.locator(".cm-activeLine")).toContainText("找出两位说话人");
  await expect.poll(measure).toEqual(baseline);
  await wrap.click();
  await expect.poll(async () => (await measure()).overflow).toBeGreaterThan(100);
  await wrap.click();
  await expect.poll(measure).toEqual(baseline);
  expect((await sourceInfo(area)).value).toBe(source.value);
}

export async function selectDocumentLanguage(page: import("@playwright/test").Page, language: string) {
  const picker = page.getByRole("combobox", { name: "文件格式", exact: true });
  if (await picker.isVisible().catch(() => false)) {
    await picker.selectOption(language);
    return;
  }
  const button = page.locator(".editor-status-bar").getByRole("button", { name: "文件格式", exact: true });
  if (await button.isVisible().catch(() => false) && await button.isEnabled()) {
    await button.click();
    const option = DOCUMENT_LANGUAGE_OPTIONS.find(option => option.value === language)!;
    await page.getByRole("menuitemcheckbox", { name: option.label, exact: true }).click();
    return;
  }
  await page.evaluate(async value => {
    const { runNativeMenuAction } = await import("/src/lib/native-menu-registry.ts");
    runNativeMenuAction(`format.language.${value || "text"}`);
  }, language);
}

async function prepare(area: Locator) {
  await area.evaluate((element) => {
    type View = import("@codemirror/view").EditorView;
    type EditorDOM = HTMLElement & { cmTile?: { root?: { view?: View } } };
    // Use the production editor's live instance, including its own extensions.
    // This is the same DOM attachment used by EditorView.findFromDOM.
    const content = (element.matches(".cm-content") ? element : element.querySelector(".cm-content")) as EditorDOM | null;
    const view = content?.cmTile?.root?.view;
    if (!view) throw new Error("Missing source editor view");
    (window as unknown as { sourceCM: { EditorView: typeof import("@codemirror/view").EditorView } }).sourceCM = {
      EditorView: view.constructor as typeof import("@codemirror/view").EditorView,
    };
  });
}
export async function sourceInfo(area: Locator) {
  await prepare(area);
  for (let attempt = 0; ; attempt++) {
    try {
      return await area.evaluate((el) => {
        const { EditorView } = (
          window as unknown as { sourceCM: typeof import("@codemirror/view") }
        ).sourceCM;
        const view = EditorView.findFromDOM(el)!;
        if (!view.dom.isConnected) throw new Error("Detached source editor");
        const rect = view.scrollDOM.getBoundingClientRect();
        const offset =
          view.posAtCoords(
            {
              x: view.contentDOM.getBoundingClientRect().left + 12,
              y: rect.top + 2,
            },
            false,
          ) ?? view.viewport.from;
        return {
          value: view.state.doc.toString(),
          selectionStart: view.state.selection.main.from,
          selectionEnd: view.state.selection.main.to,
          scrollTop: view.scrollDOM.scrollTop,
          offset,
          readonly: view.state.readOnly,
        };
      });
    } catch (error) {
      if (attempt >= 3 || !String(error).includes("Detached source editor"))
        throw error;
      await area
        .page()
        .evaluate(
          () => new Promise((resolve) => requestAnimationFrame(resolve)),
        );
    }
  }
}
export async function clickSourceLineNumber(area: Locator, line: number, extend = false) {
  await prepare(area);
  const point = await area.evaluate((element, number) => {
    const { EditorView } = (
      window as unknown as { sourceCM: typeof import("@codemirror/view") }
    ).sourceCM;
    const view = EditorView.findFromDOM(element)!;
    const rect = view.coordsAtPos(view.state.doc.line(number).from)!;
    const gutter = view.dom.querySelector(".cm-lineNumbers")!.getBoundingClientRect();
    return { x: gutter.left + gutter.width / 2, y: (rect.top + rect.bottom) / 2 };
  }, line);
  const page = area.page();
  if (extend) await page.keyboard.down("Shift");
  try { await page.mouse.click(point.x, point.y); }
  finally { if (extend) await page.keyboard.up("Shift"); }
}

export async function selectSource(area: Locator, from: number, to = from) {
  await prepare(area);
  await area.evaluate(
    async (el, range) => {
      const { EditorView } = (
        window as unknown as { sourceCM: typeof import("@codemirror/view") }
      ).sourceCM;
      const view = EditorView.findFromDOM(el)!;
      if (!view.dom.isConnected) throw new Error("Detached source editor");
      view.dispatch({
        selection: { anchor: range.from, head: range.to },
        scrollIntoView: true,
      });
      view.focus();
    },
    { from, to },
  );
}
export async function replaceSource(area: Locator, value: string) {
  await expect(area).toBeEditable();
  await prepare(area);
  await area.evaluate(async (el, value) => {
    const { EditorView } = (
      window as unknown as { sourceCM: typeof import("@codemirror/view") }
    ).sourceCM;
    const view = EditorView.findFromDOM(el)!;
    if (!view.dom.isConnected) throw new Error("Detached source editor");
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
    });
    view.focus();
  }, value);
}
export async function scrollSourceTo(area: Locator, text: string) {
  await prepare(area);
  await area.evaluate(async (el, text) => {
    const { EditorView } = (
      window as unknown as { sourceCM: typeof import("@codemirror/view") }
    ).sourceCM;
    const view = EditorView.findFromDOM(el)!;
    if (!view.dom.isConnected) throw new Error("Detached source editor");
    el.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    const offset = view.state.doc.toString().indexOf(text);
    if (offset < 0) throw new Error("Missing source target");
    view.dispatch({
      effects: (view.constructor as typeof EditorView).scrollIntoView(offset, {
        y: "start",
        yMargin: 0,
      }),
    });
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
  }, text);
}

/** Dispatch paste with its payload intact and report whether the editor prevented the default. */
export async function pasteEditorText(body: Locator, text: string, html?: string) {
  return body.evaluate((element, content) => {
    const data = new DataTransfer();
    data.setData("text/plain", content.text);
    if (content.html !== undefined) data.setData("text/html", content.html);
    const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: data });
    // Firefox drops the supplied clipboard in a synthetic PasteEvent.
    if (!event.clipboardData?.types.length) Object.defineProperty(event, "clipboardData", { value: data });
    return !element.dispatchEvent(event);
  }, { text, html });
}
