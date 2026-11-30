/**
 * What uses the Host's memory, for the Memory page: /proc/meminfo split into its parts, and
 * each process's resident memory, grouped by program and the Container it runs in.
 *
 * What it reads: /proc/meminfo, and for each process only `status` (its name and memory) and
 * `cgroup` (which Container it is in), both readable by any user. Never `cmdline` or
 * `environ`, which can hold secrets. It is read when the page asks, at most once every
 * MEMORY_DETAIL_CACHE_MS, one read at a time, and nothing is kept.
 */
import {
  MEMORY_TOP_PROCESSES,
  type MemoryDetail,
  type MemoryPart,
  type MemoryProcess,
} from '@lookout/shared';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import type { HostRoot } from '../host-root.ts';
import { parseMeminfo } from './memory.ts';

/** A detail read this recently is answered again rather than read anew. */
export const MEMORY_DETAIL_CACHE_MS = 3000;
/** Processes looked at, at most. */
const MAX_PROCESSES = 20_000;
/** Processes read at once. */
const BATCH = 64;
/** A Docker Container's ID, as it appears in a process's cgroup path. */
const CONTAINER_ID = /(?:docker[-/]|containers\/|\/)([0-9a-f]{64})(?:\.scope)?(?:\/|$)/m;

/** /proc/meminfo as the Memory page's parts, which add up to its total. */
export function memoryParts(meminfo: string): {
  totalBytes: number;
  usedBytes: number;
  parts: MemoryPart[];
} {
  const fields = parseMeminfo(meminfo);
  const get = (name: string) => fields.get(name) ?? 0;
  const totalBytes = get('MemTotal');
  const free = Math.min(totalBytes, get('MemFree'));
  const shared = get('Shmem');
  const apps = get('AnonPages');
  // Shmem is counted in Cached; here it is shown on its own.
  const cache = Math.max(0, get('Cached') + get('Buffers') + get('SReclaimable') - shared);
  const kernel = Math.max(0, totalBytes - free - apps - shared - cache);
  const available = fields.get('MemAvailable') ?? free + cache;
  return {
    totalBytes,
    usedBytes: Math.max(0, totalBytes - available),
    parts: [
      {
        key: 'apps',
        name: 'Programs',
        bytes: apps,
        description: 'Memory programs have asked for and are using.',
      },
      {
        key: 'shared',
        name: 'Shared memory',
        bytes: shared,
        description: 'tmpfs files and memory programs share.',
      },
      {
        key: 'cache',
        name: 'Cache',
        bytes: cache,
        description: 'Recently read files, given back as soon as programs need it.',
      },
      {
        key: 'kernel',
        name: 'Kernel',
        bytes: kernel,
        description: "The kernel's own memory, and what it does not break down.",
      },
      { key: 'free', name: 'Free', bytes: free, description: 'Not used for anything.' },
    ],
  };
}

/** A process's name and resident memory from its `status`, or null for a kernel thread. */
export function parseStatus(status: string): { name: string; bytes: number } | null {
  const name = /^Name:\t(.*)$/m.exec(status)?.[1];
  const rss = /^VmRSS:\s+(\d+) kB$/m.exec(status)?.[1];
  if (name === undefined || rss === undefined) return null;
  return { name: name.slice(0, 64), bytes: Number(rss) * 1024 };
}

/** The Docker Container ID in a process's `cgroup`, or null if it runs on the Host itself. */
export function containerIdOf(cgroup: string): string | null {
  return CONTAINER_ID.exec(cgroup)?.[1] ?? null;
}

/** Groups processes by program and Container, largest first. */
export function groupProcesses(
  processes: readonly { name: string; bytes: number; containerId: string | null }[],
  containerName: (id: string) => string | null,
  top = MEMORY_TOP_PROCESSES,
): MemoryProcess[] {
  const groups = new Map<string, MemoryProcess>();
  for (const p of processes) {
    const container =
      p.containerId === null ? null : (containerName(p.containerId) ?? p.containerId.slice(0, 12));
    const key = `${container ?? ''}\u0000${p.name}`;
    const group = groups.get(key) ?? { name: p.name, container, count: 0, bytes: 0 };
    group.count += 1;
    group.bytes += p.bytes;
    groups.set(key, group);
  }
  return [...groups.values()]
    .filter((g) => g.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
    .slice(0, top);
}

/** Reads the memory detail, at most once every MEMORY_DETAIL_CACHE_MS and one read at a time. */
export class MemoryDetailReader {
  readonly #hostRoot: HostRoot;
  readonly #containerName: (id: string) => string | null;
  readonly #now: () => number;
  #latest: MemoryDetail | null = null;
  #reading: Promise<MemoryDetail> | null = null;

  constructor(
    hostRoot: HostRoot,
    containerName: (id: string) => string | null,
    now: () => number = Date.now,
  ) {
    this.#hostRoot = hostRoot;
    this.#containerName = containerName;
    this.#now = now;
  }

  read(): Promise<MemoryDetail> {
    if (this.#latest && this.#now() - this.#latest.readAt < MEMORY_DETAIL_CACHE_MS) {
      return Promise.resolve(this.#latest);
    }
    this.#reading ??= this.#read().finally(() => {
      this.#reading = null;
    });
    return this.#reading;
  }

  async #read(): Promise<MemoryDetail> {
    const meminfo = memoryParts(await this.#hostRoot.readText('proc/meminfo'));
    const pids = ((await this.#hostRoot.readDirOrNull('proc')) ?? [])
      .filter((name) => /^\d+$/.test(name))
      .slice(0, MAX_PROCESSES);
    const processes: { name: string; bytes: number; containerId: string | null }[] = [];
    let unreadable = 0;
    for (let i = 0; i < pids.length; i += BATCH) {
      await Promise.all(
        pids.slice(i, i + BATCH).map(async (pid) => {
          const status = await this.#hostRoot.readTextOrNull(`proc/${pid}/status`);
          const parsed = status === null ? null : parseStatus(status);
          if (status === null) unreadable += 1;
          if (!parsed) return;
          const cgroup = (await this.#hostRoot.readTextOrNull(`proc/${pid}/cgroup`)) ?? '';
          processes.push({ ...parsed, containerId: containerIdOf(cgroup) });
        }),
      );
      await yieldToLoop();
    }
    this.#latest = {
      ...meminfo,
      processes: groupProcesses(processes, this.#containerName),
      unreadable,
      readAt: this.#now(),
    };
    return this.#latest;
  }
}
