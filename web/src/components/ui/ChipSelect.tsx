import type { SelectHTMLAttributes } from "react";
import { TbChevronDown } from "react-icons/tb";
import { cn } from "../../utils/cn";

/**
 * A quiet setting: no border, a tint on hover. Used for every setting in the
 * prompt bar so only the primary action carries weight.
 */
export const chipClass =
  "h-7 rounded-lg px-2 text-xs text-zinc-600 outline-none transition-colors hover:bg-zinc-100 hover:text-zinc-900 focus-visible:ring-2 focus-visible:ring-zinc-400 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100";

/** The same chip with a border, for rows of bordered controls. */
const borderedClass =
  "h-7 rounded-lg border border-zinc-200 bg-white px-2 text-xs text-zinc-700 transition-colors hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-zinc-600";

type Props = SelectHTMLAttributes<HTMLSelectElement> & {
  /** Text shown for the chosen option. */
  display: string;
  /** Draw a border, to sit among bordered controls. */
  bordered?: boolean;
  /** A 24px chip for rows of small filter chips. */
  small?: boolean;
};

/**
 * A native select dressed as a chip. The visible chip is sized to the chosen
 * value (a bare select is as wide as its longest option); the real select
 * lies invisibly on top, so clicking, the keyboard and the native menu work.
 */
export function ChipSelect({ className, display, bordered = false, small = false, children, ...props }: Props) {
  return (
    <span className={cn("group/chip relative inline-flex min-w-0 shrink-0 focus-within:ring-2 focus-within:ring-zinc-400", small ? "rounded-md" : "rounded-lg", className)}>
      <span
        aria-hidden
        className={cn(
          bordered ? borderedClass : chipClass,
          "pointer-events-none flex w-full min-w-0 items-center gap-1",
          small && "h-6 rounded-md text-[11px]",
          bordered ? "group-hover/chip:border-zinc-300 dark:group-hover/chip:border-zinc-600" : "group-hover/chip:bg-zinc-100 dark:group-hover/chip:bg-zinc-800",
        )}
      >
        <span className="min-w-0 truncate">{display}</span>
        <TbChevronDown size={12} className="shrink-0 text-zinc-400" />
      </span>
      <select {...props} className="absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0 outline-none">
        {children}
      </select>
    </span>
  );
}
