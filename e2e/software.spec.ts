import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { E2E_PORT, login, writeHostFile } from './server.ts';
import { showWholePage } from './whole-page.ts';

/** The fixture Host's Software (e2e/fixtures/host): dpkg status, apt lists, nvm, /proc. */
const entry = (page: Page, id: string) =>
  page.locator(`[data-testid="software-entry"][data-id="${id}"]`);

test.describe('Software page (#35, #36)', () => {
  test.afterEach(async () => {
    await writeHostFile(E2E_PORT, 'etc/ufw/ufw.conf', 'ENABLED=no\nLOGLEVEL=low\n');
  });

  test('is a top-level tab after Websites and deep-links to /software', async ({ page }) => {
    await login(page);
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link')).toHaveText([
      'Host',
      'Docker',
      'Services',
      'Websites',
      'Software',
    ]);
    await nav.getByRole('link', { name: 'Software' }).click();
    await expect(page).toHaveURL(/\/software$/);
    await expect(nav.getByRole('link', { name: 'Software' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await page.goto('/software');
    await expect(page.getByRole('heading', { level: 1, name: 'Software' })).toBeVisible();
  });

  test("lists the fixture Host's software and versions, and nothing about Docker", async ({
    page,
  }) => {
    await login(page);
    await page.goto('/software');
    await expect(page.getByTestId('software-name')).toHaveText([
      'Debian GNU/Linux',
      'Linux kernel',
      'Node.js',
      'npm',
      'pnpm',
      'Python 3',
      'git',
      'OpenSSH client',
      'OpenSSH server',
      'ufw',
    ]);
    await expect(entry(page, 'kernel').getByTestId('software-number')).toHaveText('6.12.48-1');
    const git = entry(page, 'git').getByTestId('software-number');
    await expect(git).toHaveText('2.53.0');
    await expect(git).toHaveAttribute('title', '1:2.53.0-1ubuntu1.2');
    await expect(entry(page, 'git').getByTestId('software-source')).toContainText('dpkg: git');
    await expect(entry(page, 'node').getByTestId('software-version')).toHaveText([
      '26.13.1default',
      '24.11.0',
    ]);
    await expect(entry(page, 'pnpm').getByTestId('software-number')).toHaveText('12.25.1');
    // docker-ce is installed on the fixture Host but never listed.
    await expect(
      page.getByTestId('software-entry').filter({ hasText: /docker|containerd/i }),
    ).toHaveCount(0);
    // gh and snapd are not installed on the fixture Host, so they are hidden.
    await expect(entry(page, 'gh')).toHaveCount(0);
    await expect(entry(page, 'snapd')).toHaveCount(0);
  });

  test('shows sshd running, ufw disabled, and the update apt offers', async ({ page }) => {
    await login(page);
    await page.goto('/software');
    await expect(entry(page, 'openssh-server').getByTestId('software-state')).toHaveText('running');
    await expect(entry(page, 'ufw').getByTestId('software-state')).toHaveText('disabled');
    await expect(entry(page, 'git').getByTestId('software-state')).toHaveCount(0);
    await expect(entry(page, 'git').getByTestId('software-update')).toHaveText(
      '↑ update available: 2.54.0',
    );
    await expect(entry(page, 'openssh-server').getByTestId('software-update')).toHaveCount(0);
    await expect(entry(page, 'openssh-server').getByTestId('software-latest')).toHaveText('latest');
  });

  test('answers from the cache until Refresh reads the Host again', async ({ page }) => {
    await login(page);
    await page.goto('/software');
    const ufw = entry(page, 'ufw').getByTestId('software-state');
    await expect(ufw).toHaveText(/disabled|enabled/);
    await page.waitForTimeout(10_500); // Refresh returns the cache within 10 s of a read.
    await page.getByTestId('software-refresh').click();
    await expect(ufw).toHaveText('disabled');

    await writeHostFile(E2E_PORT, 'etc/ufw/ufw.conf', 'ENABLED=yes\n');
    await page.reload();
    await expect(ufw).toHaveText('disabled');
    await page.waitForTimeout(10_500);
    await page.getByTestId('software-refresh').click();
    await expect(ufw).toHaveText('enabled');
  });

  test('fits 360px with no horizontal scroll and has no accessibility violations', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await login(page);
    await page.goto('/software');
    await expect(page.getByTestId('software-entry').first()).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await showWholePage(page);
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(results.violations.map((v) => `${v.id} ${JSON.stringify(v.nodes[0]?.target)}`)).toEqual(
      [],
    );
  });
});
