import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { makeHostRoot } from '../../test/helpers.ts';
import { HostRoot } from '../host-root.ts';
import { HostServiceReader, expandSpecifiers, serviceOfCgroup, startTicks } from './reader.ts';
import { cgroupFiles, processFiles, systemdHost } from '../../test-support/systemd-host.ts';

const reader = async (files: Record<string, string>, now?: () => number) => {
  const root = await makeHostRoot(files);
  return { root, reader: new HostServiceReader(new HostRoot(root), now) };
};

describe('running Host Services from the Host root', () => {
  it('finds them by cgroup, in nested slices and with escaped names, and never a Container', async () => {
    const { reader: r } = await reader({
      ...systemdHost(),
      ...cgroupFiles('/system.slice/cron.service'),
      ...cgroupFiles('/system.slice/system-getty.slice/getty@tty1.service'),
      ...cgroupFiles('/system.slice/system-a\\x2db.slice/a\\x2db@dev-disk\\x2d1.service'),
      ...cgroupFiles('/system.slice/_cpu.service'),
      ...cgroupFiles(`/system.slice/docker-${'a'.repeat(64)}.scope`),
      ...cgroupFiles(`/system.slice/docker-${'b'.repeat(64)}.scope/nested.service`),
      ...cgroupFiles('/system.slice/snap.socket'),
      ...cgroupFiles('/system.slice/finished.service', { populated: 0 }),
      ...cgroupFiles('/user.slice/user-1000.slice/user@1000.service'),
    });
    expect(await r.unavailable()).toBeNull();
    const running = await r.running();
    expect(running.map((s) => s.name).sort()).toEqual([
      'a\\x2db@dev-disk\\x2d1.service',
      'cpu.service',
      'cron.service',
      'getty@tty1.service',
    ]);
    expect(running.find((s) => s.name === 'cpu.service')!.cgroup).toBe(
      '/system.slice/_cpu.service',
    );
  });

  it('says why a Host without systemd, or without cgroup v2, has none', async () => {
    expect(await (await reader({})).reader.unavailable()).toMatch(/does not run systemd/);
    const v1 = await reader({ 'run/systemd/system/.keep': '', 'sys/fs/cgroup/cpu/tasks': '' });
    expect(await v1.reader.unavailable()).toMatch(/cgroup v2/);
    const files = { 'run/systemd/system/.keep': '', 'sys/fs/cgroup/cgroup.controllers': 'cpu' };
    expect(await (await reader(files)).reader.unavailable()).toMatch(/system\.slice/);
  });
});

describe('memory and CPU', () => {
  it('leaves cached files out of memory, and compares two readings for CPU', async () => {
    let now = 1_000_000;
    const cron = '/system.slice/cron.service';
    const { root, reader: r } = await reader(
      cgroupFiles(cron, { memory: 5000, inactiveFile: 2000, cpuUsec: 1_000_000 }),
      () => now,
    );
    // The first pair of samples is taken at one time here, so there is no CPU figure yet.
    expect(await r.usage([cron])).toEqual(
      new Map([[cron, { memoryBytes: 3000, cpuPercent: null, warnings: [] }]]),
    );
    const stat = path.join(root, 'sys/fs/cgroup', cron, 'cpu.stat');
    now += 5000;
    await writeFile(stat, 'usage_usec 8500000\n');
    // 7.5 s of CPU in 5 s: one and a half cores.
    expect((await r.usage([cron])).get(cron)!.cpuPercent).toBe(150);
    // Restarted: the counter began again.
    now += 5000;
    await writeFile(stat, 'usage_usec 10\n');
    expect((await r.usage([cron])).get(cron)!.cpuPercent).toBeNull();
  });

  it('shows what it cannot read as unknown, and never leaves the cgroup root', async () => {
    const { reader: r } = await reader({
      'sys/fs/cgroup/system.slice/a.service/memory.current': 'max\n',
      'sys/fs/cgroup/system.slice/b.service/cgroup.events': '',
      secret: '1234',
    });
    const usage = await r.usage([
      '/system.slice/a.service',
      '/system.slice/b.service',
      '/../../..',
    ]);
    const unknown = { memoryBytes: null, cpuPercent: null, warnings: [] };
    expect([...usage.values()]).toEqual([unknown, unknown]);
  });
});

describe('warnings', () => {
  const service = '/system.slice/a.service';
  const folder = `sys/fs/cgroup${service}`;
  const warnings = async (files: Record<string, string>) =>
    (
      await (
        await reader({ ...cgroupFiles(service, { memory: 900 }), ...files })
      ).reader.usage([service])
    ).get(service)!.warnings;

  it('are given for a kill for want of memory, and from 90% of its own limit', async () => {
    expect(await warnings({ [`${folder}/memory.max`]: 'max\n' })).toEqual([]);
    expect(await warnings({ [`${folder}/memory.max`]: '1001\n' })).toEqual([]);
    expect(await warnings({ [`${folder}/memory.max`]: '1000\n' })).toEqual(['near-memory-limit']);
    expect(await warnings({ [`${folder}/memory.events`]: 'oom 1\noom_kill 0\n' })).toEqual([]);
    expect(await warnings({ [`${folder}/memory.events`]: 'oom 1\noom_kill 2\n' })).toEqual([
      'out-of-memory',
    ]);
  });
});

describe('one service’s own figures', () => {
  const service = '/system.slice/a.service';
  const folder = `sys/fs/cgroup${service}`;

  it('come from its cgroup, counting each disc once and no layer above it', async () => {
    const { root, reader: r } = await reader({
      [`${folder}/memory.peak`]: '7000\n',
      [`${folder}/memory.swap.current`]: '0\n',
      [`${folder}/memory.max`]: '9000\n',
      [`${folder}/memory.events`]: 'oom_kill 3\n',
      [`${folder}/pids.current`]: '2\n',
      [`${folder}/pids.peak`]: '5\n',
      [`${folder}/pids.max`]: 'max\n',
      [`${folder}/cpu.pressure`]: 'some avg10=9.00 avg60=1.25 avg300=0.00 total=5\n',
      [`${folder}/io.stat`]:
        '259:0 rbytes=100 wbytes=20 rios=1\n252:0 rbytes=100 wbytes=20\n7:1 rbytes=40 wbytes=0\n8:0 rbytes=1 wbytes=2\n',
      'sys/devices/nvme0n1/size': '1',
      'sys/devices/dm-0/slaves/nvme0n1p3': '',
      'sys/devices/loop1/size': '1',
    });
    await mkdir(path.join(root, 'sys/dev/block'), { recursive: true });
    for (const [device, name] of [
      ['259:0', 'nvme0n1'],
      ['252:0', 'dm-0'],
      ['7:1', 'loop1'],
    ]) {
      await symlink(`../../devices/${name}`, path.join(root, 'sys/dev/block', device!));
    }
    expect(await r.detail(service)).toEqual({
      usage: {
        memoryPeakBytes: 7000,
        swapBytes: 0,
        readBytes: 101,
        writtenBytes: 22,
        tasks: 2,
        tasksPeak: 5,
      },
      health: {
        outOfMemoryKills: 3,
        memoryLimitBytes: 9000,
        taskLimit: null,
        pressure: { cpu: 1.25, memory: null, io: null },
      },
    });
  });

  it('are unknown when the Host does not give them, or for a path outside the cgroups', async () => {
    const { reader: r } = await reader({ secret: '1' });
    for (const cgroup of [service, '/../../..']) {
      const { usage, health } = await r.detail(cgroup);
      expect(new Set(Object.values(usage))).toEqual(new Set([null]));
      expect(health.memoryLimitBytes).toBeNull();
    }
  });
});

describe('descriptions', () => {
  it('come from the unit file that wins, a template for an instance, or fall back to the name', async () => {
    const { root, reader: r } = await reader({
      'usr/lib/systemd/system/cron.service':
        '# comment\n[Unit]\nDescription=Vendor cron\n[Service]\nDescription=Not this\n',
      'etc/systemd/system/cron.service': '[Unit]\nDescription = Our cron <b>\n',
      'usr/lib/systemd/system/getty@.service': '[Unit]\nDescription=Getty on %I\n',
      'usr/lib/systemd/system/odd.service': '[Unit]\nDescription=On %H\n',
      'usr/lib/systemd/system/none.service': '[Service]\nExecStart=/bin/true\n',
    });
    await mkdir(path.join(root, 'etc/systemd/system'), { recursive: true });
    await symlink('/etc/hostname', path.join(root, 'etc/systemd/system/linked.service'));
    expect(await r.description('cron.service')).toBe('Our cron <b>');
    expect(await r.description('getty@tty1.service')).toBe('Getty on tty1');
    for (const name of ['odd', 'none', 'linked', 'missing']) {
      expect(await r.description(`${name}.service`)).toBe(name);
    }
  });

  it('fills in the specifiers for a name', () => {
    const name = 'backup@srv-my\\x2ddata.service';
    expect(expandSpecifiers('%i|%I|%p|%N|%n|100%%', name)).toBe(
      `srv-my\\x2ddata|srv/my-data|backup|backup@srv-my\\x2ddata|${name}|100%`,
    );
    expect(expandSpecifiers('on %H', name)).toBeNull();
    expect(expandSpecifiers('%constructor', name)).toBeNull();
  });
});

describe('start times', () => {
  it('are of each service’s oldest process, and read nothing but cgroup and stat', async () => {
    const { reader: r } = await reader({
      'proc/stat': 'cpu  1 2 3\nbtime 1700000000\n',
      ...processFiles(10, '/../cron.service', 5000),
      ...processFiles(11, '/../cron.service/sub', 300, 'odd) (name'),
      ...processFiles(12, '/../system-getty.slice/getty@tty1.service', 700),
      ...processFiles(13, `/../docker-${'a'.repeat(64)}.scope/cron.service`, 1),
      ...processFiles(
        14,
        '/../../user.slice/user-1000.slice/user@1000.service/app.slice/x.service',
        9,
      ),
      'proc/15/cgroup': '0::/../gone.service\n',
    });
    const read = vi.spyOn(HostRoot.prototype, 'readTextOrNull');
    const times = await r.startTimes();
    const files = read.mock.calls.map(([file]) => file.split('/').at(-1));
    read.mockRestore();
    expect(times).toEqual(
      new Map([
        ['cron.service', 1_700_000_003_000],
        ['getty@tty1.service', 1_700_000_007_000],
        ['user@1000.service', 1_700_000_000_090],
      ]),
    );
    expect(new Set(files)).toEqual(new Set(['cgroup', 'stat']));
  });

  it('are unknown when the Host’s boot time is', async () => {
    const { reader: r } = await reader(processFiles(10, '/../cron.service', 5000));
    expect(await r.startTimes()).toEqual(new Map());
  });

  it('parses a process’s cgroup and stat defensively', () => {
    expect(serviceOfCgroup('0::/system.slice/_cpu.service\n')).toBe('cpu.service');
    for (const text of ['', '1:cpu:/x.service', '0::/', '0::/init.scope', '0::/a.slice']) {
      expect(serviceOfCgroup(text), text).toBeNull();
    }
    expect(startTicks('')).toBeNull();
    expect(startTicks('1 (a) S')).toBeNull();
  });
});
