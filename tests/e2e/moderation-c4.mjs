// Lot 2, C4 — file de modération et confirmation des annonces suspectes, de bout en bout.
//
//   set -a; . ./.env.local; set +a; MSYS2_ENV_CONV_EXCL="ADMIN_PORTAL_PATH" E2E_BASE_URL=http://localhost:3007 node tests/e2e/moderation-c4.mjs
//
// Base LOCALE uniquement : le propriétaire de test (E2E_OWNER_*) est promu ADMIN
// le temps du test puis rétabli. Trois annonces d'un autre propriétaire sont
// créées en attente, dont une « suspecte » (analyse insérée en base).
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

const TAG = "TESTC4E2E";
const adminEmail = E.E2E_OWNER_EMAIL;
const adminId = sql(`select id from users where email='${esc(adminEmail)}'`);
const roleBefore = sql(`select role from users where id='${adminId}'`);
const seller = sql(`select id from users where role='OWNER' and id <> '${adminId}' order by created_at limit 1`);
const pending = (title) =>
  sql(`insert into properties (owner_id, title, description, price, property_type, city, country_code, status)
       values ('${seller}', '${TAG} ${title}', 'Annonce de test C4.', 61000, 'STUDIO', 'Cotonou', 'BJ', 'PENDING_REVIEW') returning id`).split("\n")[0];
const verify = (id, verdict, score) =>
  sql(`insert into listing_verifications (property_id, status, risk_score, verdict, findings, rules_version, completed_at)
       values ('${id}', 'DONE', ${score}, '${verdict}',
               '[{"code":"shared_phone","level":"danger","title":"Numéro de téléphone utilisé par d''autres comptes","detail":"Test C4","source":"auto"}]'::jsonb,
               'c4-2026-12-03', now())`);

// Ouvre la fenêtre de décision d'une carte (réessaie si la page n'est pas encore interactive).
async function openDialog(page, locator) {
  for (let i = 0; i < 4; i++) {
    await locator.click();
    if (await page.getByRole("dialog").waitFor({ timeout: 8000 }).then(() => true).catch(() => false)) return page.getByRole("dialog");
  }
  throw new Error("fenêtre de décision non ouverte");
}

const browser = await chromium.launch({ channel: "msedge" });
try {
  sql(`delete from properties where title like '${TAG}%'`);
  const suspect = pending("suspecte");
  const clean = pending("propre");
  const bad = pending("à rejeter");
  verify(suspect, "SUSPECT", 70);
  verify(clean, "OK", 5);
  verify(bad, "A_VERIFIER", 30);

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

  await page.goto(`${BASE}/admin/properties`, { waitUntil: "networkidle" });
  const card = (t) => page.locator("div.rounded-xl").filter({ hasText: `${TAG} ${t}` }).first();
  check("file : score « Suspecte · 70/100 » affiché", await card("suspecte").getByText("Suspecte · 70/100").isVisible());

  await page.goto(`${BASE}/admin/properties?file=suspectes`, { waitUntil: "networkidle" });
  // Seule la file « À modérer » est filtrée (le tableau « Toutes les annonces » liste tout).
  const queue = page.locator("div.grid").filter({ has: page.getByRole("button", { name: "Valider" }) }).first();
  const onlySuspects =
    (await queue.getByText(`${TAG} suspecte`).count()) > 0 && (await queue.getByText(`${TAG} propre`).count()) === 0;
  check("filtre « Suspectes » : seules les suspectes", onlySuspects);

  // Validation d'une suspecte : bouton bloqué tant que la case n'est pas cochée.
  const d1 = await openDialog(page, card("suspecte").getByRole("button", { name: "Valider" }));
  const publish = d1.getByRole("button", { name: "Valider et publier" });
  check("suspecte : motifs affichés", await page.getByText("Numéro de téléphone utilisé par d'autres comptes").isVisible());
  check("suspecte : publication bloquée sans confirmation", await publish.isDisabled());
  await page.getByText("J'ai vérifié ces signaux et je valide la publication.").click();
  await publish.click();
  await page.getByText("Annonce publiée").first().waitFor();
  await page.waitForTimeout(1500);
  const st = sql(`select status || '|' || (approved_at is not null) from properties where id='${suspect}'`);
  check("suspecte publiée après confirmation", st === "AVAILABLE|true", st);
  check(
    "journal : décision tracée (score, version, confirmation)",
    sql(`select count(*) from audit_logs where target_id='${suspect}' and action='PROPERTY_APPROVED'
           and metadata->>'confirmedByModerator'='true' and metadata->>'rulesVersion'='c4-2026-12-03' and (metadata->>'riskScore')::int=70`) === "1",
  );
  check("fraîcheur remise à zéro à la validation", sql(`select count(*) from listing_availability_events where property_id='${suspect}' and event='RESET_ON_APPROVAL'`) === "1");

  // Validation simple d'une annonce sans signal : pas de case à cocher.
  await page.goto(`${BASE}/admin/properties`, { waitUntil: "networkidle" });
  const d2 = await openDialog(page, card("propre").getByRole("button", { name: "Valider" }));
  check("annonce sans signal : aucune confirmation demandée", (await d2.getByText("J'ai vérifié").count()) === 0);
  await d2.getByRole("button", { name: "Valider et publier" }).click();
  await page.getByText("Annonce publiée").first().waitFor();
  check("annonce sans signal publiée", sql(`select status from properties where id='${clean}'`) === "AVAILABLE");

  // Rejet avec motif.
  await page.goto(`${BASE}/admin/properties`, { waitUntil: "networkidle" });
  const dialog = await openDialog(page, card("à rejeter").getByRole("button", { name: "Rejeter" }));
  await dialog.locator("textarea").fill("Photos ne correspondant pas au logement.");
  await dialog.getByRole("button", { name: "Rejeter", exact: true }).click();
  await page.getByText("Annonce rejetée").first().waitFor();
  check("rejet : annonce repassée en brouillon", sql(`select status from properties where id='${bad}'`) === "DRAFT");
} catch (err) {
  check("exécution", false, err instanceof Error ? err.message.split("\n")[0] : String(err));
} finally {
  await browser.close();
  sql(`update users set role='${roleBefore}' where id='${adminId}'`);
  sql(`delete from audit_logs where target_id in (select id::text from properties where title like '${TAG}%')`);
  sql(`delete from properties where title like '${TAG}%'`);
}
const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} contrôles réussis`);
process.exit(ok === results.length ? 0 : 1);
