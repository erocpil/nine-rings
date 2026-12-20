import { useId, useRef, useState, type RefObject } from "react";
import { WorkspaceDialog } from "./WorkspaceDialog";
import { ToolbarIcon } from "./ToolbarIcon";
import "../styles/file-browser-command-palette.css";

export interface FileBrowserCommand {
  id: string;
  label: string;
  detail: string;
  shortcut?: string;
  keywords?: string;
  state?: string;
  unavailable?: string;
  keepOpen?: boolean;
  actions?: { label: string; icon: "edit" | "close"; run: () => void }[];
  run: () => void;
}

interface FileBrowserPickerSection {
  id: string; label: string; emptyMessage: string; commands: FileBrowserCommand[];
}

export function FileBrowserCommandPalette({ commands, onClose, picker }: { commands: FileBrowserCommand[]; onClose: () => void; picker?: {
  title: string; placeholder: string; emptyMessage: string; current?: string | null; trigger: RefObject<HTMLElement | null>;
  sections?: FileBrowserPickerSection[]; initialSection?: string; message?: string; busy?: boolean;
} }) {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string>();
  const [sectionId, setSectionId] = useState(picker?.initialSection);
  const sections = picker?.sections;
  const section = sections?.find(item => item.id === sectionId) ?? sections?.[0];
  const changeSection = (id: string) => {
    setSectionId(id);
    setSelected(undefined);
    if (list.current) list.current.scrollTop = 0;
  };
  const terms = query.normalize("NFKC").toLocaleLowerCase().trim().split(/\s+/);
  const matches = (section?.commands ?? commands).filter(command => {
    const text = [command.label, command.detail, command.shortcut, command.keywords, command.state].join(" ").normalize("NFKC").toLocaleLowerCase();
    return terms.every(term => text.includes(term));
  });
  const enabled = matches.filter(command => !command.unavailable);
  const current = enabled.find(command => command.id === (selected ?? (!query ? picker?.current : undefined))) ?? enabled[0];
  const run = (command: FileBrowserCommand | undefined) => {
    if (!command || command.unavailable || picker?.busy) return;
    if (!command.keepOpen) onClose();
    command.run();
  };
  const content = <>
    <input ref={input} className="settings-input" aria-label={picker?.placeholder ?? "查找命令或目录"} aria-controls={listId}
        placeholder={picker?.placeholder ?? "查找命令、目录或工具"} value={query}
        onChange={event => { setQuery(event.target.value); setSelected(undefined); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") { event.preventDefault(); run(current); }
          if (!enabled.length || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
          event.preventDefault();
          const index = enabled.indexOf(current);
          const next = enabled[(index + (event.key === "ArrowUp" ? -1 : 1) + enabled.length) % enabled.length];
          setSelected(next.id);
          Array.from(list.current?.querySelectorAll("button") ?? []).find(button => button.dataset.command === next.id)?.scrollIntoView({ block: "nearest" });
        }} />
      {picker?.busy && <p role="status">正在打开…</p>}
      {picker?.message && <p role="alert">{picker.message}</p>}
      {!matches.length && <p role="status">{section?.emptyMessage ?? picker?.emptyMessage ?? "没有匹配的命令或目录。"}</p>}
      <div ref={list} id={listId} className="file-browser-command-results" role="group" aria-label="匹配结果" aria-busy={picker?.busy || undefined}>
        {matches.map(command => {
          const action = <button key={command.id} type="button" data-command={command.id}
            aria-label={picker ? command.label : undefined} aria-description={picker ? [command.detail, command.state].filter(Boolean).join(" · ") : undefined}
            aria-current={picker?.current === command.id ? "true" : undefined} title={command.keywords}
            data-current={command.id === current?.id} aria-disabled={Boolean(command.unavailable || picker?.busy)} onClick={() => run(command)}>
            <span>{command.label}</span>{command.shortcut && <kbd>{command.shortcut}</kbd>}{command.state && <span className="file-browser-command-state">{command.state}</span>}
            <small>{command.detail}{command.unavailable && ` · ${command.unavailable}`}</small>
          </button>;
          return command.actions?.length ? <div key={command.id} className="file-browser-command-row">
            {action}
            {command.actions.map(item => <button key={item.icon} type="button" className="btn-icon" disabled={picker?.busy}
              aria-label={item.label} title={item.label} onClick={() => { input.current?.focus({ preventScroll: true }); item.run(); }}><ToolbarIcon name={item.icon} /></button>)}
          </div> : action;
        })}
      </div>
  </>;
  return <WorkspaceDialog title={picker?.title ?? "命令面板"} className={section ? "file-browser-switcher-dialog" : undefined}
    onClose={onClose} initialFocusRef={input} restoreFocusRef={picker?.trigger} previewBackdrop>
    <div className="file-browser-command-palette">
      {sections && <div className="file-browser-picker-tabs" role="tablist" aria-label="文件切换范围">
        {sections.map((item, index) => <button key={item.id} type="button" id={`${listId}-${item.id}`} role="tab" aria-selected={item === section}
          aria-controls={`${listId}-panel`} tabIndex={item === section ? 0 : -1} onClick={() => changeSection(item.id)} onKeyDown={event => {
            const last = sections.length - 1;
            const next = { ArrowLeft: (index + last) % sections.length, ArrowRight: (index + 1) % sections.length, Home: 0, End: last }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            changeSection(sections[next].id);
            event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
          }}>{item.label}</button>)}
      </div>}
      {section ? <div className="file-browser-picker-panel" id={`${listId}-panel`} role="tabpanel" aria-labelledby={`${listId}-${section.id}`}>{content}</div> : content}
    </div>
  </WorkspaceDialog>;
}
