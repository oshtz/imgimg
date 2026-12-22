import type { Asset } from "../types";

/** One output position of a generation: an item index, or an asset type. */
export function slotKey(generationId: string, slot: number | string): string {
  return `${generationId}:${slot}`;
}

export function slotKeysFor(generationId: string, assets: Pick<Asset, "itemIndex" | "type">[]): string[] {
  return assets.map((asset) => slotKey(generationId, asset.itemIndex ?? asset.type));
}

export function withKey(prev: Set<string>, key: string): Set<string> {
  return prev.has(key) ? prev : new Set(prev).add(key);
}

/** The same set when none of the keys are in it, so React can skip the render. */
export function withoutKeys(prev: Set<string>, keys: string[]): Set<string> {
  if (!keys.some((key) => prev.has(key))) return prev;
  const next = new Set(prev);
  for (const key of keys) next.delete(key);
  return next;
}
