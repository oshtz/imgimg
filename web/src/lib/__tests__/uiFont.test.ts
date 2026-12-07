import { describe, expect, it } from "vitest";
import { applyUiFont, canvasFontFamily, DEFAULT_UI_FONT, loadUiFont, sanitizeUiFont, saveUiFont, UI_FONT_STORAGE_KEY } from "../uiFont";

describe("uiFont", () => {
  it("accepts only known fonts", () => {
    expect(sanitizeUiFont("mono")).toBe("mono");
    expect(sanitizeUiFont("sans")).toBe("sans");
    expect(sanitizeUiFont("comic")).toBe(DEFAULT_UI_FONT);
    expect(sanitizeUiFont(null)).toBe(DEFAULT_UI_FONT);
    expect(DEFAULT_UI_FONT).toBe("sans");
  });

  it("loads and saves the choice, surviving broken storage", () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    };
    expect(loadUiFont(storage)).toBe("sans");
    saveUiFont(storage, "mono");
    expect(data.get(UI_FONT_STORAGE_KEY)).toBe("mono");
    expect(loadUiFont(storage)).toBe("mono");

    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(loadUiFont(broken)).toBe("sans");
    expect(() => saveUiFont(broken, "mono")).not.toThrow();
    expect(loadUiFont(null)).toBe("sans");
    expect(() => saveUiFont(undefined, "mono")).not.toThrow();
  });

  it("marks the document root", () => {
    const root = { dataset: {} as Record<string, string | undefined> };
    applyUiFont(root, "mono");
    expect(root.dataset.uiFont).toBe("mono");
    applyUiFont(root, "sans");
    expect(root.dataset.uiFont).toBe("sans");
    expect(() => applyUiFont(null, "sans")).not.toThrow();
  });
});

describe("canvasFontFamily", () => {
  it("matches the interface font", () => {
    expect(canvasFontFamily({ dataset: { uiFont: "mono" } })).toContain("Azeret Mono");
    expect(canvasFontFamily({ dataset: { uiFont: "sans" } })).toContain("system-ui");
  });

  it("uses the default when the document is not marked", () => {
    expect(canvasFontFamily({ dataset: {} })).toBe(canvasFontFamily({ dataset: { uiFont: DEFAULT_UI_FONT } }));
    expect(canvasFontFamily(null)).toBe(canvasFontFamily({ dataset: { uiFont: DEFAULT_UI_FONT } }));
  });
});
