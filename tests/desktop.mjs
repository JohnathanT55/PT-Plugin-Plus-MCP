import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = resolve(import.meta.dirname, "../dist/windows-x64");
const env = { ...process.env, PTPP_MCP_DATA_DIR: mkdtempSync(join(tmpdir(), "ptpp-test-")) };
delete env.PTPP_MCP_IMPORT_ENV;
let modelCalls = 0;
const mock = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const { messages, tools } = JSON.parse(body);
  assert.equal(req.url, "/v1/chat/completions");
  assert.equal(req.headers.authorization, "Bearer fake-model-secret");
  assert.equal(tools, undefined);
  assert.deepEqual(messages, [{ role: "user", content: "Reply OK." }]);
  modelCalls++;
  res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
});
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
const mockPort = await listen(mock);
const spare = createServer();
const freePort = await listen(spare);
await new Promise(resolve => spare.close(resolve));
const file = join(env.PTPP_MCP_DATA_DIR, "legacy.env");
const settingsFile = join(env.PTPP_MCP_DATA_DIR, "settings.dat");
const legacy = "PTPP_MCP_BRIDGE_PORT=" + freePort + "\nPTPP_MCP_BRIDGE_TOKEN=mock-local-pairing-ticket\n";
writeFileSync(file, legacy);
const exe = join(root, "runtime/node.exe");
let child, lines, origin, token, done;
const timer = setTimeout(() => { child?.kill(); throw Error("desktop test timed out"); }, 35000);

async function start(state, importing = false) {
  child = spawn(exe, ["app/desktop.js"], { cwd: root, windowsHide: true,
    env: importing ? { ...env, PTPP_MCP_IMPORT_ENV: file } : env, stdio: ["pipe", "pipe", "inherit"] });
  done = once(child, "exit");
  lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
  const initial = (await lines.next()).value;
  if (state === "FRESH") assert.ok(["READY", "BUSY"].includes(initial));
  else assert.equal(initial, state);
  if (state === "ERROR") {
    assert.equal((await done)[0], 2);
    return;
  }
  child.stdin.write("OPEN\n");
  let line;
  do { line = (await lines.next()).value; } while (line && !line.startsWith("URL "));
  const url = new URL(line.slice(4));
  origin = url.origin;
  token = "";
  const code = url.hash.slice(1);
  const index = await fetch(origin);
  assert.match(index.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.match(await index.text(), /app\.js/);
  for (const asset of ["app.js", "app.css", "favicon.ico"]) assert.equal((await fetch(origin + "/" + asset)).status, 200);
  await call("status", undefined, 401);
  await call("auth", { code }, 403, "http://localhost");
  token = (await call("auth", { code })).token;
  await call("auth", { code }, 401);
  assert.ok(token && token !== code);
}
async function call(path, body, expected = 200, from = origin) {
  const res = await fetch(origin + "/api/" + path, {
    method: body ? "POST" : "GET", body: JSON.stringify(body),
    headers: { Origin: from, "Content-Type":"application/json", Authorization: "Bearer " + token },
  });
  const data = await res.json();
  assert.equal(res.status, expected, path + " HTTP " + res.status);
  return data;
}
async function quit() {
  child.stdin.end("QUIT\n");
  assert.equal((await done)[0], 0);
}

try {
  await start("READY", true);
  const status = await call("status");
  assert.equal(status.running, true);
  assert.equal(status.port, freePort);
  assert.equal(status.version, JSON.parse(readFileSync(join(root, "app/package.json"))).version);
  assert.equal((await call("pair", {})).token, "mock-local-pairing-ticket");
  const settings = { port: freePort, aiEndpoint: "http://127.0.0.1:" + mockPort, aiModel: "mock", aiTimeoutMs: 4000 };
  await call("settings", { ...settings, port: mockPort }, 409);
  await call("settings", { ...settings, port: 1 }, 400);
  await call("settings", { ...settings, aiEndpoint: "https://invalid.test/?token=sample" }, 400);
  assert.equal((await call("status")).port, freePort);
  assert.ok((await fetch(status.address + "/health")).ok);
  const changed = await call("settings", { ...settings, aiApiKey: "fake-model-secret" });
  assert.equal(changed.hasApiKey, true);
  assert.ok(!/fake-model-secret|mock-local-pairing-ticket/.test(JSON.stringify(changed)));
  const encrypted = readFileSync(settingsFile);
  assert.ok(!encrypted.includes("fake-model-secret") && !encrypted.includes("mock-local-pairing-ticket"));
  await call("settings", { ...settings, aiEndpoint: "" }, 400);
  assert.equal(modelCalls, 0);
  assert.ok((await call("test", {})).ok);
  assert.equal(modelCalls, 1);
  const client = new Client({ name: "desktop-test", version: "1.0" });
  const transport = new StdioClientTransport({ command: exe, args: [join(root, "app/connect.js")], env, cwd: tmpdir() });
  try {
    await client.connect(transport);
    const result = await client.callTool({ name: "ptpp_sessions", arguments: {} });
    assert.deepEqual(result.structuredContent.sessions, []);
  } finally { await client.close(); }
  assert.equal((await call("service", { action: "stop" })).running, false);
  await call("test", {}, 400);
  assert.equal((await call("service", { action: "start" })).running, true);
  assert.equal((await call("service", { action: "restart" })).running, true);
  await quit();
  await start("ERROR", true);
  assert.deepEqual(readFileSync(settingsFile), encrypted);
  const other = createServer();
  other.listen(freePort, "127.0.0.1");
  await once(other, "listening");
  try {
    await start("BUSY");
    assert.ok((await call("status")).error);
    await new Promise(resolve => other.close(resolve));
    assert.equal((await call("service", { action: "start" })).running, true);
    assert.ok((await call("test", {})).ok);
    assert.equal((await call("settings", { ...settings, clearApiKey: true })).hasApiKey, false);
    child.stdin.end();
    assert.equal((await done)[0], 0);
  } finally { other.close(); }
  assert.equal(readFileSync(file, "utf8"), legacy);
  writeFileSync(settingsFile, "bad-data");
  await start("ERROR");
  assert.equal(readFileSync(settingsFile, "utf8"), "bad-data");
  // A new user has neither a legacy file nor a DPAPI profile. An occupied
  // default port must still allow setup through the separate manager.
  rmSync(settingsFile);
  rmSync(file);
  await start("FRESH");
  const fresh = await call("status");
  assert.equal(fresh.port, 19799);
  assert.equal(fresh.hasApiKey, false);
  assert.equal(fresh.aiModel, "");
  assert.equal(fresh.aiEndpoint, "");
  assert.equal(fresh.aiTimeoutMs, 30000);
  assert.ok(fresh.running || fresh.error);
  const generated = (await call("pair", {})).token;
  assert.ok(typeof generated === "string" && generated.length >= 32);
  assert.ok(existsSync(settingsFile) && !readFileSync(settingsFile).includes(generated));
  assert.ok(!JSON.stringify(fresh).includes(generated));
  const setup = await call("settings", { port: freePort, aiEndpoint: "", aiModel: "", aiTimeoutMs: 30000 });
  assert.ok(setup.running);
  assert.equal((await call("pair", {})).token === generated, true);
  await quit();
  await start("READY");
  assert.equal((await call("pair", {})).token === generated, true);
  assert.equal((await call("status")).port, freePort);
  await quit();
  console.log("PASS first launch without .env, encrypted pairing retained across port change and relaunch");
  console.log("PASS desktop package: UI assets, one-time launch, isolation, port conflict, DPAPI, legacy import, mock model, stdio, shutdown");
} finally {
  clearTimeout(timer);
  if (child?.exitCode == null) child?.kill();
  mock.close();
  rmSync(env.PTPP_MCP_DATA_DIR, {recursive: true, force: true});
}
