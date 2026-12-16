import { expect, test } from "@playwright/test";
import { waitForSavedText } from "../helpers/document";
import { openDocumentSidebar, openMobileDocumentPopup } from "../helpers/workspace";
import { pressLineBoundary } from "../helpers/keyboard";

test("随记位于文档列表之后，普通文档支持待办、多选分组、改名及刷新恢复", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("nr:sidebarOrder", "tree,list,reader");
    localStorage.setItem("nr:sidebarHidden", "false");
  });
  await page.goto("/");
  const rail = page.getByRole("navigation", { name: "工作区面板" });
  await expect.poll(() => rail.locator("[data-sidebar-panel]").evaluateAll(items => items.map(item => item.getAttribute("aria-label"))))
    .toEqual(["文档树", "文档列表", "随记", "PDF / EPUB 阅读"]);
  await rail.getByRole("button", { name: "随记", exact: true }).click();
  const panel = page.getByRole("region", { name: "随记列表", exact: true });
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: "新建随记", exact: true }).click();
  await expect(page.locator(".note-title")).toHaveValue(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  await page.locator(".note-title").fill("临时想法");
  await page.locator(".ProseMirror").fill("先记录再整理。");
  await waitForSavedText(page, "先记录再整理。");
  await expect(panel.getByRole("button", { name: "重命名随记 临时想法", exact: true })).toBeVisible();
  const firstId = await page.evaluate(() => localStorage.getItem("nr:lastNote"));
  await panel.getByRole("button", { name: "新建随记", exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("nr:lastNote"))).not.toBe(firstId);
  await expect(page.locator(".note-title")).toHaveValue(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  await expect(page.locator(".ProseMirror")).toHaveText("");
  await page.locator(".note-title").fill("待办随记");
  const editor = page.locator(".ProseMirror");
  await editor.pressSequentially("/todo ");
  const task = editor.getByRole("checkbox", { name: "任务完成状态" });
  await expect(task).toHaveAttribute("aria-checked", "false");
  await editor.pressSequentially("完成回归");
  await task.click();
  await expect(task).toHaveAttribute("aria-checked", "true");
  await editor.press("ControlOrMeta+z");
  await expect(task).toHaveAttribute("aria-checked", "false");
  await waitForSavedText(page, "完成回归");
  await task.click();
  await editor.locator("li p").click();
  await pressLineBoundary(editor, "end");
  await editor.press("Enter");
  const tasks = editor.getByRole("checkbox", { name: "任务完成状态" });
  await expect(tasks).toHaveCount(2);
  await expect(tasks.nth(0)).toHaveAttribute("aria-checked", "true");
  await expect(tasks.nth(1)).toHaveAttribute("aria-checked", "false");
  await editor.pressSequentially("后续待办");
  await editor.press("Enter");
  await editor.press("Enter");
  await expect(tasks).toHaveCount(2);
  await expect(editor.locator(":scope > p")).toHaveCount(1);
  await waitForSavedText(page, "后续待办");
  await panel.getByRole("button", { name: "多选随记", exact: true }).click();
  await panel.getByRole("checkbox", { name: "选择随记 临时想法", exact: true }).check();
  await panel.getByRole("checkbox", { name: "选择随记 待办随记", exact: true }).check();
  await panel.getByRole("button", { name: "分组", exact: true }).click();
  await expect(panel.getByLabel("分组名称", { exact: true })).toHaveValue(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  await panel.getByLabel("分组名称", { exact: true }).fill("本周");
  await panel.getByRole("button", { name: "确定", exact: true }).click();
  await expect(panel.getByRole("region", { name: "本周", exact: true }).locator(".notes-panel-row")).toHaveCount(2);
  await panel.getByRole("button", { name: "重命名分组 本周", exact: true }).click();
  await panel.getByLabel("分组名称", { exact: true }).fill("近期");
  await panel.getByRole("button", { name: "确定", exact: true }).click();
  await expect(panel.getByRole("region", { name: "近期", exact: true }).locator(".notes-panel-row")).toHaveCount(2);
  await panel.getByRole("button", { name: "重命名随记 临时想法", exact: true }).click();
  await panel.getByRole("textbox", { name: "随记名称", exact: true }).fill("新的想法");
  await panel.getByRole("button", { name: "确定", exact: true }).click();
  await expect(panel.getByRole("button", { name: "重命名随记 新的想法", exact: true })).toBeVisible();
  await page.reload();
  if (!await panel.isVisible()) await rail.getByRole("button", { name: "随记", exact: true }).click();
  await expect(panel.getByRole("region", { name: "近期", exact: true }).locator(".notes-panel-row")).toHaveCount(2);
  const saved = await page.evaluate(async () => {
    const path = "/src/lib/api.ts";
    const { api } = await import(/* @vite-ignore */ path);
    return (await api.docs.listByPath("ideas/notes/近期")).map(note => ({ title: note.title, content: note.content }));
  });
  expect(saved.map(note => note.title).sort()).toEqual(["待办随记", "新的想法"].sort());
  expect(JSON.stringify(saved.find(note => note.title === "待办随记")!.content)).toContain("完成回归");
  const todoOps = saved.find(note => note.title === "待办随记")!.content.ops.filter(op => typeof op.attributes?.taskChecked === "boolean");
  expect(todoOps.map(op => op.attributes!.taskChecked)).toEqual([true, false]);
});

test("手机左侧抽屉可切换随记，新建后收起并可使用 /todo 回车", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto("/");
  await expect(page.locator(".note-editor")).toBeVisible();
  const sidebar = await openDocumentSidebar(page);
  await sidebar.getByRole("button", { name: "随记", exact: true }).click();
  const panel = page.getByRole("region", { name: "随记列表", exact: true });
  await expect(panel).toBeVisible();
  await expect(sidebar.locator(".desktop-panel-content")).toBeHidden();
  await panel.getByRole("button", { name: "新建随记", exact: true }).click();
  await expect(sidebar).toHaveClass(/sidebar-hidden/);
  const editor = page.locator(".ProseMirror");
  await editor.pressSequentially("/todo");
  await editor.press("Enter");
  await expect(editor.getByRole("checkbox", { name: "任务完成状态" })).toHaveAttribute("aria-checked", "false");
  const popup = await openMobileDocumentPopup(page);
  await popup.getByRole("button", { name: "随记", exact: true }).click();
  await expect(popup).toBeHidden();
  await expect(panel).toBeVisible();
  await expect(sidebar).not.toHaveClass(/sidebar-hidden/);
});

for (const width of [1280, 390]) {
  test(`随记跨组移动、批量新分组、筛选下整组合并与解散 ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.goto("/");
    await expect(page.locator(".note-editor")).toBeVisible();
    const ids = await page.evaluate(async () => {
      const path = "/src/lib/api.ts";
      const { api } = await import(/* @vite-ignore */ path);
      const ids: string[] = [];
      for (const [title, group] of [["想法甲", "甲组"], ["想法乙", "甲组"], ["目标随记", "乙组"]]) {
        const note = await api.notes.create({ title, date: "2026-10-15", storagePath: `ideas/notes/${group}`, content: { ops: [{ insert: `${title}正文\n` }] } });
        ids.push(note.id);
      }
      return ids;
    });
    await page.reload();
    const openPanel = async () => {
      const host = width > 768 ? page.getByRole("navigation", { name: "工作区面板" }) : await openDocumentSidebar(page);
      await host.getByRole("button", { name: "随记", exact: true }).click();
    };
    await openPanel();
    const panel = page.getByRole("region", { name: "随记列表", exact: true });
    const form = panel.getByRole("form", { name: "移动随记", exact: true });
    const group = (name: string) => panel.getByRole("region", { name, exact: true });
    await panel.getByRole("button", { name: "移动随记 想法甲", exact: true }).click();
    await form.getByLabel("目标分组").selectOption("ideas/notes/乙组");
    await form.getByRole("button", { name: "取消", exact: true }).click();
    await expect(group("甲组").locator(".notes-panel-row")).toHaveCount(2);
    await panel.getByRole("button", { name: "移动随记 想法甲", exact: true }).click();
    await form.getByLabel("目标分组").selectOption("ideas/notes/乙组");
    await form.getByRole("button", { name: "移动", exact: true }).click();
    await expect(group("乙组").locator(".notes-panel-row")).toHaveCount(2);
    await panel.getByRole("button", { name: "多选随记", exact: true }).click();
    await panel.getByRole("checkbox", { name: "选择分组 乙组 中显示的随记", exact: true }).check();
    await panel.getByRole("button", { name: "移动到分组", exact: true }).click();
    await form.getByLabel("目标分组").selectOption("");
    await form.getByLabel("新分组名称").fill("非法/名称");
    await form.getByRole("button", { name: "移动", exact: true }).click();
    await expect(form.getByRole("alert")).toBeVisible();
    await form.getByLabel("新分组名称").fill("新组");
    await form.getByRole("button", { name: "移动", exact: true }).click();
    await expect(group("新组").locator(".notes-panel-row")).toHaveCount(2);
    await panel.getByLabel("筛选随记").fill("想法甲");
    await expect(group("新组").locator(".notes-panel-row")).toHaveCount(1);
    await panel.getByRole("button", { name: "移动分组 新组", exact: true }).click();
    await expect(form).toContainText("移动 2 篇随记");
    await form.getByLabel("目标分组").selectOption("ideas/notes/甲组");
    await form.getByRole("button", { name: "移动", exact: true }).click();
    await expect(group("甲组").locator(".notes-panel-row")).toHaveCount(3);
    await panel.getByRole("button", { name: "移动分组 甲组", exact: true }).click();
    await form.getByRole("button", { name: "移动", exact: true }).click();
    await expect(group("未分组").locator(".notes-panel-row")).toHaveCount(3);
    await page.reload();
    if (!await panel.isVisible()) await openPanel();
    await expect(group("未分组").locator(".notes-panel-row")).toHaveCount(3);
    const saved = await page.evaluate(async ids => {
      const path = "/src/lib/api.ts";
      const { api } = await import(/* @vite-ignore */ path);
      return Promise.all(ids.map(id => api.notes.get(id)));
    }, ids);
    expect(saved.map(note => note?.storagePath)).toEqual(Array(3).fill("ideas/notes"));
    expect(saved.map(note => note?.title)).toEqual(["想法甲", "想法乙", "目标随记"]);
    saved.forEach(note => expect(JSON.stringify(note?.content)).toContain(`${note?.title}正文`));
  });
}

test("随记名称使用自定义菜单且不选中文本，菜单可关闭并直接移动或改名", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".note-editor")).toBeVisible();
  await page.evaluate(async () => {
    const path = "/src/lib/api.ts";
    const { api } = await import(/* @vite-ignore */ path);
    await api.notes.create({ title: "菜单随记", date: "2026-10-15", storagePath: "ideas/notes/原组", content: { ops: [{ insert: "正文保留\n" }] } });
  });
  await page.reload();
  await page.getByRole("navigation", { name: "工作区面板" }).getByRole("button", { name: "随记", exact: true }).click();
  const panel = page.getByRole("region", { name: "随记列表", exact: true });
  const name = panel.locator(".notes-panel-open").filter({ hasText: "菜单随记" });
  await expect(name).toBeVisible();
  // Give the one-note fixture real scroll range without changing its groups.
  await page.addStyleTag({ content: ".notes-panel-scroll::after { content: ''; display: block; height: 100vh; flex: none; }" });
  expect(await name.evaluate(el => getComputedStyle(el).getPropertyValue("user-select") || getComputedStyle(el).getPropertyValue("-webkit-user-select"))).toBe("none");
  await name.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "随记菜单" });
  await expect(menu).toBeVisible();
  // Restoring the unrelated editor must not cancel a menu anchored in Notes.
  await page.locator(".note-editor-scroll:visible").evaluate(element => element.dispatchEvent(new Event("scroll")));
  await expect(menu).toBeVisible();
  expect(await page.evaluate(() => getSelection()?.toString())).toBe("");
  const scroll = panel.locator(".notes-panel-scroll");
  const anchor = await name.boundingBox();
  await scroll.evaluate(element => element.dispatchEvent(new Event("scroll")));
  await expect(menu).toBeVisible();
  await scroll.evaluate(element => { element.scrollTop += 12; });
  await expect.poll(async () => (await name.boundingBox())!.y).toBeLessThan(anchor!.y);
  await expect(menu).toBeHidden();
  await name.click({ button: "right" });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(panel).toBeVisible();
  await name.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "移动到分组…", exact: true }).click();
  const form = panel.getByRole("form", { name: "移动随记" });
  await form.getByRole("button", { name: "移动", exact: true }).click();
  await expect(panel.getByRole("region", { name: "未分组", exact: true }).locator(".notes-panel-open")).toHaveText("菜单随记");
  await name.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "重命名…", exact: true }).click();
  await panel.getByLabel("随记名称", { exact: true }).fill("已改名");
  await panel.getByRole("button", { name: "确定", exact: true }).click();
  await expect(panel.locator(".notes-panel-open")).toHaveText("已改名");
});
