import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { E2E_PORT, login, resetTempFiles, startServer, stopServer } from './server.ts';

/**
 * The Host page's Temporary files Widget (ADR-0020). The test server runs the real helper on
 * made-up folders, with its clock eight days on (e2e-main.ts).
 */
test.beforeEach(async ({ page }) => {
  await resetTempFiles(E2E_PORT);
  await login(page);
});

for (const width of [1280, 390]) {
  test(`purges old temporary files once confirmed, at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const card = page.getByTestId('temp-card');
    await expect(card.getByTestId('temp-folder')).toHaveCount(2);
    await card.getByLabel('Not used for').selectOption('30 days');
    await expect(card.getByTestId('temp-purge')).toBeDisabled();
    await card.getByLabel('Not used for').selectOption('7 days');
    await expect(card.getByTestId('temp-due')).toContainText('from 2 items');

    await card.getByTestId('temp-purge').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByTestId('temp-items').getByRole('listitem')).toHaveText([
      /^\/tmp\/build-x7f\/ /,
      /^\/var\/tmp\/export\.csv /,
    ]);
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(violations.map((v) => `${v.id} ${JSON.stringify(v.nodes[0]?.target)}`)).toEqual([]);

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(card.getByTestId('temp-due')).toContainText('from 2 items');

    await card.getByTestId('temp-purge').click();
    await dialog.getByRole('button', { name: 'Purge', exact: true }).click();
    await expect(card.getByTestId('temp-status')).toHaveText(/^Purged 2 items, .* freed\.$/);
    await expect(card.getByTestId('temp-due')).toHaveText('Nothing has gone unused for 7 days.');
    await page.reload();
    await expect(card.getByTestId('temp-due')).toHaveText('Nothing has gone unused for 7 days.');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

test('without the helper, says how to add it', async ({ page }) => {
  const port = E2E_PORT + 7;
  const server = await startServer(port, true, { LOOKOUT_TEMP_FILES_SOCKET: '' });
  try {
    await login(page, `http://127.0.0.1:${port}`);
    await expect(page.getByTestId('temp-off')).toBeVisible();
    await expect(page.getByTestId('temp-purge')).toHaveCount(0);
  } finally {
    await stopServer(server);
  }
});
