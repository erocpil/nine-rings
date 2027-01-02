import type { Editor } from "@tiptap/core";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { quoteTraceText, startHeadingTrace, type HeadingTrace } from "../lib/heading-input-trace";
import { isMacPlatform } from "../lib/shortcuts";

/** ProseMirror tidies composition DOM 20 ms after compositionend, and shape
 * based IMEs such as Wubi may commit and open the next composition in one
 * keystroke. Wait for that burst to settle before replacing the paragraph. */
export const HEADING_COMPOSITION_SETTLE_MS = 120;
const COMPOSITION_INPUT = /^(?:insertCompositionText|insertFromComposition|deleteCompositionText|deleteByComposition)$/;

/**
 * Promote Markdown-style headings only after their first real character is
 * committed. The stock `# ` input rule replaces the paragraph before an IME
 * composition begins, which cancels the composition in macOS WebKit and on
 * mobile browsers. Deferring this one transformation keeps the composing DOM
 * node stable while preserving the familiar Markdown shortcut.
 */
function pendingHeading(state: EditorState): { level: number; from: number; to: number; body: string } | null {
  const { $from } = state.selection;
  if ($from.parent.type.name !== "paragraph") return null;
  const text = $from.parent.textContent;
  const match = /^(#{1,6})[ \u00a0]+(?=\S)/u.exec(text);
  if (!match) return null;
  const prefixLength = match[0].length;
  const textStart = $from.start();
  return { level: match[1].length, from: textStart, to: textStart + prefixLength, body: text.slice(prefixLength) };
}

export function promoteDeferredHeading(editor: Editor): void {
  if (editor.isDestroyed || editor.view.composing) return;
  const pending = pendingHeading(editor.state);
  if (!pending) return;
  editor.chain().setNode("heading", { level: pending.level }).deleteRange({ from: pending.from, to: pending.to }).run();
}

/** True when a composition left only its Latin preedit behind. */
export function isRawPreedit(body: string, preedit: string): boolean {
  const code = preedit.trim();
  return /^[a-z'’ ]+$/i.test(code) && body.trim() === code;
}

function describeNode(node: Node | null | undefined): string {
  if (!node) return "-";
  if (node.nodeType !== 1) return `#text${quoteTraceText(node.textContent, 24)}`;
  const element = node as HTMLElement;
  return element.tagName.toLowerCase() + (element.classList?.length ? `.${[...element.classList].join(".")}` : "");
}

function describeBlock(editor: Editor): string {
  const { $from, from, to } = editor.state.selection;
  if (!$from.depth) return `sel=${from}-${to}`;
  const index = $from.index(0);
  const blocks: string[] = [];
  for (let at = Math.max(0, index - 1); at <= Math.min(editor.state.doc.childCount - 1, index + 1); at++) {
    const node = editor.state.doc.child(at);
    blocks.push(`${at === index ? "*" : ""}${at}:${node.type.name}${quoteTraceText(node.textContent)}`);
  }
  return `sel=${from}-${to} [${blocks.join(" ")}]`;
}

function describeDom(editor: Editor): string {
  const { $from } = editor.state.selection;
  const selection = editor.view.dom.ownerDocument.getSelection();
  const caret = `caret=${describeNode(selection?.anchorNode)}@${selection?.anchorOffset ?? "-"}`;
  const block = $from.depth ? editor.view.nodeDOM($from.before(1)) : null;
  if (!(block instanceof HTMLElement)) return caret;
  const style = getComputedStyle(block);
  return `${caret} dom=${block.outerHTML.slice(0, 600)} position=${style.position} isolation=${style.isolation}`;
}

/** Keep the composing paragraph intact until the IME has committed its text.
 * WebKit may write composition updates without ProseMirror's text-input
 * hook, so coordinate through the editor's final update event instead. */
export function bindDeferredHeadingInput(editor: Editor, options: { holdRawPreedit?: boolean } = {}): () => void {
  const root = editor.view.dom;
  // Touch keyboards compose ordinary Latin words, so holding is desktop-only.
  const holdRawPreedit = options.holdRawPreedit ?? (isMacPlatform() && navigator.maxTouchPoints < 2);
  let composing = false;
  let frame = 0;
  let timer = 0;
  let lastComposition = -Infinity;
  let preedit = "";
  let held = false;
  let trace: HeadingTrace | null = null;
  let traceIndex = -1;

  const flags = () => `ime=${composing ? 1 : 0}/${editor.view.composing ? 1 : 0}`;
  const liveTrace = () => {
    if (trace && (!trace.active() || Math.abs(editor.state.selection.$from.index(0) - traceIndex) > 2)) trace = null;
    return trace;
  };
  const log = (line: () => string) => {
    try { liveTrace()?.record(line()); } catch { /* Diagnostics never affect input. */ }
  };
  const ensureTrace = () => {
    const { $from } = editor.state.selection;
    if ($from.parent.type.name !== "paragraph" || !/^#{1,6}[ \u00a0]/u.test($from.parent.textContent)) return;
    if (liveTrace() && traceIndex === $from.index(0)) return;
    traceIndex = $from.index(0);
    const host = root.closest(".note-editor");
    trace = startHeadingTrace(`block=${traceIndex} holdRawPreedit=${holdRawPreedit} host=${quoteTraceText(host?.className, 200)}`);
    log(() => `start ${flags()} ${describeBlock(editor)} ${describeDom(editor)}`);
  };
  const cancel = () => {
    cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    frame = timer = 0;
  };
  const promote = (reason: string) => {
    const pending = pendingHeading(editor.state);
    held = false;
    preedit = "";
    if (!pending) return;
    promoteDeferredHeading(editor);
    log(() => `promote(${reason}) h${pending.level} ${flags()} ${describeBlock(editor)} ${describeDom(editor)}`);
  };
  const schedule = (attempt = 0) => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (composing || editor.isDestroyed) return;
      window.clearTimeout(timer);
      timer = 0;
      // ProseMirror may keep `view.composing` briefly after the browser's
      // final input event. Recheck rather than losing that final heading
      // conversion; never dispatch while the IME is still active.
      if (editor.view.composing) {
        if (attempt < 4) timer = window.setTimeout(() => schedule(attempt + 1), 24);
        else log(() => `give-up ${flags()}`);
        return;
      }
      const remaining = lastComposition + HEADING_COMPOSITION_SETTLE_MS - Date.now();
      if (remaining > 0) { timer = window.setTimeout(() => schedule(), remaining); return; }
      const pending = pendingHeading(editor.state);
      if (pending && holdRawPreedit && isRawPreedit(pending.body, preedit)) {
        // An interrupted composition can commit its code letters. Keep the
        // paragraph so the IME can still replace them.
        if (!held) log(() => `hold raw preedit ${quoteTraceText(preedit)} ${describeDom(editor)}`);
        held = true;
        return;
      }
      promote("settled");
    });
  };
  const onUpdate = ({ transaction }: { transaction: Transaction }) => {
    // Rich clipboard content is already parsed. Do not reinterpret a literal
    // "# " paragraph as typed Markdown after native or toolbar paste.
    if (transaction.getMeta("paste") || ["paste", "drop"].includes(transaction.getMeta("uiEvent"))) {
      cancel();
      return;
    }
    ensureTrace();
    schedule();
  };
  const onTransaction = ({ transaction }: { transaction: Transaction }) => log(() => {
    const meta = Object.keys((transaction as unknown as { meta?: object }).meta ?? {}).join(",");
    const steps = transaction.steps.map(step => step.toJSON().stepType).join(",");
    return `tr ${flags()} steps=${steps || "-"} composition=${transaction.getMeta("composition") ?? "-"} meta=${meta || "-"} ${describeBlock(editor)}`;
  });
  const onCompositionStart = (event: Event) => {
    ensureTrace();
    composing = true;
    held = false;
    preedit = "";
    lastComposition = Date.now();
    log(() => `compositionstart ${quoteTraceText((event as CompositionEvent).data)} ${flags()} ${describeDom(editor)}`);
  };
  const onCompositionUpdate = (event: Event) => {
    const data = (event as CompositionEvent).data;
    if (data) preedit = data;
    lastComposition = Date.now();
    log(() => `compositionupdate ${quoteTraceText(data)} ${flags()}`);
  };
  const onCompositionEnd = (event: Event) => {
    composing = false;
    lastComposition = Date.now();
    log(() => `compositionend ${quoteTraceText((event as CompositionEvent).data)} ${flags()} ${describeBlock(editor)} ${describeDom(editor)}`);
    schedule();
  };
  const onInput = (event: Event) => {
    const input = event as InputEvent;
    if (input.isComposing || COMPOSITION_INPUT.test(input.inputType ?? "")) lastComposition = Date.now();
    log(() => `${event.type} ${input.inputType} ${quoteTraceText(input.data)} isComposing=${input.isComposing ? 1 : 0} ${flags()}`);
  };
  const flush = (reason: string) => {
    if (composing || editor.isDestroyed || editor.view.composing || !(held || timer || frame)) return;
    cancel();
    promote(reason);
  };
  const onKey = (event: Event) => {
    const key = event as KeyboardEvent;
    const ime = key.isComposing || key.keyCode === 229 || key.key === "Process";
    log(() => `${event.type} ${quoteTraceText(key.key, 16)} code=${key.keyCode} isComposing=${key.isComposing ? 1 : 0} ${flags()}`);
    if (event.type !== "keydown") return;
    if (ime) { lastComposition = Date.now(); return; }
    // Leaving the paragraph would otherwise drop a conversion still waiting.
    if (key.key === "Enter" && !key.shiftKey && Date.now() - lastComposition > 50) flush("enter");
  };
  const onPointer = () => { if (held || Date.now() - lastComposition < 1000) flush("pointer"); };
  const onFocus = (event: Event) => log(() => `${event.type} ${flags()}`);

  const listeners: [string, (event: Event) => void][] = [
    ["compositionstart", onCompositionStart], ["compositionupdate", onCompositionUpdate], ["compositionend", onCompositionEnd],
    ["beforeinput", onInput], ["input", onInput], ["keydown", onKey], ["keyup", onKey],
    ["mousedown", onPointer], ["focus", onFocus], ["blur", onFocus],
  ];
  editor.on("update", onUpdate);
  editor.on("transaction", onTransaction);
  // Capture runs before ProseMirror, so an Enter flush precedes the split.
  for (const [type, listener] of listeners) root.addEventListener(type, listener, true);
  return () => {
    cancel();
    editor.off("update", onUpdate);
    editor.off("transaction", onTransaction);
    for (const [type, listener] of listeners) root.removeEventListener(type, listener, true);
  };
}
