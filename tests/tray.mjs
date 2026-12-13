import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { freePort, packageRoot } from "./desktop-fixture.mjs";

const root = resolve(import.meta.dirname, "..");
const tray = readFileSync(join(root, "desktop/windows/Tray.cpp"), "utf8");
assert.equal(tray.split("class Tray {").length, 2);
assert.ok(tray.includes("int WINAPI wWinMain("));
const temp = mkdtempSync(join(tmpdir(), "ptpp-tray-test-"));
const options = { cwd: temp, windowsHide: true };
const cmd = join(temp, "compile.cmd");
const legacy = join(temp, "synthetic.env");
const vswhere = join(process.env["ProgramFiles(x86)"], "Microsoft Visual Studio/Installer/vswhere.exe");
try {
  const vc = execFileSync(vswhere, ["-products", "*", "-latest", "-requires",
    "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath", "-utf8"],
    { ...options, encoding: "utf8" }).trim();
  if (!vc) throw Error("Install Visual Studio C++ x64 build tools and the Windows SDK.");
  // Expose only the class internals in this translation unit. The production
  // message loop, named singleton and entry point are not invoked by this test.
  const source = tray.split("int WINAPI wWinMain(")[0].replace("class Tray {", "class Tray { public:");
  writeFileSync(join(temp, "Tray.fixture.inc"), source);
  writeFileSync(cmd, [
    "@echo off", 'call "%PTPP_VCVARS%" >nul || exit /b 1',
    'cl /nologo /std:c++17 /utf-8 /DUNICODE /D_UNICODE /MT /O1 /EHsc /W4 /WX /I. /Fetray-test.exe "%PTPP_CASE%" /link /subsystem:console',
    "exit /b %errorlevel%",
  ].join("\r\n"));
  execFileSync(process.env.ComSpec, ["/d", "/c", "compile.cmd"], {
    ...options, stdio: "inherit", env: { ...process.env, PTPP_CASE: join(root, "tests/tray.cpp"),
      PTPP_VCVARS: join(vc, "VC/Auxiliary/Build/vcvars64.bat") },
  });
  writeFileSync(legacy, "PTPP_MCP_BRIDGE_PORT=" + await freePort() +
    "\nPTPP_MCP_BRIDGE_TOKEN=" + randomBytes(24).toString("hex") + "\n");
  const env = { ...process.env, PTPP_MCP_DATA_DIR: temp };
  delete env.PTPP_MCP_IMPORT_ENV;
  execFileSync(join(temp, "tray-test.exe"), [join(packageRoot, "PTPP-MCP.exe"), legacy],
    { ...options, env, stdio: "inherit", timeout: 75000 });
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
