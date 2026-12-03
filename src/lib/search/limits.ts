/** Nombre maximal de marqueurs envoyés à la carte de recherche. */
export const MAP_MARKER_LIMIT = 500;

/** Rayons proposés pour la recherche « autour d'un point » (km). */
export const SEARCH_RADII_KM = [1, 2, 5, 10, 20] as const;
export const DEFAULT_RADIUS_KM = 5;
