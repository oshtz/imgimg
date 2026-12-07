import { useEffect, useMemo, useRef, useState } from "react";
import { TbSearch } from "react-icons/tb";
import { filterCommands, groupCommands, moveSelection, palettePosition, type PaletteCommand } from "../lib/commandPalette";

type Props = {
  commands: PaletteCommand[];
  onRun: (command: PaletteCommand) => void;
  onClose: () => void;
  /** Open as a small menu at this screen point (right-click) instead of centred. */
  anchor?: { x: number; y: number } | null;
};

const ANCHORED_SIZE = { width: 340, height: 380 };

/** A searchable list of everything the app can do, opened with Cmd/Ctrl+K or a right-click on empty canvas. */
export function CommandPalette({ commands, onRun, onClose, anchor }: Props) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<Element | null>(null);

  const matches = useMemo(() => filterCommands(commands, query), [commands, query]);
  // With a query, rows are ranked by relevance; headings would split that order.
  const groups = useMemo(
    () => (query.trim() ? [{ group: "", commands: matches }] : groupCommands(matches)),
    [matches, query],
  );
  const active = matches[Math.min(index, matches.length - 1)];

  useEffect(() => {
    previousFocus.current = document.activeElement;
    inputRef.current?.focus();
    return () => {
      if (previousFocus.current instanceof HTMLElement) previousFocus.current.focus();
    };
  }, []);

  useEffect(() => {
    setIndex(0);
  }, [query]);

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active?.id]);

  const run = (command: PaletteCommand | undefined) => {
    if (!command) return;
    onClose();
    onRun(command);
  };

  const anchored = anchor
    ? palettePosition(anchor, { width: window.innerWidth, height: window.innerHeight }, ANCHORED_SIZE)
    : null;

  return (
    <div className={anchored ? "fixed inset-0 z-[100]" : "fixed inset-0 z-[100] flex items-start justify-center pt-[14vh]"}>
      <button
        type="button"
        aria-label="Close command palette"
        className={anchored ? "absolute inset-0 cursor-default" : "absolute inset-0 bg-black/40 backdrop-blur-xs"}
        onClick={onClose}
        onContextMenu={(event) => {
          event.preventDefault();
          onClose();
        }}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        style={anchored ? { left: anchored.left, top: anchored.top, width: ANCHORED_SIZE.width } : undefined}
        className={
          anchored
            ? "absolute z-10 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-zinc-900"
            : "relative z-10 w-[min(92vw,560px)] overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-zinc-900"
        }
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            setIndex((current) => moveSelection(current, 1, matches.length));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setIndex((current) => moveSelection(current, -1, matches.length));
          } else if (event.key === "Enter") {
            event.preventDefault();
            run(active);
          } else if (event.key === "Tab") {
            // Keep focus in the search field; the list is driven by arrows.
            event.preventDefault();
          }
        }}
      >
        <div className="flex items-center gap-2 border-b border-zinc-200 px-4 dark:border-zinc-800">
          <TbSearch className="h-4 w-4 shrink-0 text-zinc-400" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={anchored ? "Search actions…" : "Search boards, actions and settings"}
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-list"
            aria-activedescendant={active ? `command-${active.id}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            className={`${anchored ? "h-10" : "h-12"} w-full bg-transparent text-sm text-zinc-900 outline-none placeholder:text-zinc-400 dark:text-zinc-100`}
          />
        </div>
        <div ref={listRef} id="command-palette-list" role="listbox" aria-label="Commands" className={`${anchored ? "max-h-[300px]" : "max-h-[50vh]"} overflow-y-auto p-1.5`}>
          {matches.length === 0 && (
            <p className="px-3 py-6 text-center text-sm text-zinc-500 dark:text-zinc-400">Nothing matches “{query.trim()}”.</p>
          )}
          {groups.map((group) => (
            <div key={group.group || "results"} role="presentation">
              {group.group && (
                <div className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">{group.group}</div>
              )}
              {group.commands.map((command) => {
                const selected = command.id === active?.id;
                return (
                  <div
                    key={command.id}
                    id={`command-${command.id}`}
                    role="option"
                    aria-selected={selected}
                    onMouseMove={() => {
                      const position = matches.indexOf(command);
                      if (position !== index) setIndex(position);
                    }}
                    onClick={() => run(command)}
                    className={`flex cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm ${
                      selected
                        ? "bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-50"
                        : "text-zinc-700 dark:text-zinc-300"
                    }`}
                  >
                    <span className="min-w-0 truncate">{command.title}</span>
                    <span className="shrink-0 text-[11px] text-zinc-400">{command.hint ?? (query.trim() ? command.group : "")}</span>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        {!anchored && (
          <div className="flex items-center gap-4 border-t border-zinc-200 px-4 py-2 text-[11px] text-zinc-400 dark:border-zinc-800">
            <span>↑↓ to move</span>
            <span>Enter to run</span>
            <span>Esc to close</span>
          </div>
        )}
      </div>
    </div>
  );
}
