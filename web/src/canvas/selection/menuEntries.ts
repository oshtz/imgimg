import type { MenuEntry } from "../chrome/MenuList";
import type { SelectionAction } from "./selectionActions";

/** Menu rows for a list of selection actions, with a divider wherever the section changes. */
export function selectionMenuEntries(actions: SelectionAction[]): MenuEntry[] {
  const entries: MenuEntry[] = [];
  actions.forEach((action, index) => {
    const previous = actions[index - 1];
    if (previous && previous.section !== action.section) entries.push({ kind: "separator", id: `sep-${action.section}-${index}` });
    entries.push({ id: action.id, label: action.label, destructive: action.destructive });
  });
  return entries;
}
