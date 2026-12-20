import { createElement, type CSSProperties, type ReactNode } from "react";
import type { Nodes } from "mdast";
import { markdownAST } from "../lib/gfm-parser";
import { cjkSpacedText } from "./CjkSpacedText";
import { DeferredFlowBlock } from "./DeferredFlowBlock";
import { DeferredMermaidDiagram } from "./DeferredMermaidDiagram";

// This fixed document is parsed once when the preview is opened. Both views
// use its original lines, including blank lines and fenced diagram sources.
const sample = `# 把想法整理成可读的结构

Markdown编辑支持多种内容结构。标题、段落、列表和代码块共同构成一篇可连续阅读的文档。

## 清晰的层级

先用标题标记主题，再用正文解释上下文。适当的标题间距帮助读者分辨章节。

- 一级列表用于表达主要观点
  - 二级列表展示缩进与标记间距
- 让相邻信息保持稳定的视觉关系

1. 先确认主要步骤
   1. 再补充具体操作

列表后的独立说明块，展示是否自动缩进。

用下面的示例观察代码字体、字号、块间距与左侧块号。

\`\`\`js
function arrangeIdeas() {
  return "readable";
}
\`\`\`

> 引用块的字体、字号和缩进可以单独调整。

### 图形与流程

图形块和流程块同样参与文档排版，变化不会影响源码内容。

连续段落之间的间距应保持稳定，避免标题或块样式改变后产生突兀断层。

\`\`\`mermaid
flowchart LR
A[开始] --> B[完成]
\`\`\`

\`\`\`flow
## 开始

记录想法。

## 完成

整理行动。
\`\`\`

## 继续阅读

搜索匹配采用当前选择的高亮颜色，例如 Alt+F 搜索关键字。

| 项目 | 效果 |
| --- | --- |
| 字体与字号 | 决定页面的基本气质 |
| 行距与间距 | 控制信息密度和阅读节奏 |

### 较小层级

#### 四级标题

##### 五级标题

###### 六级标题`;

const lines = sample.split("\n");
const blocks = markdownAST(sample).children;
const headings = new Set(blocks.filter(block => block.type === "heading").map(block => block.position?.start.line));
const activeLine = lines.findIndex(line => line.includes("return ")) + 1;
const match = "Alt+F 搜索关键字";

// Only the typography sample's nodes are needed here. Keep the same direct
// list/paragraph children used by the layout controls without mounting an editor.
function render(node: Nodes, index: number, parent?: Nodes["type"]): ReactNode {
  const children = () => "children" in node && node.children.map((child, i) => render(child, i, node.type));
  switch (node.type) {
    case "text": {
      const start = node.value.indexOf(match);
      return start < 0 ? cjkSpacedText(node.value)
        : <span key={index}>{node.value.slice(0, start)}<mark>{match}</mark>{node.value.slice(start + match.length)}</span>;
    }
    case "heading": return createElement(`h${node.depth}`, { key: index }, children());
    case "paragraph":
      if (parent === "listItem" || parent === "blockquote") return children();
      if (blocks[index - 1]?.type === "list") return <div key={index} className="list-followup-preview">{children()}</div>;
      return <p key={index}>{children()}</p>;
    case "list": return node.ordered ? <ol key={index}>{children()}</ol> : <ul key={index}>{children()}</ul>;
    case "listItem": return <li key={index}>{children()}</li>;
    case "blockquote": return <blockquote key={index} aria-label="引用块排版预览">{children()}</blockquote>;
    case "code":
      if (node.lang === "mermaid") return <DeferredMermaidDiagram key={index} source={node.value} />;
      if (node.lang === "flow") return <DeferredFlowBlock key={index} source={node.value} />;
      return <pre key={index} aria-label="代码块排版预览"><code>{node.value}</code></pre>;
    case "table": {
      const [header, ...rows] = node.children;
      const cells = (row: typeof header, tag: "th" | "td") =>
        row.children.map((cell, i) => createElement(tag, { key: i }, cell.children.map((child, j) => render(child, j))));
      return <table key={index}><thead><tr>{cells(header, "th")}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={i}>{cells(row, "td")}</tr>)}</tbody></table>;
    }
    default: return null;
  }
}

export default function EditorAppearancePreview({ source, spacing, style }: {
  source: boolean; spacing: boolean; style: CSSProperties;
}) {
  if (!source) return <article className={`editor-appearance-preview editor-appearance-document ${spacing ? "editor-auto-cjk-spacing" : ""}`}
    style={style} aria-label="编辑器渲染排版预览">
    {blocks.map((block, index) => render(block, index))}
  </article>;
  return <div className="editor-appearance-preview editor-appearance-source-document" style={style} aria-label="源码模式排版预览">
    <div className="editor-appearance-source-lines" role="presentation">
      <div className="editor-appearance-source-gutter" aria-hidden="true">
        {lines.map((_, index) => <span className={index + 1 === activeLine ? "is-active" : ""} key={index}>{index + 1}</span>)}
      </div>
      <code className="editor-appearance-source-text">
        {lines.map((line, index) => <span key={index} className={index + 1 === activeLine ? "is-active" :
          headings.has(index + 1) ? "is-heading" : line.startsWith("```") ? "is-fence" : undefined}>{line}</span>)}
      </code>
    </div>
  </div>;
}
