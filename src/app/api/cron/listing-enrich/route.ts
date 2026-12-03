import type { NextRequest } from "next/server";

import { getPool } from "@/lib/db/pool";
import { runCronJob } from "@/lib/ops/cron";
import { enrichListingsWithNearby } from "@/lib/geo/nearby";
import { hasRunningVerification, runListingVerification } from "@/lib/verification/run";
import { RULES_VERSION } from "@/lib/verification/signals";

// =============================================================================
// Kaabo — Cron : enrichissement des annonces (toutes les 15 minutes)
//
// GET /api/cron/listing-enrich
//   1. Analyse anti-fraude automatique des annonces en attente de modération
//      jamais analysées, modifiées depuis la dernière analyse (texte, photos,
//      vidéo) ou analysées avec d'anciennes règles ; 5 minutes après la
//      dernière modification pour laisser le temps aux photos d'arriver.
//   2. Lieux proches (OpenStreetMap) des annonces qui n'en ont pas encore.
//
// Sécurité : en-tête `Authorization: Bearer ${CRON_SECRET}` (src/lib/cron/auth.ts).
// =============================================================================

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: NextRequest): Promise<Response> {
  return runCronJob(req, "listing-enrich", enrich);
}

async function enrich(): Promise<Record<string, unknown>> {
  let verified = 0;
  // Erreurs partielles : la tâche continue, mais l'exécution est marquée en
  // échec (ok: false) pour que la surveillance la signale.
  const failures: string[] = [];
  try {
    // C4 : toutes les annonces en attente sont analysées (avec ou sans photo :
    // les signaux de texte, d'adresse et de prix s'appliquent quand même), et
    // une annonce modifiée après sa dernière analyse est analysée à nouveau.
    // Dernière modification = annonce, photos ou vidéo (un ajout de photo ne
    // touche pas properties.updated_at). Une analyse en échec n'est rejouée
    // qu'après une nouvelle modification (pas de boucle).
    const pending = await getPool().query<{ id: string }>(
      `WITH cand AS (
         SELECT p.id,
                GREATEST(
                  p.updated_at,
                  COALESCE((SELECT max(ph.uploaded_at) FROM public.property_photos ph WHERE ph.property_id = p.id), p.updated_at),
                  COALESCE((SELECT max(pv.created_at) FROM public.property_videos pv WHERE pv.property_id = p.id), p.updated_at)
                ) AS changed_at
           FROM public.properties p
          WHERE p.status = 'PENDING_REVIEW'
       )
       SELECT c.id
         FROM cand c
         LEFT JOIN LATERAL (
           SELECT v.created_at, v.status, v.rules_version FROM public.listing_verifications v
            WHERE v.property_id = c.id ORDER BY v.created_at DESC LIMIT 1
         ) last ON TRUE
        WHERE c.changed_at < NOW() - INTERVAL '5 minutes'
          AND (
            last.created_at IS NULL
            OR last.created_at < c.changed_at
            -- Anciennes règles ou contrôles complémentaires en échec : nouvel
            -- essai au plus toutes les 6 heures (jamais en boucle).
            OR (last.status = 'DONE' AND last.rules_version IS DISTINCT FROM $1
                AND last.created_at < NOW() - INTERVAL '6 hours')
          )
        ORDER BY c.changed_at
        LIMIT 2`,
      [RULES_VERSION],
    );
    for (const row of pending.rows) {
      if (await hasRunningVerification(row.id)) continue;
      await runListingVerification(row.id, null);
      verified++;
    }
  } catch (err) {
    console.error("[cron:listing-enrich] verification", err);
    failures.push("verification");
  }

  let nearby = { done: 0, failed: 0 };
  try {
    nearby = await enrichListingsWithNearby(3);
  } catch (err) {
    console.error("[cron:listing-enrich] nearby", err);
    failures.push("nearby");
  }

  return failures.length > 0
    ? { ok: false, error: `échec partiel : ${failures.join(", ")}`, verified, nearby }
    : { verified, nearby };
}
