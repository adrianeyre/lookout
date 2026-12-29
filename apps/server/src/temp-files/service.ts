/**
 * The Host's temporary files for the Host page (ADR-0020). Lookout only asks its helper, and
 * tells it which of them Containers mount. A report is kept for TEMP_REPORT_CACHE_MS, as
 * reading one walks every temporary file.
 */
import type { TempAge, TempFilesSnapshot, TempPurgeResult } from '@lookout/shared';
import type { DockerClient } from '../docker/client.ts';
import { askHelper, isError, NOT_AN_ANSWER } from '../host-services/helper-client.ts';
import {
  MAX_KEEP,
  tempItemOf,
  type PurgeResponse,
  type ReportResponse,
  type TempErrorCode,
  type TempRequest,
} from './helper/protocol.ts';

export const TEMP_REPORT_CACHE_MS = 60_000;
/** Longer than the helper's own limit on a walk. */
const REPORT_TIMEOUT_MS = 150_000;
const PURGE_TIMEOUT_MS = 10 * 60_000;

export const TEMP_HELPER_OFF =
  'Purging is off. The README says how to add the temporary files helper.';
export const TEMP_HELPER_UNREACHABLE = 'The temporary files helper cannot be reached.';
export const TEMP_MOUNTS_UNKNOWN =
  'Docker cannot say which temporary files Containers use, so nothing was deleted.';

export interface TempHelperClient {
  /** Rejects when the helper cannot be reached. */
  report(keep: readonly string[]): Promise<ReportResponse>;
  purge(olderThanDays: TempAge, keep: readonly string[]): Promise<PurgeResponse>;
}

export class SocketTempHelperClient implements TempHelperClient {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  async report(keep: readonly string[]): Promise<ReportResponse> {
    const response = await this.#ask({ op: 'report', keep: [...keep] }, REPORT_TIMEOUT_MS);
    if (isError(response)) return response as ReportResponse;
    const { report } = response as { report?: { choices?: unknown; folders?: unknown } };
    if (!Array.isArray(report?.choices) || !Array.isArray(report.folders)) {
      throw new Error(NOT_AN_ANSWER);
    }
    return response as ReportResponse;
  }

  async purge(olderThanDays: TempAge, keep: readonly string[]): Promise<PurgeResponse> {
    const response = await this.#ask(
      { op: 'purge', olderThanDays, keep: [...keep] },
      PURGE_TIMEOUT_MS,
    );
    if (isError(response)) return response as PurgeResponse;
    const { count, bytes, failed } = response as Record<string, unknown>;
    if (![count, bytes, failed].every(Number.isFinite)) throw new Error(NOT_AN_ANSWER);
    return response as PurgeResponse;
  }

  #ask(request: TempRequest, timeoutMs: number): Promise<object> {
    return askHelper(this.#path, request, timeoutMs);
  }
}

export type TempPurgeOutcome =
  | ({ result: 'done' } & TempPurgeResult)
  | { result: 'off' | 'unreachable' | 'docker' | TempErrorCode; error: string };

export interface TempFilesOptions {
  /** Null when no helper is configured: temporary files are then never read or purged. */
  helper: TempHelperClient | null;
  docker: Pick<DockerClient, 'listContainers'>;
  log: { warn(object: object, message: string): void };
  now?: () => number;
  cacheMs?: number;
}

export class TempFiles {
  readonly #options: TempFilesOptions;
  readonly #now: () => number;
  #cached: { at: number; snapshot: TempFilesSnapshot } | null = null;
  #reading: Promise<TempFilesSnapshot> | null = null;
  #purging = false;

  constructor(options: TempFilesOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  async snapshot(): Promise<TempFilesSnapshot> {
    const cached = this.#cached;
    const cacheMs = this.#options.cacheMs ?? TEMP_REPORT_CACHE_MS;
    if (cached && this.#now() - cached.at < cacheMs) return cached.snapshot;
    // One read for simultaneous requests.
    this.#reading ??= this.#read().finally(() => {
      this.#reading = null;
    });
    return this.#reading;
  }

  async purge(olderThanDays: TempAge): Promise<TempPurgeOutcome> {
    const { helper, log } = this.#options;
    if (!helper) return { result: 'off', error: TEMP_HELPER_OFF };
    if (this.#purging) {
      return { result: 'busy', error: 'The temporary files are already being purged.' };
    }
    this.#purging = true;
    try {
      // A page that has just opened may be reading them; the helper does one thing at a time.
      await this.#reading;
      let keep: string[] | null;
      try {
        keep = await this.#mounted();
      } catch (error) {
        log.warn({ err: error }, 'Nothing purged: the Containers could not be listed');
        keep = null;
      }
      if (keep === null) return { result: 'docker', error: TEMP_MOUNTS_UNKNOWN };
      let done: PurgeResponse;
      try {
        done = await helper.purge(olderThanDays, keep);
      } catch (error) {
        log.warn({ err: error }, 'The temp files helper did not answer');
        return { result: 'unreachable', error: TEMP_HELPER_UNREACHABLE };
      } finally {
        this.#cached = null;
      }
      if (!done.ok) return { result: done.code, error: done.error };
      const { count, bytes, failed } = done;
      return { result: 'done', count, bytes, failed, snapshot: await this.snapshot() };
    } finally {
      this.#purging = false;
    }
  }

  async #read(): Promise<TempFilesSnapshot> {
    const { helper, log } = this.#options;
    if (!helper) return { helper: 'off', report: null, error: null };
    // Without Docker the figures may be high; a purge is then refused, not guessed at.
    const keep = await this.#mounted().catch(() => null);
    try {
      const response = await helper.report(keep ?? []);
      const snapshot: TempFilesSnapshot = response.ok
        ? { helper: 'ok', report: response.report, error: null }
        : { helper: 'ok', report: null, error: response.error };
      if (response.ok) this.#cached = { at: this.#now(), snapshot };
      return snapshot;
    } catch (error) {
      log.warn({ err: error }, 'The temp files helper did not answer');
      return { helper: 'unreachable', report: null, error: TEMP_HELPER_UNREACHABLE };
    }
  }

  /**
   * The temporary items any Container, running or stopped, mounts: old is not unused there. Null
   * if there are more than the helper takes.
   */
  async #mounted(): Promise<string[] | null> {
    const containers = await this.#options.docker.listContainers();
    const items = containers
      .flatMap(({ mounts }) => mounts)
      .filter(({ type }) => type === 'bind')
      .map(({ source }) => tempItemOf(source))
      .filter((item) => item !== null);
    const keep = [...new Set(items)];
    return keep.length > MAX_KEEP ? null : keep;
  }
}
