import { describe, expect, it } from "vitest";
import { adoptIteratePins } from "../retiredViews";

const OLD = "imgimg.iterate.pinnedModels.v1";
const NEW = "imgimg.canvas.composer.pinned.v1";
const pin = (modelId: string) => ({ provider: "fal", modelId, displayName: modelId, description: null });

function memoryStorage(initial: Record<string, string>) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

describe("adoptIteratePins", () => {
  it("adds the old pins after the canvas ones, once", () => {
    const storage = memoryStorage({
      [OLD]: JSON.stringify({ "fal:image": [pin("a"), pin("b")] }),
      [NEW]: JSON.stringify({ "fal:image": [pin("b")], "fal:video": [pin("v")] }),
    });
    adoptIteratePins(storage);
    const pins = JSON.parse(storage.data.get(NEW)!);
    expect(pins["fal:image"].map((p: { modelId: string }) => p.modelId)).toEqual(["b", "a"]);
    expect(pins["fal:video"]).toHaveLength(1);
    expect(storage.data.has(OLD)).toBe(false);
  });

  it("leaves unreadable data alone", () => {
    const storage = memoryStorage({ [OLD]: "{broken" });
    adoptIteratePins(storage);
    expect(storage.data.get(OLD)).toBe("{broken");
    expect(storage.data.has(NEW)).toBe(false);
  });
});
