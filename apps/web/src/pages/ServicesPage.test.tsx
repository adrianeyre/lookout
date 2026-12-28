import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HostService, HostServicesSnapshot } from '@lookout/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SERVICES_POLL_MS, ServicesPage } from './ServicesPage.tsx';

const NOW = Date.now();

function service(name: string, overrides: Partial<HostService> = {}): HostService {
  return {
    name: `${name}.service`,
    description: `About ${name}`,
    state: 'running',
    startedAt: NOW - (3 * 3600 + 5 * 60) * 1000 - 500,
    memoryBytes: 12 * 1024 ** 2,
    cpuPercent: 1.5,
    warnings: [],
    sockets: [],
    alsoStops: [],
    alsoRestarts: [],
    protected: false,
    refused: {},
    ...overrides,
  };
}
const snapshot = (
  services: HostService[],
  overrides: Partial<HostServicesSnapshot> = {},
): HostServicesSnapshot => ({
  unavailable: null,
  helper: 'ok',
  services,
  readAt: NOW,
  ...overrides,
});

const PRINT = service('print', {
  sockets: ['print.socket'],
  alsoStops: ['print-web.service'],
  alsoRestarts: ['print-web.service'],
});
const down = { state: 'stopped', startedAt: null, memoryBytes: null, cpuPercent: null } as const;

/** Answers GETs with `current` and POSTs with `post`, and records what was asked. */
function serve(current: HostServicesSnapshot, post?: () => Response | Promise<Response>) {
  const state = { current, gets: 0, posts: [] as string[] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        state.posts.push(url);
        return post!();
      }
      state.gets += 1;
      return new Response(JSON.stringify(state.current));
    }),
  );
  return state;
}

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const row = async (name: string) =>
  (await screen.findAllByTestId('service-row')).find(
    (element) => element.dataset.name === `${name}.service`,
  )!;

function setVisibility(value: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setVisibility('visible');
  localStorage.clear();
});

describe('ServicesPage', () => {
  it('shows each Host Service’s name, description, state, uptime, memory and CPU', async () => {
    serve(
      snapshot([
        service('broken', { ...down, state: 'failed' }),
        service('cron'),
        service('odd', { startedAt: null, memoryBytes: null, cpuPercent: null }),
      ]),
    );
    render(<ServicesPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Host Services' })).toBeTruthy();
    const cron = within(await row('cron'));
    expect(cron.getByTestId('service-name').textContent).toBe('cron');
    expect(cron.getByTestId('service-description').textContent).toBe('About cron');
    expect(cron.getByTestId('service-uptime').textContent).toBe('Up 3h 5m');
    expect(cron.getByTestId('service-cpu').textContent).toBe('CPU 1.5%');
    expect(cron.getByTestId('service-memory').textContent).toBe('Mem 12.0 MiB');
    // A failed one is marked by an icon and the word, not colour alone.
    expect(within(await row('broken')).getByTestId('service-state').textContent).toBe('⚑ failed');
    const odd = await row('odd');
    expect(odd.textContent).toContain('Up unknown');
    expect(odd.textContent).toContain('CPU unknown');
    expect(odd.textContent).toContain('Mem unknown');
  });

  it('filters by name and description, and says when nothing matches', async () => {
    serve(snapshot([service('cron', { description: 'Scheduled jobs' }), service('web')]));
    render(<ServicesPage />);
    await row('cron');
    const filter = screen.getByLabelText('Filter');
    await userEvent.type(filter, 'SCHEDULED');
    expect(screen.getAllByTestId('service-name').map((e) => e.textContent)).toEqual(['cron']);
    expect(screen.getByTestId('services-count').textContent).toBe('Showing 1 of 2 Host Services');
    await userEvent.type(filter, 'x');
    expect(screen.getByTestId('services-empty').textContent).toBe('No Host Services match.');
  });

  it('links each to its own page, apart from its buttons', async () => {
    serve(snapshot([service('cron')]));
    render(<ServicesPage />);
    const link = within(await row('cron')).getByRole('link', { name: 'cron' });
    expect(link.getAttribute('href')).toBe('/services/cron.service');
    expect(within(link).queryByRole('button')).toBeNull();
  });

  it('sorts by CPU or memory with failed ones still first, and remembers it', async () => {
    serve(
      snapshot([
        service('broken', { ...down, state: 'failed' }),
        service('a', { cpuPercent: null, memoryBytes: 5 }),
        service('b', { cpuPercent: 1, memoryBytes: 9 }),
        service('c', { cpuPercent: 7, memoryBytes: 1 }),
      ]),
    );
    const names = () => screen.getAllByTestId('service-name').map((e) => e.textContent);
    const { unmount } = render(<ServicesPage />);
    await row('a');
    const sort = screen.getByLabelText('Sort by');
    expect(names()).toEqual(['broken', 'a', 'b', 'c']);
    await userEvent.selectOptions(sort, 'Memory');
    expect(names()).toEqual(['broken', 'b', 'a', 'c']);
    await userEvent.selectOptions(sort, 'CPU');
    expect(names()).toEqual(['broken', 'c', 'b', 'a']);
    unmount();
    render(<ServicesPage />);
    await row('a');
    expect(names()).toEqual(['broken', 'c', 'b', 'a']);
  });

  it('warns in words of one that ran out of memory or is near its limit', async () => {
    serve(
      snapshot([
        service('cron'),
        service('big', { warnings: ['out-of-memory', 'near-memory-limit'] }),
      ]),
    );
    render(<ServicesPage />);
    const badges = within(await row('big')).getAllByTestId('service-warning');
    expect(badges.map((e) => e.textContent)).toEqual([
      '▲Ran out of memory',
      '▲Near its memory limit',
    ]);
    expect(within(await row('cron')).queryByTestId('service-warning')).toBeNull();
  });

  it('shows a hostile name and description as text', async () => {
    const text = '<img src=x onerror=alert(1)>';
    serve(snapshot([service('cron', { description: text, refused: { stop: text } })]));
    render(<ServicesPage />);
    const cron = await row('cron');
    expect(within(cron).getByTestId('service-description').textContent).toBe(text);
    expect(document.querySelector('img')).toBeNull();
  });

  it('without the helper, has no actions and says how to turn them on', async () => {
    serve(snapshot([service('cron')], { helper: 'off' }));
    render(<ServicesPage />);
    const note = await screen.findByTestId('services-helper-off');
    expect(note.textContent).toMatch(/Actions are off.*failed are not shown/);
    expect(within(note).getByRole('link').getAttribute('href')).toMatch(/lookout#host-services$/);
    expect(within(await row('cron')).queryAllByRole('button')).toEqual([]);
    expect(screen.queryByTestId('services-helper-unreachable')).toBeNull();
  });

  it('says separately when the helper is set up but unreachable', async () => {
    serve(snapshot([service('cron')], { helper: 'unreachable' }));
    render(<ServicesPage />);
    expect((await screen.findByTestId('services-helper-unreachable')).textContent).toMatch(
      /not answering/,
    );
    expect(screen.queryByTestId('services-helper-off')).toBeNull();
    expect(within(await row('cron')).queryAllByRole('button')).toEqual([]);
  });

  it('says why a Host has none', async () => {
    serve(snapshot([], { unavailable: 'This Host does not run systemd.' }));
    render(<ServicesPage />);
    expect((await screen.findByTestId('services-unavailable')).textContent).toBe(
      'This Host does not run systemd.',
    );
  });

  it('asks every 5 s, not while the tab is hidden, and not once the page is left', async () => {
    vi.useFakeTimers();
    const state = serve(snapshot([service('cron')]));
    const { unmount } = render(<ServicesPage />);
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    await pass(0);
    expect(state.gets).toBe(1);
    await pass(SERVICES_POLL_MS);
    expect(state.gets).toBe(2);
    setVisibility('hidden');
    await pass(10 * SERVICES_POLL_MS);
    expect(state.gets).toBe(2);
    act(() => setVisibility('visible'));
    await pass(0);
    expect(state.gets).toBe(3);
    unmount();
    await pass(10 * SERVICES_POLL_MS);
    expect(state.gets).toBe(3);
  });
});

describe('Host Service Actions', () => {
  it('offers Stop and Restart when running, Start when stopped or failed, and never Kill', async () => {
    serve(
      snapshot([
        service('failed', { ...down, state: 'failed' }),
        service('cron'),
        service('off', down),
      ]),
    );
    render(<ServicesPage />);
    const buttons = async (name: string) =>
      within(await row(name))
        .getAllByRole('button')
        .map((button) => button.textContent);
    expect(await buttons('cron')).toEqual(['Stop: cron', 'Restart: cron']);
    expect(await buttons('off')).toEqual(['Start: off']);
    expect(await buttons('failed')).toEqual(['Start: failed']);
    expect(document.body.textContent).not.toMatch(/kill/i);
  });

  it('asks before Stop, naming what stops too, then shows progress and the new state', async () => {
    let finish!: (response: Response) => void;
    const state = serve(
      snapshot([PRINT, service('print-web')]),
      () => new Promise<Response>((resolve) => (finish = resolve)),
    );
    render(<ServicesPage />);
    await userEvent.click(within(await row('print')).getByTestId('service-stop'));
    const dialog = screen.getByTestId('service-dialog');
    expect(within(dialog).getByTestId('service-dialog-sockets').textContent).toContain(
      'print.socket',
    );
    expect(within(dialog).getByTestId('service-dialog-also').textContent).toContain('print-web');
    expect(dialog.textContent).toContain('until the next boot');
    expect(state.posts).toEqual([]);

    await userEvent.click(within(dialog).getByTestId('service-confirm'));
    expect(state.posts).toEqual(['/api/host-services/print.service/stop']);
    const status = within(await row('print')).getByRole('status');
    expect(status.textContent).toContain('Stopping print…');
    // One at a time: every other action waits.
    for (const button of screen.getAllByTestId('service-restart')) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
    const after = snapshot([{ ...PRINT, ...down }], { readAt: NOW + 1 });
    finish(answer({ action: 'stop', name: 'print.service', snapshot: after }));
    await waitFor(() => expect(status.textContent).toBe('Stopped print.'));
    // Without another GET: the answer holds the new state.
    expect(state.gets).toBe(1);
    expect((await row('print')).dataset.state).toBe('stopped');
    expect(document.activeElement?.textContent).toBe('Start: print');
  });

  it('asks before Restart, and Cancel does nothing', async () => {
    const state = serve(snapshot([PRINT]));
    render(<ServicesPage />);
    await userEvent.click(within(await row('print')).getByTestId('service-restart'));
    const dialog = screen.getByTestId('service-dialog');
    expect(dialog.textContent).toContain('print-web');
    expect(dialog.textContent).not.toContain('print.socket');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('service-dialog')).toBeNull();
    expect(state.posts).toEqual([]);
  });

  it('runs Start at once, and shows and announces its error', async () => {
    const state = serve(snapshot([service('off', down)]), () =>
      answer({ error: 'systemd could not start it.' }, 502),
    );
    render(<ServicesPage />);
    await userEvent.click(within(await row('off')).getByTestId('service-start'));
    expect(screen.queryByTestId('service-dialog')).toBeNull();
    expect(state.posts).toEqual(['/api/host-services/off.service/start']);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Start off failed: systemd could not start it.');
  });

  it('disables what the helper refuses, with the reason', async () => {
    const why = 'Protected: it is a way back in to the Host.';
    serve(
      snapshot([
        service('ssh', { protected: true, refused: { start: why, stop: why, restart: why } }),
      ]),
    );
    render(<ServicesPage />);
    const ssh = await row('ssh');
    const stop = within(ssh).getByTestId<HTMLButtonElement>('service-stop');
    expect(stop.disabled).toBe(true);
    expect(within(ssh).getByTestId<HTMLButtonElement>('service-restart').disabled).toBe(true);
    const note = within(ssh).getByTestId('service-reason');
    expect(note.textContent).toBe(why);
    expect(stop.getAttribute('aria-describedby')).toBe(note.id);
  });

  it('keeps an action’s answer over a poll that began before it ended', async () => {
    vi.useFakeTimers();
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const state = serve(snapshot([service('off', down)]), () =>
      answer({
        action: 'start',
        name: 'off.service',
        snapshot: snapshot([service('off')], { readAt: NOW + 10 }),
      }),
    );
    render(<ServicesPage />);
    await pass(0);
    fireEvent.click(screen.getByTestId('service-start'));
    await pass(0);
    expect(screen.getByTestId('service-row').dataset.state).toBe('running');
    state.current = snapshot([service('off', down)], { readAt: NOW + 5 });
    await pass(SERVICES_POLL_MS);
    expect(state.gets).toBe(2);
    expect(screen.getByTestId('service-row').dataset.state).toBe('running');
    state.current = snapshot([service('off', down)], { readAt: NOW + 20 });
    await pass(SERVICES_POLL_MS);
    expect(screen.getByTestId('service-row').dataset.state).toBe('stopped');
  });
});
