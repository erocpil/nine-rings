import { createImageObjectUrl } from "./image-object-url";
import type { TransferProgress } from "./browser-operation-contract";
import { checkpointLocalFilePath, clearLocalFileSessions } from "./session";
import { isTauriRuntime } from "../runtime";
import { workspacePanels } from "../plugin-system/panel-registry";
import { pluginRuntime } from "../plugin-system/runtime";
import { clearLocalFileAccessRules, isLocalFileReadOnly, isLocalFileTreeReadOnly } from "./access";
import { DEFAULT_LOCAL_FILE_LIST, localFileTreeNodes, type LocalFileListOptions } from "./tree";
import { beginLocalFileWrite } from "./operation-lock";
import { checkReaderPreviewSize } from "./reader-preview-limits";
import { subscribeNativeFileChanges } from "./file-watch";
import { fileListMatcher } from "./file-list-filter";

import { fileSegments, MAX_SOURCE_BYTES, type FileRoot, type FileNode, type FilePage, type LocalFileSnapshot, type FileDecodeMode, type LocalFileFormat, type LocalFileFingerprint, type LocalFileDigest, type LocalFileDetails, type SaveAsResult } from "./file-model";
export { fileSegments, MAX_SOURCE_BYTES } from "./file-model";
export type { FileRoot, FileNode, FilePage, LocalFileSnapshot, LocalFileFingerprint, LocalFileDigest, SaveAsResult } from "./file-model";

export { resolveRelativeNode } from "./file-model";
function rejectControlCharacters(source: string) {
  for (let index = 0; index < source.length; index++) {
    const code = source.charCodeAt(index);
    if (code === 127 || (code < 32 && ![9, 10, 11, 12, 13].includes(code)))
      throw new Error("这是二进制或不支持的文本文件");
  }
}

export function decodeSource(bytes: Uint8Array): string {
  if (bytes.length > MAX_SOURCE_BYTES)
    throw new Error("本地文件最多打开 4 MiB");
  // Fatal decoding prevents binary/non-UTF-8 data from silently becoming replacement characters.
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("文件不是有效的 UTF-8 文本");
  }
  rejectControlCharacters(source);
  return source;
}

/** Align browser auto reads with native TextEncoding::Auto: UTF-8 and BOM UTF-16 only. */
export function decodeSourceAuto(bytes: Uint8Array): { source: string; encoding: "utf-8" | "utf-16le" | "utf-16be"; bom: boolean } {
  if (bytes.length > MAX_SOURCE_BYTES)
    throw new Error("本地文件最多打开 4 MiB");
  const utf16le = bytes[0] === 0xff && bytes[1] === 0xfe;
  const utf16be = bytes[0] === 0xfe && bytes[1] === 0xff;
  const utf8Bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  if (utf16le || utf16be) {
    let source: string;
    try {
      source = new TextDecoder(utf16le ? "utf-16le" : "utf-16be", { fatal: true }).decode(bytes);
    } catch {
      throw new Error("TEXT_ENCODING: 文件不是有效的 UTF-16 文本");
    }
    if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
    rejectControlCharacters(source);
    return { source, encoding: utf16le ? "utf-16le" : "utf-16be", bom: true };
  }
  const content = utf8Bom ? bytes.subarray(3) : bytes;
  return { source: decodeSource(content), encoding: "utf-8", bom: utf8Bom };
}
interface FileHandle {
  kind: "file";
  name: string;
  getFile(): Promise<File>;
  createWritable?(): Promise<{ write(data: string): Promise<void>; close(): Promise<void>; abort?(): Promise<void> }>;
  queryPermission?(options: { mode: "readwrite" }): Promise<PermissionState>;
  requestPermission?(options: { mode: "readwrite" }): Promise<PermissionState>;
  move?(destination: DirectoryHandle | string, name?: string): Promise<void>;
}
interface DirectoryHandle {
  kind: "directory";
  name: string;
  values(): AsyncIterable<DirectoryHandle | FileHandle>;
  getDirectoryHandle(name: string, options?: { create: boolean }): Promise<DirectoryHandle>;
  getFileHandle(name: string, options?: { create: boolean }): Promise<FileHandle>;
  queryPermission?(options: { mode: "readwrite" }): Promise<PermissionState>;
  requestPermission?(options: { mode: "readwrite" }): Promise<PermissionState>;
  move?(destination: DirectoryHandle | string, name?: string): Promise<void>;
}
const roots = new Map<
  string,
  { root: FileRoot; handle?: DirectoryHandle; files?: Map<string, File> }
>();
let generation = 0;
const assert = () => workspacePanels.assert(workspacePanels.getSnapshot().some(panel => panel.id === "files") ? "files" : "browser");
let nativeCorePromise: Promise<typeof import("@tauri-apps/api/core")> | undefined;
const nativeCore = () => nativeCorePromise ??= import("@tauri-apps/api/core").catch(error => { nativeCorePromise = undefined; throw error; });
async function native<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  const { invoke } = await nativeCore();
  return invoke<T>(command, args);
}
function guard() {
  const owner = assert(),
    version = generation;
  return () => {
    if (assert() !== owner || generation !== version)
      throw new Error("文件目录授权已变化，请重新打开");
  };
}
async function requestWritePermission(handle: DirectoryHandle, check: () => void) {
  let permission = await handle.queryPermission?.({ mode: "readwrite" });
  if (permission !== "granted") permission = await handle.requestPermission?.({ mode: "readwrite" });
  check();
  if (permission !== "granted") throw new Error("浏览器未授予目录写入权限");
}
function validateTextSize(source: string, base: LocalFileFormat | null) {
  if (base?.encoding && base.encoding !== "utf-8") {
    if (!isTauriRuntime()) throw new Error("此环境不支持按原编码保存，请另存为 UTF-8 副本。");
    // UTF-8 length is not a bound for CJK in UTF-16 or GB18030. The native
    // writer checks the actual encoded length including the BOM and newlines.
    if (source.length > MAX_SOURCE_BYTES) throw new Error("文件超过 4 MiB");
  } else if (new TextEncoder().encode(source).length > MAX_SOURCE_BYTES) throw new Error("文件超过 4 MiB");
}

export const localFileService = {
  digestByteLimit: () => (isTauriRuntime() ? 256 : 16) * 1024 * 1024,
  async digest(rootId: string, node: string): Promise<LocalFileDigest> {
    const check = guard();
    pluginRuntime.assert(assert(), "filesystem.files.read");
    if (!fileSegments(node).length) throw new Error("请选择普通文件");
    if (isTauriRuntime()) {
      const result = await native<LocalFileDigest>("local_files_digest", { rootId, node }); check(); return result;
    }
    const entry = roots.get(rootId);
    if (!entry) throw new Error("目录授权已失效");
    let file = entry.files?.get(node);
    if (entry.handle) {
      let dir = entry.handle; const parts = fileSegments(node);
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
      file = await (await dir.getFileHandle(parts[parts.length - 1]!)).getFile();
    }
    check();
    if (!file) throw new Error("文件已移动或不可访问");
    if (file.size > 16 * 1024 * 1024) throw new Error("Web 摘要比较单文件最多 16 MiB");
    const bytes = await file.arrayBuffer(); check();
    if (bytes.byteLength !== file.size) throw new Error("摘要读取期间文件变化");
    const hash = await crypto.subtle.digest("SHA-256", bytes); check();
    const after = await this.stat(rootId, node); check();
    if (after.size !== file.size || after.modifiedMs !== file.lastModified) throw new Error("摘要读取期间文件变化");
    return { ...after, digest: [...new Uint8Array(hash)].map(value => value.toString(16).padStart(2, "0")).join("") };
  },
  supportsDirectoryPicker: () =>
    isTauriRuntime() ||
    typeof (window as unknown as { showDirectoryPicker?: unknown })
      .showDirectoryPicker === "function",
  supportsExternalOpen: () => isTauriRuntime(),
  async openExternal(rootId: string, node: string, chooseApplication = false): Promise<boolean> {
    const check = guard(); fileSegments(node);
    if (!node || !isTauriRuntime()) throw new Error("系统打开仅适用于桌面版授权文件");
    const result = await native<boolean>("local_files_open_external", { rootId, node, chooseApplication });
    check(); return result;
  },
  async fileProperties(rootId: string, node: string, system = false): Promise<LocalFileDetails> {
    const check = guard(); fileSegments(node);
    if (isTauriRuntime()) {
      const result = await native<LocalFileDetails>("local_files_properties", { rootId, node, system });
      check(); return result;
    }
    const result = await this.stat(rootId, node); check();
    return { ...result, path: node, systemShown: false };
  },
  supportsSaveAs: () => isTauriRuntime() || typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === "function",
  canSaveOriginal: (rootId: string) => isTauriRuntime() || Boolean(roots.get(rootId)?.handle),
  supportsDirectoryChanges: (rootId: string) => isTauriRuntime() || Boolean(roots.get(rootId)?.handle),
  async watch(rootId: string, node: string, file: boolean, signal: AbortSignal, notify: (reset: boolean) => void) {
    if (!isTauriRuntime()) return false;
    const check = guard(); fileSegments(node);
    pluginRuntime.assert(assert(), "filesystem.files.read");
    return subscribeNativeFileChanges(signal, reset => {
      try { check(); } catch { return; }
      notify(reset);
    }, async watchId => {
      check();
      await native<void>("local_files_watch", { rootId, node, file, watchId });
    }, watchId => native<void>("local_files_unwatch", { watchId }));
  },
  canRename: (rootId: string) => isTauriRuntime() || Boolean(roots.get(rootId)?.handle),
  canTrash: () => isTauriRuntime(),
  canTransfer: () => isTauriRuntime(),
  async transfer(rootId: string, node: string, targetRootId: string, parent: string, requestedName: string, moving: boolean, onProgress?: (progress: TransferProgress) => void, signal?: AbortSignal): Promise<string> {
    const check = guard();
    pluginRuntime.assert(assert(), "filesystem.files.write");
    const name = requestedName.trim();
    if (!fileSegments(node).length || fileSegments(name).length !== 1) throw new Error("无效的源路径或目标名称");
    fileSegments(parent);
    if (isLocalFileReadOnly(targetRootId, parent) || isLocalFileReadOnly(targetRootId, [parent, name].filter(Boolean).join("/")) || (moving && isLocalFileTreeReadOnly(rootId, node))) throw new Error("READ_ONLY: 来源或目标被设置为只读");
    if (!isTauriRuntime()) throw new Error("双栏复制与跨目录移动需要桌面版；浏览器不提供排他创建保证");
    const { Channel, invoke } = await nativeCore();
    check();
    const transferId = signal ? crypto.randomUUID() : undefined;
    const stopped = () => new Error("TRANSFER_CANCELLED: 已停止传输，目标未发布。");
    if (signal?.aborted) throw stopped();
    let live = true;
    // An abort may reach the host before it registers the async request.
    // Retry once on the first progress event, then await the real write receipt.
    let registered = false;
    const stop = () => {
      if (!transferId || !live) return;
      void invoke<boolean>("local_files_cancel_transfer", { transferId }).catch(() => {});
    };
    let channel: import("@tauri-apps/api/core").Channel<TransferProgress> | undefined;
    if (onProgress) {
      channel = new Channel<TransferProgress>();
      let previousBytes = 0, previousFiles = 0, previousElapsed = 0;
      let previousPath = "", inFlight = 0;
      channel.onmessage = value => {
        if (!live || !value || typeof value.current !== "string" || (value.current !== node && !value.current.startsWith(`${node}/`)) || !["copying", "confirming", "failed"].includes(value.phase)
          || ![value.processedBytes, value.processedFiles, value.elapsedMs].every(number => Number.isSafeInteger(number) && number >= 0)
          || value.processedBytes < previousBytes || value.processedFiles < previousFiles || value.elapsedMs < previousElapsed) return;
        const partial = value.currentBytes !== undefined || value.currentSize !== undefined;
        const bytes = value.currentBytes ?? 0;
        if (partial && (!Number.isSafeInteger(value.currentBytes) || !Number.isSafeInteger(value.currentSize)
          || bytes < 0 || bytes > value.currentSize! || (value.current === previousPath && bytes < inFlight))) return;
        if (!registered) {
          registered = true;
          if (signal?.aborted) stop();
        }
        try {
          check(); fileSegments(value.current);
          previousPath = value.current; inFlight = bytes;
          previousBytes = value.processedBytes; previousFiles = value.processedFiles; previousElapsed = value.elapsedMs;
          onProgress(value);
        } catch { /* Presentation must never change the outcome of a disk write. */ }
      };
    }
    try {
      check();
      signal?.addEventListener("abort", stop, { once: true });
      const result = await invoke<string | { node: string; progress: TransferProgress }>("local_files_transfer", {
        rootId, node, targetRootId, parent, name, moving,
        ...(transferId ? { transferId } : {}), ...(channel ? { onProgress: channel } : {}),
      });
      check();
      if (typeof result === "string") return result;
      if (!result || typeof result.node !== "string") throw new Error("文件传输返回了无效结果，请核对目标文件。");
      channel?.onmessage(result.progress);
      return result.node;
    } finally {
      live = false;
      signal?.removeEventListener("abort", stop);
      if (channel) channel.onmessage = () => {};
    }
  },
  async create(rootId: string, parent: string, requestedName: string, directory: boolean): Promise<string> {
    const check = guard();
    pluginRuntime.assert(assert(), "filesystem.files.write");
    const name = requestedName.trim();
    if (fileSegments(name).length !== 1) throw new Error("请输入单个文件或目录名称");
    fileSegments(parent);
    if (isLocalFileReadOnly(rootId, parent)) throw new Error("READ_ONLY: 此目录被设置为只读");
    if (isTauriRuntime()) {
      const result = await native<string>("local_files_create", { rootId, parent, name, directory });
      check(); return result;
    }
    const root = roots.get(rootId)?.handle;
    if (!root) throw new Error("目录快照不能新建文件，请授权原目录");
    await requestWritePermission(root, check);
    let destination = root;
    for (const part of fileSegments(parent)) destination = await destination.getDirectoryHandle(part);
    // File System Access has no exclusive-create primitive; do not write or truncate an existing file.
    for await (const child of destination.values()) if (child.name === name) throw new Error("目标名称已存在，未覆盖");
    check();
    if (directory) await destination.getDirectoryHandle(name, { create: true });
    else await destination.getFileHandle(name, { create: true });
    check(); return parent ? `${parent}/${name}` : name;
  },
  async move(rootId: string, node: string, parent: string, requestedName: string): Promise<string> {
    const check = guard();
    pluginRuntime.assert(assert(), "filesystem.files.write");
    const name = requestedName.trim();
    if (fileSegments(name).length !== 1 || !fileSegments(node).length) throw new Error("不能移动授权根目录或使用无效名称");
    fileSegments(parent);
    if (parent === node || parent.startsWith(`${node}/`)) throw new Error("不能移动到自身或其子目录");
    if (isLocalFileTreeReadOnly(rootId, node) || isLocalFileReadOnly(rootId, parent)) throw new Error("READ_ONLY: 来源或目标被设置为只读");
    if (isTauriRuntime()) {
      const result = await native<string>("local_files_move", { rootId, node, parent, name });
      check(); return result;
    }
    const root = roots.get(rootId)?.handle;
    if (!root) throw new Error("目录快照不能移动文件，请授权原目录");
    await requestWritePermission(root, check);
    let destination = root;
    for (const part of fileSegments(parent)) destination = await destination.getDirectoryHandle(part);
    let sourceParent = root;
    const parts = fileSegments(node);
    for (const part of parts.slice(0, -1)) sourceParent = await sourceParent.getDirectoryHandle(part);
    let child: DirectoryHandle | FileHandle;
    try { child = await sourceParent.getDirectoryHandle(parts[parts.length - 1]!); }
    catch { child = await sourceParent.getFileHandle(parts[parts.length - 1]!); }
    if (!child.move) throw new Error("当前浏览器不支持安全移动；请使用系统文件管理器");
    for await (const entry of destination.values()) if (entry.name === name) throw new Error("目标名称已存在，未覆盖");
    check(); await child.move(destination, name); check();
    return parent ? `${parent}/${name}` : name;
  },
  async trash(rootId: string, node: string): Promise<void> {
    const check = guard();
    pluginRuntime.assert(assert(), "filesystem.files.write");
    if (!fileSegments(node).length) throw new Error("不能删除授权根目录");
    if (isLocalFileTreeReadOnly(rootId, node)) throw new Error("READ_ONLY: 此路径或其子项被设置为只读");
    if (!isTauriRuntime()) throw new Error("浏览器不支持系统回收站，请使用系统文件管理器");
    await native("local_files_trash", { rootId, node }); check();
  },
  async roots(): Promise<FileRoot[]> {
    const check = guard();
    const result = isTauriRuntime()
      ? await native<FileRoot[]>("local_files_roots")
      : [...roots.values()].map((entry) => entry.root);
    check();
    return result;
  },
  async displayPath(rootId: string, node: string): Promise<string> {
    const check = guard();
    const owner = assert();
    pluginRuntime.assert(owner, "filesystem.files.read");
    fileSegments(node);
    if (isTauriRuntime()) {
      const result = await native<string>("local_files_display_path", { rootId, node });
      check();
      return result;
    }
    const root = roots.get(rootId)?.root;
    if (!root) throw new Error("目录授权已失效");
    return [root.name, node].filter(Boolean).join("/");
  },
  async choose(): Promise<FileRoot | null> {
    const check = guard();
    if (isTauriRuntime()) {
      const root = await native<FileRoot | null>("local_files_choose");
      check();
      return root;
    }
    const picker = (
      window as unknown as {
        showDirectoryPicker?: (options: {
          mode: "read";
        }) => Promise<DirectoryHandle>;
      }
    ).showDirectoryPicker;
    if (!picker) throw new Error("当前浏览器不支持目录授权，请选择目录快照");
    let handle: DirectoryHandle;
    try {
      handle = await picker.call(window, { mode: "read" });
    } catch (error) {
      if ((error as DOMException).name === "AbortError") return null;
      throw error;
    }
    check();
    const root: FileRoot = {
      id: crypto.randomUUID(),
      name: handle.name,
      transient: true,
    };
    roots.set(root.id, { root, handle });
    return root;
  },
  addFiles(files: readonly File[]): FileRoot | null {
    assert();
    if (!files.length) return null;
    if (files.length > 10000)
      throw new Error("目录快照最多 10000 个文件，请选择更具体的目录");
    const entries = new Map<string, File>();
    const name = files[0].webkitRelativePath?.split("/")[0] || "所选文件";
    for (const file of files) {
      const path = file.webkitRelativePath
        ? file.webkitRelativePath.split("/").slice(1).join("/")
        : file.name;
      fileSegments(path);
      if (entries.has(path)) throw new Error("目录快照存在重复路径");
      entries.set(path, file);
    }
    const root: FileRoot = { id: crypto.randomUUID(), name, transient: true };
    roots.set(root.id, { root, files: entries });
    return root;
  },
  async remove(rootId: string) {
    const check = guard();
    await checkpointLocalFilePath(rootId, "");
    check();
    if (isTauriRuntime()) await native("local_files_remove", { rootId });
    check();
    generation++;
    roots.delete(rootId);
    clearLocalFileSessions(rootId);
    clearLocalFileAccessRules(rootId);
  },
  async rename(rootId: string, node: string, requestedName: string): Promise<{ root: FileRoot; nodeId: string }> {
    const check = guard();
    const owner = assert();
    pluginRuntime.assert(owner, "filesystem.files.write");
    if (isLocalFileReadOnly(rootId, node)) throw new Error("此路径被设置为只读");
    const name = requestedName.trim();
    if (!name || name === "." || name === ".." || /[\\/:\0]/.test(name))
      throw new Error("名称不能为空，也不能包含路径分隔符");
    fileSegments(node);
    if (isTauriRuntime()) {
      const result = await native<{ root: FileRoot; nodeId: string }>("local_files_rename", { rootId, node, name });
      check();
      return result;
    }
    const entry = roots.get(rootId);
    if (!entry) throw new Error("目录授权已失效");
    const nextNode = node ? `${node.slice(0, node.lastIndexOf("/") + 1)}${name}` : "";
    if (entry.handle) {
      let permission = await entry.handle.queryPermission?.({ mode: "readwrite" });
      if (permission !== "granted") permission = await entry.handle.requestPermission?.({ mode: "readwrite" });
      check();
      if (permission !== "granted") throw new Error("浏览器未授予目录写入权限，无法重命名");
      const parts = fileSegments(node);
      let parent = entry.handle;
      for (const part of parts.slice(0, -1)) parent = await parent.getDirectoryHandle(part);
      let child: DirectoryHandle | FileHandle = entry.handle;
      if (parts.length) {
        try { child = await parent.getDirectoryHandle(parts[parts.length - 1]!); }
        catch { child = await parent.getFileHandle(parts[parts.length - 1]!); }
      }
      if (!child.move) throw new Error("当前浏览器不支持在授权目录内重命名");
      await child.move(name);
      check();
      if (!node) {
        const root = { ...entry.root, name };
        roots.set(rootId, { ...entry, root });
        return { root, nodeId: "" };
      }
      return { root: entry.root, nodeId: nextNode };
    }
    const files = entry.files;
    if (!files) throw new Error("目录授权不可用");
    const prefix = node ? `${node}/` : "";
    const moved = [...files.entries()].filter(([path]) => node ? path === node || path.startsWith(prefix) : true);
    if (!moved.length) throw new Error("目录或文件已不存在");
    const replacement = new Map(files);
    for (const [path] of moved) replacement.delete(path);
    const oldParts = node.split("/");
    const oldName = oldParts[oldParts.length - 1] || entry.root.name;
    const newPrefix = node ? `${node.slice(0, node.length - oldName.length)}${name}` : "";
    for (const [path, file] of moved) {
      const target = node ? `${newPrefix}${path.slice(node.length)}` : path;
      if (replacement.has(target)) throw new Error("同名文件或目录已存在");
      replacement.set(target, file);
    }
    const root = !node ? { ...entry.root, name } : entry.root;
    roots.set(rootId, { ...entry, root, files: replacement });
    check();
    return { root, nodeId: nextNode };
  },
  async resolveLink(rootId: string, node: string): Promise<FileNode> {
    const check = guard();
    fileSegments(node);
    if (!isTauriRuntime()) throw new Error("当前文件来源不支持符号链接");
    const target = await native<FileNode>("local_files_resolve_link", { rootId, node });
    check();
    return target;
  },
  async list(rootId: string, node = "", offset = 0, options?: LocalFileListOptions, signal?: AbortSignal): Promise<FilePage> {
    const active = guard();
    const check = () => { signal?.throwIfAborted(); active(); };
    check();
    fileSegments(node);
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new Error("无效的分页位置");
    if (isTauriRuntime()) {
      const page = await native<FilePage>("local_files_list", {
        rootId,
        node,
        offset,
        ...(options ? { options } : {}),
      });
      check();
      return page;
    }
    const entry = roots.get(rootId);
    if (!entry) throw new Error("目录授权已失效，请重新选择目录");
    const nodes = new Map<string, FileNode>();
    if (entry.handle) {
      let dir = entry.handle;
      for (const part of fileSegments(node)) {
        dir = await dir.getDirectoryHandle(part);
        check();
      }
      let count = 0;
      const propertyReads: Array<{ node: FileNode; handle: FileHandle }> = [];
      const { minBytes, maxBytes, modifiedFrom, modifiedBefore, ...nameFilter } = options?.filter ?? {};
      const needsProperties = options?.sort.startsWith("size") || options?.sort.startsWith("modified")
        || [minBytes, maxBytes, modifiedFrom, modifiedBefore].some(value => value !== undefined);
      const matchesName = fileListMatcher(options?.query ?? "", options?.filterDirectories, nameFilter);
      for await (const child of dir.values()) {
        check();
        if (++count > 10000)
          throw new Error("单目录超过 10000 项，请选择更具体的目录");
        fileSegments(child.name);
        const value: FileNode = {
          id: node ? `${node}/${child.name}` : child.name,
          name: child.name,
          directory: child.kind === "directory",
          size: 0,
        };
        if (!(options ?? DEFAULT_LOCAL_FILE_LIST).showHidden && child.name.startsWith(".")) continue;
        if (!matchesName(value)) continue;
        nodes.set(child.name, value);
        if (child.kind === "file" && needsProperties) propertyReads.push({ node: value, handle: child });
      }
      let index = 0;
      await Promise.all(Array.from({ length: Math.min(4, propertyReads.length) }, async () => {
        while (index < propertyReads.length) {
          check();
          const item = propertyReads[index++];
          try {
            const file = await item.handle.getFile();
            check();
            item.node.size = file.size;
            item.node.modifiedMs = file.lastModified;
          } catch (cause) {
            check();
            // A file can disappear between enumerating its handle and reading metadata.
            if (!(cause instanceof DOMException) || cause.name !== "NotFoundError") throw cause;
            nodes.delete(item.node.name);
          }
        }
      }));
    } else {
      const prefix = node ? node + "/" : "";
      for (const [path, file] of entry.files ?? []) {
        if (!path.startsWith(prefix)) continue;
        const tail = path.slice(prefix.length),
          name = tail.split("/")[0];
        nodes.set(name, {
          id: prefix + name,
          name,
          directory: tail.includes("/"),
          size: file.size,
          modifiedMs: tail.includes("/") ? undefined : file.lastModified,
        });
      }
    }
    check();
    const sorted = localFileTreeNodes(nodes.values(), options ?? DEFAULT_LOCAL_FILE_LIST);
    return {
      nodes: sorted.slice(offset, offset + 200),
      next: offset + 200 < sorted.length ? offset + 200 : null,
    };
  },
  async readSnapshot(rootId: string, node: string, encoding?: FileDecodeMode): Promise<LocalFileSnapshot> {
    const check = guard();
    if (!fileSegments(node).length) throw new Error("请选择文件");
    let bytes: Uint8Array;
    if (isTauriRuntime()) {
      const result = await native<LocalFileSnapshot>("local_files_read", {
        rootId, node, ...(encoding ? { encoding } : {}),
      });
      check();
      if (encoding && encoding !== "auto" && (result.encoding ?? "utf-8") !== encoding) {
        throw new Error("TEXT_ENCODING: 当前文件服务不支持所选编码。");
      }
      return result;
    } else {
      if (encoding && encoding !== "auto" && encoding !== "utf-8") throw new Error("此环境仅支持 UTF-8 文本");
      const entry = roots.get(rootId);
      if (!entry) throw new Error("目录授权已失效");
      let file = entry.files?.get(node);
      if (entry.handle) {
        let dir = entry.handle;
        const parts = fileSegments(node);
        for (const part of parts.slice(0, -1))
          dir = await dir.getDirectoryHandle(part);
        file = await (
          await dir.getFileHandle(parts[parts.length - 1])
        ).getFile();
      }
      if (!file) throw new Error("文件已移动或不可访问");
      if (file.size > MAX_SOURCE_BYTES)
        throw new Error("本地文件最多打开 4 MiB");
      bytes = new Uint8Array(await file.arrayBuffer());
    }
    check();
    const decoded = encoding === "auto"
      ? decodeSourceAuto(bytes)
      : (() => {
          const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
          const content = bom ? bytes.subarray(3) : bytes;
          return { source: decodeSource(content), encoding: "utf-8" as const, bom };
        })();
    const sourceRaw = decoded.source;
    const withoutCrLf = sourceRaw.replace(/\r\n/g, "");
    const kinds = Number(sourceRaw.includes("\r\n")) + Number(withoutCrLf.includes("\n")) + Number(withoutCrLf.includes("\r"));
    const lineEnding = kinds > 1 ? "mixed" : sourceRaw.includes("\r\n") ? "crlf" : sourceRaw.includes("\r") ? "cr" : "lf";
    const source = sourceRaw.replace(/\r\n?/g, "\n");
    const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer);
    check();
    const revision = [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, "0")).join("");
    let modifiedMs = 0;
    try {
      const entry = roots.get(rootId);
      if (entry?.handle) {
        let dir = entry.handle;
        const parts = fileSegments(node);
        for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
        modifiedMs = (await (await dir.getFileHandle(parts[parts.length - 1]!)).getFile()).lastModified;
      } else modifiedMs = entry?.files?.get(node)?.lastModified ?? 0;
    } catch { /* file may disappear between the read and its timestamp */ }
    return { source, revision, bom: decoded.bom, lineEnding, modifiedMs, size: bytes.byteLength, encoding: decoded.encoding };
  },
  async stat(rootId: string, node: string): Promise<LocalFileFingerprint> {
    const check = guard(); fileSegments(node);
    if (isTauriRuntime()) {
      const result = await native<LocalFileFingerprint>("local_files_stat", { rootId, node });
      check(); return result;
    }
    const entry = roots.get(rootId); if (!entry) throw new Error("目录授权已失效");
    let file = entry.files?.get(node);
    if (entry.handle) {
      let dir = entry.handle; const parts = fileSegments(node);
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
      file = await (await dir.getFileHandle(parts[parts.length - 1]!)).getFile();
    }
    if (!file) throw new Error("文件已移动或不可访问");
    check(); return { size: file.size, modifiedMs: file.lastModified };
  },
  async read(rootId: string, node: string): Promise<string> { return (await this.readSnapshot(rootId, node)).source; },
  async write(rootId: string, node: string, source: string, base: LocalFileSnapshot): Promise<LocalFileSnapshot> {
    const finish = beginLocalFileWrite(rootId, node);
    try {
      const check = guard();
      if (isLocalFileReadOnly(rootId, node)) throw new Error("此本地文件当前为只读，请先切换为可编辑。");
      const owner = assert();
      pluginRuntime.assert(owner, "filesystem.files.write");
      validateTextSize(source, base);
      if (base.lineEnding === "mixed") throw new Error("文件包含混合换行符；为避免静默改写格式，请使用另存为副本");
      if (isTauriRuntime()) {
        const saved = await native<LocalFileSnapshot>("local_files_write", { rootId, node, source, expectedRevision: base.revision, bom: base.bom, lineEnding: base.lineEnding, ...(base.encoding ? { encoding: base.encoding } : {}) });
        check();
        return saved;
      }
      const entry = roots.get(rootId);
      if (!entry?.handle) throw new Error("目录快照不能保存原文件，请使用另存为");
      let permission = await entry.handle.queryPermission?.({ mode: "readwrite" });
      if (permission !== "granted") permission = await entry.handle.requestPermission?.({ mode: "readwrite" });
      check();
      if (permission !== "granted") throw new Error("浏览器未授予写入权限；可重新授权或另存为");
      let dir = entry.handle;
      const parts = fileSegments(node);
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
      const fileHandle = await dir.getFileHandle(parts[parts.length - 1]!);
      if (!fileHandle.createWritable) throw new Error("当前浏览器不支持写入；可使用另存为");
      const assertRevision = async () => {
        const disk = await fileHandle.getFile();
        if (disk.size > MAX_SOURCE_BYTES || disk.size !== base.size) throw new Error("STALE_REVISION: 磁盘文件已被外部修改");
        const hash = await crypto.subtle.digest("SHA-256", await disk.arrayBuffer());
        const revision = [...new Uint8Array(hash)].map(value => value.toString(16).padStart(2, "0")).join("");
        check();
        if (revision !== base.revision) throw new Error("STALE_REVISION: 磁盘文件已被外部修改");
      };
      await assertRevision();
      const normalized = source.replace(/\r\n?/g, "\n");
      const encoded = base.lineEnding === "crlf" ? normalized.replace(/\n/g, "\r\n") : base.lineEnding === "cr" ? normalized.replace(/\n/g, "\r") : normalized;
      const payload = (base.bom ? "\ufeff" : "") + encoded;
      const bytes = new TextEncoder().encode(payload);
      if (bytes.length > MAX_SOURCE_BYTES) throw new Error("按原换行格式保存后文件超过 4 MiB");
      const savedHash = await crypto.subtle.digest("SHA-256", bytes);
      const incoming = [...new Uint8Array(savedHash)].map(value => value.toString(16).padStart(2, "0")).join("");
      check();
      const writable = await fileHandle.createWritable();
      try {
        await writable.write(payload);
        await assertRevision();
        await writable.close();
      } catch (error) {
        try { await writable.abort?.(); } catch { /* Preserve the failure that prevented publication. */ }
        throw error;
      }
      check();
      const saved = await this.readSnapshot(rootId, node);
      if (saved.revision !== incoming) throw new Error("STALE_REVISION: 保存完成后磁盘文件再次变化");
      return saved;
    } finally { finish(); }
  },
  async saveAs(name: string, source: string, base: LocalFileFormat | null): Promise<SaveAsResult> {
    const check = guard();
    const owner = assert(); pluginRuntime.assert(owner, "filesystem.files.write");
    validateTextSize(source, base);
    if (isTauriRuntime()) {
      const result = await native<boolean>("local_files_save_as", { name, source, bom: base?.bom ?? false, lineEnding: base?.lineEnding ?? "lf", ...(base?.encoding ? { encoding: base.encoding } : {}) });
      check(); return result ? "saved" : "cancelled";
    }
    const picker = (window as unknown as { showSaveFilePicker?: (options: { suggestedName: string; types: Array<{ description: string; accept: Record<string, string[]> }> }) => Promise<{ createWritable(): Promise<{ write(data: string): Promise<void>; close(): Promise<void> }> }> }).showSaveFilePicker;
    if (!picker) return "unsupported";
    try {
      const handle = await picker.call(window, { suggestedName: name, types: [{ description: "文本文件", accept: { "text/plain": [`.${name.split(".").pop() || "txt"}`] } }] });
      const normalized = source.replace(/\r\n?/g, "\n");
      const text = (base?.lineEnding === "crlf" ? normalized.replace(/\n/g, "\r\n") : base?.lineEnding === "cr" ? normalized.replace(/\n/g, "\r") : normalized);
      if (new TextEncoder().encode((base?.bom ? "\ufeff" : "") + text).length > MAX_SOURCE_BYTES) throw new Error("另存后文件超过 4 MiB");
      const writable = await handle.createWritable();
      check();
      try { await writable.write((base?.bom ? "\ufeff" : "") + text); await writable.close(); }
      catch (error) { try { await writable.close(); } catch { /* preserve initial failure */ } throw error; }
      return "saved";
    } catch (error) {
      if ((error as DOMException).name === "AbortError") return "cancelled";
      throw error;
    }
  },
  async readZipPreview(rootId: string, node: string, signal?: AbortSignal): Promise<Blob> {
    if (!/\.zip$/i.test(node)) throw new Error("不是 ZIP 文件");
    return readPreviewAsset(rootId, node, "application/zip", signal, "blob");
  },
  async readEpubPreview(rootId: string, node: string, signal?: AbortSignal): Promise<Blob> {
    if (!/\.epub$/i.test(node)) throw new Error("不是 EPUB 文件");
    return readReaderArchive(rootId, node, "application/epub+zip", signal);
  },
  async readPdfPreview(rootId: string, node: string, signal?: AbortSignal): Promise<Blob> {
    if (!/\.pdf$/i.test(node)) throw new Error("不是 PDF 文件");
    return readReaderArchive(rootId, node, "application/pdf", signal);
  },
  async readImagePreview(rootId: string, node: string, signal?: AbortSignal): Promise<string> {
    return this.readImageAsset(rootId, node, signal, true);
  },
  async readImageAsset(rootId: string, node: string, signal?: AbortSignal, objectUrl = false): Promise<string> {
    const valid = guard(); const check = () => { signal?.throwIfAborted(); valid(); }; check(); fileSegments(node);
    const extension = node.split(".").pop()?.toLowerCase();
    const mime = ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon", tif: "image/tiff", tiff: "image/tiff", heic: "image/heic", heif: "image/heif" } as Record<string, string>)[extension ?? ""];
    if (!mime) throw new Error("不支持的图片格式");
    return readPreviewAsset(rootId, node, mime, signal, objectUrl);
  },


  release() {
    generation++;
    roots.clear();
  },
};


/** Shared authorized binary loader; only typed image/PDF entry points expose it. */
async function readReaderArchive(rootId: string, node: string, mime: string, signal?: AbortSignal) {
  const valid = guard();
  signal?.throwIfAborted();
  const before = await localFileService.stat(rootId, node);
  valid(); signal?.throwIfAborted();
  checkReaderPreviewSize(mime, before.size);
  return readPreviewAsset(rootId, node, mime, signal, "blob", before);
}

async function readPreviewAsset(rootId: string, node: string, mime: string, signal: AbortSignal | undefined, objectUrl: "blob", before?: LocalFileFingerprint): Promise<Blob>;
async function readPreviewAsset(rootId: string, node: string, mime: string, signal: AbortSignal | undefined, objectUrl: boolean, before?: LocalFileFingerprint): Promise<string>;
async function readPreviewAsset(rootId: string, node: string, mime: string, signal: AbortSignal | undefined, objectUrl: boolean | "blob", initial?: LocalFileFingerprint): Promise<string | Blob> {
  const valid = guard(); const check = () => { signal?.throwIfAborted(); valid(); }; check(); fileSegments(node);
  const encoded: string[] = [];
  const parts: ArrayBuffer[] = [];
  const append = async (bytes: Uint8Array) => {
    check();
    if (objectUrl) { parts.push(bytes.slice().buffer); await new Promise<void>(resolve => setTimeout(resolve, 0)); check(); return; }
    // Segment sizes are multiples of three: only the final segment may have Base64 padding.
    for (let offset = 0; offset < bytes.length; offset += 98304) {
      const chunk = bytes.subarray(offset, offset + 98304);
      let binary = "";
      for (let at = 0; at < chunk.length; at += 0x8000) binary += String.fromCharCode(...chunk.subarray(at, at + 0x8000));
      encoded.push(btoa(binary));
    }
    await new Promise<void>(resolve => setTimeout(resolve, 0)); check();
  };
  if (isTauriRuntime()) {
    const before = initial ?? await localFileService.stat(rootId, node); check();
    checkReaderPreviewSize(mime, before.size);
    for (let offset = 0; offset < before.size;) {
      check(); const length = Math.min(786432, before.size - offset);
      const result = await native<ArrayBuffer | number[]>("local_files_read_asset", { rootId, node, offset, length });
      check(); const chunk = result instanceof ArrayBuffer ? new Uint8Array(result) : new Uint8Array(result);
      if (chunk.length !== length) throw new Error("预览读取期间文件已变化");
      await append(chunk); offset += chunk.length;
    }
    const after = await localFileService.stat(rootId, node); check();
    if (before.size !== after.size || before.modifiedMs !== after.modifiedMs) throw new Error("预览读取期间文件已变化");
  } else {
    const entry = roots.get(rootId); if (!entry) throw new Error("目录授权已失效");
    let file = entry.files?.get(node);
    if (entry.handle) {
      let dir = entry.handle; const parts = fileSegments(node);
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
      file = await (await dir.getFileHandle(parts[parts.length - 1]!)).getFile();
    }
    if (!file) throw new Error("预览文件不可访问");
    check(); checkReaderPreviewSize(mime, file.size);
    // Keep real browser files backed by their Blob instead of copying all bytes
    // into JavaScript. Native IPC still validates the version across each read.
    if (objectUrl === "blob" && file instanceof Blob) return file.slice(0, file.size, mime);
    for (let offset = 0; offset < file.size; offset += 786432) {
      check(); const chunk = new Uint8Array(await file.slice(offset, offset + 786432).arrayBuffer()); check(); await append(chunk);
    }
  }
  check();
  return objectUrl === "blob" ? new Blob(parts, { type: mime }) : objectUrl ? createImageObjectUrl(new Blob(parts, { type: mime })) : `data:${mime};base64,${encoded.join("")}`;
}
