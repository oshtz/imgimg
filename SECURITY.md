# Security Policy

## Reporting a Vulnerability

Please report security issues privately before opening a public issue. If the GitHub repository is public, use GitHub's private vulnerability reporting when available. Otherwise, contact the repository owner directly and include reproduction steps, affected versions, and the expected impact.

## Local API Key Storage

Provider API keys are stored in the native OS credential vault: Windows Credential Manager or macOS Keychain. The SQLite database stores settings and masked credential hints, not plaintext provider keys.

Existing plaintext credentials from older versions are migrated to the credential vault and removed from SQLite on first launch. Treat copied databases, backups, exported assets, and logs as private user data and review them before attaching anything to a public issue.

## Local MCP Server

The optional MCP server (Settings → Connect) lets other programs on the same computer list models, start generations and search the library. It is off by default and stays off until the user enables it.

- It binds to `127.0.0.1` only and is never reachable from the network.
- Every request must carry a random bearer token (64 hex characters, 244 random bits). The token is compared in constant time and can be replaced at any time from Settings, which immediately locks out the old one.
- Requests whose `Host` header is not the loopback address and port are refused, which defeats DNS rebinding. Requests carrying an `Origin` header are refused, so web pages cannot call it, and no CORS headers are ever sent.
- Request bodies are limited to 1 MiB and connections are capped.
- The server exposes generation and read-only library search. It does not expose provider API keys, settings, deletion, or arbitrary file access. Results reference files by path inside the app's storage directory.
- The address and token are kept in `mcp.json` in the app data directory, created with owner-only permissions (`0600`) on macOS and Linux, so the bundled command line client can find them. Treat that file like a password.

Anything holding the token can spend money on the user's provider accounts by generating. Give it only to tools you trust and turn the server off when it is not in use.

## Supported Versions

Security fixes are provided for the latest published version and on the `main` branch.
