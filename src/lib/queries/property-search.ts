import "server-only";

import { getPool } from "@/lib/db/pool";
import { PUBLIC_POINT_SQL, toPublicPoint, type PublicPoint } from "@/lib/geo/public-location";
import { getActiveBoostedPropertyIds } from "@/lib/queries/boosts";
import type { PublicProperty } from "@/lib/queries/properties";
import { PUBLIC_LISTING_SQL } from "@/lib/listings/visibility";
import { MAP_MARKER_LIMIT } from "@/lib/search/limits";
import { awaitingConfirmationSql } from "@/lib/listings/freshness";

// =============================================================================
// Recherche publique d'annonces : tous les filtres, le vrai total, la
// pagination, le tri et la zone de carte. Lecture seule, annonces AVAILABLE
// uniquement. Les coordonnées renvoyées sont les positions PUBLIQUES
// (approximatives sauf accord du propriétaire) — jamais la position exacte.
// =============================================================================

export const SEARCH_SORTS = ["relevance", "recent", "price-asc", "price-desc", "surface-desc"] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];

export interface SearchFilters {
  q?: string;
  city?: string;
  neighborhoods?: string[];
  countryCode?: string;
  /** Types de bien acceptés (OU entre eux). */
  types?: string[];
  listingType?: "RENT" | "SALE";
  minPrice?: number;
  maxPrice?: number;
  minBedrooms?: number;
  minBathrooms?: number;
  minSurface?: number;
  maxSurface?: number;
  verifiedOnly?: boolean;
  /**
   * Équipements exigés : un groupe de synonymes par équipement (ET entre les
   * groupes, OU à l'intérieur d'un groupe). Voir src/lib/search/amenities.ts.
   */
  amenityGroups?: string[][];
  /** Annonces avec visite 360°. */
  withPanorama?: boolean;
  /** Annonces avec vidéo. */
  withVideo?: boolean;
  /** Annonces mises en ligne (validées) depuis moins de N jours. */
  publishedWithinDays?: number;
  /** Fenêtre de mise en ligne ]approvedAfter, approvedUntil] (tâche d'alertes, C2). */
  approvedAfter?: Date;
  approvedUntil?: Date;
  /** Annonces mises en avant (boost actif) uniquement. */
  boostedOnly?: boolean;
  /** Annonces dont la disponibilité a été confirmée depuis moins de N jours. */
  confirmedWithinDays?: number;
  /** Zone visible de la carte : [ouest, sud, est, nord]. */
  bbox?: [number, number, number, number];
  /** Autour d'un point : rayon en mètres, mesuré sur la position PUBLIQUE. */
  near?: { lat: number; lng: number; radiusM: number };
  sort?: SearchSort;
  page?: number;
  perPage?: number;
}

export interface SearchResultItem extends PublicProperty {
  city: string | null;
  neighborhood: string | null;
  availabilityConfirmedAt: string | null;
  point: PublicPoint | null;
}

export interface SearchResult {
  /** false = erreur technique (distincte d'une recherche sans résultat). */
  ok: boolean;
  items: SearchResultItem[];
  total: number;
  page: number;
  perPage: number;
  pageCount: number;
}

const DEFAULT_PHOTO = "/images/annonce-sans-photo.svg";

function likePattern(v: string): string {
  return `%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

function buildWhere(f: SearchFilters, boosted: Set<string>): { sql: string; params: unknown[] } {
  // Règle publique unique : disponible ET validée (src/lib/listings/visibility.ts).
  const where: string[] = [PUBLIC_LISTING_SQL];
  const params: unknown[] = [];
  const add = (clause: (i: number) => string, value: unknown) => {
    params.push(value);
    where.push(clause(params.length));
  };

  if (f.q?.trim()) {
    add(
      // L'adresse saisie n'est cherchée que si elle est publique : sinon la
      // recherche servirait d'oracle pour la reconstituer.
      (i) =>
        `(p.title ILIKE $${i} OR (p.exact_location_public AND p.address ILIKE $${i}) OR p.city ILIKE $${i} OR p.neighborhood ILIKE $${i})`,
      likePattern(f.q.trim()),
    );
  }
  if (f.city?.trim()) {
    add(
      (i) =>
        `(lower(p.city) = lower($${i}) OR (p.city IS NULL AND p.exact_location_public AND p.address ILIKE '%' || $${i} || '%'))`,
      f.city.trim(),
    );
  }
  if (f.neighborhoods?.length) {
    add((i) => `lower(p.neighborhood) = ANY($${i}::text[])`, f.neighborhoods.map((n) => n.toLowerCase()));
  }
  if (f.countryCode) add((i) => `(p.country_code = $${i} OR p.country_code IS NULL)`, f.countryCode.toUpperCase());
  if (f.types?.length) add((i) => `p.property_type::text = ANY($${i}::text[])`, f.types);
  if (f.listingType) add((i) => `p.listing_type::text = $${i}`, f.listingType);
  if (isNum(f.minPrice)) add((i) => `p.price >= $${i}`, f.minPrice);
  if (isNum(f.maxPrice)) add((i) => `p.price <= $${i}`, f.maxPrice);
  if (isNum(f.minBedrooms)) add((i) => `p.bedrooms >= $${i}`, f.minBedrooms);
  if (isNum(f.minBathrooms)) add((i) => `p.bathrooms >= $${i}`, f.minBathrooms);
  if (isNum(f.minSurface)) add((i) => `p.square_meters >= $${i}`, f.minSurface);
  if (isNum(f.maxSurface)) add((i) => `p.square_meters <= $${i}`, f.maxSurface);
  if (f.verifiedOnly) where.push(`u.is_verified = true`);
  for (const group of f.amenityGroups ?? []) {
    if (group.length) add((i) => `p.amenities && $${i}::text[]`, group);
  }
  if (f.withPanorama) where.push(`(p.panorama_url IS NOT NULL OR jsonb_array_length(p.panorama_scenes) > 0)`);
  if (f.withVideo) where.push(`EXISTS (SELECT 1 FROM public.property_videos v WHERE v.property_id = p.id)`);
  if (isNum(f.publishedWithinDays)) {
    add((i) => `p.approved_at >= NOW() - ($${i}::int * INTERVAL '1 day')`, f.publishedWithinDays);
  }
  if (f.approvedAfter) add((i) => `p.approved_at > $${i}`, f.approvedAfter);
  if (f.approvedUntil) add((i) => `p.approved_at <= $${i}`, f.approvedUntil);
  if (f.boostedOnly) add((i) => `p.id = ANY($${i}::uuid[])`, [...boosted]);
  if (isNum(f.confirmedWithinDays)) {
    add((i) => `p.availability_confirmed_at >= NOW() - ($${i}::int * INTERVAL '1 day')`, f.confirmedWithinDays);
  }
  if (f.bbox && f.bbox.every((n) => Number.isFinite(n))) {
    const [w, s, e, n] = f.bbox;
    params.push(w, s, e, n);
    const i = params.length - 3;
    // Position PUBLIQUE (00087) : filtrer sur la position exacte permettrait
    // de l'encadrer en déplaçant la carte.
    where.push(`p.public_location && ST_MakeEnvelope($${i}, $${i + 1}, $${i + 2}, $${i + 3}, 4326)`);
  }
  if (f.near && [f.near.lat, f.near.lng, f.near.radiusM].every((n) => Number.isFinite(n))) {
    const r = Math.min(Math.max(f.near.radiusM, 100), 50_000);
    // Pré-filtre en degrés (utilise l'index GiST de public_location), puis
    // distance exacte en mètres.
    const cosLat = Math.cos((Math.min(Math.abs(f.near.lat), 85) * Math.PI) / 180);
    params.push(f.near.lng, f.near.lat, r, r / (111_320 * cosLat));
    const i = params.length - 3;
    where.push(
      `p.public_location && ST_Expand(ST_SetSRID(ST_MakePoint($${i}, $${i + 1}), 4326), $${i + 3})
       AND ST_DWithin(p.public_location::geography, ST_SetSRID(ST_MakePoint($${i}, $${i + 1}), 4326)::geography, $${i + 2})`,
    );
  }
  return { sql: where.join(" AND "), params };
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/**
 * Ordre des résultats. « Récentes » = date de mise en ligne effective
 * (`approved_at`). Tri par prix sans type d'offre choisi : les locations
 * d'abord, puis les ventes, chacune triée par prix (un loyer et un prix de
 * vente ne se comparent pas).
 */
function orderBy(sort: SearchSort | undefined, boostedParam: number | null, listingType?: string): string {
  const boost = boostedParam ? `(p.id = ANY($${boostedParam}::uuid[])) DESC, ` : "";
  const offerFirst = listingType ? "" : `(p.listing_type::text = 'SALE') ASC, `;
  // Fraîcheur (C3) : une annonce « à confirmer » (14 jours sans confirmation)
  // passe après les annonces confirmées. Pour un tri explicite, le critère
  // demandé reste prioritaire : la fraîcheur ne départage que les égalités.
  const stale = `${awaitingConfirmationSql("NOW()")} ASC, `;
  switch (sort) {
    case "price-asc":
      return `${offerFirst}p.price ASC, ${stale}p.approved_at DESC, p.id`;
    case "price-desc":
      return `${offerFirst}p.price DESC, ${stale}p.approved_at DESC, p.id`;
    case "surface-desc":
      return `p.square_meters DESC NULLS LAST, ${stale}p.approved_at DESC, p.id`;
    case "recent":
      return `p.approved_at DESC, ${stale}p.id`;
    default:
      // Pertinence : annonces sponsorisées, puis confirmées avant « à
      // confirmer », puis date de confirmation, puis mise en ligne.
      return `${boost}${stale}p.availability_confirmed_at DESC NULLS LAST, p.approved_at DESC, p.id`;
  }
}

interface Row {
  id: string;
  title: string;
  description: string | null;
  listing_type: string | null;
  price: string;
  bedrooms: number | null;
  bathrooms: number | null;
  square_meters: number | null;
  property_type: string;
  status: string;
  address: string | null;
  city: string | null;
  neighborhood: string | null;
  amenities: string[] | null;
  views_count: number | null;
  created_at: Date;
  availability_confirmed_at: Date | null;
  panorama_url: string | null;
  panorama_scenes: Array<{ url: string; label?: string }> | null;
  location_accuracy: string | null;
  exact_location_public: boolean;
  pub_lat: number | null;
  pub_lng: number | null;
  photos: string[] | null;
  owner_id: string | null;
  owner_first_name: string | null;
  owner_last_name: string | null;
  owner_role: string | null;
  owner_verified: boolean | null;
}

const SELECT = `
  p.id, p.title, p.description, p.listing_type::text AS listing_type, p.price,
  p.bedrooms, p.bathrooms, p.square_meters, p.property_type::text AS property_type,
  p.status::text AS status, p.address, p.city, p.neighborhood, p.amenities,
  p.views_count, p.created_at, p.availability_confirmed_at,
  p.panorama_url, p.panorama_scenes, p.location_accuracy, p.exact_location_public,
  ${PUBLIC_POINT_SQL},
  (SELECT array_agg(ph.photo_url ORDER BY ph.display_order)
     FROM public.property_photos ph WHERE ph.property_id = p.id) AS photos,
  u.id AS owner_id, u.first_name AS owner_first_name, u.last_name AS owner_last_name,
  u.role::text AS owner_role, u.is_verified AS owner_verified
`;

function mapRow(r: Row, boosted: Set<string>): SearchResultItem {
  const photos = r.photos?.filter(Boolean) ?? [];
  return {
    id: r.id,
    title: r.title,
    description: r.description ?? "",
    listingType: r.listing_type ?? "RENT",
    price: Number(r.price),
    bedrooms: r.bedrooms ?? 0,
    bathrooms: r.bathrooms ?? 0,
    sqm: r.square_meters ?? 0,
    type: r.property_type,
    status: r.status,
    address: publicAddress(r),
    city: r.city,
    neighborhood: r.neighborhood,
    amenities: r.amenities ?? [],
    viewsCount: r.views_count ?? 0,
    createdAt: r.created_at.toISOString(),
    availabilityConfirmedAt: r.availability_confirmed_at?.toISOString() ?? null,
    primaryPhotoUrl: photos[0] ?? DEFAULT_PHOTO,
    photos: photos.length > 0 ? photos : [DEFAULT_PHOTO],
    panoramaUrl: r.panorama_url,
    panoramaScenes: r.panorama_scenes ?? [],
    isBoosted: boosted.has(r.id),
    owner: r.owner_id
      ? {
          id: r.owner_id,
          firstName: r.owner_first_name ?? "",
          lastName: r.owner_last_name ?? "",
          role: r.owner_role ?? "OWNER",
          isVerified: Boolean(r.owner_verified),
        }
      : null,
    point: toPublicPoint(r.pub_lat, r.pub_lng, r.exact_location_public),
  };
}

/**
 * Adresse affichable publiquement : « Quartier, Ville » quand ces champs
 * existent ; l'adresse complète seulement si le propriétaire l'a autorisé
 * (ou pour les anciennes annonces qui n'ont que ce champ).
 */
export function publicAddress(
  r: {
    address: string | null;
    city: string | null;
    neighborhood: string | null;
    exact_location_public: boolean;
  },
  /** strict : chaîne vide plutôt qu'un libellé si la zone est inconnue (API, webhooks). */
  opts: { strict?: boolean } = {},
): string {
  if (r.exact_location_public && r.address) return r.address;
  const parts = [r.neighborhood, r.city].filter(Boolean);
  if (parts.length > 0) return parts.join(", ");
  // Jamais l'adresse saisie sans accord du propriétaire.
  return opts.strict ? "" : ADDRESS_ON_REQUEST;
}

/** Libellé affiché quand ni quartier ni ville ne sont connus. */
export const ADDRESS_ON_REQUEST = "Adresse communiquée par le propriétaire";

export async function searchPublicProperties(filters: SearchFilters = {}): Promise<SearchResult> {
  const perPage = Math.min(Math.max(filters.perPage ?? 24, 1), 96);
  const page = Math.max(filters.page ?? 1, 1);
  const empty: SearchResult = { ok: true, items: [], total: 0, page, perPage, pageCount: 0 };

  try {
    const pool = getPool();
    const boosted = await getActiveBoostedPropertyIds();
    const { sql: where, params } = buildWhere(filters, boosted);

    const from = `FROM public.properties p LEFT JOIN public.users u ON u.id = p.owner_id WHERE ${where}`;
    const count = await pool.query<{ n: string }>(`SELECT count(*) AS n ${from}`, params);
    const total = Number(count.rows[0]?.n ?? 0);
    if (total === 0) return empty;

    const listParams = [...params];
    let boostedParam: number | null = null;
    if (boosted.size > 0) {
      listParams.push([...boosted]);
      boostedParam = listParams.length;
    }
    listParams.push(perPage, (page - 1) * perPage);
    const rows = await pool.query<Row>(
      `SELECT ${SELECT} ${from}
        ORDER BY ${orderBy(filters.sort, boostedParam, filters.listingType)}
        LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams,
    );

    return {
      ok: true,
      items: rows.rows.map((r) => mapRow(r, boosted)),
      total,
      page,
      perPage,
      pageCount: Math.ceil(total / perPage),
    };
  } catch (err) {
    console.error("[queries/property-search]", err instanceof Error ? err.message : err);
    return { ...empty, ok: false };
  }
}

/**
 * Identifiants des annonces publiques correspondant aux filtres (même
 * `buildWhere` que la page), plus récentes d'abord. Lève en cas d'erreur SQL :
 * l'appelant (tâche d'alertes) ne doit pas confondre panne et « aucune annonce ».
 */
export async function searchPublicPropertyIds(filters: SearchFilters, limit = 200): Promise<string[]> {
  const { sql: where, params } = buildWhere(filters, await getActiveBoostedPropertyIds());
  params.push(Math.min(Math.max(limit, 1), 1000));
  const rows = await getPool().query<{ id: string }>(
    `SELECT p.id FROM public.properties p LEFT JOIN public.users u ON u.id = p.owner_id
      WHERE ${where}
      ORDER BY p.approved_at DESC, p.id
      LIMIT $${params.length}`,
    params,
  );
  return rows.rows.map((r) => r.id);
}

export interface MapMarker {
  id: string;
  title: string;
  price: number;
  listingType: string;
  type: string;
  bedrooms: number;
  photo: string | null;
  area: string;
  lat: number;
  lng: number;
  exact: boolean;
  verified: boolean;
}

/** Marqueurs de la carte pour les mêmes filtres (max 500, sans pagination). */
export async function searchMapMarkers(filters: SearchFilters = {}): Promise<MapMarker[]> {
  try {
    const { sql: where, params } = buildWhere(filters, await getActiveBoostedPropertyIds());
    const rows = await getPool().query<Row>(
      `SELECT ${SELECT}
         FROM public.properties p LEFT JOIN public.users u ON u.id = p.owner_id
        WHERE ${where} AND p.public_location IS NOT NULL
        ORDER BY p.approved_at DESC, p.id
        LIMIT ${MAP_MARKER_LIMIT}`,
      params,
    );
    const out: MapMarker[] = [];
    for (const r of rows.rows) {
      const point = toPublicPoint(r.pub_lat, r.pub_lng, r.exact_location_public);
      if (!point) continue;
      out.push({
        id: r.id,
        title: r.title,
        price: Number(r.price),
        listingType: r.listing_type ?? "RENT",
        type: r.property_type,
        bedrooms: r.bedrooms ?? 0,
        photo: r.photos?.[0] ?? null,
        area: publicAddress(r),
        lat: point.lat,
        lng: point.lng,
        exact: point.exact,
        verified: Boolean(r.owner_verified),
      });
    }
    return out;
  } catch (err) {
    console.error("[queries/property-search] markers", err instanceof Error ? err.message : err);
    return [];
  }
}
