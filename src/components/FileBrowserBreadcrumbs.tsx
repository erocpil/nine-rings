import { useLayoutEffect, useRef, useState } from "react";
import { FileBrowserContextMenu } from "./FileBrowserContextMenu";
import type { NotesMenuTarget } from "./NotesContextMenu";

export function FileBrowserBreadcrumbs({ root, parts, enabled, compact, navigate }: {
  root: string; parts: readonly string[]; enabled: boolean; compact: boolean; navigate(node: string): void;
}) {
  const nav = useRef<HTMLElement>(null);
  const full = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [menu, setMenu] = useState<NotesMenuTarget | null>(null);
  const path = [root, ...parts].join(" / ");
  const last = parts.length - 1;
  useLayoutEffect(() => {
    if (!compact) return;
    const host = nav.current, trail = full.current;
    if (!host || !trail) return;
    const measure = () => {
      const style = getComputedStyle(host);
      const width = host.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      setCollapsed(last >= 0 && trail.getBoundingClientRect().width > width + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host); observer.observe(trail);
    return () => observer.disconnect();
  }, [compact, last]);

  const part = (name: string, index: number) => <button key={index} type="button" title={name} aria-label={name}
    aria-current={index === last ? "location" : undefined} disabled={!enabled} onClick={() => navigate(parts.slice(0, index + 1).join("/"))}>{name}</button>;
  return <nav ref={nav} className="file-browser-breadcrumb" aria-label="目录路径" title={path}
    data-compact-path={compact || undefined}>
    <div ref={full} className="file-browser-breadcrumb-trail" data-measure-only={collapsed || undefined}>
      {part(root, -1)}{parts.map(part)}
    </div>
    {collapsed && <div className="file-browser-breadcrumb-trail file-browser-breadcrumb-short">
      {part(root, -1)}
      {last > 0 && <button type="button" aria-label="中间路径" title={path} aria-haspopup="menu" aria-expanded={Boolean(menu)} onClick={event => {
        const trigger = event.currentTarget, position = trigger.getBoundingClientRect();
        setMenu(current => current ? null : { id: path, title: "中间路径", trigger, x: position.left, y: position.bottom });
      }}>…</button>}
      {part(parts[last], last)}
    </div>}
    {menu && menu.id === path && collapsed && <FileBrowserContextMenu label="中间路径" target={menu} ignoreTrigger close={() => setMenu(null)}
      actions={parts.slice(0, last).map((name, index) => ({ key: String(index), label: name, run: () => navigate(parts.slice(0, index + 1).join("/")) }))} />}
  </nav>;
}
