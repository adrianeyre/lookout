/**
 * Protected Host Services (PRD SVC-8, ADR-0019): what the helper never changes. The list is
 * fixed here; LOOKOUT_PROTECTED_SERVICES adds to it and nothing takes away from it.
 */

interface Protection {
  /** A name without `.service`; a `*` at its end matches the rest of a name. */
  pattern: string;
  reason: string;
}

const DOCKER = 'Docker, and so Lookout, runs on it';
const BUS = 'the Host and Lookout’s helper need it to talk to systemd';
const SSH = 'it is a way back in to the Host';
const LOGIN = 'it is a login session on the Host';
const SYSTEMD = 'it is part of systemd, which runs the Host';
const NETWORK = 'the Host’s network depends on it';
const RESCUE = 'it is for recovering a broken Host';

export const FIXED_PROTECTIONS: readonly Protection[] = [
  { pattern: 'docker', reason: DOCKER },
  { pattern: 'containerd', reason: DOCKER },
  { pattern: 'dbus', reason: BUS },
  { pattern: 'dbus-broker', reason: BUS },
  { pattern: 'polkit', reason: 'the Host uses it to decide who may do what' },
  { pattern: 'ssh', reason: SSH },
  { pattern: 'sshd', reason: SSH },
  { pattern: 'user@*', reason: LOGIN },
  { pattern: 'getty@*', reason: LOGIN },
  { pattern: 'serial-getty@*', reason: LOGIN },
  { pattern: 'systemd-*', reason: SYSTEMD },
  { pattern: 'NetworkManager', reason: NETWORK },
  { pattern: 'networking', reason: NETWORK },
  { pattern: 'wpa_supplicant', reason: NETWORK },
  { pattern: 'iwd', reason: NETWORK },
  { pattern: 'dhcpcd', reason: NETWORK },
  { pattern: 'connman', reason: NETWORK },
  { pattern: 'tailscaled', reason: NETWORK },
  { pattern: 'wg-quick@*', reason: NETWORK },
  { pattern: 'rescue', reason: RESCUE },
  { pattern: 'emergency', reason: RESCUE },
  { pattern: 'debug-shell', reason: RESCUE },
];

const ADDED = 'LOOKOUT_PROTECTED_SERVICES names it';
const ENTRY = /^[A-Za-z0-9:_.\\@-]+\*?$/;
/** Other kinds of unit: an entry naming one would protect nothing, so it is refused. */
const OTHER_UNIT =
  /\.(socket|target|timer|mount|automount|path|slice|scope|swap|device|snapshot|busname)$/;
const MAX_ENTRIES = 200;

/**
 * LOOKOUT_PROTECTED_SERVICES: comma-separated names, with or without `.service`, each
 * optionally ending in `*`. Throws naming every invalid entry: a protection the operator asked
 * for is never quietly left out.
 */
export function parseProtectedServices(value: string): string[] {
  const names: string[] = [];
  const problems: string[] = [];
  for (const raw of value.split(',').map((part) => part.trim())) {
    if (raw === '') continue;
    const name = raw.replace(/\.service$/, '');
    if (!ENTRY.test(name) || name.length > 247 || OTHER_UNIT.test(name)) {
      problems.push(JSON.stringify(raw.slice(0, 128)));
    } else if (!names.includes(name)) names.push(name);
  }
  if (problems.length > 0) {
    throw new Error(
      `LOOKOUT_PROTECTED_SERVICES: ${problems.join(', ')} ${problems.length === 1 ? 'is not a Host Service name' : 'are not Host Service names'}. Give names such as nginx or backup@*, separated by commas.`,
    );
  }
  if (names.length > MAX_ENTRIES) {
    throw new Error(`LOOKOUT_PROTECTED_SERVICES: at most ${MAX_ENTRIES} names`);
  }
  return names;
}

function matches(pattern: string, name: string): boolean {
  return pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
}

/** Decides whether a service is protected, by every name systemd has for it. */
export class ProtectedServices {
  readonly #protections: readonly Protection[];

  constructor(added: readonly string[] = []) {
    this.#protections = [
      ...FIXED_PROTECTIONS,
      ...added.map((pattern) => ({ pattern, reason: ADDED })),
    ];
  }

  /**
   * Why a service is protected, or null. `names` is systemd's own name for it and all its
   * aliases, so asking for `sshd` where the service is `ssh` changes nothing.
   */
  reasonFor(names: readonly string[]): string | null {
    for (const full of names) {
      if (!full.endsWith('.service')) continue;
      const name = full.slice(0, -'.service'.length);
      const found = this.#protections.find(({ pattern }) => matches(pattern, name));
      if (found) return found.reason;
    }
    return null;
  }
}
