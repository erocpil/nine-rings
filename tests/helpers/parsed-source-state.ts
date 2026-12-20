import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState, type EditorStateConfig } from "@codemirror/state";
import { expect } from "vitest";

/** CodeMirror can yield during the initial parse. A standalone state needs
 * an update to publish the tree that an EditorView normally finishes. */
export function createParsedSourceState(config: EditorStateConfig) {
  const initial = EditorState.create(config);
  expect(ensureSyntaxTree(initial, initial.doc.length, 1000)).not.toBeNull();
  const state = initial.update({}).state;
  expect(syntaxTree(state).length).toBe(state.doc.length);
  return state;
}
