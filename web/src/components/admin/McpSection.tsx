import { useCallback, useEffect, useState } from "react";
import { extractError } from "../../utils/extractError";
import { getMcpStatus, regenerateMcpToken, setMcpEnabled, type McpStatus } from "../../tauri-api";
import { maskToken, mcpClientConfig, parsePort } from "../../lib/mcpConnect";
import { copyToClipboard } from "../../utils/clipboard";

const outlineButton =
  "rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900";

/**
 * Settings for the local MCP server: lets other tools on this computer (an
 * agent, an editor, the imgimg CLI) generate into the library.
 */
export function McpSection() {
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [portInput, setPortInput] = useState("");
  const [portError, setPortError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getMcpStatus()
      .then((next) => {
        if (cancelled) return;
        setStatus(next);
        setPortInput(String(next.port));
      })
      .catch((error) => {
        if (!cancelled) setLoadError(extractError(error, "Could not reach the MCP server settings."));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const run = useCallback(async (action: () => Promise<McpStatus>) => {
    setBusy(true);
    setLoadError(null);
    try {
      const next = await action();
      setStatus(next);
      setPortInput(String(next.port));
    } catch (error) {
      setLoadError(extractError(error, "Could not reach the MCP server settings."));
    } finally {
      setBusy(false);
    }
  }, []);

  const toggle = (enabled: boolean) => {
    const parsed = parsePort(portInput);
    if (enabled && "error" in parsed) {
      setPortError(parsed.error);
      return;
    }
    setPortError(null);
    void run(() => setMcpEnabled(enabled, "port" in parsed ? parsed.port : undefined));
  };

  const applyPort = () => {
    if (!status) return;
    const parsed = parsePort(portInput);
    if ("error" in parsed) {
      setPortError(parsed.error);
      return;
    }
    setPortError(null);
    if (parsed.port !== status.port) void run(() => setMcpEnabled(status.enabled, parsed.port));
  };

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Connect other tools</h2>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Let an AI agent, your editor or the command line generate with imgimg, using the Model Context Protocol (MCP).
        </p>
      </div>

      {loadError && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-300">
          {loadError}
        </p>
      )}

      <div className="flex items-start justify-between gap-6 py-2">
        <div>
          <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Local MCP server</div>
          <div className="mt-0.5 max-w-md text-xs text-zinc-500 dark:text-zinc-400">
            Off by default. When on, programs on this computer that have the token below can list your models, start
            generations and search your library. It only listens on this computer and is never reachable from the network or from web pages.
          </div>
          {status && (
            <div className="mt-2 flex items-center gap-2 text-xs">
              <span className={`h-2 w-2 rounded-full ${status.running ? "bg-green-500" : status.error ? "bg-red-500" : "bg-zinc-300 dark:bg-zinc-600"}`} />
              <span className="text-zinc-600 dark:text-zinc-300">
                {status.running ? `Running at ${status.url}` : status.error ? status.error : "Not running"}
              </span>
            </div>
          )}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={status?.enabled ?? false}
          aria-label="Local MCP server"
          disabled={!status || busy}
          onClick={() => toggle(!status?.enabled)}
          className={`relative mt-1 h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${status?.enabled ? "bg-green-600" : "bg-zinc-300 dark:bg-zinc-700"}`}
        >
          <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${status?.enabled ? "left-[22px]" : "left-0.5"}`} />
        </button>
      </div>

      {status?.enabled && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
          Anything holding the token can start generations with your provider accounts, which can cost money. Share the token only with tools you trust, and turn the server off when you are not using it.
        </p>
      )}

      <div className="border-t border-zinc-200 dark:border-zinc-800" />

      <div className="flex items-start justify-between gap-6 py-2">
        <div>
          <label htmlFor="mcp-port" className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Port</label>
          <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">Change it if another program already uses this one.</div>
          {portError && <div role="alert" className="mt-1 text-xs text-red-600 dark:text-red-400">{portError}</div>}
        </div>
        <div className="flex items-center gap-2">
          <input
            id="mcp-port"
            inputMode="numeric"
            value={portInput}
            onChange={(event) => setPortInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") applyPort();
            }}
            disabled={!status || busy}
            className="w-24 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-sm text-zinc-900 outline-none focus:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
          />
          <button type="button" onClick={applyPort} disabled={!status || busy || portInput.trim() === String(status.port)} className={outlineButton}>
            Apply
          </button>
        </div>
      </div>

      {status && (
        <>
          <div className="border-t border-zinc-200 dark:border-zinc-800" />

          <div className="space-y-2 py-2">
            <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Access token</div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-lg bg-zinc-100 px-3 py-2 font-mono text-xs text-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
                {revealed ? status.token : maskToken(status.token)}
              </code>
              <button type="button" onClick={() => setRevealed((value) => !value)} className={outlineButton}>
                {revealed ? "Hide" : "Show"}
              </button>
              <button type="button" onClick={() => void copyToClipboard(status.token)} className={outlineButton}>
                Copy
              </button>
              {confirmingReset ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setConfirmingReset(false);
                      void run(regenerateMcpToken);
                    }}
                    className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    Replace token
                  </button>
                  <button type="button" onClick={() => setConfirmingReset(false)} className={outlineButton}>
                    Keep
                  </button>
                </>
              ) : (
                <button type="button" disabled={busy} onClick={() => setConfirmingReset(true)} className={outlineButton}>
                  New token…
                </button>
              )}
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              {confirmingReset
                ? "Every tool using the current token will stop working until you give it the new one."
                : "Treat this like a password. Make a new one if it may have leaked."}
            </p>
          </div>

          <div className="border-t border-zinc-200 dark:border-zinc-800" />

          <div className="space-y-2 py-2">
            <div className="flex items-center justify-between">
              <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Add to an MCP client</div>
              <button
                type="button"
                onClick={() => void copyToClipboard(mcpClientConfig(status))}
                className={outlineButton}
              >
                Copy configuration
              </button>
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Paste this into your client's MCP settings. The copied text contains the real token.
            </p>
            <pre className="overflow-x-auto rounded-lg bg-zinc-100 p-3 font-mono text-xs text-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
              {mcpClientConfig({ url: status.url, token: revealed ? status.token : maskToken(status.token) })}
            </pre>
          </div>

          <div className="border-t border-zinc-200 dark:border-zinc-800" />

          <div className="space-y-2 py-2">
            <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">Command line</div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              The <code className="font-mono">imgimg</code> command (in the <code className="font-mono">cli</code> folder of the source) finds this server by itself once it is on.
            </p>
            <pre className="overflow-x-auto rounded-lg bg-zinc-100 p-3 font-mono text-xs text-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
{`imgimg models
imgimg generate "a red bicycle, studio light" -m <model id>
imgimg library bicycle --limit 5`}
            </pre>
            <p className="break-all text-xs text-zinc-400 dark:text-zinc-500">Connection details are kept in {status.settingsPath}</p>
          </div>
        </>
      )}
    </div>
  );
}
