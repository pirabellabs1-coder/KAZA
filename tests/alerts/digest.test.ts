// Lot 2, C2 — tâche quotidienne des alertes (intégration, base locale).
// Lancement : set -a; . ./.env.local; set +a;
//   npx tsx --conditions=react-server --test tests/alerts/digest.test.ts
// Aucun e-mail réel : sans RESEND_API_KEY, l'envoi est seulement journalisé.
// Données de test préfixées puis supprimées ; préférences restaurées.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

delete process.env.RESEND_API_KEY;
process.env.ALERTS_UNSUBSCRIBE_SECRET = "test-secret-de-test-tres-long-0123456789abcdef";

import { runSearchAlerts } from "../../src/lib/alerts/digest";
import { getPool } from "../../src/lib/db/pool";
import { searchPublicPropertyIds } from "../../src/lib/queries/property-search";
import { canonicalCriteria, criteriaHash } from "../../src/lib/search/criteria";
import { parseSearchParams } from "../../src/lib/search/params";

const TAG = "TESTC2ALERTE";
const pool = getPool();
let owner = "";
let alice = ""; // e-mail d'alerte activé
let bob = ""; // a désactivé les e-mails d'alerte
let bobPrefs: unknown = null;

async function listing(title: string, approvedMinutesAgo: number, city = "Cotonou"): Promise<string> {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO properties (owner_id, title, price, property_type, city, country_code, status, approved_at)
     VALUES ($1, $2, 60000, 'STUDIO', $3, 'BJ', 'DRAFT', NULL) RETURNING id`,
    [owner, `${TAG} ${title}`, city],
  );
  await pool.query(
    `UPDATE properties SET status = 'AVAILABLE', approved_at = NOW() - ($2::int * INTERVAL '1 minute') WHERE id = $1`,
    [r.rows[0].id, approvedMinutesAgo],
  );
  return r.rows[0].id;
}

async function alert(userId: string, windowMinutesAgo: number): Promise<string> {
  const criteria = canonicalCriteria(parseSearchParams({ country: "BJ", city: "cotonou", q: TAG }));
  const r = await pool.query<{ id: string }>(
    `INSERT INTO saved_searches (user_id, label, criteria, criteria_hash, is_alert, frequency, last_notified_at)
     VALUES ($1, $2, $3, $4, TRUE, 'daily', NOW() - ($5::int * INTERVAL '1 minute')) RETURNING id`,
    [userId, `${TAG} alerte`, criteria, criteriaHash(criteria), windowMinutesAgo],
  );
  return r.rows[0].id;
}

const matches = async (alertId: string) =>
  (
    await pool.query<{ property_id: string; digest_sent_at: Date | null; last_error: string | null }>(
      `SELECT property_id, digest_sent_at, last_error FROM saved_search_matches WHERE saved_search_id = $1`,
      [alertId],
    )
  ).rows;
const notifs = async (userId: string) =>
  Number(
    (
      await pool.query<{ n: string }>(
        `SELECT count(*) AS n FROM notifications WHERE user_id = $1 AND metadata->>'kind' = 'search_alert' AND created_at > NOW() - INTERVAL '10 minutes'`,
        [userId],
      )
    ).rows[0].n,
  );

async function cleanup() {
  await pool.query(`DELETE FROM saved_searches WHERE label LIKE $1`, [`${TAG}%`]);
  await pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
  await pool.query(
    `DELETE FROM notifications WHERE metadata->>'kind' = 'search_alert' AND user_id = ANY($1::uuid[]) AND created_at > NOW() - INTERVAL '1 hour'`,
    [[alice, bob].filter(Boolean)],
  );
}

before(async () => {
  const pick = async (sql: string) => (await pool.query<{ id: string }>(sql)).rows[0]?.id ?? "";
  owner = await pick(`SELECT id FROM users WHERE role = 'OWNER' ORDER BY created_at LIMIT 1`);
  alice = await pick(`SELECT id FROM users WHERE role IN ('TENANT','STUDENT') AND email IS NOT NULL ORDER BY created_at LIMIT 1`);
  bob = await pick(
    `SELECT id FROM users WHERE role IN ('TENANT','STUDENT') AND email IS NOT NULL AND id <> '${alice}' ORDER BY created_at LIMIT 1`,
  );
  assert.ok(owner && alice && bob, "comptes de test manquants (OWNER + 2 locataires)");
  bobPrefs = (await pool.query(`SELECT notification_prefs FROM users WHERE id = $1`, [bob])).rows[0].notification_prefs;
  await pool.query(`UPDATE users SET notification_prefs = jsonb_set(COALESCE(notification_prefs,'{}'::jsonb), '{alerts}', '{"email":false,"push":false,"sms":false}') WHERE id = $1`, [bob]);
  await cleanup();
});

after(async () => {
  await cleanup();
  await pool.query(`UPDATE users SET notification_prefs = $2 WHERE id = $1`, [bob, bobPrefs]);
});

describe("tâche des alertes de recherche", () => {
  let aliceAlert = "";
  let bobAlert = "";
  let fresh = "";
  let old = "";
  let elsewhere = "";
  let hidden = "";

  it("prépare : alertes ouvertes il y a 60 min, annonces avant/après/ailleurs", async () => {
    aliceAlert = await alert(alice, 60);
    bobAlert = await alert(bob, 60);
    fresh = await listing("nouvelle", 10); // dans la fenêtre
    old = await listing("ancienne", 120); // avant la fenêtre
    elsewhere = await listing("ailleurs", 10, "Parakou"); // autre ville
    hidden = await listing("masquée", 5);
    // Masquée après validation : ne doit jamais partir.
    await pool.query(`UPDATE properties SET status = 'UNAVAILABLE', approved_at = NULL WHERE id = $1`, [hidden]);
  });

  it("1er passage : seule la nouvelle annonce de la ville correspond ; e-mail pour Alice, interne seulement pour Bob", async () => {
    const r = await runSearchAlerts();
    assert.equal(r.alertErrors, 0);
    const a = await matches(aliceAlert);
    assert.deepEqual(a.map((m) => m.property_id), [fresh]);
    assert.ok(a[0].digest_sent_at, "marquée envoyée");
    assert.ok(!a.some((m) => [old, elsewhere, hidden].includes(m.property_id)));
    assert.ok(r.emailsSent >= 1, "e-mail d'Alice (journalisé, sans clé Resend)");
    assert.ok(r.inAppOnly >= 1, "Bob : e-mails d'alerte désactivés");
    assert.equal(await notifs(alice), 1);
    assert.equal(await notifs(bob), 1);
    const b = await matches(bobAlert);
    assert.deepEqual(b.map((m) => m.property_id), [fresh]);
    assert.ok(b[0].digest_sent_at, "Bob : correspondance traitée sans e-mail");
    const w = await pool.query<{ ok: boolean }>(
      // Fin de fenêtre = passage − 5 min (marge de validation).
      `SELECT last_notified_at BETWEEN NOW() - INTERVAL '6 minutes' AND NOW() - INTERVAL '4 minutes' AS ok FROM saved_searches WHERE id = $1`,
      [aliceAlert],
    );
    assert.equal(w.rows[0].ok, true, "fenêtre avancée");
  });

  it("2e passage : aucune nouvelle correspondance, aucun nouvel envoi (pas de doublon)", async () => {
    await runSearchAlerts();
    assert.equal((await matches(aliceAlert)).length, 1);
    assert.equal(await notifs(alice), 1);
  });

  it("une annonce devenue non publique avant l'envoi n'est jamais envoyée", async () => {
    const later = await listing("retirée", 1);
    await pool.query(`INSERT INTO saved_search_matches (saved_search_id, property_id) VALUES ($1, $2)`, [aliceAlert, later]);
    await pool.query(`UPDATE properties SET status = 'UNAVAILABLE', approved_at = NULL WHERE id = $1`, [later]);
    const r = await runSearchAlerts();
    assert.ok(r.skippedNotPublic >= 1);
    const m = (await matches(aliceAlert)).find((x) => x.property_id === later)!;
    assert.equal(m.last_error, "annonce non publique");
    assert.equal(await notifs(alice), 1, "aucune notification pour une annonce retirée");
  });

  it("un récapitulatif par jour au plus : une nouvelle annonce attend le lendemain", async () => {
    // Fenêtre rouverte 30 min en arrière ; annonce validée il y a 10 min
    // (la fenêtre se ferme 5 min avant le passage).
    await pool.query(`UPDATE saved_searches SET last_notified_at = NOW() - INTERVAL '30 minutes' WHERE id = $1`, [aliceAlert]);
    const next = await listing("suivante", 10);
    const r = await runSearchAlerts();
    assert.ok(r.deferred >= 1);
    const m = (await matches(aliceAlert)).find((x) => x.property_id === next)!;
    assert.equal(m.digest_sent_at, null, "gardée pour le prochain récapitulatif");
  });

  it("annonce validée il y a moins de 5 min : laissée pour la fenêtre suivante", async () => {
    await pool.query(`UPDATE saved_searches SET last_notified_at = NOW() - INTERVAL '30 minutes' WHERE id = $1`, [bobAlert]);
    const tooRecent = await listing("trop récente", 1);
    await runSearchAlerts();
    assert.ok(!(await matches(bobAlert)).some((m) => m.property_id === tooRecent));
  });

  it("alerte créée avant C2 (jamais traitée) : aucun historique envoyé, la fenêtre démarre", async () => {
    const criteria = canonicalCriteria(parseSearchParams({ country: "BJ", city: "cotonou", q: TAG }));
    const legacy = (
      await pool.query<{ id: string }>(
        `INSERT INTO saved_searches (user_id, label, criteria, is_alert, created_at, last_notified_at)
         VALUES ($1, $2, $3, TRUE, NOW() - INTERVAL '90 days', NULL) RETURNING id`,
        [owner, `${TAG} ancienne alerte`, criteria],
      )
    ).rows[0].id;
    await runSearchAlerts();
    assert.equal((await matches(legacy)).length, 0, "aucune annonce ancienne envoyée");
    const w = await pool.query<{ ok: boolean }>(`SELECT last_notified_at IS NOT NULL AS ok FROM saved_searches WHERE id = $1`, [legacy]);
    assert.equal(w.rows[0].ok, true, "fenêtre ouverte");
  });

  it("filtre « mises en avant » : un boost d'un autre compte est bien pris en compte", async () => {
    const boosted = await listing("sponsorisée", 10);
    await pool.query(
      `INSERT INTO property_boosts (property_id, user_id, plan, amount, ends_at) VALUES ($1, $2, 'TEST', 0, NOW() + INTERVAL '1 day')`,
      [boosted, owner],
    );
    try {
      const ids = await searchPublicPropertyIds({ q: TAG, boostedOnly: true });
      assert.deepEqual(ids, [boosted]);
    } finally {
      await pool.query(`DELETE FROM property_boosts WHERE property_id = $1`, [boosted]);
    }
  });

  it("isolation entre comptes : Bob ne lit ni les recherches ni les correspondances d'Alice", async () => {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL ROLE authenticated");
      await c.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [bob]);
      const s = await c.query(`SELECT count(*)::int AS n FROM saved_searches WHERE id = $1`, [aliceAlert]);
      const m = await c.query(`SELECT count(*)::int AS n FROM saved_search_matches WHERE saved_search_id = $1`, [aliceAlert]);
      const own = await c.query(`SELECT count(*)::int AS n FROM saved_search_matches WHERE saved_search_id = $1`, [bobAlert]);
      assert.equal(s.rows[0].n, 0);
      assert.equal(m.rows[0].n, 0);
      assert.ok(own.rows[0].n >= 1, "Bob lit ses propres correspondances");
      await assert.rejects(
        c.query(`INSERT INTO saved_search_matches (saved_search_id, property_id) VALUES ($1, $2)`, [bobAlert, old]),
        /row-level security|permission denied/,
      );
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("index unique : une même recherche n'est enregistrée qu'une fois par utilisateur", async () => {
    const criteria = canonicalCriteria(parseSearchParams({ country: "BJ", city: "cotonou", q: TAG }));
    await assert.rejects(
      pool.query(
        `INSERT INTO saved_searches (user_id, label, criteria, criteria_hash) VALUES ($1, $2, $3, $4)`,
        [alice, `${TAG} doublon`, criteria, criteriaHash(criteria)],
      ),
      /saved_searches_user_criteria_uidx/,
    );
  });
});
