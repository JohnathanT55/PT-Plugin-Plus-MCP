import assert from "node:assert/strict";
import { waitUntil, withFixture } from "./desktop-fixture.mjs";

// Real elapsed time, no change to the system clock. Optional 8h tab grant check.
const full = process.argv.includes("--eight-hours");
const label = step => console.log(new Date().toISOString(), "PASS", step);
await withFixture(async ({ api, grant, ticket, authorize, bridge }) => {
  const start = Date.now();
  const code = await ticket();
  const first = await bridge("/v1/session/open", {
    protocol: 1, browser: "chrome", extensionVersion: "2.2.0",
    extensionId: "acceptance-fixture", instanceId: "acceptance_profile", capabilities: [],
  });
  const status = () => api("status");
  const sameProcess = async token => {
    const view = await api("status", undefined, 200, token);
    assert.equal(view.running, true);
    assert.ok(view.uptimeSeconds >= (Date.now() - start) / 1000 - 2);
    assert.equal(view.sessions.length, 0);
  };
  assert.equal((await status()).sessions.length, 1);
  assert.ok(first.expiresAt >= start + 600_000 && first.expiresAt <= Date.now() + 600_000);
  label("running with one synthetic profile");
  await waitUntil(start + 62_000);
  await api("auth", { code }, 401);
  assert.equal((await status()).sessions.length, 1);
  label("unused launch link expired after 60s, existing page still active");
  await waitUntil(first.expiresAt - 15_000);
  assert.equal((await status()).sessions.length, 1);
  label("profile still visible before ten minutes");
  await waitUntil(first.expiresAt + 3_000);
  await sameProcess(grant);
  label("inactive profile expired after ten minutes without a service restart");
  if (full) {
    await waitUntil(start + 8 * 3600_000 - 60_000);
    await sameProcess(grant);
    label("original management tab still active one minute before expiry");
    await waitUntil(start + 8 * 3600_000 + 4_000);
    await api("status", undefined, 401, grant);
    await sameProcess(await authorize(await ticket()));
    label("eight-hour tab expired, new tray link restored access without restarting");
  }
});
