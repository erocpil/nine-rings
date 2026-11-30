import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { GitLocation } from "../../../features/git-review/model";
import type { BrowserSettingsStore } from "../../../lib/local-files/browser-workspace-contract";
import { gitOpenRequest, gitReviewPort, listenGitOpen, type GitOpenRequest } from "./port";
import { useGitReviewEnabled } from "./settings";

const GitReviewPanel = lazy(() => import("../../../features/git-review/GitReviewPanel").then(module => ({ default: module.GitReviewPanel })));

export function useEditorGit({ settings, activeFile, hasUnsavedFile, openFile, returnToBrowser, report }: {
  settings: BrowserSettingsStore;
  activeFile?: GitLocation;
  hasUnsavedFile: boolean;
  openFile: (location: GitLocation) => Promise<void>;
  returnToBrowser: () => void;
  report: (error: unknown) => void;
}) {
  const enabled = useGitReviewEnabled(settings);
  const [request, setRequest] = useState<GitOpenRequest>();
  const seen = useRef(0);
  useEffect(() => {
    if (!enabled) {
      setRequest(undefined);
      return;
    }
    let live = true;
    let stop: (() => void) | undefined;
    const receive = async () => {
      const request = await gitOpenRequest();
      if (!live || !request || request.sequence <= seen.current) return;
      seen.current = request.sequence;
      setRequest(request);
    };
    void listenGitOpen(() => { void receive().catch(cause => { if (live) report(cause); }); }).then(unlisten => {
      if (!live) return unlisten();
      stop = unlisten;
      return receive();
    }).catch(cause => { if (live) report(cause); });
    return () => { live = false; stop?.(); };
  }, [enabled, report]);
  const close = () => setRequest(current => current === request ? undefined : current);
  return {
    button: enabled && <button type="button" className="btn-icon" aria-label="Git 查看" aria-expanded={Boolean(request)}
      disabled={!request && !activeFile} onClick={() => {
        if (request) close();
        else if (activeFile) setRequest({ sequence: 0, location: activeFile, view: "changes" });
      }}>Git</button>,
    panel: enabled && request && <div className="git-review-editor-slot">
      <Suspense fallback={<p role="status">正在打开 Git 查看…</p>}>
        <GitReviewPanel key={`${request.sequence}:${request.location.rootId}:${request.location.node}`} port={gitReviewPort} location={request.location} initialView={request.view}
          hasUnsavedFile={hasUnsavedFile} openFile={async location => { await openFile(location); close(); }}
          returnToBrowser={() => { close(); returnToBrowser(); }} onClose={close} />
      </Suspense>
    </div>,
  };
}
