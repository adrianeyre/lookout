import { act, cleanup, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FolderDetail } from '@lookout/shared';
import { LiveClient, LiveContext } from '../live.ts';
import { FakeEventSource } from '../test-support.ts';
import { FoldersPage, foldersBetween } from './FoldersPage.tsx';

const GiB = 1024 ** 3;

function detail(overrides: Partial<FolderDetail> & { path: string }): FolderDetail {
  return {
    bytes: 100 * GiB,
    mountPoint: '/',
    device: '/dev/sda1',
    diskBytes: 1000 * GiB,
    diskUsedBytes: 400 * GiB,
    children: [],
    otherBytes: 0,
    mounts: [],
    scannedAt: 1,
    partial: false,
    unreadable: 0,
    ...overrides,
  };
}

const DETAILS: Record<string, FolderDetail> = {
  '/var': detail({ path: '/var', bytes: 200 * GiB }),
  '/var/lib': detail({
    path: '/var/lib',
    bytes: 150 * GiB,
    children: [
      { name: 'docker', path: '/var/lib/docker', bytes: 120 * GiB, hasDetail: true },
      { name: 'apt', path: '/var/lib/apt', bytes: 2 * GiB, hasDetail: false },
    ],
    otherBytes: 28 * GiB,
    mounts: [{ path: '/var/lib/data', usedBytes: 5 * GiB }],
  }),
};

function withLive(children: ReactNode) {
  const client = new LiveClient({
    onExpired: () => undefined,
    createEventSource: (url) => new FakeEventSource(url) as unknown as EventSource,
    checkSession: () => Promise.resolve(true),
  });
  client.connect();
  return <LiveContext.Provider value={client}>{children}</LiveContext.Provider>;
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const path = new URL(url, 'http://x').searchParams.get('path')!;
      const body = DETAILS[path];
      return Promise.resolve(
        body
          ? new Response(JSON.stringify(body))
          : new Response(JSON.stringify({ error: 'No size' }), { status: 404 }),
      );
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('foldersBetween', () => {
  it('steps from the top down', () => {
    expect(foldersBetween('/', '/var/lib')).toEqual(['/', '/var', '/var/lib']);
    expect(foldersBetween('/srv/data', '/srv/data/a')).toEqual(['/srv/data', '/srv/data/a']);
    expect(foldersBetween('/srv', '/srv')).toEqual(['/srv']);
  });
});

describe('FoldersPage', () => {
  it('lists subfolders largest first, each with bars for the disc, the top level and itself', async () => {
    render(withLive(<FoldersPage path="/var/lib" top="/var" />));
    const rows = await screen.findAllByTestId('subfolder');
    expect(rows.map((r) => within(r).getByTestId('subfolder-name').textContent)).toEqual([
      'docker/',
      'apt/',
    ]);
    expect(within(rows[0]!).getByTestId('subfolder-size').textContent).toBe('120 GiB');
    await act(async () => undefined);
    const bars = within(rows[0]!)
      .getAllByTestId('size-bar')
      .map((bar) => bar.getAttribute('aria-label'));
    expect(bars).toEqual([
      'Server disc /dev/sda1: 1000 GiB',
      'Top level /var: 200 GiB',
      '/var/lib/docker: 120 GiB',
    ]);
    // A subfolder the scan kept opens in turn, keeping the top level; one it did not, does not.
    expect(within(rows[0]!).getByRole('link').getAttribute('href')).toBe(
      '/folders?path=%2Fvar%2Flib%2Fdocker&top=%2Fvar',
    );
    expect(within(rows[1]!).queryByRole('link')).toBeNull();
    expect(screen.getByTestId('folders-page-other').textContent).toContain('28.0 GiB');
    expect(screen.getByTestId('folders-page-mounts').textContent).toContain('/var/lib/data');
    expect(screen.getAllByTestId('folders-crumb').map((c) => c.textContent)).toEqual(['/', '/var']);
  });

  it('says why a folder has no size', async () => {
    render(withLive(<FoldersPage path="/home/me" top={null} />));
    expect((await screen.findByTestId('folders-page-error')).textContent).toContain(
      'The latest scan has no size for this folder',
    );
  });
});
