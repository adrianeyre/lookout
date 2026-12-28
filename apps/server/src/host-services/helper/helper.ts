/**
 * The Host Services helper (ADR-0019): lists Host Services and starts, stops or restarts one,
 * through systemd. It decides what is protected; Lookout asking for it changes nothing.
 */
import {
  HOST_SERVICE_ACTIONS,
  type HostServiceAction,
  type HostServiceState,
} from '@lookout/shared';
import { DBusError } from './dbus.ts';
import { Planner } from './plan.ts';
import type { ProtectedServices } from './protection.ts';
import type {
  ActionDone,
  ActionResponse,
  HelperError,
  HelperErrorCode,
  HelperService,
  ListResponse,
} from './protocol.ts';
import { Systemd, isUp, type JobMethod, type Unit } from './systemd.ts';

/** Longer than systemd's own 90 s to stop a service, so its answer usually comes first. */
export const ACTION_TIMEOUT_MS = 120_000;
/** Lists read at once; Lookout never needs more than one. */
const MAX_LISTS = 2;
/** Services whose stopped sockets are remembered. */
const MAX_REMEMBERED = 200;

export interface Log {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
}

export interface HelperOptions {
  /** The Host's system D-Bus socket. */
  busPath: string;
  protectedServices: ProtectedServices;
  log: Log;
  actionTimeoutMs?: number;
}

const METHODS: Record<HostServiceAction, JobMethod> = {
  start: 'StartUnit',
  stop: 'StopUnit',
  restart: 'RestartUnit',
};

/** Why an action did not happen, in words for the reader. */
class Refusal extends Error {
  readonly code: HelperErrorCode;
  constructor(code: HelperErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Running: up, except a one-off task that finished and only counts as active. */
const isRunning = (unit: Unit) => isUp(unit) && unit.subState !== 'exited';

function stateOf(unit: Unit): HostServiceState {
  if (unit.activeState === 'failed') return 'failed';
  return isUp(unit) ? 'running' : 'stopped';
}

const isInstalled = (unit: Unit) => unit.loadState === 'loaded';

export class HostServicesHelper {
  readonly #options: HelperOptions;
  /** The sockets Stop stopped, by service, so Start brings back the same ones. */
  readonly #stoppedSockets = new Map<string, string[]>();
  #acting = false;
  #lists = 0;

  constructor(options: HelperOptions) {
    this.#options = options;
  }

  async list(known: readonly string[]): Promise<ListResponse> {
    if (this.#lists >= MAX_LISTS) return fail('busy', 'The helper is already listing.');
    this.#lists += 1;
    try {
      const services = await Systemd.with(this.#options.busPath, async (systemd) => {
        const planner = new Planner(systemd, this.#options.protectedServices);
        const active = await systemd.activeServices();
        const units = await Promise.all([...new Set(active)].map((name) => systemd.unit(name)));
        const listed = new Map(
          units
            .filter((unit) => isRunning(unit) || unit.activeState === 'failed')
            .map((unit) => [unit.id, unit]),
        );
        for (const unit of await Promise.all(known.map((name) => systemd.unit(name)))) {
          if (!isUp(unit) && isInstalled(unit)) listed.set(unit.id, unit);
        }
        return Promise.all(
          [...listed.values()].map((unit) => this.#describe(systemd, planner, unit)),
        );
      });
      return { ok: true, services };
    } catch (error) {
      return this.#failure(error, 'Could not list Host Services', {});
    } finally {
      this.#lists -= 1;
    }
  }

  async act(action: HostServiceAction, name: string): Promise<ActionResponse> {
    if (this.#acting) return fail('busy', 'Another Host Service is being changed. Try again soon.');
    this.#acting = true;
    const fields = { hostService: name, action };
    try {
      const done = await Systemd.with(this.#options.busPath, (systemd) =>
        this.#act(systemd, action, name),
      );
      this.#options.log.info({ ...fields, result: done.state }, 'Host Service Action');
      return done;
    } catch (error) {
      return this.#failure(error, 'Host Service Action failed', fields);
    } finally {
      this.#acting = false;
    }
  }

  async #act(systemd: Systemd, action: HostServiceAction, name: string): Promise<ActionDone> {
    const service = await systemd.unit(name);
    if (!isUp(service) && service.activeState !== 'failed' && !isInstalled(service)) {
      throw new Refusal('unknown', 'No such Host Service');
    }
    const planner = new Planner(systemd, this.#options.protectedServices);
    // Before its state is looked at: a protected one is refused whatever it is doing.
    const own = planner.protection(service);
    if (own !== null) throw new Refusal('protected', own);
    if (action === 'start' && isUp(service)) {
      throw new Refusal('state', 'It is already running.');
    }
    if (action !== 'start' && !isUp(service)) {
      throw new Refusal('state', 'It is not running.');
    }
    if (action === 'start') this.#checkInstance(service);

    const stopping =
      action === 'stop' ? await planner.stopping(service) : { services: [], sockets: [] };
    const sockets =
      action === 'start'
        ? await planner.socketsToStart(service, this.#stoppedSockets.get(service.id) ?? [])
        : stopping.sockets;
    const { refusal } = await planner.plan(action, service, sockets);
    if (refusal !== null) throw new Refusal('protected', refusal);

    const signal = AbortSignal.timeout(this.#options.actionTimeoutMs ?? ACTION_TIMEOUT_MS);
    for (const stopped of stopping.services) {
      this.#remember(stopped, await planner.triggers(stopped));
    }
    // Sockets first: a stopped service whose socket still listens would be started again, and
    // a socket cannot start listening once its service runs.
    for (const socket of sockets) {
      const result = await systemd.run(METHODS[action], socket.id, signal);
      if (result === 'done') continue;
      systemd.forget();
      if (action === 'start' && isUp(await systemd.unit(service.id))) continue;
      throw new Refusal('failed', `Its socket ${socket.id} could not be ${PAST[action]}.`);
    }
    const result = await systemd.run(METHODS[action], service.id, signal);
    systemd.forget();
    const after = await systemd.unit(service.id);
    if (result !== 'done') throw new Refusal('failed', jobFailure(result, action, after));
    if (action === 'stop') {
      if (isUp(after)) throw new Refusal('failed', 'Something on the Host started it again.');
      const units = await Promise.all(stopping.services.map(({ id }) => systemd.unit(id)));
      return {
        ok: true,
        name: after.id,
        state: stateOf(after),
        stopped: units
          .filter((unit) => !isUp(unit))
          .map(({ id, description }) => ({ name: id, description })),
      };
    }
    if (after.activeState === 'failed') {
      throw new Refusal('failed', `It started, then failed. ${seeJournal(after)}`);
    }
    if (!isUp(after) && !after.conditionMet) {
      throw new Refusal('failed', 'systemd skipped it: a condition in its settings is not met.');
    }
    this.#stoppedSockets.delete(service.id);
    return { ok: true, name: after.id, state: stateOf(after), stopped: [] };
  }

  /**
   * An instance (`name@anything.service`) takes any text as its argument, so one is started
   * only if the Host already knows it: it failed, something asks for it, or it was stopped
   * here. Otherwise whoever holds the socket could run a template with words of their choosing.
   */
  #checkInstance(service: Unit) {
    if (!service.id.includes('@')) return;
    const { WantedBy, RequiredBy, UpheldBy, BoundBy, TriggeredBy } = service.relations;
    const known =
      service.activeState === 'failed' ||
      this.#stoppedSockets.has(service.id) ||
      [WantedBy, RequiredBy, UpheldBy, BoundBy, TriggeredBy].some((names) => names.length > 0);
    if (!known) {
      throw new Refusal(
        'protected',
        'Nothing on the Host asks for this instance, so it can only be started on the Host.',
      );
    }
  }

  /** Remembers which of the sockets that start a service were listening when it was stopped. */
  #remember(service: Unit, sockets: readonly Unit[]) {
    // Stopping again (a socket failed the first time) must not forget the sockets stopped then.
    const before = this.#stoppedSockets.get(service.id) ?? [];
    this.#stoppedSockets.delete(service.id);
    this.#stoppedSockets.set(service.id, [
      ...new Set([...before, ...sockets.filter(isUp).map((socket) => socket.id)]),
    ]);
    if (this.#stoppedSockets.size > MAX_REMEMBERED) {
      this.#stoppedSockets.delete(this.#stoppedSockets.keys().next().value!);
    }
  }

  async #describe(systemd: Systemd, planner: Planner, unit: Unit): Promise<HelperService> {
    const state = stateOf(unit);
    const own = planner.protection(unit);
    const service: HelperService = {
      name: unit.id,
      description: unit.description,
      state,
      startedAt: state === 'running' ? unit.activeSince : null,
      cgroup: state === 'running' ? await systemd.cgroup(unit.id).catch(() => null) : null,
      sockets: [],
      alsoStops: [],
      alsoRestarts: [],
      protected: own !== null,
      refused: {},
      systemd: {
        subState: unit.subState,
        restarts: state === 'stopped' ? null : await systemd.restarts(unit.id).catch(() => null),
        failure: state === 'failed' ? await systemd.failure(unit.id).catch(() => null) : null,
      },
    };
    if (own !== null) {
      service.refused = Object.fromEntries(HOST_SERVICE_ACTIONS.map((action) => [action, own]));
      return service;
    }
    if (state === 'running') {
      const { sockets } = await planner.stopping(unit);
      const stop = await planner.plan('stop', unit, sockets);
      const restart = await planner.plan('restart', unit, []);
      service.sockets = sockets.map((socket) => socket.id);
      service.alsoStops = stop.affects;
      service.alsoRestarts = restart.affects;
      if (stop.refusal !== null) service.refused.stop = stop.refusal;
      if (restart.refusal !== null) service.refused.restart = restart.refusal;
      return service;
    }
    const remembered = this.#stoppedSockets.get(unit.id) ?? [];
    const { refusal } = await planner.plan(
      'start',
      unit,
      await planner.socketsToStart(unit, remembered),
    );
    if (refusal !== null) service.refused.start = refusal;
    return service;
  }

  #failure(error: unknown, message: string, fields: object): HelperError {
    if (error instanceof Refusal) {
      this.#options.log.warn({ ...fields, result: error.code, reason: error.message }, message);
      return fail(error.code, error.message);
    }
    const detail = error instanceof Error ? error.message : String(error);
    const answer = plainError(error);
    this.#options.log.warn({ ...fields, result: answer.code, error: detail }, message);
    return answer;
  }
}

const PAST: Record<HostServiceAction, string> = {
  start: 'started',
  stop: 'stopped',
  restart: 'restarted',
};

const seeJournal = (unit: Unit) => `On the Host, journalctl -u ${unit.id} says why.`;

function jobFailure(result: string, action: HostServiceAction, unit: Unit): string {
  switch (result) {
    case 'timeout':
      return `It took too long to ${action}. ${seeJournal(unit)}`;
    case 'canceled':
      return 'Something else on the Host changed it at the same time.';
    case 'dependency':
      return `Something it depends on could not start. ${seeJournal(unit)}`;
    default:
      return `systemd could not ${action} it. ${seeJournal(unit)}`;
  }
}

function fail(code: HelperErrorCode, error: string): HelperError {
  return { ok: false, code, error };
}

/** An error from D-Bus or the connection, in plain words. What it said goes to the log only. */
function plainError(error: unknown): HelperError {
  if (error instanceof DBusError) {
    switch (error.errorName) {
      case 'org.freedesktop.systemd1.NoSuchUnit':
        return fail('unknown', 'No such Host Service');
      case 'org.freedesktop.systemd1.UnitMasked':
        return fail('failed', 'It is masked on the Host, so it cannot be started.');
      case 'org.freedesktop.systemd1.OnlyByDependency':
        return fail('failed', 'Its own settings only let systemd change it.');
      case 'org.freedesktop.systemd1.TransactionIsDestructive':
      case 'org.freedesktop.systemd1.TransactionJobsConflicting':
        return fail('failed', 'systemd is busy with another change to it. Try again soon.');
      case 'org.freedesktop.systemd1.BadUnitSetting':
      case 'org.freedesktop.systemd1.LoadFailed':
        return fail('failed', 'Its settings on the Host are not valid.');
      case 'org.freedesktop.DBus.Error.AccessDenied':
      case 'org.freedesktop.DBus.Error.InteractiveAuthorizationRequired':
        return fail('unavailable', 'The Host refused the helper.');
      default:
        return fail('failed', 'systemd could not do it. The helper’s log says why.');
    }
  }
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return fail('timeout', 'systemd has not finished yet. It carries on; look again soon.');
  }
  return fail('unavailable', 'The helper cannot talk to systemd on the Host.');
}
