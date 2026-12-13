import { describe, expect, it } from "vitest";
import type { CanvasNode } from "../../types";
import { selectionMenuEntries } from "../menuEntries";
import { barActions, MAX_BAR_ACTIONS, overflowActions, selectionActions, type SelectionCapabilities } from "../selectionActions";

const ALL: SelectionCapabilities = { inpaint: true, outpaint: true, removeBackground: true, upscale: true, exportPng: true };
const NONE: SelectionCapabilities = { inpaint: false, outpaint: false, removeBackground: false, upscale: false, exportPng: false };

function node(overrides: Partial<CanvasNode> = {}): CanvasNode {
  return { id: "n1", src: "data:image/png;base64,AA", x: 0, y: 0, width: 100, height: 100, naturalWidth: 100, naturalHeight: 100, zIndex: 1, ...overrides };
}
const ids = (list: { id: string }[]) => list.map((entry) => entry.id);

describe("selectionActions", () => {
  it("offers nothing for an empty selection", () => {
    expect(selectionActions([], ALL)).toEqual([]);
  });

  it("keeps the bar short for a generated image and moves the rest to the menu", () => {
    const actions = selectionActions([node({ generationId: "g1", prompt: "a fox" })], ALL);
    expect(ids(barActions(actions))).toEqual(["tools", "history", "variations", "crop", "delete"]);
    expect(barActions(actions).filter((a) => a.section === "make")).toHaveLength(MAX_BAR_ACTIONS);
    expect(ids(overflowActions(actions))).toEqual([
      "inpaint", "upscale", "outpaint", "remove-background",
      "reuse-settings", "copy-prompt",
      "zoom", "duplicate", "front", "back", "lock",
      "download", "export-png", "export-html", "export-pdf",
    ]);
  });

  it("leaves out what the app cannot do right now", () => {
    const actions = selectionActions([node({ generationId: "g1" })], NONE);
    expect(ids(actions)).not.toContain("inpaint");
    expect(ids(actions)).not.toContain("upscale");
    expect(ids(actions)).not.toContain("outpaint");
    expect(ids(actions)).not.toContain("remove-background");
    expect(ids(actions)).not.toContain("export-png");
    expect(ids(barActions(actions))).toEqual(["tools", "history", "variations", "crop", "delete"]);
  });

  it("does not offer variations, rerun or background removal for an imported image", () => {
    const actions = selectionActions([node()], ALL);
    expect(ids(actions)).not.toContain("variations");
    expect(ids(actions)).not.toContain("reuse-settings");
    expect(ids(actions)).not.toContain("remove-background");
    expect(ids(actions)).toContain("crop");
  });

  it("retries only failed jobs with a saved generation", () => {
    const failed = node({ loadingStatus: "failed", generationId: "g1" });
    expect(ids(barActions(selectionActions([failed], ALL)))).toEqual(["retry", "delete"]);
    expect(ids(selectionActions([{ ...failed, generationId: undefined }], ALL))).not.toContain("retry");
  });

  it("offers only arranging while an image is still generating", () => {
    const actions = selectionActions([node({ src: "", loadingStatus: "running", generationId: "g1" })], ALL);
    expect(actions.filter((a) => a.section === "make")).toEqual([]);
    expect(ids(actions)).not.toContain("download");
    expect(ids(barActions(actions))).toEqual(["duplicate", "delete"]);
  });

  it("leads with Play for video and audio", () => {
    expect(ids(barActions(selectionActions([node({ type: "video" })], ALL)))).toEqual(["play", "tools", "delete"]);
    expect(ids(barActions(selectionActions([node({ type: "audio" })], ALL)))).toEqual(["play", "delete"]);
  });

  it("gives notes, frames and shapes a duplicate button and no image actions", () => {
    for (const type of ["text", "frame", "shape"] as const) {
      const actions = selectionActions([node({ type, src: "" })], ALL);
      expect(ids(barActions(actions))).toEqual(["duplicate", "delete"]);
      expect(ids(actions)).not.toContain("download");
      expect(ids(actions)).not.toContain("crop");
    }
  });

  it("offers aligning and counts the items for several selected", () => {
    const actions = selectionActions([node(), node({ id: "n2" }), node({ id: "n3" })], ALL);
    expect(ids(barActions(actions))).toEqual(["align", "zoom", "delete"]);
    expect(actions.find((a) => a.id === "delete")?.label).toBe("Delete (3)");
    expect(actions.find((a) => a.id === "duplicate")?.label).toBe("Duplicate (3)");
    expect(ids(actions)).not.toContain("crop");
    expect(ids(actions)).not.toContain("download");
  });

  it("says Unlock only when everything selected is locked", () => {
    expect(selectionActions([node({ locked: true })], ALL).find((a) => a.id === "lock")?.label).toBe("Unlock");
    expect(selectionActions([node({ locked: true }), node({ id: "n2" })], ALL).find((a) => a.id === "lock")?.label).toBe("Lock (2)");
  });

  it("lists every action exactly once, with delete last", () => {
    const actions = selectionActions([node({ generationId: "g1", prompt: "x" })], ALL);
    expect(new Set(ids(actions)).size).toBe(actions.length);
    expect(actions[actions.length - 1]?.id).toBe("delete");
  });
});


describe("selectionMenuEntries", () => {
  it("puts a divider wherever the section changes and marks delete as destructive", () => {
    const entries = selectionMenuEntries(selectionActions([node({ generationId: "g1", prompt: "x" })], ALL));
    const separators = entries.filter((entry) => entry.kind === "separator");
    expect(separators).toHaveLength(4);
    expect(entries[0]).toMatchObject({ id: "tools", label: "Tools" });
    const last = entries[entries.length - 1];
    expect(last).toMatchObject({ id: "delete", destructive: true });
    expect(entries[entries.length - 2]?.kind).toBe("separator");
  });

  it("has no dividers within one section", () => {
    const entries = selectionMenuEntries([
      { id: "front", label: "Bring to front", placement: "more", section: "arrange" },
      { id: "back", label: "Send to back", placement: "more", section: "arrange" },
    ]);
    expect(entries.map((entry) => entry.id)).toEqual(["front", "back"]);
  });
});

describe("a 3D model", () => {
  const model: CanvasNode = { id: "m1", type: "mesh", src: "asset://x/import.glb", x: 0, y: 0, width: 360, height: 360, naturalWidth: 360, naturalHeight: 360, zIndex: 1, title: "chair" };
  const idsOf = (nodes: CanvasNode[]) => selectionActions(nodes, ALL).map((action) => action.id);

  it("leads with orbiting it and rendering the view", () => {
    const actions = selectionActions([model], ALL);
    expect(barActions(actions).map((action) => action.id)).toEqual(["orbit", "render-view", "delete"]);
    expect(actions.find((action) => action.id === "download")?.label).toBe("Download 3D file");
    expect(idsOf([model])).toContain("fix-orientation");
  });

  it("has none of the image-only actions", () => {
    for (const id of ["tools", "variations", "crop", "inpaint", "upscale", "outpaint", "remove-background", "play"]) {
      expect(idsOf([model])).not.toContain(id);
    }
  });

  it("offers a reset only once it has been turned or relit", () => {
    expect(idsOf([model])).not.toContain("reset-view");
    expect(idsOf([{ ...model, meshView: { yaw: 0, pitch: 10, lens: 50 } }])).toContain("reset-view");
    expect(idsOf([{ ...model, meshLight: { azimuth: 90, elevation: 50, intensity: 1 } }])).toContain("reset-view");
  });

  it("cannot be orbited while it is still being imported", () => {
    const importing = { ...model, src: undefined, loadingStatus: "running" as const };
    expect(idsOf([importing])).not.toContain("orbit");
    expect(idsOf([importing])).not.toContain("download");
  });
});
