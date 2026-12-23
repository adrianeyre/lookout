import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SiteLog } from '@lookout/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SiteLogCard, logEmptyText } from './SiteLog.tsx';

const ID = '0123456789abcdef';
const LOG: SiteLog = {
  source: 'ok',
  truncated: false,
  entries: [
    {
      ts: Date.parse('2026-12-23T12:00:00Z'),
      ip: '192.0.2.7',
      method: 'GET',
      path: '/wp-login.php',
      query: true,
      status: 404,
      durationMs: 1,
      userAgent: 'curl/8.5.0',
      bot: true,
    },
  ],
};

const answer = (body: unknown, status = 200) =>
  vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

afterEach(() => vi.unstubAllGlobals());

describe('SiteLogCard', () => {
  it('lists requests with their status, path, address and user agent', async () => {
    vi.stubGlobal('fetch', answer(LOG));
    render(<SiteLogCard id={ID} />);
    const text = (await screen.findByTestId('site-log-row')).textContent;
    for (const part of ['404', 'GET /wp-login.php?…', '192.0.2.7', 'Bot · curl/8.5.0']) {
      expect(text).toContain(part);
    }
    expect(screen.getByTestId('site-log-status').textContent).toBe('1 request');
  });

  it('asks again on Refresh, and for errors only', async () => {
    const fetch = answer(LOG);
    vi.stubGlobal('fetch', fetch);
    render(<SiteLogCard id={ID} />);
    await screen.findByTestId('site-log-row');
    await userEvent.click(screen.getByTestId('site-log-refresh'));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Errors only' }));
    await waitFor(() =>
      expect(fetch).toHaveBeenLastCalledWith(
        `/api/stats/sites/${ID}/log?filter=errors`,
        expect.anything(),
      ),
    );
  });

  it('says why it is empty, and when only part was searched', async () => {
    vi.stubGlobal('fetch', answer({ source: 'no-entries', entries: [], truncated: true }));
    render(<SiteLogCard id={ID} />);
    expect((await screen.findByTestId('site-log-empty')).textContent).toBe(
      logEmptyText('no-entries', 'all'),
    );
    expect(screen.getByTestId('site-log').textContent).toContain('only the newest part');
  });

  it('shows a failure', async () => {
    vi.stubGlobal('fetch', answer({ error: 'No such Hosted Site' }, 404));
    render(<SiteLogCard id={ID} />);
    expect((await screen.findByTestId('site-log-error')).textContent).toBe('No such Hosted Site');
  });
});
