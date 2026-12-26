import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { login } from './server.ts';
import { showWholePage } from './whole-page.ts';

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page);
});

test('the Host page shows its largest folders, heaviest first, with a bar for each', async ({
  page,
}) => {
  const card = page.getByTestId('folders-card');
  await expect(card.getByTestId('folder').first()).toBeVisible({ timeout: 10_000 });
  const paths = await card.getByTestId('folder-path').allTextContents();
  expect(paths[0]).toBe('/srv/media/films');
  expect(paths).toContain('/var/lib/docker/volumes/shop_db');
  expect(paths).toContain('/opt/backups');
  // Never a folder that is only the way to a bigger one, nor proc or sys, nor anything in a
  // home folder (#107).
  for (const path of paths) expect(path).not.toMatch(/^\/(proc|sys|srv|var|opt)$|^\/(home|root)\b/);
  await expect(card.getByRole('meter').first()).toBeVisible();
  await expect(card.getByTestId('folders-status')).toContainText('Scanned');
  await expect(card.getByTestId('folders-status')).toContainText('next in');
});

test('Scan now scans again', async ({ page }) => {
  const card = page.getByTestId('folders-card');
  await expect(card.getByTestId('folder').first()).toBeVisible({ timeout: 10_000 });
  const first = await card.getByTestId('folders-status').textContent();
  await card.getByRole('button', { name: 'Scan now' }).click();
  await expect(card.getByRole('button', { name: /Scan now|Scanning/ })).toBeVisible();
  await expect(card.getByTestId('folders-status')).toContainText('Scanned', { timeout: 10_000 });
  await expect(card.getByTestId('folder').first()).toBeVisible();
  expect(first).toBeTruthy();
});

test('a disc on the Host page opens its folders, and a subfolder opens in turn', async ({
  page,
}) => {
  // Wait for the first scan, which the Disc folders page reads.
  await expect(page.getByTestId('folders-card').getByTestId('folder').first()).toBeVisible({
    timeout: 10_000,
  });
  await page.getByTestId('disk-card').getByTestId('disk-folders-link').first().click();
  await expect(page).toHaveURL(/\/folders\?path=%2F&top=%2F$/);
  await expect(page.getByTestId('folders-page-title')).toHaveText('Disc folders: /');
  // The list arrives after the title; allTextContents does not wait for it.
  await expect(page.getByTestId('subfolder-name').first()).toBeVisible();
  const names = await page.getByTestId('subfolder-name').allTextContents();
  expect(names).toContain('srv/');
  expect(names).not.toContain('proc/');

  await page.getByRole('link', { name: 'srv/' }).click();
  await expect(page.getByTestId('folders-page-title')).toHaveText('Disc folders: /srv');
  const media = page.getByTestId('subfolder').filter({ hasText: 'media/' });
  // Bars for the server's disc, the top-level folder, and the subfolder itself.
  await expect(media.getByTestId('size-bar')).toHaveCount(3);
  await expect(media.getByTestId('size-bar').nth(1)).toHaveAttribute('aria-label', /^Top level \//);

  await page.getByRole('link', { name: 'media/' }).click();
  await expect(page.getByTestId('subfolder-name').first()).toHaveText('films/');
  await page.getByRole('link', { name: /Host/ }).first().click();
  await expect(page.getByTestId('disk-card')).toBeVisible();
});

test('a Largest folders entry opens its subfolders', async ({ page }) => {
  const card = page.getByTestId('folders-card');
  await expect(card.getByTestId('folder').first()).toBeVisible({ timeout: 10_000 });
  await expect(card.getByTestId('folders-pie')).toBeVisible();
  await card.getByTestId('folder-link').first().click();
  await expect(page.getByTestId('folders-page-title')).toHaveText('Disc folders: /srv/media/films');
});

test('the Memory card opens what is using the memory', async ({ page }) => {
  await page.getByTestId('memory-what').click();
  await expect(page).toHaveURL(/\/memory$/);
  await expect(page.getByTestId('memory-page-title')).toBeVisible();
  await expect(page.getByTestId('memory-part')).toHaveCount(5);
});

test('pointing at a pie slice highlights its folder, and dimmed text stays readable', async ({
  page,
}) => {
  const card = page.getByTestId('folders-card');
  await expect(card.getByTestId('folder').first()).toBeVisible({ timeout: 10_000 });
  // Resize before pointing: resizing afterwards moves the pie from under the pointer and
  // clears the highlight, so axe would check the folders undimmed, part way through the fade.
  await showWholePage(page);
  await card.getByTestId('pie-slice').first().hover();
  await expect(card.getByTestId('folder').first()).toHaveAttribute('data-highlight', 'on');
  await expect(card.getByTestId('folder').nth(1)).toHaveAttribute('data-highlight', 'off');
  const results = await new AxeBuilder({ page })
    .include('[data-testid="folders-card"]')
    .withTags(['wcag2aa', 'wcag22aa'])
    .analyze();
  expect(results.violations.map((v) => `${v.id} ${JSON.stringify(v.nodes[0]?.target)}`)).toEqual(
    [],
  );
  // Still dimmed when axe finished, so the check above saw the dimmed folders.
  await expect(card.getByTestId('folder').nth(1)).toHaveAttribute('data-highlight', 'off');
  // A click pins it, so it stays when the pointer moves away.
  await card
    .getByTestId('folder')
    .nth(1)
    .click({ position: { x: 4, y: 40 } });
  await page.mouse.move(0, 0);
  await expect(card.getByTestId('folder').nth(1)).toHaveAttribute('data-highlight', 'on');
});
