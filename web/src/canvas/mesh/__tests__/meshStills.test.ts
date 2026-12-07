// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ISO_VIEW, lookOf, orbitBy } from "../meshView";

const drawMesh = vi.fn(async (target: HTMLCanvasElement, _url: string, _look: unknown, size: { width: number; height: number }, _backdrop?: string | null) => {
  target.width = size.width;
  target.height = size.height;
});
vi.mock("../meshEngine", () => ({ drawMesh }));

import { RENDER_BACKDROP, cachedStill, forgetStill, meshStill, meshStillForNode, renderMeshView } from "../meshStills";

const frame = { width: 300, height: 150 };
const look = lookOf({});

beforeEach(() => {
  drawMesh.mockClear();
  forgetStill("n1");
  forgetStill("n2");
});

describe("meshStill", () => {
  it("draws a model once per look, in the frame's shape", async () => {
    const first = await meshStill("n1", "a.glb", look, frame);
    expect([first.width, first.height]).toEqual([1024, 512]);
    expect(await meshStill("n1", "a.glb", look, frame)).toBe(first);
    expect(drawMesh).toHaveBeenCalledTimes(1);
    expect(drawMesh.mock.calls[0]!.slice(1, 4)).toEqual(["a.glb", look, { width: 1024, height: 512 }]);
    expect(cachedStill("n1", "a.glb", look, frame)).toBe(first);
  });

  it("draws again when the model is turned, and forgets the old picture", async () => {
    const first = await meshStill("n1", "a.glb", look, frame);
    const turned = { ...look, view: orbitBy(ISO_VIEW, 40, 0) };
    const second = await meshStill("n1", "a.glb", turned, frame);
    expect(second).not.toBe(first);
    expect(drawMesh).toHaveBeenCalledTimes(2);
    expect(cachedStill("n1", "a.glb", look, frame)).toBeNull();
    expect(cachedStill("n1", "a.glb", turned, frame)).toBe(second);
  });

  it("keeps a separate picture for each item, even of the same file", async () => {
    const a = await meshStill("n1", "a.glb", look, frame);
    const b = await meshStill("n2", "a.glb", look, frame);
    expect(a).not.toBe(b);
    expect(cachedStill("n2", "a.glb", look, frame)).toBe(b);
  });

  it("does not keep a picture that failed to draw", async () => {
    drawMesh.mockRejectedValueOnce(new Error("no graphics"));
    await expect(meshStill("n1", "a.glb", look, frame)).rejects.toThrow("no graphics");
    expect(cachedStill("n1", "a.glb", look, frame)).toBeNull();
  });

  it("reads the look from a board item", async () => {
    await meshStillForNode({ id: "n1", width: 200, height: 200, meshView: { yaw: 10, pitch: 20, lens: 50 }, meshOrientation: 2 }, "a.glb");
    expect(drawMesh.mock.calls[0]![2]).toMatchObject({ view: { yaw: 10, pitch: 20, lens: 50 }, orientation: 2 });
  });
});

describe("renderMeshView", () => {
  it("draws a larger picture on the studio backdrop and returns it as a PNG", async () => {
    HTMLCanvasElement.prototype.toDataURL = vi.fn(() => "data:image/png;base64,AAAA");
    const result = await renderMeshView("a.glb", look, frame);
    expect(result).toEqual({ dataUrl: "data:image/png;base64,AAAA", width: 1536, height: 768 });
    expect(drawMesh.mock.calls[0]![4]).toBe(RENDER_BACKDROP);
    // A render is a one-off: it does not replace the item's still.
    expect(cachedStill("n1", "a.glb", look, frame)).toBeNull();
  });
});
