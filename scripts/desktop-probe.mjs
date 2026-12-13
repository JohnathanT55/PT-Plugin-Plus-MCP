import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";

const root = resolve(process.argv[2] || "dist/windows-x64");
const client = new Client({ name: "ptpp-desktop-check", version: "1.0.0" });
const transport = new StdioClientTransport({
  command: join(root, "runtime/node.exe"),
  args: [join(root, "app/connect.js")],
  cwd: tmpdir(), stderr: "ignore",
  env: Object.fromEntries(["LOCALAPPDATA","SystemRoot","TEMP","TMP","USERPROFILE","PTPP_MCP_DATA_DIR"]
    .filter(k => process.env[k]).map(k => [k, process.env[k]])),
});
const start = Date.now();
const report = { status: "not-connected", total: 0, chrome: 0, edge: 0, active: 0, checks: 0, passed: 0, ambiguousRefused: null, capabilities: [], versions: [] };
const options = { timeout: 6000 };
try {
  await client.connect(transport, options);
  const call = async (name, args = {}) => client.callTool({ name, arguments: args }, undefined, options);
  const response = await call("ptpp_sessions");
  const sessions = response.structuredContent?.sessions;
  if (response.isError || !Array.isArray(sessions)) throw Error();
  report.total = sessions.length;
  if (sessions.length > 1) {
    const ambiguous = await call("ptpp_capabilities");
    report.ambiguousRefused = ambiguous.isError === true && /multiple ptpp sessions/i.test(ambiguous.content[0]?.text || "");
  }
  const recent = sessions.filter(s => Date.now() - s.lastSeenAt <= 65_000);
  report.active = recent.length;
  await Promise.all(recent.filter(s => ["chrome", "edge"].includes(s.browser)).map(async session => {
    report[session.browser]++;
    report.capabilities.push(session.capabilityIds.length);
    report.versions.push(/^[0-9][0-9A-Za-z.+_-]{0,48}$/.test(session.extensionVersion) ? session.extensionVersion : "unknown");
    if (!session.capabilityIds.includes("ptpp.extension_info")) return;
    report.checks++;
    const result = await call("ptpp_query", { sessionId: session.sessionId, capability: "ptpp.extension_info", input: {} });
    const data = result.structuredContent;
    if (data?.ok && data.sessionId === session.sessionId && data.result?.browser === session.browser &&
        data.result.extensionVersion === session.extensionVersion && data.result.capabilities?.length === session.capabilityIds.length) report.passed++;
  }));
  report.status = report.ambiguousRefused === false || report.passed !== report.checks ? "route-error" :
    !report.chrome || !report.edge ? "waiting" : report.total !== 2 || report.passed !== 2 ? "changed" : "ok";
} catch { report.status = "probe-error"; }
finally { await client.close().catch(() => {}); }
console.log(JSON.stringify({ ...report, elapsedMs: Date.now() - start }));
if (report.status !== "ok") process.exitCode = 1;
