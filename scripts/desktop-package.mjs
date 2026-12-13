import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url))).version;
const name = "PT-Plugin-Plus-MCP-v" + version + "-windows-x64.zip";
export const digest = path => createHash("sha256").update(readFileSync(path)).digest("hex");
export function extractDesktop(root, zip = resolve(import.meta.dirname, "../dist", name)) {
  const sum = digest(zip);
  assert.equal(readFileSync(zip + ".sha256", "utf8").trim(), sum + "  " + name);
  const allowed = new Set(["LICENSE.txt", "THIRD-PARTY.txt", "PTPP-MCP.exe", "README.md",
    "runtime/node.exe", "runtime/LICENSE.txt", "web/app.css", "web/app.js", "web/favicon.ico",
    "web/index.html", "app/desktop.js", "app/main.js", "app/connect.js", "app/package.json", "app/protect.exe"]);
  const list = path => readdirSync(path, { recursive: true }).filter(file => statSync(join(path, file)).isFile())
    .map(file => file.replaceAll("\\", "/")).sort();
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
  assert.equal(JSON.parse(readFileSync(join(root, "app/package.json"))).version, version);
  assert.match(readFileSync(join(root, "THIRD-PARTY.txt"), "utf8"), /@modelcontextprotocol\/sdk@/);
  return { entries, sum, list };
}
