// Parcours propriétaire (serveur local) : connexion, assistant de publication,
// étape « localisation » avec le sélecteur de position sur carte.
//
//   npm run dev            (port 3001, base locale)
//   node --env-file=.env.local tests/e2e/owner-wizard-map.mjs
//
// Utilise le compte de test du projet (E2E_OWNER_EMAIL / E2E_OWNER_PASSWORD /
// E2E_OWNER_TOTP_SECRET dans .env.local). N'envoie aucune annonce : le test
// s'arrête après la pose du repère.
import { createHmac } from "node:crypto";

import { chromium, devices } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3001";
const { E2E_OWNER_EMAIL: email, E2E_OWNER_PASSWORD: password, E2E_OWNER_TOTP_SECRET: totpSecret } = process.env;
if (!email || !password) {
  console.error("Variables E2E_OWNER_EMAIL / E2E_OWNER_PASSWORD manquantes.");
  process.exit(1);
}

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

// Navigateur déjà installé sur le poste (Edge ou Chrome) : rien à télécharger.
const browser = await chromium.launch({ channel: process.env.E2E_BROWSER ?? "msedge" });
const context = await browser.newContext({ ...devices["Pixel 7"], locale: "fr-FR" });
const page = await context.newPage();
page.setDefaultTimeout(60_000);

try {
  // 1. Connexion ---------------------------------------------------------------
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  // Bandeau cookies : choix le plus protecteur, pour dégager l'écran.
  const essentials = page.getByRole("button", { name: /Essentiels uniquement/ });
  if (await essentials.isVisible().catch(() => false)) await essentials.click();
  await page.fill("#email", email);
  await page.fill("#password", password);
  await page.click('button[type="submit"]');
  const mfa = page.locator("#mfa-code");
  await Promise.race([mfa.waitFor({ state: "visible" }), page.waitForURL(/\/(dashboard|owner)/)]).catch(() => {});
  if (await mfa.isVisible().catch(() => false)) {
    if (!totpSecret) throw new Error("Double authentification demandée mais E2E_OWNER_TOTP_SECRET absent.");
    await mfa.fill(totp(totpSecret));
    await page.click('button[type="submit"]');
  }
  await page.waitForURL(/\/(dashboard|owner)/, { timeout: 90_000 });
  check("connexion (mot de passe + double authentification)", true, new URL(page.url()).pathname);

  // 2. Liste des annonces -------------------------------------------------------
  const list = await page.goto(`${BASE}/owner/properties`, { waitUntil: "domcontentloaded" });
  check("page « Mes annonces »", list?.status() === 200);

  // 3. Assistant : type de bien -------------------------------------------------
  await page.goto(`${BASE}/owner/properties/new`, { waitUntil: "networkidle" });
  await page.getByText("Quel type de bien souhaitez-vous publier ?").waitFor();
  const later = page.getByRole("button", { name: /Plus tard/ });
  if (await later.isVisible().catch(() => false)) await later.click();
  await page.locator("button", { hasText: /Appartement/ }).first().click();
  await page.getByRole("button", { name: /Suivant/ }).click();
  await page.getByText("Où se trouve votre bien ?").waitFor();
  check("étape 1 → étape 2 (localisation)", true);

  // 4. Sélecteur de position ----------------------------------------------------
  const map = page.locator('[aria-label="Carte pour placer le logement"]');
  await map.scrollIntoViewIfNeeded();
  await map.locator("canvas").waitFor({ state: "visible" });
  await page.getByText(/Touchez la carte à l'emplacement du logement/).waitFor();
  check("carte chargée, aucun repère posé par défaut", (await page.locator(".maplibregl-marker").count()) === 0);
  await page.waitForTimeout(2500);
  const box = await map.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.getByText(/Repère posé/).waitFor({ timeout: 15_000 });
  check("repère posé au toucher", (await page.locator(".maplibregl-marker").count()) === 1);
  await page.getByRole("button", { name: /Retirer le repère/ }).click();
  await page.getByText(/Touchez la carte/).waitFor();
  check("repère retiré", (await page.locator(".maplibregl-marker").count()) === 0);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("pas de débordement horizontal sur téléphone", overflow <= 1, `${overflow} px`);
  await page.screenshot({ path: process.env.E2E_SCREENSHOT ?? "tests/e2e/owner-wizard-map.png", fullPage: false });
} catch (err) {
  check("exécution", false, err instanceof Error ? err.message.split("\n")[0] : String(err));
  await page.screenshot({ path: process.env.E2E_SCREENSHOT ?? "tests/e2e/owner-wizard-map.png" }).catch(() => {});
} finally {
  await browser.close();
}
process.exit(results.every(Boolean) ? 0 : 1);
