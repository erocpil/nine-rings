import { useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceDialog } from "../../../components/WorkspaceDialog";
import { formatDocumentSize } from "../../../lib/document-size";
import { importSelection, LIBRARY_IMPORT_BYTES, prepareLibraryImport, previewSegments, toggleImportGroup, type ImportPreview } from "./import-plan";
import { libraryBrowserPort as port, type LibraryEntry } from "./port";
import { LibraryTree } from "./LibraryTree";
import { libraryRows } from "./tree";
import "./import.css";

interface Props {
  parent?: LibraryEntry;
  onClose: () => void;
  onImported: (firstId: string, parentId: string | null, count: number) => void;
}

const formats = { group: "上级文档", text: "纯文本原文", markdown: "原始 Markdown", converted: "从富文本转换" };
const noNodes: ImportPreview["nodes"] = [];

function SourcePreview({ source }: { source: string }) {
  const segments = useMemo(() => previewSegments(source), [source]);
  const [index, setIndex] = useState(0);
  return <>
    <pre tabIndex={0} aria-label="待写入的 Markdown" key={index}>{segments[index]}</pre>
    {segments.length > 1 && <nav aria-label="长文档预览">
      <button type="button" disabled={!index} onClick={() => setIndex(index - 1)}>上一段</button>
      <span>{index + 1} / {segments.length}</span>
      <button type="button" disabled={index + 1 === segments.length} onClick={() => setIndex(index + 1)}>下一段</button>
    </nav>}
  </>;
}

function Skipped({ skipped }: Pick<ImportPreview, "skipped">) {
  const labels = [
    skipped.trashed && `回收站 ${skipped.trashed} 篇`,
    skipped.protected && `受保护 ${skipped.protected} 篇`,
    skipped.oversized && `正文超过 4 MiB ${skipped.oversized} 篇`,
    skipped.invalid && `标题、路径或正文无效 ${skipped.invalid} 篇`,
  ].filter(Boolean);
  return labels.length ? <p className="cross-import-warning">已跳过{labels.join("、")}。</p> : null;
}

export function LibraryImportDialog({ parent, onClose, onImported }: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLButtonElement>(null);
  const [file, setFile] = useState<File>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<ImportPreview>();
  const [folded, setFolded] = useState(new Set<string>());
  const [selected, setSelected] = useState(new Set<string>());
  const [current, setCurrent] = useState<string>();
  const [underParent, setUnderParent] = useState(false);
  const [writing, setWriting] = useState(false);
  const writingRef = useRef(false);
  const nodes = preview?.nodes ?? noNodes;
  const checks = useMemo(() => importSelection(nodes, selected), [nodes, selected]);
  const rows = useMemo(() => libraryRows(nodes, folded), [nodes, folded]);
  const leaves = useMemo(() => nodes.filter(node => node.kind !== "group"), [nodes]);
  const focus = rows.find(row => row.item.id === current)?.item ?? rows[0]?.item;
  const totalGroups = useMemo(() => nodes.filter(item => item.kind === "group" && checks.get(item.id)).length, [checks, nodes]);

  useEffect(() => {
    if (!file) return;
    let live = true;
    let worker: Worker | undefined;
    const finish = (response: { preview?: ImportPreview; error?: string }) => {
      worker?.terminate();
      if (!live) return;
      setPending(false);
      setPreview(response.preview);
      setError(response.error ?? "");
      setCurrent(response.preview?.nodes.find(node => node.kind !== "group")?.id);
    };
    const fallback = () => {
      worker?.terminate();
      if (!live) return;
      // A desktop WebView may not allow module workers on its custom scheme.
      void import("./backup-preview").then(module => live ? module.readLibraryBackup(file) : undefined)
        .then(preview => finish({ preview }), cause => finish({ error: String(cause) }));
    };
    if (file.size > LIBRARY_IMPORT_BYTES) finish({ error: "备份文件不能超过 64 MiB。" });
    else {
      try {
        worker = new Worker(new URL("./backup-preview.worker.ts", import.meta.url), { type: "module" });
        worker.onmessage = event => finish(event.data);
        worker.onmessageerror = fallback;
        worker.onerror = event => { event.preventDefault(); fallback(); };
        worker.postMessage(file);
      } catch { fallback(); }
    }
    return () => { live = false; worker?.terminate(); };
  }, [file]);

  const submit = async () => {
    if (writingRef.current || !preview || !selected.size) return;
    writingRef.current = true;
    setWriting(true);
    setError("");
    try {
      const parentId = underParent && parent ? parent.id : null;
      const { documents, firstDocument } = prepareLibraryImport(nodes, checks);
      const ids = await port.importDocuments(parentId, documents);
      onImported(ids[firstDocument], parentId, selected.size);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setWriting(false);
      writingRef.current = false;
    }
  };
  const close = () => { if (!writingRef.current) onClose(); };
  return <WorkspaceDialog title="导入 Nine Rings 文档" className="cross-import" initialFocusRef={picker} onClose={close}>
    <div className="cross-import-content">
      <p>在 Nine Rings 的「JSON 备份与恢复」中选择「导出数据」，然后选取本机 JSON 文件。仅导入勾选的文档和上级目录，原备份和已有文档保持不变。</p>
      <div className="cross-import-source">
        <button ref={picker} type="button" disabled={writing} onClick={() => fileInput.current?.click()}>选择备份</button>
        <input type="file" hidden accept=".json,application/json" aria-label="选择 Nine Rings JSON 备份" ref={fileInput} disabled={writing}
          onChange={event => {
            const next = event.target.files?.[0];
            event.currentTarget.value = "";
            if (!next || writingRef.current) return;
            setPreview(undefined); setError(""); setSelected(new Set()); setFolded(new Set());
            setPending(true); setFile(next);
          }} />
        <span className="cross-import-filename" title={file?.name}>{file?.name ?? "JSON 文件，最多 64 MiB"}</span>
        {file && <span>{formatDocumentSize(file.size)}</span>}
        {parent && <label>导入位置<select disabled={writing} value={underParent ? "child" : "root"}
          onChange={event => setUnderParent(event.target.value === "child")}>
          <option value="root">文档库顶层</option><option value="child">「{parent.title}」下</option>
        </select></label>}
      </div>
      {pending && <p role="status">正在核对备份和转换 Markdown…</p>}
      {error && <p className="cross-import-warning" role="alert">{error}</p>}
      {preview && <Skipped skipped={preview.skipped} />}
      {preview && !nodes.length && <p role="status">此备份中没有可以导入的文档。</p>}
      {focus && <>
        <div className="cross-import-columns">
          <div className="cross-import-choices">
            <header>
              <strong>文档树</strong>
              <button type="button" disabled={writing} onClick={() => setSelected(selected.size === leaves.length
                ? new Set() : new Set(leaves.map(item => item.id)))}>{selected.size === leaves.length ? "取消全选" : "全选"}</button>
            </header>
            <LibraryTree label="备份文档树" rows={rows} selected={focus.id} onSelect={setCurrent}
              onToggle={id => setFolded(prev => { const next = new Set(prev); if (!next.delete(id)) next.add(id); return next; })}
              selection={{ checked: checks, disabled: writing, change: id => setSelected(previous => toggleImportGroup(nodes, previous, id, checks.get(id) !== true)) }} />
          </div>
          <div className="cross-import-body">
            <header><strong title={focus.title}>{focus.title}</strong><span>{formats[focus.kind]}</span></header>
            <SourcePreview key={focus.id} source={focus.kind === "group"
              ? "此目录将作为空白上级文档，保留所选子文档的层级。" : focus.source} />
          </div>
        </div>
        <p>同名文档会另建副本。纯文本按 Markdown 打开，富文本转换可能改变样式，原库链接或附件可能不可用。设置、历史和书签不会迁移。</p>
      </>}
    </div>
    <footer>
      <span role="status">{nodes.length > 0 && `已选 ${selected.size} / ${leaves.length} 篇，另建 ${totalGroups} 个上级文档`}</span>
      <button type="button" disabled={writing} onClick={close}>取消</button>
      <button type="button" disabled={!preview || !selected.size || writing} onClick={() => void submit()}>
        {writing ? "正在导入…" : "导入所选文档"}</button>
    </footer>
  </WorkspaceDialog>;
}
