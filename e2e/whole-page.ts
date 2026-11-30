import type { Page } from '@playwright/test';

/**
 * Makes the viewport as tall as the page, so axe sees every target in full. Otherwise a
 * target that happens to sit under the sticky footer counts as obscured (target-size),
 * which depends only on where the page is scrolled to, not on the page itself.
 */
export async function showWholePage(page: Page): Promise<void> {
  const size = page.viewportSize();
  if (!size) return;
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  if (height > size.height) await page.setViewportSize({ width: size.width, height });
}
