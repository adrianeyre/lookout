import {
  SOFTWARE_CACHE_MS,
  type SoftwareEntry,
  type SoftwareKind,
  type SoftwareSnapshot,
  type SoftwareState,
  type SoftwareVersion,
} from '@lookout/shared';
import type { HostRoot } from '../host-root.ts';
import { osReleaseValues } from '../metrics/overview.ts';
import { compareDebianVersions, plainVersion } from './debian-version.ts';
import { aptCandidates, parseDpkgStatus, type InstalledPackage } from './dpkg.ts';
import { readFolderInstalls, type FolderInstall } from './folders.ts';
import { readNvm, type NodeInstall } from './nvm.ts';

/** A built-in entry read from a dpkg package. */
interface DpkgEntry {
  id: string;
  name: string;
  kind: SoftwareKind;
  package: string;
}

/** The dpkg part of the built-in list (#35), in the order the page shows it. */
const DPKG_ENTRIES: readonly DpkgEntry[] = [
  { id: 'python3', name: 'Python 3', kind: 'runtime', package: 'python3' },
  { id: 'git', name: 'git', kind: 'binary', package: 'git' },
  { id: 'gh', name: 'GitHub CLI (gh)', kind: 'binary', package: 'gh' },
  { id: 'openssh-client', name: 'OpenSSH client', kind: 'binary', package: 'openssh-client' },
  { id: 'openssh-server', name: 'OpenSSH server', kind: 'service', package: 'openssh-server' },
  { id: 'snapd', name: 'snapd', kind: 'binary', package: 'snapd' },
  { id: 'ufw', name: 'ufw', kind: 'firewall', package: 'ufw' },
];

/** The process each service runs as, found by its name in the Host's /proc. */
const SERVICE_PROCESS: Record<string, string> = { 'openssh-server': 'sshd' };

/** The Host's kernel release, under the Host root. */
const KERNEL_RELEASE = 'proc/sys/kernel/osrelease';

/** A forced refresh this soon after the last read returns it, so clicks cannot pile up reads. */
const REFRESH_MIN_INTERVAL_MS = 10_000;

export interface SoftwareServiceOptions {
  hostRoot: HostRoot;
  /** LOOKOUT_NVM_DIR: the nvm folder on the Host. */
  nvmDir: string;
  /** LOOKOUT_SOFTWARE: more dpkg packages to list. */
  packages: readonly string[];
  /** LOOKOUT_SOFTWARE_DIRS: folders on the Host holding software unpacked as `<name>-<version>`. */
  dirs?: readonly string[];
  now?: () => number;
}

/**
 * Notable software on the Host and its versions (#35), with apt's newer candidates (#36).
 * Everything is read from the Host's files through the Host root; nothing on the Host is run.
 * Collected when asked and kept for SOFTWARE_CACHE_MS; a missing or unreadable source hides
 * its entries and never fails the rest.
 */
export class SoftwareService {
  readonly #options: SoftwareServiceOptions;
  readonly #now: () => number;
  #cached: SoftwareSnapshot | null = null;
  #running: Promise<SoftwareSnapshot> | null = null;

  constructor(options: SoftwareServiceOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /** The cached snapshot, or a new one when there is none or it is over an hour old. */
  get(): Promise<SoftwareSnapshot> {
    const cached = this.#cached;
    if (cached && this.#now() - cached.collectedAt < SOFTWARE_CACHE_MS) {
      return Promise.resolve(cached);
    }
    return this.#collect();
  }

  /** Reads the Host again, skipping the cache ("Refresh"). One read runs at a time. */
  refresh(): Promise<SoftwareSnapshot> {
    const cached = this.#cached;
    if (cached && this.#now() - cached.collectedAt < REFRESH_MIN_INTERVAL_MS) {
      return Promise.resolve(cached);
    }
    return this.#collect();
  }

  #collect(): Promise<SoftwareSnapshot> {
    this.#running ??= collectSoftware(this.#options, this.#now())
      .then((snapshot) => {
        this.#cached = snapshot;
        return snapshot;
      })
      .finally(() => {
        this.#running = null;
      });
    return this.#running;
  }
}

/** Reads everything the Software page lists. Never throws for a missing or unreadable file. */
export async function collectSoftware(
  options: Pick<SoftwareServiceOptions, 'hostRoot' | 'nvmDir' | 'packages' | 'dirs'>,
  now: number,
): Promise<SoftwareSnapshot> {
  const { hostRoot } = options;
  const [osRelease, usrOsRelease, kernel, dpkgStatus, node, snapdSnap, ufwConf, folders] =
    await Promise.all([
      hostRoot.readTextOrNull('etc/os-release'),
      hostRoot.readTextOrNull('usr/lib/os-release'),
      hostRoot.readTextOrNull(KERNEL_RELEASE),
      hostRoot.readTextOrNull('var/lib/dpkg/status'),
      readNvm(hostRoot, options.nvmDir).catch(() => [] as NodeInstall[]),
      hostRoot.readTextOrNull('snap/snapd/current/meta/snap.yaml'),
      hostRoot.readTextOrNull('etc/ufw/ufw.conf'),
      readFolderInstalls(hostRoot, options.dirs ?? []).catch(() => [] as FolderInstall[]),
    ]);
  const installed =
    dpkgStatus === null ? new Map<string, InstalledPackage>() : parseDpkgStatus(dpkgStatus);

  const extra = options.packages.filter(
    (name) => !DPKG_ENTRIES.some((entry) => entry.package === name),
  );
  const dpkgEntries: DpkgEntry[] = [
    ...DPKG_ENTRIES,
    ...extra.map((name) => ({ id: `dpkg:${name}`, name, kind: 'binary' as const, package: name })),
  ];
  const listed = new Map<string, InstalledPackage>();
  for (const entry of dpkgEntries) {
    const pkg = installed.get(entry.package);
    if (pkg) listed.set(pkg.name, pkg);
  }
  const apt = await aptCandidates(hostRoot, listed, now).catch(() => ({
    state: 'missing' as const,
    versions: new Map<string, string>(),
  }));

  const entries: SoftwareEntry[] = [];
  const os = osEntry(osRelease ?? usrOsRelease);
  if (os) entries.push(os);
  const kernelEntry = kernelEntryOf(kernel);
  if (kernelEntry) entries.push(kernelEntry);
  entries.push(...nvmEntries(node, options.nvmDir));

  for (const entry of dpkgEntries) {
    const pkg = installed.get(entry.package);
    const versions: SoftwareVersion[] = [];
    if (pkg) versions.push(dpkgVersion(pkg.version, apt.versions.get(pkg.name)));
    // snapd re-executes into the snapd snap when it is newer, so both are worth seeing.
    if (entry.id === 'snapd') {
      const snap = snapVersion(snapdSnap);
      if (snap) versions.push({ version: snap, full: snap, with: 'snap' });
    }
    if (versions.length === 0) continue;
    entries.push({
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      source: pkg ? 'dpkg' : 'snap',
      sourceDetail: pkg ? `dpkg: ${entry.package}` : '/snap/snapd',
      versions,
      state: await stateOf(entry, hostRoot, ufwConf),
    });
  }
  entries.push(...folderEntries(folders));
  return { collectedAt: now, entries, updates: apt.state };
}

function dpkgVersion(full: string, candidate: string | undefined): SoftwareVersion {
  const version: SoftwareVersion = { version: plainVersion(full), full };
  const order = candidate === undefined ? -1 : compareDebianVersions(candidate, full);
  if (candidate !== undefined && order >= 0) {
    version.candidate = { version: plainVersion(candidate), full: candidate, newer: order > 0 };
  }
  return version;
}

function osEntry(text: string | null): SoftwareEntry | null {
  if (text === null) return null;
  const values = osReleaseValues(text);
  const name = values.get('NAME');
  const versionText = values.get('VERSION') ?? '';
  const version = /^\d[\w.]*/.exec(versionText)?.[0] ?? values.get('VERSION_ID');
  if (!name || !version) return null;
  return {
    id: 'os',
    name,
    kind: 'system',
    source: 'os-release',
    sourceDetail: '/etc/os-release',
    versions: [{ version, full: values.get('PRETTY_NAME') ?? `${name} ${versionText}`.trim() }],
    state: null,
  };
}

function kernelEntryOf(text: string | null): SoftwareEntry | null {
  const full = text?.trim();
  if (!full) return null;
  // 7.0.0-43-generic is 7.0.0-43: the flavour is not part of the version.
  const version = full.replace(/-[a-z][a-z0-9-]*$/i, '') || full;
  return {
    id: 'kernel',
    name: 'Linux kernel',
    kind: 'system',
    source: 'kernel',
    // A label for the page, naming the Host's file; it is read through the Host root above.
    sourceDetail: `/${KERNEL_RELEASE}`,
    versions: [{ version, full }],
    state: null,
  };
}

/** Node, npm and pnpm from nvm: every installed version, nvm's default first. */
function nvmEntries(installs: NodeInstall[], nvmDir: string): SoftwareEntry[] {
  const ordered = [...installs.filter((i) => i.isDefault), ...installs.filter((i) => !i.isDefault)];
  const entry = (
    id: string,
    name: string,
    kind: SoftwareKind,
    versions: SoftwareVersion[],
  ): SoftwareEntry[] =>
    versions.length === 0
      ? []
      : [{ id, name, kind, source: 'nvm', sourceDetail: nvmDir, versions, state: null }];
  const tool = (pick: (install: NodeInstall) => string | null) =>
    ordered.flatMap((install) => {
      const version = pick(install);
      return version === null
        ? []
        : [
            {
              version,
              full: version,
              with: `Node ${install.version}`,
              ...(install.isDefault ? { isDefault: true } : {}),
            },
          ];
    });
  return [
    ...entry(
      'node',
      'Node.js',
      'runtime',
      ordered.map((install) => ({
        version: install.version,
        full: `v${install.version}`,
        ...(install.isDefault ? { isDefault: true } : {}),
      })),
    ),
    ...entry(
      'npm',
      'npm',
      'binary',
      tool((install) => install.npm),
    ),
    ...entry(
      'pnpm',
      'pnpm',
      'binary',
      tool((install) => install.pnpm),
    ),
  ];
}

/** Software unpacked into `<name>-<version>` folders (LOOKOUT_SOFTWARE_DIRS), such as Blender. */
function folderEntries(installs: FolderInstall[]): SoftwareEntry[] {
  return installs.map((install) => ({
    id: `folder:${install.key}`,
    name: install.name,
    kind: 'binary',
    source: 'folder',
    sourceDetail: install.dir,
    versions: install.versions.map(({ version, folder }) => ({ version, full: folder })),
    state: null,
  }));
}

function snapVersion(snapYaml: string | null): string | null {
  const match =
    snapYaml === null ? null : /^version:\s*['"]?([0-9A-Za-z.+~-]{1,64})['"]?\s*$/m.exec(snapYaml);
  return match?.[1] ?? null;
}

async function stateOf(
  entry: DpkgEntry,
  hostRoot: HostRoot,
  ufwConf: string | null,
): Promise<SoftwareState | null> {
  if (entry.kind === 'firewall') {
    const enabled = ufwConf === null ? null : /^\s*ENABLED\s*=\s*["']?(\w+)/m.exec(ufwConf)?.[1];
    if (enabled === undefined || enabled === null) return null;
    return enabled.toLowerCase() === 'yes' ? 'enabled' : 'disabled';
  }
  if (entry.kind === 'service') {
    const processName = SERVICE_PROCESS[entry.package];
    if (!processName) return null;
    const running = await isProcessRunning(hostRoot, processName);
    return running === null ? null : running ? 'running' : 'stopped';
  }
  return null;
}

/**
 * Whether a process with exactly this name (its `comm`) runs on the Host, or null when the
 * Host's /proc cannot be read. sshd's listener is `sshd`; its sessions are `sshd-session`.
 */
export async function isProcessRunning(hostRoot: HostRoot, name: string): Promise<boolean | null> {
  const pids = (await hostRoot.readDirOrNull('proc'))?.filter((entry) => /^\d+$/.test(entry));
  if (!pids || pids.length === 0) return null;
  for (const pid of pids) {
    const comm = await hostRoot.readTextOrNull(`proc/${pid}/comm`);
    if (comm?.trim() === name) return true;
  }
  return false;
}
