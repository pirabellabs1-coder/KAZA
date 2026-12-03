// =============================================================================
// Critères lus (ParsedSearch) → filtres SQL de la recherche (SearchFilters).
// Partagé par la page /search et la tâche d'alertes (Lot 2, C2) : une alerte
// trouve exactement ce que la page afficherait pour les mêmes critères.
// =============================================================================

import type { SearchFilters } from "@/lib/queries/property-search";
import { amenitySynonymGroups } from "@/lib/search/amenities";
import type { ParsedSearch } from "@/lib/search/params";

/** Filtres de contenu (hors tri, pagination et zone de carte). */
export function filtersFromParsed(p: ParsedSearch): SearchFilters {
  const neighborhoods = p.city
    ? p.neighborhoods
        .map((slug) => p.city!.neighborhoods.find((n) => n.slug === slug)?.name)
        .filter((x): x is string => Boolean(x))
    : [];
  return {
    // Le texte libre se combine avec la ville (ET).
    q: p.q || undefined,
    city: p.city?.name,
    countryCode: p.country?.code,
    neighborhoods,
    types: p.types,
    listingType: p.listingType ?? undefined,
    minPrice: p.minPrice,
    maxPrice: p.maxPrice,
    minBedrooms: p.minBedrooms,
    minBathrooms: p.minBathrooms,
    minSurface: p.minSurface,
    maxSurface: p.maxSurface,
    amenityGroups: amenitySynonymGroups(p.amenities),
    withPanorama: p.vr360,
    withVideo: p.video,
    publishedWithinDays: p.recent ? 30 : undefined,
    boostedOnly: p.premium,
    near: p.near && p.radiusKm ? { ...p.near, radiusM: p.radiusKm * 1000 } : undefined,
  };
}
