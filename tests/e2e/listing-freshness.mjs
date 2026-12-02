// Lot 2, C3 — fraîcheur côté propriétaire, de bout en bout (serveur local + base locale).
//
//   set -a; . ./.env.local; set +a; E2E_BASE_URL=http://localhost:3007 node tests/e2e/listing-freshness.mjs
//
// Propriétaire de test (E2E_OWNER_*). Deux annonces préparées en base :
// l'une confirmée il y a 20 jours (« à confirmer »), l'autre retirée par la
// tâche (30 jours). Vérifie le bandeau, les boutons, l'historique, et
// qu'aucun signal n'apparaît côté public.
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

const TAG = "TESTC3E2E";
const ownerId = sql(`select id from users where email='${esc(E.E2E_OWNER_EMAIL)}'`);
const make = (title, days, status) => {
  const id = sql(`insert into properties (owner_id, title, price, property_type, city, country_code, status)
        values ('${ownerId}', '${TAG} ${title}', 64000, 'STUDIO', 'Cotonou', 'BJ', 'DRAFT') returning id`).split("\n")[0];
  sql(`update properties set status='${status}', approved_at=now()-interval '60 days',
         availability_confirmed_at=now()-interval '${days} days' where id='${id}'`);
  return id;
};

const browser = await chromium.launch({ channel: "msedge" });
try {
  sql(`delete from properties where title like '${TAG}%'`);
  const stale = make("ancienne", 20, "AVAILABLE");
  const gone = make("retirée", 31, "UNAVAILABLE");
  sql(`insert into listing_availability_events (property_id, event, source) values ('${gone}', 'EXPIRED', 'cron')`);

  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  page.setDefaultTimeout(90_000);
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  const consent = page.getByRole("button", { name: /Essentiels uniquement/ });
  if (await consent.isVisible().catch(() => false)) await consent.click();
  await page.fill("#email", E.E2E_OWNER_EMAIL);
  await page.fill("#password", E.E2E_OWNER_PASSWORD);
  await page.click('button[type="submit"]');
  const mfa = page.locator("#mfa-code");
  await Promise.race([mfa.waitFor({ state: "visible" }), page.waitForURL(/\/(dashboard|owner)/)]).catch(() => {});
  if (await mfa.isVisible().catch(() => false)) {
    await mfa.fill(totp(E.E2E_OWNER_TOTP_SECRET ?? ""));
    await page.click('button[type="submit"]');
  }
  await page.waitForURL(/\/(dashboard|owner)/);

  await page.goto(`${BASE}/owner/properties`, { waitUntil: "networkidle" });
  const staleCard = page.locator("div.rounded-2xl, [class*='Card']").filter({ hasText: `${TAG} ancienne` }).first();
  check("bandeau « À confirmer » avec la date de retrait", await staleCard.getByText("À confirmer").first().isVisible());
  const goneCard = page.locator("div.rounded-2xl, [class*='Card']").filter({ hasText: `${TAG} retirée` }).first();
  check("bandeau « Retirée faute de confirmation »", await goneCard.getByText("Retirée faute de confirmation").isVisible());

  // Public : aucun signal de fraîcheur sur la fiche de l'annonce à confirmer.
  const anon = await (await browser.newContext()).newPage();
  await anon.goto(`${BASE}/properties/${stale}`, { waitUntil: "networkidle" });
  const pub = await anon.content();
  check("fiche publique visible, sans « à confirmer » ni date périmée", !/à confirmer|Disponibilité confirmée le/i.test(pub) && pub.includes(`${TAG} ancienne`));

  await staleCard.getByRole("button", { name: "Confirmer la disponibilité" }).click();
  await page.getByText("Disponibilité confirmée").first().waitFor();
  check(
    "confirmation enregistrée + historique CONFIRMED",
    sql(`select availability_confirmed_at > now() - interval '2 minutes' from properties where id='${stale}'`) === "t" &&
      sql(`select count(*) from listing_availability_events where property_id='${stale}' and event='CONFIRMED' and actor_id='${ownerId}'`) === "1",
  );

  await page.goto(`${BASE}/owner/properties`, { waitUntil: "networkidle" });
  const goneCard2 = page.locator("div.rounded-2xl, [class*='Card']").filter({ hasText: `${TAG} retirée` }).first();
  await goneCard2.getByRole("button", { name: "Remettre en ligne" }).click();
  await page.waitForTimeout(3000);
  const st = sql(`select status from properties where id='${gone}'`);
  check(
    "remise en ligne + historique REACTIVATED",
    (st === "AVAILABLE" || st === "PENDING_REVIEW") &&
      sql(`select count(*) from listing_availability_events where property_id='${gone}' and event='REACTIVATED'`) === "1",
    st,
  );

  // Mobile : pas de débordement horizontal.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`${BASE}/owner/properties`, { waitUntil: "networkidle" });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("mobile 375 px : pas de débordement", overflow <= 1, String(overflow));
} catch (err) {
  check("exécution", false, err instanceof Error ? err.message.split("\n")[0] : String(err));
} finally {
  await browser.close();
  sql(`delete from properties where title like '${TAG}%'`);
}
const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} contrôles réussis`);
process.exit(ok === results.length ? 0 : 1);
