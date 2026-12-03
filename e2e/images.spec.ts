import { expect, test } from '@playwright/test';
import { E2E_PORT, dockerControl, login } from './server.ts';

/**
 * Images on the Docker page (ADR-0016). The fake Docker has redis tagged 7 and latest, an
 * untagged Image, and the Images its Containers were created from. Deleting one is undone after
 * each test (ADR-0017).
 */
test.afterEach(async () => {
  await dockerControl(E2E_PORT, 'reset');
});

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

test('an Image in use has a green dot; an unused one can be deleted with its name typed', async ({
  page,
}) => {
  await login(page);
  await page.getByRole('link', { name: 'Docker', exact: true }).click();
  const images = page.getByTestId('images');

  const used = images.locator('[data-testid="image-row"][data-in-use="true"]').first();
  await expect(used.locator('.image-in-use__dot')).toBeVisible();
  await expect(used.getByTestId('image-delete')).toHaveCount(0);

  const untagged = images.locator(`[data-testid="image-row"][data-id="sha256:${'d'.repeat(64)}"]`);
  await expect(untagged.locator('.image-in-use__dot')).toHaveCount(0);
  await untagged.getByTestId('image-delete').click();
  const dialog = page.getByTestId('image-delete-dialog');
  await expect(dialog.getByTestId('image-confirm-delete')).toBeDisabled();
  await dialog.getByTestId('image-confirm-name').fill('d'.repeat(12));
  await dialog.getByTestId('image-confirm-delete').click();

  await expect(images.getByTestId('image-delete-result')).toHaveText(`Deleted ${'d'.repeat(12)}`);
  await expect(untagged).toHaveCount(0);
});
