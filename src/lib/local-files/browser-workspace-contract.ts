import type { FileNode, FileRoot } from "./file-model";
import type { BrowserDirectoryProvider } from "./browser-contract";
import type { BrowserMutation, ReplacementPaths, ReplacementReview } from "./browser-operation-contract";
import type { BrowserOperationQueueCore } from "./browser-queue-core";
import type { searchLocalFiles } from "./search";

export interface BrowserSettingsStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
/** Trusted application composition, never an installed plugin permission grant. */
export interface BrowserWorkspaceHost {
  readonly verifiedTransfers?: import("./directory-sync").DirectorySyncPort;
  readonly fileClipboard?: import("./browser-file-clipboard").BrowserFileClipboard;
  /** Optional multi-session editor capability; hosts without it retain single-file opening. */
  openInNewEditor?(rootId: string, node: FileNode): Promise<void>;
  openEditors?(files: readonly import("./browser-contract").BrowserFileOpen[]): Promise<void>;
  readonly provider: BrowserDirectoryProvider;
  readonly queue: BrowserOperationQueueCore;
  readonly settings: BrowserSettingsStore;
  readonly showQueueHistory: boolean;
  readonly presentation?: "compact";
  readonly viewMenu?: import("./browser-view-menu").BrowserViewMenuPort;
  shortcutReservations?(): readonly import("./browser-shortcuts").ShortcutReservation[];
  assertActive(): void;
  roots(): Promise<FileRoot[]>;
  choose(): Promise<FileRoot | null>;
  revokeRoot?(rootId: string): Promise<void>;
  addFiles(files: readonly File[]): FileRoot | null;
  displayPath(rootId: string, node: string): Promise<string>;
  readonly externalOpen?: { open(rootId: string, node: string, chooseApplication: boolean): Promise<boolean> };
  systemProperties?(rootId: string, node: string): Promise<boolean>;
  readonly zipArchive?: {
    read(rootId: string, node: string, signal: AbortSignal): Promise<Blob>;
    save(name: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean>;
  };
  readonly absolutePaths: boolean;
  /** Every grant ends with the page, so saved tabs cannot be reopened. */
  readonly sessionRoots?: boolean;
  /** Enables `~` in path inputs for local roots. */
  homeDirectory?(): Promise<string>;
  supportsDirectoryPicker(): boolean;
  supportsDirectoryChanges(rootId: string): boolean;
  canWrite(rootId: string): boolean;
  canTransfer(): boolean;
  previewReplacement?(paths: ReplacementPaths): Promise<ReplacementReview>;
  canTrash(): boolean;
  subscribeMutations(listener: (change: BrowserMutation) => void): () => void;
  search: typeof searchLocalFiles;
}
