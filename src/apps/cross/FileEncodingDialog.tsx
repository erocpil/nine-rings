import { useRef, useState } from "react";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import { FILE_TEXT_ENCODINGS, type FileDecodeMode, type LocalFileSnapshot } from "../../lib/local-files/file-model";

export const encodingName = (mode?: FileDecodeMode) => mode === "auto" ? "自动识别 BOM，否则使用 UTF-8" : (mode ?? "utf-8").toUpperCase();

export function FileEncodingDialog({ filename, mode, base, disabledReason, onRead, onCopy, onClose }: {
  filename: string;
  mode: FileDecodeMode;
  base: LocalFileSnapshot | null;
  disabledReason?: string;
  onRead: (encoding: FileDecodeMode) => Promise<void>;
  onCopy: () => Promise<boolean>;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState(mode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const select = useRef<HTMLSelectElement>(null);
  const run = async (copy: boolean) => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      if (copy) { if (!await onCopy()) return; }
      else await onRead(selected);
      onClose();
    } catch (cause) {
      setError(String(cause).replace(/^(?:Error: )?TEXT_ENCODING: /, ""));
    } finally { setBusy(false); }
  };
  return <WorkspaceDialog title="文件编码" initialFocusRef={select} onClose={() => { if (!busy) onClose(); }} className="workbench-encoding-dialog">
    <p><strong>{filename}</strong>{base && <> · {encodingName(base.encoding)}{base.bom && " BOM"} · {base.lineEnding === "mixed" ? "混合换行" : base.lineEnding.toUpperCase()}</>}</p>
    <label>读取编码<select ref={select} disabled={busy || Boolean(disabledReason)} value={selected} onChange={event => { setSelected(event.target.value as FileDecodeMode); setError(""); }}>
      <option value="auto">{encodingName("auto")}</option>
      {FILE_TEXT_ENCODINGS.map(value => <option key={value} value={value}>{encodingName(value)}</option>)}
    </select></label>
    <p>{disabledReason ?? "重新读取会记住此文件的编码选择，并清空撤销历史。保存时沿用原编码、BOM 和统一的换行格式。"}</p>
    {error && <p role="alert">{error}</p>}
    <footer>
      {base && <button type="button" disabled={busy} onClick={() => void run(true)}>另存为 UTF-8 副本</button>}
      <button type="button" disabled={busy} onClick={onClose}>取消</button>
      <button type="button" className="primary" disabled={busy || Boolean(disabledReason)} onClick={() => void run(false)}>按此编码重新读取</button>
    </footer>
  </WorkspaceDialog>;
}
