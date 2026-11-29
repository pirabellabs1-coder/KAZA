import "server-only";

import { getPool } from "@/lib/db/pool";
import { notifyUser } from "@/lib/notifications/events";

// =============================================================================
// Fraîcheur des annonces.
//
// Une annonce en ligne doit être confirmée « toujours disponible » par son
// propriétaire :
//   - après REMIND_AFTER_DAYS sans confirmation : un rappel (une seule fois) ;
//   - après EXPIRE_AFTER_DAYS sans confirmation : l'annonce est retirée de la
//     recherche (statut UNAVAILABLE). Rien n'est supprimé : le propriétaire la
//     remet en ligne en un clic.
// Lancé chaque jour par /api/cron/listing-freshness.
// =============================================================================

export const REMIND_AFTER_DAYS = 14;
export const EXPIRE_AFTER_DAYS = 30;

export interface FreshnessResult {
  reminded: number;
  expired: number;
}

interface Row {
  id: string;
  owner_id: string;
  title: string;
}

export async function runListingFreshness(limit = 200): Promise<FreshnessResult> {
  const pool = getPool();

  // 1. Retrait des annonces non confirmées depuis trop longtemps.
  const expired = await pool.query<Row>(
    `UPDATE public.properties
        SET status = 'UNAVAILABLE'
      WHERE id IN (
        SELECT id FROM public.properties
         WHERE status = 'AVAILABLE' AND approved_at IS NOT NULL
           AND availability_confirmed_at < NOW() - ($1::int * INTERVAL '1 day')
         ORDER BY availability_confirmed_at
         LIMIT $2
      )
      RETURNING id, owner_id, title`,
    [EXPIRE_AFTER_DAYS, limit],
  );
  for (const p of expired.rows) {
    await notifyUser({
      userId: p.owner_id,
      type: "property_suspended",
      title: "Annonce retirée de la recherche",
      body: `« ${p.title} » n'a pas été confirmée disponible depuis ${EXPIRE_AFTER_DAYS} jours. Elle n'apparaît plus dans la recherche.`,
      link: "/owner/properties",
      eventRef: `listing:${p.id}:expired`,
      email: {
        subject: `Annonce retirée de la recherche : ${p.title}`,
        paragraphs: [
          `Votre annonce n'a pas été confirmée disponible depuis ${EXPIRE_AFTER_DAYS} jours : elle n'apparaît plus dans la recherche.`,
          "Rien n'est supprimé. Si le logement est toujours disponible, remettez l'annonce en ligne depuis votre espace.",
        ],
        rows: [{ label: "Annonce", value: p.title }],
        buttonLabel: "Gérer mes annonces",
      },
    });
  }

  // 2. Rappel (une seule fois par période sans confirmation).
  const toRemind = await pool.query<Row>(
    `UPDATE public.properties
        SET availability_reminded_at = NOW()
      WHERE id IN (
        SELECT id FROM public.properties
         WHERE status = 'AVAILABLE' AND approved_at IS NOT NULL
           AND availability_confirmed_at < NOW() - ($1::int * INTERVAL '1 day')
           AND (availability_reminded_at IS NULL OR availability_reminded_at < availability_confirmed_at)
         ORDER BY availability_confirmed_at
         LIMIT $2
      )
      RETURNING id, owner_id, title`,
    [REMIND_AFTER_DAYS, limit],
  );
  const remaining = EXPIRE_AFTER_DAYS - REMIND_AFTER_DAYS;
  for (const p of toRemind.rows) {
    await notifyUser({
      userId: p.owner_id,
      type: "system",
      title: "Votre logement est-il toujours disponible ?",
      body: `Confirmez la disponibilité de « ${p.title} » pour qu'elle reste dans la recherche.`,
      link: "/owner/properties",
      eventRef: `listing:${p.id}:reminder`,
      email: {
        subject: `Toujours disponible ? ${p.title}`,
        paragraphs: [
          "Pour que les personnes qui cherchent un logement ne tombent pas sur des annonces périmées, Kaabo demande de confirmer régulièrement la disponibilité.",
          `Sans confirmation dans les ${remaining} prochains jours, l'annonce sera retirée de la recherche (sans être supprimée).`,
        ],
        rows: [{ label: "Annonce", value: p.title }],
        buttonLabel: "Confirmer la disponibilité",
      },
    });
  }

  return { reminded: toRemind.rows.length, expired: expired.rows.length };
}
