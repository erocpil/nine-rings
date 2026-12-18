// Only visual preferences travel with the capture session. No storage namespace,
// filename, arbitrary selector or user-supplied CSS crosses this boundary.
const colors = [
  "bg",
  "surface",
  "text",
  "text-secondary",
  "border",
  "accent",
  "hover-bg",
  "active-bg",
  "danger",
] as const;
export type CaptureAppearance = Partial<
  Record<
    (typeof colors)[number] | "scheme" | "font" | "size" | "radius",
    string
  >
>;

export function captureAppearance(): CaptureAppearance {
  const root = getComputedStyle(document.documentElement);
  const read = (name: string) => root.getPropertyValue("--" + name).trim();
  const result: CaptureAppearance = {
    scheme: root.colorScheme,
    font: read("workbench-ui-font"),
    size: read("workbench-ui-font-size"),
    radius: read("ui-radius-medium"),
  };
  for (const name of colors) result[name] = read(name);
  return result;
}

export function applyCaptureAppearance(snapshot?: CaptureAppearance) {
  const root = document.documentElement;
  root.dataset.crossCapture = "";
  if (!snapshot) return;
  for (const key of colors) {
    const value = snapshot[key];
    if (value && CSS.supports("color", value))
      root.style.setProperty("--" + key, value);
  }
  if (snapshot.scheme === "light" || snapshot.scheme === "dark")
    root.style.colorScheme = snapshot.scheme;
  if (snapshot.font && CSS.supports("font-family", snapshot.font))
    root.style.setProperty("--workbench-ui-font", snapshot.font);
  if (snapshot.size && /^(1[2-9]|20)px$/.test(snapshot.size))
    root.style.setProperty("--workbench-ui-font-size", snapshot.size);
  if (snapshot.radius && /^[3-8]px$/.test(snapshot.radius))
    root.style.setProperty("--ui-radius-medium", snapshot.radius);
}
