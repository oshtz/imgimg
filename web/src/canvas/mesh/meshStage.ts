import {
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  NeutralToneMapping,
  OrthographicCamera,
  PCFShadowMap,
  PMREMGenerator,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShadowMaterial,
  WebGLRenderer,
  type Camera,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { poseModel, type MeshModel } from "./meshModel";
import { directionFor, framingFor, type MeshLook } from "./meshView";

/** Strength of the key light at brightness 1: bright enough to model the form without washing colours out. */
const KEY_STRENGTH = 1.5;

/** Largest picture drawn in one go, per edge. */
const MAX_EDGE = 2048;

/**
 * The one place 3D is drawn. Every model on every board goes through this
 * stage, so they all share the same camera rules, light rig and soft floor
 * shadow, and the app only ever holds a single WebGL context.
 */
export class MeshStage {
  readonly canvas: HTMLCanvasElement;
  /** True once the browser has taken the graphics context away. */
  lost = false;
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly holder = new Group();
  private readonly key = new DirectionalLight(0xffffff, KEY_STRENGTH);
  private readonly floor: Mesh;
  private readonly ortho = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  private readonly lens = new PerspectiveCamera(40, 1, 0.1, 100);

  constructor() {
    this.canvas = document.createElement("canvas");
    this.renderer = new WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(1);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      this.lost = true;
    });

    // Soft studio surroundings, so metal and glossy materials have something to reflect.
    const pmrem = new PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.45;
    pmrem.dispose();

    this.key.castShadow = true;
    this.key.shadow.mapSize.set(1536, 1536);
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.03;
    this.key.shadow.radius = 4;
    const shadowCamera = this.key.shadow.camera;
    shadowCamera.left = shadowCamera.bottom = -1.7;
    shadowCamera.right = shadowCamera.top = 1.7;
    shadowCamera.near = 0.5;
    shadowCamera.far = 14;
    shadowCamera.updateProjectionMatrix();

    this.floor = new Mesh(new PlaneGeometry(60, 60), new ShadowMaterial({ opacity: 0.3 }));
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;

    this.scene.add(this.holder, this.key, this.key.target, new HemisphereLight(0xffffff, 0x8a8f98, 0.22), this.floor);
  }

  /** Draw a model with a look at a pixel size. The result is on `canvas` until the next draw. */
  draw(model: MeshModel, look: MeshLook, width: number, height: number): HTMLCanvasElement {
    const w = Math.max(2, Math.min(MAX_EDGE, Math.round(width)));
    const h = Math.max(2, Math.min(MAX_EDGE, Math.round(height)));
    this.renderer.setSize(w, h, false);

    const fit = poseModel(model, look.orientation);
    this.holder.clear();
    this.holder.add(model.root);
    this.floor.position.y = fit.groundY - 0.002;

    const from = directionFor(look.light.azimuth, look.light.elevation);
    this.key.position.set(from.x * 6, from.y * 6, from.z * 6);
    this.key.intensity = KEY_STRENGTH * look.light.intensity;

    this.renderer.render(this.scene, this.cameraFor(look, w / h));
    this.holder.clear();
    return this.canvas;
  }

  private cameraFor(look: MeshLook, aspect: number): Camera {
    const framing = framingFor(look.view.lens, aspect);
    const at = directionFor(look.view.yaw, look.view.pitch);
    const camera = framing.kind === "orthographic" ? this.ortho : this.lens;
    camera.position.set(at.x * framing.distance, at.y * framing.distance, at.z * framing.distance);
    camera.lookAt(0, 0, 0);
    if (framing.kind === "orthographic") {
      this.ortho.left = -framing.halfWidth;
      this.ortho.right = framing.halfWidth;
      this.ortho.top = framing.halfHeight;
      this.ortho.bottom = -framing.halfHeight;
      this.ortho.near = 0.1;
      this.ortho.far = framing.distance * 2 + 40;
      this.ortho.updateProjectionMatrix();
    } else {
      this.lens.fov = framing.fov;
      this.lens.aspect = aspect;
      this.lens.near = Math.max(0.05, framing.distance - 2);
      this.lens.far = framing.distance + 40;
      this.lens.updateProjectionMatrix();
    }
    return camera;
  }

  dispose(): void {
    this.renderer.dispose();
  }
}
