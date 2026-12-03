// Kaabo Maps M1 — recherche « autour d'un point », carte, itinéraire,
// confidentialité de la position. Visiteur anonyme, base LOCALE.
//   set -a; . ./.env.local; set +a; E2E_BASE_URL=http://localhost:3007 node tests/e2e/maps-m1.mjs
import { execFileSync } from "node:child_process";

import { chromium } from "@playwright/test";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3007";
const TAG = "TESTMAPSE2E";
const sql = (q) =>
  execFileSync("docker", ["exec", "kaza-pg", "psql", "-U", "postgres", "-d", "kaza", "-tAc", q], { encoding: "utf8" }).trim();
const results = [];
const check = (name, ok, detail = "") => {
  results.push(ok);
  console.log(`${ok ? "OK " : "KO "} ${name}${detail ? ` — ${detail}` : ""}`);
};

const owner = sql(`select id from users where role='OWNER' order by created_at limit 1`);
sql(`delete from properties where title like '${TAG}%'`);
const insert = (key, lat, lng) =>
  sql(`insert into properties (owner_id, title, price, property_type, listing_type, bedrooms, bathrooms, square_meters,
         city, neighborhood, country_code, status, approved_at, location, exact_location_public, location_accuracy, address)
       values ('${owner}', '${TAG} ${key}', 120000, 'APARTMENT', 'RENT', 2, 1, 60, 'Cotonou', 'Cadjèhoun', 'BJ', 'AVAILABLE', now(),
         ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography, false, 'PIN', '7 rue secrète, Cotonou')
       returning id`).split("\n")[0];
const REAL_A = { lat: 6.3654, lng: 2.3912 };
const idA = insert("A", REAL_A.lat, REAL_A.lng);
insert("B", 6.4372, 2.3912); // ~8 km au nord
const pubA = sql(`select ST_Y(public_location) || ',' || ST_X(public_location) from properties where id='${idA}'`).split(",").map(Number);
const nearA = `${Number(pubA[0].toFixed(3))},${Number(pubA[1].toFixed(3))}`;

const browser = await chromium.launch({ channel: "msedge" });
try {
  const ctx = await browser.newContext({
    geolocation: { latitude: 6.37049, longitude: 2.41871 },
    permissions: ["geolocation"],
    viewport: { width: 1280, height: 900 },
  });
  const page = await ctx.newPage();
  const consent = async () => {
    const b = page.getByRole("button", { name: /Essentiels uniquement/ });
    if (await b.isVisible().catch(() => false)) await b.click();
  };
  const caption = () => page.locator("text=/annonces? sur la carte/").first().innerText();

  await page.goto(`${BASE}/search?view=map&q=${TAG}&near=${nearA}&radius=1`);
  await consent();
  await page.getByTestId("near-panel").waitFor({ timeout: 30_000 });
  check("rayon 1 km : critère affiché", await page.getByTestId("near-filter").isVisible());
  check("rayon 1 km : seule A sur la carte", /^1 annonce sur la carte/.test(await caption()), await caption());

  await page.getByTestId("near-filter").getByRole("link", { name: "10 km" }).click();
  await page.waitForURL(/radius=10/);
  await page.getByTestId("near-panel").waitFor();
  check("rayon 10 km : A et B", /^2 annonces sur la carte/.test(await caption()), await caption());
  check(
    "le menu du rayon suit l'URL",
    (await page.getByRole("combobox", { name: "Rayon de recherche" }).inputValue()) === "10",
  );

  // Le formulaire de filtres garde le rayon.
  const hidden = await page.locator('aside form input[name="near"]').getAttribute("value");
  check("le formulaire conserve le point", hidden === nearA, String(hidden));

  await page.getByTestId("near-filter").getByRole("link", { name: "Retirer" }).click();
  await page.waitForURL((u) => !u.searchParams.has("near"));
  check("retrait du rayon", !(await page.getByTestId("near-filter").isVisible().catch(() => false)));

  await page.getByTestId("near-panel").waitFor();
  await page.getByRole("button", { name: "Autour du centre" }).click();
  await page.waitForURL(/near=/);
  const centre = new URL(page.url()).searchParams.get("near") ?? "";
  check("autour du centre de la carte : point dans l'URL", /^-?\d+(\.\d{1,3})?,-?\d+(\.\d{1,3})?$/.test(centre), centre);

  await page.getByTestId("near-panel").waitFor();
  await page.getByRole("button", { name: "Autour de moi" }).click();
  await page.waitForURL(/near=6\.37,2\.419/, { timeout: 15_000 }).catch(() => {});
  check("autour de moi : position arrondie à ~100 m", new URL(page.url()).searchParams.get("near") === "6.37,2.419", page.url());

  // Fiche : itinéraire vers la position publique, jamais la vraie.
  await page.goto(`${BASE}/properties/${idA}`);
  const link = page.getByTestId("directions-link");
  await link.waitFor({ timeout: 30_000 });
  const href = (await link.getAttribute("href")) ?? "";
  check("fiche : lien d'itinéraire OpenStreetMap", href.startsWith("https://www.openstreetmap.org/directions?route=%3B"), href);
  check("fiche : itinéraire vers la position publique", href.includes(`${pubA[0]}%2C${pubA[1]}`), href);
  check("fiche : la vraie position n'apparaît nulle part", !(await page.content()).includes(String(REAL_A.lat)));
  check("fiche : l'adresse saisie n'apparaît pas", !(await page.content()).includes("rue secrète"));

  // Données sans source retirées.
  await page.goto(`${BASE}/search`);
  check("recherche : plus de population sans source", !(await page.content()).includes("k hab."));

  // Mobile : pas de débordement, panneau utilisable.
  const m = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true });
  const mp = await m.newPage();
  await mp.goto(`${BASE}/search?view=map&q=${TAG}&near=${nearA}`);
  await mp.getByTestId("near-panel").waitFor({ timeout: 30_000 });
  const overflow = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("mobile 375 px : pas de débordement", overflow <= 0, String(overflow));
  check("mobile : boutons du rayon visibles", await mp.getByRole("button", { name: "Autour de moi" }).isVisible());
  await m.close();

  // Géolocalisation refusée : message lisible, bouton réutilisable.
  const d = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const dp = await d.newPage();
  await dp.goto(`${BASE}/search?view=map&q=${TAG}`);
  await dp.getByTestId("near-panel").waitFor({ timeout: 30_000 });
  await dp.getByRole("button", { name: "Autour de moi" }).click();
  const status = dp.getByTestId("near-panel").getByRole("status");
  await status.waitFor({ timeout: 20_000 }).catch(() => {});
  check("géolocalisation refusée : message affiché", /Position (refusée|introuvable)/.test((await status.textContent().catch(() => "")) ?? ""));
  check("géolocalisation refusée : bouton réactivé", await dp.getByRole("button", { name: "Autour de moi" }).isEnabled());
  await d.close();
} finally {
  await browser.close();
  sql(`delete from properties where title like '${TAG}%'`);
}
const ok = results.filter(Boolean).length;
console.log(`\n${ok}/${results.length} contrôles réussis`);
process.exit(ok === results.length ? 0 : 1);
