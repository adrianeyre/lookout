import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isHostServiceName } from '@lookout/shared';
import { MAX_KNOWN } from './helper/protocol.ts';

/** The file in LOOKOUT_DATA_DIR that holds the Host Services stopped through Lookout. */
export const STOPPED_FILE = 'host-services.json';

export interface StoppedService {
  name: string;
  /** Kept to show while the helper is away. */
  description: string;
}

interface Log {
  warn(object: object, message: string): void;
}

/**
 * The Host Services stopped through Lookout, so they stay listed with Start after either
 * restarts (PRD SVC-2). Without a data directory they are kept only until Lookout restarts.
 */
export class StoppedStore {
  readonly #file: string | null;
  readonly #log: Log;
  #services: Map<string, StoppedService>;
  #writing: Promise<void> = Promise.resolve();

  private constructor(file: string | null, services: StoppedService[], log: Log) {
    this.#file = file;
    this.#services = new Map(services.map((service) => [service.name, service]));
    this.#log = log;
  }

  /** Never fails: a missing or damaged file is an empty list. */
  static async open(dataDir: string | null, log: Log): Promise<StoppedStore> {
    if (dataDir === null) return new StoppedStore(null, [], log);
    const file = join(dataDir, STOPPED_FILE);
    let stopped: StoppedService[] = [];
    try {
      const saved = JSON.parse(await readFile(file, 'utf8')) as { stopped?: unknown } | null;
      if (!Array.isArray(saved?.stopped)) throw new Error('no list in it');
      stopped = saved.stopped.filter(isStopped).slice(-MAX_KNOWN);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        log.warn({}, `Ignoring an unreadable ${STOPPED_FILE}`);
      }
    }
    return new StoppedStore(file, stopped, log);
  }

  get all(): StoppedService[] {
    return [...this.#services.values()];
  }

  async add(services: readonly StoppedService[]): Promise<void> {
    if (services.length === 0) return;
    for (const { name, description } of services) {
      this.#services.delete(name);
      this.#services.set(name, { name, description });
    }
    // The longest stopped go first.
    this.#services = new Map([...this.#services].slice(-MAX_KNOWN));
    await this.#save();
  }

  async remove(names: readonly string[]): Promise<void> {
    let changed = false;
    for (const name of names) changed = this.#services.delete(name) || changed;
    if (changed) await this.#save();
  }

  /** One write at a time, each whole and then renamed. A failed one is logged, not fatal. */
  #save(): Promise<void> {
    this.#writing = this.#writing.then(async () => {
      if (this.#file === null) return;
      const temporary = `${this.#file}.${process.pid}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify({ stopped: this.all }), { mode: 0o600 });
        await rename(temporary, this.#file);
      } catch (error) {
        this.#log.warn({ err: error }, `Could not write ${STOPPED_FILE}`);
      }
    });
    return this.#writing;
  }
}

function isStopped(value: unknown): value is StoppedService {
  return (
    typeof value === 'object' &&
    value !== null &&
    'name' in value &&
    isHostServiceName(value.name) &&
    'description' in value &&
    typeof value.description === 'string'
  );
}
