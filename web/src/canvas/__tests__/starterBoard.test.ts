import { describe, expect, it } from "vitest";
import { buildStarterBoard, pickHomeCanvas, STARTER_NOTES } from "../starterBoard";
import { validatePersistedCanvasState } from "../validateState";

function ids() {
  let next = 0;
  return () => `n${next++}`;
}

describe("buildStarterBoard", () => {
  const board = buildStarterBoard(ids());
  const [frame, ...notes] = board.nodes;

  it("is one frame holding a note per tip", () => {
    expect(frame!.type).toBe("frame");
    expect(frame!.title).toBeTruthy();
    expect(notes).toHaveLength(STARTER_NOTES.length);
    for (const note of notes) {
      expect(note.type).toBe("text");
      expect(note.parentFrameId).toBe(frame!.id);
      expect(note.text).toContain("\n\n");
    }
  });

  it("keeps every note inside the frame without overlaps", () => {
    for (const note of notes) {
      expect(note.x).toBeGreaterThanOrEqual(frame!.x);
      expect(note.y).toBeGreaterThan(frame!.y);
      expect(note.x + note.width).toBeLessThanOrEqual(frame!.x + frame!.width);
      expect(note.y + note.height).toBeLessThanOrEqual(frame!.y + frame!.height);
    }
    for (let a = 0; a < notes.length; a++) {
      for (let b = a + 1; b < notes.length; b++) {
        const [p, q] = [notes[a]!, notes[b]!];
        const apart = p.x + p.width <= q.x || q.x + q.width <= p.x || p.y + p.height <= q.y || q.y + q.height <= p.y;
        expect(apart).toBe(true);
      }
    }
  });

  it("fits an ordinary window", () => {
    expect(frame!.x + frame!.width).toBeLessThanOrEqual(960);
    expect(frame!.y + frame!.height).toBeLessThanOrEqual(600);
  });

  it("has unique ids, the frame behind its notes and a free next z-index", () => {
    const all = board.nodes.map((node) => node.id);
    expect(new Set(all).size).toBe(all.length);
    const top = Math.max(...board.nodes.map((node) => node.zIndex));
    expect(frame!.zIndex).toBeLessThan(Math.min(...notes.map((note) => note.zIndex)));
    expect(board.nextZIndex).toBeGreaterThan(top);
  });

  it("survives the same validation as a saved board", () => {
    const validated = validatePersistedCanvasState(JSON.parse(JSON.stringify(board)));
    expect(validated).not.toBeNull();
    expect(validated!.nodes).toHaveLength(board.nodes.length);
    expect(validated!.nodes[1]!.text).toBe(board.nodes[1]!.text);
    expect(validated!.nodes[1]!.stickyColor).toBe(board.nodes[1]!.stickyColor);
    expect(validated!.nodes[1]!.parentFrameId).toBe(frame!.id);
  });

  it("generates its own ids by default", () => {
    const first = buildStarterBoard();
    const second = buildStarterBoard();
    expect(first.nodes[0]!.id).not.toBe(second.nodes[0]!.id);
  });
});

describe("pickHomeCanvas", () => {
  const canvases = [{ id: "a" }, { id: "b" }];

  it("reopens the last board when it still exists", () => {
    expect(pickHomeCanvas(canvases, "b")).toBe("b");
  });

  it("falls back to the first board", () => {
    expect(pickHomeCanvas(canvases, "deleted")).toBe("a");
    expect(pickHomeCanvas(canvases, null)).toBe("a");
  });

  it("has nothing to open without boards", () => {
    expect(pickHomeCanvas([], "a")).toBeNull();
  });
});
