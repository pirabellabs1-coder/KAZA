import { expect, test } from '@playwright/test';

import { acceptCookies } from './fixtures';

/**
 * Tests E2E — Recherche `/search` (Lot 2, C1).
 *
 * Redirection de `/properties`, alias de la barre d'accueil, soumission du
 * formulaire latéral (état conservé), bornes inversées, pagination et accès
 * à une fiche. Nécessite des annonces publiques à Cotonou (seed local).
 */
test.describe('Recherche (C1)', () => {
  test('/properties redirige vers /search en conservant les paramètres', async ({ page }) => {
    const res = await page.request.get('/properties?type=HOUSE&city=cotonou', { maxRedirects: 0 });
    expect(res.status()).toBe(308);
    expect(res.headers()['location']).toContain('/search?type=HOUSE&city=cotonou');
  });

  test('les alias de l\'accueil sont relus (location = ville, budget = bornes)', async ({ page }) => {
    await page.goto('/search?location=Cotonou&budget=50000-100000');
    await acceptCookies(page);
    const form = page.locator('aside form');
    await expect(form.locator('select[name="city"]')).toHaveValue('cotonou');
    await expect(form.locator('input[name="minPrice"]')).toHaveValue('50000');
    await expect(form.locator('input[name="maxPrice"]')).toHaveValue('100000');
  });

  test('le formulaire latéral garde types multiples, chambres et texte libre', async ({ page }) => {
    await page.goto('/search?country=BJ&city=cotonou&q=Logement');
    await acceptCookies(page);
    const form = page.locator('aside form');
    await form.locator('input[name="type"][value="APARTMENT"]').check({ force: true });
    await form.locator('input[name="type"][value="HOUSE"]').check({ force: true });
    await form.locator('input[name="bedrooms"][value="2"]').check({ force: true });
    await form.getByRole('button', { name: 'Appliquer les filtres' }).click();

    await expect(page).toHaveURL(/type=APARTMENT/);
    const url = new URL(page.url());
    expect(url.searchParams.getAll('type')).toEqual(['APARTMENT', 'HOUSE']);
    expect(url.searchParams.get('bedrooms')).toBe('2');
    expect(url.searchParams.get('q')).toBe('Logement');
    expect(url.searchParams.getAll('country')).toEqual(['BJ']);
    await expect(form.locator('input[name="type"][value="APARTMENT"]')).toBeChecked();
    await expect(form.locator('input[name="type"][value="HOUSE"]')).toBeChecked();
    await expect(form.locator('input[name="bedrooms"][value="2"]')).toBeChecked();
  });

  test('le texte libre est visible et peut être retiré', async ({ page }) => {
    await page.goto('/search?country=BJ&city=cotonou&q=introuvable-xyz');
    await acceptCookies(page);
    const form = page.locator('aside form');
    const q = form.locator('input[name="q"]');
    await expect(q).toBeVisible();
    await expect(q).toHaveValue('introuvable-xyz');
    await q.fill('');
    await form.getByRole('button', { name: 'Appliquer les filtres' }).click();
    await expect(page).toHaveURL(/city=cotonou/);
    expect(new URL(page.url()).searchParams.get('q') ?? '').toBe('');
  });

  test('en vue carte, changer de ville ne garde pas l\'ancienne zone', async ({ page }) => {
    await page.goto('/search?country=BJ&city=cotonou&view=map&bbox=2.3,6.3,2.5,6.4');
    await acceptCookies(page);
    const form = page.locator('aside form');
    await expect(form.locator('input[name="bbox"]')).toHaveCount(0);
    await form.locator('select[name="city"]').selectOption('porto-novo');
    await form.getByRole('button', { name: 'Appliquer les filtres' }).click();
    await expect(page).toHaveURL(/city=porto-novo/);
    expect(new URL(page.url()).searchParams.get('bbox')).toBeNull();
    expect(new URL(page.url()).searchParams.get('view')).toBe('map');
  });

  test('bornes inversées : message et lien pour inverser', async ({ page }) => {
    await page.goto('/search?minPrice=200000&maxPrice=100000');
    await expect(page.getByRole('alert').filter({ hasText: 'Le minimum dépasse le maximum' })).toBeVisible();
    await page.getByRole('link', { name: 'Inverser les bornes' }).click();
    await expect(page).toHaveURL(/minPrice=100000/);
    await expect(page).toHaveURL(/maxPrice=200000/);
  });

  test('pagination : la dernière page est atteignable et le total reste le même', async ({ page }) => {
    await page.goto('/search?country=BJ&city=cotonou&perPage=24');
    const total = await page.locator('aside form p.font-heading').first().textContent();
    const last = page.getByRole('navigation', { name: 'Pagination' }).getByRole('link', { name: /^Page \d+$/ }).last();
    if (await last.count()) {
      await last.click();
      await expect(page.locator('aside form p.font-heading').first()).toHaveText(total ?? '');
    }
  });

  test('une carte mène vers la fiche /properties/[id]', async ({ page }) => {
    await page.goto('/search?country=BJ&city=cotonou');
    const firstCard = page.locator('a[href^="/properties/"]').first();
    await expect(firstCard).toBeVisible();
    const href = await firstCard.getAttribute('href');
    expect(href).toMatch(/^\/properties\/[0-9a-f-]{36}$/);
    await firstCard.click();
    await expect(page).toHaveURL(/\/properties\/[0-9a-f-]{36}$/);
  });
});
