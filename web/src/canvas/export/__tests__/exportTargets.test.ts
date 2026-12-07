import { describe, expect, it } from "vitest";
import type { CanvasNode } from "../../types";
import { boundsOf, exportFileName, exportTitle, readingOrder, resolveExportNodes } from "../exportTargets";

function node(id: string, overrides: Partial<CanvasNode> = {}): CanvasNode {
  return { id, x: 0, y: 0, width: 100, height: 100, naturalWidth: 100, naturalHeight: 100, zIndex: 1, ...overrides };
}

describe("resolveExportNodes", () => {
  const nodes = [
    node("frame", { type: "frame", title: "Hero" }),
    node("in-frame", { parentFrameId: "frame" }),
    node("loose"),
    node("hidden", { hidden: true }),
    node("pending", { loadingStatus: "running", parentFrameId: "frame" }),
    node("other-frame-child", { parentFrameId: "elsewhere" }),
  ];

  it("exports the whole board when nothing is selected", () => {
    expect(resolveExportNodes(nodes, new Set()).map((n) => n.id)).toEqual(["frame", "in-frame", "loose", "other-frame-child"]);
    expect(resolveExportNodes(nodes, []).map((n) => n.id)).toHaveLength(4);
  });

  it("includes the contents of a selected frame", () => {
    expect(resolveExportNodes(nodes, new Set(["frame"])).map((n) => n.id)).toEqual(["frame", "in-frame"]);
  });

  it("exports just the selection otherwise, skipping hidden and unfinished nodes", () => {
    expect(resolveExportNodes(nodes, ["loose", "hidden", "pending"]).map((n) => n.id)).toEqual(["loose"]);
    // Selecting a child does not drag its frame in.
    expect(resolveExportNodes(nodes, ["in-frame"]).map((n) => n.id)).toEqual(["in-frame"]);
  });
});

describe("boundsOf", () => {
  it("covers every node, with optional padding", () => {
    const nodes = [node("a", { x: 10, y: 20 }), node("b", { x: 200, y: -50, width: 50, height: 400 })];
    expect(boundsOf(nodes)).toEqual({ x: 10, y: -50, width: 240, height: 400 });
    expect(boundsOf(nodes, 10)).toEqual({ x: 0, y: -60, width: 260, height: 420 });
    expect(boundsOf([])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });
});

describe("exportTitle / exportFileName", () => {
  it("uses a lone frame's title, otherwise the fallback", () => {
    expect(exportTitle([node("f", { type: "frame", title: " Hero shots " }), node("a")], "My board")).toBe("Hero shots");
    expect(exportTitle([node("f", { type: "frame", title: "A" }), node("g", { type: "frame", title: "B" })], "My board")).toBe("My board");
    expect(exportTitle([node("f", { type: "frame" })], "  ")).toBe("Board");
  });

  it("builds a safe file name", () => {
    expect(exportFileName("Hero shots: v2 / final!", "pdf")).toBe("hero-shots-v2-final.pdf");
    expect(exportFileName("../../etc/passwd", "html")).toBe("etcpasswd.html");
    expect(exportFileName("  ", "html")).toBe("board.html");
    expect(exportFileName("Café Été", "html")).toBe("cafe-ete.html");
    expect(exportFileName("x".repeat(200), "pdf")).toHaveLength(64);
  });
});

describe("readingOrder", () => {
  it("reads rows top to bottom, left to right, tolerating ragged rows", () => {
    const nodes = [
      node("r2c1", { x: 0, y: 300 }),
      node("r1c2", { x: 200, y: 12 }),
      node("r1c1", { x: 0, y: 0 }),
      node("r2c2", { x: 200, y: 290 }),
    ];
    expect(readingOrder(nodes).map((n) => n.id)).toEqual(["r1c1", "r1c2", "r2c1", "r2c2"]);
    // The input is left alone.
    expect(nodes[0]!.id).toBe("r2c1");
  });
});
