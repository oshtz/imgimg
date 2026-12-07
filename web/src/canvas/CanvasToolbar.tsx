import { useState, useRef, useEffect } from "react";
import { TbPointer, TbArrowBackUp, TbArrowForwardUp, TbNote, TbFrame, TbArrowNarrowRight, TbSquare, TbCircle, TbDiamond, TbTriangle, TbShape, TbPencil } from "react-icons/tb";
import { useCanvas } from "./CanvasProvider";
import { newFrame, newShape, newStickyNote, screenToBoard } from "./chrome/newNodes";

type Props = {
  containerWidth?: number;
  containerHeight?: number;
  drawColor?: string;
  drawWidth?: number;
  onDrawColorChange?: (color: string) => void;
  onDrawWidthChange?: (width: number) => void;
};

const SHAPE_OPTIONS = [
  { kind: "rect" as const, icon: TbSquare, label: "Rectangle" },
  { kind: "circle" as const, icon: TbCircle, label: "Circle" },
  { kind: "diamond" as const, icon: TbDiamond, label: "Diamond" },
  { kind: "triangle" as const, icon: TbTriangle, label: "Triangle" },
];

const DRAW_COLORS = [
  { color: "#1e293b", label: "Slate" },
  { color: "#dc2626", label: "Red" },
  { color: "#2563eb", label: "Blue" },
  { color: "#16a34a", label: "Green" },
  { color: "#9333ea", label: "Purple" },
  { color: "#ea580c", label: "Orange" },
];
const DRAW_WIDTHS = [
  { width: 2, label: "Thin" },
  { width: 4, label: "Medium" },
  { width: 8, label: "Thick" },
];

const ICON = 16;

const active = "bg-zinc-100 text-zinc-900 dark:bg-zinc-700 dark:text-zinc-100";
const idle = "text-zinc-500 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-700";
const btn = "rounded-md p-1.5 transition-colors";
const sep = "h-4 w-px shrink-0 bg-zinc-200 dark:bg-zinc-700";

/**
 * The drawing tools: what you add to a board by hand. Board-wide actions live
 * in the board menu, zoom in the corner, export at the top right.
 */
export function CanvasToolbar({ containerWidth, containerHeight, drawColor = "#1e293b", drawWidth = 3, onDrawColorChange, onDrawWidthChange }: Props) {
  const { state, dispatch, canUndo, canRedo } = useCanvas();
  const [shapePickerOpen, setShapePickerOpen] = useState(false);
  const shapePickerRef = useRef<HTMLDivElement>(null);
  const [drawPickerOpen, setDrawPickerOpen] = useState(false);
  const drawPickerRef = useRef<HTMLDivElement>(null);
  const viewCenter = () => screenToBoard({ x: (containerWidth ?? 800) / 2, y: (containerHeight ?? 600) / 2 }, state.viewport);

  useEffect(() => {
    if (!shapePickerOpen && !drawPickerOpen) return;
    const handler = (e: MouseEvent) => {
      if (shapePickerOpen && shapePickerRef.current && !shapePickerRef.current.contains(e.target as Node)) {
        setShapePickerOpen(false);
      }
      if (drawPickerOpen && drawPickerRef.current && !drawPickerRef.current.contains(e.target as Node)) {
        setDrawPickerOpen(false);
      }
    };
    window.addEventListener("mousedown", handler);
    return () => window.removeEventListener("mousedown", handler);
  }, [shapePickerOpen, drawPickerOpen]);

  return (
    <div role="toolbar" aria-label="Drawing tools" className="flex h-8 items-center gap-0.5 rounded-lg border border-zinc-200 bg-white dark:bg-zinc-800 px-1 shadow-xs dark:border-zinc-700">
      {/* Select tool */}
      <button
        onClick={() => dispatch({ type: "SET_EDIT_MODE", mode: "select" })}
        className={`${btn} ${state.editMode === "select" ? active : idle}`}
        title="Select (V)" aria-label="Select"
      >
        <TbPointer size={ICON} />
      </button>

      <div className={sep} />

      {/* Add Sticky Note */}
      <button
        onClick={() => dispatch({ type: "ADD_NODE", node: newStickyNote(viewCenter()) })}
        className={`${btn} ${idle}`}
        title="Sticky note" aria-label="Sticky note"
      >
        <TbNote size={ICON} />
      </button>

      {/* Add Frame */}
      <button
        onClick={() => dispatch({ type: "ADD_NODE", node: newFrame(viewCenter()) })}
        className={`${btn} ${idle}`}
        title="Frame" aria-label="Frame"
      >
        <TbFrame size={ICON} />
      </button>

      {/* Add Shape */}
      <div ref={shapePickerRef} className="relative">
        <button
          onClick={() => setShapePickerOpen((p) => !p)}
          className={`${btn} ${idle}`}
          title="Shape" aria-label="Shape"
        >
          <TbShape size={ICON} />
        </button>
        {shapePickerOpen && (
          <div className="absolute left-1/2 top-full z-50 mt-1 -translate-x-1/2 rounded-lg border border-zinc-200 bg-white p-1.5 shadow-lg dark:border-zinc-700 dark:bg-zinc-800">
            <div className="flex gap-1">
              {SHAPE_OPTIONS.map((opt) => (
                <button
                  key={opt.kind}
                  onClick={() => {
                    dispatch({ type: "ADD_NODE", node: newShape(opt.kind, viewCenter()) });
                    setShapePickerOpen(false);
                  }}
                  className="rounded-md p-1.5 text-zinc-600 transition-colors hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-700"
                  title={opt.label}
                >
                  <opt.icon size={ICON} />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Connector tool */}
      <button
        onClick={() => dispatch({ type: "SET_EDIT_MODE", mode: state.editMode === "connect" ? "select" : "connect" })}
        className={`${btn} ${state.editMode === "connect" ? active : idle}`}
        title="Arrow between items" aria-label="Arrow between items"
      >
        <TbArrowNarrowRight size={ICON} />
      </button>

      {/* Draw tool + brush settings popover */}
      <div ref={drawPickerRef} className="relative">
        <button
          onClick={() => {
            if (state.editMode !== "draw") {
              dispatch({ type: "SET_EDIT_MODE", mode: "draw" });
            } else {
              setDrawPickerOpen((p) => !p);
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setDrawPickerOpen((p) => !p);
          }}
          className={`${btn} ${state.editMode === "draw" ? active : idle}`}
          title="Draw (click again for brush settings)" aria-label="Draw"
        >
          <TbPencil size={ICON} />
        </button>
        {drawPickerOpen && (
          <div className="absolute left-1/2 top-full z-50 mt-1 -translate-x-1/2 rounded-lg border border-zinc-200 bg-white p-2 shadow-lg dark:border-zinc-700 dark:bg-zinc-800">
            <div className="flex gap-1">
              {DRAW_COLORS.map((c) => (
                <button
                  key={c.color}
                  onClick={() => onDrawColorChange?.(c.color)}
                  className="h-5 w-5 rounded-full border-2 transition-transform hover:scale-110"
                  style={{
                    backgroundColor: c.color,
                    borderColor: drawColor === c.color ? "#fff" : "transparent",
                    boxShadow: drawColor === c.color ? `0 0 0 2px ${c.color}` : undefined,
                  }}
                  title={c.label}
                />
              ))}
            </div>
            <div className="mt-1.5 flex gap-1">
              {DRAW_WIDTHS.map((w) => (
                <button
                  key={w.width}
                  onClick={() => onDrawWidthChange?.(w.width)}
                  className={[
                    "flex-1 rounded-md px-1.5 py-1 text-xs font-medium transition-colors",
                    drawWidth === w.width
                      ? "bg-zinc-100 text-zinc-900 dark:bg-zinc-700 dark:text-zinc-100"
                      : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-700",
                  ].join(" ")}
                  title={w.label}
                >
                  {w.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className={sep} />

      {/* Undo / Redo */}
      <button
        onClick={() => dispatch({ type: "UNDO" })}
        disabled={!canUndo}
        className={`${btn} ${idle} disabled:opacity-30 disabled:cursor-not-allowed`}
        title="Undo (Ctrl+Z)" aria-label="Undo"
      >
        <TbArrowBackUp size={ICON} />
      </button>
      <button
        onClick={() => dispatch({ type: "REDO" })}
        disabled={!canRedo}
        className={`${btn} ${idle} disabled:opacity-30 disabled:cursor-not-allowed`}
        title="Redo (Ctrl+Shift+Z)" aria-label="Redo"
      >
        <TbArrowForwardUp size={ICON} />
      </button>

    </div>
  );
}
