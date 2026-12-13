import { useState } from "react";
import { TbGitBranch, TbRefresh } from "react-icons/tb";
import type { Generation } from "../types";
import { extractError } from "../utils/extractError";
import { modelKeyOf } from "./recipe";

type Props = {
  generation: Generation;
  available: boolean;
  onReplay: (prompt: string, seed: number) => Promise<void>;
};

const field = "rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-xs dark:border-zinc-700 dark:bg-zinc-900";

export function ReplayRecipe({ generation, available, onReplay }: Props) {
  const [prompt, setPrompt] = useState(generation.prompt);
  const [seed, setSeed] = useState(String(generation.seed));
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const changed = prompt !== generation.prompt || Number(seed) !== generation.seed;
  const valid = /^-?\d+$/.test(seed) && Number.isSafeInteger(Number(seed)) && (!generation.prompt || !!prompt.trim());
  const count = generation.workflowParams?._reference_count;
  const Icon = changed ? TbGitBranch : TbRefresh;

  return (
    <section aria-label="Saved recipe" className="space-y-2 rounded-lg bg-zinc-50 p-2.5 dark:bg-zinc-800/60">
      <div className="flex items-center justify-between gap-2">
        <strong className="truncate" title={modelKeyOf(generation)}>{modelKeyOf(generation)}</strong>
        {changed && <button type="button" disabled={pending} onClick={() => {
          setPrompt(generation.prompt);
          setSeed(String(generation.seed));
          setMessage(null);
        }}>Reset</button>}
      </div>
      <textarea aria-label="Recipe prompt" className={field + " block w-full resize-y"} rows={3} disabled={pending}
        value={prompt} onChange={(event) => { setPrompt(event.target.value); setMessage(null); }} />
      <div className="flex items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-1.5">
          Seed
          <input className={field + " min-w-0 flex-1 tabular-nums"} value={seed} disabled={pending || !!generation.workflowParams?._openrouter_model}
            onChange={(event) => { setSeed(event.target.value); setMessage(null); }} />
        </label>
        <button type="button" className="flex items-center gap-1 rounded-md bg-zinc-900 px-2.5 py-1.5 font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
          disabled={!valid || !available || pending}
          onClick={async () => {
            setPending(true);
            setMessage(null);
            try {
              await onReplay(prompt, Number(seed));
              setMessage("Queued on the canvas.");
            } catch (error) {
              setMessage(extractError(error, "Could not start this recipe."));
            } finally {
              setPending(false);
            }
          }}>
          <Icon size={14} />{pending ? "Starting…" : changed ? "Create branch" : "Rerun original"}
        </button>
      </div>
      <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
        {!available ? "The saved workflow or provider is unavailable on this canvas."
          : !valid ? "Check the prompt and enter a whole number for the seed."
          : typeof count !== "number" ? "Older recipe. Some references or model settings may be missing."
          : count === 0 ? "Uses the saved settings without any selected images."
          : `Uses ${count} original reference${count === 1 ? "" : "s"} and the saved settings.`}
      </p>
      {available && generation.workflowParams?._openrouter_model && (
        <p className="text-[11px] text-zinc-500 dark:text-zinc-400">OpenRouter does not use this seed.</p>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
