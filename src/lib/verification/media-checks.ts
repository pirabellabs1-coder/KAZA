import "server-only";

import { createHash } from "node:crypto";

import exifr from "exifr";
import sharp from "sharp";

/**
 * Contrôles déterministes sur les images (photos et images extraites de la
 * vidéo) : empreintes pour repérer les réutilisations entre annonces, et
 * métadonnées EXIF (position GPS, appareil, logiciel de retouche).
 */

export interface ImageFacts {
  sha256: string;
  /** Empreinte perceptuelle « difference hash » 64 bits, en hexadécimal. */
  dhash: string;
  gps: { lat: number; lng: number } | null;
  takenAt: string | null;
  device: string | null;
  software: string | null;
  width: number | null;
  height: number | null;
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/** Télécharge un média public (CloudFront) avec plafond de taille. */
export async function fetchMedia(url: string, maxBytes = MAX_IMAGE_BYTES): Promise<Buffer | null> {
  if (!/^https:\/\//.test(url)) return null;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > maxBytes) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > maxBytes ? null : buf;
  } catch {
    return null;
  }
}

export async function dHash(buf: Buffer): Promise<string> {
  const raw = await sharp(buf).rotate().grayscale().resize(9, 8, { fit: "fill" }).raw().toBuffer();
  let hex = "";
  let nibble = 0;
  let count = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      nibble = (nibble << 1) | (raw[y * 9 + x] > raw[y * 9 + x + 1] ? 1 : 0);
      if (++count % 4 === 0) {
        hex += nibble.toString(16);
        nibble = 0;
      }
    }
  }
  return hex; // 16 caractères hexadécimaux = 64 bits
}

const POPCOUNT = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/** Nombre de bits différents entre deux empreintes hexadécimales de même longueur. */
export function hammingHex(a: string, b: string): number {
  if (a.length !== b.length) return 64;
  let n = 0;
  for (let i = 0; i < a.length; i++) {
    n += POPCOUNT[parseInt(a[i], 16) ^ parseInt(b[i], 16)];
  }
  return n;
}

export async function analyzeImage(buf: Buffer): Promise<ImageFacts> {
  const sha256 = createHash("sha256").update(buf).digest("hex");
  const hash = await dHash(buf);
  let meta: Record<string, unknown> | null = null;
  try {
    meta = (await exifr.parse(buf, { gps: true, tiff: true, exif: true })) ?? null;
  } catch {
    meta = null;
  }
  const dims = await sharp(buf).metadata().catch(() => null);
  const lat = typeof meta?.latitude === "number" ? meta.latitude : null;
  const lng = typeof meta?.longitude === "number" ? meta.longitude : null;
  const taken = meta?.DateTimeOriginal ?? meta?.CreateDate ?? null;
  const make = typeof meta?.Make === "string" ? meta.Make.trim() : "";
  const model = typeof meta?.Model === "string" ? meta.Model.trim() : "";
  return {
    sha256,
    dhash: hash,
    gps: lat !== null && lng !== null ? { lat, lng } : null,
    takenAt: taken instanceof Date ? taken.toISOString() : typeof taken === "string" ? taken : null,
    device: [make, model].filter(Boolean).join(" ") || null,
    software: typeof meta?.Software === "string" ? meta.Software : null,
    width: dims?.width ?? null,
    height: dims?.height ?? null,
  };
}

/** Image JPEG réduite (côté max 1024 px) pour l'analyse IA. */
export async function toAiJpeg(buf: Buffer): Promise<Buffer> {
  return sharp(buf).rotate().resize(1024, 1024, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
}

/** Distance en kilomètres entre deux points (formule de haversine). */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Logiciels de retouche / génération dont la présence mérite un contrôle. */
export function isEditingSoftware(software: string | null): boolean {
  if (!software) return false;
  return /photoshop|lightroom|gimp|canva|snapseed|picsart|facetune|midjourney|dall|stable diffusion|firefly/i.test(
    software,
  );
}
