import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ToolbarIcon } from "./ToolbarIcon";
import "../styles/editor-settings-groups.css";

type Section = { name: string; description?: string; content: ReactNode };

export function EditorSettingsGroups({ sections, query, onQuery, scrollOwner, pages }: {
  sections: Section[];
  query: string;
  onQuery: (query: string) => void;
  scrollOwner?: RefObject<HTMLDivElement | null>;
  pages?: { active: string | null; open: (name: string) => void; search: RefObject<HTMLInputElement> };
}) {
  const navigation = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const page = pages?.active;
  // The typography preview temporarily replaces this dialog. On remount
  // the selected page is still the focus target for the next Back action.
  const origin = useRef(page ? { name: page, scroll: 0 } : undefined);
  const index = pages && !page && !query.trim();
  const [matched, setMatched] = useState(() => sections.map(section => section.name));

  useLayoutEffect(() => {
    const box = body.current;
    if (!box || page === undefined) return;
    box.scrollTop = 0;
    if (!page && origin.current) {
      box.scrollTop = origin.current.scroll;
      const item = [...box.querySelectorAll<HTMLButtonElement>(".settings-category-card")]
        .find(button => button.getAttribute("aria-label") === origin.current?.name);
      item?.focus({ preventScroll: true });
      item?.scrollIntoView({ block: "nearest" });
      origin.current = undefined;
    }
  }, [page]);

  useLayoutEffect(() => {
    if (index) return;
    const terms = query.normalize("NFKC").toLocaleLowerCase().trim().split(/\s+/);
    const found: string[] = [];
    for (const group of body.current?.querySelectorAll<HTMLElement>("[data-editor-settings-section]") ?? []) {
      const name = group.dataset.editorSettingsSection ?? "";
      let hasMatch = false;
      for (const field of group.querySelectorAll<HTMLElement>("[data-settings-label]")) {
        const text = [name, field.dataset.settingsLabel, field.querySelector(".settings-desc")?.textContent].join(" ").normalize("NFKC").toLocaleLowerCase();
        const visible = terms.every(term => text.includes(term));
        field.hidden = !visible;
        hasMatch ||= visible;
      }
      group.hidden = !hasMatch;
      if (hasMatch) found.push(name);
    }
    setMatched(found);
  }, [index, page, query, sections]);

  const changeQuery = (value: string) => {
    const box = scrollOwner?.current ?? body.current;
    if (box) box.scrollTop = 0;
    onQuery(value);
  };

  const jump = (name: string) => {
    const box = scrollOwner?.current ?? body.current;
    const section = [...(body.current?.querySelectorAll<HTMLElement>("[data-editor-settings-section]") ?? [])].find(group => group.dataset.editorSettingsSection === name);
    if (!box || !section) return;
    const stickyHeight = scrollOwner ? navigation.current?.offsetHeight ?? 0 : 0;
    box.scrollTop += section.getBoundingClientRect().top - box.getBoundingClientRect().top - stickyHeight;
  };

  return <>
    {!page && <div ref={navigation} className="editor-settings-navigation" data-sticky={Boolean(scrollOwner) || undefined}>
      <input ref={pages?.search} type="search" className="settings-input" aria-label="查找编辑器设置" placeholder="查找编辑器设置" value={query} onChange={event => changeQuery(event.target.value)}
        onKeyDown={event => {
          if (!pages || !query || event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault(); event.stopPropagation(); changeQuery("");
        }} />
      {!pages && <nav aria-label="编辑器设置分组">{sections.map(({ name }) => <button type="button" key={name} disabled={!matched.includes(name)} onClick={() => jump(name)}>{name}</button>)}</nav>}
    </div>}
    <div ref={body} className="editor-settings-groups" data-scroll={scrollOwner ? undefined : true}>
      {index ? <nav className="settings-category-grid" aria-label="编辑器设置分组">
        {sections.map(({ name, description }) => <button type="button" key={name} className="settings-category-card"
          aria-label={name} aria-description={description} onClick={() => {
            origin.current = { name, scroll: body.current?.scrollTop ?? 0 };
            pages.open(name);
          }}>
          <span><strong>{name}</strong><small>{description}</small></span>
          <ToolbarIcon name="chevronRight" />
        </button>)}
      </nav> : <>
        {!matched.length && <p role="status">没有匹配的设置。</p>}
        {sections.filter(({ name }) => !page || name === page).map(({ name, content }) =>
          <section key={name} data-editor-settings-section={name} aria-label={name}>{!page && <h3>{name}</h3>}{content}</section>)}
      </>}
    </div>
  </>;
}
