import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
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
  },
  {
    id: NGINX,
    name: 'nginx',
    tag: 'latest',
    createdAt: NOW - 2 * 86_400_000,
    sizeBytes: 52_428_800,
  },
  { id: `sha256:${'f'.repeat(64)}`, name: null, tag: null, createdAt: null, sizeBytes: 1024 },
];

const ok = (images = IMAGES): ImagesState => ({ status: 'ok', snapshot: { images } });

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
});
