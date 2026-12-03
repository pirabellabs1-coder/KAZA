import type { NextRequest } from "next/server";

import { createAdminClient } from "@/lib/db/admin";
import { generateMonthlyRentExpenses } from "@/lib/roommate/recurring-rent";
import type { SupabaseClient } from "@/lib/db/types";
import { runCronJob } from "@/lib/ops/cron";

// =============================================================================
// Kaabo — Cron : loyer partagé mensuel des colocations (le 1er du mois)
//
// GET /api/cron/roommate-rent
// Génère la dépense « Loyer — <mois> » répartie entre colocataires pour chaque
// colocation active. Idempotent (ne recrée pas le loyer du mois déjà généré).
//
// Sécurité : en-tête `Authorization: Bearer ${CRON_SECRET}` (src/lib/cron/auth.ts),
// envoyé par /etc/cron.d/kaza sur l'instance EC2.
// =============================================================================

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest): Promise<Response> {
  return runCronJob(req, "roommate-rent", async () => {
    const admin = createAdminClient() as unknown as SupabaseClient;
    return { ...(await generateMonthlyRentExpenses(admin)) };
  });
}
