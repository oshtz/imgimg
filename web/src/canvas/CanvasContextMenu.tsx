import { useEffect, useRef, useState } from "react";
import { MenuList } from "./chrome/MenuList";
import { useDismiss } from "./chrome/useDismiss";
import { selectionMenuEntries } from "./selection/menuEntries";
import type { SelectionAction, SelectionActionId } from "./selection/selectionActions";

type Props = {
  /** The same list the selection bar is built from. */
  actions: SelectionAction[];
  x: number;
  y: number;
  onAction: (id: SelectionActionId) => void;
  onClose: () => void;
};

/** Right-click on a selection: everything the selection bar offers, as one list. */
export function CanvasContextMenu({ actions, x, y, onAction, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });
  useDismiss(true, ref, onClose);

  // Keep the menu on screen once its size is known.
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    setPosition({
      left: Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)),
    });
  }, [x, y, actions.length]);

  if (actions.length === 0) return null;

  return (
    <div ref={ref} className="fixed z-50" style={position}>
      <MenuList
        label="Selection"
        className="max-h-[80vh] w-56 overflow-y-auto"
        entries={selectionMenuEntries(actions)}
        onSelect={(id) => {
          onClose();
          onAction(id as SelectionActionId);
        }}
      />
    </div>
  );
}
