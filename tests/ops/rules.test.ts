// Observabilité — règles d'alerte (fonctions pures).
// Lancement : npx tsx --test tests/ops/rules.test.ts
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { evaluateAlerts, scrubMessage, shouldNotify, type CronState } from "../../src/lib/ops/rules";
import { CRON_JOBS } from "../../src/lib/ops/schedule";

const now = new Date("2026-12-10T12:00:00Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000);
const healthyHost = {
  recordedAt: ago(2),
  diskUsedPct: 42,
  memAvailableMb: 400,
  swapUsedMb: 900,
  appHealthy: true,
  proxyRunning: true,
  backupLastAt: ago(600),
  restoreTestAt: ago(3 * 24 * 60),
  restoreTestOk: true,
};
const allFresh: CronState[] = CRON_JOBS.map((j) => ({ job: j.job, lastStartedAt: ago(1), lastOk: true, lastError: null, lastSuccessAt: ago(1) }));
const keys = (a: { key: string }[]) => a.map((x) => x.key).sort();

describe("evaluateAlerts", () => {
  it("tout va bien : aucune alerte", () => {
    assert.deepEqual(evaluateAlerts({ now, host: healthyHost, crons: allFresh, errors15m: 0, trackingSince: ago(60 * 24 * 40) }), []);
  });

  it("serveur : disque, mémoire, conteneur, proxy, sauvegarde, restauration", () => {
    const a = evaluateAlerts({
      now,
      host: { ...healthyHost, diskUsedPct: 93, memAvailableMb: 80, swapUsedMb: 1900, appHealthy: false, proxyRunning: false, backupLastAt: ago(27 * 60), restoreTestOk: false },
      crons: allFresh,
      errors15m: 0,
      trackingSince: ago(10),
    });
    assert.deepEqual(keys(a), ["app_unhealthy", "backup_missing", "disk_high", "memory_low", "proxy_down", "restore_test_failed"]);
    assert.equal(a.find((x) => x.key === "disk_high")?.severity, "critical");
    assert.equal(a.find((x) => x.key === "memory_low")?.severity, "critical");
  });

  it("seuils : 80 % de disque = attention ; mémoire basse seule = attention", () => {
    const a = evaluateAlerts({ now, host: { ...healthyHost, diskUsedPct: 80, memAvailableMb: 100 }, crons: allFresh, errors15m: 0, trackingSince: ago(10) });
    assert.equal(a.find((x) => x.key === "disk_high")?.severity, "warning");
    assert.equal(a.find((x) => x.key === "memory_low")?.severity, "warning");
  });

  it("sonde muette ou absente : alerte, sans fausses alertes serveur", () => {
    assert.deepEqual(keys(evaluateAlerts({ now, host: null, crons: allFresh, errors15m: 0, trackingSince: ago(10) })), ["host_metrics_missing"]);
    assert.deepEqual(
      keys(evaluateAlerts({ now, host: { ...healthyHost, recordedAt: ago(16), diskUsedPct: 99 }, crons: allFresh, errors15m: 0, trackingSince: ago(10) })),
      ["host_metrics_missing"],
    );
  });

  it("aucun test de restauration depuis 8 jours : attention", () => {
    const a = evaluateAlerts({ now, host: { ...healthyHost, restoreTestAt: ago(9 * 24 * 60), restoreTestOk: true }, crons: allFresh, errors15m: 0, trackingSince: ago(10) });
    assert.deepEqual(keys(a), ["restore_test_missing"]);
  });

  it("jamais de test de restauration : rien avant 8 jours de suivi, puis attention", () => {
    const never = { ...healthyHost, restoreTestAt: null, restoreTestOk: null };
    assert.deepEqual(keys(evaluateAlerts({ now, host: never, crons: allFresh, errors15m: 0, trackingSince: ago(60) })), []);
    assert.deepEqual(
      keys(evaluateAlerts({ now, host: never, crons: allFresh, errors15m: 0, trackingSince: ago(9 * 24 * 60) })),
      ["restore_test_missing"],
    );
  });

  it("tâches : échec, retard, et pas de retard avant le début du suivi", () => {
    const crons = allFresh.map((c) =>
      c.job === "search-alerts"
        ? { ...c, lastOk: false, lastError: "boom" }
        : c.job === "listing-enrich"
          ? { ...c, lastSuccessAt: ago(51) }
          : c,
    );
    assert.deepEqual(keys(evaluateAlerts({ now, host: healthyHost, crons, errors15m: 0, trackingSince: ago(60 * 24 * 40) })), [
      "cron_failed:search-alerts",
      "cron_late:listing-enrich",
    ]);
    // Suivi commencé il y a 10 min : une tâche quotidienne jamais lancée n'est pas en retard.
    const onlyWatchdog: CronState[] = [{ job: "ops-watchdog", lastStartedAt: ago(1), lastOk: true, lastError: null, lastSuccessAt: ago(1) }];
    assert.deepEqual(keys(evaluateAlerts({ now, host: healthyHost, crons: onlyWatchdog, errors15m: 0, trackingSince: ago(10) })), []);
    // Après 51 min de suivi, l'analyse (toutes les 15 min) jamais lancée est en retard.
    assert.deepEqual(keys(evaluateAlerts({ now, host: healthyHost, crons: onlyWatchdog, errors15m: 0, trackingSince: ago(51) })), ["cron_late:listing-enrich"]);
  });

  it("erreurs serveur : 20 en 15 min = attention, 100 = critique", () => {
    assert.equal(evaluateAlerts({ now, host: healthyHost, crons: allFresh, errors15m: 19, trackingSince: ago(10) }).length, 0);
    assert.equal(evaluateAlerts({ now, host: healthyHost, crons: allFresh, errors15m: 20, trackingSince: ago(10) })[0].severity, "warning");
    assert.equal(evaluateAlerts({ now, host: healthyHost, crons: allFresh, errors15m: 100, trackingSince: ago(10) })[0].severity, "critical");
  });
});

describe("shouldNotify", () => {
  it("première fois, puis rappel après 24 h seulement", () => {
    assert.equal(shouldNotify({ notifiedAt: null }, now), true);
    assert.equal(shouldNotify({ notifiedAt: ago(23 * 60) }, now), false);
    assert.equal(shouldNotify({ notifiedAt: ago(24 * 60) }, now), true);
  });
});

describe("scrubMessage", () => {
  it("masque jetons, mots de passe d'URL, JWT, e-mails ; tronque", () => {
    const m = scrubMessage(
      "Bearer abc.def-123 postgres://kaza:S3cr3t@db:5432/x eyJhbGciOi.eyJzdWIiOi.sig token=xyz password: hunter2 jean@exemple.bj",
    );
    for (const secret of ["abc.def-123", "S3cr3t", "eyJhbGciOi", "xyz", "hunter2", "jean@exemple.bj"]) assert.ok(!m.includes(secret), secret);
    assert.equal(scrubMessage("x".repeat(1000)).length, 300);
  });

  it("masque aussi Basic, URL générique, clés AWS et de paiement, téléphones ; garde le reste lisible", () => {
    const m = scrubMessage(
      "Basic dXNlcjpwYXNz redis://default:R3d1s@cache:6379 AKIAABCDEFGHIJKLMNOP sk_live_abc123 +229 97 12 34 56 tel 22997123456 code 404 sur /api/x",
    );
    for (const secret of ["dXNlcjpwYXNz", "R3d1s", "AKIAABCDEFGHIJKLMNOP", "sk_live_abc123", "97 12 34 56", "22997123456"]) {
      assert.ok(!m.includes(secret), secret);
    }
    assert.ok(m.includes("code 404 sur /api/x"), m);
    assert.ok(m.includes("redis://default:***@cache"), m);
    const at = scrubMessage("postgres://u:p@ss@host/db");
    assert.equal(at, "postgres://u:***@host/db");
  });
});
