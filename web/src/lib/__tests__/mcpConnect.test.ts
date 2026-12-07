import { describe, expect, it } from "vitest";
import { maskToken, mcpClientConfig, parsePort } from "../mcpConnect";

describe("mcpConnect", () => {
  it("builds a client configuration snippet", () => {
    const parsed = JSON.parse(mcpClientConfig({ url: "http://127.0.0.1:47821/mcp", token: "abc" }));
    expect(parsed).toEqual({
      mcpServers: { imgimg: { type: "http", url: "http://127.0.0.1:47821/mcp", headers: { Authorization: "Bearer abc" } } },
    });
  });

  it("masks tokens", () => {
    expect(maskToken("0123456789abcdef")).toBe("0123••••••••••••cdef");
    expect(maskToken("short")).toBe("•••••");
    expect(maskToken("")).toBe("");
    expect(maskToken("0123456789abcdef")).not.toContain("456789ab");
  });

  it("parses ports", () => {
    expect(parsePort(" 47821 ")).toEqual({ port: 47821 });
    expect(parsePort("1024")).toEqual({ port: 1024 });
    expect(parsePort("65535")).toEqual({ port: 65535 });
    expect(parsePort("80")).toEqual({ error: "Choose a port between 1024 and 65535." });
    expect(parsePort("65536")).toEqual({ error: "Choose a port between 1024 and 65535." });
    expect(parsePort("")).toEqual({ error: "Enter a port number." });
    expect(parsePort("12a")).toEqual({ error: "Enter a port number." });
    expect(parsePort("-5")).toEqual({ error: "Enter a port number." });
    expect(parsePort("1e4")).toEqual({ error: "Enter a port number." });
  });
});
