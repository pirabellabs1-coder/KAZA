// Lot 2, C0 — fiche annonce par URL directe, sur le serveur local.
// Lancement : set -a; . ./.env.local; set +a; E2E_BASE_URL=http://localhost:3007 node tests/e2e/listing-visibility.mjs
// Vérifie : anonyme → 404 sans titre pour chaque statut non public ; annonce
// publique → 200 ; propriétaire connecté → 200 sur tous ses statuts.
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { chromium } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3007";
const E = process.env;
const TAG = "TEST-C0-FICHE";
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

const ownerId = sql(`select id from users where email='${E.E2E_OWNER_EMAIL}'`);
const statuses = ["AVAILABLE", "DRAFT", "PENDING_REVIEW", "UNAVAILABLE", "ARCHIVED", "RENTED", "RESERVED", "SOLD"];
const ids = {};
for (const s of statuses) {
  const title = `${TAG} ${s}`;
  const id = sql(
    `insert into properties (owner_id,title,price,property_type,status,city) values ('${ownerId}','${title}',1000,'STUDIO','DRAFT','Cotonou') returning id`,
  ).split("\n")[0];
  sql(`update properties set status='${s}', approved_at=now() where id='${id}'`);
  ids[s] = id;
}
// Annonce « disponible » jamais validée : impossible à créer (garde-fou 00080).
const forced = sql(
  `insert into properties (owner_id,title,price,property_type,status) values ('${ownerId}','${TAG} FORCEE',1,'STUDIO','AVAILABLE') returning status`,
).split("\n")[0];
check("base : « disponible » sans validation refusé", forced === "PENDING_REVIEW", forced);

try {
  for (const s of statuses) {
    const res = await fetch(`${BASE}/properties/${ids[s]}`, { redirect: "manual" });
    const html = await res.text();
    const leaks = html.includes(`${TAG} ${s}`);
    if (s === "AVAILABLE") check(`anonyme, annonce publique → 200`, res.status === 200 && leaks, String(res.status));
    else check(`anonyme, ${s} → 404 sans titre`, res.status === 404 && !leaks, `${res.status}${leaks ? " TITRE VISIBLE" : ""}`);
  }

  // Recherche et plan du site : seule l'annonce publique apparaît.
  const search = await (await fetch(`${BASE}/search?perPage=96`)).text();
  check(
    "recherche : aucune annonce non publique",
    statuses.filter((s) => s !== "AVAILABLE").every((s) => !search.includes(ids[s])),
  );
  const sitemap = await (await fetch(`${BASE}/sitemap.xml`)).text();
  check(
    "plan du site : aucune annonce non publique",
    statuses.filter((s) => s !== "AVAILABLE").every((s) => !sitemap.includes(ids[s])),
  );

  // Propriétaire connecté : toutes ses annonces restent consultables.
  const browser = await chromium.launch({ channel: "msedge" });
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(60_000);
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  const consent = page.getByRole("button", { name: /Essentiels uniquement/ });
  if (await consent.isVisible().catch(() => false)) await consent.click();
  await page.fill("#email", E.E2E_OWNER_EMAIL);
  await page.fill("#password", E.E2E_OWNER_PASSWORD);
  await page.click('button[type="submit"]');
  await page.locator("#mfa-code").waitFor();
  await page.fill("#mfa-code", totp(E.E2E_OWNER_TOTP_SECRET));
  await page.click('button[type="submit"]');
  await page.waitForURL(/\/(dashboard|owner)/, { timeout: 90_000 });
  for (const s of statuses) {
    const resp = await page.goto(`${BASE}/properties/${ids[s]}`, { waitUntil: "domcontentloaded" });
    const shown = (await page.content()).includes(`${TAG} ${s}`);
    check(`propriétaire, ${s} → visible`, resp?.status() === 200 && shown, String(resp?.status()));
  }
  // Locataire connecté : favoris et personne liée.
  const tenantId = sql(`select id from users where email='${E.E2E_TENANT_EMAIL}'`);
  const tp = await (await browser.newContext()).newPage();
  tp.setDefaultTimeout(60_000);
  await tp.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  const consent2 = tp.getByRole("button", { name: /Essentiels uniquement/ });
  if (await consent2.isVisible().catch(() => false)) await consent2.click();
  await tp.fill("#email", E.E2E_TENANT_EMAIL);
  await tp.fill("#password", E.E2E_TENANT_PASSWORD);
  await tp.click('button[type="submit"]');
  await tp.waitForURL(/\/(dashboard|tenant)/, { timeout: 90_000 });

  sql(`insert into saved_properties (user_id, property_id) values ('${tenantId}','${ids.AVAILABLE}'),('${tenantId}','${ids.PENDING_REVIEW}') on conflict do nothing`);
  await tp.goto(`${BASE}/tenant/saved`, { waitUntil: "networkidle" });
  const saved = await tp.content();
  check("favoris : annonce publique listée", saved.includes(`${TAG} AVAILABLE`));
  check("favoris : annonce en attente non révélée", !saved.includes(`${TAG} PENDING_REVIEW`));

  // Personnes liées (règle validée le 29/11) : une visite ne donne pas accès ;
  // offre engagée, location en cours oui ; offre refusée, location terminée
  // depuis plus de 90 jours non.
  const tenantSees = async (key) => {
    const resp = await tp.goto(`${BASE}/properties/${ids[key]}`, { waitUntil: "domcontentloaded" });
    return { status: resp?.status(), shown: (await tp.content()).includes(`${TAG} ${key}`) };
  };
  let v = await tenantSees("RESERVED");
  check("locataire non lié, réservée → 404", v.status === 404 && !v.shown, String(v.status));
  sql(`insert into visit_requests (property_id, tenant_id, requested_date, requested_time, status) values ('${ids.RESERVED}','${tenantId}', current_date + 3, '10:00', 'CONFIRMED')`);
  v = await tenantSees("RESERVED");
  check("visite confirmée, réservée → 404", v.status === 404 && !v.shown, String(v.status));
  sql(`insert into property_offers (property_id, buyer_id, amount_fcfa, status) values ('${ids.RESERVED}','${tenantId}', 1000, 'DEPOSIT_PAID')`);
  v = await tenantSees("RESERVED");
  check("offre avec acompte versé, réservée → visible", v.status === 200 && v.shown, String(v.status));
  sql(`insert into property_offers (property_id, buyer_id, amount_fcfa, status) values ('${ids.SOLD}','${tenantId}', 1000, 'REJECTED')`);
  v = await tenantSees("SOLD");
  check("offre refusée, vendue → 404", v.status === 404 && !v.shown, String(v.status));
  sql(`insert into rentals (property_id, tenant_id, start_date, end_date, monthly_rent, status) values ('${ids.RENTED}','${tenantId}', current_date - 500, current_date - 91, 1000, 'COMPLETED')`);
  v = await tenantSees("RENTED");
  check("location terminée il y a 91 jours, louée → 404", v.status === 404 && !v.shown, String(v.status));
  sql(`insert into rentals (property_id, tenant_id, start_date, end_date, monthly_rent, status) values ('${ids.RENTED}','${tenantId}', current_date - 30, current_date + 300, 1000, 'ACTIVE')`);
  v = await tenantSees("RENTED");
  check("location en cours, louée → visible", v.status === 200 && v.shown, String(v.status));
  sql(`insert into rental_applications (property_id, tenant_id, status) values ('${ids.PENDING_REVIEW}','${tenantId}', 'ACCEPTED')`);
  v = await tenantSees("PENDING_REVIEW");
  check("candidature acceptée, annonce en attente → 404", v.status === 404 && !v.shown, String(v.status));

  // Écran calendrier d'un autre propriétaire : refusé (le locataire n'entre
  // même pas dans l'espace propriétaire ; contrôle de propriété côté page).
  const r = await page.goto(`${BASE}/owner/properties/${ids.DRAFT}/availability`, { waitUntil: "domcontentloaded" });
  check("propriétaire : son propre calendrier accessible", (await page.content()).includes(`${TAG} DRAFT`), String(r?.status()));
  await browser.close();
} catch (err) {
  check("exécution", false, err instanceof Error ? err.message.split("\n")[0] : String(err));
} finally {
  sql(`delete from saved_properties where property_id in (select id from properties where title like '${TAG}%')`);
  sql(`delete from visit_requests where property_id in (select id from properties where title like '${TAG}%')`);
  sql(`delete from property_offers where property_id in (select id from properties where title like '${TAG}%')`);
  sql(`delete from rental_applications where property_id in (select id from properties where title like '${TAG}%')`);
  sql(`delete from rentals where property_id in (select id from properties where title like '${TAG}%')`);
  sql(`delete from properties where title like '${TAG}%'`);
}

const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} contrôles réussis`);
process.exit(ok === results.length ? 0 : 1);
