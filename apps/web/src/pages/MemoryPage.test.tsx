import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MemoryDetail } from '@lookout/shared';
import { MemoryPage } from './MemoryPage.tsx';

const MiB = 1024 ** 2;
const DETAIL: MemoryDetail = {
  totalBytes: 1000 * MiB,
  usedBytes: 500 * MiB,
  parts: [
    { key: 'apps', name: 'Programs', bytes: 400 * MiB, description: 'a' },
    { key: 'shared', name: 'Shared memory', bytes: 40 * MiB, description: 'b' },
    { key: 'cache', name: 'Cache', bytes: 340 * MiB, description: 'c' },
    { key: 'kernel', name: 'Kernel', bytes: 120 * MiB, description: 'd' },
    { key: 'free', name: 'Free', bytes: 100 * MiB, description: 'e' },
  ],
  processes: [
    { name: 'postgres', container: 'db', count: 3, bytes: 300 * MiB },
    { name: 'sshd', container: null, count: 1, bytes: 20 * MiB },
  ],
  unreadable: 2,
  readAt: 1,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('MemoryPage', () => {
  it('shows what uses the memory, and each program against the server and what is in use', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(JSON.stringify(DETAIL)))),
    );
    render(<MemoryPage />);
    const rows = await screen.findAllByTestId('memory-process');
    expect(screen.getByTestId('memory-page-used').textContent).toBe('500 MiB');
    expect(screen.getAllByTestId('memory-part')).toHaveLength(5);
    expect(within(rows[0]!).getByTestId('memory-process-name').textContent).toBe('postgres × 3');
    expect(rows[0]!.textContent).toContain('In Container db');
    expect(rows[1]!.textContent).toContain('On the Host');
    expect(
      within(rows[0]!)
        .getAllByTestId('size-bar')
        .map((bar) => bar.getAttribute('aria-label')),
    ).toEqual(['Server memory: 1000 MiB', 'In use: 500 MiB', 'postgres: 300 MiB']);
    expect(screen.getByTestId('memory-unreadable').textContent).toContain('2 processes');
  });

  it('pointing at a part of the bar highlights its row', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(JSON.stringify(DETAIL)))),
    );
    render(<MemoryPage />);
    const bars = await screen.findAllByTestId('memory-part-bar');
    fireEvent.pointerEnter(bars[2]!, { pointerType: 'mouse' });
    const rows = screen.getAllByTestId('memory-part');
    expect(rows.map((r) => r.dataset.highlight)).toEqual(['off', 'off', 'on', 'off', 'off']);
  });
});
