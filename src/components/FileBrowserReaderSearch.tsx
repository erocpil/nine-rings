import type { ReactNode, RefObject } from "react";
import type { PreviewSearchOptions } from "../lib/local-files/browser-preview";
import { ReaderSearchOptions } from "./ReaderSearchOptions";

export function FileBrowserReaderSearch({
  format,
  input,
  query,
  options,
  onQuery,
  onOptions,
  ready,
  searching,
  status,
  onFind,
  onStop,
  results,
  activeHit,
  onSelect,
  onStep,
}: {
  format: "PDF" | "EPUB";
  input: RefObject<HTMLInputElement>;
  query: string;
  options: PreviewSearchOptions;
  onQuery(value: string): void;
  onOptions(value: PreviewSearchOptions): void;
  ready: boolean;
  searching: boolean;
  status: ReactNode;
  onFind(): void;
  onStop(): void;
  results: string[];
  activeHit: number;
  onSelect(index: number): void;
  onStep(direction: -1 | 1): void;
}) {
  const label = format === "PDF" ? "查找文本" : "全书查找";
  return (
    <>
      <form
        className="file-browser-reader-search"
        onSubmit={(event) => {
          event.preventDefault();
          onFind();
        }}
      >
        <input
          ref={input}
          aria-label={`${format} ${label}`}
          placeholder={label}
          value={query}
          onChange={(event) => onQuery(event.target.value)}
        />
        <ReaderSearchOptions
          format={format}
          value={options}
          onChange={onOptions}
        />
        <button type="submit" disabled={!ready || !query.trim()}>
          查找
        </button>
        {searching && (
          <button type="button" onClick={onStop}>
            停止查找
          </button>
        )}
        {query.trim() && <span role="status">{status}</span>}
      </form>
      {results.length > 0 && (
        <>
          <div className="file-browser-reader-search-step">
            <button
              type="button"
              aria-label={`${format} 上一处匹配`}
              onClick={() => onStep(-1)}
            >
              上一处
            </button>
            <button
              type="button"
              aria-label={`${format} 下一处匹配`}
              onClick={() => onStep(1)}
            >
              下一处
            </button>
          </div>
          <div
            className="file-browser-reader-results"
            aria-label={`${format} 查找结果`}
          >
            {results.map((result, index) => (
              <button
                type="button"
                key={index}
                aria-current={activeHit === index || undefined}
                onClick={() => onSelect(index)}
              >
                {result}
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );
}
