/** Only the fixed controls are measured. A collapsed button must not increase
 * the measured budget again and oscillate at the breakpoint. */
export function directoryButtonSlots(width: number, fixed: number, step: number): number {
  if (step <= 0) return 0;
  const path = Math.min(384, Math.max(150, width - 235));
  return Math.max(0, Math.floor((width - fixed - path) / step));
}

export function fitDirectoryButtons<T extends { id: string }>(tools: readonly T[], slots: number) {
  const order = ["home", "parent", "back", "tree", "forward", "hidden"];
  const priority = (tool: T) => {
    const index = order.indexOf(tool.id);
    return index < 0 ? order.length : index;
  };
  const shown = new Set([...tools].sort((a, b) => priority(a) - priority(b)).slice(0, slots));
  return { visible: tools.filter(tool => shown.has(tool)), overflow: tools.filter(tool => !shown.has(tool)) };
}

export const DIRECTORY_TOOLS = {
  back: ["后退目录", "chevronLeft"], forward: ["前进目录", "chevronRight"],
  parent: ["上级目录", "arrowUp"], home: ["返回固定目录", "pageTop"],
  tree: ["树形视图", "folderTree"], hidden: ["显示隐藏项", "eye"],
  expand: ["展开所有目录", "folderExpand"], collapse: ["折叠所有目录", "folderCollapse"],
  refresh: ["刷新目录", "refresh"], favorite: ["收藏当前目录", "star"],
  favorites: ["常用目录", "bookmark"], history: ["路径历史", "history"],
  copyPath: ["复制当前目录路径", "copy"], roots: ["选择已授权目录", "folder"],
  "list-settings": ["文件列表展示", "sliders"], shell: ["在当前目录执行命令", "commandPrompt"],
} as const;

export type DirectoryToolId = keyof typeof DIRECTORY_TOOLS;
export type LayoutItem = DirectoryToolId | "path";
export interface DirectoryLayout {
  order: LayoutItem[];
  dividers: DirectoryToolId[];
  filter: boolean;
}
export const DEFAULT_DIRECTORY_LAYOUT: DirectoryLayout = {
  order: ["back", "forward", "parent", "home", "path", "tree", "hidden"], dividers: [], filter: true,
};
export const DIRECTORY_LAYOUT_KEY = "directory-toolbar-v1";

export function parseDirectoryLayout(raw: string | null): DirectoryLayout {
  if (!raw || raw.length > 4096) return DEFAULT_DIRECTORY_LAYOUT;
  try {
    const { order, dividers, filter } = JSON.parse(raw);
    const known = (id: unknown): id is DirectoryToolId => typeof id === "string" && Object.prototype.hasOwnProperty.call(DIRECTORY_TOOLS, id);
    if (!Array.isArray(order) || order.length > 32 || !order.includes("path") ||
      !Array.isArray(dividers) || dividers.length > 32 || typeof filter !== "boolean") return DEFAULT_DIRECTORY_LAYOUT;
    const valid = [...new Set<LayoutItem>(order.filter(id => id === "path" || known(id)))];
    return { order: valid, dividers: [...new Set(dividers.filter(known))].filter(id => valid.includes(id)), filter };
  } catch { return DEFAULT_DIRECTORY_LAYOUT; }
}

export function moveDirectoryTool(order: LayoutItem[], id: DirectoryToolId, destination: number) {
  const current = order.indexOf(id);
  if (current < 0 || current === destination || destination < 0 || destination >= order.length) return order;
  const next = [...order];
  next.splice(current, 1);
  next.splice(destination, 0, id);
  return next;
}
