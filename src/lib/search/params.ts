// =============================================================================
// Lecture unique des paramètres de /search (Lot 2, C1).
//
// Seule porte d'entrée : le formulaire de la page, la barre de l'accueil
// (`location`, `budget`), la page étudiante et les anciens liens passent tous
// par `parseSearchParams()`. Fonction pure, testée dans tests/search/params.test.ts.
// =============================================================================

import { getAllCities, getCountryByCode, type City, type Country } from "@/lib/geo/locations";
import { SEARCH_AMENITIES } from "@/lib/search/amenities";
import { DEFAULT_RADIUS_KM, SEARCH_RADII_KM } from "@/lib/search/limits";

export type RawSearchParams = Record<string, string | string[] | undefined>;

export const SEARCH_SORT_VALUES = ["relevance", "recent", "price-asc", "price-desc", "surface-desc"] as const;
export type SearchSortValue = (typeof SEARCH_SORT_VALUES)[number];

/** Valeurs de l'énumération `property_type`. */
export const PROPERTY_TYPE_VALUES = [
  "APARTMENT",
  "HOUSE",
  "VILLA",
  "STUDIO",
  "ROOM",
  "SHARED_ROOM",
  "COMMERCIAL",
  "LAND",
] as const;
export type PropertyTypeValue = (typeof PROPERTY_TYPE_VALUES)[number];

/** Alias acceptés dans l'URL (anciens liens, page étudiante). */
const TYPE_ALIASES: Record<string, PropertyTypeValue> = {
  APPARTEMENT: "APARTMENT",
  MAISON: "HOUSE",
  BUREAU: "COMMERCIAL",
  TERRAIN: "LAND",
  CHAMBRE: "ROOM",
  COLOCATION: "SHARED_ROOM",
};

export const PER_PAGE_VALUES = [24, 48, 96] as const;
export const VIEW_VALUES = ["grid", "list", "map"] as const;
export type SearchView = (typeof VIEW_VALUES)[number];

export interface ParsedSearch {
  q: string;
  /** Code pays (ISO) ou null pour « tous ». */
  country: Country | null;
  city: City | null;
  /** Slugs de quartiers valides pour la ville choisie. */
  neighborhoods: string[];
  types: PropertyTypeValue[];
  listingType: "RENT" | "SALE" | null;
  minPrice?: number;
  maxPrice?: number;
  minSurface?: number;
  maxSurface?: number;
  minBedrooms?: number;
  minBathrooms?: number;
  amenities: string[];
  premium: boolean;
  vr360: boolean;
  video: boolean;
  recent: boolean;
  sort: SearchSortValue;
  view: SearchView;
  perPage: number;
  page: number;
  /** Zone de carte : [ouest, sud, est, nord]. */
  bbox?: [number, number, number, number];
  /** Recherche autour d'un point (arrondi à ~100 m), rayon en km. */
  near?: { lat: number; lng: number };
  radiusKm?: number;
  /** Bornes incohérentes : aucune requête n'est lancée. */
  invalid: { price: boolean; surface: boolean };
}

/** Dernière valeur d'un champ simple (un champ répété garde la dernière). */
function one(raw: RawSearchParams, key: string): string | undefined {
  const v = raw[key];
  const last = Array.isArray(v) ? v[v.length - 1] : v;
  const t = last?.trim();
  return t ? t : undefined;
}

/** Toutes les valeurs d'un champ multiple (répété ou séparé par des virgules). */
function many(raw: RawSearchParams, key: string): string[] {
  const v = raw[key];
  const list = Array.isArray(v) ? v : v === undefined ? [] : [v];
  return [...new Set(list.flatMap((x) => x.split(",")).map((x) => x.trim()).filter(Boolean))];
}

function num(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value.replace(/\s|\+$/g, ""));
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function count(value: string | undefined): number | undefined {
  const n = num(value);
  return n !== undefined && n >= 1 ? Math.floor(n) : undefined;
}

function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[-'’]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Ville connue dont le nom (ou le slug) correspond exactement au texte saisi. */
function findCityByName(text: string, country: Country | null): City | undefined {
  const t = fold(text);
  const pool = country ? country.cities : getAllCities();
  return pool.find((c) => fold(c.name) === t || fold(c.slug) === t);
}

export { DEFAULT_RADIUS_KM, SEARCH_RADII_KM };

/** « lat,lng » → point arrondi à 3 décimales (~100 m), ou rien. */
function parseNear(value: string | undefined): { lat: number; lng: number } | undefined {
  if (!value || !/^\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*$/.test(value)) return undefined;
  const n = value.split(",").map((x) => Number(x.trim()));
  if (n.length !== 2 || n.some((x) => !Number.isFinite(x))) return undefined;
  const [lat, lng] = n;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return undefined;
  const r = (v: number) => Math.round(v * 1000) / 1000;
  return { lat: r(lat), lng: r(lng) };
}

function parseRadius(value: string | undefined): number {
  const n = Number(value);
  return (SEARCH_RADII_KM as readonly number[]).includes(n) ? n : DEFAULT_RADIUS_KM;
}

function parseBbox(value: string | undefined): [number, number, number, number] | undefined {
  if (!value) return undefined;
  const n = value.split(",").map(Number);
  if (n.length !== 4 || n.some((x) => !Number.isFinite(x))) return undefined;
  const [w, s, e, nn] = n;
  if (w < -180 || e > 180 || s < -90 || nn > 90 || w >= e || s >= nn) return undefined;
  return [w, s, e, nn];
}

export function parseSearchParams(raw: RawSearchParams): ParsedSearch {
  // --- Lieu -------------------------------------------------------------------
  const countryCode = one(raw, "country");
  let country = countryCode && countryCode !== "all" ? (getCountryByCode(countryCode.toUpperCase()) ?? null) : null;
  const citySlug = one(raw, "city");
  let city = (citySlug && country?.cities.find((c) => c.slug === citySlug)) || null;
  // Ville sans pays (lien direct) : on retrouve le pays depuis le slug.
  if (!city && citySlug && !country) {
    city = getAllCities().find((c) => c.slug === citySlug) ?? null;
    if (city) country = getCountryByCode(city.countryCode) ?? null;
  }

  let q = one(raw, "q") ?? "";
  // Barre de l'accueil : `location` = une ville connue, sinon un texte libre.
  const location = one(raw, "location");
  if (location) {
    const known = city ? undefined : findCityByName(location, country);
    if (known) {
      city = known;
      country = getCountryByCode(known.countryCode) ?? country;
    } else if (!q) {
      q = location;
    }
  }

  const neighborhoods = city
    ? many(raw, "neighborhood").filter((slug) => city!.neighborhoods.some((n) => n.slug === slug))
    : [];

  // --- Bien ---------------------------------------------------------------------
  const types = [
    ...new Set(
      many(raw, "type")
        .map((t) => t.toUpperCase())
        .filter((t) => t !== "ALL")
        .map((t) => TYPE_ALIASES[t] ?? t)
        .filter((t): t is PropertyTypeValue => (PROPERTY_TYPE_VALUES as readonly string[]).includes(t)),
    ),
  ];
  const lt = one(raw, "listingType")?.toUpperCase();
  const listingType = lt === "RENT" || lt === "SALE" ? lt : null;

  // --- Prix (formulaire, puis alias `budget` de l'accueil) ----------------------
  let minPrice = num(one(raw, "minPrice"));
  let maxPrice = num(one(raw, "maxPrice"));
  const budget = one(raw, "budget");
  if (budget && budget !== "all" && minPrice === undefined && maxPrice === undefined) {
    const range = budget.match(/^(\d+)\s*-\s*(\d+)$/);
    const floor = budget.match(/^(\d+)\+$/);
    if (range) {
      minPrice = Number(range[1]);
      maxPrice = Number(range[2]);
    } else if (floor) {
      minPrice = Number(floor[1]);
    }
  }
  const minSurface = num(one(raw, "minSurface"));
  const maxSurface = num(one(raw, "maxSurface"));

  // --- Équipements et caractéristiques ------------------------------------------
  const known = new Set(SEARCH_AMENITIES.map((a) => a.key));
  const amenities = many(raw, "amenities").filter((k) => known.has(k));
  const flag = (key: string) => one(raw, key) === "1";

  // --- Présentation -------------------------------------------------------------
  const s = (one(raw, "sort") ?? "").replace("_", "-");
  const sort = (SEARCH_SORT_VALUES as readonly string[]).includes(s) ? (s as SearchSortValue) : "relevance";
  const v = one(raw, "view");
  const view: SearchView = v === "list" || v === "map" ? v : "grid";
  const pp = Number(one(raw, "perPage"));
  const perPage = (PER_PAGE_VALUES as readonly number[]).includes(pp) ? pp : 24;
  const page = Math.max(1, Math.floor(Number(one(raw, "page"))) || 1);

  // `targets` (ancien filtre étudiant) est volontairement ignoré.
  const near = parseNear(one(raw, "near"));
  return {
    q,
    country,
    city,
    neighborhoods,
    types,
    listingType,
    minPrice,
    maxPrice,
    minSurface,
    maxSurface,
    minBedrooms: count(one(raw, "bedrooms")),
    minBathrooms: count(one(raw, "bathrooms")),
    amenities,
    premium: flag("premium"),
    vr360: flag("vr360"),
    video: flag("video"),
    recent: flag("recent"),
    sort,
    view,
    perPage,
    page,
    // Rayon et zone visible ne se cumulent pas : le rayon l'emporte.
    bbox: view === "map" && !near ? parseBbox(one(raw, "bbox")) : undefined,
    near,
    radiusKm: near ? parseRadius(one(raw, "radius")) : undefined,
    invalid: {
      price: minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice,
      surface: minSurface !== undefined && maxSurface !== undefined && minSurface > maxSurface,
    },
  };
}

/** Forme canonique dans l'URL (sans alias) : base de tous les liens de la page. */
export interface SearchQuery {
  q?: string;
  country?: string;
  city?: string;
  neighborhood?: string[];
  type?: string[];
  listingType?: string;
  minPrice?: string;
  maxPrice?: string;
  minSurface?: string;
  maxSurface?: string;
  bedrooms?: string;
  bathrooms?: string;
  amenities?: string[];
  premium?: string;
  vr360?: string;
  video?: string;
  recent?: string;
  sort?: string;
  view?: string;
  perPage?: string;
  page?: string;
  bbox?: string;
  near?: string;
  radius?: string;
}

export function toSearchQuery(p: ParsedSearch): SearchQuery {
  const str = (n: number | undefined) => (n === undefined ? undefined : String(n));
  const list = (l: string[]) => (l.length ? l : undefined);
  const flag = (b: boolean) => (b ? "1" : undefined);
  const q: SearchQuery = {
    q: p.q || undefined,
    country: p.country?.code,
    city: p.city?.slug,
    neighborhood: list(p.neighborhoods),
    type: list(p.types),
    listingType: p.listingType ?? undefined,
    minPrice: str(p.minPrice),
    maxPrice: str(p.maxPrice),
    minSurface: str(p.minSurface),
    maxSurface: str(p.maxSurface),
    bedrooms: str(p.minBedrooms),
    bathrooms: str(p.minBathrooms),
    amenities: list(p.amenities),
    premium: flag(p.premium),
    vr360: flag(p.vr360),
    video: flag(p.video),
    recent: flag(p.recent),
    sort: p.sort === "relevance" ? undefined : p.sort,
    view: p.view === "grid" ? undefined : p.view,
    perPage: p.perPage === 24 ? undefined : String(p.perPage),
    page: p.page > 1 ? String(p.page) : undefined,
    bbox: p.bbox?.join(","),
    near: p.near ? `${p.near.lat},${p.near.lng}` : undefined,
    radius: p.near && p.radiusKm !== DEFAULT_RADIUS_KM ? String(p.radiusKm) : undefined,
  };
  for (const k of Object.keys(q) as (keyof SearchQuery)[]) if (q[k] === undefined) delete q[k];
  return q;
}

/** Le parcours a-t-il au moins un critère (hors présentation) ? */
export function hasSearchCriteria(p: ParsedSearch): boolean {
  return Boolean(
    p.q ||
      p.country ||
      p.city ||
      p.neighborhoods.length ||
      p.types.length ||
      p.listingType ||
      p.minPrice !== undefined ||
      p.maxPrice !== undefined ||
      p.minSurface !== undefined ||
      p.maxSurface !== undefined ||
      p.minBedrooms !== undefined ||
      p.minBathrooms !== undefined ||
      p.amenities.length ||
      p.premium ||
      p.vr360 ||
      p.video ||
      p.recent ||
      p.near,
  );
}
