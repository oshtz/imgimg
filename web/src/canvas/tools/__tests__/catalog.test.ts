import { describe, expect, it } from "vitest";
import {
  canAppendStep,
  CANVAS_TOOLS,
  chainProblem,
  describeChain,
  findTool,
  MAX_CHAIN_STEPS,
  sanitizeChains,
  toolCells,
  toolInputForNodeType,
  toolsForInput,
} from "../catalog";

describe("catalog", () => {
  it("has unique tool ids and unique variant ids within each tool", () => {
    const ids = CANVAS_TOOLS.map((tool) => tool.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const tool of CANVAS_TOOLS) {
      expect(tool.variants.length).toBeGreaterThan(0);
      const variantIds = tool.variants.map((variant) => variant.id);
      expect(new Set(variantIds).size).toBe(variantIds.length);
    }
  });

  it("gives every generative variant an instruction", () => {
    for (const tool of CANVAS_TOOLS) {
      if (tool.model === "upscale") continue;
      for (const variant of tool.variants) expect(variant.prompt.length).toBeGreaterThan(20);
    }
  });

  it("finds tools and filters by input kind", () => {
    expect(findTool("relight")?.label).toBe("Relight");
    expect(findTool("nope")).toBeUndefined();
    expect(toolsForInput("video").map((tool) => tool.id)).toEqual(["extend"]);
    expect(toolsForInput("image").map((tool) => tool.id)).toContain("animate");
  });

  it("maps node types to tool inputs", () => {
    expect(toolInputForNodeType(undefined)).toBe("image");
    expect(toolInputForNodeType("image")).toBe("image");
    expect(toolInputForNodeType("video")).toBe("video");
    expect(toolInputForNodeType("audio")).toBeNull();
    expect(toolInputForNodeType("frame")).toBeNull();
  });
});

describe("toolCells", () => {
  const relight = findTool("relight")!;
  const reframe = findTool("reframe")!;
  const animate = findTool("animate")!;

  it("expands every variant by default, captioned by variant", () => {
    const cells = toolCells(relight);
    expect(cells).toHaveLength(4);
    expect(cells.map((cell) => cell.caption)).toEqual(["Golden hour", "Studio softbox", "Night neon", "Overcast"]);
    expect(toolCells(relight, [])).toHaveLength(4);
  });

  it("narrows to chosen variants and ignores unknown ones", () => {
    expect(toolCells(relight, ["studio"]).map((cell) => cell.caption)).toEqual(["Studio softbox"]);
    expect(toolCells(relight, ["nope"])).toHaveLength(4);
  });

  it("carries aspect ratios and captions single-variant tools by tool name", () => {
    expect(toolCells(reframe).map((cell) => cell.aspectRatio)).toEqual(["1:1", "4:5", "9:16", "16:9"]);
    expect(toolCells(animate)).toEqual([{ prompt: animate.variants[0]!.prompt, caption: "Image to video", aspectRatio: undefined }]);
  });
});

describe("chains", () => {
  const relightThenAnimate = {
    steps: [
      { toolId: "relight", variantId: "studio" },
      { toolId: "animate", variantId: "subtle" },
    ],
  };

  it("accepts a chain whose steps connect", () => {
    expect(chainProblem(relightThenAnimate, "image")).toBeNull();
    expect(chainProblem({ steps: [...relightThenAnimate.steps, { toolId: "extend", variantId: "continue" }] }, "image")).toBeNull();
  });

  it("explains a chain that cannot run", () => {
    expect(chainProblem({ steps: [] }, "image")).toMatch(/no steps/);
    expect(chainProblem(relightThenAnimate, null)).toMatch(/Select an image/);
    expect(chainProblem(relightThenAnimate, "video")).toMatch(/Step 1 \(Relight\) needs an image, but gets a video/);
    expect(chainProblem({ steps: [{ toolId: "animate", variantId: "subtle" }, { toolId: "relight", variantId: "studio" }] }, "image")).toMatch(
      /Step 2 \(Relight\) needs an image, but gets a video/,
    );
    expect(chainProblem({ steps: [{ toolId: "gone", variantId: "x" }] }, "image")).toMatch(/no longer exists/);
  });

  it("only lets matching tools be appended, up to the step cap", () => {
    const relight = findTool("relight")!;
    const extend = findTool("extend")!;
    expect(canAppendStep([], relight, "image")).toBe(true);
    expect(canAppendStep([], extend, "image")).toBe(false);
    expect(canAppendStep([{ toolId: "animate", variantId: "subtle" }], extend, "image")).toBe(true);
    expect(canAppendStep([{ toolId: "animate", variantId: "subtle" }], relight, "image")).toBe(false);
    expect(canAppendStep([{ toolId: "gone", variantId: "x" }], relight, "image")).toBe(false);
    const full = Array.from({ length: MAX_CHAIN_STEPS }, () => ({ toolId: "relight", variantId: "studio" }));
    expect(canAppendStep(full, relight, "image")).toBe(false);
  });

  it("describes a chain", () => {
    expect(describeChain(relightThenAnimate)).toBe("Relight · Studio softbox → Image to video");
    expect(describeChain({ steps: [{ toolId: "gone", variantId: "x" }] })).toBe("Missing tool");
  });

  it("sanitizes stored chains", () => {
    expect(sanitizeChains(null)).toEqual([]);
    expect(
      sanitizeChains([
        { id: "a", name: "  ", steps: [{ toolId: "relight", variantId: "nope" }, { toolId: "gone" }, null] },
        { id: "b", name: "Empty", steps: [] },
        { id: "", name: "No id", steps: [{ toolId: "relight", variantId: "studio" }] },
        "junk",
        { id: "c", name: "Long", steps: Array.from({ length: 10 }, () => ({ toolId: "upscale", variantId: "default" })) },
      ]),
    ).toEqual([
      { id: "a", name: "Untitled chain", steps: [{ toolId: "relight", variantId: "golden-hour" }] },
      { id: "c", name: "Long", steps: Array.from({ length: MAX_CHAIN_STEPS }, () => ({ toolId: "upscale", variantId: "default" })) },
    ]);
  });
});
