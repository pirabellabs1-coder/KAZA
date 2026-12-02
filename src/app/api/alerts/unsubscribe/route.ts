import { NextRequest, NextResponse } from "next/server";

import { disableSearchAlerts } from "@/lib/alerts/preferences";
import { publicSiteUrl, verifyUnsubscribeToken } from "@/lib/alerts/unsubscribe";

// =============================================================================
// Désinscription en un clic des alertes (RFC 8058, en-tête List-Unsubscribe-Post).
// Seul POST désinscrit : les messageries et antivirus qui OUVRENT les liens
// (GET) sont renvoyés vers la page de confirmation, sans effet.
// =============================================================================

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest): Promise<Response> {
  const u = req.nextUrl.searchParams.get("u");
  const t = req.nextUrl.searchParams.get("t");
  if (!verifyUnsubscribeToken(u, t)) {
    return NextResponse.json({ error: "Lien invalide." }, { status: 400 });
  }
  try {
    await disableSearchAlerts(u!);
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[alerts:unsubscribe]", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Réessayez plus tard." }, { status: 500 });
  }
}

export async function GET(req: NextRequest): Promise<Response> {
  // Origine publique (derrière Caddy, req.url porte l'adresse interne du conteneur).
  const url = new URL("/alertes/desinscription", publicSiteUrl());
  url.search = req.nextUrl.search;
  return NextResponse.redirect(url, 303);
}
