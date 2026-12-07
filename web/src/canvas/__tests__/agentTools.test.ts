import { describe, expect, it } from "vitest";
import {
  buildGenerateImageRequest,
  validateCanvasAgentToolArgs,
} from "../agentTools";
import type { CanvasNode } from "../types";
import type { WorkflowSummary } from "../../api";

const workflows = [
  { id: "wf-comfy", label: "Comfy", engine: "comfyui", outputMode: "single_image" },
  { id: "wf-replicate", label: "Replicate", engine: "replicate", outputMode: "single_image" },
] as WorkflowSummary[];

const nodes = [
  { id: "node-1", x: 0, y: 0, width: 100, height: 100, naturalWidth: 100, naturalHeight: 100, zIndex: 1 },
] as CanvasNode[];

describe("buildGenerateImageRequest", () => {
  it("uses the selected provider model as the explicit Replicate model", () => {
    const result = buildGenerateImageRequest({
      args: { workflow_id: "wf-replicate", prompt: "a cat", aspect_ratio: "16:9", count: 4 },
      workflows,
      selectedModelId: "comfy-lora",
      activeEngine: "replicate",
      selectedProviderModelId: "black-forest-labs/flux-schnell",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({
      workflowId: "wf-replicate",
      prompt: "a cat",
      aspectRatio: "16:9",
      modelId: "black-forest-labs/flux-schnell",
      providerOverrides: { replicateModel: "black-forest-labs/flux-schnell" },
    });
  });

  it("rejects missing workflow ids before creating a loading node", () => {
    const result = buildGenerateImageRequest({
      args: { prompt: "a cat" },
      workflows,
      selectedModelId: "comfy-lora",
      activeEngine: "comfyui",
      selectedProviderModelId: null,
    });

    expect(result).toEqual({ ok: false, error: "generate_image requires workflow_id" });
  });

  it("rejects invalid aspect ratios", () => {
    const result = buildGenerateImageRequest({
      args: { workflow_id: "wf-comfy", prompt: "a cat", aspect_ratio: "banana" },
      workflows,
      selectedModelId: "comfy-lora",
      activeEngine: "comfyui",
      selectedProviderModelId: null,
    });

    expect(result).toEqual({ ok: false, error: "generate_image aspect_ratio is invalid" });
  });
});

describe("validateCanvasAgentToolArgs", () => {
  it("rejects move_nodes calls that reference unknown nodes", () => {
    const result = validateCanvasAgentToolArgs("move_nodes", {
      moves: [{ node_id: "missing", x: 50, y: 60 }],
    }, { workflows, nodes });

    expect(result).toEqual({ ok: false, error: "move_nodes did not include any existing nodes" });
  });

  it("normalizes valid add_text_note arguments", () => {
    const result = validateCanvasAgentToolArgs("add_text_note", {
      text: "Mood notes",
      color: "purple",
      x: 10,
      y: 20,
    }, { workflows, nodes });

    expect(result).toEqual({
      ok: true,
      value: {
        text: "Mood notes",
        color: "purple",
        x: 10,
        y: 20,
      },
    });
  });
});

describe("validateCanvasAgentToolArgs — generation tools", () => {
  const base = { x: 0, y: 0, width: 100, height: 100, naturalWidth: 100, naturalHeight: 100, zIndex: 1 };
  const richNodes = [
    { ...base, id: "img", src: "a.png" },
    { ...base, id: "img2", src: "b.png", type: "image" },
    { ...base, id: "pending", loadingStatus: "running" },
    { ...base, id: "vid", type: "video", src: "v.mp4" },
    { ...base, id: "note", type: "text", text: "hello" },
    { ...base, id: "empty" },
  ] as CanvasNode[];
  const context = { workflows, nodes: richNodes };

  it("lists the tools that need approval", async () => {
    const { GENERATION_TOOL_NAMES } = await import("../agentTools");
    expect([...GENERATION_TOOL_NAMES].sort()).toEqual(["apply_tool", "edit_image", "generate_image", "generate_video"]);
  });

  it("accepts edit_image on loaded images and de-duplicates ids", () => {
    const result = validateCanvasAgentToolArgs(
      "edit_image",
      { node_ids: ["img", "img2", "img"], instruction: "  make it night  ", aspect_ratio: "16:9" },
      context,
    );
    expect(result).toEqual({ ok: true, value: { node_ids: ["img", "img2"], instruction: "make it night", aspect_ratio: "16:9" } });
    expect(validateCanvasAgentToolArgs("edit_image", { node_ids: ["img"], instruction: "x" }, context)).toEqual({
      ok: true,
      value: { node_ids: ["img"], instruction: "x" },
    });
  });

  it("rejects edit_image with unusable inputs", () => {
    const fail = (args: Record<string, unknown>) => {
      const result = validateCanvasAgentToolArgs("edit_image", args, context);
      return result.ok ? "ok" : result.error;
    };
    expect(fail({ instruction: "x" })).toMatch(/requires node_ids/);
    expect(fail({ node_ids: ["ghost"], instruction: "x" })).toMatch(/does not exist/);
    expect(fail({ node_ids: ["pending"], instruction: "x" })).toMatch(/still generating/);
    expect(fail({ node_ids: ["vid"], instruction: "x" })).toMatch(/is a video, not an image/);
    expect(fail({ node_ids: ["empty"], instruction: "x" })).toMatch(/has no image/);
    expect(fail({ node_ids: ["img"] })).toMatch(/requires instruction/);
    expect(fail({ node_ids: ["img"], instruction: "x", aspect_ratio: "7:13" })).toMatch(/aspect_ratio is invalid/);
  });

  it("validates apply_tool against the node kind and known variants", () => {
    expect(
      validateCanvasAgentToolArgs("apply_tool", { node_id: "img", tool_id: "relight", variant_ids: ["studio", "bogus"] }, context),
    ).toEqual({ ok: true, value: { node_id: "img", tool_id: "relight", variant_ids: ["studio"] } });
    expect(validateCanvasAgentToolArgs("apply_tool", { node_id: "vid", tool_id: "extend" }, context)).toEqual({
      ok: true,
      value: { node_id: "vid", tool_id: "extend" },
    });

    const fail = (args: Record<string, unknown>) => {
      const result = validateCanvasAgentToolArgs("apply_tool", args, context);
      return result.ok ? "ok" : result.error;
    };
    expect(fail({ tool_id: "relight" })).toMatch(/requires node_id/);
    expect(fail({ node_id: "img", tool_id: "teleport" })).toMatch(/tool_id is invalid: teleport/);
    expect(fail({ node_id: "img" })).toMatch(/tool_id is invalid: \(missing\)/);
    expect(fail({ node_id: "ghost", tool_id: "relight" })).toMatch(/does not exist/);
    expect(fail({ node_id: "pending", tool_id: "relight" })).toMatch(/still generating/);
    expect(fail({ node_id: "vid", tool_id: "relight" })).toMatch(/Relight needs an image node/);
    expect(fail({ node_id: "img", tool_id: "extend" })).toMatch(/Extend video needs a video node/);
    expect(fail({ node_id: "note", tool_id: "relight" })).toMatch(/needs an image node/);
  });

  it("validates generate_video", () => {
    expect(validateCanvasAgentToolArgs("generate_video", { prompt: "a wave", aspect_ratio: "9:16" }, context)).toEqual({
      ok: true,
      value: { prompt: "a wave", aspect_ratio: "9:16" },
    });
    expect(validateCanvasAgentToolArgs("generate_video", { prompt: "go", reference_node_id: "img" }, context)).toEqual({
      ok: true,
      value: { prompt: "go", reference_node_id: "img" },
    });
    const fail = (args: Record<string, unknown>) => {
      const result = validateCanvasAgentToolArgs("generate_video", args, context);
      return result.ok ? "ok" : result.error;
    };
    expect(fail({})).toMatch(/requires prompt/);
    expect(fail({ prompt: "go", reference_node_id: "vid" })).toMatch(/is a video, not an image/);
    expect(fail({ prompt: "go", reference_node_id: "ghost" })).toMatch(/does not exist/);
    expect(fail({ prompt: "go", aspect_ratio: "nope" })).toMatch(/aspect_ratio is invalid/);
  });
});
