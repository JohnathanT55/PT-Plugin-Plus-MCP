import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { withFixture } from "./desktop-fixture.mjs";

const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version;
const name = "PT-Plugin-Plus-MCP-v" + version + "-windows-x64.zip";
const zip = resolve(process.argv[2] || join(import.meta.dirname, "../dist", name));
const digest = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const sum = digest(zip);
assert.equal(readFileSync(zip + ".sha256", "utf8").trim(), sum + "  " + name);
const temp = mkdtempSync(join(tmpdir(), "ptpp 离线验收 "));
const root = join(temp, "发行包 x64");
const allowed = new Set(["LICENSE.txt", "THIRD-PARTY.txt", "PTPP-MCP.exe", "README.md",
  "runtime/node.exe", "runtime/LICENSE.txt", "web/app.css", "web/app.js", "web/favicon.ico",
  "web/index.html", "app/desktop.js", "app/main.js", "app/connect.js", "app/package.json", "app/protect.exe"]);
const list = path => readdirSync(path, { recursive: true }).filter(file => statSync(join(path, file)).isFile())
  .map(file => file.replaceAll("\\", "/")).sort();
try {
  const ps = join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  execFileSync(ps, ["-NoProfile", "-NonInteractive", "-Command", [
    "$ErrorActionPreference='Stop'",
    "Add-Type -AssemblyName System.IO.Compression.FileSystem",
    "[IO.Compression.ZipFile]::ExtractToDirectory($env:PTPP_TEST_PACKAGE,$env:PTPP_TEST_ROOT)",
  ].join("\n")], { windowsHide: true, env: { ...process.env, PTPP_TEST_PACKAGE: zip, PTPP_TEST_ROOT: root } });
  const entries = list(root);
  for (const file of entries) {
    if (!allowed.delete(file)) assert.match(file, /^app\/(ai|assistantTools|chunk|mcp|protocol|stdio)-[A-Z0-9]+\.js$/);
    assert.ok(statSync(join(root, file)).size > 0);
  }
  assert.equal(allowed.size, 0);
  const inventory = () => list(root).map(file => digest(join(root, file)));
  const hashes = inventory();
  assert.equal(JSON.parse(readFileSync(join(root, "app/package.json"))).version, version);
  assert.match(readFileSync(join(root, "THIRD-PARTY.txt"), "utf8"), /@modelcontextprotocol\/sdk@/);
  const node = join(root, "runtime/node.exe");
  assert.equal(execFileSync(node, ["-p", "process.platform + '/' + process.arch"], {
    windowsHide: true, cwd: root, encoding: "utf8", env: { SystemRoot: process.env.SystemRoot },
  }).trim(), "win32/x64");
  console.log("PASS SHA-256", sum, entries.length, "files, packaged Windows x64 runtime, notices and file allowlist");

  await withFixture(async ({ data, env, api, bridge, stop, start, port, file, original }) => {
    // Only System32 is on PATH for the worker. The SDK runs in this parent
    // test, while the external connector starts in a separate empty directory.
    assert.equal(env.PATH, join(process.env.SystemRoot, "System32"));
    assert.equal((await api("status")).version, version);
    const model = { port, aiTimeoutMs: 3200, aiModel: "测试模型", aiEndpoint: "" };
    await api("settings", model);
    await stop();
    const settings = join(data, "settings.dat");
    const before = digest(settings);
    renameSync(file, join(data, "unavailable-during-upgrade.env"));
    const moved = join(temp, "升级路径");
    renameSync(root, moved);
    try {
      const { spawn } = await import("node:child_process");
      const { once } = await import("node:events");
      const { createInterface } = await import("node:readline");
      const child = spawn(join(moved, "runtime/node.exe"), ["app/desktop.js"], {
        windowsHide: true, cwd: moved, env, stdio: ["pipe", "pipe", "ignore"],
      });
      const exit = once(child, "exit");
      const timer = setTimeout(() => child.kill(), 25000);
      const client = new Client({ name: "desktop-portability", version });
      try {
        const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
        assert.equal((await lines.next()).value, "READY");
        assert.ok((await bridge("/v1/sessions")).ok);
        await client.connect(new StdioClientTransport({
          command: join(moved, "runtime/node.exe"), args: [join(moved, "app/connect.js")],
          env, cwd: temp, stderr: "ignore",
        }));
        const response = await client.callTool({ name: "ptpp_sessions", arguments: {} });
        assert.deepEqual(response.structuredContent?.sessions, []);
      } finally {
        await client.close();
        child.stdin.end("QUIT\n");
        const [code] = await exit;
        clearTimeout(timer);
        assert.equal(code, 0);
      }
    } finally { renameSync(moved, root); }
    await start();
    const result = await api("status");
    assert.equal(result.aiModel, model.aiModel);
    assert.equal(result.aiTimeoutMs, model.aiTimeoutMs);
    assert.equal(digest(settings), before);
    assert.equal(readFileSync(join(data, "unavailable-during-upgrade.env"), "utf8"), original);
  }, root);
  assert.deepEqual(inventory(), hashes);
  console.log("PASS minimal PATH, Unicode and spaced paths, relocation, same-user DPAPI, stdio and immutable package");
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
