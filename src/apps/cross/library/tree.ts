export interface LibraryNode { id: string; parentId: string | null; title: string; hasDraft?: boolean }
export interface LibraryRow<T> { item: T; depth: number; expanded?: boolean; context: boolean }

/** Include the ancestors of hits, without bringing in unrelated siblings.
 * Iterative traversal handles deep chains and never follows a cycle forever. */
export function libraryRows<T extends LibraryNode>(items: readonly T[], folded: ReadonlySet<string>, hits?: ReadonlySet<string>) {
  const byId = new Map(items.map(item => [item.id, item]));
  const visible = new Set<string>();
  if (hits) for (const id of hits) {
    let item = byId.get(id);
    while (item && !visible.has(item.id)) {
      visible.add(item.id);
      item = item.parentId ? byId.get(item.parentId) : undefined;
    }
  }
  const children = new Map<string | null, T[]>();
  for (const item of items) {
    if (hits && !visible.has(item.id)) continue;
    const parent = item.parentId && byId.has(item.parentId) ? item.parentId : null;
    const group = children.get(parent);
    if (group) group.push(item);
    else children.set(parent, [item]);
  }
  const rows: LibraryRow<T>[] = [];
  const pending: { item: T; depth: number }[] = [];
  const append = (nodes: T[], depth: number) => {
    for (let i = nodes.length - 1; i >= 0; i--) pending.push({ item: nodes[i], depth });
  };
  append(children.get(null) ?? [], 0);
  while (pending.length) {
    const { item, depth } = pending.pop()!;
    const group = children.get(item.id);
    const expanded = group ? !folded.has(item.id) : undefined;
    rows.push({ item, depth, expanded, context: Boolean(hits && !hits.has(item.id)) });
    if (group && expanded) append(group, depth + 1);
  }
  return rows;
}

export function libraryTreeAction(rows: readonly LibraryRow<LibraryNode>[], index: number, key: string, page: number) {
  const row = rows[index];
  if (!row) return;
  switch (key) {
    case "Home": return rows[0].item;
    case "End": return rows[rows.length - 1].item;
    case "PageUp": return rows[Math.max(0, index - page)].item;
    case "PageDown": return rows[Math.min(rows.length - 1, index + page)].item;
    case "ArrowUp": return rows[Math.max(0, index - 1)].item;
    case "ArrowDown": return rows[Math.min(rows.length - 1, index + 1)].item;
    case "ArrowRight": return row.expanded === false ? "toggle" : row.expanded ? rows[index + 1]?.item : row.item;
    case "ArrowLeft": return row.expanded ? "toggle" : rows.find(other => other.item.id === row.item.parentId)?.item ?? row.item;
    case "Enter": return "open";
  }
}
