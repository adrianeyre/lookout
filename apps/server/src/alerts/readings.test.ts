import { DEFAULT_THRESHOLDS, type HostSample, type HostedSite } from '@lookout/shared';
import { describe, expect, it } from 'vitest';
import { makeContainer } from '../../test-support/fake-docker.ts';
import { summaryOf, type InspectedContainer } from '../docker/parse.ts';
import { readAll, type ReadingInputs } from './readings.ts';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const DAY = 86_400_000;
const GIB = 1024 ** 3;

const sample = (over: { disk?: number; memory?: number } = {}): HostSample =>
  ({
    timestamp: NOW,
    disks: [{ mountPoint: '/', usagePercent: over.disk ?? 40, freeBytes: 14 * GIB }],
    memory: { usagePercent: over.memory ?? 40, availableBytes: 1.25 * GIB },
  }) as unknown as HostSample;

const inputs = (over: Partial<ReadingInputs> = {}): ReadingInputs => ({
  now: NOW,
  thresholds: DEFAULT_THRESHOLDS,
  sample: sample(),
  points: [],
  containers: { available: true, containers: [] },
  sites: {
    settings: {
      checkIntervalMs: 60_000,
      timeoutMs: 10_000,
      slowMs: 2000,
      tls: { warnDays: 14, criticalDays: 7 },
      historyCapacity: 15,
    },
    sites: [],
  },
  ...over,
});

const find = (over: Partial<ReadingInputs>, key: string) =>
  readAll(inputs(over)).readings.find((reading) => reading.key === key);

const container = (over: Partial<InspectedContainer>) =>
  find(
    {
      containers: {
        available: true,
        containers: [summaryOf(makeContainer({ id: 'abc', name: 'web', ...over }))],
      },
    },
    'container:web',
  );

describe('Containers', () => {
  it.each([
    [{ state: 'running' }, 'ok'],
    [{ state: 'running', health: 'healthy' }, 'ok'],
    [{ state: 'running', health: 'starting' }, 'hold'],
    [{ state: 'running', health: 'unhealthy' }, 'bad'],
    [{ state: 'restarting', exitCode: 0 }, 'bad'],
    [{ state: 'exited', exitCode: 0 }, 'ok'],
    [{ state: 'exited', exitCode: 1 }, 'bad'],
    // Someone stopped it: SIGINT, SIGKILL after the grace period, SIGTERM.
    [{ state: 'exited', exitCode: 130 }, 'ok'],
    [{ state: 'exited', exitCode: 137 }, 'ok'],
    [{ state: 'exited', exitCode: 143 }, 'ok'],
    // Docker marks a stopped Container unhealthy too.
    [{ state: 'exited', exitCode: 143, health: 'unhealthy' }, 'ok'],
    [{ state: 'exited', exitCode: 137, oomKilled: true }, 'bad'],
    [{ state: 'paused' }, 'ok'],
  ] as const)('%j is %s', (over, level) => {
    expect(container(over)?.level).toBe(level);
  });

  it('says what happened, and since when', () => {
    expect(container({ state: 'exited', exitCode: 3, finishedAt: NOW - 5000 })).toMatchObject({
      title: 'Container failed: web',
      detail: 'Exited with code 3',
      from: NOW - 5000,
    });
  });

  it('are unknown, not gone, while Docker is unavailable', () => {
    const { readings, unknown } = readAll(
      inputs({ containers: { available: false, containers: [] } }),
    );
    expect(unknown.has('container')).toBe(true);
    expect(readings.find((r) => r.key === 'docker')?.level).toBe('bad');
  });
});

describe('Host Metrics', () => {
  it.each([
    [79, 'ok'],
    [85, 'hold'],
    [93.4, 'bad'],
  ] as const)('a disk at %s%% is %s', (disk, level) => {
    expect(find({ sample: sample({ disk }) }, 'disk:/')?.level).toBe(level);
  });

  it('describes the figures', () => {
    expect(find({ sample: sample({ disk: 93.4 }) }, 'disk:/')?.detail).toBe(
      '93% used, 14 GiB free',
    );
    expect(find({ sample: sample({ memory: 95 }) }, 'memory')).toMatchObject({
      level: 'bad',
      detail: '95% used, 1.3 GiB available',
    });
  });

  it('judges the CPU by its average, not by one sample', () => {
    const points = (values: (number | null)[]) =>
      values.map((cpuPercent, i) => ({ timestamp: NOW - i * 1000, cpuPercent })) as never;
    expect(find({ points: points([100, 20, 30, null]) }, 'cpu')?.level).toBe('ok');
    expect(find({ points: points([96, 88, 98]) }, 'cpu')?.level).toBe('bad');
    expect(readAll(inputs({ points: [] })).unknown.has('cpu')).toBe(true);
  });

  it('are unknown before the first sample', () => {
    expect([...readAll(inputs({ sample: null })).unknown]).toEqual(['disk', 'memory', 'cpu']);
  });
});

describe('Hosted Sites', () => {
  const site = (over: Partial<HostedSite>, checkIntervalMs = 60_000) => {
    const base = inputs();
    const value = {
      url: 'https://shop.example/',
      status: 'up',
      downSince: null,
      last: null,
      ...over,
    } as HostedSite;
    return readAll({
      ...base,
      sites: { settings: { ...base.sites.settings, checkIntervalMs }, sites: [value] },
    }).readings.filter((r) => r.kind === 'site' || r.kind === 'certificate');
  };
  const tls = {
    subject: null,
    issuer: 'CA',
    validTo: NOW + 60 * DAY,
    hostnameMatches: true,
    trusted: true,
    error: null,
  };
  const last = (over: object) => ({ statusCode: 200, error: null, tls, ...over }) as never;

  it('a site that is down is one problem, whatever its certificate', () => {
    const [down, certificate] = site({
      status: 'down',
      downSince: NOW - 1000,
      last: last({ statusCode: 502, tls: { ...tls, trusted: false } }),
    });
    expect(down).toMatchObject({
      level: 'bad',
      title: 'Website down: https://shop.example/',
      detail: 'Answered with HTTP 502',
      from: NOW - 1000,
    });
    expect(certificate?.level).toBe('hold');
  });

  it('slow is not a problem, and not checked yet is not known', () => {
    expect(site({ status: 'slow', last: last({}) }).map((r) => r.level)).toEqual(['ok', 'ok']);
    expect(site({ status: 'pending' }).map((r) => r.level)).toEqual(['hold', 'hold']);
  });

  it('waits for a second failed check when checks are far apart', () => {
    expect(site({}, 60_000)[0]?.delayMs).toBe(5 * 60_000);
    expect(site({}, 3_600_000)[0]?.delayMs).toBe(61 * 60_000);
  });

  it.each([
    [{ validTo: NOW + 60 * DAY }, 'ok', null],
    [{ validTo: NOW + 10 * DAY }, 'hold', null],
    [{ validTo: NOW + 2.5 * DAY }, 'bad', 'It expires in 3 days'],
    [{ validTo: NOW - DAY, trusted: false }, 'bad', 'It has expired'],
    [{ trusted: false }, 'bad', 'It is not trusted'],
    [{ hostnameMatches: false }, 'bad', 'It is for another name'],
  ] as const)('a certificate with %j is %s', (over, level, detail) => {
    const certificate = site({ last: last({ tls: { ...tls, ...over } }) })[1];
    expect(certificate?.level).toBe(level);
    if (detail) expect(certificate?.detail).toBe(detail);
  });
});
