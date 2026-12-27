import { describe, expect, it } from 'vitest';
import { FIXED_PROTECTIONS, ProtectedServices, parseProtectedServices } from './protection.ts';

/** Issue #49's list, written out again so that removing one from the code fails here. */
const FIXED = [
  'docker',
  'containerd',
  'dbus',
  'dbus-broker',
  'polkit',
  'ssh',
  'sshd',
  'user@*',
  'getty@*',
  'serial-getty@*',
  'systemd-*',
  'NetworkManager',
  'networking',
  'wpa_supplicant',
  'iwd',
  'dhcpcd',
  'connman',
  'tailscaled',
  'wg-quick@*',
  'rescue',
  'emergency',
  'debug-shell',
];

describe('Protected Host Services', () => {
  it('has exactly the agreed fixed list', () => {
    expect(FIXED_PROTECTIONS.map(({ pattern }) => pattern)).toEqual(FIXED);
  });

  it.each(FIXED)('protects %s, by name and as an alias', (pattern) => {
    const name = `${pattern.replace('*', pattern.includes('@') ? 'x1' : 'logind')}.service`;
    const list = new ProtectedServices();
    expect(list.reasonFor([name])).toEqual(expect.any(String));
    expect(list.reasonFor(['other.service', name])).toEqual(expect.any(String));
  });

  it('protects nothing by a part of its name', () => {
    const list = new ProtectedServices();
    for (const name of ['docker-cleanup', 'my-ssh', 'sshd2', 'user', 'getty', 'systemd']) {
      expect(list.reasonFor([`${name}.service`]), name).toBeNull();
    }
    expect(list.reasonFor(['docker.socket'])).toBeNull();
  });

  it('LOOKOUT_PROTECTED_SERVICES adds names, and cannot take one away', () => {
    expect(parseProtectedServices('')).toEqual([]);
    const added = parseProtectedServices(' nginx, backup@*.service ,nginx.service,');
    expect(added).toEqual(['nginx', 'backup@*']);
    const list = new ProtectedServices(added);
    expect(list.reasonFor(['nginx.service'])).toMatch(/LOOKOUT_PROTECTED_SERVICES/);
    expect(list.reasonFor(['backup@home.service'])).toEqual(expect.any(String));
    expect(list.reasonFor(['ssh.service'])).toEqual(expect.any(String));
  });

  it.each(['!ssh', '-ssh ssh', '*', 'a*b', 'nginx.socket', 'a/b', 'x;y', 'x'.repeat(300)])(
    'refuses the entry %s, naming the setting',
    (entry) => {
      expect(() => parseProtectedServices(`nginx,${entry}`)).toThrow(/LOOKOUT_PROTECTED_SERVICES/);
    },
  );
});
