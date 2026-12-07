// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpStatus } from "../../tauri-api";

const TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const off: McpStatus = {
  enabled: false,
  running: false,
  port: 47821,
  url: "http://127.0.0.1:47821/mcp",
  token: TOKEN,
  settingsPath: "/data/mcp.json",
  error: null,
};
const on: McpStatus = { ...off, enabled: true, running: true };

const api = vi.hoisted(() => ({
  getMcpStatus: vi.fn(),
  setMcpEnabled: vi.fn(),
  regenerateMcpToken: vi.fn(),
}));
const clipboard = vi.hoisted(() => ({ copyToClipboard: vi.fn(async (_text: string) => true) }));

vi.mock("../../tauri-api", () => api);
vi.mock("../../utils/clipboard", () => clipboard);

import { McpSection } from "../admin/McpSection";

beforeEach(() => {
  vi.clearAllMocks();
  api.getMcpStatus.mockResolvedValue(off);
  api.setMcpEnabled.mockResolvedValue(on);
  api.regenerateMcpToken.mockResolvedValue({ ...on, token: "f".repeat(64) });
});

afterEach(cleanup);

async function mount() {
  render(React.createElement(McpSection));
  await screen.findByText("Not running");
  return screen.getByRole("switch", { name: /local mcp server/i });
}

describe("McpSection", () => {
  it("starts off, with the token hidden", async () => {
    const toggle = await mount();
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).not.toContain(TOKEN);
    expect(document.body.textContent).toContain("0123");
  });

  it("turns the server on with the chosen port and warns about cost", async () => {
    const toggle = await mount();
    fireEvent.click(toggle);
    await screen.findByText(/Running at http:\/\/127\.0\.0\.1:47821\/mcp/);
    expect(api.setMcpEnabled).toHaveBeenCalledWith(true, 47821);
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(/can cost money/)).toBeTruthy();
  });

  it("refuses an invalid port without calling the backend", async () => {
    const toggle = await mount();
    fireEvent.change(screen.getByLabelText("Port"), { target: { value: "80" } });
    fireEvent.click(toggle);
    expect(screen.getByRole("alert").textContent).toMatch(/between 1024 and 65535/);
    expect(api.setMcpEnabled).not.toHaveBeenCalled();
  });

  it("applies a changed port", async () => {
    await mount();
    api.setMcpEnabled.mockResolvedValue({ ...off, port: 50000, url: "http://127.0.0.1:50000/mcp" });
    fireEvent.change(screen.getByLabelText("Port"), { target: { value: "50000" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(api.setMcpEnabled).toHaveBeenCalledWith(false, 50000));
  });

  it("reveals and copies the token, and copies a configuration with the real token", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(document.body.textContent).toContain(TOKEN);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(clipboard.copyToClipboard).toHaveBeenCalledWith(TOKEN);
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy configuration" }));
    const copied = JSON.parse(clipboard.copyToClipboard.mock.calls[1]![0]);
    expect(copied.mcpServers.imgimg.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("asks before replacing the token", async () => {
    await mount();
    fireEvent.click(screen.getByRole("button", { name: /new token/i }));
    expect(api.regenerateMcpToken).not.toHaveBeenCalled();
    expect(screen.getByText(/will stop working/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Keep" }));
    expect(api.regenerateMcpToken).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /new token/i }));
    fireEvent.click(screen.getByRole("button", { name: "Replace token" }));
    await waitFor(() => expect(api.regenerateMcpToken).toHaveBeenCalledTimes(1));
  });

  it("shows why the server could not start, and load failures", async () => {
    api.getMcpStatus.mockResolvedValue({ ...off, enabled: true, error: "Port 47821 is in use by another program. Choose a different port." });
    render(React.createElement(McpSection));
    await screen.findByText(/in use by another program/);
    cleanup();

    api.getMcpStatus.mockRejectedValue(new Error("backend unavailable"));
    render(React.createElement(McpSection));
    expect((await screen.findByRole("alert")).textContent).toContain("backend unavailable");
  });
});
