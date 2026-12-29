import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  TEMP_FILES_PATH,
  TEMP_PURGE_PATH,
  type TempFilesSnapshot,
  type TempPurgeResult,
} from '@lookout/shared';
import { FakeDocker, makeContainer } from '../test-support/fake-docker.ts';
import { TEST_PASSWORD, testConfig } from '../test/helpers.ts';
import { buildApp } from './app.ts';
import { createLineServer, listen } from './host-services/helper/server.ts';
import { TempFilesHelper } from './temp-files/helper/helper.ts';
import { parseTempRequest } from './temp-files/helper/protocol.ts';

const HOST = 'lookout.test';
const ORIGIN = `http://${HOST}`;
const DAY = 24 * 60 * 60_000;
const quiet = { info: () => undefined, warn: () => undefined };

let dir: string;
let helper: Server;
let app: FastifyInstance | undefined;
let docker: FakeDocker;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'lookout-app-temp-'));
  await mkdir(path.join(dir, 'tmp/build'), { recursive: true });
  await writeFile(path.join(dir, 'tmp/build/out.bin'), Buffer.alloc(100_000, 1));
  await writeFile(path.join(dir, 'tmp/old.log'), 'old');
  await writeFile(path.join(dir, 'mountinfo'), '');
  const files = new TempFilesHelper({
    mountedAt: (folder) => path.join(dir, folder),
    log: quiet,
    now: () => Date.now() + 8 * DAY,
    mountinfo: path.join(dir, 'mountinfo'),
  });
  // The real helper over its real socket.
  helper = createLineServer(
    parseTempRequest,
    (request) =>
      request.op === 'report'
        ? files.report(request.keep)
        : files.purge(request.olderThanDays, request.keep),
    quiet,
  );
  await listen(helper, path.join(dir, 'socket'));
  docker = new FakeDocker();
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  helper.close();
  await rm(dir, { recursive: true, force: true });
});

async function start(socket: string | null = path.join(dir, 'socket')) {
  app = await buildApp({
    config: testConfig({ tempFilesSocket: socket }),
    docker,
    startSampler: false,
    startSiteMonitor: false,
    startFolderScanner: false,
    startSiteStats: false,
  });
  const login = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { origin: ORIGIN, host: HOST },
    payload: { password: TEST_PASSWORD },
  });
  const cookie = String(login.headers['set-cookie']).split(';')[0]!;
  const instance = app;
  return {
    get: async () =>
      (
        await instance.inject({ url: TEMP_FILES_PATH, headers: { cookie } })
      ).json<TempFilesSnapshot>(),
    purge: (payload: object, headers: Record<string, string> = {}) =>
      instance.inject({
        method: 'POST',
        url: TEMP_PURGE_PATH,
        headers: { cookie, origin: ORIGIN, host: HOST, ...headers },
        payload,
      }),
  };
}
const left = async () => (await readdir(path.join(dir, 'tmp'))).sort();

describe('temporary files API (ADR-0020)', () => {
  it('reports, purges, and answers with what is left', async () => {
    const api = await start();
    const before = await api.get();
    expect(before.helper).toBe('ok');
    expect(before.report!.choices.map((c) => c.count)).toEqual([2, 2, 0]);
    const response = await api.purge({ olderThanDays: 7 });
    expect(response.statusCode).toBe(200);
    const done = response.json<TempPurgeResult>();
    expect(done).toMatchObject({ count: 2, bytes: before.report!.choices[1]!.bytes, failed: 0 });
    expect(done.snapshot.report!.choices.map((c) => c.count)).toEqual([0, 0, 0]);
    expect(await left()).toEqual([]);
  });

  it('never deletes what a Container mounts, even a stopped one', async () => {
    const mount = { type: 'bind', source: path.posix.join('/tmp/build', 'out.bin') };
    docker.upsert(
      makeContainer({
        id: 'a'.repeat(64),
        state: 'exited',
        mounts: [{ ...mount, destination: '/data', readOnly: true }],
      }),
      'create',
    );
    const api = await start();
    expect((await api.get()).report!.choices[1]!.count).toBe(1);
    expect((await api.purge({ olderThanDays: 7 })).json()).toMatchObject({ count: 1 });
    expect(await left()).toEqual(['build']);
  });

  it('deletes nothing when Docker cannot say what Containers mount', async () => {
    const api = await start();
    docker.available = false;
    const response = await api.purge({ olderThanDays: 7 });
    expect(response.statusCode).toBe(503);
    expect(response.json<{ error: string }>().error).toMatch(/nothing was deleted/);
    expect(await left()).toEqual(['build', 'old.log']);
  });

  it.each([{}, { olderThanDays: 0 }, { olderThanDays: 2 }, { olderThanDays: null }])(
    'refuses any age but a listed one: %j',
    async (body) => {
      const api = await start();
      expect((await api.purge(body)).statusCode).toBe(400);
      expect(await left()).toEqual(['build', 'old.log']);
    },
  );

  it('refuses another origin, and anyone not signed in', async () => {
    const api = await start();
    expect(
      (await api.purge({ olderThanDays: 7 }, { origin: 'http://evil.example' })).statusCode,
    ).toBe(403);
    expect((await api.purge({ olderThanDays: 7 }, { cookie: '' })).statusCode).toBe(401);
    expect(await left()).toEqual(['build', 'old.log']);
  });

  it('is off without a helper', async () => {
    const api = await start(null);
    expect(await api.get()).toEqual({ helper: 'off', report: null, error: null });
    expect((await api.purge({ olderThanDays: 7 })).statusCode).toBe(409);
  });

  it('says so when the helper cannot be reached', async () => {
    const api = await start(path.join(dir, 'nothing'));
    expect(await api.get()).toMatchObject({ helper: 'unreachable', report: null });
    expect((await api.purge({ olderThanDays: 7 })).statusCode).toBe(503);
  });
});
