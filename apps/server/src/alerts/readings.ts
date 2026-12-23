import {
  ALERT_DELAY_MINUTES,
  thresholdLevel,
  tlsDaysLeft,
  tlsLevel,
  type ContainersSnapshot,
  type ContainerSummary,
  type HostedSite,
  type HostSample,
  type ProblemKind,
  type SitesSnapshot,
  type ThresholdLevel,
  type Thresholds,
  type WindowPoint,
} from '@lookout/shared';

/** One thing an Alert can be about, as it is now. */
export interface Reading {
  /** The same thing has the same key every time, across restarts: "disk:/", "container:web". */
  key: string;
  kind: ProblemKind;
  /**
   * `hold` is neither: not known just now (starting, not checked yet), or between the amber and
   * red thresholds. It starts no problem and ends none, so a value near a threshold does not
   * make one problem into many.
   */
  level: 'bad' | 'hold' | 'ok';
  title: string;
  detail: string;
  /** When it went wrong, if that is known better than "when Lookout first saw it". */
  from?: number;
  /** How long it must last before it is worth an email. */
  delayMs: number;
}

export interface ReadingInputs {
  now: number;
  thresholds: Thresholds;
  /** Null until the first sample. */
  sample: HostSample | null;
  /** The Live Window, for an average CPU rather than one sample of it. */
  points: WindowPoint[];
  containers: ContainersSnapshot;
  sites: SitesSnapshot;
}

export interface Readings {
  readings: Reading[];
  /** Kinds that cannot be read just now, so something missing from them is not gone. */
  unknown: Set<ProblemKind>;
}

const MINUTE_MS = 60_000;
const CPU_AVERAGE_MS = 5 * MINUTE_MS;

const LEVELS: Record<ThresholdLevel, Reading['level']> = {
  ok: 'ok',
  warn: 'hold',
  critical: 'bad',
};

/** Exit codes of a Container that was asked to stop: SIGINT, SIGKILL (a slow stop) and SIGTERM. */
const STOPPED_CODES = new Set([130, 137, 143]);

const percent = (value: number) => `${Math.floor(value)}%`;

function gigabytes(bytes: number): string {
  const gib = bytes / 1024 ** 3;
  return gib >= 10 ? `${Math.round(gib)} GiB` : `${gib.toFixed(1)} GiB`;
}

export function readAll(inputs: ReadingInputs): Readings {
  const { sample, containers, sites, thresholds, now } = inputs;
  const unknown = new Set<ProblemKind>();
  const readings: Reading[] = [
    {
      ...base('docker', 'docker'),
      level: containers.available ? 'ok' : 'bad',
      title: 'Docker unavailable',
      detail: 'Lookout cannot reach Docker',
    },
  ];
  if (containers.available) readings.push(...containers.containers.map(containerReading));
  else unknown.add('container');
  for (const site of sites.sites) readings.push(...siteReadings(site, sites, now));
  if (sample === null) {
    for (const kind of ['disk', 'memory', 'cpu'] as const) unknown.add(kind);
    return { readings, unknown };
  }
  for (const disk of sample.disks) {
    readings.push({
      ...base('disk', `disk:${disk.mountPoint}`),
      level: LEVELS[thresholdLevel(disk.usagePercent, thresholds)],
      title: `Disk nearly full: ${disk.mountPoint}`,
      detail: `${percent(disk.usagePercent)} used, ${gigabytes(disk.freeBytes)} free`,
    });
  }
  const { memory } = sample;
  readings.push({
    ...base('memory', 'memory'),
    level: LEVELS[thresholdLevel(memory.usagePercent, thresholds)],
    title: 'Memory nearly full',
    detail: `${percent(memory.usagePercent)} used, ${gigabytes(memory.availableBytes)} available`,
  });
  const cpu = averageCpu(inputs.points, now);
  if (cpu === null) unknown.add('cpu');
  else {
    readings.push({
      ...base('cpu', 'cpu'),
      level: LEVELS[thresholdLevel(cpu, thresholds)],
      title: 'CPU busy',
      detail: `${percent(cpu)} used on average`,
    });
  }
  return { readings, unknown };
}

function base(kind: ProblemKind, key: string): Pick<Reading, 'kind' | 'key' | 'delayMs'> {
  return { kind, key, delayMs: ALERT_DELAY_MINUTES[kind] * MINUTE_MS };
}

/** The mean over the last few minutes: one sample of a busy CPU says little. */
function averageCpu(points: WindowPoint[], now: number): number | null {
  const values = points
    .filter((point) => point.timestamp > now - CPU_AVERAGE_MS)
    .map((point) => point.cpuPercent)
    .filter((value) => value !== null);
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/**
 * A Container by its name, so one recreated by Compose is still the same one. This is narrower
 * than Flagged: a Container someone stopped is Flagged when it exits with a signal's code, but
 * that is no news to whoever stopped it.
 */
function containerReading(container: ContainerSummary): Reading {
  const { name, state, exitCode } = container;
  const reading = (level: Reading['level'], word = '', detail = '', from?: number | null) => ({
    ...base('container', `container:${name}`),
    level,
    title: `Container ${word}: ${name}`,
    detail,
    ...(from ? { from } : {}),
  });
  if (state === 'restarting') return reading('bad', 'restarting', 'Keeps restarting');
  if (state === 'running') {
    if (container.health === 'unhealthy') {
      return reading('bad', 'unhealthy', 'Its health check is failing');
    }
    return reading(container.health === 'starting' ? 'hold' : 'ok');
  }
  if (state === 'exited' && container.oomKilled) {
    return reading('bad', 'failed', 'Stopped: it ran out of memory', container.finishedAt);
  }
  if (state === 'exited' && exitCode !== null && exitCode !== 0 && !STOPPED_CODES.has(exitCode)) {
    return reading('bad', 'failed', `Exited with code ${exitCode}`, container.finishedAt);
  }
  return reading('ok');
}

function siteReadings(site: HostedSite, { settings }: SitesSnapshot, now: number): Reading[] {
  const { last, url, status } = site;
  const down = status === 'down';
  const reason =
    last?.error ?? (last?.statusCode ? `Answered with HTTP ${last.statusCode}` : 'No answer');
  const siteBase = base('site', `site:${url}`);
  const readings: Reading[] = [
    {
      ...siteBase,
      level: status === 'pending' ? 'hold' : down ? 'bad' : 'ok',
      title: `Website down: ${url}`,
      detail: reason,
      ...(down && site.downSince !== null ? { from: site.downSince } : {}),
      // Never on the strength of one failed check, however far apart checks are.
      delayMs: Math.max(siteBase.delayMs, settings.checkIntervalMs + MINUTE_MS),
    },
  ];
  if (!url.startsWith('https:')) return readings;
  const certificate = last?.tls ?? null;
  // A site that is down is one problem, not two.
  const known = certificate !== null && !down && status !== 'pending';
  const level = tlsLevel(certificate, now, settings.tls);
  const days = certificate ? tlsDaysLeft(certificate, now) : 0;
  readings.push({
    ...base('certificate', `certificate:${url}`),
    level: known ? LEVELS[level] : 'hold',
    title: `Certificate problem: ${url}`,
    detail: !certificate
      ? ''
      : certificate.validTo <= now
        ? 'It has expired'
        : !certificate.hostnameMatches
          ? 'It is for another name'
          : !certificate.trusted || certificate.error !== null
            ? 'It is not trusted'
            : `It expires in ${days} ${days === 1 ? 'day' : 'days'}`,
  });
  return readings;
}
