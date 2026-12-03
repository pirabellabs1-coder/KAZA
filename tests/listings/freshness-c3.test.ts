// Lot 2, C3 — fraîcheur : état « à confirmer » à 14 jours, retrait à 30 jours,
// historique append-only, déclassement dans la recherche.
// Lancement : set -a; . ./.env.local; set +a;
//   npx tsx --conditions=react-server --test tests/listings/freshness-c3.test.ts
// Base locale. Données de test préfixées puis supprimées.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

delete process.env.RESEND_API_KEY;

import { getPool } from "../../src/lib/db/pool";
import {
  freshnessDeadlines,
  isAwaitingConfirmation,
  latestAvailabilityEvents,
  resetAvailability,
  runListingFreshness,
} from "../../src/lib/listings/freshness";
import { searchPublicProperties } from "../../src/lib/queries/property-search";

const TAG = "TESTC3FRAICHEUR";
const DAY = 86_400_000;
const pool = getPool();
const ids: Record<string, string> = {};
let owner = "";

describe("règle « à confirmer » (heure du Bénin, UTC+1)", () => {
  // 10 décembre 2026, 8 h à Cotonou.
  const now = new Date("2026-12-10T08:00:00+01:00");
  const ago = (d: number) => new Date(now.getTime() - d * DAY);
  it("J-13 : non ; J-14 pile : oui ; J-15 : oui", () => {
    assert.equal(isAwaitingConfirmation(ago(13), now), false);
    assert.equal(isAwaitingConfirmation(new Date(ago(14).getTime() + 1000), now), false, "une seconde avant J-14");
    assert.equal(isAwaitingConfirmation(ago(14), now), true);
    assert.equal(isAwaitingConfirmation(ago(15), now), true);
  });
  it("sans date fiable : à confirmer (jamais de confirmation inventée)", () => {
    assert.equal(isAwaitingConfirmation(null, now), true);
    assert.equal(isAwaitingConfirmation("pas-une-date", now), true);
    assert.equal(freshnessDeadlines(null), null);
  });
  it("échéances : 14 et 30 jours après la confirmation", () => {
    const d = freshnessDeadlines(ago(0))!;
    assert.equal(d.staleAt.getTime() - now.getTime(), 14 * DAY);
    assert.equal(d.expireAt.getTime() - now.getTime(), 30 * DAY);
  });
});

async function listing(key: string, confirmedDaysAgo: number | null, price = 70000): Promise<string> {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO properties (owner_id, title, price, property_type, city, country_code, status, approved_at)
     VALUES ($1, $2, $3, 'STUDIO', 'Cotonou', 'BJ', 'DRAFT', NULL) RETURNING id`,
    [owner, `${TAG} ${key}`, price],
  );
  const id = r.rows[0].id;
  // Dates calculées avec la même horloge que la tâche (Node), marge d'une minute
  // au-delà du seuil : le test ne dépend pas d'un écart d'horloge avec la base.
  const confirmed = confirmedDaysAgo === null ? null : new Date(Date.now() - confirmedDaysAgo * DAY - 60_000);
  await pool.query(
    `UPDATE properties SET status = 'AVAILABLE', approved_at = NOW() - INTERVAL '60 days',
            availability_confirmed_at = $2, availability_reminded_at = NULL
      WHERE id = $1`,
    [id, confirmed],
  );
  ids[key] = id;
  return id;
}

const row = async (key: string) =>
  (
    await pool.query<{ status: string; reminded: boolean }>(
      `SELECT status::text, availability_reminded_at IS NOT NULL AS reminded FROM properties WHERE id = $1`,
      [ids[key]],
    )
  ).rows[0];
const events = async (key: string) =>
  (
    await pool.query<{ event: string }>(
      `SELECT event FROM listing_availability_events WHERE property_id = $1 ORDER BY occurred_at, id`,
      [ids[key]],
    )
  ).rows.map((r) => r.event);

before(async () => {
  owner = (await pool.query<{ id: string }>(`SELECT id FROM users WHERE role = 'OWNER' ORDER BY created_at LIMIT 1`)).rows[0]?.id ?? "";
  assert.ok(owner, "compte OWNER manquant");
  await pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
});

after(async () => {
  await pool.query(`DELETE FROM notifications WHERE body LIKE $1 OR title LIKE $1`, [`%${TAG}%`]);
  await pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
});

describe("tâche quotidienne (14 / 30 jours)", () => {
  it("prépare : confirmées il y a 13, 14, 15, 29, 30 et 31 jours", async () => {
    for (const d of [13, 14, 15, 29, 30, 31]) await listing(`J${d}`, d);
  });

  it("1er passage : rappel de J-14 à J-29, retrait à J-30 et J-31, rien à J-13", async () => {
    const r = await runListingFreshness(500);
    assert.ok(r.reminded >= 3 && r.expired >= 2, JSON.stringify(r));
    assert.deepEqual(await row("J13"), { status: "AVAILABLE", reminded: false });
    for (const k of ["J14", "J15", "J29"]) {
      assert.deepEqual(await row(k), { status: "AVAILABLE", reminded: true }, k);
      assert.deepEqual(await events(k), ["REMINDED"], k);
    }
    for (const k of ["J30", "J31"]) {
      assert.equal((await row(k)).status, "UNAVAILABLE", k);
      assert.deepEqual(await events(k), ["EXPIRED"], k);
    }
    assert.deepEqual(await events("J13"), []);
  });

  it("2e passage : aucun doublon (rappel unique, retrait unique)", async () => {
    await runListingFreshness(500);
    for (const k of ["J14", "J15", "J29"]) assert.deepEqual(await events(k), ["REMINDED"], k);
    for (const k of ["J30", "J31"]) assert.deepEqual(await events(k), ["EXPIRED"], k);
  });

  it("le dernier événement distingue un retrait automatique d'une mise hors marché", async () => {
    const last = await latestAvailabilityEvents([ids.J30, ids.J13]);
    assert.equal(last.get(ids.J30), "EXPIRED");
    assert.equal(last.has(ids.J13), false);
  });

  it("confirmation à J-15 : la fraîcheur repart, plus de rappel au passage suivant", async () => {
    await resetAvailability(ids.J15, "CONFIRMED", owner, "owner");
    const r = await pool.query<{ fresh: boolean; reminded: boolean }>(
      `SELECT availability_confirmed_at > NOW() - INTERVAL '1 minute' AS fresh, availability_reminded_at IS NOT NULL AS reminded
         FROM properties WHERE id = $1`,
      [ids.J15],
    );
    assert.deepEqual(r.rows[0], { fresh: true, reminded: false });
    await runListingFreshness(500);
    assert.deepEqual(await events("J15"), ["REMINDED", "CONFIRMED"]);
    const e = await pool.query<{ actor_id: string; confirmed_before: Date | null }>(
      `SELECT actor_id, confirmed_before FROM listing_availability_events WHERE property_id = $1 AND event = 'CONFIRMED'`,
      [ids.J15],
    );
    assert.equal(e.rows[0].actor_id, owner);
    assert.ok(e.rows[0].confirmed_before, "date avant/après tracée");
  });

  it("annonce sans date fiable : ni rappel ni retrait automatique (aucune date inventée)", async () => {
    await listing("SANSDATE", null);
    await runListingFreshness(500);
    assert.deepEqual(await row("SANSDATE"), { status: "AVAILABLE", reminded: false });
  });
});

describe("bornes exactes (heure injectée) et exécutions concurrentes", () => {
  it("J-30 pile retiré, J-30 moins une seconde seulement rappelé ; J-14 pile rappelé", async () => {
    const now = new Date(Date.now() + 1000);
    const set = (key: string, ms: number) =>
      pool.query(`UPDATE properties SET availability_confirmed_at = $2, availability_reminded_at = NULL, status = 'AVAILABLE' WHERE id = $1`, [ids[key], new Date(now.getTime() - ms)]);
    await listing("B30", 1);
    await listing("B30MOINS", 1);
    await listing("B14", 1);
    await set("B30", 30 * DAY);
    await set("B30MOINS", 30 * DAY - 1000);
    await set("B14", 14 * DAY);
    await runListingFreshness(500, now);
    assert.equal((await row("B30")).status, "UNAVAILABLE");
    assert.deepEqual(await row("B30MOINS"), { status: "AVAILABLE", reminded: true });
    assert.deepEqual(await row("B14"), { status: "AVAILABLE", reminded: true });
  });

  it("deux passages simultanés : un seul retrait et un seul événement", async () => {
    await listing("PARALLELE", 40);
    await Promise.all([runListingFreshness(500), runListingFreshness(500)]);
    assert.deepEqual(await events("PARALLELE"), ["EXPIRED"]);
  });

  it("confirmation refusée si l'annonce n'est plus en ligne ou appartient à un autre compte", async () => {
    const other = (await pool.query<{ id: string }>(`SELECT id FROM users WHERE id <> $1 ORDER BY created_at LIMIT 1`, [owner])).rows[0].id;
    assert.equal(await resetAvailability(ids.PARALLELE, "CONFIRMED", owner, "owner", { ownerId: owner, requireStatus: "AVAILABLE" }), false, "retirée");
    assert.equal(await resetAvailability(ids.J13, "CONFIRMED", other, "owner", { ownerId: other, requireStatus: "AVAILABLE" }), false, "autre compte");
    assert.deepEqual(await events("J13"), [], "aucun événement écrit");
  });

  it("validation par la modération : RESET_ON_APPROVAL, date remise à zéro, date avant/après tracée", async () => {
    assert.equal(await resetAvailability(ids.J29, "RESET_ON_APPROVAL", null, "moderation"), true);
    const e = await pool.query<{ ok: boolean }>(
      `SELECT confirmed_after > confirmed_before AS ok FROM listing_availability_events WHERE property_id = $1 AND event = 'RESET_ON_APPROVAL'`,
      [ids.J29],
    );
    assert.equal(e.rows[0].ok, true);
  });
});

describe("déclassement dans la recherche (aucun badge public)", () => {
  it("à prix égal, l'annonce confirmée passe avant l'annonce « à confirmer »", async () => {
    const stale = await listing("TRI_ANCIENNE", 20, 55555);
    const fresh = await listing("TRI_RECENTE", 1, 55555);
    const byPrice = await searchPublicProperties({ q: `${TAG} TRI_`, sort: "price-asc" });
    assert.deepEqual(byPrice.items.map((i) => i.id), [fresh, stale]);
    const relevance = await searchPublicProperties({ q: `${TAG} TRI_` });
    assert.deepEqual(relevance.items.map((i) => i.id), [fresh, stale]);
  });

  it("le tri demandé reste prioritaire : une annonce moins chère mais à confirmer reste devant", async () => {
    const cheapStale = await listing("PRIX_ANCIENNE", 20, 10000);
    const dearFresh = await listing("PRIX_RECENTE", 1, 90000);
    const r = await searchPublicProperties({ q: `${TAG} PRIX_`, sort: "price-asc" });
    assert.deepEqual(r.items.map((i) => i.id), [cheapStale, dearFresh]);
  });

  it("une annonce à confirmer reste visible (déclassée, pas retirée)", async () => {
    const r = await searchPublicProperties({ q: `${TAG} J29` });
    assert.equal(r.total, 1);
  });
});

describe("historique append-only", () => {
  it("un utilisateur ne peut ni écrire ni modifier l'historique ; il lit celui de ses annonces", async () => {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL ROLE authenticated");
      await c.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [owner]);
      const own = await c.query(`SELECT count(*)::int AS n FROM listing_availability_events WHERE property_id = $1`, [ids.J14]);
      assert.ok(own.rows[0].n >= 1);
      await assert.rejects(
        c.query(`INSERT INTO listing_availability_events (property_id, event) VALUES ($1, 'CONFIRMED')`, [ids.J14]),
        /permission denied/,
      );
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
    const c2 = await pool.connect();
    try {
      await c2.query("BEGIN");
      await c2.query("SET LOCAL ROLE authenticated");
      await c2.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [owner]);
      await assert.rejects(c2.query(`DELETE FROM listing_availability_events WHERE property_id = $1`, [ids.J14]), /permission denied/);
    } finally {
      await c2.query("ROLLBACK");
      c2.release();
    }
  });
});
