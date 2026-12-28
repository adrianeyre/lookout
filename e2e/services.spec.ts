import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { E2E_PORT, login, resetHostServices, startServer, stopServer } from './server.ts';
import { showWholePage } from './whole-page.ts';

/**
 * The Services page (PRD §15). The test server runs the real helper against a made-up systemd
 * (e2e-main.ts): cron, ssh (protected), print with a socket and a dependent, and a failed one.
 */
const row = (page: Page, name: string) =>
  page.locator(`[data-testid="service-row"][data-name="${name}.service"]`);

async function openServices(page: Page) {
  await login(page);
  await page.goto('/services');
  await expect(page.getByTestId('service-row').first()).toBeVisible();
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const accessibilityProblems = async (page: Page) =>
  (
    await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze()
  ).violations.map((v) => `${v.id} ${JSON.stringify(v.nodes[0]?.target)}`);

test.describe('Services page', () => {
  test.afterEach(async () => {
    await resetHostServices(E2E_PORT);
  });

  test('opens from the navigation after Docker, and filters', async ({ page }) => {
    await login(page);
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Services', exact: true })
      .click();
    await expect(page).toHaveURL(/\/services$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Host Services' })).toBeVisible();
    // Failed first, then alphabetical.
    await expect(page.getByTestId('service-name')).toHaveText([
      'zfs-check',
      'cron',
      'print',
      'print-web',
      'ssh',
    ]);
    // Text from the Host is shown as text.
    await expect(row(page, 'print').getByTestId('service-description')).toHaveText(
      'Printing <b>server</b>',
    );
    await page.getByLabel('Filter').fill('PRINTING');
    await expect(page.getByTestId('service-name')).toHaveText(['print', 'print-web']);
    await expect(page.getByTestId('services-count')).toHaveText('Showing 2 of 5 Host Services');
    await page.getByLabel('Filter').fill('nothing like it');
    await expect(page.getByTestId('services-empty')).toHaveText('No Host Services match.');
  });

  test('stops a Host Service with its socket, then starts it again', async ({ page }) => {
    await openServices(page);
    const print = row(page, 'print');
    await print.getByTestId('service-stop').click();
    const dialog = page.getByTestId('service-dialog');
    await expect(dialog.getByTestId('service-dialog-sockets')).toContainText('print.socket');
    await expect(dialog.getByTestId('service-dialog-also')).toContainText('print-web');
    await expect(dialog).toContainText('until the next boot');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(print).toHaveAttribute('data-state', 'running');

    await print.getByTestId('service-stop').click();
    await page.getByTestId('service-confirm').click();
    await expect(print.getByTestId('service-action-status')).toHaveText('Stopped print.');
    await expect(print).toHaveAttribute('data-state', 'stopped');
    await expect(row(page, 'print-web')).toHaveAttribute('data-state', 'stopped');
    await expect(print.getByTestId('service-start')).toBeFocused();

    // Still listed after a reload, and Start does not ask.
    await page.reload();
    await expect(print).toHaveAttribute('data-state', 'stopped');
    await print.getByTestId('service-start').click();
    await expect(print.getByTestId('service-action-status')).toHaveText('Started print.');
    await expect(print).toHaveAttribute('data-state', 'running');
    await print.getByTestId('service-stop').click();
    await expect(dialog.getByTestId('service-dialog-sockets')).toContainText('print.socket');
  });

  test('opens a Host Service’s own page from anywhere on its row, and acts on it there', async ({
    page,
  }) => {
    await openServices(page);
    await expect(row(page, 'cron').getByTestId('service-warning')).toContainText(
      'Near its memory limit',
    );
    // Not on the name: the whole row opens it, except the buttons.
    await row(page, 'cron').click();
    await expect(page).toHaveURL(/\/services\/cron\.service$/);
    await expect(page.getByRole('heading', { level: 1, name: 'cron' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Services', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(page.getByTestId('service-boot')).toHaveText('Yes');
    await expect(page.getByTestId('service-restart-policy')).toHaveText('When it fails');
    await expect(page.getByTestId('service-docs').getByRole('link')).toHaveAttribute(
      'href',
      'https://cron.example/',
    );
    await expect(page.getByTestId('service-memory-peak')).toContainText('8.58 MiB');
    await expect(page.getByTestId('service-failure')).toHaveCount(0);

    await page.getByTestId('service-stop').click();
    await page.getByTestId('service-confirm').click();
    await expect(page.getByTestId('service-action-status')).toHaveText('Stopped cron.');
    await expect(page.getByTestId('service-not-running')).toHaveText('It is not running.');
    await page.getByTestId('service-start').click();
    await expect(page.getByTestId('service-state')).toHaveText('running');
    await page.getByRole('link', { name: 'All Host Services' }).click();
    await expect(page).toHaveURL(/\/services$/);
  });

  test('says why one failed, and when there is no such Host Service', async ({ page }) => {
    await login(page);
    await page.goto('/services/zfs-check.service');
    await expect(page.getByTestId('service-failure-why')).toHaveText('It ended with an error');
    await expect(page.getByTestId('service-restarts')).toHaveText('5 times');
    await page.goto('/services/nothing.service');
    await expect(page.getByTestId('service-error')).toHaveText('No such Host Service');
  });

  test('offers nothing that works on a Protected Host Service, and says why', async ({ page }) => {
    await openServices(page);
    const ssh = row(page, 'ssh');
    await expect(ssh.getByTestId('service-stop')).toBeDisabled();
    await expect(ssh.getByTestId('service-restart')).toBeDisabled();
    await expect(ssh.getByTestId('service-reason')).toContainText('Protected: ');
    const response = await page.request.post('/api/host-services/ssh.service/stop', {
      headers: { origin: `http://127.0.0.1:${E2E_PORT}` },
    });
    expect(response.status()).toBe(403);
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`fits 360px and is accessible in ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 360, height: 800 });
      await openServices(page);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      await row(page, 'print').getByTestId('service-stop').click();
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      expect(await accessibilityProblems(page)).toEqual([]);
      await page.keyboard.press('Escape');
      await showWholePage(page);
      expect(await accessibilityProblems(page)).toEqual([]);
      for (const name of ['cron', 'zfs-check']) {
        await page.goto(`/services/${name}.service`);
        await expect(page.getByTestId('service-now')).toBeVisible();
        await showWholePage(page);
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        expect(await accessibilityProblems(page)).toEqual([]);
      }
    });
  }

  test('without the helper, lists what runs with no actions and says how to turn them on', async ({
    page,
  }) => {
    const port = 7791;
    const server = await startServer(port, true, { LOOKOUT_HOST_SERVICES_SOCKET: '' });
    try {
      const base = `http://127.0.0.1:${port}`;
      await login(page, base);
      await page.goto(`${base}/services`);
      await expect(page.getByTestId('service-name')).toHaveText(['cron', 'ssh']);
      await expect(row(page, 'cron').getByTestId('service-uptime')).toHaveText(/^Up 2d 23h/);
      await expect(row(page, 'cron').getByTestId('service-description')).toHaveText(
        'Scheduled jobs',
      );
      await expect(page.getByTestId('services-helper-off')).toContainText('failed are not shown');
      await expect(page.getByRole('group', { name: /Host Service Actions/ })).toHaveCount(0);
      await expect(page.getByTestId('service-stop')).toHaveCount(0);

      // On a Host Service's own page the note is under the Widgets, clear of the last of them.
      for (const width of [1280, 360]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`${base}/services/cron.service`);
        await expect(page.getByTestId('service-about')).toBeVisible();
        const note = page.getByTestId('services-helper-off');
        await expect(note).toBeVisible();
        await expect
          .poll(() =>
            note.evaluate((element) => {
              const widgets = [...document.querySelectorAll('.widget-grid > .widget')];
              const lowest = Math.max(...widgets.map((w) => w.getBoundingClientRect().bottom));
              return Math.round(element.getBoundingClientRect().top - lowest);
            }),
          )
          .toBeGreaterThanOrEqual(16);
      }
    } finally {
      await stopServer(server);
    }
  });
});
