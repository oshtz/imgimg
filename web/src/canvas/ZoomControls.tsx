import { TbMinus, TbPlus, TbFocusCentered } from "react-icons/tb";
import { useCanvas } from "./CanvasProvider";

const MIN_SCALE = 0.1;
const MAX_SCALE = 5;
const ZOOM_STEP = 0.25;

type Props = {
  containerWidth?: number;
  containerHeight?: number;
};

export function ZoomControls({ containerWidth, containerHeight }: Props) {
  const { state, dispatch } = useCanvas();
  const pct = Math.round(state.viewport.scale * 100);

  const zoomIn = () => {
    const newScale = Math.min(MAX_SCALE, state.viewport.scale + ZOOM_STEP);
    dispatch({ type: "SET_VIEWPORT", viewport: { ...state.viewport, scale: newScale } });
  };

  const zoomOut = () => {
    const newScale = Math.max(MIN_SCALE, state.viewport.scale - ZOOM_STEP);
    dispatch({ type: "SET_VIEWPORT", viewport: { ...state.viewport, scale: newScale } });
  };

  const resetZoom = () => dispatch({ type: "RESET_ZOOM" });

  const fitToContent = () => {
    if (state.nodes.length === 0 || !containerWidth || !containerHeight) return;
    dispatch({ type: "FIT_TO_CONTENT", containerWidth, containerHeight });
  };

  return (
    <div className="flex h-8 items-center gap-0.5 rounded-lg border border-zinc-200 bg-white dark:bg-zinc-800 px-1 shadow-xs dark:border-zinc-700">
      <button
        onClick={zoomOut}
        className="rounded-md p-1.5 text-zinc-600 transition-colors hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-700"
        title="Zoom out" aria-label="Zoom out"
      >
        <TbMinus size={16} />
      </button>
      <button
        onClick={resetZoom}
        className="h-7 min-w-[48px] rounded-md px-1.5 text-center text-xs font-medium tabular-nums text-zinc-700 transition-colors hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-700"
        title="Reset zoom to 100%"
      >
        {pct}%
      </button>
      <button
        onClick={zoomIn}
        className="rounded-md p-1.5 text-zinc-600 transition-colors hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-700"
        title="Zoom in" aria-label="Zoom in"
      >
        <TbPlus size={16} />
      </button>
      <button
        onClick={fitToContent}
        disabled={state.nodes.length === 0}
        className="rounded-md p-1.5 text-zinc-600 transition-colors hover:bg-zinc-100 disabled:cursor-not-allowed disabled:text-zinc-300 disabled:hover:bg-transparent dark:text-zinc-400 dark:hover:bg-zinc-700 dark:disabled:text-zinc-600"
        title="Zoom to fit everything" aria-label="Zoom to fit everything"
      >
        <TbFocusCentered size={16} />
      </button>
    </div>
  );
}
