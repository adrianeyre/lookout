/**
 * The Host Services running now, from the Host root alone (PRD SVC-2, SVC-3): no helper and no
 * new access. Names, memory and CPU come from their cgroups under system.slice, descriptions
 * from their unit files, and start times from their processes.
 *
 * What it reads of a process is only `cgroup` (which service it is in) and `stat` (when it
 * started). Never `cmdline` or `environ`, which can hold secrets.
 */
import { setImmediate as yieldToLoop, setTimeout as sleep } from 'node:timers/promises';
import {
  HOST_SERVICE_MEMORY_WARN_PERCENT,
  isHostServiceName,
  type HostServiceHealth,
  type HostServiceUsage,
  type HostServiceWarning,
} from '@lookout/shared';
import type { HostRoot } from '../host-root.ts';

const CGROUP_ROOT = 'sys/fs/cgroup';
/** Where units live, the ones that win first (systemd.unit(5)). */
export const UNIT_FOLDERS = [
  'etc/systemd/system',
  'run/systemd/system',
  'run/systemd/transient',
  'run/systemd/generator',
  'usr/local/lib/systemd/system',
  'usr/lib/systemd/system',
  'lib/systemd/system',
  'run/systemd/generator.late',
];
/** Slices inside slices looked into. */
const MAX_SLICE_DEPTH = 6;
const MAX_SERVICES = 1000;
const MAX_PROCESSES = 20_000;
/** Processes read at once. */
const BATCH = 64;
const MAX_DESCRIPTION = 300;
/** Unit files change rarely; the page asks every 5 s. */
const DESCRIPTION_CACHE_MS = 60_000;
/** The first CPU reading needs two samples, this far apart. */
const FIRST_SAMPLE_MS = 250;
/** An earlier sample older than this says little about now. */
const SAMPLE_MAX_AGE_MS = 30_000;
/** The kernel gives start times in hundredths of a second (USER_HZ) on every Linux port Node runs on. */
const TICKS_PER_SECOND = 100;

export interface RunningService {
  name: string;
  /** Its cgroup, from the cgroup root, such as `/system.slice/cron.service`. */
  cgroup: string;
}

export interface Usage {
  memoryBytes: number | null;
  cpuPercent: number | null;
  warnings: HostServiceWarning[];
}

interface CpuSample {
  usageUs: number;
  at: number;
}

export class HostServiceReader {
  readonly #hostRoot: HostRoot;
  readonly #now: () => number;
  #cpu = new Map<string, CpuSample>();
  #descriptions = new Map<string, { text: string; at: number }>();

  constructor(hostRoot: HostRoot, now: () => number = Date.now) {
    this.#hostRoot = hostRoot;
    this.#now = now;
  }

  /** Why this Host's services cannot be listed, or null if they can. */
  async unavailable(): Promise<string | null> {
    // systemd makes this folder when it is the Host's init (sd_booted(3)).
    if ((await this.#hostRoot.readDirOrNull('run/systemd/system')) === null) {
      return 'This Host does not run systemd, or Lookout cannot see it, so it has no Host Services to list.';
    }
    if ((await this.#hostRoot.readTextOrNull(`${CGROUP_ROOT}/cgroup.controllers`)) === null) {
      return 'This Host does not use cgroup v2, which Lookout reads Host Services from.';
    }
    if ((await this.#hostRoot.readDirOrNull(`${CGROUP_ROOT}/system.slice`)) === null) {
      return 'Lookout cannot read this Host’s system.slice cgroup.';
    }
    return null;
  }

  /** Every service with a process in it. Containers are scopes, so they are never here. */
  async running(): Promise<RunningService[]> {
    const services: RunningService[] = [];
    const visit = async (slice: string, depth: number): Promise<void> => {
      const names = (await this.#hostRoot.readDirOrNull(`${CGROUP_ROOT}${slice}`)) ?? [];
      await Promise.all(
        names.map(async (folder) => {
          const cgroup = `${slice}/${folder}`;
          if (folder.endsWith('.slice')) {
            if (depth < MAX_SLICE_DEPTH) await visit(cgroup, depth + 1);
            return;
          }
          const name = unescapeCgroup(folder);
          if (!isHostServiceName(name)) return;
          const events = await this.#hostRoot.readTextOrNull(
            `${CGROUP_ROOT}${cgroup}/cgroup.events`,
          );
          if (events !== null && /^populated 0$/m.test(events)) return;
          if (services.length < MAX_SERVICES) services.push({ name, cgroup });
        }),
      );
    };
    await visit('/system.slice', 0);
    return services;
  }

  /** Memory and CPU by cgroup, as for Containers: without cached files, and of one core. */
  async usage(cgroups: readonly string[]): Promise<Map<string, Usage>> {
    const readable = cgroups.filter(isCgroupPath);
    const isRecent = (sample: CpuSample) => this.#now() - sample.at < SAMPLE_MAX_AGE_MS;
    if (![...this.#cpu.values()].some(isRecent) && readable.length > 0) {
      this.#cpu = await this.#sampleCpu(readable);
      await sleep(FIRST_SAMPLE_MS);
    }
    const [samples, memory] = await Promise.all([
      this.#sampleCpu(readable),
      Promise.all(readable.map((cgroup) => this.#memory(cgroup))),
    ]);
    const before = this.#cpu;
    this.#cpu = samples;
    return new Map(
      readable.map((cgroup, index) => {
        const was = before.get(cgroup);
        const is = samples.get(cgroup);
        const usage: Usage = { ...memory[index]!, cpuPercent: null };
        // Less than before means it restarted in between: unknown until the next read.
        if (was && is && isRecent(was) && is.at > was.at && is.usageUs >= was.usageUs) {
          const share = (is.usageUs - was.usageUs) / 1000 / (is.at - was.at);
          usage.cpuPercent = Math.round(share * 1000) / 10;
        }
        return [cgroup, usage];
      }),
    );
  }

  /** A service's description from its unit file, or its name when that cannot be read. */
  async description(name: string): Promise<string> {
    const cached = this.#descriptions.get(name);
    if (cached && this.#now() - cached.at < DESCRIPTION_CACHE_MS) return cached.text;
    const text = (await this.#readDescription(name)) ?? name.replace(/\.service$/, '');
    if (this.#descriptions.size > MAX_SERVICES) this.#descriptions.clear();
    this.#descriptions.set(name, { text, at: this.#now() });
    return text;
  }

  /**
   * When each service's oldest process started, ms since the epoch. `cgroup.procs` reads as
   * zeros from inside a Container, so it goes the other way: from each process to its service.
   */
  async startTimes(): Promise<Map<string, number>> {
    const times = new Map<string, number>();
    const stat = await this.#hostRoot.readTextOrNull('proc/stat');
    const bootSeconds = Number(/^btime (\d+)$/m.exec(stat ?? '')?.[1] ?? Number.NaN);
    if (!Number.isFinite(bootSeconds)) return times;
    const pids = ((await this.#hostRoot.readDirOrNull('proc')) ?? [])
      .filter((name) => /^\d+$/.test(name))
      .slice(0, MAX_PROCESSES);
    for (let i = 0; i < pids.length; i += BATCH) {
      await Promise.all(
        pids.slice(i, i + BATCH).map(async (pid) => {
          const cgroup = await this.#hostRoot.readTextOrNull(`proc/${pid}/cgroup`);
          const service = cgroup === null ? null : serviceOfCgroup(cgroup);
          if (service === null) return;
          const ticks = startTicks((await this.#hostRoot.readTextOrNull(`proc/${pid}/stat`)) ?? '');
          if (ticks === null) return;
          const at = Math.round((bootSeconds + ticks / TICKS_PER_SECOND) * 1000);
          times.set(service, Math.min(at, times.get(service) ?? Number.POSITIVE_INFINITY));
        }),
      );
      await yieldToLoop();
    }
    return times;
  }

  async #sampleCpu(cgroups: readonly string[]): Promise<Map<string, CpuSample>> {
    const samples = new Map<string, CpuSample>();
    await Promise.all(
      cgroups.map(async (cgroup) => {
        const text = await this.#hostRoot.readTextOrNull(`${CGROUP_ROOT}${cgroup}/cpu.stat`);
        const usage = /^usage_usec (\d+)$/m.exec(text ?? '')?.[1];
        if (usage !== undefined) {
          samples.set(cgroup, { usageUs: Number(usage), at: this.#now() });
        }
      }),
    );
    return samples;
  }

  /** What one service has used, and what it is short of, for its own page. */
  async detail(cgroup: string): Promise<{ usage: HostServiceUsage; health: HostServiceHealth }> {
    const read = (file: string) =>
      isCgroupPath(cgroup)
        ? this.#hostRoot.readTextOrNull(`${CGROUP_ROOT}${cgroup}/${file}`)
        : Promise.resolve(null);
    const number = async (file: string) => wholeNumber(await read(file));
    const pressure = async (file: string) => pressureOf(await read(file));
    const [memoryPeakBytes, swapBytes, io, tasks, tasksPeak, events, memoryLimitBytes, taskLimit] =
      await Promise.all([
        number('memory.peak'),
        number('memory.swap.current'),
        read('io.stat').then((text) => this.#discTraffic(text)),
        number('pids.current'),
        number('pids.peak'),
        read('memory.events'),
        number('memory.max'),
        number('pids.max'),
      ]);
    const [cpu, memory, disc] = await Promise.all([
      pressure('cpu.pressure'),
      pressure('memory.pressure'),
      pressure('io.pressure'),
    ]);
    return {
      usage: { memoryPeakBytes, swapBytes, ...io, tasks, tasksPeak },
      health: {
        outOfMemoryKills: outOfMemoryKills(events),
        memoryLimitBytes,
        taskLimit,
        pressure: { cpu, memory, io: disc },
      },
    };
  }

  /**
   * Bytes read and written, from `io.stat`. The kernel counts the same bytes again for each
   * layer they pass through (LVM, encryption, loop devices), so only real discs are added up.
   */
  async #discTraffic(
    text: string | null,
  ): Promise<{ readBytes: number | null; writtenBytes: number | null }> {
    if (text === null) return { readBytes: null, writtenBytes: null };
    let readBytes = 0;
    let writtenBytes = 0;
    for (const line of text.split('\n')) {
      const device = /^(\d+:\d+) /.exec(line)?.[1];
      if (device === undefined || (await this.#isLayer(device))) continue;
      readBytes += Number(/ rbytes=(\d+)/.exec(line)?.[1] ?? 0);
      writtenBytes += Number(/ wbytes=(\d+)/.exec(line)?.[1] ?? 0);
    }
    return { readBytes, writtenBytes };
  }

  async #isLayer(device: string): Promise<boolean> {
    const folder = `sys/dev/block/${device}`;
    const name = (await this.#hostRoot.readLinkOrNull(folder))?.split('/').at(-1) ?? '';
    if (/^(?:loop|ram|zram)\d/.test(name)) return true;
    return ((await this.#hostRoot.readDirOrNull(`${folder}/slaves`)) ?? []).length > 0;
  }

  async #memory(cgroup: string): Promise<Pick<Usage, 'memoryBytes' | 'warnings'>> {
    const [current, stat, limit, events] = await Promise.all(
      ['memory.current', 'memory.stat', 'memory.max', 'memory.events'].map((file) =>
        this.#hostRoot.readTextOrNull(`${CGROUP_ROOT}${cgroup}/${file}`),
      ),
    );
    const warnings: HostServiceWarning[] = [];
    if ((outOfMemoryKills(events!) ?? 0) > 0) warnings.push('out-of-memory');
    const total = wholeNumber(current!);
    if (total === null) return { memoryBytes: null, warnings };
    const inactive = Number(/^inactive_file (\d+)$/m.exec(stat ?? '')?.[1] ?? 0);
    const memoryBytes = inactive < total ? total - inactive : total;
    const max = wholeNumber(limit!);
    if (max !== null && max > 0 && memoryBytes >= (max * HOST_SERVICE_MEMORY_WARN_PERCENT) / 100) {
      warnings.push('near-memory-limit');
    }
    return { memoryBytes, warnings };
  }

  async #readDescription(name: string): Promise<string | null> {
    const template = name.replace(/@.+(?=\.service$)/, '@');
    for (const file of new Set([name, template])) {
      for (const folder of UNIT_FOLDERS) {
        const text = await this.#descriptionIn(`${folder}/${file}`);
        if (text !== null) return expandSpecifiers(text, name);
      }
    }
    return null;
  }

  /** The Description= in a unit file's [Unit] section, or null. */
  async #descriptionIn(file: string): Promise<string | null> {
    let description: string | null = null;
    let inUnit = false;
    try {
      for await (const line of this.#hostRoot.readLines(file)) {
        if (/^\s*\[/.test(line)) {
          if (inUnit) break;
          inUnit = line.trim() === '[Unit]';
          continue;
        }
        const value = inUnit ? /^\s*Description\s*=\s*(.*?)\s*$/.exec(line)?.[1] : undefined;
        if (value !== undefined) description = value.slice(0, MAX_DESCRIPTION);
      }
    } catch {
      // Missing, unreadable, or an absolute link, which HostRoot refuses.
      return null;
    }
    return description === '' ? null : description;
  }
}

/** A cgroup file holding one number, or null for `max` (no limit) or anything else. */
function wholeNumber(text: string | null): number | null {
  return text !== null && /^\d+\s*$/.test(text) ? Number(text) : null;
}

function outOfMemoryKills(events: string | null): number | null {
  const kills = /^oom_kill (\d+)$/m.exec(events ?? '')?.[1];
  return kills === undefined ? null : Number(kills);
}

/** The share of the last minute in which something waited, from a `*.pressure` file. */
function pressureOf(text: string | null): number | null {
  const share = /^some .*\bavg60=(\d+(?:\.\d+)?)/m.exec(text ?? '')?.[1];
  return share === undefined ? null : Number(share);
}

/** systemd puts `_` before a cgroup's name where the kernel could mistake it for its own file. */
export function unescapeCgroup(folder: string): string {
  return folder.startsWith('_') ? folder.slice(1) : folder;
}

/** A plain path from the cgroup root. HostRoot also keeps it inside the Host root. */
function isCgroupPath(cgroup: string): boolean {
  return cgroup.startsWith('/') && !cgroup.split('/').includes('..') && !cgroup.includes('\0');
}

/**
 * The service a process belongs to, from its `cgroup` file. From inside a Container the path
 * is relative to the Container's own (`0::/../cron.service`), so only its end is certain. The
 * first unit in it is what systemd started: a service inside a Container, or a user's own under
 * `user@1000.service`, is not a Host Service.
 */
export function serviceOfCgroup(text: string): string | null {
  const path = /^0::(\/.*)$/m.exec(text)?.[1];
  if (path === undefined) return null;
  const unit = path
    .split('/')
    .find((part) => part !== '' && part !== '..' && !part.endsWith('.slice'));
  if (unit === undefined) return null;
  const name = unescapeCgroup(unit);
  return isHostServiceName(name) ? name : null;
}

/** When a process started, in clock ticks since boot: field 22 of its `stat`. */
export function startTicks(stat: string): number | null {
  // The second field, its name in brackets, can hold spaces and brackets itself.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const ticks = fields[22 - 3];
  return ticks !== undefined && /^\d+$/.test(ticks) ? Number(ticks) : null;
}

/** Fills in the specifiers unit files use in descriptions, or null if there are others. */
export function expandSpecifiers(text: string, name: string): string | null {
  const full = name.replace(/\.service$/, '');
  const at = full.indexOf('@');
  const prefix = at === -1 ? full : full.slice(0, at);
  const instance = at === -1 ? '' : full.slice(at + 1);
  const values: Partial<Record<string, string>> = {
    n: name,
    N: full,
    p: prefix,
    P: unescapeUnit(prefix),
    i: instance,
    I: unescapeUnit(instance),
    '%': '%',
  };
  const used = [...text.matchAll(/%(.)/g)].map((match) => match[1]!);
  if (used.some((specifier) => values[specifier] === undefined)) return null;
  return text.replace(/%(.)/g, (_, specifier: string) => values[specifier]!);
}

/** systemd-escape's reverse: `-` is `/`, and `\x2d` is `-`. */
function unescapeUnit(text: string): string {
  return text
    .replace(/-/g, '/')
    .replace(/\\x([0-9a-f]{2})/g, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
}
