/** One thing the command palette can do. */
export type PaletteCommand = {
  id: string;
  title: string;
  /** Section heading, e.g. "Boards". */
  group: string;
  /** Extra words to match on that are not shown. */
  keywords?: string;
  /** Shown on the right, e.g. a shortcut. */
  hint?: string;
};

function normalize(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

/** Whether the letters of `needle` appear in `haystack` in order. */
function isSubsequence(needle: string, haystack: string): boolean {
  let position = 0;
  for (const char of needle) {
    position = haystack.indexOf(char, position);
    if (position === -1) return false;
    position++;
  }
  return true;
}

function scoreWord(word: string, title: string, extra: string): number {
  if (title.startsWith(word)) return 100;
  // The start of a later word in the title.
  if (new RegExp(`(^|[^a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(title)) return 80;
  if (title.includes(word)) return 60;
  if (extra.includes(word)) return 40;
  if (word.length >= 3 && isSubsequence(word, title)) return 15;
  return 0;
}

/**
 * How well a command matches a query: 0 means not at all. Every word of the
 * query has to match somewhere.
 */
export function scoreCommand(command: PaletteCommand, query: string): number {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return 1;
  const title = normalize(command.title);
  const extra = normalize(`${command.group} ${command.keywords ?? ""}`);
  let total = 0;
  for (const word of words) {
    const score = scoreWord(word, title, extra);
    if (score === 0) return 0;
    total += score;
  }
  return total / words.length;
}

/** Commands matching the query, best first; original order breaks ties. */
export function filterCommands(commands: PaletteCommand[], query: string, limit = 50): PaletteCommand[] {
  return commands
    .map((command, index) => ({ command, index, score: scoreCommand(command, query) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.command);
}

/** Move the highlighted row, wrapping at both ends. */
export function moveSelection(index: number, delta: number, count: number): number {
  if (count <= 0) return 0;
  return (((index + delta) % count) + count) % count;
}

/** Cmd+K on macOS, Ctrl+K elsewhere. */
export function isPaletteShortcut(event: { key: string; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean }): boolean {
  if (event.altKey || event.shiftKey) return false;
  if (!event.metaKey && !event.ctrlKey) return false;
  return event.key.toLowerCase() === "k";
}

/** Rows grouped under their headings, keeping the given order. */
export function groupCommands(commands: PaletteCommand[]): Array<{ group: string; commands: PaletteCommand[] }> {
  const groups: Array<{ group: string; commands: PaletteCommand[] }> = [];
  for (const command of commands) {
    const last = groups[groups.length - 1];
    if (last && last.group === command.group) last.commands.push(command);
    else groups.push({ group: command.group, commands: [command] });
  }
  return groups;
}

export type AppCommandContext = {
  canvases: ReadonlyArray<{ id: string; name: string }>;
  activeCanvasId: string | null;
  canvasOpen: boolean;
  workflows: ReadonlyArray<{ id: string; label: string }>;
  theme: "dark" | "light";
};

/** Event the canvas listens for. */
export const CANVAS_COMMAND_EVENT = "imgimg:canvas-command";
/** What a canvas command carries: its id, and where on screen it was asked for, if anywhere. */
export type CanvasCommandDetail = { id: string; at?: { x: number; y: number } };

/** Event that opens the palette; `detail` may hold the pointer position to open it at. */
export const PALETTE_OPEN_EVENT = "imgimg:open-palette";

/**
 * Where to put a palette opened at the pointer so it stays on screen.
 * Returns the top-left corner.
 */
export function palettePosition(
  anchor: { x: number; y: number },
  viewport: { width: number; height: number },
  size: { width: number; height: number },
  margin = 12,
): { left: number; top: number } {
  const clamp = (value: number, max: number) => Math.max(margin, Math.min(value, max - margin));
  return {
    left: clamp(anchor.x, viewport.width - size.width),
    top: clamp(anchor.y, viewport.height - size.height),
  };
}

/** Every command available right now. Ids are `<kind>:<argument>`. */
export function buildAppCommands(context: AppCommandContext): PaletteCommand[] {
  const commands: PaletteCommand[] = [];

  if (context.canvasOpen) {
    commands.push(
      { id: "canvas:focus-prompt", title: "Write a prompt", group: "This board", keywords: "generate create new image video audio" },
      { id: "canvas:add-note", title: "Add a sticky note", group: "This board", keywords: "text write comment" },
      { id: "canvas:add-frame", title: "Add a frame", group: "This board", keywords: "group section container" },
      { id: "canvas:add-model", title: "Add a 3D model…", group: "This board", keywords: "mesh glb gltf obj fbx stl import three" },
      { id: "canvas:template", title: "Insert a template", group: "This board", keywords: "mood board storyboard layout" },
      { id: "canvas:toggle-library", title: "Open or close the library", group: "This board", keywords: "gallery history assets" },
      { id: "canvas:toggle-chat", title: "Open or close the agent chat", group: "This board", keywords: "assistant ai brief" },
      { id: "canvas:fit", title: "Zoom to fit everything", group: "This board", keywords: "view all reset" },
      { id: "canvas:present", title: "Present", group: "This board", keywords: "slideshow full screen" },
      { id: "canvas:toggle-layers", title: "Show or hide layers", group: "This board" },
      { id: "canvas:toggle-minimap", title: "Show or hide the minimap", group: "This board", keywords: "overview navigator" },
      { id: "canvas:toggle-snap", title: "Turn snap to grid on or off", group: "This board", keywords: "align" },
      { id: "canvas:toggle-lineage", title: "Show or hide lines between related images", group: "This board", keywords: "lineage connectors history" },
      { id: "canvas:export-html", title: "Export as a web page", group: "This board", keywords: "share html download" },
      { id: "canvas:export-pdf", title: "Export as PDF", group: "This board", keywords: "share download print" },
      { id: "canvas:export-png", title: "Export as PNG", group: "This board", keywords: "share image download" },
      { id: "canvas:clear", title: "Clear the board…", group: "This board", keywords: "delete everything empty" },
    );
  }

  for (const canvas of context.canvases) {
    if (context.canvasOpen && canvas.id === context.activeCanvasId) continue;
    commands.push({ id: `board:${canvas.id}`, title: canvas.name, group: "Boards", keywords: "canvas open go" });
  }
  commands.push({ id: "board-new:", title: "New board", group: "Boards", keywords: "canvas create add" });

  commands.push(
    { id: "view:generate", title: "Workflows", group: "Go to", keywords: "generate home dashboard" },
    { id: "view:gallery", title: "Gallery", group: "Go to", keywords: "history images" },
    { id: "view:compare", title: "Compare models", group: "Go to" },
    { id: "view:iterate", title: "Iterate", group: "Go to", keywords: "refine edit" },
    { id: "view:audio", title: "Audio desk", group: "Go to", keywords: "music speech sound" },
    { id: "view:prompts", title: "Saved prompts", group: "Go to", keywords: "library snippets" },
  );

  commands.push(
    { id: "settings:preferences", title: "Settings", group: "Settings", keywords: "preferences options" },
    { id: "settings:api-keys", title: "API keys", group: "Settings", keywords: "providers replicate fal openrouter comfyui connect account" },
    { id: "settings:canvas-agent", title: "Agent settings", group: "Settings", keywords: "chat model" },
    { id: "settings:connect", title: "Connect other tools (MCP, command line)", group: "Settings", keywords: "server cli agent integration" },
    {
      id: "theme:toggle",
      title: context.theme === "dark" ? "Switch to light theme" : "Switch to dark theme",
      group: "Settings",
      keywords: "appearance mode dark light",
    },
  );

  for (const workflow of context.workflows) {
    commands.push({ id: `workflow:${workflow.id}`, title: workflow.label, group: "Workflows", keywords: `model generate ${workflow.id}` });
  }
  return commands;
}

/** Split a command id into its kind and argument. */
export function parseCommandId(id: string): { kind: string; arg: string } {
  const separator = id.indexOf(":");
  if (separator === -1) return { kind: id, arg: "" };
  return { kind: id.slice(0, separator), arg: id.slice(separator + 1) };
}
