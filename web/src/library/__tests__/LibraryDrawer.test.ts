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
}));

vi.mock("../../client", () => client);
vi.mock("../../tauri-api", () => api);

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

function mount() {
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
