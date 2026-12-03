import { expect, test } from '@playwright/test';
import { login } from './server.ts';

/**
 * Images on the Docker page (ADR-0016). The fake Docker has redis tagged 7 and latest, an
 * untagged Image, and the Images its Containers were created from.
 */
test('the Docker page lists every Image with its name, tag, ID, age and size', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: 'Docker', exact: true }).click();
  await expect(page).toHaveURL(/\/containers$/);

  const images = page.getByTestId('images');
  const redis = images.locator(`[data-testid="image-row"][data-id="sha256:${'b'.repeat(64)}"]`);
  await expect(redis).toHaveCount(2);
  await expect(redis.first().getByTestId('image-name')).toHaveText('redis');
  await expect(redis.first().getByTestId('image-tag')).toHaveText('7');
  await expect(redis.first().getByTestId('image-id')).toHaveText('b'.repeat(12));
  await expect(redis.first().getByTestId('image-created')).toContainText('ago');
  await expect(redis.first().getByTestId('image-size')).toHaveText('39.1 MiB');

  const untagged = images.locator(`[data-testid="image-row"][data-id="sha256:${'d'.repeat(64)}"]`);
  await expect(untagged.getByTestId('image-name')).toHaveText('<none>');
  await expect(untagged.getByTestId('image-tag')).toHaveText('<none>');
});
