import { createImageObjectUrl } from "../../lib/local-files/image-object-url";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../../lib/runtime";
import { fileSegments, sameLocalFileFingerprint, type FileDecodeMode, type FileRoot, type LocalFileSnapshot } from "../../lib/local-files/file-model";
import { localFileService } from "../../lib/local-files/service";
import { localSourceCopy } from "../../lib/local-files/source-download";
import { checkReaderPreviewSize } from "../../lib/local-files/reader-preview-limits";
import type { LocalFileListOptions } from "../../lib/local-files/tree";

interface Profile { id: string; host: string; directory: string; readOnly: boolean; textEncodings?: boolean }
const profiles = new Map<string, Profile>();
export const isRemoteRoot = (id: string) => id.startsWith("workbench-remote-");
// The editor may mount before the first list of connections arrives.
export const supportsRemoteEncoding = (id: string) => !profiles.has(id) || profiles.get(id)?.textEncodings === true;

function remember(profile: Profile): FileRoot {
  profiles.set(profile.id, profile);
  const leaf = profile.directory.split(/[\\/]/).filter(Boolean).pop() ?? "/";
  return { id: profile.id, name: `${profile.host} · ${leaf}`, remoteHost: profile.host, remotePath: profile.directory };
}

async function remoteRoots() {
  return (await invoke<Profile[]>("workbench_remote_roots") ?? []).map(remember);
}

export async function connectRemote(host: string): Promise<FileRoot> {
  return remember(await invoke<Profile>("workbench_remote_connect", { host: host.trim() }));
}

export async function removeRemote(rootId: string) {
  await invoke("workbench_remote_remove", { rootId });
  profiles.delete(rootId);
}

async function request<T>(rootId: string, node: string, action: string, fields: object = {}, signal?: AbortSignal) {
  signal?.throwIfAborted();
  fileSegments(node);
  const result = await invoke<T>("workbench_remote_request", { rootId, request: { ...fields, action, node } });
  signal?.throwIfAborted();
  return result;
}

async function profile(rootId: string) {
  if (!profiles.has(rootId)) await remoteRoots();
  const found = profiles.get(rootId);
  if (!found) throw new Error("远程目录不可用，请在 Cross 中重新连接。");
  return found;
}

const unsupportedEncoding = "TEXT_ENCODING: 远程服务仅支持 UTF-8。请更新 cross-files-server 并重新连接。";

async function readRemote(rootId: string, node: string, encoding?: FileDecodeMode) {
  const scope = await profile(rootId);
  if (scope.textEncodings && encoding) {
    const result = await request<LocalFileSnapshot>(rootId, node, "readEncoded", { encoding });
    if (encoding !== "auto" && encoding !== (result.encoding ?? "utf-8")) throw new Error("TEXT_ENCODING: 远程文件编码与所选编码不符。");
    return result;
  }
  if (encoding && encoding !== "auto" && encoding !== "utf-8") throw new Error(unsupportedEncoding);
  return request<LocalFileSnapshot>(rootId, node, "read");
}

async function targetDigest(source: string, base: LocalFileSnapshot) {
  if (base.encoding && base.encoding !== "utf-8") {
    return invoke<string>("workbench_encoded_text_digest", { source, encoding: base.encoding, bom: base.bom, lineEnding: base.lineEnding });
  }
  const bytes = new TextEncoder().encode(localSourceCopy(source, base));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

const uncertain = new Map<string, { base: string; written: string }>();
async function saveRemote(rootId: string, node: string, source: string, base: LocalFileSnapshot) {
  const scope = await profile(rootId);
  if (scope.readOnly) throw new Error("远程目录是只读的。");
  const encoded = base.encoding && base.encoding !== "utf-8";
  if (encoded && !scope.textEncodings) throw new Error(unsupportedEncoding);
  const key = `${rootId}:${node}`;
  const pending = uncertain.get(key);
  if (pending) {
    const disk = await readRemote(rootId, node, base.encoding);
    uncertain.delete(key);
    if (pending.written && disk.revision === pending.written && disk.revision === await targetDigest(source, base)) return disk;
    if (disk.revision !== pending.base || disk.revision !== base.revision) throw new Error("STALE_REVISION: 远程文件版本已变化。");
  }
  try {
    return await request<LocalFileSnapshot>(rootId, node, encoded ? "writeEncoded" : "write", {
      ...(encoded ? { encoding: base.encoding } : {}),
      source, revision: base.revision, bom: base.bom, lineEnding: base.lineEnding,
    });
  } catch (cause) {
    if (!String(cause).includes("REMOTE_WRITE_UNKNOWN:")) throw cause;
    const written = await targetDigest(source, base).catch(() => "");
    uncertain.set(key, { base: base.revision, written });
    const disk = await readRemote(rootId, node, base.encoding).catch(() => null);
    if (written && disk?.revision === written) { uncertain.delete(key); return disk; }
    if (disk && disk.revision !== base.revision) {
      uncertain.delete(key);
      throw new Error("STALE_REVISION: 远程文件版本已变化。");
    }
    throw new Error("保存回执缺失，编辑内容已保留。请重新连接后核对远程文件再保存。");
  }
}

type Fingerprint = Awaited<ReturnType<typeof localFileService.stat>>;
async function readRemoteAsset(rootId: string, node: string, mime: string, signal?: AbortSignal) {
  const before = await request<Fingerprint>(rootId, node, "stat", {}, signal);
  checkReaderPreviewSize(mime, before.size);
  if (before.size > 32 * 1024 * 1024) throw new Error("远程预览最多读取 32 MiB。");
  const parts: ArrayBuffer[] = [];
  for (let offset = 0; offset < before.size;) {
    const count = Math.min(before.size - offset, 1024 * 1024);
    const bytes = await request<number[]>(rootId, node, "preview", { offset, length: count }, signal);
    if (bytes.length !== count) throw new Error("预览读取期间远程文件已变化。");
    parts.push(Uint8Array.from(bytes).buffer);
    offset += count;
  }
  const after = await request<Fingerprint>(rootId, node, "stat", {}, signal);
  if (!sameLocalFileFingerprint(before, after)) throw new Error("预览读取期间远程文件已变化。");
  return new Blob(parts, { type: mime });
}

async function remoteImage(rootId: string, node: string, signal?: AbortSignal) {
  const extension = node.split(".").pop()?.toLowerCase();
  const mime = ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
    svg: "image/svg+xml", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon", tif: "image/tiff",
    tiff: "image/tiff", heic: "image/heic", heif: "image/heif" } as Record<string, string>)[extension ?? ""];
  if (!mime) throw new Error("不支持的图片格式");
  return createImageObjectUrl(await readRemoteAsset(rootId, node, mime, signal));
}

export const workbenchFiles: typeof localFileService = {
  ...localFileService,
  async roots() {
    const roots = await localFileService.roots();
    return isTauriRuntime() ? [...roots, ...await remoteRoots().catch(() => [])] : roots;
  },
  canSaveOriginal: rootId => isRemoteRoot(rootId) ? profiles.get(rootId)?.readOnly === false : localFileService.canSaveOriginal(rootId),
  supportsDirectoryChanges: rootId => isRemoteRoot(rootId) || localFileService.supportsDirectoryChanges(rootId),
  watch: (rootId, node, file, signal, notify) => isRemoteRoot(rootId) ? Promise.resolve(false) : localFileService.watch(rootId, node, file, signal, notify),
  list: (rootId, node = "", offset = 0, options?: LocalFileListOptions, signal?: AbortSignal) => isRemoteRoot(rootId)
    ? request(rootId, node, "list", { offset, options: options ?? {} }, signal)
    : localFileService.list(rootId, node, offset, options, signal),
  stat: (rootId, node) => isRemoteRoot(rootId) ? request(rootId, node, "stat") : localFileService.stat(rootId, node),
  digest: (rootId, node) => isRemoteRoot(rootId) ? request(rootId, node, "digest") : localFileService.digest(rootId, node),
  readSnapshot: (rootId, node, encoding) => isRemoteRoot(rootId) ? readRemote(rootId, node, encoding) : localFileService.readSnapshot(rootId, node, encoding),
  write: (rootId, node, source, base) => isRemoteRoot(rootId) ? saveRemote(rootId, node, source, base) : localFileService.write(rootId, node, source, base),
  resolveLink: (rootId, node) => isRemoteRoot(rootId) ? request(rootId, node, "resolveLink") : localFileService.resolveLink(rootId, node),
  async displayPath(rootId, node) {
    if (!isRemoteRoot(rootId)) return localFileService.displayPath(rootId, node);
    fileSegments(node);
    const { host, directory } = await profile(rootId);
    return `${host}:${node ? directory.replace(/\/$/, "") + "/" + node : directory}`;
  },
  async fileProperties(rootId, node, system = false) {
    if (!isRemoteRoot(rootId)) return localFileService.fileProperties(rootId, node, system);
    const details = await request<Awaited<ReturnType<typeof localFileService.fileProperties>>>(rootId, node, "details");
    return { ...details, path: `${(await profile(rootId)).host}:${details.path}` };
  },
  readPdfPreview: (rootId, node, signal) => isRemoteRoot(rootId)
    ? readRemoteAsset(rootId, node, "application/pdf", signal) : localFileService.readPdfPreview(rootId, node, signal),
  readEpubPreview: (rootId, node, signal) => isRemoteRoot(rootId)
    ? readRemoteAsset(rootId, node, "application/epub+zip", signal) : localFileService.readEpubPreview(rootId, node, signal),
  readZipPreview: (rootId, node, signal) => isRemoteRoot(rootId)
    ? readRemoteAsset(rootId, node, "application/zip", signal) : localFileService.readZipPreview(rootId, node, signal),
  readImageAsset: (rootId, node, signal, objectUrl) => isRemoteRoot(rootId)
    ? remoteImage(rootId, node, signal) : localFileService.readImageAsset(rootId, node, signal, objectUrl),
  readImagePreview: (rootId, node, signal) => isRemoteRoot(rootId)
    ? remoteImage(rootId, node, signal) : localFileService.readImagePreview(rootId, node, signal),
};
