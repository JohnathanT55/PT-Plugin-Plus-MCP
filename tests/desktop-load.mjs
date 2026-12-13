import assert from "node:assert/strict";
import { withFixture } from "./desktop-fixture.mjs";

const capability = "ptpp.fixture";
const descriptor = {
  id: capability, version: 1, kind: "query", description: "Test-only echo",
  sensitivity: "public", confirmation: "none",
};
const identities = ["first", "second", "third", "fourth"];
await withFixture(async ({ bridge, api }) => {
  const open = async name => {
    const row = await bridge("/v1/session/open", {
      protocol: 1, browser: name === "fourth" ? "edge" : "chrome",
      extensionVersion: "2.2.0", extensionId: "synthetic-extension",
      instanceId: "synthetic_profile_" + name, capabilities: [descriptor],
    });
    assert.ok(row.ok);
    return (action, body, expected, timeout) =>
      bridge("/v1/session/" + row.sessionId + "/" + action, body, expected, undefined, timeout);
  };

  let primary = await open(identities[0]);
  // The first result must be queue_full and all other calls must complete
  // when the synthetic profile is replaced. No reliance on HTTP request order.
  const queued = Array.from({ length: 33 }, (_, n) =>
    primary("request", { capability, input: { n } }, 409).then(res => res.error.code));
  assert.equal(await Promise.race(queued), "queue_full");
  primary = await open(identities[0]);
  const errors = await Promise.all(queued);
  assert.equal(errors.filter(v => v === "queue_full").length, 1);
  assert.equal(errors.filter(v => v === "session_closed").length, 32);
  assert.equal((await api("status")).sessions.length, 1);
  console.log("PASS 32 pending, one over capacity, all released on profile replacement");

  let count = 0;
  const rounds = 50;
  const batchSize = 8;
  const started = Date.now();
  const task = async name => {
    for (let round = 0; round < rounds; ++round) {
      const call = await open(name);
      const requests = Array.from({ length: batchSize }, (_, n) => ({ name, round, n }));
      const receiver = async () => {
        const received = [];
        for (let i = 0; i < batchSize; i++) {
          const { request } = await call("poll", { timeoutMs: 4000 });
          assert.ok(request);
          assert.equal(request.input.name, name);
          assert.equal(request.input.round, round);
          received.push(request);
        }
        // Replies in reverse order must still reach their own client.
        await Promise.all(received.reverse().map(req =>
          call("response", { requestId: req.requestId, ok: true, result: req.input })));
      };
      await Promise.all([receiver(), ...requests.map(async input => {
        const { result } = await call("request", { capability, input });
        assert.deepEqual(result, input);
        count++;
      })]);
    }
  };
  await Promise.all(identities.map(task));
  assert.equal(count, rounds * batchSize * identities.length);
  assert.equal((await api("status")).sessions.length, identities.length);
  console.log("PASS", count, "paired reads,", rounds * identities.length, "opens, four synthetic profiles,",
    Date.now() - started, "ms");

  assert.ok((await api("service", { action: "restart" })).running);
  assert.equal((await api("status")).sessions.length, 0);
  primary = await open(identities[0]);
  const now = Date.now();
  const timedOut = await primary("request", { capability, input: {} }, 409, 60_000);
  assert.ok(Date.now() - now >= 44_500);
  assert.equal(timedOut.error.code, "timeout");
  assert.equal((await primary("poll", { timeoutMs: 50 })).request, null);
  const result = primary("request", { capability, input: {} });
  const { request } = await primary("poll", { timeoutMs: 1500 });
  await primary("response", { requestId: request.requestId, ok: true, result: { recovered: true } });
  assert.equal((await result).result.recovered, true);
  await primary("close", {});
  assert.equal((await api("status")).sessions.length, 0);
  console.log("PASS 45s timeout removed expired work, subsequent request and close succeeded");
});
