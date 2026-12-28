/**
 * What the helper asks of systemd over D-Bus, and all it ever asks: list and read units, and
 * StartUnit, StopUnit and RestartUnit. It has no way to enable, disable, mask or edit one.
 */
import type { HostServiceFailure } from '@lookout/shared';
import { DBUS_NAME, DBusConnection } from './dbus.ts';

const NAME = 'org.freedesktop.systemd1';
const PATH = '/org/freedesktop/systemd1';
const MANAGER = 'org.freedesktop.systemd1.Manager';
const UNIT = 'org.freedesktop.systemd1.Unit';
const SERVICE = 'org.freedesktop.systemd1.Service';

/** How a process ended (sigaction(2)): it exited, a signal killed it, or it also left a dump. */
const CLD_EXITED = 1;
const CLD_KILLED = 2;
const CLD_DUMPED = 3;

/** The dependencies the helper follows, by systemd's names for them. */
const RELATIONS = [
  'Requires',
  'Requisite',
  'BindsTo',
  'Wants',
  'Upholds',
  'RequiredBy',
  'RequisiteOf',
  'BoundBy',
  'ConsistsOf',
  'PropagatesStopTo',
  'WantedBy',
  'UpheldBy',
  'Conflicts',
  'ConflictedBy',
  'Triggers',
  'TriggeredBy',
  'OnSuccess',
  'OnFailure',
] as const;
export type Relation = (typeof RELATIONS)[number];

export interface Unit {
  /** systemd's own name for it, whatever name it was asked for by. */
  id: string;
  /** That name and every alias. */
  names: string[];
  description: string;
  /** `loaded`, or `not-found`, `masked`, `error`… */
  loadState: string;
  activeState: string;
  subState: string;
  /** When it last became active, ms since the epoch, or null. */
  activeSince: number | null;
  /** False when the last start was skipped because a Condition… was not met. */
  conditionMet: boolean;
  refuseManualStart: boolean;
  refuseManualStop: boolean;
  /** It reboots or powers off the Host when it succeeds or fails. */
  endsHost: boolean;
  relations: Record<Relation, string[]>;
}

export type JobMethod = 'StartUnit' | 'StopUnit' | 'RestartUnit';

/** A unit's D-Bus path: anything but a letter or digit is escaped, as is a leading digit. */
export function unitPath(name: string): string {
  const escaped = [...Buffer.from(name, 'utf8')]
    .map((byte, index) => {
      const char = String.fromCharCode(byte);
      const plain = index === 0 ? /[A-Za-z]/ : /[A-Za-z0-9]/;
      return plain.test(char) ? char : `_${byte.toString(16).padStart(2, '0')}`;
    })
    .join('');
  return `${PATH}/unit/${escaped}`;
}

/** Up, or on its way up or down: anything but stopped or failed. */
export function isUp(unit: Pick<Unit, 'activeState'>): boolean {
  return unit.activeState !== 'inactive' && unit.activeState !== 'failed';
}

export class Systemd {
  readonly #bus: DBusConnection;
  readonly #units = new Map<string, Promise<Unit>>();
  #subscribed: Promise<void> | undefined;

  constructor(bus: DBusConnection) {
    this.#bus = bus;
  }

  /** Runs `use` with a new connection to the Host's system bus, then closes it. */
  static async with<T>(busPath: string, use: (systemd: Systemd) => Promise<T>): Promise<T> {
    const bus = await DBusConnection.open(busPath);
    try {
      return await use(new Systemd(bus));
    } finally {
      bus.close();
    }
  }

  /** The names of the services that are up or failed. */
  async activeServices(): Promise<string[]> {
    const [units] = (await this.#manager('ListUnitsByPatterns', 'asas', [
      ['active', 'reloading', 'activating', 'deactivating', 'failed'],
      ['*.service'],
    ])) as [unknown[][]];
    return units.map((unit) => unit[0] as string);
  }

  /** Reads a unit, loading it if it is installed but idle. Each is read once until `forget`. */
  unit(name: string): Promise<Unit> {
    let unit = this.#units.get(name);
    if (!unit) {
      unit = this.#readUnit(name);
      this.#units.set(name, unit);
    }
    return unit;
  }

  /** Reads every unit anew from here on. */
  forget(): void {
    this.#units.clear();
  }

  /** The cgroup a service runs in, such as `/system.slice/cron.service`, or null. */
  async cgroup(id: string): Promise<string | null> {
    const value = await this.#serviceProperty(id, 'ControlGroup');
    return typeof value === 'string' && value !== '' ? value : null;
  }

  /** How often systemd has restarted a service by itself, or null. */
  async restarts(id: string): Promise<number | null> {
    const value = await this.#serviceProperty(id, 'NRestarts');
    return typeof value === 'number' ? value : null;
  }

  /** Why a failed service failed. */
  async failure(id: string): Promise<HostServiceFailure> {
    const [result, code, status] = await Promise.all([
      this.#serviceProperty(id, 'Result'),
      this.#serviceProperty(id, 'ExecMainCode'),
      this.#serviceProperty(id, 'ExecMainStatus'),
    ]);
    const ended = typeof status === 'number' ? status : null;
    return {
      result: typeof result === 'string' ? result : '',
      exitCode: code === CLD_EXITED ? ended : null,
      signal: code === CLD_KILLED || code === CLD_DUMPED ? ended : null,
    };
  }

  /**
   * One property of a service. Never all of them: they include its environment and command,
   * which can hold secrets.
   */
  async #serviceProperty(id: string, property: string): Promise<unknown> {
    const [value] = await this.#bus.call({
      destination: NAME,
      path: unitPath(id),
      interface: 'org.freedesktop.DBus.Properties',
      member: 'Get',
      signature: 'ss',
      body: [SERVICE, property],
    });
    return value;
  }

  /**
   * Starts, stops or restarts one unit and waits for systemd to finish. Resolves with the
   * job's result: `done`, or `failed`, `timeout`, `canceled`, `dependency`…
   *
   * Mode `fail`: systemd refuses it rather than cancel another job already under way.
   */
  async run(method: JobMethod, id: string, signal: AbortSignal): Promise<string> {
    // Signals must come from systemd itself: any process on the bus may send one to us.
    const [owner] = await this.#busCall('GetNameOwner', NAME);
    const results = new Map<string, string>();
    let settle: (() => void) | undefined;
    const stopListening = this.#bus.onSignal((message) => {
      if (message.sender !== owner || message.interface !== MANAGER) return;
      if (message.member !== 'JobRemoved') return;
      const [, job, , result] = message.body as [number, string, string, string];
      results.set(job, result);
      settle?.();
    });
    try {
      await (this.#subscribed ??= this.#subscribe());
      signal.throwIfAborted();
      const [job] = (await this.#manager(method, 'ss', [id, 'fail'])) as [string];
      return await new Promise<string>((resolve, reject) => {
        const onAbort = () => reject(signal.reason as Error);
        const done = this.#bus.onFailure(reject);
        settle = () => {
          const result = results.get(job);
          if (result === undefined) return;
          signal.removeEventListener('abort', onAbort);
          done();
          resolve(result);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
        settle();
      });
    } finally {
      stopListening();
    }
  }

  /** Asks to hear of finished jobs. Once for each connection: systemd refuses a second time. */
  async #subscribe(): Promise<void> {
    await this.#busCall(
      'AddMatch',
      `type='signal',sender='${NAME}',interface='${MANAGER}',member='JobRemoved'`,
    );
    await this.#manager('Subscribe', '', []);
  }

  #manager(member: string, signature: string, body: unknown[]): Promise<unknown[]> {
    return this.#bus.call({
      destination: NAME,
      path: PATH,
      interface: MANAGER,
      member,
      signature,
      body,
    });
  }

  #busCall(member: string, argument: string): Promise<unknown[]> {
    return this.#bus.call({
      destination: DBUS_NAME,
      path: '/org/freedesktop/DBus',
      interface: DBUS_NAME,
      member,
      signature: 's',
      body: [argument],
    });
  }

  async #readUnit(name: string): Promise<Unit> {
    const [entries] = (await this.#bus.call({
      destination: NAME,
      path: unitPath(name),
      interface: 'org.freedesktop.DBus.Properties',
      member: 'GetAll',
      signature: 's',
      body: [UNIT],
    })) as [[string, unknown][]];
    const properties = new Map(entries);
    const text = (key: string) => {
      const value = properties.get(key);
      return typeof value === 'string' ? value : '';
    };
    const names = (key: string) => {
      const value = properties.get(key);
      return Array.isArray(value) ? (value as string[]) : [];
    };
    const id = text('Id');
    // Protection is decided from these, so an answer without them is not guessed at.
    if (id === '' || !properties.has('Names') || text('ActiveState') === '') {
      throw new Error(`systemd gave no properties for ${name}`);
    }
    const since = properties.get('ActiveEnterTimestamp');
    const endsHost = (key: string) => !['', 'none'].includes(text(key));
    return {
      id,
      names: [...new Set([id, ...names('Names')])],
      description: text('Description') || id,
      loadState: text('LoadState'),
      activeState: text('ActiveState'),
      subState: text('SubState'),
      activeSince: typeof since === 'bigint' && since > 0n ? Number(since / 1000n) : null,
      conditionMet: properties.get('ConditionResult') !== false,
      refuseManualStart: properties.get('RefuseManualStart') === true,
      refuseManualStop: properties.get('RefuseManualStop') === true,
      endsHost: endsHost('SuccessAction') || endsHost('FailureAction'),
      relations: Object.fromEntries(
        RELATIONS.map((relation) => [relation, names(relation)]),
      ) as Record<Relation, string[]>,
    };
  }
}
