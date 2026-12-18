import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { SOFTWARE_CACHE_MS, SOFTWARE_PATH, type SoftwareSnapshot } from '@lookout/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeDocker } from '../test-support/fake-docker.ts';
import { SOFTWARE_HOST, SOFTWARE_NVM_DIR } from '../test-support/software-host.ts';
import { TEST_PASSWORD, makeHostRoot, testConfig } from '../test/helpers.ts';
import { buildApp } from './app.ts';

const ORIGIN = 'http://lookout.test';
const HOST = 'lookout.test';
let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(clock: { now: number }) {
  const dist = await mkdtemp(path.join(tmpdir(), 'lookout-web-'));
  await writeFile(path.join(dist, 'index.html'), '<!doctype html><title>Lookout</title>');
  const hostRoot = await makeHostRoot(SOFTWARE_HOST);
  app = await buildApp({
    config: testConfig({ hostRoot, nvmDir: SOFTWARE_NVM_DIR, softwarePackages: ['nginx'] }),
    docker: new FakeDocker(),
    webDistDir: dist,
    startSampler: false,
    startSiteMonitor: false,
    startFolderScanner: false,
    startSiteStats: false,
    now: () => clock.now,
  });
  await app.ready();
  const login = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { origin: ORIGIN, host: HOST },
    payload: { password: TEST_PASSWORD },
  });
  return { instance: app, hostRoot, cookie: String(login.headers['set-cookie']).split(';')[0]! };
}

describe('the Software page (#35)', () => {
  it('serves the page and lists the Host software from the Host root', async () => {
    const clock = { now: Date.now() };
    const { instance, cookie } = await start(clock);
    const page = await instance.inject({ url: '/software', headers: { cookie } });
    expect(page.statusCode).toBe(200);
    const response = await instance.inject({ url: SOFTWARE_PATH, headers: { cookie } });
    expect(response.statusCode).toBe(200);
    const snapshot = response.json<SoftwareSnapshot>();
    expect(snapshot.entries.map((e) => e.id)).toContain('dpkg:nginx');
    expect(snapshot.entries.find((e) => e.id === 'git')?.versions[0]?.version).toBe('2.53.0');
  });

  it('answers from its cache for an hour, and Refresh reads the Host again', async () => {
    const clock = { now: Date.now() };
    const { instance, hostRoot, cookie } = await start(clock);
    const get = async () =>
      (await instance.inject({ url: SOFTWARE_PATH, headers: { cookie } })).json<SoftwareSnapshot>();
    const first = await get();
    await rm(path.join(hostRoot, 'var/lib/dpkg/status'));
    clock.now += 60_000;
    expect(await get()).toEqual(first);

    const refreshed = await instance.inject({
      method: 'POST',
      url: `${SOFTWARE_PATH}/refresh`,
      headers: { cookie, origin: ORIGIN, host: HOST },
    });
    expect(refreshed.statusCode).toBe(200);
    expect(refreshed.json<SoftwareSnapshot>().collectedAt).toBe(clock.now);
    expect(refreshed.json<SoftwareSnapshot>().entries.some((e) => e.source === 'dpkg')).toBe(false);
    expect(await get()).toEqual(refreshed.json());

    clock.now += SOFTWARE_CACHE_MS;
    expect((await get()).collectedAt).toBe(clock.now);
  });

  it('refuses Refresh from another origin', async () => {
    const { instance, cookie } = await start({ now: Date.now() });
    const response = await instance.inject({
      method: 'POST',
      url: `${SOFTWARE_PATH}/refresh`,
      headers: { cookie, origin: 'https://evil.example', host: HOST },
    });
    expect(response.statusCode).toBe(403);
  });
});
