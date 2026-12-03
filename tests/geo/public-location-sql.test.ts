// Kaabo Maps M1 — position publique en base, filtres « zone » et « rayon »
// (intégration, base locale, migration 00087 appliquée).
// Lancement : set -a; . ./.env.local; set +a;
//   npx tsx --conditions=react-server --test tests/geo/public-location-sql.test.ts
// Données de test préfixées puis supprimées.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { getPool } from "../../src/lib/db/pool";
import { haversineM } from "../../src/lib/geo/public-location";
import {
  ADDRESS_ON_REQUEST,
  publicAddress,
  searchMapMarkers,
  searchPublicProperties,
} from "../../src/lib/queries/property-search";
import { canonicalCriteria } from "../../src/lib/search/criteria";
import { filtersFromParsed } from "../../src/lib/search/filters";
import { hasSearchCriteria, parseSearchParams, toSearchQuery } from "../../src/lib/search/params";

const TAG = "TESTMAPSM1";
const pool = getPool();
let owner = "";

async function insert(
  title: string,
  lat: number,
  lng: number,
  opts: { exact?: boolean; accuracy?: string; address?: string; city?: string | null } = {},
) {
  const r = await pool.query<{ id: string }>(
    `INSERT INTO properties (owner_id, title, price, property_type, listing_type, bedrooms, bathrooms, square_meters,
                             city, country_code, status, approved_at, location, exact_location_public, location_accuracy, address)
     VALUES ($1, $2, 100000, 'APARTMENT', 'RENT', 2, 1, 50, $7, 'BJ', 'AVAILABLE', NOW(),
             ST_SetSRID(ST_MakePoint($4, $3), 4326)::geography, $5, $6, $8)
     RETURNING id`,
    [
      owner,
      `${TAG} ${title}`,
      lat,
      lng,
      opts.exact ?? false,
      opts.accuracy ?? "PIN",
      opts.city === undefined ? "Cotonou" : opts.city,
      opts.address ?? null,
    ],
  );
  return r.rows[0].id;
}

async function sqlPoint(id: string) {
  const r = await pool.query<{ lat: number | null; lng: number | null }>(
    `SELECT ST_Y(public_location) AS lat, ST_X(public_location) AS lng FROM properties WHERE id = $1`,
    [id],
  );
  return r.rows[0];
}

/** Ancien calcul (dérivé de l'identifiant, sans secret) : il ne doit plus servir. */
function legacyPoint(id: string, lat: number, lng: number) {
  const d = createHash("sha256").update(`kaabo-loc:${id}`).digest();
  const angle = (d.readUInt16BE(0) / 65535) * 2 * Math.PI;
  const dist = 120 + (d.readUInt16BE(2) / 65535) * 230;
  const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
  return {
    lat: r4(lat + (dist * Math.cos(angle)) / 111_320),
    lng: r4(lng + (dist * Math.sin(angle)) / (111_320 * Math.cos((lat * Math.PI) / 180))),
  };
}

before(async () => {
  owner = (await pool.query<{ id: string }>(`SELECT id FROM users WHERE role = 'OWNER' ORDER BY created_at LIMIT 1`)).rows[0]?.id;
  assert.ok(owner, "compte OWNER manquant en base locale");
  await pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]);
});
after(() => pool.query(`DELETE FROM properties WHERE title LIKE $1`, [`${TAG}%`]));

describe("position publique : décalage aléatoire stocké", () => {
  it("40 annonces au même endroit : décalages de 120 à 350 m, tous différents, non dérivables de l'identifiant", async () => {
    const real = { lat: 6.3654, lng: 2.4183 };
    const seen = new Set<string>();
    let legacyMatches = 0;
    for (let i = 0; i < 40; i++) {
      const id = await insert(`P${i}`, real.lat, real.lng);
      const p = await sqlPoint(id);
      const d = haversineM(real.lat, real.lng, p.lat!, p.lng!);
      assert.ok(d > 100 && d < 370, `décalage ${d} m`);
      seen.add(`${p.lat},${p.lng}`);
      const old = legacyPoint(id, real.lat, real.lng);
      if (old.lat === p.lat && old.lng === p.lng) legacyMatches++;
    }
    assert.ok(seen.size >= 38, `décalages distincts : ${seen.size}/40`);
    assert.equal(legacyMatches, 0, "la position publique ne doit plus suivre l'ancien calcul");
  });

  it("stable : modifier l'annonce (hors position) ne change pas la position publique", async () => {
    const id = await insert("STABLE", 6.37, 2.42);
    const before = await sqlPoint(id);
    await pool.query(`UPDATE properties SET title = title || ' bis', price = price + 1 WHERE id = $1`, [id]);
    assert.deepEqual(await sqlPoint(id), before);
  });

  it("position exacte autorisée : arrondie à ~1 m ; position « ville » : aucun point", async () => {
    const exact = await insert("EXACT", 6.3678912, 2.4123456, { exact: true });
    assert.deepEqual(await sqlPoint(exact), { lat: 6.36789, lng: 2.41235 });
    const city = await insert("CITY", 6.37, 2.42, { accuracy: "CITY" });
    assert.deepEqual(await sqlPoint(city), { lat: null, lng: null });
  });

  it("recalcul possible avec un search_path vide (restauration pg_dump)", async () => {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL search_path = ''");
      const r = await c.query(
        `INSERT INTO public.properties (owner_id, title, price, property_type, listing_type, status, location)
         VALUES ($1, $2, 1, 'APARTMENT', 'RENT', 'DRAFT', public.ST_SetSRID(public.ST_MakePoint(2.4, 6.4), 4326)::public.geography)
         RETURNING public.ST_Y(public_location) AS lat`,
        [owner, `${TAG} SP`],
      );
      assert.ok(Number.isFinite(r.rows[0].lat));
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("les colonnes du décalage ne sortent jamais de la base", async () => {
    const markers = await searchMapMarkers({ q: TAG });
    const { items } = await searchPublicProperties({ q: TAG, perPage: 96 });
    const blob = JSON.stringify([markers, items]);
    assert.ok(!/offset/i.test(blob));
  });
});

describe("filtres géographiques : jamais sur la position exacte", () => {
  let id = "";
  let pub = { lat: 0, lng: 0 };
  const real = { lat: 6.401, lng: 2.351 };

  before(async () => {
    id = await insert("SECRET", real.lat, real.lng);
    const p = await sqlPoint(id);
    pub = { lat: p.lat!, lng: p.lng! };
  });

  const box = (c: { lat: number; lng: number }, half = 0.0004): [number, number, number, number] => [
    c.lng - half, c.lat - half, c.lng + half, c.lat + half,
  ];
  const found = async (f: Parameters<typeof searchPublicProperties>[0]) =>
    (await searchPublicProperties({ q: TAG, perPage: 96, ...f })).items.some((i) => i.id === id);

  it("zone serrée autour de la vraie position (sans la position publique) : rien", async () => {
    assert.ok(haversineM(real.lat, real.lng, pub.lat, pub.lng) > 100);
    assert.equal(await found({ bbox: box(real) }), false);
  });

  it("zone autour de la position publique : trouvée", async () => {
    assert.equal(await found({ bbox: box(pub) }), true);
  });

  it("rayon : mesuré depuis la position publique", async () => {
    assert.equal(await found({ near: { ...pub, radiusM: 1000 } }), true);
    // Centre à ~3 km : hors d'un rayon de 1 km, dans un rayon de 5 km.
    const far = { lat: pub.lat + 0.027, lng: pub.lng };
    assert.equal(await found({ near: { ...far, radiusM: 1000 } }), false);
    assert.equal(await found({ near: { ...far, radiusM: 5000 } }), true);
  });

  it("carte et liste : la position publique, jamais la vraie", async () => {
    const markers = await searchMapMarkers({ q: TAG, near: { ...pub, radiusM: 1000 } });
    const m = markers.find((x) => x.id === id);
    assert.ok(m);
    assert.deepEqual([m.lat, m.lng], [pub.lat, pub.lng]);
    assert.equal(m.exact, false);
    const item = (await searchPublicProperties({ q: TAG, perPage: 96 })).items.find((i) => i.id === id);
    assert.deepEqual([item?.point?.lat, item?.point?.lng], [pub.lat, pub.lng]);
  });
});

describe("paramètres « autour d'un point »", () => {
  it("point arrondi à ~100 m, rayon limité aux valeurs proposées, saisies malformées rejetées", () => {
    const p = parseSearchParams({ near: "6.370412,2.418345", radius: "10" });
    assert.deepEqual(p.near, { lat: 6.37, lng: 2.418 });
    assert.equal(p.radiusKm, 10);
    assert.equal(parseSearchParams({ near: "6.37,2.41", radius: "7" }).radiusKm, 5);
    for (const bad of ["abc", "95,2", ",", "6.37,", ",2.4", "6.37,2.4,1", "1e2,3"]) {
      assert.equal(parseSearchParams({ near: bad }).near, undefined, bad);
    }
    assert.equal(parseSearchParams({ radius: "10" }).radiusKm, undefined);
  });

  it("rayon et zone visible ne se cumulent pas : le rayon l'emporte", () => {
    const p = parseSearchParams({ view: "map", near: "6.37,2.418", bbox: "2.3,6.3,2.5,6.5" });
    assert.equal(p.bbox, undefined);
    assert.ok(parseSearchParams({ view: "map", bbox: "2.3,6.3,2.5,6.5" }).bbox);
  });

  it("aller-retour URL, critère enregistrable, filtre en mètres", () => {
    const p = parseSearchParams({ near: "6.37,2.418", radius: "2" });
    const q = toSearchQuery(p);
    assert.equal(q.near, "6.37,2.418");
    assert.equal(q.radius, "2");
    assert.deepEqual(toSearchQuery(parseSearchParams(q as Record<string, string>)), q);
    assert.equal(toSearchQuery(parseSearchParams({ near: "6.37,2.418" })).radius, undefined, "rayon par défaut omis");
    assert.ok(hasSearchCriteria(p));
    assert.equal(canonicalCriteria(p).near, "6.37,2.418");
    assert.deepEqual(filtersFromParsed(p).near, { lat: 6.37, lng: 2.418, radiusM: 2000 });
  });
});

describe("adresse saisie : jamais publique sans accord", () => {
  it("affichage : zone, sinon libellé neutre ; mode strict : chaîne vide", () => {
    const base = { address: "12 rue des Cocotiers, Cotonou", city: "Cotonou", neighborhood: "Cadjèhoun", exact_location_public: false };
    assert.equal(publicAddress(base), "Cadjèhoun, Cotonou");
    assert.equal(publicAddress({ ...base, exact_location_public: true }), base.address);
    const legacy = { ...base, city: null, neighborhood: null };
    assert.equal(publicAddress(legacy), ADDRESS_ON_REQUEST);
    assert.equal(publicAddress(legacy, { strict: true }), "");
  });

  it("la recherche texte ne sert pas d'oracle sur l'adresse privée", async () => {
    const hidden = await insert("ADDR", 6.39, 2.39, { address: "7 rue Zorbatek, Cotonou" });
    const shown = await insert("ADDRPUB", 6.39, 2.39, { address: "9 rue Zorbatek, Cotonou", exact: true });
    const ids = (await searchPublicProperties({ q: "Zorbatek", perPage: 96 })).items.map((i) => i.id);
    assert.ok(!ids.includes(hidden), "adresse privée trouvable par la recherche");
    assert.ok(ids.includes(shown), "adresse publique introuvable");
    const legacy = await insert("ADDRCITY", 6.39, 2.39, { address: "3 rue Zorbatek, Porto-Novo", city: null });
    const byCity = (await searchPublicProperties({ city: "Zorbatek", perPage: 96 })).items.map((i) => i.id);
    assert.ok(!byCity.includes(legacy));
  });
});
