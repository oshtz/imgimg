import { describe, expect, it } from "vitest";
import { SETTINGS_NAV, SETTINGS_TABS } from "../admin/settingsNav";

describe("settings navigation", () => {
  it("groups the pages under five headings", () => {
    expect(SETTINGS_NAV.map((group) => group.label)).toEqual([
      "General",
      "Providers",
      "Models and workflows",
      "Agent and prompts",
      "Other programs",
    ]);
  });

  it("lists every page exactly once", () => {
    expect(new Set(SETTINGS_TABS).size).toBe(SETTINGS_TABS.length);
    expect([...SETTINGS_TABS].sort()).toEqual(
      [
        "about", "api-keys", "asset-types", "backup", "canvas-agent", "connect", "feature-workflows", "getting-started",
        "history", "loras", "preferences", "presets", "prompt-enhancer", "workflows",
      ].sort(),
    );
  });

  it("opens on a page that exists", () => {
    expect(SETTINGS_TABS).toContain("preferences");
  });
});
