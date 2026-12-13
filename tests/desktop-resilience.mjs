import assert from "node:assert/strict";
import { readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { freePort, listen, withFixture } from "./desktop-fixture.mjs";

await withFixture(async ({ api, bridge, data, env, exe, file, original, port, root, start, stop }) => {
  const status = () => api("status");
  const service = action => api("service", { action });
  const settings = join(data, "settings.dat");
  const bytes = () => readFileSync(settings);
  const originalSettings = bytes();
  const noModel = { port, aiTimeoutMs: 30000, aiEndpoint: "", aiModel: "" };
  assert.equal((await status()).hasApiKey, false);
  await api("test", {}, 400);
  assert.ok((await bridge("/health")).ok);
  const other = await freePort();

  // Stopped settings changes must persist without starting a listener.
  assert.equal((await service("stop")).running, false);
  assert.equal((await api("settings", { ...noModel, port: other })).running, false);
  await assert.rejects(bridge("/health", undefined, 200, other));
  assert.equal((await service("start")).port, other);
  assert.ok((await bridge("/health", undefined, 200, other)).ok);
  assert.equal((await api("settings", noModel)).port, port);
  await assert.rejects(bridge("/health", undefined, 200, other));
  assert.ok((await bridge("/health")).ok);
  console.log("PASS stopped edits, port handover, old listener closed and no-model operation");

  // Make the destination unavailable only in the disposable profile. Preserve
  // both the actual encrypted profile and the bridge when a write fails.
  const moved = data + "-renamed";
  const prior = bytes();
  renameSync(data, moved);
  try {
    writeFileSync(data, "temporary fixture");
    for (const p of [port, other]) {
      await api("settings", { ...noModel, port: p, aiModel: "fixture" }, 500);
      assert.ok((await bridge("/health")).ok);
      const view = await status();
      assert.equal(view.port, port);
      assert.equal(view.aiModel, "");
      assert.equal(view.running, true);
      await assert.rejects(bridge("/health", undefined, 200, other));
    }
  } finally {
    rmSync(data, { force: true });
    renameSync(moved, data);
  }
  assert.ok(bytes().equals(prior));
  console.log("PASS save failure rollback for same and different ports");

  let mode, pending, calls = 0, release;
  const mock = createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(req.headers.authorization, "Bearer synthetic-key");
    assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()), {
      messages: [{ role: "user", content: "Reply OK." }], model: "fixture", stream: false, max_tokens: 64,
    });
    calls++;
    if (mode === "hold") {
      pending();
      await new Promise(resolve => { release = resolve; });
    }
    if (mode === "timeout") return;
    if (mode === "short") return res.end("not-json");
    if (mode === "empty") return res.end(JSON.stringify({ choices: [{ message: { content: "  " } }] }));
    if (mode === "large") return res.end("x".repeat(262145));
    if (typeof mode === "number") return res.writeHead(mode).end("synthetic-private-response");
    res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
  });
  const mockPort = await listen(mock);
  const model = { port, aiEndpoint: "http://127.0.0.1:" + mockPort, aiModel: "fixture", aiTimeoutMs: 1000 };
  try {
    assert.equal((await api("settings", { ...model, aiApiKey: "synthetic-key" })).hasApiKey, true);
    await api("settings", { ...model, aiTimeoutMs: 999 }, 400);
    await api("settings", { ...model, aiTimeoutMs: 60001 }, 400);
    await api("settings", { ...model, clearApiKey: true, aiApiKey: "conflict" }, 400);
    assert.equal(calls, 0);
    for (mode of [401, 429, 503, "short", "empty", "large", "timeout"]) {
      const response = await api("test", {}, 502);
      assert.ok(!/synthetic/.test(JSON.stringify(response)));
      if (typeof mode === "number") assert.ok(response.error.includes("HTTP " + mode));
      if (mode === "timeout") assert.match(response.error, /超时/);
      if (mode === "large") assert.match(response.error, /过大/);
      if (mode === "empty") assert.match(response.error, /文本/);
      assert.equal((await status()).running, true);
    }
    mode = "hold";
    const received = new Promise(resolve => { pending = resolve; });
    const first = api("test", {});
    await Promise.race([received, first.then(() => assert.fail("mock did not receive a request"))]);
    try {
      await api("test", {}, 409);
      assert.ok((await bridge("/health")).ok);
    } finally { release(); }
    assert.equal((await first).ok, true);
    mode = "ok";
    assert.equal((await api("test", {})).ok, true);
    assert.equal(calls, 9);
    assert.equal((await api("settings", { ...model, clearApiKey: true })).hasApiKey, false);
    assert.equal((await api("settings", noModel)).hasApiKey, false);
    console.log("PASS mock HTTP 401/429/503, malformed/empty/oversize, timeout, concurrent exclusion, recovery and clear");
  } finally {
    release?.();
    mock.closeAllConnections();
    mock.close();
  }

  const clients = Array.from({ length: 4 }, (_, i) =>
    new Client({ name: "desktop-resilience-" + i, version: "1" }));
  const query = async client => {
    const result = await client.callTool({ name: "ptpp_sessions", arguments: {} });
    assert.deepEqual(result.structuredContent?.sessions, []);
  };
  try {
    await Promise.all(clients.map(client => client.connect(new StdioClientTransport({
      command: exe, args: [join(root, "app/connect.js")], cwd: data, env, stderr: "ignore",
    }))));
    for (let i = 0; i < 10; i++) {
      await Promise.all(clients.map(query));
      assert.ok((await service("restart")).running);
    }
    await Promise.all(clients.map(query));
    assert.equal((await status()).hasApiKey, false);
    console.log("PASS 4 concurrent stdio clients, 44 reads across 10 service restarts");
  } finally {
    await Promise.all(clients.map(client => client.close()));
  }

  for (let i = 0; i < 10; i++) {
    const group = await Promise.all(Array.from({ length: 10 }, () => service("restart")));
    assert.ok(group.every(value => value.running && value.port === port));
    assert.ok((await bridge("/health")).ok);
  }
  console.log("PASS 100 queued management restarts with stable listening port");

  await stop(""); // Closing the parent pipe must shut down the child.
  assert.equal(readFileSync(file, "utf8"), original);
  assert.ok(!readdirSync(data).some(name => name.endsWith(".tmp")));
  const invalid = Buffer.from("fixture-bad-data");
  writeFileSync(settings, invalid);
  await start({ state: "ERROR" });
  assert.ok(bytes().equals(invalid));
  writeFileSync(settings, originalSettings);
  await start();
  assert.equal((await status()).port, port);
  assert.ok((await bridge("/v1/sessions")).ok);
  await stop();
  rmSync(settings);
  for (const value of ["", "PTPP_MCP_BRIDGE_TOKEN=replace-with-a-local-random-token\n",
    original + "PTPP_MCP_AI_TIMEOUT_MS=100\n", original + "PTPP_MCP_AI_ENDPOINT=bad\n"]) {
    writeFileSync(file, value);
    await start({ state: "ERROR", importing: true });
    assert.equal(readFileSync(file, "utf8"), value);
    assert.ok(!readdirSync(data).includes("settings.dat"));
  }
  console.log("PASS parent pipe close, unreadable data retained, original settings readable, four invalid imports rejected");
});
