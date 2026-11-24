import { MAX_SOURCE_BYTES, type FileNode } from "../../lib/local-files/file-model";

export function isWorkbenchMedia(name: string) {
  return /\.(png|jpe?g|gif|webp|svg|avif|bmp|ico|tiff?|heic|heif|pdf|epub)$/i.test(name);
}

/** Step within the current listing. Explicitly opened links use the provider's
 * authorization and resolution path instead of this raw listing snapshot. */
export function nextWorkbenchPreview(nodes: readonly FileNode[], current: string, direction: -1 | 1) {
  const index = nodes.findIndex(node => node.id === current);
  if (index < 0) return undefined;
  for (let at = index + direction; at >= 0 && at < nodes.length; at += direction) {
    const node = nodes[at];
    if (node.directory || node.link) continue;
    if (isWorkbenchMedia(node.name) || (node.size <= MAX_SOURCE_BYTES &&
        !/\.(zip|gz|tar|7z|rar|o|a|so|dll|exe|wasm|mp[34]|mov|avi|ttf|woff2?|dmg|iso)$/i.test(node.name))) return node;
  }
}
