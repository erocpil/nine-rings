import { describe, expect, it } from "vitest";
import {
  workbenchMenuCommands,
  workbenchMenus,
  workbenchMenuShortcuts,
} from "../../src/apps/cross/menu-catalog";
import {
  editorShortcutSpecs,
  matchesCommandShortcut,
} from "../../src/lib/editor-shortcuts";
import {
  browserShortcutAction,
  defaultBrowserShortcuts,
} from "../../src/lib/local-files/browser-shortcuts";

describe("Workbench application menu", () => {
  it("groups commands, keeps command IDs unique and scopes file operations", () => {
    expect(workbenchMenus.map((menu) => menu.text)).toEqual([
      "Settings",
      "File",
      "Edit",
      "Format",
      "View",
      "Go",
      "Tools",
      "Window",
      "Help",
    ]);
    const commands = workbenchMenuCommands();
    expect(new Set(commands.map((command) => command.id)).size).toBe(
      commands.length,
    );
    expect(
      commands.find((command) => command.id === "browser.clipboard-paste")
        ?.scope,
    ).toBe("browser");
    expect(
      commands.find((command) => command.id === "format.insert-table")?.scope,
    ).toBe("editor");
    expect(
      commands.find((command) => command.id === "workbench.switch-window")
        ?.scope,
    ).toBeUndefined();
  });

  it("keeps the shared editor bindings and leaves pane-local keys available", () => {
    const shared = new Map(
      editorShortcutSpecs.map((spec) => [spec.id, spec.accelerator]),
    );
    for (const role of ["browser", "editor"] as const) {
      const specs = workbenchMenuShortcuts(role);
      expect(
        specs.filter((item) => item.reserveSinglePress).map((item) => item.id),
      ).toEqual(
        role === "editor"
          ? ["document.save", "workbench.close-file"]
          : ["workbench.close-file"],
      );
      expect(new Set(specs.map((spec) => spec.accelerator)).size).toBe(
        specs.length,
      );
      for (const { id, accelerator } of specs) {
        if (id && shared.has(id)) expect(accelerator).toBe(shared.get(id));
      }
    }
    for (const platform of ["MacIntel", "Linux x86_64"]) {
      const mac = platform === "MacIntel";
      const event = {
        key: "f",
        code: "KeyF",
        metaKey: mac,
        ctrlKey: !mac,
        altKey: false,
        shiftKey: false,
        defaultPrevented: false,
        repeat: false,
      };
      expect(browserShortcutAction(event, defaultBrowserShortcuts(), mac)).toBe(
        "filter",
      );
      expect(
        workbenchMenuShortcuts("browser").some((item) =>
          matchesCommandShortcut(event, item.accelerator!, platform),
        ),
      ).toBe(false);
      expect(
        workbenchMenuShortcuts("editor").find((item) =>
          matchesCommandShortcut(event, item.accelerator!, platform),
        )?.id,
      ).toBe("document.find");
    }
  });
});
