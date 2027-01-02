import { expect, it } from "vitest";
import {
  formatFileInfoText,
  PREVIEW_INFO_PIN_KEY,
  readPreviewInfoPinned,
  savePreviewInfoPinned,
} from "../../src/lib/local-files/preview-info-pin";

it("persists the pinned choice and survives unavailable storage", () => {
  const values = new Map<string, string>();
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
  const broken = {
    getItem: (): string => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
  };
  expect(readPreviewInfoPinned(store)).toBe(false);
  expect(readPreviewInfoPinned(broken)).toBe(false);
  savePreviewInfoPinned(store, true);
  expect(values.get(PREVIEW_INFO_PIN_KEY)).toBe("true");
  expect(readPreviewInfoPinned(store)).toBe(true);
  savePreviewInfoPinned(broken, true);
  expect(readPreviewInfoPinned(broken)).toBe(true);
  savePreviewInfoPinned(store, false);
  expect(readPreviewInfoPinned(store)).toBe(false);
});

it("formats one field per line", () => {
  expect(
    formatFileInfoText([
      ["名称", "a.jpg"],
      ["ISO", "400"],
    ]),
  ).toBe("名称：a.jpg\nISO：400");
});
