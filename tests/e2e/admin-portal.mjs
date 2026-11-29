// Portail administrateur caché + double authentification obligatoire.
// Lancement : set -a; . ./.env.local; set +a; E2E_BASE_URL=http://localhost:3007 node tests/e2e/admin-portal.mjs
// Base LOCALE uniquement : les rôles des comptes de test sont modifiés le temps
// du test puis restaurés.
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { chromium } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3007";
const E = process.env;
const PORTAL = E.ADMIN_PORTAL_PATH;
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

const ownerEmail = E.E2E_OWNER_EMAIL;
const tenantEmail = E.E2E_TENANT_EMAIL;
const ownerRole = sql(`select role from users where email='${ownerEmail}'`);
const tenantRole = sql(`select role from users where email='${tenantEmail}'`);

try {
  // Anonyme
  let r = await fetch(`${BASE}/admin-login`, { redirect: "manual" });
  check("ancienne adresse /admin-login → 404", r.status === 404, String(r.status));
  r = await fetch(`${BASE}${PORTAL}`, { redirect: "manual" });
  const portalHtml = await r.text();
  check("portail secret → page de connexion", r.status === 200 && portalHtml.includes("Centre de contrôle"), String(r.status));
  r = await fetch(`${BASE}/admin`, { redirect: "manual" });
  check("/admin anonyme → 404 (pas de redirection)", r.status === 404, String(r.status));
  r = await fetch(`${BASE}/admin/properties`, { redirect: "manual" });
  check("/admin/properties anonyme → 404", r.status === 404, String(r.status));

  const browser = await chromium.launch({ channel: "msedge" });
  const login = async (email, password, secret, url = `${BASE}/login`) => {
    const page = await (await browser.newContext()).newPage();
    page.setDefaultTimeout(60_000);
    await page.goto(url, { waitUntil: "networkidle" });
    const consent = page.getByRole("button", { name: /Essentiels uniquement/ });
    if (await consent.isVisible().catch(() => false)) await consent.click();
    await page.fill('input[type="email"]', email);
    await page.fill('input[type="password"]', password);
    await page.click('button[type="submit"]');
    if (secret) {
      const mfa = page.locator("#mfa-code, #admin-mfa");
      await mfa.first().waitFor();
      await mfa.first().fill(totp(secret));
      await page.click('button[type="submit"]');
    }
    // Attendre la fin réelle de la connexion (redirection hors de la page de
    // connexion), sinon la page suivante part sans session.
    const startPath = new URL(url).pathname;
    await page.waitForURL((u) => u.pathname !== startPath, { timeout: 60_000 }).catch(() => {});
    await page.waitForLoadState("networkidle");
    return page;
  };

  // Propriétaire non admin, connecté : /admin → 404.
  let p = await login(ownerEmail, E.E2E_OWNER_PASSWORD, E.E2E_OWNER_TOTP_SECRET);
  let resp = await p.goto(`${BASE}/admin`);
  check("propriétaire connecté, /admin → 404", resp?.status() === 404, String(resp?.status()));

  // Portail : un compte non admin reçoit le message générique.
  const q = await (await browser.newContext()).newPage();
  await q.goto(`${BASE}${PORTAL}`, { waitUntil: "networkidle" });
  await q.fill('input[type="email"]', tenantEmail);
  await q.fill('input[type="password"]', E.E2E_TENANT_PASSWORD);
  await q.click('button[type="submit"]');
  const generic = await q
    .getByText("Email ou mot de passe incorrect.")
    .waitFor({ timeout: 30_000 })
    .then(() => true)
    .catch(() => false);
  const qc = await q.content();
  check("portail, compte non admin → message générique (identique à un mauvais mot de passe)", generic && !qc.includes("Accès réservé aux administrateurs.") && q.url().includes(PORTAL));

  // Administrateur SANS double authentification (locataire passé ADMIN en local) :
  // la double authentification est recommandée, pas imposée (décision du 29/11).
  sql(`update users set role='ADMIN' where email='${tenantEmail}'`);
  await new Promise((res) => setTimeout(res, 65_000)); // cache de rôle du proxy
  p = await login(tenantEmail, E.E2E_TENANT_PASSWORD, null, `${BASE}${PORTAL}`);
  resp = await p.goto(`${BASE}/admin`, { waitUntil: "networkidle" });
  check("admin sans 2FA → /admin accessible", resp?.status() === 200 && p.url().endsWith("/admin"), `${resp?.status()} ${p.url()}`);

  // Administrateur AVEC double authentification (propriétaire passé ADMIN en local).
  sql(`update users set role='ADMIN' where email='${ownerEmail}'`);
  // Le proxy garde le rôle en mémoire 60 s (le propriétaire y est encore « OWNER »).
  await new Promise((res) => setTimeout(res, 65_000));
  p = await login(ownerEmail, E.E2E_OWNER_PASSWORD, E.E2E_OWNER_TOTP_SECRET, `${BASE}${PORTAL}`);
  resp = await p.goto(`${BASE}/admin`, { waitUntil: "networkidle" });
  check("admin avec 2FA, par le portail → /admin accessible", resp?.status() === 200 && p.url().endsWith("/admin"), `${resp?.status()} ${p.url()}`);

  await browser.close();
} catch (err) {
  check("exécution", false, err instanceof Error ? err.message.split("\n")[0] : String(err));
} finally {
  sql(`update users set role='${ownerRole}' where email='${ownerEmail}'`);
  sql(`update users set role='${tenantRole}' where email='${tenantEmail}'`);
}
const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} contrôles réussis`);
process.exit(ok === results.length ? 0 : 1);
