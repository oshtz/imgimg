import { describe, expect, it } from "vitest";
import { boardMenuEntries, EXPORT_MENU_ENTRIES, type BoardMenuState } from "../boardMenuEntries";
import { engineLabel, modelPickerEngine } from "../engines";
import { newFrame, newShape, newStickyNote, screenToBoard } from "../newNodes";
import { validatePersistedCanvasState } from "../../validateState";

const state: BoardMenuState = { hasNodes: true, layersOpen: false, minimapOn: true, snapToGrid: false, showLineage: true };
const items = (entries: ReturnType<typeof boardMenuEntries>) =>
  entries.flatMap((entry) => (entry.kind === "separator" || entry.kind === "heading" ? [] : [entry]));

describe("boardMenuEntries", () => {
  it("lists board-wide actions with their toggles reflecting the board", () => {
    const entries = items(boardMenuEntries(state));
    expect(entries.map((entry) => entry.id)).toEqual(["template", "present", "layers", "minimap", "snap", "lineage", "clear"]);
    expect(Object.fromEntries(entries.filter((entry) => entry.checked !== undefined).map((entry) => [entry.id, entry.checked]))).toEqual({
      layers: false,
      minimap: true,
      snap: false,
      lineage: true,
    });
  });

  it("marks clearing as destructive and disables it, and presenting, on an empty board", () => {
    const empty = items(boardMenuEntries({ ...state, hasNodes: false }));
    expect(empty.find((entry) => entry.id === "clear")).toMatchObject({ destructive: true, disabled: true });
    expect(empty.find((entry) => entry.id === "present")?.disabled).toBe(true);
    expect(items(boardMenuEntries(state)).find((entry) => entry.id === "clear")?.disabled).toBe(false);
  });

  it("offers three export formats", () => {
    expect(EXPORT_MENU_ENTRIES.map((entry) => entry.id)).toEqual(["html", "pdf", "png"]);
  });
});

describe("engines", () => {
  it("names known providers and passes unknown ones through", () => {
    expect(engineLabel("openrouter")).toBe("OpenRouter");
    expect(engineLabel("something-new")).toBe("something-new");
  });

  it("knows which engines have a model list to choose from", () => {
    expect(modelPickerEngine("fal")).toBe("fal");
    expect(modelPickerEngine("replicate")).toBe("replicate");
    expect(modelPickerEngine("comfyui")).toBeNull();
    expect(modelPickerEngine("kie")).toBeNull();
  });
});

describe("new canvas items", () => {
  it("centres a new item on the given point", () => {
    const note = newStickyNote({ x: 500, y: 300 }, "a");
    expect([note.x + note.width / 2, note.y + note.height / 2]).toEqual([500, 300]);
    const frame = newFrame({ x: 0, y: 0 }, "b");
    expect([frame.x, frame.y, frame.width, frame.height]).toEqual([-300, -200, 600, 400]);
    expect(newShape("circle", { x: 60, y: 60 }, "c")).toMatchObject({ type: "shape", shapeKind: "circle", x: 0, y: 0 });
  });

  it("makes items the canvas accepts when a board is loaded", () => {
    const nodes = [newStickyNote({ x: 0, y: 0 }, "a"), newFrame({ x: 0, y: 0 }, "b"), newShape("rect", { x: 0, y: 0 }, "c")];
    const result = validatePersistedCanvasState({ nodes, chatMessages: [], chatWorkflowId: null, nextZIndex: 4, connectors: [] });
    expect(result?.nodes).toHaveLength(3);
  });

  it("converts a screen point to board coordinates through pan and zoom", () => {
    expect(screenToBoard({ x: 300, y: 200 }, { x: 100, y: 50, scale: 0.5 })).toEqual({ x: 400, y: 300 });
  });
});
