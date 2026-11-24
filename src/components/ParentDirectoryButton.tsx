import { FileEntryIcon } from "./FileEntryIcon";

export function ParentDirectoryButton({ className, onUp }: { className: string; onUp: () => void }) {
  return <button type="button" className={className} aria-label=".. 返回上一级" title="双击返回上一级"
    onClick={event => { if (event.detail === 0) onUp(); }} onDoubleClick={onUp}>
    <FileEntryIcon item={{ directory: true }} />
    <span>..</span>
  </button>;
}
