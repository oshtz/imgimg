import { Box3, Group, LoadingManager, Mesh, MeshStandardMaterial, Sphere, Vector3, type BufferGeometry, type Material, type Object3D, type Texture } from "three";
import { REFUSED_RESOURCE, gltfExternalFiles, isEmbeddedResource, type MeshFormat } from "./meshFormats";
import { orientationRotation, sanitizeOrientation } from "./meshView";

/** A problem with the file itself, worded for the person who dropped it. */
export class MeshLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MeshLoadError";
  }
}

/** How a model is moved and scaled so it sits centred in a sphere of radius 1. */
export type MeshFit = { scale: number; center: [number, number, number]; groundY: number };

export type MeshModel = {
  /** Scaled so the model's bounding sphere has radius 1. */
  root: Group;
  /** Turned to the chosen way up and moved so the model is centred. */
  pivot: Group;
  object: Object3D;
  fits: Map<number, MeshFit>;
  triangles: number;
};

/**
 * A loading manager that refuses everything that is not carried inside the
 * file. Without it a model could make the app request a URL of its choosing.
 */
export function guardedManager(): LoadingManager {
  const manager = new LoadingManager();
  manager.setURLModifier((url) => (isEmbeddedResource(url) ? url : REFUSED_RESOURCE));
  return manager;
}

function plainMaterial(vertexColors: boolean): MeshStandardMaterial {
  return new MeshStandardMaterial({ color: vertexColors ? 0xffffff : 0xbfc3c9, roughness: 0.62, metalness: 0.05, vertexColors });
}

function isMesh(object: Object3D): object is Mesh {
  return (object as Mesh).isMesh === true;
}

/** Parse a 3D file into a scene object. Loaders are fetched only for the format in hand. */
export async function parseMesh(data: ArrayBuffer, format: MeshFormat): Promise<Object3D> {
  try {
    if (format === "glb" || format === "gltf") {
      if (format === "gltf") {
        let json: unknown;
        try {
          json = JSON.parse(new TextDecoder().decode(data));
        } catch {
          throw new MeshLoadError("This .gltf file is not valid.");
        }
        const external = gltfExternalFiles(json);
        if (external.buffers.length > 0) {
          throw new MeshLoadError("This .gltf keeps its geometry in separate files. Export it as a single .glb and drop that instead.");
        }
      }
      const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
      const gltf = await new GLTFLoader(guardedManager()).parseAsync(data, "");
      return gltf.scene;
    }
    if (format === "obj") {
      const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
      const group = new OBJLoader(guardedManager()).parse(new TextDecoder().decode(data));
      // OBJ materials live in a separate .mtl that does not travel with the file.
      group.traverse((child) => {
        if (isMesh(child)) child.material = plainMaterial(child.geometry.hasAttribute("color"));
      });
      return group;
    }
    if (format === "stl") {
      const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
      const geometry = new STLLoader().parse(data);
      return new Mesh(geometry, plainMaterial(geometry.hasAttribute("color")));
    }
    const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js");
    return new FBXLoader(guardedManager()).parse(data, "");
  } catch (error) {
    if (error instanceof MeshLoadError) throw error;
    throw new MeshLoadError(`This .${format} file could not be read. It may be damaged or use features that are not supported.`);
  }
}

/** Wrap a parsed object so it can be turned, centred and scaled; refuses files with nothing to draw. */
export function prepareModel(object: Object3D): MeshModel {
  let triangles = 0;
  let drawable = 0;
  object.traverse((child) => {
    const geometry = (child as Mesh).geometry as BufferGeometry | undefined;
    if (!geometry?.getAttribute?.("position")) return;
    drawable++;
    if (!isMesh(child)) return;
    child.castShadow = true;
    child.receiveShadow = true;
    if (!geometry.hasAttribute("normal")) geometry.computeVertexNormals();
    const count = geometry.index ? geometry.index.count : geometry.getAttribute("position").count;
    triangles += Math.floor(count / 3);
  });
  if (drawable === 0) throw new MeshLoadError("This file has no geometry to show.");
  const pivot = new Group();
  pivot.add(object);
  const root = new Group();
  root.add(pivot);
  return { root, pivot, object, fits: new Map(), triangles };
}

/**
 * Turn the model to an orientation and fit it: centred on the origin, inside
 * a sphere of radius 1. Returns where its lowest point ends up, for the shadow.
 */
export function poseModel(model: MeshModel, orientation: number): MeshFit {
  const index = sanitizeOrientation(orientation);
  const [rx, ry, rz] = orientationRotation(index);
  model.pivot.rotation.set(rx, ry, rz);
  let fit = model.fits.get(index);
  if (!fit) {
    model.pivot.position.set(0, 0, 0);
    model.root.scale.setScalar(1);
    model.root.updateMatrixWorld(true);
    const box = new Box3().setFromObject(model.pivot);
    if (box.isEmpty()) throw new MeshLoadError("This file has no geometry to show.");
    const sphere = box.getBoundingSphere(new Sphere());
    const center = box.getCenter(new Vector3());
    const scale = sphere.radius > 0 ? 1 / sphere.radius : 1;
    fit = { scale, center: [center.x, center.y, center.z], groundY: (box.min.y - center.y) * scale };
    model.fits.set(index, fit);
  }
  model.pivot.position.set(-fit.center[0], -fit.center[1], -fit.center[2]);
  model.root.scale.setScalar(fit.scale);
  model.root.updateMatrixWorld(true);
  return fit;
}

/** Free the GPU memory a model holds. */
export function disposeModel(model: MeshModel): void {
  model.object.traverse((child) => {
    const mesh = child as Mesh;
    (mesh.geometry as BufferGeometry | undefined)?.dispose?.();
    const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
    for (const material of materials as Material[]) {
      for (const value of Object.values(material)) {
        if (value && typeof value === "object" && (value as Texture).isTexture) (value as Texture).dispose();
      }
      material.dispose();
    }
  });
  model.fits.clear();
}
