export const directoryPermissionDenied = (cause: unknown) =>
  /operation not permitted|permission denied|access is denied|\b(?:EPERM|EACCES)\b/i.test(String(cause));

export const directoryReadError = (cause: unknown) => directoryPermissionDenied(cause)
  ? "无法读取目录。请检查该目录的访问权限后重试。"
  : String(cause);
