import { useEffect, useState } from "react";

type QueryResult<T> = { load: () => Promise<T>; revision: number | string; value?: T; error?: string; refreshing?: true };

export function useGitQuery<T>(load: (() => Promise<T>) | null, revision: number | string = 0, keepValue = false) {
  const [result, setResult] = useState<QueryResult<T>>();
  useEffect(() => {
    if (!load) return;
    let live = true;
    void load().then(
      value => { if (live) setResult({ load, revision, value }); },
      error => { if (live) setResult({ load, revision, error: String(error) }); },
    );
    return () => { live = false; };
  }, [load, revision]);
  if (result?.load !== load) return undefined;
  if (result.revision === revision) return result;
  // Reuse only a value from the same query. A new location, scope or anchor
  // must wait for its own result before presenting actionable rows.
  return keepValue && result.value !== undefined ? { ...result, refreshing: true as const } : undefined;
}
