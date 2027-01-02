import { browserPreviewKind, previewDiskVersion, QUICK_TEXT_PREVIEW_BYTES, QUICK_TEXT_PREVIEW_LENGTH, releaseBrowserPreview } from "./browser-preview";
import type { BrowserDirectoryHost, BrowserDirectoryProvider, BrowserPreview } from "./browser-contract";
import { MAX_SOURCE_BYTES } from "./file-model";
import type { LocalFileListOptions } from "./tree";
import { localAuthorizedFileLink } from "./markdown-links";

/** One read/preview/compare implementation for every application host. */
export function createBrowserDirectoryProvider(host: BrowserDirectoryHost): BrowserDirectoryProvider {
  const check = (signal: AbortSignal) => { signal.throwIfAborted(); host.assertActive(); };
  const textSnapshot = async (rootId: string, node: string, signal: AbortSignal) => {
    check(signal);
    const before = await host.files.stat(rootId, node);
    check(signal);
    if (before.size > MAX_SOURCE_BYTES) throw new Error("正文比较单文件最多 4 MiB");
    const snapshot = await host.files.readSnapshot(rootId, node);
    check(signal);
    const after = await host.files.stat(rootId, node);
    check(signal);
    if (before.size !== snapshot.size || before.modifiedMs !== snapshot.modifiedMs || before.size !== after.size || before.modifiedMs !== after.modifiedMs) throw new Error("正文读取期间文件已变化");
    return snapshot;
  };
  return {
    async watchDirectory(rootId, node, signal, notify) {
      check(signal);
      return host.files.watch?.(rootId, node, false, signal, notify) ?? false;
    },
    textSnapshot,
    digestByteLimit: () => host.files.digestByteLimit(),
    async contentDigest(rootId: string, node: string, signal: AbortSignal, binary = false) {
      check(signal);
      if (binary) { const result = await host.files.digest(rootId, node); check(signal); return result; }
      const snapshot = await textSnapshot(rootId, node, signal);
      return { size: snapshot.size, modifiedMs: snapshot.modifiedMs, digest: snapshot.revision };
    },
    async preview(rootId: string, node: string, signal: AbortSignal, watchDisk = false): Promise<BrowserPreview> {
      check(signal);
      const media = browserPreviewKind(node);
      if (media === "pdf" || media === "epub") {
        const read = media === "pdf" ? host.files.readPdfPreview : host.files.readEpubPreview;
        if (!read) throw new Error(`当前宿主不支持 ${media.toUpperCase()} 预览`);
        const disk = watchDisk ? previewDiskVersion(await host.files.stat(rootId, node)) : undefined;
        check(signal);
        const value = await read.call(host.files, rootId, node, signal);
        check(signal);
        return { kind: media, value, truncated: false, ...(disk ? { disk } : {}) };
      }
      const fingerprint = await host.files.stat(rootId, node);
      check(signal);
      if (media === "text" && fingerprint.size > QUICK_TEXT_PREVIEW_BYTES) throw new Error("此文本超过快速预览范围，可直接打开文件");
      if (media === "image") {
        const value = await (host.files.readImagePreview?.(rootId, node, signal) ?? host.files.readImageAsset(rootId, node, signal));
        try { check(signal); }
        catch (cause) { releaseBrowserPreview({ kind: "image", value }); throw cause; }
        return { kind: "image", value, truncated: false, ...(watchDisk ? { disk: previewDiskVersion(fingerprint) } : {}) };
      }
      const { source: value, size, modifiedMs, revision, bom, lineEnding, encoding } = await host.files.readSnapshot(rootId, node);
      check(signal);
      const truncated = value.length > QUICK_TEXT_PREVIEW_LENGTH;
      return {
        kind: "text", value: value.slice(0, QUICK_TEXT_PREVIEW_LENGTH), truncated,
        // `source` is normalized, so the original format travels separately.
        ...(lineEnding ? { format: { bom, lineEnding, encoding } } : {}),
        ...(watchDisk ? { disk: { size, modifiedMs, revision } } : {}),
        ...(truncated && /\.(?:md|markdown)$/i.test(node) ? { markdownSource: value } : {}),
      };
    },
    async page(rootId: string, node: string, offset: number, options: LocalFileListOptions, signal: AbortSignal) {
      check(signal);
      const page = await host.files.list(rootId, node, offset, options, signal);
      check(signal);
      return page;
    },
    async details(rootId: string, node: string, signal: AbortSignal) {
      check(signal);
      const value = await (host.files.fileProperties?.(rootId, node) ?? host.files.stat(rootId, node));
      check(signal); return value;
    },
    async properties(rootId: string, node: string, signal: AbortSignal) {
      check(signal);
      const value = await host.files.stat(rootId, node);
      check(signal);
      return value;
    },
    async resolveLink(rootId, node, signal) {
      check(signal);
      if (!host.files.resolveLink) throw new Error("当前文件来源不支持符号链接");
      const target = await host.files.resolveLink(rootId, node);
      check(signal);
      return target;
    },
    async open(rootId, rootName, node, signal, location, siblings) {
      check(signal);
      if (node.link) {
        if (!host.files.resolveLink) throw new Error("当前文件来源不支持符号链接");
        const target = await host.files.resolveLink(rootId, node.id);
        check(signal);
        if (target.directory) throw new Error("请在目录列表中打开此目录链接");
        await host.open({ rootId, rootName, node: target }, signal);
        return;
      }
      await host.open({ rootId, rootName, node, ...(location ? { location } : {}), ...(siblings ? { siblings } : {}) }, signal);
    },
    async openMarkdownLink(rootId, from, href, signal) {
      check(signal);
      const { node, fragment } = localAuthorizedFileLink(from, href);
      if (fragment && fragment.length > 4096) throw new Error("标题或锚点过长");
      const details = await host.files.stat(rootId, node);
      check(signal);
      await host.open({
        rootId, rootName: "本地文件",
        node: { ...details, id: node, name: node.split("/").pop()!, directory: false },
        ...(fragment ? { headingFragment: fragment } : {}),
      }, signal);
    },
  };
}
