import type { LocalFileSnapshot } from "../../../lib/local-files/file-model";
import type { LocalSourceHost } from "../../../lib/local-files/source-host";
import { LIBRARY_ROOT, libraryDocumentPort, type LibraryChange, type LibraryDocument, type LibraryDocumentPort } from "./port";

const snapshot = (record: LibraryDocument): LocalFileSnapshot => ({
  source: record.source, revision: String(record.revision), size: new TextEncoder().encode(record.source).length,
  modifiedMs: record.modifiedMs, bom: false, lineEnding: "lf",
});

/** One ordered lane per library tab. The native record owns both the Markdown
 * and its draft. A stale receipt cannot make a later operation bypass CAS. */
export function createLibrarySource(id: string, parent: Pick<LocalSourceHost, "assertActive" | "saveCopy">,
  port: LibraryDocumentPort = libraryDocumentPort): LocalSourceHost {
  const identity = `${LIBRARY_ROOT}:${id}`;
  let pending: Promise<unknown> = Promise.resolve();
  let record: LibraryDocument | undefined;
  const lane = <T,>(key: string, run: (value: LibraryDocument) => Promise<T>): Promise<T> => {
    const next = pending.catch(() => {}).then(async () => {
      if (key !== identity) throw new Error("文档库标签已变化。");
      parent.assertActive();
      record ??= await port.read(id);
      return run(record);
    });
    pending = next;
    return next;
  };
  const update = async (current: LibraryDocument, change: LibraryChange) => {
    const stamp = await port.write(id, current.version, change);
    const source = change.kind === "save" ? change.source : current.source;
    const draft = change.kind === "checkpoint" && change.source !== source ? change.source : null;
    record = { ...stamp, source, draft };
    return record;
  };
  const check = (current: LibraryDocument, revision: string, source: string) => {
    if (String(current.revision) !== revision || current.source !== source)
      throw new Error("文档已保存新版本，请核对当前编辑。");
  };
  return {
    assertActive: parent.assertActive,
    canSaveOriginal: root => root === LIBRARY_ROOT,
    read: (root, node) => lane(`${root}:${node}`, async value => snapshot(value)),
    write: (root, node, source, base) => lane(`${root}:${node}`, async value => {
      check(value, base.revision, base.source);
      // A failed publish still leaves the latest confirmed recovery copy.
      const staged = source !== value.draft && source !== value.source
        ? await update(value, { kind: "checkpoint", source }) : value;
      return snapshot(await update(staged, { kind: "save", source }));
    }),
    saveCopy: (name, text, format) => {
      const title = name.replace(/[\\/:*?"<>|]/g, "_");
      return parent.saveCopy(/\.md$/i.test(title) ? title : title + ".md", text, format);
    },
    drafts: {
      list: async () => [],
      read: key => lane(key, async value => value.draft === null ? null : {
        identity, source: value.draft, baseSource: value.source, baseRevision: String(value.revision),
        bom: false, lineEnding: "lf", savedAt: value.modifiedMs,
      }),
      write: draft => lane(draft.identity, async value => {
        check(value, draft.baseRevision, draft.baseSource);
        if (draft.source === (value.draft ?? value.source)) return;
        await update(value, { kind: "checkpoint", source: draft.source });
      }),
      remove: key => lane(key, async value => {
        if (value.draft !== null) await update(value, { kind: "discardDraft" });
      }),
    },
  };
}
