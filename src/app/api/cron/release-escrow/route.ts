import { NextRequest, NextResponse } from "next/server";

import { createAdminClient } from "@/lib/db/admin";
import { isCronAuthorized } from "@/lib/cron/auth";
import { autoReleaseDueEscrows } from "@/lib/escrow";

// =============================================================================
// Kaabo — Cron : libération automatique des escrows arrivés à échéance
//
// GET /api/cron/release-escrow
// Crédite le wallet du propriétaire (net de commission) pour tous les
// `escrow_payments` en HELD dont `release_date <= now`, puis marque l'escrow
// RELEASED. Le propriétaire retire ensuite via le flux de retrait.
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
    const admin = createAdminClient();
    const result = await autoReleaseDueEscrows(admin);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[cron:release-escrow]", err);
    return NextResponse.json(
      { ok: false, error: "Échec du traitement." },
      { status: 500 }
    );
  }
}
