/**
 * Fraîcheur des annonces : rappel à 14 jours, retrait à 30 jours.
 *   DATABASE_URL=... npx tsx --conditions=react-server --test tests/listings-freshness.test.ts
 * Crée trois annonces de test puis les supprime.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { getPool } from "../src/lib/db/pool";
import { runListingFreshness } from "../src/lib/listings/freshness";

const TAG = `TEST-FRESH-${Date.now()}`;
const ids: Record<string, string> = {};

async function status(id: string) {
  const r = await getPool().query(
    `SELECT status::text AS status, availability_reminded_at IS NOT NULL AS reminded FROM properties WHERE id = $1`,
    [id],
  );
  return r.rows[0] as { status: string; reminded: boolean };
}

describe("runListingFreshness", () => {
  before(async () => {
    delete process.env.RESEND_API_KEY;
    const pool = getPool();
    // Les autres annonces de la base de test sont rendues « fraîches ».
    await pool.query(`UPDATE properties SET availability_confirmed_at = NOW() WHERE status = 'AVAILABLE'`);
    const owner = (await pool.query<{ id: string }>(`SELECT id FROM users ORDER BY created_at LIMIT 1`)).rows[0].id;
    for (const [key, days] of [["fresh", 3], ["stale", 20], ["dead", 45]] as const) {
      const r = await pool.query<{ id: string }>(
        // Annonces en ligne = validées (garde-fou 00080).
        `INSERT INTO properties (owner_id, title, price, property_type, status, approved_at, availability_confirmed_at)
         VALUES ($1, $2, 100000, 'APARTMENT', 'AVAILABLE', NOW() - INTERVAL '60 days', NOW() - ($3::int * INTERVAL '1 day')) RETURNING id`,
        [owner, `${TAG} ${key}`, days],
      );
      ids[key] = r.rows[0].id;
    }
  });

  after(async () => {
    const pool = getPool();
    await pool.query(`DELETE FROM notifications WHERE metadata->>'event' LIKE ANY($1)`, [Object.values(ids).map((i) => `listing:${i}:%`)]);
    await pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
    await pool.end();
  });

  it("rappelle à 14 jours, retire à 30 jours, laisse les annonces récentes", async () => {
    const out = await runListingFreshness();
    assert.deepEqual(out, { reminded: 1, expired: 1 });
    assert.deepEqual(await status(ids.fresh), { status: "AVAILABLE", reminded: false });
    assert.deepEqual(await status(ids.stale), { status: "AVAILABLE", reminded: true });
    assert.equal((await status(ids.dead)).status, "UNAVAILABLE");
  });

  it("ne rappelle qu'une fois et trace le retrait dans l'historique", async () => {
    const again = await runListingFreshness();
    assert.deepEqual(again, { reminded: 0, expired: 0 });
    const h = await getPool().query(
      `SELECT old_value, new_value FROM property_history WHERE property_id = $1 AND field = 'status'`,
      [ids.dead],
    );
    assert.deepEqual(h.rows, [{ old_value: "AVAILABLE", new_value: "UNAVAILABLE" }]);
  });
});
