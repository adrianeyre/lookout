import { describe, expect, it } from 'vitest';
import type { EngineImage } from './client.ts';
import { imageRows, splitReference } from './images.ts';

const image = (overrides: Partial<EngineImage>): EngineImage => ({
  id: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
  repoTags: [],
  repoDigests: [],
  createdAt: 1_000,
  sizeBytes: 10,
  ...overrides,
});

describe('splitReference', () => {
  it.each([
    ['nginx:1.27-alpine', 'nginx', '1.27-alpine'],
    ['ghcr.io/owner/app:v2', 'ghcr.io/owner/app', 'v2'],
    ['registry:5000/app:latest', 'registry:5000/app', 'latest'],
    ['registry:5000/app', 'registry:5000/app', null],
    ['<none>:<none>', null, null],
    ['app:<none>', 'app', null],
  ])('%s is name %s, tag %s', (reference, name, tag) => {
    expect(splitReference(reference)).toEqual({ name, tag });
  });
});

describe('imageRows', () => {
  it('lists an Image once for each tag, newest first', () => {
    const rows = imageRows([
      image({ id: 'sha256:old', repoTags: ['redis:7'], createdAt: 1_000 }),
      image({ id: 'sha256:new', repoTags: ['nginx:latest', 'nginx:1.27'], createdAt: 2_000 }),
    ]);
    expect(rows.map((r) => [r.name, r.tag, r.id])).toEqual([
      ['nginx', '1.27', 'sha256:new'],
      ['nginx', 'latest', 'sha256:new'],
      ['redis', '7', 'sha256:old'],
    ]);
  });

  it('lists an untagged Image once, named from its digest when it has one', () => {
    const rows = imageRows([
      image({ id: 'sha256:a', repoDigests: ['nginx@sha256:abc'], createdAt: 2 }),
      image({ id: 'sha256:b', repoTags: ['<none>:<none>'], createdAt: 1 }),
    ]);
    expect(rows).toEqual([
      { id: 'sha256:a', name: 'nginx', tag: null, createdAt: 2, sizeBytes: 10 },
      { id: 'sha256:b', name: null, tag: null, createdAt: 1, sizeBytes: 10 },
    ]);
  });

  it('puts Images with no creation time last', () => {
    const rows = imageRows([
      image({ id: 'sha256:x', repoTags: ['x:1'], createdAt: null }),
      image({ id: 'sha256:y', repoTags: ['y:1'], createdAt: 5 }),
    ]);
    expect(rows.map((r) => r.name)).toEqual(['y', 'x']);
  });
});
