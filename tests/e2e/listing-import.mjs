// Lot 2, C5 — import CSV d'annonces, de bout en bout (serveur local + base locale).
//
//   set -a; . ./.env.local; set +a; E2E_BASE_URL=http://localhost:3007 node tests/e2e/listing-import.mjs
//
// Propriétaire de test (E2E_OWNER_*, plan gratuit : 3 annonces). Vérifie :
// bouton « Importer », prévisualisation sans création, création en attente de
// modération, réimport sans doublon, quota, accès refusé à un locataire, mobile.
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";

import { chromium } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3007";
const E = process.env;
const sql = (q) =>
  execFileSync("docker", ["exec", "kaza-pg", "psql", "-U", "postgres", "-d", "kaza", "-tAc", q], { encoding: "utf8" }).trim();
const esc = (v) => String(v).replace(/'/g, "''");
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

const TAG = "TESTC5E2E";
const ownerId = sql(`select id from users where email='${esc(E.E2E_OWNER_EMAIL)}'`);
const HEAD = "reference_externe;titre;description;offre;type;prix;pays;ville;quartier;adresse;chambres;salles_de_bain;surface_m2;equipements;latitude;longitude";
const row = (ref) =>
  `${ref};${TAG} ${ref};Studio meublé, eau et électricité, cour commune, proche des commerces.;location;studio;45000;BJ;Cotonou;Akpakpa;Rue 4.321, Akpakpa;1;1;25;Meublé;;`;
const file1 = Buffer.from(`﻿${[HEAD, row("E2E-1"), row("E2E-2"), "E2E-3;Abc;court;location;studio;x;BJ;;;;1;1;25;;;"].join("\r\n")}\r\n`);
const file2 = Buffer.from(`${[HEAD, row("E2E-4"), row("E2E-5")].join("\n")}\n`);
const count = () => Number(sql(`select count(*) from properties where owner_id='${ownerId}' and title like '${TAG}%'`));

async function login(browser, email, password, secret) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  page.setDefaultTimeout(90_000);
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  const consent = page.getByRole("button", { name: /Essentiels uniquement/ });
  if (await consent.isVisible().catch(() => false)) await consent.click();
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click('button[type="submit"]');
  const mfa = page.locator("#mfa-code");
  await Promise.race([mfa.waitFor({ state: "visible" }), page.waitForURL(/\/(dashboard|owner|tenant)/)]).catch(() => {});
  if (await mfa.isVisible().catch(() => false)) {
    await mfa.fill(totp(secret ?? ""));
    await page.click('button[type="submit"]');
  }
  await page.waitForURL(/\/(dashboard|owner|tenant)/);
  return page;
}

const browser = await chromium.launch({ channel: "msedge" });
try {
  sql(`delete from properties where title like '${TAG}%'`);
  sql(`delete from listing_imports where user_id='${ownerId}'`);
  const page = await login(browser, E.E2E_OWNER_EMAIL, E.E2E_OWNER_PASSWORD, E.E2E_OWNER_TOTP_SECRET);

  await page.goto(`${BASE}/owner/properties`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: /Importer \(CSV\)/ }).first().click();
  await page.waitForURL(/\/owner\/properties\/import/);
  check("bouton « Importer » → page d'import", true);
  check("modèle téléchargeable", (await page.request.get(`${BASE}/modeles/kaabo-import-annonces.csv`)).ok());

  // Analyse : rien n'est créé.
  await page.setInputFiles("#import-file", { name: "annonces.csv", mimeType: "text/csv", buffer: file1 });
  await page.getByRole("button", { name: "Analyser le fichier" }).click();
  await page.getByText("2 valide(s)").waitFor();
  check("prévisualisation : 2 valides, 1 invalide", await page.getByText("1 invalide(s)").isVisible());
  check("motif d'erreur lisible", await page.getByText(/prix : nombre attendu/).first().isVisible());
  check("analyse : aucune annonce créée", count() === 0, String(count()));

  // Création.
  await page.getByRole("button", { name: /Créer 2 annonce\(s\)/ }).click();
  await page.getByText(/Import terminé : 2 annonce\(s\) créée\(s\)/).waitFor();
  const st = sql(`select string_agg(status::text || ':' || (approved_at is null) || ':' || import_ref, ',' order by import_ref) from properties where owner_id='${ownerId}' and title like '${TAG}%'`);
  check("2 annonces créées, en attente, non validées", st === "PENDING_REVIEW:true:E2E-1,PENDING_REVIEW:true:E2E-2", st);
  check("import tracé", sql(`select status || ':' || created_rows from listing_imports where user_id='${ownerId}' and status <> 'PREVIEWED' order by created_at desc limit 1`) === "COMPLETED:2");

  // Réimport du même fichier : rien à créer.
  await page.getByRole("button", { name: "Nouvel import" }).click();
  await page.setInputFiles("#import-file", { name: "annonces.csv", mimeType: "text/csv", buffer: file1 });
  await page.getByRole("button", { name: "Analyser le fichier" }).click();
  await page.getByText("0 valide(s)").waitFor();
  check("réimport : 2 doublons, création impossible", (await page.getByText("2 doublon(s)").isVisible()) && (await page.getByRole("button", { name: /Créer 0 annonce/ }).isDisabled()));

  // Quota du plan gratuit (3 annonces) : 2 existantes + 2 nouvelles refusé.
  await page.getByRole("button", { name: "Annuler" }).click();
  await page.setInputFiles("#import-file", { name: "suite.csv", mimeType: "text/csv", buffer: file2 });
  await page.getByRole("button", { name: "Analyser le fichier" }).click();
  await page.getByText("2 valide(s)").waitFor();
  await page.getByRole("button", { name: /Créer 2 annonce\(s\)/ }).click();
  await page.getByText(/Quota d'annonces dépassé/).waitFor();
  check("quota respecté : rien de plus n'est créé", count() === 2, String(count()));

  // Mobile.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload({ waitUntil: "networkidle" });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("mobile 375 px : pas de débordement", overflow <= 1, String(overflow));

  // Un locataire n'accède pas à l'import.
  const tenant = await login(browser, E.E2E_TENANT_EMAIL, E.E2E_TENANT_PASSWORD, null);
  await tenant.goto(`${BASE}/owner/properties/import`, { waitUntil: "networkidle" });
  check("locataire : import inaccessible", !/\/owner\/properties\/import/.test(tenant.url()) || (await tenant.getByText("Importer des annonces").count()) === 0, tenant.url());
} catch (err) {
  check("exécution", false, err instanceof Error ? err.message.split("\n")[0] : String(err));
} finally {
  await browser.close();
  sql(`delete from properties where title like '${TAG}%'`);
  sql(`delete from listing_imports where user_id='${ownerId}'`);
}
const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} contrôles réussis`);
process.exit(ok === results.length ? 0 : 1);
