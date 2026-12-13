import catalog from "./menu-catalog.json";

export type WorkbenchMenuRole = "browser" | "editor";
export interface WorkbenchMenuEntry {
  id?: string;
  text?: string;
  scope?: WorkbenchMenuRole;
  accelerator?: string;
  checkable?: boolean;
  separator?: boolean;
  items?: WorkbenchMenuEntry[];
}

export const workbenchMenus = catalog as WorkbenchMenuEntry[];

export function workbenchMenuCommands(entries = workbenchMenus): WorkbenchMenuEntry[] {
  return entries.flatMap(entry => entry.items ? workbenchMenuCommands(entry.items) : entry.id ? [entry] : []);
}

const commands = workbenchMenuCommands();
export const workbenchMenuShortcuts = (role: WorkbenchMenuRole) => commands.filter(entry => entry.accelerator && (!entry.scope || entry.scope === role));

export function menuShortcutLabel(accelerator: string, mac: boolean) {
  const parts = accelerator.split("+");
  if (!mac) return parts.map(key => key === "Command" ? "Ctrl" : key).join("+");
  return parts.map(key => ({ Command: "⌘", Alt: "⌥", Control: "⌃", Shift: "⇧", Enter: "↩", Backslash: "\\" })[key] ?? key).join("");
}
