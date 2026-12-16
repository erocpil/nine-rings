// In headless Firefox on macOS a layout pass can synthesize a pointerout
// to null even while the button still occupies the last mouse coordinates.
// Keep actual Playwright pointer movement and the application's delay intact.
export const stationaryHover = process.platform === "darwin"
  ? { launchOptions: { firefoxUserPrefs: { "layout.reflow.synthMouseMove": false } } }
  : {};
