/**
 * The Host's temporary files (the Host page's "Temporary files" Widget, ADR-0020). An optional
 * helper reads and purges them; Lookout itself can only read what any user on the Host can.
 */

/** The only folders ever purged. */
export const TEMP_FOLDERS = ['/tmp', '/var/tmp'] as const;

/** The ages a purge can ask for, in days: nothing used within that many days is deleted. */
export const TEMP_AGES = [1, 7, 30] as const;
export type TempAge = (typeof TEMP_AGES)[number];
export const DEFAULT_TEMP_AGE: TempAge = 7;

/** How many items are named for each age, largest first. */
export const TEMP_ITEMS_SHOWN = 20;

export function isTempAge(value: unknown): value is TempAge {
  return (TEMP_AGES as readonly unknown[]).includes(value);
}

/** One file or folder directly inside a temporary folder. */
export interface TempItem {
  /** On the Host, such as "/tmp/build-x7f". */
  path: string;
  folder: boolean;
  /** Disc space that deleting it frees. */
  bytes: number;
  /** When anything in it was last used, ms since the epoch. */
  usedAt: number;
}

/** What a purge would delete at one age. */
export interface TempChoice {
  days: TempAge;
  count: number;
  bytes: number;
  /** The largest TEMP_ITEMS_SHOWN of them. */
  largest: TempItem[];
}

export interface TempReport {
  /** When it was read, ms since the epoch. */
  readAt: number;
  /** What each temporary folder on the Host holds now, whatever its age. */
  folders: { path: string; count: number; bytes: number }[];
  /** One for each of TEMP_AGES, in that order. */
  choices: TempChoice[];
  /** True when reading stopped at its limits: what was not read is never deleted. */
  partial: boolean;
}

/** Whether the helper is set up, and answering. */
export type TempHelper = 'ok' | 'off' | 'unreachable';

export interface TempFilesSnapshot {
  helper: TempHelper;
  /** Null without a helper, or when it could not read them. */
  report: TempReport | null;
  /** Why there is no report, when the helper is set up. */
  error: string | null;
}

export interface TempPurgeRequest {
  olderThanDays: TempAge;
}

export interface TempPurgeResult {
  /** Items deleted, and the disc space that freed. */
  count: number;
  bytes: number;
  /** Items that were due but are still there, whole or in part. */
  failed: number;
  snapshot: TempFilesSnapshot;
}

export const TEMP_FILES_PATH = '/api/temp-files';
export const TEMP_PURGE_PATH = '/api/temp-files/purge';
