// Socle commun des cartes Kaabo (MapLibre GL, données © OpenStreetMap,
// tuiles vectorielles OpenFreeMap). Chargé à la demande, côté navigateur.

import type { Map as MlMap, MapOptions } from "maplibre-gl";

export const MAP_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";

/** Centre par défaut : Cotonou. */
export const DEFAULT_CENTER: [number, number] = [2.4183, 6.3703];
export const DEFAULT_ZOOM = 11;

/** Emprise du Bénin (ouest, sud, est, nord) — limite le déplacement de la carte de saisie. */
export const BENIN_BOUNDS: [number, number, number, number] = [0.6, 6.0, 4.0, 12.6];

/**
 * Style du conteneur de carte. En style « en ligne » exprès : la feuille de
 * style de MapLibre impose `position: relative` à `.maplibregl-map` et, selon
 * l'ordre de chargement des CSS, annulerait une classe utilitaire — la carte
 * aurait alors une hauteur nulle.
 */
export const MAP_FILL = { position: "absolute", inset: 0 } as const;

export type MapLibre = typeof import("maplibre-gl");

export async function loadMapLibre(): Promise<MapLibre> {
  const mod = await import("maplibre-gl");
  // Selon l'empaqueteur, l'API est sur `default` ou à la racine du module.
  return ((mod as unknown as { default?: MapLibre }).default ?? mod) as MapLibre;
}

export async function createMap(
  container: HTMLElement,
  options: Partial<MapOptions> = {},
): Promise<{ map: MlMap; ml: MapLibre }> {
  const ml = await loadMapLibre();
  const map = new ml.Map({
    container,
    style: MAP_STYLE_URL,
    center: DEFAULT_CENTER,
    zoom: DEFAULT_ZOOM,
    attributionControl: { compact: true },
    cooperativeGestures: false,
    ...options,
  });
  map.addControl(new ml.NavigationControl({ showCompass: false }), "top-right");
  // La carte suit la taille de son conteneur (rotation du téléphone, mise en
  // page qui se stabilise après le premier affichage).
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => map.resize());
    observer.observe(container);
    map.once("remove", () => observer.disconnect());
  }
  return { map, ml };
}

/** Cercle géographique (polygone) autour d'un point, pour une zone approximative. */
export function circlePolygon(lng: number, lat: number, radiusM: number, steps = 48): GeoJSON.Feature<GeoJSON.Polygon> {
  const coords: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    const dLat = (radiusM * Math.cos(a)) / 111_320;
    const dLng = (radiusM * Math.sin(a)) / (111_320 * Math.cos((lat * Math.PI) / 180));
    coords.push([lng + dLng, lat + dLat]);
  }
  return { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [coords] } };
}

export function formatPriceShort(price: number): string {
  if (price >= 1_000_000) {
    const m = price / 1_000_000;
    return `${m % 1 === 0 ? m.toFixed(0) : m.toFixed(1).replace(".", ",")} M`;
  }
  if (price >= 1_000) return `${Math.round(price / 1_000)} k`;
  return String(Math.round(price));
}
