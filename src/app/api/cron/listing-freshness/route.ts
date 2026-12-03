import type { NextRequest } from "next/server";

import { runListingFreshness } from "@/lib/listings/freshness";
import { runCronJob } from "@/lib/ops/cron";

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
  return runCronJob(req, "listing-freshness", async () => {
    return { ...(await runListingFreshness()) };
  });
}
