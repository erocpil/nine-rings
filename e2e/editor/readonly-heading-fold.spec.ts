import { createBlankDocument, expectCodeCopyBeforeLineNumbers } from "../helpers/document";
import { pressLineBoundary } from "../helpers/keyboard";
import { expect, test, type Locator } from "@playwright/test";

test("只读文档拒绝 Windows WebView2 式粘贴事件", async ({ page }) => {
  await createBlankDocument(page);

  const editor = page.locator(".ProseMirror");
  await editor.fill("只读原文");
  await expect(page.locator(".save-status-saved")).toBeVisible({ timeout: 5000 });
  await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await expect(editor).toHaveAttribute("contenteditable", "false");

  const prevented = await editor.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "# 不应粘贴的标题\n\n不应出现的正文");
    return !element.dispatchEvent(new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData,
    }));
  });
  expect(prevented).toBe(true);
  await expect(editor).toHaveText("只读原文");
  await expect(editor.getByRole("heading", { name: "不应粘贴的标题" })).toHaveCount(0);
});

test("只读文档显示已保存代码简介和只读语言，并保留查看操作", async ({ page }) => {
  await createBlankDocument(page);

  const editor = page.locator(".ProseMirror");
  await editor.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "```typescript\nconst answer = 42;\n```");
    element.dispatchEvent(new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData,
    }));
  });
  const codeBlock = editor.locator(".code-block-wrap");
  await expectCodeCopyBeforeLineNumbers(codeBlock);
  const codeTitle = codeBlock.getByLabel("代码简介");
  await expect(codeBlock.getByLabel("代码语言")).toBeVisible();
  await codeTitle.hover();
  await expect(codeTitle).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  await expect(codeTitle).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await codeTitle.focus();
  await expect(codeTitle).toHaveCSS("border-top-color", "rgba(0, 0, 0, 0)");
  const description = "连接初始化与收发流程说明";
  await codeTitle.fill(description);
  await expect(page.locator(".save-status-saved")).toBeVisible({ timeout: 5000 });

  await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await expect(editor).toHaveAttribute("contenteditable", "false");
  await expect(codeBlock.getByLabel("代码语言")).toBeVisible();
  await expect(codeBlock.getByLabel("代码语言")).toBeDisabled();
  await expect(codeTitle).toBeVisible();
  await expect(codeTitle).toHaveValue(description);
  await expect(codeTitle).toBeDisabled();
  await expect(codeTitle).toHaveCSS("opacity", "1");
  expect(await codeTitle.evaluate((element) => element.getBoundingClientRect().width)).toBeGreaterThan(0);

  const collapseButton = codeBlock.getByRole("button", { name: "折叠代码块" });
  const wrapButton = codeBlock.getByRole("button", { name: "关闭代码软换行" });
  const copyButton = codeBlock.getByRole("button", { name: "复制代码" });
  await expect(collapseButton).toBeEnabled();
  await expect(wrapButton).toBeEnabled();
  await expect(copyButton).toBeEnabled();
  await expectCodeCopyBeforeLineNumbers(codeBlock);
  await expect(copyButton.locator("svg.toolbar-icon")).toHaveCSS("width", "14px");
  await expect(copyButton.locator("svg.toolbar-icon")).toHaveCSS("height", "14px");
  await collapseButton.click();
  await expect(codeBlock).toHaveAttribute("data-collapsed", "true");
  await expect(codeTitle).toBeVisible();
  await expect(codeTitle).toHaveValue(description);
  await codeBlock.getByRole("button", { name: "展开代码块" }).click();
  await wrapButton.click();
  await expect(codeBlock).toHaveAttribute("data-code-wrap", "false");

  await page.setViewportSize({ width: 390, height: 760 });
  await page.locator(".sidebar-overlay.active").click({ position: { x: 380, y: 100 } });
  await page.getByTitle("专注模式").click();
  await expect(page.locator(".note-editor")).toHaveClass(/focus-mode/);
  await expect(page.getByRole("button", { name: "退出专注模式", exact: true })).toBeVisible();
  await expect(codeTitle).toBeVisible();
  await expect(codeTitle).toHaveValue(description);
  await expect(codeBlock.getByLabel("代码语言")).toBeVisible();
  await expect(codeBlock.getByLabel("代码语言")).toBeDisabled();
  await expect(codeBlock.getByRole("button", { name: "折叠代码块" })).toBeEnabled();
  await expect(codeBlock.getByRole("button", { name: "开启代码软换行" })).toBeEnabled();
  await expect(codeBlock.getByRole("button", { name: "复制代码" })).toBeEnabled();
  await page.reload();
  await expect(editor).toHaveAttribute("contenteditable", "false");
  await expect(codeTitle).toBeVisible();
  await expect(codeTitle).toHaveValue(description);
  await expect(codeTitle).toBeDisabled();
  await page.getByRole("button", { name: "退出专注模式", exact: true }).click();
  await page.getByRole("button", { name: "点击设为可编辑", exact: true }).click();
  await expect(codeTitle).toBeEnabled();
  await expect(codeTitle).toHaveValue(description);
  await codeTitle.fill("补充后的说明");
  await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await expect(codeTitle).toBeVisible();
  await expect(codeTitle).toHaveValue("补充后的说明");
  await expect(codeTitle).toBeDisabled();
});

test("只有只读专注模式双击标题或正文才切换所属标题章节", async ({ page }) => {
  await createBlankDocument(page);

  const editor = page.locator(".ProseMirror");
  await editor.fill("一级标题");
  await editor.press("ControlOrMeta+Alt+1");
  await pressLineBoundary(editor, "end");
  await editor.press("Enter");
  await editor.type("一级正文");
  await pressLineBoundary(editor, "end");
  await editor.press("Enter");
  await editor.type("二级标题");
  await editor.press("ControlOrMeta+Alt+2");
  await pressLineBoundary(editor, "end");
  await editor.press("Enter");
  await editor.type("二级正文");
  await pressLineBoundary(editor, "end");
  await editor.press("Enter");
  await editor.type("下一个一级标题");
  await editor.press("ControlOrMeta+Alt+1");
  await pressLineBoundary(editor, "end");
  await editor.press("Enter");
  await editor.type("末尾正文");
  await expect(page.locator(".save-status-saved")).toBeVisible({ timeout: 5000 });

  await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await expect(editor).toHaveAttribute("contenteditable", "false");
  const firstHeading = editor.locator("h1").filter({ hasText: /^一级标题$/ });
  const nestedHeading = editor.locator("h2").filter({ hasText: /^二级标题$/ });
  const nextHeading = editor.locator("h1").filter({ hasText: /^下一个一级标题$/ });

  await firstHeading.dblclick();
  await expect(editor.getByText("一级正文", { exact: true })).toBeVisible();
  await page.getByTitle("专注模式").click();

  await firstHeading.dblclick();
  await expect(editor.getByText("一级正文", { exact: true })).toBeHidden();
  await expect(nestedHeading).toBeHidden();
  await expect(nextHeading).toBeVisible();

  await firstHeading.dblclick();
  await expect(editor.getByText("一级正文", { exact: true })).toBeVisible();
  await expect(nestedHeading).toBeVisible();

  await editor.getByText("二级正文", { exact: true }).dblclick();
  await expect(editor.getByText("二级正文", { exact: true })).toBeHidden();
  await expect(editor.getByText("一级正文", { exact: true })).toBeVisible();
  await expect(nestedHeading).toBeVisible();

  await nestedHeading.dblclick();
  await expect(editor.getByText("二级正文", { exact: true })).toBeVisible();
});

test("只读正文双击折叠后所属标题停留在双击位置附近", async ({ page }) => {
  await createBlankDocument(page);

  const editor = page.locator(".ProseMirror");
  const precedingBody = Array.from({ length: 24 }, (_, index) => `前置正文 ${index + 1}`).join("\n\n");
  const sectionBody = Array.from({ length: 36 }, (_, index) => `目标正文 ${index + 1}`).join("\n\n");
  const trailingBody = Array.from({ length: 36 }, (_, index) => `后续正文 ${index + 1}`).join("\n\n");
  await editor.click();
  await editor.evaluate((element, markdown) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", markdown);
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  }, `# 前置章节\n\n${precedingBody}\n\n# 待折叠章节\n\n${sectionBody}\n\n# 后续章节\n\n${trailingBody}`);
  await expect(page.locator(".save-status-saved")).toBeVisible({ timeout: 5000 });
  await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await page.getByTitle("专注模式").click();

  const target = editor.getByText("目标正文 25", { exact: true });
  // Native scrollIntoView and Playwright's click can use different nested
  // scroll offsets. Assert against the actual gesture, not a pre-click box.
  await editor.evaluate(element => {
    element.addEventListener("pointerup", event => {
      (element as HTMLElement).dataset.foldClickY = String((event as PointerEvent).clientY);
      const samples: number[] = [];
      let frames = 0;
      const sample = () => {
        frames++;
        const heading = Array.from(element.querySelectorAll("h1")).find(node => node.textContent === "待折叠章节");
        const target = Array.from(element.querySelectorAll("p")).find(node => node.textContent === "目标正文 25");
        if (heading && target && target.getBoundingClientRect().height === 0)
          samples.push(heading.getBoundingClientRect().top);
        if (samples.length < 12 && frames < 60) requestAnimationFrame(sample);
        else (element as HTMLElement).dataset.foldFrameTops = JSON.stringify(samples);
      };
      delete (element as HTMLElement).dataset.foldFrameTops;
      requestAnimationFrame(sample);
    }, { capture: true });
  });

  const heading = editor.getByText("待折叠章节", { exact: true });
  for (let cycle = 0; cycle < 3; cycle++) {
    await target.scrollIntoViewIfNeeded();
    await expect(target).toBeInViewport();
    await target.dblclick();
    const doubleClickY = Number(await editor.getAttribute("data-fold-click-y"));
    expect(doubleClickY).toBeGreaterThan(0);
    let expectedHeadingY = doubleClickY;
    await expect(target).toBeHidden();
    const distance = async () => {
      const headingBox = await heading.boundingBox();
      if (!headingBox) return Number.POSITIVE_INFINITY;
      return Math.abs(headingBox.y + headingBox.height / 2 - expectedHeadingY);
    };
    await expect.poll(distance).toBeLessThan(24);
    await expect.poll(() => editor.getAttribute("data-fold-frame-tops")).not.toBeNull();
    const frameTops = JSON.parse((await editor.getAttribute("data-fold-frame-tops"))!) as number[];
    expect(Math.max(...frameTops) - Math.min(...frameTops)).toBeLessThan(2);
    if (cycle === 2) {
      const moved = await editor.evaluate(element => {
        const root = element.closest<HTMLElement>(".note-editor-scroll")!;
        const before = root.scrollTop;
        root.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 96 }));
        root.scrollTop += 96;
        return root.scrollTop - before;
      });
      expect(moved).toBeGreaterThan(80);
      expectedHeadingY -= moved;
      // Cross the old 100ms reanchor window: explicit scrolling must win.
      await page.waitForTimeout(160);
      await expect.poll(distance).toBeLessThan(24);
    }
    await heading.dblclick();
    await expect(target).toBeVisible();
    await expect.poll(distance).toBeLessThan(24);
  }
});

test("手机 PWA 只读专注模式可通过触摸双击折叠展开并受开关控制", async ({ page }) => {
  await createBlankDocument(page);

  const editor = page.locator(".ProseMirror");
  await editor.fill("触摸标题");
  await editor.press("ControlOrMeta+Alt+1");
  await pressLineBoundary(editor, "end");
  await editor.press("Enter");
  await editor.type("触摸正文");
  await pressLineBoundary(editor, "end");
  await editor.press("Enter");
  await editor.type("后续标题");
  await editor.press("ControlOrMeta+Alt+1");
  await pressLineBoundary(editor, "end");
  await editor.press("Enter");
  await editor.type("后续正文");
  await expect(page.locator(".save-status-saved")).toBeVisible({ timeout: 5000 });

  await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 760 });
  await page.locator(".sidebar-overlay.active").click({ position: { x: 380, y: 100 } });
  await page.getByTitle("专注模式").click();
  await expect(page.locator(".note-editor")).toHaveClass(/focus-mode/);
  await expect(page.getByRole("button", { name: "退出专注模式", exact: true })).toBeVisible();
  await expect(editor).toHaveAttribute("contenteditable", "false");

  const touchDoubleTap = async (target: Locator) => {
    const box = await target.boundingBox();
    expect(box).not.toBeNull();
    const clientX = box!.x + box!.width / 2;
    const clientY = box!.y + box!.height / 2;
    for (let tap = 0; tap < 2; tap += 1) {
      await target.dispatchEvent("pointerdown", {
        pointerId: 7,
        pointerType: "touch",
        isPrimary: true,
        clientX,
        clientY,
      });
      await target.dispatchEvent("pointerup", {
        pointerId: 7,
        pointerType: "touch",
        isPrimary: true,
        clientX,
        clientY,
      });
    }
    // WebKit 可能在触摸 pointer 序列之后继续补发 dblclick；不能切换两次。
    await target.dispatchEvent("dblclick", { clientX, clientY });
  };

  const heading = editor.getByText("触摸标题", { exact: true });
  const body = editor.getByText("触摸正文", { exact: true });
  await touchDoubleTap(body);
  await expect(body).toBeHidden();
  await expect(editor.getByText("后续标题", { exact: true })).toBeVisible();

  await touchDoubleTap(heading);
  await expect(body).toBeVisible();

  await page.keyboard.press("Alt+,");
  await expect(page.getByRole("dialog", { name: "设置" })).toBeVisible();
  await page.getByRole("button", { name: /^编辑器.*字体排版/ }).click();
  const foldSetting = page.locator(".settings-field").filter({ hasText: "只读文档双击标题折叠" });
  const foldToggle = foldSetting.locator('input[type="checkbox"]');
  await expect(foldToggle).toBeChecked();
  await foldSetting.locator(".settings-toggle").click();
  await expect(foldToggle).not.toBeChecked();
  await expect(page.getByRole("status").filter({ hasText: "已更新" })).toBeVisible();
  await page.getByLabel("关闭设置").click();

  await touchDoubleTap(body);
  await expect(body).toBeVisible();
});

test("手机文档末章的最后几个段落可反复折叠和展示", async ({ page }) => {
  await createBlankDocument(page);

  const editor = page.locator(".ProseMirror");
  await editor.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "# 前章\n\n前章正文\n\n# 最后一章\n\n尾段一\n\n尾段二\n\n尾段三");
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await expect(page.locator(".save-status-saved")).toBeVisible({ timeout: 5000 });
  await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 760 });
  await page.locator(".sidebar-overlay.active").click({ position: { x: 380, y: 100 } });
  await page.getByTitle("专注模式").click();

  const heading = editor.getByText("最后一章", { exact: true });
  const lastBody = editor.getByText("尾段三", { exact: true });
  await lastBody.dblclick();
  await expect(lastBody).toBeHidden();
  await heading.dblclick();
  await expect(lastBody).toBeVisible();
  await heading.dblclick();
  await expect(lastBody).toBeHidden();
  await heading.dblclick();
  await expect(lastBody).toBeVisible();
});

test("千块只读文档在专注模式下触摸双击可及时折叠", async ({ page }) => {
  test.slow();
  await createBlankDocument(page);

  const editor = page.locator(".ProseMirror");
  const body = Array.from({ length: 1200 }, (_, index) => `长文档正文 ${index + 1}`).join("\n\n");
  await editor.evaluate((element, markdown) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", markdown);
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  }, `# 长文档章节\n\n${body}\n\n# 后续章节\n\n后续正文`);
  await expect(editor.locator(":scope > *")).toHaveCount(1203);
  await expect(page.locator(".save-status-saved")).toBeVisible({ timeout: 10000 });

  await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 760 });
  await page.locator(".sidebar-overlay.active").click({ position: { x: 380, y: 100 } });
  await page.getByTitle("专注模式").click();

  const target = editor.getByText("长文档正文 600", { exact: true });
  await target.evaluate((element) => element.scrollIntoView({ block: "center" }));
  const foldWork = await target.evaluate((element) => {
    const editorElement = element.closest(".ProseMirror")!;
    const observer = new MutationObserver(() => undefined);
    observer.observe(editorElement, {
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden"],
    });
    const rect = element.getBoundingClientRect();
    const init = {
      bubbles: true,
      pointerId: 9,
      pointerType: "touch",
      isPrimary: true,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    };
    element.dispatchEvent(new PointerEvent("pointerdown", init));
    element.dispatchEvent(new PointerEvent("pointerup", init));
    const elementRect = Element.prototype.getBoundingClientRect;
    const rangeRect = Range.prototype.getBoundingClientRect;
    const rangeRects = Range.prototype.getClientRects;
    let geometryReads = 0;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (editorElement.contains(this)) geometryReads += 1;
      return elementRect.call(this);
    };
    Range.prototype.getBoundingClientRect = function (this: Range) {
      if (editorElement.contains(this.commonAncestorContainer)) geometryReads += 1;
      return rangeRect.call(this);
    };
    Range.prototype.getClientRects = function (this: Range) {
      if (editorElement.contains(this.commonAncestorContainer)) geometryReads += 1;
      return rangeRects.call(this);
    };
    const startedAt = performance.now();
    try {
      element.dispatchEvent(new PointerEvent("pointerdown", init));
      element.dispatchEvent(new PointerEvent("pointerup", init));
    } finally {
      Element.prototype.getBoundingClientRect = elementRect;
      Range.prototype.getBoundingClientRect = rangeRect;
      Range.prototype.getClientRects = rangeRects;
    }
    const elapsed = performance.now() - startedAt;
    const blockAttributeMutations = observer.takeRecords().length;
    observer.disconnect();
    return { elapsed, blockAttributeMutations, geometryReads };
  });
  await expect(target).toBeHidden();
  await expect(editor.getByText("后续章节", { exact: true })).toBeVisible();
  expect(foldWork.blockAttributeMutations).toBeLessThan(20);
  // Keep timing evidence, but gate bounded work rather than VM-dependent ms.
  test.info().annotations.push({ type: "fold-work", description: JSON.stringify(foldWork) });
  expect(foldWork.geometryReads).toBeLessThan(40);
});
