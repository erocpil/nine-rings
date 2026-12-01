import { describe, expect, it } from "vitest";
import { writeDocumentSource } from "../../src/lib/document-source";
import {
  localMarkdownRoundTrip,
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

  it.each([
    "+ Before\n+ Another item",
    "| Column |\n|--------|\n| Before |",
    "[^note]: Before",
  ])(
    "preserves unrelated blocks and link definitions when editing %s",
    (block) => {
      const source = `#   Heading\n\nSee [reference][doc].[^note]\n\n${block}\n\n[doc]: ./other.md\n`;
      const edited = source.replace("Before", "After");
      const patched = patchLocalMarkdownBlock(
        source,
        format(source),
        format(edited),
      );
      expect(patched).not.toBeNull();
      expect(patched).toContain(
        "#   Heading\n\nSee [reference][doc].[^note]\n\n",
      );
      expect(patched?.endsWith("\n\n[doc]: ./other.md\n")).toBe(true);
      expect(format(patched!)).toBe(format(edited));
    },
  );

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

describe("localMarkdownRoundTrip", () => {
  it.each([
    ["# Heading\n", "exact"],
    ["#   Heading\n\n+ Item\n", "format"],
    ["# Heading\n\n[unused]: other.md\n", "source-structure"],
    ["Read [this][ref].\n\n[ref]: other.md\n", "source-structure"],
    ["Read.[^ref]\n\n[^ref]: First\n\n[^ref]: Duplicate\n", "source-structure"],
  ] as const)("classifies %j", (source, expected) => {
    expect(localMarkdownRoundTrip(source, format(source))).toBe(expected);
  });
});
