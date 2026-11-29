// Parcours propriétaire (serveur local + base locale Docker `kaza-pg`) :
//  - une annonce jamais validée ne peut pas être remise en ligne par son
//    propriétaire : « Republier » l'envoie en modération ;
//  - « Confirmer la disponibilité » remet la date de confirmation à jour.
//
//   set -a; . ./.env.local; set +a; node tests/e2e/owner-moderation.mjs
//
// Crée deux annonces de test pour le compte E2E, puis les supprime.
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";

import { chromium } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3001";
const { E2E_OWNER_EMAIL: email, E2E_OWNER_PASSWORD: password, E2E_OWNER_TOTP_SECRET: totpSecret } = process.env;
if (!email || !password) {
  console.error("Variables E2E_OWNER_EMAIL / E2E_OWNER_PASSWORD manquantes.");
  process.exit(1);
}

const sql = (q) =>
  execFileSync("docker", ["exec", "kaza-pg", "psql", "-U", "postgres", "-d", "kaza", "-tAc", q], { encoding: "utf8" }).trim();

function totp(secret) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of secret.replace(/=+$/, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000 / 30)));
  const h = createHmac("sha1", key).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return ((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK " : "KO "} ${name}${detail ? ` — ${detail}` : ""}`);
};

const TAG = `TEST-MOD-${Date.now()}`;
const owner = sql(`select id from users where email = '${email.replace(/'/g, "''")}'`);
const insert = (suffix, status, approved, days) =>
  sql(
    `insert into properties (owner_id, title, price, property_type, status, approved_at, availability_confirmed_at)
     values ('${owner}', '${TAG} ${suffix}', 90000, 'APARTMENT', '${status}', ${approved ? "now()" : "null"}, now() - interval '${days} days')
     returning id`,
  ).split("\n")[0];
const neverApproved = insert("jamais validee", "UNAVAILABLE", false, 1);
const online = insert("en ligne", "AVAILABLE", true, 20);

const browser = await chromium.launch({ channel: process.env.E2E_BROWSER ?? "msedge" });
const page = await (await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } })).newPage();
page.setDefaultTimeout(60_000);

async function dismissPopups() {
  for (const name of [/Essentiels uniquement/, /Plus tard/]) {
    const b = page.getByRole("button", { name });
    if (await b.isVisible().catch(() => false)) await b.click();
  }
}

async function openMenu(title) {
  await dismissPopups();
  // Plus petit bloc qui contient à la fois le titre et le bouton du menu.
  const card = page
    .getByText(title, { exact: true })
    .first()
    .locator(`xpath=ancestor::*[.//button[@aria-label="Actions sur l'annonce"]][1]`);
  await card.getByRole("button", { name: "Actions sur l'annonce" }).click();
}

try {
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  const essentials = page.getByRole("button", { name: /Essentiels uniquement/ });
  if (await essentials.isVisible().catch(() => false)) await essentials.click();
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click('button[type="submit"]');
  const mfa = page.locator("#mfa-code");
  await Promise.race([mfa.waitFor({ state: "visible" }), page.waitForURL(/\/(dashboard|owner)/)]).catch(() => {});
  if (await mfa.isVisible().catch(() => false)) {
    await mfa.fill(totp(totpSecret ?? ""));
    await page.click('button[type="submit"]');
  }
  await page.waitForURL(/\/(dashboard|owner)/, { timeout: 90_000 });

  await page.goto(`${BASE}/owner/properties`, { waitUntil: "networkidle" });
  const later = page.getByRole("button", { name: /Plus tard/ });
  if (await later.isVisible().catch(() => false)) await later.click();

  // 1. Republier une annonce jamais validée → modération ------------------------
  await openMenu(`${TAG} jamais validee`);
  await page.getByRole("menuitem", { name: /Republier/ }).click();
  await page.getByText(/envoyée à la modération/).waitFor({ timeout: 20_000 });
  const s1 = sql(`select status from properties where id = '${neverApproved}'`);
  check("« Republier » une annonce jamais validée l'envoie en modération", s1 === "PENDING_REVIEW", `statut = ${s1}`);

  // 2. Confirmer la disponibilité ----------------------------------------------
  await page.goto(`${BASE}/owner/properties`, { waitUntil: "networkidle" });
  await openMenu(`${TAG} en ligne`);
  await page.getByRole("menuitem", { name: /Confirmer la disponibilité/ }).click();
  await page.getByText(/Disponibilité confirmée/).first().waitFor({ timeout: 20_000 });
  const fresh = sql(`select (availability_confirmed_at > now() - interval '2 minutes')::text from properties where id = '${online}'`);
  check("« Confirmer la disponibilité » met la date à jour", fresh === "true");

  // 3. Mettre hors marché puis republier une annonce validée → en ligne ----------
  await page.goto(`${BASE}/owner/properties`, { waitUntil: "networkidle" });
  await openMenu(`${TAG} en ligne`);
  await page.getByRole("menuitem", { name: /Mettre hors marché/ }).click();
  await page.getByText(/Mise hors marché effectué/).waitFor({ timeout: 20_000 });
  await page.goto(`${BASE}/owner/properties`, { waitUntil: "networkidle" });
  await openMenu(`${TAG} en ligne`);
  await page.getByRole("menuitem", { name: /Republier/ }).click();
  await page.getByText(/Republication effectué/).waitFor({ timeout: 20_000 });
  const s3 = sql(`select status from properties where id = '${online}'`);
  check("une annonce déjà validée se remet en ligne directement", s3 === "AVAILABLE", `statut = ${s3}`);
  const hist = sql(`select count(*) from property_history where property_id = '${online}' and field = 'status'`);
  check("les changements de statut sont tracés dans l'historique", hist === "2", `${hist} lignes`);
} catch (err) {
  check("exécution", false, err instanceof Error ? err.message.split("\n")[0] : String(err));
  await page.screenshot({ path: process.env.E2E_SCREENSHOT ?? "tests/e2e/owner-moderation.png" }).catch(() => {});
} finally {
  await browser.close();
  sql(`delete from properties where title like '${TAG}%'`);
}
process.exit(results.every(Boolean) ? 0 : 1);
