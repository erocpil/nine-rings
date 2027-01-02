import { Fragment, type ReactNode } from "react";
import { useTransientMessage } from "../hooks/useTransientMessage";
import { copyToClipboard } from "../lib/clipboard";
import { describeFileKind, describePermissions, formatExactSize, formatInfoAge, formatInfoSize, formatInfoTime } from "../lib/local-files/file-info-format";
import type { LocalFileDetails } from "../lib/local-files/file-model";
import "../styles/file-info-card.css";
import { ToolbarIcon } from "./ToolbarIcon";

type Row = readonly [label: string, value: string, note?: string];

export function FileInfoGroup({ title, rows = [], children }: { title: string; rows?: readonly Row[]; children?: ReactNode }) {
  const shown = rows.filter(([, value]) => value);
  if (!shown.length && !children) return null;
  return <section className="file-info-group" aria-label={title}>
    <h3>{title}</h3>
    {shown.length > 0 && <dl>{shown.map(([label, value, note], index) => <Fragment key={index}>
      <dt>{label}</dt><dd data-note={note || undefined}>{value}</dd>
    </Fragment>)}</dl>}
    {children}
  </section>;
}

function CopyPath({ path }: { path: string }) {
  const { message, showMessage } = useTransientMessage();
  const copy = () => copyToClipboard(path, { reportFailure: true }).then(() => showMessage("已复制路径", 1600), () => showMessage("复制失败", 3000));
  return <button type="button" className="btn-icon file-info-copy-path" aria-label="复制路径" title={message || "复制路径"} onClick={() => void copy()}>
    <ToolbarIcon name={message === "已复制路径" ? "check" : "copy"} />
  </button>;
}

/** Grouped file information. `data-info-label` and dt/dd pairs are what the
 * copy action collects, in display order. */
export function FileInfoCard({ node, details, directory, unavailable, content, summary }: {
  node: string; details: LocalFileDetails | null; directory: boolean; unavailable: boolean; content?: ReactNode; summary?: ReactNode;
}) {
  const name = node.split("/").pop() || details?.path?.split(/[\\/]/).filter(Boolean).pop() || node;
  const folder = details?.directory ?? directory;
  const kind = describeFileKind(name, folder);
  const path = details?.path || node;
  const sized = details && !folder;
  const permissions = describePermissions(details?.permissions, details?.readonly);
  const modified = formatInfoTime(details?.modifiedMs);
  return <div className="file-browser-file-details file-info-card" aria-label="文件详细信息">
    <div className="file-info-summary">
      <span className="file-info-icon" aria-hidden="true"><ToolbarIcon name={kind.icon} /></span>
      <div>
        <strong data-info-label="名称">{name}</strong>
        <span><span data-info-label="类型">{kind.label}</span>{sized && <span> · {formatInfoSize(details.size)}</span>}</span>
      </div>
    </div>
    {summary}
    {/* Content details lead so a short bottom dock shows more than the header repeats. */}
    {content}
    <FileInfoGroup title="常规" rows={[["大小", sized ? formatExactSize(details.size) : ""], ["存储", details?.downloadRequired ? "需从云端下载" : ""]]}>
      <div className="file-info-path"><dl><dt>路径</dt><dd>{path}</dd></dl><CopyPath path={path} /></div>
    </FileInfoGroup>
    <FileInfoGroup title="时间" rows={[
      ["修改时间", modified, modified ? formatInfoAge(details!.modifiedMs) : ""],
      ["创建时间", formatInfoTime(details?.createdMs)],
      ["访问时间", formatInfoTime(details?.accessedMs)],
    ]} />
    <FileInfoGroup title="权限" rows={[["所有者", permissions.symbolic ? permissions.access : ""], ["访问权限", permissions.symbolic ? "" : permissions.access], ["权限位", permissions.symbolic]]} />
    {unavailable && <p className="file-info-status" role="status">部分文件信息暂不可读取，请检查目录授权或使用系统属性查看。</p>}
  </div>;
}
