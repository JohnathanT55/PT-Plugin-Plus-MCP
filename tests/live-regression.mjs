import assert from "node:assert/strict";

import {
  classifyConnectionResult,
  classifyDownloaderStatus,
  classifyBackupInventory,
  classifyPageContext,
  classifyRemoteInventory,
  safeCode,
} from "../scripts/live-regression-assertions.mjs";

assert.deepEqual(classifyPageContext({ page: "search", available: false }), {
  state: "skip",
  code: "page_not_open",
});
assert.deepEqual(classifyPageContext({ page: "search", available: true }), {
  state: "pass",
});
assert.deepEqual(classifyPageContext({}), {
  state: "fail",
  code: "invalid_shape",
});

assert.deepEqual(classifyConnectionResult({ status: "ok" }, "ok"), {
  state: "pass",
});
assert.deepEqual(classifyConnectionResult({ status: "error" }, "ok"), {
  state: "fail",
  code: "status_error",
});
assert.deepEqual(classifyConnectionResult({ status: "not_found" }, "ok"), {
  state: "fail",
  code: "not_found",
});
assert.deepEqual(classifyConnectionResult({ status: "executed" }, "executed"), {
  state: "pass",
});
assert.deepEqual(classifyDownloaderStatus({ status: { success: true } }), {
  state: "pass",
});
assert.deepEqual(classifyDownloaderStatus({ status: { success: false } }), {
  state: "fail",
  code: "status_error",
});
assert.deepEqual(classifyDownloaderStatus({ status: "ok" }), {
  state: "fail",
  code: "invalid_shape",
});
assert.deepEqual(classifyRemoteInventory({ items: [], total: 0 }), {
  state: "pass",
});
assert.deepEqual(classifyRemoteInventory({ items: [] }), {
  state: "fail",
  code: "invalid_shape",
});
assert.deepEqual(classifyBackupInventory({ items: [], total: 0 }), {
  state: "skip",
  code: "no_configured_backup",
});

assert.equal(
  safeCode({ error: { code: "not_found", message: "private details" } }),
  "not_found",
);
assert.equal(safeCode({ error: "Authorization: secret" }), "unknown");
assert.equal(safeCode({ error: { code: "private_internal_code" } }), "unknown");

console.log("Live regression assertion tests passed.");
