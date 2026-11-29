"use client";

import "maplibre-gl/dist/maplibre-gl.css";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { GeoJSONSource, Map as MlMap, Marker, Popup } from "maplibre-gl";
import { Loader2, MapPinOff, Search } from "lucide-react";

import { createMap, MAP_FILL, formatPriceShort, type MapLibre } from "./map-core";
import { MAP_MARKER_LIMIT } from "@/lib/search/limits";

export interface ListingMarker {
  id: string;
  title: string;
  price: number;
  listingType: string;
  bedrooms: number;
  photo: string | null;
  area: string;
  lat: number;
  lng: number;
  exact: boolean;
  verified: boolean;
}

interface Props {
  markers: ListingMarker[];
  /** Nombre total d'annonces correspondant aux filtres (avec ou sans position). */
  total: number;
  /** Zone déjà filtrée (paramètre bbox de l'URL), pour recadrer la carte dessus. */
  bbox?: [number, number, number, number];
  className?: string;
}

function escapeHtml(v: string): string {
  return v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

function popupHtml(m: ListingMarker): string {
  const price = `${m.price.toLocaleString("fr-FR")} FCFA${m.listingType === "RENT" ? " / mois" : ""}`;
  const photo = m.photo
    ? `<img src="${escapeHtml(m.photo)}" alt="" loading="lazy" style="width:100%;height:110px;object-fit:cover;border-radius:10px 10px 0 0;display:block" />`
    : "";
  return `
    <a href="/properties/${encodeURIComponent(m.id)}" style="display:block;width:220px;color:inherit;text-decoration:none">
      ${photo}
      <div style="padding:10px 12px 12px">
        <div style="font-weight:700;color:#1A3A52;font-size:15px">${escapeHtml(price)}</div>
        <div style="font-size:13px;line-height:1.3;margin-top:2px;color:#111827">${escapeHtml(m.title)}</div>
        <div style="font-size:12px;color:#6b7280;margin-top:4px">${escapeHtml(m.area)}${m.bedrooms ? ` · ${m.bedrooms} ch.` : ""}</div>
        <div style="font-size:11px;color:#6b7280;margin-top:6px">${m.exact ? "Position exacte" : "Position approximative"}${m.verified ? " · Propriétaire vérifié" : ""}</div>
        <div style="margin-top:8px;font-size:13px;font-weight:600;color:#1976D2">Voir l'annonce →</div>
      </div>
    </a>`;
}

export function ListingsMap({ markers, total, bbox, className }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const mlRef = useRef<MapLibre | null>(null);
  const htmlMarkers = useRef<Map<string, Marker>>(new Map());
  const popupRef = useRef<Popup | null>(null);
  const markersRef = useRef(markers);
  const programmaticMove = useRef(true);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [moved, setMoved] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  useEffect(() => {
    markersRef.current = markers;
  }, [markers]);

  // Création de la carte (une seule fois).
  useEffect(() => {
    let cancelled = false;
    let map: MlMap | null = null;
    const container = containerRef.current;
    if (!container) return;

    (async () => {
      try {
        const created = await createMap(container);
        if (cancelled) {
          created.map.remove();
          return;
        }
        map = created.map;
        mapRef.current = map;
        mlRef.current = created.ml;
        map.addControl(
          new created.ml.GeolocateControl({ positionOptions: { enableHighAccuracy: true }, trackUserLocation: false }),
          "top-right",
        );
        map.on("error", (e) => {
          // Une tuile manquante n'est pas bloquante ; l'échec du style, si.
          if (!map?.isStyleLoaded() && /style|Failed to fetch/i.test(String(e.error?.message ?? ""))) setFailed(true);
        });
        map.on("load", () => {
          if (cancelled || !map) return;
          map.addSource("listings", {
            type: "geojson",
            data: { type: "FeatureCollection", features: [] },
            cluster: true,
            clusterRadius: 48,
            clusterMaxZoom: 15,
          });
          map.addLayer({
            id: "clusters",
            type: "circle",
            source: "listings",
            filter: ["has", "point_count"],
            paint: {
              "circle-color": "#1A3A52",
              "circle-opacity": 0.92,
              "circle-radius": ["step", ["get", "point_count"], 18, 10, 23, 50, 29],
              "circle-stroke-width": 3,
              "circle-stroke-color": "#ffffff",
            },
          });
          map.addLayer({
            id: "cluster-count",
            type: "symbol",
            source: "listings",
            filter: ["has", "point_count"],
            layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 13, "text-font": ["Noto Sans Bold"] },
            paint: { "text-color": "#ffffff" },
          });
          // Couche invisible : sert à connaître les points non regroupés à l'écran.
          map.addLayer({
            id: "unclustered",
            type: "circle",
            source: "listings",
            filter: ["!", ["has", "point_count"]],
            paint: { "circle-radius": 1, "circle-opacity": 0 },
          });
          map.on("click", "clusters", async (e) => {
            const f = e.features?.[0];
            if (!f || !map) return;
            const src = map.getSource("listings") as GeoJSONSource;
            const zoom = await src.getClusterExpansionZoom(f.properties?.cluster_id as number);
            programmaticMove.current = true;
            map.easeTo({ center: (f.geometry as GeoJSON.Point).coordinates as [number, number], zoom });
          });
          map.on("mouseenter", "clusters", () => map && (map.getCanvas().style.cursor = "pointer"));
          map.on("mouseleave", "clusters", () => map && (map.getCanvas().style.cursor = ""));
          map.on("moveend", () => {
            syncHtmlMarkers();
            if (programmaticMove.current) programmaticMove.current = false;
            else setMoved(true);
          });
          map.on("sourcedata", (e) => {
            if (e.sourceId === "listings" && e.isSourceLoaded) syncHtmlMarkers();
          });
          setReady(true);
        });
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();

    function syncHtmlMarkers() {
      const m = mapRef.current;
      const ml = mlRef.current;
      if (!m || !ml || !m.getLayer("unclustered")) return;
      const visible = new Set<string>();
      for (const f of m.querySourceFeatures("listings", { filter: ["!", ["has", "point_count"]] })) {
        const id = String(f.properties?.id ?? "");
        if (!id || visible.has(id)) continue;
        visible.add(id);
        if (htmlMarkers.current.has(id)) continue;
        const data = markersRef.current.find((x) => x.id === id);
        if (!data) continue;
        const el = document.createElement("button");
        el.type = "button";
        el.className = "kaabo-price-marker";
        el.textContent = formatPriceShort(data.price);
        el.setAttribute("aria-label", `${data.title}, ${data.price.toLocaleString("fr-FR")} FCFA`);
        el.addEventListener("click", (ev) => {
          ev.stopPropagation();
          popupRef.current?.remove();
          popupRef.current = new ml.Popup({ offset: 18, maxWidth: "240px", closeButton: true })
            .setLngLat([data.lng, data.lat])
            .setHTML(popupHtml(data))
            .addTo(m);
        });
        htmlMarkers.current.set(id, new ml.Marker({ element: el }).setLngLat([data.lng, data.lat]).addTo(m));
      }
      for (const [id, marker] of htmlMarkers.current) {
        if (!visible.has(id)) {
          marker.remove();
          htmlMarkers.current.delete(id);
        }
      }
    }

    const markersStore = htmlMarkers.current;
    return () => {
      cancelled = true;
      popupRef.current?.remove();
      for (const marker of markersStore.values()) marker.remove();
      markersStore.clear();
      map?.remove();
      mapRef.current = null;
    };
  }, []);

  // Données : mise à jour de la source et cadrage.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const src = map.getSource("listings") as GeoJSONSource | undefined;
    if (!src) return;
    for (const marker of htmlMarkers.current.values()) marker.remove();
    htmlMarkers.current.clear();
    popupRef.current?.remove();
    src.setData({
      type: "FeatureCollection",
      features: markers.map((m) => ({
        type: "Feature",
        properties: { id: m.id },
        geometry: { type: "Point", coordinates: [m.lng, m.lat] },
      })),
    });
    programmaticMove.current = true;
    if (bbox) {
      map.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding: 0, duration: 0 });
    } else if (markers.length === 1) {
      map.jumpTo({ center: [markers[0].lng, markers[0].lat], zoom: 14 });
    } else if (markers.length > 1) {
      const lngs = markers.map((m) => m.lng);
      const lats = markers.map((m) => m.lat);
      map.fitBounds(
        [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
        { padding: 60, maxZoom: 15, duration: 0 },
      );
    }
    setMoved(false);
  }, [markers, bbox, ready]);

  function searchThisArea() {
    const map = mapRef.current;
    if (!map) return;
    const b = map.getBounds();
    const next = new URLSearchParams(searchParams.toString());
    next.set("bbox", [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((n) => n.toFixed(5)).join(","));
    next.set("view", "map");
    next.delete("page");
    router.push(`${pathname}?${next.toString()}`, { scroll: false });
  }

  function clearArea() {
    const next = new URLSearchParams(searchParams.toString());
    next.delete("bbox");
    next.delete("page");
    router.push(`${pathname}?${next.toString()}`, { scroll: false });
  }

  // La carte reçoit au plus MAP_MARKER_LIMIT marqueurs : au-delà, l'écart avec
  // le total ne veut plus dire « sans position précise ».
  const capped = markers.length >= MAP_MARKER_LIMIT && total > MAP_MARKER_LIMIT;
  const withoutPosition = capped ? 0 : Math.max(total - markers.length, 0);

  return (
    <div className={className}>
      <div className="relative h-[70vh] min-h-[420px] overflow-hidden rounded-2xl border border-gray-200 bg-[#EEF2F6] lg:h-[640px]">
        <div ref={containerRef} style={MAP_FILL} role="application" aria-label="Carte des annonces" />

        {!ready && !failed && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Chargement de la carte…
          </div>
        )}
        {failed && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
            <MapPinOff className="size-6" aria-hidden />
            La carte n&apos;a pas pu se charger. Vérifiez votre connexion, ou utilisez la vue liste.
          </div>
        )}

        {ready && (moved || bbox) && (
          <div className="absolute left-1/2 top-3 z-10 flex -translate-x-1/2 gap-2">
            {moved && (
              <button
                type="button"
                onClick={searchThisArea}
                className="flex items-center gap-2 rounded-full bg-kaza-navy px-4 py-2 text-sm font-semibold text-white shadow-lg transition-colors hover:bg-kaza-blue focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
              >
                <Search className="size-4" aria-hidden /> Rechercher dans cette zone
              </button>
            )}
            {bbox && !moved && (
              <button
                type="button"
                onClick={clearArea}
                className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-kaza-navy shadow-lg hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kaza-blue"
              >
                Annuler le filtre de zone
              </button>
            )}
          </div>
        )}
      </div>

      <p className="mt-2 text-xs text-muted-foreground">
        {markers.length} annonce{markers.length > 1 ? "s" : ""} sur la carte
        {capped &&
          ` (les ${MAP_MARKER_LIMIT} plus récentes sur ${total} ; zoomez ou affinez les filtres pour voir les autres)`}
        {withoutPosition > 0 &&
          ` · ${withoutPosition} sans position précise (visible${withoutPosition > 1 ? "s" : ""} dans la liste)`}
        . Pour protéger les occupants, la position affichée est approximative (à quelques centaines de mètres près),
        sauf accord du propriétaire. Fond de carte © OpenStreetMap.
      </p>
    </div>
  );
}
