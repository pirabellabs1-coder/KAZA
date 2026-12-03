-- =============================================================================
-- 00086 — Observabilité et résilience (Document 1 § 18)
-- =============================================================================
-- Tables d'exploitation, écrites par le serveur uniquement (pool admin) et lues
-- par la console d'administration. Aucun accès pour les rôles utilisateurs.
--   1. ops_cron_runs   : chaque exécution de tâche planifiée (succès, durée, bilan).
--   2. ops_host_metrics: mesures du serveur envoyées toutes les 5 min
--                        (disque, mémoire, conteneur, sauvegarde, test de restauration).
--   3. ops_app_errors  : erreurs serveur de l'application (route, empreinte,
--                        message tronqué ; jamais de corps de requête ni de jeton).
--   4. ops_alerts      : alertes ouvertes / résolues, une seule ouverte par clé.
--   5. ops_meta        : repères fixes (début du suivi).
-- Conservation : 30 jours (purge par la tâche de surveillance ; la dernière
-- exécution et la dernière réussite de chaque tâche sont toujours gardées),
-- alertes résolues 180 jours.
-- Aucune donnée existante n'est modifiée.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.ops_cron_runs (
  id           BIGSERIAL PRIMARY KEY,
  job          TEXT NOT NULL,
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ,
  ok           BOOLEAN,
  duration_ms  INTEGER,
  summary      JSONB NOT NULL DEFAULT '{}'::jsonb,
  error        TEXT
);
CREATE INDEX IF NOT EXISTS ops_cron_runs_job_idx ON public.ops_cron_runs (job, started_at DESC);

CREATE TABLE IF NOT EXISTS public.ops_host_metrics (
  id                 BIGSERIAL PRIMARY KEY,
  recorded_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  disk_used_pct      NUMERIC(5,2),
  mem_available_mb   INTEGER,
  swap_used_mb       INTEGER,
  load1              NUMERIC(6,2),
  app_healthy        BOOLEAN,
  proxy_running      BOOLEAN,
  backup_last_at     TIMESTAMPTZ,
  restore_test_at    TIMESTAMPTZ,
  restore_test_ok    BOOLEAN,
  extra              JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS ops_host_metrics_recorded_idx ON public.ops_host_metrics (recorded_at DESC);

CREATE TABLE IF NOT EXISTS public.ops_app_errors (
  id           BIGSERIAL PRIMARY KEY,
  occurred_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  route        TEXT,
  route_type   TEXT,
  method       TEXT,
  digest       TEXT,
  message      TEXT
);
CREATE INDEX IF NOT EXISTS ops_app_errors_occurred_idx ON public.ops_app_errors (occurred_at DESC);

CREATE TABLE IF NOT EXISTS public.ops_alerts (
  id            BIGSERIAL PRIMARY KEY,
  key           TEXT NOT NULL,
  severity      TEXT NOT NULL CHECK (severity IN ('warning', 'critical')),
  title         TEXT NOT NULL,
  details       JSONB NOT NULL DEFAULT '{}'::jsonb,
  opened_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at   TIMESTAMPTZ,
  notified_at   TIMESTAMPTZ,
  notify_count  INTEGER NOT NULL DEFAULT 0
);
-- Une seule alerte ouverte par clé (ex. « cron_late:search-alerts »).
CREATE UNIQUE INDEX IF NOT EXISTS ops_alerts_open_key_uidx ON public.ops_alerts (key) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS ops_alerts_opened_idx ON public.ops_alerts (opened_at DESC);

-- Repères fixes (ex. début du suivi) : ne bougent pas avec la purge.
CREATE TABLE IF NOT EXISTS public.ops_meta (
  key    TEXT PRIMARY KEY,
  value  TIMESTAMPTZ NOT NULL
);
INSERT INTO public.ops_meta (key, value) VALUES ('tracking_since', now()) ON CONFLICT (key) DO NOTHING;

ALTER TABLE public.ops_cron_runs    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ops_host_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ops_app_errors   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ops_alerts       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ops_meta         ENABLE ROW LEVEL SECURITY;

-- Aucune policy : RLS ferme tout aux rôles utilisateurs ; on retire aussi les
-- droits par défaut (00071) pour qu'un oubli de RLS ne suffise pas.
REVOKE ALL ON public.ops_cron_runs, public.ops_host_metrics, public.ops_app_errors, public.ops_alerts, public.ops_meta
  FROM authenticated, anon;
REVOKE ALL ON SEQUENCE public.ops_cron_runs_id_seq, public.ops_host_metrics_id_seq,
  public.ops_app_errors_id_seq, public.ops_alerts_id_seq
  FROM authenticated, anon;

COMMENT ON TABLE public.ops_cron_runs IS 'Exécutions des tâches planifiées (observabilité, Doc 1 § 18).';
COMMENT ON TABLE public.ops_host_metrics IS 'Mesures du serveur toutes les 5 min (observabilité).';
COMMENT ON TABLE public.ops_app_errors IS 'Erreurs serveur de l''application, sans données personnelles (observabilité).';
COMMENT ON TABLE public.ops_alerts IS 'Alertes d''exploitation (observabilité).';
