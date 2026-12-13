import type { Generation } from "../types";

/** The key a generation's price is looked up under (mirrors the backend). */
export function modelKeyOf(generation: Pick<Generation, "workflowParams" | "workflowUsed">): string {
  const params = (generation.workflowParams ?? {}) as Record<string, unknown>;
  for (const key of ["_replicate_model", "_fal_model", "_openrouter_model"]) {
    const value = params[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return generation.workflowUsed;
}

/** Whether a generation is a file the user brought in rather than something generated. */
export function isImported(generation: Pick<Generation, "workflowUsed">): boolean {
  return generation.workflowUsed === "import";
}

export function formatCost(usd: number | null | undefined, source?: string | null): string | null {
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) return null;
  const amount = usd === 0 ? "$0" : usd < 0.01 ? "<$0.01" : usd < 1 ? `$${usd.toFixed(3).replace(/0$/, "")}` : `$${usd.toFixed(2)}`;
  return source === "estimate" ? `≈ ${amount} (your estimate)` : amount;
}

export function formatMoney(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00";
  return usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`;
}

export function formatDurationMs(ms: number | null | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${Math.round(seconds - minutes * 60)} s`;
}

export type RecipeRow = { label: string; value: string };

const INTERNAL_PARAM = /^_/;

/**
 * "What made this": the facts needed to understand or reproduce a generation,
 * in display order. Missing facts are omitted rather than shown as blanks.
 */
export function buildRecipe(
  generation: Generation,
  options: { workflowLabel?: string; toolLabel?: string } = {},
): RecipeRow[] {
  const rows: RecipeRow[] = [];
  const add = (label: string, value: string | null | undefined) => {
    if (value) rows.push({ label, value });
  };

  if (isImported(generation)) {
    add("Source", "Imported file");
    add("File", generation.prompt);
    if (generation.width && generation.height) add("Size", `${generation.width} × ${generation.height}`);
    add("Added", formatDate(generation.createdAt));
    return rows;
  }

  const params = (generation.workflowParams ?? {}) as Record<string, unknown>;
  const key = modelKeyOf(generation);
  if (key !== generation.workflowUsed) add("Model", key);
  add("Workflow", options.workflowLabel ?? generation.workflowUsed);
  add("Tool", options.toolLabel ?? generation.toolId ?? null);
  if (typeof params.aspect_ratio === "string") add("Aspect ratio", params.aspect_ratio);
  if (generation.width && generation.height) add("Size", `${generation.width} × ${generation.height}`);
  if (generation.seed) add("Seed", String(generation.seed));
  if (generation.imageInputUrl) add("Input image", generation.parentGenerationId ? "From another item" : "Yes");
  for (const [name, value] of Object.entries(params)) {
    if (INTERNAL_PARAM.test(name) || name === "aspect_ratio" || name === "compare_group_id") continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      add(humanize(name), String(value));
    }
  }
  add("Took", formatDurationMs(generation.durationMs));
  add("Cost", formatCost(generation.costUsd, generation.costSource));
  add("Created", formatDate(generation.createdAt));
  return rows;
}

function humanize(name: string): string {
  const spaced = name.replace(/_/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function formatDate(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Parse free-typed tags: comma or newline separated, trimmed, lower-cased, de-duplicated. */
export function parseTagInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\n]/)) {
    const tag = part.trim().replace(/^#/, "").toLowerCase();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

/** Tags after adding `raw` to an existing list (existing order kept). */
export function addTags(existing: string[], raw: string): string[] {
  const merged = [...existing];
  for (const tag of parseTagInput(raw)) if (!merged.includes(tag)) merged.push(tag);
  return merged;
}

/** Parse a price typed by the user; null clears it, undefined means invalid. */
export function parsePriceInput(raw: string): number | null | undefined {
  const text = raw.trim().replace(/^\$/, "");
  if (!text) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0 || value > 1000) return undefined;
  return value;
}

export type LibraryFilter = {
  query: string;
  favoritesOnly: boolean;
  tag: string | null;
  collectionId: string | null;
};

export const EMPTY_FILTER: LibraryFilter = { query: "", favoritesOnly: false, tag: null, collectionId: null };

export function isFilterActive(filter: LibraryFilter): boolean {
  return Boolean(filter.query.trim()) || filter.favoritesOnly || Boolean(filter.tag) || Boolean(filter.collectionId);
}

/** Gallery query parameters for a filter. */
export function filterParams(filter: LibraryFilter): {
  q?: string;
  favoritesOnly?: boolean;
  tag?: string;
  collectionId?: string;
} {
  const q = filter.query.trim();
  return {
    q: q || undefined,
    favoritesOnly: filter.favoritesOnly || undefined,
    tag: filter.tag || undefined,
    collectionId: filter.collectionId || undefined,
  };
}
