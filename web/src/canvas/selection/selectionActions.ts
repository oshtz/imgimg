import type { CanvasNode } from "../types";
import { toolInputForNodeType } from "../tools/catalog";

export type SelectionActionId =
  | "play"
  | "orbit"
  | "render-view"
  | "reset-view"
  | "fix-orientation"
  | "tools"
  | "variations"
  | "crop"
  | "inpaint"
  | "upscale"
  | "outpaint"
  | "remove-background"
  | "align"
  | "history"
  | "retry"
  | "reuse-settings"
  | "copy-prompt"
  | "zoom"
  | "duplicate"
  | "front"
  | "back"
  | "lock"
  | "download"
  | "export-png"
  | "export-html"
  | "export-pdf"
  | "delete";

export type SelectionAction = {
  id: SelectionActionId;
  label: string;
  /** "bar": a button above the selection. "more": in the overflow menu only. */
  placement: "bar" | "more";
  /** Menu section; a divider is drawn where it changes. */
  section: "make" | "prompt" | "arrange" | "export" | "danger";
  destructive?: boolean;
};

/** What the app is currently able to do, independent of the selection. */
export type SelectionCapabilities = {
  inpaint: boolean;
  outpaint: boolean;
  removeBackground: boolean;
  upscale: boolean;
  exportPng: boolean;
};

/** Most buttons the bar shows before the rest move into the overflow menu. */
export const MAX_BAR_ACTIONS = 4;

const isImage = (node: CanvasNode) => !node.type || node.type === "image";
const isMedia = (node: CanvasNode) => node.type === "video" || node.type === "audio";
const isMesh = (node: CanvasNode) => node.type === "mesh";
const isReady = (node: CanvasNode) => !node.loadingStatus;

/**
 * Everything that can be done to the current selection, in display order.
 * The bar above the selection shows the "bar" actions; its overflow menu and
 * the right-click menu show the whole list, so the two never disagree.
 */
export function selectionActions(nodes: CanvasNode[], can: SelectionCapabilities): SelectionAction[] {
  if (nodes.length === 0) return [];
  const single = nodes.length === 1 ? nodes[0]! : null;
  const actions: SelectionAction[] = [];

  // What you can make from this item, most used first.
  const make: Array<{ id: SelectionActionId; label: string }> = [];
  if (single?.loadingStatus === "failed" && single.generationId) {
    make.push({ id: "retry", label: "Retry" });
  }
  if (single && isReady(single)) {
    if (isMedia(single) && single.src) make.push({ id: "play", label: "Play" });
    if (isMesh(single) && single.src) {
      // Turn the model in place, then make a picture of the view for an image or video model.
      make.push({ id: "orbit", label: "Orbit" }, { id: "render-view", label: "Render view" });
    }
    if (toolInputForNodeType(single.type) && single.src) make.push({ id: "tools", label: "Tools" });
    if (single.generationId) make.push({ id: "history", label: "History" });
    if (isImage(single)) {
      if (single.generationId) make.push({ id: "variations", label: "Variations" });
      make.push({ id: "crop", label: "Crop" });
      if (can.inpaint) make.push({ id: "inpaint", label: "Inpaint" });
      if (can.upscale && single.src) make.push({ id: "upscale", label: "Upscale" });
      if (can.outpaint) make.push({ id: "outpaint", label: "Outpaint" });
      if (can.removeBackground && single.generationId) make.push({ id: "remove-background", label: "Remove background" });
    }
  }
  make.forEach((entry, index) =>
    actions.push({ ...entry, placement: index < MAX_BAR_ACTIONS ? "bar" : "more", section: "make" }),
  );

  if (single && isMesh(single) && single.src && isReady(single)) {
    if (single.meshView || single.meshLight) actions.push({ id: "reset-view", label: "Reset to isometric view", placement: "more", section: "make" });
    actions.push({ id: "fix-orientation", label: "Fix orientation (turn upright)", placement: "more", section: "make" });
  }

  if (single?.prompt && isReady(single)) {
    if (single.generationId) actions.push({ id: "reuse-settings", label: "Load prompt and model", placement: "more", section: "prompt" });
    actions.push({ id: "copy-prompt", label: "Copy prompt", placement: "more", section: "prompt" });
  }

  const several = nodes.length > 1;
  const count = several ? ` (${nodes.length})` : "";
  if (several) actions.push({ id: "align", label: "Align and arrange", placement: "bar", section: "arrange" });
  actions.push({ id: "zoom", label: "Zoom to selection", placement: several ? "bar" : "more", section: "arrange" });
  // Items with nothing to make still get one useful button beside the menu.
  actions.push({ id: "duplicate", label: `Duplicate${count}`, placement: make.length === 0 && !several ? "bar" : "more", section: "arrange" });
  actions.push({ id: "front", label: "Bring to front", placement: "more", section: "arrange" });
  actions.push({ id: "back", label: "Send to back", placement: "more", section: "arrange" });
  actions.push({ id: "lock", label: nodes.some((node) => !node.locked) ? `Lock${count}` : `Unlock${count}`, placement: "more", section: "arrange" });

  if (single && (isImage(single) || isMesh(single)) && single.src && isReady(single)) {
    actions.push({ id: "download", label: isMesh(single) ? "Download 3D file" : "Download", placement: "more", section: "export" });
  }
  if (can.exportPng) actions.push({ id: "export-png", label: `Export as PNG${count}`, placement: "more", section: "export" });
  actions.push({ id: "export-html", label: `Export as page (HTML)${count}`, placement: "more", section: "export" });
  actions.push({ id: "export-pdf", label: `Export as PDF${count}`, placement: "more", section: "export" });

  actions.push({ id: "delete", label: `Delete${count}`, placement: "bar", section: "danger", destructive: true });
  return actions;
}

export function barActions(actions: SelectionAction[]): SelectionAction[] {
  return actions.filter((action) => action.placement === "bar");
}

/** The overflow menu: what the bar does not already show. */
export function overflowActions(actions: SelectionAction[]): SelectionAction[] {
  return actions.filter((action) => action.placement === "more");
}
