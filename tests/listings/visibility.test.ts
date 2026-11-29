// Lot 2, C0 — règle de visibilité des annonces et garde-fou 00080.
// Lancement : set -a; . ./.env.local; set +a;
//   npx tsx --conditions=react-server --test tests/listings/visibility.test.ts
// Base locale requise (DATABASE_URL). Données de test préfixées puis supprimées.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

// Aucun e-mail réel pendant les tests (la fin de bail notifie les parties).
delete process.env.RESEND_API_KEY;

import { getPool } from "../../src/lib/db/pool";
import { createAdminClient } from "../../src/lib/db/admin";
import type { SupabaseClient } from "../../src/lib/db/types";
import { canViewListing, isPubliclyVisible, relistProperty } from "../../src/lib/listings/visibility";
import { completeEndedRentals } from "../../src/lib/rentals/end-leases";

const TAG = "TEST-C0-VISIBILITE";
const pool = getPool();
const admin = createAdminClient() as unknown as SupabaseClient;

let ownerId = "";
let adminId = "";
let tenantId = "";
let strangerId = "";

async function listing(status: string, approved: boolean): Promise<string> {
  // Insertion directe en rôle propriétaire de la base, puis statut forcé via
  // une mise à jour qui écrit les deux colonnes ensemble (comme la modération).
  const r = await pool.query<{ id: string }>(
    `INSERT INTO properties (owner_id, title, price, property_type, status, approved_at)
     VALUES ($1, $2, 1000, 'STUDIO', 'DRAFT', NULL) RETURNING id`,
    [ownerId, `${TAG} ${status} ${approved ? "validee" : "non-validee"}`],
  );
  const id = r.rows[0].id;
  await pool.query(`UPDATE properties SET status = $2::property_status, approved_at = $3 WHERE id = $1`, [
    id,
    status,
    approved ? new Date(Date.now() - 86_400_000) : null,
  ]);
  return id;
}

async function row(id: string) {
  const r = await pool.query<{ status: string; approved_at: Date | null; owner_id: string }>(
    `SELECT status::text, approved_at, owner_id FROM properties WHERE id = $1`,
    [id],
  );
  return r.rows[0];
}

async function visibility(id: string) {
  const r = await row(id);
  return { id, status: r.status, approvedAt: r.approved_at ? r.approved_at.toISOString() : null, ownerId: r.owner_id };
}

before(async () => {
  const pick = async (sql: string) => (await pool.query<{ id: string }>(sql)).rows[0]?.id ?? "";
  ownerId = await pick(`SELECT id FROM users WHERE role = 'OWNER' ORDER BY created_at LIMIT 1`);
  adminId = await pick(`SELECT id FROM users WHERE role = 'ADMIN' ORDER BY created_at LIMIT 1`);
  tenantId = await pick(`SELECT id FROM users WHERE role IN ('TENANT','STUDENT') ORDER BY created_at LIMIT 1`);
  strangerId = await pick(
    `SELECT id FROM users WHERE role IN ('TENANT','STUDENT') AND id <> '${tenantId}' ORDER BY created_at LIMIT 1`,
  );
  assert.ok(ownerId && adminId && tenantId && strangerId, "comptes de test manquants (OWNER, ADMIN, 2 locataires)");
});

after(async () => {
  await pool.query(`DELETE FROM rentals WHERE property_id IN (SELECT id FROM properties WHERE title LIKE $1)`, [`${TAG}%`]);
  await pool.query(`DELETE FROM visit_requests WHERE property_id IN (SELECT id FROM properties WHERE title LIKE $1)`, [`${TAG}%`]);
  await pool.query(`DELETE FROM notifications WHERE body LIKE $1 OR title LIKE $1`, [`%${TAG}%`]);
  await pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
});

describe("garde-fou 00080 (tous rôles)", () => {
  it("une écriture d'administration ne publie pas une annonce non validée", async () => {
    const id = await listing("RENTED", false);
    await pool.query(`UPDATE properties SET status = 'AVAILABLE' WHERE id = $1`, [id]);
    assert.equal((await row(id)).status, "PENDING_REVIEW");
  });
  it("une insertion « disponible » sans validation part en modération", async () => {
    const r = await pool.query<{ status: string }>(
      `INSERT INTO properties (owner_id, title, price, property_type, status)
       VALUES ($1, $2, 1, 'STUDIO', 'AVAILABLE') RETURNING status::text`,
      [ownerId, `${TAG} insertion directe`],
    );
    assert.equal(r.rows[0].status, "PENDING_REVIEW");
  });
  it("une validation (statut + approved_at ensemble) publie l'annonce", async () => {
    const id = await listing("PENDING_REVIEW", false);
    await pool.query(`UPDATE properties SET status = 'AVAILABLE', approved_at = now() WHERE id = $1`, [id]);
    assert.equal((await row(id)).status, "AVAILABLE");
  });
  it("une annonce validée reste modifiable sans perdre sa publication", async () => {
    const id = await listing("AVAILABLE", true);
    await pool.query(`UPDATE properties SET views_count = views_count + 1 WHERE id = $1`, [id]);
    assert.equal((await row(id)).status, "AVAILABLE");
  });
});

describe("remise sur le marché (relistProperty)", () => {
  for (const from of ["RENTED", "RESERVED"] as const) {
    it(`${from} validée → disponible`, async () => {
      const id = await listing(from, true);
      await relistProperty(admin, id, from);
      assert.equal((await row(id)).status, "AVAILABLE");
    });
    it(`${from} non validée → en attente de modération`, async () => {
      const id = await listing(from, false);
      await relistProperty(admin, id, from);
      assert.equal((await row(id)).status, "PENDING_REVIEW");
    });
  }
  it("ne touche pas une annonce d'un autre statut", async () => {
    const id = await listing("SOLD", true);
    await relistProperty(admin, id, "RESERVED");
    assert.equal((await row(id)).status, "SOLD");
  });
});

describe("fin de bail automatique (completeEndedRentals)", () => {
  it("bail terminé sur une annonce non validée → en attente, pas en ligne", async () => {
    const unapproved = await listing("RENTED", false);
    const approved = await listing("RENTED", true);
    for (const pid of [unapproved, approved]) {
      await pool.query(
        `INSERT INTO rentals (property_id, tenant_id, start_date, end_date, monthly_rent, security_deposit, status)
         VALUES ($1, $2, CURRENT_DATE - 400, CURRENT_DATE - 2, 1000, 0, 'ACTIVE')`,
        [pid, tenantId],
      );
    }
    await completeEndedRentals(admin);
    assert.equal((await row(unapproved)).status, "PENDING_REVIEW");
    assert.equal((await row(approved)).status, "AVAILABLE");
  });
});

describe("droit de consulter la fiche (canViewListing)", () => {
  const nonPublic = ["DRAFT", "PENDING_REVIEW", "UNAVAILABLE", "ARCHIVED", "RENTED", "RESERVED", "SOLD"];

  it("anonyme : seule une annonce disponible ET validée est visible", async () => {
    assert.equal(await canViewListing(await visibility(await listing("AVAILABLE", true)), null), true);
    assert.equal(await canViewListing(await visibility(await listing("AVAILABLE", false)), null), false);
    for (const s of nonPublic) {
      assert.equal(await canViewListing(await visibility(await listing(s, true)), null), false, s);
    }
  });

  it("propriétaire et administrateur : tous les statuts", async () => {
    for (const s of [...nonPublic, "AVAILABLE"]) {
      const v = await visibility(await listing(s, false));
      assert.equal(await canViewListing(v, { id: ownerId }), true, `propriétaire ${s}`);
      assert.equal(await canViewListing(v, { id: adminId }), true, `admin ${s}`);
    }
  });

  it("personne liée : réservée/louée/vendue visibles, en attente non", async () => {
    for (const s of ["RESERVED", "RENTED", "SOLD", "PENDING_REVIEW", "DRAFT", "UNAVAILABLE", "ARCHIVED"]) {
      const id = await listing(s, true);
      await pool.query(
        `INSERT INTO visit_requests (property_id, tenant_id, requested_date, requested_time, status) VALUES ($1, $2, CURRENT_DATE + 3, '10:00', 'CONFIRMED')`,
        [id, tenantId],
      );
      const expected = ["RESERVED", "RENTED", "SOLD"].includes(s);
      assert.equal(await canViewListing(await visibility(id), { id: tenantId }), expected, `lié ${s}`);
      assert.equal(await canViewListing(await visibility(id), { id: strangerId }), false, `non lié ${s}`);
    }
  });

  it("isPubliclyVisible suit la même règle que le SQL", () => {
    assert.equal(isPubliclyVisible({ status: "AVAILABLE", approvedAt: "2026-01-01" }), true);
    assert.equal(isPubliclyVisible({ status: "AVAILABLE", approvedAt: null }), false);
    assert.equal(isPubliclyVisible({ status: "RESERVED", approvedAt: "2026-01-01" }), false);
  });
});
