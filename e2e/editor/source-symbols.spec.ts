import { expect, test } from "@playwright/test";
import { createBlankDocument } from "../helpers/document";
import {
  replaceSource,
  selectDocumentLanguage,
  selectSource,
  sourceInfo,
} from "../helpers/source-editor";

test("切换文档时保留各自的源码符号缓存", async ({ page }) => {
  await createBlankDocument(page, "符号缓存 A");
  const firstId = await page.evaluate(() =>
    localStorage.getItem("nr:lastNote"),
  );
  await selectDocumentLanguage(page, "c");
  const source = page.locator(".cm-content");
  await expect(source).toBeVisible();
  await replaceSource(
    source,
    "struct CachedType {\n  int cached_member;\n};\n",
  );
  await page.getByRole("button", { name: "源码符号", exact: true }).click();
  const firstPanel = page.getByRole("navigation", {
    name: "源码符号",
    exact: true,
  });
  await expect(
    firstPanel.getByText("cached_member: int", { exact: true }),
  ).toBeVisible();

  const secondId = await page.evaluate(async () => {
    const { api } = await import(/* @vite-ignore */ "/src/lib/api.ts");
    const note = await api.notes.create({
      title: "符号缓存 B",
      date: "2026-10-20",
      storagePath: "",
      docType: "note",
      content: { ops: [{ insert: "other document\n" }] },
    });
    return note.id;
  });
  const selectDocument = async (id: string) =>
    page.evaluate(async (documentId) => {
      const { api } = await import(/* @vite-ignore */ "/src/lib/api.ts");
      const { useNotesStore } = await import(
        /* @vite-ignore */ "/src/stores/useNotesStore.ts"
      );
      useNotesStore.getState().selectNote(await api.notes.get(documentId));
    }, id);
  await selectDocument(secondId);
  await expect(page.locator(".note-title")).toHaveValue("符号缓存 B");
  await page.waitForTimeout(180);
  await selectDocument(firstId!);
  await expect(page.locator(".note-title")).toHaveValue("符号缓存 A");
  await expect(
    page
      .getByRole("navigation", { name: "源码符号", exact: true })
      .getByText("cached_member: int", { exact: true }),
  ).toBeVisible({ timeout: 80 });
});

test("C/C++ 源码符号自动定位、支持排序并按源码偏移跳转", async ({ page }) => {
  await createBlankDocument(page, "本文件符号目录");
  await selectDocumentLanguage(page, "c");
  const area = page.locator(".cm-content");
  await expect(area).toBeVisible();
  const source = `struct Packet {\n  int length;\n  void reset();\n};\n#define NR_PACKET_LIMIT 8\n#define MOD 769\nstatic int packet_count;\n\nint zebra(void) { return 0; }\n\nint open_packet(int id) {\n  return id;\n}\n\nbool ht_init(void) { return true; }\n\nvoid alpha(void) { }\n`;
  await replaceSource(area, source);

  const symbolButton = page
    .getByRole("button", { name: "源码符号", exact: true })
    .first();
  await expect(symbolButton).toBeVisible();
  await symbolButton.click();
  const panel = page.getByRole("navigation", { name: "源码符号" });
  await expect(panel.locator(".document-outline-list")).toHaveCSS(
    "padding-top",
    "4px",
  );
  await expect(panel.locator(".document-outline-text").first()).toHaveCSS(
    "font-size",
    "13px",
  );
  await expect(panel.getByText("Packet", { exact: true })).toBeVisible();
  await expect(panel.getByText("length: int", { exact: true })).toBeVisible();
  const packetRow = panel
    .locator('.document-outline-item[data-symbol-kind="类型"]')
    .filter({ hasText: "Packet" });
  const packetFold = packetRow.locator(".document-outline-fold");
  const memberRow = panel
    .locator('.document-outline-item[data-symbol-kind="成员"]')
    .filter({ hasText: "length: int" });
  await expect(packetFold).toHaveCSS("width", "12px");
  await expect(packetRow.locator(".document-outline-level")).toHaveCSS(
    "width",
    "14px",
  );
  expect(
    await packetRow.evaluate((row) => {
      const fold = row
        .querySelector(".document-outline-fold")!
        .getBoundingClientRect();
      const marker = row
        .querySelector(".document-outline-level")!
        .getBoundingClientRect();
      return marker.left - fold.right;
    }),
  ).toBeCloseTo(1, 1);
  expect(
    await packetFold.evaluate(fold => {
      const row = fold.closest(".document-outline-item")!;
      const inset = parseFloat(getComputedStyle(row).getPropertyValue("--document-outline-leading-inset"));
      return fold.getBoundingClientRect().left - row.getBoundingClientRect().left - inset;
    }),
  ).toBeCloseTo(-2, 1);
  await expect(memberRow.locator(".document-outline-level")).toHaveCSS(
    "width",
    "14px",
  );
  await expect(memberRow).toHaveAttribute("data-symbol-nested", "true");
  await expect(memberRow.locator(".document-outline-level")).toHaveCSS(
    "transform",
    "matrix(1, 0, 0, 1, -8, 0)",
  );
  await expect(memberRow.locator(".document-outline-text")).toHaveCSS(
    "transform",
    "matrix(1, 0, 0, 1, -8, 0)",
  );
  expect(
    await memberRow
      .locator(".document-outline-link")
      .evaluate((link) => getComputedStyle(link).gap),
  ).toBe("3px");
  const functionMarker = panel
    .locator(
      '.document-outline-item[data-symbol-kind="函数"] .document-outline-level',
    )
    .first();
  await expect(functionMarker).toHaveCSS("width", "14px");
  await expect(functionMarker).toHaveCSS(
    "transform",
    "matrix(1, 0, 0, 1, -8, 0)",
  );
  const macroRow = panel
    .locator('.document-outline-item[data-symbol-kind="宏"]')
    .first();
  const macroMarker = macroRow.locator(".document-outline-level");
  await expect(macroMarker).toHaveCSS("width", "14px");
  await expect(macroMarker).toHaveCSS("transform", "none");
  const variableRow = panel
    .locator('.document-outline-item[data-symbol-kind="变量"]')
    .filter({ hasText: "packet_count" });
  const functionRow = panel
    .locator('.document-outline-item[data-symbol-kind="函数"]')
    .filter({ hasText: "zebra" });
  const topLevelRows = [packetRow, macroRow, variableRow, functionRow];
  const markerAndLabelPositions = await Promise.all(
    topLevelRows.map((row) =>
      row.evaluate((element) => {
        const marker = element
          .querySelector(".document-outline-level")!
          .getBoundingClientRect();
        const label = element
          .querySelector(".document-outline-text")!
          .getBoundingClientRect();
        return { markerLeft: marker.left, labelLeft: label.left };
      }),
    ),
  );
  expect(
    Math.max(
      ...markerAndLabelPositions.map((position) => position.markerLeft),
    ) -
      Math.min(
        ...markerAndLabelPositions.map((position) => position.markerLeft),
      ),
  ).toBeLessThan(0.5);
  expect(
    Math.max(...markerAndLabelPositions.map((position) => position.labelLeft)) -
      Math.min(
        ...markerAndLabelPositions.map((position) => position.labelLeft),
      ),
  ).toBeLessThan(0.5);
  for (const row of topLevelRows) {
    await expect(row.locator(".document-outline-level")).toHaveCSS(
      "justify-content",
      "flex-start",
    );
  }
  await expect(panel.locator(".document-outline-jumps")).toHaveCount(0);
  await expect(panel.locator(".document-outline-count")).toHaveCount(0);
  await expect(
    panel.getByRole("button", {
      name: "当前为分类后按源码顺序，切换为分类后按字母排序",
    }),
  ).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "固定源码符号" }),
  ).toBeVisible();
  const header = panel.locator(".document-outline-header");
  const actions = header.locator(".is-source-symbol-actions");
  await expect(actions).toBeVisible();
  await expect(actions).toHaveCSS("justify-content", "flex-end");
  await expect(panel.locator('[aria-current="location"]')).toBeVisible();
  await expect(panel.locator(".document-outline-text").first()).toHaveCSS(
    "white-space",
    "nowrap",
  );
  const sourceOrder = await panel
    .locator(".document-outline-link")
    .allTextContents();
  expect(sourceOrder.findIndex((text) => text.includes("zebra"))).toBeLessThan(
    sourceOrder.findIndex((text) => text.includes("alpha")),
  );
  await panel
    .getByRole("button", {
      name: "当前为分类后按源码顺序，切换为分类后按字母排序",
    })
    .click();
  const alphabeticalOrder = await panel
    .locator(".document-outline-link")
    .allTextContents();
  expect(
    alphabeticalOrder.findIndex((text) => text.includes("alpha")),
  ).toBeLessThan(alphabeticalOrder.findIndex((text) => text.includes("zebra")));
  const htInitRow = panel
    .locator('.document-outline-item[data-symbol-kind="函数"]')
    .filter({ hasText: "ht_init" });
  await htInitRow.getByRole("button").click();
  await expect(
    panel.locator('.document-outline-item[aria-current="location"]'),
  ).toContainText("ht_init");
  await expect(
    panel
      .locator('.document-outline-item[data-symbol-kind="宏"]')
      .filter({ hasText: "MOD" }),
  ).not.toHaveAttribute("aria-current", "location");
  const sortButton = panel.getByRole("button", {
    name: "当前为分类后按字母排序，切换为分类后按源码顺序",
  });
  await expect(sortButton).toHaveAttribute("aria-pressed", "true");
  const alphabeticalAppearance = await sortButton.evaluate((button) => ({
    background: getComputedStyle(button).backgroundColor,
    icon: button.querySelector("svg path")?.getAttribute("d"),
  }));
  await expect(sortButton.locator("svg")).toBeVisible();
  await sortButton.click();
  const sourceOrderButton = panel.getByRole("button", {
    name: "当前为分类后按源码顺序，切换为分类后按字母排序",
  });
  await expect(sourceOrderButton).toHaveAttribute("aria-pressed", "false");
  const sourceOrderAppearance = await sourceOrderButton.evaluate((button) => ({
    background: getComputedStyle(button).backgroundColor,
    icon: button.querySelector("svg path")?.getAttribute("d"),
  }));
  expect(alphabeticalAppearance.background).not.toBe(
    sourceOrderAppearance.background,
  );
  expect(alphabeticalAppearance.icon).not.toBe(sourceOrderAppearance.icon);

  await page.evaluate(() => {
    const key = "nr:workspaceLayout";
    const layout = JSON.parse(localStorage.getItem(key) || "{}");
    localStorage.setItem(
      key,
      JSON.stringify({ ...layout, outlinePinned: true, panelsSide: "right" }),
    );
    window.dispatchEvent(new Event("nr:workspace-layout-change"));
  });
  const dock = page.locator(".document-panel-dock.dock-right");
  await expect(dock).toBeVisible();
  const status = page.locator(".editor-status-bar");
  await status.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  const statusGeometry = await status.evaluate((element) => {
    const line = getComputedStyle(element, "::before");
    const rightInset = Number.parseFloat(line.right) || 0;
    const rect = element.getBoundingClientRect();
    const create = element
      .querySelector(".editor-status-create")!
      .getBoundingClientRect();
    return { createRight: create.right, lineRight: rect.right - rightInset };
  });
  expect(statusGeometry.createRight).toBeLessThanOrEqual(
    statusGeometry.lineRight + 0.5,
  );
  const dockBox = await dock.boundingBox();
  expect(dockBox).not.toBeNull();
  expect(statusGeometry.createRight).toBeLessThanOrEqual(dockBox!.x + 0.5);

  const functionEntry = panel
    .locator(".document-outline-link")
    .filter({ hasText: "int open_packet(int id)" });
  await functionEntry.click();
  await expect
    .poll(async () => (await sourceInfo(area)).selectionStart)
    .toBe(source.indexOf("open_packet"));
});

test("源码右键菜单：无选区全选、选区高亮与 Escape 恢复", async ({ page }) => {
  await createBlankDocument(page, "源码右键菜单");
  await selectDocumentLanguage(page, "c");
  const area = page.getByRole("textbox", { name: "C/C++ 源码", exact: true });
  await expect(area).toBeVisible({ timeout: 20000 });
  await replaceSource(area, "int value = 1;\n");
  await area.click({ button: "right", position: { x: 30, y: 12 } });
  const menu = page.getByRole("menu", { name: "源码编辑菜单" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "复制" })).toBeDisabled();
  await menu.getByRole("menuitem", { name: "全选" }).click();
  await expect
    .poll(async () => (await sourceInfo(area)).selectionEnd)
    .toBe("int value = 1;\n".length);
  await area.click({ button: "right", position: { x: 30, y: 12 } });
  await expect(page.getByRole("menu", { name: "源码编辑菜单" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "源码编辑菜单" })).toHaveCount(0);
  // Continue in the same source session: the selected branch additionally
  // verifies the painted selection while the context menu owns focus.
  const text = "int preserve_selection = 42;\n";
  await replaceSource(area, text);
  await selectSource(area, 0, text.trimEnd().length);
  await expect
    .poll(
      async () =>
        (await sourceInfo(area)).selectionEnd -
        (await sourceInfo(area)).selectionStart,
    )
    .toBeGreaterThan(0);
  await area.click({ button: "right", position: { x: 40, y: 10 } });
  await expect(menu).toBeVisible();
  await expect(page.locator(".markdown-cm-source .cm-selectionLayer")).toHaveCSS("visibility", "visible");
  await expect
    .poll(
      async () =>
        (await sourceInfo(area)).selectionEnd -
        (await sourceInfo(area)).selectionStart,
    )
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await sourceInfo(area)).selectionEnd -
        (await sourceInfo(area)).selectionStart,
    )
    .toBeGreaterThan(0);
});

test("嵌套结构体实例显示紧凑类型，匿名实例成员归属与跳转正确", async ({
  page,
}) => {
  await createBlankDocument(page, "嵌套结构体");
  await selectDocumentLanguage(page, "c");
  const area = page.locator(".cm-content");
  const source =
    "struct A {\n  struct B { int a; int b; } test;\n  struct { int x; int y; } C;\n};";
  await replaceSource(area, source);
  await page.getByRole("button", { name: "源码符号", exact: true }).click();
  const panel = page.getByRole("navigation", { name: "源码符号", exact: true });
  await expect(
    panel.getByText("test: struct B", { exact: true }),
  ).toBeVisible();
  const owner = panel
    .locator(".document-outline-item")
    .filter({ has: page.getByText("C: struct", { exact: true }) });
  await expect(owner).toBeVisible();
  const names = await panel.locator(".document-outline-text").allTextContents();
  expect(
    names.slice(names.indexOf("C: struct"), names.indexOf("C: struct") + 3),
  ).toEqual(["C: struct", "x: int", "y: int"]);
  const member = panel.getByText("x: int", { exact: true });
  await member.click();
  await expect
    .poll(async () => (await sourceInfo(area)).selectionStart)
    .toBe(source.indexOf("x;"));
  await owner.locator(".document-outline-fold").click();
  await expect(member).toHaveCount(0);
  await owner.locator(".document-outline-fold").click();
  await expect(member).toBeVisible();
});

for (const local of [false, true]) test(`GNU 数组属性不吞并后一函数，符号与原文跳转准确 local=${local}`, async ({ page }) => {
  await createBlankDocument(page, "属性符号回归");
  const source = "static uint8_t kernel_stack[16384] __attribute__((aligned(16)));\n\nvoid kmain(void)\n{\n int local = 0;\n}\n";
  let host = page.locator(".markdown-document-view");
  if (local) {
    const { openWritableLocalDirectory } = await import("../helpers/local-files");
    host = (await openWritableLocalDirectory(page, { "attribute.c": source }, "attribute.c")).workspace;
  } else {
    await selectDocumentLanguage(page, "c");
    await replaceSource(host.locator(".cm-content"), source);
  }
  await host.getByRole("button", { name: "源码符号", exact: true }).click();
  const panel = host.locator(".document-outline-panel");
  await expect(panel.locator('[data-symbol-kind="变量"]')).toHaveCount(1);
  await expect(panel.locator('[data-symbol-kind="函数"]')).toHaveCount(1);
  const entry = panel.getByText("void kmain(void)", { exact: true });
  await expect(entry).toBeVisible();
  await expect(panel).toContainText("kernel_stack");
  await expect(panel).not.toContainText("__attribute__");
  await entry.click();
  const area = host.locator(".cm-content");
  await expect.poll(async () => (await sourceInfo(area)).selectionStart).toBe(source.indexOf("kmain(void)"));
  expect((await sourceInfo(area)).value).toBe(source);
  const changed = "// inserted before declarations\n" + source;
  await replaceSource(area, changed);
  await entry.click();
  await expect.poll(async () => (await sourceInfo(area)).selectionStart).toBe(changed.indexOf("kmain(void)"));
  expect((await sourceInfo(area)).value).toBe(changed);
});
