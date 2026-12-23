#!/usr/bin/env node
// imgimg command line client. Talks to the app's local MCP server, which must
// be turned on in imgimg under Settings. No dependencies.

import { readFileSync, realpathSync } from "node:fs";
import http from "node:http";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { fileURLToPath } from "node:url";

const APP_ID = "com.imgimg.desktop";
const DEFAULT_TIMEOUT_SECONDS = 300;
const POLL_SECONDS = 20;

export const USAGE = `imgimg — generate with the imgimg desktop app from the command line

Usage:
  imgimg models                       List the models you can generate with
  imgimg generate <prompt> -m <id>    Generate and print the saved file paths
  imgimg status <generation id>       Show a generation's status and files
  imgimg library [words]              Search your library, newest first
  imgimg mcp-config                   Print settings for connecting an MCP client

Options for generate:
  -m, --model <id>          Model id from "imgimg models" (required)
      --provider-model <n>  Provider model name, for models that let you pick one
  -r, --ratio <w:h>         Aspect ratio, e.g. 16:9
  -n, --count <1-4>         How many results (default 1)
      --from <id>           Use the image of an earlier generation as the input
      --no-wait             Return the generation id at once
      --timeout <seconds>   How long to wait (default ${DEFAULT_TIMEOUT_SECONDS})

Options for library:
      --tag <tag>           Only items with this tag
      --favorites           Only favourites
      --limit <1-50>        How many (default 10)

Everywhere:
      --json                Print the raw result as JSON
  -h, --help                Show this help

The app must be running with "Local MCP server" turned on in Settings.
Generating uses your own provider accounts and may cost money.`;

const FLAGS = {
  "-m": "model",
  "--model": "model",
  "--provider-model": "providerModel",
  "-r": "ratio",
  "--ratio": "ratio",
  "-n": "count",
  "--count": "count",
  "--from": "from",
  "--timeout": "timeout",
  "--tag": "tag",
  "--limit": "limit",
};
const SWITCHES = {
  "--no-wait": "noWait",
  "--favorites": "favorites",
  "--favourites": "favorites",
  "--json": "json",
  "-h": "help",
  "--help": "help",
};

export class UsageError extends Error {}

/** Split argv into a command, positional words and options. */
export function parseArgs(argv) {
  const options = {};
  const positional = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--") {
      positional.push(...argv.slice(index + 1));
      break;
    }
    const [name, inline] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    if (name in SWITCHES) {
      if (inline !== undefined) throw new UsageError(`${name} does not take a value`);
      options[SWITCHES[name]] = true;
    } else if (name in FLAGS) {
      const value = inline ?? argv[++index];
      if (value === undefined || value === "") throw new UsageError(`${name} needs a value`);
      options[FLAGS[name]] = value;
    } else if (arg.startsWith("-") && arg.length > 1 && Number.isNaN(Number(arg))) {
      throw new UsageError(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  const [command, ...rest] = positional;
  return { command, positional: rest, options };
}

function wholeNumber(value, name, min, max) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new UsageError(`${name} must be a whole number from ${min} to ${max}`);
  }
  return number;
}

/** Turn a parsed command line into the tool call it stands for. */
export function planCommand({ command, positional, options }) {
  switch (command) {
    case "models":
      return { tool: "list_models", args: {} };
    case "generate": {
      const prompt = positional.join(" ").trim();
      if (!prompt) throw new UsageError("Give a prompt: imgimg generate \"a red bicycle\" -m <model id>");
      if (!options.model) throw new UsageError("Choose a model with -m <id>. Run \"imgimg models\" to see the ids.");
      const args = { prompt, workflow_id: options.model };
      if (options.providerModel) args.model = options.providerModel;
      if (options.ratio) {
        if (!/^\d{1,2}:\d{1,2}$/.test(options.ratio)) throw new UsageError("--ratio must look like 16:9");
        args.aspect_ratio = options.ratio;
      }
      if (options.count !== undefined) args.count = wholeNumber(options.count, "--count", 1, 4);
      if (options.from) args.reference_generation_id = options.from;
      const timeout = options.timeout === undefined ? DEFAULT_TIMEOUT_SECONDS : wholeNumber(options.timeout, "--timeout", 1, 3600);
      return { tool: "generate", args, wait: options.noWait ? 0 : timeout };
    }
    case "status": {
      if (positional.length !== 1) throw new UsageError("Usage: imgimg status <generation id>");
      return { tool: "get_generation", args: { id: positional[0] } };
    }
    case "library": {
      const args = {};
      const query = positional.join(" ").trim();
      if (query) args.query = query;
      if (options.tag) args.tag = options.tag;
      if (options.favorites) args.favorites_only = true;
      if (options.limit !== undefined) args.limit = wholeNumber(options.limit, "--limit", 1, 50);
      return { tool: "search_library", args };
    }
    case "mcp-config":
      return { tool: null, args: {} };
    case undefined:
      throw new UsageError("");
    default:
      throw new UsageError(`Unknown command: ${command}`);
  }
}

/** Where the app keeps its connection file on this platform. */
export function settingsPath(platform = process.platform, env = process.env, home = homedir()) {
  const { join } = platform === "win32" ? win32 : posix;
  if (platform === "darwin") return join(home, "Library", "Application Support", APP_ID, "mcp.json");
  if (platform === "win32") return join(env.APPDATA || join(home, "AppData", "Roaming"), APP_ID, "mcp.json");
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), APP_ID, "mcp.json");
}

/** The token is only ever sent to this machine. */
export function assertLoopbackUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`Not a valid URL: ${value}`);
  }
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname)) {
    throw new Error("The imgimg server URL must be http://127.0.0.1:<port>/mcp — refusing to send your token anywhere else.");
  }
  return url;
}

/** Find the server: environment variables first, then the app's own file. */
export function resolveConnection(env = process.env, readFile = (path) => readFileSync(path, "utf8"), path = settingsPath()) {
  if (env.IMGIMG_MCP_URL || env.IMGIMG_MCP_TOKEN) {
    if (!env.IMGIMG_MCP_URL || !env.IMGIMG_MCP_TOKEN) {
      throw new Error("Set both IMGIMG_MCP_URL and IMGIMG_MCP_TOKEN, or neither.");
    }
    return { url: assertLoopbackUrl(env.IMGIMG_MCP_URL).href, token: env.IMGIMG_MCP_TOKEN };
  }
  let settings;
  try {
    settings = JSON.parse(readFile(path));
  } catch {
    throw new Error("imgimg's local server has not been set up. Open imgimg, go to Settings and turn on \"Local MCP server\".");
  }
  if (!settings.enabled) {
    throw new Error("imgimg's local server is turned off. Open imgimg, go to Settings and turn on \"Local MCP server\".");
  }
  if (typeof settings.token !== "string" || !Number.isInteger(settings.port)) {
    throw new Error(`The connection file at ${path} is damaged. Turn the local server off and on again in imgimg Settings.`);
  }
  return { url: `http://127.0.0.1:${settings.port}/mcp`, token: settings.token };
}

/** POST one JSON-RPC message and return the parsed reply. */
export async function postJson(connection, message, timeoutMs = 660_000) {
  const url = assertLoopbackUrl(connection.url);
  const body = JSON.stringify(message);
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "POST",
        headers: {
          authorization: `Bearer ${connection.token}`,
          "content-type": "application/json",
          accept: "application/json",
          "content-length": Buffer.byteLength(body),
        },
        timeout: timeoutMs,
        // A new connection each time. A kept one may have been closed by the app,
        // and the request then fails with ECONNRESET.
        agent: false,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if (response.statusCode === 401) {
            return reject(new Error("imgimg refused the token. If you set IMGIMG_MCP_TOKEN, copy it again from Settings."));
          }
          if (response.statusCode !== 200) {
            return reject(new Error(`imgimg answered ${response.statusCode}: ${text.slice(0, 200)}`));
          }
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new Error("imgimg sent a reply that is not JSON."));
          }
        });
      },
    );
    request.on("timeout", () => request.destroy(new Error("Timed out waiting for imgimg.")));
    request.on("error", (error) => {
      reject(
        error.code === "ECONNREFUSED"
          ? new Error("Could not reach imgimg. Is the app running, with \"Local MCP server\" turned on in Settings?")
          : error,
      );
    });
    request.end(body);
  });
}

let nextId = 1;

/** Call a tool and return its structured result, or throw its error text. */
export async function callTool(connection, name, args, post = postJson) {
  const reply = await post(connection, { jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } });
  if (reply.error) throw new Error(reply.error.message || "imgimg reported an error.");
  const result = reply.result ?? {};
  const text = result.content?.find((part) => part.type === "text")?.text ?? "";
  if (result.isError) throw new Error(text || "The request failed.");
  if (result.structuredContent) return result.structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

/** Keep asking until the generation finishes or the time runs out. */
export async function waitForGeneration(connection, generation, timeoutSeconds, call = callTool, now = () => Date.now()) {
  const deadline = now() + timeoutSeconds * 1000;
  let latest = generation;
  while (!latest.finished) {
    const remaining = Math.ceil((deadline - now()) / 1000);
    if (remaining <= 0) break;
    latest = await call(connection, "get_generation", { id: latest.id, wait_seconds: Math.min(POLL_SECONDS, remaining) });
  }
  return latest;
}

function describeGeneration(generation) {
  const lines = [`${generation.id}  ${generation.status}  ${String(generation.prompt ?? "").replace(/\s+/g, " ").slice(0, 80)}`];
  for (const file of generation.files ?? []) lines.push(`  ${file.path}`);
  if (generation.error) lines.push(`  error: ${generation.error}`);
  return lines.join("\n");
}

/** Human-readable output for a tool result. */
export function formatResult(tool, result) {
  if (tool === "list_models") {
    const models = result.models ?? [];
    if (models.length === 0) return "No models are set up yet. Add a provider in imgimg Settings.";
    const width = Math.max(...models.map((model) => model.id.length));
    return models
      .map((model) => {
        const notes = [model.produces, model.provider, model.dynamicModel ? "needs --provider-model" : "", model.requiresImage ? "needs --from" : ""];
        return `${model.id.padEnd(width)}  ${model.label}  (${notes.filter(Boolean).join(", ")})`;
      })
      .join("\n");
  }
  if (tool === "search_library") {
    const items = result.items ?? [];
    if (items.length === 0) return "Nothing found.";
    return items.map(describeGeneration).join("\n") + (result.more ? "\n… more results; narrow the search or raise --limit" : "");
  }
  if (tool === "generate" && result.status === "succeeded") {
    // Just the paths, so the output can be piped.
    return (result.files ?? []).map((file) => file.path).join("\n");
  }
  return describeGeneration(result);
}

export function mcpConfig(connection) {
  return JSON.stringify(
    { mcpServers: { imgimg: { type: "http", url: connection.url, headers: { Authorization: `Bearer ${connection.token}` } } } },
    null,
    2,
  );
}

/** Run the CLI. Returns the process exit code. */
export async function main(argv, io = { out: console.log, err: console.error }, deps = {}) {
  let parsed;
  let plan;
  try {
    parsed = parseArgs(argv);
    if (parsed.options.help) {
      io.out(USAGE);
      return 0;
    }
    plan = planCommand(parsed);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    if (error.message) io.err(`${error.message}\n`);
    io.err(USAGE);
    return 2;
  }

  try {
    const connection = (deps.resolveConnection ?? resolveConnection)();
    if (plan.tool === null) {
      io.out(mcpConfig(connection));
      return 0;
    }
    const call = deps.callTool ?? callTool;
    let result = await call(connection, plan.tool, plan.args);
    if (plan.tool === "generate" && plan.wait > 0 && !result.finished) {
      io.err(`Generating ${result.id}…`);
      result = await waitForGeneration(connection, result, plan.wait, call);
    }
    io.out(parsed.options.json ? JSON.stringify(result, null, 2) : formatResult(plan.tool, result));
    if (plan.tool === "generate") {
      if (result.status === "failed" || result.status === "cancelled" || result.status === "interrupted") return 1;
      if (!result.finished && plan.wait > 0) {
        io.err(`Still running after ${plan.wait}s. Check later with: imgimg status ${result.id}`);
        return 3;
      }
    }
    return 0;
  } catch (error) {
    io.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

function isEntryPoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error);
      process.exitCode = 1;
    },
  );
}
