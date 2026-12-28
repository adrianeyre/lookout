import { mkdir, symlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { makeHostRoot } from '../../test/helpers.ts';
import { HostRoot } from '../host-root.ts';
import { UnitFiles, UnitPackages, applySettings } from './unit-files.ts';

const LIB = 'usr/lib/systemd/system';
const ETC = 'etc/systemd/system';

async function host(files: Record<string, string>, links: Record<string, string> = {}) {
  const root = await makeHostRoot(files);
  for (const [file, target] of Object.entries(links)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await symlink(target, path.join(root, file));
  }
  return { root, hostRoot: new HostRoot(root) };
}
const units = async (files: Record<string, string>, links?: Record<string, string>) =>
  UnitFiles.open((await host(files, links)).hostRoot);

describe('what a unit file says', () => {
  it('is its restart policy, user, documentation and path, and systemd’s defaults', async () => {
    const files = await units({
      [`${LIB}/web.service`]:
        '[Unit]\nDocumentation=man:web(8) \\\n# a comment\n https://web.example\n[Service]\nUser=www\nRestart=always\n',
      [`${LIB}/plain.service`]: '[Service]\nExecStart=/bin/true\n',
      [`${LIB}/dyn.service`]: '[Service]\nDynamicUser=yes\n',
      [`${LIB}/job@.service`]: '[Service]\nUser=%i\n',
      [`${LIB}/odd.service`]: '[Service]\nUser=%H\n',
    });
    expect((await files.about('web.service'))!.about).toMatchObject({
      restart: 'always',
      user: 'www',
      temporaryUser: false,
      unitFile: `/${LIB}/web.service`,
      documentation: ['man:web(8)', 'https://web.example'],
    });
    expect((await files.about('plain.service'))!.about).toMatchObject({
      restart: 'no',
      user: 'root',
      documentation: [],
    });
    expect((await files.about('dyn.service'))!.about).toMatchObject({
      user: null,
      temporaryUser: true,
    });
    expect((await files.about('job@ann.service'))!.about).toMatchObject({ user: 'ann' });
    expect((await files.about('odd.service'))!.about).toMatchObject({ user: null });
    expect(await files.about('gone.service')).toBeNull();
  });

  it('is changed by drop-in files, in name order, the Host’s own over the package’s', async () => {
    const files = await units({
      [`${LIB}/my-web.service`]: '[Service]\nUser=a\nRestart=no\n',
      [`${LIB}/my-web.service.d/10.conf`]: '[Service]\nUser=vendor\n',
      [`${ETC}/my-web.service.d/10.conf`]: '[Service]\nUser=ours\n',
      [`${ETC}/my-web.service.d/readme.txt`]: '[Service]\nUser=ignored\n',
      [`${ETC}/my-.service.d/20.conf`]: '[Service]\nRestart=always\n',
      [`${ETC}/service.d/05.conf`]: '[Service]\nUser=first\nRestart=on-abort\n',
    });
    expect((await files.about('my-web.service'))!.about).toMatchObject({
      user: 'ours',
      restart: 'always',
    });
  });

  it('is found through an alias, an absolute link and an instance, and never outside the Host', async () => {
    const files = await units(
      {
        [`${LIB}/ssh.service`]: '[Service]\nUser=s\n',
        'srv/app/app.service': '[Service]\nUser=app\n',
        [`${LIB}/getty@.service`]: '[Service]\nUser=g-%i\n',
      },
      {
        [`${ETC}/sshd.service`]: '/usr/lib/systemd/system/ssh.service',
        [`${ETC}/app.service`]: '/srv/app/app.service',
        [`${ETC}/autovt@.service`]: '/usr/lib/systemd/system/getty@.service',
        [`${ETC}/out.service`]: '../../../../../../../../../../etc/out.service',
        [`${ETC}/loop.service`]: 'pool.service',
        [`${ETC}/pool.service`]: 'loop.service',
        [`${ETC}/off.service`]: '/dev/null',
      },
    );
    expect((await files.about('sshd.service'))!.id).toBe('ssh.service');
    expect((await files.about('app.service'))!.about).toMatchObject({
      user: 'app',
      unitFile: '/srv/app/app.service',
    });
    expect(await files.about('autovt@tty3.service')).toMatchObject({
      id: 'getty@tty3.service',
      about: { user: 'g-tty3' },
    });
    expect(await files.about('out.service')).toBeNull();
    expect(await files.about('loop.service')).toBeNull();
    expect((await files.about('off.service'))!.about.startsAtBoot).toBe('no');
  });

  it('keeps nothing else from the file', () => {
    const settings = new Map<string, string[]>();
    applySettings(settings, '[Service]\nEnvironment=TOKEN=x\nExecStart=/bin/a --key=x\nUser=u\n');
    expect([...settings]).toEqual([['Service.User', ['u']]]);
    applySettings(settings, '[Service]\nUser=\n[Unit]\nUser=no\n');
    expect([...settings]).toEqual([]);
  });
});

describe('starting at boot', () => {
  const install = '[Install]\nWantedBy=multi-user.target\n';
  const files = {
    [`${LIB}/graphical.target`]: '[Unit]\nRequires=multi-user.target\n',
    [`${LIB}/multi-user.target`]: '[Unit]\n',
    [`${LIB}/sockets.target`]: '[Unit]\n',
    [`${LIB}/basic.target`]: '[Unit]\nWants=sockets.target\n',
    [`${LIB}/bluetooth.target`]: '[Unit]\n',
    [`${LIB}/on.service`]: `[Unit]\nRequires=needed.service\n${install}`,
    [`${LIB}/needed.service`]: '[Unit]\n',
    [`${LIB}/off.service`]: install,
    [`${LIB}/blue.service`]: '[Install]\nWantedBy=bluetooth.target\n',
    [`${LIB}/print.service`]: install,
    [`${LIB}/print.socket`]: '[Socket]\nListenStream=1\n',
    [`${LIB}/clean.service`]: install,
    [`${LIB}/daily.timer`]: '[Timer]\nUnit=clean.service\n',
    [`${LIB}/idle.service`]: install,
    [`${LIB}/idle.socket`]: '[Socket]\n',
    [`${LIB}/power.service`]: install,
    [`${LIB}/static.service`]: '[Unit]\n',
    [`${LIB}/getty@.service`]: install,
    'usr/share/dbus-1/system-services/power.service':
      '[D-BUS Service]\nName=x\nSystemdService=dbus-power.service\n',
  };
  const links = {
    [`${LIB}/default.target`]: 'graphical.target',
    [`${ETC}/multi-user.target.wants/on.service`]: `/${LIB}/on.service`,
    [`${ETC}/multi-user.target.wants/getty@tty1.service`]: `/${LIB}/getty@.service`,
    [`${ETC}/multi-user.target.wants/daily.timer`]: `/${LIB}/daily.timer`,
    [`${ETC}/bluetooth.target.wants/blue.service`]: `/${LIB}/blue.service`,
    [`${ETC}/sockets.target.wants/print.socket`]: `/${LIB}/print.socket`,
    [`${ETC}/dbus-power.service`]: `/${LIB}/power.service`,
  };

  it('follows what the default target pulls in, and what starts others when needed', async () => {
    const from = await units(files, links);
    const answers: Record<string, string | null> = {};
    for (const name of [
      'on',
      'needed',
      'getty@tty1',
      'off',
      'blue',
      'idle',
      'getty@tty2',
      'print',
      'clean',
      'power',
      'static',
    ]) {
      answers[name] = (await from.about(`${name}.service`))!.about.startsAtBoot;
    }
    expect(answers).toEqual({
      on: 'yes',
      needed: 'yes',
      'getty@tty1': 'yes',
      off: 'no',
      // Enabled, but for a target that boot does not reach.
      blue: 'no',
      // Its socket is not enabled.
      idle: 'no',
      'getty@tty2': 'no',
      print: 'on-demand',
      clean: 'on-demand',
      power: 'on-demand',
      static: 'on-demand',
    });
  });

  it('is unknown without a default target', async () => {
    const from = await units({ [`${LIB}/on.service`]: install });
    expect((await from.about('on.service'))!.about.startsAtBoot).toBeNull();
  });
});

describe('packages', () => {
  it('come from dpkg’s lists, whichever way /usr is merged, and are read again when they change', async () => {
    const { root, hostRoot } = await host({
      'var/lib/dpkg/info/openssh-server.list': '/.\n/usr/lib/systemd/system/ssh.service\n',
      'var/lib/dpkg/info/libold:amd64.list': '/lib/systemd/system/old.service\n',
      'var/lib/dpkg/info/doc.list': '/usr/share/doc/systemd/system/x.service\n',
    });
    const packages = new UnitPackages(hostRoot);
    const reads = vi.spyOn(hostRoot, 'readTextOrNull');
    expect(await packages.of('/usr/lib/systemd/system/ssh.service')).toBe('openssh-server');
    expect(await packages.of('/usr/lib/systemd/system/old.service')).toBe('libold');
    expect(await packages.of('/etc/systemd/system/ours.service')).toBeNull();
    expect(await packages.of('/srv/app/app.service')).toBeNull();
    expect(reads).toHaveBeenCalledTimes(3);
    const info = path.join(root, 'var/lib/dpkg/info');
    await writeFile(path.join(info, 'ours.list'), '/etc/systemd/system/ours.service\n');
    await utimes(info, 1, 1);
    expect(await packages.of('/etc/systemd/system/ours.service')).toBe('ours');
  });

  it('are unknown on a Host without dpkg', async () => {
    const { hostRoot } = await host({});
    expect(await new UnitPackages(hostRoot).of('/usr/lib/systemd/system/a.service')).toBeNull();
  });
});
