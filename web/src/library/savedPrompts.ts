import type { SavedPrompt } from "../types";

/** Saved prompts whose name or text contains every word of the query, in their saved order. */
export function filterSavedPrompts(prompts: SavedPrompt[], query: string): SavedPrompt[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return prompts;
  return prompts.filter((prompt) => {
    const haystack = `${prompt.name}\n${prompt.text}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

export type PromptDraft = { id?: string; name: string; text: string };

/** Whether a draft has what a saved prompt needs. */
export function isDraftValid(draft: PromptDraft): boolean {
  return draft.name.trim().length > 0 && draft.text.trim().length > 0;
}

/**
 * The list after saving a draft: an existing prompt is updated in place, a new
 * one goes first. Returns the same list when the draft is not valid.
 */
export function saveDraft(
  prompts: SavedPrompt[],
  draft: PromptDraft,
  now: string = new Date().toISOString(),
  newId: () => string = () => crypto.randomUUID(),
): SavedPrompt[] {
  if (!isDraftValid(draft)) return prompts;
  const name = draft.name.trim();
  const text = draft.text.trim();
  if (draft.id && prompts.some((prompt) => prompt.id === draft.id)) {
    return prompts.map((prompt) => (prompt.id === draft.id ? { ...prompt, name, text, updatedAt: now } : prompt));
  }
  return [{ id: draft.id ?? newId(), name, text, createdAt: now, updatedAt: now }, ...prompts];
}

export function removePrompt(prompts: SavedPrompt[], id: string): SavedPrompt[] {
  return prompts.filter((prompt) => prompt.id !== id);
}
