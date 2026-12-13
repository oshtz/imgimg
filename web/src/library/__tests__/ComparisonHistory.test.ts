// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCompareGroups } from "../../client";
import { getGeneration } from "../../tauri-api";
import type { CompareGroup } from "../../api";
import type { Generation } from "../../types";
import { comparisonFrame } from "../../canvas/workspace/comparisonFrame";
import { ComparisonHistory } from "../ComparisonHistory";

vi.mock("../../client", () => ({ getCompareGroups: vi.fn() }));
vi.mock("../../tauri-api", () => ({ getGeneration: vi.fn() }));

function generation(id: string): Generation {
  return {
    id, workflowUsed: "flux", prompt: "a red lamp", modelId: "", seed: 12, status: "succeeded", jobId: null,
    createdAt: "2026-10-28", updatedAt: "", error: null,
    assets: ["preview", "image"].map((type) => ({
      id: id + type, generationId: id, type, createdAt: "", itemIndex: null, url: `/storage/${id}-${type}.png`,
    })),
  };
}

const group: CompareGroup = {
  groupId: "first", prompt: "a red lamp", createdAt: "2026-10-28",
  entries: ["left", "middle", "right"].map((id) => ({
    generationId: id, workflowId: "flux", workflowLabel: "provider/" + id, provider: "fal",
    status: id === "middle" ? "failed" : "succeeded", assets: generation(id).assets,
  })),
};

function mount() {
  const props = {
    apiBaseUrl: "", refreshKey: 0, assetUrl: (asset: { url: string }) => asset.url,
    onPlace: vi.fn(), onOpen: vi.fn(), onReusePrompt: vi.fn(),
  };
  const { rerender } = render(React.createElement(ComparisonHistory, props));
  return { ...props, refresh: () => rerender(React.createElement(ComparisonHistory, { ...props, refreshKey: 1 })) };
}

afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getCompareGroups).mockResolvedValue({ groups: [group] });
  vi.mocked(getGeneration).mockImplementation(async (id) => generation(id));
});

describe("comparison history", () => {
  it("loads group summaries and fetches the full result only on demand", async () => {
    const { onReusePrompt, onOpen } = mount();
    const left = await screen.findByRole("button", { name: "Open provider/left (succeeded)" });
    expect(screen.getByText("failed")).toBeTruthy();
    expect(left.querySelector("img")?.getAttribute("src")).toBe("/storage/left-image.thumb.jpg");
    fireEvent.click(screen.getByText("Reuse prompt"));
    expect(onReusePrompt).toHaveBeenCalledWith(group.prompt);
    expect(getGeneration).not.toHaveBeenCalled();
    fireEvent.click(left);
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(generation("left")));
  });

  it("places successful results together in order without previews or failed entries", async () => {
    const { onPlace } = mount();
    fireEvent.click(await screen.findByText("Add to canvas"));
    await waitFor(() => expect(onPlace).toHaveBeenCalledWith(
      ["left", "right"].map((id) => ({ generation: generation(id), asset: generation(id).assets[1] })),
      group.prompt,
    ));
    expect(getGeneration).toHaveBeenCalledTimes(2);
  });

  it("handles deleted results and reloads the list after a completion", async () => {
    vi.mocked(getGeneration).mockResolvedValue(null);
    const { onPlace, refresh } = mount();
    fireEvent.click(await screen.findByText("Add to canvas"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/no longer available/);
    expect(onPlace).not.toHaveBeenCalled();
    vi.mocked(getCompareGroups).mockResolvedValue({ groups: [] });
    refresh();
    await screen.findByText(/Compare models in the prompt bar/);
    expect(getCompareGroups).toHaveBeenCalledTimes(2);
  });
});

it("rebuilds a labelled frame in model order for mixed result sizes", () => {
  const items = ["left", "right"].map((id, index) => {
    const result = { ...generation(id), workflowParams: { _fal_model: id }, width: index ? 500 : 1000, height: 800 };
    return { generation: result, asset: result.assets[1]! };
  });
  const { frame, children } = comparisonFrame(items, "my prompt", [], { x: 0, y: 0, scale: 1 }, (asset) => asset.url);
  expect(frame.title).toBe("my prompt");
  expect(children.map((n) => n.caption)).toEqual(["left", "right"]);
  expect(children[0].x + children[0].width).toBeLessThan(children[1].x);
  for (const child of children) {
    expect(child.parentFrameId).toBe(frame.id);
    expect(child.x).toBeGreaterThan(frame.x);
    expect(child.y).toBeGreaterThan(frame.y);
    expect(child.x + child.width).toBeLessThan(frame.x + frame.width);
    expect(child.y + child.height).toBeLessThan(frame.y + frame.height);
  }
});
