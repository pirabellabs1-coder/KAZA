/**
 * Limitation anti-abus (fenêtre glissante en mémoire).
 *   npx tsx --conditions=react-server --test tests/security/rate-limit.test.ts
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { rateLimit } from "../../src/lib/security/rate-limit";

describe("rateLimit", () => {
  it("autorise jusqu'à la limite puis refuse", async () => {
    const key = `u-${Date.now()}`;
    for (let i = 0; i < 5; i++) assert.equal(await rateLimit("test-a", 5, 60_000, key), true);
    assert.equal(await rateLimit("test-a", 5, 60_000, key), false);
    assert.equal(await rateLimit("test-a", 5, 60_000, key), false);
  });

  it("compte séparément chaque action et chaque sujet", async () => {
    const key = `v-${Date.now()}`;
    assert.equal(await rateLimit("test-b", 1, 60_000, key), true);
    assert.equal(await rateLimit("test-b", 1, 60_000, key), false);
    assert.equal(await rateLimit("test-c", 1, 60_000, key), true);
    assert.equal(await rateLimit("test-b", 1, 60_000, `${key}-autre`), true);
  });

  it("rouvre après la fenêtre", async () => {
    const key = `w-${Date.now()}`;
    assert.equal(await rateLimit("test-d", 1, 150, key), true);
    assert.equal(await rateLimit("test-d", 1, 150, key), false);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(await rateLimit("test-d", 1, 150, key), true);
  });
});
