// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Generation } from "../../types";

const client = vi.hoisted(() => ({ getGallery: vi.fn() }));
const api = vi.hoisted(() => ({
  isTauri: () => false,
  listLibraryTags: vi.fn(),
  listCollections: vi.fn(),
  getSpendSummary: vi.fn(),
  setGenerationFavorite: vi.fn(),
  setGenerationTags: vi.fn(),
  setCollectionMembership: vi.fn(),
  createCollection: vi.fn(),
  setModelPrice: vi.fn(),
  listModelPrices: vi.fn(),
  listGenerationChildren: vi.fn(),
  getGeneration: vi.fn(),
  listPipelines: vi.fn(),
  savePipeline: vi.fn(),
  deletePipeline: vi.fn(),
}));

vi.mock("../../client", () => client);
vi.mock("../../tauri-api", () => api);

import { addIterateTurn, createIterateThread } from "../../iterate/iterateState";
import { branchSteps } from "../Pipelines";
import { LibraryDrawer } from "../LibraryDrawer";

function generation(id: string, prompt: string, overrides: Partial<Generation> = {}): Generation {
  return {
    id,
    jobId: null,
    modelId: "",
    prompt,
    seed: 7,
    workflowUsed: "flux",
    status: "succeeded",
    createdAt: "2026-12-01T10:00:00Z",
    updatedAt: "2026-12-01T10:00:05Z",
    error: null,
    assets: [{ id: `${id}-a`, generationId: id, type: "image", url: `/storage/${id}_out.png`, itemIndex: null, createdAt: "2026-12-01T10:00:05Z", isActive: true }],
    favorite: false,
    tags: [],
    collectionIds: [],
    ...overrides,
  } as Generation;
}

const items = [generation("g1", "a red bicycle", { tags: ["bikes"] }), generation("g2", "a blue kettle", { favorite: true })];

beforeEach(() => {
  vi.clearAllMocks();
  client.getGallery.mockResolvedValue({ items, nextCursor: null });
  api.listLibraryTags.mockResolvedValue([{ tag: "bikes", count: 1 }]);
  api.listCollections.mockResolvedValue([]);
  api.getSpendSummary.mockResolvedValue({ todayUsd: 0, last7DaysUsd: 0, last30DaysUsd: 0, allTimeUsd: 0, estimatedUsd: 0, unpricedRuns: 2, byModel: [] });
  api.setGenerationFavorite.mockResolvedValue(undefined);
  api.listModelPrices.mockResolvedValue([]);
  api.listGenerationChildren.mockResolvedValue([]);
  api.getGeneration.mockResolvedValue(null);
});

afterEach(cleanup);

function mount(props: Partial<React.ComponentProps<typeof LibraryDrawer>> = {}) {
  const onPlace = vi.fn();
  const onReusePrompt = vi.fn();
  const onClose = vi.fn();
  render(
    React.createElement(LibraryDrawer, {
      apiBaseUrl: "tauri://local",
      assetUrl: (asset) => `asset://${asset.url}`,
      workflows: [{ id: "flux", label: "Flux", outputMode: "single_image", ui: { aspectRatio: true, batchSize: false } }],
      onPlace,
      onReusePrompt,
      onClose,
      ...props,
    }),
  );
  return { onPlace, onReusePrompt, onClose };
}

describe("LibraryDrawer", () => {
  it("lists what is in the library and adds an item to the canvas on click", async () => {
    const { onPlace } = mount();
    const add = await screen.findByRole("button", { name: "Add to canvas: a red bicycle" });
    expect(screen.getByRole("button", { name: "Add to canvas: a blue kettle" })).toBeTruthy();
    fireEvent.click(add);
    expect(onPlace).toHaveBeenCalledTimes(1);
    const placed = onPlace.mock.calls[0]![0] as { generation: Generation };
    expect(placed.generation.id).toBe("g1");
  });

  it("searches after a pause in typing", async () => {
    mount();
    await screen.findByRole("button", { name: "Add to canvas: a red bicycle" });
    fireEvent.change(screen.getByLabelText("Search the library"), { target: { value: "kettle" } });
    await waitFor(() => {
      const last = client.getGallery.mock.calls.at(-1)![1] as Record<string, unknown>;
      expect(JSON.stringify(last)).toContain("kettle");
    });
  });

  it("toggles a favourite", async () => {
    mount();
    await screen.findByRole("button", { name: "Add to canvas: a red bicycle" });
    // g2 starts as a favourite, g1 does not.
    fireEvent.click(screen.getByRole("button", { name: "Remove from favourites" }));
    await waitFor(() => expect(api.setGenerationFavorite).toHaveBeenCalledWith("g2", false));
    fireEvent.click(screen.getAllByRole("button", { name: "Add to favourites" })[0]!);
    await waitFor(() => expect(api.setGenerationFavorite).toHaveBeenCalledWith("g1", true));
    // The star updates without waiting for a reload.
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Remove from favourites" }).length).toBeGreaterThan(0));
  });

  it("shows the recipe behind an item and reuses its prompt", async () => {
    const { onReusePrompt } = mount();
    fireEvent.click(await screen.findByRole("button", { name: "Details: a red bicycle" }));
    expect(await screen.findByText("What made this")).toBeTruthy();
    expect(document.body.textContent).toContain("Flux");
    fireEvent.click(screen.getByRole("button", { name: /reuse prompt/i }));
    expect(onReusePrompt).toHaveBeenCalledWith("a red bicycle");
  });

  it("opens a board item outside the gallery page and branches from the original inputs", async () => {
    const source = generation("old", "the first photo", { workflowParams: { _reference_count: 2 } });
    const child = generation("child", "the second photo", { parentGenerationId: "old" });
    api.getGeneration.mockResolvedValue(source);
    api.listGenerationChildren.mockImplementation(async (id) => id === source.id ? [child] : []);
    const onReplay = vi.fn().mockResolvedValue(undefined);
    const onEdit = vi.fn();
    const workflow = { id: "flux", label: "Flux", outputMode: "single_image", ui: { aspectRatio: true, batchSize: false } } as const;
    mount({ openHistory: { id: source.id }, runnable: [workflow], onReplay, onEdit });
    expect(await screen.findByText(/2 original references/)).toBeTruthy();
    expect(onReplay).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Rerun original" }));
    await screen.findByText("Queued on the canvas.");
    expect(onReplay).toHaveBeenCalledWith(source, workflow, source.prompt, 7);
    fireEvent.change(screen.getByLabelText("Recipe prompt"), { target: { value: "night" } });
    fireEvent.change(screen.getByLabelText("Seed"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Create branch" }));
    await screen.findByText("Queued on the canvas.");
    expect(onReplay).toHaveBeenLastCalledWith(source, workflow, "night", 0);
    fireEvent.click(screen.getByRole("button", { name: "Open branch: the second photo" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit this result" }));
    expect(onEdit).toHaveBeenCalledWith({ generation: child, asset: child.assets[0] });
    fireEvent.click(await screen.findByRole("button", { name: /Source.*the first photo/ }));
    expect((screen.getByLabelText("Recipe prompt") as HTMLTextAreaElement).value).toBe(source.prompt);
  });

  it("never substitutes a different workflow for an unavailable recipe", async () => {
    const onReplay = vi.fn();
    mount({ runnable: [], onReplay });
    fireEvent.click(await screen.findByRole("button", { name: "Details: a red bicycle" }));
    expect(screen.getByText(/workflow or provider is unavailable/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Rerun original" }));
    expect(onReplay).not.toHaveBeenCalled();
  });

  it("says when the library is empty or could not load, and closes", async () => {
    client.getGallery.mockResolvedValue({ items: [], nextCursor: null });
    const first = mount();
    await waitFor(() => expect(client.getGallery).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole("button", { name: /Add to canvas/ })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Close library" }));
    expect(first.onClose).toHaveBeenCalled();
    cleanup();

    client.getGallery.mockRejectedValue(new Error("database is locked"));
    mount();
    expect(await screen.findByText(/database is locked|Could not load the library/)).toBeTruthy();
  });
});

describe("saved image workflows", () => {
  const workflow = { id: "flux", label: "Flux", outputMode: "single_image", ui: { aspectRatio: true, batchSize: false } } as const;
  const step = { seed: 0, workflowId: "flux", modelKey: "fixture/edit", referenceCount: 1 };
  const saved = {
    id: "pair", name: "Studio",
    steps: [{ ...step, prompt: "[COLOR] bicycle" }, { ...step, prompt: "[COLOR] wheels" }],
  };
  const original = generation("base", "red bicycle", { imageInputUrl: "data:source" });
  const edit = generation("edit", "red wheels", { imageInputUrl: "data:bicycle", parentGenerationId: original.id });
  const replay = generation("new", "blue wheels", { imageInputUrl: edit.imageInputUrl, parentGenerationId: edit.id });

  it("captures only input ancestors, collapsing a repeated edit and stopping at imports", async () => {
    api.getGeneration.mockImplementation(async (id) => id === "edit" ? edit : { ...original, parentGenerationId: null });
    expect((await branchSteps(replay)).map((row) => row.generationId)).toEqual(["base", "new"]);
    api.getGeneration.mockResolvedValue({ ...original, workflowUsed: "import" });
    expect((await branchSteps(edit)).map((row) => row.generationId)).toEqual(["edit"]);
    api.getGeneration.mockResolvedValue(edit);
    await expect(branchSteps(edit)).rejects.toThrow(/circular/);
  });

  it("saves ordered prompts, fills a shared input literally and runs only on explicit request", async () => {
    const onRun = vi.fn();
    api.getGeneration.mockImplementation(async (id) => id === edit.id ? edit : original);
    api.savePipeline.mockResolvedValue(saved);
    api.listPipelines.mockResolvedValue([saved]);
    mount({ openHistory: { id: edit.id }, pipelines: { onRun, running: false, selectedImageId: "pic", runnable: [workflow] } });
    fireEvent.click(await screen.findByText("Save as workflow"));
    fireEvent.change(await screen.findByLabelText("Workflow name"), { target: { value: " Studio " } });
    fireEvent.change(screen.getByLabelText("Start at"), { target: { value: "1" } });
    expect((screen.getByLabelText("Step 1 prompt") as HTMLTextAreaElement).value).toBe("red wheels");
    fireEvent.change(screen.getByLabelText("Start at"), { target: { value: "0" } });
    for (const [i, item] of saved.steps.entries()) {
      fireEvent.change(screen.getByLabelText(`Step ${i + 1} prompt`), { target: { value: item.prompt } });
    }
    fireEvent.click(screen.getByText("Save workflow"));
    const run = await screen.findByRole("button", { name: "Run 2 steps" }) as HTMLButtonElement;
    expect(api.savePipeline).toHaveBeenCalledWith("Studio", [
      { generationId: "base", prompt: "[COLOR] bicycle" }, { generationId: "edit", prompt: "[COLOR] wheels" },
    ]);
    expect(run.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("COLOR"), { target: { value: "$& green" } });
    fireEvent.click(screen.getByLabelText(/Use selected image/));
    expect(onRun).not.toHaveBeenCalled();
    fireEvent.click(run);
    expect(onRun).toHaveBeenCalledWith({
      ...saved, steps: [{ ...step, prompt: "$& green bicycle" }, { ...step, prompt: "$& green wheels" }],
    }, true);
  });

  it("blocks unavailable models and confirms removal without deleting generated images", async () => {
    api.listPipelines.mockResolvedValue([saved]);
    mount({ pipelines: { onRun: vi.fn(), running: false, runnable: [] } });
    fireEvent.click(screen.getByRole("tab", { name: "Workflows" }));
    fireEvent.click(await screen.findByText("Studio"));
    expect(screen.getByText(/flux is unavailable/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Remove workflow"));
    expect(api.deletePipeline).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Delete workflow"));
    await screen.findByText(/Open History/);
    expect(api.deletePipeline).toHaveBeenCalledWith("pair");
  });
});

it("continues an older thread from the latest successful turn without resubmitting", async () => {
  const onContinue = vi.fn().mockResolvedValue(undefined);
  const initial = addIterateTurn(createIterateThread("lake"), { prompt: "lake", generationId: "old", workflowId: "flux" });
  const saved = addIterateTurn(initial, { prompt: "sunrise", generationId: "recent", workflowId: "flux" });
  const older = generation("old", "lake");
  api.getGeneration.mockResolvedValue(older);
  mount({ threadControls: {
    onContinue, history: [generation("recent", "sunrise", { status: "failed" })],
    store: { threads: [saved], activeThreadId: saved.id, status: "ready", setThreads: vi.fn(), setActiveThreadId: vi.fn() },
  } });
  fireEvent.click(screen.getByText("Threads"));
  fireEvent.click(await screen.findByText("Continue from latest image"));
  expect(api.getGeneration).toHaveBeenCalledWith("old");
  expect(onContinue).toHaveBeenCalledWith(saved, { generation: older, asset: older.assets[0] });
});
