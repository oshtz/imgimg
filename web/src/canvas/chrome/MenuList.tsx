import type { CSSProperties, ReactNode, Ref } from "react";
import { TbCheck } from "react-icons/tb";
import { cn } from "../../utils/cn";

export type MenuEntry =
  | { kind: "separator"; id: string }
  | { kind: "heading"; id: string; label: string }
  | {
      kind?: "item";
      id: string;
      label: string;
      hint?: string;
      icon?: ReactNode;
      /** For toggles: shows a tick when on. */
      checked?: boolean;
      destructive?: boolean;
      disabled?: boolean;
    };

type Props = {
  entries: MenuEntry[];
  onSelect: (id: string) => void;
  /** Accessible name of the menu. */
  label: string;
  className?: string;
  style?: CSSProperties;
  menuRef?: Ref<HTMLDivElement>;
};

/** The one menu look used by every canvas menu: board, export, selection and right-click. */
export function MenuList({ entries, onSelect, label, className, style, menuRef }: Props) {
  return (
    <div
      ref={menuRef}
      style={style}
      role="menu"
      aria-label={label}
      className={cn(
        "min-w-[190px] rounded-lg border border-zinc-200 bg-white py-1 text-left shadow-lg dark:border-zinc-700 dark:bg-zinc-800",
        className,
      )}
    >
      {entries.map((entry) =>
        entry.kind === "separator" ? (
          <div key={entry.id} role="separator" className="my-1 h-px bg-zinc-200 dark:bg-zinc-700" />
        ) : entry.kind === "heading" ? (
          <div key={entry.id} role="presentation" className="px-3 pb-0.5 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">
            {entry.label}
          </div>
        ) : (
          <button
            key={entry.id}
            type="button"
            role={entry.checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={entry.checked}
            disabled={entry.disabled}
            onClick={() => onSelect(entry.id)}
            className={cn(
              "flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40",
              entry.destructive
                ? "text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/20"
                : "text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-700",
            )}
          >
            {entry.icon !== undefined && <span className="flex w-4 shrink-0 justify-center text-zinc-500 dark:text-zinc-400">{entry.icon}</span>}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{entry.label}</span>
              {entry.hint && <span className="block truncate text-[11px] text-zinc-500 dark:text-zinc-400">{entry.hint}</span>}
            </span>
            {entry.checked !== undefined && (
              <TbCheck size={14} className={entry.checked ? "shrink-0 text-zinc-700 dark:text-zinc-200" : "invisible shrink-0"} />
            )}
          </button>
        ),
      )}
    </div>
  );
}
