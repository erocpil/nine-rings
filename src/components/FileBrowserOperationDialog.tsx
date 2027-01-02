import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDialogFocus } from "../hooks/useDialogFocus";
import { operationTarget, type BrowserOperation } from "../lib/local-files/browser-operation-contract";
import { browserOperationTitles } from "../lib/local-files/browser-queue-core";
import { ToolbarIcon } from "./ToolbarIcon";
import { defaultBrowserRenameRules } from "../lib/local-files/browser-rename";
import type { BrowserWorkspaceHost } from "../lib/local-files/browser-workspace-contract";
import { FileBrowserRenameFields } from "./FileBrowserRenameFields";
import { useFileBrowserRenamePreview } from "./useFileBrowserRenamePreview";

/** Review only: the activation-owned queue owns confirmed disk operations. */
export function FileBrowserOperationDialog({ operation, workspace, onConfirm, onClose, requireClosed = false, trashNotice, allowOpenAfterCreate = false, displayPath }: { operation: BrowserOperation; workspace: Pick<BrowserWorkspaceHost, "provider" | "settings">; onConfirm: (operation: BrowserOperation, name: string) => void; onClose: () => void; requireClosed?: boolean; trashNotice?: string; allowOpenAfterCreate?: boolean; displayPath?: BrowserWorkspaceHost["displayPath"] }) {
  const nameId = useId();
  const dialog = useRef<HTMLDialogElement>(null), first = useRef<HTMLInputElement>(null), close = useRef<HTMLButtonElement>(null);
  const submitted = useRef(false);
  const [name, setName] = useState(operation.kind === "file" ? "未命名.txt" : operation.kind === "directory" ? "新建文件夹" : operation.nodes[0]?.split("/").pop() ?? "");
  const [error, setError] = useState("");
  const [openAfterCreate, setOpenAfterCreate] = useState(false);
  const [paths, setPaths] = useState<{ operation: BrowserOperation; source?: string; target?: string }>();
  const transfer = operation.kind === "copy" || operation.kind === "move";
  useEffect(() => {
    if (!transfer || !displayPath) return;
    let live = true;
    void Promise.all([
      displayPath(operation.rootId, operation.parent).catch(() => undefined),
      displayPath(operation.targetRootId, operation.targetParent).catch(() => undefined),
    ]).then(([source, target]) => { if (live) setPaths({ operation, source, target }); });
    return () => { live = false; };
  }, [displayPath, operation, transfer]);
  const resolved = paths?.operation === operation ? paths : undefined;
  const [rules, setRules] = useState(defaultBrowserRenameRules);
  const preview = useFileBrowserRenamePreview(operation, rules, workspace.provider);
  const batch = operation.kind === "batch-rename";
  const changed = preview.rows.filter(item => item.changed);
  const batchBlocked = batch && (preview.pending || preview.checking || !!preview.error || preview.rows.some(item => item.error) || !changed.length);
  const title = browserOperationTitles[operation.kind];
  const needsName = ["file", "directory", "rename"].includes(operation.kind);
  useLayoutEffect(() => { const element = dialog.current!; element.showModal(); return () => element.close(); }, []);
  useDialogFocus(dialog, true, needsName ? first : close, undefined, true);
  const run = () => {
    if (submitted.current || batchBlocked) return;
    submitted.current = true;
    try {
      onConfirm(batch ? { ...operation, nodes: changed.map(item => item.node), names: Object.fromEntries(changed.map(item => [item.node, item.next])) }
        : operation.kind === "file" && allowOpenAfterCreate && openAfterCreate ? { ...operation, openAfterCreate: true } : operation, name);
    } catch (cause) { submitted.current = false; setError(String(cause)); }
  };
  return createPortal(<dialog ref={dialog} className="plugin-parameter-dialog local-file-operation-dialog file-browser-operation-dialog" aria-label={title} onCancel={event => { event.preventDefault(); onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); run(); }}>
      <header><strong>{title}</strong><button ref={close} type="button" className="btn-icon" aria-label="关闭文件操作" onClick={onClose}><ToolbarIcon name="close" /></button></header>
      <div className="file-browser-operation-fields">
        <span>来源：</span>
        <span className="local-operation-path">{resolved?.source ?? [operation.rootName, operation.parent].filter(Boolean).join("/")}</span>
        {operation.nodes.length > 0 && <p className="local-operation-path">选中 {operation.nodes.length} 项：{operation.nodes.slice(0, 8).map(node => node.split("/").pop()).join("、")}{operation.nodes.length > 8 ? "…" : ""}</p>}
        {transfer && <>
          <span>目标：</span>
          <span className="local-operation-path">{resolved?.target ?? operationTarget(operation)}</span>
        </>}
        {needsName && <>
          <label htmlFor={nameId}>名称<span aria-hidden="true">：</span></label>
          <input id={nameId} ref={first} type="text" value={name} maxLength={255} required onChange={event => setName(event.target.value)} />
        </>}
        {operation.kind === "file" && allowOpenAfterCreate && <label className="file-browser-open-after-create">
          <input type="checkbox" checked={openAfterCreate} onChange={event => setOpenAfterCreate(event.target.checked)} />
          <span>创建后在内置编辑器中打开</span>
        </label>}
      </div>
      {batch && <FileBrowserRenameFields rules={rules} onChange={setRules} settings={workspace.settings} {...preview} />}
      <p>{operation.kind === "trash" ? "移入系统回收站，不永久删除。" : "同名目标不会被覆盖；冲突时可跳过或改名。"}{trashNotice && operation.kind === "trash" ? trashNotice : requireClosed && (operation.kind === "rename" || operation.kind === "trash") ? "请先保存并关闭相关编辑标签，目录操作也会核对其子项。" : "未保存编辑须先处理。"}</p>
      <p>确认后加入串行队列；执行时重新检查授权、来源和未保存编辑。目录包含全部子项和隐藏项，整个目录计为一项。</p>
      {operation.kind === "move" && <p>同磁盘直接移动；跨磁盘先复制并校验，成功后将来源移入系统回收站。大文件校验可能较久；收尾失败时会保留目标并要求核对。</p>}
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" onClick={onClose}>取消</button><button type="submit" disabled={batchBlocked || (needsName && (!name.trim() || (operation.kind === "rename" && name.trim() === operation.nodes[0]?.split("/").pop())))}>确认</button></footer>
    </form>
  </dialog>, document.body);
}
