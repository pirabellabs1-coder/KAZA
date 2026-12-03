import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

// =============================================================================
// Lien de désinscription des alertes de recherche (Lot 2, C2).
// Jeton = HMAC-SHA256(identifiant utilisateur) avec ALERTS_UNSUBSCRIBE_SECRET
// (SSM /kaza/prod). Sans secret configuré, aucun lien n'est produit et la
// tâche n'envoie pas d'e-mail (seulement les notifications internes).
// =============================================================================

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? "https://immo-kaabo.com").replace(/\/+$/, "");
/** Origine publique du site (jamais l'adresse interne du conteneur). */
export function publicSiteUrl(): string {
  return SITE;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function secret(): string | null {
  const s = process.env.ALERTS_UNSUBSCRIBE_SECRET?.trim();
  return s && s.length >= 32 ? s : null;
}

export function alertsUnsubscribeConfigured(): boolean {
  return secret() !== null;
}

function sign(userId: string, key: string): string {
  return createHmac("sha256", key).update(`alerts-unsubscribe:${userId.toLowerCase()}`).digest("base64url");
}

export function unsubscribeToken(userId: string): string | null {
  const key = secret();
  return key && UUID.test(userId) ? sign(userId, key) : null;
}

/** Vérification en temps constant. */
export function verifyUnsubscribeToken(userId: unknown, token: unknown): boolean {
  const key = secret();
  if (!key || typeof userId !== "string" || typeof token !== "string" || !UUID.test(userId)) return false;
  const expected = Buffer.from(sign(userId, key));
  const given = Buffer.from(token);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Liens de la page de confirmation et de la désinscription en un clic (RFC 8058). */
export function unsubscribeLinks(userId: string): { page: string; oneClick: string } | null {
  const token = unsubscribeToken(userId);
  if (!token) return null;
  const qs = `u=${encodeURIComponent(userId)}&t=${encodeURIComponent(token)}`;
  return { page: `${SITE}/alertes/desinscription?${qs}`, oneClick: `${SITE}/api/alerts/unsubscribe?${qs}` };
}
