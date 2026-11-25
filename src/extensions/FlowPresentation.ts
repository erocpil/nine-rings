import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { flowBlockAttributes } from "../lib/flow-presentation";
import { structuredCopySubject } from "../lib/structured-block-copy";

export const flowPresentationKey = new PluginKey<{
  level: number;
  decorations: DecorationSet;
}>("flowPresentation");
export const FlowPresentation = Extension.create<{ level: number }>({
  name: "flowPresentation",
  addOptions: () => ({ level: 0 }),
  addProseMirrorPlugins() {
    const build = (
      doc: Parameters<typeof flowBlockAttributes>[0],
      level: number,
    ) => {
      // Share the root-block presentation pass for flow styles and copy space.
      const attributes = flowBlockAttributes(doc, level);
      const decorations: Decoration[] = [];
      doc.forEach((node, pos) => {
        const flow = attributes.get(pos);
        const copy = structuredCopySubject(node);
        if (!flow && !copy) return;
        decorations.push(Decoration.node(pos, pos + node.nodeSize, copy
          ? { ...flow, class: [flow?.class, "structured-block-copy-space"].filter(Boolean).join(" ") }
          : flow!));
      });
      return DecorationSet.create(doc, decorations);
    };
    return [
      new Plugin({
        key: flowPresentationKey,
        state: {
          init: (_, state) => ({
            level: this.options.level,
            decorations: build(state.doc, this.options.level),
          }),
          apply: (tr, previous) => {
            const level = tr.getMeta(flowPresentationKey) ?? previous.level;
            return tr.docChanged || level !== previous.level
              ? { level, decorations: build(tr.doc, level) }
              : previous;
          },
        },
        props: {
          decorations: (state) =>
            flowPresentationKey.getState(state)?.decorations,
        },
      }),
    ];
  },
});
