import { constants, open, readdir, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as yieldToLoop } from 'node:timers/promises';
import {
  SITE_LOG_LIMIT,
  type SiteLog,
  type SiteLogEntry,
  type SiteLogFilter,
} from '@lookout/shared';
import type { HostRoot } from '../host-root.ts';
import {
  LOOKOUT_USER_AGENT,
  MAX_LINE_BYTES,
  clientIp,
  hostKey,
  isBot,
  pathOf,
  type AccessEntry,
  type AccessLogFormat,
} from './access-log.ts';
import { READ_CHUNK_BYTES, globToRegExp } from './follower.ts';

/** The most bytes one read searches, newest first: more than one of Caddy's 50 MiB files. */
export const SEARCH_BYTES = 64 * 1024 * 1024;
/** The longest user agent sent to the browser. */
const MAX_USER_AGENT = 300;

export interface LogReaderOptions {
  /** LOOKOUT_ACCESS_LOGS. */
  pattern: string;
  hostRoot: HostRoot;
  format: AccessLogFormat;
  /** SEARCH_BYTES, SITE_LOG_LIMIT and READ_CHUNK_BYTES, smaller in tests. */
  searchBytes?: number;
  limit?: number;
  chunkBytes?: number;
}

interface LogFile {
  handle: FileHandle;
  size: number;
  mtimeMs: number;
}

/**
 * Reads one site's latest requests from the reverse proxy's access logs (ADR-0014), backwards
 * from the end of the newest file, only when a page asks. Nothing it reads is kept: the entries,
 * with their client addresses, go to the signed-in browser and nowhere else. Files are opened as
 * the follower opens them: read-only, through the Host root, never through a link.
 */
export class AccessLogReader {
  readonly #options: Required<LogReaderOptions>;
  readonly #dir: string;
  readonly #match: RegExp;
  /** Reads running now, which the same question joins rather than reading again. */
  readonly #running = new Map<string, Promise<SiteLog>>();
  /** Reads run one after another, so several open pages cannot pile up work. */
  #last: Promise<unknown> = Promise.resolve();

  constructor(options: LogReaderOptions) {
    this.#options = {
      searchBytes: SEARCH_BYTES,
      limit: SITE_LOG_LIMIT,
      chunkBytes: READ_CHUNK_BYTES,
      ...options,
    };
    const relative = options.pattern.slice(options.hostRoot.root.length);
    this.#dir = path.posix.dirname(relative);
    this.#match = globToRegExp(path.posix.basename(relative));
  }

  /** The latest requests for `host` (a hostKey), newest first. */
  read(host: string, filter: SiteLogFilter): Promise<SiteLog> {
    const key = `${filter}|${host}`;
    const running = this.#running.get(key);
    if (running) return running;
    const read = this.#last
      .then(() => this.#read(host, filter))
      .finally(() => this.#running.delete(key));
    this.#running.set(key, read);
    this.#last = read.catch(() => undefined);
    return read;
  }

  async #read(host: string, filter: SiteLogFilter): Promise<SiteLog> {
    const files = await this.#open();
    try {
      if (files.length === 0) return { source: 'no-logs', entries: [], truncated: false };
      const { limit } = this.#options;
      const wanted = lineFilter(host);
      let entries: SiteLogEntry[] = [];
      let budget = this.#options.searchBytes;
      let truncated = false;
      for (const file of files) {
        // Files are newest first: one last written before the oldest entry kept has none to add.
        if (entries.length >= limit && file.mtimeMs < entries.at(-1)!.ts) break;
        if (budget <= 0) {
          truncated = true;
          break;
        }
        const found: SiteLogEntry[] = [];
        const result = await this.#backwards(file, budget, (line) => {
          if (!wanted.test(line)) return false;
          const parsed = this.#options.format.parse(line);
          if (!('entry' in parsed)) return false;
          const { entry } = parsed;
          if (hostKey(entry.host) !== host || entry.userAgent === LOOKOUT_USER_AGENT) return false;
          if (filter === 'errors' && entry.status < 400) return false;
          found.push(toLogEntry(entry));
          return found.length >= limit;
        });
        budget -= result.bytes;
        truncated ||= result.outOfBudget;
        entries = [...entries, ...found].sort((a, b) => b.ts - a.ts).slice(0, limit);
      }
      // A full list is not missing anything it promised, however much was left unread.
      if (entries.length >= limit) truncated = false;
      return { source: entries.length > 0 ? 'ok' : 'no-entries', entries, truncated };
    } finally {
      await Promise.all(files.map((file) => file.handle.close()));
    }
  }

  /** Every matching file that can be read, newest first. */
  async #open(): Promise<LogFile[]> {
    let dir: string;
    let names: string[];
    try {
      dir = await this.#options.hostRoot.resolve(this.#dir);
      names = (await readdir(dir)).filter((name) => this.#match.test(name));
    } catch {
      return [];
    }
    const files: LogFile[] = [];
    for (const name of names) {
      let handle: FileHandle;
      try {
        handle = await open(
          path.join(dir, name),
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
      } catch {
        continue;
      }
      const info = await handle.stat().catch(() => null);
      if (info?.isFile()) files.push({ handle, size: info.size, mtimeMs: info.mtimeMs });
      else await handle.close();
    }
    return files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  }

  /**
   * Gives `onLine` each whole line of a file, last first, until it returns true, the file's
   * start is reached or `budget` bytes are read. Lines over MAX_LINE_BYTES are skipped.
   */
  async #backwards(
    file: LogFile,
    budget: number,
    onLine: (line: string) => boolean,
  ): Promise<{ bytes: number; outOfBudget: boolean }> {
    let position = file.size;
    let bytes = 0;
    /** The start of a line whose beginning is in an earlier chunk; null once it is too long. */
    let rest: Buffer | null = Buffer.alloc(0);
    const emit = (line: Buffer) => {
      if (line.length === 0 || line.length > MAX_LINE_BYTES) return false;
      return onLine(line.toString('utf8'));
    };
    while (position > 0) {
      if (bytes >= budget) return { bytes, outOfBudget: true };
      const length = Math.min(this.#options.chunkBytes, position, budget - bytes);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.handle.read(buffer, 0, length, position - length);
      // The file shrank (truncated by its rotation) while it was read.
      if (bytesRead < length) break;
      position -= length;
      bytes += length;
      let end = length;
      for (;;) {
        const newline = end === 0 ? -1 : buffer.lastIndexOf(0x0a, end - 1);
        const piece = buffer.subarray(newline + 1, end);
        const line: Buffer | null =
          rest === null || piece.length + rest.length > MAX_LINE_BYTES
            ? null
            : Buffer.concat([piece, rest]);
        if (newline === -1) {
          rest = line;
          break;
        }
        if (line !== null && emit(line)) return { bytes, outOfBudget: false };
        rest = Buffer.alloc(0);
        end = newline;
      }
      await yieldToLoop();
    }
    if (position === 0 && rest !== null) emit(rest);
    return { bytes, outOfBudget: false };
  }
}

/** A quick test for lines that could be `host`'s, so the rest are never parsed. */
function lineFilter(host: string): RegExp {
  const name = host.replace(/:\d+$/, '');
  return new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
}

function toLogEntry(entry: AccessEntry): SiteLogEntry {
  return {
    ts: entry.ts,
    ip: clientIp(entry),
    method: entry.method.slice(0, 20),
    path: pathOf(entry.uri),
    query: entry.uri.includes('?'),
    status: entry.status,
    durationMs: entry.durationMs,
    userAgent: entry.userAgent?.slice(0, MAX_USER_AGENT) ?? null,
    bot: isBot(entry.userAgent),
  };
}
