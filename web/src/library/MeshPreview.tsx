import { useEffect, useRef, useState } from "react";
import { TbCube } from "react-icons/tb";
import { loadMeshEngine } from "../canvas/mesh/meshStills";
import { lookOf } from "../canvas/mesh/meshView";

/** A 3D model from the library, seen from the board's isometric angle. */
export function MeshPreview({ url, label }: { url: string; label: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    let active = true;
    setState("loading");
    void loadMeshEngine()
      .then((engine) => {
        const canvas = canvasRef.current;
        if (!canvas || !active) return;
        return engine.drawMesh(canvas, url, lookOf({}), { width: 640, height: 480 });
      })
      .then(
        () => active && setState("ready"),
        () => active && setState("failed"),
      );
    return () => {
      active = false;
    };
  }, [url]);

  return (
    <div className="relative flex aspect-[4/3] w-full items-center justify-center">
      <canvas ref={canvasRef} role="img" aria-label={label} className={state === "ready" ? "h-full w-full" : "hidden"} />
      {state !== "ready" && (
        <div className="flex flex-col items-center gap-1 text-zinc-500 dark:text-zinc-400">
          <TbCube size={24} />
          <span className="text-[11px]">{state === "loading" ? "Loading 3D model…" : "This 3D model could not be shown."}</span>
        </div>
      )}
    </div>
  );
}
