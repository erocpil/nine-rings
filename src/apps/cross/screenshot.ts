import { invoke } from "@tauri-apps/api/core";
import { isLocalFileReadOnly } from "../../lib/local-files/access";
import { blobToBase64 } from "../../lib/storage/core";
import { isRemoteRoot } from "./remote-files";

export interface PictureTarget { rootId: string; node: string }

export function pictureName(now = new Date()) {
  const pair = (value: number) => String(value).padStart(2, "0");
  const date = [now.getFullYear(), pair(now.getMonth() + 1), pair(now.getDate())].join("");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pair).join("");
  return `Screenshot-${date}-${time}-${crypto.randomUUID().slice(0, 8)}.png`;
}

export async function savePicture(target: PictureTarget, png: Blob, folder?: string) {
  const { rootId, node: parent } = target;
  const name = pictureName();
  const node = [parent, folder, name].filter(Boolean).join("/");
  if (isRemoteRoot(rootId)) throw new Error("请先选择本地授权目录。");
  if (png.type !== "image/png" || png.size > 16 * 1024 * 1024) throw new Error("仅支持 16 MiB 以内的 PNG 截图。");
  const data = (await blobToBase64(png)).split(",")[1];
  if (isLocalFileReadOnly(rootId, node)) throw new Error("图片目标目录已设为只读。");
  const saved = await invoke<string>("workbench_create_png", { rootId, parent, folder, name, data });
  if (saved !== node) throw new Error("图片路径与目标不一致，请检查目录。");
  return { node, name };
}

export async function readClipboardPng() {
  if (!navigator.clipboard?.read) throw new Error("请在此窗口按 ⌘V 或 Ctrl+V 粘贴截图。");
  const items = await navigator.clipboard.read();
  const image = items.find(item => item.types.includes("image/png"));
  if (!image) throw new Error("剪贴板中没有 PNG 图片，请先复制截图。");
  return image.getType("image/png");
}

export type PictureStorage = "document" | "shared" | "inline";

export function pictureFolder(node: string, storage: PictureStorage): string | undefined {
  if (storage === "inline") return;
  const name = node.split("/").pop()!;
  const stem = name.lastIndexOf(".") > 0 ? name.slice(0, name.lastIndexOf(".")) : name;
  return storage === "shared" ? "assets" : stem + ".assets";
}

export async function pictureSource(png: Blob, document: PictureTarget | undefined, folder: string | undefined, available: number) {
  if (folder && document) {
    const parent = document.node.split("/").slice(0, -1).join("/");
    const prefix = encodeURIComponent(folder).replace(/\(/g, "%28").replace(/\)/g, "%29") + "/";
    if (prefix.length + 64 > available) throw new Error("文档已接近 4 MiB，无法插入截图链接。");
    const { name } = await savePicture({ rootId: document.rootId, node: parent }, png, folder);
    return prefix + name;
  }
  if (Math.ceil(png.size / 3) * 4 + 32 > available) throw new Error("内嵌截图将超过 4 MiB。请在已授权的本地目录中使用独立图片文件。");
  return blobToBase64(png);
}

export type CaptureMode = "region" | "window" | "full" | "flameshot";

export async function capturePng(mode: CaptureMode | "frozenWindow", delay: number, hide: boolean) {
  const bytes = await invoke<ArrayBuffer>("workbench_capture", { mode, delay, hide });
  if (!bytes?.byteLength) throw new Error("未取得截图。");
  return new Blob([bytes], { type: "image/png" });
}

export async function receiveCapture(ticket: string) {
  const bytes = await invoke<ArrayBuffer>("workbench_capture_receive", {
    ticket,
  });
  return new Blob([bytes], { type: "image/png" });
}

/** End the capture drag session after the receiver has saved or inserted the PNG. */
export async function acceptCapture(ticket: string) {
  await invoke("workbench_capture_accept", { ticket });
}
