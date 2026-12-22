// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({ calls: [] as [string, unknown][], replies: {} as Record<string, unknown> }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string, args?: unknown) => {
    backend.calls.push([command, args]);
    return backend.replies[command] ?? [];
  }),
  convertFileSrc: (path: string) => path,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ isMaximized: async () => false, onResized: async () => () => {} }),
}));

import App from "../App";

const workflow = {
  id: "comfy-portrait", label: "Portrait", engine: "comfyui", enabled: true, bundled: false,
  meta: { outputMode: "single_image", supportsLora: false, ui: { aspectRatio: true, batchSize: true } }, template: {},
};

beforeEach(() => {
  backend.calls.length = 0;
  backend.replies = {
    list_workflows: [workflow],
    get_workflow_organization: { folders: [], items: [] },
    list_generations: [],
    get_provider_status: Object.fromEntries(
      ["comfyui", "openrouter", "replicate", "fal", "kie"].map((id) => [id, { available: true, state: "verified" }]),
    ),
    get_storage_base_path: "/data/storage",
    create_generation: { id: "g1", jobId: "j1", status: "queued", workflowUsed: "comfy-portrait", assets: [] },
  };
  localStorage.clear();
  Object.assign(window, { __TAURI_INTERNALS__: {} });
  localStorage.setItem("imgimg.onboarding.completed", "true");
  Element.prototype.scrollIntoView = () => {};
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as never;
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
});
afterEach(cleanup);

describe("App", () => {
  it("opens a workflow from the dashboard and generates with it", async () => {
    render(createElement(App));
    const main = document.getElementById("main-content")!;
    fireEvent.click(await within(main).findByText("Portrait"));

    const prompt = await within(main).findByRole("textbox");
    fireEvent.change(prompt, { target: { value: "a red bicycle" } });
    fireEvent.click(within(main).getByRole("button", { name: /^generate/i }));
    await waitFor(() => expect(backend.calls.map(([command]) => command)).toContain("create_generation"));
    const [, args] = backend.calls.find(([command]) => command === "create_generation")!;
    expect(JSON.stringify(args)).toContain("a red bicycle");
  });

  it("no longer offers the views the canvas replaced", async () => {
    render(createElement(App));
    const more = await screen.findByText("More views");
    if (more.closest("button")!.getAttribute("aria-expanded") !== "true") fireEvent.click(more);
    const views = document.getElementById("sidebar-more-views")!;
    expect(within(views).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Gallery", "Audio Desk", "Prompts",
    ]);
  });
});
