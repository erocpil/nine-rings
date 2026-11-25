import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { DiskChange, DiskChanges } from "../lib/local-files/disk-changes";
import { useDiskChanges } from "../hooks/useDiskChange";
import { useTransientMessage } from "../hooks/useTransientMessage";
import { TextDiffView } from "./TextDiffView";
import { WorkspaceDialog } from "./WorkspaceDialog";
import { ToolbarIcon } from "./ToolbarIcon";
import "../styles/disk-changes.css";

export function DiskChangeNotice({ store, active = true, activeId, target, statusTarget, activeFileOnly = false, reopenRequest = 0 }: {
  store: DiskChanges; active?: boolean; activeId?: string; target?: HTMLElement | null; activeFileOnly?: boolean;
  statusTarget?: HTMLElement | null;
  reopenRequest?: number;
}) {
  const changes = useDiskChanges(store);
  const failedSave = useSyncExternalStore(store.subscribe, store.conflict);
  const conflict = failedSave && failedSave.id === activeId ? failedSave : null;
  const conflictChange = conflict && changes.find(item => item.id === conflict.id);
  const [confirm, setConfirm] = useState<"discard" | "overwrite">();
  const [dismissed, setDismissed] = useState<{ revision: string; request: number }>();
  const [list, setList] = useState(false);
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const [batchSkipped, setBatchSkipped] = useState<string[]>([]);
  const [comparison, setComparison] = useState<{ id: string; revision: string; source: string }>();
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const { message: toast, showMessage: showToast, clearMessage: clearToast } = useTransientMessage();
  const compareRequest = useRef(0);
  const trigger = useRef<HTMLElement | null>(null);
  const statusButton = useRef<HTMLButtonElement | null>(null);
  const focusStatus = useRef(false);
  useEffect(() => () => { compareRequest.current++; }, []);

  const close = () => {
    compareRequest.current++;
    if (comparison) setComparison(undefined);
    else setList(false);
    setMessage("");
    setConfirm(undefined);
  };
  const compare = async (item: DiskChange, fromSave = false) => {
    const actions = store.actions.get(item.id);
    if (!actions) return;
    const request = ++compareRequest.current;
    try {
      const source = await actions.readCurrent();
      if (request !== compareRequest.current || store.actions.get(item.id) !== actions) return;
      setComparison({ id: item.id, revision: item.disk.revision, source });
      setConfirm(undefined);
      if (fromSave) {
        setList(false);
        store.dismissSaveConflict(item.id);
      }
      setMessage("");
    } catch (cause) {
      if (request === compareRequest.current) setMessage(`暂时无法比较当前内容：${String(cause)}`);
    }
  };
  const load = async (items: DiskChange[], discard = false) => {
    setWorking(true);
    setMessage("");
    let loaded = 0;
    const skipped: string[] = [];
    for (const item of items) {
      const latest = store.snapshot().find(change => change.id === item.id);
      if (latest?.disk.revision === item.disk.revision && (discard || !latest.dirty)
        && await store.actions.get(item.id)?.load(item.disk.revision, discard)) loaded++;
      else skipped.push(item.id);
    }
    if (activeFileOnly && list && !comparison) setBatchSkipped(skipped);
    if (loaded) {
      setComparison(undefined);
      setConfirm(undefined);
      showToast(loaded === 1 ? "磁盘文件已重新载入。" : `已重新载入 ${loaded} 个磁盘文件。`);
    }
    if (loaded < items.length) setMessage(`${items.length - loaded} 个文件未载入，请检查当前编辑和最新磁盘版本。`);
    if (loaded === items.length && !store.snapshot().length) setList(false);
    setWorking(false);
  };
  const current = changes.find(item => item.id === activeId && (activeFileOnly || !item.later));
  const deferred = current && (current.later || (current.disk.revision === dismissed?.revision && dismissed.request === reopenRequest));
  const showBatch = activeFileOnly && (changes.length > 1 || changes.some(item => item.later));
  const expanded = changes.some(item => !item.later);
  const selected = changes.filter(item => !item.dirty && !excluded.has(item.id));
  const compared = comparison && changes.find(item => item.id === comparison.id);
  const unresolvedComparison = compared && compared.disk.revision !== comparison.revision;
  const comparedActions = compared && store.actions.get(compared.id);
  const conflictActions = conflict && store.actions.get(conflict.id);
  const deferCurrent = () => {
    if (!current) return;
    focusStatus.current = true;
    setDismissed({ revision: current.disk.revision, request: reopenRequest });
  };
  const returnToEditor = () => {
    compareRequest.current++;
    if (activeFileOnly && current) deferCurrent();
    if (conflict) store.dismissSaveConflict(conflict.id);
    setComparison(undefined);
    setConfirm(undefined);
    setList(false);
    setMessage("");
  };
  const openList = () => { setExcluded(new Set()); setBatchSkipped([]); setList(true); setMessage(""); };
  const batchButton = showBatch && <button type="button" disabled={working} onClick={event => {
    trigger.current = event.currentTarget;
    openList();
  }}>查看磁盘变更（{changes.length}）</button>;
  const openCurrent = changes.length === 1 && current;
  const status = activeFileOnly && statusTarget && changes.length > 0 && createPortal(
    <button type="button" className="disk-change-status-button" aria-haspopup="dialog" disabled={!active}
      title={openCurrent ? "处理当前文件的磁盘变更；旧版本暂时只读" : `查看 ${changes.length} 个文件的磁盘变更`}
      ref={button => {
        statusButton.current = button;
        if (!button || !active || !focusStatus.current || list || comparison || conflict || (current && !deferred)) return;
        focusStatus.current = false;
        button.focus({ preventScroll: true });
      }}
      onClick={event => {
        trigger.current = event.currentTarget;
        if (openCurrent) {
          store.resume(openCurrent.id);
          setDismissed(undefined);
        } else openList();
      }}>
      <span className="disk-change-status-icon" key={JSON.stringify(changes.map(item => [item.id, item.disk.revision]))}>
        <ToolbarIcon name="warning" />
      </span>
      磁盘版本已变化{changes.length > 1 && `（${changes.length}）`}
    </button>, statusTarget);
  if (!active) return status || null;
  const feedback = toast && <div className={list || comparison ? "disk-change-toast is-inline" : "disk-change-toast"}>
    <span role="status">{toast}</span>
    <button type="button" aria-label="关闭重新载入提示" onClick={clearToast}>×</button>
  </div>;
  const banner = !activeFileOnly && !!changes.length && <section className="disk-change-notice" data-document-dock-chrome data-expanded={expanded} aria-label="磁盘文件变更">
    {expanded ? <>
      <span role="status">{current ? `${current.name} 的磁盘版本已变化。${current.dirty ? "当前编辑已保留。" : ""}` : `${changes.length} 个打开的文件有磁盘变更。`}</span>
      {current && <>
        {!current.dirty && <button className="disk-change-primary" type="button" disabled={working} onClick={() => void load([current])}>载入磁盘版本</button>}
        <button className={current.dirty ? "disk-change-primary" : undefined} type="button" disabled={working} onClick={event => { trigger.current = event.currentTarget; void compare(current); }}>比较磁盘版本</button>
      </>}
      <button type="button" onClick={event => { trigger.current = event.currentTarget; openList(); }}>查看变更（{changes.length}）</button>
      <button type="button" onClick={() => { store.defer(); close(); }}>稍后</button>
    </> : <button type="button" onClick={event => { trigger.current = event.currentTarget; openList(); }}>磁盘变更（{changes.length}）</button>}
    {!list && !comparison && !conflict && message && <span role="status">{message}</span>}
  </section>;
  return <>
    {status}
    {target ? createPortal(banner, target) : banner}
    {conflict ? <WorkspaceDialog key="save-conflict" title="磁盘文件保存冲突" onClose={returnToEditor} dismissOnBackdrop={!activeFileOnly} className={activeFileOnly ? "disk-change-dialog" : undefined}>
      <div className="disk-save-conflict">
        <strong>{conflict.name}</strong>
        <small>{conflict.path}</small>
        <p role="alert">磁盘文件已被外部修改。这次保存已暂停，当前编辑已保留{activeFileOnly ? "，尚未保存到原文件。" : "。"}</p>
        {!conflictChange && <p>暂时无法读取磁盘版本。可以另存副本或返回编辑。</p>}
        {message && <p role="status">{message}</p>}
        <div className="disk-change-controls">
          <button className={activeFileOnly ? "disk-change-primary" : undefined} type="button" disabled={!conflictChange || !conflictActions} onClick={() => { if (conflictChange) void compare(conflictChange, true); }}>查看差异</button>
          {conflictActions?.saveCopy && <button type="button" onClick={() => { returnToEditor(); conflictActions.saveCopy?.(); }}>另存为副本</button>}
          <button type="button" onClick={returnToEditor}>{activeFileOnly && conflictChange ? "稍后处理" : "返回编辑"}</button>
        </div>
      </div>
    </WorkspaceDialog> : comparison ? <WorkspaceDialog key="comparison" title="磁盘版本比较" onClose={() => { if (!working) close(); }} restoreFocusRef={trigger} dismissOnBackdrop={!activeFileOnly}
      className={activeFileOnly ? "disk-change-dialog disk-change-comparison" : undefined}>
      {compared && !unresolvedComparison ? <>
        <p>{compared.name}{compared.dirty && " · 当前编辑和磁盘版本均已保留。"}</p>
        <TextDiffView left={comparison.source} right={compared.disk.source} leftLabel="当前内容" rightLabel="磁盘版本" />
        <div className="disk-change-controls">
          {!compared.dirty && <button className={activeFileOnly ? "disk-change-primary" : undefined} type="button" disabled={working} onClick={() => void load([compared])}>载入磁盘版本</button>}
          {compared.dirty && store.actions.get(compared.id)?.saveCopy && <button type="button" disabled={working} onClick={() => store.actions.get(compared.id)?.saveCopy?.()}>另存为副本</button>}
          {compared.dirty && comparedActions?.canDiscard && <button type="button" disabled={working} onClick={() => setConfirm("discard")}>放弃编辑并载入…</button>}
          {compared.dirty && comparedActions?.canOverwrite?.() && <button type="button" disabled={working} onClick={() => setConfirm("overwrite")}>覆盖磁盘…</button>}
        </div>
        {confirm && compared.dirty && <div className="disk-save-conflict">
          <p role="alert">{confirm === "discard" ? "载入磁盘版本将放弃当前未保存的编辑。" : "保存当前编辑将覆盖刚比较的磁盘版本。"}</p>
          <div className="disk-change-controls">
            {confirm === "discard" ? <button type="button" disabled={working} onClick={() => void load([compared], true)}>确认放弃编辑并载入</button> :
              <button type="button" disabled={!comparedActions?.canOverwrite?.()} onClick={() => { comparedActions?.overwrite?.(compared.disk); close(); }}>确认覆盖磁盘</button>}
            <button type="button" disabled={working} onClick={() => setConfirm(undefined)}>取消</button>
          </div>
        </div>}
      </> : <p role="status">{compared ? "磁盘版本又发生了变化。" : "该文件的磁盘变更已处理。"} {compared && <button type="button" onClick={() => void compare(compared)}>比较最新版本</button>}</p>}
      {message && <p role="status">{message}</p>}
      {feedback}
    </WorkspaceDialog> : activeFileOnly && current && !deferred && !list ? <WorkspaceDialog key="active-file" title="磁盘文件变更" className="disk-change-dialog" dismissOnBackdrop={false}
      onClose={() => { if (!working) { deferCurrent(); close(); } }}>
      <div className="disk-change-file">
        <strong>{current.name}</strong>
        <small>{current.path}</small>
      </div>
      <p className="disk-change-summary">{current.dirty
        ? "磁盘文件已被外部修改。未保存的编辑已保留，可以先比较两个版本。"
        : "磁盘上有新版本。可以载入最新内容，或先查看两个版本的差异。"}</p>
      {message && <p role="status">{message}</p>}
      <div className="disk-change-controls">
        <button type="button" disabled={working} onClick={() => { deferCurrent(); close(); }}>稍后处理</button>
        <button className={current.dirty ? "disk-change-primary" : undefined} type="button" disabled={working} onClick={() => void compare(current)}>比较磁盘版本</button>
        {!current.dirty && <button className="disk-change-primary" type="button" disabled={working} onClick={() => void load([current])}>载入磁盘版本</button>}
        {batchButton}
      </div>
    </WorkspaceDialog> : list && <WorkspaceDialog key="list" title={activeFileOnly ? "待处理的磁盘变更" : "磁盘文件变更"}
      onClose={() => { if (!activeFileOnly || !working) close(); }} restoreFocusRef={activeFileOnly ? statusButton : trigger}
      className={activeFileOnly ? "disk-change-dialog" : undefined} dismissOnBackdrop={!activeFileOnly}>
      {changes.length ? <ul className="disk-change-list">{changes.map(item => <li key={item.id}>
        <label><input type="checkbox" checked={!item.dirty && !excluded.has(item.id)} disabled={item.dirty || working}
          onChange={event => {
            const checked = event.target.checked;
            setExcluded(previous => {
              const next = new Set(previous);
              if (checked) next.delete(item.id);
              else next.add(item.id);
              return next;
            });
          }} /><span>{item.name}{item.dirty && "（有未保存编辑）"}{batchSkipped.includes(item.id) && "（本次未载入）"}<small title={item.path}>{item.path}</small></span></label>
        <button type="button" disabled={working} onClick={() => void compare(item)}>比较磁盘版本</button>
      </li>)}</ul> : <p>当前没有待处理的磁盘变更。</p>}
      {message && <p role="status">{message}</p>}
      <div className="disk-change-controls">
        <button className={activeFileOnly ? "disk-change-primary" : undefined} type="button" disabled={working || !selected.length} onClick={() => void load(selected)}>载入所选磁盘版本（{selected.length}）</button>
        <button type="button" disabled={activeFileOnly && working} onClick={() => {
          if (activeFileOnly) focusStatus.current = true;
          store.defer(activeFileOnly ? changes : undefined);
          close();
        }}>{activeFileOnly ? "全部稍后处理" : "稍后"}</button>
      </div>
      {feedback}
    </WorkspaceDialog>}
    {!list && !comparison && feedback}
  </>;
}
