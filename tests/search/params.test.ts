// Lot 2, C1 — lecture unique des paramètres de recherche.
// Lancement : npx tsx --test tests/search/params.test.ts
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { amenitySynonymGroups } from "../../src/lib/search/amenities";
import { hasSearchCriteria, parseSearchParams, toSearchQuery } from "../../src/lib/search/params";

describe("parseSearchParams — lieu", () => {
  it("pays + ville du formulaire", () => {
    const p = parseSearchParams({ country: "BJ", city: "cotonou" });
    assert.equal(p.country?.code, "BJ");
    assert.equal(p.city?.name, "Cotonou");
  });

  it("champ simple répété (anciens champs cachés en double) : la dernière valeur gagne", () => {
    const p = parseSearchParams({ country: ["all", "BJ"], city: ["", "cotonou"] });
    assert.equal(p.country?.code, "BJ");
    assert.equal(p.city?.slug, "cotonou");
  });

  it("ville sans pays : le pays est déduit", () => {
    const p = parseSearchParams({ city: "cotonou" });
    assert.equal(p.country?.code, "BJ");
  });

  it("ville d'un autre pays que celui choisi : ignorée", () => {
    const p = parseSearchParams({ country: "SN", city: "cotonou" });
    assert.equal(p.country?.code, "SN");
    assert.equal(p.city, null);
  });

  it("le texte libre est conservé avec la ville (plus jamais ignoré)", () => {
    const p = parseSearchParams({ country: "BJ", city: "cotonou", q: "piscine" });
    assert.equal(p.q, "piscine");
    assert.equal(p.city?.name, "Cotonou");
  });

  it("quartiers : seuls ceux de la ville choisie sont gardés", () => {
    const city = parseSearchParams({ country: "BJ", city: "cotonou" }).city!;
    const real = city.neighborhoods[0].slug;
    const p = parseSearchParams({ country: "BJ", city: "cotonou", neighborhood: [real, "inconnu"] });
    assert.deepEqual(p.neighborhoods, [real]);
    assert.deepEqual(parseSearchParams({ neighborhood: real }).neighborhoods, [], "sans ville : aucun quartier");
  });
});

describe("parseSearchParams — alias de l'accueil et anciens liens", () => {
  it("`location` = ville connue (accents et casse ignorés)", () => {
    const p = parseSearchParams({ location: "COTONOU" });
    assert.equal(p.city?.slug, "cotonou");
    assert.equal(p.country?.code, "BJ");
    assert.equal(p.q, "");
  });

  it("`location` inconnue = texte libre", () => {
    const p = parseSearchParams({ location: "Haie Vive" });
    assert.equal(p.city, null);
    assert.equal(p.q, "Haie Vive");
  });

  it("`location` d'une ville hors du pays choisi = texte libre", () => {
    const p = parseSearchParams({ location: "Cotonou", country: "CI" });
    assert.equal(p.country?.code, "CI");
    assert.equal(p.city, null);
    assert.equal(p.q, "Cotonou");
  });

  it("`location` ne remplace pas un `q` explicite", () => {
    assert.equal(parseSearchParams({ location: "Haie Vive", q: "villa" }).q, "villa");
  });

  it("`budget` : tranche et plancher", () => {
    const r = parseSearchParams({ budget: "50000-100000" });
    assert.equal(r.minPrice, 50000);
    assert.equal(r.maxPrice, 100000);
    const f = parseSearchParams({ budget: "500000+" });
    assert.equal(f.minPrice, 500000);
    assert.equal(f.maxPrice, undefined);
    assert.equal(parseSearchParams({ budget: "all" }).minPrice, undefined);
  });

  it("`budget` ne remplace pas des bornes explicites", () => {
    const p = parseSearchParams({ budget: "0-50000", maxPrice: "80000" });
    assert.equal(p.maxPrice, 80000);
    assert.equal(p.minPrice, undefined);
  });

  it("`targets=etudiant` (ancien lien) est ignoré", () => {
    const p = parseSearchParams({ targets: "etudiant", q: "Calavi" });
    assert.equal(hasSearchCriteria(p), true);
    assert.equal("targets" in toSearchQuery(p), false);
  });
});

describe("parseSearchParams — bien et filtres", () => {
  it("types multiples, alias et valeurs inconnues", () => {
    const p = parseSearchParams({ type: ["APARTMENT", "maison", "colocation", "all", "CHATEAU", "APARTMENT"] });
    assert.deepEqual(p.types, ["APARTMENT", "HOUSE", "SHARED_ROOM"]);
  });

  it("types séparés par des virgules", () => {
    assert.deepEqual(parseSearchParams({ type: "APARTMENT,HOUSE" }).types, ["APARTMENT", "HOUSE"]);
  });

  it("type d'offre", () => {
    assert.equal(parseSearchParams({ listingType: "sale" }).listingType, "SALE");
    assert.equal(parseSearchParams({ listingType: "all" }).listingType, null);
  });

  it("chambres et salles de bain « au moins N », « 5+ » accepté", () => {
    const p = parseSearchParams({ bedrooms: "5+", bathrooms: "2" });
    assert.equal(p.minBedrooms, 5);
    assert.equal(p.minBathrooms, 2);
    assert.equal(parseSearchParams({ bedrooms: "" }).minBedrooms, undefined);
    assert.equal(parseSearchParams({ bedrooms: "0" }).minBedrooms, undefined);
  });

  it("bornes inversées détectées (prix et surface)", () => {
    const p = parseSearchParams({ minPrice: "200000", maxPrice: "100000", minSurface: "50", maxSurface: "80" });
    assert.deepEqual(p.invalid, { price: true, surface: false });
    assert.deepEqual(parseSearchParams({ minSurface: "90", maxSurface: "40" }).invalid, { price: false, surface: true });
    assert.deepEqual(parseSearchParams({ minPrice: "100", maxPrice: "100" }).invalid, { price: false, surface: false });
  });

  it("nombres invalides ou négatifs ignorés", () => {
    const p = parseSearchParams({ minPrice: "abc", maxPrice: "-5" });
    assert.equal(p.minPrice, undefined);
    assert.equal(p.maxPrice, undefined);
  });

  it("équipements : seules les clés connues", () => {
    assert.deepEqual(parseSearchParams({ amenities: ["internet", "pool", "jacuzzi"] }).amenities, ["internet", "pool"]);
  });
});

describe("parseSearchParams — présentation", () => {
  it("valeurs par défaut", () => {
    const p = parseSearchParams({});
    assert.equal(p.sort, "relevance");
    assert.equal(p.view, "grid");
    assert.equal(p.perPage, 24);
    assert.equal(p.page, 1);
    assert.equal(hasSearchCriteria(p), false);
  });

  it("tri (ancienne forme price_asc acceptée), page, taille de page", () => {
    const p = parseSearchParams({ sort: "price_asc", page: "3", perPage: "48" });
    assert.equal(p.sort, "price-asc");
    assert.equal(p.page, 3);
    assert.equal(p.perPage, 48);
    assert.equal(parseSearchParams({ perPage: "1000" }).perPage, 24);
    assert.equal(parseSearchParams({ page: "-2" }).page, 1);
  });

  it("zone de carte seulement en vue carte, et valide", () => {
    assert.deepEqual(parseSearchParams({ view: "map", bbox: "2.3,6.3,2.5,6.4" }).bbox, [2.3, 6.3, 2.5, 6.4]);
    assert.equal(parseSearchParams({ view: "grid", bbox: "2.3,6.3,2.5,6.4" }).bbox, undefined);
    assert.equal(parseSearchParams({ view: "map", bbox: "2.5,6.3,2.3,6.4" }).bbox, undefined);
  });
});

describe("toSearchQuery — aller-retour", () => {
  it("la forme canonique se relit à l'identique", () => {
    const first = parseSearchParams({
      location: "Cotonou",
      budget: "50000-100000",
      type: ["APARTMENT", "HOUSE"],
      bedrooms: "2+",
      bathrooms: "1",
      amenities: ["internet"],
      sort: "price-desc",
      view: "list",
      perPage: "48",
      page: "2",
      recent: "1",
    });
    const query = toSearchQuery(first);
    assert.equal("location" in query, false);
    assert.equal("budget" in query, false);
    const raw: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(query)) if (v !== undefined) raw[k] = v;
    assert.deepEqual(parseSearchParams(raw), first);
  });
});

describe("amenitySynonymGroups", () => {
  it("un groupe de synonymes par équipement", () => {
    const groups = amenitySynonymGroups(["internet", "security"]);
    assert.equal(groups.length, 2);
    assert.ok(groups[0].includes("WiFi") && groups[0].includes("Internet"));
    assert.ok(groups[1].includes("Gardien") && groups[1].includes("Sécurité") && groups[1].includes("Sécurité 24/7"));
    assert.deepEqual(amenitySynonymGroups(["inconnu"]), []);
  });
});
