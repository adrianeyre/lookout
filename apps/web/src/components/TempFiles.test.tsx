import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TEMP_FILES_PATH,
  TEMP_PURGE_PATH,
  type TempFilesSnapshot,
  type TempPurgeResult,
} from '@lookout/shared';
import { TempFilesCard } from './TempFiles.tsx';

const NOW = Date.parse('2026-12-29T12:00:00Z');
const DAY = 24 * 60 * 60_000;
const MiB = 1024 ** 2;
const old = {
  path: '/tmp/<b>build</b>',
  folder: true,
  bytes: 300 * MiB,
  usedAt: NOW - 40 * DAY,
};
const newer = { path: '/tmp/a.log', folder: false, bytes: 20 * MiB, usedAt: NOW - 10 * DAY };
const full: TempFilesSnapshot = {
  helper: 'ok',
  error: null,
  report: {
    readAt: NOW,
    folders: [
      { path: '/tmp', count: 30, bytes: 400 * MiB },
      { path: '/var/tmp', count: 1, bytes: 112 * MiB },
    ],
    choices: [
      { days: 1, count: 25, bytes: 330 * MiB, largest: [old, newer] },
      { days: 7, count: 2, bytes: 320 * MiB, largest: [old, newer] },
      { days: 30, count: 1, bytes: 300 * MiB, largest: [old] },
    ],
    partial: false,
  },
};
const empty: TempFilesSnapshot = {
  ...full,
  report: {
    ...full.report!,
    folders: [{ path: '/tmp', count: 3, bytes: 5 * MiB }],
    choices: [1, 7, 30].map((days) => ({ days: days as 1, count: 0, bytes: 0, largest: [] })),
  },
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Answers the read with `snapshot` and a purge with `purge`; returns the purges asked for. */
function serve(snapshot: TempFilesSnapshot, purge: () => Response = () => json({}, 500)) {
  const asked: unknown[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    if (input === TEMP_FILES_PATH) return json(snapshot);
    expect(input).toBe(TEMP_PURGE_PATH);
    asked.push(JSON.parse(init?.body as string));
    return purge();
  });
  return asked;
}

describe('TempFilesCard', () => {
  it('shows what the folders hold and what a purge would free at each age', async () => {
    serve(full);
    render(<TempFilesCard now={NOW} />);
    expect((await screen.findByTestId('temp-total')).textContent).toBe('512 MiB');
    expect(screen.getAllByTestId('temp-folder').map((row) => row.textContent)).toEqual([
      '/tmp30400 MiB',
      '/var/tmp1112 MiB',
    ]);
    expect(screen.getByTestId('temp-due').textContent).toBe('Purging frees 320 MiB from 2 items.');
    await userEvent.selectOptions(screen.getByLabelText('Not used for'), '30 days');
    expect(screen.getByTestId('temp-due').textContent).toBe('Purging frees 300 MiB from 1 item.');
  });

  it('asks first, naming the largest as text, and Cancel deletes nothing', async () => {
    const asked = serve(full);
    render(<TempFilesCard now={NOW} />);
    await userEvent.selectOptions(await screen.findByLabelText('Not used for'), '1 day');
    await userEvent.click(screen.getByTestId('temp-purge'));
    const dialog = within(screen.getByTestId('temp-dialog'));
    expect(dialog.getByRole('heading').textContent).toBe('Purge 25 items, 330 MiB?');
    expect(dialog.getByTestId('temp-items').textContent).toContain(
      '/tmp/<b>build</b>/ 300 MiB, last used 40d',
    );
    expect(dialog.getByTestId('temp-more').textContent).toBe('And 23 smaller.');
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('temp-dialog')).toBeNull();
    expect(asked).toEqual([]);
  });

  it('purges the chosen age, then shows what was freed and what is left', async () => {
    const result: TempPurgeResult = { count: 2, bytes: 320 * MiB, failed: 1, snapshot: empty };
    const asked = serve(full, () => json(result));
    render(<TempFilesCard now={NOW} />);
    await userEvent.click(await screen.findByTestId('temp-purge'));
    await userEvent.click(screen.getByTestId('temp-confirm'));
    expect(asked).toEqual([{ olderThanDays: 7 }]);
    await vi.waitFor(() =>
      expect(screen.getByTestId('temp-status').textContent).toBe(
        'Purged 2 items, 320 MiB freed. 1 item could not be deleted.',
      ),
    );
    expect(screen.getByTestId('temp-total').textContent).toBe('5.00 MiB');
    expect(screen.getByTestId('temp-due').textContent).toBe('Nothing has gone unused for 7 days.');
    expect(screen.getByTestId<HTMLButtonElement>('temp-purge').disabled).toBe(true);
  });

  it('says why a purge failed', async () => {
    serve(full, () => json({ error: 'Docker cannot say' }, 503));
    render(<TempFilesCard now={NOW} />);
    await userEvent.click(await screen.findByTestId('temp-purge'));
    await userEvent.click(screen.getByTestId('temp-confirm'));
    expect((await screen.findByRole('alert')).textContent).toBe('Purge failed: Docker cannot say');
  });

  it('without the helper, says how to add it and offers no purge', async () => {
    serve({ helper: 'off', report: null, error: null });
    render(<TempFilesCard now={NOW} />);
    expect(
      (await screen.findByRole('link', { name: 'How to add it' })).getAttribute('href'),
    ).toMatch(/#temporary-files$/);
    expect(screen.queryByTestId('temp-purge')).toBeNull();
  });

  it('says when the helper cannot be reached, and when not all could be read', async () => {
    serve({ helper: 'unreachable', report: null, error: 'It cannot be reached.' });
    render(<TempFilesCard now={NOW} />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/^It cannot be reached\./);
    cleanup();
    vi.restoreAllMocks();
    serve({ ...full, report: { ...full.report!, partial: true } });
    render(<TempFilesCard now={NOW} />);
    expect(await screen.findByTestId('temp-partial')).toBeTruthy();
  });
});
