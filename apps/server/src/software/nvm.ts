import type { HostRoot } from '../host-root.ts';

/** One Node version nvm installed, with the npm and pnpm installed globally under it. */
export interface NodeInstall {
  /** Without the leading v: "26.13.1". */
  version: string;
  isDefault: boolean;
  npm: string | null;
  pnpm: string | null;
}

const NODE_DIR = /^v(\d+)\.(\d+)\.(\d+)$/;
/** A version string worth showing: no markup, no control characters, not absurdly long. */
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/;
/** An nvm alias name, as a file under alias/: lts/* and lts/<codename> included. */
const ALIAS = /^[A-Za-z0-9_*][A-Za-z0-9_.*/-]{0,63}$/;

function newestFirst(a: string, b: string): number {
  const pa = NODE_DIR.exec(a)!.slice(1).map(Number);
  const pb = NODE_DIR.exec(b)!.slice(1).map(Number);
  for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pb[i]! - pa[i]!;
  return 0;
}

/**
 * Which installed version nvm's `default` alias names. The alias may be a version or part of
 * one ("26", "v26.13"), "node" or "stable" for the newest, or another alias such as "lts/*",
 * which is followed (a few hops at most). `installed` is newest first.
 */
export async function resolveDefault(
  readAlias: (name: string) => Promise<string | null>,
  installed: readonly string[],
): Promise<string | null> {
  let value = await readAlias('default');
  for (let hop = 0; value !== null && hop < 5; hop += 1) {
    const alias = value.trim();
    const bare = alias.replace(/^v/, '');
    if (bare === 'node' || bare === 'stable') return installed[0] ?? null;
    if (/^\d+(\.\d+){0,2}$/.test(bare)) {
      return installed.find((v) => v === `v${bare}` || v.startsWith(`v${bare}.`)) ?? null;
    }
    if (!ALIAS.test(alias) || alias.split('/').includes('..')) return null;
    value = await readAlias(alias);
  }
  return null;
}

async function packageVersion(hostRoot: HostRoot, file: string): Promise<string | null> {
  const text = await hostRoot.readTextOrNull(file);
  if (text === null) return null;
  try {
    const version: unknown = (JSON.parse(text) as { version?: unknown }).version;
    return typeof version === 'string' && VERSION.test(version) ? version : null;
  } catch {
    return null;
  }
}

/**
 * Every Node version under an nvm folder on the Host (LOOKOUT_NVM_DIR), newest first, with
 * the default marked, and the npm and pnpm each one has installed globally (read from their
 * package.json). Only these files are read: nothing else in the home folder. Empty when the
 * folder is missing or unreadable.
 */
export async function readNvm(hostRoot: HostRoot, nvmDir: string): Promise<NodeInstall[]> {
  const dir = nvmDir.replace(/\/+$/, '');
  const names = ((await hostRoot.readDirOrNull(`${dir}/versions/node`)) ?? [])
    .filter((name) => NODE_DIR.test(name))
    .sort(newestFirst);
  if (names.length === 0) return [];
  const defaultName = await resolveDefault(
    (alias) => hostRoot.readTextOrNull(`${dir}/alias/${alias}`),
    names,
  );
  return Promise.all(
    names.map(async (name) => {
      const modules = `${dir}/versions/node/${name}/lib/node_modules`;
      const [npm, pnpm] = await Promise.all([
        packageVersion(hostRoot, `${modules}/npm/package.json`),
        packageVersion(hostRoot, `${modules}/pnpm/package.json`),
      ]);
      return { version: name.slice(1), isDefault: name === defaultName, npm, pnpm };
    }),
  );
}
