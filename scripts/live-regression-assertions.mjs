const knownCodes = new Set([
  "capability_failed",
  "invalid_shape",
  "not_found",
  "page_not_open",
  "queue_full",
  "remote_omitted",
  "no_configured_backup",
  "result_too_large",
  "status_error",
  "unknown",
  "unsupported_capability",
]);

export function safeCode(value) {
  if (!value || typeof value !== "object") return "unknown";
  const candidate = value.error?.code ?? value.code;
  return typeof candidate === "string" && knownCodes.has(candidate)
    ? candidate
    : "unknown";
}

export function classifyPageContext(value) {
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.available !== "boolean"
  ) {
    return { state: "fail", code: "invalid_shape" };
  }
  return value.available
    ? { state: "pass" }
    : { state: "skip", code: "page_not_open" };
}

export function classifyConnectionResult(value, expectedStatus) {
  if (!value || typeof value !== "object" || typeof value.status !== "string") {
    return { state: "fail", code: "invalid_shape" };
  }
  if (value.status === expectedStatus) return { state: "pass" };
  if (value.status === "not_found") return { state: "fail", code: "not_found" };
  return { state: "fail", code: "status_error" };
}

export function classifyDownloaderStatus(value) {
  if (
    !value ||
    typeof value !== "object" ||
    !value.status ||
    typeof value.status !== "object" ||
    typeof value.status.success !== "boolean"
  ) {
    return { state: "fail", code: "invalid_shape" };
  }
  return value.status.success
    ? { state: "pass" }
    : { state: "fail", code: "status_error" };
}

export function classifyRemoteInventory(value) {
  if (
    !value ||
    typeof value !== "object" ||
    !Array.isArray(value.items) ||
    typeof value.total !== "number"
  ) {
    return { state: "fail", code: "invalid_shape" };
  }
  return { state: "pass" };
}

export function classifyBackupInventory(value) {
  const shape = classifyRemoteInventory(value);
  if (shape.state !== "pass") return shape;
  return value.total === 0
    ? { state: "skip", code: "no_configured_backup" }
    : shape;
}
