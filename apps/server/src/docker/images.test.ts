import { describe, expect, it } from 'vitest';
import { FakeDocker, makeContainer } from '../../test-support/fake-docker.ts';
import type { EngineImage } from './client.ts';
import { ImageService, imageRows, splitReference } from './images.ts';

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
      { id: 'sha256:a', name: 'nginx', tag: null, createdAt: 2, sizeBytes: 10, usedBy: [] },
      { id: 'sha256:b', name: null, tag: null, createdAt: 1, sizeBytes: 10, usedBy: [] },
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

const ID = (c: string) => `sha256:${c.repeat(64)}`;

describe('imageRows usedBy', () => {
  it('names every Container, running or stopped, created from each Image', () => {
    const rows = imageRows(
      [image({ id: ID('a'), repoTags: ['web:1'] }), image({ id: ID('b'), repoTags: ['old:1'] })],
      [
        makeContainer({ id: 'w2', name: 'web-2', imageId: ID('a'), state: 'exited' }),
        makeContainer({ id: 'w1', name: 'web-1', imageId: ID('a') }),
      ],
    );
    expect(rows.map((r) => [r.name, r.usedBy])).toEqual([
      ['old', []],
      ['web', ['web-1', 'web-2']],
    ]);
  });
});

describe('ImageService.delete', () => {
  const log = { info: () => undefined };
  function setup() {
    const docker = new FakeDocker([makeContainer({ id: 'web1', name: 'web', imageId: ID('a') })]);
    docker.images.set(ID('b'), {
      id: ID('b'),
      repoTags: ['redis:7', 'redis:latest'],
      repoDigests: [],
      createdAt: 1_000,
      sizeBytes: 10,
    });
    docker.images.set(ID('d'), {
      id: ID('d'),
      repoTags: [],
      repoDigests: [],
      createdAt: 1_000,
      sizeBytes: 10,
    });
    return { docker, service: new ImageService(docker, log) };
  }

  it('deletes an unused Image confirmed by any of its names', async () => {
    const { docker, service } = setup();
    expect(await service.delete(ID('b'), 'redis:latest')).toEqual({ result: 'deleted' });
    expect(docker.removedImages).toEqual([ID('b')]);
  });

  it('accepts the short ID for an untagged Image', async () => {
    const { docker, service } = setup();
    expect(await service.delete(ID('d'), 'd'.repeat(12))).toEqual({ result: 'deleted' });
    expect(docker.removedImages).toEqual([ID('d')]);
  });

  it('refuses a wrong or missing confirmation, an unknown Image, and one in use', async () => {
    const { docker, service } = setup();
    expect(await service.delete(ID('b'), 'redis')).toEqual({ result: 'mismatch' });
    expect(await service.delete(ID('b'), undefined)).toEqual({ result: 'mismatch' });
    expect(await service.delete(ID('e'), 'x')).toEqual({ result: 'unknown' });
    expect(await service.delete(ID('a'), 'example:1')).toEqual({
      result: 'in-use',
      containers: ['web'],
    });
    expect(docker.removedImages).toEqual([]);
  });

  it("reports Docker's refusal", async () => {
    const { docker, service } = setup();
    docker.removeImage = () => Promise.reject(new Error('image has dependent child images'));
    const outcome = await service.delete(ID('d'), 'd'.repeat(12));
    expect(outcome.result).toBe('failed');
  });

  it('runs one delete at a time', async () => {
    const { docker, service } = setup();
    let release = () => {};
    docker.removeImage = () => new Promise<void>((resolve) => (release = resolve));
    const first = service.delete(ID('d'), 'd'.repeat(12));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await service.delete(ID('b'), 'redis:7')).toEqual({ result: 'busy' });
    release();
    expect(await first).toEqual({ result: 'deleted' });
  });
});
