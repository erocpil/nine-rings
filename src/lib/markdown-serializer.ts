import { normalizeEditorColor } from "./editor-color";
import type { JSONContent } from "@tiptap/core";
import { toMarkdown, defaultHandlers, type Handle } from "mdast-util-to-markdown";
import { gfmToMarkdown } from "mdast-util-gfm";
import { mathToMarkdown } from "mdast-util-math";
import type {
  Root,
  RootContent,
  PhrasingContent,
  Text,
  Table,
  BlockContent,
} from "mdast";
import { deltaToProseMirror, isProseMirror, tableNodeToEmbed } from "./delta-converter";
import { withMarkdownFrontMatter } from "./markdown-front-matter";
import { imageDimensionPixels } from "./markdown-image-dimensions";
import { normalizeTableColumnWidth } from "./table-embed";

function mergeInline(nodes: PhrasingContent[]): PhrasingContent[] {
  const result: PhrasingContent[] = [];
  for (const node of nodes) {
    const previous = result[result.length - 1];
    if (previous?.type === "text" && node.type === "text")
      previous.value += node.value;
    else if (
      previous &&
      previous.type === node.type &&
      "children" in previous &&
      "children" in node &&
      JSON.stringify({ ...previous, children: undefined }) ===
        JSON.stringify({ ...node, children: undefined })
    ) {
      previous.children = mergeInline([...previous.children, ...node.children]);
    } else result.push(node);
  }
  return result;
}
/** Markdown attention delimiters cannot contain edge whitespace. Move it
 * outside the mark without deleting characters or inventing a separator. */
function attention(
  type: "strong" | "emphasis",
  children: PhrasingContent[],
): PhrasingContent[] {
  if (!children.some((node) => node.type === "text" && /\S/.test(node.value)))
    return [{ type, children }];
  const content = children.map((node) => ({ ...node }));
  let before = "",
    after = "";
  while (content[0]?.type === "text") {
    const node = content[0] as Text,
      whitespace = /^\s+/.exec(node.value)?.[0] ?? "";
    if (!whitespace) break;
    before += whitespace;
    node.value = node.value.slice(whitespace.length);
    if (node.value) break;
    content.shift();
  }
  while (content[content.length - 1]?.type === "text") {
    const node = content[content.length - 1] as Text,
      whitespace = /\s+$/.exec(node.value)?.[0] ?? "";
    if (!whitespace) break;
    after = whitespace + after;
    node.value = node.value.slice(0, -whitespace.length);
    if (node.value) break;
    content.pop();
  }
  return [
    ...(before ? [{ type: "text" as const, value: before }] : []),
    ...(content.length ? [{ type, children: content }] : []),
    ...(after ? [{ type: "text" as const, value: after }] : []),
  ];
}
function inline(content: JSONContent[]): PhrasingContent[] {
  type Token = {
    children: PhrasingContent[];
    marks: NonNullable<JSONContent["marks"]>;
  };
  const tokens: Token[] = [];
  for (const node of content) {
    let children: PhrasingContent[] = [];
    switch (node.type) {
      case "text": {
        const footnote = node.marks?.find(
          (mark) => mark.type === "footnoteReference",
        );
        const code = node.marks?.some((mark) => mark.type === "code");
        children = [
          footnote
            ? {
                type: "footnoteReference",
                identifier: String(footnote.attrs?.id ?? "note"),
                label: String(footnote.attrs?.id ?? "note"),
              }
            : code
              ? { type: "inlineCode", value: node.text ?? "" }
              : { type: "text", value: node.text ?? "" },
        ];
        break;
      }
      case "hardBreak":
        children = [{ type: "break" }];
        break;
      case "mathInline":
        children = [
          { type: "inlineMath", value: String(node.attrs?.source ?? "") },
        ];
        break;
      case "markdownImage":
      case "image":
      case "resizableImage":
        if (imageDimensionPixels(node.attrs?.width) || imageDimensionPixels(node.attrs?.height)) {
          children = [{ type: "html", value: imageHTML(node) }];
          break;
        }
        children = [
          {
            type: "image",
            url: String(node.attrs?.src ?? ""),
            alt: String(node.attrs?.alt ?? ""),
            title: node.attrs?.title ?? null,
          },
        ];
        break;
      case "rawHtmlInline":
        children = [{ type: "html", value: String(node.attrs?.source ?? "") }];
        break;
      case "htmlAnchor":
        children = [
          {
            type: "html",
            value: `<a name="${escapeHTML(String(node.attrs?.id ?? ""))}"></a>`,
          },
        ];
        break;
    }
    const marks = (node.marks ?? []).filter((mark) =>
      [
        "bold",
        "italic",
        "strike",
        "link",
        "inlineHighlight",
        "htmlStyle",
      ].includes(mark.type),
    );
    tokens.push({ children, marks });
  }
  const pack = (items: Token[]): PhrasingContent[] => {
    const output: PhrasingContent[] = [];
    for (let index = 0; index < items.length;) {
      const item = items[index];
      if (!item.marks.length) {
        output.push(...item.children);
        index++;
        continue;
      }
      let chosen = item.marks[0],
        end = index + 1;
      for (const mark of item.marks) {
        let candidate = index + 1;
        while (
          candidate < items.length &&
          items[candidate].marks.some(
            (other) => JSON.stringify(other) === JSON.stringify(mark),
          )
        )
          candidate++;
        if (candidate > end) {
          chosen = mark;
          end = candidate;
        }
      }
      const children = pack(
        items
          .slice(index, end)
          .map((token) => ({
            ...token,
            marks: token.marks.filter(
              (mark) => JSON.stringify(mark) !== JSON.stringify(chosen),
            ),
          })),
      );
      if (chosen.type === "bold") output.push(...attention("strong", children));
      else if (chosen.type === "italic")
        output.push(...attention("emphasis", children));
      else if (chosen.type === "strike")
        output.push({ type: "delete", children });
      else if (chosen.type === "link")
        output.push({
          type: "link",
          url: String(chosen.attrs?.href ?? ""),
          title: chosen.attrs?.title ?? null,
          children,
        });
      else {
        const tag =
          chosen.type === "inlineHighlight"
            ? "mark"
            : ["sub", "sup", "ins"].includes(chosen.attrs?.tag)
              ? String(chosen.attrs?.tag)
              : "ins";
        output.push({ type: "html", value: `<${tag}${chosen.type === "inlineHighlight" && normalizeEditorColor(chosen.attrs?.backgroundColor) ? ` data-background-color="${normalizeEditorColor(chosen.attrs?.backgroundColor)}"` : ""}>` }, ...children, {
          type: "html",
          value: `</${tag}>`,
        });
      }
      index = end;
    }
    return mergeInline(output);
  };
  return pack(tokens);
}
function escapeHTML(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function imageHTML(node: JSONContent): string {
  const width = imageDimensionPixels(node.attrs?.width);
  const height = imageDimensionPixels(node.attrs?.height);
  const attribute = (value: unknown) => escapeHTML(String(value ?? "")).replace(/\|/g, "&#124;");
  const title = node.attrs?.title ? ` title="${attribute(node.attrs.title)}"` : "";
  return `<img src="${attribute(node.attrs?.src)}" alt="${attribute(node.attrs?.alt)}"${title}${width ? ` width="${width}"` : ""}${height ? ` height="${height}"` : ""}>`;
}
function block(node: JSONContent, preserveTableWidths: boolean): RootContent[] {
  const content = node.content ?? [];
  const serializeChild = (child: JSONContent) => block(child, preserveTableWidths);
  switch (node.type) {
    case "paragraph":
      return [{ type: "paragraph", children: inline(content) }];
    case "heading":
      return [
        {
          type: "heading",
          depth: Math.min(6, Math.max(1, Number(node.attrs?.level) || 1)) as
            1 | 2 | 3 | 4 | 5 | 6,
          children: inline(content),
        },
      ];
    case "codeBlock": {
      const value = content.map((child) => child.text ?? "").join("");
      const shorthand = node.attrs?.language === "toc" && /^\[toc\]$/i.test(String(node.attrs?.meta ?? ""));
      if (shorthand && !value.trim()) return [{ type: "html", value: node.attrs?.meta }];
      return [
        {
          type: "code",
          lang: node.attrs?.language ?? null,
          meta: shorthand ? null : node.attrs?.meta ?? null,
          value,
        },
      ];
    }
    case "blockquote": {
      const children = content.flatMap(serializeChild) as BlockContent[];
      const callout = node.attrs?.callout;
      if (node.attrs?.alert || callout)
        children.unshift({
          type: "paragraph",
          data: { nrAlert: true },
          children: [{ type: "text", value: callout
            ? `[!${callout.type}]${callout.fold ?? ""}${callout.title ? ` ${callout.title}` : ""}`
            : `[!${node.attrs?.alert}]` }],
        });
      return [{ type: "blockquote", children }];
    }
    case "bulletList":
    case "orderedList":
      return [
        {
          type: "list",
          ordered: node.type === "orderedList",
          start: Number(node.attrs?.start) || 1,
          spread:
            node.attrs?.spread === true ||
            content.some(
              (item) =>
                (item.content ?? []).filter(
                  (child) =>
                    child.type !== "bulletList" && child.type !== "orderedList",
                ).length > 1,
            ),
          children: content.map((item) => ({
            type: "listItem",
            checked:
              typeof item.attrs?.taskChecked === "boolean"
                ? item.attrs.taskChecked
                : null,
            spread:
              (item.content ?? []).filter(
                (child) =>
                  child.type !== "bulletList" && child.type !== "orderedList",
              ).length > 1,
            children: (item.content ?? [])
              .filter(
                (child, index, children) =>
                  !(
                    index === 0 &&
                    children.length > 1 &&
                    child.type === "paragraph" &&
                    !child.content?.length
                  ),
              )
              .flatMap(serializeChild) as BlockContent[],
          })),
        },
      ];
    case "horizontalRule":
      return [{ type: "thematicBreak" }];
    case "table": {
      const cells = content.flatMap(row => row.content ?? []);
      const hasWidths = preserveTableWidths && cells.some(cell => Array.isArray(cell.attrs?.colwidth) && cell.attrs.colwidth.some(normalizeTableColumnWidth));
      const widths = hasWidths ? tableNodeToEmbed(node).columns.map(column => Math.round(column.width ?? 0)) : [];
      const annotation: RootContent[] = widths.some(Boolean) ? [{ type: "html", value: `<!-- nine-rings:table-widths ${widths.join(",")} -->` }] : [];
      const extended = cells.some(cell => Number(cell.attrs?.colspan) > 1 || Number(cell.attrs?.rowspan) > 1 || cell.attrs?.backgroundColor || (cell.content?.length ?? 0) > 1);
      if (extended) return [...annotation, { type: "html", value: `<table>\n${content.map(row => `<tr>${(row.content ?? []).map(cell => {
        const tag = cell.type === "tableHeader" ? "th" : "td";
        const color = normalizeEditorColor(cell.attrs?.backgroundColor);
        const attrs = `${Number(cell.attrs?.colspan) > 1 ? ` colspan="${Number(cell.attrs?.colspan)}"` : ""}${Number(cell.attrs?.rowspan) > 1 ? ` rowspan="${Number(cell.attrs?.rowspan)}"` : ""}${color ? ` data-background-color="${color}"` : ""}${["left", "center", "right"].includes(cell.attrs?.textAlign) ? ` align="${cell.attrs?.textAlign}"` : ""}`;
        return `<${tag}${attrs}>${(cell.content ?? []).map(paragraph => `<p>${tableInlineHTML(paragraph.content ?? [])}</p>`).join("")}</${tag}>`;
      }).join("")}</tr>`).join("\n")}\n</table>` }];
      const first = content[0];
      const table: Table = {
        type: "table",
        align: (first?.content ?? []).map((cell) =>
          ["left", "right", "center"].includes(cell.attrs?.textAlign)
            ? (cell.attrs!.textAlign as "left" | "right" | "center")
            : null,
        ),
        children: content.map((row) => ({
          type: "tableRow",
          children: (row.content ?? []).map((cell) => ({
            type: "tableCell",
            children: inline(
              (cell.content ?? []).flatMap((paragraph, index) =>
                index
                  ? [{ type: "hardBreak" }, ...(paragraph.content ?? [])]
                  : (paragraph.content ?? []),
              ),
            ).map((child) =>
              child.type === "break" ? { type: "html", value: "<br>" } : child,
            ),
          })),
        })),
      };
      return [...annotation, table];
    }
    case "resizableImage":
    case "image":
    case "markdownImage":
      return [{ type: "paragraph", children: inline([node]) }];
    case "mathBlock":
      return [{ type: "math", value: String(node.attrs?.source ?? "") }];
    case "htmlDetails": {
      const body = serialize({
        type: "root",
        children: content.flatMap(serializeChild),
      }).trimEnd();
      return [
        {
          type: "html",
          value: `<details${node.attrs?.open ? " open" : ""}>\n<summary>${escapeHTML(String(node.attrs?.summary ?? "点击展开"))}</summary>\n\n${body}\n</details>`,
        },
      ];
    }
    case "rawHtml":
      return [{ type: "html", value: String(node.attrs?.source ?? "") }];
    case "footnotes":
      return content.map((definition) => ({
        type: "footnoteDefinition",
        identifier: String(definition.attrs?.id ?? "note"),
        label: String(definition.attrs?.id ?? "note"),
        children: (definition.content ?? []).flatMap(serializeChild) as BlockContent[],
      }));
    default:
      return [];
  }
}
/** Match the CJK attention parser without encoding adjacent Han letters.
 * Keep the upstream handler (and peek) for nesting and non-CJK boundaries. */
function cjkAttentionHandler(kind: "strong" | "emphasis") {
  const original: Handle = defaultHandlers[kind];
  const handler: Handle = (node, parent, state, info) => {
    const children = node.children as PhrasingContent[],
      first = children[0],
      last = children[children.length - 1];
    const head =
      first?.type === "text" ? Array.from(first.value)[0] : undefined;
    const tail =
      last?.type === "text" ? Array.from(last.value).slice(-1)[0] : undefined;
    const punctuation = (value: string | undefined) =>
      !!value && value !== "*" && value !== "_" && /[\p{P}\p{S}]/u.test(value);
    const before =
      /\p{Script=Han}$/u.test(info.before) && punctuation(head)
        ? " "
        : info.before;
    const after =
      /^\p{Script=Han}/u.test(info.after) && punctuation(tail)
        ? " "
        : info.after;
    return original(node, parent, state, { ...info, before, after });
  };
  return Object.assign(handler, { peek: defaultHandlers[kind].peek });
}
function serialize(root: Root): string {
  const gfm = gfmToMarkdown();
  const taskItem = gfm.extensions!.find(
    (extension) => extension.handlers?.listItem,
  )?.handlers?.listItem;
  return toMarkdown(root, {
    extensions: [gfm, mathToMarkdown()],
    resourceLink: true,
    bullet: "-",
    emphasis: "*",
    strong: "*",
    fences: true,
    rule: "-",
    ruleRepetition: 3,
    ruleSpaces: false,
    listItemIndent: "one",
    incrementListMarker: true,
    join: [
      (left, right) =>
        left.type === "blockquote" && right.type === "blockquote"
          ? false
          : undefined,
    ],
    unsafe: [{ character: "[", after: "\\\\^", inConstruct: ["phrasing"] }],
    handlers: {
      strong: cjkAttentionHandler("strong"),
      emphasis: cjkAttentionHandler("emphasis"),
      listItem(node, parent, state, info) {
        if (
          typeof node.checked === "boolean" &&
          node.children.length === 1 &&
          node.children[0].type === "paragraph" &&
          !node.children[0].children.length
        ) {
          const marker =
            parent?.type === "list" && parent.ordered
              ? `${(parent.start ?? 1) + parent.children.indexOf(node)}.`
              : "-";
          return `${marker} [${node.checked ? "x" : " "}]`;
        }
        return taskItem!(node, parent, state, info);
      },
      break: () => "  \n",
      paragraph(node, _parent, state, info) {
        if (node.data?.nrAlert) return (node.children[0] as Text).value;
        const exit = state.enter("paragraph");
        const phrasing = state.enter("phrasing");
        const value = state.containerPhrasing(node, info);
        phrasing();
        exit();
        return value;
      },
    },
  });
}
function markdownBody(content: unknown, preserveTableWidths = false): string {
  const doc = isProseMirror(content)
    ? content
    : deltaToProseMirror(Array.isArray(content) ? { ops: content } : content);
  return serialize({
    type: "root",
    children: (doc.content ?? []).flatMap(node => block(node, preserveTableWidths)),
  }).trimEnd();
}

function sourceMetadata(content: unknown) {
  return (content as { metadata?: { sourceText?: unknown; sourceFormat?: unknown; markdownFrontMatter?: unknown } } | null)?.metadata;
}

/** One structured serializer for the UI, storage, Workers and CLI. */
export function deltaToMarkdown(content: unknown, options?: { preserveTableWidths?: boolean }): string {
  const metadata = sourceMetadata(content);
  if (metadata?.sourceFormat === "text" && typeof metadata.sourceText === "string") return metadata.sourceText;
  return withMarkdownFrontMatter(metadata?.markdownFrontMatter, markdownBody(content, options?.preserveTableWidths));
}

export function noteToMarkdown(
  title: string | null | undefined,
  content: unknown,
): string {
  const metadata = sourceMetadata(content);
  if (metadata?.sourceFormat === "text" && typeof metadata.sourceText === "string") return metadata.sourceText;
  const normalizedTitle = title?.trim() || "无标题";
  const body = markdownBody(content);
  const heading = `# ${normalizedTitle}`;
  const titled = body === heading || body.startsWith(`${heading}\n`)
    ? body
    : body
      ? `${heading}\n\n${body}`
      : heading;
  return withMarkdownFrontMatter(metadata?.markdownFrontMatter, titled);
}

function tableInlineHTML(nodes: readonly JSONContent[]): string {
  return nodes.map(node => {
    let html = node.type === "hardBreak" ? "<br>" : node.type === "text" ? escapeHTML(node.text ?? "") : node.type === "markdownImage" || node.type === "image" ? imageHTML(node) : tableInlineHTML(node.content ?? []);
    for (const mark of node.marks ?? []) {
      const tag = ({ bold: "strong", italic: "em", strike: "del", code: "code", inlineHighlight: "mark" } as Record<string, string>)[mark.type];
      if (tag) html = `<${tag}${mark.type === "inlineHighlight" && normalizeEditorColor(mark.attrs?.backgroundColor) ? ` data-background-color="${normalizeEditorColor(mark.attrs?.backgroundColor)}"` : ""}>${html}</${tag}>`;
      else if (mark.type === "link") html = `<a href="${escapeHTML(String(mark.attrs?.href ?? ""))}">${html}</a>`;
    }
    return html;
  }).join("");
}
