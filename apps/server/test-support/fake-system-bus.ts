/**
 * A made-up D-Bus system bus with a made-up systemd on it, over a real Unix socket and the real
 * wire format, so the helper runs against it unchanged. It follows dependencies when it stops
 * and starts units, as systemd does. Used by unit tests and Playwright; never in the Image.
 */
import { rm } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import {
  MESSAGE_CALL,
  MESSAGE_ERROR,
  MESSAGE_REPLY,
  MESSAGE_SIGNAL,
  decodeMessage,
  encodeMessage,
  type Message,
  type Variant,
} from '../src/host-services/helper/wire.ts';
import { unitPath, type Relation } from '../src/host-services/helper/systemd.ts';

const SYSTEMD = ':1.1';
const MANAGER = 'org.freedesktop.systemd1.Manager';

/** Each dependency and the one systemd shows for it from the other end. */
const REVERSE: Partial<Record<Relation, Relation>> = {
  Requires: 'RequiredBy',
  Requisite: 'RequisiteOf',
  BindsTo: 'BoundBy',
  Wants: 'WantedBy',
  Upholds: 'UpheldBy',
  Conflicts: 'ConflictedBy',
  Triggers: 'TriggeredBy',
};

export interface FakeUnit {
  id: string;
  aliases: string[];
  description: string;
  loadState: string;
  activeState: string;
  subState: string;
  /** ms since the epoch. */
  activeSince: number;
  relations: Partial<Record<Relation, string[]>>;
  properties: Record<string, Variant>;
  cgroup: string;
  /** Properties only a service has, such as NRestarts. */
  service: Record<string, Variant>;
}

export interface FakeJob {
  method: string;
  unit: string;
  mode: string;
}

/** What the next StartUnit, StopUnit or RestartUnit does instead of working. */
export type FakeFailure =
  | { error: string; text: string }
  /** The job ends with this result and changes nothing. */
  | { result: string }
  /** The job never ends. */
  | { hang: true }
  /** The unit fails as soon as it starts. */
  | { crash: true };

const text = (value: string): Variant => ({ signature: 's', value });
const names = (value: string[]): Variant => ({ signature: 'as', value });

export class FakeSystemBus {
  readonly units = new Map<string, FakeUnit>();
  /** Every job asked for, in order. */
  readonly jobs: FakeJob[] = [];
  /** Every method called on systemd. */
  readonly calls: string[] = [];
  /** How long a job takes. */
  jobMs = 0;
  /** Refuses every sign-in, as Docker's default AppArmor profile makes D-Bus do. */
  refuse = false;
  connections = 0;
  readonly #failures: FakeFailure[] = [];
  readonly #sockets = new Set<Socket>();
  readonly #subscribed = new WeakSet<Socket>();
  #server: Server | null = null;
  #job = 0;

  add(id: string, unit: Partial<Omit<FakeUnit, 'id'>> = {}): FakeUnit {
    const running = (unit.activeState ?? 'active') === 'active';
    const added: FakeUnit = {
      id,
      aliases: [],
      description: `Made-up ${id}`,
      loadState: 'loaded',
      activeState: 'active',
      subState: running ? (id.endsWith('.socket') ? 'listening' : 'running') : 'dead',
      activeSince: running ? Date.now() - 3_600_000 : 0,
      properties: {},
      cgroup: `/system.slice/${id}`,
      service: {
        NRestarts: { signature: 'u', value: 0 },
        Result: text('success'),
        ExecMainCode: { signature: 'i', value: 0 },
        ExecMainStatus: { signature: 'i', value: 0 },
      },
      ...unit,
      relations: { ...unit.relations },
    };
    this.units.set(id, added);
    return added;
  }

  failNext(failure: FakeFailure): void {
    this.#failures.push(failure);
  }

  find(name: string): FakeUnit | undefined {
    return this.units.get(name) ?? [...this.units.values()].find((u) => u.aliases.includes(name));
  }

  state(id: string): string | undefined {
    return this.find(id)?.activeState;
  }

  async listen(path: string): Promise<void> {
    await rm(path, { force: true });
    this.#server = createServer((socket) => this.#serve(socket));
    await new Promise<void>((resolve) => this.#server!.listen(path, resolve));
  }

  async close(): Promise<void> {
    for (const socket of this.#sockets) socket.destroy();
    const server = this.#server;
    this.#server = null;
    if (server) await new Promise((resolve) => server.close(resolve));
  }

  /** Sends every connection a signal from `sender`, as any process on the bus may. */
  signal(sender: string, body: unknown[]): void {
    for (const socket of this.#sockets) this.#send(socket, jobRemoved(sender, body));
  }

  #serve(socket: Socket) {
    this.connections += 1;
    this.#sockets.add(socket);
    socket.on('close', () => this.#sockets.delete(socket));
    socket.on('error', () => undefined);
    let data = Buffer.alloc(0);
    let signedIn = false;
    socket.on('data', (chunk: Buffer) => {
      data = Buffer.concat([data, chunk]);
      if (!signedIn) {
        const auth = /^\0AUTH EXTERNAL [0-9a-f]+\r\n/.exec(data.toString('latin1'));
        if (auth) {
          socket.write(this.refuse ? 'REJECTED EXTERNAL\r\n' : 'OK 00112233\r\n');
          data = data.subarray(auth[0].length);
        }
        if (!data.toString('latin1').startsWith('BEGIN\r\n')) return;
        data = data.subarray('BEGIN\r\n'.length);
        signedIn = true;
      }
      for (let next = decodeMessage(data); next; next = decodeMessage(data)) {
        data = data.subarray(next.bytes);
        if (next.message.type === MESSAGE_CALL) this.#answer(socket, next.message);
      }
    });
  }

  #send(socket: Socket, message: Omit<Message, 'serial'>) {
    if (!socket.destroyed) socket.write(encodeMessage({ serial: 1, ...message }));
  }

  #answer(socket: Socket, call: Message) {
    const reply = (signature: string, ...body: unknown[]) =>
      this.#send(socket, {
        type: MESSAGE_REPLY,
        replySerial: call.serial,
        sender: SYSTEMD,
        signature,
        body,
      });
    const error = (errorName: string, message: string) =>
      this.#send(socket, {
        type: MESSAGE_ERROR,
        replySerial: call.serial,
        sender: SYSTEMD,
        errorName,
        signature: 's',
        body: [message],
      });
    const body = call.body as string[];
    switch (`${call.interface}.${call.member}`) {
      case 'org.freedesktop.DBus.Hello':
        return reply('s', ':1.99');
      case 'org.freedesktop.DBus.GetNameOwner':
        return reply('s', SYSTEMD);
      case 'org.freedesktop.DBus.AddMatch':
        return reply('');
      case 'org.freedesktop.DBus.Properties.GetAll':
        this.calls.push('GetAll');
        return reply('a{sv}', Object.entries(this.#properties(call.path!)));
      case 'org.freedesktop.DBus.Properties.Get': {
        this.calls.push('Get');
        const unit = [...this.units.values()].find((u) => unitPath(u.id) === call.path);
        const property = body[1]!;
        if (property === 'ControlGroup') return reply('v', text(unit?.cgroup ?? ''));
        const value = unit?.service[property];
        if (value) return reply('v', value);
        return error('org.freedesktop.DBus.Error.UnknownProperty', `No property ${property}`);
      }
    }
    this.calls.push(call.member ?? '');
    switch (call.member) {
      case 'Subscribe':
        // As systemd does: a second time on one connection is an error.
        if (this.#subscribed.has(socket)) {
          return error(
            'org.freedesktop.systemd1.AlreadySubscribed',
            'Client is already subscribed.',
          );
        }
        this.#subscribed.add(socket);
        return reply('');
      case 'ListUnitsByPatterns': {
        const [states] = call.body as [string[]];
        const listed = [...this.units.values()].filter(
          (u) => u.id.endsWith('.service') && states.includes(u.activeState),
        );
        return reply(
          'a(ssssssouso)',
          listed.map((u) => [
            u.id,
            u.description,
            u.loadState,
            u.activeState,
            u.subState,
            '',
            unitPath(u.id),
            0,
            '',
            '/',
          ]),
        );
      }
      case 'StartUnit':
      case 'StopUnit':
      case 'RestartUnit': {
        const [name, mode] = body as [string, string];
        this.jobs.push({ method: call.member, unit: name, mode });
        const failure = this.#failures.shift();
        if (failure && 'error' in failure) return error(failure.error, failure.text);
        const unit = this.find(name);
        if (!unit) return error('org.freedesktop.systemd1.NoSuchUnit', `Unit ${name} not loaded.`);
        const id = (this.#job += 1);
        const job = `/org/freedesktop/systemd1/job/${id}`;
        reply('o', job);
        if (failure && 'hang' in failure) return;
        const finish = () => {
          let result = failure && 'result' in failure ? failure.result : 'done';
          if (result === 'done') result = this.#run(call.member!, unit);
          if (failure && 'crash' in failure) unit.activeState = 'failed';
          this.#send(socket, jobRemoved(SYSTEMD, [id, job, unit.id, result]));
        };
        // Not in the same turn: a real job outlives the call that asked for it.
        setTimeout(finish, this.jobMs);
        return;
      }
      default:
        return error('org.freedesktop.DBus.Error.UnknownMethod', `No method ${call.member}`);
    }
  }

  #run(method: string, unit: FakeUnit): string {
    if (method === 'StopUnit') this.#stop(unit, new Set());
    else {
      const service = unit.id.endsWith('.socket')
        ? this.#related(unit, 'Triggers').some((u) => u.activeState === 'active')
        : false;
      // As systemd: "Socket service already active, refusing."
      if (service) return 'failed';
      this.#start(unit, new Set());
    }
    return 'done';
  }

  #stop(unit: FakeUnit, seen: Set<FakeUnit>) {
    if (seen.has(unit)) return;
    seen.add(unit);
    unit.activeState = 'inactive';
    unit.subState = 'dead';
    for (const relation of ['RequiredBy', 'RequisiteOf', 'BoundBy', 'ConsistsOf'] as const) {
      for (const other of this.#related(unit, relation)) this.#stop(other, seen);
    }
    for (const other of this.#related(unit, 'PropagatesStopTo')) this.#stop(other, seen);
  }

  #start(unit: FakeUnit, seen: Set<FakeUnit>) {
    if (seen.has(unit)) return;
    seen.add(unit);
    for (const relation of ['Conflicts', 'ConflictedBy'] as const) {
      for (const other of this.#related(unit, relation)) this.#stop(other, new Set());
    }
    for (const relation of ['Requires', 'BindsTo', 'Wants', 'Upholds'] as const) {
      for (const other of this.#related(unit, relation)) this.#start(other, seen);
    }
    unit.activeState = 'active';
    unit.subState = unit.id.endsWith('.socket') ? 'listening' : 'running';
    unit.activeSince = Date.now();
  }

  /** A unit's relations as written on it, and those written on others that point at it. */
  #relationNames(unit: FakeUnit, relation: Relation): string[] {
    const own = unit.relations[relation] ?? [];
    const from = (Object.keys(REVERSE) as Relation[]).find((key) => REVERSE[key] === relation);
    const pointing = from
      ? [...this.units.values()]
          .filter((u) => u.relations[from]?.some((name) => this.find(name) === unit))
          .map((u) => u.id)
      : [];
    return [...new Set([...own, ...pointing])];
  }

  #related(unit: FakeUnit, relation: Relation): FakeUnit[] {
    return this.#relationNames(unit, relation)
      .map((name) => this.find(name))
      .filter((u) => u !== undefined);
  }

  #properties(path: string): Record<string, Variant> {
    const unit = [...this.units.values()].find((u) =>
      [u.id, ...u.aliases].some((name) => unitPath(name) === path),
    );
    if (!unit) {
      // systemd answers for any well-formed name, saying it is not installed.
      const id = Buffer.from(
        path
          .slice(path.lastIndexOf('/') + 1)
          .replace(/_([0-9a-f]{2})/g, (_, hex: string) =>
            String.fromCharCode(Number.parseInt(hex, 16)),
          ),
      ).toString();
      return {
        Id: text(id),
        Names: names([id]),
        Description: text(id),
        LoadState: text('not-found'),
        ActiveState: text('inactive'),
        SubState: text('dead'),
      };
    }
    const relations = [
      ...new Set([...Object.entries(REVERSE).flat(), ...Object.keys(unit.relations)]),
    ] as Relation[];
    return {
      Id: text(unit.id),
      Names: names([unit.id, ...unit.aliases]),
      Description: text(unit.description),
      LoadState: text(unit.loadState),
      ActiveState: text(unit.activeState),
      SubState: text(unit.subState),
      ActiveEnterTimestamp: { signature: 't', value: BigInt(unit.activeSince) * 1000n },
      ConditionResult: { signature: 'b', value: true },
      ...Object.fromEntries(
        relations.map((relation) => [relation, names(this.#relationNames(unit, relation))]),
      ),
      ...unit.properties,
    };
  }
}

function jobRemoved(sender: string, body: unknown[]): Omit<Message, 'serial'> {
  return {
    type: MESSAGE_SIGNAL,
    path: '/org/freedesktop/systemd1',
    interface: MANAGER,
    member: 'JobRemoved',
    sender,
    signature: 'uoss',
    body,
  };
}
