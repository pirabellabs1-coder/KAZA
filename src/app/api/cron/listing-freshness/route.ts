import { NextRequest, NextResponse } from "next/server";

import { isCronAuthorized } from "@/lib/cron/auth";
import { runListingFreshness } from "@/lib/listings/freshness";

// =============================================================================
// Kaabo — Cron : fraîcheur des annonces (quotidien)
//
// GET /api/cron/listing-freshness
// Rappelle aux propriétaires de confirmer la disponibilité (14 jours) et retire
// de la recherche les annonces non confirmées (30 jours).
//
// Sécurité : en-tête `Authorization: Bearer ${CRON_SECRET}` (src/lib/cron/auth.ts).
// Déclenché par /etc/cron.d/kaza sur l'instance EC2.
// =============================================================================

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest): Promise<Response> {
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ error: "Non autorisé." }, { status: 401 });
  }
  try {
    const result = await runListingFreshness();
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[cron:listing-freshness]", err);
    return NextResponse.json({ ok: false, error: "Échec du traitement." }, { status: 500 });
  }
}
