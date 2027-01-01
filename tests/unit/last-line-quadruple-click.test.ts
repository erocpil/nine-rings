import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import {
  clampLastLineQuadrupleClick,
  lineBoundsInTextblock,
} from "../../src/extensions/LastLineQuadrupleClick";

const schema = getSchema([StarterKit]);

function doc(content: unknown) {
  return schema.nodeFromJSON({ type: "doc", content });
}

describe("lineBoundsInTextblock", () => {
  it("keeps a non-final line's terminating newline", () => {
    const document = doc([
      { type: "codeBlock", content: [{ type: "text", text: "alpha\nomega" }] },
    ]);
    expect(lineBoundsInTextblock(document, 1)).toEqual({ from: 1, to: 7 });
  });

  it("drops a final newline that would select a trailing blank row", () => {
    const document = doc([
      {
        type: "codeBlock",
        content: [{ type: "text", text: "alpha\nomega\n" }],
      },
    ]);
    // Click inside "omega" — do not keep the newline that opens the blank row.
    expect(lineBoundsInTextblock(document, 1 + "alpha\n".length)).toEqual({
      from: 1 + "alpha\n".length,
      to: 1 + "alpha\nomega".length,
    });
  });
});

describe("clampLastLineQuadrupleClick", () => {
  it("keeps a code block last-line selection out of the trailing empty paragraph", () => {
    const document = doc([
      { type: "codeBlock", content: [{ type: "text", text: "alpha\nomega" }] },
      { type: "paragraph" },
      {
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "Next" }],
      },
    ]);
    const code = document.child(0);
    const lastLineStart = 1 + "alpha\n".length;
    const codeEnd = code.nodeSize - 1;
    expect(
      clampLastLineQuadrupleClick(
        document,
        lastLineStart,
        lastLineStart,
        codeEnd + 2,
      ),
    ).toEqual({
      from: lastLineStart,
      to: codeEnd,
    });
  });

  it("clamps a last content line that ends with a newline inside the code block", () => {
    const document = doc([
      { type: "codeBlock", content: [{ type: "text", text: "c\n" }] },
      { type: "paragraph" },
    ]);
    expect(clampLastLineQuadrupleClick(document, 1, 1, 3)).toEqual({
      from: 1,
      to: 2,
    });
  });

  it("leaves a first-line code selection unchanged", () => {
    const document = doc([
      { type: "codeBlock", content: [{ type: "text", text: "alpha\nomega" }] },
      { type: "paragraph" },
    ]);
    expect(clampLastLineQuadrupleClick(document, 1, 1, 7)).toBeNull();
  });

  it("clamps quote, paragraph, heading and list last lines the same way", () => {
    const quote = doc([
      {
        type: "blockquote",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "First" }] },
          { type: "paragraph", content: [{ type: "text", text: "Last" }] },
        ],
      },
      { type: "paragraph" },
    ]);
    const lastQuoteStart = quote.child(0).child(0).nodeSize + 2;
    const lastQuoteEnd = lastQuoteStart + "Last".length;
    expect(
      clampLastLineQuadrupleClick(
        quote,
        lastQuoteStart,
        lastQuoteStart,
        lastQuoteEnd + 2,
      ),
    ).toEqual({
      from: lastQuoteStart,
      to: lastQuoteEnd,
    });

    const paragraph = doc([
      { type: "paragraph", content: [{ type: "text", text: "Body" }] },
      { type: "paragraph" },
    ]);
    expect(clampLastLineQuadrupleClick(paragraph, 1, 1, 6)).toEqual({
      from: 1,
      to: 5,
    });

    const heading = doc([
      {
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "Title" }],
      },
      { type: "paragraph" },
    ]);
    expect(clampLastLineQuadrupleClick(heading, 1, 1, 7)).toEqual({
      from: 1,
      to: 6,
    });

    const list = doc([
      {
        type: "bulletList",
        content: [
          {
            type: "listItem",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "Item" }] },
            ],
          },
        ],
      },
      { type: "paragraph" },
    ]);
    expect(clampLastLineQuadrupleClick(list, 3, 3, 9)).toEqual({
      from: 3,
      to: 7,
    });
  });

  it("does not clamp when the following block is not an empty paragraph", () => {
    const document = doc([
      { type: "codeBlock", content: [{ type: "text", text: "omega" }] },
      {
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "Next" }],
      },
    ]);
    expect(clampLastLineQuadrupleClick(document, 1, 1, 8)).toBeNull();
  });
});
