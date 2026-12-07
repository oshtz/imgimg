import { describe, expect, it } from "vitest";
import { Group, type Mesh } from "three";
import { MeshLoadError, guardedManager, parseMesh, poseModel, prepareModel } from "../meshModel";
import { REFUSED_RESOURCE } from "../meshFormats";

const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;

/** A box 2 wide (x), 4 tall (y) and 6 deep (z), standing on y = 0. */
const BOX_OBJ = `
v 0 0 0
v 2 0 0
v 2 4 0
v 0 4 0
v 0 0 6
v 2 0 6
v 2 4 6
v 0 4 6
f 1 2 3 4
f 5 6 7 8
f 1 2 6 5
f 2 3 7 6
f 3 4 8 7
f 4 1 5 8
`;

const TRIANGLE_STL = `solid t
facet normal 0 0 1
 outer loop
  vertex 0 0 0
  vertex 1 0 0
  vertex 0 1 0
 endloop
endfacet
endsolid t`;

describe("parseMesh", () => {
  it("reads an OBJ and gives it a plain material", async () => {
    const model = prepareModel(await parseMesh(bytes(BOX_OBJ), "obj"));
    expect(model.triangles).toBe(12);
    const meshes: Mesh[] = [];
    model.object.traverse((child) => {
      if ((child as Mesh).isMesh) meshes.push(child as Mesh);
    });
    expect(meshes).toHaveLength(1);
    expect(meshes[0]!.castShadow).toBe(true);
    expect((meshes[0]!.material as { type: string }).type).toBe("MeshStandardMaterial");
  });

  it("reads an STL", async () => {
    const model = prepareModel(await parseMesh(bytes(TRIANGLE_STL), "stl"));
    expect(model.triangles).toBe(1);
  });

  it("explains a .gltf whose geometry is in another file", async () => {
    const gltf = JSON.stringify({ asset: { version: "2.0" }, buffers: [{ uri: "scene.bin", byteLength: 4 }] });
    await expect(parseMesh(bytes(gltf), "gltf")).rejects.toThrow(/single \.glb/);
  });

  it("says so when a file is not what its name claims", async () => {
    await expect(parseMesh(bytes("not json"), "gltf")).rejects.toThrow(MeshLoadError);
    await expect(parseMesh(bytes("definitely not a glb"), "glb")).rejects.toThrow(/could not be read/);
  });
});

describe("prepareModel", () => {
  it("refuses a file with nothing to draw", () => {
    expect(() => prepareModel(new Group())).toThrow(/no geometry/);
  });
});

describe("poseModel", () => {
  it("centres the model and scales it into a sphere of radius 1", async () => {
    const model = prepareModel(await parseMesh(bytes(BOX_OBJ), "obj"));
    const fit = poseModel(model, 0);
    const radius = Math.hypot(1, 2, 3);
    expect(fit.scale).toBeCloseTo(1 / radius, 6);
    expect(fit.center).toEqual([1, 2, 3]);
    // The box is 4 tall, so its base sits half its height below the centre.
    expect(fit.groundY).toBeCloseTo(-2 / radius, 6);
    expect(model.root.scale.x).toBeCloseTo(1 / radius, 6);
    expect(model.pivot.position.toArray()).toEqual([-1, -2, -3]);
  });

  it("stands the model on a different side when its orientation changes", async () => {
    const model = prepareModel(await parseMesh(bytes(BOX_OBJ), "obj"));
    const radius = Math.hypot(1, 2, 3);
    // Tipped a quarter turn about x, the 6-deep side becomes the height.
    expect(poseModel(model, 1).groundY).toBeCloseTo(-3 / radius, 6);
    // Tipped about z, the 2-wide side does.
    expect(poseModel(model, 4).groundY).toBeCloseTo(-1 / radius, 6);
    // Going back gives the first answer again, from the cache.
    expect(poseModel(model, 0).groundY).toBeCloseTo(-2 / radius, 6);
    expect(model.fits.size).toBe(3);
  });
});

describe("guardedManager", () => {
  it("lets through data carried in the file and refuses everything else", () => {
    const manager = guardedManager();
    expect(manager.resolveURL("data:image/png;base64,AA")).toBe("data:image/png;base64,AA");
    expect(manager.resolveURL("blob:tauri://localhost/abc")).toBe("blob:tauri://localhost/abc");
    for (const url of ["https://example.com/wood.png", "wood.png", "../../secret", "file:///etc/hosts"]) {
      expect(manager.resolveURL(url)).toBe(REFUSED_RESOURCE);
    }
  });
});
