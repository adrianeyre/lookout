import { describe, expect, it } from 'vitest';
import { containerIdOf, groupProcesses, memoryParts, parseStatus } from './processes.ts';

describe('memoryParts', () => {
  it('adds up to the total, with shared memory taken out of the cache', () => {
    const { totalBytes, parts } = memoryParts(
      'MemTotal: 1000 kB\nMemFree: 100 kB\nMemAvailable: 500 kB\nBuffers: 50 kB\nCached: 300 kB\nShmem: 40 kB\nSReclaimable: 30 kB\nAnonPages: 400 kB\n',
    );
    const kb = (n: number) => n * 1024;
    expect(Object.fromEntries(parts.map((p) => [p.key, p.bytes]))).toEqual({
      apps: kb(400),
      shared: kb(40),
      cache: kb(340),
      kernel: kb(120),
      free: kb(100),
    });
    expect(parts.reduce((sum, p) => sum + p.bytes, 0)).toBe(totalBytes);
  });
});

describe('parseStatus', () => {
  it('reads the name and resident memory, and skips kernel threads', () => {
    expect(parseStatus('Name:\tnode\nUmask:\t0022\nVmRSS:\t  2048 kB\n')).toEqual({
      name: 'node',
      bytes: 2048 * 1024,
    });
    expect(parseStatus('Name:\tkworker/0:1\nState:\tI (idle)\n')).toBeNull();
  });
});

describe('containerIdOf', () => {
  const id = 'ab'.repeat(32);
  it('finds a Docker Container in cgroup v1 and v2 paths', () => {
    expect(containerIdOf(`0::/system.slice/docker-${id}.scope\n`)).toBe(id);
    expect(containerIdOf(`12:memory:/docker/${id}\n`)).toBe(id);
    expect(containerIdOf('0::/user.slice/user-1000.slice/session-2.scope\n')).toBeNull();
  });
});

describe('groupProcesses', () => {
  it('sums each program per Container, largest first, naming Containers it knows', () => {
    const id = 'f'.repeat(64);
    const groups = groupProcesses(
      [
        { name: 'nginx', bytes: 10, containerId: id },
        { name: 'nginx', bytes: 15, containerId: id },
        { name: 'nginx', bytes: 30, containerId: null },
        { name: 'idle', bytes: 0, containerId: null },
      ],
      (cid) => (cid === id ? 'web' : null),
    );
    expect(groups).toEqual([
      { name: 'nginx', container: null, count: 1, bytes: 30 },
      { name: 'nginx', container: 'web', count: 2, bytes: 25 },
    ]);
  });
});
