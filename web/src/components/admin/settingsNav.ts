/** Every page of the Settings dialog. */
export type SettingsTab =
  | "getting-started"
  | "about"
  | "api-keys"
  | "workflows"
  | "canvas-agent"
  | "prompt-enhancer"
  | "asset-types"
  | "loras"
  | "presets"
  | "feature-workflows"
  | "history"
  | "backup"
  | "connect"
  | "preferences";

export type SettingsNavItem = { id: SettingsTab; label: string };
export type SettingsNavGroup = { id: string; label: string; items: SettingsNavItem[] };

/**
 * The Settings pages under five headings, in the order someone setting the
 * app up would need them: the app itself, the accounts it uses, what it
 * generates with, the assistants, and other programs.
 */
export const SETTINGS_NAV: SettingsNavGroup[] = [
  {
    id: "general",
    label: "General",
    items: [
      { id: "preferences", label: "Preferences" },
      { id: "getting-started", label: "Getting started" },
      { id: "history", label: "History" },
      { id: "backup", label: "Backup" },
      { id: "about", label: "About" },
    ],
  },
  { id: "providers", label: "Providers", items: [{ id: "api-keys", label: "API keys" }] },
  {
    id: "models",
    label: "Models and workflows",
    items: [
      { id: "workflows", label: "Workflows" },
      { id: "feature-workflows", label: "Feature workflows" },
      { id: "loras", label: "LoRAs" },
      { id: "presets", label: "Presets" },
      { id: "asset-types", label: "Asset types" },
    ],
  },
  {
    id: "assistants",
    label: "Agent and prompts",
    items: [
      { id: "canvas-agent", label: "Canvas agent" },
      { id: "prompt-enhancer", label: "Prompt enhancer" },
    ],
  },
  { id: "connect", label: "Other programs", items: [{ id: "connect", label: "Connect" }] },
];

export const SETTINGS_TABS: SettingsTab[] = SETTINGS_NAV.flatMap((group) => group.items.map((item) => item.id));
