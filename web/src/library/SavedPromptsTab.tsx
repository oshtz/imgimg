import { useMemo, useState } from "react";
import { TbPencil, TbPlus, TbSearch, TbTrash } from "react-icons/tb";
import type { SavedPrompt } from "../types";
import { filterSavedPrompts, isDraftValid, removePrompt, saveDraft, type PromptDraft } from "./savedPrompts";

type Props = {
  prompts: SavedPrompt[];
  onChange: (next: SavedPrompt[]) => void;
  /** Put a prompt in the prompt bar. */
  onUse: (text: string) => void;
};

const field =
  "w-full rounded-md border border-zinc-200 bg-white px-2 py-1.5 text-xs text-zinc-800 outline-none placeholder:text-zinc-400 focus-visible:ring-2 focus-visible:ring-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100";
const quiet = "rounded-md p-1 text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200";

/** Prompts worth keeping: find one, send it to the prompt bar, or write a new one. */
export function SavedPromptsTab({ prompts, onChange, onUse }: Props) {
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<PromptDraft | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const shown = useMemo(() => filterSavedPrompts(prompts, query), [prompts, query]);

  const save = () => {
    if (!draft || !isDraftValid(draft)) return;
    onChange(saveDraft(prompts, draft));
    setDraft(null);
  };

  return (
    <>
      <div className="flex items-center gap-2 border-b border-zinc-200/70 px-3 py-2 dark:border-zinc-700/70">
        <label className="relative block min-w-0 flex-1">
          <TbSearch size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-zinc-400" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search saved prompts"
            aria-label="Search saved prompts"
            className={`${field} h-7 py-0 pl-7`}
          />
        </label>
        <button
          type="button"
          onClick={() => setDraft({ name: "", text: "" })}
          disabled={draft !== null}
          className="flex h-7 shrink-0 items-center gap-1 rounded-md border border-zinc-200 px-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:cursor-not-allowed disabled:text-zinc-400 disabled:hover:bg-transparent dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800 dark:disabled:text-zinc-500"
        >
          <TbPlus size={13} /> New
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {draft && (
          <form
            aria-label={draft.id ? "Edit saved prompt" : "New saved prompt"}
            className="mb-2 space-y-1.5 rounded-lg border border-zinc-300 p-2 dark:border-zinc-600"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <input
              autoFocus
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              placeholder="Name"
              aria-label="Name"
              className={field}
            />
            <textarea
              value={draft.text}
              onChange={(event) => setDraft({ ...draft, text: event.target.value })}
              placeholder="Prompt. Put [BRACKETS] around the parts you change each time."
              aria-label="Prompt"
              rows={4}
              className={`${field} resize-y`}
            />
            <div className="flex justify-end gap-1.5">
              <button type="button" onClick={() => setDraft(null)} className="rounded-md px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800">
                Cancel
              </button>
              <button
                type="submit"
                disabled={!isDraftValid(draft)}
                className="rounded-md bg-zinc-900 hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white disabled:cursor-not-allowed disabled:bg-zinc-100 disabled:text-zinc-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500 px-2.5 py-1 text-xs font-medium text-white"
              >
                Save
              </button>
            </div>
          </form>
        )}

        {shown.length === 0 && !draft && (
          <p className="px-3 py-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
            {prompts.length === 0
              ? "No saved prompts yet. Keep the ones you reuse here and they are one click from the prompt bar."
              : `Nothing matches “${query.trim()}”.`}
          </p>
        )}

        <ul className="space-y-1.5">
          {shown.map((prompt) => (
            <li key={prompt.id} className="rounded-lg border border-zinc-200 p-2 dark:border-zinc-700">
              <div className="flex items-start gap-1">
                <p className="min-w-0 flex-1 truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">{prompt.name}</p>
                <button type="button" onClick={() => setDraft({ id: prompt.id, name: prompt.name, text: prompt.text })} aria-label={`Edit ${prompt.name}`} title="Edit" className={quiet}>
                  <TbPencil size={13} />
                </button>
                <button type="button" onClick={() => setConfirmingId(prompt.id)} aria-label={`Delete ${prompt.name}`} title="Delete" className={quiet}>
                  <TbTrash size={13} />
                </button>
              </div>
              <p className="mt-0.5 line-clamp-3 whitespace-pre-wrap break-words text-[11px] leading-snug text-zinc-600 dark:text-zinc-400">{prompt.text}</p>
              {confirmingId === prompt.id ? (
                <div className="mt-2 flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-300">
                  <span className="flex-1">Delete this prompt?</span>
                  <button type="button" onClick={() => setConfirmingId(null)} className="rounded px-2 py-0.5 hover:bg-zinc-100 dark:hover:bg-zinc-800">
                    Keep
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onChange(removePrompt(prompts, prompt.id));
                      setConfirmingId(null);
                    }}
                    className="rounded px-2 py-0.5 font-medium text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-900/20"
                  >
                    Delete
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => onUse(prompt.text)}
                  className="mt-2 rounded-md border border-zinc-200 px-2 py-0.5 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  Use in prompt bar
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
