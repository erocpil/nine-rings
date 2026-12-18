import { describe, expect, it } from "vitest";
import { writeDocumentSource } from "../../src/lib/document-source";
import {
  MAX_LOCAL_MARKDOWN_ROUND_TRIP,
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
  it.each([
    ["#   Remove\n\n+ Keep me\n", "+ Keep me\n"],
    [
      "---\ntitle: Test\n---\n\n#   Keep\n\n  > Old\n  > More\n\n+ Item\n\n[ref]: url\n",
      "---\ntitle: Test\n---\n\n#   Keep\n\n+ Item\n\n[ref]: url\n",
    ],
    ["#   Keep\r\n\r\n> Old\r\n\r\n", "#   Keep\r\n\r\n"],
    [
      "#   Keep\n\n~~~js\nlet x = 42;\n~~~\n\nRead [doc].\n\n[doc]: url\n",
      "#   Keep\n\nRead [doc].\n\n[doc]: url\n",
    ],
    ["Keep  \n\n+ Remove", "Keep  "],
    [
      "See [^note].\n\n> Remove\n\n[^note]: footnote\n\n[ref]: url\n",
      "See [^note].\n\n[^note]: footnote\n\n[ref]: url\n",
    ],
  ])("removes just one block and its separator in %j", (source, edited) => {
    expect(
      patchLocalMarkdownBlock(source, format(source), format(edited)),
    ).toBe(edited);
  });

  it("rejects ambiguous deletions and unrelated changes in the same edit", () => {
    const repeated = "#   Same\n\n# Same\n\nTail\n";
    expect(
      patchLocalMarkdownBlock(repeated, format(repeated), "# Same\n\nTail"),
    ).toBeNull();
    const source = "#   Keep\n\n> Remove\n\nTail\n";
    expect(
      patchLocalMarkdownBlock(source, format(source), "# Keep\n\nChanged"),
    ).toBeNull();
    expect(patchLocalMarkdownBlock(source, format(source), "# Keep")).toBe(
      "#   Keep\n",
    );
    expect(
      patchLocalMarkdownBlock(
        "Different\n\nTail\n",
        "# Heading\n\nTail",
        "Tail",
      ),
    ).toBeNull();
    // Removing an intervening heading would merge the two source lists.
    const lists = "+ Before\n\n# Separator\n\n+ After\n";
    expect(
      patchLocalMarkdownBlock(lists, format(lists), "- Before\n\n- After"),
    ).toBeNull();
  });

  it.each([
    ["#   Heading\n\n+ Item\n", "First\n\n#   Heading\n\n+ Item\n"],
    [
      "---\ntitle: Test\n---\n\n#   Heading\n\n  > Keep\n\n[ref]: url\n",
      "---\ntitle: Test\n---\n\n#   Heading\n\nFirst\n\n## Second\n\n  > Keep\n\n[ref]: url\n",
    ],
    [
      "#   Heading\r\n\r\n+ Item\r\n",
      "#   Heading\r\n\r\nBefore\r\n\r\n+ Item\r\n\r\nAfter\r\n",
    ],
    [
      "Read [doc].\n\n[doc]: ./source.md\n",
      "Read [doc].\n\nAdded\n\n[doc]: ./source.md\n",
    ],
    ["#   No newline", "#   No newline\n\nExtra"],
    [
      "#   Keep\n\nA\n\n[ref]: ./a.md\n\nB\n\n+ Item\n\nC\n\nD\n",
      "#   Keep\n\n[ref]: ./a.md\n\n+ Item\n",
    ],
    [
      "Leading\n\n#   Heading\n\nA\n\nB\n\nRead [^n].\n\n[^n]: Keep\n",
      "#   Heading\n\nRead [^n].\n\n[^n]: Keep\n",
    ],
    ["Keep  \r\n\r\n> A\r\n\r\n> B\r\n\r\n", "Keep  \r\n\r\n"],
  ])(
    "preserves raw syntax across uniquely aligned block changes in %j",
    (original, changed) => {
      expect(
        patchLocalMarkdownBlock(original, format(original), format(changed)),
      ).toBe(changed);
    },
  );

  it("preserves unrelated raw text for every nonempty subset of distinct blocks", () => {
    const blocks = [
      "#   Title",
      "Read [this][ref].",
      "> Quote",
      "+ Item",
      "Tail",
    ];
    const raw = (body: string[]) =>
      [...body, "[ref]: ./doc.md"].join("\n\n") + "\n";
    const source = raw(blocks),
      before = format(source);
    for (let mask = 1; mask < 2 ** blocks.length - 1; mask++) {
      const changed = raw(blocks.filter((_, i) => mask & (1 << i)));
      expect(patchLocalMarkdownBlock(source, before, format(changed))).toBe(
        changed,
      );
    }
  });

  it("saves and fills empty paragraphs without accumulating blank lines or modifying code", () => {
    const source =
      "#   Title\r\n\r\n~~~\r\nA\r\n\r\n\r\n\r\nB\r\n~~~\r\n\r\nTail\r\n";
    const original = format(source);
    const spaced = original.replace("Tail", "\n\n\n\nTail");
    const raw = source.replace("Tail", "\r\n\r\n\r\n\r\nTail");
    expect(patchLocalMarkdownBlock(source, original, spaced)).toBe(raw);
    expect(patchLocalMarkdownBlock(raw, spaced, original)).toBe(source);
    const filled = source.replace("Tail", "One\r\n\r\nTwo\r\n\r\nTail");
    expect(patchLocalMarkdownBlock(raw, spaced, format(filled))).toBe(filled);
    expect(
      patchLocalMarkdownBlock(source, original, original.replace("B", "C")),
    ).toContain("A\r\n\r\n\r\n\r\nC");
  });

  it("rejects non-unique insertion and deletion matches even at different offsets", () => {
    for (const [source, changed] of [
      ["#   Same\n\nTail\n", "# Same\n\n# Same\n\nTail"],
      ["A\n\n#   B\n\nA\n\n# B\n", "A\n\n# B"],
      ["#   Heading\n\nTail\n", "Altered\n\nInserted\n\nTail"],
      ["#   Heading\n\nTail\n", "# Heading\n\nTail\n\n***"],
    ]) {
      expect(
        patchLocalMarkdownBlock(source, format(source), format(changed)),
      ).toBeNull();
    }
  });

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

  it("keeps original syntax when two blocks or text beside a reference changes", () => {
    const source = "#   Heading\n\nRead [this][note].\n\n[note]: other.md\n";
    const baseline = format(source);
    expect(
      patchLocalMarkdownBlock(
        source,
        baseline,
        format(source.replace("Read", "Open")),
      ),
    ).toBe(source.replace("Read", "Open"));
    const twoBlocks = "#   Heading\n\nParagraph\n";
    const canonical = format(twoBlocks);
    expect(
      patchLocalMarkdownBlock(
        twoBlocks,
        canonical,
        format("# Changed\n\nAlso changed\n"),
      ),
    ).toBe("#   Changed\n\nAlso changed\n");
    expect(
      patchLocalMarkdownBlock(
        twoBlocks,
        canonical,
        format("# Heading\n\n> Paragraph\n"),
      ),
    ).toBeNull();
  });

  it("maps interleaved, reordered and duplicate footnotes by identifier without moving definitions", () => {
    const source =
      "Shown [^second] here.\n\n[^first]: note one\n\n#   Heading\n\nSee [^first].\n\n[^second]: note two\n\n[^first]: hidden duplicate\n\n[unused]: ./original.md\n";
    const changed = source
      .replace("note one", "first change")
      .replace("Heading", "Title")
      .replace("note two", "second change");
    expect(
      patchLocalMarkdownBlock(source, format(source), format(changed)),
    ).toBe(changed);
  });

  it("keeps a real thematic break and normalizes only edits to a quote and a code block", () => {
    const source =
      "#   Heading\n\n> A quote\n\n~~~ts\nconst x = 1\n~~~\n\nText [^n].\n\n***\n\n[^n]: Note\n";
    const changed = source.replace("quote", "phrase").replace("x = 1", "x = 2");
    const patched = patchLocalMarkdownBlock(
      source,
      format(source),
      format(changed),
    );
    expect(patched?.startsWith("#   Heading\n\n> A phrase\n\n")).toBe(true);
    expect(patched).toContain("const x = 2");
    expect(patched?.endsWith("Text [^n].\n\n***\n\n[^n]: Note\n")).toBe(true);
    expect(format(patched!)).toBe(format(changed));
  });

  it("preserves distant lines across front matter, noncanonical syntax and a repeated paragraph", () => {
    const source =
      "---\ntitle: Test\n---\n\n#   Heading\n\nRepeated.\n\n+ Name\n\nRepeated.\n\nFinal line\n\n\n";
    const changed = source
      .replace("Repeated.", "First.")
      .replace("Final line", "末行改动");
    expect(
      patchLocalMarkdownBlock(source, format(source), format(changed)),
    ).toBe(changed);
  });

  it("backs off for unverified links, changed nested structures and ambiguous list ownership", () => {
    const original = "Read [this][doc].\n\n[doc]: url\n\n+ Before\n";
    expect(
      patchLocalMarkdownBlock(
        original,
        format(original),
        format(original.replace("this", "other")),
      ),
    ).toBeNull();
    const appended = original.replace("Before", "Before\n\n# Additional");
    expect(
      patchLocalMarkdownBlock(original, format(original), format(appended)),
    ).toBe(appended);
    expect(
      patchLocalMarkdownBlock(
        original,
        format(original),
        format(original.replace("Before", "Changed\n\n# Additional")),
      ),
    ).toBeNull();
    const different = "What is here?\n\n";
    expect(patchLocalMarkdownBlock(different, "Old", "New")).toBeNull();
    expect(
      patchLocalMarkdownBlock(
        "Plain\n\nElsewhere.\n",
        "Plain\n\nActual.",
        "Updated\n\nActual.",
      ),
    ).toBeNull();
  });

  it("edits the leading prose of an emphasis line and retains its raw marks", () => {
    const source =
      "#   Keep\n\nBefore **bold** and _italics_.\n\nAnother line.\n";
    const changed = source
      .replace("Before", "After")
      .replace("Another", "Second");
    expect(
      patchLocalMarkdownBlock(source, format(source), format(changed)),
    ).toBe(changed);
  });

  it("avoids changing definitions, hidden tags and a later unrelated paragraph", () => {
    const source =
      'A <span data-test="yes">styled</span> phrase.\n\n[ref]: url\n\nWriting.\n\n#   Keep\n';
    const changed = source.replace("Writing.", "Published.");
    expect(
      patchLocalMarkdownBlock(source, format(source), format(changed)),
    ).toBe(changed);
  });

  it.each(["\n", "\r\n"])(
    "preserves raw anchors in mixed runs with %j",
    (eol) => {
      const document = (blocks: string[]) => blocks.join(eol + eol) + eol;
      const keep = "#   Title",
        link = "+ Read [ref]",
        definition = "[ref]: ./path";
      const source = document([
        "Old _word_",
        keep,
        "Remove",
        definition,
        link,
        "Tail",
      ]);
      for (const parts of [
        ["New _word_", keep, definition, link, "Tail"],
        ["New _word_", keep, "Remove", definition, link, "Tail", "Added"],
        ["New _word_", keep, definition, link, "Tail", "Added"],
        ["New _word_", keep, definition, link, "Tail", "Added", "## More"],
      ]) {
        const changed = document(parts);
        expect(
          patchLocalMarkdownBlock(source, format(source), format(changed)),
        ).toBe(changed);
      }
    },
  );

  it.each(["\n", "\r\n"])(
    "keeps raw spelling around adjacent changes with %j",
    (eol) => {
      const document = (...parts: string[]) =>
        [...parts, "[doc]: ./file.md"].join(eol + eol) + eol;
      for (const [source, changed] of [
        [
          document("#   Keep", "First"),
          document("#   Keep", "First revised", "Added"),
        ],
        [
          document("#   Keep", "First"),
          document("#   Keep", "Added", "New First"),
        ],
        [
          document("First", "Dropped", "+ Keep [doc]"),
          document("First revised", "+ Keep [doc]"),
        ],
        [
          document("Removed", "##   Heading", "+ Keep"),
          document("##   New Heading", "+ Keep"),
        ],
        [
          document("#   Same", "A", "# Same", "Tail"),
          document("A", "# Same", "Tail revised"),
        ],
        [
          document("A", "#   Same", "Tail"),
          document("# Same", "A", "#   Same", "Tail revised"),
        ],
      ]) {
        expect(
          patchLocalMarkdownBlock(source, format(source), format(changed)),
        ).toBe(changed);
      }
    },
  );

  it("round trips inserted and deleted prose around raw definitions and CRLF separators", () => {
    const base =
      "#   Keep\r\n\r\n[ref]: ./ref\r\n\r\nOne _word_\r\n\r\nLast\r\n";
    const expanded =
      "开头\r\n\r\n" + base.replace("Last", "Two\r\n\r\nLast\r\n\r\nThree");
    expect(patchLocalMarkdownBlock(base, format(base), format(expanded))).toBe(
      expanded,
    );
    expect(
      patchLocalMarkdownBlock(expanded, format(expanded), format(base)),
    ).toBe(base);
    expect(
      patchLocalMarkdownBlock(base, "One\n\nTwo\n\nLast", "One\n\nLast"),
    ).toBeNull();
  });

  it("rejects competing prose edges and unrelated rewrites", () => {
    const source = "#   Keep\n\nOriginal\n";
    for (const replacement of [
      "Original one\n\nOriginal two",
      "Other\n\nNew",
      "# Original\n\nExtra",
    ]) {
      const changed = source.replace("Original", replacement);
      expect(
        patchLocalMarkdownBlock(source, format(source), format(changed)),
      ).toBeNull();
    }
  });

  it("does not guess when mixed edits remove an ambiguous duplicate or reorder anchors", () => {
    const source = "First\n\n#   Same\n\n# Same\n\n> Keep\n\nTail\n";
    for (const changed of [
      "Changed\n\n# Same\n\n> Keep\n\nTail",
      "Changed\n\n> Keep\n\n# Same\n\n# Same",
    ]) {
      expect(
        patchLocalMarkdownBlock(source, format(source), format(changed)),
      ).toBeNull();
    }
  });

  it("retains the large document budget and skips unmodified projections", () => {
    const max = "A".repeat(MAX_LOCAL_MARKDOWN_ROUND_TRIP + 1);
    expect(patchLocalMarkdownBlock(max, "Small", "Updated")).toBeNull();
    expect(patchLocalMarkdownBlock("Small\n", "Small", max)).toBeNull();
    expect(patchLocalMarkdownBlock("Same\n", "Same", "Same")).toBeNull();
    expect(patchLocalMarkdownBlock("Same", "Same", "Change")).toBeNull();
  });
});

describe("localMarkdownRoundTrip", () => {
  it.each([
    ["# Heading\n", "exact"],
    ['Text <span class="important">span</span>.\n', "html"],
    [
      "> [reference]: https://example.com\n\n[link][reference]\n",
      "source-structure",
    ],
    ["\x60<span>\x60\n\n+ List\n", "format"],
    ["#   Heading\n\n+ Item\n", "format"],
    ["# Heading\n\n[unused]: other.md\n", "source-structure"],
    ["Read [this][ref].\n\n[ref]: other.md\n", "source-structure"],
    ["Read.[^ref]\n\n[^ref]: First\n\n[^ref]: Duplicate\n", "source-structure"],
  ] as const)("classifies %j", (source, expected) => {
    expect(localMarkdownRoundTrip(source, format(source))).toBe(expected);
  });
});
