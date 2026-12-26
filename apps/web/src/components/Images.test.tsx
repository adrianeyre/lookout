import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DockerImage } from '@lookout/shared';
import type { ImagesState } from '../images.ts';
import { ImagesCard } from './Images.tsx';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const NGINX = `sha256:${'a1b2c3d4e5f6'.repeat(5)}abcd`;

const IMAGES: DockerImage[] = [
  {
    id: NGINX,
    name: 'nginx',
    tag: '1.27',
    createdAt: NOW - 2 * 86_400_000,
    sizeBytes: 52_428_800,
    usedBy: ['web'],
  },
  {
    id: NGINX,
    name: 'nginx',
    tag: 'latest',
    createdAt: NOW - 2 * 86_400_000,
    sizeBytes: 52_428_800,
    usedBy: ['web'],
  },
  {
    id: `sha256:${'f'.repeat(64)}`,
    name: null,
    tag: null,
    createdAt: null,
    sizeBytes: 1024,
    usedBy: [],
  },
];

const ok = (images = IMAGES): ImagesState => ({ status: 'ok', snapshot: { images } });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ImagesCard', () => {
  it('lists each Image’s name, tag, short ID, age and size', () => {
    render(<ImagesCard state={ok()} now={NOW} />);
    const rows = screen.getAllByTestId('image-row');
    expect(rows).toHaveLength(3);
    const first = within(rows[0]!);
    expect(first.getByTestId('image-name').textContent).toContain('nginx');
    expect(first.getByTestId('image-tag').textContent).toContain('1.27');
    expect(first.getByTestId('image-id').textContent).toMatch(/^a1b2c3d4e5f6$/);
    expect(first.getByTestId('image-created').textContent).toContain('2d 0h ago');
    expect(first.getByTestId('image-size').textContent).toContain('50.0 MiB');
    expect(screen.getByRole('columnheader', { name: 'Image ID' })).toBeTruthy();
  });

  it('shows <none> for an untagged Image, and a dash for an unknown creation time', () => {
    render(<ImagesCard state={ok()} now={NOW} />);
    const last = within(screen.getAllByTestId('image-row')[2]!);
    expect(last.getByTestId('image-name').textContent).toContain('<none>');
    expect(last.getByTestId('image-tag').textContent).toContain('<none>');
    expect(last.getByTestId('image-created').textContent).toContain('—');
  });

  it('counts distinct Images, not their tags', () => {
    render(<ImagesCard state={ok()} now={NOW} />);
    expect(screen.getByTestId('images-count').textContent).toMatch(/^2 Images, 3 names and tags\./);
  });

  it('says so when there are none, while loading, and on an error', () => {
    const { rerender } = render(<ImagesCard state={ok([])} now={NOW} />);
    expect(screen.getByTestId('images-none')).toBeTruthy();
    rerender(<ImagesCard state={{ status: 'loading' }} now={NOW} />);
    expect(screen.getByRole('status').textContent).toContain('Loading Images…');
    rerender(<ImagesCard state={{ status: 'error', message: 'Docker unavailable' }} now={NOW} />);
    expect(screen.getByRole('alert').textContent).toContain('Docker unavailable');
  });

  it('shows a solid green dot for an Image in use, naming its Containers, and none otherwise', () => {
    render(<ImagesCard state={ok()} now={NOW} />);
    const header = screen.getByRole('columnheader', { name: 'In use' });
    expect(header.querySelector('.visually-hidden')?.textContent).toBe('In use');
    const [used, , unused] = screen.getAllByTestId('image-in-use');
    expect(used!.querySelector('.image-in-use__dot')).not.toBeNull();
    expect(used!.textContent).toBe('In use by web');
    expect(unused!.querySelector('.image-in-use__dot')).toBeNull();
    expect(unused!.textContent).toBe('Not in use');
  });

  it('outlines only the Images no Container uses', () => {
    render(<ImagesCard state={ok()} now={NOW} />);
    const rows = screen.getAllByTestId('image-row');
    expect(rows.map((row) => row.classList.contains('unused'))).toEqual([false, false, true]);
  });

  it('offers Delete only for an Image no Container uses', () => {
    render(<ImagesCard state={ok()} now={NOW} />);
    const rows = screen.getAllByTestId('image-row');
    expect(within(rows[0]!).queryByTestId('image-delete')).toBeNull();
    expect(within(rows[2]!).getByTestId('image-delete')).toBeTruthy();
  });

  it('deletes only after the name is typed, then refreshes', async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ deleted: 'x' }))));
    vi.stubGlobal('fetch', fetch);
    const refresh = vi.fn();
    render(<ImagesCard state={ok()} now={NOW} refresh={refresh} />);
    await userEvent.click(screen.getByTestId('image-delete'));
    const dialog = screen.getByTestId('image-delete-dialog');
    const confirm = within(dialog).getByTestId('image-confirm-delete');
    expect(confirm).toHaveProperty('disabled', true);
    await userEvent.type(within(dialog).getByTestId('image-confirm-name'), 'ffffffffffff');
    await userEvent.click(confirm);
    expect(fetch).toHaveBeenCalledWith(
      `/api/images/${'f'.repeat(64)}/delete`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ confirmName: 'ffffffffffff' }),
      }),
    );
    expect((await screen.findByTestId('image-delete-result')).textContent).toBe(
      'Deleted ffffffffffff',
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('names every tag the delete takes with it', async () => {
    const both = IMAGES.slice(0, 2).map((image) => ({ ...image, usedBy: [] }));
    render(<ImagesCard state={ok(both)} now={NOW} />);
    await userEvent.click(screen.getAllByTestId('image-delete')[0]!);
    const dialog = screen.getByTestId('image-delete-dialog');
    expect(dialog.textContent).toContain('Type nginx:1.27 to confirm');
    expect(dialog.textContent).toContain('all 2 of its names and tags (nginx:1.27, nginx:latest)');
  });

  it("shows the server's refusal", async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(new Response(JSON.stringify({ error: 'In use by web' }), { status: 409 })),
      ),
    );
    render(<ImagesCard state={ok()} now={NOW} />);
    await userEvent.click(screen.getByTestId('image-delete'));
    await userEvent.type(screen.getByTestId('image-confirm-name'), 'ffffffffffff');
    await userEvent.click(screen.getByTestId('image-confirm-delete'));
    expect((await screen.findByRole('alert')).textContent).toBe('In use by web');
  });

  it('offers Delete all only when an Image is unused', () => {
    const { rerender } = render(<ImagesCard state={ok(IMAGES.slice(0, 2))} now={NOW} />);
    expect(screen.queryByTestId('images-delete-all')).toBeNull();
    rerender(<ImagesCard state={ok()} now={NOW} />);
    expect(screen.getByTestId('images-delete-all').textContent).toBe('Delete all unused Images');
  });

  it('deletes every unused Image once, after the phrase is typed, then refreshes', async () => {
    const other = `sha256:${'e'.repeat(64)}`;
    const images: DockerImage[] = [
      ...IMAGES,
      { id: other, name: 'old', tag: '1', createdAt: NOW, sizeBytes: 1, usedBy: [] },
      { id: other, name: 'old', tag: '2', createdAt: NOW, sizeBytes: 1, usedBy: [] },
    ];
    const fetch = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ deleted: 'x' }))));
    vi.stubGlobal('fetch', fetch);
    const refresh = vi.fn();
    render(<ImagesCard state={ok(images)} now={NOW} refresh={refresh} />);
    await userEvent.click(screen.getByTestId('images-delete-all'));
    const dialog = screen.getByTestId('images-all-delete-dialog');
    expect(dialog.textContent).toContain('2 Images no Container uses are deleted');
    const confirm = within(dialog).getByTestId('images-all-confirm-delete');
    expect(confirm).toHaveProperty('disabled', true);
    await userEvent.type(
      within(dialog).getByTestId('images-all-confirm-name'),
      'all unused Images',
    );
    await userEvent.click(confirm);
    expect((await screen.findByTestId('image-delete-result')).textContent).toBe('Deleted 2 Images');
    expect(fetch.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      `/api/images/${'f'.repeat(64)}/delete`,
      `/api/images/${'e'.repeat(64)}/delete`,
    ]);
    expect(fetch).toHaveBeenCalledWith(
      `/api/images/${'e'.repeat(64)}/delete`,
      expect.objectContaining({ body: JSON.stringify({ confirmName: 'old:1' }) }),
    );
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('skips an Image already gone and names one the server refused', async () => {
    const images: DockerImage[] = [
      ...IMAGES,
      {
        id: `sha256:${'e'.repeat(64)}`,
        name: 'old',
        tag: '1',
        createdAt: NOW,
        sizeBytes: 1,
        usedBy: [],
      },
    ];
    const responses = [
      new Response(JSON.stringify({ error: 'No such Image' }), { status: 404 }),
      new Response(JSON.stringify({ error: 'In use by job' }), { status: 409 }),
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(responses.shift()!)),
    );
    render(<ImagesCard state={ok(images)} now={NOW} />);
    await userEvent.click(screen.getByTestId('images-delete-all'));
    await userEvent.type(screen.getByTestId('images-all-confirm-name'), 'all unused Images');
    await userEvent.click(screen.getByTestId('images-all-confirm-delete'));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Deleted 0 Images; 1 could not be: old:1: In use by job',
    );
  });
});
