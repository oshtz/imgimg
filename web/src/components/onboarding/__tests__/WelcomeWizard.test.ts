// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WelcomeWizard } from "../WelcomeWizard";
import { isOnboardingCompleted } from "../../../lib/onboarding";

const api = vi.hoisted(() => ({
  getProviderStatus: vi.fn(),
  verifyProviderCredential: vi.fn(),
  createGeneration: vi.fn(),
}));
vi.mock("../../../tauri-api", () => api);

const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  setItem: (key: string, value: string) => storage.set(key, value),
  getItem: (key: string) => storage.get(key),
});

afterEach(() => {
  cleanup();
  storage.clear();
  vi.resetAllMocks();
});

function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name }));
}

it("connects to a healthy ComfyUI instance and hands an editable draft to the board without generating", async () => {
  api.getProviderStatus.mockResolvedValue({
    comfyui: { available: true, instances: [{ healthy: true, url: "http://localhost:8188" }] },
  });
  const onComplete = vi.fn();
  render(createElement(WelcomeWizard, { onComplete }));
  click("Get Started");
  click("Check connection");
  await screen.findByText(/Connected to http:\/\/localhost:8188/);
  click("Continue");
  const prompt = screen.getByRole("textbox", { name: "First prompt" }) as HTMLTextAreaElement;
  expect(prompt.value).toBeTruthy();
  fireEvent.change(prompt, { target: { value: "  a tiny island  " } });
  click("Add a ComfyUI workflow");
  expect(onComplete).toHaveBeenCalledWith("a tiny island", true);
  expect(api.verifyProviderCredential).not.toHaveBeenCalled();
  expect(api.createGeneration).not.toHaveBeenCalled();
  expect(isOnboardingCompleted()).toBe(true);
});

it("reports a failed check and still allows an empty board", async () => {
  api.getProviderStatus.mockResolvedValue({ comfyui: { available: false, instances: [] } });
  const onComplete = vi.fn();
  render(createElement(WelcomeWizard, { onComplete }));
  click("Get Started");
  click("Check connection");
  await screen.findByText(/Start ComfyUI/);
  click("Continue");
  click("Start blank");
  expect(onComplete).toHaveBeenCalledWith(undefined, false);
});

it("keeps cloud setup optional and supports a verified key", async () => {
  api.verifyProviderCredential.mockResolvedValue({ state: "verified" });
  const onComplete = vi.fn();
  render(createElement(WelcomeWizard, { onComplete }));
  click("Get Started");
  click(/Replicate/);
  fireEvent.change(screen.getByLabelText("Replicate API key"), { target: { value: "test" } });
  click("Verify");
  await screen.findByText("Verified");
  expect(api.verifyProviderCredential).toHaveBeenCalledWith("replicate", "test");
  click("Continue");
  click("Open board");
  expect(onComplete).toHaveBeenCalledWith(expect.any(String), false);
  expect(api.getProviderStatus).not.toHaveBeenCalled();
});

it("skips the wizard without submitting a prompt or checking a provider", () => {
  const onComplete = vi.fn();
  render(createElement(WelcomeWizard, { onComplete }));
  click("Skip Setup");
  expect(onComplete).toHaveBeenCalledWith(undefined, false);
  expect(api.getProviderStatus).not.toHaveBeenCalled();
  expect(api.verifyProviderCredential).not.toHaveBeenCalled();
  expect(api.createGeneration).not.toHaveBeenCalled();
});
