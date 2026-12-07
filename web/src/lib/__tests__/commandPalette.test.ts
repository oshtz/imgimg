import { describe, expect, it } from "vitest";
import {
  buildAppCommands,
  filterCommands,
  groupCommands,
  isPaletteShortcut,
  moveSelection,
  palettePosition,
  parseCommandId,
  scoreCommand,
  type PaletteCommand,
} from "../commandPalette";

const commands: PaletteCommand[] = [
  { id: "a", title: "Export as PDF", group: "This board", keywords: "share download" },
  { id: "b", title: "New board", group: "Boards", keywords: "canvas create" },
  { id: "c", title: "API keys", group: "Settings", keywords: "providers replicate" },
  { id: "d", title: "Café moodboard", group: "Boards" },
  { id: "e", title: "Compare models", group: "Go to" },
];

describe("scoreCommand", () => {
  it("matches everything for an empty query", () => {
    expect(scoreCommand(commands[0]!, "")).toBeGreaterThan(0);
    expect(scoreCommand(commands[0]!, "   ")).toBeGreaterThan(0);
  });

  it("ranks a title prefix above a later word, a substring, a keyword and a loose match", () => {
    const command: PaletteCommand = { id: "x", title: "Export board", group: "g", keywords: "share" };
    const prefix = scoreCommand(command, "exp");
    const wordStart = scoreCommand(command, "boa");
    const inside = scoreCommand(command, "oard");
    const keyword = scoreCommand(command, "share");
    const loose = scoreCommand(command, "ebd");
    expect(prefix).toBeGreaterThan(wordStart);
    expect(wordStart).toBeGreaterThan(inside);
    expect(inside).toBeGreaterThan(keyword);
    expect(keyword).toBeGreaterThan(loose);
    expect(loose).toBeGreaterThan(0);
  });

  it("requires every word to match and ignores case and accents", () => {
    expect(scoreCommand(commands[0]!, "export pdf")).toBeGreaterThan(0);
    expect(scoreCommand(commands[0]!, "export zzz")).toBe(0);
    expect(scoreCommand(commands[3]!, "CAFE")).toBeGreaterThan(0);
    expect(scoreCommand(commands[2]!, "settings")).toBeGreaterThan(0);
  });

  it("does not treat regex characters specially or match two-letter noise loosely", () => {
    expect(scoreCommand(commands[0]!, "(.*)")).toBe(0);
    expect(scoreCommand(commands[0]!, "ep")).toBe(0);
  });
});

describe("filterCommands", () => {
  it("returns everything in order for an empty query", () => {
    expect(filterCommands(commands, "").map((c) => c.id)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("orders by relevance, then original order, and applies the limit", () => {
    expect(filterCommands(commands, "board").map((c) => c.id)).toEqual(["b", "d", "a"]);
    expect(filterCommands(commands, "board", 1).map((c) => c.id)).toEqual(["b"]);
    expect(filterCommands(commands, "nothing matches this")).toEqual([]);
  });
});

describe("moveSelection", () => {
  it("wraps at both ends", () => {
    expect(moveSelection(0, 1, 3)).toBe(1);
    expect(moveSelection(2, 1, 3)).toBe(0);
    expect(moveSelection(0, -1, 3)).toBe(2);
    expect(moveSelection(5, 1, 0)).toBe(0);
  });
});

describe("isPaletteShortcut", () => {
  it("accepts Cmd+K and Ctrl+K only", () => {
    expect(isPaletteShortcut({ key: "k", metaKey: true })).toBe(true);
    expect(isPaletteShortcut({ key: "K", ctrlKey: true })).toBe(true);
    expect(isPaletteShortcut({ key: "k" })).toBe(false);
    expect(isPaletteShortcut({ key: "k", metaKey: true, shiftKey: true })).toBe(false);
    expect(isPaletteShortcut({ key: "k", ctrlKey: true, altKey: true })).toBe(false);
    expect(isPaletteShortcut({ key: "j", metaKey: true })).toBe(false);
  });
});

describe("groupCommands", () => {
  it("groups consecutive commands under their heading", () => {
    const grouped = groupCommands([commands[1]!, commands[3]!, commands[2]!, commands[0]!]);
    expect(grouped.map((g) => [g.group, g.commands.length])).toEqual([["Boards", 2], ["Settings", 1], ["This board", 1]]);
    expect(groupCommands([])).toEqual([]);
  });
});

describe("buildAppCommands", () => {
  const context = {
    canvases: [{ id: "c1", name: "Launch" }, { id: "c2", name: "Moodboard" }],
    activeCanvasId: "c1",
    canvasOpen: true,
    workflows: [{ id: "flux-dev", label: "Flux Dev" }],
    theme: "dark" as const,
  };

  it("offers board commands only while a board is open, and not the open board itself", () => {
    const open = buildAppCommands(context).map((c) => c.id);
    expect(open).toContain("canvas:export-pdf");
    expect(open).not.toContain("board:c1");
    expect(open).toContain("board:c2");

    const closed = buildAppCommands({ ...context, canvasOpen: false }).map((c) => c.id);
    expect(closed.some((id) => id.startsWith("canvas:"))).toBe(false);
    expect(closed).toContain("board:c1");
  });

  it("includes navigation, settings, workflows and a theme switch that names the other theme", () => {
    const built = buildAppCommands(context);
    const ids = built.map((c) => c.id);
    for (const id of ["board-new:", "view:gallery", "settings:connect", "settings:api-keys", "workflow:flux-dev", "theme:toggle"]) {
      expect(ids).toContain(id);
    }
    expect(new Set(ids).size).toBe(ids.length);
    expect(built.find((c) => c.id === "theme:toggle")!.title).toMatch(/light/);
    expect(buildAppCommands({ ...context, theme: "light" }).find((c) => c.id === "theme:toggle")!.title).toMatch(/dark/);
  });

  it("finds things by what people type", () => {
    const built = buildAppCommands(context);
    expect(filterCommands(built, "mood")[0]!.id).toBe("board:c2");
    expect(filterCommands(built, "pdf")[0]!.id).toBe("canvas:export-pdf");
    expect(filterCommands(built, "mcp")[0]!.id).toBe("settings:connect");
    expect(filterCommands(built, "flux")[0]!.id).toBe("workflow:flux-dev");
    expect(filterCommands(built, "replicate")[0]!.id).toBe("settings:api-keys");
  });
});

describe("parseCommandId", () => {
  it("splits on the first colon", () => {
    expect(parseCommandId("board:abc")).toEqual({ kind: "board", arg: "abc" });
    expect(parseCommandId("workflow:fal:video")).toEqual({ kind: "workflow", arg: "fal:video" });
    expect(parseCommandId("board-new:")).toEqual({ kind: "board-new", arg: "" });
    expect(parseCommandId("plain")).toEqual({ kind: "plain", arg: "" });
  });
});

describe("palettePosition", () => {
  const viewport = { width: 1000, height: 700 };
  const size = { width: 340, height: 380 };

  it("opens at the pointer when there is room", () => {
    expect(palettePosition({ x: 200, y: 150 }, viewport, size)).toEqual({ left: 200, top: 150 });
  });

  it("stays on screen near the right and bottom edges", () => {
    expect(palettePosition({ x: 990, y: 690 }, viewport, size)).toEqual({ left: 648, top: 308 });
  });

  it("keeps a margin at the top left", () => {
    expect(palettePosition({ x: 0, y: 0 }, viewport, size)).toEqual({ left: 12, top: 12 });
  });
});

describe("board commands", () => {
  const context = { canvases: [{ id: "b1", name: "One" }], activeCanvasId: "b1", workflows: [], theme: "dark" as const };

  it("offers the board-wide actions that left the toolbar, only while a board is open", () => {
    const open = buildAppCommands({ ...context, canvasOpen: true }).map((command) => command.id);
    for (const id of ["add-note", "add-frame", "add-model", "template", "fit", "present", "toggle-layers", "toggle-minimap", "toggle-snap", "toggle-lineage", "export-png", "clear"]) {
      expect(open).toContain(`canvas:${id}`);
    }
    const closed = buildAppCommands({ ...context, canvasOpen: false }).map((command) => command.id);
    expect(closed.filter((id) => id.startsWith("canvas:"))).toEqual([]);
  });

  it("puts adding things first, ahead of panels and export", () => {
    const ids = buildAppCommands({ ...context, canvasOpen: true }).map((command) => command.id);
    expect(ids.slice(0, 5)).toEqual(["canvas:focus-prompt", "canvas:add-note", "canvas:add-frame", "canvas:add-model", "canvas:template"]);
  });
});
