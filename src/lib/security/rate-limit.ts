import "server-only";

import { headers } from "next/headers";

/**
 * Limitation de débit en mémoire (fenêtre glissante), par action et par
 * adresse IP. Suffisant tant que l'application tourne sur une seule
 * instance ; à remplacer par un stockage partagé (Redis) si l'on passe à
 * plusieurs serveurs.
 */
const hits = new Map<string, number[]>();
let lastSweep = 0;

function sweep(now: number): void {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [key, times] of hits) {
    if (times.length === 0 || now - times[times.length - 1] > 3_600_000) hits.delete(key);
  }
}

export async function clientIp(): Promise<string> {
  const h = await headers();
  // Caddy ajoute l'adresse réelle en dernière position de X-Forwarded-For.
  const forwarded = h.get("x-forwarded-for")?.split(",").map((s) => s.trim()).filter(Boolean);
  return forwarded?.[forwarded.length - 1] ?? h.get("x-real-ip") ?? "inconnue";
}

/**
 * @returns true si l'appel est autorisé, false si la limite est dépassée.
 */
export async function rateLimit(action: string, max: number, windowMs: number, subject?: string): Promise<boolean> {
  const now = Date.now();
  sweep(now);
  const key = `${action}:${subject ?? (await clientIp())}`;
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  return true;
}

export const TOO_MANY = "Trop de tentatives. Patientez quelques minutes avant de réessayer.";
