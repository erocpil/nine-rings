import { useCallback, useEffect, useState, type MutableRefObject } from "react";
import { CopyGitText, GitPatch } from "./GitPatch";
import { changedName, FileRow, GitCommand, QueryFeedback, ReviewSplit } from "./GitReviewLayout";
import { gitCommand, type GitCompareEndpoint, type GitComparePort, type GitFileSelection, type GitLocation, type GitRepository, type GitRepositoryComparison, type GitReviewSelection } from "./model";
import { useGitQuery } from "./useGitQuery";

const fullId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const commitPageSize = 40;
const filePageSize = 120;
type CompareSelection = Extract<GitReviewSelection, { kind: "compare" }>;
type Source = { comparison: GitComparePort; location: GitLocation; repository: GitRepository };

function Endpoint({ label, value, options, onChange }: {
  label: string; value?: GitCompareEndpoint; options: GitCompareEndpoint[];
  onChange: (value?: GitCompareEndpoint) => void;
}) {
  const option = value ? options.findIndex(item => item.oid === value.oid && item.label === value.label) : -1;
  return <div className="git-compare-endpoint">
    <label>{label} <select aria-label={label} value={option >= 0 ? String(option) : value ? "commit" : ""} onChange={event => {
      const next = event.target.value;
      onChange(next === "commit" ? { oid: "", label: "Commit" } : next ? options[Number(next)] : undefined);
    }}>
      <option value="">Choose a revision</option>
      {options.map(({ label, oid }, index) => <option key={index} value={index}>{label} · {oid.slice(0, 8)}</option>)}
      <option value="commit">Enter Commit ID…</option>
    </select></label>
    {option === -1 && value && <input aria-label={`${label} Commit ID`} placeholder="Full commit ID" value={value.oid} maxLength={64}
      onChange={event => onChange({ oid: event.target.value.trim(), label: "Commit" })} />}
  </div>;
}

function ComparisonPatch({ comparison, location, repository, pair, file, wrap, toggleWrap }: Source & {
  pair: GitRepositoryComparison; file: GitFileSelection; wrap: boolean; toggleWrap: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { left, right } = pair;
  const load = useCallback(() => comparison.comparePatch(location, repository, left.oid, right.oid, file, expanded),
    [comparison, location, repository, left.oid, right.oid, file, expanded]);
  const result = useGitQuery(load);
  const patch = result?.value?.patch;
  return <section className="git-review-diff" aria-label="Revision Diff">
    <header>
      <div className="git-review-diff-title"><strong title={changedName(file)}>{changedName(file)}</strong></div>
      <div className="git-review-actions">
        <button type="button" className="git-review-button" aria-pressed={wrap} onClick={toggleWrap}>Wrap Lines</button>
        {patch && <CopyGitText text={patch} label="Copy Patch" flashSuccess />}
      </div>
    </header>
    <GitCommand command={gitCommand(repository, "diff", "-M", left.oid, right.oid, "--", file.path, ...(file.oldPath ? [file.oldPath] : []))} />
    <div className="git-review-diff-body">
      <QueryFeedback result={result} label="revision diff" />
      {patch && <GitPatch patch={patch} wrap={wrap} />}
      {result?.value?.summary && <p className="git-review-message">{result.value.summary}</p>}
      {result?.value?.limitBytes && !expanded && <button type="button" className="git-review-button" onClick={() => setExpanded(true)}>Load Larger Diff</button>}
    </div>
  </section>;
}

export function GitCompareView({ comparison, location, repository, initial, transfer, revision, wrap, toggleWrap }: Source & {
  initial?: CompareSelection; transfer: MutableRefObject<(() => GitReviewSelection | undefined) | undefined>;
  revision: number; wrap: boolean; toggleWrap: () => void;
}) {
  const [left, setLeft] = useState(initial?.left);
  const [right, setRight] = useState(initial?.right);
  const [pair, setPair] = useState<GitRepositoryComparison | undefined>(initial);
  const [file, setFile] = useState(initial?.file);
  const [showDetails, setShowDetails] = useState(Boolean(initial?.file));
  const [section, setSection] = useState<"files" | "left" | "right">("files");
  const [page, setPage] = useState(0);
  const refs = useCallback(() => comparison.compareRefs(location, repository), [comparison, location, repository]);
  const available = useGitQuery(refs, revision, true);
  const options = available?.value ? [
    ...(available.value.head ? [{ oid: available.value.head, label: available.value.branch ? `HEAD (${available.value.branch})` : "HEAD" }] : []),
    ...available.value.references.map(ref => ({ label: ref.tag ? `Tag: ${ref.name}` : ref.name, oid: ref.oid })),
  ] : [];
  const loadTrees = useCallback(() => pair ? comparison.compareTrees(location, repository, pair.left.oid, pair.right.oid) : Promise.resolve(undefined),
    [comparison, location, repository, pair]);
  const summary = useGitQuery(pair ? loadTrees : null);
  const loadCommits = useCallback(() => pair ? comparison.compareCommits(location, repository, pair.left.oid, pair.right.oid, section === "right", page * commitPageSize) : Promise.resolve([]),
    [comparison, location, repository, pair, section, page]);
  const commits = useGitQuery(pair && summary?.value && section !== "files" ? loadCommits : null);
  useEffect(() => {
    transfer.current = () => pair ? { kind: "compare", ...pair, file } : undefined;
    return () => { transfer.current = undefined; };
  }, [file, pair, transfer]);
  const tree = summary?.value;
  const count = section === "files" ? tree?.changes.length : section === "left" ? tree?.leftCount : tree?.rightCount;
  const pageSize = section === "files" ? filePageSize : commitPageSize;
  const pages = Math.max(1, Math.ceil((count ?? 0) / pageSize));
  return <div className="git-compare">
    <form className="git-compare-controls" onSubmit={event => {
      event.preventDefault();
      if (!left || !right || !fullId.test(left.oid) || !fullId.test(right.oid)) return;
      setPair({ left, right }); setFile(undefined); setShowDetails(false); setPage(0);
    }}>
      <Endpoint label="Left Revision" value={left} options={options} onChange={setLeft} />
      <Endpoint label="Right Revision" value={right} options={options} onChange={setRight} />
      <button type="submit" className="git-review-button" disabled={!left || !right || !fullId.test(left.oid) || !fullId.test(right.oid)}>Compare Revisions</button>
    </form>
    <QueryFeedback result={available} label="references" quiet />
    {pair ? <>
      <p className="git-compare-pinned" role="status">Pinned <CopyGitText text={pair.left.oid} label={`Copy Left Commit ID (${pair.left.label})`} display={pair.left.oid.slice(0, 8)} /> ↔ <CopyGitText text={pair.right.oid} label={`Copy Right Commit ID (${pair.right.label})`} display={pair.right.oid.slice(0, 8)} /></p>
      <QueryFeedback result={summary} label="repository comparison" />
      {tree && <div className="git-compare-results"><ReviewSplit listLabel="Comparison Results" showDetails={showDetails} back={() => setShowDetails(false)}
        sidebar={<>
          <div className="git-review-sidebar-tools">
            <nav className="git-review-nav" aria-label="Comparison Results">
              {([["files", "Changed Files", tree.changes.length], ["left", "Left Only", tree.leftCount], ["right", "Right Only", tree.rightCount]] as const).map(([key, label, total]) =>
                <button type="button" key={key} className="git-review-button" aria-pressed={section === key} onClick={() => { setSection(key); setPage(0); }}>{label} {total}</button>)}
            </nav>
            {pages > 1 && <div className="git-review-actions">
              <button type="button" className="git-review-button" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
              <span>{page + 1}/{pages}</span>
              <button type="button" className="git-review-button" disabled={page + 1 >= pages || (page + 1) * pageSize > 100_000} onClick={() => setPage(page + 1)}>Next</button>
            </div>}
          </div>
          <div className="git-review-list">
            {section === "files" ? tree.changes.slice(page * filePageSize, (page + 1) * filePageSize).map(change =>
              <FileRow key={change.path} change={change} marker={change.index} selected={file?.path === change.path && file.oldPath === change.oldPath}
                select={() => { setFile(change); setShowDetails(true); }} />)
              : <><QueryFeedback result={commits} label="exclusive commits" />{commits?.value?.map(commit =>
                <div className="git-review-row git-compare-commit" key={commit.oid} title={`${commit.author} · ${commit.date} · ${commit.subject}`}>
                  <CopyGitText text={commit.oid} display={commit.short} label="Copy Commit ID" /><span>{commit.subject}</span>
                </div>)}</>}
            {count === 0 && <p className="git-review-message">{section === "files" ? "The two trees are identical." : "No exclusive commits on this side."}</p>}
          </div>
        </>}
        details={file ? <ComparisonPatch key={file.path} {...{ comparison, location, repository, pair, file, wrap, toggleWrap }} />
          : <p className="git-review-message">Select a changed file to view its diff.</p>}
      /></div>}
    </> : <p className="git-review-message">Choose two revisions to compare their trees and exclusive commits across the repository.</p>}
  </div>;
}
