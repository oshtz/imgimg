import type { DiscoveredModel } from "../api";

const ITERATE_PINS_KEY = "imgimg.iterate.pinnedModels.v1";
const COMPOSER_PINS_KEY = "imgimg.canvas.composer.pinned.v1";

/**
 * The Iterate view kept its own pinned models. It is gone, so hand them to the
 * canvas prompt bar, which files them under the same "provider:kind" keys.
 */
export function adoptIteratePins(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">) {
  try {
    const raw = storage.getItem(ITERATE_PINS_KEY);
    if (!raw) return;
    const old = JSON.parse(raw) as Record<string, DiscoveredModel[]>;
    const pins = JSON.parse(storage.getItem(COMPOSER_PINS_KEY) ?? "{}") as Record<string, DiscoveredModel[]>;
    for (const [key, models] of Object.entries(old)) {
      const current = pins[key] ?? [];
      pins[key] = [...current, ...models.filter((model) => !current.some((pin) => pin.modelId === model.modelId))];
    }
    storage.setItem(COMPOSER_PINS_KEY, JSON.stringify(pins));
    storage.removeItem(ITERATE_PINS_KEY);
  } catch {
    // Unreadable pins are not worth blocking startup for.
  }
}
