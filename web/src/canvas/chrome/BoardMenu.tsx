import { useRef, useState } from "react";
import { TbChevronDown, TbDownload, TbPhoto } from "react-icons/tb";
import { MenuList } from "./MenuList";
import { boardMenuEntries, EXPORT_MENU_ENTRIES, type BoardMenuId, type BoardMenuState } from "./boardMenuEntries";
import { useDismiss } from "./useDismiss";

const pill =
  "flex h-8 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 shadow-xs transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:text-zinc-400 disabled:hover:bg-white dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 dark:disabled:text-zinc-500 dark:disabled:hover:bg-zinc-800";
const pillOn = "bg-zinc-100 text-zinc-900 dark:bg-zinc-700 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-700";

type BoardProps = {
  boardName: string;
  menu: BoardMenuState;
  onSelect: (id: BoardMenuId) => void;
  libraryOpen: boolean;
  onToggleLibrary: () => void;
};

/** Top-left of the canvas: the board's own menu, and the library. */
export function BoardControls({ boardName, menu, onSelect, libraryOpen, onToggleLibrary }: BoardProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, ref, () => setOpen(false));

  return (
    <div className="flex items-center gap-1.5">
      <div ref={ref} className="relative">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-haspopup="menu"
          aria-expanded={open}
          title="Board menu"
          className={`${pill} max-w-[220px] ${open ? pillOn : ""}`}
        >
          <span className="min-w-0 truncate">{boardName}</span>
          <TbChevronDown size={13} className="shrink-0 text-zinc-400" />
        </button>
        {open && (
          <MenuList
            label="Board"
            className="absolute left-0 top-full z-50 mt-1.5 w-60"
            entries={boardMenuEntries(menu)}
            onSelect={(id) => {
              // Toggles stay open so several can be flipped in a row.
              if (id === "template" || id === "present" || id === "clear") setOpen(false);
              onSelect(id as BoardMenuId);
            }}
          />
        )}
      </div>
      <button
        type="button"
        onClick={onToggleLibrary}
        aria-pressed={libraryOpen}
        title="Library: everything you have generated or imported"
        className={`${pill} ${libraryOpen ? pillOn : ""}`}
      >
        <TbPhoto size={15} />
        Library
      </button>
    </div>
  );
}

type ExportProps = {
  scope: "selection" | "board";
  disabled: boolean;
  onExport: (format: "html" | "pdf" | "png") => void;
};

/** Top-right of the canvas: get the work out. */
export function ExportButton({ scope, disabled, onExport }: ExportProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, ref, () => setOpen(false));

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        title={scope === "selection" ? "Export the selection" : "Export the board"}
        className={`${pill} ${open ? pillOn : ""}`}
      >
        <TbDownload size={15} />
        Export
      </button>
      {open && (
        <MenuList
          label={scope === "selection" ? "Export selection" : "Export board"}
          className="absolute right-0 top-full z-50 mt-1.5 w-64"
          entries={EXPORT_MENU_ENTRIES}
          onSelect={(id) => {
            setOpen(false);
            onExport(id as "html" | "pdf" | "png");
          }}
        />
      )}
    </div>
  );
}
