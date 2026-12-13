import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { request, type ServerResponse } from "node:http";
import * as nodeModule from "node:module";

// Synchronous module hooks are available in Node 22.15+. Older 22.x versions
// still run the protocol and lifecycle tests below.
const loaded = new Set<string>();
const hooks = nodeModule.registerHooks?.({
  load(url, context, next) {
    loaded.add(url);
    return next(url, context);
  },
});
const { startBridge } = await import("../src/bridge.js");

function checkLazyImports(excluded: RegExp) {
  if (hooks) assert.deepEqual([...loaded].filter((url) => excluded.test(url)), [], "unused bridge dependencies loaded eagerly");
}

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
  checkLazyImports(/@modelcontextprotocol|\/zod\/|\/src\/(?:ai|assistantTools|mcp|protocol)\.[jt]s$/);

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
  const firstSeen = bridge.listSessions()[0];
  assert.equal(firstSeen.lastSeenAt, firstSeen.openedAt);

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
  checkLazyImports(/@modelcontextprotocol|\/src\/(?:ai|assistantTools|mcp)\.[jt]s$/);
  const active = bridge.listSessions()[0];
  assert(active.lastSeenAt! >= active.openedAt);
  assert.equal(active.expiresAt - active.lastSeenAt!, 10 * 60_000);

  // A response can arrive before a poll reads an item. Do not replay it later.
  const base = `http://${bridge.host}:${bridge.port}/v1/session/${openPayload.sessionId}`;
  const post = async (action: string, payload: unknown) => fetch(base + "/" + action, {
    method: "POST", headers: { Authorization: "Bearer test-token" }, body: JSON.stringify(payload),
  });
  const queued = bridge.enqueueToolRequest(openPayload.sessionId, {
    requestId: "early-response", capability: "site.user_summary", input: {},
  });
  assert.equal((await post("response", { requestId: "early-response", ok: true })).status, 200);
  assert.equal((await queued).ok, true);
  assert.equal((await (await post("poll", { timeoutMs: 1 })).json()).request, null);

  // When one poll is parked a concurrent poll is answered immediately.
  // Disconnect both clients, then ensure no abandoned waiter consumes the next request.
  const disconnect = new AbortController();
  const closed: Array<Promise<unknown>> = [];
  const requests = channel("http.server.request.start");
  const watchPoll = (message: unknown) => {
    const { response } = message as { response: ServerResponse };
    closed.push(once(response, "close"));
  };
  requests.subscribe(watchPoll);
  const parked = [1, 2].map(async () => {
    try {
      const response = await fetch(base + "/poll", {
        method: "POST", headers: { Authorization: "Bearer test-token" },
        body: JSON.stringify({ timeoutMs: 30_000 }), signal: disconnect.signal,
      });
      assert.equal((await response.json()).request, null);
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) throw error;
    }
  });
  try {
    await Promise.race(parked);
  } finally {
    disconnect.abort();
    requests.unsubscribe(watchPoll);
  }
  await Promise.all(parked);
  assert.equal(closed.length, 2);
  await Promise.all(closed);
  const awaitingReplacement = bridge.enqueueToolRequest(openPayload.sessionId, {
    requestId: "profile-reload", capability: "site.user_summary", input: {},
  });
  assert.equal((await (await post("poll", { timeoutMs: 100 })).json()).request.requestId, "profile-reload");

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
  assert.equal((await awaitingReplacement).error?.code, "session_closed", "replacing a session releases pending requests immediately");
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

  // Stub the upstream only. The local HTTP requests still run through the real bridge.
  const localFetch = globalThis.fetch;
  let notifyAiStart!: () => void;
  const aiStart = new Promise<void>((resolve) => { notifyAiStart = resolve; });
  const failSlow = once(AbortSignal.timeout(3_000), "abort").then(() => { throw new Error("session close did not cancel AI"); });
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), "https://example.test/v1/chat/completions");
    const signal = options!.signal!;
    notifyAiStart();
    return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  };
  try {
    const auth = { Authorization: "Bearer test-token" };
    const assistant = localFetch(`http://${bridge.host}:${bridge.port}/v1/assistant`, {
      method: "POST", headers: auth, body: JSON.stringify({ mode: "assist", sessionId: edgeA, prompt: "test" }),
    });
    await Promise.race([aiStart, failSlow]);
    checkLazyImports(/@modelcontextprotocol|\/src\/mcp\.[jt]s$/);
    const closeEdge = await localFetch(`http://${bridge.host}:${bridge.port}/v1/session/${edgeA}/close`, { method: "POST", headers: auth });
    assert.equal(closeEdge.status, 200);
    const canceled = await Promise.race([assistant, failSlow]);
    assert.equal(canceled.status, 400);
    assert.match((await canceled.json()).error, /已取消/);
  } finally {
    globalThis.fetch = localFetch;
  }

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
  hooks?.deregister();
  await bridge.close();
}
console.log("MCP bridge tests passed");
