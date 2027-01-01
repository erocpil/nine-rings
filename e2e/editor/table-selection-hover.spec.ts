import { expect, test, type Page } from "@playwright/test";
import { createBlankDocument, setRenderedFixture } from "../helpers/document";
import { ensureEditorToolsExpanded } from "../helpers/editor-toolbar";
import { selectSource, replaceSource, sourceInfo } from "../helpers/source-editor";

async function hoverNativeSelection(page: Page, expected: string) {
  await expect
    .poll(() => page.evaluate(() => document.getSelection()?.toString() ?? ""))
    .toBe(expected);
  const point = await page.evaluate(() => {
    const rect = document.getSelection()!.getRangeAt(0).getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(point.x, point.y);
}

test("表格行列选择、合并拆分与背景色保存重载及源码往返", async ({ page }) => {
  await createBlankDocument(page);
  const editor = page.locator(".ProseMirror");
  await page.getByTitle("插入 3×3 表格", { exact: true }).click();
  const cells = editor.locator("th,td");
  await cells.nth(3).click();
  await page.getByTitle("选择当前行", { exact: true }).click();
  await expect(editor.locator(".selectedCell")).toHaveCount(3);
  await page.getByTitle("表格操作", { exact: true }).click();
  await page.getByRole("button", { name: "合并所选单元格", exact: true }).click();
  await expect(editor.locator('td[colspan="3"]')).toHaveCount(1);
  await page.getByRole("button", { name: "选择背景色", exact: true }).click();
  await page.getByRole("button", { name: "背景色 #d6a348", exact: true }).click();
  await expect(editor.locator('td[colspan="3"]')).toHaveAttribute("data-background-color", "#d6a348");
  await expect.poll(() => page.evaluate(async () => {
    const { api } = await import("/src/lib/api.ts");
    const note = await api.notes.get(localStorage.getItem("nr:lastNote")!);
    return JSON.stringify(note?.content);
  })).toContain('"colspan":3');
  await page.reload();
  await expect(editor.locator('td[colspan="3"]')).toHaveAttribute("data-background-color", "#d6a348");
  await ensureEditorToolsExpanded(page);
  await page.getByRole("button", { name: "源码", exact: true }).click();
  const source = page.getByRole("textbox", { name: "Markdown 源码", exact: true });
  await expect(source).toContainText('colspan="3"');
  // Make a real source edit so the parser, rather than unchanged-source reuse, is exercised.
  const info = await sourceInfo(source);
  await replaceSource(source, info.value + "\n\n尾部");
  await page.getByRole("button", { name: "渲染", exact: true }).click();
  await expect(editor.locator('td[colspan="3"]')).toHaveAttribute("data-background-color", "#d6a348");
  await ensureEditorToolsExpanded(page);
  await editor.locator('td[colspan="3"]').click();
  await page.getByTitle("表格操作", { exact: true }).click();
  await page.getByRole("button", { name: "拆分单元格", exact: true }).click();
  await expect(editor.locator("th,td")).toHaveCount(9);
  await editor.locator("td").first().click();
  await page.getByTitle("选择当前列", { exact: true }).click();
  await expect(editor.locator(".selectedCell")).toHaveCount(3);
});

for (const readonly of [false, true]) {
  test(`跨表格拖动保持文字选区和起点 readonly=${readonly}`, async ({ page }) => {
    await createBlankDocument(page);
    await setRenderedFixture(page, [
      "<p>Before ordinary text</p>",
      "<table><tbody><tr><td><p>First table start</p></td><td><p>First table right</p></td></tr>",
      "<tr><td><p>First table bottom</p></td><td><p>First table end</p></td></tr></tbody></table>",
      "<p>Between the tables</p>",
      "<table><tbody><tr><td><p>Second table start</p></td><td><p>Second table end</p></td></tr></tbody></table>",
      "<p>After ordinary text</p>",
    ].join(""));
    if (readonly) await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
    const body = page.locator(".ProseMirror:visible");
    await expect(body).toHaveAttribute("contenteditable", String(!readonly));
    const startText = "Before ordinary text";
    const endText = "Second table start";
    const point = (text: string, offset: number) => body.getByText(text, { exact: true }).evaluate((element, offset) => {
      const range = document.createRange();
      range.setStart(element.firstChild!, offset);
      range.setEnd(element.firstChild!, offset + 1);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + 1, y: rect.y + rect.height / 2 };
    }, offset);
    const start = await point(startText, 3);
    const end = await point(endText, 8);
    await body.evaluate(element => {
      type RecordedSelection = { anchor: number; head: number; wholeCells: boolean; normalized: boolean };
      const observed: RecordedSelection[] = [];
      const editor = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
      editor.on("transaction", ({ transaction }) => {
        if (!transaction.selectionSet) return;
        const selection = editor.state.selection;
        observed.push({
          anchor: selection.anchor,
          head: selection.head,
          wholeCells: "$anchorCell" in selection,
          normalized: !transaction.selection.eq(selection),
        });
      });
      Object.assign(element, { recordedTableSelections: observed });
    });
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 24 });
    await expect(body.locator(".selectedCell")).toHaveCount(0);
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toContain("Between the tables");
    const trace = await body.evaluate(element => (element as Element & {
      recordedTableSelections: { anchor: number; head: number; wholeCells: boolean; normalized: boolean }[];
    }).recordedTableSelections);
    expect(trace.length).toBeGreaterThan(1);
    expect(new Set(trace.map(selection => selection.anchor)).size).toBe(1);
    expect(trace.some(selection => selection.wholeCells || selection.normalized)).toBe(false);
  });
}

for (const readonly of [false, true]) {
  test(`同一表格拖选整格，松开鼠标后保持高亮 readonly=${readonly}`, async ({ page }) => {
    await createBlankDocument(page);
    await setRenderedFixture(page, "<table><tbody>" +
      "<tr><td>口语 Part 1</td><td>直接回应熟悉话题</td><td>本行第三格</td></tr>" +
      "<tr><td>口语 Part 2</td><td>描述场景</td><td>下行第三格</td></tr></tbody></table>");
    if (readonly) await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
    const body = page.locator(".ProseMirror:visible");
    await expect(body).toHaveAttribute("contenteditable", String(!readonly));
    const point = (text: string, offset: number) => body.getByText(text, { exact: true }).evaluate((element, offset) => {
      const range = new Range();
      range.setStart(element.firstChild!, offset);
      range.setEnd(element.firstChild!, offset + 1);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + 1, y: rect.y + rect.height / 2 };
    }, offset);
    const left = await point("口语 Part 1", 2);
    const right = await point("直接回应熟悉话题", 3);
    const selected = body.locator("td.selectedCell");
    await body.evaluate(element => {
      const kinds: boolean[] = [];
      const editor = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
      editor.on("transaction", ({ transaction }) => {
        if (transaction.selectionSet) kinds.push("$anchorCell" in editor.state.selection);
      });
      Object.assign(element, { recordedCellSelections: kinds });
    });
    for (const [start, end] of [[left, right], [right, left]]) {
      // Start each direction from a caret. A drag starting inside the previous
      // whole-cell selection can be interpreted as dragging that selection.
      await body.evaluate((element, start) => {
        const { editor } = element as HTMLElement & { editor: import("@tiptap/core").Editor };
        const point = editor.view.posAtCoords({ left: start.x, top: start.y });
        if (!point) throw new Error("No caret position in the start cell");
        editor.commands.setTextSelection(point.pos);
      }, start);
      await expect(selected).toHaveCount(0);
      await body.evaluate(element => { (element as Element & { recordedCellSelections: boolean[] }).recordedCellSelections.length = 0; });
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(end.x, end.y, { steps: 18 });
      await expect(selected).toHaveText(["口语 Part 1", "直接回应熟悉话题"]);
      await page.mouse.move(end.x + 8, end.y, { steps: 4 });
      await page.mouse.up();
      // Allow the deferred browser-selection synchronization to run.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expect(selected).toHaveText(["口语 Part 1", "直接回应熟悉话题"]);
      const kinds = await body.evaluate(element => (element as Element & { recordedCellSelections: boolean[] }).recordedCellSelections);
      expect(kinds).toContain(true);
      expect(kinds.slice(kinds.indexOf(true))).not.toContain(false);
    }
    expect(await selected.evaluateAll(cells => cells.map(cell => {
      const overlay = getComputedStyle(cell, "::after");
      return [overlay.top, overlay.right, overlay.bottom, overlay.left];
    }))).toEqual(Array.from({ length: 2 }, () => ["0px", "0px", "0px", "0px"]));
    const sameCellStart = await point("描述场景", 1);
    const sameCellEnd = await point("描述场景", 3);
    await page.mouse.move(sameCellStart.x, sameCellStart.y);
    await page.mouse.down();
    await page.mouse.move(sameCellEnd.x, sameCellEnd.y, { steps: 8 });
    await page.mouse.up();
    await expect(selected).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.getSelection()?.toString())).toBe("述场");
  });
}

test("松手后迟到的末格文字选区不会替换整格选择，下一次操作仍可选字", async ({ page }) => {
  await createBlankDocument(page);
  await setRenderedFixture(page, "<table><tbody><tr><td>口语 Part 1</td><td>直接回应熟悉话题</td></tr></tbody></table>");
  const body = page.locator(".ProseMirror:visible");
  const cells = body.locator("td");
  const end = (await cells.last().boundingBox())!;
  await cells.first().hover();
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 });
  const selected = body.locator(".selectedCell");
  await expect(selected).toHaveCount(2);
  await cells.last().evaluate(cell => {
    const doc = cell.ownerDocument;
    // The table plugin has already registered its document mouseup handler.
    // Reproduce a delayed browser selectionchange after it ends the drag.
    doc.addEventListener("mouseup", () => {
      const text = cell.querySelector("p")!.firstChild!;
      doc.getSelection()!.setBaseAndExtent(text, 0, text, 4);
      doc.dispatchEvent(new Event("selectionchange"));
      doc.documentElement.dataset.replayedSelection = "true";
    }, { once: true });
  });
  await page.mouse.up();
  await expect(page.locator("html")).toHaveAttribute("data-replayed-selection", "true");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(selected).toHaveText(["口语 Part 1", "直接回应熟悉话题"]);
  await cells.last().click();
  await expect(selected).toHaveCount(0);
  await page.keyboard.press("Shift+ArrowLeft");
  await expect.poll(() => page.evaluate(() => document.getSelection()?.toString().length)).toBe(1);
});

test("悬停选区展示全部宿主工具，移走收回，文字背景可撤销", async ({ page }) => {
  await createBlankDocument(page);
  const editor = page.locator(".ProseMirror");
  await editor.fill("selected content");
  await editor.evaluate(element => {
    const instance = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
    instance.commands.setTextSelection({from:1,to:9}); instance.view.focus();
  });
  const rect = (await editor.locator("p").boundingBox())!;
  await page.mouse.move(rect.x + 20, rect.y + rect.height / 2);
  const hover = page.getByRole("toolbar", { name: "选区编辑工具", exact: true });
  await expect(hover).toBeVisible();
  await hover.getByRole("button", { name: "加粗 (Ctrl+B)", exact: true }).click();
  await expect(editor.locator("strong")).toHaveText("selected");
  await page.mouse.move(1,1);
  await expect(hover).toHaveCount(0);
  await page.getByRole("button", { name: "选择背景色", exact: true }).click();
  await page.getByRole("button", { name: "背景色 #83a66e", exact: true }).click();
  await expect(editor.locator("mark")).toHaveAttribute("data-background-color", "#83a66e");
  await editor.press("ControlOrMeta+z");
  await expect(editor.locator("mark")).toHaveCount(0);
});

for (const width of [900, 1440]) {
test(`源码选区悬停按工具宽度收缩，格式命令保留选择 ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  await createBlankDocument(page);
  await page.getByRole("button", {name:"源码",exact:true}).click();
  const source = page.getByRole("textbox", {name:"Markdown 源码",exact:true});
  await replaceSource(source,"selected content"); await source.focus(); await selectSource(source,0,8);
  const rect = (await source.locator(".cm-line").boundingBox())!;
  await page.mouse.move(rect.x+20,rect.y+rect.height/2);
  const hover = page.getByRole("toolbar",{name:"选区编辑工具",exact:true});
  await expect(hover).toBeVisible();
  await expect.poll(() => hover.evaluate(element => {
    const box = element.getBoundingClientRect();
    const last = element.lastElementChild!.getBoundingClientRect();
    return element.scrollWidth > element.clientWidth + 1 ? 0 : box.right - last.right;
  })).toBeLessThanOrEqual(10);
  const bounds = (await hover.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(8);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(width - 8);
  expect(await hover.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
  const bold = hover.getByRole("button", { name: "加粗", exact: true });
  await expect(bold).toHaveClass(/menu-btn/);
  await expect(bold).not.toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(hover.locator(".toolbar-split-button")).toHaveCount(2);
  await bold.click();
  await expect(source).toContainText("**selected** content");
});

}

for (const readonly of [false, true]) {
test(`源码选区折叠菜单锚定实际按钮并保持可操作 readonly=${readonly}`, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await createBlankDocument(page);
  await page.getByRole("button", { name: "源码", exact: true }).click();
  const source = page.getByRole("textbox", { name: "Markdown 源码", exact: true });
  const text = "# Chapter\n" + Array.from({ length: 12 }, (_, i) => `正文 ${i}`).join("\n") + "\n## target\nchild";
  await replaceSource(source, text);
  if (readonly) await page.getByRole("button", { name: "设置只读", exact: true }).click();
  await selectSource(source, text.indexOf("target"), text.indexOf("target") + 6);
  await hoverNativeSelection(page, "target");
  const hover = page.getByRole("toolbar", { name: "选区编辑工具", exact: true });
  const trigger = hover.getByRole("button", { name: "选择折叠标题级别", exact: true });
  await expect(trigger).toBeVisible();
  // Selection tools put text editing first. Measure the fold control after
  // revealing it, in the same on-screen position that receives the click.
  await trigger.scrollIntoViewIfNeeded();
  const anchor = (await trigger.boundingBox())!;
  await trigger.click();
  const menu = page.getByRole("menu", { name: "折叠标题级别", exact: true });
  await expect(menu).toBeVisible();
  const bounds = (await menu.boundingBox())!;
  expect(Math.abs(bounds.x - anchor.x)).toBeLessThanOrEqual(1);
  expect(Math.min(Math.abs(bounds.y - anchor.y - anchor.height - 6), Math.abs(bounds.y + bounds.height + 6 - anchor.y))).toBeLessThanOrEqual(1);
  await menu.getByRole("menuitem", { name: "折叠 H2 及更深标题", exact: true }).hover();
  // Exceed the toolbar's leave timer to catch premature dismissal on menu entry.
  await page.waitForTimeout(250);
  await expect(hover).toBeVisible();
  await menu.getByRole("menuitem", { name: "折叠 H2 及更深标题", exact: true }).click();
  await expect(page.locator(".cm-foldPlaceholder")).toBeVisible();
  expect((await sourceInfo(source)).value).toBe(text);
});
}

test("合并表格及引用锚点自动保存后通过认证并拒绝未知元数据", async ({ page }) => {
  await createBlankDocument(page);
  const editor = page.locator(".note-editor:visible .tiptap.ProseMirror").first();
  await editor.evaluate(async element => {
    const { default: fixture } = await import("/schema/sync/fixtures/candidate-table-v1.json");
    const { deltaToProseMirror } = await import("/src/lib/delta-converter.ts");
    const instance = (element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor;
    instance.commands.setContent(deltaToProseMirror(fixture.notes[1].content), true);
  });
  await expect(editor.locator('th[colspan="2"][rowspan="2"]')).toHaveAttribute("data-background-color", "#dde8d8");
  await editor.locator("th p").first().click();
  await page.keyboard.type("edited");
  await editor.evaluate(async element => {
    const { createReferenceAnchor } = await import("/src/extensions/ReferenceAnchors.ts");
    createReferenceAnchor((element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor, "block", 4);
  });
  await expect.poll(() => page.evaluate(async () => {
    const { api } = await import("/src/lib/api.ts");
    const { reviewCandidatePayload } = await import("/src/lib/sync/candidate-write-policy.ts");
    const { default: fixture } = await import("/schema/sync/fixtures/candidate-table-v1.json");
    const note = await api.notes.get(localStorage.getItem("nr:lastNote")!);
    if (!note || !JSON.stringify(note.content).includes("edited")) return false;
    // Both table body and actual mapped anchors must be certified. Unknown
    // metadata is still rejected rather than omitted from the candidate.
    const review = reviewCandidatePayload(JSON.stringify({ ...fixture, notes: [{ ...fixture.notes[1], content: { ops: note.content.ops } }] }), "web");
    const full = reviewCandidatePayload(JSON.stringify({ ...fixture, notes: [{ ...fixture.notes[1], content: note.content }] }), "web");
    const unknown = reviewCandidatePayload(JSON.stringify({ ...fixture, notes: [{ ...fixture.notes[1], content: { ...note.content, metadata: { ...note.content.metadata, futureField: true } } }] }), "web");
    return review.eligible && full.eligible && full.requiredFeatures.includes("reference-anchors-v1")
      && note.content.metadata?.referenceAnchors?.length === 1 && !unknown.eligible;
  })).toBe(true);
  const savedAnchors = await page.evaluate(async () => {
    const { api } = await import("/src/lib/api.ts");
    return (await api.notes.get(localStorage.getItem("nr:lastNote")!))!.content.metadata!.referenceAnchors;
  });
  await page.reload();
  await expect(editor.locator('th[colspan="2"][rowspan="2"]')).toHaveAttribute("data-background-color", "#dde8d8");
  await expect.poll(() => editor.evaluate(async element => {
    const { referenceAnchorPluginKey } = await import("/src/extensions/ReferenceAnchors.ts");
    return referenceAnchorPluginKey.getState((element as HTMLElement & { editor: import("@tiptap/core").Editor }).editor.state)?.anchors;
  })).toEqual(savedAnchors);
  await expect(editor.locator("th p")).toHaveCount(2);
  await expect(editor.locator("th")).toContainText("edited");
});

test("选区工具栏移入时即取消收回，帧处理延迟也不丢失按钮", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await createBlankDocument(page);
  await page.getByRole("button", { name: "源码", exact: true }).click();
  const source = page.getByRole("textbox", {
    name: "Markdown 源码",
    exact: true,
  });
  const text =
    "# Chapter\n" +
    Array.from({ length: 12 }, (_, i) => `正文 ${i}`).join("\n") +
    "\n## target\ncontent";
  await replaceSource(source, text);
  await selectSource(
    source,
    text.indexOf("target"),
    text.indexOf("target") + 6,
  );
  await hoverNativeSelection(page, "target");
  const hover = page.getByRole("toolbar", {
    name: "选区编辑工具",
    exact: true,
  });
  const trigger = hover.getByRole("button", {
    name: "选择折叠标题级别",
    exact: true,
  });
  await expect(trigger).toBeVisible();
  await trigger.scrollIntoViewIfNeeded();
  const button = (await trigger.boundingBox())!;
  await page.mouse.move(1300, 900);
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const raf = window.requestAnimationFrame,
      cancel = window.cancelAnimationFrame;
    const pending = new Map<number, FrameRequestCallback>();
    let next = 1000000;
    window.requestAnimationFrame = (callback) => {
      const id = ++next;
      pending.set(id, callback);
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      pending.delete(id);
    };
    (window as any).__resumeSelectionFrames = () => {
      window.requestAnimationFrame = raf;
      window.cancelAnimationFrame = cancel;
      for (const callback of pending.values()) raf(callback);
    };
  });
  try {
    await page.mouse.move(
      button.x + button.width / 2,
      button.y + button.height / 2,
    );
    await page.waitForTimeout(200); // Exceed the leave deadline while rAF is stalled.
    await expect(hover).toBeVisible();
    await expect(trigger).toBeVisible();
  } finally {
    await page.evaluate(() => (window as any).__resumeSelectionFrames());
  }
  await trigger.click();
  await expect(
    page.getByRole("menu", { name: "折叠标题级别", exact: true }),
  ).toBeVisible();
});
