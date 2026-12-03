import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";

export interface SourceLineMark { start: number; end: number; kind: "added" | "modified" | "removed" }

export function sourceLineMarks(marks: readonly SourceLineMark[]) {
  const decorate = (view: EditorView) => {
    const builder = new RangeSetBuilder<Decoration>();
    let last = 0;
    for (const visible of view.visibleRanges) {
      const first = view.state.doc.lineAt(visible.from).number;
      const end = view.state.doc.lineAt(visible.to).number;
      for (const mark of marks) {
        for (let number = Math.max(first, mark.start, last + 1); number <= Math.min(end, mark.end); number++) {
          const line = view.state.doc.line(number);
          builder.add(line.from, line.from, Decoration.line({ attributes: { "data-source-line-mark": mark.kind } }));
          last = number;
        }
      }
    }
    return builder.finish();
  };
  return ViewPlugin.fromClass(class {
    decorations;
    constructor(view: EditorView) { this.decorations = decorate(view); }
    update(update: ViewUpdate) { if (update.docChanged || update.viewportChanged) this.decorations = decorate(update.view); }
  }, { decorations: plugin => plugin.decorations });
}
