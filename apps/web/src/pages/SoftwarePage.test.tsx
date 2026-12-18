import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SoftwareSnapshot } from '@lookout/shared';
import { SoftwarePage } from './SoftwarePage.tsx';

const SNAPSHOT: SoftwareSnapshot = {
  collectedAt: Date.parse('2026-12-18T12:00:00Z'),
  updates: 'checked',
  entries: [
    {
      id: 'os',
      name: 'Ubuntu',
      kind: 'system',
      source: 'os-release',
      sourceDetail: '/etc/os-release',
      versions: [{ version: '26.04.1', full: 'Ubuntu 26.04.1 LTS' }],
      state: null,
    },
    {
      id: 'node',
      name: 'Node.js',
      kind: 'runtime',
      source: 'nvm',
      sourceDetail: '/home/adrian/.nvm',
      versions: [
        { version: '26.13.1', full: 'v26.13.1', isDefault: true },
        { version: '24.11.0', full: 'v24.11.0' },
      ],
      state: null,
    },
    {
      id: 'npm',
      name: 'npm',
      kind: 'binary',
      source: 'nvm',
      sourceDetail: '/home/adrian/.nvm',
      versions: [{ version: '11.9.0', full: '11.9.0', with: 'Node 26.13.1', isDefault: true }],
      state: null,
    },
    {
      id: 'git',
      name: 'git',
      kind: 'binary',
      source: 'dpkg',
      sourceDetail: 'dpkg: git',
      versions: [
        {
          version: '2.53.0',
          full: '1:2.53.0-1ubuntu1',
          candidate: { version: '2.54.0', full: '1:2.54.0-1ubuntu1', newer: true },
        },
      ],
      state: null,
    },
    {
      id: 'openssh-server',
      name: 'OpenSSH server',
      kind: 'service',
      source: 'dpkg',
      sourceDetail: 'dpkg: openssh-server',
      versions: [
        {
          version: '10.2p1',
          full: '1:10.2p1-2ubuntu3.8',
          candidate: { version: '10.2p1', full: '1:10.2p1-2ubuntu3.9', newer: true },
        },
      ],
      state: 'running',
    },
    {
      id: 'ufw',
      name: 'ufw',
      kind: 'firewall',
      source: 'dpkg',
      sourceDetail: 'dpkg: ufw',
      versions: [
        {
          version: '0.36.2',
          full: '0.36.2-9build1',
          candidate: { version: '0.36.2', full: '0.36.2-9build1', newer: false },
        },
      ],
      state: 'disabled',
    },
  ],
};

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const entry = (id: string) =>
  screen.getAllByTestId('software-entry').find((row) => row.dataset.id === id)!;

describe('SoftwarePage', () => {
  it('lists each entry with its version, the full version in a tooltip, and its source', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json(SNAPSHOT)),
    );
    render(<SoftwarePage />);
    await screen.findAllByTestId('software-entry');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Software');
    expect(screen.getAllByTestId('software-name').map((n) => n.textContent)).toEqual([
      'Ubuntu',
      'Node.js',
      'npm',
      'git',
      'OpenSSH server',
      'ufw',
    ]);
    const git = within(entry('git')).getByTestId('software-number');
    expect(git.textContent).toBe('2.53.0');
    expect(git.getAttribute('title')).toBe('1:2.53.0-1ubuntu1');
    expect(within(entry('git')).getByTestId('software-source').textContent).toBe(
      'Source: dpkg · dpkg: git',
    );
    expect(screen.getByTestId('software-collected').textContent).toContain('kept for an hour');
    expect(screen.queryByTestId('software-updates-note')).toBeNull();
  });

  it("marks nvm's default and shows which Node an npm goes with", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json(SNAPSHOT)),
    );
    render(<SoftwarePage />);
    await screen.findAllByTestId('software-entry');
    const versions = within(entry('node')).getAllByTestId('software-version');
    expect(versions.map((v) => v.textContent)).toEqual(['26.13.1default', '24.11.0']);
    expect(within(entry('npm')).getByTestId('software-version').textContent).toBe(
      '11.9.0defaultwith Node 26.13.1',
    );
  });

  it('shows a pill only for services and the firewall', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json(SNAPSHOT)),
    );
    render(<SoftwarePage />);
    await screen.findAllByTestId('software-entry');
    expect(within(entry('openssh-server')).getByTestId('software-state').textContent).toBe(
      'running',
    );
    expect(within(entry('ufw')).getByTestId('software-state').textContent).toBe('disabled');
    for (const id of ['os', 'node', 'npm', 'git']) {
      expect(within(entry(id)).queryByTestId('software-state')).toBeNull();
    }
  });

  it('shows apt updates, with the full version when only the revision changed (#36)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json(SNAPSHOT)),
    );
    render(<SoftwarePage />);
    await screen.findAllByTestId('software-entry');
    expect(within(entry('git')).getByTestId('software-update').textContent).toBe(
      '↑ update available: 2.54.0',
    );
    expect(within(entry('openssh-server')).getByTestId('software-update').textContent).toBe(
      '↑ update available: 1:10.2p1-2ubuntu3.9',
    );
    // apt's newest is what is installed: marked latest, with no badge.
    expect(within(entry('ufw')).queryByTestId('software-update')).toBeNull();
    const latest = within(entry('ufw')).getByTestId('software-latest');
    expect(latest.textContent).toBe('latest');
    expect(latest.getAttribute('title')).toBe('0.36.2-9build1');
    expect(within(entry('os')).queryByTestId('software-latest')).toBeNull();
  });

  it('says why no updates are shown when apt lists are stale or missing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json({ ...SNAPSHOT, updates: 'stale' })),
    );
    render(<SoftwarePage />);
    expect((await screen.findByTestId('software-updates-note')).textContent).toContain(
      'over 30 days old',
    );
  });

  it('Refresh posts to the refresh endpoint and shows what it read', async () => {
    const refreshed: SoftwareSnapshot = {
      ...SNAPSHOT,
      collectedAt: SNAPSHOT.collectedAt + 60_000,
      entries: SNAPSHOT.entries.slice(0, 1),
    };
    const fetch = vi.fn((url: string, init?: RequestInit) =>
      init?.method === 'POST' ? json(refreshed) : json(SNAPSHOT),
    );
    vi.stubGlobal('fetch', fetch);
    render(<SoftwarePage />);
    await screen.findAllByTestId('software-entry');
    await userEvent.click(screen.getByTestId('software-refresh'));
    expect(fetch).toHaveBeenCalledWith(
      '/api/software/refresh',
      expect.objectContaining({ method: 'POST' }),
    );
    await vi.waitFor(() => expect(screen.getAllByTestId('software-entry')).toHaveLength(1));
  });

  it('shows an error when the list cannot be read', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => json({ error: 'Boom' }, 500)),
    );
    render(<SoftwarePage />);
    expect((await screen.findByTestId('software-error')).textContent).toBe('Boom');
  });
});
