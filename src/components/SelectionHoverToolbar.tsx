import {
  readEditorCommands,
  invokeEditorCommand,
} from "../lib/editor-command-surface";
import {
  SELECTION_HOVER_MOVE_EPS,
  measureSelectionHoverBudget,
  sameRangeBoundaries,
  selectionHoverAnchorRect,
} from "../lib/selection-hover-budget";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { selectionGroupOrder } from "./EditorToolGroup";
import { createPortal } from "react-dom";

interface Hover {
  toolbar: HTMLElement;
  range: Range;
  left: number;
  top: number;
  anchor: DOMRect;
}

/** Reuses actual host toolbar commands, selection guards and menus; no second editing implementation. */
export function SelectionHoverToolbar() {
  const [hover, setHover] = useState<Hover | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const active = useRef<Hover | null>(null);
  active.current = hover;
  useEffect(() => {
    let frame = 0,
      x = 0,
      y = 0,
      buttons = 0,
      hideTimer = 0,
      lastMoveX = Number.NaN,
      lastMoveY = Number.NaN;
    let budgetCache: {
      range: Range;
      allow: boolean;
    } | null = null;
    const clear = () => {
      window.clearTimeout(hideTimer);
      hideTimer = 0;
    };
    const withinHoverSurface = (target: EventTarget | null) =>
      target instanceof Element &&
      Boolean(
        host.current?.contains(target) ||
        target.closest(".menu-dropdown-list:popover-open, .block-action-menu"),
      );
    const hasOpenSubmenu = () =>
      Boolean(host.current?.querySelector('[aria-expanded="true"]'));
    const hide = () => {
      clear();
      budgetCache = null;
      // Closing this transient surface dismisses its submenus, not independent
      // tools such as source search/goto that move focus outside the selection.
      for (const button of active.current?.toolbar.querySelectorAll<HTMLButtonElement>(
        "button[aria-expanded=true]",
      ) ?? []) {
        if (
          !button.closest(".menu-dropdown-list") &&
          (button.closest(".menu-dropdown") ||
            button.getAttribute("aria-haspopup") === "menu")
        )
          button.click();
      }
      setHover(null);
    };
    const scheduleHide = () => {
      if (!hideTimer)
        hideTimer = window.setTimeout(() => {
          if (
            hasOpenSubmenu() ||
            withinHoverSurface(document.elementFromPoint(x, y))
          )
            clear();
          else hide();
        }, 160);
    };
    const budgetFor = (range: Range, editor: Element) => {
      if (budgetCache && sameRangeBoundaries(budgetCache.range, range)) {
        return budgetCache.allow;
      }
      const budget = measureSelectionHoverBudget(range, editor);
      budgetCache = { range: range.cloneRange(), allow: budget.allow };
      return budget.allow;
    };
    const update = () => {
      frame = 0;
      if (
        buttons ||
        !window.matchMedia("(min-width: 769px) and (pointer: fine)").matches
      )
        return;
      if (
        document.querySelector(
          ".editor-context-menu:not(.block-action-menu), .source-context-menu",
        )
      ) {
        hide();
        return;
      }
      const target = document.elementFromPoint(x, y);
      if (hasOpenSubmenu() || withinHoverSurface(target)) {
        clear();
        return;
      }
      // Leaving the editor chrome should not pay for selection geometry.
      if (
        !(target instanceof Element) ||
        !target.closest(".ProseMirror, .cm-content, .selection-hover-toolbar")
      ) {
        scheduleHide();
        return;
      }
      const selection = document.getSelection();
      const range =
        selection && !selection.isCollapsed && selection.rangeCount
          ? selection.getRangeAt(0)
          : null;
      if (!range) {
        scheduleHide();
        return;
      }
      const owner =
        range.commonAncestorContainer instanceof Element
          ? range.commonAncestorContainer
          : range.commonAncestorContainer.parentElement;
      const editor = owner?.closest(".ProseMirror, .cm-content");
      const toolbar = editor
        ?.closest(".note-editor, .markdown-document-view, .local-file-view")
        ?.querySelector<HTMLElement>(
          editor.classList.contains("cm-content")
            ? ".markdown-source-tools"
            : ".editor-menu, .document-reading-tools",
        );
      if (!editor || !toolbar || toolbar.closest("[inert]")) {
        scheduleHide();
        return;
      }
      if (!budgetFor(range, editor)) {
        if (active.current) hide();
        else scheduleHide();
        return;
      }
      if (!editor.contains(target)) {
        scheduleHide();
        return;
      }
      // Skip redundant geometry while the pointer stays nearly still on the
      // same allowed selection.
      if (
        active.current &&
        sameRangeBoundaries(active.current.range, range) &&
        Number.isFinite(lastMoveX) &&
        Math.abs(x - lastMoveX) < SELECTION_HOVER_MOVE_EPS &&
        Math.abs(y - lastMoveY) < SELECTION_HOVER_MOVE_EPS
      ) {
        clear();
        return;
      }
      let inside = false;
      const point = (
        document as Document & {
          caretRangeFromPoint?: (px: number, py: number) => Range | null;
        }
      ).caretRangeFromPoint?.(x, y);
      if (point) {
        try {
          inside = range.isPointInRange(point.startContainer, point.startOffset);
        } catch {
          inside = false;
        }
      } else {
        const caret = (
          document as Document & {
            caretPositionFromPoint?: (
              px: number,
              py: number,
            ) => { offsetNode: Node; offset: number } | null;
          }
        ).caretPositionFromPoint?.(x, y);
        if (caret) {
          try {
            inside = range.isPointInRange(caret.offsetNode, caret.offset);
          } catch {
            inside = false;
          }
        }
      }
      // Compact selections may still use the union box for leave detection once
      // the caret is known to sit inside the range (same as the previous path).
      const union = inside ? range.getBoundingClientRect() : null;
      if (
        !inside ||
        !union ||
        x < union.left - 1 ||
        x > union.right + 1 ||
        y < union.top - 1 ||
        y > union.bottom + 1
      ) {
        scheduleHide();
        return;
      }
      // Budget already rejected document-scale ranges, so the union box is safe
      // for chrome placement. Prefer a pointer-local caret only when the union
      // taller than the viewport (multi-screen but still under the span cap).
      const local = union.height > window.innerHeight
        ? selectionHoverAnchorRect(range, x, y)
        : null;
      const rect = local ?? union;
      clear();
      lastMoveX = x;
      lastMoveY = y;
      const next = {
        toolbar,
        range: range.cloneRange(),
        left: Math.max(8, rect.left),
        top: rect.top >= 50 ? rect.top - 42 : rect.bottom + 4,
        anchor: new DOMRect(rect.left, rect.top, Math.max(rect.width, 1), Math.max(rect.height, 1)),
      };
      setHover((current) =>
        current?.toolbar === toolbar &&
        current.left === next.left &&
        current.top === next.top &&
        sameRangeBoundaries(current.range, range) &&
        current.anchor.left === next.anchor.left &&
        current.anchor.top === next.anchor.top
          ? current
          : next,
      );
    };
    const move = (event: PointerEvent) => {
      x = event.clientX;
      y = event.clientY;
      buttons = event.buttons;
      // Retain the toolbar synchronously; deferred hit testing must not let a
      // previously queued leave timer detach a button just before its click.
      if (withinHoverSurface(event.target)) clear();
      if (!frame) frame = requestAnimationFrame(update);
    };
    const focus = (event: FocusEvent) => {
      if ((event.target as Element)?.closest("[role=dialog], .image-dialog"))
        hide();
    };
    document.addEventListener("focusin", focus);
    const selectionChanged = () => {
      budgetCache = null;
      if (
        document.getSelection()?.isCollapsed &&
        !hasOpenSubmenu() &&
        !(
          document.activeElement instanceof Element &&
          document.activeElement.closest(
            ".block-action-menu, .menu-dropdown-list",
          )
        )
      )
        hide();
    };
    const contextMenu = (event: MouseEvent) => {
      const toolbar = host.current;
      if (!toolbar?.contains(event.target as Node)) return;
      const range = active.current?.range;
      const owner =
        range?.commonAncestorContainer instanceof Element
          ? range.commonAncestorContainer
          : range?.commonAncestorContainer.parentElement;
      const editor = owner?.closest<HTMLElement>(".ProseMirror, .cm-content");
      if (!editor) return;
      // The floating selection toolbar may cover the selected text. Forward a
      // right click on it to the editor under the selection so the editor's
      // own context menu handles the selection without moving it to the toolbar.
      event.preventDefault();
      event.stopPropagation();
      editor.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: event.clientX,
          clientY: event.clientY,
          button: 2,
          buttons: 2,
        }),
      );
      hide();
    };
    const scroll = (event: Event) => {
      if (
        !host.current?.contains(event.target as Node) &&
        !(
          event.target instanceof Element &&
          event.target.closest(".block-action-menu")
        )
      )
        hide();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && active.current) {
        hide();
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("selectionchange", selectionChanged);
    document.addEventListener("contextmenu", contextMenu, true);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", hide);
    document.addEventListener("keydown", key);
    const menuObserver = new MutationObserver(() => {
      if (
        document.querySelector(
          ".editor-context-menu:not(.block-action-menu), .source-context-menu",
        )
      )
        hide();
    });
    menuObserver.observe(document.body, { childList: true, subtree: true });
    return () => {
      menuObserver.disconnect();
      document.removeEventListener("focusin", focus);
      cancelAnimationFrame(frame);
      clear();
      document.removeEventListener("pointermove", move);
      document.removeEventListener("selectionchange", selectionChanged);
      document.removeEventListener("contextmenu", contextMenu, true);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", hide);
      document.removeEventListener("keydown", key);
    };
  }, []);
  useLayoutEffect(() => {
    const container = host.current;
    if (!container || !hover) return;
    const clones = new Map<HTMLButtonElement, HTMLButtonElement>();
    const groups = new Map<Element, HTMLDivElement>();
    const dividers = new Map<string, HTMLSpanElement>();
    const position = () => {
      // Measure actual themed buttons, split groups and gaps; a button count
      // alone cannot account for differing labels, fonts or custom controls.
      const height = container.getBoundingClientRect().height;
      const selection = hover.anchor;
      const above = selection.top - height - 6;
      const below = selection.bottom + 6;
      const fixed = hover.toolbar.getBoundingClientRect();
      const roomAbove = above >= 8 && (!fixed.height || above >= fixed.bottom);
      // Beside a short first line keeps both the pinned tools and the start
      // of the next line clickable. Leave room for the primary commands.
      const side = selection.right + 8;
      const available = window.innerWidth - 8 - side;
      const beside =
        !roomAbove && available >= 320 && selection.height <= height * 2;
      container.style.maxWidth = beside ? `${Math.min(900, available)}px` : "";
      const width = container.getBoundingClientRect().width;
      const left = beside
        ? side
        : Math.min(hover.left, window.innerWidth - width - 8);
      const top = roomAbove
        ? above
        : beside
          ? Math.max(
              fixed.bottom + 4,
              selection.top + (selection.height - height) / 2,
            )
          : below + height <= window.innerHeight - 8
            ? below
            : above;
      container.style.left = `${Math.max(8, left)}px`;
      container.style.top = `${Math.max(8, Math.min(top, window.innerHeight - height - 8))}px`;
    };
    const refresh = () => {
      const next: HTMLButtonElement[] = [];
      const children: HTMLElement[] = [];
      const commands = readEditorCommands(hover.toolbar).map((command) => {
        const section =
          command.source.closest<HTMLElement>("[data-editor-tools]")?.dataset
            .editorTools ?? "";
        const rank = selectionGroupOrder.indexOf(section);
        return {
          command,
          section,
          rank: rank < 0 ? selectionGroupOrder.length : rank,
        };
      });
      let previous: string | undefined;
      for (const { command, section } of commands.sort(
        (a, b) => a.rank - b.rank,
      )) {
        if (previous !== undefined && section !== previous) {
          let divider = dividers.get(section);
          if (!divider) {
            divider = document.createElement("span");
            divider.className = "editor-tool-divider";
            divider.setAttribute("aria-hidden", "true");
            dividers.set(section, divider);
          }
          children.push(divider);
        }
        previous = section;
        const original = command.source;
        let button = clones.get(original);
        if (!button) {
          button = document.createElement("button");
          button.addEventListener("pointerdown", (event) => {
            if (event.button === 0) event.preventDefault();
          });
          button.addEventListener("mousedown", (event) =>
            event.preventDefault(),
          );
          const target = button;
          button.addEventListener("click", (event) => {
            event.stopPropagation();
            invokeEditorCommand(command, target);
          });
          clones.set(original, button);
        }
        // Update in place: replacing a pressed button between pointerdown and
        // click loses the click entirely (colors, size and clipboard included).
        const attributes = new Map(
          [...original.attributes]
            .filter(
              (attr) => !["id", "autofocus", "hidden"].includes(attr.name),
            )
            .map((attr) => [attr.name, attr.value]),
        );
        attributes.set(
          "class",
          `${original.className} menu-btn selection-hover-action`,
        );
        if (original.classList.contains("source-fold-level-trigger"))
          attributes.set(
            "class",
            attributes.get("class") + " toolbar-split-caret",
          );
        attributes.set(
          "aria-label",
          original.getAttribute("aria-label") ||
            original.title ||
            command.label,
        );
        for (const attr of [...button.attributes])
          if (!attributes.has(attr.name)) button.removeAttribute(attr.name);
        for (const [name, value] of attributes)
          if (button.getAttribute(name) !== value)
            button.setAttribute(name, value);
        if (button.innerHTML !== original.innerHTML)
          button.innerHTML = original.innerHTML;
        next.push(button);
        const owner = original.closest(
          ".toolbar-split-button, .source-fold-tool",
        );
        if (owner) {
          let group = groups.get(owner);
          if (!group) {
            group = document.createElement("div");
            group.className = "toolbar-split-button";
            groups.set(owner, group);
          }
          if (button.parentElement !== group) group.append(button);
          if (!children.includes(group)) children.push(group);
        } else children.push(button);
      }
      for (const [original, clone] of clones)
        if (!next.includes(clone)) {
          clone.remove();
          clones.delete(original);
        }
      for (const [owner, group] of groups)
        if (!children.includes(group)) {
          group.remove();
          groups.delete(owner);
        }
      for (const divider of dividers.values()) {
        if (!children.includes(divider)) divider.remove();
      }
      children.forEach((child, index) => {
        if (container.children[index] !== child)
          container.insertBefore(child, container.children[index] ?? null);
      });
    };
    refresh();
    position();
    const resize = new ResizeObserver(position);
    resize.observe(container);
    const observer = new MutationObserver(refresh);
    observer.observe(hover.toolbar, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "disabled",
        "aria-pressed",
        "aria-expanded",
        "class",
        "style",
        "title",
        "aria-label",
        "data-editor-tools",
        "hidden",
      ],
    });
    return () => {
      resize.disconnect();
      observer.disconnect();
      container.replaceChildren();
    };
  }, [hover]);
  return hover
    ? createPortal(
        <div
          ref={host}
          className="selection-hover-toolbar editor-menu toolbar-full toolbar-scrollable"
          role="toolbar"
          aria-label="选区编辑工具"
          style={{ left: hover.left, top: hover.top }}
        />,
        document.body,
      )
    : null;
}
