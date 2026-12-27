/**
 * What an action would do beyond the service it names, worked out from systemd's own
 * dependencies the way its job engine follows them, and whether that is allowed.
 */
import type { HostServiceAction } from '@lookout/shared';
import type { ProtectedServices } from './protection.ts';
import { isUp, type Relation, type Systemd, type Unit } from './systemd.ts';

/** Stopping a unit also stops these. */
const STOPS: readonly Relation[] = [
  'RequiredBy',
  'RequisiteOf',
  'BoundBy',
  'ConsistsOf',
  'PropagatesStopTo',
];
/** Restarting a unit also restarts these, if they are up. */
const RESTARTS: readonly Relation[] = ['RequiredBy', 'RequisiteOf', 'BoundBy', 'ConsistsOf'];
/** Starting a unit also starts these. */
const STARTS: readonly Relation[] = ['Requires', 'BindsTo', 'Wants', 'Upholds'];

/** Units that take the Host down, or down to a rescue shell. Starting one is never allowed. */
const ENDS_HOST =
  /^(systemd-)?(emergency|rescue|debug-shell|shutdown|umount|final|halt|poweroff|reboot|soft-reboot|kexec|exit|sleep|suspend|hibernate|hybrid-sleep|suspend-then-hibernate)\.(service|target)$/;

/** Kinds of unit whose stopping means something to the operator. Targets only group others. */
const SHOWN = /\.(service|socket|mount|automount|timer|path|swap|scope)$/;

export const shortName = (id: string) => id.replace(/\.service$/, '');

export interface Plan {
  /** Why it is refused, or null. */
  refusal: string | null;
  /** Everything else that is up now and would stop (or restart) with it. */
  affects: string[];
}

export class Planner {
  readonly #systemd: Systemd;
  readonly #protected: ProtectedServices;

  constructor(systemd: Systemd, protectedServices: ProtectedServices) {
    this.#systemd = systemd;
    this.#protected = protectedServices;
  }

  /** The reason a unit is itself protected, or null. */
  protection(unit: Unit): string | null {
    const reason = this.#protected.reasonFor(unit.names);
    return reason === null ? null : `Protected: ${reason}.`;
  }

  /**
   * What stopping a service takes with it: the services that would stop, itself first, and the
   * sockets listening now that would start any of them again. A dependent's socket counts too:
   * starting the dependent would start this service with it.
   */
  async stopping(service: Unit): Promise<{ services: Unit[]; sockets: Unit[] }> {
    const sockets = new Map<string, Unit>();
    for (;;) {
      const services = (await this.#closure([service, ...sockets.values()], STOPS)).filter(
        (unit) => isUp(unit) && unit.id.endsWith('.service'),
      );
      const before = sockets.size;
      for (const socket of (await Promise.all(services.map((s) => this.triggers(s)))).flat()) {
        if (isUp(socket)) sockets.set(socket.id, socket);
      }
      if (sockets.size === before) return { services, sockets: [...sockets.values()] };
    }
  }

  /**
   * The sockets Start brings back: those `stopped` here, and any that something on the Host
   * asks for (an enabled one). A socket nobody uses is not opened.
   */
  async socketsToStart(service: Unit, stopped: readonly string[]): Promise<Unit[]> {
    const known = await this.triggers(service);
    const remembered = await Promise.all(stopped.map((name) => this.#systemd.unit(name)));
    const wanted = known.filter(
      ({ relations }) => relations.WantedBy.length > 0 || relations.RequiredBy.length > 0,
    );
    const all = new Map([...remembered, ...wanted].map((socket) => [socket.id, socket]));
    return [...all.values()].filter((socket) => socket.loadState === 'loaded' && !isUp(socket));
  }

  async plan(
    action: HostServiceAction,
    service: Unit,
    /** The sockets the action stops or starts along with it. */
    sockets: readonly Unit[],
  ): Promise<Plan> {
    const own = this.protection(service);
    if (own !== null) return { refusal: own, affects: [] };
    if (action !== 'start' && service.refuseManualStop) {
      return { refusal: 'Its own settings only let systemd stop it.', affects: [] };
    }
    if (action !== 'stop' && service.refuseManualStart) {
      return { refusal: 'Its own settings only let systemd start it.', affects: [] };
    }

    const roots = [service, ...sockets];
    const stopped = action === 'start' ? [] : await this.#closure(roots, STOPS);
    const named = action === 'restart' ? await this.#closure(roots, RESTARTS) : stopped;
    const affects = named.filter((unit) => isUp(unit) && !roots.some((r) => r.id === unit.id));

    // What the action starts: the service, or whatever is set to run once it has stopped.
    const startRoots = action === 'stop' ? [] : roots;
    const follow = await this.#all(
      [...stopped.filter(isUp), ...startRoots].flatMap(({ relations }) => [
        ...relations.OnSuccess,
        ...relations.OnFailure,
      ]),
    );
    const started = await this.#closure([...startRoots, ...follow], STARTS);
    // Starting a unit stops whatever conflicts with it, and all that depends on that.
    const conflicting = (
      await this.#all(
        started.flatMap(({ relations }) => [...relations.Conflicts, ...relations.ConflictedBy]),
      )
    ).filter(isUp);
    const displaced = await this.#closure(conflicting, STOPS);

    const refusal =
      (await this.#protectedAmong([...stopped, ...displaced], action)) ??
      endsHost([...roots, ...stopped.filter(isUp)], started);
    return {
      refusal,
      affects: affects
        .map((unit) => unit.id)
        .filter((id) => SHOWN.test(id))
        .sort(),
    };
  }

  /** Refuses to stop a protected service that is up, or a socket (or timer) that starts one. */
  async #protectedAmong(units: readonly Unit[], action: HostServiceAction): Promise<string | null> {
    const also = action === 'restart' ? 'restart or stop' : 'stop';
    for (const unit of units) {
      if (!isUp(unit)) continue;
      const reason = this.#protected.reasonFor(unit.names);
      if (reason !== null) {
        return `This would also ${also} ${shortName(unit.id)}, which is protected: ${reason}.`;
      }
      for (const triggered of await this.#all(unit.relations.Triggers)) {
        if (this.#protected.reasonFor(triggered.names) !== null) {
          return `This would also ${also} ${unit.id}, which starts ${shortName(triggered.id)}, and that is protected.`;
        }
      }
    }
    return null;
  }

  /** Every socket that starts a service, listening or not. */
  triggers(service: Unit): Promise<Unit[]> {
    return this.#all(service.relations.TriggeredBy.filter((name) => name.endsWith('.socket')));
  }

  /** `roots` and everything reached from them through `relations`, up or not. */
  async #closure(roots: readonly Unit[], relations: readonly Relation[]): Promise<Unit[]> {
    const found = new Map(roots.map((unit) => [unit.id, unit]));
    let edge = [...found.values()];
    while (edge.length > 0) {
      const next = await this.#all(
        edge.flatMap((unit) => relations.flatMap((relation) => unit.relations[relation])),
      );
      edge = [];
      for (const unit of next) {
        if (found.has(unit.id)) continue;
        found.set(unit.id, unit);
        edge.push(unit);
      }
    }
    return [...found.values()];
  }

  #all(names: readonly string[]): Promise<Unit[]> {
    return Promise.all([...new Set(names)].map((name) => this.#systemd.unit(name)));
  }
}

function endsHost(changed: readonly Unit[], started: readonly Unit[]): string | null {
  if (changed.some((unit) => unit.endsHost)) {
    return 'It is set to restart or power off the Host when it ends.';
  }
  const ending = started.find((unit) => unit.names.some((name) => ENDS_HOST.test(name)));
  return ending ? `This would also start ${ending.id}, which would take the Host down.` : null;
}
