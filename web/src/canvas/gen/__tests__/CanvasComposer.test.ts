// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkflowSummary } from "../../../api";
import type { CanvasNode } from "../../types";
import type { RunRequest } from "../runPlan";
import type { RunOutcome } from "../useCanvasGenerate";

vi.mock("../../../client", () => ({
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
