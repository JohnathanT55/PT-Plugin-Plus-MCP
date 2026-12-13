import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const capabilities = [
  "ptpp.extension_info", "ptpp.ui.routes", "ptpp.page_context", "ptpp.sites.list",
  "ptpp.user_data.get", "ptpp.user_data.history", "ptpp.user_data.timeline", "ptpp.user_data.statistic",
  "ptpp.downloaders.list", "ptpp.downloaders.status", "ptpp.downloader_configs.form", "ptpp.downloader_configs.test",
  "ptpp.collections.list", "ptpp.download_history.list", "ptpp.reseed.list", "ptpp.snapshots.list",
  "ptpp.operations.list", "ptpp.operations.pending", "ptpp.browser.tabs", "ptpp.backups.list",
  "ptpp.backups.history", "ptpp.backups.files", "ptpp.backups.cleanup_preview", "ptpp.backup_servers.test",
  "ptpp.settings.form", "ptpp.search.plans", "ptpp.settings.get",
];

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function runCase(name, { statusFailure = false, capabilityFailure = false, noBackup = false, skipRemote = false, malformedBackup = false } = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/health") return send(res, 200, { ok: true, protocol: "test" });
    if (req.url === "/v1/sessions") return send(res, 200, { sessions: [{ sessionId: "test-session", openedAt: 1, capabilities: capabilities.map((id) => ({ id })) }] });
    if (!req.url?.endsWith("/request")) return send(res, 404, { ok: false });
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const payload = JSON.parse(raw);
    const capability = payload.capability;
    requests.push(payload);
    if (capabilityFailure && capability === "ptpp.extension_info") return send(res, 200, { ok: false, error: { code: "capability_failed", message: "test" } });
    let result = {};
    if (capability === "ptpp.page_context") result = { page: payload.input?.page, available: false };
    if (capability === "ptpp.sites.list") result = { items: [{ id: "site-1" }], total: 1 };
    if (capability === "ptpp.downloaders.list") result = { items: [{ id: "d1" }, { id: "d2" }], total: 2 };
    if (capability === "ptpp.downloaders.status") result = { downloaderId: payload.input.downloaderId, status: { success: !statusFailure } };
    if (capability === "ptpp.downloader_configs.test") result = { status: "ok" };
    if (capability === "ptpp.backups.list") result = noBackup ? { items: [], total: 0 } : { items: [{ id: "backup-1" }], total: 1 };
    if (capability === "ptpp.backups.files" && !malformedBackup) result = { items: [], total: 0 };
    if (capability === "ptpp.backups.cleanup_preview" && !malformedBackup) result = { files: [], candidateFileKeys: [] };
    if (capability === "ptpp.backup_servers.test") result = { status: "executed" };
    return send(res, 200, { ok: true, result });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const dir = await mkdtemp(join(tmpdir(), `ptpp-mcp-${name}-`));
  const report = join(dir, "report.json");
  const args = ["scripts/mcp-live-regression.mjs", "--session-index=0", `--report=${report}`];
  if (skipRemote) args.push("--skip-remote");
  const child = spawn(process.execPath, args, { cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, PTPP_MCP_BRIDGE_PORT: String(port), PTPP_MCP_BRIDGE_TOKEN: "test-token" }, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exitCode = await new Promise((resolve) => child.once("exit", resolve));
  server.close();
  const summary = JSON.parse(await readFile(report, "utf8"));
  await rm(dir, { recursive: true, force: true });
  return { exitCode, summary, requests, stderr };
}

const happy = await runCase("happy");
assert.equal(happy.exitCode, 0, happy.stderr);
assert.equal(happy.summary.fail, 0);
assert.equal(happy.summary.actualRemoteChecks, 7);
assert.equal(happy.summary.remoteChecksPassed, 7);
assert.deepEqual(happy.summary.remoteByService, {
  downloader: { attempted: 4, passed: 4 },
  backup: { attempted: 3, passed: 3 },
});
assert.deepEqual(happy.requests.filter((item) => item.capability === "ptpp.downloader_configs.form").map((item) => item.input.downloaderId), ["d1", "d2"]);

const failedStatus = await runCase("status-failed", { statusFailure: true });
assert.equal(failedStatus.exitCode, 1);
assert.equal(failedStatus.summary.remoteChecks, false);
assert.equal(failedStatus.summary.remoteChecksAttempted, 7);
assert.equal(failedStatus.summary.remoteChecksPassed, 5);
assert.ok(failedStatus.summary.cases.some((item) => item.label === "downloader_status:0" && item.state === "FAIL"));

const capabilityError = await runCase("capability-error", { capabilityFailure: true });
assert.equal(capabilityError.exitCode, 1);
assert.ok(capabilityError.summary.cases.some((item) => item.label === "extension_info" && item.state === "FAIL"));

const malformed = await runCase("malformed-backup", { malformedBackup: true });
assert.equal(malformed.exitCode, 1);
assert.equal(malformed.summary.fail, 2);
assert.equal(malformed.summary.remoteChecks, false);
assert.deepEqual(malformed.summary.remoteByService.backup, { attempted: 3, passed: 1 });

const noBackup = await runCase("no-backup", { noBackup: true });
assert.equal(noBackup.exitCode, 0, noBackup.stderr);
assert.equal(noBackup.summary.remoteChecksPassed, 4);
assert.equal(noBackup.summary.remoteByService.backup.attempted, 0);
assert.ok(noBackup.summary.cases.some((item) => item.label === "backup_remote_checks" && item.state === "SKIP" && item.detail === "no_configured_backup"));

const skippedRemote = await runCase("skip-remote", { skipRemote: true });
assert.equal(skippedRemote.exitCode, 0, skippedRemote.stderr);
assert.equal(skippedRemote.summary.actualRemoteChecks, 0);
assert.equal(skippedRemote.summary.remoteChecks, false);
assert.equal(skippedRemote.summary.remoteByService.downloader.attempted, 0);
assert.ok(skippedRemote.requests.some((item) => item.capability === "ptpp.backups.list"));
assert.ok(skippedRemote.summary.cases.some((item) => item.label === "backup_history" && item.state === "PASS"));
assert.ok(skippedRemote.summary.cases.some((item) => item.label === "downloader_status:0" && item.state === "SKIP"));
assert.ok(!skippedRemote.requests.some((item) => ["ptpp.downloaders.status", "ptpp.downloader_configs.test", "ptpp.backups.files", "ptpp.backups.cleanup_preview", "ptpp.backup_servers.test"].includes(item.capability)));

console.log("Live regression runner integration tests passed.");
