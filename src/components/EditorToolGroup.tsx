import type { ReactNode } from "react";

// The host owns the command buttons. A selection changes their priority,
// never their handlers, shortcuts or availability.
const groups = {
  clipboard: "剪贴板",
  inline: "行内格式",
  text: "字号与颜色",
  table: "表格选择与操作",
  objects: "结构选区",
  headings: "正文与标题",
  blocks: "块与列表",
  indent: "缩进与换行",
  insert: "插入内容",
  references: "复制引用",
  format: "源码整理",
  navigate: "结构导航",
  history: "编辑历史",
  find: "查找与跳转",
  fold: "折叠与展开",
  view: "显示选项",
  export: "导出文件",
} as const;

type Group = keyof typeof groups;
export const selectionGroupOrder: readonly string[] = Object.keys(groups);

export function EditorToolGroup({
  name,
  children,
}: {
  name: Group;
  children: ReactNode;
}) {
  return (
    <div
      className="editor-tool-group"
      role="group"
      data-editor-tools={name}
      aria-label={groups[name]}
    >
      {children}
    </div>
  );
}
