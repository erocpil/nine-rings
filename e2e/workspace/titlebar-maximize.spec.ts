import { expect, test, type Page } from "@playwright/test";

test.use({ serviceWorkers: "block" });

async function mountTitlebar(
  page: Page,
  platform = "MacIntel",
  failOnce = false,
  hangOnce = false,
  exhibition = false,
  focusTabs = false,
) {
  // Keep Vite's page and styles without mounting a second, application-owned TitleBar.
  await page.route("**/src/main.tsx", route => route.fulfill({
    contentType: "application/javascript",
    body: 'import "/src/styles.css";',
  }));
  await page.goto("/");
  await page.evaluate(
    async ({ platform, failOnce, hangOnce, exhibition, focusTabs }) => {
      Object.defineProperty(navigator, "platform", {
        configurable: true,
        value: platform,
      });
      const load = (path: string) => import(/* @vite-ignore */ path);
      const React = (await load("/node_modules/.vite/deps/react.js")).default;
      const { createRoot } = (
        await load("/node_modules/.vite/deps/react-dom_client.js")
      ).default;
      const { mockIPC, mockWindows } = (await load(
        "/node_modules/@tauri-apps/api/mocks.js",
      )) as typeof import("@tauri-apps/api/mocks");
      const { invoke } = (await load(
        "/node_modules/@tauri-apps/api/core.js",
      )) as typeof import("@tauri-apps/api/core");
      const { default: TitleBar } = await load("/src/components/TitleBar.tsx");
      const { QuickTooltips } = await load("/src/components/QuickTooltips.tsx");
      let fullscreen = false;
      let maximized = false;
      let rejectNext = failOnce;
      let hangNext = hangOnce;
      const commands: string[] = [];
      mockWindows("main");
      mockIPC(
        (command, args) => {
          if (command === "hide_window_to_tray") {
            commands.push(command);
            document.body.dataset.windowCommands = JSON.stringify(commands);
          }
          if (command === "set_window_fullscreen") {
            commands.push(command);
            document.body.dataset.windowCommands = JSON.stringify(commands);
            fullscreen = Boolean((args as { fullscreen: boolean }).fullscreen);
          }
          if (command === "toggle_window_maximize" || command === "toggle_window_vertical_extent") {
            commands.push(command);
            document.body.dataset.windowCommands = JSON.stringify(commands);
          }
          if (command.startsWith("plugin:window|")) {
            commands.push(command.split("|")[1]);
            document.body.dataset.windowCommands = JSON.stringify(commands);
          }
          if (command === "plugin:window|hide") {
            document.body.dataset.hiddenWhileFullscreen = String(fullscreen);
          }
          if (command === "plugin:window|is_fullscreen") return fullscreen;
          if (
            command === "toggle_window_maximize" ||
            command.endsWith("|internal_toggle_maximize")
          ) {
            if (command === "toggle_window_maximize" && hangNext) {
              hangNext = false;
              return new Promise(() => {});
            }
            if (rejectNext) {
              rejectNext = false;
              throw new Error("test maximize failure");
            }
            maximized = !maximized;
            document.body.dataset.maximized = String(maximized);
          }
          return null;
        },
        { shouldMockEvents: true },
      );
      // Model the document-level drag-region handler as well as the app handler:
      // a second invocation would immediately restore the window and fail tests.
      document.addEventListener("mouseup", (event) => {
        if (
          event.button === 0 &&
          event.detail === 2 &&
          event.target instanceof Element &&
          event.target.closest(".titlebar") &&
          !event.target.closest(".titlebar-controls")
        ) {
          void invoke("plugin:window|internal_toggle_maximize");
        }
      });
      document.addEventListener("mousedown", (event) => {
        if (
          event.button === 0 &&
          event.detail === 1 &&
          event.target instanceof Element &&
          event.target.closest(".titlebar") &&
          !event.target.closest(".titlebar-controls")
        ) {
          void invoke("plugin:window|start_dragging");
        }
      });
      const host = document.createElement("div");
      host.id = "titlebar-test-host";
      Object.assign(host.style, {
        position: "fixed",
        inset: "0 0 auto",
        zIndex: "99999",
      });
      document.body.append(host);
      const titlebar = React.createElement(
        TitleBar,
        {
          exhibition,
          wordmark: focusTabs,
          focusTabs: focusTabs ? React.createElement("div", {
            className: "focus-document-tabs titlebar-controls",
            style: { width: 240, height: 32 },
          }, React.createElement("button", { role: "tab", "aria-label": "测试标签" }, "测试标签")) : undefined,
          workspace: exhibition
            ? React.createElement(
                "button",
                { "aria-label": "测试工作区" },
                "ideas",
              )
            : undefined,
        },
        exhibition
          ? React.createElement(
              "select",
              { "aria-label": "测试风格" },
              React.createElement("option", null, "清雅"),
            )
          : undefined,
      );
      createRoot(host).render(React.createElement(React.Fragment, null, titlebar, React.createElement(QuickTooltips)));
    },
    { platform, failOnce, hangOnce, exhibition, focusTabs },
  );
  await expect(page.locator("#titlebar-test-host .titlebar")).toBeVisible();
}

async function commands(page: Page) {
  return page.evaluate(
    () => JSON.parse(document.body.dataset.windowCommands || "[]") as string[],
  );
}

test("macOS 双击标题文字和空白只最大化/还原，不进入全屏或重复切换", async ({
  page,
}) => {
  await mountTitlebar(page);
  await page.locator("#titlebar-test-host .titlebar-title").dblclick();
  await expect
    .poll(() => page.evaluate(() => document.body.dataset.maximized))
    .toBe("true");
  await page.locator("#titlebar-test-host .titlebar").dblclick({ position: { x: 500, y: 18 } });
  await expect
    .poll(() => page.evaluate(() => document.body.dataset.maximized))
    .toBe("false");
  const log = await commands(page);
  expect(
    log.filter((command) => command === "toggle_window_maximize"),
  ).toHaveLength(2);
  expect(log).not.toContain("internal_toggle_maximize");
  expect(log).not.toContain("set_window_fullscreen");
  expect(log).toContain("start_dragging");
});

test("macOS 双击容许轻微移动，拖动、右键及窗口按钮不触发最大化", async ({
  page,
}) => {
  await mountTitlebar(page);
  const bar = page.locator("#titlebar-test-host .titlebar");
  const gesture = async (distance: number, button = 0) => {
    await bar.dispatchEvent("mousedown", {
      detail: 2,
      button,
      clientX: 400,
      clientY: 18,
    });
    await bar.dispatchEvent("mouseup", {
      detail: 2,
      button,
      clientX: 400 + distance,
      clientY: 18,
    });
  };
  await gesture(2);
  await expect
    .poll(() => page.evaluate(() => document.body.dataset.maximized))
    .toBe("true");
  await gesture(20);
  await gesture(0, 2);
  await bar
    .locator(".titlebar-controls")
    .dispatchEvent("dblclick", { detail: 2 });
  await bar.getByRole("button", { name: "进入全屏", exact: true }).click();
  await bar.getByRole("button", { name: "退出全屏", exact: true }).waitFor();
  await bar.dblclick({ position: { x: 500, y: 18 } });
  expect(
    (await commands(page)).filter(
      (command) => command === "toggle_window_maximize",
    ),
  ).toHaveLength(1);
  expect(
    (await commands(page)).filter(
      (command) => command === "set_window_fullscreen",
    ),
  ).toHaveLength(1);
});

test("macOS 最大化请求失败后仍可再次双击", async ({ page }) => {
  await mountTitlebar(page, "MacIntel", true);
  await page.locator("#titlebar-test-host .titlebar-title").dblclick();
  await expect
    .poll(
      async () =>
        (await commands(page)).filter(
          (command) => command === "toggle_window_maximize",
        ).length,
    )
    .toBe(1);
  await page.locator("#titlebar-test-host .titlebar-title").dblclick();
  await expect
    .poll(() => page.evaluate(() => document.body.dataset.maximized))
    .toBe("true");
});

test("macOS 最大化回复丢失后不会永久禁用双击", async ({ page }) => {
  await mountTitlebar(page, "MacIntel", false, true);
  await page.locator("#titlebar-test-host .titlebar-title").dblclick();
  await page.waitForTimeout(1600);
  await page.locator("#titlebar-test-host .titlebar-title").dblclick();
  await expect
    .poll(() => page.evaluate(() => document.body.dataset.maximized))
    .toBe("true");
});

test("Windows 保留原来的默认标题栏处理", async ({ page }) => {
  await mountTitlebar(page, "Win32");
  await page.locator("#titlebar-test-host .titlebar-title").dblclick();
  await expect
    .poll(() => page.evaluate(() => document.body.dataset.maximized))
    .toBe("true");
  expect(await commands(page)).toContain("internal_toggle_maximize");
  expect(await commands(page)).not.toContain("toggle_window_maximize");
});

test("关闭到托盘提示紧贴关闭按钮", async ({ page }) => {
  await mountTitlebar(page);
  const close = page.locator("#titlebar-test-host .titlebar").getByRole("button", { name: "关闭", exact: true });
  await close.hover();
  const tooltip = page.getByRole("tooltip").filter({ hasText: "关闭到托盘" });
  await expect(tooltip).toBeVisible();
  const buttonBounds = (await close.boundingBox())!;
  const tooltipBounds = (await tooltip.boundingBox())!;
  expect(tooltipBounds.x + tooltipBounds.width).toBeGreaterThan(buttonBounds.x);
  expect(
    Math.min(
      Math.abs(tooltipBounds.y - (buttonBounds.y + buttonBounds.height)),
      Math.abs(buttonBounds.y - (tooltipBounds.y + tooltipBounds.height)),
    ),
  ).toBeLessThanOrEqual(8);
});

test("原生全屏关闭委托统一托盘命令而不直接隐藏窗口", async ({ page }) => {
  await mountTitlebar(page);
  const bar = page.locator("#titlebar-test-host");
  await bar.getByRole("button", { name: "进入全屏", exact: true }).click();
  await bar.getByRole("button", { name: "关闭", exact: true }).click();
  await expect.poll(() => commands(page)).toContain("hide_window_to_tray");
  expect(await commands(page)).not.toContain("hide");
});

test("Windows 双击最大化后的全屏按钮通过原生统一入口进入和退出", async ({
  page,
}) => {
  await mountTitlebar(page, "Win32");
  await page.locator("#titlebar-test-host .titlebar-title").dblclick();
  await expect
    .poll(() => page.evaluate(() => document.body.dataset.maximized))
    .toBe("true");
  await page.locator("#titlebar-test-host").getByRole("button", { name: "进入全屏", exact: true }).click();
  await page.locator("#titlebar-test-host").getByRole("button", { name: "退出全屏", exact: true }).click();
  await expect(
    page.locator("#titlebar-test-host").getByRole("button", { name: "进入全屏", exact: true }),
  ).toBeVisible();
  const log = await commands(page);
  expect(
    log.filter((command) => command === "set_window_fullscreen"),
  ).toHaveLength(2);
  expect(log).not.toContain("set_fullscreen");
});

test("macOS 放大后进入/退出全屏，仍可双击还原", async ({ page }) => {
  await mountTitlebar(page);
  const title = page.locator("#titlebar-test-host .titlebar-title");
  await title.dblclick();
  await expect
    .poll(() => page.evaluate(() => document.body.dataset.maximized))
    .toBe("true");
  await page.locator("#titlebar-test-host").getByRole("button", { name: "进入全屏", exact: true }).click();
  await page.locator("#titlebar-test-host").getByRole("button", { name: "退出全屏", exact: true }).click();
  await title.dblclick();
  await expect
    .poll(() => page.evaluate(() => document.body.dataset.maximized))
    .toBe("false");
  expect(
    (await commands(page)).filter(
      (command) => command === "toggle_window_maximize",
    ),
  ).toHaveLength(2);
});

test("展陈标题栏保留窗口操作，工作区和配色控件不触发最大化", async ({
  page,
}) => {
  await mountTitlebar(page, "MacIntel", false, false, true);
  await page.locator("#titlebar-test-host .titlebar-exhibition").dispatchEvent("mousedown", { button: 0, detail: 2, clientY: 20 });
  await page.locator("#titlebar-test-host .titlebar-exhibition").dispatchEvent("mouseup", { button: 0, detail: 2, clientY: 20 });
  expect(
    (await commands(page)).filter(
      (command) => command === "toggle_window_maximize",
    ),
  ).toHaveLength(1);
  await page.getByRole("button", { name: "测试工作区" }).dblclick();
  await page
    .getByLabel("测试风格")
    .dispatchEvent("mousedown", { button: 0, detail: 2 });
  await page
    .getByLabel("测试风格")
    .dispatchEvent("mouseup", { button: 0, detail: 2 });
  expect(
    (await commands(page)).filter(
      (command) => command === "toggle_window_maximize",
    ),
  ).toHaveLength(1);
  await page.locator("#titlebar-test-host").getByRole("button", { name: "进入全屏", exact: true }).click();
  await expect(
    page.locator("#titlebar-test-host").getByRole("button", { name: "退出全屏", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await expect.poll(() => commands(page)).toContain("hide_window_to_tray");
});

for (const platform of ["MacIntel", "Win32", "Linux x86_64"]) {
  test(`${platform} 窗口上沿留白双击纵向撑满，不启动拖动，再次双击恢复`, async ({ page }) => {
    await mountTitlebar(page, platform, false, false, true);
    // Reproduce the exhibition inset: the titlebar is not at the window edge.
    await page.locator("#titlebar-test-host").evaluate(host => { host.style.top = "40px"; });
    const edge = page.locator(".window-top-edge");
    await expect(edge).toBeVisible();
    expect((await edge.boundingBox())!.y).toBe(0);
    for (let i = 0; i < 2; i++) {
      await page.mouse.dblclick(200, 3);
      await expect.poll(async () => (await commands(page)).filter(c => c === "toggle_window_vertical_extent").length).toBe(i + 1);
    }
    expect(await commands(page)).not.toContain("toggle_window_maximize");
    expect(await commands(page)).not.toContain("start_dragging");
    await page.locator("#titlebar-test-host .titlebar").dblclick({ position: { x: 500, y: 16 } });
    await expect.poll(async () => (await commands(page)).filter(c => c === "toggle_window_maximize").length).toBe(platform === "MacIntel" ? 1 : 0);
  });
}


test("最大化后的 NINE RINGS 及其内部字母只切换标签，不拖动或缩放窗口", async ({ page }) => {
  await mountTitlebar(page, "MacIntel", false, false, false, true);
  await page.evaluate(async () => {
    const path = "/node_modules/@tauri-apps/api/core.js";
    const { invoke } = await import(/* @vite-ignore */ path);
    await invoke("toggle_window_maximize");
  });
  await expect(page.locator("body")).toHaveAttribute("data-maximized", "true");
  const mutations = async () => (await commands(page)).filter(command => command !== "is_fullscreen");
  const before = await mutations();
  const title = page.locator("#titlebar-test-host .titlebar-title");
  await expect(title).toHaveAttribute("data-tauri-drag-region", "false");
  await title.click();
  await title.dblclick();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("nr:focusTabs") || "{}").visible)).toBe(false);
  await title.locator("span").first().dblclick();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("nr:focusTabs") || "{}").visible)).toBe(true);
  await expect(page.locator("body")).toHaveAttribute("data-maximized", "true");
  expect(await mutations()).toEqual(before);
});

test("专注标签栏空白处双击仍执行标题栏最大化", async ({ page }) => {
  await mountTitlebar(page, "MacIntel", false, false, false, true);
  const tabs = page.locator("#titlebar-test-host .focus-document-tabs");
  await tabs.dblclick({ position: { x: 220, y: 16 } });
  await expect.poll(async () => (await commands(page)).filter(command => command === "toggle_window_maximize").length).toBe(1);
  await expect(tabs.getByRole("tab", { name: "测试标签" })).toBeVisible();
});
