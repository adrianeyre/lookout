/**
 * What a Host Service's unit file says of it, read from the Host root alone: whether it starts
 * at boot, when systemd restarts it, who it runs as, its documentation, and its package.
 *
 * A unit file can hold secrets (`Environment=`, `ExecStart=`), so only the settings in KEPT
 * are ever kept from one, and only those named above leave this file.
 */
import path from 'node:path';
import type { HostServiceAbout, StartsAtBoot } from '@lookout/shared';
import type { HostRoot } from '../host-root.ts';
import { UNIT_FOLDERS, expandSpecifiers } from './reader.ts';

export const UNIT_FILES_CACHE_MS = 60_000;
const MAX_UNIT_BYTES = 256 * 1024;
/** Units followed from what starts at boot. A large Host has a few hundred. */
const MAX_BOOT_UNITS = 5000;
const MAX_LINKS = 5;
const MAX_DOCUMENTATION = 10;
const MAX_VALUE = 300;
/** Files read at once. */
const BATCH = 32;

/** The settings kept from a unit file, as `Section.Key`. */
const KEPT = new Set([
  'Unit.Documentation',
  'Unit.Wants',
  'Unit.Requires',
  'Unit.BindsTo',
  'Unit.Upholds',
  'Service.User',
  'Service.DynamicUser',
  'Service.Restart',
  'Socket.Service',
  'Timer.Unit',
  'Path.Unit',
  'Install.WantedBy',
  'Install.RequiredBy',
  'Install.UpheldBy',
  'Install.Alias',
]);
const PULLS_IN = ['Unit.Wants', 'Unit.Requires', 'Unit.BindsTo', 'Unit.Upholds'];
const PULLS_IN_FOLDERS = ['wants', 'requires', 'upholds'];
const INSTALLS = ['Install.WantedBy', 'Install.RequiredBy', 'Install.UpheldBy', 'Install.Alias'];
/** Units that start a service when something happens, and the setting that names it. */
const TRIGGERS: Record<string, string> = {
  '.socket': 'Socket.Service',
  '.timer': 'Timer.Unit',
  '.path': 'Path.Unit',
};
const DBUS_FOLDERS = ['usr/share/dbus-1/system-services', 'usr/local/share/dbus-1/system-services'];

type Settings = Map<string, string[]>;

interface UnitFile {
  /** Its real name, whatever alias it was found by. */
  id: string;
  /** Where it is on the Host, with a leading slash. */
  file: string;
  /** Turned off for good, by a link to /dev/null. */
  masked: boolean;
  settings: Settings;
}

interface Boot {
  /** Everything systemd starts on the way to its default target. */
  reached: Set<string>;
  /** What a socket, timer or path among those starts later. */
  triggered: Set<string>;
}

/** The Host's unit files, each read once: open it again to see changes. */
export class UnitFiles {
  readonly #hostRoot: HostRoot;
  /** What is in each folder of units, in the order they win. */
  readonly #folders: { folder: string; names: Set<string> }[];
  readonly #units = new Map<string, Promise<UnitFile | null>>();
  #boot: Promise<Boot | null> | null = null;
  #dbus: Promise<Set<string>> | null = null;

  private constructor(hostRoot: HostRoot, folders: { folder: string; names: Set<string> }[]) {
    this.#hostRoot = hostRoot;
    this.#folders = folders;
  }

  static async open(hostRoot: HostRoot): Promise<UnitFiles> {
    const folders = await Promise.all(
      UNIT_FOLDERS.map(async (folder) => ({
        folder,
        names: new Set((await hostRoot.readDirOrNull(folder)) ?? []),
      })),
    );
    return new UnitFiles(hostRoot, folders);
  }

  /** What there is to say of a service, and its real name. Null when it has no unit file. */
  async about(
    name: string,
  ): Promise<{ id: string; about: Omit<HostServiceAbout, 'package'> } | null> {
    const unit = await this.#unit(name);
    if (!unit) return null;
    const { id, settings } = unit;
    const last = (key: string) => settings.get(key)?.at(-1);
    const user = last('Service.User');
    const temporaryUser =
      user === undefined && /^(?:1|yes|true|on)$/i.test(last('Service.DynamicUser') ?? '');
    return {
      id,
      about: {
        startsAtBoot: await this.#startsAtBoot(unit),
        restart: last('Service.Restart') ?? 'no',
        user: temporaryUser ? null : user === undefined ? 'root' : expandSpecifiers(user, id),
        temporaryUser,
        unitFile: unit.file,
        documentation: words(settings.get('Unit.Documentation')).slice(0, MAX_DOCUMENTATION),
      },
    };
  }

  async #startsAtBoot(unit: UnitFile): Promise<StartsAtBoot | null> {
    if (unit.masked) return 'no';
    this.#boot ??= this.#followBoot();
    const boot = await this.#boot;
    if (boot === null) return null;
    if (boot.reached.has(unit.id)) return 'yes';
    this.#dbus ??= this.#startedOverDbus();
    const onDemand =
      boot.triggered.has(unit.id) ||
      boot.triggered.has(templateOf(unit.id)) ||
      (await this.#dbus).has(unit.id) ||
      // It cannot be enabled, so it only ever runs because something else asks for it.
      !INSTALLS.some((key) => unit.settings.has(key));
    return onDemand ? 'on-demand' : 'no';
  }

  /** Follows what the default target pulls in, as systemd does at boot. Null without one. */
  async #followBoot(): Promise<Boot | null> {
    if ((await this.#unit('default.target')) === null) return null;
    const reached = new Set<string>();
    const triggered = new Set<string>();
    const seen = new Set<string>();
    let next = ['default.target', 'sysinit.target', 'basic.target'];
    while (next.length > 0 && seen.size < MAX_BOOT_UNITS) {
      const wave = [...new Set(next)].filter((name) => !seen.has(name)).slice(0, MAX_BOOT_UNITS);
      next = [];
      for (let i = 0; i < wave.length; i += BATCH) {
        await Promise.all(
          wave.slice(i, i + BATCH).map(async (name) => {
            seen.add(name);
            const unit = await this.#unit(name);
            if (!unit || unit.masked) return;
            reached.add(unit.id);
            next.push(...(await this.#pulledIn(unit, name)));
            const service = triggeredBy(unit);
            if (service === null) return;
            triggered.add((await this.#unit(service))?.id ?? service);
          }),
        );
      }
    }
    return { reached, triggered };
  }

  /** What a unit starts along with itself: named in its file, or linked in its folders. */
  async #pulledIn(unit: UnitFile, askedFor: string): Promise<string[]> {
    const linked = await Promise.all(
      [...new Set([unit.id, askedFor, templateOf(unit.id)])].flatMap((name) =>
        PULLS_IN_FOLDERS.map((kind) => this.#filesIn(`${name}.${kind}`)),
      ),
    );
    const named = PULLS_IN.flatMap((key) => words(unit.settings.get(key)))
      .map((name) => expandSpecifiers(name, unit.id))
      .filter((name) => name !== null);
    return [...linked.flat().map((file) => path.posix.basename(file)), ...named];
  }

  /** The services D-Bus starts when a program first calls them. */
  async #startedOverDbus(): Promise<Set<string>> {
    const services = new Set<string>();
    for (const folder of DBUS_FOLDERS) {
      for (const file of (await this.#hostRoot.readDirOrNull(folder)) ?? []) {
        const text = await this.#hostRoot.readTextOrNull(`${folder}/${file}`);
        const name = /^SystemdService=(\S+)\s*$/m.exec(text ?? '')?.[1];
        if (name !== undefined) services.add((await this.#unit(name))?.id ?? name);
      }
    }
    return services;
  }

  /** A unit by its name or an alias, with its drop-in files applied. */
  #unit(name: string): Promise<UnitFile | null> {
    let unit = this.#units.get(name);
    if (!unit) {
      unit = this.#readUnit(name, 0);
      this.#units.set(name, unit);
    }
    return unit;
  }

  async #readUnit(name: string, links: number): Promise<UnitFile | null> {
    if (links > MAX_LINKS || name.includes('/')) return null;
    const template = templateOf(name);
    for (const file of new Set([name, template])) {
      for (const { folder, names } of this.#folders) {
        if (!names.has(file)) continue;
        const target = await this.#follow(`${folder}/${file}`);
        if (target === '/dev/null') {
          return { id: name, file: `/${folder}/${file}`, masked: true, settings: new Map() };
        }
        const real = path.posix.basename(target);
        if (real !== file) {
          // A link to another unit is an alias. One for a template keeps the instance.
          return this.#readUnit(
            real === templateOf(real) && file === template
              ? real.replace('@.', `${/@.*(?=\.)/.exec(name)?.[0] ?? '@'}.`)
              : real,
            links + 1,
          );
        }
        const text = await this.#readText(target);
        if (text === null) continue;
        const settings: Settings = new Map();
        applySettings(settings, text);
        for (const dropIn of await this.#dropIns(name)) {
          applySettings(settings, (await this.#readText(await this.#follow(dropIn))) ?? '');
        }
        return { id: name, file: target, masked: false, settings };
      }
    }
    return null;
  }

  /** The files that add to a unit, in the order they apply (systemd.unit(5)). */
  async #dropIns(name: string): Promise<string[]> {
    const type = path.posix.extname(name);
    const stem = name.slice(0, -type.length);
    // `a-b-c.service` is also added to by `a-b-.service.d` and `a-.service.d`.
    const prefixes = [...stem.split('@')[0]!.matchAll(/-/g)]
      .map(({ index }) => `${stem.slice(0, index + 1)}${type}`)
      .reverse();
    const byName = new Map<string, string>();
    for (const from of new Set([name, templateOf(name), ...prefixes, type.slice(1)])) {
      for (const file of await this.#filesIn(`${from}.d`)) {
        const base = path.posix.basename(file);
        if (base.endsWith('.conf') && !byName.has(base)) byName.set(base, file);
      }
    }
    return [...byName].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, file]) => file);
  }

  /** The files in every folder of units' own folder of this name, the ones that win first. */
  async #filesIn(name: string): Promise<string[]> {
    const lists = await Promise.all(
      this.#folders
        .filter(({ names }) => names.has(name))
        .map(async ({ folder }) =>
          ((await this.#hostRoot.readDirOrNull(`${folder}/${name}`)) ?? []).map(
            (file) => `${folder}/${name}/${file}`,
          ),
        ),
    );
    return lists.flat();
  }

  /** The Host path a file is at, with one link followed, and a leading slash. */
  async #follow(file: string): Promise<string> {
    const link = await this.#hostRoot.readLinkOrNull(file);
    return link === null ? `/${file}` : path.posix.resolve(`/${path.posix.dirname(file)}`, link);
  }

  async #readText(file: string): Promise<string | null> {
    try {
      const info = await this.#hostRoot.stat(file);
      if (!info.isFile() || info.size > MAX_UNIT_BYTES) return null;
      return await this.#hostRoot.readText(file);
    } catch {
      return null;
    }
  }
}

/** `getty@tty1.service` comes from `getty@.service`; anything else from itself. */
const templateOf = (name: string) => name.replace(/@.+(?=\.[^.]+$)/, '@');

/** The service a socket, timer or path unit starts, or null for any other unit. */
function triggeredBy({ id, settings }: UnitFile): string | null {
  const type = path.posix.extname(id);
  const key = TRIGGERS[type];
  if (key === undefined) return null;
  return settings.get(key)?.at(-1) ?? `${id.slice(0, -type.length)}.service`;
}

const words = (values: readonly string[] | undefined) =>
  (values ?? []).flatMap((value) => value.split(/\s+/)).filter((word) => word !== '');

/** Adds a unit file's KEPT settings. An empty one takes back what came before, as in systemd. */
export function applySettings(settings: Settings, text: string): void {
  let section = '';
  // A comment inside a continued line is passed over, and a trailing backslash continues it.
  const lines = text
    .split(/\r?\n/)
    .filter((line) => !/^\s*[#;]/.test(line))
    .join('\n')
    .replace(/\\\n/g, ' ')
    .split('\n');
  for (const line of lines) {
    const header = /^\s*\[(.+)\]\s*$/.exec(line)?.[1];
    if (header !== undefined) {
      section = header;
      continue;
    }
    const equals = line.indexOf('=');
    if (equals === -1) continue;
    const key = `${section}.${line.slice(0, equals).trim()}`;
    if (!KEPT.has(key)) continue;
    const value = line.slice(equals + 1).trim();
    if (value === '') settings.delete(key);
    else settings.set(key, [...(settings.get(key) ?? []), value.slice(0, MAX_VALUE)]);
  }
}

const DPKG_INFO = 'var/lib/dpkg/info';
const UNIT_IN_PACKAGE = /^(?:\/usr)?((?:\/lib|\/etc|\/local\/lib)\/systemd\/system\/[^/]+)$/;

/**
 * Which Debian package each unit file came from, from dpkg's lists of files. They are read again
 * only when a package was installed or removed since.
 */
export class UnitPackages {
  readonly #hostRoot: HostRoot;
  #index: { changed: bigint; packages: Promise<Map<string, string>> } | null = null;

  constructor(hostRoot: HostRoot) {
    this.#hostRoot = hostRoot;
  }

  async of(unitFile: string): Promise<string | null> {
    const unit = UNIT_IN_PACKAGE.exec(unitFile)?.[1];
    if (unit === undefined) return null;
    let changed: bigint;
    try {
      changed = (await this.#hostRoot.stat(DPKG_INFO)).mtimeNs;
    } catch {
      return null;
    }
    if (this.#index?.changed !== changed) this.#index = { changed, packages: this.#read() };
    return (await this.#index.packages).get(unit) ?? null;
  }

  async #read(): Promise<Map<string, string>> {
    const packages = new Map<string, string>();
    const lists = ((await this.#hostRoot.readDirOrNull(DPKG_INFO)) ?? []).filter((name) =>
      name.endsWith('.list'),
    );
    for (let i = 0; i < lists.length; i += BATCH) {
      await Promise.all(
        lists.slice(i, i + BATCH).map(async (list) => {
          const text = await this.#hostRoot.readTextOrNull(`${DPKG_INFO}/${list}`);
          if (!text?.includes('/systemd/system/')) return;
          const name = list.replace(/(?::[^:]+)?\.list$/, '');
          for (const line of text.split('\n')) {
            const unit = UNIT_IN_PACKAGE.exec(line)?.[1];
            if (unit !== undefined) packages.set(unit, name);
          }
        }),
      );
    }
    return packages;
  }
}
