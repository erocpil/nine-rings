import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  Compartment,
  EditorSelection,
  EditorState,
  type TransactionSpec,
} from "@codemirror/state";
import { history, undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { copyToClipboard } from "../../src/lib/clipboard";
import { readClipboardContent } from "../../src/lib/clipboard-content";
import { sourceSelectionClipboard } from "../../src/lib/source-selection-clipboard";

vi.mock("../../src/lib/clipboard", () => ({ copyToClipboard: vi.fn() }));
vi.mock("../../src/lib/clipboard-content", () => ({
  readClipboardContent: vi.fn(),
}));

function editor(readonly = false, selection = EditorSelection.single(1, 4)) {
  const access = new Compartment();
  let state = EditorState.create({
    doc: "(one) two",
    selection,
    extensions: [
      EditorState.allowMultipleSelections.of(true),
      access.of(EditorState.readOnly.of(readonly)),
      history(),
    ],
  });
  const dom = { isConnected: true };
  const target = {
    get state() {
      return state;
    },
    dom,
    composing: false,
    dispatch: (spec: TransactionSpec) => {
      state = state.update(spec).state;
    },
  };
  const view = target as unknown as EditorView;
  let active = true;
  return {
    view,
    target,
    access,
    deactivate: () => {
      active = false;
    },
    run: (action: Parameters<typeof sourceSelectionClipboard>[1]) =>
      sourceSelectionClipboard(view, action, () => active),
  };
}

describe("source clipboard commands", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(copyToClipboard).mockResolvedValue(undefined);
    vi.mocked(readClipboardContent).mockResolvedValue({
      text: "甲\r\n乙",
      html: "<b>ignored</b>",
    });
  });
  it("copies a readonly selection without editing or creating undo history", async () => {
    const { view, run } = editor(true);
    const state = view.state;
    await run("copy");
    expect(copyToClipboard).toHaveBeenCalledWith("one", {
      reportFailure: true,
    });
    expect(view.state).toBe(state);
    expect(undo(view)).toBe(false);
    await expect(run("cut")).rejects.toThrow("已变化");
    await expect(run("paste")).rejects.toThrow("已变化");
    expect(copyToClipboard).toHaveBeenCalledTimes(1);
    expect(readClipboardContent).not.toHaveBeenCalled();
  });
  it("does not clear the clipboard or delete a line for an empty selection", async () => {
    const { view, run } = editor(false, EditorSelection.single(1));
    await run("cut");
    await run("copy");
    expect(copyToClipboard).not.toHaveBeenCalled();
    await run("paste");
    expect(view.state.doc.toString()).toBe("(甲\n乙one) two");
    expect(view.state.selection.main.head).toBe(4);
  });
  it("cuts all nonempty ranges together in a single undoable change", async () => {
    const { view, run } = editor(
      false,
      EditorSelection.create([
        EditorSelection.range(1, 4),
        EditorSelection.cursor(5),
        EditorSelection.range(9, 6),
      ]),
    );
    await run("cut");
    expect(copyToClipboard).toHaveBeenCalledWith("one\ntwo", {
      reportFailure: true,
    });
    expect(view.state.doc.toString()).toBe("() ");
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("(one) two");
  });
  it("pastes plain text into the original range as one undoable change", async () => {
    const { view, run } = editor();
    await run("paste");
    expect(view.state.doc.toString()).toBe("(甲\n乙) two");
    expect(view.state.selection.main.empty).toBe(true);
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe("(one) two");
  });
  it("retains selected text when permission fails or there is no plain text", async () => {
    const { view, run } = editor();
    const state = view.state;
    vi.mocked(copyToClipboard).mockRejectedValueOnce(new Error("write denied"));
    await expect(run("cut")).rejects.toThrow("write denied");
    vi.mocked(readClipboardContent)
      .mockRejectedValueOnce(new Error("read denied"))
      .mockResolvedValueOnce({ text: "", html: "<img />" });
    await expect(run("paste")).rejects.toThrow("read denied");
    await expect(run("paste")).rejects.toThrow("没有可粘贴");
    expect(view.state).toBe(state);
  });
  for (const action of ["cut", "paste"] as const) {
    for (const change of [
      "tab",
      "detached",
      "document",
      "selection",
      "composition",
      "readonly",
    ] as const) {
      it(`cancels ${action} when ${change} changes before clipboard access completes`, async () => {
        const { view, target, access, run, deactivate } = editor();
        const pending = run(action);
        if (change === "tab") deactivate();
        if (change === "detached") target.dom.isConnected = false;
        if (change === "document")
          view.dispatch({ changes: { from: 9, insert: "!" } });
        if (change === "selection") view.dispatch({ selection: { anchor: 0 } });
        if (change === "composition") target.composing = true;
        if (change === "readonly")
          view.dispatch({
            effects: access.reconfigure(EditorState.readOnly.of(true)),
          });
        const current = view.state;
        await expect(pending).rejects.toThrow("已变化");
        expect(view.state).toBe(current);
      });
    }
  }
});
