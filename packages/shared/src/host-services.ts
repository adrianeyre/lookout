/**
 * Host Services (PRD §15, ADR-0019): the programs systemd runs on the Host outside Docker.
 * Lookout lists them from the Host root; an optional helper adds the failed ones and changes
 * them. A Container is never a Host Service.
 */

export const HOST_SERVICES_PATH = '/api/host-services';

/** The three Host Service Actions. Nothing else is offered: no force kill, enable or disable. */
export type HostServiceAction = 'start' | 'stop' | 'restart';

export const HOST_SERVICE_ACTIONS: readonly HostServiceAction[] = ['start', 'stop', 'restart'];

export function isHostServiceAction(value: unknown): value is HostServiceAction {
  return (HOST_SERVICE_ACTIONS as readonly unknown[]).includes(value);
}

/**
 * A `.service` name as systemd allows it, such as `ssh.service` or `getty@tty1.service`. A
 * template without its instance (`getty@.service`) is not a service that can run.
 */
const HOST_SERVICE_NAME = /^[A-Za-z0-9:_.\\-]+(?:@[A-Za-z0-9:_.\\@-]+)?\.service$/;
/** systemd's own limit on a unit's name (UNIT_NAME_MAX, less its terminator). */
const MAX_NAME_LENGTH = 255;

export function isHostServiceName(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= MAX_NAME_LENGTH && HOST_SERVICE_NAME.test(value)
  );
}

export type HostServiceState = 'running' | 'failed' | 'stopped';

export interface HostService {
  /** systemd's own name for it, such as `ssh.service`. */
  name: string;
  description: string;
  state: HostServiceState;
  /** When it started, ms since the epoch; null when unknown or not running. */
  startedAt: number | null;
  memoryBytes: number | null;
  /** Of one CPU core, as for Containers: two busy cores are 200%. Null when unknown. */
  cpuPercent: number | null;
  /** The listening sockets Stop would stop too, so that they do not start it again. */
  sockets: string[];
  /** What else on the Host would stop with it. */
  alsoStops: string[];
  /** What else on the Host would restart with it. */
  alsoRestarts: string[];
  /** A Protected Host Service: listed, never changed. */
  protected: boolean;
  /** Why each action that is not allowed is refused. The helper decides, and refuses it too. */
  refused: Partial<Record<HostServiceAction, string>>;
}

/**
 * The helper, which is what makes Host Service Actions possible: not configured, answering, or
 * configured and not answering.
 */
export type HostServicesHelper = 'off' | 'ok' | 'unreachable';

export interface HostServicesSnapshot {
  /** Null when Host Services can be listed; otherwise why they cannot, such as no systemd. */
  unavailable: string | null;
  helper: HostServicesHelper;
  /** Failed ones first, then alphabetical. Failed ones are only known with the helper. */
  services: HostService[];
  /** When this read began, ms since the epoch. */
  readAt: number;
}

export interface HostServiceActionResult {
  action: HostServiceAction;
  name: string;
  /** Every Host Service as it is after the action. */
  snapshot: HostServicesSnapshot;
}

export function hostServiceActionPath(name: string, action: HostServiceAction): string {
  return `${HOST_SERVICES_PATH}/${encodeURIComponent(name)}/${action}`;
}

/** The actions a Host Service's state calls for: Start when it is down, Stop and Restart when up. */
export function hostServiceActionsOffered(state: HostServiceState): HostServiceAction[] {
  return state === 'running' ? ['stop', 'restart'] : ['start'];
}

/** A Host Service's name as people say it, without `.service`. */
const spoken = (name: string) => name.replace(/\.service$/, '');

/** Failed ones first, then by name. */
export function compareHostServices(
  a: Pick<HostService, 'name' | 'state'>,
  b: Pick<HostService, 'name' | 'state'>,
): number {
  const failed = Number(b.state === 'failed') - Number(a.state === 'failed');
  return failed || spoken(a.name).localeCompare(spoken(b.name), 'en');
}
