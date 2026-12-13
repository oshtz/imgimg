import { describe, expect, it } from "vitest";
import type { WorkflowSummary } from "../../../api";
import { convertSchemaToParameters } from "../../../utils/schemaToParameters";
import { inspectorFields, resolveSettings } from "../inspector";
import { modelReferenceLimit, specFromSchemaResult } from "../modelSpec";
import { targetProblem } from "../targets";

const workflow: WorkflowSummary = {
  engine: "fal", id: "fal", label: "Edit", outputMode: "single_image",
  dynamicModel: true, supportsImageInput: true, ui: { aspectRatio: true, batchSize: false },
};
const target = { workflow, providerModelId: "model" };

describe("model inputs", () => {
  it("resolves a FAL request schema, skips files and preserves explicit typed values", () => {
    const spec = specFromSchemaResult(convertSchemaToParameters({ $ref: "#/components/schemas/Input" }, {
      Input: { properties: {
        seed: { anyOf: [{ type: "integer", minimum: 0 }, { type: "null" }] },
        image_urls: { type: "array", items: { type: "string" }, maxItems: 4 },
        mask: { type: "string", format: "uri" },
        format: { type: "string", enum: ["jpeg", "png"] },
        width: { type: "integer" }, height: { type: "integer" },
        image_size: { type: "string", enum: ["portrait", "wide"] },
      } },
    }));
    expect(modelReferenceLimit(target, spec)).toBe(4);
    expect(resolveSettings(workflow, spec, {})).toEqual({ settings: {} });
    const values = { width: "640", height: "480", seed: "0", format: "png", mask: "ignored" };
    expect(resolveSettings(workflow, spec, values)).toEqual({
      settings: { width: 640, height: 480, seed: 0, workflowParams: { width: 640, height: 480, seed: 0, format: "png" } },
    });
    expect(resolveSettings(workflow, spec, { ...values, image_size: "wide" }).error).toMatch(/model size/);
    expect(resolveSettings(workflow, spec, { seed: "0.5" }).error).toMatch(/seed/);
    expect(resolveSettings(workflow, spec, { seed: "-1" }).error).toMatch(/at least/);
  });

  it("counts only image slots and respects workflow limits", () => {
    const spec = { fileInputKeys: ["image", "mask", "audio_url", "video", "last_frame"] };
    expect(modelReferenceLimit(target, spec)).toBe(2);
    expect(modelReferenceLimit({ ...target, workflow: { ...workflow, maxImageInputs: 1 } }, spec)).toBe(1);
    expect(modelReferenceLimit(target, { fileInputKeys: ["mask", "music"] })).toBe(0);
  });

  it("requires both local images, resolves token defaults and ignores unsupported fields", () => {
    const local: WorkflowSummary = {
      ...workflow, engine: "comfyui", dynamicModel: false,
      templateTokens: ["__IMAGE__", "__IMAGE_2__", "__DENOISE__"],
      parameters: [{ type: "number", default: 0.4, name: "denoise", label: "Denoise" }],
    };
    expect(targetProblem({ workflow: local, providerModelId: null }, 1)).toMatch(/two reference/);
    expect(resolveSettings(local, undefined, { seed: 3, lora: "ink", width: 12 })).toEqual({
      settings: { workflowParams: { denoise: 0.4 } },
    });
    expect(inspectorFields({ ...workflow, engine: "openrouter" }).fields).toEqual([]);
  });
});
