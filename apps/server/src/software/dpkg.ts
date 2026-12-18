import { APT_LISTS_STALE_MS, type SoftwareSnapshot } from '@lookout/shared';
import type { HostRoot } from '../host-root.ts';
import { compareDebianVersions } from './debian-version.ts';

/** One installed package from dpkg's status file. */
export interface InstalledPackage {
  name: string;
  version: string;
  architecture: string;
}

/** The fields of each stanza in a Debian control file, one stanza per blank-line block. */
function* stanzas(text: string): Generator<Map<string, string>> {
  for (const block of text.split(/\n\s*\n/)) {
    const fields = new Map<string, string>();
    for (const line of block.split('\n')) {
      const match = /^([A-Za-z0-9-]+):\s*(.*)$/.exec(line);
      if (match) fields.set(match[1]!, match[2]!.trim());
    }
    if (fields.size > 0) yield fields;
  }
}

/**
 * Installed packages from dpkg's status file (`var/lib/dpkg/status`), by name. A package
 * removed but not purged ("deinstall ok config-files") is not installed. When several
 * architectures of one package are installed the first listed is kept.
 */
export function parseDpkgStatus(text: string): Map<string, InstalledPackage> {
  const installed = new Map<string, InstalledPackage>();
  for (const fields of stanzas(text)) {
    const name = fields.get('Package');
    const version = fields.get('Version');
    const status = fields.get('Status')?.split(/\s+/);
    if (!name || !version || status?.[2] !== 'installed' || installed.has(name)) continue;
    installed.set(name, { name, version, architecture: fields.get('Architecture') ?? 'all' });
  }
  return installed;
}

export interface AptCandidates {
  state: SoftwareSnapshot['updates'];
  /** The newest version apt's lists offer for each asked-for package, by name. */
  versions: Map<string, string>;
}

const LISTS = 'var/lib/apt/lists';

/**
 * The newest version apt's package lists (`var/lib/apt/lists/*_Packages`, readable without
 * root) offer for each of the given packages, in its installed architecture or `all`. Pins
 * and phased updates are not applied, so this is the newest on offer, which is usually what
 * `apt list --upgradable` shows. Lists older than APT_LISTS_STALE_MS are not used: they would
 * miss newer versions, so nothing is claimed from them. Compressed lists are skipped.
 *
 * Each list is read line by line, as some are tens of megabytes.
 */
export async function aptCandidates(
  hostRoot: HostRoot,
  wanted: ReadonlyMap<string, InstalledPackage>,
  now: number,
): Promise<AptCandidates> {
  const versions = new Map<string, string>();
  const names = ((await hostRoot.readDirOrNull(LISTS)) ?? []).filter((n) =>
    n.endsWith('_Packages'),
  );
  if (names.length === 0) return { state: 'missing', versions };
  let newest = 0;
  for (const name of names) {
    try {
      newest = Math.max(newest, Number((await hostRoot.stat(`${LISTS}/${name}`)).mtimeMs));
    } catch {
      // Gone since the folder was listed: it is skipped below as well.
    }
  }
  if (newest === 0) return { state: 'missing', versions };
  if (now - newest > APT_LISTS_STALE_MS) return { state: 'stale', versions };
  if (wanted.size === 0) return { state: 'checked', versions };

  for (const name of names) {
    let pkg: string | null = null;
    let version: string | null = null;
    let architecture: string | null = null;
    const end = () => {
      const installed = pkg === null ? undefined : wanted.get(pkg);
      if (
        installed &&
        version !== null &&
        (architecture === 'all' || architecture === installed.architecture)
      ) {
        const best = versions.get(installed.name);
        if (best === undefined || compareDebianVersions(version, best) > 0) {
          versions.set(installed.name, version);
        }
      }
      pkg = version = architecture = null;
    };
    try {
      for await (const line of hostRoot.readLines(`${LISTS}/${name}`)) {
        if (line === '') end();
        else if (line.startsWith('Package: ')) pkg = line.slice(9).trim();
        else if (line.startsWith('Version: ')) version = line.slice(9).trim();
        else if (line.startsWith('Architecture: ')) architecture = line.slice(14).trim();
      }
      end();
    } catch {
      // An unreadable list is skipped; the others still count.
    }
  }
  return { state: 'checked', versions };
}
