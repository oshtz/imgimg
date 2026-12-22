// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listEnhancerPresets: vi.fn(),
  deleteEnhancerPreset: vi.fn(),
  listWorkflows: vi.fn(),
  getWorkflowTemplate: vi.fn(),
}));
vi.mock("../../../tauri-api", () => api);
vi.mock("../../../client", () => ({
  getAdminSettings: vi.fn().mockResolvedValue({ promptEnhancerModel: "", promptEnhancerModelEffective: "m" }),
  putAdminSettings: vi.fn(),
}));
vi.mock("@monaco-editor/react", () => ({ default: () => null }));

import { PromptEnhancerSection } from "../PromptEnhancerSection";
import { WorkflowsSection } from "../WorkflowsSection";

// Under Tauri window.confirm returns a promise, which is always truthy.
beforeEach(() => {
  vi.clearAllMocks();
  window.confirm = vi.fn(() => Promise.resolve(false)) as unknown as typeof window.confirm;
});
afterEach(() => {
  expect(window.confirm).not.toHaveBeenCalled();
  cleanup();
});

describe("deleting an enhancer preset", () => {
  it("waits for the dialog", async () => {
    api.listEnhancerPresets.mockResolvedValue([
      { id: "p1", name: "Moody", systemPrompt: "x", sortOrder: 1, isActive: false },
    ]);
    api.deleteEnhancerPreset.mockResolvedValue(undefined);
    render(createElement(PromptEnhancerSection, { apiBaseUrl: "http://x" as never }));

    fireEvent.click(await screen.findByTitle("Delete preset"));
    expect(api.deleteEnhancerPreset).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Cancel", { selector: "button" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.deleteEnhancerPreset).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTitle("Delete preset"));
    fireEvent.click(screen.getByText("Delete", { selector: "button" }));
    await waitFor(() => expect(api.deleteEnhancerPreset).toHaveBeenCalledWith("p1"));
  });
});

describe("leaving a workflow with unsaved changes", () => {
  it("keeps the edits unless the user discards them", async () => {
    api.listWorkflows.mockResolvedValue([
      { id: "one", label: "One" },
      { id: "two", label: "Two" },
    ]);
    api.getWorkflowTemplate.mockImplementation(async (id: string) => ({ id, label: id === "one" ? "One" : "Two", prompt: {} }));
    render(createElement(WorkflowsSection, { apiBaseUrl: "http://x" as never }));

    fireEvent.click(await screen.findByText("One"));
    const label = await screen.findByDisplayValue("One");
    fireEvent.change(label, { target: { value: "Edited" } });

    fireEvent.click(screen.getByText("Two"));
    fireEvent.click(screen.getByText("Keep editing"));
    expect(screen.getByDisplayValue("Edited")).toBeTruthy();
    expect(api.getWorkflowTemplate).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText("Two"));
    fireEvent.click(screen.getByText("Discard"));
    expect(await screen.findByDisplayValue("Two")).toBeTruthy();
  });
});
