// Lot 2, C5 — service d'import (intégration, base locale).
// Lancement : set -a; . ./.env.local; set +a;
//   npx tsx --conditions=react-server --test tests/import/service.test.ts
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { createAdminClient } from "../../src/lib/db/admin";
import { getPool } from "../../src/lib/db/pool";
import type { SupabaseClient } from "../../src/lib/db/types";
import {
  analyzeImport,
  createImportedListings,
  finishImport,
  hasRecentPreview,
  importsLastHour,
  recordImport,
  reserveImport,
} from "../../src/lib/import/service";

const TAG = "TESTC5IMPORT";
const pool = getPool();
const db = createAdminClient() as unknown as SupabaseClient;
let ownerA = "";
let ownerB = "";

const HEAD = "reference_externe;titre;description;offre;type;prix;pays;ville;quartier;adresse;chambres;salles_de_bain;surface_m2;equipements;latitude;longitude";
const line = (ref: string, title = `${TAG} ${ref}`) =>
  `${ref};${title};Description suffisamment longue pour passer la validation du formulaire.;location;studio;60000;BJ;Cotonou;Akpakpa;Rue 9.876, Akpakpa;1;1;30;;;`;

before(async () => {
  const pick = async (sql: string) => (await pool.query<{ id: string }>(sql)).rows[0]?.id ?? "";
  ownerA = await pick(`SELECT id FROM users WHERE role = 'OWNER' ORDER BY created_at LIMIT 1`);
  ownerB = await pick(`SELECT id FROM users WHERE role = 'OWNER' AND id <> '${ownerA}' ORDER BY created_at LIMIT 1`);
  assert.ok(ownerA && ownerB);
  await pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
  await pool.query(`DELETE FROM listing_imports WHERE file_name LIKE $1`, [`${TAG}%`]);
});
after(async () => {
  await pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
  await pool.query(`DELETE FROM listing_imports WHERE file_name LIKE $1`, [`${TAG}%`]);
});

describe("analyse puis création", () => {
  const csv = [HEAD, line("R1"), line("R2"), line("R2"), "R3;Abc;court;location;studio;x;BJ;;;;1;1;30;;;"].join("\n");

  it("analyse : valides, doublon dans le fichier, invalide ; rien n'est créé", async () => {
    const a = await analyzeImport(csv, ownerA, db);
    assert.equal(a.ok, true);
    assert.deepEqual(a.counts, { total: 4, valid: 2, invalid: 1, duplicate: 1 });
    const n = await pool.query(`SELECT count(*)::int AS n FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
    assert.equal(n.rows[0].n, 0);
  });

  it("création : en attente de modération, sans date de validation, propriétaire = compte connecté", async () => {
    const a = await analyzeImport(csv, ownerA, db);
    const out = await createImportedListings(a.rows, ownerA, db);
    assert.equal(out.created, 2);
    const rows = await pool.query<{ status: string; approved: boolean; owner_id: string; import_ref: string }>(
      `SELECT status::text, approved_at IS NOT NULL AS approved, owner_id, import_ref FROM properties WHERE title LIKE $1 ORDER BY import_ref`,
      [`${TAG}%`],
    );
    assert.deepEqual(rows.rows.map((r) => [r.status, r.approved, r.owner_id === ownerA, r.import_ref]), [
      ["PENDING_REVIEW", false, true, "R1"],
      ["PENDING_REVIEW", false, true, "R2"],
    ]);
  });

  it("réimport du même fichier : rien n'est recréé, les doublons sont signalés", async () => {
    const a = await analyzeImport(csv, ownerA, db);
    assert.equal(a.counts.valid, 0);
    assert.equal(a.counts.duplicate, 3);
    const out = await createImportedListings(a.rows, ownerA, db);
    assert.equal(out.created, 0);
  });

  it("concurrence : la base refuse un doublon même si l'analyse ne l'a pas vu", async () => {
    const stale = await analyzeImport([HEAD, line("R9")].join("\n"), ownerA, db);
    await createImportedListings(stale.rows, ownerA, db);
    const out = await createImportedListings(stale.rows, ownerA, db);
    assert.equal(out.created, 0);
    assert.equal(out.duplicates, 1);
  });

  it("les références sont propres à chaque compte", async () => {
    const a = await analyzeImport([HEAD, line("R1", `${TAG} R1 autre compte`)].join("\n"), ownerB, db);
    assert.equal(a.counts.valid, 1);
    const out = await createImportedListings(a.rows, ownerB, db);
    assert.equal(out.created, 1);
  });

  it("fichier sans les colonnes obligatoires : refusé avant toute ligne", async () => {
    const a = await analyzeImport("titre;prix\nX;1", ownerA, db);
    assert.equal(a.ok, false);
    assert.match(a.error ?? "", /reference_externe/);
  });
});

describe("traçabilité et limite horaire", () => {
  it("les imports terminés sont comptés ; un utilisateur ne lit que les siens et n'en écrit aucun", async () => {
    const before = await importsLastHour(ownerA);
    await recordImport({
      userId: ownerA,
      fileName: `${TAG}.csv`,
      sha256: "x",
      status: "COMPLETED",
      counts: { total: 1, valid: 1, invalid: 0, duplicate: 0 },
      created: 1,
    });
    assert.equal(await importsLastHour(ownerA), before + 1);
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL ROLE authenticated");
      await c.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [ownerB]);
      const seen = await c.query(`SELECT count(*)::int AS n FROM listing_imports WHERE file_name = $1`, [`${TAG}.csv`]);
      assert.equal(seen.rows[0].n, 0, "imports d'un autre compte invisibles");
      await assert.rejects(
        c.query(`INSERT INTO listing_imports (user_id, file_name, file_sha256, status) VALUES ($1, 'x', 'x', 'COMPLETED')`, [ownerB]),
        /permission denied/,
      );
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});

describe("réservation : un seul import en cours par compte", () => {
  const counts = { total: 1, valid: 1, invalid: 0, duplicate: 0 };
  const cleanup = () => pool.query(`DELETE FROM listing_imports WHERE file_name LIKE $1`, [`${TAG}-run%`]);
  before(cleanup);
  after(cleanup);

  it("deux réservations simultanées : une seule passe ; elle compte dans la limite horaire", async () => {
    const before = await importsLastHour(ownerA);
    const [a, b] = await Promise.all([
      reserveImport({ userId: ownerA, fileName: `${TAG}-run1.csv`, sha256: "r1", counts }),
      reserveImport({ userId: ownerA, fileName: `${TAG}-run2.csv`, sha256: "r2", counts }),
    ]);
    assert.equal([a, b].filter(Boolean).length, 1);
    assert.equal(await importsLastHour(ownerA), before + 1);
    // Un autre compte n'est pas bloqué.
    const other = await reserveImport({ userId: ownerB, fileName: `${TAG}-run3.csv`, sha256: "r3", counts });
    assert.ok(other);
    await finishImport(other!, { status: "FAILED", created: 0, errors: [] });
    // Clôture : la place se libère.
    await finishImport((a ?? b)!, { status: "COMPLETED", created: 1, errors: [] });
    const again = await reserveImport({ userId: ownerA, fileName: `${TAG}-run4.csv`, sha256: "r4", counts });
    assert.ok(again);
    await finishImport(again!, { status: "FAILED", created: 0, errors: [] });
  });

  it("une réservation abandonnée depuis plus de 15 minutes est libérée", async () => {
    const id = await reserveImport({ userId: ownerA, fileName: `${TAG}-run5.csv`, sha256: "r5", counts });
    assert.ok(id);
    await pool.query(`UPDATE listing_imports SET created_at = NOW() - INTERVAL '20 minutes' WHERE id = $1`, [id]);
    const next = await reserveImport({ userId: ownerA, fileName: `${TAG}-run6.csv`, sha256: "r6", counts });
    assert.ok(next);
    const st = await pool.query<{ status: string }>(`SELECT status FROM listing_imports WHERE id = $1`, [id]);
    assert.equal(st.rows[0].status, "FAILED");
    await finishImport(next!, { status: "FAILED", created: 0, errors: [] });
  });

  it("prévisualisation exigée : seule l'empreinte analysée par ce compte est reconnue", async () => {
    await recordImport({ userId: ownerA, fileName: `${TAG}-run7.csv`, sha256: "prev-ok", status: "PREVIEWED", counts });
    assert.equal(await hasRecentPreview(ownerA, "prev-ok"), true);
    assert.equal(await hasRecentPreview(ownerB, "prev-ok"), false);
    assert.equal(await hasRecentPreview(ownerA, "autre"), false);
  });
});
