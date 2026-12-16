import type { FileDecodeMode, LocalFileFormat, LocalFileFingerprint, LocalFileSnapshot, SaveAsResult } from "./file-model";
import type { LocalDraftStore } from "./recovery";

/** File-content capability only. Directory mutations remain a separate port. */
export interface LocalSourceHost {
  assertActive(): void;
  canChooseEncoding?(rootId: string): boolean;
  read(rootId: string, node: string, encoding?: FileDecodeMode): Promise<LocalFileSnapshot>;
  watch?(rootId: string, node: string, signal: AbortSignal, notify: (reset: boolean) => void): Promise<boolean>;
  /** Null denotes a static browser snapshot. Path-bound buffers may omit stat. */
  stat?(rootId: string, node: string): Promise<LocalFileFingerprint | null>;
  write(rootId: string, node: string, source: string, base: LocalFileSnapshot): Promise<LocalFileSnapshot>;
  saveCopy(name: string, source: string, base: LocalFileFormat | null): Promise<SaveAsResult>;
  canSaveOriginal(rootId: string): boolean;
  drafts: LocalDraftStore;
}
