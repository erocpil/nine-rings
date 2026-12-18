import { Prec, RangeSet, RangeSetBuilder } from "@codemirror/state";
import { Decoration, GutterMarker, ViewPlugin, gutter, type EditorView, type ViewUpdate } from "@codemirror/view";

export interface SourceLineMark { start: number; end: number; kind: "added" | "modified" | "removed" }

class ChangeMarker extends GutterMarker {
  constructor(readonly kind: SourceLineMark["kind"]) { super(); }
  toDOM() {
    const bar = document.createElement("span");
    bar.className = "cm-source-change";
    bar.dataset.change = this.kind;
    return bar;
  }
}

const markers = { added: new ChangeMarker("added"), modified: new ChangeMarker("modified"), removed: new ChangeMarker("removed") };

export function sourceLineMarks(marks: readonly SourceLineMark[]) {
  const decorate = (view: EditorView) => {
    const builder = new RangeSetBuilder<Decoration>();
    const bars = new RangeSetBuilder<GutterMarker>();
    let last = 0;
    for (const visible of view.visibleRanges) {
      const first = view.state.doc.lineAt(visible.from).number;
      const end = view.state.doc.lineAt(visible.to).number;
      for (const mark of marks) {
        for (let number = Math.max(first, mark.start, last + 1); number <= Math.min(end, mark.end); number++) {
          const line = view.state.doc.line(number);
          builder.add(line.from, line.from, Decoration.line({ attributes: { "data-source-line-mark": mark.kind } }));
          bars.add(line.from, line.from, markers[mark.kind]);
          last = number;
        }
      }
    }
    return { lines: builder.finish(), bars: bars.finish() };
  };
  const plugin = ViewPlugin.fromClass(class {
    decorations;
    constructor(view: EditorView) { this.decorations = decorate(view); }
    update(update: ViewUpdate) { if (update.docChanged || update.viewportChanged) this.decorations = decorate(update.view); }
  }, { decorations: plugin => plugin.decorations.lines });
  // Place the bars at the sticky edge, independent of the number/fold order.
  return [plugin, Prec.lowest(gutter({
    class: "cm-source-changes",
    markers: view => view.plugin(plugin)?.decorations.bars ?? RangeSet.empty,
  }))];
}
