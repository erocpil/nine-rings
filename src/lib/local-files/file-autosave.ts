/** No filesystem access here. The host owns the current text, version check
 * and confirmation of the write. Time is monotonic and scoped to one file. */
export type FileAutosaveMode = "off" | "delay" | "tab" | "blur";
export interface FileSavePreferences {
  autosave_mode: FileAutosaveMode;
  autosave_seconds: number;
  autosave_remote: boolean;
  automatic_drafts: boolean;
}

export function fileSavePreferences(value: Partial<FileSavePreferences>): FileSavePreferences {
  const mode = value.autosave_mode;
  const seconds = value.autosave_seconds;
  return {
    autosave_mode: mode === "delay" || mode === "tab" || mode === "blur" ? mode : "off",
    autosave_seconds: typeof seconds === "number" && Number.isInteger(seconds) && seconds >= 1 && seconds <= 60 ? seconds : 2,
    autosave_remote: value.autosave_remote === true,
    automatic_drafts: value.automatic_drafts !== false,
  };
}

export function fileAutosaveMode(settings: FileSavePreferences, remote: boolean, untitled: boolean, library: boolean) {
  return untitled || library || (remote && !settings.autosave_remote) ? "off" : settings.autosave_mode;
}

export class FileSaveSchedule {
  constructor(readonly identity: string) {}
  private first?: number;
  private latest = 0;
  private trigger?: "tab" | "blur";
  edited = false;

  /** A pending Markdown transaction may only change folding. Wait for
   * serialization to confirm a text edit before allowing a disk write. */
  input(textChanged: boolean, now = performance.now()) {
    this.first ??= now;
    this.latest = now;
    this.edited ||= textChanged;
  }

  request(event: "tab" | "blur") {
    if (this.first === undefined) return false;
    this.trigger = event;
    return true;
  }

  wait(mode: FileAutosaveMode, seconds: number, now = performance.now()): number | undefined {
    if (mode === "off" || this.first === undefined) return;
    if (mode !== "delay") return this.trigger === mode ? 0 : undefined;
    const delay = seconds * 1000;
    // Respect an explicitly chosen quiet period longer than 30 seconds.
    return Math.max(0, Math.min(this.latest + delay, this.first + Math.max(30_000, delay)) - now);
  }

  reset() {
    this.first = undefined;
    this.trigger = undefined;
    this.edited = false;
  }
}
