// Lot 2, C1 — requête de recherche (intégration, base locale).
// Lancement : set -a; . ./.env.local; set +a;
//   npx tsx --conditions=react-server --test tests/search/query.test.ts
// Données de test préfixées puis supprimées.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { getPool } from "../../src/lib/db/pool";
import { getGeoStats } from "../../src/lib/queries/geo-stats";
import { searchPublicProperties, type SearchFilters } from "../../src/lib/queries/property-search";
import { amenitySynonymGroups } from "../../src/lib/search/amenities";

const TAG = "TESTC1RECHERCHE";
const pool = getPool();
const ids: Record<string, string> = {};

interface Fixture {
  key: string;
  type: string;
  listing: "RENT" | "SALE";
  price: number;
  bedrooms: number;
  bathrooms: number;
  amenities: string[];
  approvedDaysAgo: number;
}

const FIXTURES: Fixture[] = [
  { key: "A", type: "APARTMENT", listing: "RENT", price: 100000, bedrooms: 2, bathrooms: 1, amenities: ["WiFi"], approvedDaysAgo: 1 },
  { key: "B", type: "HOUSE", listing: "RENT", price: 50000, bedrooms: 3, bathrooms: 2, amenities: ["Internet", "Gardien"], approvedDaysAgo: 40 },
  { key: "C", type: "VILLA", listing: "SALE", price: 30000000, bedrooms: 4, bathrooms: 3, amenities: ["Sécurité"], approvedDaysAgo: 2 },
  { key: "D", type: "STUDIO", listing: "RENT", price: 20000, bedrooms: 1, bathrooms: 1, amenities: [], approvedDaysAgo: 3 },
  { key: "E", type: "SHARED_ROOM", listing: "RENT", price: 30000, bedrooms: 1, bathrooms: 1, amenities: ["Meublé"], approvedDaysAgo: 4 },
];

/** Recherche limitée aux annonces de test (texte libre = étiquette du titre). */
const search = (f: SearchFilters = {}) => searchPublicProperties({ q: TAG, perPage: 96, ...f });
const keysOf = (items: { id: string }[]) => items.map((i) => Object.keys(ids).find((k) => ids[k] === i.id) ?? "?");

before(async () => {
  const owner = (await pool.query<{ id: string }>(`SELECT id FROM users WHERE role = 'OWNER' ORDER BY created_at LIMIT 1`)).rows[0]?.id;
  assert.ok(owner, "compte OWNER manquant en base locale");
  await pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
  for (const f of FIXTURES) {
    const r = await pool.query<{ id: string }>(
      `INSERT INTO properties (owner_id, title, price, property_type, listing_type, bedrooms, bathrooms, square_meters,
                               amenities, city, country_code, status, approved_at)
       VALUES ($1, $2, $3, $4::property_type, $5::listing_type, $6, $7, 50, $8, 'Cotonou', 'BJ', 'DRAFT', NULL)
       RETURNING id`,
      [owner, `${TAG} ${f.key}`, f.price, f.type, f.listing, f.bedrooms, f.bathrooms, f.amenities],
    );
    ids[f.key] = r.rows[0].id;
    // Publication comme la modération : statut et date de validation ensemble.
    await pool.query(
      `UPDATE properties SET status = 'AVAILABLE', approved_at = NOW() - ($2::int * INTERVAL '1 day') WHERE id = $1`,
      [ids[f.key], f.approvedDaysAgo],
    );
  }
});

after(async () => {
  await pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
});

describe("filtres", () => {
  it("toutes les annonces de test sont trouvées", async () => {
    const r = await search();
    assert.equal(r.ok, true);
    assert.equal(r.total, 5);
  });

  it("types multiples : OU entre types", async () => {
    assert.deepEqual(keysOf((await search({ types: ["APARTMENT", "HOUSE"], sort: "price-asc" })).items), ["B", "A"]);
    assert.deepEqual(keysOf((await search({ types: ["SHARED_ROOM"] })).items), ["E"]);
  });

  it("équipements : synonymes (WiFi = Internet ; Gardien = Sécurité = Sécurité 24/7)", async () => {
    const internet = await search({ amenityGroups: amenitySynonymGroups(["internet"]), sort: "price-asc" });
    assert.deepEqual(keysOf(internet.items), ["B", "A"]);
    const security = await search({ amenityGroups: amenitySynonymGroups(["security"]), sort: "price-asc" });
    assert.deepEqual(keysOf(security.items), ["B", "C"]);
    const both = await search({ amenityGroups: amenitySynonymGroups(["internet", "security"]) });
    assert.deepEqual(keysOf(both.items), ["B"], "ET entre équipements");
  });

  it("salles de bain « au moins N »", async () => {
    assert.deepEqual(keysOf((await search({ minBathrooms: 2, sort: "price-asc" })).items), ["B", "C"]);
  });

  it("texte libre ET ville (le texte n'est plus ignoré)", async () => {
    assert.equal((await search({ city: "Cotonou", countryCode: "BJ" })).total, 5);
    assert.equal((await search({ city: "Porto-Novo", countryCode: "BJ" })).total, 0);
    assert.equal((await searchPublicProperties({ q: `${TAG} introuvable`, city: "Cotonou" })).total, 0);
  });

  it("« récentes » = mises en ligne depuis moins de 30 jours (date de validation)", async () => {
    const r = await search({ publishedWithinDays: 30 });
    assert.equal(r.total, 4);
    assert.ok(!keysOf(r.items).includes("B"));
  });
});

describe("tri", () => {
  it("prix croissant sans type d'offre : locations d'abord, puis ventes", async () => {
    assert.deepEqual(keysOf((await search({ sort: "price-asc" })).items), ["D", "E", "B", "A", "C"]);
  });

  it("prix décroissant sans type d'offre : locations d'abord aussi", async () => {
    assert.deepEqual(keysOf((await search({ sort: "price-desc" })).items), ["A", "B", "E", "D", "C"]);
  });

  it("prix avec type d'offre : tri simple", async () => {
    assert.deepEqual(keysOf((await search({ sort: "price-desc", listingType: "RENT" })).items), ["A", "B", "E", "D"]);
  });

  it("plus récentes = date de mise en ligne", async () => {
    assert.deepEqual(keysOf((await search({ sort: "recent" })).items), ["A", "C", "D", "E", "B"]);
  });
});

describe("pagination", () => {
  it("total = nombre d'annonces parcourues sur toutes les pages ; dernière page incomplète ; tri stable", async () => {
    const seen: string[] = [];
    const first = await search({ perPage: 2, page: 1, sort: "price-asc" });
    assert.equal(first.pageCount, 3);
    for (let page = 1; page <= first.pageCount; page++) {
      const r = await search({ perPage: 2, page, sort: "price-asc" });
      assert.equal(r.total, 5);
      if (page === 3) assert.equal(r.items.length, 1);
      seen.push(...keysOf(r.items));
    }
    assert.deepEqual(seen, ["D", "E", "B", "A", "C"]);
    const again = await search({ perPage: 2, page: 2, sort: "price-asc" });
    assert.deepEqual(keysOf(again.items), ["B", "A"]);
  });

  it("au-delà de la dernière page : aucun résultat mais le vrai total", async () => {
    const r = await search({ perPage: 2, page: 9 });
    assert.equal(r.items.length, 0);
    assert.equal(r.total, 5);
  });
});

describe("erreurs et compteurs", () => {
  it("une erreur SQL est distinguée d'une recherche vide", async () => {
    // Valeur hors de l'intervalle d'un entier : la base refuse la requête.
    const r = await search({ publishedWithinDays: 1e12 });
    assert.equal(r.ok, false);
    assert.equal(r.total, 0);
  });

  it("ancienne annonce sans ville : retrouvée par l'adresse seulement si elle est publique, compteur = recherche", async () => {
    const owner = (await pool.query<{ id: string }>(`SELECT id FROM users WHERE role = 'OWNER' ORDER BY created_at LIMIT 1`)).rows[0].id;
    const r = await pool.query<{ id: string }>(
      `INSERT INTO properties (owner_id, title, price, property_type, address, city, country_code, status, approved_at)
       VALUES ($1, 'TESTC1LEGACY', 40000, 'STUDIO', 'Zogbadjè, Abomey-Calavi', NULL, NULL, 'DRAFT', NULL) RETURNING id`,
      [owner],
    );
    const id = r.rows[0].id;
    const check = async (expectFound: boolean) => {
      const stats = await getGeoStats();
      for (const [slug, name] of [["abomey", "Abomey"], ["abomey-calavi", "Abomey-Calavi"]]) {
        const res = await searchPublicProperties({ city: name, countryCode: "BJ", perPage: 96 });
        assert.equal(res.items.some((i) => i.id === id), expectFound, `${name} : annonce ${expectFound ? "trouvée" : "cachée"}`);
        assert.equal(stats.cityCounts[slug], res.total, `${name} : compteur = total`);
      }
    };
    try {
      await pool.query(`UPDATE properties SET status = 'AVAILABLE', approved_at = NOW() WHERE id = $1`, [id]);
      // Adresse privée : elle ne doit pas servir à filtrer (oracle).
      await check(false);
      await pool.query(`UPDATE properties SET exact_location_public = true WHERE id = $1`, [id]);
      await check(true);
    } finally {
      await pool.query(`DELETE FROM properties WHERE id = $1`, [id]);
    }
  });

  it("le compteur d'une ville égale le total de la recherche pour cette ville", async () => {
    const stats = await getGeoStats();
    const total = (await searchPublicProperties({ city: "Cotonou", countryCode: "BJ" })).total;
    assert.ok(total >= 5);
    assert.equal(stats.cityCounts["cotonou"], total);
  });
});
