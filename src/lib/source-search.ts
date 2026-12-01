import { mountFloatingDocumentTool } from "./floating-document-tool";
import { currentEditorCommandAnchor } from "./editor-command-surface";
import { revealSourceTarget } from "./source-navigation-target";
import { EditorSelection, StateEffect, StateField } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  showPanel,
  type Panel,
  type ViewUpdate,
} from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import {
  selectNextOccurrence,
  selectSelectionMatches,
} from "@codemirror/search";
import {
  findTextMatches,
  initializeSearchRegex,
  searchPatternError,
  searchReplacement,
  type SearchOptions,
  type TextMatch,
} from "./search-matching";

import { isEditorLineJumpKeyEvent } from "./shortcuts";
import { canJumpInDocument } from "./document-jump-focus";

interface SourceSearch {
  open: boolean;
  gotoOpen: boolean;
  query: string;
  replacement: string;
  options: SearchOptions;
  matches: TextMatch[];
  active: number;
  error: string;
}
const changeSearch = StateEffect.define<Partial<SourceSearch>>();
const searchState = StateField.define<SourceSearch>({
  create: () => ({
    open: false,
    gotoOpen: false,
    query: "",
    replacement: "",
    options: {},
    matches: [],
    active: -1,
    error: "",
  }),
  update(value, transaction) {
    const patch = transaction.effects.find((effect) => effect.is(changeSearch));
    if (!patch && !transaction.docChanged) return value;
    const next = { ...value, ...(patch?.value ?? {}) };
    if (
      !transaction.docChanged &&
      patch &&
      Object.keys(patch.value).length > 0 &&
      Object.keys(patch.value).every(
        (key) => key === "active" || key === "replacement",
      )
    )
      return next;
    if (!next.open) return { ...next, matches: [], error: "" };
    try {
      const error =
        patch?.value.error ?? searchPatternError(next.query, next.options);
      const matches = error
        ? []
        : findTextMatches(
            transaction.newDoc.toString(),
            next.query,
            next.options,
          );
      return {
        ...next,
        matches,
        error,
        active: next.active < matches.length ? next.active : -1,
      };
    } catch {
      return {
        ...next,
        matches: [],
        active: -1,
        error: "正则匹配超出执行限制，请简化表达式。",
      };
    }
  },
  provide: (field) => [
    // One panel slot guarantees that switching tools removes the previous DOM.
    showPanel.from(field, (state) =>
      state.open ? createSearchPanel : state.gotoOpen ? createGotoPanel : null,
    ),
    EditorView.decorations.from(field, (state) =>
      Decoration.set(
        state.matches.map((match, index) =>
          Decoration.mark({
            class:
              index === state.active
                ? "cm-searchMatch cm-searchMatch-selected"
                : "cm-searchMatch",
          }).range(match.from, match.to),
        ),
        true,
      ),
    ),
  ],
});
function change(view: EditorView, patch: Partial<SourceSearch>) {
  view.dispatch({ effects: changeSearch.of(patch) });
}
export function closeSourceSearch(view: EditorView): boolean {
  if (!view.state.field(searchState).open) return false;
  change(view, { open: false });
  view.focus();
  return true;
}
export function openSourceSearch(view: EditorView): boolean {
  const selection = view.state.selection.main;
  const query = selection.empty
    ? view.state.field(searchState).query
    : view.state.sliceDoc(selection.from, selection.to);
  change(view, { open: true, gotoOpen: false, query });
  const input = view.dom.querySelector<HTMLInputElement>(
    '.cm-search input[name="search"]',
  );
  input?.focus({ preventScroll: true });
  input?.select();
  return true;
}
/** Presentation-only handoff for adjacent readonly preview files. Never carry
 * matches/offsets from a different document, and never store clipboard/body text. */
export interface SourceSearchPresentation { open: boolean; query: string; options: SearchOptions }
export function sourceSearchPresentation(view: EditorView): SourceSearchPresentation {
  const state = view.state.field(searchState);
  return { open: state.open, query: state.query, options: { ...state.options } };
}
export function restoreSourceSearchPresentation(view: EditorView, value: SourceSearchPresentation) {
  change(view, { open: value.open, gotoOpen: false, query: value.query, options: { ...value.options }, active: -1 });
}
export function sourcePanelOpen(
  state: EditorView["state"],
  panel: "search" | "goto",
): boolean {
  const value = state.field(searchState, false);
  return panel === "search" ? value?.open === true : value?.gotoOpen === true;
}
export function closeSourcePanels(view: EditorView): boolean {
  if (
    !sourcePanelOpen(view.state, "search") &&
    !sourcePanelOpen(view.state, "goto")
  )
    return false;
  change(view, { open: false, gotoOpen: false });
  view.focus();
  return true;
}
export function openSourceGoto(view: EditorView): boolean {
  if (!canJumpInDocument(view.dom)) return false;
  change(view, { open: false, gotoOpen: true });
  const input = view.dom.querySelector<HTMLInputElement>(
    '.cm-goto-line input[name="line"]',
  );
  input?.focus({ preventScroll: true });
  input?.select();
  return true;
}
export function toggleSourcePanel(
  view: EditorView,
  panel: "search" | "goto",
): boolean {
  return sourcePanelOpen(view.state, panel)
    ? closeSourcePanels(view)
    : panel === "search"
      ? openSourceSearch(view)
      : openSourceGoto(view);
}
function createGotoPanel(view: EditorView): Panel {
  const anchor = currentEditorCommandAnchor();
  let disposePosition: (() => void) | undefined;
  const dom = document.createElement("form");
  dom.className = "cm-goto-line source-tool-panel";
  retainPanelKeyboardFocus(dom, view);
  dom.setAttribute("aria-label", "源码跳转行");
  const title = document.createElement("div");
  title.className = "source-tool-panel-title";
  title.textContent = "跳转行";
  const row = document.createElement("div");
  row.className = "editor-find-row";
  const input = document.createElement("input");
  input.name = "line";
  input.type = "text";
  input.setAttribute("aria-label", "行号或位置");
  input.placeholder = "行号[:列]、+10、50%";
  input.value = String(
    view.state.doc.lineAt(view.state.selection.main.head).number,
  );
  const go = document.createElement("button");
  go.type = "submit";
  go.textContent = "跳转";
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "关闭";
  close.onclick = () => closeSourcePanels(view);
  const help = document.createElement("p");
  help.className = "source-tool-panel-help";
  help.textContent =
    "支持行号、相对行数和文档百分比；冒号后为列偏移（从 0 开始）。";
  const error = document.createElement("p");
  error.className = "search-pattern-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  dom.onsubmit = (event) => {
    event.preventDefault();
    if (view.composing || !canJumpInDocument(view.dom)) return;
    const match = /^([+-])?(\d+)?(:\d+)?(%)?$/.exec(input.value.trim());
    if (!match || (!match[2] && !match[3])) {
      error.textContent = "请输入行号或有效位置，如 12、12:3、+10、50%。";
      error.hidden = false;
      return;
    }
    const current = view.state.doc.lineAt(
      view.state.selection.main.head,
    ).number;
    const sign = match[1] === "-" ? -1 : 1;
    let number = match[2] ? Number(match[2]) : current;
    if (match[2] && match[4])
      number =
        Math.round((view.state.doc.lines * number) / 100) * sign +
        (match[1] ? current : 0);
    else if (match[2] && match[1]) number = current + sign * number;
    const line = view.state.doc.line(
      Math.max(1, Math.min(view.state.doc.lines, number)),
    );
    const offset = match[3]
      ? Math.min(line.length, Number(match[3].slice(1)))
      : 0;
    view.contentDOM.dispatchEvent(new Event("nr:editor-navigation"));
    view.dispatch({
      selection: EditorSelection.cursor(line.from + offset),
      effects: [
        ...revealSourceTarget(view.state, line.from + offset),
        changeSearch.of({ gotoOpen: false }),
        EditorView.scrollIntoView(line.from + offset, { y: "center" }),
      ],
    });
    view.focus();
  };
  dom.onkeydown = (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (isEditorLineJumpKeyEvent(event) || event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeSourcePanels(view);
    }
  };
  row.append(input, go, close);
  dom.append(title, row, help, error);
  return { dom, top: true,
    mount: () => { disposePosition = mountFloatingDocumentTool(dom.parentElement!, view.scrollDOM, anchor); },
    destroy: () => disposePosition?.(),
  };
}
function navigate(view: EditorView, direction: number) {
  let state = view.state.field(searchState);
  if (!state.open && state.query) {
    try {
      const matches = findTextMatches(view.state.doc.toString(), state.query, state.options);
      state = { ...state, matches, active: -1 };
    } catch { return; }
  }
  if (!state.matches.length) return;
  view.contentDOM.dispatchEvent(new Event("nr:editor-navigation"));
  const selection = view.state.selection.main;
  const caret = direction > 0 ? selection.to : selection.from;
  const next =
    state.active < 0
      ? direction > 0
        ? state.matches.findIndex((match) => match.from >= caret)
        : state.matches.filter((match) => match.from < caret).length - 1
      : state.active + direction;
  const active = direction > 0 && state.active < 0 && next < 0 ? 0 : (next + state.matches.length) % state.matches.length;
  const match = state.matches[active];
  view.dispatch({
    selection: EditorSelection.range(match.from, match.to),
    effects: [
      ...revealSourceTarget(view.state, match.from),
      changeSearch.of({ active }),
      EditorView.scrollIntoView(match.from, { y: "center" }),
    ],
  });
}
function replace(view: EditorView, all: boolean) {
  if (view.state.readOnly) return;
  const state = view.state.field(searchState);
  if (!state.matches.length || state.error) return;
  const targets = all
    ? state.matches
    : [state.matches[state.active < 0 ? 0 : state.active]];
  const changes = targets.map((match) => ({
    from: match.from,
    to: match.to,
    insert: searchReplacement(state.replacement, match, state.options),
  }));
  view.dispatch({
    changes,
    effects: changeSearch.of({ active: -1 }),
    userEvent: "input.replace",
    annotations: isolateHistory.of("full"),
  });
}
function retainPanelKeyboardFocus(dom: HTMLElement, view: EditorView) {
  dom.tabIndex = -1;
  dom.addEventListener("click", () => {
    if (dom.isConnected && !view.dom.contains(document.activeElement)) dom.focus({ preventScroll: true });
  });
}
function createSearchPanel(view: EditorView): Panel {
  const anchor = currentEditorCommandAnchor();
  let disposePosition: (() => void) | undefined;
  const dom = document.createElement("div");
  dom.className = "cm-search source-tool-panel";
  retainPanelKeyboardFocus(dom, view);
  dom.setAttribute("role", "search");
  dom.setAttribute("aria-label", "源码查找与替换");
  const row = document.createElement("div");
  row.className = "editor-find-row";
  const search = document.createElement("input");
  search.name = "search";
  search.placeholder = "查找";
  search.setAttribute("aria-label", "查找");
  search.oninput = () => change(view, { query: search.value, active: -1 });
  search.onkeydown = (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      navigate(view, event.shiftKey ? -1 : 1);
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeSourceSearch(view);
    }
  };
  const count = document.createElement("span");
  count.className = "editor-find-count";
  count.setAttribute("aria-live", "polite");
  const button = (label: string, action: () => void) => {
    const element = document.createElement("button");
    element.type = "button";
    element.textContent = label;
    element.setAttribute("aria-label", label);
    element.onclick = action;
    return element;
  };
  const previous = button("上一处", () => navigate(view, -1)),
    next = button("下一处", () => navigate(view, 1));
  previous.name = "prev";
  next.name = "next";
  row.append(
    search,
    count,
    previous,
    next,
    button("关闭", () => closeSourceSearch(view)),
  );
  const options = document.createElement("div");
  options.className = "editor-find-options";
  let destroyed = false;
  const optionInputs = new Map<keyof SearchOptions, HTMLInputElement>();
  for (const [key, name, title] of [
    ["caseSensitive", "case", "区分大小写"],
    ["wholeWord", "word", "全词匹配"],
    ["regex", "regexp", "正则表达式（Perl）"],
  ] as const) {
    const label = document.createElement("label"),
      input = document.createElement("input");
    input.type = "checkbox";
    input.name = name;
    input.onchange = () => {
      change(view, {
        options: {
          ...view.state.field(searchState).options,
          [key]: input.checked,
        },
        active: -1,
      });
      if (key === "regex" && input.checked)
        void initializeSearchRegex()
          .then(() => {
            if (!destroyed) change(view, {});
          })
          .catch((reason) => {
            if (!destroyed)
              change(view, { error: `正则引擎加载失败：${String(reason)}` });
          });
    };
    optionInputs.set(key, input);
    label.append(input, title);
    options.append(label);
  }
  const replacementRow = document.createElement("div");
  replacementRow.className = "editor-find-row";
  const replacement = document.createElement("input");
  replacement.name = "replace";
  replacement.placeholder = "替换为";
  replacement.setAttribute("aria-label", "替换为");
  replacement.oninput = () => change(view, { replacement: replacement.value });
  replacement.onkeydown = (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      replace(view, false);
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeSourceSearch(view);
    }
  };
  const replaceCurrent = button("替换", () => replace(view, false)),
    replaceAll = button("全部替换", () => replace(view, true));
  replaceCurrent.name = "replace";
  replaceAll.name = "replaceAll";
  replacementRow.append(replacement, replaceCurrent, replaceAll);
  const error = document.createElement("p");
  error.className = "search-pattern-error";
  error.setAttribute("role", "alert");
  const title = document.createElement("div");
  title.className = "source-tool-panel-title";
  title.textContent = "查找与替换";
  title.dataset.documentToolGrip = "";
  title.title = "拖动查找面板";
  dom.append(title, row, options, replacementRow, error);
  dom.onkeydown = (event) => {
    if (
      !event.defaultPrevented &&
      !event.isComposing &&
      event.key === "Escape"
    ) {
      event.preventDefault();
      event.stopPropagation();
      closeSourcePanels(view);
    }
  };
  const update = () => {
    const state = view.state.field(searchState);
    search.value = state.query;
    replacement.value = state.replacement;
    count.textContent = state.query
      ? state.active >= 0
        ? `${state.active + 1}/${state.matches.length}`
        : `${state.matches.length} 处`
      : "";
    for (const [key, input] of optionInputs)
      input.checked = state.options[key] === true;
    error.textContent = state.error;
    error.hidden = !state.error;
    previous.disabled = next.disabled = !state.matches.length;
    replacementRow.hidden = view.state.readOnly;
    replaceCurrent.disabled = replaceAll.disabled =
      !state.matches.length || Boolean(state.error);
  };
  update();
  return {
    dom,
    top: true,
    mount: () => { disposePosition = mountFloatingDocumentTool(dom.parentElement!, view.scrollDOM, anchor); },
    update: (_update: ViewUpdate) => update(),
    destroy: () => {
      disposePosition?.();
      destroyed = true;
    },
  };
}
export const sourceSearchExtension = searchState;
export const sourceSearchKeymap = [
  { key: "Mod-f", run: openSourceSearch },
  { key: "Alt-f", run: openSourceSearch },
  { key: "Escape", run: closeSourcePanels },
  {
    key: "F3",
    run: (view: EditorView) => {
      navigate(view, 1);
      return true;
    },
  },
  {
    key: "Shift-F3",
    run: (view: EditorView) => {
      navigate(view, -1);
      return true;
    },
  },
  { key: "Mod-Shift-l", run: selectSelectionMatches },
  { key: "Alt-g", run: (view: EditorView) => toggleSourcePanel(view, "goto") },
  { key: "Mod-Alt-g", run: (view: EditorView) => toggleSourcePanel(view, "goto") },
  { key: "Mod-d", run: selectNextOccurrence, preventDefault: true },
];
