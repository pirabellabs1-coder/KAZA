// =============================================================================
// Observabilité — tâches planifiées attendues (miroir de /etc/cron.d/kaza,
// écrit par infra/aws/server/deploy.sh). Une tâche est « en retard » si aucune
// exécution réussie n'a eu lieu depuis `maxGapMinutes`.
// =============================================================================

export interface CronJobSpec {
  job: string;
  label: string;
  /** Planification, lisible (UTC). */
  schedule: string;
  /** Délai maximal sans exécution réussie avant alerte. */
  maxGapMinutes: number;
}

const DAY = 24 * 60;

export const CRON_JOBS: CronJobSpec[] = [
  { job: "listing-enrich", label: "Analyse des annonces", schedule: "toutes les 15 min", maxGapMinutes: 50 },
  { job: "ops-watchdog", label: "Surveillance", schedule: "toutes les 5 min", maxGapMinutes: 20 },
  { job: "end-leases", label: "Fin des baux", schedule: "chaque jour à 02:00 UTC", maxGapMinutes: DAY + 120 },
  { job: "release-escrow", label: "Libération du séquestre", schedule: "chaque jour à 02:30 UTC", maxGapMinutes: DAY + 120 },
  { job: "listing-freshness", label: "Fraîcheur des annonces", schedule: "chaque jour à 07:00 UTC", maxGapMinutes: DAY + 120 },
  { job: "search-alerts", label: "Alertes de recherche", schedule: "chaque jour à 07:30 UTC", maxGapMinutes: DAY + 120 },
  { job: "roommate-rent", label: "Loyers de colocation", schedule: "le 1er du mois à 06:00 UTC", maxGapMinutes: 32 * DAY },
];

export const CRON_JOB_NAMES = new Set(CRON_JOBS.map((j) => j.job));
