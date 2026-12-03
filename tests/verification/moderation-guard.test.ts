// Lot 2, C4 — règle de confirmation appliquée par approveProperty et le
// réaffichage (src/lib/queries/admin-verifications.ts), sur la base locale.
// Lancement : set -a; . ./.env.local; set +a;
//   npx tsx --conditions=react-server --test tests/verification/moderation-guard.test.ts
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { getPool } from "../../src/lib/db/pool";
import { getLatestVerifications, requiresModeratorConfirmation } from "../../src/lib/queries/admin-verifications";
import { RULES_VERSION } from "../../src/lib/verification/signals";

const TAG = "TESTC4GARDE";
const pool = getPool();
let owner = "";

async function pending(title: string): Promise<string> {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO properties (owner_id, title, price, property_type, status) VALUES ($1, $2, 50000, 'STUDIO', 'PENDING_REVIEW') RETURNING id`,
    [owner, `${TAG} ${title}`],
  );
  return r.rows[0].id;
}
async function analysis(id: string, status: string, verdict: string | null, rules: string | null) {
  await pool.query(
    `INSERT INTO listing_verifications (property_id, status, verdict, risk_score, rules_version, created_at, completed_at)
     VALUES ($1, $2, $3, 10, $4, clock_timestamp(), clock_timestamp())`,
    [id, status, verdict, rules],
  );
}
const needs = async (id: string) => requiresModeratorConfirmation((await getLatestVerifications([id])).get(id));

before(async () => {
  owner = (await pool.query<{ id: string }>(`SELECT id FROM users WHERE role = 'OWNER' ORDER BY created_at LIMIT 1`)).rows[0]?.id ?? "";
  assert.ok(owner);
  await pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
});
after(async () => {
  await pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
});

describe("confirmation exigée côté serveur", () => {
  it("analyse à jour, règles actuelles, aucun signal grave : pas de confirmation", async () => {
    const id = await pending("propre");
    await analysis(id, "DONE", "OK", RULES_VERSION);
    assert.equal(await needs(id), false);
  });
  it("verdict « suspecte » : confirmation", async () => {
    const id = await pending("suspecte");
    await analysis(id, "DONE", "SUSPECT", RULES_VERSION);
    assert.equal(await needs(id), true);
  });
  it("aucune analyse : confirmation", async () => {
    assert.equal(await needs(await pending("jamais analysée")), true);
  });
  it("analyse en échec ou en cours : confirmation", async () => {
    const a = await pending("échec");
    await analysis(a, "ERROR", null, null);
    assert.equal(await needs(a), true);
    const b = await pending("en cours");
    await analysis(b, "RUNNING", null, null);
    assert.equal(await needs(b), true);
  });
  it("anciennes règles ou contrôles complémentaires en échec (version vide) : confirmation", async () => {
    const a = await pending("règles anciennes");
    await analysis(a, "DONE", "OK", "c3-ancien");
    assert.equal(await needs(a), true);
    const b = await pending("signaux en échec");
    await analysis(b, "DONE", "OK", null);
    assert.equal(await needs(b), true);
  });
  it("analyse périmée : annonce modifiée, ou photo ajoutée après l'analyse", async () => {
    const a = await pending("texte modifié");
    await analysis(a, "DONE", "OK", RULES_VERSION);
    await pool.query(`UPDATE properties SET description = 'Modifiée après analyse, nouveau texte.' WHERE id = $1`, [a]);
    assert.equal(await needs(a), true, "texte modifié");

    const b = await pending("photo ajoutée");
    await analysis(b, "DONE", "OK", RULES_VERSION);
    assert.equal(await needs(b), false);
    await pool.query(`INSERT INTO property_photos (property_id, photo_url, display_order) VALUES ($1, 'https://exemple.test/photo.jpg', 0)`, [b]);
    assert.equal(await needs(b), true, "photo ajoutée après l'analyse");
  });
});
