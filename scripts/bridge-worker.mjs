import { Console } from "node:console";
import { createWriteStream, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

// The detached worker owns its log files. Redirecting the launcher through
// Windows PowerShell 5.1 can keep a caller's captured pipes open indefinitely.
const dir = resolve(import.meta.dirname, "../logs");
mkdirSync(dir, { recursive: true });
globalThis.console = new Console({
  stdout: createWriteStream(join(dir, "bridge.out.log")),
  stderr: createWriteStream(join(dir, "bridge.err.log")),
});
try {
  await import("../src/main.ts");
} catch (error) {
  const code = typeof error?.code === "string" && /^[A-Z0-9_]+$/.test(error.code) ? error.code : "START_FAILED";
  console.error("[PTPP MCP] " + code + ". Check the CLI dependencies, port and pairing configuration.");
  process.exitCode = 1;
}
