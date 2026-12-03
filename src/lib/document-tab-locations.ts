/** Use the shortest directory suffix that distinguishes each same-name tab. */
export function documentTabLocations(tabs: readonly { id: string; name: string; directory?: string; fallback: string }[]) {
  const hints = new Map<string, string>();
  const directories = tabs.map(tab => tab.directory?.split(/[\\/]/).filter(Boolean) ?? []);
  tabs.forEach((tab, index) => {
    const peers = tabs.flatMap((peer, at) => peer.name === tab.name && at !== index ? [directories[at]] : []);
    if (!peers.length) return;
    const parts = directories[index];
    const suffix = (path: string[], length: number) => path.slice(-length).join("/");
    for (let length = 1; length <= parts.length; length++) {
      const label = suffix(parts, length);
      if (peers.every(path => suffix(path, length) !== label)) {
        hints.set(tab.id, label);
        return;
      }
    }
    hints.set(tab.id, tab.fallback);
  });
  return hints;
}
