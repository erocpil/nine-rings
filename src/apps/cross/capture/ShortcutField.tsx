import { useState, type KeyboardEvent } from "react";
import { invoke } from "@tauri-apps/api/core";

const presets = ["", "Alt+Shift+S", "Control+Alt+Shift+S", "Alt+Shift+F8"];

function describe(key: string, mac: boolean) {
  if (!key) return "不注册";
  return mac
    ? key
        .replace("Control+", "⌃")
        .replace("Alt+", "⌥")
        .replace("Shift+", "⇧")
        .replace("Super+", "⌘")
    : key.replace("Control+", "Ctrl+").replace("Super+", "Win+");
}

export function ShortcutField({
  shortcut,
  mac,
  report,
  onChange,
}: {
  shortcut: string;
  onChange: (key: string) => void;
  mac: boolean;
  report: (message: string) => void;
}) {
  const [recording, record] = useState(false);
  const [pending, wait] = useState(false);
  const change = async (key: string) => {
    record(false);
    wait(true);
    report("");
    try {
      await invoke("workbench_capture_shortcut", { key });
      onChange(key);
    } catch (error) {
      report("快捷键不可用 · " + String(error));
    } finally {
      wait(false);
    }
  };
  const capture = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording || event.key === "Tab") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      record(false);
      report("");
      return;
    }
    if (
      event.repeat ||
      event.nativeEvent.isComposing ||
      /^(Alt|Shift|Control|Meta)/.test(event.code)
    )
      return;
    const modifiers = [
      event.ctrlKey && "Control",
      event.altKey && "Alt",
      event.shiftKey && "Shift",
      event.metaKey && "Super",
    ].filter(Boolean);
    // Use physical key codes so Option-generated characters do not change the binding.
    if (
      modifiers.length < 2 ||
      !/^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2]))$/.test(event.code)
    ) {
      report("请按至少两个修饰键和一个字母、数字或 F1–F12。Esc 取消。");
      return;
    }
    void change(
      [...modifiers, event.code.replace(/^(Key|Digit)/, "")].join("+"),
    );
  };
  return (
    <div className="capture-shortcut">
      <label>
        全局快捷键
        <select
          aria-label="全局快捷键"
          value={shortcut}
          disabled={pending}
          onChange={(event) => void change(event.target.value)}
        >
          {(presets.includes(shortcut) ? presets : [...presets, shortcut]).map(
            (key) => (
              <option key={key} value={key}>
                {describe(key, mac)}
              </option>
            ),
          )}
        </select>
      </label>
      <button
        type="button"
        aria-label="录制截屏快捷键"
        aria-pressed={recording}
        disabled={pending}
        title="按下自定义组合键，Esc 取消"
        onBlur={() => {
          if (recording) {
            record(false);
            report("");
          }
        }}
        onKeyDown={capture}
        onClick={(event) => {
          event.currentTarget.focus();
          record(!recording);
          report(
            recording
              ? ""
              : "请按至少两个修饰键和一个字母、数字或 F1–F12。Esc 取消。",
          );
        }}
      >
        {recording ? "取消" : "录制"}
      </button>
    </div>
  );
}
