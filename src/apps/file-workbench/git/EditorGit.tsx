import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ToolbarIcon } from "../../../components/ToolbarIcon";
import type { GitLocation } from "../../../features/git-review/model";
import type { BrowserSettingsStore } from "../../../lib/local-files/browser-workspace-contract";
import { gitOpenRequest, gitReviewPort, listenGitOpen, type GitOpenRequest } from "./port";
import { useGitReviewEnabled } from "./settings";

const GitReviewPanel = lazy(() => import("../../../features/git-review/GitReviewPanel").then(module => ({ default: module.GitReviewPanel })));

export function useEditorGit({ settings, activeFile, hasUnsavedFile, openFile, returnToBrowser }: {
  settings: BrowserSettingsStore;
  activeFile?: GitLocation;
  hasUnsavedFile: boolean;
  openFile: (location: GitLocation) => Promise<void>;
  returnToBrowser: () => Promise<void>;
}) {
  const enabled = useGitReviewEnabled(settings);
  const [request, setRequest] = useState<GitOpenRequest>();
  const [loadError, setLoadError] = useState(false);
  const seen = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!enabled) {
      setRequest(undefined);
      setLoadError(false);
      return;
    }
    let live = true;
    let stop: (() => void) | undefined;
    const receive = async () => {
      const request = await gitOpenRequest();
      if (!live || !request || request.sequence <= seen.current) return;
      seen.current = request.sequence;
      setLoadError(false);
      setRequest(request);
    };
    const report = () => { if (live) setLoadError(true); };
    void listenGitOpen(() => { void receive().catch(report); }).then(unlisten => {
      if (!live) return unlisten();
      stop = unlisten;
      return receive();
    }).catch(report);
    return () => { live = false; stop?.(); };
  }, [enabled]);
  const close = () => setRequest(current => current === request ? undefined : current);
  return {
    button: enabled && <button ref={trigger} type="button" className="btn-icon" aria-label="Git Review" title="Git Review" aria-expanded={Boolean(request)}
      disabled={!request && !activeFile} onClick={() => {
        if (request) close();
        else if (activeFile) setRequest({ sequence: 0, location: activeFile, view: "changes" });
      }}>Git</button>,
    notice: enabled && loadError && <div className="git-review-request-notice" lang="en">
      <span role="alert">Could not receive the Git Review request from File Workbench.</span>
      <button type="button" className="btn-icon" aria-label="Dismiss Git Review error" onClick={() => setLoadError(false)}><ToolbarIcon name="close" /></button>
    </div>,
    panel: enabled && request && <div className="git-review-editor-slot" lang="en">
      <Suspense fallback={<p role="status">Opening Git Review…</p>}>
        <GitReviewPanel key={`${request.sequence}:${request.location.rootId}:${request.location.node}`} port={gitReviewPort} location={request.location} initialView={request.view}
          hasUnsavedFile={hasUnsavedFile} openFile={async location => { await openFile(location); close(); }}
          returnToBrowser={async () => { await returnToBrowser(); close(); }} onClose={() => {
            close();
            trigger.current?.focus({ preventScroll: true });
          }} />
      </Suspense>
    </div>,
  };
}
