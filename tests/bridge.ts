import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { startBridge } from "../src/bridge.js";

const bridge = await startBridge({ port: 0, token: "test-token", aiEndpoint: "https://example.test/v1", aiModel: "test" });
try {
  const health = await fetch(`http://${bridge.host}:${bridge.port}/health`);
  assert.equal(health.status, 200);
  const unauthorized = await fetch(`http://${bridge.host}:${bridge.port}/v1/handshake`, { method: "POST", body: "{}" });
  assert.equal(unauthorized.status, 401);
  const handshake = await fetch(`http://${bridge.host}:${bridge.port}/v1/handshake`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ protocol: 1, extensionId: "test", extensionVersion: "0.1.0", browser: "chrome", requestedCapabilities: [] }),
  });
  assert.equal(handshake.status, 200);
  assert.equal((await handshake.json()).ok, true);

  const open = await fetch(`http://${bridge.host}:${bridge.port}/v1/session/open`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({
      protocol: 1,
      extensionId: "test-extension",
      extensionVersion: "2.1.0",
      browser: "chrome",
      capabilities: [
        {
          id: "site.user_summary",
          version: 1,
          kind: "query",
          description: "Read the selected site statistics",
          sensitivity: "account",
          confirmation: "none",
          inputSchema: { type: "object" },
          outputSchema: { type: "object" },
          maxResultBytes: 16_384,
        },
        {
          id: "site.sign_in",
          version: 1,
          kind: "action",
          description: "Sign in to a selected site",
          sensitivity: "private",
          confirmation: "required",
          inputSchema: { type: "object" },
          outputSchema: { type: "object" },
          maxResultBytes: 8_192,
        },
      ],
    }),
  });
  assert.equal(open.status, 200);
  const openPayload = (await open.json()) as { sessionId: string; capabilities: Array<{ id: string }> };
  assert.equal(openPayload.capabilities[0]?.id, "site.user_summary");

  const queuedRequest = fetch(`http://${bridge.host}:${bridge.port}/v1/session/${openPayload.sessionId}/request`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({
      requestId: "request-12345678",
      capability: "site.user_summary",
      input: { siteIds: ["audiences"], fields: ["uploaded", "nextLevel"] },
    }),
  });
  const poll = await fetch(`http://${bridge.host}:${bridge.port}/v1/session/${openPayload.sessionId}/poll`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ timeoutMs: 1_000 }),
  });
  assert.equal(poll.status, 200);
  const pollPayload = (await poll.json()) as { request?: { requestId?: string; capability?: string } };
  assert.equal(pollPayload.request?.requestId, "request-12345678");
  assert.equal(pollPayload.request?.capability, "site.user_summary");

  const response = await fetch(`http://${bridge.host}:${bridge.port}/v1/session/${openPayload.sessionId}/response`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ requestId: "request-12345678", ok: true, result: { uploaded: 123, nextLevel: { ratio: 2 } } }),
  });
  assert.equal(response.status, 200);
  const requestResult = await (await queuedRequest).json();
  assert.deepEqual(requestResult, { requestId: "request-12345678", ok: true, result: { uploaded: 123, nextLevel: { ratio: 2 } } });

  const actionWithoutConfirmation = bridge.enqueueToolRequest(openPayload.sessionId, {
    requestId: "request-proposal1",
    capability: "site.sign_in",
    input: { siteId: "audiences" },
  });
  const proposalPoll = await fetch(`http://${bridge.host}:${bridge.port}/v1/session/${openPayload.sessionId}/poll`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ timeoutMs: 1_000 }),
  });
  const proposalRequest = (await proposalPoll.json()) as { request?: { requestId?: string; confirmationToken?: string } };
  assert.equal(proposalRequest.request?.requestId, "request-proposal1");
  assert.equal("confirmationToken" in (proposalRequest.request ?? {}), false, "first proposal has no token");
  await fetch(`http://${bridge.host}:${bridge.port}/v1/session/${openPayload.sessionId}/response`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ requestId: "request-proposal1", ok: true, result: { status: "confirmation_required", confirmationId: "proposal-1", summary: "Confirm this operation in PTPP" } }),
  });
  const proposalResult = await actionWithoutConfirmation;
  assert.equal(proposalResult.ok, true);
  assert.equal((proposalResult.result as { status?: string }).status, "confirmation_required");
  assert.equal((proposalResult.result as { confirmationId?: string }).confirmationId, "proposal-1");

  const confirmedRequest = bridge.enqueueToolRequest(openPayload.sessionId, {
    requestId: "request-confirmed1",
    capability: "site.sign_in",
    input: { siteId: "audiences" },
    confirmationToken: "extension-issued-token",
  });
  const confirmedPoll = await fetch(`http://${bridge.host}:${bridge.port}/v1/session/${openPayload.sessionId}/poll`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ timeoutMs: 1_000 }),
  });
  assert.equal((await confirmedPoll.json()).request.confirmationToken, "extension-issued-token", "extension receives the token to validate");
  await fetch(`http://${bridge.host}:${bridge.port}/v1/session/${openPayload.sessionId}/response`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ requestId: "request-confirmed1", ok: false, error: { code: "invalid_confirmation", message: "Approval was not granted" } }),
  });
  assert.equal((await confirmedRequest).error?.code, "invalid_confirmation", "bridge does not bypass extension-owned validation");

  const oversizedRequest = fetch(`http://${bridge.host}:${bridge.port}/v1/session/${openPayload.sessionId}/request`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({
      requestId: "request-large123",
      capability: "site.user_summary",
      input: {},
    }),
  });
  const oversizedPoll = await fetch(`http://${bridge.host}:${bridge.port}/v1/session/${openPayload.sessionId}/poll`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ timeoutMs: 1_000 }),
  });
  assert.equal(oversizedPoll.status, 200);
  const oversizedResponse = await fetch(`http://${bridge.host}:${bridge.port}/v1/session/${openPayload.sessionId}/response`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ requestId: "request-large123", ok: true, result: { tooLarge: "x".repeat(20_000) } }),
  });
  assert.equal(oversizedResponse.status, 413);
  const oversizedResult = await (await oversizedRequest).json();
  assert.equal(oversizedResult.error?.code, "result_too_large");

  const unknownCapability = await fetch(`http://${bridge.host}:${bridge.port}/v1/session/${openPayload.sessionId}/request`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ requestId: "request-unknown1", capability: "site.passwords", input: {} }),
  });
  assert.equal(unknownCapability.status, 400);

  const replacementOpen = await fetch(`http://${bridge.host}:${bridge.port}/v1/session/open`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({
      protocol: 1,
      extensionId: "test-extension",
      extensionVersion: "2.2.0",
      browser: "chrome",
      capabilities: [],
    }),
  });
  assert.equal(replacementOpen.status, 200);
  const replacementPayload = (await replacementOpen.json()) as { sessionId: string };
  const listed = await (await fetch(`http://${bridge.host}:${bridge.port}/v1/sessions`, { headers: { Authorization: "Bearer test-token" } })).json() as { sessions: Array<{ sessionId: string; extensionVersion: string }> };
  assert.deepEqual(listed.sessions.map((item) => item.sessionId), [replacementPayload.sessionId], "a newer extension build replaces the stale same-browser session");
  assert.equal(listed.sessions[0]?.extensionVersion, "2.2.0");

  // Same version reloads replace only the session of the same profile.
  const openWithInstance = async (instanceId: string, browser = "chrome") => {
    const opened = await fetch(`http://${bridge.host}:${bridge.port}/v1/session/open`, {
      method: "POST",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({ protocol: 1, extensionId: "test-extension", extensionVersion: "2.2.0", browser, instanceId, capabilities: [] }),
    });
    assert.equal(opened.status, 200);
    return ((await opened.json()) as { sessionId: string }).sessionId;
  };
  const listIds = async () => ((await (await fetch(`http://${bridge.host}:${bridge.port}/v1/sessions`, { headers: { Authorization: "Bearer test-token" } })).json()) as { sessions: Array<{ sessionId: string }> }).sessions.map((item) => item.sessionId).sort();
  const profileA = await openWithInstance("profileAAAAAAAAAAAAAAAAAAAAAAAAA");
  const profileB = await openWithInstance("profileBBBBBBBBBBBBBBBBBBBBBBBBB");
  const edgeA = await openWithInstance("profileAAAAAAAAAAAAAAAAAAAAAAAAA", "edge");
  assert.equal((await listIds()).includes(replacementPayload.sessionId), true, "a same-version session without instance id is kept");
  const profileAReloaded = await openWithInstance("profileAAAAAAAAAAAAAAAAAAAAAAAAA");
  const ids = await listIds();
  assert.equal(ids.includes(profileA), false, "a reload at the same version replaces that profile's stale session");
  assert.equal(ids.includes(profileAReloaded), true);
  assert.equal(ids.includes(profileB), true, "another profile on the same browser stays connected");
  assert.equal(ids.includes(edgeA), true, "another browser stays connected");
  // Upgrading from a build without instance ids replaces the older session.
  const legacy = await fetch(`http://${bridge.host}:${bridge.port}/v1/session/open`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ protocol: 1, extensionId: "test-extension", extensionVersion: "2.1.9", browser: "firefox", capabilities: [] }),
  });
  const legacyId = ((await legacy.json()) as { sessionId: string }).sessionId;
  const upgraded = await openWithInstance("profileCCCCCCCCCCCCCCCCCCCCCCCCC", "firefox");
  assert.equal((await listIds()).includes(legacyId), false, "the first upgrade with an instance id replaces the older legacy session");
  assert.equal((await listIds()).includes(upgraded), true);
  const badInstance = await fetch(`http://${bridge.host}:${bridge.port}/v1/session/open`, {
    method: "POST",
    headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ protocol: 1, extensionId: "test-extension", extensionVersion: "2.2.0", browser: "chrome", instanceId: "short", capabilities: [] }),
  });
  assert.equal(badInstance.status, 400, "malformed instance ids are rejected");

  // The second poll returns immediately only when the first one is parked.
  // No timing assumption about when the server starts handling either fetch.
  const address = "http://" + bridge.host + ":" + bridge.port;
  const headers = { Authorization: "Bearer test-token", "Content-Type": "application/json" };
  const pollWhileClosing = async () => {
    const response = await fetch(address + "/v1/session/" + profileB + "/poll", {
      method: "POST", headers, body: JSON.stringify({ timeoutMs: 30_000 }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, request: null });
  };
  const polls = [pollWhileClosing(), pollWhileClosing()];
  await Promise.race(polls);

  // The old instance already has the headers, but the body arrives during shutdown.
  const lateOpen = request(address + "/v1/session/open", { method: "POST", headers: { ...headers, Expect: "100-continue" } });
  const reply = once(lateOpen, "response");
  lateOpen.flushHeaders();
  await once(lateOpen, "continue");

  // A second client never completes its body. Its socket must not block restart.
  const stalled = request(address + "/v1/session/open", { method: "POST", headers: { ...headers, Expect: "100-continue" } });
  stalled.flushHeaders();
  await once(stalled, "continue");
  const disconnected = new Promise<void>((resolve, reject) => {
    stalled.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "ECONNRESET") reject(error);
    });
    stalled.once("close", resolve);
  });
  const closing = bridge.close();
  lateOpen.end(JSON.stringify({ protocol: 1, extensionId: "test-extension", extensionVersion: "2.2.0", browser: "chrome", capabilities: [] }));
  const deadline = AbortSignal.timeout(2_000);
  try {
    const [[rejected]] = await Promise.race([
      Promise.all([reply, closing, bridge.close(), disconnected, ...polls]),
      once(deadline, "abort").then(() => assert.fail("shutdown waited for HTTP keep-alive or long-poll timeout")),
    ]);
    rejected.resume();
    assert.equal(rejected.statusCode, 503, "an old instance must not accept a session during shutdown");
  } finally {
    stalled.destroy();
    lateOpen.destroy();
  }
  assert.deepEqual(bridge.listSessions(), []);

  const restarted = await startBridge({ port: bridge.port, token: "restart-token" });
  try {
    const result = await fetch(address + "/v1/sessions", { headers: { Authorization: "Bearer restart-token" } });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { ok: true, sessions: [] });
  } finally {
    await restarted.close();
  }
} finally {
  await bridge.close();
}
console.log("MCP bridge tests passed");
