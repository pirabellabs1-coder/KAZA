"use client";

import "maplibre-gl/dist/maplibre-gl.css";

import { useEffect, useRef, useState } from "react";
import type { Map as MlMap } from "maplibre-gl";
import { Loader2, MapPinOff } from "lucide-react";

import { circlePolygon, createMap } from "./map-core";

export interface AreaPoi {
  category: string;
  name: string;
  lat: number;
  lng: number;
  distanceM: number;
}

interface Props {
  lat: number;
  lng: number;
  /** true : position réelle (accord du propriétaire) ; false : zone approximative. */
  exact: boolean;
  radiusM: number;
  pois?: AreaPoi[];
  className?: string;
}

const POI_COLOR: Record<string, string> = {
  education: "#7C3AED",
  sante: "#DC2626",
  commerce: "#D97706",
  transport: "#0891B2",
  services: "#4B5563",
  loisirs: "#059669",
};

function escapeHtml(v: string): string {
  return v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

/** Carte du quartier d'une annonce : zone approximative (ou point exact) + lieux proches. */
export function AreaMap({ lat, lng, exact, radiusM, pois = [], className }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let map: MlMap | null = null;
    const container = containerRef.current;
    if (!container) return;
    (async () => {
      try {
        const created = await createMap(container, {
          center: [lng, lat],
          zoom: exact ? 15.5 : 14.5,
          // Sur téléphone, un doigt fait défiler la page ; deux doigts déplacent la carte.
          cooperativeGestures: true,
        });
        if (cancelled) {
          created.map.remove();
          return;
        }
        map = created.map;
        const ml = created.ml;
        map.on("error", (e) => {
          if (!map?.isStyleLoaded() && /style|Failed to fetch/i.test(String(e.error?.message ?? ""))) setFailed(true);
        });
        map.on("load", () => {
          if (cancelled || !map) return;
          if (exact) {
            new ml.Marker({ color: "#1976D2" }).setLngLat([lng, lat]).addTo(map);
          } else {
            map.addSource("zone", { type: "geojson", data: circlePolygon(lng, lat, radiusM) });
            map.addLayer({ id: "zone-fill", type: "fill", source: "zone", paint: { "fill-color": "#1976D2", "fill-opacity": 0.16 } });
            map.addLayer({ id: "zone-line", type: "line", source: "zone", paint: { "line-color": "#1976D2", "line-width": 2 } });
          }
          for (const poi of pois) {
            const el = document.createElement("span");
            el.className = "kaabo-poi-marker";
            el.style.background = POI_COLOR[poi.category] ?? "#4B5563";
            el.setAttribute("aria-hidden", "true");
            new ml.Marker({ element: el })
              .setLngLat([poi.lng, poi.lat])
              .setPopup(
                new ml.Popup({ offset: 10, closeButton: false }).setHTML(
                  `<div style="padding:6px 8px;font-size:13px"><strong>${escapeHtml(poi.name)}</strong><br/><span style="color:#6b7280">environ ${poi.distanceM < 1000 ? `${Math.round(poi.distanceM / 10) * 10} m` : `${(poi.distanceM / 1000).toFixed(1).replace(".", ",")} km`} à vol d'oiseau</span></div>`,
                ),
              )
              .addTo(map);
          }
          setReady(true);
        });
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      map?.remove();
    };
    // Carte reconstruite seulement si l'annonce (donc la position) change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lng, exact, radiusM]);

  return (
    <div className={className}>
      <div className="relative h-[320px] overflow-hidden rounded-xl border bg-[#EEF2F6] sm:h-[380px]">
        <div ref={containerRef} className="absolute inset-0" role="application" aria-label="Carte du quartier" />
        {!ready && !failed && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Chargement de la carte…
          </div>
        )}
        {failed && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
            <MapPinOff className="size-6" aria-hidden />
            La carte n&apos;a pas pu se charger.
          </div>
        )}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        {exact
          ? "Position exacte, affichée avec l'accord du propriétaire."
          : "Zone approximative : le logement se trouve dans ce secteur. L'adresse exacte est communiquée lors de l'organisation de la visite."}{" "}
        Fond de carte © OpenStreetMap.
      </p>
    </div>
  );
}
