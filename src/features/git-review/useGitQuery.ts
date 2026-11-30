import { useEffect, useState } from "react";

export function useGitQuery<T>(load: (() => Promise<T>) | null, revision: number | string = 0) {
  const [result, setResult] = useState<{ load: () => Promise<T>; revision: number | string; value?: T; error?: string }>();
  useEffect(() => {
    if (!load) return;
    let live = true;
    void load().then(
      value => { if (live) setResult({ load, revision, value }); },
      error => { if (live) setResult({ load, revision, error: String(error) }); },
    );
    return () => { live = false; };
  }, [load, revision]);
  return result?.load === load && result.revision === revision ? result : undefined;
}
