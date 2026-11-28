import { NextRequest, NextResponse } from "next/server";

import { createAdminClient } from "@/lib/db/admin";
import { isCronAuthorized } from "@/lib/cron/auth";
import { generateMonthlyRentExpenses } from "@/lib/roommate/recurring-rent";
import type { SupabaseClient } from "@/lib/db/types";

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
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ error: "Non autorisé." }, { status: 401 });
  }
  try {
    const admin = createAdminClient() as unknown as SupabaseClient;
    const result = await generateMonthlyRentExpenses(admin);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[cron:roommate-rent]", err);
    return NextResponse.json(
      { ok: false, error: "Échec du traitement." },
      { status: 500 },
    );
  }
}
