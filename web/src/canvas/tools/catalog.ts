import type { RunCell } from "../gen/runPlan";

/** What a tool needs selected, and what it produces. */
export type ToolInput = "image" | "video";
export type ToolOutput = "image" | "video";

export type ToolVariant = {
  id: string;
  label: string;
  /** Instruction sent to the model for this variant. */
  prompt: string;
  aspectRatio?: string;
};

export type CanvasTool = {
  id: string;
  label: string;
  description: string;
  input: ToolInput;
  output: ToolOutput;
  /** Which configured model runs it. */
  model: "edit" | "video" | "upscale";
  variants: ToolVariant[];
};

const KEEP = "Keep the subject, composition, style and every detail identical";

export const CANVAS_TOOLS: CanvasTool[] = [
  {
    id: "relight",
    label: "Relight",
    description: "The same shot under four different lights",
    input: "image",
    output: "image",
    model: "edit",
    variants: [
      { id: "golden-hour", label: "Golden hour", prompt: `Relight this image with warm, low golden-hour sunlight and long soft shadows. ${KEEP}; change only the lighting.` },
      { id: "studio", label: "Studio softbox", prompt: `Relight this image with clean, even studio softbox lighting and a gentle key from the upper left. ${KEEP}; change only the lighting.` },
      { id: "night-neon", label: "Night neon", prompt: `Relight this image as a night scene lit by coloured neon signs, with cyan and magenta rim light. ${KEEP}; change only the lighting.` },
      { id: "overcast", label: "Overcast", prompt: `Relight this image with flat, diffuse overcast daylight and almost no shadows. ${KEEP}; change only the lighting.` },
    ],
  },
  {
    id: "angles",
    label: "Angles",
    description: "The same subject from four camera angles",
    input: "image",
    output: "image",
    model: "edit",
    variants: [
      { id: "front", label: "Front", prompt: "Show the same subject from directly in front, at eye level. Keep the subject's identity, materials, colours and the overall style identical." },
      { id: "three-quarter", label: "Three-quarter", prompt: "Show the same subject from a three-quarter angle, rotated about 45 degrees. Keep the subject's identity, materials, colours and the overall style identical." },
      { id: "side", label: "Side", prompt: "Show the same subject in full side profile. Keep the subject's identity, materials, colours and the overall style identical." },
      { id: "high", label: "From above", prompt: "Show the same subject from a high angle, looking down at about 60 degrees. Keep the subject's identity, materials, colours and the overall style identical." },
    ],
  },
  {
    id: "closeups",
    label: "Close-ups",
    description: "Three tighter crops that add real detail",
    input: "image",
    output: "image",
    model: "edit",
    variants: [
      { id: "medium", label: "Medium close-up", prompt: "Reframe as a medium close-up of the main subject, with shallow depth of field. Keep the subject, lighting and style identical and render the details sharply." },
      { id: "detail", label: "Detail", prompt: "Reframe as a tight close-up on the most interesting detail of the main subject. Keep the lighting and style identical and render fine detail sharply." },
      { id: "macro", label: "Macro texture", prompt: "Reframe as an extreme macro shot of the subject's surface texture and material. Keep the lighting and colours identical." },
    ],
  },
  {
    id: "reframe",
    label: "Social sizes",
    description: "Recomposed for square, portrait, story and widescreen",
    input: "image",
    output: "image",
    model: "edit",
    variants: [
      { id: "square", label: "Square 1:1", aspectRatio: "1:1", prompt: `Recompose this image for a square 1:1 frame, extending the scene naturally where needed. ${KEEP}.` },
      { id: "portrait", label: "Portrait 4:5", aspectRatio: "4:5", prompt: `Recompose this image for a 4:5 portrait frame, extending the scene naturally where needed. ${KEEP}.` },
      { id: "story", label: "Story 9:16", aspectRatio: "9:16", prompt: `Recompose this image for a tall 9:16 frame, extending the scene naturally where needed. ${KEEP}.` },
      { id: "wide", label: "Wide 16:9", aspectRatio: "16:9", prompt: `Recompose this image for a 16:9 widescreen frame, extending the scene naturally where needed. ${KEEP}.` },
    ],
  },
  {
    id: "animate",
    label: "Image to video",
    description: "Bring the image to life as a short clip",
    input: "image",
    output: "video",
    model: "video",
    variants: [
      { id: "subtle", label: "Subtle motion", prompt: "Animate this image with subtle, natural motion and a slow camera push-in. Keep the subject and style consistent throughout." },
    ],
  },
  {
    id: "extend",
    label: "Extend video",
    description: "Continue the clip from its last frame",
    input: "video",
    output: "video",
    model: "video",
    variants: [
      { id: "continue", label: "Continue", prompt: "Continue this shot seamlessly from this frame, keeping the same subject, motion, lighting and style." },
    ],
  },
  {
    id: "upscale",
    label: "Upscale",
    description: "Increase resolution and sharpen detail",
    input: "image",
    output: "image",
    model: "upscale",
    variants: [{ id: "default", label: "Upscale", prompt: "" }],
  },
];

export function findTool(id: string): CanvasTool | undefined {
  return CANVAS_TOOLS.find((tool) => tool.id === id);
}

/** Tools that can run on a node of the given kind. */
export function toolsForInput(input: ToolInput): CanvasTool[] {
  return CANVAS_TOOLS.filter((tool) => tool.input === input);
}

/** The node kind a tool can act on, from a canvas node's `type`. */
export function toolInputForNodeType(type: string | undefined): ToolInput | null {
  if (!type || type === "image") return "image";
  if (type === "video") return "video";
  return null;
}

/**
 * The cells a tool run generates. `variantIds` narrows the run to some
 * variants (a chain step runs exactly one); unknown ids are ignored, and an
 * empty selection means every variant.
 */
export function toolCells(tool: CanvasTool, variantIds?: string[]): RunCell[] {
  const wanted = variantIds && variantIds.length > 0 ? new Set(variantIds) : null;
  const chosen = wanted ? tool.variants.filter((variant) => wanted.has(variant.id)) : tool.variants;
  const variants = chosen.length > 0 ? chosen : tool.variants;
  return variants.map((variant) => ({
    prompt: variant.prompt,
    caption: tool.variants.length > 1 ? variant.label : tool.label,
    aspectRatio: variant.aspectRatio,
  }));
}

// ─── Chains ──────────────────────────────────────────────────────────────────

/** One step of a chain: a tool, narrowed to one variant. */
export type ChainStep = { toolId: string; variantId: string };

export type ToolChain = {
  id: string;
  name: string;
  steps: ChainStep[];
};

export const MAX_CHAIN_STEPS = 6;

/** Why a chain cannot run on a node of this kind, or null when it can. */
export function chainProblem(chain: Pick<ToolChain, "steps">, input: ToolInput | null): string | null {
  if (chain.steps.length === 0) return "This chain has no steps.";
  if (!input) return "Select an image or video first.";
  let current: ToolInput = input;
  for (const [index, step] of chain.steps.entries()) {
    const tool = findTool(step.toolId);
    if (!tool) return `Step ${index + 1} uses a tool that no longer exists.`;
    if (tool.input !== current) {
      return `Step ${index + 1} (${tool.label}) needs ${tool.input === "image" ? "an image" : "a video"}, but gets ${current === "image" ? "an image" : "a video"}.`;
    }
    current = tool.output;
  }
  return null;
}

/** Whether a tool can be appended to a chain that currently ends in `tail`. */
export function canAppendStep(steps: ChainStep[], tool: CanvasTool, start: ToolInput): boolean {
  if (steps.length >= MAX_CHAIN_STEPS) return false;
  let current: ToolInput = start;
  for (const step of steps) {
    const previous = findTool(step.toolId);
    if (!previous) return false;
    current = previous.output;
  }
  return tool.input === current;
}

/** Short description of a chain, e.g. "Relight · Golden hour → Upscale". */
export function describeChain(chain: Pick<ToolChain, "steps">): string {
  return chain.steps
    .map((step) => {
      const tool = findTool(step.toolId);
      if (!tool) return "Missing tool";
      const variant = tool.variants.find((item) => item.id === step.variantId);
      return tool.variants.length > 1 && variant ? `${tool.label} · ${variant.label}` : tool.label;
    })
    .join(" → ");
}

/** Drop anything unusable from chains read back from storage. */
export function sanitizeChains(raw: unknown): ToolChain[] {
  if (!Array.isArray(raw)) return [];
  const chains: ToolChain[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const { id, name, steps } = entry as { id?: unknown; name?: unknown; steps?: unknown };
    if (typeof id !== "string" || !id || typeof name !== "string" || !Array.isArray(steps)) continue;
    const cleanSteps: ChainStep[] = [];
    for (const step of steps) {
      if (!step || typeof step !== "object") continue;
      const { toolId, variantId } = step as { toolId?: unknown; variantId?: unknown };
      if (typeof toolId !== "string") continue;
      const tool = findTool(toolId);
      if (!tool) continue;
      const variant = tool.variants.find((item) => item.id === variantId) ?? tool.variants[0]!;
      cleanSteps.push({ toolId, variantId: variant.id });
    }
    if (cleanSteps.length === 0) continue;
    chains.push({ id, name: name.trim() || "Untitled chain", steps: cleanSteps.slice(0, MAX_CHAIN_STEPS) });
  }
  return chains;
}
