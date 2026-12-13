import { useEffect, useState } from "react";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { isLocalFileReadOnly } from "../../lib/local-files/access";
import type { BrowserOperation } from "../../lib/local-files/browser-operation-contract";
import type { BrowserWorkspaceHost } from "../../lib/local-files/browser-workspace-contract";
import type { FilePage, FileRoot } from "../../lib/local-files/file-model";
import { localFileService } from "../../lib/local-files/service";

const listing = { sort: "name", showHidden: true, query: "" } as const;

export function EditorTreeMoveDialog({ operation, roots: initialRoots, workspace, onConfirm, onClose }: {
  operation: BrowserOperation;
  roots: readonly FileRoot[];
  workspace: Pick<BrowserWorkspaceHost, "choose" | "displayPath">;
  onConfirm(operation: BrowserOperation, name: string): void;
  onClose(): void;
}) {
  const [roots, setRoots] = useState(initialRoots);
  const [rootId, setRootId] = useState(operation.rootId);
  const [node, setNode] = useState(operation.parent);
  const [loaded, setLoaded] = useState<{ rootId: string; node: string; path: string; page: FilePage }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const root = roots.find(item => item.id === rootId);
  const location = loaded?.rootId === rootId && loaded.node === node ? loaded : undefined;
  const page = location?.page;
  const path = location?.path;
  const parts = node ? node.split("/") : [];
  const here = rootId === operation.rootId && node === operation.parent;
  const locked = isLocalFileReadOnly(rootId, node);

  useEffect(() => {
    let live = true;
    setError(""); setLoaded(undefined);
    void Promise.all([localFileService.list(rootId, node, 0, listing), workspace.displayPath(rootId, node)])
      .then(([page, path]) => { if (live) setLoaded({ rootId, node, path, page }); })
      .catch(cause => { if (live) setError(String(cause)); });
    return () => { live = false; };
  }, [rootId, node, workspace]);

  const loadMore = async () => {
    if (!location || page?.next == null) return;
    setBusy(true);
    try {
      const next = await localFileService.list(rootId, node, page.next, listing);
      setLoaded(current => current === location ? { ...current, page: { ...next, nodes: [...page.nodes, ...next.nodes] } } : current);
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  };
  const authorize = async () => {
    setBusy(true);
    try {
      const added = await workspace.choose();
      if (added) {
        setRoots(current => current.some(item => item.id === added.id) ? current : [...current, added]);
        setRootId(added.id);
        setNode("");
      }
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  };
  return <WorkspaceDialog title="移动到目录" onClose={() => { if (!busy) onClose(); }} dismissOnBackdrop={false}>
    <section className="workbench-tree-move">
      <p>移动 {operation.nodes[0]?.split("/").pop()}</p>
      <div className="workbench-tree-move-roots">
        <label>授权目录<select value={rootId} disabled={busy} onChange={event => { setRootId(event.target.value); setNode(""); }}>
          {roots.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <button type="button" disabled={busy} onClick={() => void authorize()}>添加授权目录</button>
      </div>
      <nav className="file-browser-breadcrumb" aria-label="目标目录路径">
        <button type="button" disabled={busy} onClick={() => setNode("")}>{root?.name}</button>
        {parts.map((part, index) => <button type="button" key={index} disabled={busy} onClick={() => setNode(parts.slice(0, index + 1).join("/"))}>{part}</button>)}
      </nav>
      {path && <p className="local-operation-path" aria-label="完整目标目录">{path}</p>}
      <ul aria-label="可选目标子目录">
        {node && <li><button type="button" disabled={busy} onClick={() => setNode(parts.slice(0, -1).join("/"))}>上一级</button></li>}
        {page?.nodes.filter(item => item.directory && !item.link).map(item => <li key={item.id}>
          <button type="button" disabled={busy} onClick={() => setNode(item.id)}>{item.name}</button>
        </li>)}
        {page?.next != null && <li><button type="button" disabled={busy} onClick={() => void loadMore()}>加载更多</button></li>}
      </ul>
      {!page && !error && <p role="status">正在读取目录…</p>}
      {error && <p role="alert">{error}</p>}
      {locked && <p role="status">当前目录为只读。</p>}
      <p>同名项目会进入冲突处理。移动前请保存并关闭相关编辑标签。</p>
      <footer>
        <button type="button" disabled={busy} onClick={onClose}>取消</button>
        <button type="button" disabled={busy || !page || !path || !root || here || locked} onClick={() => {
          if (!root) return;
          try {
            onConfirm({ ...operation, pickedDirectory: true, targetRootId: rootId, targetRootName: root.name, targetParent: node }, "");
          } catch (cause) { setError(String(cause)); }
        }}>移动到此目录</button>
      </footer>
    </section>
  </WorkspaceDialog>;
}
