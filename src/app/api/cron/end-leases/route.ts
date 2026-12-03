import type { NextRequest } from "next/server";

import { createAdminClient } from "@/lib/db/admin";
import { completeEndedRentals } from "@/lib/rentals/end-leases";
import type { SupabaseClient } from "@/lib/db/types";
import { runCronJob } from "@/lib/ops/cron";

// =============================================================================
// Kaabo — Cron : fin de bail automatique (quotidien)
//
// GET /api/cron/end-leases
// Passe les locations ACTIVE arrivées à terme à COMPLETED et libère le bien.
//
// Sécurité : en-tête `Authorization: Bearer ${CRON_SECRET}` (src/lib/cron/auth.ts).
// Déclenché par /etc/cron.d/kaza sur l'instance EC2.
// =============================================================================

export const dynamic = "force-dynamic";
// Empêche tout cache et autorise un peu de temps de traitement.
export const maxDuration = 60;

export async function GET(req: NextRequest): Promise<Response> {
  return runCronJob(req, "end-leases", async () => {
    const admin = createAdminClient() as unknown as SupabaseClient;
    return { ...(await completeEndedRentals(admin)) };
  });
}
