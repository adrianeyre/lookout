/**
 * Host Services for the Services page (PRD §15): the helper's list when there is a helper, or
 * the running ones from the Host root, with those stopped through Lookout. Read only when
 * asked, once for simultaneous requests, and kept for CACHE_MS.
 */
import {
  compareHostServices,
  type HostService,
  type HostServiceAction,
  type HostServicesHelper,
  type HostServicesSnapshot,
} from '@lookout/shared';
import type { HostRoot } from '../host-root.ts';
import type { HelperClient } from './helper-client.ts';
import type { HelperErrorCode, HelperService } from './helper/protocol.ts';
import { HostServiceReader } from './reader.ts';
import { StoppedStore, type StoppedService } from './stopped-store.ts';

export const HOST_SERVICES_CACHE_MS = 2000;
/** How long a stop that outlasted its time limit may still finish and be remembered. */
const LATE_STOP_MS = 10 * 60_000;

export const NO_HELPER =
  'Host Service Actions are off. The README says how to add the Host Services helper.';
export const HELPER_UNREACHABLE = 'The Host Services helper cannot be reached.';

interface Log {
  warn(object: object, message: string): void;
}

export type HostServiceOutcome =
  | { result: 'done'; name: string; snapshot: HostServicesSnapshot }
  | { result: 'off' | 'unreachable' | HelperErrorCode; error: string };

export interface HostServicesOptions {
  hostRoot: HostRoot;
  /** Null when no helper is configured: the page is then read-only. */
  helper: HelperClient | null;
  dataDir: string | null;
  log: Log;
  now?: () => number;
}

export class HostServices {
  readonly #reader: HostServiceReader;
  readonly #helper: HelperClient | null;
  readonly #stopped: StoppedStore;
  readonly #log: Log;
  readonly #now: () => number;
  #latest: HostServicesSnapshot | null = null;
  #reading: Promise<HostServicesSnapshot> | null = null;
  /** Counts actions begun and ended: a list read across one may already be out of date. */
  #changes = 0;
  #acting = false;
  #helperFailed = false;
  /** Stops still finishing, by name, and until when to wait for them. */
  readonly #late = new Map<string, number>();

  private constructor(options: HostServicesOptions, stopped: StoppedStore) {
    this.#now = options.now ?? Date.now;
    this.#reader = new HostServiceReader(options.hostRoot, this.#now);
    this.#helper = options.helper;
    this.#log = options.log;
    this.#stopped = stopped;
  }

  static async open(options: HostServicesOptions): Promise<HostServices> {
    return new HostServices(options, await StoppedStore.open(options.dataDir, options.log));
  }

  snapshot(): Promise<HostServicesSnapshot> {
    if (this.#latest && this.#now() - this.#latest.readAt < HOST_SERVICES_CACHE_MS) {
      return Promise.resolve(this.#latest);
    }
    return this.#read();
  }

  /** Starts, stops or restarts one, through the helper, which decides if it is allowed. */
  async act(action: HostServiceAction, name: string): Promise<HostServiceOutcome> {
    if (this.#helper === null) return { result: 'off', error: NO_HELPER };
    if (this.#acting) {
      return {
        result: 'busy',
        error: 'Another Host Service is being changed. Try again soon.',
      };
    }
    this.#acting = true;
    this.#changes += 1;
    let changed: string;
    try {
      let response;
      try {
        response = await this.#helper.act(action, name);
      } catch (error) {
        this.#log.warn({ err: error }, 'The Host Services helper cannot be reached');
        if (action === 'stop') await this.#rememberLate(name);
        return { result: 'unreachable', error: HELPER_UNREACHABLE };
      }
      if (!response.ok) {
        if (action === 'stop' && response.code === 'timeout') await this.#rememberLate(name);
        return { result: response.code, error: response.error };
      }
      this.#late.delete(response.name);
      if (action === 'stop') await this.#stopped.add(response.stopped);
      else await this.#stopped.remove([response.name]);
      changed = response.name;
    } finally {
      this.#acting = false;
      this.#changes += 1;
      this.#latest = null;
    }
    // A read under way began before the action ended, so wait for it and read again.
    await this.#reading?.catch(() => undefined);
    return { result: 'done', name: changed, snapshot: await this.#read() };
  }

  async #rememberLate(name: string) {
    this.#late.set(name, this.#now() + LATE_STOP_MS);
    await this.#stopped.add([{ name, description: await this.#reader.description(name) }]);
  }

  #read(): Promise<HostServicesSnapshot> {
    this.#reading ??= this.#readAll().finally(() => {
      this.#reading = null;
    });
    return this.#reading;
  }

  async #readAll(): Promise<HostServicesSnapshot> {
    const readAt = this.#now();
    const changes = this.#changes;
    const fromHelper = await this.#listFromHelper();
    const helper: HostServicesHelper =
      this.#helper === null ? 'off' : fromHelper === null ? 'unreachable' : 'ok';
    let unavailable: string | null = null;
    let services: HostService[];
    if (fromHelper !== null) services = await this.#withUsage(fromHelper);
    else {
      unavailable = await this.#reader.unavailable();
      services = unavailable === null ? await this.#listFromHostRoot() : [];
    }

    // An action that began or ended meanwhile leaves this list unsure what is running now.
    if (changes === this.#changes && !this.#acting && unavailable === null) {
      await this.#forget(services, fromHelper !== null);
    }
    const listed = new Set(services.map((service) => service.name));
    services.push(
      ...(unavailable === null ? this.#stopped.all : [])
        .filter(({ name }) => !listed.has(name))
        .map(stoppedRow),
    );
    const snapshot: HostServicesSnapshot = {
      unavailable,
      helper,
      services: services.sort(compareHostServices),
      readAt,
    };
    if (changes === this.#changes) this.#latest = snapshot;
    return snapshot;
  }

  /** Forgets the remembered ones that run again or, when the helper can tell, are gone. */
  async #forget(services: readonly HostService[], installedKnown: boolean) {
    const states = new Map(services.map(({ name, state }) => [name, state]));
    const now = this.#now();
    for (const [name, until] of this.#late) if (now >= until) this.#late.delete(name);
    await this.#stopped.remove(
      this.#stopped.all
        .map(({ name }) => name)
        .filter((name) => {
          const state = states.get(name);
          if (state === 'running') return !this.#late.has(name);
          return state === undefined && installedKnown;
        }),
    );
  }

  async #listFromHelper(): Promise<HelperService[] | null> {
    if (this.#helper === null) return null;
    let problem: object;
    try {
      const response = await this.#helper.list(this.#stopped.all.map(({ name }) => name));
      if (response.ok) {
        this.#helperFailed = false;
        return response.services;
      }
      problem = { code: response.code, error: response.error };
    } catch (error) {
      problem = { err: error };
    }
    // Once, not every 5 s while the page is open.
    if (!this.#helperFailed) {
      this.#log.warn(problem, 'The Host Services helper cannot list; reading the Host root');
    }
    this.#helperFailed = true;
    return null;
  }

  async #withUsage(services: readonly HelperService[]): Promise<HostService[]> {
    const usage = await this.#reader.usage(
      services.map(({ cgroup }) => cgroup).filter((cgroup) => cgroup !== null),
    );
    return services.map(({ cgroup, ...service }) => ({
      ...service,
      ...(usage.get(cgroup ?? '') ?? { memoryBytes: null, cpuPercent: null }),
    }));
  }

  async #listFromHostRoot(): Promise<HostService[]> {
    const running = await this.#reader.running();
    const [usage, startTimes, descriptions] = await Promise.all([
      this.#reader.usage(running.map(({ cgroup }) => cgroup)),
      this.#reader.startTimes(),
      Promise.all(running.map(({ name }) => this.#reader.description(name))),
    ]);
    return running.map(({ name, cgroup }, index) => ({
      ...plainRow(name, descriptions[index]!),
      state: 'running',
      startedAt: startTimes.get(name) ?? null,
      ...usage.get(cgroup)!,
    }));
  }
}

function plainRow(name: string, description: string): HostService {
  return {
    name,
    description,
    state: 'stopped',
    startedAt: null,
    memoryBytes: null,
    cpuPercent: null,
    sockets: [],
    alsoStops: [],
    alsoRestarts: [],
    protected: false,
    refused: {},
  };
}

const stoppedRow = ({ name, description }: StoppedService) => plainRow(name, description);
