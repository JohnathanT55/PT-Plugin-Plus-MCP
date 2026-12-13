import assert from "node:assert/strict";
import { summarize } from "../scripts/summarize-soak.mjs";

const stamp = minute => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const sample = i => ({
  utc: stamp(i), status: "healthy", traySince: stamp(-2), workerSince: stamp(-1),
  trayPrivate: 2 * 1048576, workerPrivate: (32 + i) * 1048576, trayWs: 140, workerWs: 150,
  handles: 100, trayHandles: 130, cpuSeconds: i * 0.6, healthMs: i + 1,
});
const rows = Array.from({ length: 60 }, (_, i) => sample(i));
rows[0].probe = { status: "ok", active: 2, total: 2, chrome: 1, edge: 1,
  checks: 2, passed: 2, ambiguousRefused: true, versions: ["2.2.0", "2.2.0"], capabilities: [150, 150] };
rows[20].probe = { status: "waiting", total: 1, checks: 1, passed: 1, versions: ["unexpected value"] };
rows[40].probe = { status: "route-error", total: 2, checks: 2, passed: 1, ambiguousRefused: false };
const report = summarize(rows);
assert.equal(report.sampleCount, 60);
assert.equal(report.durationSeconds, 3540);
assert.equal(report.singleCorePercent, 1);
assert.equal(report.longestSamePairHealthyRun, 60);
assert.equal(report.longestSamePairHealthySeconds, 3540);
assert.equal(report.gapCount, 0);
assert.deepEqual(report.combinedPrivateMiB, {
  min: 34, max: 93, median: 63.5, p95: 90, first15min: 41, last15min: 86, delta: 45,
});
assert.equal(report.probeCount, 3);
assert.equal(report.paired, 1);
assert.equal(report.ambiguityChecks, 2);
assert.equal(report.ambiguityRefused, 1);
assert.equal(report.explicitQueries, 5);
assert.equal(report.explicitPassed, 4);
assert.deepEqual(report.versions, ["2.2.0"]);
assert.deepEqual(report.capabilities, [150]);
const partial = summarize([rows[0], rows[1], rows[6], { ...rows[7], status: "process-error" },
  { ...rows[8], workerSince: stamp(8), cpuSeconds: 0 }, { ...rows[9], workerSince: stamp(8), cpuSeconds: 0.6 }]);
assert.equal(partial.workerStarts, 2);
assert.equal(partial.trayStarts, 1);
assert.equal(partial.cpuWindowSeconds, 120);
assert.equal(partial.singleCorePercent, 1);
assert.equal(partial.gapCount, 1);
assert.equal(partial.gaps[0].seconds, 300);
assert.equal(partial.longestSamePairHealthyRun, 2);
assert.equal(partial.longestSamePairHealthySeconds, 60);
const day = Array.from({ length: 1441 }, (_, i) => sample(i));
assert.equal(summarize(day).longestSamePairHealthySeconds, 86400);
assert.equal(summarize(day.slice(0, -1)).longestSamePairHealthySeconds, 86340);
const restarted = summarize(day.map((row, i) =>
  i < 600 ? row : { ...row, workerSince: stamp(600) }));
assert.equal(restarted.durationSeconds, 86400);
assert.equal(restarted.longestSamePairHealthySeconds, 50400);
assert.equal(restarted.combinedPrivateMiB.delta, null);
const interrupted = summarize(day.filter((_, i) => i !== 720));
assert.equal(interrupted.longestSamePairHealthySeconds, 43140);
assert.equal(interrupted.combinedWorkingSetMiB.delta, null);
assert.equal(partial.health["process-error"], 1);
assert.equal(partial.combinedPrivateMiB.delta, null);
const unavailable = summarize([{ utc: stamp(0), status: "process-error" }]);
assert.equal(unavailable.singleCorePercent, null);
assert.equal(unavailable.lastWorkerAgeSeconds, null);
assert.equal(unavailable.combinedPrivateMiB, null);
assert.throws(() => summarize([]));
assert.throws(() => summarize([rows[0], rows[0]]));
assert.throws(() => summarize([rows[1], rows[0]]));
assert.throws(() => summarize([{ utc: stamp(1), status: "healthy" }]));
console.log("PASS desktop observation statistics, gaps, restarts, ambiguity, errors and missing data");
