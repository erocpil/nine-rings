import { useState, type RefObject } from "react";
import { compileFileListFilter, DEFAULT_FILE_LIST_FILTER_INPUT, type FileEntryType, type FileListFilterInput, type FileNameMatch } from "../lib/local-files/file-list-filter";
import { WorkspaceDialog } from "./WorkspaceDialog";

export function FileBrowserFilterSettings({ value, onApply, onClose, restoreFocusRef }: {
  value: FileListFilterInput;
  onApply(value: FileListFilterInput): void;
  onClose(): void;
  restoreFocusRef: RefObject<HTMLButtonElement>;
}) {
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState("");
  const update = (patch: Partial<FileListFilterInput>) => { setDraft(current => ({ ...current, ...patch })); setError(""); };
  return <WorkspaceDialog title="筛选选项" onClose={onClose} restoreFocusRef={restoreFocusRef} previewBackdrop>
    <form className="file-browser-filter-settings" onSubmit={event => {
      event.preventDefault();
      event.stopPropagation();
      try { compileFileListFilter(draft); onApply(draft); onClose(); }
      catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    }}>
      <label>名称匹配<select className="settings-input" value={draft.nameMatch} onChange={event => update({ nameMatch: event.target.value as FileNameMatch })}>
        <option value="contains">包含片段</option><option value="exact">完整名称</option>
        <option value="prefix">以此开头</option><option value="suffix">以此结尾</option><option value="glob">通配符</option>
      </select></label>
      {draft.nameMatch === "glob" && <p>在名称框中使用 * 匹配任意字符序列，用 ? 匹配单个字符。</p>}
      <label><input type="checkbox" checked={draft.matchCase} onChange={event => update({ matchCase: event.target.checked })} />区分大小写</label>
      <label>项目类型<select className="settings-input" value={draft.entryType} onChange={event => update({ entryType: event.target.value as FileEntryType })}>
        <option value="all">全部</option><option value="file">仅文件</option><option value="directory">仅目录</option>
      </select></label>
      <label><input type="checkbox" checked={draft.filterDirectories || draft.entryType === "directory"} disabled={draft.entryType !== "all"}
        onChange={event => update({ filterDirectories: event.target.checked })} />同时筛选目录名</label>
      <fieldset disabled={draft.entryType === "directory"}>
        <legend>文件条件</legend>
        <label>扩展名<input className="settings-input" value={draft.extensions} maxLength={2048} placeholder="md, txt, tar.gz" onChange={event => update({ extensions: event.target.value })} /></label>
        <details open={Boolean(value.minSize || value.maxSize || value.fromDate || value.throughDate) || undefined}>
          <summary>大小和修改时间</summary>
          <div className="file-browser-filter-bounds">
            <label>最小大小（KiB）<input className="settings-input" type="number" min="0" step="any" value={draft.minSize} onChange={event => update({ minSize: event.target.value })} /></label>
            <label>最大大小（KiB）<input className="settings-input" type="number" min="0" step="any" value={draft.maxSize} onChange={event => update({ maxSize: event.target.value })} /></label>
            <label>修改起始日期<input className="settings-input" type="date" value={draft.fromDate} onChange={event => update({ fromDate: event.target.value })} /></label>
            <label>修改结束日期<input className="settings-input" type="date" value={draft.throughDate} onChange={event => update({ throughDate: event.target.value })} /></label>
          </div>
        </details>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" onClick={() => update(DEFAULT_FILE_LIST_FILTER_INPUT)}>恢复默认</button>
        <button type="button" onClick={onClose}>取消</button><button type="submit">应用筛选</button></footer>
    </form>
  </WorkspaceDialog>;
}
