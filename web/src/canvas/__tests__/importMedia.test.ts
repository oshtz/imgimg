import { describe, expect, it } from "vitest";
import type { Asset } from "../../types";
import {
  encodeLibraryDrag,
  nodeForAsset,
  parseLibraryDrag,
  primaryAsset,
  screenToCanvas,
  setDraggedLibraryItem,
  staggered,
  takeDraggedLibraryItem,
} from "../importMedia";

function asset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: "asset_1",
    generationId: "gen_1",
    type: "image",
    url: "/storage/gen_1_asset_a.png",
    itemIndex: 0,
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  } as Asset;
}

describe("library drag payload", () => {
  it("round-trips", () => {
    const payload = { generationId: "gen_1", assetId: "asset_1" };
    expect(parseLibraryDrag(encodeLibraryDrag(payload))).toEqual(payload);
  });

  it("rejects anything else", () => {
    expect(parseLibraryDrag(null)).toBeNull();
    expect(parseLibraryDrag("")).toBeNull();
    expect(parseLibraryDrag("not json")).toBeNull();
    expect(parseLibraryDrag("null")).toBeNull();
    expect(parseLibraryDrag(JSON.stringify({ generationId: "gen_1" }))).toBeNull();
    expect(parseLibraryDrag(JSON.stringify({ generationId: "", assetId: "a" }))).toBeNull();
    expect(parseLibraryDrag(JSON.stringify({ generationId: 1, assetId: 2 }))).toBeNull();
  });
});

describe("primaryAsset", () => {
  it("skips previews, system assets and inactive versions", () => {
    const generation = {
      assets: [
        asset({ id: "p", type: "preview" }),
        asset({ id: "old", isActive: false }),
        asset({ id: "good" }),
        asset({ id: "later" }),
      ],
    };
    expect(primaryAsset(generation)?.id).toBe("good");
    expect(primaryAsset({ assets: [asset({ type: "placeholder" })] })).toBeNull();
    expect(primaryAsset({ assets: [] })).toBeNull();
  });
});

describe("nodeForAsset", () => {
  const generation = { id: "gen_1", prompt: "a red car", width: 1600, height: 900, workflowUsed: "replicate-image" };

  it("builds a centred image node from the generation's size", () => {
    const node = nodeForAsset({ id: "n1", generation, asset: asset(), url: "asset://a.png", center: { x: 1000, y: 500 } });
    expect(node).toMatchObject({
      id: "n1",
      src: "asset://a.png",
      width: 400,
      height: 225,
      naturalWidth: 1600,
      naturalHeight: 900,
      generationId: "gen_1",
      prompt: "a red car",
    });
    expect(node.type).toBeUndefined();
    expect(node.x).toBe(800);
    expect(node.y).toBe(388);
  });

  it("prefers a measured size and falls back to the placed size", () => {
    const measured = nodeForAsset({
      id: "n",
      generation,
      asset: asset(),
      url: "u",
      center: { x: 0, y: 0 },
      natural: { width: 500, height: 1000 },
    });
    expect(measured).toMatchObject({ width: 200, height: 400, naturalWidth: 500, naturalHeight: 1000 });

    const unknown = nodeForAsset({
      id: "n",
      generation: { ...generation, width: null, height: null },
      asset: asset(),
      url: "u",
      center: { x: 0, y: 0 },
    });
    expect(unknown.naturalWidth).toBe(unknown.width);
    expect(unknown.naturalHeight).toBe(unknown.height);
  });

  it("types video and audio nodes", () => {
    const video = nodeForAsset({
      id: "v",
      generation: { ...generation, width: null, height: null },
      asset: asset({ type: "video", url: "/storage/gen_1_asset_a.mp4" }),
      url: "u",
      center: { x: 0, y: 0 },
    });
    expect(video).toMatchObject({ type: "video", width: 400, height: 225 });
    const audio = nodeForAsset({
      id: "a",
      generation,
      asset: asset({ type: "audio", url: "/storage/gen_1_asset_a.mp3" }),
      url: "u",
      center: { x: 0, y: 0 },
    });
    expect(audio).toMatchObject({ type: "audio", width: 320, height: 96 });
    expect(audio.title).toBeUndefined();
  });

  it("treats an imported file's name as a title, not a prompt", () => {
    const imported = { id: "gen_2", prompt: "voice memo.mp3", width: null, height: null, workflowUsed: "import" };
    const audio = nodeForAsset({
      id: "a",
      generation: imported,
      asset: asset({ type: "audio", url: "/storage/gen_2_asset_a.mp3" }),
      url: "u",
      center: { x: 0, y: 0 },
    });
    expect(audio.prompt).toBeUndefined();
    expect(audio.title).toBe("voice memo.mp3");
    const image = nodeForAsset({ id: "i", generation: imported, asset: asset(), url: "u", center: { x: 0, y: 0 } });
    expect(image.prompt).toBeUndefined();
    expect(image.title).toBeUndefined();
  });
});

describe("coordinates", () => {
  it("converts screen points to canvas points", () => {
    expect(screenToCanvas({ x: 300, y: 200 }, { x: 100, y: 0, scale: 2 })).toEqual({ x: 100, y: 100 });
    expect(screenToCanvas({ x: 0, y: 0 }, { x: -50, y: -50, scale: 0.5 })).toEqual({ x: 100, y: 100 });
  });

  it("staggers successive drops", () => {
    expect(staggered({ x: 10, y: 10 }, 0)).toEqual({ x: 10, y: 10 });
    expect(staggered({ x: 10, y: 10 }, 2)).toEqual({ x: 70, y: 70 });
    expect(staggered({ x: 0, y: 0 }, 3, 10)).toEqual({ x: 30, y: 30 });
  });
});

describe("drag registry", () => {
  const item = { generation: { id: "gen_1" } as never, asset: asset() };

  it("hands back the parked item once, and only for a matching payload", () => {
    setDraggedLibraryItem(item);
    expect(takeDraggedLibraryItem({ generationId: "gen_1", assetId: "asset_1" })).toBe(item);
    expect(takeDraggedLibraryItem({ generationId: "gen_1", assetId: "asset_1" })).toBeNull();

    setDraggedLibraryItem(item);
    expect(takeDraggedLibraryItem({ generationId: "gen_1", assetId: "other" })).toBeNull();
    // A mismatch still clears the registry.
    expect(takeDraggedLibraryItem({ generationId: "gen_1", assetId: "asset_1" })).toBeNull();
  });
});

describe("nodeForAsset with a 3D model", () => {
  const generation = { id: "gen_9", prompt: "office chair.glb", width: null, height: null, workflowUsed: "import" };

  it("makes a square 3D item named after the file, centred on the point", () => {
    const node = nodeForAsset({
      id: "n9",
      generation,
      asset: asset({ id: "a9", type: "mesh", url: "/storage/gen_9/import.glb" }),
      url: "asset://localhost/import.glb",
      center: { x: 500, y: 300 },
    });
    expect(node).toMatchObject({ type: "mesh", src: "asset://localhost/import.glb", width: 360, height: 360, x: 320, y: 120, title: "office chair", generationId: "gen_9" });
    expect(node.prompt).toBeUndefined();
    expect(node.meshView).toBeUndefined();
  });

  it("recognises a 3D file even when it was stored under another asset type", () => {
    const node = nodeForAsset({ id: "n9", generation, asset: asset({ type: "image", url: "/storage/gen_9/import.stl" }), url: "x", center: { x: 0, y: 0 } });
    expect(node.type).toBe("mesh");
  });
});
