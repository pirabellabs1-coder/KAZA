import "server-only";

import { getPool } from "@/lib/db/pool";

import { CRON_JOBS } from "./schedule";
import { scrubMessage } from "./rules";
import { alertRecipients } from "./watchdog";

// =============================================================================
// Observabilité — lectures pour la console d'administration (Monitoring).
// Lecture par le pool serveur : les tables ops_* sont fermées aux rôles
// utilisateurs. La page appelante est réservée aux administrateurs (proxy).
// =============================================================================

export interface OpsAlertRow {
  id: number;
  key: string;
  severity: "warning" | "critical";
  title: string;
  openedAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  notifiedAt: string | null;
}

export interface OpsCronRow {
  job: string;
  label: string;
  schedule: string;
  lastStartedAt: string | null;
  lastOk: boolean | null;
  lastDurationMs: number | null;
  lastError: string | null;
  lastSuccessAt: string | null;
  failures7d: number;
}

export interface OpsHostRow {
  recordedAt: string;
  diskUsedPct: number | null;
  memAvailableMb: number | null;
  swapUsedMb: number | null;
  load1: number | null;
  appHealthy: boolean | null;
  proxyRunning: boolean | null;
  backupLastAt: string | null;
  restoreTestAt: string | null;
  restoreTestOk: boolean | null;
}

export interface OpsOverview {
  openAlerts: OpsAlertRow[];
  recentResolved: OpsAlertRow[];
  crons: OpsCronRow[];
  host: OpsHostRow | null;
  errors24h: number;
  recentErrors: { occurredAt: string; route: string | null; method: string | null; message: string | null }[];
  notificationsConfigured: boolean;
  /** Lecture impossible (base injoignable, migration absente) : la page affiche un avertissement. */
  unavailable?: boolean;
}

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

function toAlert(r: Record<string, unknown>): OpsAlertRow {
  return {
    id: Number(r.id),
    key: String(r.key),
    severity: r.severity === "critical" ? "critical" : "warning",
    title: String(r.title),
    openedAt: iso(r.opened_at as Date)!,
    lastSeenAt: iso(r.last_seen_at as Date)!,
    resolvedAt: iso(r.resolved_at as Date | null),
    notifiedAt: iso(r.notified_at as Date | null),
  };
}

const EMPTY: OpsOverview = {
  openAlerts: [],
  recentResolved: [],
  crons: [],
  host: null,
  errors24h: 0,
  recentErrors: [],
  notificationsConfigured: false,
  unavailable: true,
};

export async function getOpsOverview(): Promise<OpsOverview> {
  try {
    return await readOverview();
  } catch (e) {
    console.error("[ops] lecture du suivi impossible:", scrubMessage(e instanceof Error ? e.message : String(e)));
    return { ...EMPTY, notificationsConfigured: notificationsConfigured() };
  }
}

function notificationsConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY) && alertRecipients().length > 0;
}

async function readOverview(): Promise<OpsOverview> {
  const pool = getPool();
  const [open, resolved, runs, host, errCount, errors] = await Promise.all([
    pool.query(`SELECT * FROM public.ops_alerts WHERE resolved_at IS NULL ORDER BY severity = 'critical' DESC, opened_at DESC LIMIT 50`),
    pool.query(`SELECT * FROM public.ops_alerts WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC LIMIT 10`),
    pool.query<{
      job: string; started_at: Date; ok: boolean | null; duration_ms: number | null; error: string | null;
      last_success: Date | null; failures_7d: string;
    }>(
      `SELECT DISTINCT ON (r.job) r.job, r.started_at, r.ok, r.duration_ms, r.error,
              s.last_success, COALESCE(f.failures_7d, 0) AS failures_7d
         FROM public.ops_cron_runs r
         LEFT JOIN (SELECT job, max(started_at) AS last_success FROM public.ops_cron_runs WHERE ok GROUP BY job) s
           ON s.job = r.job
         LEFT JOIN (SELECT job, count(*) AS failures_7d FROM public.ops_cron_runs
                     WHERE ok = false AND started_at > now() - INTERVAL '7 days' GROUP BY job) f
           ON f.job = r.job
        WHERE r.finished_at IS NOT NULL
        ORDER BY r.job, r.started_at DESC`,
    ),
    pool.query(`SELECT * FROM public.ops_host_metrics ORDER BY recorded_at DESC LIMIT 1`),
    pool.query<{ n: string }>(`SELECT count(*) AS n FROM public.ops_app_errors WHERE occurred_at > now() - INTERVAL '24 hours'`),
    pool.query<{ occurred_at: Date; route: string | null; method: string | null; message: string | null }>(
      `SELECT occurred_at, route, method, message FROM public.ops_app_errors ORDER BY occurred_at DESC LIMIT 10`,
    ),
  ]);

  const byJob = new Map(runs.rows.map((r) => [r.job, r]));
  const crons: OpsCronRow[] = CRON_JOBS.map((spec) => {
    const r = byJob.get(spec.job);
    return {
      job: spec.job,
      label: spec.label,
      schedule: spec.schedule,
      lastStartedAt: iso(r?.started_at),
      lastOk: r?.ok ?? null,
      lastDurationMs: r?.duration_ms ?? null,
      lastError: r?.error ?? null,
      lastSuccessAt: iso(r?.last_success),
      failures7d: Number(r?.failures_7d ?? 0),
    };
  });

  const h = host.rows[0] as Record<string, unknown> | undefined;
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    openAlerts: open.rows.map(toAlert),
    recentResolved: resolved.rows.map(toAlert),
    crons,
    host: h
      ? {
          recordedAt: iso(h.recorded_at as Date)!,
          diskUsedPct: n(h.disk_used_pct),
          memAvailableMb: n(h.mem_available_mb),
          swapUsedMb: n(h.swap_used_mb),
          load1: n(h.load1),
          appHealthy: (h.app_healthy as boolean | null) ?? null,
          proxyRunning: (h.proxy_running as boolean | null) ?? null,
          backupLastAt: iso(h.backup_last_at as Date | null),
          restoreTestAt: iso(h.restore_test_at as Date | null),
          restoreTestOk: (h.restore_test_ok as boolean | null) ?? null,
        }
      : null,
    errors24h: Number(errCount.rows[0]?.n ?? 0),
    recentErrors: errors.rows.map((e) => ({ occurredAt: iso(e.occurred_at)!, route: e.route, method: e.method, message: e.message })),
    notificationsConfigured: notificationsConfigured(),
  };
}
