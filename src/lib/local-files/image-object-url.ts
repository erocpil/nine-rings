/** Desktop CSP and WKWebView's custom origin do not allow fetching blob: URLs.
 * Owners keep the bytes beside the URL so metadata and export can read them. */
const owned = new Map<string, Blob>();

export function createImageObjectUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  owned.set(url, blob);
  return url;
}

export function revokeImageObjectUrl(url: string) {
  owned.delete(url);
  URL.revokeObjectURL(url);
}

/** Read an owned object URL or a base64 data URL without a network request. */
export function localImageBlob(url: string): Blob | undefined {
  const blob = owned.get(url);
  if (blob) return blob;
  const match = /^data:(image\/[^;,]+)(?:;[^;,]*)*;base64,/i.exec(url.slice(0, 256));
  if (!match) return undefined;
  try {
    const binary = atob(url.slice(match[0].length));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: match[1].toLowerCase() });
  } catch {
    return undefined;
  }
}
