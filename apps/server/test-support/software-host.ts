/**
 * A fake Host for the Software page's tests (#35, #36): the files Lookout reads, as this
 * server has them (Ubuntu 26.04.1, kernel 7.0.0-43, Node 26.13.1 from nvm, git 2.53.0,
 * OpenSSH 10.2p1, sshd running, ufw disabled), plus Docker's own packages, which are never
 * listed. Pass to makeHostRoot.
 */

const stanza = (name: string, version: string, extra = '') =>
  `Package: ${name}\nStatus: install ok installed\nPriority: optional\nArchitecture: amd64\nVersion: ${version}\nDescription: ${name}\n multi-line description\n .\n with a blank continuation${extra}\n`;

export const DPKG_STATUS = [
  stanza('git', '1:2.53.0-1ubuntu1.2'),
  stanza('gh', '2.103.3'),
  stanza('openssh-client', '1:10.2p1-2ubuntu3.8'),
  stanza('openssh-server', '1:10.2p1-2ubuntu3.8'),
  stanza('python3', '3.14.3-0ubuntu2'),
  stanza('snapd', '2.76.3+ubuntu26.04'),
  stanza('ufw', '0.36.2-9build1'),
  stanza('nginx', '1.28.0-1ubuntu1'),
  stanza('docker-ce', '5:29.1.0-1~ubuntu.26.04~resolute'),
  stanza('containerd.io', '2.2.0-1'),
  // Removed but not purged: not installed.
  'Package: curl\nStatus: deinstall ok config-files\nArchitecture: amd64\nVersion: 8.15.0-1\n',
].join('\n');

/** apt's lists: newer git and openssh, an older (stale mirror) gh, an i386 git ignored. */
export const APT_UPDATES_PACKAGES = [
  'Package: git\nArchitecture: amd64\nVersion: 1:2.53.0-1ubuntu1.3\nFilename: pool/g/git.deb\n',
  'Package: git\nArchitecture: i386\nVersion: 1:9.9.9-1\n',
  'Package: openssh-server\nArchitecture: amd64\nVersion: 1:10.2p1-2ubuntu3.9\n',
  'Package: openssh-client\nArchitecture: amd64\nVersion: 1:10.2p1-2ubuntu3.9\n',
  'Package: ufw\nArchitecture: all\nVersion: 0.36.2-9build1\n',
].join('\n');

export const APT_RELEASE_PACKAGES = [
  'Package: git\nArchitecture: amd64\nVersion: 1:2.53.0-1ubuntu1\n',
  'Package: python3\nArchitecture: amd64\nVersion: 3.14.3-0ubuntu1\n',
].join('\n');

export const GH_PACKAGES = 'Package: gh\nArchitecture: amd64\nVersion: 2.103.2\n';

export const OS_RELEASE = [
  'PRETTY_NAME="Ubuntu 26.04.1 LTS"',
  'NAME="Ubuntu"',
  'VERSION_ID="26.04"',
  'VERSION="26.04.1 LTS (Resolute Raccoon)"',
  'VERSION_CODENAME=resolute',
  'ID=ubuntu',
].join('\n');

const NVM = 'home/adrian/.nvm';

export const SOFTWARE_HOST: Record<string, string> = {
  'etc/os-release': OS_RELEASE,
  'proc/sys/kernel/osrelease': '7.0.0-43-generic\n',
  'var/lib/dpkg/status': DPKG_STATUS,
  'var/lib/apt/lists/archive.ubuntu.com_ubuntu_dists_resolute-updates_main_binary-amd64_Packages':
    APT_UPDATES_PACKAGES,
  'var/lib/apt/lists/archive.ubuntu.com_ubuntu_dists_resolute_main_binary-amd64_Packages':
    APT_RELEASE_PACKAGES,
  'var/lib/apt/lists/cli.github.com_packages_dists_stable_main_binary-amd64_Packages': GH_PACKAGES,
  // Not a package list: ignored.
  'var/lib/apt/lists/archive.ubuntu.com_ubuntu_dists_resolute_InRelease': 'signed',
  'snap/snapd/current/meta/snap.yaml': "name: snapd\nversion: '2.78'\nsummary: Daemon\n",
  'etc/ufw/ufw.conf': '# /etc/ufw/ufw.conf\n\nENABLED=no\n\nLOGLEVEL=low\n',
  'proc/1/comm': 'systemd\n',
  'proc/812/comm': 'sshd\n',
  'proc/900/comm': 'sshd-session\n',
  [`${NVM}/alias/default`]: '26\n',
  [`${NVM}/versions/node/v26.13.1/lib/node_modules/npm/package.json`]: JSON.stringify({
    name: 'npm',
    version: '11.9.0',
  }),
  [`${NVM}/versions/node/v26.13.1/lib/node_modules/pnpm/package.json`]: JSON.stringify({
    name: 'pnpm',
    version: '12.25.1',
  }),
  [`${NVM}/versions/node/v24.11.0/lib/node_modules/npm/package.json`]: JSON.stringify({
    name: 'npm',
    version: '11.6.1',
  }),
  [`${NVM}/versions/node/v26.2.0/lib/node_modules/npm/package.json`]: JSON.stringify({
    name: 'npm',
    version: '11.7.0',
  }),
};

export const SOFTWARE_NVM_DIR = `/${NVM}`;
