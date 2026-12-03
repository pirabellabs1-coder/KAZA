import type { NextRequest } from "next/server";

import { runSearchAlerts } from "@/lib/alerts/digest";
import { runCronJob } from "@/lib/ops/cron";

// =============================================================================
// Kaabo — Cron : alertes de recherche (quotidien, Lot 2 C2)
//
// GET /api/cron/search-alerts — 7 h 30 UTC, soit 8 h 30 à Cotonou.
// Sécurité : en-tête `Authorization: Bearer ${CRON_SECRET}` (src/lib/cron/auth.ts).
// Déclenché par /etc/cron.d/kaza sur l'instance EC2.
// =============================================================================

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: NextRequest): Promise<Response> {
  return runCronJob(req, "search-alerts", async () => {
    return { ...(await runSearchAlerts()) };
  });
}
