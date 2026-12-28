import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HostService, HostServiceDetail } from '@lookout/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServicePage } from './ServicePage.tsx';

const NOW = Date.now();
const CRON: HostService = {
  name: 'cron.service',
  description: 'Scheduled jobs',
  state: 'running',
  startedAt: NOW - 3_600_000 - 500,
  memoryBytes: 12 * 1024 ** 2,
  cpuPercent: 1.5,
  warnings: [],
  sockets: [],
  alsoStops: [],
  alsoRestarts: [],
  protected: false,
  refused: {},
};
const down = { state: 'stopped', startedAt: null, memoryBytes: null, cpuPercent: null } as const;
const DETAIL: HostServiceDetail = {
  service: CRON,
  listed: true,
  helper: 'ok',
  usage: {
    memoryPeakBytes: 20 * 1024 ** 2,
    swapBytes: null,
    readBytes: 0,
    writtenBytes: 2048,
    tasks: 3,
    tasksPeak: 4,
  },
  health: {
    outOfMemoryKills: 2,
    memoryLimitBytes: null,
    taskLimit: null,
    pressure: { cpu: 0, memory: 1.25, io: null },
  },
  about: {
    startsAtBoot: 'on-demand',
    restart: 'on-failure',
    user: 'root',
    temporaryUser: false,
    package: 'cron',
    unitFile: '/usr/lib/systemd/system/cron.service',
    documentation: ['man:cron(8)', 'https://cron.example/', 'javascript:alert(1)'],
  },
  systemd: { subState: 'running', restarts: 2, failure: null },
  readAt: NOW,
};

function serve(first: HostServiceDetail, post?: () => Response) {
  const state = { current: first, urls: [] as string[], posts: [] as string[] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        state.posts.push(url);
        return post!();
      }
      state.urls.push(url);
      return new Response(JSON.stringify(state.current));
    }),
  );
  return state;
}
const show = async () => {
  render(<ServicePage name="cron.service" />);
  await screen.findByTestId('service-now');
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('ServicePage', () => {
  it('shows what it uses, its health and what it is, and leaves out what is not known', async () => {
    const state = serve(DETAIL);
    await show();
    expect(state.urls).toEqual(['/api/host-services/cron.service']);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('cron');
    expect(screen.getByTestId('service-uptime').textContent).toMatch(/^1h 0m, since /);
    expect(screen.getByTestId('service-restarts').textContent).toBe('2 times');
    const usage = screen.getByTestId('service-usage').textContent;
    expect(usage).toContain('20.0 MiB, cached files included');
    expect(usage).toContain('Written to disc2.00 KiB');
    expect(usage).not.toContain('Swap');
    const health = screen.getByTestId('service-health').textContent;
    expect(health).toContain('Killed for want of memory2 times');
    expect(health).toContain('Waiting for memory1.3% of the last minute');
    expect(health).not.toMatch(/limit|CPU|discs/);
    expect(screen.getByTestId('service-boot').textContent).toBe('When something needs it');
    expect(screen.getByTestId('service-restart-policy').textContent).toBe('When it fails');
    expect(screen.queryByTestId('service-failure')).toBeNull();
  });

  it('links only web addresses in the documentation', async () => {
    serve(DETAIL);
    await show();
    const docs = within(screen.getByTestId('service-docs'));
    expect(docs.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual([
      'https://cron.example/',
    ]);
    expect(docs.getByText('Manual page cron(8)')).toBeTruthy();
    expect(docs.getByText('javascript:alert(1)')).toBeTruthy();
  });

  it('says why one failed', async () => {
    serve({
      ...DETAIL,
      service: { ...CRON, ...down, state: 'failed' },
      usage: null,
      health: null,
      systemd: {
        subState: 'failed',
        restarts: 5,
        failure: { result: 'signal', exitCode: null, signal: 9 },
      },
    });
    await show();
    const failure = screen.getByTestId('service-failure').textContent;
    expect(failure).toContain('It was killed');
    expect(failure).toContain('9 (SIGKILL)');
    expect(failure).not.toContain('Exit code');
    expect(screen.queryByTestId('service-usage')).toBeNull();
  });

  it('without the helper, has no actions, and does not claim a stopped one did not fail', async () => {
    serve({
      ...DETAIL,
      service: { ...CRON, ...down },
      listed: false,
      helper: 'off',
      usage: null,
      health: null,
      systemd: null,
    });
    await show();
    expect(screen.getByTestId('service-not-running').textContent).toMatch(/cannot tell whether/);
    expect(screen.queryByTestId('service-state')).toBeNull();
    expect(screen.queryByTestId('service-start')).toBeNull();
    expect(screen.getByTestId('services-helper-off')).toBeTruthy();
    expect(screen.getByTestId('service-about')).toBeTruthy();
  });

  it('never offers Start for one the list does not have', async () => {
    const off = { ...DETAIL, service: { ...CRON, ...down }, usage: null, health: null };
    serve({ ...off, listed: false });
    await show();
    expect(screen.queryByTestId('service-start')).toBeNull();
    cleanup();
    serve(off);
    await show();
    expect(screen.getByTestId('service-start')).toBeTruthy();
  });

  it('stops it once confirmed, then shows it stopped and asks again', async () => {
    const stopped = { ...CRON, ...down };
    const state = serve(DETAIL, () => {
      state.current = {
        ...DETAIL,
        service: stopped,
        usage: null,
        health: null,
        systemd: null,
        readAt: NOW + 5,
      };
      const snapshot = { unavailable: null, helper: 'ok', services: [stopped], readAt: NOW + 5 };
      return new Response(JSON.stringify({ action: 'stop', name: CRON.name, snapshot }));
    });
    await show();
    await userEvent.click(screen.getByTestId('service-stop'));
    expect(state.posts).toEqual([]);
    await userEvent.click(screen.getByTestId('service-confirm'));
    expect(state.posts).toEqual(['/api/host-services/cron.service/stop']);
    await waitFor(() => expect(screen.getByTestId('service-state').textContent).toBe('stopped'));
    expect(screen.getByTestId('service-action-status').textContent).toBe('Stopped cron.');
    expect(screen.queryByTestId('service-usage')).toBeNull();
    await waitFor(() => expect(state.urls).toHaveLength(2));
  });

  it('says when there is none, with a way back', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"No such Host Service"}', { status: 404 })),
    );
    render(<ServicePage name="gone.service" />);
    expect((await screen.findByRole('alert')).textContent).toBe('No such Host Service');
    expect(screen.getByRole('link').getAttribute('href')).toBe('/services');
  });
});
