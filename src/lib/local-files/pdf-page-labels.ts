export function resolvePdfPage(value: string, labels: readonly string[], count: number) {
  const input = value.trim();
  if (!input) return null;
  if (!input.startsWith("#")) {
    const exact = labels.flatMap((label, index) => label === input ? [index + 1] : []);
    const matches = exact.length ? exact : labels.flatMap((label, index) =>
      label.toLowerCase() === input.toLowerCase() ? [index + 1] : []);
    if (matches.length > 1) return "ambiguous";
    if (matches.length === 1) return matches[0]!;
  }
  if (!/^#?\d+$/.test(input)) return null;
  const page = Number(input.replace(/^#/, ""));
  return page >= 1 && page <= count ? page : null;
}
