// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Asset, Generation } from "../../types";
import type { GenerationEventEnvelope } from "../../useGenerationEvents";

const client = vi.hoisted(() => ({
  getAdminGenerations: vi.fn(), getAssetVersions: vi.fn(), deleteGeneration: vi.fn(),
  cancelGeneration: vi.fn(), retryGeneration: vi.fn(), setActiveAssetVersion: vi.fn(),
}));
const events = vi.hoisted(() => ({ send: (_: unknown) => {} }));
vi.mock("../../client", () => client);
vi.mock("../../useGenerationEvents", () => ({
  useGenerationEvents: ({ onEvent }: { onEvent: (event: unknown) => void }) => { events.send = onEvent; },
}));
vi.mock("../../lib/onboarding", () => ({ isFirstGenCompleted: () => true, setFirstGenCompleted: vi.fn() }));

import { useGenerationHistory } from "../useGenerationHistory";

const API = "http://x" as never;
const generation = (id: string, over: Partial<Generation> = {}): Generation => ({
  id, jobId: `job-${id}`, modelId: "", prompt: id, seed: 0, workflowUsed: "w", status: "queued",
  createdAt: "2026-01-01", updatedAt: "2026-01-01", error: null, assets: [], ...over,
});
const asset = (over: Partial<Asset> = {}): Asset => ({
  id: "a1", generationId: "g1", type: "item", url: "/a.png", itemIndex: 0, createdAt: "2026-01-01", ...over,
});
const send = (event: GenerationEventEnvelope) => act(() => events.send(event));

async function start(generations: Generation[]) {
  client.getAdminGenerations.mockResolvedValue({ generations });
  const loaded = vi.fn();
  const hook = renderHook(() => useGenerationHistory(API, loaded));
  await waitFor(() => expect(loaded).toHaveBeenCalledOnce());
  return hook.result;
}

beforeEach(() => {
  vi.resetAllMocks();
  client.getAssetVersions.mockResolvedValue([]);
});
afterEach(cleanup);

describe("useGenerationHistory", () => {
  it("follows job and result events", async () => {
    const result = await start([generation("g1")]);
    send({ type: "job", data: { jobId: "job-g1", generationId: "g1", state: "running" } } as GenerationEventEnvelope);
    expect(result.current.history[0]!.status).toBe("running");
    send({ type: "generation", data: { generationId: "g1", status: "succeeded", assets: [asset()] } } as GenerationEventEnvelope);
    expect(result.current.history[0]).toMatchObject({ status: "succeeded", assets: [{ id: "a1" }] });
  });

  it("releases only the slots an event filled", async () => {
    const result = await start([generation("g1")]);
    act(() => {
      result.current.setFillingSlots(new Set(["g1:0", "g1:1"]));
      result.current.setRembgProcessing(new Set(["g1:0", "g1:1"]));
    });
    send({ type: "generation", data: { generationId: "g1", status: "running", assets: [asset({ type: "rembg" })] } } as GenerationEventEnvelope);
    expect([...result.current.fillingSlots]).toEqual(["g1:1"]);
    expect([...result.current.rembgProcessing]).toEqual(["g1:1"]);
  });

  it("closes the detail panel when its generation is deleted", async () => {
    const result = await start([generation("g1"), generation("g2")]);
    act(() => result.current.openAsset(generation("g1"), asset()));
    expect(result.current.detail).toEqual({ generationId: "g1", assetKey: "item:0" });
    client.deleteGeneration.mockResolvedValue(undefined);
    await act(() => result.current.onDelete("g1"));
    expect(result.current.history.map((g) => g.id)).toEqual(["g2"]);
    expect(result.current.detail).toBeNull();
    expect(result.current.activeGenerationId).toBeNull();
  });

  it("opens the new generation a retry created", async () => {
    const result = await start([generation("g1", { status: "failed" })]);
    client.retryGeneration.mockResolvedValue({ generation: generation("g2"), queuePosition: 1 });
    await act(() => result.current.onRetryGeneration("g1"));
    expect(result.current.history.map((g) => g.id)).toEqual(["g2", "g1"]);
    expect(result.current.detail?.generationId).toBe("g2");
  });

  it("reports a failed delete and keeps the generation", async () => {
    const result = await start([generation("g1")]);
    client.deleteGeneration.mockRejectedValue(new Error("locked"));
    await act(() => result.current.onDelete("g1"));
    expect(result.current.error).toContain("locked");
    expect(result.current.history).toHaveLength(1);
    expect(result.current.loading).toBe(false);
  });
});
