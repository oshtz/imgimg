import { describe, expect, it } from "vitest";
import {
  MESH_ACCEPT,
  gltfExternalFiles,
  isEmbeddedResource,
  isMeshAsset,
  isMeshFile,
  meshFormatOf,
  meshTitle,
} from "../meshFormats";

describe("3D file types", () => {
  it("are recognised by extension, whatever the case or URL decoration", () => {
    expect(meshFormatOf("Chair.GLB")).toBe("glb");
    expect(meshFormatOf("asset://localhost/%2Fstorage%2Fgen_1%2Fimport.stl?v=2")).toBe("stl");
    expect(meshFormatOf("scene.gltf")).toBe("gltf");
    expect(meshFormatOf("model.fbx")).toBe("fbx");
    expect(meshFormatOf("model.obj")).toBe("obj");
  });

  it("do not include images, other 3D formats or nameless things", () => {
    expect(meshFormatOf("photo.png")).toBeNull();
    expect(meshFormatOf("scene.blend")).toBeNull();
    expect(meshFormatOf("glb")).toBeNull();
    expect(meshFormatOf(null)).toBeNull();
    expect(isMeshFile({ name: "notes.txt" })).toBe(false);
    expect(isMeshFile({ name: "robot.glb" })).toBe(true);
  });

  it("list every format for the file picker", () => {
    expect(MESH_ACCEPT).toBe(".glb,.gltf,.obj,.fbx,.stl");
  });

  it("recognise a stored 3D asset by type or by file", () => {
    expect(isMeshAsset({ type: "mesh", url: "x" })).toBe(true);
    expect(isMeshAsset({ type: "image", url: "/storage/gen/import.glb" })).toBe(true);
    expect(isMeshAsset({ type: "image", url: "/storage/gen/a.png" })).toBe(false);
  });
});

describe("resources named inside a 3D file", () => {
  it("may only be data carried in the file itself", () => {
    expect(isEmbeddedResource("data:image/png;base64,AAAA")).toBe(true);
    expect(isEmbeddedResource("blob:tauri://localhost/1234")).toBe(true);
    expect(isEmbeddedResource(" DATA:application/octet-stream;base64,")).toBe(true);
  });

  it("never the network or the disk", () => {
    for (const url of ["https://example.com/t.png", "http://localhost:3000/x", "texture.png", "../secret.bin", "file:///etc/passwd", "asset://localhost/x", "//cdn/x.png", ""]) {
      expect(isEmbeddedResource(url)).toBe(false);
    }
  });

  it("are listed for a .gltf that points outside itself", () => {
    const json = {
      buffers: [{ uri: "data:application/octet-stream;base64,AA" }, { uri: "scene.bin" }, {}],
      images: [{ uri: "https://example.com/wood.png" }, { bufferView: 2 }, { uri: "data:image/png;base64,AA" }],
    };
    expect(gltfExternalFiles(json)).toEqual({ buffers: ["scene.bin"], images: ["https://example.com/wood.png"] });
    expect(gltfExternalFiles({})).toEqual({ buffers: [], images: [] });
    expect(gltfExternalFiles(null)).toEqual({ buffers: [], images: [] });
    expect(gltfExternalFiles({ buffers: "x", images: [null, 3] })).toEqual({ buffers: [], images: [] });
  });
});

describe("meshTitle", () => {
  it("is the file name without its folder or extension", () => {
    expect(meshTitle("robot arm.v2.glb")).toBe("robot arm.v2");
    expect(meshTitle("C:\\models\\chair.fbx")).toBe("chair");
    expect(meshTitle("/Users/me/chair.obj")).toBe("chair");
  });

  it("falls back when there is no usable name", () => {
    expect(meshTitle("")).toBe("3D model");
    expect(meshTitle(undefined)).toBe("3D model");
    expect(meshTitle(".glb")).toBe("3D model");
    expect(meshTitle(`${"x".repeat(200)}.glb`)).toHaveLength(60);
  });
});
