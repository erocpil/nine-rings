import { pressDocumentBoundary } from "../helpers/keyboard";
import { expect, test } from "@playwright/test";
import { createBlankNote } from "../helpers/editor-fixtures";

async function holdNextUpdate(page: import("@playwright/test").Page) {
  await page.evaluate(async () => {
    const { getAdapter } = await import("/src/lib/storage/index.ts");
    const adapter = await getAdapter();
    const original = adapter.updateNote;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    adapter.updateNote = async (...args) => {
      await gate;
      adapter.updateNote = original;
      return original(...args);
    };
    Object.assign(window, { releaseTabUpdate: release });
  });
}

test("跨标签读取期间的新输入不会被迟到的外部快照覆盖", async ({ context }) => {
  test.slow();
  const first = await context.newPage();
  const firstEditor = await createBlankNote(first);
  await firstEditor.fill("原始内容");
  await expect(first.locator(".save-status-saved")).toBeVisible();
  const noteId = await first.evaluate(() => localStorage.getItem("nr:lastNote"));

  const second = await context.newPage();
  await second.goto("/");
  const secondEditor = second.locator(".ProseMirror");
  await expect(secondEditor).toHaveText("原始内容");
  await second.evaluate(async (targetId) => {
    const path = "/src/lib/api.ts";
    const { api }: typeof import("../../src/lib/api") = await import(/* @vite-ignore */ path);
    const original = api.notes.get;
    let held = false;
    api.notes.get = async (id) => {
      const note = await original(id);
      if (id === targetId && !held) {
        held = true;
        await new Promise<void>((resolve) => Object.assign(window, { releaseTabRead: resolve }));
      }
      return note;
    };
  }, noteId);

  await firstEditor.fill("另一页已保存的修改");
  await expect(first.locator(".save-status-saved")).toBeVisible();
  await expect.poll(() => second.evaluate(() => "releaseTabRead" in window)).toBe(true);
  await secondEditor.fill("本页在读取期间的新输入");
  await second.evaluate(() => {
    (window as unknown as { releaseTabRead: () => void }).releaseTabRead();
  });
  await expect(second.locator(".tab-conflict-banner")).toContainText("另一个标签页修改");
  await expect(secondEditor).toHaveText("本页在读取期间的新输入");
  await expect(second.getByRole("button", { name: "载入其他标签页版本" })).toBeVisible();
  await expect(second.getByRole("button", { name: "保留本页并覆盖" })).toBeVisible();
});

test("多标签页自动刷新并在本地编辑时提示冲突", async ({ context }) => {
  test.slow();
  const first = await context.newPage();
  const firstEditor = first.locator(".ProseMirror");
  await first.goto("/");
  await expect(firstEditor).toBeEditable({ timeout: 30000 });

  // 两个完整应用实例并发冷启动会让该用例受 worker 负载影响；先确认首个
  // 标签可编辑，再启动第二个标签，不改变后续跨标签同步覆盖范围。
  const second = await context.newPage();
  const secondEditor = second.locator(".ProseMirror");
  await second.goto("/");
  await expect(secondEditor).toBeEditable({ timeout: 30000 });
  // 编辑器先于跨标签 BroadcastChannel effect 挂载；等待一个短窗口，避免
  // 首次保存发生在第二个标签注册监听器之前。
  await second.waitForTimeout(500);

  const autoRefreshText = `跨标签自动刷新-${Date.now()}`;
  await firstEditor.click();
  await pressDocumentBoundary(first, "end");
  await first.keyboard.type(autoRefreshText);
  await expect(firstEditor).toContainText(autoRefreshText);
  // Dirty/saved chrome lives on the status bar; the toolbar save-status stays
  // hidden while “更多工具” is collapsed by default.
  await expect(first.locator(".editor-save-state-dirty")).toBeVisible();
  await expect(first.locator(".save-status-saved")).toBeVisible({ timeout: 30000 });
  await expect(secondEditor).toContainText(autoRefreshText, { timeout: 30000 });

  const externalText = `外部修改-${Date.now()}`;
  // Hold both actual writes so the broadcast arrives while the other editor
  // still owns pending changes. A brief saved badge can disappear again after
  // that window's own save and automatic refresh; it is not a reliable clock.
  await holdNextUpdate(first);
  await holdNextUpdate(second);
  await firstEditor.click();
  await pressDocumentBoundary(first, "end");
  await first.keyboard.type(externalText);
  await expect(firstEditor).toContainText(externalText);
  await expect(first.locator(".editor-save-state-dirty")).toBeVisible();

  await secondEditor.click();
  await pressDocumentBoundary(second, "end");
  await second.keyboard.type("本页未保存修改");
  await expect(second.locator(".editor-save-state-dirty")).toBeVisible();
  await first.evaluate(() => (window as unknown as { releaseTabUpdate: () => void }).releaseTabUpdate());
  await expect(first.locator(".save-status-saved")).toBeVisible({ timeout: 30000 });

  await expect(second.locator(".tab-conflict-banner")).toContainText("另一个标签页修改", {
    timeout: 30000,
  });
  await expect(second.getByRole("button", { name: "载入其他标签页版本" })).toBeVisible();
  await expect(second.getByRole("button", { name: "保留本页并覆盖" })).toBeVisible();
  await second.evaluate(() => (window as unknown as { releaseTabUpdate: () => void }).releaseTabUpdate());
});
