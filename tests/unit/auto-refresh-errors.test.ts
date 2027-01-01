import { describe, expect, it } from "vitest";
import {
  AUTO_REFRESH_ERROR_PREFIX,
  clearMatchingAutoRefreshError,
  formatAutoRefreshFailure,
  isPermanentDirectoryListError,
  isTransientDirectoryListError,
} from "../../src/lib/local-files/auto-refresh-errors";

describe("auto-refresh-errors", () => {
  it("classifies authorization and missing paths as permanent", () => {
    expect(
      isPermanentDirectoryListError(
        new DOMException("denied", "NotAllowedError"),
      ),
    ).toBe(true);
    expect(isPermanentDirectoryListError(new Error("授权目录已撤销"))).toBe(
      true,
    );
    expect(
      isPermanentDirectoryListError(new Error("ENOENT: no such file")),
    ).toBe(true);
    expect(
      isPermanentDirectoryListError(new DOMException("gone", "NotFoundError")),
    ).toBe(true);
    expect(isTransientDirectoryListError(new Error("授权目录已撤销"))).toBe(
      false,
    );
  });

  it("classifies timeouts and busy failures as transient", () => {
    expect(isTransientDirectoryListError(new Error("list timed out"))).toBe(
      true,
    );
    expect(isTransientDirectoryListError(new Error("目录暂时不可用"))).toBe(
      true,
    );
    expect(
      isTransientDirectoryListError(
        new DOMException("Timeout", "TimeoutError"),
      ),
    ).toBe(true);
    expect(isPermanentDirectoryListError(new Error("list timed out"))).toBe(
      false,
    );
  });

  it("formats permanent failures with recovery guidance", () => {
    const auth = formatAutoRefreshFailure(new Error("权限被拒绝"), true);
    expect(auth.startsWith(AUTO_REFRESH_ERROR_PREFIX)).toBe(true);
    expect(auth).toContain("重新授权");
    const missing = formatAutoRefreshFailure(new Error("目录不存在"), true);
    expect(missing).toContain("关闭标签");
  });

  it("formats transient exhaustion with a manual refresh hint", () => {
    const text = formatAutoRefreshFailure(new Error("IPC busy"), false);
    expect(text).toBe(`${AUTO_REFRESH_ERROR_PREFIX}IPC busy。可手动刷新。`);
  });

  it("clears only matching auto-refresh banners", () => {
    expect(clearMatchingAutoRefreshError(`${AUTO_REFRESH_ERROR_PREFIX}x`)).toBe(
      "",
    );
    expect(clearMatchingAutoRefreshError("其它错误")).toBe("其它错误");
  });
});
