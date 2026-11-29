import { NextRequest, NextResponse } from "next/server";

import { isCronAuthorized } from "@/lib/cron/auth";
import { getPool } from "@/lib/db/pool";
import { enrichListingsWithNearby } from "@/lib/geo/nearby";
import { hasRunningVerification, runListingVerification } from "@/lib/verification/run";

// =============================================================================
// Kaabo — Cron : enrichissement des annonces (toutes les 15 minutes)
//
// GET /api/cron/listing-enrich
//   1. Analyse anti-fraude automatique des annonces en attente de modération
//      qui n'ont pas encore été analysées (au moins une photo, soumises depuis
//      plus de 5 minutes pour laisser le temps aux photos d'arriver).
//   2. Lieux proches (OpenStreetMap) des annonces qui n'en ont pas encore.
//
// Sécurité : en-tête `Authorization: Bearer ${CRON_SECRET}` (src/lib/cron/auth.ts).
// =============================================================================

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: NextRequest): Promise<Response> {
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ error: "Non autorisé." }, { status: 401 });
  }

  let verified = 0;
  try {
    const pending = await getPool().query<{ id: string }>(
      `SELECT p.id
         FROM public.properties p
        WHERE p.status = 'PENDING_REVIEW'
          AND p.created_at < NOW() - INTERVAL '5 minutes'
          AND EXISTS (SELECT 1 FROM public.property_photos ph WHERE ph.property_id = p.id)
          AND NOT EXISTS (SELECT 1 FROM public.listing_verifications v WHERE v.property_id = p.id)
        ORDER BY p.created_at
        LIMIT 2`,
    );
    for (const row of pending.rows) {
      if (await hasRunningVerification(row.id)) continue;
      await runListingVerification(row.id, null);
      verified++;
    }
  } catch (err) {
    console.error("[cron:listing-enrich] verification", err);
  }

  let nearby = { done: 0, failed: 0 };
  try {
    nearby = await enrichListingsWithNearby(3);
  } catch (err) {
    console.error("[cron:listing-enrich] nearby", err);
  }

  return NextResponse.json({ ok: true, verified, nearby });
}
