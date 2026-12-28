import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { HostServiceAction } from '@lookout/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeSystemBus } from '../../../test-support/fake-system-bus.ts';
import { HostServicesHelper, type HelperOptions } from './helper.ts';
import { FIXED_PROTECTIONS, ProtectedServices } from './protection.ts';
import type { HelperService } from './protocol.ts';

let dir: string;
let bus: FakeSystemBus;
const log = { info: vi.fn(), warn: vi.fn() };

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'lookout-bus-'));
  bus = new FakeSystemBus();
  await bus.listen(path.join(dir, 'bus'));
  log.info.mockClear();
  log.warn.mockClear();
});
afterEach(async () => {
  await bus.close();
  await rm(dir, { recursive: true, force: true });
});

const helper = (options: Partial<HelperOptions> = {}) =>
  new HostServicesHelper({
    busPath: path.join(dir, 'bus'),
    protectedServices: new ProtectedServices(),
    log,
    ...options,
  });

async function list(from = helper(), known: string[] = []): Promise<Map<string, HelperService>> {
  const response = await from.list(known);
  if (!response.ok) throw new Error(response.error);
  return new Map(response.services.map((service) => [service.name, service]));
}

describe('listing', () => {
  it('lists running and failed Host Services with their state, description and sockets', async () => {
    const since = Date.now() - 5000;
    bus.add('web.service', { description: 'A web server', activeSince: since });
    bus.add('web.socket', { relations: { Triggers: ['web.service'] } });
    bus.add('idle.socket', { activeState: 'inactive', relations: { Triggers: ['web.service'] } });
    bus.add('broken.service', { activeState: 'failed', subState: 'failed' });
    bus.add('off.service', { activeState: 'inactive' });
    bus.add('done.service', { subState: 'exited' });
    const services = await list();
    expect([...services.keys()].sort()).toEqual(['broken.service', 'web.service']);
    expect(services.get('web.service')).toEqual({
      name: 'web.service',
      description: 'A web server',
      state: 'running',
      startedAt: since,
      cgroup: '/system.slice/web.service',
      sockets: ['web.socket'],
      alsoStops: [],
      alsoRestarts: [],
      protected: false,
      refused: {},
      systemd: { subState: 'running', restarts: 0, failure: null },
    });
    expect(services.get('broken.service')).toMatchObject({ state: 'failed', startedAt: null });
  });

  it('says why one failed and how often it was restarted, asking for nothing else of it', async () => {
    const failed = (code: number, status: number, result: string) => ({
      NRestarts: { signature: 'u', value: 5 },
      Result: { signature: 's', value: result },
      ExecMainCode: { signature: 'i', value: code },
      ExecMainStatus: { signature: 'i', value: status },
      Environment: { signature: 'as', value: ['TOKEN=never-read'] },
    });
    const down = { activeState: 'failed', subState: 'failed' };
    bus.add('exits.service', { ...down, service: failed(1, 203, 'exit-code') });
    bus.add('killed.service', { ...down, service: failed(2, 9, 'signal') });
    bus.add('early.service', { ...down, service: failed(0, 0, 'resources') });
    bus.add('bare.service', { ...down, service: {} });
    const services = await list();
    const systemd = (name: string) => services.get(name)!.systemd;
    expect(systemd('exits.service')).toEqual({
      subState: 'failed',
      restarts: 5,
      failure: { result: 'exit-code', exitCode: 203, signal: null },
    });
    expect(systemd('killed.service')!.failure).toEqual({
      result: 'signal',
      exitCode: null,
      signal: 9,
    });
    expect(systemd('early.service')!.failure).toMatchObject({ exitCode: null, signal: null });
    // What systemd does not say is unknown, and the list still works.
    expect(systemd('bare.service')).toEqual({ subState: 'failed', restarts: null, failure: null });
    expect(JSON.stringify([...services.values()])).not.toContain('never-read');
  });

  it('says which are protected and why, and what else would stop with one', async () => {
    bus.add('ssh.service');
    bus.add('db.service');
    bus.add('app.service', { relations: { Requires: ['db.service'] } });
    bus.add('app-worker.service', { relations: { BindsTo: ['app.service'] } });
    bus.add('app-idle.service', {
      activeState: 'inactive',
      relations: { Requires: ['db.service'] },
    });
    const services = await list();
    expect(services.get('ssh.service')).toMatchObject({ protected: true });
    expect(services.get('ssh.service')!.refused.stop).toMatch(/^Protected: /);
    expect(services.get('db.service')).toMatchObject({
      protected: false,
      alsoStops: ['app-worker.service', 'app.service'],
      alsoRestarts: ['app-worker.service', 'app.service'],
    });
  });

  it('also lists the stopped ones Lookout asks about, while they are installed', async () => {
    bus.add('off.service', { activeState: 'inactive' });
    bus.add('masked.service', { activeState: 'inactive', loadState: 'masked' });
    bus.add('running.service');
    const services = await list(helper(), [
      'off.service',
      'gone.service',
      'masked.service',
      'running.service',
    ]);
    expect([...services.values()].map(({ name, state }) => [name, state]).sort()).toEqual([
      ['off.service', 'stopped'],
      ['running.service', 'running'],
    ]);
  });

  it('answers plainly when D-Bus refuses it or is not there, and logs what D-Bus said', async () => {
    bus.refuse = true;
    const plain = {
      ok: false,
      code: 'unavailable',
      error: 'The helper cannot talk to systemd on the Host.',
    };
    expect(await helper().list([])).toEqual(plain);
    expect(JSON.stringify(log.warn.mock.calls)).toContain('REJECTED');
    expect(await helper({ busPath: path.join(dir, 'none') }).list([])).toEqual(plain);
  });

  it('reads with nothing but list and property calls', async () => {
    bus.add('web.service');
    await list();
    expect(new Set(bus.calls)).toEqual(new Set(['ListUnitsByPatterns', 'GetAll', 'Get']));
  });
});

describe('Host Service Actions', () => {
  it('stops, starts and restarts one', async () => {
    bus.add('web.service');
    const h = helper();
    expect(await h.act('stop', 'web.service')).toMatchObject({ ok: true, state: 'stopped' });
    expect(bus.state('web.service')).toBe('inactive');
    expect(await h.act('start', 'web.service')).toMatchObject({ ok: true, state: 'running' });
    expect(await h.act('restart', 'web.service')).toMatchObject({ ok: true, state: 'running' });
    expect(bus.jobs).toEqual([
      { method: 'StopUnit', unit: 'web.service', mode: 'fail' },
      { method: 'StartUnit', unit: 'web.service', mode: 'fail' },
      { method: 'RestartUnit', unit: 'web.service', mode: 'fail' },
    ]);
    expect(log.info).toHaveBeenCalledWith(
      { hostService: 'web.service', action: 'stop', result: 'stopped' },
      'Host Service Action',
    );
  });

  it('Stop stops the sockets first, and Start brings the same ones back first', async () => {
    bus.add('web.service');
    // Neither is asked for by anything, so only the helper's memory brings them back.
    bus.add('web.socket', { relations: { Triggers: ['web.service'] } });
    bus.add('web-admin.socket', { relations: { Triggers: ['web.service'] } });
    bus.add('unused.socket', { activeState: 'inactive', relations: { Triggers: ['web.service'] } });
    const h = helper();
    await h.act('stop', 'web.service');
    expect(bus.jobs.map((job) => job.unit)).toEqual([
      'web.socket',
      'web-admin.socket',
      'web.service',
    ]);
    expect(await h.act('start', 'web.service')).toMatchObject({ ok: true });
    expect(bus.jobs.slice(3).map((job) => `${job.method} ${job.unit}`)).toEqual([
      'StartUnit web.socket',
      'StartUnit web-admin.socket',
      'StartUnit web.service',
    ]);
    expect(bus.state('web.socket')).toBe('active');
    expect(bus.state('unused.socket')).toBe('inactive');
  });

  it('Stop takes what depends on it too, with their sockets, and says so', async () => {
    bus.add('db.service', { description: 'Database' });
    bus.add('app.service', { description: 'App', relations: { Requires: ['db.service'] } });
    // A connection here would start the app, and so the database again.
    bus.add('app.socket', { relations: { Triggers: ['app.service'] } });
    const h = helper();
    const listed = (await list(h)).get('db.service')!;
    expect(listed).toMatchObject({ sockets: ['app.socket'], alsoStops: ['app.service'] });
    expect(await h.act('stop', 'db.service')).toEqual({
      ok: true,
      name: 'db.service',
      state: 'stopped',
      stopped: [
        { name: 'db.service', description: 'Database' },
        { name: 'app.service', description: 'App' },
      ],
    });
    expect(bus.state('app.socket')).toBe('inactive');
    // Each has its own Start, and the app's brings its socket back.
    await h.act('start', 'db.service');
    expect(bus.state('app.socket')).toBe('inactive');
    await h.act('start', 'app.service');
    expect(bus.state('app.socket')).toBe('active');
  });

  it('Start brings an enabled socket back even after the helper restarted', async () => {
    bus.add('web.service');
    bus.add('web.socket', { relations: { Triggers: ['web.service'] } });
    bus.add('sockets.target', { relations: { Wants: ['web.socket'] } });
    await helper().act('stop', 'web.service');
    expect(bus.state('web.socket')).toBe('inactive');
    await helper().act('start', 'web.service');
    expect(bus.state('web.socket')).toBe('active');
  });

  it('refuses an action its state does not call for, and a name that is not installed', async () => {
    bus.add('web.service');
    bus.add('off.service', { activeState: 'inactive' });
    expect(await helper().act('start', 'web.service')).toMatchObject({ code: 'state' });
    expect(await helper().act('stop', 'off.service')).toMatchObject({ code: 'state' });
    expect(await helper().act('start', 'gone.service')).toMatchObject({ code: 'unknown' });
    expect(bus.jobs).toEqual([]);
  });

  it('runs one action at a time', async () => {
    bus.add('a.service');
    bus.add('b.service');
    bus.jobMs = 50;
    const h = helper();
    const first = h.act('stop', 'a.service');
    expect(await h.act('stop', 'b.service')).toMatchObject({ ok: false, code: 'busy' });
    expect(await first).toMatchObject({ ok: true });
    expect(await h.act('stop', 'b.service')).toMatchObject({ ok: true });
  });

  it('gives up waiting after its time limit, and can then act again', async () => {
    bus.add('a.service');
    bus.failNext({ hang: true });
    const h = helper({ actionTimeoutMs: 50 });
    expect(await h.act('stop', 'a.service')).toMatchObject({ ok: false, code: 'timeout' });
    expect(await h.act('stop', 'a.service')).toMatchObject({ ok: true });
  });

  it('says a job that failed failed, without what D-Bus said', async () => {
    bus.add('a.service');
    bus.failNext({ result: 'failed' });
    expect(await helper().act('restart', 'a.service')).toMatchObject({
      code: 'failed',
      error: expect.stringContaining('journalctl -u a.service') as string,
    });
    bus.failNext({ error: 'org.freedesktop.DBus.Error.Failed', text: 'raw \u001b[31m secret' });
    const answer = await helper().act('restart', 'a.service');
    expect(JSON.stringify(answer)).not.toContain('raw');
    expect(JSON.stringify(log.warn.mock.calls)).toContain('raw');
    bus.failNext({ crash: true });
    expect(await helper().act('restart', 'a.service')).toMatchObject({
      code: 'failed',
      error: expect.stringContaining('then failed') as string,
    });
  });

  it('believes only systemd about how a job ended', async () => {
    bus.add('a.service');
    bus.jobMs = 60;
    const action = helper().act('stop', 'a.service');
    await vi.waitFor(() => expect(bus.jobs).toHaveLength(1));
    bus.signal(':1.66', [1, '/org/freedesktop/systemd1/job/1', 'a.service', 'failed']);
    expect(await action).toMatchObject({ ok: true, state: 'stopped' });
  });

  it('never enables, disables, masks, edits or reloads anything', async () => {
    bus.add('a.service');
    const h = helper();
    for (const action of ['stop', 'start', 'restart'] as const) await h.act(action, 'a.service');
    await h.list([]);
    expect(new Set(bus.calls)).toEqual(
      new Set([
        'Subscribe',
        'ListUnitsByPatterns',
        'GetAll',
        'Get',
        'StartUnit',
        'StopUnit',
        'RestartUnit',
      ]),
    );
  });
});

describe('what it refuses', () => {
  const ACTIONS: HostServiceAction[] = ['start', 'stop', 'restart'];

  async function expectRefused(action: HostServiceAction, name: string, why: RegExp) {
    const answer = await helper().act(action, name);
    expect(answer, `${action} ${name}`).toMatchObject({ ok: false, code: 'protected' });
    expect((answer as { error: string }).error).toMatch(why);
    expect(bus.jobs).toEqual([]);
  }

  it.each(FIXED_PROTECTIONS.map(({ pattern }) => pattern.replace('*', 'x')))(
    'every action on %s, running or not',
    async (name) => {
      for (const activeState of ['active', 'inactive', 'failed']) {
        bus.add(`${name}.service`, { activeState });
        for (const action of ACTIONS) {
          await expectRefused(action, `${name}.service`, /^Protected: /);
        }
      }
    },
  );

  it('an alias of a protected one, in either direction', async () => {
    bus.add('ssh.service', { aliases: ['sshd.service', 'remote.service'] });
    bus.add('my-containers.service', { aliases: ['docker.service'] });
    for (const name of ['sshd.service', 'remote.service', 'my-containers.service']) {
      await expectRefused('stop', name, /^Protected: /);
    }
  });

  it('one named in LOOKOUT_PROTECTED_SERVICES, by an alias too', async () => {
    bus.add('nginx.service', { aliases: ['web.service'] });
    const h = helper({ protectedServices: new ProtectedServices(['web']) });
    expect(await h.act('stop', 'nginx.service')).toMatchObject({ code: 'protected' });
    expect(bus.jobs).toEqual([]);
  });

  it('stopping what a protected one depends on, however far away', async () => {
    bus.add('base.service');
    bus.add('middle.target', { relations: { Requires: ['base.service'] } });
    bus.add('ssh.service', { relations: { BindsTo: ['middle.target'] } });
    await expectRefused('stop', 'base.service', /also stop ssh, which is protected/);
    await expectRefused('restart', 'base.service', /also restart or stop ssh/);
    const listed = (await list()).get('base.service')!;
    expect(listed.protected).toBe(false);
    expect(listed.refused.stop).toMatch(/also stop ssh/);
  });

  it('stopping what a protected one is part of, or is told to stop with', async () => {
    bus.add('group.service', { relations: { ConsistsOf: ['docker.service'] } });
    bus.add('leader.service', { relations: { PropagatesStopTo: ['docker.service'] } });
    bus.add('docker.service');
    await expectRefused('stop', 'group.service', /docker/);
    await expectRefused('stop', 'leader.service', /docker/);
    await expectRefused('restart', 'leader.service', /docker/);
  });

  it('but not when the protected one is not running', async () => {
    bus.add('base.service');
    bus.add('iwd.service', { activeState: 'inactive', relations: { Requires: ['base.service'] } });
    expect(await helper().act('stop', 'base.service')).toMatchObject({ ok: true });
  });

  it('stopping a socket a protected one shares, or what depends on that socket', async () => {
    bus.add('extra.service');
    bus.add('ssh.service', { activeState: 'inactive' });
    bus.add('shared.socket', { relations: { Triggers: ['extra.service', 'ssh.service'] } });
    await expectRefused('stop', 'extra.service', /shared\.socket, which starts ssh/);
    bus.add('other.service');
    bus.add('other.socket', { relations: { Triggers: ['other.service'] } });
    bus.add('containerd.service', { relations: { Requires: ['other.socket'] } });
    await expectRefused('stop', 'other.service', /containerd/);
  });

  it('starting what conflicts with a protected one, itself or through what it starts', async () => {
    bus.add('NetworkManager.service');
    bus.add('rival.service', {
      activeState: 'inactive',
      relations: { Conflicts: ['NetworkManager.service'] },
    });
    bus.add('puller.service', {
      activeState: 'failed',
      relations: { Wants: ['rival.service'] },
    });
    await expectRefused('start', 'rival.service', /also stop NetworkManager/);
    await expectRefused('start', 'puller.service', /also stop NetworkManager/);
    // And written from the protected one's side.
    bus.add('quiet.service', { activeState: 'inactive' });
    bus.add('tailscaled.service', { relations: { Conflicts: ['quiet.service'] } });
    await expectRefused('start', 'quiet.service', /also stop tailscaled/);
    expect((await list()).get('puller.service')!.refused.start).toMatch(/NetworkManager/);
  });

  it('stopping one whose end starts something that conflicts with a protected one', async () => {
    bus.add('ssh.service');
    bus.add('lockdown.service', {
      activeState: 'inactive',
      relations: { Conflicts: ['ssh.service'] },
    });
    bus.add('guard.service', { relations: { OnSuccess: ['lockdown.service'] } });
    await expectRefused('stop', 'guard.service', /also stop ssh/);
  });

  it('what would restart, power off or drop the Host to a rescue shell', async () => {
    bus.add('kiosk.service', {
      properties: { SuccessAction: { signature: 's', value: 'poweroff' } },
    });
    await expectRefused('stop', 'kiosk.service', /restart or power off the Host/);
    bus.add('reboot.target', { activeState: 'inactive' });
    bus.add('updater.service', {
      activeState: 'inactive',
      relations: { Wants: ['reboot.target'] },
    });
    await expectRefused('start', 'updater.service', /reboot\.target/);
  });

  it('an instance nothing on the Host asks for, whose name is an argument', async () => {
    bus.add('mail@.service', { activeState: 'inactive' });
    bus.add('mail@evil.service', { activeState: 'inactive' });
    await expectRefused('start', 'mail@evil.service', /only be started on the Host/);
    bus.add('mail@home.service');
    const h = helper();
    await h.act('stop', 'mail@home.service');
    expect(await h.act('start', 'mail@home.service')).toMatchObject({ ok: true });
  });

  it('what systemd’s own settings say not to change by hand', async () => {
    const yes = { signature: 'b', value: true };
    bus.add('auto.service', { properties: { RefuseManualStop: yes } });
    bus.add('auto2.service', { activeState: 'failed', properties: { RefuseManualStart: yes } });
    await expectRefused('stop', 'auto.service', /only let systemd stop it/);
    await expectRefused('start', 'auto2.service', /only let systemd start it/);
  });

  it('anything, when systemd does not say what a unit is', async () => {
    bus.add('odd.service', { properties: { Id: { signature: 's', value: '' } } });
    expect(await helper().act('stop', 'odd.service')).toMatchObject({ code: 'unavailable' });
    expect(bus.jobs).toEqual([]);
  });
});
