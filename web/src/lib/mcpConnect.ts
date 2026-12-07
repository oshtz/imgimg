/** Helpers for the "Connect other tools" settings screen. */

export type McpConnection = { url: string; token: string };

/** The snippet most MCP clients accept for an HTTP server with a bearer token. */
export function mcpClientConfig(connection: McpConnection): string {
  return JSON.stringify(
    {
      mcpServers: {
        imgimg: {
          type: "http",
          url: connection.url,
          headers: { Authorization: `Bearer ${connection.token}` },
        },
      },
    },
    null,
    2,
  );
}

/** Show only the ends of a secret. */
export function maskToken(token: string): string {
  if (token.length <= 8) return "•".repeat(token.length);
  return `${token.slice(0, 4)}${"•".repeat(12)}${token.slice(-4)}`;
}

/** Parse the port field: a whole number a normal user may bind, or an error. */
export function parsePort(input: string): { port: number } | { error: string } {
  const trimmed = input.trim();
  if (!/^\d{1,5}$/.test(trimmed)) return { error: "Enter a port number." };
  const port = Number(trimmed);
  if (port < 1024 || port > 65535) return { error: "Choose a port between 1024 and 65535." };
  return { port };
}
