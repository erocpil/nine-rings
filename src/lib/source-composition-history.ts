import { isolateHistory } from "@codemirror/commands";
import { EditorState, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/** A WebView can send compositionend before the first document change.
 * CodeMirror then tags even that first edit as a continuation, which would
 * unconditionally join it to the preceding edit, regardless of time or range. */
export function sourceCompositionHistory() {
  let start: EditorState["doc"] | null = null;
  return [
    EditorView.domEventObservers({
      compositionstart(_, view) {
        start = view.state.doc;
      },
    }),
    EditorState.transactionFilter.of((transaction) => {
      if (
        start !== transaction.startState.doc ||
        !transaction.docChanged ||
        transaction.annotation(Transaction.userEvent) !== "input.type.compose"
      )
        return transaction;
      // The first annotation wins. Keep the original selection, changes,
      // effects and annotations, and let subsequent IME updates stay together.
      return [
        {
          userEvent: "input.type.compose.start",
          annotations: isolateHistory.of("before"),
        },
        transaction,
      ];
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) start = null;
    }),
  ];
}
