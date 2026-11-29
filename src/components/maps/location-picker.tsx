"use client";

import "maplibre-gl/dist/maplibre-gl.css";

import { useEffect, useRef, useState } from "react";
import type { Map as MlMap, Marker } from "maplibre-gl";
import { Loader2, LocateFixed, MapPinOff, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";

import { createMap, DEFAULT_CENTER } from "./map-core";

export type PickedAccuracy = "GPS" | "PIN";

interface Props {
  /** Position actuelle du logement (repère), s'il y en a une. */
  lat?: number;
  lng?: number;
  /** Centre de la carte quand aucun repère n'est posé (ex. centre de la ville choisie). */
  center?: { lat: number; lng: number };
  onChange: (value: { lat: number; lng: number; accuracy: PickedAccuracy } | null) => void;
}

/**
 * Choix de la position d'un logement : on touche la carte pour poser le
 * repère, on le fait glisser pour ajuster, ou on utilise la position du
 * téléphone quand on est sur place. Aucune position n'est devinée.
 */
export function LocationPicker({ lat, lng, center, onChange }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  const onChangeRef = useRef(onChange);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const hasPin = typeof lat === "number" && typeof lng === "number";

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  // Carte (une seule fois).
  useEffect(() => {
    let cancelled = false;
    let map: MlMap | null = null;
    const container = containerRef.current;
    if (!container) return;
    (async () => {
      try {
        const created = await createMap(container, {
          center: hasPin ? [lng as number, lat as number] : center ? [center.lng, center.lat] : DEFAULT_CENTER,
          zoom: hasPin ? 16 : center ? 13 : 11,
        });
        if (cancelled) {
          created.map.remove();
          return;
        }
        map = created.map;
        mapRef.current = map;
        const marker = new created.ml.Marker({ color: "#1976D2", draggable: true });
        markerRef.current = marker;
        marker.on("dragend", () => {
          const p = marker.getLngLat();
          onChangeRef.current({ lat: p.lat, lng: p.lng, accuracy: "PIN" });
        });
        map.on("click", (e) => {
          onChangeRef.current({ lat: e.lngLat.lat, lng: e.lngLat.lng, accuracy: "PIN" });
        });
        map.on("load", () => !cancelled && setReady(true));
        map.on("error", (e) => {
          if (!map?.isStyleLoaded() && /style|Failed to fetch/i.test(String(e.error?.message ?? ""))) setFailed(true);
        });
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      markerRef.current?.remove();
      markerRef.current = null;
      map?.remove();
      mapRef.current = null;
    };
    // La carte n'est créée qu'une fois ; les changements de position sont
    // appliqués par l'effet suivant.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Repère : suit la valeur du formulaire.
  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    if (!ready || !map || !marker) return;
    if (hasPin) {
      marker.setLngLat([lng as number, lat as number]).addTo(map);
      if (!map.getBounds().contains([lng as number, lat as number])) {
        map.easeTo({ center: [lng as number, lat as number], zoom: Math.max(map.getZoom(), 15) });
      }
    } else {
      marker.remove();
    }
  }, [lat, lng, hasPin, ready]);

  // Recentrage quand la ville change et qu'aucun repère n'est posé.
  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || hasPin || !center) return;
    map.easeTo({ center: [center.lng, center.lat], zoom: 13 });
  }, [center?.lat, center?.lng, hasPin, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  function useMyPosition() {
    setGeoError(null);
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      setGeoError("La géolocalisation n'est pas disponible sur cet appareil.");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const next = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        onChangeRef.current({ ...next, accuracy: "GPS" });
        mapRef.current?.easeTo({ center: [next.lng, next.lat], zoom: 17 });
      },
      () => {
        setLocating(false);
        setGeoError("Position introuvable. Autorisez la localisation, ou posez le repère à la main sur la carte.");
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  }

  return (
    <div>
      <div className="relative h-72 overflow-hidden rounded-xl border bg-[#EEF2F6] sm:h-80">
        <div ref={containerRef} className="absolute inset-0" role="application" aria-label="Carte pour placer le logement" />
        {!ready && !failed && (
          <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Chargement de la carte…
          </div>
        )}
        {failed && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
            <MapPinOff className="size-6" aria-hidden />
            La carte n&apos;a pas pu se charger. Vous pouvez continuer sans position précise et la préciser plus tard.
          </div>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={useMyPosition} disabled={locating} className="gap-1.5">
          {locating ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <LocateFixed className="size-3.5" aria-hidden />}
          Je suis sur place : utiliser ma position
        </Button>
        {hasPin && (
          <Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)} className="gap-1.5 text-muted-foreground">
            <Trash2 className="size-3.5" aria-hidden /> Retirer le repère
          </Button>
        )}
      </div>

      <p className="mt-2 text-xs text-muted-foreground" aria-live="polite">
        {geoError ??
          (hasPin
            ? "Repère posé. Faites-le glisser pour ajuster. Sur le site, les visiteurs ne voient qu'une zone approximative autour de ce point."
            : "Touchez la carte à l'emplacement du logement pour poser le repère. Sans repère, l'annonce n'apparaîtra pas sur la carte (elle reste visible dans la liste).")}
      </p>
    </div>
  );
}
