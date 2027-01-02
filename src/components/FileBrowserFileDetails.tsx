import { Fragment, useEffect, useState, type ReactNode } from "react";
import { FileInfoCard, FileInfoGroup } from "./FileInfoCard";
import type { MediaMetadataReader, MediaMetadataRows } from "../lib/local-files/media-metadata";
import type { BrowserDirectoryProvider } from "../lib/local-files/browser-contract";
import type { LocalFileDetails } from "../lib/local-files/file-model";

export interface MediaMetadataSection { title: string; read?: MediaMetadataReader; unavailable?: boolean }

function MediaMetadata({ title, read, unavailable, grouped }: MediaMetadataSection & { grouped?: boolean }) {
  const [state, setState] = useState<{ read: MediaMetadataReader; rows?: MediaMetadataRows }>();
  useEffect(() => {
    if (!read) return;
    let active = true;
    void Promise.resolve().then(read).then(
      rows => { if (active) setState({ read, rows }); },
      () => { if (active) setState({ read }); },
    );
    return () => { active = false; };
  }, [read]);
  const current = read && state?.read === read ? state : undefined;
  const status = current?.rows ? current.rows.length ? "" : "未找到可读取的元数据。"
    : current || unavailable ? "无法读取此文件的元数据。" : "正在读取元数据…";
  if (grouped) return <FileInfoGroup title={title} rows={current?.rows}>{status && <p className="file-info-status" role="status">{status}</p>}</FileInfoGroup>;
  return <section className="file-browser-media-metadata" aria-label={title}>
    <h3>{title}</h3>
    {status ? <p role="status">{status}</p> : <dl>{current!.rows!.map(([label, value], index) => <Fragment key={index}><dt>{label}</dt><dd>{value}</dd></Fragment>)}</dl>}
  </section>;
}

/** Read-only metadata survives unsupported text/image decoding. Never opens the file as text. */
export function FileBrowserFileDetails({ rootId, node, provider, directory = false, showDirectoryEntrySize = true, metadata, grouped = false, summary }: { grouped?: boolean; summary?: ReactNode; metadata?: MediaMetadataSection; rootId: string; node: string; provider: BrowserDirectoryProvider; directory?: boolean; showDirectoryEntrySize?: boolean }) {
  const [details, setDetails] = useState<LocalFileDetails | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setDetails(null); setUnavailable(false);
    void (provider.details?.(rootId, node, controller.signal) ?? provider.properties(rootId, node, controller.signal))
      .then(value => { if (!controller.signal.aborted) setDetails(value); })
      .catch(() => { if (!controller.signal.aborted) setUnavailable(true); });
    return () => controller.abort();
  }, [provider, rootId, node]);
  const time = (value: number | null | undefined) => value === null || value === undefined || !Number.isFinite(value) ? "不可用" : new Date(value).toLocaleString();
  if (grouped) return <FileInfoCard node={node} details={details} directory={directory} unavailable={unavailable} summary={summary} content={metadata && <MediaMetadata {...metadata} grouped />} />;
  return <div className="file-browser-file-details" aria-label="文件详细信息"><dl>
    <dt>名称</dt><dd>{node.split("/").pop()}</dd>
    <dt>路径</dt><dd>{details?.path || node}</dd>
    <dt>类型</dt><dd>{(details?.directory ?? directory) ? "目录" : node.includes(".") ? node.split(".").pop()!.toUpperCase() + " 文件" : "文件"}</dd>
    {details && <>{(showDirectoryEntrySize || !(details.directory ?? directory)) && <><dt>大小</dt><dd>{details.size.toLocaleString()} bytes{details.size >= 1024 ? `（${(details.size / 1024 / 1024).toFixed(2)} MiB）` : ""}{details.directory ? " · 目录条目本身，非递归总量" : ""}</dd></>}
      <dt>修改时间</dt><dd>{time(details.modifiedMs)}</dd><dt>创建时间</dt><dd>{time(details.createdMs)}</dd><dt>访问时间</dt><dd>{time(details.accessedMs)}</dd>
      {details.permissions !== undefined && <><dt>权限</dt><dd>{details.permissions}{details.readonly ? " · 只读" : ""}</dd></>}
    </>}
  </dl>{unavailable && <p role="status">部分文件信息暂不可读取，请检查目录授权或使用系统属性查看。</p>}{metadata && <MediaMetadata {...metadata} />}</div>;
}
