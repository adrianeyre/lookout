/**
 * What Lookout and its temp files helper say to each other over the helper's Unix socket: one
 * line of JSON each way, then the connection closes. There are two operations and no others
 * (ADR-0020): report, and purge by age. No request names a file to delete.
 */
import { TEMP_FOLDERS, isTempAge, type TempAge, type TempReport } from '@lookout/shared';

/** Items a request may ask to keep, as well as those the helper always keeps. */
export const MAX_KEEP = 100;
const MAX_NAME_LENGTH = 255;

interface Keep {
  /**
   * Items directly inside a temporary folder that are in use in a way the helper cannot see:
   * a Container mounts them. It can only make a purge smaller.
   */
  keep: string[];
}
export type TempRequest =
  ({ op: 'report' } & Keep) | ({ op: 'purge'; olderThanDays: TempAge } & Keep);

export type TempErrorCode =
  | 'bad-request'
  /** Another report or purge is running. */
  | 'busy'
  /** It could not tell what is safe to delete, so nothing was. */
  | 'failed';

/** An error for the reader. Its message is plain; the detail is only in the log. */
export interface TempError {
  ok: false;
  code: TempErrorCode;
  error: string;
}
export type ReportResponse = { ok: true; report: TempReport } | TempError;
export interface PurgeDone {
  ok: true;
  count: number;
  bytes: number;
  failed: number;
}
export type PurgeResponse = PurgeDone | TempError;

/** The item directly inside a temporary folder that a Host path is, or is inside; else null. */
export function tempItemOf(hostPath: string): string | null {
  for (const folder of TEMP_FOLDERS) {
    if (!hostPath.startsWith(`${folder}/`)) continue;
    const name = hostPath.slice(folder.length + 1).split('/')[0]!;
    if (name === '' || name === '.' || name === '..' || name.length > MAX_NAME_LENGTH) return null;
    return `${folder}/${name}`;
  }
  return null;
}

const isTempItem = (value: unknown): value is string =>
  typeof value === 'string' && tempItemOf(value) === value;

/** A request in exactly the form above, or null: nothing unknown is passed over. */
export function parseTempRequest(line: string): TempRequest | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const request = value as Record<string, unknown>;
  const has = (...keys: string[]) =>
    Object.keys(request).length === keys.length && keys.every((key) => Object.hasOwn(request, key));
  const { op, keep, olderThanDays } = request;
  if (!Array.isArray(keep) || keep.length > MAX_KEEP || !keep.every(isTempItem)) return null;
  if (op === 'report' && has('op', 'keep')) return { op, keep };
  if (op === 'purge' && has('op', 'olderThanDays', 'keep') && isTempAge(olderThanDays)) {
    return { op, olderThanDays, keep };
  }
  return null;
}
