import { describe, expect, it } from "vitest";
import { writeDocumentSource } from "../../src/lib/document-source";
import {
  localMarkdownSerialization,
  patchLocalMarkdownBlock,
} from "../../src/lib/local-files/markdown-rendered-edit";
import { deltaToMarkdown } from "../../src/lib/markdown-serializer";

const format = (source: string) =>
  deltaToMarkdown(
    writeDocumentSource(source, "markdown"),
    localMarkdownSerialization,
  );

describe("patchLocalMarkdownBlock", () => {
  it("preserves the original front matter, separators, trailing newline and surrounding block spellings", () => {
    const source =
      "---\ntitle: source\n---\n\n#   Heading\n\n\nFirst paragraph.\n\n+ Item\n\n```c\nint value;\n```\n";
    const edited = source.replace("First paragraph.", "Edited paragraph.");
    expect(
      patchLocalMarkdownBlock(source, format(source), format(edited)),
    ).toBe(edited);
  });

  it("falls back when block structure or reference ownership is ambiguous", () => {
    const source = "#   Heading\n\nRead [this][note].\n\n[note]: other.md\n";
    const baseline = format(source);
    expect(
      patchLocalMarkdownBlock(
        source,
        baseline,
        format(source.replace("Read", "Open")),
      ),
    ).toBeNull();
    const twoBlocks = "#   Heading\n\nParagraph\n";
    const canonical = format(twoBlocks);
    expect(
      patchLocalMarkdownBlock(
        twoBlocks,
        canonical,
        format("# Changed\n\nAlso changed\n"),
      ),
    ).toBeNull();
    expect(
      patchLocalMarkdownBlock(
        twoBlocks,
        canonical,
        format("# Heading\n\n> Paragraph\n"),
      ),
    ).toBeNull();
  });
});
