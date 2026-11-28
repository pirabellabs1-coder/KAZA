import { createHash } from "node:crypto";

/**
 * Confidentialité de la localisation.
 *
 * La position exacte d'un logement reste en base. Ce qui part vers le
 * navigateur est une position publique : exacte seulement si le propriétaire
 * l'a autorisé, sinon décalée de 120 à 350 m dans une direction stable.
 *
 * Le décalage est déterministe (dérivé de l'identifiant de l'annonce) : il ne
 * change jamais d'un affichage à l'autre, donc on ne peut pas retrouver la
 * vraie position en faisant la moyenne de plusieurs chargements.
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

const MIN_OFFSET_M = 120;
const MAX_OFFSET_M = 350;
export const APPROX_RADIUS_M = 400;

export function toPublicPoint(
  id: string,
  lat: number | null | undefined,
  lng: number | null | undefined,
  options: { exactAllowed?: boolean; accuracy?: string | null } = {},
): PublicPoint | null {
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  // Une position « ville » n'est pas une position de logement : on ne la
  // place pas sur la carte comme si c'en était une.
  if (options.accuracy === "CITY") return null;

  if (options.exactAllowed) {
    return { lat: round(lat), lng: round(lng), exact: true, radiusM: 0 };
  }

  const digest = createHash("sha256").update(`kaabo-loc:${id}`).digest();
  const angle = (digest.readUInt16BE(0) / 65535) * 2 * Math.PI;
  const dist = MIN_OFFSET_M + (digest.readUInt16BE(2) / 65535) * (MAX_OFFSET_M - MIN_OFFSET_M);

  const dLat = (dist * Math.cos(angle)) / 111_320;
  const dLng = (dist * Math.sin(angle)) / (111_320 * Math.cos((lat * Math.PI) / 180));
  return {
    lat: round(lat + dLat, 4),
    lng: round(lng + dLng, 4),
    exact: false,
    radiusM: APPROX_RADIUS_M,
  };
}

function round(v: number, digits = 5): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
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
