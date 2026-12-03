import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Autorise un appel de tâche planifiée : en-tête `Authorization: Bearer
 * <CRON_SECRET>` uniquement (plus de secret dans l'URL, qui finirait dans les
 * journaux). Comparaison en temps constant. Sans secret configuré : refus.
 *
 * Sur AWS, les crons sont déclenchés depuis l'instance EC2 elle-même
 * (/etc/cron.d/kaza) et Caddy bloque /api/cron/* depuis Internet.
 */
export function isCronAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  const digest = (v: string) => createHash("sha256").update(v, "utf8").digest();
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}
