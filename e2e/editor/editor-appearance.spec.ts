import { pasteEditorText } from "../helpers/source-editor";
import { expect, test } from "@playwright/test";
import { createBlankDocument } from "../helpers/document";

test("块显示设置迁移到排版页，取消不保存且应用后重载保留", async ({ page }) => {
  await page.goto("/");
  await page.getByTitle("设置", { exact: true }).click();
  await page.getByRole("button", { name: /^编辑器.*字体排版/ }).click();
  const open = page.getByRole("button", { name: /打开排版设置/ });
  await open.click();
  await page.getByLabel("Tab 显示宽度").selectOption("8");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await open.click();
  await expect(page.getByLabel("Tab 显示宽度")).toHaveValue("4");
  await page.getByLabel("Tab 显示宽度").selectOption("8");
  await page.getByLabel("弹层字号").selectOption("20");
  await page.getByLabel("显示空白字符").selectOption("all");
  await page.getByLabel("正文代码最大高度").selectOption("40");
  await page.getByRole("checkbox", { name: "显示代码行号", exact: true }).locator("..").click();
  await page.getByRole("button", { name: "应用到编辑器", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "排版设置" })).toHaveCount(0);
  await page.reload();
  await page.getByTitle("设置", { exact: true }).click();
  await page.getByRole("button", { name: /^编辑器.*字体排版/ }).click();
  await page.getByRole("button", { name: /打开排版设置/ }).click();
  await expect(page.getByLabel("Tab 显示宽度")).toHaveValue("8");
  await expect(page.getByLabel("弹层字号")).toHaveValue("20");
  await expect(page.getByLabel("显示空白字符")).toHaveValue("all");
  await expect(page.getByLabel("正文代码最大高度")).toHaveValue("40");
  await expect(page.getByRole("checkbox", { name: "显示代码行号", exact: true })).toBeChecked();
});

test("排版设置中的调整即时生效并在重载后保持", async ({ page }) => {
  await page.goto("/");
  await page.getByTitle("设置", { exact: true }).click();
  await page.getByRole("button", { name: /^编辑器.*字体排版/ }).click();
  await expect(page.getByText("编辑器排版", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /打开排版设置/ }).click();
  await expect(page.getByRole("dialog", { name: "排版设置" })).toBeVisible();
  await expect(page.getByLabel("编辑器渲染排版预览")).toBeVisible();

  await page.getByLabel("正文字体").selectOption("serif");
  await page.getByRole("button", { name: "增大正文与标题字号" }).click();
  await page.getByRole("button", { name: "增大行距" }).click();
  await page.getByRole("button", { name: "增大正文块间距" }).click();
  await page.getByRole("button", { name: "增大列表层级缩进" }).click();
  await page.getByRole("button", { name: "增大标题上间距" }).click();
  await page.getByRole("button", { name: "减小标题下间距" }).click();
  await page.getByRole("button", { name: "增大列表上间距" }).click();
  await page.getByRole("button", { name: "减小列表下间距" }).click();
  await page.getByLabel("搜索关键字颜色").fill("#33aa77");
  await page.getByRole("button", { name: "应用到编辑器" }).click();

  const app = page.locator(".app");
  await expect.poll(() => app.evaluate((element) => ({
    family: (element as HTMLElement).style.getPropertyValue("--editor-font-family"),
    size: (element as HTMLElement).style.getPropertyValue("--editor-font-size"),
    lineHeight: (element as HTMLElement).style.getPropertyValue("--editor-line-height"),
    blockSpacing: (element as HTMLElement).style.getPropertyValue("--editor-block-spacing"),
    listIndent: (element as HTMLElement).style.getPropertyValue("--editor-list-indent"),
    searchColor: (element as HTMLElement).style.getPropertyValue("--editor-search-highlight"),
    headingTop: (element as HTMLElement).style.getPropertyValue("--editor-heading-margin-top"),
    headingBottom: (element as HTMLElement).style.getPropertyValue("--editor-heading-margin-bottom"),
    listTop: (element as HTMLElement).style.getPropertyValue("--editor-list-margin-top"),
    listBottom: (element as HTMLElement).style.getPropertyValue("--editor-list-margin-bottom"),
  }))).toEqual({
    family: '"Noto Serif SC", "Songti SC", SimSun, serif',
    size: "17px",
    lineHeight: "1.8",
    blockSpacing: "1.05em",
    listIndent: "1.05em",
    searchColor: "#33aa77",
    headingTop: "0.75em",
    headingBottom: "0.3em",
    listTop: "0.3em",
    listBottom: "0.2em",
  });

  await page.getByRole("button", { name: /打开排版设置/ }).click();

  const previewSpacing = await page.getByLabel("编辑器渲染排版预览").evaluate((element) => {
    const fontSize = Number.parseFloat(getComputedStyle(element).fontSize);
    const topLevelList = element.querySelector(":scope > ul");
    const nestedList = element.querySelector(":scope > ul ul");
    const topLevelOrderedList = element.querySelector(":scope > ol");
    const nestedOrderedList = element.querySelector(":scope > ol ol");
    const unorderedItem = topLevelList?.querySelector(":scope > li");
    const orderedItem = topLevelOrderedList?.querySelector(":scope > li");
    const firstParagraph = element.querySelector(":scope > h3 + p");
    const secondParagraph = firstParagraph?.nextElementSibling;
    if (!topLevelList || !nestedList || !topLevelOrderedList || !nestedOrderedList || !unorderedItem || !orderedItem || !firstParagraph || !(secondParagraph instanceof HTMLParagraphElement)) {
      throw new Error("appearance preview spacing fixtures not found");
    }
    const firstBox = firstParagraph.getBoundingClientRect();
    const secondBox = secondParagraph.getBoundingClientRect();
    return {
      paragraphGap: (secondBox.top - firstBox.bottom) / fontSize,
      listTop: Number.parseFloat(getComputedStyle(topLevelList).marginTop) / fontSize,
      listBottom: Number.parseFloat(getComputedStyle(topLevelList).marginBottom) / fontSize,
      nestedTop: Number.parseFloat(getComputedStyle(nestedList).marginTop),
      unorderedIndent: Number.parseFloat(getComputedStyle(topLevelList).paddingInlineStart) / fontSize,
      orderedIndent: Number.parseFloat(getComputedStyle(topLevelOrderedList).paddingInlineStart) / fontSize,
      nestedOrderedIndent: Number.parseFloat(getComputedStyle(nestedOrderedList).paddingInlineStart) / fontSize,
      orderedOffset: Number.parseFloat(
        getComputedStyle(topLevelOrderedList).getPropertyValue("--editor-ordered-list-offset"),
      ),
      unorderedMarker: getComputedStyle(unorderedItem, "::before").content,
      orderedMarker: getComputedStyle(orderedItem, "::before").content,
      orderedNativeMarker: getComputedStyle(orderedItem, "::marker").content,
    };
  });
  expect(previewSpacing.paragraphGap).toBeCloseTo(1.05, 2);
  expect(previewSpacing.listTop).toBeCloseTo(0.3, 2);
  expect(previewSpacing.listBottom).toBeCloseTo(0.2, 2);
  expect(previewSpacing.nestedTop).toBe(0);
  expect(previewSpacing.unorderedIndent).toBeCloseTo(1.05, 2);
  expect(previewSpacing.orderedOffset).toBe(0);
  // Ordered markers are now inline with each item's text; their parent no longer
  // reserves a fixed marker column. Unordered lists retain a hanging marker.
  expect(previewSpacing.orderedIndent).toBe(0);
  expect(previewSpacing.nestedOrderedIndent).toBeCloseTo(previewSpacing.orderedIndent, 2);
  expect(previewSpacing.unorderedMarker).toContain("•");
  expect(previewSpacing.orderedMarker).toContain("counter(editor-list-item)");
  expect(previewSpacing.orderedMarker).not.toContain("•");
  expect(previewSpacing.orderedNativeMarker).toBe('""');

  await page.reload();
  await expect.poll(() => page.locator(".app").evaluate((element) => ({
    size: (element as HTMLElement).style.getPropertyValue("--editor-font-size"),
    lineHeight: (element as HTMLElement).style.getPropertyValue("--editor-line-height"),
    blockSpacing: (element as HTMLElement).style.getPropertyValue("--editor-block-spacing"),
    searchColor: (element as HTMLElement).style.getPropertyValue("--editor-search-highlight"),
    headingTop: (element as HTMLElement).style.getPropertyValue("--editor-heading-margin-top"),
    headingBottom: (element as HTMLElement).style.getPropertyValue("--editor-heading-margin-bottom"),
    listTop: (element as HTMLElement).style.getPropertyValue("--editor-list-margin-top"),
    listBottom: (element as HTMLElement).style.getPropertyValue("--editor-list-margin-bottom"),
  }))).toEqual({ size: "17px", lineHeight: "1.8", blockSpacing: "1.05em", searchColor: "#33aa77", headingTop: "0.75em", headingBottom: "0.3em", listTop: "0.3em", listBottom: "0.2em" });
  await expect(page.locator(".menu-font-size-label")).toHaveText("17");
});

test("中英文自动间距只改变渲染且开关可以持久化", async ({ page }) => {
  await page.addInitScript(() => {
    const originalSupports = CSS.supports.bind(CSS);
    Object.defineProperty(CSS, "supports", {
      configurable: true,
      value: (property: string, value?: string) => property === "text-autospace"
        ? false
        : value === undefined
          ? originalSupports(property)
          : originalSupports(property, value),
    });
  });
  await page.goto("/");
  const editor = page.locator(".ProseMirror");
  await expect(editor).toBeVisible();
  await editor.fill("中文Codex中文，ABC。第3章");

  const noteEditor = page.locator(".note-editor");
  await expect(noteEditor).toHaveClass(/editor-auto-cjk-spacing/);
  await expect(noteEditor).toHaveClass(/editor-cjk-spacing-fallback/);
  await expect(editor.locator("[data-cjk-auto-space=true]")).toHaveCount(3);
  await expect(editor.locator(".cjk-auto-space-before")).toHaveCount(2);
  await expect(editor.locator(".cjk-auto-space-after")).toHaveCount(2);
  await expect(editor).toHaveText("中文Codex中文，ABC。第3章");

  await page.getByTitle("设置", { exact: true }).click();
  await page.getByRole("button", { name: /^编辑器.*字体排版/ }).click();
  await page.getByRole("button", { name: /打开排版设置/ }).click();
  const toggle = page.getByLabel("中英文自动间距");
  await expect(toggle).toBeChecked();
  await page.locator(".editor-appearance-toggle").click();
  await expect(toggle).not.toBeChecked();
  await page.getByRole("button", { name: "应用到编辑器" }).click();
  await expect(noteEditor).not.toHaveClass(/editor-auto-cjk-spacing/);

  await page.reload();
  await expect(page.locator(".note-editor")).not.toHaveClass(/editor-auto-cjk-spacing/);
});

test("Alt-E 聚焦全局搜索而 Ctrl-E 不再占用", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".ProseMirror")).toBeVisible();
  const search = page.getByRole("textbox", { name: "全局搜索", exact: true });

  await page.keyboard.press("Alt+e");
  await expect(search).toBeFocused();

  await page.keyboard.press("Escape");
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("ControlOrMeta+e");
  await expect(page.getByRole("dialog", { name: "全局搜索", exact: true })).toHaveCount(0);
});

test("四至六级标题字号不小于正文", async ({ page }) => {
  await page.goto("/");
  const editor = page.locator(".ProseMirror");
  await expect(editor).toBeVisible();

  const markdown = [
    "#### 四级标题",
    "##### 五级标题",
    "###### 六级标题",
    "正文文字",
  ].join("\n\n");
  await pasteEditorText(editor, markdown);

  const readSizes = () => editor.evaluate((element) => {
    const fontSize = (selector: string) => {
      const target = element.querySelector(selector);
      if (!target) throw new Error(`${selector} not found`);
      return Number.parseFloat(getComputedStyle(target).fontSize);
    };
    return {
      paragraph: fontSize("p"),
      h4: fontSize("h4"),
      h5: fontSize("h5"),
      h6: fontSize("h6"),
    };
  });
  const sizes = await readSizes();
  const noteTitleBefore = await page.locator(".note-title").evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));

  expect(sizes.h4).toBeGreaterThanOrEqual(sizes.paragraph);
  expect(sizes.h5).toBeGreaterThanOrEqual(sizes.paragraph);
  expect(sizes.h6).toBeGreaterThanOrEqual(sizes.paragraph);

  await page.getByTitle("设置", { exact: true }).click();
  await page.getByRole("button", { name: /^编辑器.*字体排版/ }).click();
  await page.getByRole("button", { name: /打开排版设置/ }).click();
  await page.getByRole("button", { name: "增大正文与标题字号" }).click();
  await page.getByRole("button", { name: "应用到编辑器" }).click();

  const enlarged = await readSizes();
  const noteTitleAfter = await page.locator(".note-title").evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
  expect(enlarged.paragraph).toBeGreaterThan(sizes.paragraph);
  expect(enlarged.h4).toBeGreaterThan(sizes.h4);
  expect(enlarged.h5).toBeGreaterThan(sizes.h5);
  expect(enlarged.h6).toBeGreaterThan(sizes.h6);
  // Document chrome has a shared fixed font size; body typography only scales headings.
  expect(noteTitleAfter).toBe(noteTitleBefore);
});

test("纯粗体小节标签与下一段正文保持紧凑间距", async ({ page }) => {
  await createBlankDocument(page);

  const editor = page.locator(".ProseMirror");
  await pasteEditorText(editor, "**概念**\n\n正文说明\n\n下一段正文");

  const paragraphs = editor.locator(":scope > p");
  await expect(paragraphs).toHaveCount(3);
  await expect(paragraphs.nth(0).locator("strong")).toHaveText("概念");
  await expect(paragraphs.nth(0)).toHaveClass(/standalone-strong-label/);
  const spacing = await editor.evaluate((element) => {
    const [label, body, nextBody] = [...element.querySelectorAll<HTMLElement>(":scope > p")];
    const labelRect = label.getBoundingClientRect();
    const bodyRect = body.getBoundingClientRect();
    const nextBodyRect = nextBody.getBoundingClientRect();
    return {
      labelToBody: bodyRect.top - labelRect.bottom,
      bodyToBody: nextBodyRect.top - bodyRect.bottom,
      labelMarginBottom: Number.parseFloat(getComputedStyle(label).marginBottom),
      bodyMarginTop: Number.parseFloat(getComputedStyle(body).marginTop),
    };
  });
  expect(spacing.bodyMarginTop).toBe(0);
  expect(spacing.labelToBody).toBeCloseTo(spacing.labelMarginBottom, 1);
  expect(spacing.labelToBody).toBeLessThan(spacing.bodyToBody / 2);
});

test("局部加粗正文不会改变其后分割线间距", async ({ page }) => {
  await createBlankDocument(page);
  const editor = page.locator(".ProseMirror");
  await pasteEditorText(editor, "这是**第一优先级**。\n\n---\n\n中间正文\n\n这是普通优先级。\n\n---\n\n末尾正文");

  const partialStrong = editor.getByText("这是第一优先级。", { exact: true });
  const regular = editor.getByText("这是普通优先级。", { exact: true });
  await expect(partialStrong.locator("strong")).toHaveText("第一优先级");
  await expect(partialStrong).not.toHaveClass(/standalone-strong-label/);
  await expect(editor.locator(":scope > hr")).toHaveCount(2);
  const gaps = await editor.evaluate((element) => {
    const paragraphs = [...element.querySelectorAll<HTMLElement>(":scope > p")];
    const gapAfter = (text: string) => {
      const paragraph = paragraphs.find((item) => item.textContent === text);
      const rule = paragraph?.nextElementSibling;
      if (!paragraph || !(rule instanceof HTMLHRElement)) throw new Error(`HR after ${text} not found`);
      return rule.getBoundingClientRect().top - paragraph.getBoundingClientRect().bottom;
    };
    return {
      partialStrong: gapAfter("这是第一优先级。"),
      regular: gapAfter("这是普通优先级。"),
    };
  });
  expect(gaps.partialStrong).toBeCloseTo(gaps.regular, 1);
});

test("当前行高亮保持轻量且代码块字号接近正文", async ({ page }) => {
  await page.goto("/");
  const editor = page.locator(".ProseMirror");
  await expect(editor).toBeVisible();

  await pasteEditorText(editor, "```ts\nconst answer = 42;\n```");

  const code = editor.locator("pre code").first();
  await expect(code).toContainText("const answer = 42;");
  const sizes = await editor.evaluate((element) => ({
    body: Number.parseFloat(getComputedStyle(element).fontSize),
    code: Number.parseFloat(getComputedStyle(element.querySelector("pre code")!).fontSize),
    activeLine: getComputedStyle(document.documentElement).getPropertyValue("--activeline-bg").trim(),
  }));
  expect(sizes.code / sizes.body).toBeGreaterThanOrEqual(0.94);
  expect(sizes.code / sizes.body).toBeLessThanOrEqual(1);
  expect(sizes.activeLine).toBe("rgba(9, 105, 218, 0.06)");
});

test("渲染当前块高亮在经典与非经典风格下留出文字边距", async ({ page }) => {
  await createBlankDocument(page, "当前块高亮留白");
  const editor = page.locator(".note-editor .ProseMirror");
  await editor.fill("高亮留白段落");
  const paragraph = editor.locator("p").first();
  for (const style of ["classic", "calm", "nine-rings"] as const) {
    await page.locator("html").evaluate((element, next) => element.setAttribute("data-interface-style", next), style);
    await paragraph.click();
    await expect(paragraph).toHaveClass(/\bProseMirror-activeline\b/);
    const layer = page.locator(".active-block-wash");
    await expect.poll(async () => (await layer.boundingBox())?.y).toBe((await paragraph.boundingBox())?.y);
    const metrics = await paragraph.evaluate(el => {
      const layer = el.closest(".editor-content-shell")!.querySelector(".active-block-wash")!;
      const wash = getComputedStyle(layer, "::before");
      const box = layer.getBoundingClientRect();
      const padBlock = Number.parseFloat(getComputedStyle(layer).getPropertyValue("--activeline-pad-block"));
      const padInline = Number.parseFloat(getComputedStyle(layer).getPropertyValue("--activeline-pad-inline"));
      return {
        padBlock,
        padInline,
        paddingTop: getComputedStyle(el).paddingTop,
        paddingLeft: getComputedStyle(el).paddingLeft,
        content: wash.content,
        top: wash.top,
        right: wash.right,
        bottom: wash.bottom,
        left: wash.left,
        radius: wash.borderRadius,
        background: wash.backgroundColor,
        width: box.width,
      };
    });
    expect(metrics.padBlock).toBe(3);
    expect(metrics.padInline).toBe(7);
    // Text box itself stays unpadded; wash expands via ::before.
    expect(metrics.paddingTop).toBe("0px");
    expect(metrics.paddingLeft).toBe("0px");
    expect(metrics.content).toBe('""');
    expect(metrics.top).toBe("-3px");
    expect(metrics.bottom).toBe("-3px");
    expect(metrics.left).toBe("-7px");
    expect(metrics.right).toBe("-7px");
    expect(metrics.radius).toBe("6px");
    expect(metrics.background).not.toBe("rgba(0, 0, 0, 0)");
  }
});

test("分割线当前块高亮保持全宽，不被主机圆角裁成左侧短线", async ({ page }) => {
  await createBlankDocument(page, "分割线高亮");
  const editor = page.locator(".note-editor .ProseMirror");
  await page.getByRole("button", { name: "源码", exact: true }).click();
  await page.locator(".cm-content").fill("上文\n\n---\n\n下文");
  await page.getByRole("button", { name: "渲染", exact: true }).click();
  const rule = editor.locator(":scope > hr");
  await expect(rule).toHaveCount(1);
  for (const style of ["classic", "calm"] as const) {
    await page.locator("html").evaluate((element, next) => element.setAttribute("data-interface-style", next), style);
    await rule.click();
    await expect(rule).toHaveClass(/\bProseMirror-activeline\b/);
    const metrics = await rule.evaluate((el, editorSelector) => {
      const host = el.closest(editorSelector) as HTMLElement;
      const wash = getComputedStyle(el, "::before");
      const box = el.getBoundingClientRect();
      const hostBox = host.getBoundingClientRect();
      return {
        borderRadius: getComputedStyle(el).borderRadius,
        washRadius: wash.borderRadius,
        width: box.width,
        hostWidth: hostBox.width,
      };
    }, ".note-editor .ProseMirror");
    expect(metrics.borderRadius).toBe("0px");
    expect(metrics.washRadius).toBe("6px");
    expect(metrics.width).toBeGreaterThan(metrics.hostWidth * 0.8);
  }
});

test("虚拟只读当前块高亮不占块间距，表格 wash 外扩且不越过网格滚动", async ({ page }) => {
  await createBlankDocument(page, "当前块高亮溢出");
  await page.evaluate(async () => {
    const { setReadonlyRenderingEnabled } = await import("/src/lib/readonly-rendering.ts");
    setReadonlyRenderingEnabled(true);
  });
  await page.getByRole("button", { name: "源码", exact: true }).click();
  await page.locator(".cm-content").fill([
    "普通段落正文。",
    "",
    "# 下一标题",
    "",
    "| A | B |",
    "| --- | --- |",
    "| 1 | 2 |",
    "",
    "表格后段落。",
  ].join("\n"));
  await page.getByRole("button", { name: "渲染", exact: true }).click();
  await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await expect(page.locator(".vr-note")).toBeVisible();

  for (const style of ["classic", "calm"] as const) {
    await page.locator("html").evaluate((element, next) => element.setAttribute("data-interface-style", next), style);
    const paragraph = page.locator('.vr-row[data-block-number="1"] .vr-block > p');
    await paragraph.click();
    await expect(paragraph).toHaveClass(/\bProseMirror-activeline\b/);
    await expect(page.locator(".vr-block.ProseMirror-activeline")).toHaveCount(0);
    const paragraphGap = await paragraph.evaluate(el => {
      const box = el.getBoundingClientRect();
      const pad = Number.parseFloat(getComputedStyle(el).getPropertyValue("--activeline-pad-block")) || 0;
      const next = el.closest(".vr-row")?.nextElementSibling?.querySelector(".vr-block > :first-child");
      if (!(next instanceof HTMLElement)) throw new Error("next block missing");
      const washBottom = box.bottom + pad;
      return {
        washBottom,
        nextTop: next.getBoundingClientRect().top,
      };
    });
    expect(paragraphGap.washBottom).toBeLessThanOrEqual(paragraphGap.nextTop + 0.5);

    const table = page.locator('.vr-row .tableWrapper').first();
    const before = await table.evaluate(el => {
      const grid = el.querySelector("table")!.getBoundingClientRect();
      return {
        top: grid.top,
        left: grid.left,
        padBlock: Number.parseFloat(getComputedStyle(el).getPropertyValue("--activeline-pad-block")),
        padInline: Number.parseFloat(getComputedStyle(el).getPropertyValue("--activeline-pad-inline")),
        extendTop: grid.top - el.getBoundingClientRect().top,
        extendLeft: grid.left - el.getBoundingClientRect().left,
        overflowY: getComputedStyle(el).overflowY,
      };
    });
    expect(before.padBlock).toBe(3);
    expect(before.padInline).toBe(7);
    expect(before.extendTop).toBeGreaterThanOrEqual(3);
    expect(before.extendLeft).toBeGreaterThanOrEqual(7);
    expect(before.overflowY).toBe("hidden");

    await table.click();
    await expect(table).toHaveClass(/\bProseMirror-activeline\b/);
    const tableMetrics = await table.evaluate(el => {
      const wash = getComputedStyle(el, "::before");
      const wrap = el.getBoundingClientRect();
      const grid = el.querySelector("table")!.getBoundingClientRect();
      return {
        top: wash.top,
        bottom: wash.bottom,
        left: wash.left,
        right: wash.right,
        gridTop: grid.top,
        gridLeft: grid.left,
        overflowY: getComputedStyle(el).overflowY,
        extendTop: grid.top - wrap.top,
        extendLeft: grid.left - wrap.left,
      };
    });
    expect(tableMetrics.top).toBe("0px");
    expect(tableMetrics.bottom).toBe("0px");
    expect(tableMetrics.left).toBe("0px");
    expect(tableMetrics.right).toBe("0px");
    expect(tableMetrics.overflowY).toBe("hidden");
    expect(tableMetrics.extendTop).toBeGreaterThanOrEqual(3);
    expect(tableMetrics.extendLeft).toBeGreaterThanOrEqual(7);
    expect(Math.abs(tableMetrics.gridTop - before.top)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(tableMetrics.gridLeft - before.left)).toBeLessThanOrEqual(0.5);
  }
});

test("经典默认行距在渲染、源码正文与行号间保持一致", async ({ page }) => {
  await createBlankDocument(page, "经典行距");
  const editor = page.locator(".note-editor .ProseMirror");
  await editor.fill("第一行正文");
  const lineHeight = await editor.evaluate(element => {
    const style = getComputedStyle(element);
    return Number.parseFloat(style.lineHeight) / Number.parseFloat(style.fontSize);
  });
  expect(lineHeight).toBeCloseTo(1.7, 2);
  await page.getByRole("button", { name: "源码", exact: true }).click();
  const source = page.locator(".markdown-cm-host .cm-scroller");
  await expect(source).toBeVisible();
  expect(await source.evaluate(element => {
    const style = getComputedStyle(element);
    return Number.parseFloat(style.lineHeight) / Number.parseFloat(style.fontSize);
  })).toBeCloseTo(1.7, 2);
  const gutter = page.locator(".markdown-cm-host .cm-gutters");
  await expect(gutter).toHaveCSS("line-height", await source.evaluate(element => getComputedStyle(element).lineHeight));
});
