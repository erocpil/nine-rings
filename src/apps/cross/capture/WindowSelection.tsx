import { useEffect, useState } from "react";

const key = "cross:capture:frozenWindow";
const read = () => localStorage.getItem(key) !== "false";

// The toolbar and the Shift-click dialog can live in different WebViews.
export function useWindowSelection(mac: boolean) {
  const [freeze, setFreeze] = useState(read);
  useEffect(() => {
    if (!mac) return;
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setFreeze(read());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [mac]);

  const hint = freeze
    ? "未授权时点「共享此屏幕」，再单击窗口截取可见范围"
    : "未授权时点「共享此窗口」，只共享所选窗口";
  const option = mac && (
    <label title={hint + "。已有录屏权限时由系统直接选窗。"}>
      <input
        type="checkbox"
        checked={freeze}
        onChange={(event) => {
          const enabled = event.target.checked;
          localStorage.setItem(key, String(enabled));
          setFreeze(enabled);
        }}
      />
      冻结选窗
    </label>
  );
  return {
    mode: mac && freeze ? ("frozenWindow" as const) : ("window" as const),
    hint: mac ? hint : undefined,
    option,
  };
}
