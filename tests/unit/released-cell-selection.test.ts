import { afterEach, expect, it, vi } from "vitest";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TableRow from "@tiptap/extension-table-row";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import {
  CellSelection,
  tableEditing,
  tableEditingKey,
} from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";
import {
  AlignedTableCell,
  AlignedTableHeader,
  ContentSizedTable,
} from "../../src/extensions/ContentSizedTable";
import { releasedCellSelection } from "../../src/extensions/ReleasedCellSelection";

const schema = getSchema([
  StarterKit,
  ContentSizedTable,
  TableRow,
  AlignedTableCell,
  AlignedTableHeader,
]);

function drag(reverse = false) {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    frames.push(callback),
  );
  const cells = ["first", "second"].map((text) =>
    schema.node("tableCell", null, [
      schema.node("paragraph", null, [schema.text(text)]),
    ]),
  );
  const doc = schema.node("doc", null, [
    schema.node("table", null, [schema.node("tableRow", null, cells)]),
  ]);
  const guard = releasedCellSelection();
  const first = 2,
    second = first + cells[0].nodeSize;
  const selection = CellSelection.create(
    doc,
    reverse ? second : first,
    reverse ? first : second,
  );
  let state = EditorState.create({
    doc,
    selection,
    plugins: [tableEditing(), guard],
  });
  const view = {
    get state() {
      return state;
    },
  } as EditorView;
  const release = (button = 0) =>
    guard.props.handleDOMEvents!.mouseup!.call(guard, view, {
      button,
    } as MouseEvent);
  const between = (from = selection.from + 1, to = selection.from + 3) =>
    guard.props.createSelectionBetween!.call(
      guard,
      view,
      doc.resolve(from),
      doc.resolve(to),
    );
  const mark = (pos: number) => {
    state = state.apply(state.tr.setMeta(tableEditingKey, pos));
  };
  return {
    selection,
    frames,
    guard,
    view,
    release,
    between,
    start: () => mark(selection.$anchorCell.pos),
    finish: () => mark(-1),
    caret: () => {
      state = state.apply(
        state.tr.setSelection(TextSelection.create(doc, first + 2)),
      );
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

for (const reverse of [false, true]) {
  it(`retains only the released head cell's DOM range through the next paint (reverse=${reverse})`, () => {
    const { start, release, finish, selection, frames, between } =
      drag(reverse);
    start();
    expect(release()).toBe(false);
    finish();
    expect(between()).toBe(selection);
    expect(between(selection.from + 3, selection.from + 1)).toBe(selection);
    expect(between(selection.from + 1, selection.from + 1)).toBeNull();
    expect(between(selection.from - 1, selection.from + 2)).toBeNull();
    expect(between(selection.from + 1, selection.to + 1)).toBeNull();
    frames.shift()!(0);
    expect(between()).toBe(selection);
    frames.shift()!(16);
    expect(between()).toBeNull();
  });
}

for (const event of ["pointerdown", "keydown", "blur"] as const) {
  it(`releases immediately on ${event}`, () => {
    const { start, release, finish, between, guard, view } = drag();
    start();
    release();
    finish();
    Reflect.apply(guard.props.handleDOMEvents![event]!, guard, [
      view,
      new Event(event),
    ]);
    expect(between()).toBeNull();
  });
}
it("ignores idle selections, secondary clicks and normal text selections", () => {
  const { start, release, between, caret, frames, guard, view } = drag();
  release();
  start();
  release(2);
  caret();
  release();
  guard.props.handleDOMEvents!.pointerdown!.call(
    guard,
    view,
    {} as PointerEvent,
  );
  expect(frames).toHaveLength(0);
  expect(between()).toBeNull();
});
