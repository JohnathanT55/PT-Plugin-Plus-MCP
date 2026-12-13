import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { digest, extractDesktop, version } from "./desktop-package.mjs";

if (process.platform !== "win32" || process.arch !== "x64") throw Error("Use Windows x64.");
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Expected a numeric x.y.z release version.");
const root = resolve(import.meta.dirname, "..");
const out = join(root, "dist");
const name = "PT-Plugin-Plus-MCP-v" + version + "-windows-x64-setup.exe";
const temp = mkdtempSync(join(tmpdir(), "ptpp-setup-"));
try {
  // Build only from the validated ZIP, never the potentially active tray directory.
  const payload = join(temp, "payload");
  const { entries, sum } = extractDesktop(payload);
  console.log("Source ZIP", sum, entries.length, "files");
  execFileSync(process.env.ISCC || "ISCC.exe", [
    "/Q", "/O" + out, "/DAppVersion=" + version, "/DPayload=" + payload,
    join(root, "desktop/windows/installer.iss"),
  ], { stdio: "inherit", windowsHide: true });
  const setup = join(out, name);
  const hash = digest(setup);
  writeFileSync(setup + ".sha256", hash + "  " + name + "\n");
  console.log(name, hash);
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
