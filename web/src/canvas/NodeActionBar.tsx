import { useRef, useState, type ReactNode } from "react";
import { TbArrowsDiagonal, TbArrowsMaximize, TbBrush, TbCamera, TbCopy, TbCrop, TbDots, TbFocusCentered, TbGitBranch, TbRefresh, TbPhotoX, TbPlayerPlay, TbRotate360, TbSparkles, TbTrash, TbWand } from "react-icons/tb";
import type { CanvasNode, CanvasViewport } from "./types";
import { AlignDistributeBar } from "./AlignDistributeBar";
import { MenuList } from "./chrome/MenuList";
import { useDismiss } from "./chrome/useDismiss";
import { useKeepInView } from "./useKeepInView";
import { barActions, overflowActions, type SelectionAction, type SelectionActionId } from "./selection/selectionActions";
import { selectionMenuEntries } from "./selection/menuEntries";

type Props = {
  nodes: CanvasNode[];
  viewport: CanvasViewport;
  /** Everything that can be done to the selection; see `selectionActions`. */
  actions: SelectionAction[];
  onAction: (id: SelectionActionId) => void;
  /** Buttons that show as pressed because their popover is open. */
  openIds?: ReadonlySet<SelectionActionId>;
  alignOpen: boolean;
  onAlignOpenChange: (open: boolean) => void;
};

const ICONS: Partial<Record<SelectionActionId, ReactNode>> = {
  history: <TbGitBranch size={15} />,
  retry: <TbRefresh size={15} />,
  play: <TbPlayerPlay size={15} />,
  orbit: <TbRotate360 size={15} />,
  "render-view": <TbCamera size={15} />,
  tools: <TbWand size={15} />,
  variations: <TbSparkles size={15} />,
  crop: <TbCrop size={15} />,
  inpaint: <TbBrush size={15} />,
  upscale: <TbArrowsDiagonal size={15} />,
  outpaint: <TbArrowsMaximize size={15} />,
  "remove-background": <TbPhotoX size={15} />,
  zoom: <TbFocusCentered size={15} />,
  duplicate: <TbCopy size={15} />,
  delete: <TbTrash size={15} />,
};

/** Buttons that read better with their name beside the icon. */
const LABELLED = new Set<SelectionActionId>(["history", "retry", "tools", "play", "orbit", "render-view"]);

const button = "flex items-center justify-center gap-1 rounded-md p-1.5 text-xs font-medium transition-colors";
const idle = "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-700";
const pressed = "bg-zinc-100 text-zinc-900 dark:bg-zinc-700 dark:text-zinc-100";
const danger = "text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/20";

/**
 * The short bar above the selection: the few things most worth doing to this
 * kind of item, a menu with everything else, and delete.
 */
export function NodeActionBar({ nodes, viewport, actions, onAction, openIds, alignOpen, onAlignOpenChange }: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useDismiss(menuOpen, menuRef, () => setMenuOpen(false));
  const keep = useKeepInView<HTMLDivElement>();
  const keepMenu = useKeepInView<HTMLDivElement>();

  // Bounding box of the selection in screen coordinates.
  const minX = Math.min(...nodes.map((n) => n.x));
  const minY = Math.min(...nodes.map((n) => n.y));
  const maxX = Math.max(...nodes.map((n) => n.x + n.width));
  const maxY = Math.max(...nodes.map((n) => n.y + n.height));
  const screenCenterX = ((minX + maxX) / 2) * viewport.scale + viewport.x;
  const screenTopY = minY * viewport.scale + viewport.y - 12;
  const screenBottomY = maxY * viewport.scale + viewport.y + 12;
  // Below the selection when there is no room above it (the top edge holds the toolbar).
  const flipBelow = screenTopY < 104;

  const bar = barActions(actions);
  const overflow = overflowActions(actions);
  const primary = bar.filter((action) => action.id !== "delete");
  const remove = bar.find((action) => action.id === "delete");

  return (
    <div
      ref={keep.ref}
      role="toolbar"
      aria-label="Selection"
      className={`pointer-events-auto absolute z-30 flex -translate-x-1/2 items-center gap-0.5 rounded-lg border border-zinc-200 bg-white px-1 py-0.5 shadow-lg dark:border-zinc-700 dark:bg-zinc-800 ${flipBelow ? "" : "-translate-y-full"}`}
      style={{ ...keep.style, left: screenCenterX, top: flipBelow ? screenBottomY : screenTopY }}
    >
      {primary.map((action) =>
        action.id === "align" ? (
          <AlignDistributeBar key={action.id} nodeIds={nodes.map((n) => n.id)} open={alignOpen} onOpenChange={onAlignOpenChange} />
        ) : (
          <button
            key={action.id}
            type="button"
            onClick={() => onAction(action.id)}
            title={action.label}
            aria-label={action.label}
            aria-pressed={openIds?.has(action.id) || undefined}
            className={`${button} ${LABELLED.has(action.id) ? "px-2" : ""} ${openIds?.has(action.id) ? pressed : idle}`}
          >
            {ICONS[action.id]}
            {LABELLED.has(action.id) && action.label}
          </button>
        ),
      )}

      {overflow.length > 0 && (
        <div ref={menuRef} className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((open) => !open)}
            title="More"
            aria-label="More actions"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            className={`${button} ${menuOpen ? pressed : idle}`}
          >
            <TbDots size={15} />
          </button>
          {menuOpen && (
            <MenuList
              label="More actions"
              menuRef={keepMenu.ref}
              style={keepMenu.style}
              className={`absolute left-1/2 z-50 w-56 -translate-x-1/2 ${flipBelow ? "top-full mt-1.5" : "bottom-full mb-1.5"}`}
              entries={selectionMenuEntries(overflow)}
              onSelect={(id) => {
                setMenuOpen(false);
                onAction(id as SelectionActionId);
              }}
            />
          )}
        </div>
      )}

      {remove && (
        <>
          <div className="mx-0.5 h-4 w-px bg-zinc-200 dark:bg-zinc-700" />
          <button type="button" onClick={() => onAction("delete")} title={remove.label} aria-label={remove.label} className={`${button} ${danger}`}>
            {ICONS.delete}
          </button>
        </>
      )}
    </div>
  );
}
