/**
 * The Software page: notable software installed on the Host and the versions it runs. Read
 * from the Host's own files through the Host root (ADR-0003); Lookout never runs a Host
 * binary. Docker, and anything that only exists inside Containers, is the Docker page's.
 */

export const SOFTWARE_PATH = '/api/software';

/** How long the server keeps what it collected before reading the Host again. */
export const SOFTWARE_CACHE_MS = 60 * 60 * 1000;

/** Where an entry's version was read from. */
export type SoftwareSource = 'os-release' | 'kernel' | 'dpkg' | 'snap' | 'nvm' | 'folder';

/**
 * What an entry is, which decides its pill: a service is running or stopped, a firewall
 * enabled or disabled, and anything else gets none.
 */
export type SoftwareKind = 'system' | 'runtime' | 'service' | 'firewall' | 'binary';

/** A service's or firewall's state, worked out from the Host's files; null when unknown. */
export type SoftwareState = 'running' | 'stopped' | 'enabled' | 'disabled';

/** The newest version apt's package lists on the Host offer (#36). */
export interface SoftwareCandidate {
  /** The plain version, such as "2.54.0". */
  version: string;
  /** The full Debian version, such as "1:2.54.0-1ubuntu1". */
  full: string;
  /** Newer than the installed version: an update is available. */
  newer: boolean;
}

export interface SoftwareVersion {
  /** The plain version, such as "2.53.0". */
  version: string;
  /** The full version string, such as "1:2.53.0-1ubuntu1", for a tooltip. */
  full: string;
  /** nvm's default Node version (and the npm and pnpm installed with it). */
  isDefault?: boolean;
  /** What this version goes with, such as "Node 26.13.1" for an npm installed with it. */
  with?: string;
  /**
   * apt's candidate for a dpkg entry, when its lists offer the installed version or a newer
   * one. Absent when unknown, when the lists are missing or stale, or when they only offer
   * an older version (a mirror behind the installed package).
   */
  candidate?: SoftwareCandidate;
}

export interface SoftwareEntry {
  /**
   * Stable: the built-in entry's key, `dpkg:<package>` for a LOOKOUT_SOFTWARE one, or
   * `folder:<name>` for one found under LOOKOUT_SOFTWARE_DIRS.
   */
  id: string;
  name: string;
  kind: SoftwareKind;
  source: SoftwareSource;
  /** Where exactly, such as "dpkg: openssh-server" or "/etc/os-release". */
  sourceDetail: string;
  /** Newest first, except that nvm's default comes first. Never empty. */
  versions: SoftwareVersion[];
  /** For services and firewalls; null when it could not be worked out. */
  state: SoftwareState | null;
}

export interface SoftwareSnapshot {
  /** When the Host was read, ms since the epoch. */
  collectedAt: number;
  /**
   * Installed entries only, in the built-in list's order, then LOOKOUT_SOFTWARE's, then
   * LOOKOUT_SOFTWARE_DIRS' by name.
   */
  entries: SoftwareEntry[];
  /**
   * Whether apt's package lists were read for updates: "missing" when there are none, "stale"
   * when the newest is older than APT_LISTS_STALE_MS, so no update is shown from them.
   */
  updates: 'checked' | 'missing' | 'stale';
}

/** apt lists older than this are not trusted for updates: `apt update` has not run lately. */
export const APT_LISTS_STALE_MS = 30 * 24 * 60 * 60 * 1000;

/** A dpkg package name (Debian policy §5.6.1). */
export const DPKG_PACKAGE_NAME = /^[a-z0-9][a-z0-9+.-]+$/;

/**
 * Docker's own packages, which the Software page never lists: the Docker page covers the
 * engine (#35). LOOKOUT_SOFTWARE refuses them.
 */
export function isDockerPackage(name: string): boolean {
  return /^(docker|containerd|moby|runc$)/.test(name);
}
