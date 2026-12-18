import type { HostRoot } from '../host-root.ts';

/** Software unpacked into its own folder, such as Blender's download (`blender-5.3.1-linux-x64`). */
export interface FolderInstall {
  /** The name's lower case form, which groups versions: "blender". */
  key: string;
  /** For the page: "Blender". */
  name: string;
  /** The parent folder on the Host, as configured: "/home/adrian/opt". */
  dir: string;
  /** Newest first. */
  versions: { version: string; folder: string }[];
}

/**
 * `<name>-<version>[-<anything>]`: each part of the name starts with a letter, so the first
 * part starting with a digit is the version ("blender-5.3.1-linux-x64" is blender 5.3.1).
 */
const FOLDER =
  /^([A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z][A-Za-z0-9_]*)*)-v?(\d{1,6}(?:\.\d{1,6}){0,3})(?:[-_+~][A-Za-z0-9._+~-]*)?$/;

/** Names whose folder spelling is not how the software calls itself. */
const DISPLAY_NAMES: Record<string, string> = { blender: 'Blender' };

/** Folders read per configured folder, so a huge one cannot stall the page. */
const MAX_NAMES = 500;

/** Parses a folder name, or null when it does not look like `<name>-<version>`. */
export function parseFolderName(folder: string): { key: string; version: string } | null {
  if (folder.length > 128) return null;
  const match = FOLDER.exec(folder);
  if (!match) return null;
  return { key: match[1]!.toLowerCase(), version: match[2]! };
}

function newestFirst(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * The software unpacked under each folder of LOOKOUT_SOFTWARE_DIRS: every child folder named
 * `<name>-<version>…`, its versions grouped by name. Only names are read, and each candidate
 * is checked to be a folder (a downloaded archive beside it is not an install). Nothing is run.
 * A missing or unreadable folder lists nothing.
 */
export async function readFolderInstalls(
  hostRoot: HostRoot,
  dirs: readonly string[],
): Promise<FolderInstall[]> {
  const installs = new Map<string, FolderInstall>();
  for (const configured of dirs) {
    const dir = configured.replace(/\/+$/, '') || '/';
    const names = ((await hostRoot.readDirOrNull(dir)) ?? []).sort().slice(0, MAX_NAMES);
    const found = await Promise.all(
      names.map(async (folder) => {
        const parsed = parseFolderName(folder);
        if (!parsed) return null;
        const isDir = await hostRoot
          .stat(`${dir}/${folder}`)
          .then((stats) => stats.isDirectory())
          .catch(() => false);
        return isDir ? { ...parsed, folder } : null;
      }),
    );
    for (const item of found) {
      if (!item) continue;
      // The same name in two configured folders: the first folder names the entry.
      const install = installs.get(item.key) ?? {
        key: item.key,
        name: DISPLAY_NAMES[item.key] ?? item.folder.slice(0, item.key.length),
        dir,
        versions: [],
      };
      if (!install.versions.some((v) => v.version === item.version)) {
        install.versions.push({ version: item.version, folder: item.folder });
      }
      installs.set(item.key, install);
    }
  }
  const result = [...installs.values()];
  for (const install of result) install.versions.sort((a, b) => newestFirst(a.version, b.version));
  return result.sort((a, b) => a.name.localeCompare(b.name));
}
