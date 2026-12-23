import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import {
  assertLoopbackUrl,
  callTool,
  formatResult,
  main,
  mcpConfig,
  parseArgs,
  planCommand,
  postJson,
  resolveConnection,
  settingsPath,
  UsageError,
  waitForGeneration,
} from "./imgimg.mjs";

const plan = (...argv) => planCommand(parseArgs(argv));

test("parses commands, flags, inline values and switches", () => {
  assert.deepEqual(parseArgs(["generate", "a", "cat", "-m", "flux", "--ratio=16:9", "--json"]), {
    command: "generate",
    positional: ["a", "cat"],
    options: { model: "flux", ratio: "16:9", json: true },
  });
  assert.deepEqual(parseArgs(["generate", "--", "--not-a-flag"]).positional, ["--not-a-flag"]);
  assert.throws(() => parseArgs(["generate", "--bogus"]), UsageError);
  assert.throws(() => parseArgs(["generate", "-m"]), /needs a value/);
  assert.throws(() => parseArgs(["models", "--json=yes"]), /does not take a value/);
});

test("plans a generate call", () => {
  assert.deepEqual(plan("generate", "a red", "bicycle", "-m", "flux", "-r", "16:9", "-n", "2", "--from", "gen_1", "--provider-model", "o/n"), {
    tool: "generate",
    args: { prompt: "a red bicycle", workflow_id: "flux", model: "o/n", aspect_ratio: "16:9", count: 2, reference_generation_id: "gen_1" },
    wait: 300,
  });
  assert.equal(plan("generate", "x", "-m", "flux", "--no-wait").wait, 0);
  assert.equal(plan("generate", "x", "-m", "flux", "--timeout", "30").wait, 30);
});

test("refuses incomplete or invalid generate calls", () => {
  assert.throws(() => plan("generate", "-m", "flux"), /Give a prompt/);
  assert.throws(() => plan("generate", "a cat"), /Choose a model/);
  assert.throws(() => plan("generate", "a", "-m", "f", "-r", "wide"), /--ratio/);
  assert.throws(() => plan("generate", "a", "-m", "f", "-n", "9"), /--count/);
  assert.throws(() => plan("generate", "a", "-m", "f", "--timeout", "0"), /--timeout/);
  assert.throws(() => plan("frobnicate"), /Unknown command/);
  assert.throws(() => plan(), UsageError);
});

test("plans the other commands", () => {
  assert.deepEqual(plan("models"), { tool: "list_models", args: {} });
  assert.deepEqual(plan("status", "gen_9"), { tool: "get_generation", args: { id: "gen_9" } });
  assert.throws(() => plan("status"), /Usage/);
  assert.deepEqual(plan("library", "red", "car", "--tag", "ads", "--favourites", "--limit", "5"), {
    tool: "search_library",
    args: { query: "red car", tag: "ads", favorites_only: true, limit: 5 },
  });
  assert.deepEqual(plan("library"), { tool: "search_library", args: {} });
  assert.equal(plan("mcp-config").tool, null);
});

test("finds the connection file on each platform", () => {
  assert.equal(settingsPath("darwin", {}, "/Users/a"), "/Users/a/Library/Application Support/com.imgimg.desktop/mcp.json");
  assert.equal(settingsPath("linux", {}, "/home/a"), "/home/a/.local/share/com.imgimg.desktop/mcp.json");
  assert.equal(settingsPath("linux", { XDG_DATA_HOME: "/x" }, "/home/a"), "/x/com.imgimg.desktop/mcp.json");
  assert.equal(settingsPath("win32", { APPDATA: "C:\\Roaming" }, "C:\\Users\\a"), "C:\\Roaming\\com.imgimg.desktop\\mcp.json");
});

test("only ever talks to this machine", () => {
  assert.equal(assertLoopbackUrl("http://127.0.0.1:47821/mcp").port, "47821");
  assert.equal(assertLoopbackUrl("http://localhost:1/mcp").hostname, "localhost");
  for (const bad of ["https://127.0.0.1:1/mcp", "http://example.com/mcp", "http://127.0.0.1.evil.example/mcp", "nonsense"]) {
    assert.throws(() => assertLoopbackUrl(bad));
  }
});

test("resolves the connection from the environment or the app's file", () => {
  assert.deepEqual(resolveConnection({ IMGIMG_MCP_URL: "http://127.0.0.1:5/mcp", IMGIMG_MCP_TOKEN: "t" }), { url: "http://127.0.0.1:5/mcp", token: "t" });
  assert.throws(() => resolveConnection({ IMGIMG_MCP_URL: "http://127.0.0.1:5/mcp" }), /both/);
  assert.throws(() => resolveConnection({ IMGIMG_MCP_URL: "http://evil.example/mcp", IMGIMG_MCP_TOKEN: "t" }), /refusing/);

  const file = (value) => () => (typeof value === "string" ? value : JSON.stringify(value));
  assert.deepEqual(resolveConnection({}, file({ enabled: true, port: 47821, token: "abc" })), { url: "http://127.0.0.1:47821/mcp", token: "abc" });
  assert.throws(() => resolveConnection({}, file({ enabled: false, port: 47821, token: "abc" })), /turned off/);
  assert.throws(() => resolveConnection({}, file({ enabled: true, port: "x" })), /damaged/);
  assert.throws(() => resolveConnection({}, file("{broken")), /not been set up/);
  assert.throws(() => resolveConnection({}, () => { throw new Error("ENOENT"); }), /not been set up/);
});

test("unwraps tool results and surfaces tool errors", async () => {
  const connection = { url: "http://127.0.0.1:1/mcp", token: "t" };
  const reply = (result) => async () => ({ jsonrpc: "2.0", id: 1, result });
  assert.deepEqual(await callTool(connection, "x", {}, reply({ structuredContent: { id: "g" }, content: [] })), { id: "g" });
  assert.deepEqual(await callTool(connection, "x", {}, reply({ content: [{ type: "text", text: '{"a":1}' }] })), { a: 1 });
  assert.deepEqual(await callTool(connection, "x", {}, reply({ content: [{ type: "text", text: "plain" }] })), { text: "plain" });
  await assert.rejects(callTool(connection, "x", {}, reply({ isError: true, content: [{ type: "text", text: "prompt is required" }] })), /prompt is required/);
  await assert.rejects(callTool(connection, "x", {}, async () => ({ error: { code: -32602, message: "Unknown tool: x" } })), /Unknown tool/);
});

test("waits until a generation finishes or time runs out", async () => {
  const calls = [];
  const statuses = [{ id: "g", finished: false }, { id: "g", finished: true, status: "succeeded" }];
  const call = async (_connection, name, args) => {
    calls.push([name, args]);
    return statuses.shift();
  };
  const done = await waitForGeneration({}, { id: "g", finished: false }, 300, call);
  assert.equal(done.status, "succeeded");
  assert.deepEqual(calls[0], ["get_generation", { id: "g", wait_seconds: 20 }]);
  assert.equal(calls.length, 2);

  let clock = 0;
  const never = async () => {
    clock += 20_000;
    return { id: "g", finished: false };
  };
  const stuck = await waitForGeneration({}, { id: "g", finished: false }, 30, never, () => clock);
  assert.equal(stuck.finished, false);
  assert.equal(clock, 40_000);
});

test("formats results for people", () => {
  assert.match(formatResult("list_models", { models: [] }), /No models/);
  const models = formatResult("list_models", {
    models: [
      { id: "flux", label: "Flux", produces: "image", provider: "comfyui" },
      { id: "replicate-video", label: "Replicate", produces: "video", provider: "replicate", dynamicModel: true, requiresImage: true },
    ],
  });
  assert.match(models, /^flux {13}Flux {2}\(image, comfyui\)$/m);
  assert.match(models, /needs --provider-model, needs --from/);

  const done = { id: "g1", status: "succeeded", prompt: "a\ncat", files: [{ path: "/a.png" }, { path: "/b.png" }] };
  assert.equal(formatResult("generate", done), "/a.png\n/b.png");
  assert.equal(formatResult("get_generation", done), "g1  succeeded  a cat\n  /a.png\n  /b.png");
  assert.match(formatResult("generate", { id: "g2", status: "failed", prompt: "x", error: "boom" }), /error: boom/);
  assert.equal(formatResult("search_library", { items: [] }), "Nothing found.");
  assert.match(formatResult("search_library", { items: [done], more: true }), /more results/);
});

test("prints an MCP client configuration", () => {
  const config = JSON.parse(mcpConfig({ url: "http://127.0.0.1:47821/mcp", token: "abc" }));
  assert.deepEqual(config.mcpServers.imgimg, { type: "http", url: "http://127.0.0.1:47821/mcp", headers: { Authorization: "Bearer abc" } });
});

function capture() {
  const out = [];
  const err = [];
  return { io: { out: (line) => out.push(line), err: (line) => err.push(line) }, out, err };
}

test("main: help, usage errors and connection problems", async () => {
  const help = capture();
  assert.equal(await main(["--help"], help.io), 0);
  assert.match(help.out[0], /Usage:/);

  const usage = capture();
  assert.equal(await main(["generate", "a cat"], usage.io), 2);
  assert.match(usage.err[0], /Choose a model/);

  const off = capture();
  const code = await main(["models"], off.io, { resolveConnection: () => { throw new Error("turned off"); } });
  assert.equal(code, 1);
  assert.deepEqual(off.err, ["turned off"]);
});

test("main: generate waits, prints paths and reports failure by exit code", async () => {
  const connection = { url: "http://127.0.0.1:1/mcp", token: "t" };
  const scripted = (results) => {
    const queue = [...results];
    return { resolveConnection: () => connection, callTool: async () => queue.shift() };
  };

  const ok = capture();
  assert.equal(
    await main(["generate", "a cat", "-m", "flux"], ok.io, scripted([{ id: "g", finished: false }, { id: "g", finished: true, status: "succeeded", files: [{ path: "/a.png" }] }])),
    0,
  );
  assert.deepEqual(ok.out, ["/a.png"]);
  assert.match(ok.err[0], /Generating g/);

  const failed = capture();
  assert.equal(await main(["generate", "a cat", "-m", "flux"], failed.io, scripted([{ id: "g", finished: true, status: "failed", error: "no key", prompt: "a cat" }])), 1);
  assert.match(failed.out[0], /error: no key/);

  const noWait = capture();
  assert.equal(await main(["generate", "a cat", "-m", "flux", "--no-wait", "--json"], noWait.io, scripted([{ id: "g", finished: false, status: "queued" }])), 0);
  assert.equal(JSON.parse(noWait.out[0]).id, "g");

  const config = capture();
  assert.equal(await main(["mcp-config"], config.io, { resolveConnection: () => connection }), 0);
  assert.match(config.out[0], /Bearer t/);
});

test("postJson talks to a real local server with the token and no Origin header", async () => {
  const seen = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      seen.push({ method: request.method, url: request.url, headers: request.headers, body: JSON.parse(body) });
      if (request.headers.authorization !== "Bearer good") {
        response.writeHead(401).end("{}");
        return;
      }
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  try {
    const reply = await postJson({ url, token: "good" }, { jsonrpc: "2.0", id: 1, method: "ping" });
    assert.deepEqual(reply.result, { ok: true });
    assert.equal(seen[0].method, "POST");
    assert.equal(seen[0].url, "/mcp");
    assert.equal(seen[0].headers["content-type"], "application/json");
    assert.equal(seen[0].headers.host, `127.0.0.1:${server.address().port}`);
    assert.equal(seen[0].headers.origin, undefined);
    assert.equal(seen[0].headers.connection, "close");
    assert.equal(seen[0].body.method, "ping");

    await assert.rejects(postJson({ url, token: "bad" }, { jsonrpc: "2.0", id: 2, method: "ping" }), /refused the token/);
    await assert.rejects(postJson({ url: "http://example.com/mcp", token: "good" }, {}), /refusing/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  await assert.rejects(postJson({ url, token: "good" }, { jsonrpc: "2.0", id: 3, method: "ping" }), /Could not reach imgimg/);
});
