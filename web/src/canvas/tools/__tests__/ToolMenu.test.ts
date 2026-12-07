// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvasNode } from "../../types";
import { findTool } from "../catalog";
import type { CanvasTools } from "../useCanvasTools";

vi.mock("../../../client", () => ({
  searchProviderModels: vi.fn(async () => ({ models: [], nextCursor: null })),
}));

import { ToolMenu } from "../ToolMenu";

const image: CanvasNode = { id: "n1", type: "image", src: "x", x: 0, y: 0, width: 10, height: 10, naturalWidth: 10, naturalHeight: 10, zIndex: 1 };
const video: CanvasNode = { ...image, id: "v1", type: "video" };

function fakeTools(overrides: Partial<CanvasTools> = {}): CanvasTools {
  return {
    models: { edit: null, video: null, upscale: null },
    modelSettings: { edit: null, video: null },
    setToolModel: vi.fn(),
    runnable: [],
    runTool: vi.fn(async () => ({ ok: true })),
    chains: [],
    runChain: vi.fn(async () => ({ ok: true })),
    saveChain: vi.fn(),
    deleteChain: vi.fn(),
    chainStatus: null,
    clearChainStatus: vi.fn(),
    ...overrides,
  } as unknown as CanvasTools;
}

function mount(node: CanvasNode, tools = fakeTools()) {
  const onClose = vi.fn();
  render(React.createElement(ToolMenu, { apiBaseUrl: "tauri://local", tools, node, anchorX: 100, anchorY: 100, above: false, onClose }));
  return { tools, onClose };
}

afterEach(cleanup);

describe("ToolMenu", () => {
  it("offers the image tools for an image and runs one with all its variants", async () => {
    const { tools, onClose } = mount(image);
    for (const id of ["relight", "angles", "closeups", "reframe", "animate", "upscale"]) {
      expect(screen.getByText(findTool(id)!.label)).toBeTruthy();
    }
    expect(screen.queryByText(findTool("extend")!.label)).toBeNull();

    fireEvent.click(screen.getByText(findTool("relight")!.label));
    await waitFor(() => expect(tools.runTool).toHaveBeenCalledTimes(1));
    const [tool, node, variants] = vi.mocked(tools.runTool).mock.calls[0]!;
    expect(tool.id).toBe("relight");
    expect(node.id).toBe("n1");
    expect(variants).toBeUndefined();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("runs a single chosen variant", async () => {
    const { tools } = mount(image);
    const relight = findTool("relight")!;
    fireEvent.click(screen.getByRole("button", { name: `Show ${relight.label} options` }));
    fireEvent.click(screen.getByRole("button", { name: relight.variants[1]!.label }));
    await waitFor(() => expect(tools.runTool).toHaveBeenCalledTimes(1));
    expect(vi.mocked(tools.runTool).mock.calls[0]![2]).toEqual([relight.variants[1]!.id]);
  });

  it("offers only video tools for a video", () => {
    mount(video);
    expect(screen.getByText(findTool("extend")!.label)).toBeTruthy();
    expect(screen.queryByText(findTool("relight")!.label)).toBeNull();
  });

  it("explains what is missing and opens the model settings instead of closing", async () => {
    const tools = fakeTools({
      runTool: vi.fn(async () => ({ ok: false, error: "Choose an edit model first.", needs: "edit" })) as unknown as CanvasTools["runTool"],
    });
    const { onClose } = mount(image, tools);
    fireEvent.click(screen.getByText(findTool("relight")!.label));
    expect(await screen.findByText("Choose an edit model first.")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("builds and saves a chain", async () => {
    const { tools } = mount(image);
    fireEvent.click(screen.getByText("+ New chain"));
    fireEvent.change(screen.getByLabelText("Chain name"), { target: { value: "Night ad" } });
    const relight = findTool("relight")!;
    fireEvent.click(screen.getByRole("button", { name: relight.variants[0]!.label }));
    fireEvent.click(screen.getByText(findTool("animate")!.label));
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    await waitFor(() => expect(tools.saveChain).toHaveBeenCalledTimes(1));
    const [saved] = vi.mocked(tools.saveChain).mock.calls[0]! as unknown as [{ name: string; steps: Array<{ toolId: string; variantId: string }> }];
    expect(saved.name).toBe("Night ad");
    expect(saved.steps.map((step) => step.toolId)).toEqual(["relight", "animate"]);
    expect(saved.steps[0]!.variantId).toBe(relight.variants[0]!.id);
    // Tools were queued into the chain, not run.
    expect(tools.runTool).not.toHaveBeenCalled();
  });

  it("lists saved chains and runs or deletes them", async () => {
    const chain = { id: "c1", name: "Night ad", steps: [{ toolId: "relight", variantId: findTool("relight")!.variants[0]!.id }] };
    const { tools } = mount(image, fakeTools({ chains: [chain] } as unknown as Partial<CanvasTools>));
    fireEvent.click(screen.getByRole("button", { name: "Run Night ad" }));
    await waitFor(() => expect(tools.runChain).toHaveBeenCalledTimes(1));
    cleanup();

    const second = mount(image, fakeTools({ chains: [chain] } as unknown as Partial<CanvasTools>));
    fireEvent.click(screen.getByRole("button", { name: "Delete Night ad" }));
    expect(second.tools.deleteChain).toHaveBeenCalledWith("c1");
  });
});
