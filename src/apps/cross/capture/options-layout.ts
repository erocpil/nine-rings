export type CaptureToolbarPhase = "bar" | "measuring" | "options" | "closing";

export function captureOptionsMounted(phase: CaptureToolbarPhase) {
  return phase === "measuring" || phase === "options" || phase === "closing";
}

export function captureOptionsInFlow(phase: CaptureToolbarPhase) {
  return phase === "options" || phase === "closing";
}

export function captureOptionsMeasuring(phase: CaptureToolbarPhase) {
  return phase === "measuring";
}

export function captureToolbarBusy(phase: CaptureToolbarPhase) {
  return phase === "measuring" || phase === "closing";
}

export function captureToolbarShowsOptions(phase: CaptureToolbarPhase) {
  return phase !== "bar";
}

export function captureOptionsHeightChanged(previous: number, next: number) {
  return previous > 0 && next !== previous;
}
