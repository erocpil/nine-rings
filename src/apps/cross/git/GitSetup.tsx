import { useEffect, useRef, useState, type ReactNode } from "react";
import { WorkspaceDialog } from "../../../components/WorkspaceDialog";
import { gitDirectoryCommand, type GitLocation } from "../../../features/git-review/model";
import { isLocalFileReadOnly } from "../../../lib/local-files/access";
import { localFileService } from "../../../lib/local-files/service";
import { isRemoteRoot } from "../remote-files";
import { gitInitOptions, initializeGit, type GitInitOptions, type GitInitTarget } from "./port";

// A new repository has no previous metadata watcher. Notify all mounted Git
// surfaces without passing a path or treating a notification as disk state.
const changed = "cross:git-initialized";
let channel: BroadcastChannel | undefined;
export function useGitSetupRevision(enabled: boolean) {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => setRevision(value => value + 1);
    if (typeof BroadcastChannel === "function") channel ??= new BroadcastChannel(changed);
    channel?.addEventListener("message", refresh);
    window.addEventListener(changed, refresh);
    return () => { channel?.removeEventListener("message", refresh); window.removeEventListener(changed, refresh); };
  }, [enabled]);
  return revision;
}

function locked({ rootId, node }: GitLocation, ignore: boolean) {
  return isLocalFileReadOnly(rootId, node) || [".git", ...(ignore ? [".gitignore"] : [])]
    .some(name => isLocalFileReadOnly(rootId, [node, name].filter(Boolean).join("/")));
}

type SetupProps = { location: GitLocation; open: (location: GitLocation, path: string) => void };

function GitSetupDialog({ location, open, close, failure }: SetupProps & { close: () => void; failure?: string }) {
  const [options, setOptions] = useState<GitInitOptions>();
  const [index, setIndex] = useState(0);
  const [branch, setBranch] = useState("main");
  const [ignore, setIgnore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(failure ?? "");
  const [notice, setNotice] = useState("");
  const [attempt, setAttempt] = useState(0);
  const target = options?.targets[index];
  const existing = options?.existing;
  const readOnly = target && locked(target.location, ignore);
  const alive = useRef(false);
  const { rootId, node } = location;
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (failure && !attempt) return;
    let live = true;
    setOptions(undefined);
    setIndex(0);
    setIgnore(false);
    setError("");
    void gitInitOptions({ rootId, node }).then(plan => {
      if (live) setOptions(plan);
    }, cause => { if (live) setError(String(cause)); });
    return () => { live = false; };
  }, [rootId, node, attempt, failure]);

  const retry = () => setAttempt(value => value + 1);
  const authorize = async () => {
    setBusy(true);
    try {
      if (await localFileService.choose()) retry();
    } catch { setError("Could not authorize the directory. Check access and try again."); }
    finally { setBusy(false); }
  };
  const review = (project: GitInitTarget) => { close(); open(project.location, project.path); };
  const create = async () => {
    if (!target || busy || locked(target.location, ignore)) return;
    setBusy(true);
    try {
      const note = await initializeGit(location, target, branch, ignore);
      window.dispatchEvent(new Event(changed));
      channel?.postMessage(null);
      if (!alive.current) return;
      if (!note) review(target);
      else { setNotice(note); setOptions({ existing: target, targets: [] }); }
    } catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  };
  return <WorkspaceDialog title={existing ? "Git Repository" : "Initialize Git Repository"} dismissOnBackdrop={false}
    onClose={() => { if (!busy) close(); }}>
    <div className="git-workspace-content git-setup" lang="en">
      {!options && !error && <p role="status">Checking authorized directories…</p>}
      {existing && <>
        <p role="status">{notice || "This directory is already in a Git working tree."}</p>
        <p className="git-workspace-path">{existing.path}</p>
      </>}
      {target && options && <>
        <label className="git-workspace-field">Directory
          <select className="settings-input" disabled={busy} value={index} title={target.path}
            onChange={event => { setIndex(Number(event.target.value)); setIgnore(false); setError(""); }}>
            {options.targets.map((item, i) => <option key={item.path} value={i}>{item.path}</option>)}
          </select>
        </label>
        <label className="git-workspace-field">Initial branch
          <input className="settings-input" disabled={busy} value={branch} maxLength={255} spellCheck={false}
            onChange={event => { setBranch(event.target.value); setError(""); }} />
        </label>
        <label><input type="checkbox" disabled={busy || target.ignoreExists} checked={ignore}
          onChange={event => setIgnore(event.target.checked)} /> {target.ignoreExists ? "Keep existing .gitignore" : "Create an empty .gitignore"}</label>
        <p>Only authorized directories were checked. If your project starts higher up, authorize its parent first.</p>
        <p>No files will be staged, committed or pushed.</p>
        <code aria-label="Git command">{gitDirectoryCommand(target.path, "init", "--template=", "-b", branch)}</code>
        {readOnly && <p role="alert">This location is read-only.</p>}
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="git-review-actions">
        {!existing && <button type="button" disabled={busy} onClick={() => void authorize()}>Authorize Parent…</button>}
        {error && <button type="button" disabled={busy} onClick={retry}>Check Again</button>}
        <button type="button" disabled={busy} onClick={close}>Cancel</button>
        {existing ? <button type="button" onClick={() => review(existing)}>Open Git Review</button>
          : <button type="button" disabled={!target || busy || readOnly || !branch.trim() || !!error}
            onClick={() => void create()}>Initialize</button>}
      </div>
    </div>
  </WorkspaceDialog>;
}

export function GitSetup({ location, available, failure, open, children }: SetupProps & {
  available: boolean; failure?: string; children?: ReactNode;
}) {
  const [dialog, setDialog] = useState<{ failure?: string }>();
  if (isRemoteRoot(location.rootId)) return children;
  const label = failure ? "Git unavailable" : "Initialize Git Repository";
  return <>
    {available || failure ? <button type="button" className="git-browser-summary" lang="en" aria-label={label}
      data-tooltip-label={label} data-tooltip-detail={failure || "Check the project directory and create a local repository."}
      aria-haspopup="dialog" onClick={() => setDialog({ failure })}>Git <span data-git-state={failure ? "working" : "clean"}>{failure ? "⚠" : "+"}</span></button> : children}
    {dialog && <GitSetupDialog {...{ location, open, failure: dialog.failure }} close={() => setDialog(undefined)} />}
  </>;
}
