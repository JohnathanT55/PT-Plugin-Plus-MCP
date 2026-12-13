import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { freePort } from "./desktop-fixture.mjs";

const repo = resolve(import.meta.dirname, "..");
const root = join(repo, "artifacts");
mkdirSync(root, { recursive: true });
const temp = mkdtempSync(join(root, "test detached "));
const token = randomBytes(24).toString("hex");
const port = await freePort();
const origin = "http://127.0.0.1:" + port;
const ps = join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
let ownPid;
async function invoke() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith("PTPP_MCP_")) delete env[key];
  const command = spawn(ps, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-File", join(temp, "scripts/start-bridge.ps1")], {
    env, cwd: temp, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  command.stdout.on("data", chunk => { output += chunk; });
  command.stderr.on("data", chunk => { output += chunk; });
  const deadline = setTimeout(() => {
    command.kill();
    command.stdout.destroy();
    command.stderr.destroy();
  }, 30000);
  try {
    const [exit] = await once(command, "close");
    return { exit, output };
  } finally { clearTimeout(deadline); }
}
async function reachable() {
  const result = await fetch(origin + "/v1/sessions", {
    headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(3000), redirect: "error",
  });
  assert.ok(result.ok);
  assert.deepEqual((await result.json()).sessions, []);
}
try {
  mkdirSync(join(temp, "scripts"));
  for (const file of ["package.json", "scripts/start-bridge.ps1", "scripts/bridge-worker.mjs"])
    copyFileSync(join(repo, file), join(temp, file));
  cpSync(join(repo, "src"), join(temp, "src"), { recursive: true });
  const fixture = join(temp, ".env");
  const configure = value => writeFileSync(fixture, "PTPP_MCP_BRIDGE_PORT=" + value +
    "\nPTPP_MCP_BRIDGE_TOKEN=" + token + "\n");
  configure(0);
  const invalid = await invoke();
  assert.notEqual(invalid.exit, 0);
  assert.ok(invalid.output.includes("Invalid PTPP MCP bridge port"));
  configure(port);
  const before = Date.now();
  const launch = await invoke();
  assert.equal(launch.exit, 0);
  const pid = launch.output.match(new RegExp("port " + port + " \\(PID (\\d+)\\)"));
  assert.ok(pid);
  ownPid = Number(pid[1]);
  assert.ok(ownPid > 0);
  console.log("PASS PowerShell returned with captured output in", Date.now() - before, "ms");
  await reachable();
  const log = readFileSync(join(temp, "logs/bridge.err.log"), "utf8");
  assert.ok(log.includes("listening on port " + port));
  assert.ok(!log.includes(token));
  const again = await invoke();
  assert.notEqual(again.exit, 0);
  assert.ok(again.output.includes("already in use"));
  await reachable();
  console.log("PASS invalid port, independent log, existing service preserved");
} finally {
  if (ownPid) {
    await reachable();
    process.kill(ownPid);
    await wait(400);
  }
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
