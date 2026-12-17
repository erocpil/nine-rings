export interface BrowserMutation { kind: "refresh" | "move" | "trash"; rootId: string; node: string; targetRootId?: string; targetNode?: string }
export interface BrowserOperation {
  kind: "copy" | "move" | "rename" | "batch-rename" | "file" | "directory" | "trash";
  sync?: import("./directory-sync").SyncPlan;
  reviewed?: Readonly<Record<string, import("./browser-verified-transfer").TransferPlan>>;
  names?: Readonly<Record<string, string>>;
  pickedDirectory?: true;
  openAfterCreate?: true;
  inlineRename?: true;
  rootId: string;
  rootName: string;
  parent: string;
  nodes: string[];
  targetRootId: string;
  targetRootName: string;
  targetParent: string;
}
export interface TransferProgress {
  /** In-flight primary stream. Never included in processedBytes until verified. */
  currentBytes?: number; currentSize?: number;
  current: string; processedBytes: number; processedFiles: number; elapsedMs: number;
  phase: "copying" | "confirming" | "failed";
}
export interface BrowserProgress { completed: number; skipped: number; total: number; current: string; verification?: string; transfer?: TransferProgress }
export interface BrowserItemResult {
  node: string; targetName: string;
  createdNode?: string;
  status: "pending" | "checking" | "running" | "completed" | "skipped" | "failed" | "uncertain";
  error?: string;
  backupPath?: string;
  syncLabel?: string;
}
export interface BrowserConflictPaths { source?: { rootId: string; node: string }; target: { rootId: string; node: string } }
export interface ReplacementPaths { rootId: string; node: string; targetRootId: string; targetNode: string }
interface ReplacementRevision { identity: string; digest: string; size: number; modifiedMs: number; unixMode?: number }
export interface ReplacementReview { source: ReplacementRevision; target: ReplacementRevision }
export type ConflictDecision = { action: "skip"; all?: boolean } | { action: "keep-both"; all?: boolean } | { action: "stop" } | { action: "rename"; name: string } | { action: "replace"; expected: ReplacementReview };

export interface BrowserOperationLease { release(): void }
/** Every host must reconcile confirmed writes even after cancellation. Optional
 * view persistence may be best-effort inside the host, never the write itself. */
export interface BrowserOperationHost<Lease extends BrowserOperationLease> {
  assertActive(): void;
  assertPathClean(rootId: string, node: string, lease?: Lease): Promise<void>;
  /** A draft owned by the source may only travel via an open editor. */
  checkRenameSource?(rootId: string, node: string): Promise<"clean" | "editor">;
  lock(rootId: string, node: string): Lease;
  files: {
    transferReviewed?: import("./browser-verified-transfer").VerifiedTransferPort["copy"];
    transfer(rootId: string, node: string, targetRootId: string, parent: string, name: string, moving: boolean, onProgress?: (progress: TransferProgress) => void, signal?: AbortSignal): Promise<string>;
    replace?(paths: ReplacementPaths, expected: ReplacementReview, signal: AbortSignal): Promise<{ backupPath: string }>;
    /** Cross-grant relays must validate both grants at native publication. */
    relocateAcrossRoots?: boolean;
    relocateOpen?(rootId: string, node: string, parent: string, name: string, signal: AbortSignal, inlineRename?: true, targetRootId?: string): Promise<string>;
    move(rootId: string, node: string, parent: string, name: string): Promise<string>;
    trash(rootId: string, node: string): Promise<void>;
    create(rootId: string, parent: string, name: string, directory: boolean): Promise<string>;
  };
  reconcileMove(rootId: string, node: string, targetRootId: string, targetNode: string, rootName: string): Promise<void>;
  reconcileTrash(rootId: string, node: string): void | Promise<void>;
  notify(change: BrowserMutation): void;
}
export interface BrowserOperationResult extends BrowserProgress { cancelled: boolean }
export type BrowserOperationRunner = (
  operation: BrowserOperation, name: string, signal: AbortSignal,
  onProgress: (progress: BrowserProgress) => void,
  onConflict: (name: string, paths?: BrowserConflictPaths) => Promise<ConflictDecision>,
  onItem?: (result: BrowserItemResult) => void,
) => Promise<BrowserOperationResult>;

export function operationTarget(operation: BrowserOperation) {
  return [operation.targetRootName, operation.targetParent].filter(Boolean).join("/");
}
