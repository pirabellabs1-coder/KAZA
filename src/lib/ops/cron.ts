import "server-only";

import { NextResponse } from "next/server";

import { isCronAuthorized } from "@/lib/cron/auth";
import { getPool } from "@/lib/db/pool";

import { scrubMessage } from "./rules";

// =============================================================================
// Observabilité — exécution tracée d'une tâche planifiée.
// Chaque appel autorisé est inscrit dans ops_cron_runs (début, fin, succès,
// durée, bilan). Le bilan est l'objet renvoyé par la tâche, tronqué ; l'erreur
// n'est jamais renvoyée au client, seulement son libellé tronqué en base.
// Un échec d'écriture du suivi ne bloque jamais la tâche elle-même.
// =============================================================================

const MAX_SUMMARY_CHARS = 4000;

async function startRun(job: string): Promise<number | null> {
  try {
    const { rows } = await getPool().query<{ id: string }>(
      `INSERT INTO public.ops_cron_runs (job) VALUES ($1) RETURNING id`,
      [job],
    );
    return rows[0] ? Number(rows[0].id) : null;
  } catch (err) {
    console.error("[ops] début de tâche non tracé", job, scrubMessage(err instanceof Error ? err.message : String(err)));
    return null;
  }
}

async function finishRun(id: number | null, started: number, ok: boolean, summary: unknown, error?: string) {
  if (id === null) return;
  let json = "{}";
  try {
    json = JSON.stringify(summary ?? {});
    if (json.length > MAX_SUMMARY_CHARS) json = JSON.stringify({ truncated: true });
  } catch {
    json = "{}";
  }
  try {
    await getPool().query(
      `UPDATE public.ops_cron_runs
          SET finished_at = now(), ok = $2, duration_ms = $3, summary = $4::jsonb, error = $5
        WHERE id = $1`,
      [id, ok, Date.now() - started, json, error ? scrubMessage(error, 500) : null],
    );
  } catch (err) {
    console.error("[ops] fin de tâche non tracée", scrubMessage(err instanceof Error ? err.message : String(err)));
  }
}

/**
 * Point d'entrée commun des routes /api/cron/* : autorisation, traçage, réponse.
 * `fn` renvoie le bilan de la tâche ; `{ ok: false }` dans le bilan marque
 * un échec métier (réponse 500).
 */
export async function runCronJob(
  req: Request,
  job: string,
  fn: () => Promise<Record<string, unknown>>,
): Promise<Response> {
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ error: "Non autorisé." }, { status: 401 });
  }
  const started = Date.now();
  const id = await startRun(job);
  try {
    const result = await fn();
    const ok = result.ok !== false;
    await finishRun(id, started, ok, result, ok ? undefined : String(result.error ?? "échec"));
    return NextResponse.json({ ...result, ok }, { status: ok ? 200 : 500 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Pile d'appels gardée pour le diagnostic, mais nettoyée comme le message.
    console.error(`[cron:${job}]`, scrubMessage(err instanceof Error ? (err.stack ?? err.message) : String(err), 2000));
    await finishRun(id, started, false, {}, message);
    return NextResponse.json({ ok: false, error: "Échec du traitement." }, { status: 500 });
  }
}
