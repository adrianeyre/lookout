/**
 * The temp files helper (ADR-0020): says what the Host's temporary folders hold, and deletes
 * what nobody has used for a number of days. It decides what is safe; Lookout asking for more
 * changes nothing.
 *
 * Any user on the Host can write in these folders, so everything in them is hostile. Folders
 * are opened without following links and everything in them is reached through that open
 * handle, so swapping a folder for a link while it is walked leads nowhere (as in
 * folders/scan.ts, #110).
 */
import { constants, type Stats } from 'node:fs';
import { lstat, open, readFile, readdir, rmdir, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import {
  TEMP_AGES,
  TEMP_FOLDERS,
  TEMP_ITEMS_SHOWN,
  type TempAge,
  type TempItem,
  type TempReport,
} from '@lookout/shared';
import { OWN_FD_DIR, OWN_MOUNTINFO } from '../../host-root.ts';
import type { Log } from '../../host-services/helper/helper.ts';
import type { PurgeResponse, ReportResponse, TempError } from './protocol.ts';

const DAY_MS = 24 * 60 * 60_000;

/** What bounds one walk of the temporary folders. An item not walked whole is kept. */
export const TEMP_LIMITS = {
  entries: 1_000_000,
  /** Each folder deep holds a file handle open. */
  depth: 128,
  durationMs: 2 * 60_000,
} as const;

/**
 * Never deleted, however old: what systemd, snap, X and Podman keep here and expect to find
 * again. systemd's own cleaning leaves the same ones out.
 */
const RESERVED = [
  /^systemd-private-/,
  /^snap-private-tmp$/,
  /^snap\./,
  /^\.(X11|ICE|XIM|font|Test)-unix$/,
  /^\.X\d+-lock$/,
  /^(podman-run|containers-user|storage-run)-/,
  /^lost\+found$/,
  /^(aquota|\.?quota)\./,
];

export interface TempHelperOptions {
  /** Where a temporary folder of the Host's is mounted for the helper. */
  mountedAt: (folder: string) => string;
  log: Log;
  now?: () => number;
  limits?: Partial<Record<keyof typeof TEMP_LIMITS, number>>;
  /** Where the helper's own mounts are listed; replaced in unit tests. */
  mountinfo?: string;
}

/** One item, walked: whether it may be deleted at all, and when it was last used. */
interface Walked extends TempItem {
  /** Where the helper reaches it. */
  real: string;
  name: string;
  root: string;
  removable: boolean;
}

/** Used: read, written, or changed in any way, such as unpacked today with an old date. */
const fileUsedAt = (info: Stats) => Math.max(info.atimeMs, info.mtimeMs, info.ctimeMs);
/** Not atime for a folder: only listing it, as this helper does, would make it look used. */
const folderUsedAt = (info: Stats) => Math.max(info.mtimeMs, info.ctimeMs);

/** Opens a folder without following a link. */
const openFolder = (target: string) =>
  open(target, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
const inside = (handle: FileHandle) => `${OWN_FD_DIR}/${handle.fd}`;
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;

/** Every mount point in a mountinfo file. A space and such are written as octal, `\040`. */
export function mountPoints(mountinfo: string): Set<string> {
  const points = new Set<string>();
  for (const line of mountinfo.split('\n')) {
    const point = line.split(' ')[4];
    if (point === undefined) continue;
    const bytes = point.replace(/\\([0-7]{3})/g, (_, octal: string) =>
      String.fromCharCode(Number.parseInt(octal, 8)),
    );
    points.add(bytes);
  }
  return points;
}

export class TempFilesHelper {
  readonly #options: TempHelperOptions;
  readonly #limits: Record<keyof typeof TEMP_LIMITS, number>;
  readonly #now: () => number;
  #busy = false;

  constructor(options: TempHelperOptions) {
    this.#options = options;
    this.#limits = { ...TEMP_LIMITS, ...options.limits };
    this.#now = options.now ?? Date.now;
  }

  report(keep: readonly string[]): Promise<ReportResponse> {
    return this.#alone('The temporary files could not be read.', async () => ({
      ok: true,
      report: await this.#report(keep),
    }));
  }

  purge(olderThanDays: TempAge, keep: readonly string[]): Promise<PurgeResponse> {
    return this.#alone('The temporary files could not be purged.', async () => {
      const { items } = await this.#walk(keep);
      const before = this.#now() - olderThanDays * DAY_MS;
      const done = { count: 0, bytes: 0, failed: 0 };
      const unlinked = new Set<number>();
      for (const item of items) {
        if (!due(item, before)) continue;
        if (await this.#delete(item, before, unlinked)) {
          done.count += 1;
          done.bytes += item.bytes;
        } else {
          done.failed += 1;
        }
      }
      this.#options.log.info({ olderThanDays, ...done }, 'Temporary files purged');
      return { ok: true, ...done };
    });
  }

  /** One at a time: a report during a purge would count what is being deleted. */
  async #alone<Done>(message: string, run: () => Promise<Done>): Promise<Done | TempError> {
    if (this.#busy) {
      return {
        ok: false,
        code: 'busy',
        error: 'The temporary files are already being read or purged. Try again soon.',
      };
    }
    this.#busy = true;
    try {
      return await run();
    } catch (error) {
      this.#options.log.warn({ error: String(error) }, message);
      return { ok: false, code: 'failed', error: message };
    } finally {
      this.#busy = false;
    }
  }

  async #report(keep: readonly string[]): Promise<TempReport> {
    const { items, folders, partial } = await this.#walk(keep);
    const now = this.#now();
    return {
      readAt: now,
      folders,
      choices: TEMP_AGES.map((days) => {
        const chosen = items.filter((item) => due(item, now - days * DAY_MS));
        return {
          days,
          count: chosen.length,
          bytes: chosen.reduce((sum, { bytes }) => sum + bytes, 0),
          largest: chosen
            .sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path))
            .slice(0, TEMP_ITEMS_SHOWN)
            .map(({ path, folder, bytes, usedAt }) => ({
              path,
              folder,
              bytes,
              usedAt: Math.round(usedAt),
            })),
        };
      }),
      partial,
    };
  }

  /** Every item in the temporary folders. Throws if it cannot tell what is mounted in them. */
  async #walk(keep: readonly string[]) {
    const mounts = mountPoints(await readFile(this.#options.mountinfo ?? OWN_MOUNTINFO, 'latin1'));
    const kept = new Set(keep);
    const deadline = this.#now() + this.#limits.durationMs;
    let entries = 0;
    let partial = false;
    const items: Walked[] = [];
    const folders: TempReport['folders'] = [];

    for (const folder of TEMP_FOLDERS) {
      const root = this.#options.mountedAt(folder);
      let handle: FileHandle;
      try {
        handle = await openFolder(root);
      } catch (error) {
        // Not on this Host, or a link to the other one: there is nothing of its own to purge.
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ELOOP' || code === 'ENOTDIR') continue;
        throw error;
      }
      try {
        const { dev } = await handle.stat();

        /** Adds what is at `real` to `item`, which is kept if any of it is not safe to delete. */
        const visit = async (
          item: Walked,
          links: Map<number, number>,
          real: string,
          own: string,
          depth: number,
        ): Promise<void> => {
          entries += 1;
          if (entries > this.#limits.entries || this.#now() > deadline) {
            partial = true;
            item.removable = false;
            return;
          }
          let info: Stats;
          try {
            info = await lstat(real);
          } catch {
            // Gone since it was listed, or a name that is not UTF-8.
            item.removable = false;
            return;
          }
          // Something mounted here is not a temporary file, on the same disc or on another.
          if (info.dev !== dev || mounts.has(Buffer.from(own).toString('latin1'))) {
            item.removable = false;
            return;
          }
          if (info.isDirectory()) {
            item.usedAt = Math.max(item.usedAt, folderUsedAt(info));
            item.bytes += info.blocks * 512;
            if (depth >= this.#limits.depth) {
              partial = true;
              item.removable = false;
              return;
            }
            let child: FileHandle;
            try {
              child = await openFolder(real);
            } catch {
              item.removable = false;
              return;
            }
            try {
              if (!same(await child.stat(), info)) {
                item.removable = false;
                return;
              }
              for (const name of await readdir(inside(child))) {
                await visit(item, links, `${inside(child)}/${name}`, `${own}/${name}`, depth + 1);
              }
            } catch {
              item.removable = false;
            } finally {
              await child.close();
            }
            return;
          }
          item.usedAt = Math.max(item.usedAt, fileUsedAt(info));
          // A socket or a pipe belongs to a program, and its times do not say if it is in use.
          if (!info.isFile() && !info.isSymbolicLink()) item.removable = false;
          if (info.nlink > 1) {
            // Deleting it frees nothing until its last name goes, so it counts with that one.
            const seen = (links.get(info.ino) ?? 0) + 1;
            links.set(info.ino, seen);
            if (seen < info.nlink) return;
          }
          item.bytes += info.blocks * 512;
        };

        const total = { path: folder, count: 0, bytes: 0 };
        for (const name of await readdir(inside(handle))) {
          const item: Walked = {
            path: `${folder}/${name}`,
            folder: false,
            bytes: 0,
            usedAt: 0,
            real: `${inside(handle)}/${name}`,
            name,
            root,
            removable: !kept.has(`${folder}/${name}`) && !RESERVED.some((r) => r.test(name)),
          };
          item.folder = await lstat(item.real).then(
            (info) => info.isDirectory(),
            () => false,
          );
          await visit(item, new Map(), item.real, path.join(root, name), 0);
          total.count += 1;
          total.bytes += item.bytes;
          if (item.removable) items.push(item);
        }
        folders.push(total);
      } finally {
        await handle.close();
      }
    }
    return { items, folders, partial };
  }

  /** Deletes one item; false if any of it is left. */
  async #delete(item: Walked, before: number, unlinked: Set<number>): Promise<boolean> {
    let root: FileHandle;
    try {
      root = await openFolder(item.root);
    } catch {
      return false;
    }
    try {
      await remove(`${inside(root)}/${item.name}`, (await root.stat()).dev, before, unlinked);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? String(error);
      this.#options.log.warn({ path: item.path, code }, 'A temporary item was not deleted');
      return false;
    } finally {
      await root.close();
    }
  }
}

const due = (item: Walked, before: number) => item.removable && item.usedAt < before;

/**
 * Deletes a file, or a folder and all in it; throws, and stops, at anything it should not. All is
 * checked again here, as it may have been used, or replaced, since it was walked. `unlinked` are
 * the files that had another name deleted, which changed their ctime.
 */
async function remove(
  target: string,
  dev: number,
  before: number,
  unlinked: Set<number>,
): Promise<void> {
  const info = await lstat(target);
  if (info.dev !== dev) throw new Error('Another filesystem');
  if (!info.isDirectory()) {
    if (!info.isFile() && !info.isSymbolicLink()) throw new Error('Not a file');
    const usedAt = unlinked.has(info.ino) ? Math.max(info.atimeMs, info.mtimeMs) : fileUsedAt(info);
    if (usedAt >= before) throw new Error('In use again');
    await unlink(target);
    if (info.nlink > 1) unlinked.add(info.ino);
    return;
  }
  if (folderUsedAt(info) >= before) throw new Error('In use again');
  const handle = await openFolder(target);
  try {
    if (!same(await handle.stat(), info)) throw new Error('Changed');
    for (const name of await readdir(inside(handle))) {
      await remove(`${inside(handle)}/${name}`, dev, before, unlinked);
    }
  } finally {
    await handle.close();
  }
  // Refused if anything was put in it meanwhile.
  await rmdir(target);
}
