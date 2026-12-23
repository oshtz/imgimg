// @vitest-environment jsdom
import React, { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PromptCenterpiece, type ImageInput, type PromptCenterpieceState } from "../PromptCenterpiece";
import type { EnhancerPreset } from "../../tauri-api";

const enhancer = vi.hoisted(() => ({ presets: [] as unknown[], setActive: vi.fn() }));
vi.mock("../../tauri-api", () => ({
  listEnhancerPresets: vi.fn(async () => enhancer.presets),
  setActiveEnhancerPreset: enhancer.setActive,
}));

type Props = React.ComponentProps<typeof PromptCenterpiece>;

const promptState: PromptCenterpieceState = {
  aspectRatio: "1:1",
  batchSize: 1,
  enhancePrompt: false,
  removeItemBackgrounds: false,
  imageInputs: [],
  workflowParams: {},
};

/** The prompt bar with its text and options held the way the Generate view holds them. */
function renderBar(overrides: Partial<Props> = {}) {
  const onGenerate = vi.fn();
  const current = { prompt: "", state: promptState };
  function Harness(props: Partial<Props>) {
    const [prompt, setPrompt] = useState(overrides.prompt ?? "");
    const [state, setState] = useState(overrides.state ?? promptState);
    Object.assign(current, { prompt, state });
    return React.createElement(PromptCenterpiece, {
      apiBaseUrl: "", models: [], selectedModelId: "", onSelectedModelIdChange: vi.fn(), onGenerate,
      workflowSelected: true, workflowLabel: "Workflow", showAspectRatio: false, showBatchSize: false,
      ...overrides, ...props,
      prompt, onPromptChange: setPrompt, state, onStateChange: setState,
    });
  }
  const view = render(React.createElement(Harness));
  const box = () => screen.getByRole<HTMLTextAreaElement>("textbox");
  return {
    current, onGenerate, box,
    update: (props: Partial<Props>) => view.rerender(React.createElement(Harness, props)),
    type: (value: string) => fireEvent.change(box(), { target: { value } }),
    key: (key: string, init: object = {}) => fireEvent.keyDown(box(), { key, ...init }),
    files: view.container.querySelectorAll<HTMLInputElement>('input[type="file"]'),
  };
}

const media = (name: string, mediaType: ImageInput["mediaType"] = "image"): ImageInput => ({ name, mediaType, file: null, dataUrl: `data:${name}` });
const names = (state: PromptCenterpieceState) => state.imageInputs.map((input) => input.name);
const generateButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Generate" });
const upload = (input: HTMLInputElement, ...files: [name: string, type: string][]) =>
  fireEvent.change(input, { target: { files: files.map(([name, type]) => new File(["x"], name, { type })) } });

beforeEach(() => {
  enhancer.presets = [];
  enhancer.setActive.mockReset();
  localStorage.clear();
});
afterEach(cleanup);

describe("prompt bar layout", () => {
  it("uses a flexible prompt textarea in sidebar positions", () => {
    const { box } = renderBar({ prompt: "A long prompt", promptPosition: "left" });
    expect(box().className).toContain("lg:h-full");
    expect(box().parentElement?.className).toContain("lg:self-stretch");
    expect(box().parentElement?.parentElement?.className).toContain("lg:items-stretch");
  });
});

describe("starting a generation", () => {
  it("runs on Enter or the button, but not on Shift+Enter", () => {
    const { key, onGenerate } = renderBar({ prompt: "a cat" });
    key("Enter", { shiftKey: true });
    expect(onGenerate).not.toHaveBeenCalled();
    key("Enter");
    key("Enter", { ctrlKey: true });
    fireEvent.click(generateButton());
    expect(onGenerate).toHaveBeenCalledTimes(3);
  });

  it("does not run on the Enter that confirms text in an input method", () => {
    const { key, onGenerate } = renderBar({ prompt: "ねこ" });
    key("Enter", { isComposing: true });
    expect(onGenerate).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<Props>, string]>([
    ["the prompt is empty", { prompt: "  " }, "Generate"],
    ["no workflow is chosen", { workflowSelected: false }, "Select workflow"],
    ["a needed image is missing", { supportsImageInput: true, requiresImageInput: true }, "Add image to generate"],
    ["a LoRA is on but not chosen", { supportsLora: true }, "Generate"],
    ["the prompt is being enhanced", { enhancing: true }, "Enhancing…"],
    ["the bar is disabled", { disabled: true }, "Generate"],
  ])("waits while %s", (_reason, props, label) => {
    const { key, onGenerate } = renderBar({ prompt: "a cat", ...props });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: label }).disabled).toBe(true);
    key("Enter");
    expect(onGenerate).not.toHaveBeenCalled();
  });

  it("runs without a prompt when the workflow does not need one", () => {
    const { key, onGenerate } = renderBar({ promptRequired: false });
    key("Enter");
    expect(onGenerate).toHaveBeenCalledOnce();
  });

  it("points at a missing key and a model that failed to load", () => {
    const onOpenApiKeys = vi.fn();
    const onRetryDynamicModel = vi.fn();
    renderBar({ providerAvailable: false, engine: "fal", onOpenApiKeys, dynamicModelError: "No such model", onRetryDynamicModel });
    screen.getByText(/needs a FAL/);
    fireEvent.click(screen.getByRole("button", { name: "Add API Key" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onOpenApiKeys).toHaveBeenCalledOnce();
    expect(onRetryDynamicModel).toHaveBeenCalledOnce();
  });
});

describe("prompt history", () => {
  it("steps back through past prompts and returns to the draft", () => {
    const { type, key, box } = renderBar();
    for (const prompt of ["first", "second", "second"]) { type(prompt); key("Enter"); }
    type("draft");
    key("ArrowUp");
    expect(box().value).toBe("second");
    key("ArrowUp");
    key("ArrowUp");
    expect(box().value).toBe("first");
    key("ArrowDown");
    key("ArrowDown");
    expect(box().value).toBe("draft");
    expect(JSON.parse(localStorage.getItem("imgimg:promptHistory")!)).toEqual(["first", "second"]);
  });

  it("leaves the arrow keys alone inside a prompt of several lines", () => {
    localStorage.setItem("imgimg:promptHistory", '["old"]');
    const { key, box } = renderBar({ prompt: "one\ntwo" });
    box().setSelectionRange(5, 5);
    key("ArrowUp");
    expect(box().value).toBe("one\ntwo");
  });
});

describe("shortcuts in the prompt", () => {
  const saved = (name: string, text: string) => ({ id: name, name, text, createdAt: "", updatedAt: "" });
  const model = (name: string) => ({ id: name, name, tags: [], triggerWords: [], workflowTemplate: "master" as const, previewImageUrl: "" });
  const preset = (id: string, name: string, image_count = 0) => ({ id, name, image_count, preview_url: "" });

  it("inserts a saved prompt with !", () => {
    const { type, key, current, onGenerate } = renderBar({ savedPrompts: [saved("Rain", "in the rain"), saved("Snow", "in the snow")] });
    type("a cat !");
    key("ArrowDown");
    key("Enter");
    expect(current.prompt).toBe("a cat in the snow");
    expect(onGenerate).not.toHaveBeenCalled();
  });

  it("asks for the variables of a saved prompt first", () => {
    const { type, key, current } = renderBar({ savedPrompts: [saved("Pet", "a [animal] portrait")] });
    type("!pet");
    key("Tab");
    const input = screen.getByPlaceholderText("[animal]");
    fireEvent.change(input, { target: { value: "fox" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(current.prompt).toBe("a fox portrait");
    expect(screen.queryByPlaceholderText("[animal]")).toBeNull();
  });

  it("tags one LoRA with @, and offers no second", () => {
    const { type, current } = renderBar({ enableLoraTagging: true, models: [model("Ink"), model("Clay")] });
    type("a cat @cl");
    fireEvent.mouseDown(screen.getByRole("button", { name: "@Clay" }));
    expect(current.prompt).toBe("a cat @Clay");
    type("a cat @Clay @in");
    expect(screen.queryByText("Tag a LoRA")).toBeNull();
  });

  it("picks a preset with # and says how many of its images fit", () => {
    const onPresetChange = vi.fn();
    const { type, key, current } = renderBar({ presets: [preset("p1", "Film Noir", 3)], onPresetChange, supportsImageInput: true, maxImageInputs: 2 });
    type("a cat #fi");
    screen.getByText("2/3 imgs");
    key("Enter");
    expect(current.prompt).toBe("a cat #film-noir");
    expect(onPresetChange).toHaveBeenCalledWith("p1");
  });

  it("closes a menu with Escape or by leaving the prompt", () => {
    const { type, key, box } = renderBar({ savedPrompts: [saved("Rain", "in the rain")], presets: [preset("p1", "Noir")] });
    type("!");
    screen.getByText("Insert saved prompt");
    key("Escape");
    expect(screen.queryByText("Insert saved prompt")).toBeNull();
    type("#");
    screen.getByText("Use a preset");
    fireEvent.blur(box());
    expect(screen.queryByText("Use a preset")).toBeNull();
  });
});

describe("attached media", () => {
  it("takes images up to the limit and skips other files", async () => {
    const { files, current } = renderBar({ supportsImageInput: true, maxImageInputs: 2 });
    upload(files[0]!, ["notes.txt", "text/plain"], ["a.png", "image/png"], ["b.png", "image/png"], ["c.png", "image/png"]);
    await waitFor(() => expect(names(current.state)).toEqual(["a.png", "b.png"]));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add images" }).disabled).toBe(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Remove image" })[0]!);
    expect(names(current.state)).toEqual(["b.png"]);
  });

  it("takes a dropped image", async () => {
    const { box, current } = renderBar({ supportsImageInput: true });
    fireEvent.drop(box(), { dataTransfer: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
    await waitFor(() => expect(names(current.state)).toEqual(["a.png"]));
  });

  it("drops extra images when the model takes fewer, but keeps the audio", () => {
    const state = { ...promptState, imageInputs: [media("song", "audio"), media("a"), media("b")] };
    const bar = renderBar({ state, supportsImageInput: true, supportsAudioInput: true, maxImageInputs: 2 });
    bar.update({ maxImageInputs: 1 });
    expect(names(bar.current.state).sort()).toEqual(["a", "song"]);
  });

  it("does not count audio against the image limit", async () => {
    const state = { ...promptState, imageInputs: [media("song", "audio")] };
    const { files, current } = renderBar({ state, supportsImageInput: true, supportsAudioInput: true });
    upload(files[0]!, ["a.png", "image/png"]);
    await waitFor(() => expect(names(current.state).sort()).toEqual(["a.png", "song"]));
  });

  it("removes the image asked for, not the audio attached before it", () => {
    const state = { ...promptState, imageInputs: [media("song", "audio"), media("a"), media("b")] };
    const { current } = renderBar({ state, supportsImageInput: true, supportsAudioInput: true, maxImageInputs: 2 });
    fireEvent.click(screen.getAllByRole("button", { name: "Remove image" })[0]!);
    expect(names(current.state).sort()).toEqual(["b", "song"]);
  });

  it("removes a single image and keeps the audio", () => {
    const state = { ...promptState, imageInputs: [media("a"), media("song", "audio")] };
    const { current } = renderBar({ state, supportsImageInput: true, supportsAudioInput: true });
    fireEvent.click(screen.getByRole("button", { name: "Remove media" }));
    expect(names(current.state)).toEqual(["song"]);
  });

  it("sets first and last frames beside audio, and clears both with the first", async () => {
    const state = { ...promptState, imageInputs: [media("first"), media("song", "audio")] };
    const { files, current } = renderBar({ state, supportsImageInput: true, supportsAudioInput: true, lastFrameImage: true, maxImageInputs: 2 });
    upload(files[1]!, ["last.png", "image/png"]);
    await waitFor(() => expect(names(current.state)).toEqual(["first", "last.png", "song"]));
    fireEvent.click(screen.getByRole("button", { name: "Remove last frame" }));
    expect(names(current.state)).toEqual(["first", "song"]);
    fireEvent.click(screen.getByRole("button", { name: "Remove first frame" }));
    expect(names(current.state)).toEqual(["song"]);
  });
});

describe("prompt options", () => {
  it("chooses an enhancer preset and turns enhancing on", async () => {
    const preset = (id: string, isDefault: boolean): EnhancerPreset => ({ id, name: `Preset ${id}`, isDefault, systemPrompt: "", sortOrder: 0, createdAt: "", updatedAt: "" });
    enhancer.presets = [preset("one", true), preset("two", false)];
    const { current } = renderBar({ prompt: "a cat" });
    fireEvent.click(await screen.findByRole("button", { name: "Choose enhancer preset" }));
    fireEvent.click(await screen.findByRole("button", { name: "Preset two" }));
    await waitFor(() => expect(current.state.enhancePrompt).toBe(true));
    expect(enhancer.setActive).toHaveBeenCalledWith("two");
    await waitFor(() => expect(screen.queryByText("Enhancer Preset")).toBeNull());
  });

  it("clears the prompt and offers the original back after enhancing", async () => {
    const onRevertPrompt = vi.fn();
    const { current } = renderBar({ prompt: "a very detailed cat", originalPrompt: "a cat", onRevertPrompt });
    fireEvent.click(screen.getByRole("button", { name: "Revert to original prompt" }));
    expect(onRevertPrompt).toHaveBeenCalledOnce();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Clear prompt" })); });
    expect(current.prompt).toBe("");
  });

  it("switches the LoRA off", () => {
    const onLoraEnabledChange = vi.fn();
    renderBar({ supportsLora: true, onLoraEnabledChange });
    fireEvent.click(screen.getByTitle("Disable LoRA"));
    expect(onLoraEnabledChange).toHaveBeenCalledWith(false);
  });
});
