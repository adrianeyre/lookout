/**
 * What Lookout and its Host Services helper say to each other over the helper's Unix socket:
 * one line of JSON each way, then the connection closes. There are two operations and no
 * others (ADR-0019): list, and change one Host Service by name.
 */
import {
  isHostServiceAction,
  isHostServiceName,
  type HostService,
  type HostServiceAction,
  type HostServiceState,
  type HostServiceSystemd,
} from '@lookout/shared';

export const MAX_REQUEST_BYTES = 32 * 1024;
/** Names a list may ask about besides those running and failed. */
export const MAX_KNOWN = 100;

export type HelperRequest =
  | {
      op: 'list';
      /** Host Services Lookout stopped, to list as well while they are still installed. */
      known: string[];
    }
  | { op: 'action'; action: HostServiceAction; name: string };

/** A Host Service as the helper knows it. Lookout reads its memory and CPU from the cgroup. */
export interface HelperService extends Omit<
  HostService,
  'memoryBytes' | 'cpuPercent' | 'warnings'
> {
  cgroup: string | null;
  /** Missing from a helper older than Lookout. */
  systemd?: HostServiceSystemd;
}

export type HelperErrorCode =
  | 'bad-request'
  /** No such Host Service on this Host. */
  | 'unknown'
  | 'protected'
  /** Another action is running. */
  | 'busy'
  /** Its state does not call for this action, such as Stop when it is not running. */
  | 'state'
  /** systemd tried and could not. */
  | 'failed'
  | 'timeout'
  /** The helper cannot talk to systemd. */
  | 'unavailable';

/** An error for the reader. Its message is plain; what D-Bus said is only in the log. */
export interface HelperError {
  ok: false;
  code: HelperErrorCode;
  error: string;
}
export type ListResponse = { ok: true; services: HelperService[] } | HelperError;
export interface ActionDone {
  ok: true;
  /** systemd's own name for it, whatever alias was asked for. */
  name: string;
  state: HostServiceState;
  /** The Host Services this stopped: itself, and any that depend on it. */
  stopped: { name: string; description: string }[];
}
export type ActionResponse = ActionDone | HelperError;

/** A request in exactly the form above, or null: nothing unknown is passed over. */
export function parseRequest(line: string): HelperRequest | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const request = value as Record<string, unknown>;
  const has = (...keys: string[]) =>
    Object.keys(request).length === keys.length && keys.every((key) => Object.hasOwn(request, key));
  if (request.op === 'list' && has('op', 'known')) {
    const { known } = request;
    if (!Array.isArray(known) || known.length > MAX_KNOWN || !known.every(isHostServiceName)) {
      return null;
    }
    return { op: 'list', known };
  }
  if (request.op === 'action' && has('op', 'action', 'name')) {
    const { action, name } = request;
    if (!isHostServiceAction(action) || !isHostServiceName(name)) return null;
    return { op: 'action', action, name };
  }
  return null;
}
