const secretKey = /^(?:cookie|cookies|passkey|password|passwd|token|secret|authorization|api[_-]?key|username|userName|userId|email|address|url|baseUrl|host|hostname|headers|trueUploaded|trueDownloaded|sessionId|conversationId|presentationId|jobId|candidateRef|resultRef|resultRefs|missingRefs|requestId|confirmationId|executionCapability|executionInput)$/i;

// Millisecond timestamps are converted so the model reports dates, not raw epoch numbers.
const epochKey = /^(?:expiresAt|expectedAt|createdAt|updatedAt|joinedAt|startedAt|finishedAt|completedAt|lastAttemptAt|lastSuccessAt|nextRunAt)$/;

/** Preserve business fields, including all requirements/unmet values. */
export function protectToolResult(value: unknown, depth = 0): unknown {
  if (depth > 16) return undefined;
  if (typeof value === "string") return value.replace(/https?:\/\/[^\s<>"']+/gi, "[link omitted]").replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|(?:Bearer\s+)[A-Za-z0-9._-]{8,})/gi, "[credential omitted]");
  if (Array.isArray(value)) return value.map((item) => protectToolResult(item, depth + 1));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([key]) => !secretKey.test(key)).map(([key, item]) => [key, epochKey.test(key) && typeof item === "number" && item > 1e12 && item < 1e14 ? new Date(item).toISOString() : protectToolResult(item, depth + 1)]));
  return value;
}
