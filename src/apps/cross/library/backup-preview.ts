import { validateBackup, type BackupRecord } from "../../../lib/backup-validation";
import { utf8Size } from "../../../lib/backup-measurement";
import { isWellFormedUnicode } from "../../../lib/unicode-text";
import { isEncrypted } from "../../../lib/document-crypto";
import { deltaToMarkdown } from "../../../lib/markdown-serializer";
import { normalizeStoragePath } from "../../../lib/storage/core";
import { LIBRARY_IMPORT_BYTES, LIBRARY_IMPORT_NODES, LIBRARY_SOURCE_BYTES, type ImportNode, type ImportPreview } from "./import-plan";

const validName = (name: string) => isWellFormedUnicode(name) && !/\p{Cc}/u.test(name);

function parseJson(source: string): unknown {
  try { return JSON.parse(source); }
  catch { throw new Error("无法解析 JSON，请选择 Nine Rings 导出的完整备份。"); }
}

function body(content: BackupRecord): Pick<ImportNode, "kind" | "source"> {
  const metadata = content.metadata as BackupRecord | undefined;
  if (metadata?.sourceFormat === "text" && typeof metadata.sourceText === "string")
    return { kind: "text", source: metadata.sourceText };
  if (typeof metadata?.markdownSource === "string") return { kind: "markdown", source: metadata.markdownSource };
  if (content.type === "doc" && !Array.isArray(content.content)) throw new Error("正文结构无效");
  const source = deltaToMarkdown(content, { preserveTableWidths: true });
  if (!source && Array.isArray(content.ops) && content.ops.some(op =>
    typeof op?.insert !== "string" || op.insert.trim())) throw new Error("正文转换失败");
  return { kind: "converted", source };
}

/** Reuse the application's backup validator but keep the storage API and
 * decrypted application state out of the Cross process. */
export function previewNineRingsBackup(value: unknown): ImportPreview {
  try { validateBackup(value); }
  catch (error) {
    // Some legacy fields are JSON strings. A native SyntaxError can quote the
    // selected file, including sensitive metadata that should never be shown.
    if (error instanceof SyntaxError) throw new Error("备份中的 JSON 字段无效。");
    throw error;
  }
  const nodes: ImportNode[] = [];
  const groups = new Map<string, string>();
  const excluded = new Set(value.protected_paths?.map(entry => entry.path));
  const skipped = { trashed: 0, protected: 0, oversized: 0, invalid: 0 };
  let bytes = 0;
  const append = (item: Omit<ImportNode, "id">, size: number) => {
    if (nodes.length >= LIBRARY_IMPORT_NODES) throw new Error("一次最多处理 50,000 个文档和目录节点。");
    bytes += utf8Size(item.title) + size;
    if (bytes > LIBRARY_IMPORT_BYTES) throw new Error("转换后的标题和正文超过 64 MiB，请分批导出。");
    const id = String(nodes.length);
    nodes.push({ id, ...item });
    return id;
  };
  for (const note of value.notes) {
    if (note.deleted_at || note.deletedAt) { skipped.trashed++; continue; }
    const content = (typeof note.content === "string" ? parseJson(note.content) : note.content) as BackupRecord;
    if (isEncrypted(content)) { skipped.protected++; continue; }
    const title = String(note.title || "").trim() || String(note.date || "").trim() || "未命名";
    if (title.length > 512 || Array.from(title).length > 256 || !validName(title)) { skipped.invalid++; continue; }
    const path = String(note.storagePath ?? note.storage_path ?? "");
    if (note.storagePath != null && note.storage_path != null && note.storagePath !== note.storage_path) {
      skipped.invalid++; continue;
    }
    let names: string[];
    try { names = path.trim() ? normalizeStoragePath(path).split("/") : []; }
    catch { skipped.invalid++; continue; }
    if (!names.every(validName)) { skipped.invalid++; continue; }
    const paths = names.map((_, i) => names.slice(0, i + 1).join("/"));
    if (paths.some(prefix => excluded.has(prefix))) { skipped.protected++; continue; }
    let result: ReturnType<typeof body>;
    try { result = body(content); }
    catch { skipped.invalid++; continue; }
    if (result.source.includes("\0") || !isWellFormedUnicode(result.source)) { skipped.invalid++; continue; }
    const size = utf8Size(result.source);
    if (size > LIBRARY_SOURCE_BYTES) { skipped.oversized++; continue; }
    let parentId: string | null = null;
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i];
      const id: string = groups.get(path) ?? append({ parentId, title: names[i], source: "", kind: "group" }, 0);
      groups.set(path, id);
      parentId = id;
    }
    append({ parentId, title, ...result }, size);
  }
  return { nodes, skipped };
}

export async function readLibraryBackup(file: Blob) {
  if (file.size > LIBRARY_IMPORT_BYTES) throw new Error("备份文件不能超过 64 MiB。");
  const data = await file.arrayBuffer();
  let source: string;
  try { source = new TextDecoder("utf-8", { fatal: true }).decode(data); }
  catch { throw new Error("请使用 UTF-8 编码的 JSON 备份。"); }
  return previewNineRingsBackup(parseJson(source));
}
