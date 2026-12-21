import { ToolbarIcon } from "./ToolbarIcon";

/** A shared icon toggle; the icon and tooltip describe the target mode. */
export function FileBrowserMarkdownMode({ rendered, onChange, disabled = false, format = "Markdown" }: { rendered: boolean; onChange: (rendered: boolean) => void; disabled?: boolean; format?: string }) {
  return <button type="button" className="btn-icon" aria-label={`切换到 ${format} ${rendered ? "源码" : "渲染"}`} title={rendered ? "查看源码" : "查看渲染结果"} aria-pressed={rendered} disabled={disabled} onClick={() => onChange(!rendered)}><ToolbarIcon name={rendered ? "sourceView" : "eye"} /></button>;
}
