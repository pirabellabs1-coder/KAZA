// Lot 2, C4 — signaux anti-fraude non visuels.
// Lancement : set -a; . ./.env.local; set +a;
//   npx tsx --conditions=react-server --test tests/verification/signals.test.ts
// Base locale. Données de test préfixées puis supprimées.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { getPool } from "../../src/lib/db/pool";
import {
  collectListingSignals,
  extractPhones,
  median,
  normalizeAddress,
  priceAnomaly,
} from "../../src/lib/verification/signals";

describe("fonctions pures", () => {
  it("adresse normalisée (accents, casse, ponctuation)", () => {
    assert.equal(normalizeAddress("  Rue 12.345, Cadjèhoun — COTONOU "), "rue 12 345 cadjehoun cotonou");
    assert.equal(normalizeAddress(null), "");
  });
  it("téléphones extraits (8 derniers chiffres)", () => {
    assert.deepEqual(extractPhones("Appelez le +229 01 97 12 34 56 ou 97.12.34.56"), ["97123456"]);
    assert.deepEqual(extractPhones("Studio 2 chambres 45 m2 à 50000"), []);
  });
  it("médiane et prix anormal (≥ 5 comparables, hors [÷3 ; ×3])", () => {
    assert.equal(median([1, 3, 2]), 2);
    assert.equal(median([1, 2, 3, 4]), 2.5);
    const comps = [100, 100, 100, 100, 100];
    assert.equal(priceAnomaly(100, comps), null);
    assert.ok(priceAnomaly(20, comps));
    assert.ok(priceAnomaly(400, comps));
    assert.equal(priceAnomaly(20, comps.slice(0, 4)), null, "trop peu de comparables");
  });
});

const TAG = "TESTC4SIGNAUX";
const pool = getPool();
let ownerA = "";
let ownerB = "";
let newUser = "";

async function make(owner: string, title: string, fields: Record<string, unknown> = {}, publish = false): Promise<string> {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO properties (owner_id, title, description, address, city, price, property_type, listing_type, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7::property_type, $8::listing_type, 'DRAFT') RETURNING id`,
    [
      owner,
      `${TAG} ${title}`,
      fields.description ?? null,
      fields.address ?? null,
      fields.city ?? "Testville C4",
      fields.price ?? 60000,
      fields.type ?? "STUDIO",
      fields.listing ?? "RENT",
    ],
  );
  const id = r.rows[0].id;
  if (publish) await pool.query(`UPDATE properties SET status = 'AVAILABLE', approved_at = NOW() WHERE id = $1`, [id]);
  else await pool.query(`UPDATE properties SET status = 'PENDING_REVIEW' WHERE id = $1`, [id]);
  return id;
}

const codes = async (id: string) => (await collectListingSignals(pool, id)).map((f) => f.code).sort();

before(async () => {
  const pick = async (sql: string) => (await pool.query<{ id: string }>(sql)).rows[0]?.id ?? "";
  ownerA = await pick(`SELECT id FROM users WHERE role = 'OWNER' ORDER BY created_at LIMIT 1`);
  ownerB = await pick(`SELECT id FROM users WHERE role = 'OWNER' AND id <> '${ownerA}' ORDER BY created_at LIMIT 1`);
  newUser = await pick(`SELECT id FROM users WHERE id NOT IN ('${ownerA}', '${ownerB}') ORDER BY created_at LIMIT 1`);
  assert.ok(ownerA && ownerB && newUser, "il faut deux propriétaires et un troisième compte en base locale");
  await pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
});

after(async () => {
  await pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
});

describe("signaux en base", () => {
  const desc =
    "Bel appartement lumineux de deux chambres, salon spacieux, cuisine équipée, carrelage neuf, eau et électricité, gardien jour et nuit, proche du marché.";

  it("annonce propre : aucun signal", async () => {
    const id = await make(ownerA, "propre", { description: "Studio simple, calme, proche de l'université. Eau, électricité, sanitaires internes, cour commune." });
    assert.deepEqual(await codes(id), []);
  });

  it("description reprise d'un autre compte", async () => {
    await make(ownerB, "original", { description: desc });
    const copy = await make(ownerA, "copie", { description: desc.replace("deux", "2") });
    assert.ok((await codes(copy)).includes("similar_description"));
  });

  it("même description chez le même propriétaire : pas un signal", async () => {
    const own = "Grande villa contemporaine avec piscine, quatre chambres climatisées, jardin arboré, groupe électrogène et gardiennage permanent.";
    const a = await make(ownerA, "mien 1", { description: `${own} Réf A.` });
    await make(ownerA, "mien 2", { description: `${own} Réf B.` });
    assert.ok(!(await codes(a)).includes("similar_description"));
  });

  it("même adresse chez un autre propriétaire", async () => {
    await make(ownerB, "adresse B", { address: "Lot 1234, Quartier Haie Vive, Cotonou" });
    const id = await make(ownerA, "adresse A", { address: "lot 1234 quartier haie-vive cotonou" });
    assert.ok((await codes(id)).includes("same_address"));
  });

  it("adresse accentuée : comparée sans les accents des deux côtés", async () => {
    await make(ownerB, "accent B", { address: "Lot 77, Cadjèhoun, Cotonou" });
    const id = await make(ownerA, "accent A", { address: "lot 77 cadjehoun cotonou" });
    assert.ok((await codes(id)).includes("same_address"));
  });

  it("adresse vague (quartier seul, sans numéro) : pas de signal", async () => {
    await make(ownerB, "vague B", { address: "Fidjrossè Cotonou" });
    const id = await make(ownerA, "vague A", { address: "Fidjrossè Cotonou" });
    assert.ok(!(await codes(id)).includes("same_address"));
  });

  it("téléphone déjà utilisé par un autre compte", async () => {
    await make(ownerB, "tel B", { description: "Contact direct au 97 11 22 33 pour visiter." });
    const id = await make(ownerA, "tel A", { description: "Appelez le +229 01 97 11 22 33 pour plus d'infos." });
    assert.ok((await codes(id)).includes("shared_phone"));
    // Des nombres voisins (prix, surface) ne forment pas un faux numéro commun.
    await make(ownerB, "nombres B", { description: "Loyer 97112 FCFA, surface 233 m2, deux chambres, cuisine." });
    const other = await make(ownerA, "nombres A", { description: "Contact au 61 44 55 66, visites le samedi matin." });
    assert.ok(!(await codes(other)).includes("shared_phone"));
  });

  it("prix anormal face à 5 annonces publiques comparables", async () => {
    for (let i = 0; i < 5; i++) await make(ownerB, `comparable ${i}`, { city: "Testville C4 prix", price: 100000 }, true);
    const cheap = await make(ownerA, "trop bas", { city: "Testville C4 prix", price: 20000 });
    const normal = await make(ownerA, "normal", { city: "Testville C4 prix", price: 110000 });
    assert.ok((await codes(cheap)).includes("price_anomaly"));
    assert.ok(!(await codes(normal)).includes("price_anomaly"));
  });

  it("plus de 5 annonces en 24 h par le même compte", async () => {
    let last = "";
    for (let i = 0; i < 6; i++) last = await make(newUser, `rafale ${i}`);
    assert.ok((await codes(last)).includes("burst"));
  });

  it("compte récent non vérifié", async () => {
    const was = await pool.query<{ created_at: Date; is_verified: boolean }>(`SELECT created_at, is_verified FROM users WHERE id = $1`, [newUser]);
    await pool.query(`UPDATE users SET created_at = NOW() - INTERVAL '2 days', is_verified = FALSE WHERE id = $1`, [newUser]);
    try {
      const id = await make(newUser, "compte récent");
      assert.ok((await codes(id)).includes("new_unverified_account"));
    } finally {
      await pool.query(`UPDATE users SET created_at = $2, is_verified = $3 WHERE id = $1`, [newUser, was.rows[0].created_at, was.rows[0].is_verified]);
    }
  });
});
