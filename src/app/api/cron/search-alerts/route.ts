import { NextRequest, NextResponse } from "next/server";

import { runSearchAlerts } from "@/lib/alerts/digest";
import { isCronAuthorized } from "@/lib/cron/auth";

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
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ error: "Non autorisé." }, { status: 401 });
  }
  try {
    const result = await runSearchAlerts();
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("[cron:search-alerts]", err);
    return NextResponse.json({ ok: false, error: "Échec du traitement." }, { status: 500 });
  }
}
