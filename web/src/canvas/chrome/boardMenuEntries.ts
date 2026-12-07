import type { MenuEntry } from "./MenuList";

export type BoardMenuState = {
  hasNodes: boolean;
  layersOpen: boolean;
  minimapOn: boolean;
  snapToGrid: boolean;
  showLineage: boolean;
};

export type BoardMenuId = "template" | "present" | "layers" | "minimap" | "snap" | "lineage" | "clear";

/**
 * Things you do to the board as a whole. They are used rarely, so they live in
 * one menu (and the command palette) instead of on the toolbar.
 */
export function boardMenuEntries(state: BoardMenuState): MenuEntry[] {
  return [
    { id: "template", label: "Insert template…" },
    { id: "present", label: "Present", disabled: !state.hasNodes },
    { kind: "separator", id: "sep-view" },
    { id: "layers", label: "Layers", checked: state.layersOpen },
    { id: "minimap", label: "Minimap", checked: state.minimapOn },
    { id: "snap", label: "Snap to grid", checked: state.snapToGrid },
    { id: "lineage", label: "Lines between related images", checked: state.showLineage },
    { kind: "separator", id: "sep-danger" },
    { id: "clear", label: "Clear board…", destructive: true, disabled: !state.hasNodes },
  ];
}

export const EXPORT_MENU_ENTRIES: MenuEntry[] = [
  { id: "html", label: "Shareable page (HTML)", hint: "One file with images, video and prompts" },
  { id: "pdf", label: "PDF", hint: "The board, then one image per page" },
  { id: "png", label: "PNG image", hint: "A picture of what is on screen" },
];
