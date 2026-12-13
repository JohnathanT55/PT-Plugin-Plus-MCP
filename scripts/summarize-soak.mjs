import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const round = (v, digits = 2) => Number(v.toFixed(digits));
const formatTime = ms => new Date(ms).toISOString();
const mib = bytes => bytes / (1024 * 1024);
const median = values => {
  const sorted = values.slice().sort((a, b) => a - b);
  return (sorted[Math.floor((values.length - 1) / 2)] + sorted[Math.floor(values.length / 2)]) / 2;
};
function stats(values) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  return {
    min: round(sorted[0]), median: round(median(values)),
    p95: round(sorted[Math.ceil(0.95 * values.length) - 1]), max: round(sorted.at(-1)),
  };
}
function tally(values, known) {
  const counts = {};
  for (const value of values) {
    const key = known.includes(value) ? value : "unknown";
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

export function summarize(rows, intervalSeconds = 60) {
  if (!rows.length) throw Error("No observations.");
  if (!(intervalSeconds > 0 && intervalSeconds <= 600)) throw Error("Invalid sample interval.");
  const timestamps = rows.map(row => Date.parse(row.utc));
  const gaps = [];
  let cpu = 0, coveredMs = 0, consecutive = 0, longest = 0;
  let segmentStart = 0, longestMs = 0;
  for (const [index, row] of rows.entries()) {
    const time = timestamps[index], prev = rows[index - 1];
    if (!Number.isFinite(time) || (prev && time <= timestamps[index - 1]))
      throw Error("Missing, repeated or out-of-order sample at row " + (index + 1));
    if (row.status === "healthy" &&
      (!Number.isFinite(Date.parse(row.traySince)) || !Number.isFinite(Date.parse(row.workerSince)) ||
        ![row.trayPrivate, row.workerPrivate, row.trayWs, row.workerWs, row.trayHandles, row.handles,
          row.cpuSeconds, row.healthMs].every(v => Number.isFinite(v) && v >= 0)))
      throw Error("Incomplete observation at row " + (index + 1));
    const delta = time - timestamps[index - 1];
    const gap = prev && delta > intervalSeconds * 1500;
    if (gap) gaps.push({ after: formatTime(timestamps[index - 1]), seconds: round(delta / 1000) });
    const comparable = prev && !gap && row.status === "healthy" && prev.status === "healthy" &&
      prev.traySince === row.traySince && prev.workerSince === row.workerSince;
    if (comparable) {
      if (row.cpuSeconds < prev.cpuSeconds) throw Error("CPU time declined without a process change.");
      coveredMs += delta;
      cpu += row.cpuSeconds - prev.cpuSeconds;
    }
    consecutive = row.status === "healthy" ? (comparable ? consecutive + 1 : 1) : 0;
    if (!comparable) segmentStart = time;
    longestMs = Math.max(longestMs, time - segmentStart);
    longest = Math.max(longest, consecutive);
  }
  const start = timestamps[0], end = timestamps.at(-1);
  const valid = rows.filter(row => row.status === "healthy");
  const probes = rows.map(row => row.probe).filter(Boolean);
  const observed = key => [...new Set(rows.map(row => row[key]).filter(v => Number.isFinite(Date.parse(v))))];
  const tray = observed("traySince"), workers = observed("workerSince");
  const details = get => {
    if (!valid.length) return null;
    const window = selected => selected.length ? round(median(selected.map(get))) : null;
    const first = window(valid.filter(row => Date.parse(row.utc) < start + 900000));
    const last = window(valid.filter(row => Date.parse(row.utc) > end - 900000));
    return { ...stats(valid.map(get)), first15min: first, last15min: last,
      delta: first === null || last === null || end - start < 1800000 || longest !== rows.length
        ? null : round(last - first) };
  };
  const identity = key => [...new Set(probes.flatMap(p => p[key] ?? [])
    .filter(v => key === "versions" ? typeof v === "string" && /^[0-9][0-9A-Za-z.+_-]{0,48}$/.test(v) :
      Number.isInteger(v) && v >= 0 && v <= 200))];
  return {
    start: formatTime(start), end: formatTime(end), durationSeconds: round((end - start) / 1000),
    sampleCount: rows.length, longestSamePairHealthyRun: longest,
    longestSamePairHealthySeconds: longestMs / 1000,
    health: tally(rows.map(row => row.status),
      ["healthy", "owner-error", "process-error", "health-error", "probe-error", "unavailable"]),
    gapCount: gaps.length, gaps, trayStarts: tray.length, workerStarts: workers.length,
    firstTrayStart: tray.length ? formatTime(Date.parse(tray[0])) : null,
    firstWorkerStart: workers.length ? formatTime(Date.parse(workers[0])) : null,
    lastWorkerAgeSeconds: valid.at(-1) === rows.at(-1) ?
      round((end - Date.parse(rows.at(-1).workerSince)) / 1000) : null,
    cpuWindowSeconds: round(coveredMs / 1000),
    singleCorePercent: coveredMs ? round(cpu * 100000 / coveredMs, 4) : null,
    combinedPrivateMiB: details(r => mib(r.trayPrivate + r.workerPrivate)),
    combinedWorkingSetMiB: details(r => mib(r.trayWs + r.workerWs)),
    trayPrivateMiB: details(r => mib(r.trayPrivate)),
    workerPrivateMiB: details(r => mib(r.workerPrivate)),
    combinedHandles: details(r => r.trayHandles + r.handles),
    healthMs: stats(valid.map(r => r.healthMs)),
    probeCount: probes.length,
    routes: tally(probes.map(p => p.status), ["ok", "waiting", "changed", "route-error", "probe-error"]),
    paired: probes.filter(p => p.status === "ok" && p.total === 2 && p.chrome === 1 && p.edge === 1 &&
      p.active === 2 && p.passed === 2 && p.checks === 2 && p.ambiguousRefused === true).length,
    explicitQueries: probes.reduce((total, p) => total + (Number.isInteger(p.checks) ? p.checks : 0), 0),
    explicitPassed: probes.reduce((total, p) => total + (Number.isInteger(p.passed) ? p.passed : 0), 0),
    ambiguityChecks: probes.filter(p => typeof p.ambiguousRefused === "boolean").length,
    ambiguityRefused: probes.filter(p => p.ambiguousRefused === true).length,
    capabilities: identity("capabilities"), versions: identity("versions"),
    probeMs: stats(probes.map(p => p.elapsedMs).filter(Number.isFinite)),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const intervalSeconds = Number(args.find(a => a.startsWith("--interval="))?.slice(11) ?? "60");
  const rows = args.filter(arg => !arg.startsWith("--")).flatMap(file =>
    readFileSync(file, "utf8").split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line)));
  console.log(JSON.stringify(summarize(rows, intervalSeconds), null, 2));
}
