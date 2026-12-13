import { useRef, useState } from "react";
import { WorkspaceDialog } from "../../components/WorkspaceDialog";
import type { FileRoot } from "../../lib/local-files/file-model";
import { connectRemote } from "./remote-files";

export function RemoteConnectionDialog({ onClose, onConnect }: {
  onClose: () => void;
  onConnect: (root: FileRoot, side: 0 | 1) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const [host, setHost] = useState("");
  const [side, setSide] = useState<0 | 1>(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <WorkspaceDialog title="远程连接" initialFocusRef={field} onClose={() => { if (!pending.current) onClose(); }}>
    <form className="workbench-remote-form" onSubmit={async event => {
      event.preventDefault();
      if (pending.current) return;
      pending.current = true;
      setBusy(true);
      setError("");
      try { onConnect(await connectRemote(host), side); }
      catch (cause) { setError(String(cause)); }
      finally { pending.current = false; setBusy(false); }
    }}>
      <p>使用 SSH 配置中的主机名连接。远程目录由服务端配置。</p>
      <label>SSH 主机名<input ref={field} value={host} onChange={event => setHost(event.target.value)}
        placeholder="例如 bless-gentoo" required maxLength={253} autoComplete="off" spellCheck={false} disabled={busy} /></label>
      <label>打开位置<select value={side} onChange={event => setSide(event.target.value === "0" ? 0 : 1)} disabled={busy}>
        <option value={0}>左栏</option><option value={1}>右栏</option>
      </select></label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={busy || !host.trim()}>{busy ? "正在连接…" : "连接"}</button>
    </form>
  </WorkspaceDialog>;
}
