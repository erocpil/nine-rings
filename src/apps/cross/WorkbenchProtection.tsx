import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { ToolbarIcon } from "../../components/ToolbarIcon";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import type { LocalFileDraft } from "../../lib/local-files/recovery";
import { exportLocalSource } from "../../lib/local-files/source-download";
import { reopenBufferDocuments } from "./buffer-documents";
import type { createWorkbenchHost } from "./host";
import type { BlockedPath, WorkbenchDraftBlock } from "./operations";

type Host = ReturnType<typeof createWorkbenchHost>;
interface Tab { name: string; token: string; window: string }
type Match = Tab & { path: BlockedPath };

function Occupants({ host }: { host: Host }) {
  const [matches, setMatches] = useState<Match[]>([]);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => host.workspace.subscribeMutations(change => {
    setMatches(previous => previous.filter(({ path }) =>
      !(path.rootId === change.rootId && path.node === change.node)
        && !(path.rootId === change.targetRootId && path.node === change.targetNode)));
  }), [host]);
  useEffect(() => {
    let live = true;
    const stop = host.operations.subscribeBlockedPaths(paths => {
      const serial = ++generation.current;
      setMatches([]); setError(""); setBusy(false);
      void Promise.all(paths.map(async path => {
        // A target may not exist yet. Never hide a valid source diagnostic.
        try {
          const tabs = await invoke<Tab[]>("workbench_editor_occupants", { ...path });
          return tabs.map(tab => ({ ...tab, path }));
        } catch { return []; }
      })).then(groups => {
        if (live && serial === generation.current) setMatches([...new Map(groups.flat().map(item => [item.token, item])).values()]);
      });
    });
    return () => { live = false; stop(); };
  }, [host]);
  const close = () => { generation.current++; setMatches([]); setError(""); };
  const locate = async ({ token, path }: Match) => {
    const serial = generation.current;
    setBusy(true);
    try {
      await invoke("workbench_editor_occupants", { ...path, focus: token });
      if (serial === generation.current) close();
    } catch (cause) {
      if (serial === generation.current) { setError(String(cause)); setBusy(false); }
    }
  };
  if (!matches.length) return null;
  return <div className="workbench-draft-block" aria-label="占用文件的编辑标签" role="group">
    <span role="status">{error || (matches.length > 1 ? `${matches.length} 个编辑标签占用此路径` : "编辑标签占用此路径")}</span>
    {matches.map(match => <button key={match.token} type="button" disabled={busy} title={match.name}
      onClick={() => void locate(match)}>定位 {match.window} · {match.name}</button>)}
    <button type="button" className="btn-icon" aria-label="关闭编辑标签占用提示" onClick={close}><ToolbarIcon name="close" /></button>
  </div>;
}

/** Both hosts share recovery actions. The editor loads the list only on demand,
 * avoiding a second IndexedDB read of every document on each autosave. */
export function useWorkbenchProtection(host: Host, role: "browser" | "editor" | undefined) {
  const [draftToDelete, setDraftToDelete] = useState<LocalFileDraft>();
  const [drafts, setDrafts] = useState<LocalFileDraft[]>([]);
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [error, setError] = useState("");
  const [blocked, setBlocked] = useState<WorkbenchDraftBlock>();
  const [focused, setFocused] = useState<WorkbenchDraftBlock>();
  const visible = focused ? drafts.filter(draft => draft.identity === focused.identity) : drafts;
  const openDrafts = (draft?: WorkbenchDraftBlock) => {
    setFocused(draft); setDraftToDelete(undefined); setDraftsOpen(true); setError("");
  };
  const close = () => { setDraftsOpen(false); setFocused(undefined); setDraftToDelete(undefined); setError(""); };
  const watching = role !== "editor" || Boolean(blocked || draftsOpen);
  useEffect(() => {
    let live = true, generation = 0;
    const refresh = () => {
      const revision = ++generation;
      void host.source.drafts.list().then(values => {
        if (!live || revision !== generation) return;
        setDrafts(values);
        setBlocked(previous => previous && values.some(draft => draft.identity === previous.identity) ? previous : undefined);
      }).catch(cause => { if (live && revision === generation) setError(`恢复草稿不可用：${String(cause)}`); });
    };
    const storage = (event: StorageEvent) => { if (event.key === "cross:drafts-revision" || event.key === null) refresh(); };
    if (watching) {
      refresh();
      window.addEventListener("cross:drafts", refresh);
      window.addEventListener("storage", storage);
    } else setDrafts([]);
    const unsubscribe = host.operations.subscribeDraftBlocks(block => { setBlocked(block); if (watching) refresh(); });
    return () => { live = false; unsubscribe(); window.removeEventListener("cross:drafts", refresh); window.removeEventListener("storage", storage); };
  }, [host, watching]);
  const remove = async (draft: LocalFileDraft) => {
    setDraftToDelete(undefined);
    try { await host.removeReviewedDraft(draft); setError(""); }
    catch (cause) { setError(String(cause)); }
  };
  const surfaces = <>
    <Occupants host={host} />
    {!draftsOpen && error && <footer role="alert">{error}</footer>}
    {blocked && <div className="workbench-draft-block">
      <span role="status">{blocked.unresolved ? "无法核验草稿所属路径" : "恢复草稿阻止文件操作"} · {blocked.path}</span>
      <button type="button" onClick={() => openDrafts(blocked)}>处理受阻草稿</button>
      <button type="button" className="btn-icon" aria-label="关闭草稿占用提示" onClick={() => setBlocked(undefined)}><ToolbarIcon name="close" /></button>
    </div>}
    {draftsOpen && <WorkspaceDialog title="恢复草稿" onClose={close}>
      {error && <p role="alert">{error}</p>}
      {role === "browser" && <p><button type="button" onClick={() => { void reopenBufferDocuments().then(count => {
        if (count) close(); else setError("没有已关闭的编辑草稿；仍打开的文件会在启动时恢复。");
      }).catch(cause => setError(String(cause))); }}>恢复已关闭的编辑草稿</button> 主动关闭的未命名内容不会自动重新打开，可在这里恢复后保存或删除。</p>}
      <p>草稿独立保存在本机。重新授权会生成新的目录身份，请下载草稿，再核对路径后手动恢复。最多保留 5 份草稿，满额时请先下载并处理旧草稿。</p>
      {focused && <button type="button" onClick={() => openDrafts()}>查看全部草稿</button>}
      {!visible.length && <p>{focused ? "此草稿已处理。" : "没有未保存草稿。"}</p>}
      {visible.map(draft => <article key={draft.identity}>
        <strong>{focused?.path ?? draft.identity.slice(draft.identity.indexOf(":") + 1)}</strong>
        <time>{new Date(draft.savedAt).toLocaleString()}</time>
        <button type="button" onClick={() => { void exportLocalSource(draft.identity.split("/").pop()!.split(":").pop()!, draft.source, draft, host.source.saveCopy).catch(cause => setError(String(cause))); }}>下载草稿</button>
        <button type="button" onClick={() => { setError(""); setDraftToDelete(draft); }}>删除草稿</button>
        {draftToDelete?.identity === draft.identity && <div>
          <p>确认删除这份恢复草稿？请先核对或下载其内容。</p>
          <button type="button" onClick={() => void remove(draftToDelete)}>确认删除草稿</button>
          <button type="button" onClick={() => setDraftToDelete(undefined)}>取消</button>
        </div>}
        <pre>{draft.source.slice(0, 2000)}{draft.source.length > 2000 ? "…" : ""}</pre>
      </article>)}
    </WorkspaceDialog>}
  </>;
  return { surfaces, count: drafts.length, openDrafts };
}
