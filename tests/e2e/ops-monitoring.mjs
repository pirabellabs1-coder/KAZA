// Observabilité — console « Monitoring », route de surveillance, accès.
// Base LOCALE uniquement : le propriétaire de test (E2E_OWNER_*) est promu ADMIN
// le temps du test puis remis à son rôle.
//   set -a; . ./.env.local; set +a; MSYS2_ENV_CONV_EXCL="ADMIN_PORTAL_PATH" E2E_BASE_URL=http://localhost:3007 node tests/e2e/ops-monitoring.mjs
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";

import { chromium } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3007";
const E = process.env;
const sql = (q) =>
  execFileSync("docker", ["exec", "kaza-pg", "psql", "-U", "postgres", "-d", "kaza", "-tAc", q], { encoding: "utf8" }).trim();
function totp(secret) {
  const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of secret.replace(/=+$/, "").toUpperCase()) bits += a.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const ct = Buffer.alloc(8);
  ct.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac("sha1", key).update(ct).digest();
  const o = h[h.length - 1] & 15;
  return ((h.readUInt32BE(o) & 0x7fffffff) % 1e6).toString().padStart(6, "0");
}
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK " : "KO "} ${name}${detail ? ` — ${detail}` : ""}`);
};

const adminEmail = E.E2E_OWNER_EMAIL;
const adminId = sql(`select id from users where email='${adminEmail.replace(/'/g, "''")}'`);
const roleBefore = sql(`select role from users where id='${adminId}'`);
const reset = () => sql(`truncate ops_cron_runs, ops_host_metrics, ops_app_errors, ops_alerts`);

const browser = await chromium.launch({ channel: "msedge" });
try {
  reset();
  // Route de surveillance : jamais sans jeton ; avec jeton, mesures enregistrées et alertes évaluées.
  const anon = await fetch(`${BASE}/api/cron/ops-watchdog`, { method: "POST", body: "{}" });
  check("surveillance : 401 sans jeton", anon.status === 401, String(anon.status));
  const body = JSON.stringify({
    disk_used_pct: 91, mem_available_mb: 350, swap_used_mb: 800, load1: 0.4, app_healthy: true, proxy_running: true,
    backup_last_at: new Date(Date.now() - 3_600_000).toISOString(), restore_test_at: new Date(Date.now() - 86_400_000).toISOString(), restore_test_ok: true,
  });
  const auth = await fetch(`${BASE}/api/cron/ops-watchdog`, {
    method: "POST",
    headers: { authorization: `Bearer ${E.CRON_SECRET}`, "content-type": "application/json" },
    body,
  });
  const res = await auth.json();
  check("surveillance : mesures reçues, alerte disque ouverte", auth.status === 200 && res.opened >= 1, JSON.stringify(res));
  check("suivi de la surveillance elle-même", sql(`select count(*) from ops_cron_runs where job='ops-watchdog' and ok`) === "1");
  sql(`insert into ops_cron_runs (job, started_at, finished_at, ok, duration_ms, error)
       values ('search-alerts', now() - interval '3 hours', now() - interval '3 hours', false, 1200, 'Échec de test E2E')`);

  sql(`update users set role='ADMIN' where id='${adminId}'`);
  await new Promise((r) => setTimeout(r, 65_000)); // cache de rôle du proxy

  const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
  page.setDefaultTimeout(90_000);
  await page.goto(`${BASE}${E.ADMIN_PORTAL_PATH || "/admin-login"}`, { waitUntil: "networkidle" });
  const consent = page.getByRole("button", { name: /Essentiels uniquement/ });
  if (await consent.isVisible().catch(() => false)) await consent.click();
  await page.fill('input[type="email"]', adminEmail);
  await page.fill('input[type="password"]', E.E2E_OWNER_PASSWORD);
  await page.click('button[type="submit"]');
  const mfa = page.locator("#mfa-code, #admin-mfa");
  await mfa.first().waitFor();
  await mfa.first().fill(totp(E.E2E_OWNER_TOTP_SECRET));
  await page.click('button[type="submit"]');
  await page.waitForURL((u) => u.pathname.startsWith("/admin"));

  await page.goto(`${BASE}/admin/monitoring`, { waitUntil: "networkidle" });
  check("page Monitoring : alertes affichées", await page.getByText("Disque du serveur rempli à 91 %").isVisible());
  check("notification non configurée signalée", await page.getByText(/Notification par e-mail non configurée/).isVisible());
  check("tâches planifiées : échec et motif affichés", await page.getByText("Échec de test E2E").isVisible());
  check("serveur : mesures affichées", (await page.getByText("91 %").count()) > 0 && (await page.getByText("350 Mo").isVisible()));
  check("sauvegardes : bloc présent", await page.getByText("Dernier test de restauration").isVisible());
  check("anciens liens Vercel/Supabase retirés", (await page.locator('a[href*="vercel.com"], a[href*="supabase.com"]').count()) === 0);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload({ waitUntil: "networkidle" });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("mobile 375 px : pas de débordement de la page", overflow <= 1, String(overflow));

  // Un compte non administrateur n'y accède pas.
  sql(`update users set role='${roleBefore}' where id='${adminId}'`);
  const tenant = await (await browser.newContext()).newPage();
  await tenant.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  const c2 = tenant.getByRole("button", { name: /Essentiels uniquement/ });
  if (await c2.isVisible().catch(() => false)) await c2.click();
  await tenant.fill("#email", E.E2E_TENANT_EMAIL);
  await tenant.fill("#password", E.E2E_TENANT_PASSWORD);
  await tenant.click('button[type="submit"]');
  await tenant.waitForURL(/\/(dashboard|tenant)/);
  await tenant.goto(`${BASE}/admin/monitoring`, { waitUntil: "networkidle" });
  check("locataire : Monitoring inaccessible", (await tenant.getByText("Alertes d'exploitation").count()) === 0, tenant.url());
} catch (err) {
  check("exécution", false, err instanceof Error ? err.message.split("\n")[0] : String(err));
} finally {
  await browser.close();
  sql(`update users set role='${roleBefore}' where id='${adminId}'`);
  reset();
}
const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} contrôles réussis`);
process.exit(ok === results.length ? 0 : 1);
