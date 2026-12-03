import "server-only";

import { getPool } from "@/lib/db/pool";
import { sendEmail } from "@/lib/notifications/resend";

import { evaluateAlerts, shouldNotify, type ActiveAlert, type CronState, type HostMetrics } from "./rules";

// =============================================================================
// Observabilité — tâche de surveillance (toutes les 5 min).
// La sonde du serveur (infra/aws/server/ops-check.sh) envoie ses mesures ; la
// tâche les enregistre, évalue les règles (rules.ts), ouvre / met à jour /
// résout les alertes et prévient par e-mail les adresses de OPS_ALERT_EMAILS.
// Sans clé Resend ou sans destinataire, l'alerte reste visible dans la console
// d'administration (Monitoring) et rien n'est marqué « notifié ».
// =============================================================================

const LOCK_KEY = 8_600_086; // verrou consultatif : une seule surveillance à la fois

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function bool(v: unknown): boolean | null {
  if (v === true || v === "true" || v === 1 || v === "1") return true;
  if (v === false || v === "false" || v === 0 || v === "0") return false;
  return null;
}
function date(v: unknown): Date | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const d = typeof v === "number" ? new Date(v * 1000) : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Valide et borne les mesures envoyées par la sonde (aucun champ libre stocké). */
export function parseHostPayload(body: unknown): HostMetrics & { load1: number | null } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const clamp = (n: number | null, lo: number, hi: number) => (n === null ? null : Math.min(hi, Math.max(lo, n)));
  return {
    diskUsedPct: clamp(num(b.disk_used_pct), 0, 100),
    memAvailableMb: clamp(num(b.mem_available_mb), 0, 1_000_000),
    swapUsedMb: clamp(num(b.swap_used_mb), 0, 1_000_000),
    load1: clamp(num(b.load1), 0, 1000),
    appHealthy: bool(b.app_healthy),
    proxyRunning: bool(b.proxy_running),
    backupLastAt: date(b.backup_last_at),
    restoreTestAt: date(b.restore_test_at),
    restoreTestOk: bool(b.restore_test_ok),
  };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function alertRecipients(): string[] {
  return (process.env.OPS_ALERT_EMAILS ?? "")
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s))
    .slice(0, 10);
}

export interface WatchdogResult extends Record<string, unknown> {
  active: number;
  opened: number;
  resolved: number;
  notified: number;
  notification: "sent" | "not_configured" | "failed" | "none";
}

export async function runWatchdog(rawMetrics: unknown, now = new Date()): Promise<WatchdogResult> {
  const client = await getPool().connect();
  let broken: Error | undefined;
  try {
    // Verrou de TRANSACTION : libéré par COMMIT/ROLLBACK, jamais laissé sur une
    // connexion rendue au pool (un verrou de session pourrait y rester bloqué).
    await client.query("BEGIN");
    const { rows: lock } = await client.query<{ ok: boolean }>(`SELECT pg_try_advisory_xact_lock($1) AS ok`, [LOCK_KEY]);
    if (!lock[0]?.ok) {
      await client.query("ROLLBACK");
      return { active: 0, opened: 0, resolved: 0, notified: 0, notification: "none", skipped: "busy" };
    }
    const result = await watch(client, rawMetrics, now);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    broken = err instanceof Error ? err : new Error(String(err));
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    // Connexion détruite (et non rendue au pool) si la transaction a échoué.
    client.release(broken);
  }
}

type Q = { query: <R extends object = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> };

async function watch(db: Q, rawMetrics: unknown, now: Date): Promise<WatchdogResult> {
  // 1. Mesures du serveur (si la sonde en a envoyé).
  if (rawMetrics && typeof rawMetrics === "object" && Object.keys(rawMetrics).length > 0) {
    const m = parseHostPayload(rawMetrics);
    await db.query(
      `INSERT INTO public.ops_host_metrics
         (recorded_at, disk_used_pct, mem_available_mb, swap_used_mb, load1, app_healthy, proxy_running,
          backup_last_at, restore_test_at, restore_test_ok)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [now, m.diskUsedPct, m.memAvailableMb, m.swapUsedMb, m.load1, m.appHealthy, m.proxyRunning, m.backupLastAt, m.restoreTestAt, m.restoreTestOk],
    );
  }

  // 2. État courant.
  const { rows: hostRows } = await db.query<{
    recorded_at: Date; disk_used_pct: string | null; mem_available_mb: number | null; swap_used_mb: number | null;
    app_healthy: boolean | null; proxy_running: boolean | null; backup_last_at: Date | null;
    restore_test_at: Date | null; restore_test_ok: boolean | null;
  }>(`SELECT * FROM public.ops_host_metrics ORDER BY recorded_at DESC LIMIT 1`);
  const h = hostRows[0];
  const host = h
    ? {
        recordedAt: new Date(h.recorded_at),
        diskUsedPct: h.disk_used_pct === null ? null : Number(h.disk_used_pct),
        memAvailableMb: h.mem_available_mb,
        swapUsedMb: h.swap_used_mb,
        appHealthy: h.app_healthy,
        proxyRunning: h.proxy_running,
        backupLastAt: h.backup_last_at ? new Date(h.backup_last_at) : null,
        restoreTestAt: h.restore_test_at ? new Date(h.restore_test_at) : null,
        restoreTestOk: h.restore_test_ok,
      }
    : null;

  const { rows: cronRows } = await db.query<{
    job: string; started_at: Date; ok: boolean | null; error: string | null; last_success: Date | null;
  }>(
    `SELECT DISTINCT ON (r.job) r.job, r.started_at, r.ok, r.error, s.last_success
       FROM public.ops_cron_runs r
       LEFT JOIN (SELECT job, max(started_at) AS last_success FROM public.ops_cron_runs WHERE ok GROUP BY job) s
         ON s.job = r.job
      WHERE r.finished_at IS NOT NULL
      ORDER BY r.job, r.started_at DESC`,
  );
  const crons: CronState[] = cronRows.map((r) => ({
    job: r.job,
    lastStartedAt: new Date(r.started_at),
    lastOk: r.ok,
    lastError: r.error,
    lastSuccessAt: r.last_success ? new Date(r.last_success) : null,
  }));

  // Début du suivi : repère FIXE (ops_meta, écrit par la migration). Il ne
  // bouge pas avec la purge, sinon une tâche mensuelle ne serait jamais « en retard ».
  const { rows: since } = await db.query<{ t: Date | null }>(
    `SELECT COALESCE((SELECT value FROM public.ops_meta WHERE key = 'tracking_since'),
                     (SELECT min(started_at) FROM public.ops_cron_runs)) AS t`,
  );
  const trackingSince = since[0]?.t ? new Date(since[0].t) : now;

  const { rows: errRows } = await db.query<{ n: string }>(
    `SELECT count(*) AS n FROM public.ops_app_errors WHERE occurred_at > $1::timestamptz - INTERVAL '15 minutes'`,
    [now],
  );
  const errors15m = Number(errRows[0]?.n ?? 0);

  // 3. Règles → synchronisation des alertes.
  const active = evaluateAlerts({ now, host, crons, errors15m, trackingSince });
  const sync = await syncAlerts(db, active, now);

  // 4. Notification (nouvelles alertes, puis rappel toutes les 24 h).
  const due = sync.open.filter((a) => shouldNotify({ notifiedAt: a.notifiedAt }, now));
  let notification: WatchdogResult["notification"] = "none";
  let notified = 0;
  if (due.length > 0) {
    const to = alertRecipients();
    if (to.length === 0 || !process.env.RESEND_API_KEY) {
      notification = "not_configured";
    } else {
      const res = await sendEmail(to, `[Kaabo] ${due.length} alerte(s) d'exploitation`, alertEmailHtml(due, sync.resolvedTitles));
      if (res.success) {
        notification = "sent";
        notified = due.length;
        await db.query(
          `UPDATE public.ops_alerts SET notified_at = $2, notify_count = notify_count + 1 WHERE id = ANY($1::bigint[])`,
          [due.map((a) => a.id), now],
        );
      } else {
        notification = "failed";
        console.error("[ops] e-mail d'alerte non envoyé");
      }
    }
  }

  // 5. Purge (conservation : 30 jours de mesures, 180 jours d'alertes résolues).
  await db.query(`DELETE FROM public.ops_host_metrics WHERE recorded_at < $1::timestamptz - INTERVAL '30 days'`, [now]);
  // La dernière exécution et la dernière réussite de chaque tâche sont gardées
  // (sinon l'état d'une tâche mensuelle disparaîtrait avant son prochain passage).
  await db.query(
    `DELETE FROM public.ops_cron_runs
      WHERE started_at < $1::timestamptz - INTERVAL '30 days'
        AND id NOT IN (SELECT DISTINCT ON (job) id FROM public.ops_cron_runs ORDER BY job, started_at DESC)
        AND id NOT IN (SELECT DISTINCT ON (job) id FROM public.ops_cron_runs WHERE ok ORDER BY job, started_at DESC)`,
    [now],
  );
  await db.query(`DELETE FROM public.ops_app_errors WHERE occurred_at < $1::timestamptz - INTERVAL '30 days'`, [now]);
  await db.query(`DELETE FROM public.ops_alerts WHERE resolved_at < $1::timestamptz - INTERVAL '180 days'`, [now]);

  return { active: active.length, opened: sync.opened, resolved: sync.resolvedTitles.length, notified, notification };
}

interface OpenAlert extends ActiveAlert {
  id: number;
  notifiedAt: Date | null;
}

async function syncAlerts(db: Q, active: ActiveAlert[], now: Date) {
  const open: OpenAlert[] = [];
  let opened = 0;
  for (const a of active) {
    const { rows } = await db.query<{ id: string; notified_at: Date | null; inserted: boolean }>(
      // Alerte instable : une alerte rouverte moins de 24 h après une alerte
      // notifiée de même clé hérite de sa date de notification (pas d'e-mail en
      // rafale). Aggravation (attention → critique) : nouvelle notification.
      `INSERT INTO public.ops_alerts (key, severity, title, details, opened_at, last_seen_at, notified_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $5,
               (SELECT max(p.notified_at) FROM public.ops_alerts p
                 WHERE p.key = $1 AND p.resolved_at > $5::timestamptz - INTERVAL '24 hours'
                   AND (p.severity = $2 OR $2 = 'warning')))
       ON CONFLICT (key) WHERE resolved_at IS NULL
       DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at,
                     -- Une alerte ouverte ne redescend jamais : pas de va-et-vient
                     -- attention/critique (et donc pas d'e-mails en rafale).
                     severity = CASE WHEN ops_alerts.severity = 'critical' THEN 'critical' ELSE EXCLUDED.severity END,
                     title = EXCLUDED.title, details = EXCLUDED.details,
                     notified_at = CASE WHEN ops_alerts.severity = 'warning' AND EXCLUDED.severity = 'critical'
                                        THEN NULL ELSE ops_alerts.notified_at END
       RETURNING id, notified_at, (xmax = 0) AS inserted`,
      [a.key, a.severity, a.title, JSON.stringify(a.details), now],
    );
    const r = rows[0];
    if (!r) continue;
    if (r.inserted) opened++;
    open.push({ ...a, id: Number(r.id), notifiedAt: r.notified_at ? new Date(r.notified_at) : null });
  }
  const { rows: resolved } = await db.query<{ title: string }>(
    `UPDATE public.ops_alerts SET resolved_at = $2
      WHERE resolved_at IS NULL AND NOT (key = ANY($1::text[]))
      RETURNING title`,
    [active.map((a) => a.key), now],
  );
  return { open, opened, resolvedTitles: resolved.map((r) => r.title) };
}

function alertEmailHtml(alerts: OpenAlert[], resolved: string[]): string {
  const li = (a: OpenAlert) =>
    `<li><strong>${a.severity === "critical" ? "CRITIQUE" : "Attention"}</strong> — ${escapeHtml(a.title)}</li>`;
  const done = resolved.length
    ? `<p>Résolues depuis le dernier passage :</p><ul>${resolved.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>`
    : "";
  return `<p>La surveillance de Kaabo signale :</p><ul>${alerts.map(li).join("")}</ul>${done}
<p>Détails et historique : console d'administration, rubrique « Monitoring ». Procédure : docs/ops/incidents.md.</p>`;
}
