// Parcours complet à deux comptes (serveur local + base locale Docker `kaza-pg`).
//
//   set -a; . ./.env.local; set +a; E2E_BASE_URL=http://localhost:3007 node tests/e2e/two-accounts-journey.mjs
//
// Propriétaire (E2E_OWNER_*) et locataire (E2E_TENANT_*), comptes de test.
// L'annonce est créée directement en base comme le ferait l'assistant de
// publication (l'envoi de photos vers S3 n'est pas disponible en local), puis
// validée par la modération. Tout le reste passe par l'interface réelle.
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";

import { chromium } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3007";
const E = process.env;
const sql = (q) =>
  execFileSync("docker", ["exec", "kaza-pg", "psql", "-U", "postgres", "-d", "kaza", "-tAc", q], { encoding: "utf8" }).trim();
const esc = (v) => String(v).replace(/'/g, "''");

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

async function login(context, email, password, secret) {
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  for (const name of [/Essentiels uniquement/]) {
    const b = page.getByRole("button", { name });
    if (await b.isVisible().catch(() => false)) await b.click();
  }
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click('button[type="submit"]');
  const mfa = page.locator("#mfa-code");
  await Promise.race([mfa.waitFor({ state: "visible" }), page.waitForURL(/\/(dashboard|owner|tenant)/)]).catch(() => {});
  if (await mfa.isVisible().catch(() => false)) {
    await mfa.fill(totp(secret ?? ""));
    await page.click('button[type="submit"]');
  }
  await page.waitForURL(/\/(dashboard|owner|tenant)/, { timeout: 90_000 });
  return page;
}

const TAG = `TEST-JOURNEY-${Date.now()}`;
const ownerId = sql(`select id from users where email='${esc(E.E2E_OWNER_EMAIL)}'`);
const tenantId = sql(`select id from users where email='${esc(E.E2E_TENANT_EMAIL)}'`);
const notifCount = (uid) => Number(sql(`select count(*) from notifications where user_id='${uid}'`));
const n0 = { owner: notifCount(ownerId), tenant: notifCount(tenantId) };

// Annonce soumise par le propriétaire, comme à la sortie de l'assistant.
const propertyId = sql(`
  insert into properties (owner_id, title, description, price, bedrooms, bathrooms, square_meters, property_type, listing_type,
    status, address, city, neighborhood, country_code, location, location_accuracy, created_at)
  values ('${ownerId}', '${TAG} Appartement 2 chambres', 'Annonce de test du parcours complet à deux comptes, à supprimer.', 95000, 2, 1, 70,
    'APARTMENT', 'RENT', 'PENDING_REVIEW', '12 rue de test, Cadjèhoun, Cotonou, Bénin', 'Cotonou', 'Cadjèhoun', 'BJ',
    ST_SetSRID(ST_MakePoint(2.392, 6.358), 4326)::geography, 'GPS', now() - interval '2 hours') returning id`).split("\n")[0];
sql(`insert into property_photos (property_id, photo_url) values ('${propertyId}', '/images/annonce-sans-photo.svg')`);

const browser = await chromium.launch({ channel: E.E2E_BROWSER ?? "msedge" });
const ownerCtx = await browser.newContext({ locale: "fr-FR", viewport: { width: 1280, height: 900 } });
const tenantCtx = await browser.newContext({ locale: "fr-FR", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

try {
  // 1. Annonce en attente : invisible du public.
  const anon = await (await browser.newContext()).newPage();
  const r0 = await anon.goto(`${BASE}/search?q=${encodeURIComponent(TAG)}`, { waitUntil: "domcontentloaded" });
  check("annonce en attente invisible dans la recherche", r0.ok() && !(await anon.content()).includes(propertyId));

  // 2. Validation par la modération.
  sql(`update properties set status='AVAILABLE', approved_at=now() where id='${propertyId}'`);

  // 3. Connexions des deux comptes.
  const owner = await login(ownerCtx, E.E2E_OWNER_EMAIL, E.E2E_OWNER_PASSWORD, E.E2E_OWNER_TOTP_SECRET);
  check("connexion propriétaire", true, new URL(owner.url()).pathname);
  const tenant = await login(tenantCtx, E.E2E_TENANT_EMAIL, E.E2E_TENANT_PASSWORD);
  check("connexion locataire (téléphone)", true, new URL(tenant.url()).pathname);

  // 4. Le locataire trouve l'annonce par la recherche.
  await tenant.goto(`${BASE}/search?country=BJ&city=cotonou&q=${encodeURIComponent(TAG)}`, { waitUntil: "networkidle" });
  const found = await tenant.locator(`a[href="/properties/${propertyId}"]`).count();
  check("annonce publiée trouvée par le locataire", found > 0);

  // 5. Fiche : adresse exacte masquée pour le locataire, visible pour le propriétaire.
  await tenant.goto(`${BASE}/properties/${propertyId}`, { waitUntil: "networkidle" });
  const tenantHtml = await tenant.content();
  check("adresse exacte masquée au locataire", !tenantHtml.includes("12 rue de test") && tenantHtml.includes("Cadjèhoun"));
  await owner.goto(`${BASE}/properties/${propertyId}`, { waitUntil: "networkidle" });
  check("adresse exacte visible du propriétaire", (await owner.content()).includes("12 rue de test"));

  // 6. Permissions : le locataire n'accède pas à l'espace propriétaire.
  await tenant.goto(`${BASE}/owner/properties`, { waitUntil: "domcontentloaded" });
  check("espace propriétaire refusé au locataire", !new URL(tenant.url()).pathname.startsWith("/owner"), new URL(tenant.url()).pathname);

  // 7. Message du locataire au propriétaire.
  await tenant.goto(`${BASE}/messages/${ownerId}?property=${propertyId}`, { waitUntil: "networkidle" });
  const text = `Bonjour, ${TAG} est-il disponible ?`;
  await tenant.getByPlaceholder("Écrivez votre message...").fill(text);
  await tenant.getByPlaceholder("Écrivez votre message...").press("Enter");
  await tenant.waitForTimeout(3000);
  const stored = Number(sql(`select count(*) from messages where sender_id='${tenantId}' and recipient_id='${ownerId}' and content='${esc(text)}'`));
  check("message enregistré une seule fois", stored === 1, `${stored}`);
  await owner.goto(`${BASE}/messages/${tenantId}`, { waitUntil: "networkidle" });
  check("message reçu par le propriétaire", (await owner.content()).includes(text));
  const ownerMsgNotif = Number(sql(`select count(*) from notifications where user_id='${ownerId}' and type='message_received' and created_at > now() - interval '5 minutes'`));
  check("notification « nouveau message » au propriétaire", ownerMsgNotif >= 1);
  const selfNotif = Number(sql(`select count(*) from notifications where user_id='${tenantId}' and type='message_received' and created_at > now() - interval '5 minutes'`));
  check("aucune notification de message à l'expéditeur", selfNotif === 0);

  // 8. Demande de visite.
  await tenant.goto(`${BASE}/properties/${propertyId}`, { waitUntil: "networkidle" });
  await tenant.getByRole("button", { name: /Demander une visite/ }).first().click();
  const tomorrow = new Date(Date.now() + 86_400_000 * 2).toISOString().slice(0, 10);
  await tenant.fill("#visit-date", tomorrow);
  await tenant.locator("#visit-time").click();
  await tenant.getByRole("option").first().click();
  await tenant.getByRole("button", { name: "Envoyer la demande" }).click();
  await tenant.waitForTimeout(3500);
  const visitId = sql(`select id from visit_requests where property_id='${propertyId}' and tenant_id='${tenantId}' order by created_at desc limit 1`);
  check("demande de visite enregistrée", Boolean(visitId));
  check("notification de visite au propriétaire", Number(sql(`select count(*) from notifications where user_id='${ownerId}' and type='visit_request' and metadata->>'event' = 'visit:${visitId}:requested'`)) === 1);
  check("confirmation au locataire", Number(sql(`select count(*) from notifications where user_id='${tenantId}' and metadata->>'event' = 'visit:${visitId}:confirmation'`)) === 1);

  // 9. Le propriétaire accepte la visite.
  await owner.goto(`${BASE}/owner/visits`, { waitUntil: "networkidle" });
  await owner.getByRole("button", { name: "Accepter" }).first().click();
  await owner.waitForTimeout(3000);
  check("visite acceptée", sql(`select status from visit_requests where id='${visitId}'`) === "CONFIRMED");
  check("notification « visite confirmée » au locataire", Number(sql(`select count(*) from notifications where user_id='${tenantId}' and type='visit_accepted' and metadata->>'event' = 'visit:${visitId}:confirmed'`)) === 1);

  // 10. Le locataire annule la visite depuis son espace.
  await tenant.goto(`${BASE}/tenant/visits`, { waitUntil: "networkidle" });
  await tenant.getByRole("button", { name: "Annuler" }).first().click();
  await tenant.waitForTimeout(3000);
  check("visite annulée par le locataire", sql(`select status from visit_requests where id='${visitId}'`) === "CANCELLED");
  check("notification d'annulation au propriétaire", Number(sql(`select count(*) from notifications where user_id='${ownerId}' and metadata->>'event' = 'visit:${visitId}:cancelled'`)) === 1);

  // 11. Nouvelle demande, refusée par le propriétaire.
  await tenant.goto(`${BASE}/properties/${propertyId}`, { waitUntil: "networkidle" });
  await tenant.getByRole("button", { name: /Demander une visite/ }).first().click();
  await tenant.fill("#visit-date", tomorrow);
  await tenant.locator("#visit-time").click();
  await tenant.getByRole("option").first().click();
  await tenant.getByRole("button", { name: "Envoyer la demande" }).click();
  await tenant.waitForTimeout(3500);
  const visit2 = sql(`select id from visit_requests where property_id='${propertyId}' and tenant_id='${tenantId}' and status='PENDING' limit 1`);
  await owner.goto(`${BASE}/owner/visits`, { waitUntil: "networkidle" });
  await owner.getByRole("button", { name: "Refuser" }).first().click();
  await owner.waitForTimeout(3000);
  check("visite refusée", sql(`select status from visit_requests where id='${visit2}'`) === "CANCELLED");
  check("notification de refus au locataire", Number(sql(`select count(*) from notifications where user_id='${tenantId}' and type='visit_rejected' and metadata->>'event' = 'visit:${visit2}:cancelled'`)) === 1);

  // 12. Bilan des notifications et cloche.
  const added = { owner: notifCount(ownerId) - n0.owner, tenant: notifCount(tenantId) - n0.tenant };
  check("notifications créées pendant le parcours", added.owner >= 4 && added.tenant >= 4, `propriétaire +${added.owner}, locataire +${added.tenant}`);
} catch (err) {
  check("exécution", false, err instanceof Error ? err.message.split("\n")[0] : String(err));
} finally {
  await browser.close();
  sql(`delete from notifications where metadata->>'event' like 'visit:%' and user_id in ('${ownerId}','${tenantId}') and created_at > now() - interval '1 hour'`);
  sql(`delete from messages where (sender_id='${tenantId}' or recipient_id='${tenantId}') and content like '%${TAG}%'`);
  sql(`delete from properties where id='${propertyId}'`);
}
process.exit(results.every(Boolean) ? 0 : 1);
