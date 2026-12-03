// Observabilité — surveillance et suivi des tâches (intégration, base locale).
// Lancement : set -a; . ./.env.local; set +a;
//   npx tsx --conditions=react-server --test tests/ops/watchdog.test.ts
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { getPool } from "../../src/lib/db/pool";
import { recordAppError } from "../../src/lib/ops/app-errors";
import { runCronJob } from "../../src/lib/ops/cron";
import { getOpsOverview } from "../../src/lib/ops/queries";
import { parseHostPayload, runWatchdog } from "../../src/lib/ops/watchdog";

const pool = getPool();
const SECRET = "test-cron-secret-ops";
const reset = () =>
  pool.query(`TRUNCATE public.ops_cron_runs, public.ops_host_metrics, public.ops_app_errors, public.ops_alerts`);
const req = (auth?: string) => new Request("http://local/api/cron/x", { headers: auth ? { authorization: auth } : {} });

before(async () => {
  process.env.CRON_SECRET = SECRET;
  delete process.env.RESEND_API_KEY;
  delete process.env.OPS_ALERT_EMAILS;
  // Début du suivi = maintenant : aucune tâche n'est « en retard » au départ.
  await pool.query(`UPDATE public.ops_meta SET value = now() WHERE key = 'tracking_since'`);
  await reset();
});
after(reset);

describe("runCronJob", () => {
  it("sans jeton : 401 et rien n'est tracé", async () => {
    const res = await runCronJob(req(), "end-leases", async () => ({}));
    assert.equal(res.status, 401);
    const n = await pool.query(`SELECT count(*)::int AS n FROM ops_cron_runs`);
    assert.equal(n.rows[0].n, 0);
  });

  it("succès, échec métier et exception sont tracés ; l'erreur n'est pas renvoyée au client", async () => {
    const ok = await runCronJob(req(`Bearer ${SECRET}`), "end-leases", async () => ({ completed: 3 }));
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { completed: 3, ok: true });

    const partial = await runCronJob(req(`Bearer ${SECRET}`), "listing-enrich", async () => ({ ok: false, error: "échec partiel : nearby" }));
    assert.equal(partial.status, 500);

    const boom = await runCronJob(req(`Bearer ${SECRET}`), "search-alerts", async () => {
      throw new Error("connexion refusée postgres://u:motdepasse@h/db");
    });
    assert.equal(boom.status, 500);
    assert.equal((await boom.json()).error, "Échec du traitement.");

    const rows = await pool.query<{ job: string; ok: boolean; finished: boolean; summary: Record<string, unknown> }>(
      `SELECT job, ok, finished_at IS NOT NULL AS finished, summary FROM ops_cron_runs ORDER BY id`,
    );
    assert.deepEqual(rows.rows.map((r) => [r.job, r.ok, r.finished]), [
      ["end-leases", true, true],
      ["listing-enrich", false, true],
      ["search-alerts", false, true],
    ]);
    assert.equal(rows.rows[0].summary.completed, 3);
    const err = await pool.query<{ error: string }>(`SELECT error FROM ops_cron_runs WHERE job = 'search-alerts'`);
    assert.ok(!err.rows[0].error.includes("motdepasse"), "mot de passe masqué dans le suivi");
  });
});

describe("runWatchdog", () => {
  const healthy = {
    disk_used_pct: 42,
    mem_available_mb: 400,
    swap_used_mb: 900,
    load1: 0.2,
    app_healthy: true,
    proxy_running: true,
    backup_last_at: new Date(Date.now() - 3_600_000).toISOString(),
    restore_test_at: new Date(Date.now() - 86_400_000).toISOString(),
    restore_test_ok: true,
  };

  it("mesures validées et bornées (aucun champ libre)", () => {
    const m = parseHostPayload({ disk_used_pct: 250, mem_available_mb: "abc", app_healthy: "true", evil: "<script>" });
    assert.equal(m.diskUsedPct, 100);
    assert.equal(m.memAvailableMb, null);
    assert.equal(m.appHealthy, true);
    assert.equal("evil" in m, false);
  });

  it("ouvre les alertes, ne les duplique pas, puis les résout ; sans configuration, rien n'est « notifié »", async () => {
    const r1 = await runWatchdog({ ...healthy, disk_used_pct: 95 });
    // disque plein + tâches en échec (search-alerts, listing-enrich) tracées ci-dessus
    assert.ok(r1.opened >= 3, JSON.stringify(r1));
    assert.equal(r1.notification, "not_configured");
    const r2 = await runWatchdog({ ...healthy, disk_used_pct: 96 });
    assert.equal(r2.opened, 0, "pas de doublon pour une alerte déjà ouverte");
    const open = await pool.query<{ key: string; notified: boolean }>(
      `SELECT key, notified_at IS NOT NULL AS notified FROM ops_alerts WHERE resolved_at IS NULL ORDER BY key`,
    );
    assert.ok(open.rows.some((a) => a.key === "disk_high"));
    assert.ok(open.rows.every((a) => !a.notified));
    const dupes = await pool.query(`SELECT key FROM ops_alerts GROUP BY key HAVING count(*) > 1`);
    assert.equal(dupes.rowCount, 0);

    // Le disque redescend et les tâches réussissent : alertes résolues.
    await runCronJob(req(`Bearer ${SECRET}`), "search-alerts", async () => ({}));
    await runCronJob(req(`Bearer ${SECRET}`), "listing-enrich", async () => ({}));
    const r3 = await runWatchdog(healthy);
    assert.ok(r3.resolved >= 3, JSON.stringify(r3));
    const still = await pool.query<{ key: string }>(`SELECT key FROM ops_alerts WHERE resolved_at IS NULL`);
    assert.deepEqual(still.rows, []);
  });

  it("pic d'erreurs serveur : alerte ; messages nettoyés", async () => {
    await pool.query(`SELECT 1`); // le pool global existe (comme dans l'application)
    for (let i = 0; i < 20; i++) await recordAppError({ message: `Erreur jeton Bearer abc${i} pour a@b.co`, route: "/x/[id]", method: "GET" });
    const r = await runWatchdog(healthy);
    assert.ok(r.opened >= 1);
    const a = await pool.query(`SELECT 1 FROM ops_alerts WHERE key = 'app_errors_spike' AND resolved_at IS NULL`);
    assert.equal(a.rowCount, 1);
    const msgs = await pool.query<{ message: string }>(`SELECT message FROM ops_app_errors`);
    assert.ok(msgs.rows.every((m) => !m.message.includes("abc") && !m.message.includes("a@b.co")));
  });

  it("vue d'administration : alertes, tâches et mesures", async () => {
    const o = await getOpsOverview();
    assert.ok(o.openAlerts.some((a) => a.key === "app_errors_spike"));
    assert.equal(o.crons.find((c) => c.job === "search-alerts")?.lastOk, true);
    assert.equal(o.host?.diskUsedPct, 42);
    assert.equal(o.errors24h, 20);
    assert.equal(o.notificationsConfigured, false);
  });

  it("deux surveillances simultanées : une seule travaille", async () => {
    const [a, b] = await Promise.all([runWatchdog({}), runWatchdog({})]);
    assert.equal([a, b].filter((r) => r.skipped === "busy").length <= 1, true);
  });

  it("purge : une tâche mensuelle garde sa dernière exécution et sa dernière réussite, et passe en retard", async () => {
    await reset();
    const day = 86_400_000;
    const ins = (ok: boolean, ageDays: number) =>
      pool.query(
        `INSERT INTO ops_cron_runs (job, started_at, finished_at, ok) VALUES ('roommate-rent', $1, $1, $2)`,
        [new Date(Date.now() - ageDays * day), ok],
      );
    await ins(true, 70); // ancienne réussite : purgée
    await ins(true, 40); // dernière réussite : gardée
    await ins(false, 35); // dernière exécution : gardée
    await runWatchdog(healthy);
    const kept = await pool.query<{ ok: boolean }>(`SELECT ok FROM ops_cron_runs WHERE job = 'roommate-rent' ORDER BY started_at`);
    assert.deepEqual(kept.rows.map((r) => r.ok), [true, false]);
    const keys = await pool.query<{ key: string }>(`SELECT key FROM ops_alerts WHERE resolved_at IS NULL AND key LIKE '%roommate-rent'`);
    assert.deepEqual(keys.rows.map((r) => r.key).sort(), ["cron_failed:roommate-rent", "cron_late:roommate-rent"]);
  });

  it("alerte instable : rouverte en moins de 24 h, pas de nouvel e-mail ; aggravation : nouvelle notification", async () => {
    await reset();
    await runWatchdog({ ...healthy, disk_used_pct: 85 });
    await pool.query(`UPDATE ops_alerts SET notified_at = now() - INTERVAL '1 hour' WHERE key = 'disk_high'`);
    await runWatchdog(healthy); // résolue
    await runWatchdog({ ...healthy, disk_used_pct: 86 }); // rouverte
    const reopened = await pool.query<{ notified: boolean; n: number }>(
      `SELECT bool_and(notified_at IS NOT NULL) AS notified, count(*)::int AS n FROM ops_alerts WHERE key = 'disk_high'`,
    );
    assert.equal(reopened.rows[0].n, 2, "une ligne résolue, une ouverte");
    assert.equal(reopened.rows[0].notified, true, "la nouvelle hérite de la notification récente");

    await runWatchdog({ ...healthy, disk_used_pct: 95 }); // attention → critique
    const worse = await pool.query<{ severity: string; notified_at: Date | null }>(
      `SELECT severity, notified_at FROM ops_alerts WHERE key = 'disk_high' AND resolved_at IS NULL`,
    );
    assert.equal(worse.rows[0].severity, "critical");
    assert.equal(worse.rows[0].notified_at, null, "aggravation : à notifier de nouveau");

    // Rouverte directement en critique après une alerte « attention » notifiée : pas d'héritage.
    await pool.query(`UPDATE ops_alerts SET notified_at = now(), severity = 'warning' WHERE key = 'disk_high' AND resolved_at IS NULL`);
    await runWatchdog(healthy);
    await runWatchdog({ ...healthy, disk_used_pct: 95 });
    const crit = await pool.query<{ notified_at: Date | null }>(
      `SELECT notified_at FROM ops_alerts WHERE key = 'disk_high' AND resolved_at IS NULL`,
    );
    assert.equal(crit.rows[0].notified_at, null);
  });

  it("gravité qui oscille : une alerte critique ouverte ne redescend pas et n'est pas re-notifiée", async () => {
    await reset();
    await runWatchdog({ ...healthy, disk_used_pct: 95 });
    await pool.query(`UPDATE ops_alerts SET notified_at = now() WHERE key = 'disk_high'`);
    await runWatchdog({ ...healthy, disk_used_pct: 89 }); // repasse sous le seuil critique
    await runWatchdog({ ...healthy, disk_used_pct: 91 }); // et au-dessus
    const r = await pool.query<{ severity: string; notified: boolean; n: number }>(
      `SELECT max(severity) AS severity, bool_and(notified_at IS NOT NULL) AS notified, count(*)::int AS n
         FROM ops_alerts WHERE key = 'disk_high'`,
    );
    assert.deepEqual(r.rows[0], { severity: "critical", notified: true, n: 1 });
  });
});
