import type { Asset } from "../../types";
import { urlExtension } from "../../utils/media";

/** 3D file types that can be dropped on a board. */
export const MESH_FORMATS = ["glb", "gltf", "obj", "fbx", "stl"] as const;
export type MeshFormat = (typeof MESH_FORMATS)[number];

/** For a file picker's `accept`. */
export const MESH_ACCEPT = MESH_FORMATS.map((format) => `.${format}`).join(",");

/** Asset type the backend stores 3D files under. */
export const MESH_ASSET_TYPE = "mesh";

export function meshFormatOf(nameOrUrl: string | null | undefined): MeshFormat | null {
  if (!nameOrUrl) return null;
  const extension = urlExtension(nameOrUrl);
  return (MESH_FORMATS as readonly string[]).includes(extension) ? (extension as MeshFormat) : null;
}

/** Browsers rarely know a MIME type for 3D files, so the name decides. */
export function isMeshFile(file: Pick<File, "name">): boolean {
  return meshFormatOf(file.name) !== null;
}

export function isMeshAsset(asset: Pick<Asset, "type" | "url">): boolean {
  return asset.type === MESH_ASSET_TYPE || meshFormatOf(asset.url) !== null;
}

/**
 * Whether a resource named inside a 3D file may be loaded. Only data that
 * travels inside the file is allowed: a model must never make the app fetch
 * something from the network or read another file from disk.
 */
export function isEmbeddedResource(url: string): boolean {
  return /^(data|blob):/i.test(url.trim());
}

/** Placeholder a refused resource is replaced with: valid, empty, and local. */
export const REFUSED_RESOURCE = "data:application/octet-stream;base64,";

type GltfJson = { buffers?: Array<{ uri?: unknown }>; images?: Array<{ uri?: unknown }> };

/**
 * Files a .gltf points at outside itself. Geometry in a separate .bin cannot
 * be loaded at all; separate textures are skipped and the model shows without.
 */
export function gltfExternalFiles(json: unknown): { buffers: string[]; images: string[] } {
  const value = (json && typeof json === "object" ? json : {}) as GltfJson;
  const external = (list: unknown): string[] =>
    Array.isArray(list)
      ? list
          .map((entry) => (entry && typeof entry === "object" ? (entry as { uri?: unknown }).uri : undefined))
          .filter((uri): uri is string => typeof uri === "string" && uri.length > 0 && !isEmbeddedResource(uri))
      : [];
  return { buffers: external(value.buffers), images: external(value.images) };
}

/** A short name for a model, from its file name. */
export function meshTitle(fileName: string | null | undefined): string {
  const base = (fileName ?? "").split(/[\\/]/).pop() ?? "";
  const stem = base.replace(/\.[^.]+$/, "").trim();
  return stem ? stem.slice(0, 60) : "3D model";
}
