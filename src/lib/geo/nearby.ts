import "server-only";

import { getPool } from "@/lib/db/pool";

import { haversineM, toPublicPoint } from "./public-location";

// =============================================================================
// Lieux proches d'une annonce (« environnement »).
//
// Source : OpenStreetMap, interrogé via l'API Overpass, une fois par annonce,
// puis mis en cache en base (table property_nearby) avec la date de collecte.
// Rien n'est inventé : un lieu absent d'OpenStreetMap n'apparaît pas, et la
// couverture varie selon les quartiers.
//
// Confidentialité : les distances sont calculées depuis la position PUBLIQUE
// de l'annonce (zone approximative), jamais depuis la position exacte — sinon
// trois distances suffiraient à retrouver l'adresse. Elles sont donc
// indicatives, « à vol d'oiseau », arrondies.
// =============================================================================

export type PoiCategory = "education" | "sante" | "commerce" | "transport" | "services" | "loisirs";

export interface NearbyPoi {
  category: PoiCategory;
  /** Type lisible : « École », « Pharmacie »… */
  kind: string;
  /** Nom dans OpenStreetMap ; vide si le lieu n'y est pas nommé. */
  name: string;
  lat: number;
  lng: number;
  distance_m: number;
}

export const NEARBY_RADIUS_M = 1500;
const PER_KIND = 2;
const PER_CATEGORY = 5;
// Serveurs publics Overpass, essayés dans l'ordre. Ils sont parfois saturés :
// une annonce en échec est retentée automatiquement une heure plus tard.
const OVERPASS_URLS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

export const CATEGORY_LABEL: Record<PoiCategory, string> = {
  education: "Éducation",
  sante: "Santé",
  commerce: "Commerces et banques",
  transport: "Transports et routes",
  services: "Services",
  loisirs: "Loisirs et sport",
};

/** Clé OSM « clé=valeur » → catégorie et libellé. */
const KINDS: Record<string, { category: PoiCategory; kind: string }> = {
  "amenity=school": { category: "education", kind: "École" },
  "amenity=kindergarten": { category: "education", kind: "École maternelle" },
  "amenity=college": { category: "education", kind: "Centre de formation" },
  "amenity=university": { category: "education", kind: "Université" },
  "amenity=hospital": { category: "sante", kind: "Hôpital" },
  "amenity=clinic": { category: "sante", kind: "Clinique / centre de santé" },
  "amenity=pharmacy": { category: "sante", kind: "Pharmacie" },
  "amenity=doctors": { category: "sante", kind: "Cabinet médical" },
  "amenity=marketplace": { category: "commerce", kind: "Marché" },
  "shop=supermarket": { category: "commerce", kind: "Supermarché" },
  "amenity=bank": { category: "commerce", kind: "Banque" },
  "amenity=atm": { category: "commerce", kind: "Distributeur de billets" },
  "amenity=fuel": { category: "transport", kind: "Station-service" },
  "amenity=bus_station": { category: "transport", kind: "Gare routière" },
  "highway=bus_stop": { category: "transport", kind: "Arrêt de bus" },
  "amenity=police": { category: "services", kind: "Police" },
  "amenity=post_office": { category: "services", kind: "Poste" },
  "amenity=townhall": { category: "services", kind: "Mairie / arrondissement" },
  "leisure=pitch": { category: "loisirs", kind: "Terrain de sport" },
  "leisure=sports_centre": { category: "loisirs", kind: "Centre sportif" },
  "leisure=park": { category: "loisirs", kind: "Parc / espace vert" },
};

function overpassQuery(lat: number, lng: number): string {
  const around = `(around:${NEARBY_RADIUS_M},${lat},${lng})`;
  const byKey: Record<string, string[]> = {};
  for (const tag of Object.keys(KINDS)) {
    const [k, v] = tag.split("=");
    (byKey[k] ??= []).push(v);
  }
  const parts = Object.entries(byKey).map(([k, values]) => `nwr["${k}"~"^(${values.join("|")})$"]${around};`);
  return `[out:json][timeout:25];(${parts.join("")});out center tags 400;`;
}

interface OverpassElement {
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

/** Interroge OpenStreetMap autour d'un point. Lève une erreur si le service ne répond pas. */
export async function fetchNearbyFromOsm(lat: number, lng: number): Promise<NearbyPoi[]> {
  let json: { elements?: OverpassElement[] } | null = null;
  let lastError = "aucun serveur";
  for (const url of OVERPASS_URLS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "listing-enrichment/1.0" },
        body: `data=${encodeURIComponent(overpassQuery(lat, lng))}`,
        signal: AbortSignal.timeout(25_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      json = (await res.json()) as { elements?: OverpassElement[] };
      break;
    } catch (err) {
      lastError = `${new URL(url).host} : ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  if (!json) throw new Error(`Overpass indisponible (${lastError})`);

  const all: NearbyPoi[] = [];
  for (const el of json.elements ?? []) {
    const pLat = el.lat ?? el.center?.lat;
    const pLng = el.lon ?? el.center?.lon;
    const tags = el.tags ?? {};
    if (typeof pLat !== "number" || typeof pLng !== "number") continue;
    const tag = Object.keys(KINDS).find((t) => {
      const [k, v] = t.split("=");
      return tags[k] === v;
    });
    if (!tag) continue;
    all.push({
      ...KINDS[tag],
      name: (tags["name:fr"] ?? tags.name ?? "").trim().slice(0, 80),
      lat: Math.round(pLat * 1e5) / 1e5,
      lng: Math.round(pLng * 1e5) / 1e5,
      distance_m: Math.round(haversineM(lat, lng, pLat, pLng) / 10) * 10,
    });
  }

  // Les plus proches d'abord, lieux nommés prioritaires, sans doublon,
  // avec un plafond par type puis par catégorie.
  all.sort((a, b) => Number(!a.name) - Number(!b.name) || a.distance_m - b.distance_m);
  const perKind = new Map<string, number>();
  const perCategory = new Map<string, number>();
  const seen = new Set<string>();
  const out: NearbyPoi[] = [];
  for (const poi of all) {
    const key = `${poi.kind}|${poi.name.toLowerCase()}|${Math.round(poi.distance_m / 50)}`;
    if (seen.has(key)) continue;
    if ((perKind.get(poi.kind) ?? 0) >= PER_KIND) continue;
    if ((perCategory.get(poi.category) ?? 0) >= PER_CATEGORY) continue;
    seen.add(key);
    perKind.set(poi.kind, (perKind.get(poi.kind) ?? 0) + 1);
    perCategory.set(poi.category, (perCategory.get(poi.category) ?? 0) + 1);
    out.push(poi);
  }
  return out.sort((a, b) => a.distance_m - b.distance_m);
}

/**
 * Collecte et met en cache les lieux proches des annonces qui n'en ont pas
 * encore (ou dont les données ont plus de `maxAgeDays` jours).
 * Volontairement lent (quelques annonces par passage) pour respecter le
 * service public Overpass.
 */
export async function enrichListingsWithNearby(batch = 3, maxAgeDays = 90): Promise<{ done: number; failed: number }> {
  const pool = getPool();
  const rows = await pool.query<{
    id: string;
    lat: number;
    lng: number;
    exact_location_public: boolean;
    location_accuracy: string | null;
  }>(
    `SELECT p.id, ST_Y(p.location::geometry) AS lat, ST_X(p.location::geometry) AS lng,
            p.exact_location_public, p.location_accuracy
       FROM public.properties p
       LEFT JOIN public.property_nearby n ON n.property_id = p.id
      WHERE p.location IS NOT NULL
        AND p.location_accuracy IS DISTINCT FROM 'CITY'
        AND p.status IN ('AVAILABLE', 'PENDING_REVIEW')
        AND (n.property_id IS NULL
             OR n.fetched_at < NOW() - ($2::int * INTERVAL '1 day')
             OR (n.status = 'ERROR' AND n.fetched_at < NOW() - INTERVAL '1 hour'))
      ORDER BY n.fetched_at NULLS FIRST, p.created_at DESC
      LIMIT $1`,
    [batch, maxAgeDays],
  );

  let done = 0;
  let failed = 0;
  for (const r of rows.rows) {
    const point = toPublicPoint(r.id, r.lat, r.lng, {
      exactAllowed: r.exact_location_public,
      accuracy: r.location_accuracy,
    });
    if (!point) continue;
    let pois: NearbyPoi[] = [];
    let status: "DONE" | "ERROR" = "DONE";
    try {
      pois = await fetchNearbyFromOsm(point.lat, point.lng);
      done++;
    } catch (err) {
      status = "ERROR";
      failed++;
      console.error("[nearby]", r.id, err instanceof Error ? err.message : err);
    }
    await pool.query(
      `INSERT INTO public.property_nearby (property_id, pois, radius_m, source, status, fetched_at)
       VALUES ($1, $2::jsonb, $3, 'OpenStreetMap', $4, NOW())
       ON CONFLICT (property_id) DO UPDATE
         SET pois = CASE WHEN EXCLUDED.status = 'DONE' THEN EXCLUDED.pois ELSE public.property_nearby.pois END,
             radius_m = EXCLUDED.radius_m, status = EXCLUDED.status, fetched_at = NOW()`,
      [r.id, JSON.stringify(pois), NEARBY_RADIUS_M, status],
    );
    // Politesse envers le service public : une requête à la fois, espacées.
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return { done, failed };
}

export interface ListingPlace {
  point: ReturnType<typeof toPublicPoint>;
  accuracy: string | null;
  pois: NearbyPoi[];
  poisFetchedAt: string | null;
}

/** Position publique et lieux proches d'une annonce, pour sa fiche. */
export async function getListingPlace(propertyId: string): Promise<ListingPlace | null> {
  try {
    const r = await getPool().query<{
      lat: number | null;
      lng: number | null;
      exact_location_public: boolean;
      location_accuracy: string | null;
      pois: NearbyPoi[] | null;
      status: string | null;
      fetched_at: Date | null;
    }>(
      `SELECT ST_Y(p.location::geometry) AS lat, ST_X(p.location::geometry) AS lng,
              p.exact_location_public, p.location_accuracy, n.pois, n.status, n.fetched_at
         FROM public.properties p
         LEFT JOIN public.property_nearby n ON n.property_id = p.id
        WHERE p.id = $1`,
      [propertyId],
    );
    const row = r.rows[0];
    if (!row) return null;
    return {
      point: toPublicPoint(propertyId, row.lat, row.lng, {
        exactAllowed: row.exact_location_public,
        accuracy: row.location_accuracy,
      }),
      accuracy: row.location_accuracy,
      pois: row.status === "DONE" || (row.pois?.length ?? 0) > 0 ? (row.pois ?? []) : [],
      poisFetchedAt: row.fetched_at ? row.fetched_at.toISOString() : null,
    };
  } catch (err) {
    console.error("[nearby] getListingPlace", err instanceof Error ? err.message : err);
    return null;
  }
}
