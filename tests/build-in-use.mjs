import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// Run the build command only against a disposable directory with a locked
// executable. A regression cannot remove the operator's own desktop build.
const root = resolve(import.meta.dirname, "..");
const parent = join(root, "artifacts");
mkdirSync(parent, { recursive: true });
const temp = mkdtempSync(join(parent, "test-lock-"));
try {
  const out = join(temp, "dist/windows-x64");
  const exe = join(out, "runtime/node.exe");
  const sentinel = join(out, "app/desktop.js");
  for (const folder of [join(temp, "scripts"), join(out, "app"), join(out, "runtime")])
    mkdirSync(folder, { recursive: true });
  for (const file of ["package.json", "scripts/build-desktop.mjs"]) copyFileSync(join(root, file), join(temp, file));
  writeFileSync(sentinel, "fixture");
  copyFileSync(process.execPath, exe);
  const child = spawn(exe, ["-e", "console.log('ready'); process.stdin.resume()"], {
    windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
  });
  const exit = once(child, "exit");
  try {
    await once(child.stdout, "data");
    const result = spawnSync(process.execPath, ["scripts/build-desktop.mjs", "--zip"],
      { cwd: temp, windowsHide: true, timeout: 30000, encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Desktop output in use or read-only \(runtime\/node\.exe\)/);
    assert.equal(readFileSync(sentinel, "utf8"), "fixture");
  } finally {
    child.stdin.end();
    await exit;
  }
  console.log("PASS rebuild blocked before touching any files used by a running package");
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
