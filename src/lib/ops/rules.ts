// =============================================================================
// Observabilité — règles d'alerte (fonctions pures, testées sans base).
// Entrée : les dernières mesures du serveur, l'état des tâches planifiées et
// le nombre d'erreurs récentes. Sortie : la liste des alertes ACTIVES ; celles
// qui ne figurent plus dans la liste sont résolues par l'appelant.
// =============================================================================

import { CRON_JOBS, type CronJobSpec } from "./schedule";

export type Severity = "warning" | "critical";

export interface ActiveAlert {
  key: string;
  severity: Severity;
  title: string;
  details: Record<string, unknown>;
}

export interface HostMetrics {
  diskUsedPct: number | null;
  memAvailableMb: number | null;
  swapUsedMb: number | null;
  appHealthy: boolean | null;
  proxyRunning: boolean | null;
  backupLastAt: Date | null;
  restoreTestAt: Date | null;
  restoreTestOk: boolean | null;
}

export interface CronState {
  job: string;
  lastStartedAt: Date | null;
  lastOk: boolean | null;
  lastError: string | null;
  lastSuccessAt: Date | null;
}

export const THRESHOLDS = {
  diskWarningPct: 80,
  diskCriticalPct: 90,
  memAvailableWarningMb: 120,
  swapCriticalMb: 1800,
  backupMaxAgeHours: 26,
  restoreTestMaxAgeDays: 8,
  errorsWarning15m: 20,
  errorsCritical15m: 100,
  /** Mesures du serveur absentes depuis ce délai : la sonde ne tourne plus. */
  metricsMaxAgeMinutes: 15,
} as const;

const hours = (ms: number) => ms / 3_600_000;
const minutes = (ms: number) => ms / 60_000;

export function evaluateAlerts(input: {
  now: Date;
  host: (HostMetrics & { recordedAt: Date }) | null;
  crons: CronState[];
  errors15m: number;
  /** Début du suivi : avant ce moment, une tâche sans exécution n'est pas « en retard ». */
  trackingSince: Date;
  jobs?: CronJobSpec[];
}): ActiveAlert[] {
  const { now, host, crons, errors15m, trackingSince } = input;
  const jobs = input.jobs ?? CRON_JOBS;
  const out: ActiveAlert[] = [];

  // --- Serveur -------------------------------------------------------------
  if (!host || minutes(now.getTime() - host.recordedAt.getTime()) > THRESHOLDS.metricsMaxAgeMinutes) {
    out.push({
      key: "host_metrics_missing",
      severity: "warning",
      title: "La sonde du serveur ne remonte plus de mesures",
      details: { lastAt: host?.recordedAt.toISOString() ?? null },
    });
  } else {
    if (host.diskUsedPct !== null && host.diskUsedPct >= THRESHOLDS.diskWarningPct) {
      out.push({
        key: "disk_high",
        severity: host.diskUsedPct >= THRESHOLDS.diskCriticalPct ? "critical" : "warning",
        title: `Disque du serveur rempli à ${host.diskUsedPct.toFixed(0)} %`,
        details: { diskUsedPct: host.diskUsedPct },
      });
    }
    const memLow = host.memAvailableMb !== null && host.memAvailableMb < THRESHOLDS.memAvailableWarningMb;
    const swapHigh = host.swapUsedMb !== null && host.swapUsedMb >= THRESHOLDS.swapCriticalMb;
    if (memLow || swapHigh) {
      out.push({
        key: "memory_low",
        severity: memLow && swapHigh ? "critical" : "warning",
        title: "Mémoire du serveur presque épuisée",
        details: { memAvailableMb: host.memAvailableMb, swapUsedMb: host.swapUsedMb },
      });
    }
    if (host.appHealthy === false) {
      out.push({ key: "app_unhealthy", severity: "critical", title: "Le conteneur de l'application n'est pas en bonne santé", details: {} });
    }
    if (host.proxyRunning === false) {
      out.push({ key: "proxy_down", severity: "critical", title: "Le proxy HTTPS (Caddy) ne tourne pas", details: {} });
    }
    if (!host.backupLastAt || hours(now.getTime() - host.backupLastAt.getTime()) > THRESHOLDS.backupMaxAgeHours) {
      out.push({
        key: "backup_missing",
        severity: "critical",
        title: "Aucune sauvegarde de la base depuis plus de 26 heures",
        details: { backupLastAt: host.backupLastAt?.toISOString() ?? null },
      });
    }
    if (host.restoreTestOk === false) {
      out.push({
        key: "restore_test_failed",
        severity: "critical",
        title: "Le dernier test de restauration de la base a échoué",
        details: { restoreTestAt: host.restoreTestAt?.toISOString() ?? null },
      });
    } else if (hours(now.getTime() - (host.restoreTestAt ?? trackingSince).getTime()) > THRESHOLDS.restoreTestMaxAgeDays * 24) {
      out.push({
        key: "restore_test_missing",
        severity: "warning",
        title: "Aucun test de restauration réussi depuis plus de 8 jours",
        details: { restoreTestAt: host.restoreTestAt?.toISOString() ?? null },
      });
    }
  }

  // --- Tâches planifiées ---------------------------------------------------
  const byJob = new Map(crons.map((c) => [c.job, c]));
  for (const spec of jobs) {
    const st = byJob.get(spec.job);
    if (st?.lastOk === false) {
      out.push({
        key: `cron_failed:${spec.job}`,
        severity: "warning",
        title: `Tâche « ${spec.label} » : dernière exécution en échec`,
        details: { job: spec.job, at: st.lastStartedAt?.toISOString() ?? null, error: st.lastError },
      });
    }
    const reference = st?.lastSuccessAt ?? trackingSince;
    if (minutes(now.getTime() - reference.getTime()) > spec.maxGapMinutes) {
      out.push({
        key: `cron_late:${spec.job}`,
        severity: "warning",
        title: `Tâche « ${spec.label} » : aucune exécution réussie depuis trop longtemps`,
        details: { job: spec.job, lastSuccessAt: st?.lastSuccessAt?.toISOString() ?? null, schedule: spec.schedule },
      });
    }
  }

  // --- Erreurs applicatives -------------------------------------------------
  if (errors15m >= THRESHOLDS.errorsWarning15m) {
    out.push({
      key: "app_errors_spike",
      severity: errors15m >= THRESHOLDS.errorsCritical15m ? "critical" : "warning",
      title: `${errors15m} erreurs serveur en 15 minutes`,
      details: { errors15m },
    });
  }

  return out;
}

/** Faut-il (re)notifier une alerte ouverte ? Première fois, puis toutes les 24 h. */
export function shouldNotify(alert: { notifiedAt: Date | null }, now: Date): boolean {
  return !alert.notifiedAt || hours(now.getTime() - alert.notifiedAt.getTime()) >= 24;
}

/** Masque ce qui ressemble à un secret dans un message d'erreur avant stockage. */
export function scrubMessage(message: string, max = 300): string {
  return message
    .replace(/((?:bearer|basic)\s+)[\w.\-~+/=]+/gi, "$1***")
    .replace(/(\b[a-z][\w+.-]*:\/\/[^:/\s]+:)\S+@/gi, "$1***@")
    .replace(/\b(eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, "***jwt***")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "***aws***")
    .replace(/\b(?:sk|pk|rk)_(?:live|test)_\w+/g, "***cle***")
    .replace(/((?:api[_-]?key|secret|token|password|passwd|pwd)["'\s:=]+)[^\s"',;]+/gi, "$1***")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "***@***")
    // Téléphones : « +229 97 00 00 00 » ou 8 chiffres et plus d'affilée.
    .replace(/\+\d[\d\s.-]{6,}\d/g, "***tel***")
    .replace(/\b\d{8,}\b/g, "***tel***")
    .slice(0, max);
}
