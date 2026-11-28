import { NextRequest, NextResponse } from "next/server";

import { createAdminClient } from "@/lib/db/admin";
import { isCronAuthorized } from "@/lib/cron/auth";
import { completeEndedRentals } from "@/lib/rentals/end-leases";
import type { SupabaseClient } from "@/lib/db/types";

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
  if (!isCronAuthorized(req)) {
    return NextResponse.json(
      { error: "Non autorisé." },
      { status: 401 },
    );
  }

  try {
    const admin = createAdminClient() as unknown as SupabaseClient;
    const result = await completeEndedRentals(admin);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[cron:end-leases]", err);
    return NextResponse.json(
      { ok: false, error: "Échec du traitement." },
      { status: 500 },
    );
  }
}
