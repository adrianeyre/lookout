import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import type { Server } from 'node:net';
import type { FastifyInstance } from 'fastify';
import {
  HOST_SERVICES_PATH,
  hostServiceActionPath,
  hostServiceDetailPath,
  type HostServiceAction,
  type HostServiceActionResult,
  type HostServiceDetail,
  type HostServicesSnapshot,
} from '@lookout/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDocker } from '../test-support/fake-docker.ts';
import { FakeSystemBus } from '../test-support/fake-system-bus.ts';
import { cgroupFiles, processFiles, systemdHost } from '../test-support/systemd-host.ts';
import { TEST_PASSWORD, makeHostRoot, testConfig } from '../test/helpers.ts';
import { buildApp } from './app.ts';
import { HostRoot } from './host-root.ts';
import { HostServicesHelper } from './host-services/helper/helper.ts';
import { ProtectedServices } from './host-services/helper/protection.ts';
import { createHelperServer, listen } from './host-services/helper/server.ts';
import { HOST_SERVICES_CACHE_MS } from './host-services/service.ts';

const ORIGIN = 'http://lookout.test';
const HOST = 'lookout.test';
const quiet = { info: () => undefined, warn: () => undefined };

let app: FastifyInstance | undefined;
let bus: FakeSystemBus;
let dir: string;
let helper: Server;
let clock: { now: number };
let lines: string[];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'lookout-services-'));
  bus = new FakeSystemBus();
  await bus.listen(path.join(dir, 'bus'));
  bus.add('cron.service', { description: 'Scheduled jobs' });
  bus.add('ssh.service');
  helper = createHelperServer(
    new HostServicesHelper({
      busPath: path.join(dir, 'bus'),
      protectedServices: new ProtectedServices(),
      log: quiet,
      actionTimeoutMs: 500,
    }),
    quiet,
  );
  await listen(helper, path.join(dir, 'helper'));
  clock = { now: 1_800_000_000_000 };
  lines = [];
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  helper.close();
  await bus.close();
  await rm(dir, { recursive: true, force: true });
});

const HOST_FILES = {
  ...systemdHost(),
  ...cgroupFiles('/system.slice/cron.service', { memory: 5000 }),
  ...cgroupFiles('/system.slice/ssh.service'),
  ...cgroupFiles(`/system.slice/docker-${'a'.repeat(64)}.scope`),
  'proc/stat': 'btime 1700000000\n',
  ...processFiles(9, '/../cron.service', 100),
  'usr/lib/systemd/system/cron.service': '[Unit]\nDescription=Cron from its file\n',
};

async function start({
  socket = path.join(dir, 'helper'),
  files = HOST_FILES,
}: { socket?: string | null; files?: Record<string, string> } = {}) {
  await app?.close();
  app = await buildApp({
    config: testConfig({
      hostRoot: await makeHostRoot(files),
      hostServicesSocket: socket,
      dataDir: dir,
    }),
    docker: new FakeDocker(),
    startSampler: false,
    startSiteMonitor: false,
    startFolderScanner: false,
    startSiteStats: false,
    now: () => clock.now,
    logger: {
      level: 'info',
      stream: new Writable({
        write(chunk: Buffer, _encoding, done) {
          lines.push(chunk.toString());
          done();
        },
      }),
    },
  });
  await app.ready();
  const login = await app.inject({
    method: 'POST',
    url: '/api/login',
    headers: { origin: ORIGIN, host: HOST },
    payload: { password: TEST_PASSWORD },
  });
  const cookie = String(login.headers['set-cookie']).split(';')[0]!;
  const instance = app;
  return {
    get: async () => {
      const response = await instance.inject({ url: HOST_SERVICES_PATH, headers: { cookie } });
      expect(response.statusCode).toBe(200);
      return response.json<HostServicesSnapshot>();
    },
    detail: (name: string) =>
      instance.inject({ url: hostServiceDetailPath(name), headers: { cookie } }),
    act: (name: string, action: string, headers: Record<string, string> = {}) =>
      instance.inject({
        method: 'POST',
        url: hostServiceActionPath(name, action as HostServiceAction),
        headers: { cookie, origin: ORIGIN, host: HOST, ...headers },
      }),
  };
}

const row = (snapshot: HostServicesSnapshot, name: string) =>
  snapshot.services.find((service) => service.name === name);

describe('GET /api/host-services', () => {
  it('needs a session', async () => {
    await start();
    expect((await app!.inject({ url: HOST_SERVICES_PATH })).statusCode).toBe(401);
  });

  it('without a helper, lists the running ones from the Host root', async () => {
    const { get } = await start({ socket: null });
    const snapshot = await get();
    expect(snapshot).toMatchObject({ helper: 'off', unavailable: null });
    expect(snapshot.services.map((s) => s.name)).toEqual(['cron.service', 'ssh.service']);
    expect(row(snapshot, 'cron.service')).toMatchObject({
      description: 'Cron from its file',
      state: 'running',
      startedAt: 1_700_000_001_000,
      memoryBytes: 5000,
    });
    // Nothing is known of when ssh started here: unknown, and the list still works.
    expect(row(snapshot, 'ssh.service')).toMatchObject({ startedAt: null });
  });

  it('with the helper, lists failed ones first, and adds memory from the Host root', async () => {
    bus.add('zeta.service', { activeState: 'failed' });
    const snapshot = await (await start()).get();
    expect(snapshot.helper).toBe('ok');
    expect(snapshot.services.map((s) => s.name)).toEqual([
      'zeta.service',
      'cron.service',
      'ssh.service',
    ]);
    expect(row(snapshot, 'cron.service')).toMatchObject({
      description: 'Scheduled jobs',
      memoryBytes: 5000,
    });
    expect(row(snapshot, 'ssh.service')).toMatchObject({ protected: true });
    expect(row(snapshot, 'cron.service')).not.toHaveProperty('cgroup');
  });

  it('says a configured helper is unreachable, or cannot reach systemd, and still lists', async () => {
    const away = await (await start({ socket: path.join(dir, 'nowhere') })).get();
    expect(away.helper).toBe('unreachable');
    expect(away.services.map((s) => s.name)).toEqual(['cron.service', 'ssh.service']);
    bus.refuse = true;
    const refused = await (await start()).get();
    expect(refused.helper).toBe('unreachable');
    expect(refused.services).toHaveLength(2);
  });

  it('says why a Host without systemd has none, without an error', async () => {
    const snapshot = await (await start({ socket: null, files: {} })).get();
    expect(snapshot.unavailable).toMatch(/does not run systemd/);
    expect(snapshot.services).toEqual([]);
  });

  it('reads only when asked, once for simultaneous requests, and briefly caches', async () => {
    const read = vi.spyOn(HostRoot.prototype, 'readDirOrNull');
    const slices = () => read.mock.calls.filter(([p]) => p.endsWith('/system.slice')).length;
    const { get } = await start({ socket: null });
    expect(slices()).toBe(0);
    await Promise.all([get(), get(), get()]);
    const once = slices();
    expect(once).toBeGreaterThan(0);
    await get();
    expect(slices()).toBe(once);
    clock.now += HOST_SERVICES_CACHE_MS;
    await get();
    expect(slices()).toBe(once * 2);
    read.mockRestore();
  });
});

describe('GET /api/host-services/:name', () => {
  const files = {
    ...HOST_FILES,
    'sys/fs/cgroup/system.slice/cron.service/pids.current': '3\n',
    'usr/lib/systemd/system/cron.service':
      '[Unit]\nDescription=Cron from its file\n[Service]\nRestart=on-failure\nEnvironment=TOKEN=never-read\nExecStart=/bin/cron --key=never-read\n[Install]\nWantedBy=multi-user.target\n',
    'usr/lib/systemd/system/spare.service': '[Unit]\nDescription=Installed, not running\n',
    'usr/lib/systemd/system/default.target': '[Unit]\n',
    'var/lib/dpkg/info/cron.list': '/.\n/usr/lib/systemd/system/cron.service\n',
  };

  it('needs a session', async () => {
    await start();
    const response = await app!.inject({ url: hostServiceDetailPath('cron.service') });
    expect(response.statusCode).toBe(401);
  });

  it('without a helper, gives what the Host root says, and none of the unit file’s secrets', async () => {
    const response = await (await start({ socket: null, files })).detail('cron.service');
    expect(response.statusCode).toBe(200);
    expect(response.json<HostServiceDetail>()).toMatchObject({
      service: { name: 'cron.service', state: 'running', memoryBytes: 5000 },
      listed: true,
      helper: 'off',
      usage: { tasks: 3, tasksPeak: null },
      health: { outOfMemoryKills: null },
      about: {
        restart: 'on-failure',
        user: 'root',
        startsAtBoot: 'no',
        package: 'cron',
        unitFile: '/usr/lib/systemd/system/cron.service',
      },
      systemd: null,
    });
    expect(response.body).not.toContain('never-read');
  });

  it('with the helper, adds why one failed', async () => {
    bus.add('zeta.service', {
      activeState: 'failed',
      subState: 'failed',
      service: {
        Result: { signature: 's', value: 'exit-code' },
        ExecMainCode: { signature: 'i', value: 1 },
        ExecMainStatus: { signature: 'i', value: 2 },
      },
    });
    const response = await (await start({ files })).detail('zeta.service');
    expect(response.json<HostServiceDetail>()).toMatchObject({
      service: { state: 'failed' },
      helper: 'ok',
      usage: null,
      about: null,
      systemd: { failure: { result: 'exit-code', exitCode: 2 } },
    });
  });

  it('answers for one only installed, which is not on the list', async () => {
    const response = await (await start({ files })).detail('spare.service');
    expect(response.json<HostServiceDetail>()).toMatchObject({
      service: { description: 'Installed, not running', state: 'stopped' },
      listed: false,
      usage: null,
      about: { unitFile: '/usr/lib/systemd/system/spare.service' },
    });
  });

  it('answers 404 for a name there is none of, or that is not one', async () => {
    const { detail } = await start({ files });
    for (const name of ['gone.service', 'default.target', '../cron.service', 'x'.repeat(9000)]) {
      const response = await detail(name);
      expect(response.statusCode, name).toBe(404);
      expect(response.json()).toEqual({ error: 'No such Host Service' });
    }
  });
});

describe('POST /api/host-services/:name/:action', () => {
  it('needs a session and this origin', async () => {
    const { act } = await start();
    const url = hostServiceActionPath('cron.service', 'stop');
    const headers = { origin: ORIGIN, host: HOST };
    expect((await app!.inject({ method: 'POST', url, headers })).statusCode).toBe(401);
    const crossSite = await act('cron.service', 'stop', { origin: 'https://evil.example' });
    expect(crossSite.statusCode).toBe(403);
    expect(bus.jobs).toEqual([]);
  });

  it('stops one, answers with the new list, and logs it by name and result', async () => {
    const { get, act } = await start();
    await get();
    const response = await act('cron.service', 'stop');
    expect(response.statusCode).toBe(200);
    const result = response.json<HostServiceActionResult>();
    expect(result).toMatchObject({ action: 'stop', name: 'cron.service' });
    // The clock has not moved, so this is not the cached list.
    expect(row(result.snapshot, 'cron.service')).toMatchObject({ state: 'stopped' });
    expect(row(await get(), 'cron.service')).toMatchObject({ state: 'stopped' });
    const logged = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((line) => line.msg === 'Host Service Action');
    expect(logged).toEqual([
      expect.objectContaining({ hostService: 'cron.service', action: 'stop', result: 'done' }),
    ]);
  });

  it('answers 404 for another action or name, and 403 for a protected one', async () => {
    const { act } = await start();
    expect((await act('cron.service', 'kill')).statusCode).toBe(404);
    for (const name of ['gone.service', 'cron.socket', '../cron.service', 'x'.repeat(9000)]) {
      const response = await act(name, 'stop');
      expect(response.statusCode, name).toBe(404);
      expect(response.json()).toEqual({ error: 'No such Host Service' });
    }
    const refused = await act('ssh.service', 'stop');
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({ error: expect.stringMatching(/^Protected: /) as string });
    expect(bus.jobs).toEqual([]);
  });

  it('answers 409 to a second action during another, and to one its state does not allow', async () => {
    bus.add('web.service');
    bus.jobMs = 80;
    const { act } = await start();
    const [first, second] = await Promise.all([
      act('cron.service', 'stop'),
      act('web.service', 'stop'),
    ]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);
    expect((await act('ssh.service', 'start')).statusCode).toBe(403);
    const stopped = first.statusCode === 200 ? 'cron.service' : 'web.service';
    expect((await act(stopped, 'stop')).statusCode).toBe(409);
  });

  it('refuses clearly without a helper, or with one that is away', async () => {
    const off = await (await start({ socket: null })).act('cron.service', 'stop');
    expect(off.statusCode).toBe(409);
    expect(off.json<{ error: string }>().error).toMatch(/actions are off.*README/i);
    const away = await (
      await start({ socket: path.join(dir, 'nowhere') })
    ).act('cron.service', 'restart');
    expect(away.statusCode).toBe(503);
    expect(away.json()).toEqual({ error: 'The Host Services helper cannot be reached.' });
  });

  it('answers a failure or a timeout in plain words, never D-Bus’s own', async () => {
    const { act } = await start();
    bus.failNext({ error: 'org.freedesktop.DBus.Error.Failed', text: 'raw words' });
    const failed = await act('cron.service', 'restart');
    expect(failed.statusCode).toBe(502);
    expect(failed.body).not.toMatch(/raw|freedesktop/);
    bus.failNext({ hang: true });
    expect((await act('cron.service', 'restart')).statusCode).toBe(504);
  });
});

describe('Host Services stopped through Lookout', () => {
  it('stay listed after Lookout restarts, with or without the helper, until they run again', async () => {
    await (await start()).act('cron.service', 'stop');
    const withHelper = await start();
    expect(row(await withHelper.get(), 'cron.service')).toMatchObject({
      state: 'stopped',
      description: 'Scheduled jobs',
    });
    const noCron = Object.fromEntries(
      Object.entries(HOST_FILES).filter(([file]) => !file.includes('slice/cron')),
    );
    const without = await start({ socket: null, files: noCron });
    expect(row(await without.get(), 'cron.service')).toMatchObject({ state: 'stopped' });

    // Started on the Host, then stopped there: no longer one Lookout stopped.
    const again = await start();
    bus.find('cron.service')!.activeState = 'active';
    expect(row(await again.get(), 'cron.service')).toMatchObject({ state: 'running' });
    bus.find('cron.service')!.activeState = 'inactive';
    clock.now += HOST_SERVICES_CACHE_MS;
    expect(row(await again.get(), 'cron.service')).toBeUndefined();
  });

  it('are dropped once started here, or no longer installed', async () => {
    const { act, get } = await start();
    await act('cron.service', 'stop');
    const started = (await act('cron.service', 'start')).json<HostServiceActionResult>();
    expect(row(started.snapshot, 'cron.service')).toMatchObject({ state: 'running' });
    await act('cron.service', 'stop');
    bus.units.delete('cron.service');
    clock.now += HOST_SERVICES_CACHE_MS;
    expect(row(await get(), 'cron.service')).toBeUndefined();
  });

  it('include what stopped with them', async () => {
    bus.add('mailer.service', { relations: { Requires: ['cron.service'] } });
    const { act } = await start();
    const { snapshot } = (await act('cron.service', 'stop')).json<HostServiceActionResult>();
    expect(row(snapshot, 'mailer.service')).toMatchObject({ state: 'stopped' });
  });

  it('include one whose stop outlasted the time limit but finished later', async () => {
    const { act, get } = await start();
    bus.failNext({ hang: true });
    expect((await act('cron.service', 'stop')).statusCode).toBe(504);
    expect(row(await get(), 'cron.service')).toMatchObject({ state: 'running' });
    bus.find('cron.service')!.activeState = 'inactive';
    clock.now += HOST_SERVICES_CACHE_MS;
    expect(row(await get(), 'cron.service')).toMatchObject({ state: 'stopped' });
  });
});
