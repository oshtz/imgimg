// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderStatus, WorkflowSummary } from "../../../api";
import type { CanvasNode } from "../../types";
import type { RunRequest } from "../runPlan";
import type { RunOutcome } from "../useCanvasGenerate";

const prices = vi.hoisted(() => vi.fn(async () => [{ modelKey: "flux", usdPerRun: 0.04 }]));
vi.mock("../../../tauri-api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../tauri-api")>(),
  listModelPrices: prices,
}));

const enhance = vi.hoisted(() => vi.fn<typeof import("../../../client").streamEnhancedPrompt>());
vi.mock("../../../client", () => ({
  streamEnhancedPrompt: enhance,
  getFalModelParameters: vi.fn(async () => ({
    fileInputKeys: ["image_urls[]"], maxFileInputs: 3,
    seedParameter: { type: "number", name: "seed", label: "Seed", min: 0 },
    parameters: [
      { type: "number", name: "steps", label: "Steps", min: 1, max: 50, step: 1, default: 10 },
      { type: "boolean", name: "enhance", label: "Enhance", default: true },
    ],
  })),
  searchProviderModels: vi.fn(async () => ({ models: [], nextCursor: null })),
}));

import { CanvasComposer } from "../CanvasComposer";

const workflows: WorkflowSummary[] = [
  { id: "flux", label: "Flux", outputMode: "single_image", ui: { aspectRatio: true, batchSize: false }, engine: "comfyui", supportsImageInput: true },
  { id: "text-only", label: "Text only", outputMode: "single_image", ui: { aspectRatio: true, batchSize: false }, engine: "comfyui" },
];

const imageNode: CanvasNode = {
  id: "n1", type: "image", src: "data:image/png;base64,AAAA", x: 0, y: 0, width: 100, height: 100, naturalWidth: 100, naturalHeight: 100, zIndex: 1,
};

function ok(started = 1): RunOutcome {
  return { ok: true, started, failed: 0, generationIds: [], nodeIds: [], plan: { frame: null, jobs: [], requested: started, truncated: false } } as unknown as RunOutcome;
}

function mount(overrides: Partial<React.ComponentProps<typeof CanvasComposer>> = {}) {
  const run = vi.fn(async (_request: RunRequest): Promise<RunOutcome> => ok());
  const props = { apiBaseUrl: "tauri://local", workflows, providerStatus: null, selectedNodes: [], run, busy: false, ...overrides };
  render(React.createElement(CanvasComposer, props as React.ComponentProps<typeof CanvasComposer>));
  return { run: props.run as typeof run, prompt: screen.getByLabelText("Prompt") as HTMLTextAreaElement };
}

beforeEach(() => {
  window.localStorage?.clear?.();
  enhance.mockReset();
});
afterEach(cleanup);

describe("CanvasComposer", () => {
  it("cannot generate without a prompt, then submits on Enter and clears the box", async () => {
    const { run, prompt } = mount();
    const button = screen.getByRole("button", { name: "Generate" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);

    fireEvent.change(prompt, { target: { value: "a red bicycle" } });
    expect(button.disabled).toBe(false);
    fireEvent.keyDown(prompt, { key: "Enter" });

    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    const request = run.mock.calls[0]![0] as unknown as { prompt: string; targets: Array<{ workflow: WorkflowSummary }>; referenceNodes: CanvasNode[] };
    expect(request.prompt).toBe("a red bicycle");
    expect(request.targets.map((target) => target.workflow.id)).toEqual(["flux"]);
    expect(request.referenceNodes).toEqual([]);
    await waitFor(() => expect(prompt.value).toBe(""));
  });

  it("keeps Shift+Enter for new lines", () => {
    const { run, prompt } = mount();
    fireEvent.change(prompt, { target: { value: "line one" } });
    fireEvent.keyDown(prompt, { key: "Enter", shiftKey: true });
    expect(run).not.toHaveBeenCalled();
  });

  it("turns [VARIABLES] into a grid request", async () => {
    const { run, prompt } = mount();
    fireEvent.change(prompt, { target: { value: "a [COLOR] car" } });
    const values = screen.getByPlaceholderText("red, blue, green");
    // Until values are given, there is nothing to run.
    expect((screen.getByRole("button", { name: /^Generate/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(values, { target: { value: "red, blue, green" } });

    fireEvent.click(screen.getByRole("button", { name: "Generate 3" }));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    const request = run.mock.calls[0]![0] as unknown as { variableValues: Record<string, string[]> };
    expect(request.variableValues).toEqual({ COLOR: ["red", "blue", "green"] });
  });

  it("passes selected images as references", async () => {
    const { run, prompt } = mount({ selectedNodes: [imageNode] });
    fireEvent.change(prompt, { target: { value: "make it night" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    const request = run.mock.calls[0]![0] as unknown as { referenceNodes: CanvasNode[] };
    expect(request.referenceNodes.map((node) => node.id)).toEqual(["n1"]);
  });

  it("reorders before limiting references and estimates a grid from saved prices", async () => {
    const { run, prompt } = mount({ selectedNodes: [imageNode, { ...imageNode, id: "n2" }] });
    fireEvent.keyDown(screen.getByRole("button", { name: "Reference 2, excluded" }), { key: "ArrowLeft" });
    fireEvent.change(prompt, { target: { value: "[TIME] in Paris" } });
    fireEvent.change(screen.getByPlaceholderText("red, blue, green"), { target: { value: "morning,night" } });
    await screen.findByText("≈ $0.08");
    fireEvent.click(screen.getByRole("button", { name: "Generate 2" }));
    await waitFor(() => expect(run.mock.calls[0]?.[0].referenceNodes?.map((n) => n.id)).toEqual(["n2"]));
  });

  it("requires explicit opt-out before a text-only model can ignore selected images", async () => {
    const { run, prompt } = mount({ workflows: [workflows[1]!], selectedNodes: [imageNode] });
    fireEvent.change(prompt, { target: { value: "night" } });
    fireEvent.keyDown(prompt, { key: "Enter" });
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Don’t use" }));
    fireEvent.keyDown(prompt, { key: "Enter" });
    await waitFor(() => expect(run.mock.calls[0]?.[0].referenceNodes).toEqual([]));
  });

  it("shows why a run failed and keeps the prompt", async () => {
    const run = vi.fn(async (_request: RunRequest): Promise<RunOutcome> => ({ ok: false, error: "ComfyUI is not running." }));
    const { prompt } = mount({ run });
    fireEvent.change(prompt, { target: { value: "a cat" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));
    expect((await screen.findByRole("alert")).textContent).toContain("ComfyUI is not running.");
    expect(prompt.value).toBe("a cat");
  });

  it("explains when nothing can generate", () => {
    mount({ workflows: [] });
    expect((screen.getByRole("button", { name: /Generate/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("says a model is missing only once there is a prompt to generate", () => {
    const dynamic: WorkflowSummary[] = [
      { id: "or-image", label: "OpenRouter Image", outputMode: "single_image", ui: { aspectRatio: true, batchSize: false }, engine: "openrouter", dynamicModel: true } as WorkflowSummary,
    ];
    const { prompt } = mount({ workflows: dynamic });
    expect(screen.queryByText("Choose a model first.")).toBeNull();
    expect(screen.getByRole("button", { name: /Choose model/ })).toBeTruthy();
    const generate = screen.getByRole("button", { name: "Generate" }) as HTMLButtonElement;
    expect(generate.disabled).toBe(true);
    expect(generate.title).toBe("Choose a model first.");
    fireEvent.change(prompt, { target: { value: "a fox" } });
    expect(screen.getByText("Choose a model first.")).toBeTruthy();
  });

  it("takes a prompt handed to it from elsewhere", () => {
    const { prompt } = mount({ seed: { key: 1, prompt: "reused prompt" } });
    expect(prompt.value).toBe("reused prompt");
  });
});

describe("canvas generation settings", () => {
  const local = { ...workflows[0]!, templateTokens: ["__LORA_NAME__", "__WIDTH__", "__HEIGHT__", "__SEED__"] };
  const change = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const open = () => fireEvent.click(screen.getByRole("button", { name: "Generation settings" }));

  it("validates the size pair, keeps zero and a LoRA when closed, and resets on workflow change", async () => {
    const { run, prompt } = mount({
      workflows: [local, workflows[1]!],
      models: [{ id: "ink.safetensors", name: "Ink", tags: [], triggerWords: [], workflowTemplate: "master", previewImageUrl: "" }],
    });
    open();
    change("Prompt", "a tree");
    change("Seed", "0");
    change(/^LoRA/, "ink.safetensors");
    change("Width", "768");
    fireEvent.keyDown(prompt, { key: "Enter" });
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByText(/Enter both width/)).toBeTruthy();
    change("Height", "512");
    fireEvent.keyDown(screen.getByLabelText("Height"), { key: "Escape" });
    expect(screen.queryByLabelText("Aspect ratio")).toBeNull();
    expect(screen.queryByLabelText("Seed")).toBeNull();
    fireEvent.keyDown(prompt, { key: "Enter" });
    await waitFor(() => expect(prompt.value).toBe(""));
    expect(run.mock.calls[0]![0].targets[0]?.settings).toEqual({ seed: 0, width: 768, height: 512, modelId: "ink.safetensors" });
    open();
    change("Workflow", "text-only");
    expect(screen.queryByLabelText("Seed")).toBeNull();
    change("Workflow", "flux");
    expect((screen.getByLabelText("Seed") as HTMLInputElement).value).toBe("");
    expect(screen.getByLabelText("Aspect ratio")).toBeTruthy();
  });

  it("uses model inputs only for the current comparison target, with typed false and ordered images", async () => {
    window.localStorage.setItem("imgimg.canvas.composer.v1", JSON.stringify({
      modelByWorkflow: { fal: "fixture/current" },
      extraTargets: [{ workflowId: "fal", providerModelId: "fixture/other" }],
    }));
    const { run, prompt } = mount({
      workflows: [{ ...workflows[0]!, id: "fal", engine: "fal", dynamicModel: true }],
      selectedNodes: [imageNode, { ...imageNode, id: "n2" }],
    });
    open();
    await screen.findByLabelText("Steps");
    change("Prompt", "combine");
    change("Steps", "51");
    expect(screen.getByText(/Steps must be at most 50/)).toBeTruthy();
    change("Steps", "12");
    change("Seed", "0");
    fireEvent.change(screen.getByRole("combobox", { name: "Enhance" }), { target: { value: "false" } });
    fireEvent.keyDown(prompt, { key: "Enter" });
    await waitFor(() => expect(run).toHaveBeenCalledOnce());
    const request = run.mock.calls[0]![0];
    expect(request.referenceNodes?.map((n) => n.id)).toEqual(["n1", "n2"]);
    expect(request.targets.map((t) => t.settings)).toEqual([
      { seed: 0, workflowParams: { seed: 0, enhance: false, steps: 12 } }, undefined,
    ]);
    fireEvent.click(screen.getByText("Reset"));
    expect((screen.getByLabelText("Steps") as HTMLInputElement).value).toBe("");
  });
});

describe("canvas prompt authoring", () => {
  it("inserts a saved prompt at the cursor without submitting and leaves variables editable", () => {
    const saved = { id: "a", name: "Photo", text: "film", createdAt: "", updatedAt: "" };
    const { prompt, run } = mount({ savedPrompts: [saved, { ...saved, id: "b", name: "Portrait", text: "[STYLE] portrait" }] });
    fireEvent.change(prompt, { target: { value: "a !p at sunset", selectionStart: 4, selectionEnd: 4 } });
    fireEvent.keyDown(prompt, { key: "ArrowDown" });
    fireEvent.keyDown(prompt, { key: "Enter" });
    expect(prompt.value).toBe("a [STYLE] portrait at sunset");
    expect(screen.getByPlaceholderText("red, blue, green")).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it("enhances only on request, blocks partial runs and can restore the draft", async () => {
    let resolve!: (text: string) => void;
    enhance.mockImplementationOnce((_url, _body, onChunk) => {
      onChunk("partial");
      return new Promise((done) => { resolve = done; });
    });
    const { prompt, run } = mount();
    fireEvent.change(prompt, { target: { value: "portrait" } });
    expect(enhance).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("Enhance prompt"));
    expect(prompt.value).toBe("partial");
    fireEvent.keyDown(prompt, { key: "Enter" });
    expect(run).not.toHaveBeenCalled();
    await act(async () => resolve("a soft portrait"));
    expect(prompt.value).toBe("a soft portrait");
    fireEvent.click(screen.getByLabelText("Undo enhancement"));
    expect(prompt.value).toBe("portrait");
  });

  it("ignores a stale enhancement and restores the last good prompt on failure", async () => {
    let resolve!: (text: string) => void;
    enhance.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const { prompt } = mount();
    fireEvent.change(prompt, { target: { value: "old" } });
    fireEvent.click(screen.getByLabelText("Enhance prompt"));
    fireEvent.change(prompt, { target: { value: "new" } });
    await act(async () => resolve("stale"));
    expect(prompt.value).toBe("new");
    enhance.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByLabelText("Enhance prompt"));
    expect((await screen.findByRole("alert")).textContent).toBe("offline");
    expect(prompt.value).toBe("new");
  });

  it("uses only images from paste and file selection", () => {
    const onAttachImages = vi.fn();
    const { prompt } = mount({ onAttachImages });
    const photo = new File(["image"], "photo.png", { type: "image/png" });
    const text = new File(["text"], "notes.txt", { type: "text/plain" });
    fireEvent.paste(prompt, { clipboardData: { files: [photo, text] } });
    fireEvent.paste(prompt, { clipboardData: { files: [text] } });
    fireEvent.change(screen.getByLabelText("Image files"), { target: { files: [photo] } });
    expect(onAttachImages.mock.calls).toEqual([[[photo]], [[photo]]]);
  });

  it("applies a preset reference to the primary model only, guarding against excess references", async () => {
    localStorage.setItem("imgimg.canvas.composer.v1", JSON.stringify({ extraTargets: [{ workflowId: "other", providerModelId: null }] }));
    const preset = { id: "film", name: "Film", image_count: 1, preview_url: "" };
    const { prompt, run } = mount({
      presets: [preset], selectedNodes: [imageNode],
      workflows: [{ ...workflows[0]!, requiresImageInput: true, supportsPresets: true }, { ...workflows[0]!, id: "other" }],
    });
    fireEvent.change(prompt, { target: { value: "portrait" } });
    fireEvent.click(screen.getByLabelText("Select preset"));
    fireEvent.click(screen.getByText("Film"));
    expect(screen.getByText(/exceed this model/)).toBeTruthy();
    fireEvent.click(screen.getByText("Don’t use"));
    fireEvent.keyDown(prompt, { key: "Enter" });
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(run.mock.calls[0]![0].targets.map((item) => item.settings)).toEqual([{ presetId: "film", presetImageCount: 1 }, undefined]);
  });
});

describe("canvas model picker", () => {
  it("applies a comparison without submitting until Generate, using the shared ratio", async () => {
    // jsdom provides the dialog element without its native modal methods.
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    const { prompt, run } = mount({
      providerStatus: { comfyui: { available: true } } as ProviderStatus,
      workflows: workflows.map((w, i) => ({ ...w, supportedAspectRatios: i ? ["4:3", "3:2"] : ["1:1", "4:3"] })),
    });
    fireEvent.change(prompt, { target: { value: "quiet forest" } });
    fireEvent.click(screen.getByRole("button", { name: "Compare image models" }));
    const picker = within(screen.getByRole("dialog"));
    fireEvent.click(picker.getByRole("button", { name: /Text only/ }));
    fireEvent.click(picker.getByRole("button", { name: "Apply comparison" }));
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Generate 2" }));
    await waitFor(() => expect(run).toHaveBeenCalledOnce());
    expect(run.mock.calls[0][0].targets.map((t) => t.workflow.id)).toEqual(["flux", "text-only"]);
    expect(run.mock.calls[0][0].aspectRatio).toBe("4:3");
  });
});

it("starts an image thread even when the last canvas run was a video grid", async () => {
  localStorage.setItem("imgimg.canvas.composer.v1", JSON.stringify({ kind: "video", count: 4 }));
  const { prompt, run } = mount({
    workflows: [...workflows, { ...workflows[0], id: "movie-video", label: "Video" }],
    thread: { active: true, status: "ready", title: "New thread", enter: vi.fn(), setFollow: vi.fn(), follow: true, submit: vi.fn(), waiting: false },
    seed: { key: 1, edit: true, prompt: "" },
  });
  fireEvent.change(prompt, { target: { value: "mountain" } });
  fireEvent.keyDown(prompt, { key: "Enter" });
  await waitFor(() => expect(run).toHaveBeenCalledOnce());
  expect(run.mock.calls[0][0]).toMatchObject({ count: 1, targets: [{ workflow: { id: "flux" } }] });
});
