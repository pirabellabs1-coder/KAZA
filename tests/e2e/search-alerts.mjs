// Lot 2, C2 — alertes de recherche, de bout en bout (serveur local + base locale).
//
//   set -a; . ./.env.local; set +a; E2E_BASE_URL=http://localhost:3007 node tests/e2e/search-alerts.mjs
//
// Locataire de test (E2E_TENANT_*). Crée une alerte depuis /search, vérifie
// l'absence de doublon, la relance depuis « Mes recherches », la préférence
// dans les paramètres et la désinscription (page + un clic). Tout est restauré.
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";

import { chromium } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3007";
const E = process.env;
const sql = (q) =>
  execFileSync("docker", ["exec", "kaza-pg", "psql", "-U", "postgres", "-d", "kaza", "-tAc", q], { encoding: "utf8" }).trim();
const esc = (v) => String(v).replace(/'/g, "''");

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK " : "KO "} ${name}${detail ? ` — ${detail}` : ""}`);
};

const tenantId = sql(`select id from users where email='${esc(E.E2E_TENANT_EMAIL)}'`);
const prefsBefore = sql(`select coalesce(notification_prefs,'{}'::jsonb)::text from users where id='${tenantId}'`);
const token = (u) =>
  createHmac("sha256", E.ALERTS_UNSUBSCRIBE_SECRET).update(`alerts-unsubscribe:${u.toLowerCase()}`).digest("base64url");
const alertsCount = () =>
  Number(sql(`select count(*) from saved_searches where user_id='${tenantId}' and criteria->>'city'='cotonou' and criteria->>'bedrooms'='2'`));

const browser = await chromium.launch({ channel: "msedge" });
try {
  if (!E.ALERTS_UNSUBSCRIBE_SECRET) throw new Error("ALERTS_UNSUBSCRIBE_SECRET absent de .env.local");
  sql(`delete from saved_searches where user_id='${tenantId}' and criteria->>'city'='cotonou' and criteria->>'bedrooms'='2'`);

  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(90_000);
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  const consent = page.getByRole("button", { name: /Essentiels uniquement/ });
  if (await consent.isVisible().catch(() => false)) await consent.click();
  await page.fill("#email", E.E2E_TENANT_EMAIL);
  await page.fill("#password", E.E2E_TENANT_PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForURL(/\/(dashboard|owner|tenant)/);

  // 1. Alerte créée depuis la recherche, puis second clic : aucun doublon.
  const searchUrl = `${BASE}/search?country=BJ&city=cotonou&type=HOUSE&type=APARTMENT&bedrooms=2&sort=price-asc`;
  await page.goto(searchUrl, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Alerte", exact: true }).click();
  const toast = await page
    .getByText("Alerte créée : vous recevrez un récapitulatif quotidien")
    .waitFor()
    .then(() => true)
    .catch(() => false);
  check("alerte créée, message exact", toast);
  check("une ligne enregistrée", alertsCount() === 1, String(alertsCount()));
  const row = sql(
    `select is_alert, criteria_hash is not null, criteria::text from saved_searches where user_id='${tenantId}' and criteria->>'bedrooms'='2'`,
  );
  check("alerte active, empreinte posée, sans le tri", row.startsWith("t|t|") && !row.includes("sort"), row);

  await page.goto(searchUrl.replace("type=HOUSE&type=APARTMENT", "type=APARTMENT&type=HOUSE"), { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Sauvegarder" }).click();
  await page.getByText("Recherche sauvegardée").first().waitFor().catch(() => {});
  await page.waitForTimeout(1500);
  check("mêmes critères dans un autre ordre : toujours une seule ligne, toujours alerte", alertsCount() === 1 && sql(`select bool_and(is_alert) from saved_searches where user_id='${tenantId}' and criteria->>'bedrooms'='2'`) === "t");

  // 2. Relance depuis « Mes recherches ».
  await page.goto(`${BASE}/tenant/saved`, { waitUntil: "networkidle" });
  const relaunch = page.getByRole("link", { name: "Relancer" }).first();
  const href = (await relaunch.getAttribute("href")) ?? "";
  check("relance : critères conservés", /city=cotonou/.test(href) && /bedrooms=2/.test(href) && /type=APARTMENT/.test(href) && /type=HOUSE/.test(href), href);
  check("libellé « Alerte quotidienne »", await page.getByText("Alerte quotidienne").first().isVisible());

  // 3. Préférence dans les paramètres.
  await page.goto(`${BASE}/settings/notifications`, { waitUntil: "networkidle" });
  check("préférence « Alertes de recherche » présente", await page.getByText("Alertes de recherche").first().isVisible());

  // 4. Désinscription : lien invalide, puis confirmation explicite.
  const anon = await (await browser.newContext()).newPage();
  anon.setDefaultTimeout(90_000);
  await anon.goto(`${BASE}/alertes/desinscription?u=${tenantId}&t=faux`, { waitUntil: "networkidle" });
  check("lien invalide refusé", await anon.getByText("n'est pas valide").isVisible());
  await anon.goto(`${BASE}/alertes/desinscription?u=${tenantId}&t=${token(tenantId)}`, { waitUntil: "networkidle" });
  const prefsUntouched = sql(`select coalesce(notification_prefs->'alerts'->>'email','absent') from users where id='${tenantId}'`);
  check("ouvrir le lien ne désinscrit pas", prefsUntouched !== "false", prefsUntouched);
  await anon.getByRole("button", { name: "Confirmer la désinscription" }).click();
  await anon.getByText("Vous ne recevrez plus d'alertes de recherche par e-mail").waitFor();
  check(
    "désinscription confirmée, limitée aux e-mails d'alerte",
    sql(`select (notification_prefs->'alerts'->>'email') || '|' || coalesce(notification_prefs->'alerts'->>'push','?') from users where id='${tenantId}'`) === "false|true",
  );

  // 4 bis. Désactiver puis réactiver l'alerte depuis « Mes recherches ».
  await page.goto(`${BASE}/tenant/saved`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Désactiver l'alerte" }).first().click();
  await page.getByText("Alerte désactivée").first().waitFor();
  const off = sql(`select is_alert from saved_searches where user_id='${tenantId}' and criteria->>'bedrooms'='2'`);
  await page.getByRole("button", { name: "Activer l'alerte" }).first().click();
  await page.getByText("Alerte activée").first().waitFor();
  const on = sql(`select is_alert from saved_searches where user_id='${tenantId}' and criteria->>'bedrooms'='2'`);
  check("désactiver puis réactiver l'alerte", off === "f" && on === "t", `${off} → ${on}`);

  // 5. Un clic (RFC 8058) : POST seulement ; GET renvoie vers la page.
  sql(`update users set notification_prefs = '${esc(prefsBefore)}'::jsonb where id='${tenantId}'`);
  const one = `${BASE}/api/alerts/unsubscribe?u=${tenantId}&t=${token(tenantId)}`;
  let r = await fetch(one, { redirect: "manual" });
  const loc = r.headers.get("location") ?? "";
  check("GET un clic : redirection vers l'origine publique", /\/alertes\/desinscription\?u=/.test(loc) && !/0\.0\.0\.0|:3000/.test(loc), loc);
  check("GET un clic → page de confirmation (303), sans effet", r.status === 303 && sql(`select coalesce(notification_prefs->'alerts'->>'email','absent') from users where id='${tenantId}'`) !== "false", String(r.status));
  r = await fetch(`${BASE}/api/alerts/unsubscribe?u=${tenantId}&t=faux`, { method: "POST" });
  check("POST jeton invalide → 400", r.status === 400, String(r.status));
  r = await fetch(one, { method: "POST" });
  check("POST un clic → désinscrit", r.status === 200 && sql(`select notification_prefs->'alerts'->>'email' from users where id='${tenantId}'`) === "false", String(r.status));
} catch (err) {
  check("exécution", false, err instanceof Error ? err.message.split("\n")[0] : String(err));
} finally {
  await browser.close();
  sql(`delete from saved_searches where user_id='${tenantId}' and criteria->>'city'='cotonou' and criteria->>'bedrooms'='2'`);
  sql(`update users set notification_prefs = '${esc(prefsBefore)}'::jsonb where id='${tenantId}'`);
}
const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} contrôles réussis`);
process.exit(ok === results.length ? 0 : 1);
