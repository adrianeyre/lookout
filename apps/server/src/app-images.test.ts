import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { ImagesSnapshot } from '@lookout/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeDocker, makeContainer } from '../test-support/fake-docker.ts';
import { TEST_PASSWORD, testConfig } from '../test/helpers.ts';
import { buildApp } from './app.ts';

const ORIGIN = 'http://lookout.test';
const HOST = 'lookout.test';
let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(docker: FakeDocker) {
  const dist = await mkdtemp(path.join(tmpdir(), 'lookout-web-'));
  await writeFile(path.join(dist, 'index.html'), '<!doctype html><title>Lookout</title>');
  app = await buildApp({
    config: testConfig(),
    docker,
    webDistDir: dist,
    startSampler: false,
    startSiteMonitor: false,
    startFolderScanner: false,
    startSiteStats: false,
  });
  await app.ready();
  const login = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { origin: ORIGIN, host: HOST },
    payload: { password: TEST_PASSWORD },
  });
  return { instance: app, cookie: String(login.headers['set-cookie']).split(';')[0]! };
}

function docker() {
  const fake = new FakeDocker([
    makeContainer({ id: 'web1', image: 'nginx:1.27', imageId: `sha256:${'a'.repeat(64)}` }),
  ]);
  fake.images.set(`sha256:${'b'.repeat(64)}`, {
    id: `sha256:${'b'.repeat(64)}`,
    repoTags: ['redis:7', 'redis:latest'],
    repoDigests: [],
    createdAt: Date.parse('2026-11-20T10:00:00Z'),
    sizeBytes: 40_000_000,
  });
  return fake;
}

describe('Images API', () => {
  it('lists every Image, one row for each name and tag, behind a session', async () => {
    const { instance, cookie } = await start(docker());
    expect(
      (await instance.inject({ method: 'GET', url: '/api/images', headers: { host: HOST } }))
        .statusCode,
    ).toBe(401);
    const snapshot = (
      await instance.inject({ method: 'GET', url: '/api/images', headers: { cookie, host: HOST } })
    ).json<ImagesSnapshot>();
    expect(snapshot.images.map((i) => [i.name, i.tag, i.sizeBytes])).toEqual([
      ['redis', '7', 40_000_000],
      ['redis', 'latest', 40_000_000],
      ['nginx', '1.27', 100_000_000],
    ]);
    expect(snapshot.images[0]!.createdAt).toBe(Date.parse('2026-11-20T10:00:00Z'));
  });

  it('answers 503 while Docker is unavailable', async () => {
    const fake = docker();
    const { instance, cookie } = await start(fake);
    fake.available = false;
    const response = await instance.inject({
      method: 'GET',
      url: '/api/images',
      headers: { cookie, host: HOST },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: 'Docker unavailable' });
  });
});
