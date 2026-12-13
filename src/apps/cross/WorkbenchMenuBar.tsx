import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { nativeMenuSnapshot, runNativeMenuAction, subscribeNativeMenu } from "../../lib/native-menu-registry";
import { isMacPlatform } from "../../lib/shortcuts";
import { hasWorkbenchModal } from "./native-lifecycle";
import { menuShortcutLabel, workbenchMenus, type WorkbenchMenuEntry, type WorkbenchMenuRole } from "./menu-catalog";

const snapshot = () => JSON.stringify(nativeMenuSnapshot());
const sections = workbenchMenus;

function menuEntries(entries: WorkbenchMenuEntry[], role: WorkbenchMenuRole): WorkbenchMenuEntry[] {
  return entries.flatMap(entry => {
    if (entry.scope && entry.scope !== role) return [];
    if (!entry.items) return [entry];
    const items = menuEntries(entry.items, role);
    return items.some(item => !item.separator) ? [{ ...entry, items }] : [];
  }).filter((entry, index, filtered) => !entry.separator || (index > 0 && index < filtered.length - 1 && !filtered[index - 1].separator));
}

export function WorkbenchMenuBar({ role, onError }: { role: WorkbenchMenuRole; onError: (error: unknown) => void }) {
  const states = new Map((JSON.parse(useSyncExternalStore(subscribeNativeMenu, snapshot)) as ReturnType<typeof nativeMenuSnapshot>).map(state => [state.id, state]));
  const [open, setOpen] = useState<string>();
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const popup = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  const previousFocus = useRef<HTMLElement>();
  const menus = menuEntries(sections, role);
  const selected = menus.find(menu => menu.text === open);
  const dismiss = (restore = false) => {
    setOpen(undefined);
    if (restore) previousFocus.current?.focus({ preventScroll: true });
  };
  const show = (name: string) => {
    if (hasWorkbenchModal()) return;
    if (!open) {
      const active = document.activeElement;
      previousFocus.current = active instanceof HTMLElement ? active : undefined;
    }
    setOpen(open === name ? undefined : name);
  };
  useLayoutEffect(() => {
    const anchor = open && buttons.current.get(open);
    if (!anchor || !popup.current) return;
    const bounds = anchor.getBoundingClientRect();
    popup.current.style.maxHeight = `${Math.max(80, innerHeight - bounds.bottom - 10)}px`;
    const rect = popup.current.getBoundingClientRect();
    popup.current.style.left = `${Math.max(8, Math.min(bounds.left, innerWidth - rect.width - 8))}px`;
    popup.current.style.top = `${bounds.bottom + 3}px`;
    (popup.current.querySelector<HTMLButtonElement>("button:not(:disabled)") ?? popup.current).focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!nav.current?.contains(event.target as Node) && !popup.current?.contains(event.target as Node)) setOpen(undefined);
    };
    const resize = () => setOpen(undefined);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", resize);
    return () => { document.removeEventListener("pointerdown", outside, true); window.removeEventListener("resize", resize); };
  }, [open]);

  const render = (entry: WorkbenchMenuEntry, index: number) => {
    if (entry.separator) return <hr key={index} role="separator" />;
    if (entry.items) return <div key={entry.text} role="group" aria-label={entry.text}><div className="workbench-menu-section" aria-hidden="true">{entry.text}</div>{entry.items.map(render)}</div>;
    const id = entry.id!;
    const state = states.get(id);
    const label = id === "browser.hidden-files" ? "显示隐藏项（当前栏）" : entry.text;
    return <button key={id} type="button" role={entry.checkable ? "menuitemcheckbox" : "menuitem"}
      aria-checked={entry.checkable ? state?.checked ?? false : undefined} aria-label={label}
      disabled={!state?.enabled}
      onClick={() => {
        const input = previousFocus.current;
        dismiss();
        input?.focus({ preventScroll: true });
        if (hasWorkbenchModal() || (input?.matches("input,textarea,[contenteditable=true]") && !input.closest(".ProseMirror,.cm-editor") && /^(format|edit)\./.test(id))) return;
        void Promise.resolve().then(() => runNativeMenuAction(id)).catch(onError);
      }}>
      <span aria-hidden="true">{entry.checkable && state?.checked ? "✓" : ""}</span>{label}
      {entry.accelerator && <kbd aria-hidden="true">{menuShortcutLabel(entry.accelerator, isMacPlatform())}</kbd>}
    </button>;
  };
  return <nav ref={nav} className="workbench-menu-bar" aria-label="应用菜单">
    {menus.map(({ text }) => <button key={text} ref={element => { if (element) buttons.current.set(text!, element); else buttons.current.delete(text!); }} type="button"
      className="workbench-view-menu-trigger" aria-haspopup="menu" aria-expanded={open === text}
      onPointerDown={event => event.preventDefault()} onClick={() => show(text!)}
      onKeyDown={event => { if (event.key === "ArrowDown") { event.preventDefault(); show(text!); } }}>{text}</button>)}
    {selected && createPortal(<div ref={popup} role="menu" tabIndex={-1} aria-label={open} className="doc-context-menu workbench-view-menu"
      onKeyDown={event => {
        if (event.key === "Tab") { dismiss(true); return; }
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); dismiss(true); return; }
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault(); event.stopPropagation();
          const index = menus.findIndex(menu => menu.text === open);
          setOpen(menus[(index + menus.length + (event.key === "ArrowRight" ? 1 : -1)) % menus.length].text);
          return;
        }
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        const items = Array.from(popup.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
        if (!items.length) return;
        const index = items.findIndex(item => item === document.activeElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : index < 0 ? event.key === "ArrowDown" ? 0 : items.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      }}>{selected.items?.map(render)}</div>, document.body)}
  </nav>;
}
