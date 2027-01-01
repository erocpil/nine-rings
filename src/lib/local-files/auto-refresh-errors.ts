/** Shared policy for directory auto-refresh failures in Cross / shared file trees. */

export const AUTO_REFRESH_ERROR_PREFIX = "目录自动刷新失败：";

/** Attempts after the first failure (total tries = 1 + this). */
export const AUTO_REFRESH_TRANSIENT_RETRIES = 2;

export const AUTO_REFRESH_RETRY_DELAYS_MS = [150, 400] as const;

export function autoRefreshErrorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

export function isPermanentDirectoryListError(error: unknown): boolean {
  const text = autoRefreshErrorText(error);
  const name = error instanceof DOMException ? error.name : error instanceof Error ? error.name : "";
  if (
    name === "NotAllowedError" ||
    name === "NotFoundError" ||
    name === "SecurityError"
  ) {
    return true;
  }
  return /授权|权限|permission|denied|not\s*allowed|已撤销|revok|不存在|not\s*found|无此|无法打开|ENOENT|EACCES|EPERM|path.*(missing|invalid)|directory.*(missing|gone)/i.test(
    text,
  );
}

export function isTransientDirectoryListError(error: unknown): boolean {
  if (isPermanentDirectoryListError(error)) return false;
  const text = autoRefreshErrorText(error);
  const name = error instanceof Error ? error.name : "";
  if (name === "TimeoutError" || name === "AbortError") return true;
  return /timeout|timed\s*out|超时|忙|busy|EAGAIN|EBUSY|temporarily|暂时|try\s*again|不可用|unavailable|ipc|channel|连接/i.test(
    text,
  );
}

export function formatAutoRefreshFailure(error: unknown, permanent: boolean): string {
  const detail = autoRefreshErrorText(error);
  if (permanent) {
    if (/授权|权限|permission|denied|not\s*allowed|已撤销|revok|EACCES|EPERM|NotAllowedError|SecurityError/i.test(detail)) {
      return `${AUTO_REFRESH_ERROR_PREFIX}授权已失效或无法访问（${detail}）。请重新授权或关闭该目录标签。`;
    }
    if (/不存在|not\s*found|ENOENT|无此|无法打开|NotFoundError|missing|gone/i.test(detail)) {
      return `${AUTO_REFRESH_ERROR_PREFIX}目录已不存在或无法打开（${detail}）。请手动刷新或关闭标签。`;
    }
    return `${AUTO_REFRESH_ERROR_PREFIX}${detail}。请手动刷新或关闭标签。`;
  }
  return `${AUTO_REFRESH_ERROR_PREFIX}${detail}。可手动刷新。`;
}

export function clearMatchingAutoRefreshError(
  current: string,
  prefix = AUTO_REFRESH_ERROR_PREFIX,
): string {
  return current.startsWith(prefix) ? "" : current;
}
