import { describe, expect, it } from "vitest";
import type { CanvasNode } from "../../types";
import { overviewScale, paintOrder, renderBoard, wrapLines } from "../boardRender";

function node(id: string, overrides: Partial<CanvasNode> = {}): CanvasNode {
  return { id, x: 0, y: 0, width: 100, height: 100, naturalWidth: 100, naturalHeight: 100, zIndex: 1, ...overrides };
}

/** A stand-in 2D context that records what was drawn and tracks the transform. */
function recorder() {
  const calls: Array<{ op: string; args: unknown[]; at: { x: number; y: number; scale: number }; fill: string }> = [];
  const stack: Array<{ x: number; y: number; scale: number }> = [];
  let current = { x: 0, y: 0, scale: 1 };
  const state: Record<string, unknown> = { fillStyle: "", strokeStyle: "", font: "", lineWidth: 1 };
  const record = (op: string) => (...args: unknown[]) => {
    calls.push({ op, args, at: { ...current }, fill: String(state.fillStyle) });
  };
  const context = {
    save: () => stack.push({ ...current }),
    restore: () => {
      current = stack.pop() ?? current;
    },
    scale: (sx: number) => {
      current = { ...current, scale: current.scale * sx };
    },
    translate: (tx: number, ty: number) => {
      current = { ...current, x: current.x + tx * current.scale, y: current.y + ty * current.scale };
    },
    measureText: (text: string) => ({ width: text.length * 7 }),
    fillRect: record("fillRect"),
    strokeRect: record("strokeRect"),
    fillText: record("fillText"),
    drawImage: record("drawImage"),
    beginPath: record("beginPath"),
    rect: record("rect"),
    ellipse: record("ellipse"),
    moveTo: record("moveTo"),
    lineTo: record("lineTo"),
    closePath: record("closePath"),
    fill: record("fill"),
    stroke: record("stroke"),
  };
  const proxy = new Proxy(context as Record<string, unknown>, {
    get: (target, key: string) => (key in target ? target[key] : state[key]),
    set: (_target, key: string, value) => {
      state[key] = value;
      return true;
    },
  });
  return { context: proxy as unknown as CanvasRenderingContext2D, calls };
}

const stickyColors = { yellow: { bg: "#fef08a" }, blue: { bg: "#bfdbfe" } };

describe("overviewScale", () => {
  it("shrinks large boards to fit and never enlarges past the limit", () => {
    expect(overviewScale({ width: 6000, height: 3000 }, 3000)).toBe(0.5);
    expect(overviewScale({ width: 1000, height: 4000 }, 2000)).toBe(0.5);
    expect(overviewScale({ width: 100, height: 100 }, 3000)).toBe(2);
    expect(overviewScale({ width: 100, height: 100 }, 3000, 1)).toBe(1);
    expect(overviewScale({ width: 0, height: 0 }, 3000)).toBe(1);
  });
});

describe("wrapLines", () => {
  const measure = (text: string) => text.length * 10;

  it("wraps at word boundaries and keeps blank lines between paragraphs", () => {
    expect(wrapLines("one two three four", 90, measure)).toEqual(["one two", "three", "four"]);
    expect(wrapLines("Title\n\nBody text", 500, measure)).toEqual(["Title", "", "Body text"]);
    expect(wrapLines("", 100, measure)).toEqual([]);
    expect(wrapLines("word\n\n", 100, measure)).toEqual(["word"]);
  });

  it("marks truncated text", () => {
    expect(wrapLines("one two three four", 90, measure, 2)).toEqual(["one two", "three…"]);
  });

  it("keeps a word that is wider than the box on its own line", () => {
    expect(wrapLines("a supercalifragilistic b", 50, measure)).toEqual(["a", "supercalifragilistic", "b"]);
  });
});

describe("paintOrder", () => {
  it("puts frames behind everything, then orders by z-index, skipping hidden and unfinished nodes", () => {
    const nodes = [
      node("top", { zIndex: 9 }),
      node("frame", { type: "frame", zIndex: 20 }),
      node("hidden", { hidden: true }),
      node("pending", { loadingStatus: "running" }),
      node("low", { zIndex: 2 }),
    ];
    expect(paintOrder(nodes).map((n) => n.id)).toEqual(["frame", "low", "top"]);
    expect(nodes[0]!.id).toBe("top");
  });
});

describe("renderBoard", () => {
  const bounds = { x: 100, y: 200, width: 1000, height: 500 };

  it("fills the background and places nodes relative to the board, at scale", () => {
    const { context, calls } = recorder();
    const picture = { source: {} as CanvasImageSource, width: 800, height: 600 };
    renderBoard(context, {
      nodes: [node("img", { x: 300, y: 400, width: 200, height: 150 })],
      bounds,
      scale: 0.5,
      pictures: new Map([["img", picture]]),
      stickyColors,
    });
    expect(calls[0]).toMatchObject({ op: "fillRect", args: [0, 0, 500, 250], fill: "#ffffff" });
    const draw = calls.find((call) => call.op === "drawImage")!;
    // (300-100, 400-200) scaled by 0.5
    expect(draw.at).toEqual({ x: 100, y: 100, scale: 0.5 });
    expect(draw.args.slice(1)).toEqual([0, 0, 800, 600, 0, 0, 200, 150]);
  });

  it("draws only the cropped part of a cropped image", () => {
    const { context, calls } = recorder();
    renderBoard(context, {
      nodes: [node("img", { crop: { x: 10, y: 20, width: 300, height: 200 } })],
      bounds,
      scale: 1,
      pictures: new Map([["img", { source: {} as CanvasImageSource, width: 800, height: 600 }]]),
      stickyColors,
    });
    expect(calls.find((call) => call.op === "drawImage")!.args.slice(1, 5)).toEqual([10, 20, 300, 200]);
  });

  it("draws frames first, then notes in their colour with wrapped text", () => {
    const { context, calls } = recorder();
    renderBoard(context, {
      nodes: [
        node("note", { type: "text", text: "Title\n\nBody", stickyColor: "blue", zIndex: 1 }),
        node("frame", { type: "frame", title: "Hero", width: 400, height: 300, zIndex: 5 }),
      ],
      bounds,
      scale: 1,
      pictures: new Map(),
      stickyColors,
    });
    const texts = calls.filter((call) => call.op === "fillText").map((call) => call.args[0]);
    expect(texts).toEqual(["Hero", "Title", "", "Body"]);
    const fills = calls.filter((call) => call.op === "fillRect");
    expect(fills[1]!.args).toEqual([0, 0, 400, 300]);
    expect(fills[2]!.fill).toBe("#bfdbfe");
  });

  it("draws each shape kind", () => {
    const { context, calls } = recorder();
    renderBoard(context, {
      nodes: [
        node("a", { type: "shape", shapeKind: "circle" }),
        node("b", { type: "shape", shapeKind: "diamond" }),
        node("c", { type: "shape", shapeKind: "triangle" }),
        node("d", { type: "shape" }),
      ],
      bounds,
      scale: 1,
      pictures: new Map(),
      stickyColors,
    });
    expect(calls.filter((call) => call.op === "ellipse")).toHaveLength(1);
    expect(calls.filter((call) => call.op === "rect")).toHaveLength(1);
    expect(calls.filter((call) => call.op === "lineTo")).toHaveLength(5);
    expect(calls.filter((call) => call.op === "fill")).toHaveLength(4);
  });

  it("stands in for media it has no picture of, and labels captions", () => {
    const { context, calls } = recorder();
    renderBoard(context, {
      nodes: [
        node("audio", { type: "audio", title: "Voice over" }),
        node("video", { type: "video", caption: "Take 2" }),
        node("image"),
        node("drawing", { type: "drawing" }),
      ],
      bounds,
      scale: 1,
      pictures: new Map(),
      stickyColors,
    });
    const texts = calls.filter((call) => call.op === "fillText").map((call) => call.args[0]);
    expect(texts).toEqual(expect.arrayContaining(["Voice over", "Video", "Image", "Take 2"]));
    expect(calls.some((call) => call.op === "drawImage")).toBe(false);
  });
});
