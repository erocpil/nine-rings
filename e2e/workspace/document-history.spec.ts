import { dispatchProtectedBackKeys } from "../helpers/keyboard";
import { openWritableLocalDirectory } from "../helpers/local-files";
import { selectSource, sourceInfo } from "../helpers/source-editor";
import { expect, test, type Page } from "@playwright/test";
import type { Editor } from "@tiptap/core";
import { createBlankDocument, waitForSavedText } from "../helpers/document";

// RetainedDocument keeps the previous editor mounted inside an inert portal.
// Scope assertions to the active session so a fast document switch cannot
// read the parked editor while the visible session is mounting.
const activeSession = (page: Page) => page.locator(".retained-document-session:not([inert])");
const editor = (page: Page) => activeSession(page).locator(".note-editor .ProseMirror");
async function fixture(page: Page) {
  await createBlankDocument(page);
  const noteId = (await page.evaluate(() => localStorage.getItem("nr:lastNote")))!;
  await editor(page).evaluate(element => {
    const instance = (element as HTMLElement & { editor: Editor }).editor;
    instance.commands.setContent({ type: "doc", content: Array.from({ length: 45 }, (_, index) => ({
      type: index % 10 === 0 ? "heading" : "paragraph",
      ...(index % 10 === 0 ? { attrs: { level: 2 } } : {}),
      content: [{ type: "text", text: `位置 ${index}：用于验证历史跳转的正文内容。` }],
    })) }, true);
    instance.commands.focus(1);
  });
  await expect.poll(() => location(page)).toEqual({ from: 1, to: 1 });
  // Wait until the new document has actually replaced the previous document's
  // history entry before a later click records a same-document jump.
  await expect.poll(async () => { const state = await history(page); return state.entries[state.index]; }).toEqual({ noteId, from: 1, to: 1 });
  return noteId;
}
async function location(page: Page) {
  return editor(page).evaluate(element => {
    const instance = (element as HTMLElement & { editor: Editor }).editor;
    return { from: instance.state.selection.from, to: instance.state.selection.to };
  });
}
async function focusedCaret(page: Page) {
  return editor(page).evaluate(element => {
    const { view } = (element as HTMLElement & { editor: Editor }).editor;
    const native = element.ownerDocument.getSelection();
    if (!view.hasFocus() || !native?.isCollapsed || !native.anchorNode || !element.contains(native.anchorNode)) return null;
    const position = view.posAtDOM(native.anchorNode, native.anchorOffset);
    const { from, to } = view.state.selection;
    return { position, from, to };
  });
}
async function history(page: Page) {
  return page.evaluate(async () => {
    const path = "/src/stores/useNavigationStore.ts";
    const { useNavigationStore } = await import(/* @vite-ignore */ path);
    const { entries, index, target } = useNavigationStore.getState();
    return { entries, index, target };
  });
}
async function newDocument(page: Page, title: string) {
  await page.getByRole("button", { name: "新建文档", exact: true }).click();
  await page.getByPlaceholder("文档标题...").fill(title);
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page.locator(".note-title")).toHaveValue(title);
  const id = await page.evaluate(() => localStorage.getItem("nr:lastNote"));
  await expect.poll(() => activeSession(page).locator(".note-title").inputValue()).toBe(title);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("nr:lastNote"))).toBe(id);
  return id!;
}
async function sideButton(page: Page, button: number) {
  await page.evaluate(button => {
    for (const type of ["mousedown", "mouseup", "auxclick"]) {
      const event = new MouseEvent(type, { button, bubbles: true, cancelable: true });
      if (document.dispatchEvent(event)) throw new Error(`${type} was not canceled`);
    }
  }, button);
}

test("磁盘文件接管键盘和鼠标侧键，后台数据库位置不变", async ({ page }) => {
  await fixture(page);
  await editor(page).locator("p").nth(25).click();
  await expect.poll(async () => (await history(page)).index).toBeGreaterThan(0);
  const before = await history(page);
  const { workspace } = await openWritableLocalDirectory(page, { "trail.md": "line of text\n".repeat(200) }, "trail.md");
  const area = workspace.locator(".cm-content");
  await selectSource(area, 1000);
  await expect(workspace.getByRole("button", { name: "后退", exact: true })).toBeEnabled();
  await selectSource(area, 2000);
  const offset = async () => (await sourceInfo(area)).selectionStart;
  await expect.poll(offset).toBe(2000);
  await sideButton(page, 3);
  await expect.poll(offset).toBe(1000);
  await area.dispatchEvent("keydown", { key: "BrowserBack" });
  await expect.poll(offset).toBe(0);
  await area.dispatchEvent("keydown", { key: "BrowserForward" });
  await expect.poll(offset).toBe(1000);
  await sideButton(page, 4);
  await expect.poll(offset).toBe(2000);
  expect(await history(page)).toEqual(before);
});

test("同文档后退前进恢复光标，编辑不刷历史，新跳转清除前进分支", async ({ page }) => {
  await fixture(page);
  const initial = await location(page);
  await editor(page).locator("p").nth(25).click();
  const count = (await history(page)).entries.length;
  await page.keyboard.type("typed");
  await page.keyboard.press("ArrowLeft");
  expect((await history(page)).entries).toHaveLength(count);
  const destination = await location(page);
  await page.getByRole("button", { name: "后退", exact: true }).click();
  await expect.poll(() => location(page)).toEqual(initial);
  await page.getByRole("button", { name: "前进", exact: true }).click();
  await expect.poll(() => location(page)).toEqual(destination);
  await expect(editor(page)).toContainText("typed");
  expect(await dispatchProtectedBackKeys(editor(page))).toEqual({ composing: true, legacy: true, repeat: false });
  expect(await location(page)).toEqual(destination);
  const backKey = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta+Alt+ArrowLeft" : "Alt+ArrowLeft");
  await page.keyboard.press(backKey);
  await expect.poll(() => location(page)).toEqual(initial);
  await editor(page).locator("p").nth(12).click();
  await expect(page.getByRole("button", { name: "前进", exact: true })).toBeDisabled();
});

test("跨文档恢复位置，鼠标侧键一次只跳一次且弹窗内不切换文档", async ({ page }) => {
  const first = await fixture(page);
  const paragraph = editor(page).locator("p").nth(22);
  await paragraph.click();
  // Chromium can finish the native click before ProseMirror processes
  // selectionchange. Snapshot only after the caret reaches the clicked block;
  // otherwise the expected position may still be the fixture's initial 1.
  await expect.poll(() => paragraph.evaluate(element => {
    const instance = (element.closest(".ProseMirror") as HTMLElement & { editor: Editor }).editor;
    const start = instance.view.posAtDOM(element, 0);
    const end = instance.view.posAtDOM(element, element.childNodes.length);
    const { from, to } = instance.state.selection;
    return from === to && from >= start && to <= end;
  }), { message: "clicked paragraph must own the caret before saving its history position" }).toBe(true);
  const firstPosition = await location(page);
  await expect.poll(async () => {
    const state = await history(page);
    return state.entries[state.index];
  }).toEqual({ noteId: first, ...firstPosition });
  const second = await newDocument(page, "第二篇导航文档");
  const secondText = "第二篇的内容";
  await editor(page).fill(secondText);
  const secondPosition = { from: secondText.length + 1, to: secondText.length + 1 };
  await expect.poll(() => location(page)).toEqual(secondPosition);
  await sideButton(page, 3);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("nr:lastNote"))).toBe(first);
  await expect.poll(() => location(page)).toEqual(firstPosition);
  await expect.poll(() => focusedCaret(page)).toEqual({ position: firstPosition.from, ...firstPosition });
  await sideButton(page, 4);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("nr:lastNote"))).toBe(second);
  await expect.poll(() => location(page)).toEqual(secondPosition);
  await expect.poll(() => focusedCaret(page)).toEqual({ position: secondPosition.from, ...secondPosition });
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await sideButton(page, 3);
  expect(await page.evaluate(() => localStorage.getItem("nr:lastNote"))).toBe(second);
});

test("删除的中间文档会被跳过", async ({ page }) => {
  const first = await fixture(page);
  const second = await newDocument(page, "待删除文档");
  await newDocument(page, "当前文档");
  await page.evaluate(async id => {
    const path = "/src/lib/api.ts";
    const { api } = await import(/* @vite-ignore */ path);
    await api.notes.delete(id);
  }, second);
  await page.getByRole("button", { name: "后退", exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("nr:lastNote"))).toBe(first);
});

test("Mac 使用 Command+Option 方向键，保留 Option 文本移动", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "MacIntel" }));
  await fixture(page);
  const start = await location(page);
  const paragraph = editor(page).locator("p").nth(15);
  await paragraph.click();
  await expect.poll(() => paragraph.evaluate(element => {
    const instance = (element.closest(".ProseMirror") as HTMLElement & { editor: Editor }).editor;
    return instance.state.selection.from >= instance.view.posAtDOM(element, 0) && instance.state.selection.to <= instance.view.posAtDOM(element, element.childNodes.length);
  })).toBe(true);
  const end = await location(page);
  expect(await editor(page).evaluate(element => element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true })))).toBe(true);
  await page.keyboard.press("Meta+Alt+ArrowLeft");
  await expect.poll(() => location(page)).toEqual(start);
  await page.keyboard.press("Meta+Alt+ArrowRight");
  await expect.poll(() => location(page)).toEqual(end);
});

test("真实 Chromium 鼠标后退键不会离开网页", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "CDP mouse side buttons require Chromium");
  await fixture(page);
  const start = await location(page);
  await editor(page).locator("p").nth(18).click();
  await page.evaluate(() => window.history.pushState({}, "", "#side-button-sentinel"));
  const url = page.url();
  const cdp = await page.context().newCDPSession(page);
  for (const type of ["mousePressed", "mouseReleased"] as const) {
    await cdp.send("Input.dispatchMouseEvent", { type, x: 800, y: 350, button: "back", clickCount: 1 });
  }
  await expect.poll(() => location(page)).toEqual(start);
  await expect(page).toHaveURL(url);
});

test("同一段落内搜索匹配跳转也记录历史", async ({ page }) => {
  await fixture(page);
  await editor(page).evaluate(element => {
    const instance = (element as HTMLElement & { editor: Editor }).editor;
    instance.commands.setContent('<p>match one match two match three</p>', true);
    instance.commands.setTextSelection(1);
  });
  await page.keyboard.press("Alt+f");
  await page.getByRole("textbox", { name: "在当前文档中查找" }).fill("match");
  await page.getByRole("button", { name: "下一处匹配", exact: true }).click();
  const first = await location(page);
  await page.getByRole("button", { name: "下一处匹配", exact: true }).click();
  const second = await location(page);
  expect(second).not.toEqual(first);
  await page.getByRole("button", { name: "关闭查找", exact: true }).click();
  await page.getByRole("button", { name: "后退", exact: true }).click();
  await expect.poll(() => location(page)).toEqual(first);
  await page.getByRole("button", { name: "前进", exact: true }).click();
  await expect.poll(() => location(page)).toEqual(second);
});

test("导航前保存失败时保留文档、光标和历史", async ({ page }) => {
  const id = await fixture(page);
  await editor(page).locator("p").nth(12).click();
  await page.evaluate(id => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, key) {
      if (this.name === "notes" && value.id === id) throw new DOMException("history-save-test", "QuotaExceededError");
      return original.call(this, value, key);
    };
  }, id);
  await page.keyboard.type("unsaved");
  const before = await location(page);
  const beforeIndex = (await history(page)).index;
  await page.getByRole("button", { name: "后退", exact: true }).click();
  await expect(page.getByRole("button", { name: "查看保存错误详情", exact: true })).toBeVisible();
  expect(await location(page)).toEqual(before);
  expect((await history(page)).index).toBe(beforeIndex);
  expect(await page.evaluate(() => localStorage.getItem("nr:lastNote"))).toBe(id);
  await expect(editor(page)).toContainText("unsaved");
});

for (const virtual of [false, true]) {
  test(`只读目录跳转可后退前进，局部渲染=${virtual}`, async ({ page }) => {
    if (virtual) await page.addInitScript(() => localStorage.setItem("nr:experimentalReadonlyRendering", "true"));
    const noteId = await fixture(page);
    await page.getByRole("button", { name: "点击设为只读", exact: true }).click();
    if (virtual) await expect(page.getByRole("document", { name: "只读正文", exact: true }).locator("h2").first()).toContainText("位置 0：");
    await page.getByRole("button", { name: "文档目录", exact: true }).click();
    const beforeJump = (await history(page)).index;
    await page.locator(virtual ? ".vr-outline-row > button:last-child" : ".document-outline-link").filter({ hasText: "位置 30：" }).click();
    await expect.poll(async () => (await history(page)).index).toBeGreaterThan(beforeJump);
    const destinationState = await history(page);
    const destination = destinationState.entries[destinationState.index];
    const root = activeSession(page).locator(".note-editor-scroll");
    if (virtual) {
      await expect.poll(() => root.evaluate(element => element.scrollTop)).toBeGreaterThan(300);
      // Go back while the virtual reader still has an earlier scroll to settle.
      await root.dispatchEvent("wheel", { deltaY: 1 });
    }
    await page.getByRole("button", { name: "后退", exact: true }).click();
    await expect.poll(async () => (await history(page)).index).toBe(destinationState.index - 1);
    await expect.poll(async () => (await history(page)).target).toBeNull();
    await expect.poll(async () => {
      const state = await history(page);
      return state.entries[state.index]?.noteId;
    }).toBe(noteId);
    await expect.poll(() => root.evaluate(element => element.scrollTop)).toBeLessThan(120);
    await page.getByRole("button", { name: "前进", exact: true }).click();
    await expect.poll(async () => {
      const state = await history(page);
      return state.target === null ? state.entries[state.index] : null;
    }).toEqual(destination);
    await expect.poll(() => root.evaluate(element => element.scrollTop)).toBeGreaterThan(300);
  });
}

test("源码视图后退保持源码并恢复位置，手机标题栏按钮可见", async ({ page }) => {
  const noteId = await fixture(page);
  const paragraph = editor(page).locator("p").nth(20);
  await paragraph.click();
  // Native click completion can precede ProseMirror's selectionchange. Ensure
  // this document's jump is recorded before replacing the rendered editor.
  await expect.poll(() => paragraph.evaluate(element => {
    const instance = (element.closest(".ProseMirror") as HTMLElement & { editor: Editor }).editor;
    const start = instance.view.posAtDOM(element, 0);
    const end = instance.view.posAtDOM(element, element.childNodes.length);
    return instance.state.selection.from >= start && instance.state.selection.to <= end;
  })).toBe(true);
  const clickedPosition = await location(page);
  await expect.poll(async () => {
    const state = await history(page);
    return state.entries[state.index];
  }, { message: "the source-mode switch must wait for the clicked position to enter navigation history" })
    .toEqual({ noteId, ...clickedPosition });
  await expect.poll(async () => {
    const state = await history(page);
    return state.entries[state.index - 1];
  }).toEqual({ noteId, from: 1, to: 1 });
  await page.getByRole("button", { name: "源码", exact: true }).click();
  const source = page.getByRole("textbox", { name: "Markdown 源码", exact: true });
  await expect(source).toBeVisible();
  await page.getByRole("button", { name: "后退", exact: true }).click();
  await expect(source).toBeVisible();
  await expect.poll(() => sourceInfo(source).then(info => info.selectionStart)).toBe(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "后退", exact: true })).toBeInViewport();
  await expect(page.getByRole("button", { name: "前进", exact: true })).toBeInViewport();
});

test("鼠标释放后才同步的正文选区仍保留跳转前位置", async ({ page }) => {
  const noteId = await fixture(page);
  const paragraph = editor(page).locator("p").nth(20);
  const destination = await paragraph.evaluate(element => {
    const instance = (element.closest(".ProseMirror") as HTMLElement & { editor: Editor }).editor;
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 }));
    window.dispatchEvent(new PointerEvent("pointerup", { button: 0, pointerId: 1 }));
    // Chromium can deliver this selection without ProseMirror's pointer metadata.
    const position = instance.view.posAtDOM(element, 0) + 1;
    instance.commands.setTextSelection(position);
    return position;
  });
  await expect.poll(async () => {
    const state = await history(page);
    return state.entries.slice(state.index - 1, state.index + 1);
  }).toEqual([{ noteId, from: 1, to: 1 }, { noteId, from: destination, to: destination }]);
  await page.getByRole("button", { name: "源码", exact: true }).click();
  const source = page.getByRole("textbox", { name: "Markdown 源码", exact: true });
  await expect(source).toBeVisible();
  await page.getByRole("button", { name: "后退", exact: true }).click();
  await expect.poll(() => sourceInfo(source).then(info => info.selectionStart)).toBe(0);
});

test("连续历史位置所属文档已删除时仍能返回更早文档", async ({ page }) => {
  const first = await fixture(page);
  const second = await newDocument(page, "多个位置的已删除文档");
  await editor(page).evaluate(element => {
    const instance = (element as HTMLElement & { editor: Editor }).editor;
    instance.commands.setContent('<p>one</p><p>two</p>', true);
    instance.commands.setTextSelection(1);
  });
  await editor(page).locator("p").last().click();
  await page.getByRole("button", { name: "源码", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Markdown 源码", exact: true })).toBeVisible();
  await page.evaluate(async id => {
    const path = "/src/lib/api.ts";
    const { api } = await import(/* @vite-ignore */ path);
    await api.notes.delete(id);
  }, second);
  await page.getByRole("button", { name: "后退", exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("nr:lastNote"))).toBe(first);
});

test("同段落附近点击合并历史，显式跳转仍可后退", async ({ page }) => {
  await fixture(page);
  const paragraph = editor(page).locator("p").nth(8);
  await paragraph.click({ position: { x: 10, y: 10 } });
  const count = (await history(page)).entries.length;
  await paragraph.click({ position: { x: 50, y: 10 } });
  expect((await history(page)).entries).toHaveLength(count);
  const previous = await location(page);
  await editor(page).evaluate(element => {
    const instance = (element as HTMLElement & { editor: Editor }).editor;
    instance.chain().setTextSelection(instance.state.selection.from + 1).command(({ tr }) => { tr.setMeta("navigation-jump", true); return true; }).run();
  });
  expect((await history(page)).entries).toHaveLength(count + 1);
  await page.getByRole("button", { name: "后退", exact: true }).click();
  await expect.poll(() => location(page)).toEqual(previous);
});


for (const view of ["rendered", "source"] as const) {
  test(`自动保存仍在进行时导航，写入失败不应误报成功：${view}`, async ({ page }) => {
    const id = await fixture(page);
    await waitForSavedText(page, "位置 44：");
    await editor(page).locator("p").nth(12).click();
    if (view === "source") {
      await page.getByRole("button", { name: "源码", exact: true }).click();
      await page.getByRole("textbox", { name: "Markdown 源码", exact: true }).click();
    }
    await page.evaluate(async id => {
      const path = "/src/stores/useNotesStore.ts";
      const { useNotesStore } = await import(/* @vite-ignore */ path);
      const original = useNotesStore.getState().updateNote;
      const state = { started: false, release: () => {}, restore: () => {} };
      Object.assign(window, { pendingSaveTest: state });
      state.restore = () => useNotesStore.setState({ updateNote: original });
      useNotesStore.setState({ updateNote: async (noteId, changes) => {
        if (noteId === id) {
          state.started = true;
          await new Promise<void>((_, reject) => {
            state.release = () => reject(new Error("delayed-save-failure"));
          });
        }
        return original(noteId, changes);
      } });
    }, id);
    await page.keyboard.type("pending-barrier-edit");
    await expect.poll(() => page.evaluate(() => (window as any).pendingSaveTest.started)).toBe(true);
    const beforeIndex = (await history(page)).index;
    await page.getByRole("button", { name: "后退", exact: true }).click();
    await page.evaluate(() => (window as any).pendingSaveTest.release());
    await expect(page.getByRole("dialog", { name: "错误详情", exact: true })).toContainText("delayed-save-failure");
    expect((await history(page)).index).toBe(beforeIndex);
    expect(await page.evaluate(() => localStorage.getItem("nr:lastNote"))).toBe(id);
    if (view === "source") {
      expect((await sourceInfo(page.getByRole("textbox", { name: "Markdown 源码", exact: true }))).value).toContain("pending-barrier-edit");
    } else {
      await expect(editor(page)).toContainText("pending-barrier-edit");
    }
    await page.evaluate(() => (window as any).pendingSaveTest.restore());
    await page.getByRole("button", { name: "重试保存", exact: true }).click();
    await waitForSavedText(page, "pending-barrier-edit");
  });
}

test("相邻块连续编辑合并为工作区域，一次后退离开近期修改区", async ({page})=>{
 await fixture(page);
 const initial=await location(page);
 await editor(page).locator('p').nth(20).click();
 await expect.poll(async()=>{const s=await history(page);return s.entries.length;}).toBeGreaterThan(1);
 const count=(await history(page)).entries.length;
 for(const index of [21,22,23]) {
  await editor(page).locator('p').nth(index).click(); await page.keyboard.type('修改');
 }
 expect((await history(page)).entries).toHaveLength(count);
 await page.getByRole('button',{name:'后退',exact:true}).click();
 await expect.poll(()=>location(page)).toEqual(initial);
});
