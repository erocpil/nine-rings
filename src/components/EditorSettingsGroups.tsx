import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import "../styles/editor-settings-groups.css";

type Section = { name: string; content: ReactNode };

export function EditorSettingsGroups({ sections, query, onQuery, scrollOwner }: {
  sections: Section[];
  query: string;
  onQuery: (query: string) => void;
  scrollOwner?: RefObject<HTMLDivElement | null>;
}) {
  const navigation = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [matched, setMatched] = useState(() => sections.map(section => section.name));

  useLayoutEffect(() => {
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
  }, [query, sections]);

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
    <div ref={navigation} className="editor-settings-navigation" data-sticky={Boolean(scrollOwner) || undefined}>
      <input type="search" className="settings-input" aria-label="查找编辑器设置" placeholder="查找编辑器设置" value={query} onChange={event => changeQuery(event.target.value)} />
      <nav aria-label="编辑器设置分组">{sections.map(({ name }) => <button type="button" key={name} disabled={!matched.includes(name)} onClick={() => jump(name)}>{name}</button>)}</nav>
    </div>
    <div ref={body} className="editor-settings-groups" data-scroll={scrollOwner ? undefined : true}>
      {!matched.length && <p role="status">没有匹配的设置。</p>}
      {sections.map(({ name, content }) => <section key={name} data-editor-settings-section={name} aria-label={name}><h3>{name}</h3>{content}</section>)}
    </div>
  </>;
}
