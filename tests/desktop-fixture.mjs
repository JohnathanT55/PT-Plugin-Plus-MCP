import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";

export const packageRoot = resolve(import.meta.dirname, "../dist/windows-x64");

export async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}

export async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return port;
}

export async function request(url, { body, headers, expected = 200, timeout = 8000 } = {}) {
  const response = await fetch(url, {
    redirect: "error", signal: AbortSignal.timeout(timeout),
    method: body === undefined ? "GET" : "POST", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", ...headers },
  });
  const result = await response.json();
  assert.equal(response.status, expected, new URL(url).pathname.split("/")[2] + " HTTP " + response.status);
  return result;
}

// Exercise the release worker and DPAPI without reading the operator's settings,
// creating a tray icon or launching the default browser.
export async function withFixture(run, root = packageRoot) {
  const data = mkdtempSync(join(tmpdir(), "ptpp desktop 回归 "));
  const file = join(data, "fixture.env");
  const port = await freePort();
  const pairing = randomBytes(24).toString("hex");
  const env = {
    ...Object.fromEntries(["LOCALAPPDATA", "SystemRoot", "TEMP", "TMP", "USERPROFILE", "WINDIR", "COMSPEC"]
      .filter(key => process.env[key]).map(key => [key, process.env[key]])),
    PATH: join(process.env.SystemRoot, "System32"), PTPP_MCP_DATA_DIR: data,
  };
  const exe = join(root, "runtime/node.exe");
  const original = "PTPP_MCP_BRIDGE_PORT=" + port + "\nPTPP_MCP_BRIDGE_TOKEN=" + pairing + "\n";
  writeFileSync(file, original);
  let child, done, lines, origin, grant;
  async function nextLine() {
    const timer = AbortSignal.timeout(12000);
    let cancel;
    try {
      return await Promise.race([lines.next().then(item => item.value), new Promise((_, reject) => {
        cancel = () => reject(Error("Missing control response"));
        timer.addEventListener("abort", cancel, { once: true });
      })]);
    } finally { timer.removeEventListener("abort", cancel); }
  }
  async function ticket() {
    child.stdin.write("OPEN\n");
    let line;
    do { line = await nextLine(); } while (line && !line.startsWith("URL "));
    assert.ok(line?.startsWith("URL http://127.0.0.1:"));
    const url = new URL(line.slice(4));
    origin = url.origin;
    return url.hash.slice(1);
  }
  const api = (path, body, expected, current = grant) => request(origin + "/api/" + path, {
    body, expected, headers: { Origin: origin, Authorization: "Bearer " + current },
  });
  const authorize = async code => (await api("auth", { code })).token;
  const bridge = (path, body, expected, target = port, timeout) => request("http://127.0.0.1:" + target + path, {
    body, expected, timeout, headers: { Authorization: "Bearer " + pairing },
  });
  async function start({ importing = false, state = "READY" } = {}) {
    assert.ok(!child || child.exitCode !== null);
    child = spawn(exe, ["app/desktop.js"], {
      cwd: root, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
      env: importing ? { ...env, PTPP_MCP_IMPORT_ENV: file } : env,
    });
    done = once(child, "exit");
    lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    assert.equal(await nextLine(), state);
    if (state === "ERROR") {
      assert.equal((await done)[0], 2);
      return;
    }
    grant = await authorize(await ticket());
    return grant;
  }
  async function stop(command = "QUIT\n") {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    child.stdin.end(command);
    const timeout = setTimeout(() => child.kill(), 5000);
    try { assert.equal((await done)[0], 0); }
    finally { clearTimeout(timeout); }
  }
  try {
    const grant = await start({ importing: true });
    return await run({ data, file, original, port, env, exe, root, start, stop, grant, ticket, authorize, api, bridge });
  } finally {
    try { await stop(); }
    finally {
      rmSync(data, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}

export async function waitUntil(deadline) {
  while (deadline > Date.now()) await wait(Math.min(30_000, deadline - Date.now()));
}
