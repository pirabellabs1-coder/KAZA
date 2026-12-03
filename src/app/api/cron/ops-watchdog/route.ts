import type { NextRequest } from "next/server";

import { runCronJob } from "@/lib/ops/cron";
import { runWatchdog } from "@/lib/ops/watchdog";

// =============================================================================
// Kaabo — Cron : surveillance d'exploitation (toutes les 5 min)
//
// POST /api/cron/ops-watchdog   corps JSON : mesures de la sonde du serveur
// (infra/aws/server/ops-check.sh). Enregistre les mesures, évalue les règles
// d'alerte (src/lib/ops/rules.ts), ouvre / résout les alertes et prévient par
// e-mail (OPS_ALERT_EMAILS). GET : même évaluation, sans nouvelles mesures.
//
// Sécurité : en-tête `Authorization: Bearer ${CRON_SECRET}` ; Caddy bloque
// /api/cron/* depuis Internet.
// =============================================================================

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 4096;

async function metricsFrom(req: NextRequest): Promise<unknown> {
  if (req.method !== "POST") return {};
  const text = await req.text().catch(() => "");
  if (!text || text.length > MAX_BODY) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  return runCronJob(req, "ops-watchdog", async () => runWatchdog(await metricsFrom(req)));
}

export async function GET(req: NextRequest): Promise<Response> {
  return runCronJob(req, "ops-watchdog", async () => runWatchdog({}));
}
