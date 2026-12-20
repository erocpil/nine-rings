import { subscribeNativeFileChanges } from "../../lib/local-files/file-watch";
import { invoke } from "@tauri-apps/api/core";
import type { LocalSourceHost } from "../../lib/local-files/source-host";
import type { BrowserDirectoryProvider } from "../../lib/local-files/browser-contract";
import type { LocalFileFingerprint, LocalFileSnapshot } from "../../lib/local-files/file-model";
import type { LocalDraftPosition } from "../../lib/local-files/recovery";

// An untitled buffer's baseline can be a restored draft. Clearing that draft
// is an edit, and matching a nonempty baseline still requires a first save.
export function hasUnsavedSource(untitled: boolean, text: string, baseline: string): boolean {
  return text !== baseline || (untitled && text.length > 0);
}

export interface BufferRecord {
  id: string; name: string; source: string; version: number; path: string | null;
  baseSource: string; baseRevision: string; createdAt: number; bom: boolean; lineEnding: LocalFileSnapshot["lineEnding"];
  position?: LocalDraftPosition;
}
type BufferBase = Pick<LocalFileSnapshot, "source" | "revision" | "bom" | "lineEnding">;
export interface BufferTarget { key: string; name: string }
export interface BufferSourceHost extends LocalSourceHost {
  writeNew?(target: BufferTarget, source: string, base: LocalFileSnapshot): Promise<LocalFileSnapshot>;
}
export interface BufferDocumentPort {
  create(): Promise<void>;
  discard(id: string): Promise<void>;
  read(id: string): Promise<BufferRecord>;
  checkpoint(id: string, version: number, source: string, base?: BufferBase, position?: LocalDraftPosition): Promise<BufferRecord>;
  snapshot(id: string): Promise<LocalFileSnapshot>;
  stat?(id: string): Promise<LocalFileFingerprint | null>;
  save(id: string, source: string, base: LocalFileSnapshot, target?: BufferTarget): Promise<{ record: BufferRecord; snapshot: LocalFileSnapshot } | null>;
}
export const bufferDocumentPort: BufferDocumentPort = {
  create: () => invoke("workbench_new_document"),
  discard: id => invoke("workbench_buffer_discard", { id }),
  read: id => invoke("workbench_buffer_read", { id }),
  checkpoint: (id, version, source, base, position) => invoke("workbench_buffer_checkpoint", { id, version, source, base, position }),
  snapshot: id => invoke("workbench_buffer_snapshot", { id }),
  stat: id => invoke("workbench_buffer_snapshot", { id, metadataOnly: true }),
  save: (id, source, base, target) => invoke("workbench_buffer_save", { id, source, target, revision: base.revision, bom: base.bom, lineEnding: base.lineEnding }),
};
export class BufferSaveCancelled extends Error {}
/** One ordered lane for autosave, explicit save and close. Recovery documents
 * are separate from disk-file drafts and never evicted to satisfy that quota. */
export function createBufferDocumentHost(initial: BufferRecord, source: LocalSourceHost, provider: BrowserDirectoryProvider,
  changed: (value: BufferRecord) => void, port: BufferDocumentPort = bufferDocumentPort) {
  let value = initial;
  let pending: Promise<unknown> = Promise.resolve();
  const lane = <T,>(operation: () => Promise<T>): Promise<T> => {
    const next = pending.catch(() => {}).then(operation);
    pending = next; return next;
  };
  const accept = (next: BufferRecord) => { value = next; changed(next); };
  const checkpoint = async (text: string, base?: BufferBase, position?: LocalDraftPosition) => {
    const nextBase = value.path && base && base.revision !== value.baseRevision ? base : undefined;
    const moved = position && (
      position.rendered !== value.position?.rendered || position.from !== value.position?.from
      || position.to !== value.position?.to || position.top !== value.position?.top || position.left !== value.position?.left
    );
    if (text !== value.source || nextBase || moved) accept(await port.checkpoint(value.id, value.version, text, nextBase, position));
  };
  const write = (text: string, base: LocalFileSnapshot, target?: BufferTarget) => lane(async () => {
    if (target && value.path) throw new Error("此文档已选定保存位置，请重新核对。");
    await checkpoint(text, base);
    const result = target ? await port.save(value.id, text, base, target) : await port.save(value.id, text, base);
    if (!result) throw new BufferSaveCancelled();
    accept(result.record); return result.snapshot;
  });
  const stat = port.stat;
  const host: BufferSourceHost = {
    assertActive: source.assertActive,
    stat: stat ? () => lane(async () => value.path ? stat(value.id) : null) : undefined,
    read: () => lane(() => port.snapshot(value.id)),
    watch: (_root, _node, signal, notify) => value.path
      ? subscribeNativeFileChanges(signal, notify, watchId => invoke("workbench_buffer_watch", { id: value.id, watchId }),
        watchId => invoke("local_files_unwatch", { watchId }))
      : Promise.resolve(false),
    canSaveOriginal: () => true,
    saveCopy: source.saveCopy,
    write: (_root, _node, text, base) => write(text, base),
    writeNew: (target, text, base) => write(text, base, target),
    drafts: {
      list: async () => [],
      read: () => lane(async () => value.path && value.source !== value.baseSource
        ? { identity: `workbench-buffer:${value.id}`, source: value.source, baseSource: value.baseSource, baseRevision: value.baseRevision,
          bom: value.bom, lineEnding: value.lineEnding, savedAt: Date.now(), position: value.position } : null),
      write: draft => lane(() => checkpoint(draft.source, { source: draft.baseSource, revision: draft.baseRevision, bom: draft.bom, lineEnding: draft.lineEnding }, draft.position)),
      // Clearing a disk draft must not delete the persistent document itself.
      remove: () => lane(async () => { if (value.path) await checkpoint(value.baseSource); }),
    },
  };
  return { host, provider: { ...provider, details: async () => ({ path: value.path ?? undefined, size: new TextEncoder().encode(value.source).byteLength, modifiedMs: 0, readonly: false }) },
    settled: () => pending };
}

export const reopenBufferDocuments = () => invoke<number>("workbench_reopen_drafts");
