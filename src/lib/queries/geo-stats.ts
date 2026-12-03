import "server-only";

import { getPool } from "@/lib/db/pool";
import { COUNTRIES, getAllCities, type City } from "@/lib/geo/locations";
import { PUBLIC_LISTING_SQL } from "@/lib/listings/visibility";

// =============================================================================
// Kaabo — Stats géographiques live (counts par pays, par ville, prix moyen)
//
// Lot 2, C1 : une seule requête groupée (au lieu de charger toutes les
// annonces), avec la même règle de visibilité et la même correspondance de
// ville que la recherche (`city`, sinon l'adresse si elle est publique, pour les anciennes annonces).
// Ainsi le compteur d'une ville égale le total affiché par /search pour elle.
// =============================================================================

export interface GeoStats {
  countryCounts: Record<string, number>;
  cityCounts: Record<string, number>;
  cityAvgPrice: Record<string, number>;
  total: number;
  topNeighborhoodsByCountry: Record<
    string,
    Array<{ name: string; slug: string; city: string; citySlug: string; avgPrice: number; count: number }>
  >;
}

const EMPTY: GeoStats = { countryCounts: {}, cityCounts: {}, cityAvgPrice: {}, total: 0, topNeighborhoodsByCountry: {} };

interface GroupRow {
  country_code: string | null;
  city: string | null;
  neighborhood: string | null;
  /** Adresse, seulement pour les anciennes annonces sans ville. */
  address: string | null;
  is_rent: boolean;
  n: string;
  rent_sum: string | null;
  rent_n: string;
}

/**
 * Villes que la recherche associe à ce groupe d'annonces, par la même règle que
 * ses filtres `city` + `countryCode` : nom de ville égal, ou (anciennes annonces
 * sans ville) nom contenu dans l'adresse — une adresse peut alors en citer
 * plusieurs, comptée pour chacune comme dans la recherche ; un pays renseigné
 * doit être celui de la ville.
 */
function matchCities(row: GroupRow, cities: City[]): City[] {
  const sameCountry = (c: City) => !row.country_code || row.country_code === c.countryCode;
  if (row.city) return cities.filter((c) => c.name.toLowerCase() === row.city && sameCountry(c));
  if (!row.address) return [];
  return cities.filter((c) => row.address!.includes(c.name.toLowerCase()) && sameCountry(c));
}

export async function getGeoStats(): Promise<GeoStats> {
  let rows: GroupRow[];
  try {
    const res = await getPool().query<GroupRow>(
      `SELECT p.country_code,
              lower(p.city) AS city,
              lower(p.neighborhood) AS neighborhood,
              CASE WHEN p.city IS NULL AND p.exact_location_public THEN lower(p.address) END AS address,
              (p.listing_type::text IS DISTINCT FROM 'SALE') AS is_rent,
              count(*) AS n,
              sum(p.price) FILTER (WHERE p.price > 0 AND p.listing_type::text IS DISTINCT FROM 'SALE') AS rent_sum,
              count(*) FILTER (WHERE p.price > 0 AND p.listing_type::text IS DISTINCT FROM 'SALE') AS rent_n
         FROM public.properties p
        WHERE ${PUBLIC_LISTING_SQL}
        GROUP BY 1, 2, 3, 4, 5`,
    );
    rows = res.rows;
  } catch (err) {
    console.error("[queries/geo-stats]", err instanceof Error ? err.message : err);
    return EMPTY;
  }

  const cities = getAllCities();
  const countryCounts: Record<string, number> = {};
  const cityCounts: Record<string, number> = {};
  const citySum: Record<string, number> = {};
  const cityN: Record<string, number> = {};
  for (const country of COUNTRIES) countryCounts[country.code] = 0;
  for (const city of cities) {
    cityCounts[city.slug] = 0;
    citySum[city.slug] = 0;
    cityN[city.slug] = 0;
  }

  const hood: Record<
    string,
    { name: string; slug: string; city: string; citySlug: string; countryCode: string; sum: number; rentN: number; count: number }
  > = {};
  let total = 0;

  for (const row of rows) {
    const n = Number(row.n);
    const rentN = Number(row.rent_n);
    const rentSum = Number(row.rent_sum ?? 0);
    total += n;

    const matched = matchCities(row, cities);
    // Pays : celui de l'annonce, sinon celui de sa ville (une seule fois).
    // Écart connu : la recherche par pays inclut aussi les annonces sans pays.
    const countryCode = row.country_code ?? matched[0]?.countryCode;
    if (countryCode) countryCounts[countryCode] = (countryCounts[countryCode] ?? 0) + n;

    for (const city of matched) {
      cityCounts[city.slug] += n;
      citySum[city.slug] += rentSum;
      cityN[city.slug] += rentN;

      // Quartier : même règle que le filtre `neighborhood` de la recherche
      // (égalité sur la colonne), pour que le lien donne le même nombre.
      const nb = row.neighborhood ? city.neighborhoods.find((h) => h.name.toLowerCase() === row.neighborhood) : undefined;
      if (!nb) continue;
      const key = `${city.countryCode}:${city.slug}:${nb.slug}`;
      const agg = (hood[key] ??= {
        name: nb.name,
        slug: nb.slug,
        city: city.name,
        citySlug: city.slug,
        countryCode: city.countryCode,
        sum: 0,
        rentN: 0,
        count: 0,
      });
      agg.count += n;
      agg.sum += rentSum;
      agg.rentN += rentN;
    }
  }

  const cityAvgPrice: Record<string, number> = {};
  for (const city of cities) {
    cityAvgPrice[city.slug] = cityN[city.slug] > 0 ? Math.round(citySum[city.slug] / cityN[city.slug]) : 0;
  }

  const topNeighborhoodsByCountry: GeoStats["topNeighborhoodsByCountry"] = {};
  for (const country of COUNTRIES) {
    const list = Object.values(hood)
      .filter((h) => h.countryCode === country.code && h.count > 0)
      .map((h) => ({
        name: h.name,
        slug: h.slug,
        city: h.city,
        citySlug: h.citySlug,
        count: h.count,
        avgPrice: h.rentN > 0 ? Math.round(h.sum / h.rentN) : 0,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
    if (list.length > 0) topNeighborhoodsByCountry[country.code] = list;
  }

  return { countryCounts, cityCounts, cityAvgPrice, total, topNeighborhoodsByCountry };
}
