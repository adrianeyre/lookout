import { rm, utimes } from 'node:fs/promises';
import path from 'node:path';
import { APT_LISTS_STALE_MS, SOFTWARE_CACHE_MS, type SoftwareSnapshot } from '@lookout/shared';
import { describe, expect, it } from 'vitest';
import { SOFTWARE_HOST, SOFTWARE_NVM_DIR } from '../../test-support/software-host.ts';
import { makeHostRoot } from '../../test/helpers.ts';
import { HostRoot } from '../host-root.ts';
import { aptCandidates, parseDpkgStatus } from './dpkg.ts';
import { parseFolderName } from './folders.ts';
import { readNvm, resolveDefault } from './nvm.ts';
import { collectSoftware, SoftwareService } from './service.ts';

const NOW = Date.now();

async function host(files: Record<string, string> = SOFTWARE_HOST) {
  const root = await makeHostRoot(files);
  return { root, hostRoot: new HostRoot(root) };
}

const byId = (snapshot: SoftwareSnapshot) =>
  Object.fromEntries(snapshot.entries.map((entry) => [entry.id, entry]));

describe('collectSoftware', () => {
  it("lists the built-in entries with this server's versions, each naming its source", async () => {
    const { hostRoot } = await host();
    const snapshot = await collectSoftware(
      { hostRoot, nvmDir: SOFTWARE_NVM_DIR, packages: [] },
      NOW,
    );
    expect(snapshot.entries.map((e) => e.id)).toEqual([
      'os',
      'kernel',
      'node',
      'npm',
      'pnpm',
      'python3',
      'git',
      'gh',
      'openssh-client',
      'openssh-server',
      'snapd',
      'ufw',
    ]);
    const entries = byId(snapshot);
    expect(entries.os).toMatchObject({
      name: 'Ubuntu',
      source: 'os-release',
      versions: [{ version: '26.04.1', full: 'Ubuntu 26.04.1 LTS' }],
    });
    expect(entries.kernel?.versions).toEqual([{ version: '7.0.0-43', full: '7.0.0-43-generic' }]);
    expect(entries.git).toMatchObject({
      source: 'dpkg',
      sourceDetail: 'dpkg: git',
      versions: [{ version: '2.53.0', full: '1:2.53.0-1ubuntu1.2' }],
    });
    expect(entries['openssh-server']?.versions[0]?.version).toBe('10.2p1');
    expect(entries.python3?.versions[0]?.version).toBe('3.14.3');
    expect(entries.snapd?.versions).toEqual([
      { version: '2.76.3', full: '2.76.3+ubuntu26.04' },
      { version: '2.78', full: '2.78', with: 'snap' },
    ]);
    for (const entry of snapshot.entries) expect(entry.sourceDetail).not.toBe('');
  });

  it('lists every Node version from nvm, the default first, with its npm and pnpm', async () => {
    const { hostRoot } = await host();
    const entries = byId(
      await collectSoftware({ hostRoot, nvmDir: SOFTWARE_NVM_DIR, packages: [] }, NOW),
    );
    expect(entries.node).toMatchObject({ source: 'nvm', sourceDetail: SOFTWARE_NVM_DIR });
    expect(entries.node?.versions).toEqual([
      { version: '26.13.1', full: 'v26.13.1', isDefault: true },
      { version: '26.2.0', full: 'v26.2.0' },
      { version: '24.11.0', full: 'v24.11.0' },
    ]);
    expect(entries.npm?.versions).toEqual([
      { version: '11.9.0', full: '11.9.0', with: 'Node 26.13.1', isDefault: true },
      { version: '11.7.0', full: '11.7.0', with: 'Node 26.2.0' },
      { version: '11.6.1', full: '11.6.1', with: 'Node 24.11.0' },
    ]);
    expect(entries.pnpm?.versions).toEqual([
      { version: '12.25.1', full: '12.25.1', with: 'Node 26.13.1', isDefault: true },
    ]);
  });

  it('shows sshd running and ufw disabled, and no pill on plain binaries', async () => {
    const { hostRoot } = await host();
    const entries = byId(
      await collectSoftware({ hostRoot, nvmDir: SOFTWARE_NVM_DIR, packages: [] }, NOW),
    );
    expect(entries['openssh-server']).toMatchObject({ kind: 'service', state: 'running' });
    expect(entries.ufw).toMatchObject({ kind: 'firewall', state: 'disabled' });
    expect(entries.git?.state).toBeNull();
    expect(entries['openssh-client']?.state).toBeNull();
  });

  it('shows sshd stopped when only its sessions run, and ufw enabled', async () => {
    const files: Record<string, string> = { ...SOFTWARE_HOST, 'etc/ufw/ufw.conf': 'ENABLED=yes\n' };
    delete files['proc/812/comm'];
    const { hostRoot } = await host(files);
    const entries = byId(
      await collectSoftware({ hostRoot, nvmDir: SOFTWARE_NVM_DIR, packages: [] }, NOW),
    );
    expect(entries['openssh-server']?.state).toBe('stopped');
    expect(entries.ufw?.state).toBe('enabled');
  });

  it('never lists Docker, even though its packages are installed', async () => {
    const { hostRoot } = await host();
    const snapshot = await collectSoftware(
      { hostRoot, nvmDir: SOFTWARE_NVM_DIR, packages: [] },
      NOW,
    );
    expect(JSON.stringify(snapshot)).not.toMatch(/docker|containerd/i);
  });

  it('adds LOOKOUT_SOFTWARE packages and hides any that are not installed', async () => {
    const { hostRoot } = await host();
    const entries = byId(
      await collectSoftware(
        { hostRoot, nvmDir: SOFTWARE_NVM_DIR, packages: ['nginx', 'curl', 'not-there', 'git'] },
        NOW,
      ),
    );
    expect(entries['dpkg:nginx']).toMatchObject({
      name: 'nginx',
      source: 'dpkg',
      versions: [{ version: '1.28.0', full: '1.28.0-1ubuntu1' }],
    });
    expect(entries['dpkg:curl']).toBeUndefined();
    expect(entries['dpkg:not-there']).toBeUndefined();
    expect(entries['dpkg:git']).toBeUndefined();
  });

  it('hides what is missing and still lists the rest when sources cannot be read', async () => {
    const { hostRoot } = await host({
      'proc/sys/kernel/osrelease': '7.0.0-43-generic\n',
      'var/lib/dpkg/status': 'Package: git\nStatus: install ok installed\nVersion: 1:2.53.0-1\n',
      // Not JSON: npm is hidden, Node is still listed.
      'home/adrian/.nvm/versions/node/v26.13.1/lib/node_modules/npm/package.json': '{',
    });
    const snapshot = await collectSoftware(
      { hostRoot, nvmDir: SOFTWARE_NVM_DIR, packages: [] },
      NOW,
    );
    expect(snapshot.entries.map((e) => e.id)).toEqual(['kernel', 'node', 'git']);
    expect(snapshot.updates).toBe('missing');
    expect(byId(snapshot).node?.versions).toEqual([{ version: '26.13.1', full: 'v26.13.1' }]);
  });

  it('lists nothing, without failing, from an empty Host root', async () => {
    const { hostRoot } = await host({});
    const snapshot = await collectSoftware(
      { hostRoot, nvmDir: SOFTWARE_NVM_DIR, packages: ['nginx'] },
      NOW,
    );
    expect(snapshot).toEqual({ collectedAt: NOW, entries: [], updates: 'missing' });
  });
});

describe('available updates (#36)', () => {
  it("marks apt entries whose list candidate is newer, with the candidate's version", async () => {
    const { hostRoot } = await host();
    const snapshot = await collectSoftware(
      { hostRoot, nvmDir: SOFTWARE_NVM_DIR, packages: [] },
      NOW,
    );
    expect(snapshot.updates).toBe('checked');
    const entries = byId(snapshot);
    expect(entries.git?.versions[0]?.candidate).toEqual({
      version: '2.53.0',
      full: '1:2.53.0-1ubuntu1.3',
      newer: true,
    });
    expect(entries['openssh-server']?.versions[0]?.candidate).toMatchObject({
      full: '1:10.2p1-2ubuntu3.9',
      newer: true,
    });
    // The same version is shown as the candidate, but is no update.
    expect(entries.ufw?.versions[0]?.candidate).toEqual({
      version: '0.36.2',
      full: '0.36.2-9build1',
      newer: false,
    });
    // Only an older version on offer (gh), or none at all (python3's is older too): nothing.
    expect(entries.gh?.versions[0]?.candidate).toBeUndefined();
    expect(entries.python3?.versions[0]?.candidate).toBeUndefined();
    // Only apt entries are compared.
    for (const id of ['os', 'kernel', 'node', 'npm', 'pnpm']) {
      expect(entries[id]?.versions.every((v) => v.candidate === undefined)).toBe(true);
    }
    expect(entries.snapd?.versions[1]?.candidate).toBeUndefined();
  });

  it('shows no badge and no error when the lists are stale', async () => {
    const { root, hostRoot } = await host();
    const old = new Date(NOW - APT_LISTS_STALE_MS - 60_000);
    const lists = path.join(root, 'var/lib/apt/lists');
    for (const name of Object.keys(SOFTWARE_HOST).filter((f) => f.endsWith('_Packages'))) {
      await utimes(path.join(root, name), old, old);
    }
    const snapshot = await collectSoftware(
      { hostRoot, nvmDir: SOFTWARE_NVM_DIR, packages: [] },
      NOW,
    );
    expect(snapshot.updates).toBe('stale');
    expect(JSON.stringify(snapshot)).not.toMatch(/"candidate"/);
    await rm(lists, { recursive: true });
    const missing = await collectSoftware(
      { hostRoot, nvmDir: SOFTWARE_NVM_DIR, packages: [] },
      NOW,
    );
    expect(missing.updates).toBe('missing');
    expect(JSON.stringify(missing)).not.toMatch(/"candidate"/);
    expect(missing.entries.length).toBe(snapshot.entries.length);
  });

  it('reads only the installed architecture or all, and ignores what is not asked for', async () => {
    const { hostRoot } = await host();
    const installed = parseDpkgStatus(SOFTWARE_HOST['var/lib/dpkg/status']!);
    const git = new Map([['git', installed.get('git')!]]);
    const apt = await aptCandidates(hostRoot, git, NOW);
    expect([...apt.versions]).toEqual([['git', '1:2.53.0-1ubuntu1.3']]);
  });
});

describe('parseDpkgStatus', () => {
  it('keeps installed packages only', () => {
    const installed = parseDpkgStatus(SOFTWARE_HOST['var/lib/dpkg/status']!);
    expect(installed.get('git')).toEqual({
      name: 'git',
      version: '1:2.53.0-1ubuntu1.2',
      architecture: 'amd64',
    });
    expect(installed.has('curl')).toBe(false);
  });
});

describe('nvm', () => {
  const installed = ['v26.13.1', 'v26.2.0', 'v24.11.0'];
  const aliases = (map: Record<string, string>) => async (name: string) => map[name] ?? null;

  it.each([
    [{ default: '26' }, 'v26.13.1'],
    [{ default: 'v26.2' }, 'v26.2.0'],
    [{ default: 'v24.11.0\n' }, 'v24.11.0'],
    [{ default: 'node' }, 'v26.13.1'],
    [{ default: 'lts/*', 'lts/*': 'lts/krypton', 'lts/krypton': 'v24.11.0' }, 'v24.11.0'],
    [{ default: '22' }, null],
    [{ default: '../../etc/passwd' }, null],
    [{ default: 'a', a: 'b', b: 'a' }, null],
    [{}, null],
  ])('resolves the default alias %o to %s', async (map, expected) => {
    expect(await resolveDefault(aliases(map), installed)).toBe(expected);
  });

  it('reads nothing from a missing folder', async () => {
    const { hostRoot } = await host({});
    expect(await readNvm(hostRoot, '/home/nobody/.nvm')).toEqual([]);
  });
});

describe('SoftwareService', () => {
  it('keeps what it read for an hour, and Refresh reads the Host again', async () => {
    const { root, hostRoot } = await host();
    let clock = NOW;
    const service = new SoftwareService({
      hostRoot,
      nvmDir: SOFTWARE_NVM_DIR,
      packages: [],
      now: () => clock,
    });
    const first = await service.get();
    expect(byId(first).ufw).toBeDefined();
    await rm(path.join(root, 'var/lib/dpkg/status'));

    clock += SOFTWARE_CACHE_MS - 1;
    expect(await service.get()).toBe(first);

    // Refresh skips the cache (but not within 10 s of the last read).
    const refreshed = await service.refresh();
    expect(refreshed.collectedAt).toBe(clock);
    expect(byId(refreshed).ufw).toBeUndefined();
    expect(await service.refresh()).toBe(refreshed);

    clock += SOFTWARE_CACHE_MS;
    expect((await service.get()).collectedAt).toBe(clock);
  });

  it('joins a read that is already running', async () => {
    const { hostRoot } = await host();
    const service = new SoftwareService({ hostRoot, nvmDir: SOFTWARE_NVM_DIR, packages: [] });
    const [a, b] = await Promise.all([service.get(), service.refresh()]);
    expect(a).toBe(b);
  });
});

describe('unpacked software folders (LOOKOUT_SOFTWARE_DIRS)', () => {
  const opt = '/home/adrian/opt';
  const files = {
    ...SOFTWARE_HOST,
    [`${opt}/blender-5.3.1-linux-x64/blender`]: '',
    [`${opt}/blender-4.5.2-linux-x64/blender`]: '',
    [`${opt}/blender-5.3.1-linux-x64.tar.xz`]: 'an archive, not an install',
    [`${opt}/My-Tool-v2.10.0/run`]: '',
    [`${opt}/notes/readme`]: '',
    [`${opt}/2.0-build/readme`]: '',
  };

  it('lists each name once, its versions newest first, after the built-in entries', async () => {
    const { hostRoot } = await host(files);
    const snapshot = await collectSoftware(
      { hostRoot, nvmDir: SOFTWARE_NVM_DIR, packages: [], dirs: [`${opt}/`, '/missing'] },
      NOW,
    );
    expect(snapshot.entries.map((e) => e.id).slice(-2)).toEqual([
      'folder:blender',
      'folder:my-tool',
    ]);
    const entries = byId(snapshot);
    expect(entries['folder:blender']).toEqual({
      id: 'folder:blender',
      name: 'Blender',
      kind: 'binary',
      source: 'folder',
      sourceDetail: opt,
      versions: [
        { version: '5.3.1', full: 'blender-5.3.1-linux-x64' },
        { version: '4.5.2', full: 'blender-4.5.2-linux-x64' },
      ],
      state: null,
    });
    expect(entries['folder:my-tool']).toMatchObject({
      name: 'My-Tool',
      versions: [{ version: '2.10.0', full: 'My-Tool-v2.10.0' }],
    });
  });

  it('lists nothing when no folders are configured', async () => {
    const { hostRoot } = await host(files);
    const snapshot = await collectSoftware(
      { hostRoot, nvmDir: SOFTWARE_NVM_DIR, packages: [] },
      NOW,
    );
    expect(snapshot.entries.some((e) => e.source === 'folder')).toBe(false);
  });
});

describe('parseFolderName', () => {
  it.each([
    ['blender-5.3.1-linux-x64', { key: 'blender', version: '5.3.1' }],
    ['node-v22.1.0-linux-x64', { key: 'node', version: '22.1.0' }],
    ['jetbrains-toolbox-2.5.1.34629', { key: 'jetbrains-toolbox', version: '2.5.1.34629' }],
    ['go1.22', null],
    ['blender', null],
    ['5.3-blender', null],
    ['blender-5.3.1<script>', null],
  ])('%s', (folder, expected) => {
    expect(parseFolderName(folder)).toEqual(expected);
  });
});
