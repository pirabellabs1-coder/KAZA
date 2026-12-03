/**
 * Confidentialité de la localisation.
 *
 * La position exacte d'un logement reste en base. Ce qui part vers le
 * navigateur est une position publique : exacte seulement si le propriétaire
 * l'a autorisé, sinon décalée de 120 à 350 m.
 *
 * Le décalage est tiré au hasard une fois par annonce et stocké en base
 * (migration 00087), jamais renvoyé : impossible à recalculer depuis
 * l'identifiant, et stable d'un affichage à l'autre (faire la moyenne de
 * plusieurs chargements ne rapproche pas de la vraie position).
 */

export type LocationAccuracy = "GPS" | "PIN" | "CITY" | "VERIFIED";

export interface PublicPoint {
  lat: number;
  lng: number;
  /** true : position réelle ; false : zone approximative. */
  exact: boolean;
  /** Rayon d'incertitude à dessiner autour du point (mètres). */
  radiusM: number;
}

export const APPROX_RADIUS_M = 400;

/**
 * Colonnes SQL de la position PUBLIQUE (migration 00087), à utiliser à la
 * place de `p.location` dans toute requête dont le résultat part vers le
 * navigateur, un partenaire ou un service tiers.
 */
export const PUBLIC_POINT_SQL = `ST_Y(p.public_location) AS pub_lat, ST_X(p.public_location) AS pub_lng`;

/**
 * Met en forme la position publique lue en base (`public_location`).
 * Le calcul (décalage aléatoire stocké, jamais exposé) est fait par Postgres :
 * l'application ne voit jamais le décalage et ne le recalcule pas.
 * `public_location` est NULL pour une position « ville » : rien à placer.
 */
export function toPublicPoint(
  pubLat: number | null | undefined,
  pubLng: number | null | undefined,
  exact: boolean | null | undefined,
): PublicPoint | null {
  if (typeof pubLat !== "number" || typeof pubLng !== "number") return null;
  if (!Number.isFinite(pubLat) || !Number.isFinite(pubLng)) return null;
  return exact
    ? { lat: pubLat, lng: pubLng, exact: true, radiusM: 0 }
    : { lat: pubLat, lng: pubLng, exact: false, radiusM: APPROX_RADIUS_M };
}

/** Distance à vol d'oiseau entre deux points (mètres). */
export function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export const ACCURACY_LABEL: Record<LocationAccuracy, string> = {
  VERIFIED: "Localisation vérifiée par Kaabo",
  GPS: "Position relevée sur place par le propriétaire",
  PIN: "Position indiquée sur la carte par le propriétaire",
  CITY: "Ville uniquement — position précise non renseignée",
};
