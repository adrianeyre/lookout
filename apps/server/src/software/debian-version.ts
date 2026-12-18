/**
 * Debian package versions (Debian policy §5.6.12): `[epoch:]upstream[-revision]`, compared
 * the way dpkg compares them, so apt's candidate can be told apart from what is installed.
 */

interface Parts {
  epoch: number;
  upstream: string;
  revision: string;
}

function parts(version: string): Parts {
  const trimmed = version.trim();
  const colon = trimmed.indexOf(':');
  const hasEpoch = colon > 0 && /^\d+$/.test(trimmed.slice(0, colon));
  const epoch = hasEpoch ? Number(trimmed.slice(0, colon)) : 0;
  const rest = hasEpoch ? trimmed.slice(colon + 1) : trimmed;
  const dash = rest.lastIndexOf('-');
  return dash > 0
    ? { epoch, upstream: rest.slice(0, dash), revision: rest.slice(dash + 1) }
    : { epoch, upstream: rest, revision: '' };
}

/** dpkg's order for one character of a non-digit run: ~ before the end, letters before the rest. */
function order(char: string | undefined): number {
  if (char === undefined) return 0;
  if (char === '~') return -1;
  if (/[0-9]/.test(char)) return 0;
  if (/[A-Za-z]/.test(char)) return char.charCodeAt(0);
  return char.charCodeAt(0) + 256;
}

/** dpkg's verrevcmp: alternating non-digit runs (by `order`) and digit runs (by value). */
function compareRuns(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    let firstDiff = 0;
    while ((i < a.length && !/[0-9]/.test(a[i]!)) || (j < b.length && !/[0-9]/.test(b[j]!))) {
      const ac = order(a[i]);
      const bc = order(b[j]);
      if (ac !== bc) return ac - bc;
      i += 1;
      j += 1;
    }
    while (a[i] === '0') i += 1;
    while (b[j] === '0') j += 1;
    while (i < a.length && /[0-9]/.test(a[i]!) && j < b.length && /[0-9]/.test(b[j]!)) {
      if (!firstDiff) firstDiff = a.charCodeAt(i) - b.charCodeAt(j);
      i += 1;
      j += 1;
    }
    if (i < a.length && /[0-9]/.test(a[i]!)) return 1;
    if (j < b.length && /[0-9]/.test(b[j]!)) return -1;
    if (firstDiff) return firstDiff;
  }
  return 0;
}

/** Negative if a is older than b, positive if newer, 0 if the same (as `dpkg --compare-versions`). */
export function compareDebianVersions(a: string, b: string): number {
  const pa = parts(a);
  const pb = parts(b);
  if (pa.epoch !== pb.epoch) return pa.epoch - pb.epoch;
  return compareRuns(pa.upstream, pb.upstream) || compareRuns(pa.revision, pb.revision);
}

/**
 * The version a person would recognise: no epoch, no Debian revision, and no distribution
 * suffix such as `+ubuntu26.04` or `+dfsg`. `1:2.53.0-1ubuntu1` is `2.53.0`.
 */
export function plainVersion(full: string): string {
  const { upstream } = parts(full);
  const plain = upstream.replace(/[+~](ubuntu|deb|dfsg|ds|repack|build|nmu).*$/i, '');
  return plain || full.trim();
}
