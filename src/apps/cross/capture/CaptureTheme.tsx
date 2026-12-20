import { useLayoutEffect, useState } from "react";
import { CaptureIcon } from "./CaptureIcon";

const choices = {
  system: "跟随系统",
  light: "浅色",
  dark: "深色",
} as const;
type Theme = keyof typeof choices;
const key = "cross:capture:theme";

// The capture page can also live in the file browser's WebView profile.
// Never use these overrides for an owner-provided appearance.
export function useCaptureTheme(independent: boolean) {
  const [theme, select] = useState<Theme>(() => {
    const value = independent && localStorage.getItem(key);
    return value === "light" || value === "dark" ? value : "system";
  });
  useLayoutEffect(() => {
    if (!independent) return;
    const root = document.documentElement;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      root.dataset.ccScheme =
        theme === "system" ? (media.matches ? "dark" : "light") : theme;
    };
    apply();
    if (theme === "system") media.addEventListener("change", apply);
    return () => {
      media.removeEventListener("change", apply);
      delete root.dataset.ccScheme;
    };
  }, [independent, theme]);

  if (!independent) return null;
  return (
    <div className="cc-appearance">
      <strong lang="en">
        <CaptureIcon name="shutter" />
        Cross Capture
      </strong>
      <div role="radiogroup" aria-label="截屏外观">
        {(Object.keys(choices) as Theme[]).map((option) => (
          <label key={option} data-active={option === theme}>
            <input
              type="radio"
              name="cc-appearance"
              value={option}
              checked={option === theme}
              onChange={() => {
                select(option);
                localStorage.setItem(key, option);
              }}
            />
            <CaptureIcon name={option} />
            {choices[option]}
          </label>
        ))}
      </div>
    </div>
  );
}
