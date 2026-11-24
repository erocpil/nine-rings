import type { PreviewSearchOptions } from "../lib/local-files/browser-preview";

export function ReaderSearchOptions({ format, value, onChange }: {
  format: "PDF" | "EPUB";
  value: PreviewSearchOptions;
  onChange(value: PreviewSearchOptions): void;
}) {
  return <>
    <button type="button" aria-label={`${format} 区分大小写`} title="区分大小写" aria-pressed={Boolean(value.matchCase)}
      onClick={() => onChange({ ...value, matchCase: !value.matchCase })}>Aa</button>
    <button type="button" aria-label={`${format} 全词匹配`} title="全词匹配" aria-pressed={Boolean(value.wholeWord)}
      onClick={() => onChange({ ...value, wholeWord: !value.wholeWord })}>全词</button>
  </>;
}
