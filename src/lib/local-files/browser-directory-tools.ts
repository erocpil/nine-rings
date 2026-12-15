/** Only the fixed controls are measured. A collapsed button must not increase
 * the measured budget again and oscillate at the breakpoint. */
export function directoryButtonSlots(width: number, fixed: number, step: number): number {
  if (step <= 0) return 0;
  const path = Math.min(384, Math.max(150, width - 235));
  return Math.max(0, Math.floor((width - fixed - path) / step));
}

export function fitDirectoryButtons<T extends { id: string }>(tools: readonly T[], slots: number) {
  const order = ["home", "parent", "back", "tree", "forward"];
  const priority = (tool: T) => {
    const index = order.indexOf(tool.id);
    return index < 0 ? order.length : index;
  };
  const shown = new Set([...tools].sort((a, b) => priority(a) - priority(b)).slice(0, slots));
  return { visible: tools.filter(tool => shown.has(tool)), overflow: tools.filter(tool => !shown.has(tool)) };
}
