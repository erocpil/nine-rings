import { expect, it } from "vitest";
import {
  FileSaveSchedule,
  fileAutosaveMode,
  fileSavePreferences,
} from "../../src/lib/local-files/file-autosave";
import {
  readWorkbenchEditorSettings,
  saveWorkbenchEditorSettings,
} from "../../src/apps/cross/editor-settings";

it("requires explicit disk and remote permission, even with malformed settings", () => {
  const defaults = fileSavePreferences({});
  expect(defaults).toEqual({
    autosave_mode: "off",
    autosave_remote: false,
    autosave_seconds: 2,
    automatic_drafts: true,
  });
  for (const seconds of [0, -1, 1.5, 61, Infinity, NaN]) {
    expect(fileSavePreferences({ autosave_seconds: seconds })).toEqual(
      defaults,
    );
  }
  const store = {
    value:
      '{"autosave_mode":"anything","autosave_remote":"true","automatic_drafts":0}',
    getItem() {
      return this.value;
    },
    setItem(_key: string, value: string) {
      this.value = value;
    },
  };
  const initial = readWorkbenchEditorSettings(store);
  expect(initial).toMatchObject(defaults);
  for (const mode of ["delay", "tab", "blur"] as const) {
    for (const seconds of [1, 60]) {
      const local = saveWorkbenchEditorSettings(store, initial, {
        autosave_mode: mode,
        autosave_seconds: seconds,
        automatic_drafts: false,
      });
      expect(readWorkbenchEditorSettings(store)).toEqual(local);
      expect(local.autosave_seconds).toBe(seconds);
      expect(local.automatic_drafts).toBe(false);
      expect(fileAutosaveMode(local, false, false, false)).toBe(mode);
      expect(fileAutosaveMode(local, false, true, false)).toBe("off");
      expect(fileAutosaveMode(local, false, false, true)).toBe("off");
      expect(fileAutosaveMode(local, true, false, false)).toBe("off");
      const remote = saveWorkbenchEditorSettings(store, local, {
        autosave_remote: true,
      });
      expect(fileAutosaveMode(remote, true, false, false)).toBe(mode);
    }
  }
});

it("debounces quick edits and bounds continuous edits without shortening long delays", () => {
  const schedule = new FileSaveSchedule("root:document");
  expect(schedule.wait("delay", 2, 0)).toBeUndefined();
  schedule.input(true, 0);
  schedule.input(true, 1500);
  expect(schedule.wait("delay", 2, 2000)).toBe(1500);
  expect(schedule.wait("delay", 2, 3500)).toBe(0);
  schedule.input(true, 29999);
  expect(schedule.wait("delay", 2, 29999)).toBe(1);
  expect(schedule.wait("delay", 60, 30000)).toBe(30000);
  expect(schedule.wait("delay", 60, 60500)).toBe(0);
  schedule.reset();
  expect(schedule.wait("delay", 2, 65000)).toBeUndefined();
});

it("never treats restoration, presentation changes or old events as edits", () => {
  const schedule = new FileSaveSchedule("root:document");
  schedule.request("tab");
  schedule.input(false);
  expect(schedule.edited).toBe(false);
  expect(schedule.wait("tab", 2)).toBeUndefined();
  schedule.input(true);
  schedule.input(false);
  expect(schedule.edited).toBe(true);
  schedule.request("blur");
  expect(schedule.wait("off", 2)).toBeUndefined();
  expect(schedule.wait("blur", 2)).toBe(0);
  expect(schedule.wait("tab", 2)).toBeUndefined();
  schedule.reset();
  expect(schedule.edited).toBe(false);
  schedule.input(true);
  expect(schedule.wait("blur", 2)).toBeUndefined();
  schedule.request("tab");
  expect(schedule.wait("tab", 2)).toBe(0);
});
