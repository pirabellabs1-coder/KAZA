// =============================================================================
// Critères canoniques d'une recherche enregistrée (Lot 2, C2).
//
// Une recherche enregistrée garde les IDENTIFIANTS (pays, ville, quartiers) et
// tous les filtres de C1, sans la présentation (tri, vue, page, zone de carte).
// Clés triées, listes triées et uniques, valeurs vides retirées : deux
// recherches équivalentes donnent le même JSON, donc la même empreinte.
// La relance repasse par `parseSearchParams()` : aller-retour testé.
// =============================================================================

import { createHash } from "node:crypto";

import { SEARCH_AMENITIES } from "@/lib/search/amenities";
import {
  parseSearchParams,
  toSearchQuery,
  type ParsedSearch,
  type RawSearchParams,
  type SearchQuery,
} from "@/lib/search/params";

export type CanonicalCriteria = Record<string, string | string[]>;

/** Champs de présentation, exclus des critères enregistrés. */
const PRESENTATION: (keyof SearchQuery)[] = ["sort", "view", "perPage", "page", "bbox"];

export function canonicalCriteria(p: ParsedSearch): CanonicalCriteria {
  const query = toSearchQuery(p);
  const out: CanonicalCriteria = {};
  for (const key of Object.keys(query).sort() as (keyof SearchQuery)[]) {
    if (PRESENTATION.includes(key)) continue;
    const v = query[key];
    if (v === undefined || v === "") continue;
    out[key] = Array.isArray(v) ? [...new Set(v)].sort() : v;
  }
  return out;
}

export function criteriaHash(c: CanonicalCriteria): string {
  return createHash("sha256").update(JSON.stringify(c)).digest("hex");
}

/** Critères enregistrés (anciens ou canoniques) → critères lus. */
export function parseCriteria(stored: unknown): ParsedSearch {
  const raw: RawSearchParams = {};
  if (stored && typeof stored === "object") {
    for (const [k, v] of Object.entries(stored as Record<string, unknown>)) {
      if (typeof v === "string") raw[k] = v;
      else if (Array.isArray(v)) raw[k] = v.filter((x): x is string => typeof x === "string");
    }
  }
  // Anciennes lignes (avant C2) : la ville était enregistrée par son nom.
  if (typeof raw.city === "string" && !raw.location && !/^[a-z0-9-]+$/.test(raw.city)) {
    raw.location = raw.city;
    delete raw.city;
  }
  return parseSearchParams(raw);
}

/** Adresse de relance de la recherche. */
export function criteriaUrl(stored: unknown): string {
  const query = canonicalCriteria(parseCriteria(stored));
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (Array.isArray(v)) v.forEach((x) => sp.append(k, x));
    else sp.set(k, v);
  }
  const qs = sp.toString();
  return qs ? `/search?${qs}` : "/search";
}

const TYPE_LABELS: Record<string, string> = {
  APARTMENT: "Appartement",
  HOUSE: "Maison",
  VILLA: "Villa",
  STUDIO: "Studio",
  ROOM: "Chambre",
  SHARED_ROOM: "Colocation",
  COMMERCIAL: "Bureau / Commerce",
  LAND: "Terrain",
};

const fcfa = (n: number) => `${n.toLocaleString("fr-FR").replace(/ | /g, " ")} FCFA`;

/** Libellé lisible (au plus ~120 caractères). */
export function criteriaLabel(p: ParsedSearch): string {
  const parts: string[] = [];
  if (p.types.length) parts.push(p.types.map((t) => TYPE_LABELS[t] ?? t).join(" ou "));
  if (p.listingType) parts.push(p.listingType === "SALE" ? "à vendre" : "à louer");
  if (p.city) {
    const hoods = p.neighborhoods
      .map((s) => p.city!.neighborhoods.find((n) => n.slug === s)?.name)
      .filter(Boolean);
    parts.push(hoods.length ? `${hoods.join(", ")} (${p.city.name})` : p.city.name);
  } else if (p.country) {
    parts.push(p.country.name);
  }
  if (p.q) parts.push(`« ${p.q} »`);
  if (p.minPrice !== undefined && p.maxPrice !== undefined) parts.push(`${fcfa(p.minPrice)} à ${fcfa(p.maxPrice)}`);
  else if (p.maxPrice !== undefined) parts.push(`≤ ${fcfa(p.maxPrice)}`);
  else if (p.minPrice !== undefined) parts.push(`≥ ${fcfa(p.minPrice)}`);
  if (p.minBedrooms) parts.push(`${p.minBedrooms}+ ch.`);
  if (p.minBathrooms) parts.push(`${p.minBathrooms}+ sdb`);
  if (p.amenities.length) {
    parts.push(p.amenities.map((k) => SEARCH_AMENITIES.find((a) => a.key === k)?.label ?? k).join(", "));
  }
  const label = parts.join(" · ") || "Toutes les annonces";
  return label.length > 120 ? `${label.slice(0, 117)}…` : label;
}
