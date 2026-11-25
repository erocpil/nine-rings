import type { LocalFileFingerprint, LocalFileSnapshot, SaveAsResult } from "./file-model";
import type { LocalDraftStore } from "./recovery";

/** File-content capability only. Directory mutations remain a separate port. */
export interface LocalSourceHost {
  assertActive(): void;
  read(rootId: string, node: string): Promise<LocalFileSnapshot>;
  watch?(rootId: string, node: string, signal: AbortSignal, notify: (reset: boolean) => void): Promise<boolean>;
  /** Null denotes a static browser snapshot. Path-bound buffers may omit stat. */
  stat?(rootId: string, node: string): Promise<LocalFileFingerprint | null>;
  write(rootId: string, node: string, source: string, base: LocalFileSnapshot): Promise<LocalFileSnapshot>;
  saveCopy(name: string, source: string, base: Pick<LocalFileSnapshot, "bom" | "lineEnding"> | null): Promise<SaveAsResult>;
  canSaveOriginal(rootId: string): boolean;
  drafts: LocalDraftStore;
}
