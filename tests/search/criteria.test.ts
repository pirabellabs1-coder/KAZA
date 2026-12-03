// Lot 2, C2 — critères canoniques des recherches enregistrées.
// Lancement : npx tsx --test tests/search/criteria.test.ts
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  canonicalCriteria,
  criteriaHash,
  criteriaLabel,
  criteriaUrl,
  parseCriteria,
} from "../../src/lib/search/criteria";
import { parseSearchParams } from "../../src/lib/search/params";

const canon = (raw: Record<string, string | string[]>) => canonicalCriteria(parseSearchParams(raw));

describe("canonicalCriteria", () => {
  it("deux recherches équivalentes ont la même empreinte (ordre, doublons, alias, présentation)", () => {
    const a = canon({ type: ["HOUSE", "APARTMENT"], city: "cotonou", country: "BJ", amenities: ["pool", "internet"], sort: "price-asc", page: "3" });
    const b = canon({ amenities: "internet,pool,pool", type: "APARTMENT,HOUSE", location: "Cotonou", view: "map", bbox: "2.3,6.3,2.5,6.4" });
    assert.deepEqual(a, b);
    assert.equal(criteriaHash(a), criteriaHash(b));
  });

  it("garde les identifiants et tous les filtres de C1, sans la présentation", () => {
    const c = canon({
      country: "BJ", city: "cotonou", q: "piscine", listingType: "RENT", minPrice: "50000", maxPrice: "150000",
      bedrooms: "2", bathrooms: "1", minSurface: "40", recent: "1", sort: "recent", perPage: "48",
    });
    assert.deepEqual(Object.keys(c), Object.keys(c).slice().sort(), "clés triées");
    assert.equal(c.city, "cotonou");
    assert.equal(c.country, "BJ");
    assert.equal(c.bathrooms, "1");
    assert.equal(c.recent, "1");
    for (const k of ["sort", "perPage", "page", "view", "bbox"]) assert.equal(k in c, false, k);
  });

  it("des critères différents ont des empreintes différentes", () => {
    assert.notEqual(criteriaHash(canon({ city: "cotonou" })), criteriaHash(canon({ city: "cotonou", bedrooms: "2" })));
  });
});

describe("relance et anciennes lignes", () => {
  it("aller-retour : l'URL de relance redonne les mêmes critères", () => {
    const c = canon({ country: "BJ", city: "cotonou", type: ["APARTMENT", "HOUSE"], amenities: ["internet"], maxPrice: "100000" });
    const url = new URL(criteriaUrl(c), "https://x");
    const raw: Record<string, string | string[]> = {};
    for (const k of new Set(url.searchParams.keys())) {
      const all = url.searchParams.getAll(k);
      raw[k] = all.length > 1 ? all : all[0];
    }
    assert.deepEqual(canon(raw), c);
  });

  it("ancienne ligne (ville par son nom, types joints) relue correctement", () => {
    const p = parseCriteria({ country: "BJ", city: "Cotonou", type: "APARTMENT,HOUSE", maxPrice: "100000", targets: "etudiant" });
    assert.equal(p.city?.slug, "cotonou");
    assert.deepEqual(p.types, ["APARTMENT", "HOUSE"]);
    assert.equal(p.maxPrice, 100000);
  });

  it("critères absents ou corrompus : aucune exception", () => {
    assert.equal(criteriaUrl(null), "/search");
    assert.equal(criteriaUrl({ city: 42, type: [1, "HOUSE"] }), "/search?type=HOUSE");
  });
});

describe("criteriaLabel", () => {
  it("libellé lisible", () => {
    const label = criteriaLabel(parseSearchParams({ city: "cotonou", type: "APARTMENT", maxPrice: "100000", bedrooms: "2" }));
    assert.match(label, /Appartement/);
    assert.match(label, /Cotonou/);
    assert.match(label, /≤ 100 000 FCFA/);
    assert.match(label, /2\+ ch\./);
    assert.equal(criteriaLabel(parseSearchParams({})), "Toutes les annonces");
  });
});
