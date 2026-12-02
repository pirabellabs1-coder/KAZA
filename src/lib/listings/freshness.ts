import "server-only";

import { getPool } from "@/lib/db/pool";
import { notifyUser } from "@/lib/notifications/events";

// =============================================================================
// Fraîcheur des annonces (Lot 2, C3).
//
// Une annonce en ligne doit être confirmée « toujours disponible » :
//   - après STALE_AFTER_DAYS (14 j) sans confirmation : état « à confirmer »
//     (dérivé de la date, jamais stocké), un rappel unique, et déclassement
//     dans la recherche. AUCUN badge public.
//   - après EXPIRE_AFTER_DAYS (30 j) : retrait de la recherche (statut
//     UNAVAILABLE), journalisé EXPIRED. Rien n'est supprimé : le propriétaire
//     la remet en ligne en un clic.
// Chaque étape est inscrite dans `listing_availability_events` (append-only).
// Lancé chaque jour par /api/cron/listing-freshness ; horloge injectable.
// =============================================================================

export const STALE_AFTER_DAYS = 14;
export const REMIND_AFTER_DAYS = STALE_AFTER_DAYS;
export const EXPIRE_AFTER_DAYS = 30;
const DAY_MS = 86_400_000;

export type AvailabilityEvent = "CONFIRMED" | "REACTIVATED" | "RESET_ON_APPROVAL" | "REMINDED" | "EXPIRED";

/**
 * SQL : l'annonce `p` est « à confirmer » (14 jours ou plus sans confirmation,
 * ou sans date fiable). `$n` = instant de référence.
 */
export function awaitingConfirmationSql(nowParam: string): string {
  return `(p.availability_confirmed_at IS NULL OR p.availability_confirmed_at <= ${nowParam}::timestamptz - INTERVAL '${STALE_AFTER_DAYS} days')`;
}

/** Même règle côté TypeScript (affichage propriétaire, agence, modération). */
export function isAwaitingConfirmation(confirmedAt: string | Date | null | undefined, now: Date = new Date()): boolean {
  if (!confirmedAt) return true;
  const t = new Date(confirmedAt).getTime();
  return !Number.isFinite(t) || now.getTime() - t >= STALE_AFTER_DAYS * DAY_MS;
}

/** Prochaine échéance : passage à « à confirmer » puis retrait. */
export function freshnessDeadlines(confirmedAt: string | Date | null | undefined): { staleAt: Date; expireAt: Date } | null {
  if (!confirmedAt) return null;
  const t = new Date(confirmedAt).getTime();
  if (!Number.isFinite(t)) return null;
  return { staleAt: new Date(t + STALE_AFTER_DAYS * DAY_MS), expireAt: new Date(t + EXPIRE_AFTER_DAYS * DAY_MS) };
}

/** Inscrit un événement dans l'historique (ne lève jamais). */
export async function recordAvailabilityEvent(input: {
  propertyId: string;
  event: AvailabilityEvent;
  actorId?: string | null;
  source?: string;
  confirmedBefore?: Date | string | null;
  confirmedAfter?: Date | string | null;
  at?: Date;
}): Promise<void> {
  try {
    await getPool().query(
      `INSERT INTO public.listing_availability_events
         (property_id, actor_id, event, source, confirmed_before, confirmed_after, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, NOW()))`,
      [
        input.propertyId,
        input.actorId ?? null,
        input.event,
        input.source ?? "app",
        input.confirmedBefore ?? null,
        input.confirmedAfter ?? null,
        input.at ?? null,
      ],
    );
  } catch (err) {
    console.error("[freshness] historique", input.propertyId, input.event, err instanceof Error ? err.message : err);
  }
}

/**
 * Remet la fraîcheur à zéro (confirmation réelle par le propriétaire ou
 * validation par la modération) et journalise l'événement. Client serveur :
 * l'appelant a déjà vérifié les droits.
 */
export async function resetAvailability(
  propertyId: string,
  event: Extract<AvailabilityEvent, "CONFIRMED" | "REACTIVATED" | "RESET_ON_APPROVAL">,
  actorId: string | null,
  source: string,
  /** Défense en profondeur : n'agit que sur l'annonce de ce propriétaire / dans ce statut. */
  guard: { ownerId?: string; requireStatus?: string } = {},
): Promise<boolean> {
  // Date remise à zéro ET événement inscrits dans une seule instruction :
  // jamais l'un sans l'autre.
  const params: unknown[] = [propertyId, actorId, event, source];
  let extra = "";
  if (guard.ownerId) {
    params.push(guard.ownerId);
    extra += ` AND owner_id = $${params.length}`;
  }
  if (guard.requireStatus) {
    params.push(guard.requireStatus);
    extra += ` AND status::text = $${params.length}`;
  }
  const { rowCount } = await getPool().query(
    `WITH old AS (
       SELECT id, availability_confirmed_at AS before FROM public.properties WHERE id = $1${extra} FOR UPDATE
     ), upd AS (
       UPDATE public.properties p
          SET availability_confirmed_at = NOW(), availability_reminded_at = NULL
         FROM old WHERE p.id = old.id
       RETURNING p.id, old.before, p.availability_confirmed_at AS after
     )
     INSERT INTO public.listing_availability_events (property_id, actor_id, event, source, confirmed_before, confirmed_after)
     SELECT id, $2, $3, $4, before, after FROM upd`,
    params,
  );
  return (rowCount ?? 0) > 0;
}

/**
 * Dernier événement de chaque annonce (pour « retirée faute de confirmation »).
 * Lecture serveur : l'appelant ne doit passer que des annonces déjà filtrées
 * par propriétaire (c'est le cas de listPropertiesByOwner).
 */
export async function latestAvailabilityEvents(propertyIds: string[]): Promise<Map<string, AvailabilityEvent>> {
  const out = new Map<string, AvailabilityEvent>();
  if (propertyIds.length === 0) return out;
  try {
    const { rows } = await getPool().query<{ property_id: string; event: AvailabilityEvent }>(
      `SELECT DISTINCT ON (property_id) property_id, event
         FROM public.listing_availability_events
        WHERE property_id = ANY($1::uuid[])
        ORDER BY property_id, occurred_at DESC, id DESC`,
      [propertyIds],
    );
    for (const r of rows) out.set(r.property_id, r.event);
  } catch (err) {
    console.error("[freshness] derniers événements", err instanceof Error ? err.message : err);
  }
  return out;
}

export interface FreshnessResult {
  reminded: number;
  expired: number;
}

interface Row {
  id: string;
  owner_id: string;
  title: string;
  confirmed: Date | null;
}

export async function runListingFreshness(limit = 200, now: Date = new Date()): Promise<FreshnessResult> {
  const pool = getPool();

  // 1. Retrait des annonces non confirmées depuis 30 jours (une seule fois :
  //    le statut change, l'annonce ne revient plus dans cette sélection).
  //    Sélection verrouillée (SKIP LOCKED) et conditions revérifiées : deux
  //    exécutions simultanées ou une confirmation concurrente ne produisent
  //    ni double retrait ni retrait d'une annonce tout juste confirmée.
  //    Le changement de statut et l'événement EXPIRED sont écrits ensemble.
  const expired = await pool.query<Row>(
    `WITH sel AS (
       SELECT id FROM public.properties
        WHERE status = 'AVAILABLE' AND approved_at IS NOT NULL
          AND availability_confirmed_at <= $3::timestamptz - ($1::int * INTERVAL '1 day')
        ORDER BY availability_confirmed_at
        LIMIT $2
        FOR UPDATE SKIP LOCKED
     ), upd AS (
       UPDATE public.properties p SET status = 'UNAVAILABLE'
         FROM sel
        WHERE p.id = sel.id AND p.status = 'AVAILABLE'
          AND p.availability_confirmed_at <= $3::timestamptz - ($1::int * INTERVAL '1 day')
       RETURNING p.id, p.owner_id, p.title, p.availability_confirmed_at AS confirmed
     ), ev AS (
       INSERT INTO public.listing_availability_events (property_id, event, source, confirmed_before, confirmed_after, occurred_at)
       SELECT id, 'EXPIRED', 'cron', confirmed, confirmed, $3 FROM upd
     )
     SELECT * FROM upd`,
    [EXPIRE_AFTER_DAYS, limit, now],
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
    `WITH sel AS (
       SELECT id FROM public.properties
        WHERE status = 'AVAILABLE' AND approved_at IS NOT NULL
          AND availability_confirmed_at <= $3::timestamptz - ($1::int * INTERVAL '1 day')
          AND (availability_reminded_at IS NULL OR availability_reminded_at < availability_confirmed_at)
        ORDER BY availability_confirmed_at
        LIMIT $2
        FOR UPDATE SKIP LOCKED
     ), upd AS (
       UPDATE public.properties p SET availability_reminded_at = $3::timestamptz
         FROM sel
        WHERE p.id = sel.id AND p.status = 'AVAILABLE'
          AND p.availability_confirmed_at <= $3::timestamptz - ($1::int * INTERVAL '1 day')
          AND (p.availability_reminded_at IS NULL OR p.availability_reminded_at < p.availability_confirmed_at)
       RETURNING p.id, p.owner_id, p.title, p.availability_confirmed_at AS confirmed
     ), ev AS (
       INSERT INTO public.listing_availability_events (property_id, event, source, confirmed_before, confirmed_after, occurred_at)
       SELECT id, 'REMINDED', 'cron', confirmed, confirmed, $3 FROM upd
     )
     SELECT * FROM upd`,
    [REMIND_AFTER_DAYS, limit, now],
  );
  const remaining = EXPIRE_AFTER_DAYS - REMIND_AFTER_DAYS;
  for (const p of toRemind.rows) {
    await notifyUser({
      userId: p.owner_id,
      type: "system",
      title: "Votre logement est-il toujours disponible ?",
      body: `Confirmez la disponibilité de « ${p.title} » pour qu'elle reste bien placée dans la recherche.`,
      link: "/owner/properties",
      eventRef: `listing:${p.id}:reminder`,
      email: {
        subject: `Toujours disponible ? ${p.title}`,
        paragraphs: [
          "Pour que les personnes qui cherchent un logement ne tombent pas sur des annonces périmées, Kaabo demande de confirmer régulièrement la disponibilité.",
          "En attendant votre confirmation, l'annonce est moins bien placée dans les résultats.",
          `Sans confirmation dans les ${remaining} prochains jours, l'annonce sera retirée de la recherche (sans être supprimée).`,
        ],
        rows: [{ label: "Annonce", value: p.title }],
        buttonLabel: "Confirmer la disponibilité",
      },
    });
  }

  return { reminded: toRemind.rows.length, expired: expired.rows.length };
}
