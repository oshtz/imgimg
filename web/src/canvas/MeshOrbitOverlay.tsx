import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiBaseUrl } from "../client";
import { cn } from "../utils/cn";
import { resolvedAssetUrl } from "./ImageNode";
import { playerOverlayRect } from "./mediaLayout";
import { loadMeshEngine } from "./mesh/meshStills";
import {
  DEFAULT_LIGHT,
  ISO_VIEW,
  LIGHT_INTENSITY_RANGE,
  MESH_LENSES,
  isIsoView,
  lensLabel,
  lookOf,
  orbitBy,
  type MeshLight,
  type MeshLook,
  type MeshView,
} from "./mesh/meshView";
import type { CanvasNode, CanvasViewport } from "./types";
import { useKeepInView } from "./useKeepInView";

type Props = {
  node: CanvasNode;
  viewport: CanvasViewport;
  apiBaseUrl: ApiBaseUrl;
  /** Save the look. Called when a drag or a control change ends, not on every frame. */
  onChange: (look: { meshView: MeshView; meshLight: MeshLight }) => void;
  onClose: () => void;
};

/** Longest edge, in pixels, the live view is drawn at. */
const LIVE_MAX_EDGE = 1400;
const control = "h-6 rounded-md px-1.5 text-[11px] font-medium transition-colors";
const controlIdle = "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-700";
/** A chosen option. */
const controlOn = "bg-zinc-100 text-zinc-900 dark:bg-zinc-700 dark:text-zinc-100";
/** The one action that ends orbiting. */
const controlPrimary = "bg-zinc-900 text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white";

/**
 * Orbit a 3D model in place. The model turns inside its own frame on the
 * board; the board does not. A strip under the frame sets the lens and the
 * light. Nothing leaves the board: there is no separate viewer.
 */
export function MeshOrbitOverlay({ node, viewport, apiBaseUrl, onChange, onClose }: Props) {
  const url = resolvedAssetUrl(apiBaseUrl, node);
  const saved = lookOf(node);
  const [look, setLook] = useState<MeshLook>(saved);
  const lookRef = useRef(look);
  lookRef.current = look;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keepToolbar = useKeepInView<HTMLDivElement>();

  const rect = playerOverlayRect(node, viewport, "video");
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const fit = Math.min(1, LIVE_MAX_EDGE / Math.max(1, rect.width * ratio, rect.height * ratio));
  const pixelWidth = Math.max(2, Math.round(rect.width * ratio * fit));
  const pixelHeight = Math.max(2, Math.round(rect.height * ratio * fit));

  // Draw whenever the look or the frame's size changes; only the newest request matters.
  const frameRequest = useRef(0);
  useEffect(() => {
    if (!url) return;
    const request = ++frameRequest.current;
    const handle = requestAnimationFrame(() => {
      void loadMeshEngine()
        .then((engine) => {
          const canvas = canvasRef.current;
          if (!canvas || request !== frameRequest.current) return;
          return engine.drawMesh(canvas, url, look, { width: pixelWidth, height: pixelHeight });
        })
        .then(
          () => setError(null),
          (err: unknown) => setError(err instanceof Error && err.name === "MeshLoadError" ? err.message : "This 3D model could not be shown."),
        );
    });
    return () => cancelAnimationFrame(handle);
  }, [url, look, pixelWidth, pixelHeight]);

  const commit = useCallback(
    (next: MeshLook = lookRef.current) => onChange({ meshView: next.view, meshLight: next.light }),
    [onChange],
  );
  const apply = (next: MeshLook) => {
    setLook(next);
    commit(next);
  };

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [onClose]);

  if (!url) return null;
  const untouched = isIsoView(look.view) && look.light.azimuth === DEFAULT_LIGHT.azimuth && look.light.intensity === DEFAULT_LIGHT.intensity;

  return (
    <>
      <div
        className={cn("pointer-events-auto absolute z-30 touch-none outline outline-2 outline-blue-500", dragging ? "cursor-grabbing" : "cursor-grab")}
        style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
        role="application"
        aria-label={`Orbit ${node.title ?? "3D model"}. Drag to turn it.`}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, y: event.clientY };
          setDragging(true);
        }}
        onPointerMove={(event) => {
          if (!drag.current) return;
          const dx = event.clientX - drag.current.x;
          const dy = event.clientY - drag.current.y;
          drag.current = { x: event.clientX, y: event.clientY };
          setLook((current) => ({ ...current, view: orbitBy(current.view, dx, dy) }));
        }}
        onPointerUp={() => {
          if (!drag.current) return;
          drag.current = null;
          setDragging(false);
          commit();
        }}
        onPointerCancel={() => {
          drag.current = null;
          setDragging(false);
        }}
        onContextMenu={(event) => event.preventDefault()}
      >
        <canvas ref={canvasRef} className="pointer-events-none h-full w-full" />
        {error && <p className="absolute inset-0 flex items-center justify-center p-3 text-center text-xs text-zinc-500 dark:text-zinc-400">{error}</p>}
      </div>

      <div
        ref={keepToolbar.ref}
        className="pointer-events-auto absolute z-30 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2 py-1 shadow-lg dark:border-zinc-700 dark:bg-zinc-800"
        style={{ ...keepToolbar.style, left: rect.left + rect.width / 2, top: rect.top + rect.height + 10 }}
        role="toolbar"
        aria-label="Camera and light"
        onKeyDown={(event) => event.stopPropagation()}
      >
        <div role="group" aria-label="Lens" className="flex items-center gap-0.5">
          {MESH_LENSES.map((lens) => (
            <button
              key={lens}
              type="button"
              aria-pressed={look.view.lens === lens}
              title={lens === "iso" ? "The board's camera: no perspective" : `A ${lens} mm lens`}
              onClick={() => apply({ ...look, view: { ...look.view, lens } })}
              className={cn(control, look.view.lens === lens ? controlOn : controlIdle)}
            >
              {lens === "iso" ? "Iso" : lensLabel(lens).replace(" mm", "")}
            </button>
          ))}
          <span className="pl-0.5 text-[10px] text-zinc-400">mm</span>
        </div>
        <span className="h-4 w-px bg-zinc-200 dark:bg-zinc-700" />
        <label className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
          Light
          <input
            type="range"
            min={-180}
            max={180}
            step={5}
            value={look.light.azimuth}
            aria-label="Light direction"
            onChange={(event) => setLook({ ...look, light: { ...look.light, azimuth: Number(event.target.value) } })}
            onPointerUp={() => commit()}
            onKeyUp={() => commit()}
            className="h-1 w-20 accent-zinc-700 dark:accent-zinc-200"
          />
        </label>
        <label className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
          Brightness
          <input
            type="range"
            min={LIGHT_INTENSITY_RANGE.min}
            max={LIGHT_INTENSITY_RANGE.max}
            step={0.1}
            value={look.light.intensity}
            aria-label="Light brightness"
            onChange={(event) => setLook({ ...look, light: { ...look.light, intensity: Number(event.target.value) } })}
            onPointerUp={() => commit()}
            onKeyUp={() => commit()}
            className="h-1 w-16 accent-zinc-700 dark:accent-zinc-200"
          />
        </label>
        <span className="h-4 w-px bg-zinc-200 dark:bg-zinc-700" />
        <button
          type="button"
          disabled={untouched}
          onClick={() => apply({ ...look, view: { ...ISO_VIEW }, light: { ...DEFAULT_LIGHT } })}
          className={cn(control, controlIdle, "disabled:text-zinc-300 disabled:hover:bg-transparent dark:disabled:text-zinc-600")}
        >
          Reset
        </button>
        <button type="button" onClick={onClose} className={cn(control, controlPrimary)}>
          Done
        </button>
      </div>
    </>
  );
}
